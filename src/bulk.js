// Bulk capture metadata & researched candidate platform registry (P5.1–P5.3, P5.7–P5.12).
// DOM-independent so Node tests can verify capabilities, permission gating and offline importers.
(() => {
  const ns = globalThis.__csi ||= {};

  // ---- Bulk DOM capture support matrix (sites.js) ----
  const SITE_BULK = {
    gemini: {
      supported: true,
      mode: "dom_sidebar_navigate",
      origins: ["https://gemini.google.com"],
      constraints: "No public bulk API; reads sidebar /app/ links, navigates each chat in the active tab, requires foreground tab for scroll-to-load."
    },
    aimode: {
      supported: true,
      mode: "dom_links_navigate",
      origins: ["https://www.google.com"],
      constraints: "No public bulk API; reads a[href*='mtid='] history links on www.google.com, opens each URL in turn."
    },
    antigravity: {
      supported: true,
      mode: "dom_sidebar_click",
      origins: ["https://antigravity.google.com"],
      constraints: "No public web API; scrolls sidebar conversation rows, clicks each row inside the cross-origin frame, requires visible tab."
    }
  };

  // ---- Researched candidate platforms (P5.7–P5.12) ----
  // None of these have extra host_permissions added to manifest.json (minimal permissions policy).
  // Offline JSON importers are provided where platforms expose local/Drive JSON files.
  const CANDIDATES = {
    copilot: {
      key: "copilot",
      name: "Microsoft Copilot",
      origins: ["https://copilot.microsoft.com"],
      status: "research_only",
      liveSupport: false,
      reason: "No public consumer bulk API; Graph Interaction Export API is enterprise-only (AiEnterpriseInteraction.Read.All) and internal web routes use rotating session/anti-bot tokens.",
      sources: [
        "https://learn.microsoft.com/en-us/graph/api/aiinteractionhistory-getallenterpriseinteractions",
        "https://github.com/ganyuke/copilot-exporter"
      ]
    },
    aistudio: {
      key: "aistudio",
      name: "Google AI Studio",
      origins: ["https://aistudio.google.com"],
      status: "offline_json_only",
      liveSupport: false,
      reason: "Prompts are synced to Google Drive; live bulk listing requires Google Drive OAuth permissions not granted by this extension. Local Drive JSON exports can be converted via parseAiStudioJson().",
      sources: [
        "https://github.com/Sukarth/AI-studio-exporter",
        "https://github.com/imKeim/AI-Studio-Log-Converter"
      ]
    },
    poe: {
      key: "poe",
      name: "Poe",
      origins: ["https://poe.com"],
      status: "research_only",
      liveSupport: false,
      reason: "Official api.poe.com/v1 is for bot/model inference only, not historical web chat export; web UI relies on undocumented GraphQL and __NEXT_DATA__ payloads.",
      sources: [
        "https://github.com/cn-poe-community/poexport-extension",
        "https://github.com/KoriIku/poe-exporter"
      ]
    },
    huggingchat: {
      key: "huggingchat",
      name: "HuggingChat",
      origins: ["https://huggingface.co"],
      pathPrefix: "/chat",
      status: "research_only",
      liveSupport: false,
      reason: "Runs on open-source huggingface/chat-ui with no official consumer REST export API; adding host_permissions for all of huggingface.co is broader than minimal permissions.",
      sources: [
        "https://github.com/huggingface/chat-ui",
        "https://github.com/Soulter/hugging-chat-api"
      ]
    },
    openrouter: {
      key: "openrouter",
      name: "OpenRouter Chat",
      origins: ["https://openrouter.ai"],
      pathPrefix: "/chat",
      status: "offline_json_only",
      liveSupport: false,
      reason: "Local-first architecture stores chat history in browser IndexedDB rather than a server API. Exported local JSON backups can be converted via parseOpenRouterExport().",
      sources: [
        "https://openrouter.ai/chat",
        "https://github.com/OpenRouterTeam/openrouter-examples"
      ]
    },
    kimi: {
      key: "kimi",
      name: "Kimi",
      origins: ["https://kimi.moonshot.cn", "https://www.kimi.com", "https://kimi.com"],
      status: "research_only",
      liveSupport: false,
      reason: "Official Moonshot API is OpenAI-compatible inference only; consumer web UI requires session auth and infinite-scroll DOM capture with no granted host permission.",
      sources: [
        "https://platform.moonshot.cn/docs/api/chat",
        "https://github.com/topics/chat-export"
      ]
    }
  };

  function matchCandidateUrl(href) {
    let url;
    try { url = new URL(href); } catch { return null; }
    if (url.protocol !== "https:") return null;
    for (const candidate of Object.values(CANDIDATES)) {
      const originMatch = candidate.origins.some(o => new URL(o).hostname === url.hostname);
      if (!originMatch) continue;
      if (candidate.pathPrefix && !(url.pathname === candidate.pathPrefix || url.pathname.startsWith(candidate.pathPrefix + "/"))) continue;
      return candidate;
    }
    return null;
  }

  function hasHostPermission(origins, hostPermissions) {
    const list = Array.isArray(hostPermissions) ? hostPermissions : [];
    return origins.every(origin => {
      try {
        const host = new URL(origin).hostname;
        return list.some(pattern => pattern === `https://${host}/*` || pattern === `https://${host}/`);
      } catch {
        return false;
      }
    });
  }

  // ---- Offline JSON converters (no network, no extra permissions) ----
  function linearMapping(messages) {
    const mapping = {};
    let parent = null;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      const id = String(m.id || `m${i + 1}`);
      mapping[id] = {
        id, parent, children: [],
        message: {
          id,
          author: { role: m.role === "user" ? "user" : "assistant" },
          content: { content_type: "text", parts: [String(m.text || "")] },
          metadata: m.model ? { model_slug: String(m.model) } : {}
        }
      };
      if (parent) mapping[parent].children.push(id);
      parent = id;
    }
    return { mapping, current_node: parent };
  }

  // Parses a Google AI Studio exported prompt/chat JSON (Drive format: { chunkedPrompt: { chunks: [...] }, runSettings? }).
  function parseAiStudioJson(data, { title = "AI Studio Chat", id = "aistudio-local" } = {}) {
    const chunks = Array.isArray(data?.chunkedPrompt?.chunks) ? data.chunkedPrompt.chunks : null;
    if (!chunks) throw new Error("Invalid AI Studio JSON format: missing chunkedPrompt.chunks");
    const model = String(data?.runSettings?.model || "");
    const messages = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (!chunk || chunk.isThought) continue;
      const role = chunk.role === "user" ? "user" : chunk.role === "model" ? "assistant" : null;
      if (!role) continue;
      const text = typeof chunk.text === "string" ? chunk.text
        : Array.isArray(chunk.parts) ? chunk.parts.map(p => (p?.thought ? "" : p?.text || "")).join("") : "";
      if (!text.trim()) continue;
      messages.push({ id: `s${i + 1}`, role, text: text.trim(), model: role === "assistant" ? model : "" });
    }
    if (!messages.length) throw new Error("AI Studio JSON contains no exportable messages");
    const { mapping, current_node } = linearMapping(messages);
    return {
      conversation_id: String(id),
      title: String(data?.title || title),
      mapping,
      current_node,
      source: { name: "Google AI Studio", assistant: "Gemini", tag: "aistudio", url: "" }
    };
  }

  // Parses an OpenRouter local IndexedDB/JSON conversation export ({ id?, title?, messages: [{ role, content }] }).
  function parseOpenRouterExport(data) {
    const rawMessages = Array.isArray(data?.messages) ? data.messages : null;
    if (!rawMessages) throw new Error("Invalid OpenRouter JSON format: missing messages array");
    const messages = rawMessages
      .filter(m => m && (m.role === "user" || m.role === "assistant"))
      .map((m, i) => ({
        id: String(m.id || `or${i + 1}`),
        role: m.role,
        text: typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map(p => p?.text || "").join("") : "",
        model: m.role === "assistant" ? String(m.model || data.model || "") : ""
      }))
      .filter(m => m.text.trim());
    if (!messages.length) throw new Error("OpenRouter JSON contains no exportable messages");
    const { mapping, current_node } = linearMapping(messages);
    return {
      conversation_id: String(data.id || "openrouter-local"),
      title: String(data.title || "OpenRouter Chat"),
      mapping,
      current_node,
      source: { name: "OpenRouter Chat", assistant: "Assistant", tag: "openrouter", url: "" }
    };
  }

  function canInjectActiveTab(href, manifest) {
    let url;
    try { url = new URL(href); } catch { return { allowed: false, reason: "invalid_url" }; }
    if (url.protocol !== "https:") return { allowed: false, reason: "non_https" };
    const perms = Array.isArray(manifest?.permissions) ? manifest.permissions : [];
    const hosts = Array.isArray(manifest?.host_permissions) ? manifest.host_permissions : [];
    const optionalHosts = Array.isArray(manifest?.optional_host_permissions) ? manifest.optional_host_permissions : [];
    if (!perms.includes("scripting")) return { allowed: false, reason: "missing_scripting_permission" };
    if (perms.includes("activeTab")) return { allowed: true, reason: "activeTab" };
    if (hasHostPermission([url.origin], hosts)) return { allowed: true, reason: "host_permissions" };
    const matchOpt = optionalHosts.find(pattern => {
      const prefix = pattern.replace(/\*$/, "");
      return url.href.startsWith(prefix) || (prefix.endsWith("/") && url.href === prefix.slice(0, -1));
    });
    if (matchOpt) return { allowed: false, reason: "optional_permission_required", optionalOrigin: matchOpt };
    return { allowed: false, reason: "missing_host_permission_and_activeTab" };
  }

  async function requestCandidatePermission(href, permissionsApi) {
    const candidate = matchCandidateUrl(href);
    if (!candidate) return { granted: false, reason: "not_candidate" };
    const url = new URL(href);
    const originPattern = candidate.pathPrefix ? `${url.origin}${candidate.pathPrefix}/*` : `${url.origin}/*`;
    if (!permissionsApi?.request) return { granted: false, reason: "permissions_api_unavailable", originPattern };
    const granted = await permissionsApi.request({ origins: [originPattern] });
    return { granted: Boolean(granted), originPattern, candidate: candidate.key };
  }

  // Conservative visible-DOM reader for researched candidate sites (runs ONLY after user grants optional origin).
  const CANDIDATE_DOM_SELECTORS = {
    copilot: { user: '[data-content="user-message"]', assistant: '[data-content="ai-message"]' },
    aistudio: { user: 'ms-chat-turn [data-turn-role="User"]', assistant: 'ms-chat-turn [data-turn-role="Model"]' },
    poe: { user: '[class*="Message_humanMessageBubble"]', assistant: '[class*="Message_botMessageBubble"]' },
    huggingchat: { user: '[data-message-role="user"]', assistant: '[data-message-role="assistant"]' },
    openrouter: { user: '[data-role="user"]', assistant: '[data-role="assistant"]' },
    kimi: { user: '[class*="segment-user"]', assistant: '[class*="segment-assistant"]' }
  };

  function stableHash(text) {
    let a = 0x811c9dc5, b = 0x01000193;
    const s = String(text || "");
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
    }
    return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
  }

  function candidateOrigins(candidate) {
    return candidate.origins.map(origin => candidate.pathPrefix ? `${origin}${candidate.pathPrefix}/*` : `${origin}/*`);
  }

  async function requestCandidatePermissionByKey(key, permissionsApi) {
    const candidate = CANDIDATES[key];
    if (!candidate) return { granted: false, reason: "unknown_candidate" };
    const origins = candidateOrigins(candidate);
    if (!permissionsApi?.request) return { granted: false, reason: "permissions_api_unavailable", origins };
    const granted = await permissionsApi.request({ origins });
    return { granted: Boolean(granted), origins, candidate: candidate.key };
  }

  function readVisibleCandidateDom(doc, href) {
    const candidate = matchCandidateUrl(href);
    if (!candidate || !doc?.querySelectorAll) return null;
    const sel = CANDIDATE_DOM_SELECTORS[candidate.key];
    if (!sel) return null;
    const nodes = [...doc.querySelectorAll(`${sel.user}, ${sel.assistant}`)];
    const messages = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const isUser = typeof node.matches === "function" ? node.matches(sel.user) : false;
      const text = String(node.innerText || node.textContent || "").trim();
      if (!text) continue;
      messages.push({ id: `${candidate.key}-${i + 1}`, role: isUser ? "user" : "assistant", text });
    }
    if (!messages.length) return null;
    const { mapping, current_node } = linearMapping(messages);
    const idHash = stableHash(`${href}\n${messages.slice(0, 2).map(m => m.text.slice(0, 200)).join("\n")}`);
    return {
      conversation_id: `${candidate.key}-${idHash}`,
      title: String(doc.title || candidate.name).trim(),
      mapping,
      current_node,
      source: { name: candidate.name, assistant: candidate.name, tag: candidate.key, url: href }
    };
  }

  function validateExportOptions(options = {}, password = "", t = k => k, uiLang = "en") {
    const tr = uiLang.startsWith("tr");
    if (options.saveMode === "folder") {
      throw new Error(tr
        ? "Bu akışta klasör modu desteklenmez; ZIP/tek dosya modunu seç."
        : "Folder save mode is not supported for this flow; choose ZIP/single file mode.");
    }
    const rawFormats = Array.isArray(options.formats) ? options.formats : [];
    if (rawFormats.includes("pdf")) {
      throw new Error(tr
        ? "Bu akışta PDF yazdırma desteklenmez; PDF seçimini kaldır."
        : "PDF print is not supported for this flow; uncheck PDF.");
    }
    if (!rawFormats.length) throw new Error(t("errNoFormat"));
    const encrypted = Boolean(options.encrypted);
    if (encrypted && (typeof password !== "string" || password.length < 12)) {
      throw new Error(tr
        ? "Şifreleme için en az 12 karakterli parola gerekir."
        : "Encryption requires a password of at least 12 characters.");
    }
    return { rawFormats, encrypted };
  }

  async function packageConversation({ conversation, options = {}, password = "", core, zip, formats, t = k => k, uiLang = "en" }) {
    const tr = uiLang.startsWith("tr");
    const { rawFormats, encrypted } = validateExportOptions(options, password, t, uiLang);
    const maskedName = options.mask && formats?.mask ? formats.mask(String(options.fileName || "")) : String(options.fileName || "");
    const safeTags = options.mask && formats?.mask ? formats.mask(String(options.tags || "")) : String(options.tags || "");
    const result = await core.exportConversation({
      id: conversation.conversation_id,
      ctx: { client: null, t, lang: uiLang, status() {} },
      opts: { ...options, fileName: maskedName, tags: safeTags, formats: rawFormats, attachments: false, gallery: false },
      conversation
    });
    if (!result.entries?.length) {
      throw new Error(tr ? "Dışa aktarma boş çıktı üretti." : "Export produced no output files.");
    }
    const base = core.fileName(maskedName, {
      title: result.title,
      id: conversation.conversation_id,
      site: conversation.source.tag,
      date: new Date().toLocaleDateString("sv")
    });
    const isMultiFileExtra = rawFormats.length === 1 && ["code", "notion", "prompts"].includes(rawFormats[0]);
    if (encrypted) {
      const zipBlob = await zip.createZip(result.entries);
      const cipherBlob = await formats.crypt(new Uint8Array(await zipBlob.arrayBuffer()), password);
      const neutralId = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID().slice(0, 8) : "00000000";
      return { blob: cipherBlob, filename: `archive-${neutralId}.csi`, encrypted: true, entries: result.entries, conversation };
    }
    if (result.entries.length === 1 && !isMultiFileExtra) {
      const entry = result.entries[0];
      const extMatch = String(entry.name || "").match(/(\.[a-z0-9]+)$/i);
      const ext = extMatch ? extMatch[1] : `.${rawFormats[0]}`;
      return { blob: new Blob([entry.data], { type: "application/octet-stream" }), filename: `${base}${ext}`, encrypted: false, entries: result.entries, conversation };
    }
    const zipBlob = await zip.createZip(result.entries);
    return { blob: zipBlob, filename: `${base}.zip`, encrypted: false, entries: result.entries, conversation };
  }

  // End-to-end optional candidate capture: works even when tab.url is hidden before permission grant.
  async function exportCandidateConversation({ key, tabId, options = {}, password = "", permissionsApi, scriptingApi, core, zip, formats, t = k => k, uiLang = "en" }) {
    const tr = uiLang.startsWith("tr");
    const candidate = CANDIDATES[key];
    if (!candidate) throw new Error(tr ? "Geçersiz aday site seçimi." : "Invalid candidate site selection.");
    validateExportOptions(options, password, t, uiLang);
    if (tabId === undefined || tabId === null) throw new Error(t("errOpenChat"));
    const perm = await requestCandidatePermissionByKey(key, permissionsApi);
    if (!perm.granted) {
      throw new Error(tr
        ? `${candidate.name} için site izni verilmedi.`
        : `Permission denied for ${candidate.name}.`);
    }
    await scriptingApi.executeScript({ target: { tabId }, files: ["src/bulk.js"] });
    const [res] = await scriptingApi.executeScript({
      target: { tabId },
      func: expectedKey => {
        const b = globalThis.__csi?.bulk;
        if (!b) return { error: "missing_bulk" };
        const matched = b.matchCandidateUrl(location.href);
        if (!matched || matched.key !== expectedKey) {
          return { error: "wrong_origin_or_path", actual: location.href };
        }
        const conversation = b.readVisibleCandidateDom(document, location.href);
        if (!conversation) return { error: "no_visible_messages" };
        return { conversation };
      },
      args: [key]
    });
    const payload = res?.result;
    if (!payload || payload.error) {
      if (payload?.error === "wrong_origin_or_path") {
        throw new Error(tr
          ? `Açık sekme seçili ${candidate.name} adresiyle eşleşmiyor.`
          : `Active tab does not match the selected ${candidate.name} URL/path.`);
      }
      throw new Error(tr
        ? `${candidate.name} sayfasında okunabilir sohbet mesajı bulunamadı.`
        : `No readable chat messages found on the ${candidate.name} page.`);
    }
    return packageConversation({ conversation: payload.conversation, options, password, core, zip, formats, t, uiLang });
  }

  function parseLocalImport(data, fallbackName = "Imported Chat") {
    if (data && typeof data === "object") {
      if (Array.isArray(data?.chunkedPrompt?.chunks)) {
        return parseAiStudioJson(data, { title: data.title || fallbackName });
      }
      if (Array.isArray(data?.messages)) {
        return parseOpenRouterExport({ ...data, title: data.title || fallbackName });
      }
    }
    throw new Error("Unsupported JSON format. Expected Google AI Studio (chunkedPrompt.chunks) or OpenRouter (messages).");
  }

  // Shared local JSON import/export pipeline (used by sidepanel.js and tested directly in Node).
  async function exportLocalJson({ fileText, fileName = "import.json", options = {}, password = "", core, zip, formats, t = k => k, uiLang = "en" }) {
    validateExportOptions(options, password, t, uiLang);
    const data = JSON.parse(fileText);
    const conversation = parseLocalImport(data, String(fileName).replace(/\.json$/i, "") || "Imported Chat");
    return packageConversation({ conversation, options, password, core, zip, formats, t, uiLang });
  }

  // Creates a pre-registered waiter BEFORE startExport runs, preventing missed synchronous completions.
  function createTabExportWaiter({ tabId, jobId = null, signal, addListener, removeListener, sendCancel, timeoutMs = 120000 }) {
    let settled = false;
    let cleanup = () => {};
    let rejectFn = null;
    const promise = new Promise((resolve, reject) => {
      rejectFn = reject;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };
      const onMsg = (message, sender) => {
        if (message?.type !== "csi-progress" || sender?.tab?.id !== tabId) return;
        if (jobId && message.jobId !== jobId) return;
        if (message.state === "done" || message.state === "error" || message.state === "cancelled") {
          finish(resolve, {
            state: message.state,
            message: String(message.message || ""),
            failed: Array.isArray(message.failed) ? message.failed : []
          });
        }
      };
      const onAbort = () => {
        sendCancel?.(tabId);
        finish(reject, signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
      };
      const timer = setTimeout(() => {
        sendCancel?.(tabId);
        finish(reject, new Error("Export timed out waiting for tab completion"));
      }, timeoutMs);
      cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        removeListener(onMsg);
      };
      addListener(onMsg);
      if (signal?.aborted) {
        onAbort();
      } else {
        signal?.addEventListener("abort", onAbort, { once: true });
      }
    });
    const cancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectFn?.(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    };
    return { promise, cancel };
  }

  function waitForTabExport(opts) {
    return createTabExportWaiter(opts).promise;
  }

  // Sequential DOM-site bulk runner: binds to a fixed tabId, registers waiter BEFORE startExport, matches jobId.
  async function runSiteBulkExport({ tabId, frameId, kind, items, options, signal, chatFromTab, startExport, prepareWait, waitExport, onProgress }) {
    let doneCount = 0, failCount = 0;
    const failures = [];
    for (let i = 0; i < items.length; i++) {
      if (signal?.aborted) {
        return { state: "cancelled", doneCount, failCount, failures };
      }
      const item = items[i];
      const jobId = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `job-${i}-${Date.now()}`;
      onProgress?.("running", `${i + 1}/${items.length}: ${item.title || "Untitled"}`, i / items.length);
      let waiter = null;
      try {
        const transcript = await chatFromTab(tabId, frameId, item, kind);
        if (signal?.aborted) return { state: "cancelled", doneCount, failCount, failures };
        // Register listener BEFORE startExport so synchronous completions cannot be missed.
        waiter = prepareWait ? prepareWait(tabId, signal, jobId) : null;
        const started = await startExport(tabId, { ...options, scope: "current", transcript, jobId });
        if (!started?.started) {
          waiter?.cancel();
          waiter?.promise?.catch(() => {});
          throw new Error(started?.error || "Could not start export");
        }
        const outcome = waiter ? await waiter.promise : await waitExport(tabId, signal, jobId);
        if (outcome.state === "cancelled") {
          return { state: "cancelled", doneCount, failCount, failures };
        }
        if (outcome.state === "error" || outcome.failed?.length) {
          failCount++;
          failures.push({ id: item.id, error: outcome.message || "failed" });
        } else {
          doneCount++;
        }
      } catch (error) {
        waiter?.cancel();
        waiter?.promise?.catch(() => {});
        if (signal?.aborted || error?.name === "AbortError") {
          return { state: "cancelled", doneCount, failCount, failures };
        }
        failCount++;
        failures.push({ id: item.id, error: error?.message || "failed" });
      } finally {
        waiter?.cancel();
      }
    }
    const state = failCount && !doneCount ? "error" : "done";
    return { state, doneCount, failCount, failures };
  }

  const api = {
    SITE_BULK,
    CANDIDATES,
    CANDIDATE_DOM_SELECTORS,
    stableHash,
    candidateOrigins,
    matchCandidateUrl,
    hasHostPermission,
    canInjectActiveTab,
    requestCandidatePermission,
    requestCandidatePermissionByKey,
    readVisibleCandidateDom,
    validateExportOptions,
    packageConversation,
    exportCandidateConversation,
    parseAiStudioJson,
    parseOpenRouterExport,
    parseLocalImport,
    exportLocalJson,
    createTabExportWaiter,
    waitForTabExport,
    runSiteBulkExport
  };
  ns.bulk = api;
  if (typeof module !== "undefined") module.exports = api;
})();
