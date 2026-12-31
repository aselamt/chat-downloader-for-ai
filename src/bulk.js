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

  const api = {
    SITE_BULK,
    CANDIDATES,
    matchCandidateUrl,
    hasHostPermission,
    parseAiStudioJson,
    parseOpenRouterExport
  };
  ns.bulk = api;
  if (typeof module !== "undefined") module.exports = api;
})();
