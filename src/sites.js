// Transcript capture for sites without a conversation API: Google AI Mode and Antigravity on the web.
// The visible conversation is read from the page and turned into the same "mapping" shape as a ChatGPT chat,
// so every output format works unchanged. Antigravity renders inside a cross-origin frame, so this file is
// injected into all frames; only the frame that holds the conversation answers.
// Both sites can change their markup without notice: the selectors below prefer data-* attributes over class names.
(() => {
  const ns = globalThis.__csi ||= {};

  const SOURCES = {
    aimode: { name: "AI Mode", assistant: "AI Mode", tag: "google-ai-mode" },
    antigravity: { name: "Antigravity", assistant: "Antigravity", tag: "antigravity" }
  };

  // "aimode" | "antigravity" | null for a tab URL.
  function kindOf(href) {
    let url;
    try { url = new URL(href); } catch { return null; }
    if (url.protocol !== "https:") return null;
    if (url.hostname === "antigravity.google.com") return "antigravity";
    if (url.hostname === "www.google.com" && url.pathname === "/search" && (url.searchParams.get("udm") === "50" || url.searchParams.has("mtid"))) return "aimode";
    return null;
  }

  // 16 hex characters; only used to give a conversation a stable ID.
  function hashId(text) {
    let a = 0x811c9dc5, b = 0x01000193;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
    }
    return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
  }

  // Appends a window of a scrolled list to what was collected so far, matching the overlap at the seam.
  function mergeWindow(list, window, keyOf = item => item) {
    for (let size = Math.min(list.length, window.length); size > 0; size--) {
      if (window.slice(0, size).every((item, i) => keyOf(item) === keyOf(list[list.length - size + i]))) return list.concat(window.slice(size));
    }
    const seen = new Set(list.map(keyOf));
    return list.concat(window.filter(item => !seen.has(keyOf(item))));
  }

  // messages: [{ id, role: "user"|"assistant", text, sources?: [{ url, title }] }]
  function toConversation(kind, { id, url, title, messages }) {
    const mapping = {};
    let parent = null;
    for (const message of messages) {
      mapping[message.id] = { id: message.id, parent, children: [], message: { id: message.id, author: { role: message.role },
        content: { content_type: "text", parts: [message.text] },
        metadata: message.sources?.length ? { search_result_groups: [{ entries: message.sources }] } : {} } };
      if (parent) mapping[parent].children.push(message.id);
      parent = message.id;
    }
    return { conversation_id: id, title, mapping, current_node: parent, source: { ...SOURCES[kind], url } };
  }

  // ---- Rendered HTML → Markdown ----
  const SKIP = new Set(["script", "style", "noscript", "template", "svg", "button", "input", "textarea", "select", "iframe"]);

  function hidden(element) {
    const style = element.ownerDocument.defaultView.getComputedStyle(element);
    return style.display === "none" || style.visibility === "hidden";
  }

  // Google wraps outgoing links in /url?q=…; the real target is kept.
  function linkTarget(href) {
    let url;
    try { url = new URL(href); } catch { return null; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (/(^|\.)google\.com$/.test(url.hostname) && url.pathname === "/url") return linkTarget(url.searchParams.get("q") || url.searchParams.get("url"));
    return url.href;
  }
  const markdownUrl = url => url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");

  const fence = (text, lang) => {
    const ticks = "`".repeat(Math.max(3, ...(text.match(/`+/g) || []).map(run => run.length + 1)));
    return `${ticks}${lang}\n${text.replace(/\n+$/, "")}\n${ticks}`;
  };

  const classLang = element => (element?.className?.toString().match(/language-([\w+#.-]+)/) || [])[1] || "";

  // A code block is often wrapped with a header that holds the language name and a copy button.
  function wrappedCode(element) {
    const pres = element.querySelectorAll("pre");
    if (pres.length !== 1) return null;
    // Prose next to a code block is content, not a header.
    if (element.querySelector("p, ul, ol, table, blockquote, h1, h2, h3, h4, h5, h6, [role=heading]")) return null;
    const rest = element.cloneNode(true);
    rest.querySelectorAll("pre, button, svg, style, script").forEach(node => node.remove());
    const label = rest.textContent.trim();
    if (label && !/^[A-Za-z][\w+#. -]{0,20}$/.test(label)) return null;
    return { pre: pres[0], label: label.split(/\s+/)[0].toLowerCase() };
  }

  function toMarkdown(root) {
    const blocks = []; // finished blocks are swapped for tokens so whitespace cleanup cannot touch them
    const keep = text => `\u0001${blocks.push(text) - 1}\u0001`;
    const block = text => `\n\n${text}\n\n`;
    const tidy = text => text.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/ {2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    const restore = text => text.replace(/\u0001(\d+)\u0001/g, (_, n) => restore(blocks[n]));
    const codeText = element => (element.innerText || element.textContent || "").replace(/\u0001/g, "");

    function pre(element, label = "") {
      const code = element.querySelector("code");
      return block(keep(fence(codeText(code || element), classLang(code) || classLang(element) || label)));
    }
    function wrap(mark, text) {
      const inner = text.trim();
      if (!inner) return text;
      return `${text.match(/^\s*/)[0]}${mark}${inner}${mark}${text.match(/\s*$/)[0]}`;
    }
    function list(element, ordered) {
      let number = Number(element.getAttribute("start")) || 1;
      const items = [...element.children].filter(child => child.tagName === "LI" && !hidden(child)).map(li => {
        const marker = ordered ? `${number++}. ` : "- ";
        const box = li.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
        const check = box ? `[${box.checked ? "x" : " "}] ` : "";
        const body = restore(tidy(children(li))).replace(/\n{2,}/g, "\n");
        return `${marker}${check}${body.replace(/\n/g, `\n${" ".repeat(marker.length)}`)}`;
      });
      return items.length ? block(keep(items.join("\n"))) : "";
    }
    function table(element) {
      const rows = [...element.querySelectorAll("tr")].map(tr => [...tr.children].map(cell => restore(tidy(children(cell))).replace(/\n+/g, " ").replace(/\|/g, "\\|")));
      if (!rows.length) return "";
      const columns = Math.max(...rows.map(row => row.length));
      const line = row => `| ${Array.from({ length: columns }, (_, i) => row[i] || "").join(" | ")} |`;
      return block(keep([line(rows[0]), `|${" --- |".repeat(columns)}`, ...rows.slice(1).map(line)].join("\n")));
    }
    const children = element => [...element.childNodes].map(walk).join("");

    function walk(node) {
      if (node.nodeType === 3) return node.nodeValue.replace(/\u0001/g, "").replace(/\s+/g, " ");
      if (node.nodeType !== 1) return "";
      const element = node;
      const tag = element.tagName.toLowerCase();
      if (element.classList.contains("katex-display") || element.classList.contains("katex") || tag === "math") {
        const tex = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
        if (tex) return element.classList.contains("katex-display") || element.getAttribute("display") === "block" ? block(keep(`\\[${tex}\\]`)) : keep(`\\(${tex}\\)`);
      }
      if (SKIP.has(tag) || element.getAttribute("aria-hidden") === "true" || hidden(element)) return "";
      const heading = /^h[1-6]$/.test(tag) ? Number(tag[1]) : element.getAttribute("role") === "heading" ? Number(element.getAttribute("aria-level")) || 3 : 0;
      if (heading) {
        const text = tidy(children(element)).replace(/\n+/g, " ");
        return text ? block(`${"#".repeat(Math.min(heading, 6))} ${text}`) : "";
      }
      switch (tag) {
        case "pre": return pre(element);
        case "code": return keep(`\`${element.textContent}\``);
        case "strong": case "b": return wrap("**", children(element));
        case "em": case "i": return wrap("*", children(element));
        case "del": case "s": return wrap("~~", children(element));
        case "br": return "\n";
        case "hr": return block("---");
        case "ul": return list(element, false);
        case "ol": return list(element, true);
        case "table": return table(element);
        case "blockquote": {
          const text = restore(tidy(children(element)));
          return text ? block(keep(text.split("\n").map(line => `> ${line}`).join("\n"))) : "";
        }
        case "a": {
          const text = tidy(children(element)).replace(/\n+/g, " ");
          const url = linkTarget(element.href);
          return url && text ? `[${text.replace(/([[\]])/g, "\\$1")}](${markdownUrl(url)})` : text;
        }
        case "img": {
          if (element.width > 0 && element.width < 40) return ""; // icons and favicons
          const alt = (element.alt || "").replace(/[[\]\n]/g, " ").trim();
          const url = linkTarget(element.src);
          return url ? `![${alt}](${markdownUrl(url)})` : alt ? `*[${alt}]*` : "";
        }
      }
      const code = tag === "div" && wrappedCode(element);
      if (code) return pre(code.pre, code.label);
      const display = element.ownerDocument.defaultView.getComputedStyle(element).display;
      const inline = display.startsWith("inline") || display === "contents" || display === "ruby";
      return inline ? children(element) : block(children(element));
    }

    return restore(tidy(walk(root))).trim();
  }

  const unique = items => [...new Map(items.map(item => [item.url, item])).values()];
  const outermost = (elements, selector) => elements.filter(element => !element.parentElement?.closest(selector));

  // ---- Google AI Mode ----
  function aiModeSources(turn) {
    return unique([...turn.querySelectorAll("a[href]")].map(a => {
      const url = linkTarget(a.href);
      if (!url || /^https?:\/\/(www\.)?google\.com\//.test(url)) return null;
      const title = (a.getAttribute("aria-label") || a.textContent || "").replace(/\s+/g, " ").trim();
      return { url, title: title || new URL(url).hostname };
    }).filter(Boolean));
  }

  // The question as typed; the screen-reader heading ("You said: …") is the fallback.
  function aiModeQuestion(turn, answer) {
    const outside = selector => [...turn.querySelectorAll(selector)].filter(element => !answer?.contains(element));
    for (const element of [...outside('span[role="heading"]'), ...outside('[data-rfsp] span[tabindex="-1"]')]) {
      const text = element.textContent.trim();
      if (text) return text;
    }
    const heading = outside("h1, h2, h3")[0]?.textContent.trim() || "";
    return heading.replace(/^[^:："«“]{0,40}[:：]\s*/, "").replace(/^["«“](.*)["»”]$/s, "$1").trim();
  }

  function captureAiMode(doc, href) {
    const root = doc.querySelector('[data-xid="aim-mars-turn-root"]') || doc.body;
    let turns = [...root.querySelectorAll('[data-scope-id="turn"]')];
    if (!turns.length) turns = [...root.querySelectorAll('[data-subtree="aimc"]')];
    const messages = [];
    let answered = false;
    turns.forEach((turn, index) => {
      const answer = turn.matches('[data-subtree="aimc"]') ? turn : turn.querySelector('[data-subtree="aimc"]');
      const column = turn.querySelector('[data-container-id="main-col"]') || answer;
      let bodies = column ? [...column.querySelectorAll(":scope > [data-container-id]")] : [];
      if (!bodies.length && column) bodies = [column];
      const text = bodies.map(body => {
        if (body !== answer) return toMarkdown(body);
        // No inner column: drop only the screen-reader heading ("AI Mode reply for …").
        const title = body.querySelector(":scope > h2, :scope > h3")?.textContent.trim();
        const markdown = toMarkdown(body);
        return title ? markdown.replace(`### ${title}`, "").replace(`## ${title}`, "").trim() : markdown;
      }).filter(Boolean).join("\n\n");
      let question = aiModeQuestion(turn, answer);
      if (!question && index === 0) question = new URL(href).searchParams.get("q") || "";
      if (question) messages.push({ id: `t${index + 1}-q`, role: "user", text: question });
      if (text) {
        answered = true;
        messages.push({ id: `t${index + 1}-a`, role: "assistant", text, sources: aiModeSources(turn) });
      }
    });
    if (!answered) return null;
    const first = messages.find(message => message.role === "user")?.text || "AI Mode";
    const id = hashId(messages.slice(0, 2).map(message => message.text.slice(0, 200)).join("\n"));
    return toConversation("aimode", { id, url: href, title: first.replace(/\s+/g, " ").slice(0, 80), messages });
  }

  // ---- Antigravity ----
  const USER_STEP = '[data-testid="user-input-step"], [data-testid="user-message-bubble"]';
  const AGENT_TEXT = '[data-testid="planner-response-text"], [data-markdown-root]';
  const STEP = `${USER_STEP}, [data-testid="agent-response"], [data-testid="planner-response-text"]`;
  const NOT_ANSWER = '[data-testid="thinking-collapsible-content"], [data-testid="thought-content"], [data-testid="turn-cards-container"]';

  // What is mounted right now, in page order.
  function antigravitySteps(view, keys) {
    return outermost([...view.querySelectorAll(STEP)], STEP).map(element => {
      const role = element.matches(USER_STEP) ? "user" : "assistant";
      const holder = element.closest("[data-step-index]");
      const index = holder && view.contains(holder) ? Number(holder.getAttribute("data-step-index")) : null;
      const parts = [];
      if (role === "user") {
        const content = element.querySelector('[data-testid="user-message-content"]') || element.querySelector(".whitespace-pre-wrap");
        const text = content ? content.innerText.trim() : toMarkdown(element);
        if (text) parts.push(new Map([[0, text]]));
      } else {
        const roots = element.matches(AGENT_TEXT) ? [element] : outermost([...element.querySelectorAll(AGENT_TEXT)], AGENT_TEXT);
        for (const root of roots.filter(node => !node.closest(NOT_ANSWER))) {
          // Long answers are virtualized block by block; blocks are collected by their index.
          const chunks = [...root.querySelectorAll("[data-markdown-block-index]")];
          parts.push(new Map(chunks.length
            ? chunks.map(chunk => [Number(chunk.dataset.markdownBlockIndex), toMarkdown(chunk)])
            : [[0, toMarkdown(root)]]));
        }
      }
      const text = parts.flatMap(part => [...part.values()]).join("\n\n");
      if (!text.trim()) return null;
      if (!keys.has(element)) keys.set(element, `${role}-${hashId(text)}`);
      return { role, index: Number.isInteger(index) ? index : null, key: keys.get(element), parts };
    }).filter(Boolean);
  }

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  // The list is virtualized and older messages load when scrolled up, so it is read by scrolling through it.
  async function antigravityHistory(view, { pause = 150, loadPause = 500, maxLoads = 80 } = {}) {
    const keys = new WeakMap();
    const indexed = new Map();
    let list = [];
    const collect = () => {
      const found = antigravitySteps(view, keys);
      for (const step of found) {
        if (step.index === null) continue;
        const id = `${step.role}-${step.index}`;
        const known = indexed.get(id);
        if (!known) indexed.set(id, step);
        else step.parts.forEach((part, i) => { known.parts[i] ||= new Map(); for (const [k, v] of part) known.parts[i].set(k, v); });
      }
      list = mergeWindow(list, found.filter(step => step.index === null), step => step.key);
    };
    const viewport = view.querySelector('[data-testid="autoscroll-viewport"]');
    // Chrome sends no scroll events to a background tab, so the list would silently stay partial there.
    const shown = () => view.ownerDocument.visibilityState !== "hidden";
    if (!viewport) collect();
    else {
      const original = viewport.scrollTop;
      let complete = false, stable = 0;
      for (let load = 0, height = -1; load < maxLoads && !complete && shown(); load++) {
        // Already at the top, setting 0 again fires no scroll event, so older messages would never be requested.
        if (viewport.scrollTop === 0) { viewport.scrollTop = viewport.clientHeight; await wait(pause); }
        viewport.scrollTop = 0;
        await wait(loadPause);
        const loading = view.querySelector('[data-testid="hidden-slice-loading"]');
        stable = viewport.scrollHeight === height && !loading && viewport.scrollTop === 0 ? stable + 1 : 0;
        height = viewport.scrollHeight;
        complete = stable >= 2;
      }
      if (!complete || !shown()) return { incomplete: true };
      collect();
      for (let i = 0; i < 3000 && shown() && viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 2; i++) {
        const before = viewport.scrollTop;
        viewport.scrollTop = before + Math.max(100, viewport.clientHeight * 0.6);
        await wait(pause);
        collect();
        if (viewport.scrollTop <= before) break;
      }
      viewport.scrollTop = original;
      if (!shown()) return { incomplete: true };
    }
    const steps = [...[...indexed.values()].sort((a, b) => a.index - b.index), ...list];
    return { steps };
  }

  async function captureAntigravity(doc, href, options) {
    const view = [...doc.querySelectorAll('[data-testid="conversation-view"]')].find(element => element.getClientRects().length);
    if (!view) return null;
    const { steps, incomplete } = await antigravityHistory(view, options);
    if (incomplete) return { incomplete: true };
    const messages = [];
    for (const step of steps) {
      const text = step.parts.flatMap(part => [...part].sort((a, b) => a[0] - b[0]).map(entry => entry[1])).filter(Boolean).join("\n\n");
      const last = messages.at(-1);
      // One turn can be split into several answer steps between tool calls.
      if (step.role === "assistant" && last?.role === "assistant") last.text += `\n\n${text}`;
      else messages.push({ id: `m${messages.length + 1}`, role: step.role, text });
    }
    if (!messages.length) return null;
    const uuid = new URL(href).pathname.match(/\/c\/([a-f0-9-]{36})/i)?.[1] || view.getAttribute("data-cascade-id") || "";
    const first = messages.find(message => message.role === "user")?.text || messages[0].text;
    const page = doc.title.replace(/\s*[-–—|]\s*Antigravity\s*$/i, "").trim();
    const selected = doc.querySelector('[data-testid="conversation-row-sidebar"][data-selected="true"]')?.innerText.split("\n")[0].trim();
    const title = (!/^antigravity$/i.test(page) && page) || selected || first.replace(/\s+/g, " ").slice(0, 80);
    const id = /^[\w-]{8,80}$/.test(uuid) ? uuid : hashId(first);
    return toConversation("antigravity", { id, title, messages, url: /^[a-f0-9-]{36}$/i.test(id) ? `https://antigravity.google.com/c/${id}` : "https://antigravity.google.com/" });
  }

  // ---- Chat history (for "All chats" / "Choose chats") ----
  const ROW = '[data-testid="conversation-row-sidebar"]';
  const firstLine = element => (element.innerText || element.textContent || "").trim().split("\n")[0].trim();

  function rowId(row) {
    for (const node of [row, ...row.querySelectorAll("*"), row.closest("a[href]")].filter(Boolean)) {
      const link = node.getAttribute("href")?.match(/\/c\/([a-f0-9-]{36})/i)?.[1];
      const id = link || node.getAttribute("data-conversation-id") || node.getAttribute("data-cascade-id");
      if (id && /^[\w-]{8,80}$/.test(id)) return id;
    }
    return "";
  }

  function scroller(element) {
    const view = element.ownerDocument.defaultView;
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(view.getComputedStyle(node).overflowY)) return node;
    }
    return null;
  }

  // Reads the sidebar from top to bottom; the list may be virtualized or load more at the end.
  // Returns [{ id, title }]. Rows without an ID in the page are identified by title and position among equal titles.
  // With "wanted", stops at that chat and returns its row element instead.
  async function antigravityRows(doc, { pause = 250, wanted = null } = {}) {
    const rows = () => [...doc.querySelectorAll(ROW)];
    if (!rows().length) return null;
    const box = scroller(rows()[0]);
    const original = box?.scrollTop;
    if (box) { box.scrollTop = 0; await wait(pause); }
    let list = [];
    for (let i = 0, stable = 0; i < 2000; i++) {
      const found = rows().map(row => ({ id: rowId(row), title: firstLine(row), row }));
      const before = list.length;
      list = mergeWindow(list, found, item => item.id || item.title);
      const seen = new Map();
      for (const item of list) {
        const nth = seen.get(item.title) || 0;
        seen.set(item.title, nth + 1);
        item.key = item.id || `${hashId(item.title)}-${nth}`;
      }
      const match = wanted && list.find(item => item.key === wanted && item.row.isConnected && firstLine(item.row) === item.title);
      if (match) return match.row;
      if (!box) break;
      const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
      stable = atEnd && list.length === before ? stable + 1 : 0;
      if (stable >= 3) break;
      box.scrollTop += Math.max(60, box.clientHeight * 0.7);
      await wait(pause);
    }
    if (box) box.scrollTop = original;
    return wanted ? null : list.map(item => ({ id: item.key, title: item.title }));
  }

  // AI Mode threads are read from the history links on the page; each one is opened by its address.
  function aiModeThreads(doc) {
    const threads = new Map();
    for (const a of doc.querySelectorAll('a[href*="mtid="]')) {
      let url;
      try { url = new URL(a.href); } catch { continue; }
      const id = url.searchParams.get("mtid")?.replace(/[^\w-]/g, "").slice(0, 80);
      const title = (a.getAttribute("aria-label") || firstLine(a)).replace(/\s+/g, " ").trim().slice(0, 120);
      if (id && title && url.hostname === "www.google.com" && !threads.has(id)) threads.set(id, { id, title, url: url.href });
    }
    return [...threads.values()];
  }

  // Runs in every frame. null: no history in this frame.
  async function list() {
    const items = location.hostname === "www.google.com" ? aiModeThreads(document) : await antigravityRows(document);
    return items?.length ? items : null;
  }

  // Selects a chat in the Antigravity sidebar and waits until the conversation area shows it.
  async function openChat(doc, id, { pause = 300, maxWaits = 40 } = {}) {
    const row = await antigravityRows(doc, { wanted: id });
    if (!row) return false;
    const shownText = () => [...doc.querySelectorAll('[data-testid="conversation-view"]')]
      .filter(view => view.getClientRects().length)
      .map(view => view.querySelector(STEP) ? view.textContent : "").join("");
    const selected = () => row.getAttribute("data-selected") === "true";
    const marked = row.hasAttribute("data-selected");
    const before = shownText();
    if (selected() && before) return true;
    row.click();
    for (let i = 0, last = "", stable = 0; i < maxWaits; i++) {
      await wait(pause);
      const text = shownText();
      // Without a selection mark, only a change of the shown text proves that the chat was switched.
      const switched = text && (marked ? selected() && (text !== before || i > 5) : text !== before);
      stable = switched && text === last ? stable + 1 : 0;
      last = text;
      if (stable >= 2) return true;
    }
    return false;
  }

  // Extension pages only: the history of a tab, as { frameId, items }.
  async function listFromTab(tabId, t) {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["src/sites.js"] });
    const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => globalThis.__csi.sites.list() });
    const best = results.filter(entry => entry.result).sort((a, b) => b.result.length - a.result.length)[0];
    if (!best) throw new Error(t("errNoSiteList"));
    return { frameId: best.frameId, items: best.result };
  }

  function loadPage(tabId, url) {
    return new Promise((resolve, reject) => {
      const done = error => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); error ? reject(error) : resolve(); };
      const listener = (id, change) => { if (id === tabId && change.status === "complete") done(); };
      const timer = setTimeout(() => done(new Error("timeout")), 30000);
      chrome.tabs.onUpdated.addListener(listener);
      chrome.tabs.update(tabId, { url }).catch(done);
    });
  }

  // Extension pages only: opens one history entry in the tab and captures it.
  async function chatFromTab(tabId, frameId, item, t) {
    if (item.url) {
      await loadPage(tabId, item.url);
      // The answer is rendered after the page has loaded; read until two reads in a row agree.
      let previous = "", failure;
      for (let i = 0; i < 20; i++) {
        await wait(700);
        try {
          const conversation = await fromTab(tabId, t);
          const text = JSON.stringify(conversation.mapping);
          if (text === previous) return { ...conversation, conversation_id: item.id, title: item.title };
          previous = text;
        } catch (error) { failure = error; }
      }
      throw failure || new Error(t("errNoTranscript"));
    }
    const target = { tabId, frameIds: [frameId] };
    const [opened] = await chrome.scripting.executeScript({ target, func: id => globalThis.__csi.sites.openChat(document, id), args: [item.id] });
    if (!opened?.result) throw new Error(t("errSiteOpen"));
    const conversation = await fromTab(tabId, t);
    return { ...conversation, conversation_id: item.id, title: item.title || conversation.title };
  }

  // Runs in every frame of the tab. null: this frame has no conversation.
  async function capture(options) {
    try {
      const found = location.hostname === "www.google.com"
        ? captureAiMode(document, location.href)
        : await captureAntigravity(document, location.href, options);
      if (!found) return null;
      return found.incomplete ? { incomplete: true } : { conversation: found };
    } catch (error) {
      return { error: error.message };
    }
  }

  // Extension pages only (side panel, service worker): captures the conversation of a tab.
  async function fromTab(tabId, t) {
    const target = { tabId, allFrames: true };
    await chrome.scripting.executeScript({ target, files: ["src/sites.js"] });
    const results = (await chrome.scripting.executeScript({ target, func: () => globalThis.__csi.sites.capture() })).map(entry => entry.result).filter(Boolean);
    const size = result => Object.keys(result.conversation.mapping).length;
    const best = results.filter(result => result.conversation).sort((a, b) => size(b) - size(a))[0];
    if (best) return best.conversation;
    if (results.some(result => result.incomplete)) throw new Error(t("errTranscriptIncomplete"));
    throw new Error(results.find(result => result.error)?.error || t("errNoTranscript"));
  }

  const api = { kindOf, hashId, mergeWindow, toConversation, toMarkdown, captureAiMode, captureAntigravity, capture, fromTab,
    antigravityRows, aiModeThreads, list, openChat, listFromTab, chatFromTab };
  ns.sites = api;
  if (typeof module !== "undefined") module.exports = api;
})();
