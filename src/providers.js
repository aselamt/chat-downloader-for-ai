// Sites with a web API of their own: Claude, DeepSeek, Grok (grok.com and x.com), Qwen, Mistral and Perplexity.
// Each adapter lists the signed-in user's chats and reads one of them with the page's own session, then returns it
// in the same "mapping" shape as a ChatGPT chat, so every output format, message selection and bulk export work as is.
// None of these APIs is documented: they can change without notice. No DOM access here, so Node can test it.
(() => {
  const ns = globalThis.__csi ||= {};

  const list = value => Array.isArray(value) ? value : [];
  const isUrl = url => typeof url === "string" && /^https?:\/\//i.test(url);

  // A code fence longer than any backtick run inside the content.
  function fenced(content, lang = "") {
    const ticks = "`".repeat(Math.max(3, ...(content.match(/`+/g) || []).map(run => run.length + 1)));
    return `${ticks}${lang}\n${content.replace(/\n$/, "")}\n${ticks}`;
  }

  // Accepts seconds, milliseconds, numeric strings and ISO text; returns seconds (or 0).
  function seconds(value) {
    if (value === null || value === undefined || value === "") return 0;
    const number = Number(value);
    if (Number.isFinite(number)) return number > 1e11 ? number / 1000 : number;
    let text = String(value);
    if (/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(text)) text += "Z"; // some APIs omit the zone and mean UTC
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed / 1000 : 0;
  }
  const iso = value => { const s = seconds(value); return s ? new Date(s * 1000).toISOString() : ""; };

  const sources = items => [...new Map(list(items)
    .map(item => ({ url: item?.url || item?.link, title: String(item?.title || item?.name || item?.url || "").trim() }))
    .filter(item => isUrl(item.url)).map(item => [item.url, item])).values()];

  // Runs `edit` on the parts of Markdown that are not code, so that e.g. "arr[1]" is never read as a citation.
  const outsideCode = (markdown, edit) => String(markdown).split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/)
    .map((part, i) => i % 2 ? part : edit(part)).join("");

  // Turns a site's inline citation markers into footnotes. resolve(match) returns { url, title } or null (marker is kept
  // when it returns undefined, removed when it returns null).
  function citations(text, pattern, resolve) {
    const refs = new Map();
    const out = outsideCode(text, part => part.replace(pattern, (...match) => {
      const found = resolve(match);
      if (found === undefined) return match[0];
      if (!found || !isUrl(found.url)) return "";
      if (!refs.has(found.url)) refs.set(found.url, { matched_text: `\u27e6cite:${refs.size + 1}\u27e7`, items: [{ url: found.url, title: found.title || found.name || found.url }] });
      return refs.get(found.url).matched_text;
    }));
    return { text: out, references: [...refs.values()] };
  }

  // turns: [{ id, parent?, role: "user"|"assistant", text, thought?, time?, model?, sources?, references?, files? }]
  // A turn without `parent` follows the one before it. `leaf` is the last turn of the shown branch.
  function toConversation(provider, { id, title, url, created, updated, turns, leaf, raw }) {
    const mapping = {};
    const lastNode = new Map(); // turn id → node that children attach to
    let previous = null, last = null;
    for (const turn of turns) {
      const key = String(turn.id);
      let parent = turn.parent === undefined ? previous : turn.parent === null ? null : lastNode.get(String(turn.parent)) ?? null;
      const add = (nodeId, message) => {
        mapping[nodeId] = { id: nodeId, parent, children: [], message };
        if (parent) mapping[parent].children.push(nodeId);
        parent = nodeId;
      };
      const base = { author: { role: turn.role }, create_time: seconds(turn.time) || undefined };
      if (turn.thought?.trim()) add(`${key}-thought`, { ...base, id: `${key}-thought`, content: { content_type: "thoughts", thoughts: [{ content: turn.thought.trim() }] }, metadata: {} });
      const metadata = {};
      if (turn.model) metadata.model_slug = String(turn.model);
      if (turn.references?.length) metadata.content_references = turn.references;
      const found = sources(turn.sources);
      if (found.length) metadata.search_result_groups = [{ entries: found }];
      const files = list(turn.files).filter(Boolean).map(String);
      const text = [turn.text, ...files.map(name => `📎 ${name}`)].filter(part => String(part || "").trim()).join("\n\n");
      add(key, { ...base, id: key, content: { content_type: "text", parts: [text] }, metadata });
      lastNode.set(key, key);
      previous = key;
      last = key;
    }
    return {
      conversation_id: String(id), title: String(title || "").replace(/\s+/g, " ").trim(),
      create_time: seconds(created) || seconds(turns[0]?.time) || undefined,
      update_time: seconds(updated) || seconds(turns.at(-1)?.time) || undefined,
      mapping, current_node: leaf !== undefined && lastNode.has(String(leaf)) ? String(leaf) : last,
      source: { name: provider.name, assistant: provider.assistant || provider.name, tag: provider.tag || provider.key, url },
      raw
    };
  }

  // ---- Requests ----
  // Same-origin JSON request; a 401/403 is turned into a "sign in" message.
  async function json(ctx, provider, path, { method, body, headers } = {}) {
    let response;
    try {
      response = await ctx.client.api(path, {
        ...(method ? { method } : {}),
        headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
    } catch (error) {
      if (/^HTTP (401|403)$/.test(error.message)) throw new Error(ctx.t("errSignIn", [provider.name]));
      throw error;
    }
    try { return await response.json(); } catch { throw new Error(ctx.t("errFormatChanged")); }
  }
  const changed = ctx => new Error(ctx.t("errFormatChanged"));
  const storage = (ctx, key, area = "localStorage") => { try { return ctx.env[area]?.getItem(key) || ""; } catch { return ""; } };
  const cookie = (ctx, name) => String(ctx.env.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`))?.[1] || "";

  // Walks a paged list. next(state) returns { items, state } and a falsy state ends the walk.
  async function paged(ctx, next, max = 500) {
    const found = new Map();
    let state = null;
    const seen = new Set();
    for (let page = 0; page < max; page++) {
      const result = await next(state, page);
      const before = found.size;
      for (const item of result.items) if (item.id && !found.has(item.id)) found.set(item.id, item);
      ctx.status?.(ctx.t("statusListing", [String(found.size)]), null);
      const key = JSON.stringify(result.state ?? null);
      // An empty page, a page with nothing new or a repeated cursor also ends the walk.
      if (!result.state || found.size === before || seen.has(key)) break;
      seen.add(key);
      state = result.state;
    }
    return [...found.values()];
  }

  const item = (id, title, update, extra) => ({ id: String(id || ""), title: String(title || ""), update_time: iso(update), ...extra });

  // Path of a chat page → ID.
  const pathId = pattern => url => url.pathname.match(pattern)?.[1] || null;

  // ---- Claude ----
  function claudeOrg(ctx) {
    const org = decodeURIComponent(cookie(ctx, "lastActiveOrg"));
    if (!/^[\w-]+$/.test(org)) throw new Error(ctx.t("errSignIn", ["Claude"]));
    return `/api/organizations/${org}`;
  }
  // Artifacts arrive as tool calls; each call is shown with the content as it stands after it.
  // Newer chats write files instead: the files handed to the user (present_files) are shown the same way.
  function claudeBlock(block, artifacts, written) {
    if (block.type === "text") return block.text || "";
    if (block.type !== "tool_use") return "";
    let input = block.input;
    if (typeof input === "string") { try { input = JSON.parse(input); } catch { return ""; } }
    if (!input) return "";
    if (block.name === "create_file" && input.path) written.set(input.path, String(input.file_text ?? ""));
    if (block.name === "str_replace" && written.has(input.path)) written.set(input.path, written.get(input.path).replace(String(input.old_str ?? ""), () => String(input.new_str ?? "")));
    if (block.name === "present_files") return list(input.filepaths).map(path => {
      const name = String(path).split("/").pop();
      return written.get(path) ? `**${name}**\n\n${fenced(written.get(path), name.match(/\.(\w+)$/)?.[1] || "")}` : `📎 ${name}`;
    }).join("\n\n");
    if (block.name !== "artifacts") return "";
    const artifact = artifacts.get(input.id) || { content: "", title: "", language: "" };
    artifacts.set(input.id, artifact);
    if (typeof input.content === "string") artifact.content = input.content;
    else if (typeof input.old_str === "string") artifact.content = artifact.content.replace(input.old_str, () => String(input.new_str ?? ""));
    artifact.title = input.title || artifact.title;
    artifact.language = input.language || artifact.language;
    if (!artifact.content) return "";
    return `**${artifact.title || "Artifact"}**\n\n${fenced(artifact.content, artifact.language)}`;
  }
  const claude = {
    key: "claude", name: "Claude", origins: ["https://claude.ai"],
    chatId: pathId(/\/chat\/([a-f0-9-]{36})(?:\/|$)/i),
    chatUrl: id => `https://claude.ai/chat/${id}`,
    async list(ctx) {
      const base = claudeOrg(ctx);
      return paged(ctx, async state => {
        const offset = state || 0;
        const data = await json(ctx, claude, `${base}/chat_conversations_v2?limit=100&offset=${offset}&consistency=eventual`);
        if (!Array.isArray(data.data)) throw changed(ctx);
        return { items: data.data.map(c => item(c.uuid, c.name, c.updated_at, c.project?.name ? { project: c.project.name } : {})),
          state: data.has_more ? offset + data.data.length : null };
      });
    },
    async load(ctx, id) {
      const data = await json(ctx, claude, `${claudeOrg(ctx)}/chat_conversations/${encodeURIComponent(id)}?tree=True&rendering_mode=messages&render_all_tools=true`);
      if (!Array.isArray(data.chat_messages)) throw changed(ctx);
      const artifacts = new Map(), written = new Map();
      const known = new Set(data.chat_messages.map(m => m.uuid));
      const turns = data.chat_messages.toSorted((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(m => {
        const blocks = list(m.content);
        const attachments = list(m.attachments).filter(a => a.extracted_content)
          .map(a => `**${a.file_name || "attachment"}**\n\n\`\`\`\`\n${a.extracted_content}\n\`\`\`\``);
        return {
          id: m.uuid, parent: known.has(m.parent_message_uuid) ? m.parent_message_uuid : null,
          role: m.sender === "human" ? "user" : "assistant", time: m.created_at, model: m.sender === "human" ? "" : data.model,
          text: [...attachments, blocks.length ? blocks.map(b => claudeBlock(b, artifacts, written)).filter(Boolean).join("\n\n") : m.text || ""].filter(Boolean).join("\n\n"),
          thought: blocks.filter(b => b.type === "thinking").map(b => b.thinking || "").join("\n\n"),
          files: [...list(m.files), ...list(m.files_v2)].map(f => f.file_name).filter((name, i, all) => name && all.indexOf(name) === i),
          sources: blocks.flatMap(b => list(b.citations))
        };
      });
      return toConversation(claude, { id, title: data.name, url: claude.chatUrl(id), created: data.created_at, updated: data.updated_at,
        turns, leaf: data.current_leaf_message_uuid, raw: data });
    }
  };

  // ---- DeepSeek ----
  async function deepseekData(ctx, path) {
    let token = storage(ctx, "userToken");
    try { token = JSON.parse(token).value; } catch {}
    if (!token) throw new Error(ctx.t("errSignIn", ["DeepSeek"]));
    const body = await json(ctx, deepseek, path, { headers: { authorization: `Bearer ${token}`, "x-client-platform": "web" } });
    if (body.code || body.data?.biz_code) throw new Error(body.msg || body.data?.biz_msg || ctx.t("errSignIn", ["DeepSeek"]));
    if (!body.data?.biz_data) throw changed(ctx);
    return body.data.biz_data;
  }
  function deepseekTurn(message, model) {
    const user = String(message.role).toUpperCase() === "USER";
    const fragments = list(message.fragments);
    const of = (...types) => fragments.filter(f => types.includes(f.type));
    const text = fragments.length ? of(user ? "REQUEST" : "RESPONSE", "TEMPLATE_RESPONSE").map(f => f.content || "").join("\n\n") : message.content || "";
    const results = [...of("SEARCH", "TOOL_SEARCH").flatMap(f => list(f.results)), ...list(message.search_results)];
    const byIndex = new Map(results.filter(r => r.cite_index !== undefined && r.cite_index !== null).map(r => [String(r.cite_index), r]));
    const references = of("RESPONSE").flatMap(f => list(f.references));
    const fragmentById = new Map(fragments.map(f => [f.id, f]));
    const cited = user ? { text, references: [] } : citations(text, /\[(citation|reference):\s*(\d+)\]/g,
      ([, kind, n]) => (kind === "citation" ? byIndex.get(n) : fragmentById.get(references[Number(n)]?.id)?.result) || null);
    return {
      id: message.message_id, parent: message.parent_id ?? null, role: user ? "user" : "assistant", time: message.inserted_at,
      model: user ? "" : model, text: cited.text, references: cited.references, sources: results,
      thought: fragments.length ? of("THINK").map(f => f.content || "").join("\n\n") : message.thinking_content || "",
      files: [...of("FILE").flatMap(f => list(f.files)), ...list(message.files)].map(f => f.file_name)
        .filter((name, i, all) => name && all.indexOf(name) === i)
    };
  }
  const deepseek = {
    key: "deepseek", name: "DeepSeek", origins: ["https://chat.deepseek.com"],
    chatId: pathId(/^\/a\/chat\/s\/([\w-]{8,})/),
    chatUrl: id => `https://chat.deepseek.com/a/chat/s/${id}`,
    async list(ctx) {
      return paged(ctx, async last => {
        const query = last ? `?${new URLSearchParams({ "lte_cursor.pinned": String(last.pinned), "lte_cursor.updated_at": String(last.updated_at) })}` : "";
        const data = await deepseekData(ctx, `/api/v0/chat_session/fetch_page${query}`);
        if (!Array.isArray(data.chat_sessions)) throw changed(ctx);
        const tail = data.chat_sessions.at(-1);
        return { items: data.chat_sessions.map(s => item(s.id, s.title, s.updated_at)),
          state: data.has_more && tail ? { pinned: Boolean(tail.pinned), updated_at: tail.updated_at } : null };
      });
    },
    async load(ctx, id) {
      const data = await deepseekData(ctx, `/api/v0/chat/history_messages?chat_session_id=${encodeURIComponent(id)}`);
      if (!Array.isArray(data.chat_messages)) throw changed(ctx);
      const session = data.chat_session || {};
      const turns = data.chat_messages.toSorted((a, b) => Number(a.message_id) - Number(b.message_id)).map(m => deepseekTurn(m, session.model_type));
      return toConversation(deepseek, { id, title: session.title, url: deepseek.chatUrl(id), created: session.inserted_at, updated: session.updated_at,
        turns, leaf: session.current_message_id, raw: data });
    }
  };

  // ---- Grok on grok.com ----
  // Cited sources arrive as <grok:render card_id=…> tags that point into cardAttachmentsJson.
  function grokText(message, cardStrings, webResults) {
    const cards = new Map(list(cardStrings).map(value => { try { const card = typeof value === "string" ? JSON.parse(value) : value; return [String(card.id), card]; } catch { return [null, null]; } }));
    const results = sources(webResults);
    return citations(message, /<grok:render\b([^>]*?)(?:\/>|>[\s\S]*?<\/grok:render>)/g, ([, attributes]) => {
      const card = cards.get(attributes.match(/card_id=["']([^"']+)["']/)?.[1]);
      if (!card?.url) return null;
      return { url: card.url, title: card.title || results.find(r => r.url === card.url)?.title };
    });
  }
  const grok = {
    key: "grok", name: "Grok", origins: ["https://grok.com"],
    chatId: url => url.pathname.match(/\/c\/([a-f0-9-]{36})/i)?.[1] || (/^[a-f0-9-]{36}$/i.test(url.searchParams.get("chat") || "") ? url.searchParams.get("chat") : null),
    chatUrl: id => `https://grok.com/c/${id}`,
    async list(ctx) {
      return paged(ctx, async token => {
        const query = new URLSearchParams({ pageSize: "60", ...(token ? { pageToken: token } : {}) });
        const data = await json(ctx, grok, `/rest/app-chat/conversations?${query}`);
        if (data.conversations !== undefined && !Array.isArray(data.conversations)) throw changed(ctx);
        return { items: list(data.conversations).map(c => item(c.conversationId, c.title, c.modifyTime || c.createTime)), state: data.nextPageToken || null };
      });
    },
    async load(ctx, id, { url } = {}) {
      const base = `/rest/app-chat/conversations/${encodeURIComponent(id)}`;
      const tree = await json(ctx, grok, `${base}/response-node?includeThreads=true`);
      const nodes = list(tree.responseNodes).filter(n => n.responseId);
      if (!nodes.length) throw changed(ctx);
      const responses = [];
      for (let i = 0; i < nodes.length; i += 50) {
        const data = await json(ctx, grok, `${base}/load-responses`, { method: "POST", body: { responseIds: nodes.slice(i, i + 50).map(n => n.responseId) } });
        if (!Array.isArray(data.responses)) throw changed(ctx);
        responses.push(...data.responses);
      }
      let meta = {};
      try { meta = (await json(ctx, grok, `/rest/app-chat/conversations_v2/${encodeURIComponent(id)}`)).conversation || {}; }
      catch (error) { if (ctx.signal?.aborted) throw error; }
      const byId = new Map(responses.map(r => [r.responseId, r]));
      const ordered = nodes.map(n => ({ parentResponseId: n.parentResponseId, ...byId.get(n.responseId) }))
        .filter(r => r.responseId && !r.isControl).sort((a, b) => seconds(a.createTime) - seconds(b.createTime));
      const known = new Set(ordered.map(r => r.responseId));
      const turns = ordered.map(r => {
        const user = String(r.sender).toLowerCase() === "human";
        const cited = user ? { text: r.message || r.query || "", references: [] } : grokText(r.message || r.query || "", r.cardAttachmentsJson, r.webSearchResults);
        const images = list(r.generatedImageUrls).map(path => `[image](${new URL(path, "https://assets.grok.com/").href})`);
        return { id: r.responseId, parent: known.has(r.parentResponseId) ? r.parentResponseId : null, role: user ? "user" : "assistant",
          time: r.createTime, model: user ? "" : r.model, text: [cited.text, ...images].filter(Boolean).join("\n\n"), references: cited.references,
          thought: r.thinkingTrace || "", sources: [...list(r.citedWebSearchResults), ...(user ? [] : list(r.webSearchResults))],
          files: list(r.fileAttachmentsMetadata).map(f => f.fileName) };
      });
      // The page address can name the shown response (?rid=…); otherwise the newest one ends the branch.
      let wanted = null;
      try { wanted = new URL(url).searchParams.get("rid"); } catch {}
      const leaf = known.has(wanted) ? wanted : turns.at(-1)?.id;
      return toConversation(grok, { id, title: meta.title || turns[0]?.text.slice(0, 80), url: grok.chatUrl(id), created: meta.createTime, updated: meta.modifyTime,
        turns, leaf, raw: { conversation: meta, responseNodes: nodes, responses } });
    }
  };

  // ---- Grok on x.com ----
  // X's GraphQL operations are addressed by an ID that changes with releases: the one the page itself used is preferred.
  const X_QUERY_IDS = { GrokHistory: "9Hyh5D4-WXLnExZkONSkZg", GrokConversationItemsByRestId: "WVj1_t_sZOZSTB0kxDmDTw" };
  // The bearer token every x.com visitor's browser sends; the account itself is identified by the session cookies.
  const X_BEARER = "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
  async function xQuery(ctx, operation, variables) {
    const csrf = cookie(ctx, "ct0");
    if (!csrf) throw new Error(ctx.t("errSignIn", ["X"]));
    const used = list(ctx.env.resources?.()).map(name => name.match(new RegExp(`/i/api/graphql/([\\w-]+)/${operation}\\b`))?.[1]).filter(Boolean).at(-1);
    const body = await json(ctx, xgrok, `/i/api/graphql/${used || X_QUERY_IDS[operation]}/${operation}?${new URLSearchParams({ variables: JSON.stringify(variables) })}`,
      { headers: { authorization: `Bearer ${decodeURIComponent(X_BEARER)}`, "x-csrf-token": csrf, "x-twitter-auth-type": "OAuth2Session", "x-twitter-active-user": "yes" } });
    if (!body.data) throw new Error(body.errors?.[0]?.message || ctx.t("errFormatChanged"));
    return body.data;
  }
  const xgrok = {
    key: "xgrok", name: "Grok", tag: "grok-x", origins: ["https://x.com"],
    matches: url => url.pathname === "/i/grok" || url.pathname.startsWith("/i/grok/"),
    chatId: url => url.pathname.startsWith("/i/grok") ? url.searchParams.get("conversation")?.match(/^\d{1,25}$/)?.[0] || null : null,
    chatUrl: id => `https://x.com/i/grok?conversation=${id}`,
    async list(ctx) {
      return paged(ctx, async cursor => {
        const history = (await xQuery(ctx, "GrokHistory", cursor ? { cursor } : {})).grok_conversation_history;
        if (!Array.isArray(history?.items)) throw changed(ctx);
        return { items: history.items.map(c => item(c.grokConversation?.rest_id, c.title, c.created_at_ms)), state: history.cursor || null };
      });
    },
    async load(ctx, id) {
      const items = [], seen = new Set();
      for (let cursor = null, page = 0; page < 200; page++) {
        const data = (await xQuery(ctx, "GrokConversationItemsByRestId", cursor ? { restId: id, cursor } : { restId: id })).grok_conversation_items_by_rest_id;
        if (!Array.isArray(data?.items)) throw changed(ctx);
        items.push(...data.items);
        if (!data.items.length || !data.cursor || seen.has(data.cursor)) break;
        seen.add(cursor = data.cursor);
      }
      const unique = [...new Map(items.map(i => [i.chat_item_id || `${i.sender_type}:${i.created_at_ms}:${i.message}`, i])).values()];
      // A question and its answer can share a timestamp; the question comes first.
      const rank = i => i.sender_type === "User" ? 0 : 1;
      unique.sort((a, b) => Number(a.created_at_ms || 0) - Number(b.created_at_ms || 0) || rank(a) - rank(b));
      const turns = unique.map((i, index) => {
        const user = i.sender_type === "User";
        const web = [...list(i.cited_web_results), ...list(i.web_results)];
        const cited = user ? { text: i.message || "", references: [] } : grokText(i.message || "", i.card_attachments, web);
        return { id: i.chat_item_id || `x${index}`, role: user ? "user" : "assistant", time: i.created_at_ms, text: cited.text,
          references: cited.references, thought: i.thinking_trace || "", sources: web,
          files: list(i.file_attachments).map(f => f.file_name || f.fileName) };
      }).filter(turn => turn.text.trim() || turn.thought || turn.files.filter(Boolean).length);
      // The detail query carries no title; the editable one is in the history list.
      let title = "";
      try {
        for (let cursor = null, page = 0; page < 10 && !title; page++) {
          const history = (await xQuery(ctx, "GrokHistory", cursor ? { cursor } : {})).grok_conversation_history;
          title = list(history?.items).find(c => c.grokConversation?.rest_id === String(id))?.title || "";
          if (!(cursor = history?.cursor)) break;
        }
      } catch (error) { if (ctx.signal?.aborted) throw error; }
      return toConversation(xgrok, { id, title: title || turns[0]?.text.slice(0, 80), url: xgrok.chatUrl(id), turns, raw: { items: unique } });
    }
  };

  // ---- Qwen ----
  // Without the web app's version number the API answers "Unauthorized"; it is part of the page's script addresses.
  const qwenVersion = ctx => list(ctx.env.resources?.()).map(name => name.match(/\/qwen-chat-fe\/(\d+\.\d+\.\d+)\//)?.[1]).find(Boolean) || "1.0.0";
  async function qwenData(ctx, path) {
    let token = "";
    try { token = JSON.parse(storage(ctx, "qwen_access_token_state")).token || ""; } catch {}
    token ||= storage(ctx, "token").replace(/^"|"$/g, "");
    const body = await json(ctx, qwen, path, { headers: { source: "web", version: qwenVersion(ctx), ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    if (body.success === false) {
      if (/unauthori|token|forbidden|login/i.test(body.data?.code || "")) throw new Error(ctx.t("errSignIn", ["Qwen"]));
      throw new Error(body.data?.details || body.data?.code || ctx.t("errFormatChanged"));
    }
    return body.data;
  }
  function qwenTurn(id, m) {
    const user = m.role === "user";
    const parts = list(m.content_list);
    const of = (...phases) => parts.filter(p => phases.includes(p.phase));
    const results = parts.flatMap(p => list(p.extra?.web_search_info || p.extra?.tool_result?.docs));
    const answer = of("answer").map(p => p.content || "").join("") || m.content || parts.filter(p => !p.phase).map(p => p.content || "").join("");
    const summary = of("thinking_summary").flatMap(p => list(p.extra?.summary_thought?.content));
    const cited = user ? { text: answer, references: [] } : citations(answer, /\[\[(\d+)\]\]/g, ([, n]) => results[Number(n) - 1] || undefined);
    return { id, parent: m.parentId || null, role: user ? "user" : "assistant", time: m.timestamp, model: user ? "" : m.modelName || m.model,
      text: cited.text, references: cited.references, sources: results,
      thought: [m.reasoning_content, ...of("think").map(p => p.content), ...summary].filter(Boolean).join("\n\n"),
      files: list(m.files).map(f => f.name || f.file?.filename) };
  }
  const qwen = {
    key: "qwen", name: "Qwen", origins: ["https://chat.qwen.ai"],
    chatId: pathId(/^\/c\/([\w-]{8,})/),
    chatUrl: id => `https://chat.qwen.ai/c/${id}`,
    async list(ctx) {
      return paged(ctx, async state => {
        const page = state || 1;
        const data = await qwenData(ctx, `/api/v2/chats/?page=${page}`);
        if (!Array.isArray(data)) throw changed(ctx);
        return { items: data.map(c => item(c.id, c.title, c.updated_at || c.created_at)), state: data.length ? page + 1 : null };
      });
    },
    async load(ctx, id) {
      const data = await qwenData(ctx, `/api/v2/chats/${encodeURIComponent(id)}`);
      const history = data?.chat?.history;
      // Two shapes exist: a message tree keyed by ID, or a flat list.
      const entries = history?.messages ? Object.entries(history.messages) : list(data?.chat?.messages).map((m, i) => [m.id || `q${i}`, m]);
      if (!entries.length) throw changed(ctx);
      const ordered = entries.map(([key, m]) => [key, m]).sort((a, b) => seconds(a[1].timestamp) - seconds(b[1].timestamp) || (a[1].role === "user" ? -1 : 1));
      const turns = ordered.map(([key, m]) => qwenTurn(key, m));
      if (!history?.messages) for (const turn of turns) delete turn.parent;
      return toConversation(qwen, { id, title: data.title, url: qwen.chatUrl(id), created: data.created_at, updated: data.updated_at,
        turns, leaf: history?.currentId, raw: data });
    }
  };

  // ---- Mistral ----
  async function trpc(ctx, procedures, inputs) {
    const input = JSON.stringify(Object.fromEntries(inputs.map((value, i) => [i, { json: value }])));
    const data = await json(ctx, mistral, `/api/trpc/${procedures}?batch=1&input=${encodeURIComponent(input)}`);
    if (!Array.isArray(data)) throw changed(ctx);
    if (data[0]?.error) throw new Error(data[0].error.json?.message || ctx.t("errFormatChanged"));
    return data.map(entry => entry?.result?.data?.json);
  }
  // Documents Le Chat writes beside the chat ("canvas") are stored apart from the messages.
  function mistralCanvas(canvas) {
    const content = String(canvas.content || "");
    const lang = String(canvas.type || "").match(/^text\/(?:x-)?([\w+-]+)/)?.[1] || "";
    return `**${canvas.title || "Canvas"}**\n\n${lang === "markdown" ? content : fenced(content, lang)}`;
  }
  function mistralTurn(m, canvases) {
    const user = m.role === "user";
    const chunks = list(m.contentChunks);
    const reasoning = c => c._context?.type === "reasoning";
    const found = chunks.filter(c => c.type === "tool_call" && c.publicResult).flatMap(c => Object.values(c.publicResult))
      .filter(r => r?.url).sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
    return { id: m.id, role: user ? "user" : "assistant", time: m.createdAt, model: user ? "" : m.model,
      text: [m.content || chunks.filter(c => c.type === "text" && !reasoning(c)).map(c => c.text || "").join("\n\n"),
        ...canvases.filter(c => c.messageId === m.id && c.content).map(mistralCanvas)].filter(Boolean).join("\n\n"),
      thought: chunks.filter(c => c.type === "text" && reasoning(c)).map(c => c.text || "").join("\n\n"),
      sources: found, files: list(m.files).map(f => f.name || f.fileName) };
  }
  const mistral = {
    key: "mistral", name: "Mistral", assistant: "Le Chat", origins: ["https://chat.mistral.ai"],
    chatId: pathId(/^\/(?:chat|work)\/([a-f0-9-]{36})/i),
    chatUrl: id => `https://chat.mistral.ai/chat/${id}`,
    async list(ctx) {
      return paged(ctx, async cursor => {
        const [data] = await trpc(ctx, "chat.last", [{ chatVisibility: "private", chatPermission: "write", includeProjectChats: true, productType: "work", direction: "forward", ...(cursor ? { cursor } : {}) }]);
        if (!Array.isArray(data?.items)) throw changed(ctx);
        return { items: data.items.map(c => item(c.id, c.userTitle || c.generatedTitle || c.title, c.updatedAt || c.createdAt)), state: data.nextCursor || null };
      });
    },
    async load(ctx, id) {
      const [chat, messages] = await trpc(ctx, "chat.byId,message.all", [{ id }, { chatId: id }]);
      if (!Array.isArray(messages?.items)) throw changed(ctx);
      let canvases = [];
      try { canvases = list((await trpc(ctx, "canva.all", [{ chatId: id, latestContentOnly: true }]))[0]?.items); }
      catch (error) { if (ctx.signal?.aborted) throw error; }
      const ordered = messages.items.toSorted((a, b) =>
        seconds(a.createdAt) - seconds(b.createdAt) || Number(b.role === "user") - Number(a.role === "user"));
      const known = new Set(ordered.map(m => m.id));
      // Regenerated answers share a parent; without parent IDs the list is one line of messages.
      const tree = ordered.some(m => known.has(m.parentId));
      const turns = ordered.map(m => ({ ...mistralTurn(m, canvases), ...(tree ? { parent: known.has(m.parentId) ? m.parentId : null } : {}) }));
      return toConversation(mistral, { id, title: chat?.userTitle || chat?.generatedTitle || chat?.title, url: mistral.chatUrl(id),
        created: chat?.createdAt, updated: chat?.updatedAt, turns, raw: { chat, messages: messages.items, ...(canvases.length ? { canvases } : {}) } });
    }
  };

  // ---- Perplexity ----
  const PPLX = { "x-app-apiclient": "default", "x-app-apiversion": "2.18" };
  // Library query of the web app (a persisted GraphQL query), used when the REST list is gone.
  const PPLX_LIBRARY = ["LibraryItemsRelayQuery", "8494b32ea4c813b353e674c2781c82bda9f6b6473df887e1170f42da3f6ae9e0"];
  const PPLX_LIBRARY_NEXT = ["LibraryRecentItemsPaginationQuery", "7c317ae1b4fda72a9b8ec5bbcc4b8e5c11d868ee2ff3799427deaea1729d5507"];
  // The signed-in account is named in a header. Without it the list comes back empty rather than as an error.
  const pplxAccount = ctx => [storage(ctx, "pplx-active-account", "sessionStorage"), storage(ctx, "pplx-last-active-account"), cookie(ctx, "__Host-pplx-last-active-account")]
    .map(value => value.match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i)?.[0]).find(Boolean) || "";
  const pplxHeaders = ctx => { const account = pplxAccount(ctx); return { ...PPLX, ...(account ? { "x-pplx-account": account } : {}) }; };
  async function perplexityList(ctx) {
    return paged(ctx, async state => {
      const offset = state || 0;
      const data = await json(ctx, perplexity, "/rest/thread/list_ask_threads?version=2.18&source=default",
        { method: "POST", headers: pplxHeaders(ctx), body: { limit: 20, offset, ascending: false, search_term: "" } });
      if (!Array.isArray(data)) throw changed(ctx);
      if (!data.length && !offset && !pplxAccount(ctx)) throw new Error(ctx.t("errSignIn", ["Perplexity"]));
      return { items: data.map(t => item(t.slug || t.uuid, t.title || t.query_str, t.last_query_datetime)), state: data.length === 20 ? offset + 20 : null };
    });
  }
  async function perplexityLibrary(ctx) {
    const filter = { excludedSources: ["MCP"], includeFirstMessagePreview: false, includeSearchPreview: false, includeTemporary: null,
      itemTypes: ["THREAD"], searchTerm: null, sortOrder: "NEWEST", sources: null, statuses: null, threadTypes: null, viewerState: null };
    return paged(ctx, async cursor => {
      const [operationName, sha256Hash] = cursor ? PPLX_LIBRARY_NEXT : PPLX_LIBRARY;
      const data = await json(ctx, perplexity, "/api/graphql", { method: "POST", headers: pplxHeaders(ctx), body: { operationName,
        variables: cursor ? { count: 25, cursor, ...filter } : { includePins: true, ...filter }, extensions: { persistedQuery: { version: 1, sha256Hash } } } });
      const viewer = data.data?.viewer;
      const recent = viewer?.recentGroup?.items;
      if (data.errors?.length || !Array.isArray(recent?.edges)) throw changed(ctx);
      const items = [...list(viewer.pinnedGroup?.items?.edges), ...recent.edges].map(e => {
        const object = e.node?.object || {};
        return item(object.slug || object.entryId, e.node?.title || object.name, object.updatedAt || e.activityAt);
      });
      return { items, state: recent.pageInfo?.hasNextPage ? recent.pageInfo.endCursor : null };
    });
  }
  function perplexityTurns(entry, index) {
    const blocks = list(entry.blocks);
    const answerBlock = blocks.find(b => b.markdown_block && b.intended_usage === "ask_text") || blocks.find(b => b.markdown_block);
    const markdown = answerBlock?.markdown_block;
    let answer = markdown?.answer || list(markdown?.chunks).join("");
    let results = blocks.flatMap(b => list(b.web_result_block?.web_results || b.sources_mode_block?.web_results));
    if (!answer && typeof entry.text === "string") { // older shape: a JSON list of steps, or plain text
      try {
        const final = JSON.parse(entry.text).find(step => step.step_type === "FINAL");
        const content = JSON.parse(final.content.answer);
        answer = content.answer || "";
        if (!results.length) results = list(content.web_results);
      } catch { if (!entry.text.startsWith("[") && !entry.text.startsWith("{")) answer = entry.text; }
    }
    const cited = citations(answer, /\[(\d+)\](?!\()/g, ([, n]) => results[Number(n) - 1] || undefined);
    const id = entry.uuid || entry.backend_uuid || `p${index}`;
    const time = entry.updated_datetime || entry.entry_updated_datetime;
    return [
      { id: `${id}-q`, role: "user", time, text: entry.query_str || "" },
      { id: `${id}-a`, role: "assistant", time, model: entry.display_model, text: cited.text, references: cited.references, sources: results }
    ].filter(turn => turn.text.trim());
  }
  const perplexity = {
    key: "perplexity", name: "Perplexity", origins: ["https://www.perplexity.ai"],
    chatId: url => { const slug = url.pathname.match(/^\/(?:search|session)\/([^/]+)/)?.[1]; return slug && slug !== "new" ? slug : null; },
    // Chats have /session/<uuid> addresses; older readable slugs stay under /search/.
    chatUrl: id => `https://www.perplexity.ai/${/^[a-f0-9-]{36}$/i.test(id) ? "session" : "search"}/${id}`,
    async list(ctx) {
      try { return await perplexityList(ctx); }
      catch (error) {
        if (ctx.signal?.aborted) throw error;
        return perplexityLibrary(ctx);
      }
    },
    async load(ctx, id) {
      const entries = [];
      let metadata = {}, offset = 0;
      for (let page = 0; page < 200; page++) {
        const query = new URLSearchParams({ with_parent_info: "true", with_schematized_response: "true", version: "2.18", source: "default",
          limit: "50", offset: String(offset), from_first: String(page === 0) });
        for (const use of ["answer_modes", "search_result_widgets", "preserve_latex"]) query.append("supported_block_use_cases", use);
        const data = await json(ctx, perplexity, `/rest/thread/${encodeURIComponent(id)}?${query}`, { headers: pplxHeaders(ctx) });
        if (!Array.isArray(data.entries)) throw changed(ctx);
        entries.push(...data.entries);
        metadata = { ...data.thread_metadata, ...metadata };
        if (!data.has_next_page || !data.next_cursor || data.next_cursor === offset) break;
        offset = data.next_cursor;
      }
      const turns = entries.flatMap(perplexityTurns);
      if (!turns.length) throw changed(ctx);
      // Perplexity names a chat after the whole first question, which can be thousands of characters: the list cuts it at 200.
      const title = String(metadata.title || entries[0]?.thread_title || turns[0].text.slice(0, 80)).replace(/\s+/g, " ").trim().slice(0, 200);
      return toConversation(perplexity, { id, title, url: perplexity.chatUrl(id),
        created: metadata.created_at, turns, raw: { thread_metadata: metadata, entries } });
    }
  };

  const all = [claude, deepseek, grok, xgrok, qwen, mistral, perplexity];
  const byKey = Object.fromEntries(all.map(provider => [provider.key, provider]));

  const parse = href => { try { return new URL(href); } catch { return null; } };
  // The adapter for a tab address, or null. On x.com only the Grok pages count.
  function forUrl(href) {
    const url = parse(href);
    if (url?.protocol !== "https:") return null;
    return all.find(provider => provider.origins.some(origin => new URL(origin).hostname === url.hostname) && (!provider.matches || provider.matches(url))) || null;
  }
  function chatId(href) {
    const url = parse(href);
    return (url && forUrl(href)?.chatId(url)) || null;
  }
  // What the adapters may read from the page: its own storage and cookies.
  const pageEnv = () => ({
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    cookie: globalThis.document?.cookie,
    // Addresses the page has asked for, and its scripts (the request list is limited in size and can be cleared).
    resources: () => [...(globalThis.performance?.getEntriesByType?.("resource") || []).map(entry => entry.name),
      ...Array.from(globalThis.document?.scripts || [], script => script.src).filter(Boolean)]
  });

  const api = { all, byKey, forUrl, chatId, pageEnv, toConversation, citations, seconds };
  ns.providers = api;
  if (typeof module !== "undefined") module.exports = api;
})();
