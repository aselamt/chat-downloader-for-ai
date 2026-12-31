// Injected into the chat tab: chat/message lists, the status panel and the export flow.
// Progress is reported to the side panel by message; the panel can stop it with "csi-cancel". For PDF the print page
// goes to the background; in "Save to a folder" mode files go to the side panel (csi-folder port).
// The file runs again on every injection, so it uses an IIFE instead of top-level const/let.
(() => {
  const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;
  const UUID = /^[a-f0-9-]{36}$/i;
  const MESSAGE_ID = /^[\w-]{1,200}$/;
  const CHAT_ID = /^[\w.~%-]{1,200}$/; // other sites: UUIDs, numbers or readable slugs

  // The adapter of the site this tab is on (providers.js), or null on chatgpt.com.
  const siteProvider = () => globalThis.__csi?.providers?.forUrl(location.href) || null;

  function providerContext(provider, core, extra = {}) {
    return { client: core.createClient({ origin: location.origin, signal: extra.signal }), t, status() {}, provider,
      env: globalThis.__csi.providers.pageEnv(), ...extra };
  }

  function pageInfo() {
    return {
      chat: location.pathname.match(/\/c\/([a-f0-9-]{36})(?:\/|$)/i)?.[1] || null,
      share: location.pathname.match(/\/share\/(?:e\/)?([a-f0-9-]{36})(?:\/|$)/i)?.[1] || null
    };
  }

  // Without a session, shared links can still be tried (optional = true).
  async function sessionToken(signal, optional = false) {
    try {
      const response = await fetch("/api/auth/session", { credentials: "same-origin", signal });
      if (!response.ok) throw new Error(`${t("errSession")}: HTTP ${response.status}`);
      const session = await response.json();
      if (!session.accessToken) throw new Error(t("errNoToken"));
      return session.accessToken;
    } catch (error) {
      if (optional && !signal?.aborted) return null;
      throw error;
    }
  }

  // ---- Fallback for shared pages: converts the messages on screen to Markdown ----
  function domToMarkdown(root) {
    const walk = node => {
      if (node.nodeType === 3) return node.nodeValue;
      if (node.nodeType !== 1) return "";
      const element = node;
      const tag = element.tagName.toLowerCase();
      const kids = () => [...element.childNodes].map(walk).join("");
      if (element.classList.contains("katex-display") || element.classList.contains("katex")) {
        const tex = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent || "";
        return element.classList.contains("katex-display") ? `\n\n\\[${tex}\\]\n\n` : `\\(${tex}\\)`;
      }
      switch (tag) {
        case "button": case "svg": case "style": case "script": return "";
        case "pre": {
          const code = element.querySelector("code");
          const lang = (code?.className.match(/language-([\w+#.-]+)/) || [])[1] || "";
          const text = (code || element).textContent.replace(/\n$/, "");
          const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) || []).map(run => run.length + 1)));
          return `\n\n${fence}${lang}\n${text}\n${fence}\n\n`;
        }
        case "code": return `\`${element.textContent}\``;
        case "strong": case "b": return `**${kids()}**`;
        case "em": case "i": return `*${kids()}*`;
        case "del": case "s": return `~~${kids()}~~`;
        case "a": return `[${kids()}](${element.href})`;
        case "img": return `![${element.alt || ""}](${element.src})`;
        case "br": return "\n";
        case "hr": return "\n\n---\n\n";
        case "p": return `\n\n${kids()}\n\n`;
        case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": return `\n\n${"#".repeat(Number(tag[1]))} ${kids().trim()}\n\n`;
        case "blockquote": return `\n\n${kids().trim().split("\n").map(line => `> ${line}`).join("\n")}\n\n`;
        case "ul": case "ol": {
          const items = [...element.children].filter(child => child.tagName === "LI");
          return `\n\n${items.map((li, i) => `${tag === "ol" ? `${i + 1}.` : "-"} ${walk(li).trim().replace(/\n+/g, "\n   ")}`).join("\n")}\n\n`;
        }
        case "table": {
          const rows = [...element.querySelectorAll("tr")].map(tr => `| ${[...tr.children].map(cell => walk(cell).trim().replace(/\|/g, "\\|").replace(/\n+/g, " ")).join(" | ")} |`);
          if (!rows.length) return "";
          const columns = element.querySelector("tr")?.children.length || 1;
          return `\n\n${[rows[0], `|${" --- |".repeat(columns)}`, ...rows.slice(1)].join("\n")}\n\n`;
        }
        default: return kids();
      }
    };
    return walk(root).replace(/\n{3,}/g, "\n\n").trim();
  }

  function conversationFromDom() {
    const elements = [...document.querySelectorAll("[data-message-author-role]")];
    if (!elements.length) return null;
    const mapping = {};
    let parent = null;
    elements.forEach((element, index) => {
      const role = element.getAttribute("data-message-author-role");
      if (!["user", "assistant"].includes(role)) return;
      const id = element.getAttribute("data-message-id") || `dom-${index}`;
      const body = element.querySelector(".markdown") || element.querySelector(".whitespace-pre-wrap") || element;
      const text = role === "assistant" ? domToMarkdown(body) : body.innerText.trim();
      mapping[id] = { id, parent, children: [], message: { id, author: { role }, content: { content_type: "text", parts: [text] }, metadata: {} } };
      if (parent) mapping[parent].children.push(id);
      parent = id;
    });
    const title = document.title.replace(/^ChatGPT\s*[-–—|]\s*/i, "").trim();
    return parent ? { title, mapping, current_node: parent } : null;
  }

  // ---- Lists for the side panel ----
  globalThis.chatGPTListConversations = async function listForPanel() {
    try {
      const { core } = globalThis.__csi || {};
      if (!core) throw new Error(t("errInternal"));
      const provider = siteProvider();
      if (!provider && location.hostname !== "chatgpt.com") throw new Error(t("errWrongSite"));
      const ctx = provider ? providerContext(provider, core)
        : { client: core.createClient({ origin: location.origin, token: await sessionToken() }), t, status() {} };
      const items = await core.listConversations(ctx);
      return { ok: true, items: items.map(item => ({ id: String(item.id), title: String(item.title || ""), update_time: String(item.update_time || ""),
        archived: Boolean(item.archived), project: item.project ? String(item.project) : "", gpt: Boolean(item.gpt) })) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  };

  globalThis.chatGPTListMessages = async function listMessagesForPanel(conversationId) {
    try {
      const { core } = globalThis.__csi || {};
      if (!core) throw new Error(t("errInternal"));
      const provider = siteProvider();
      if (provider) {
        const id = CHAT_ID.test(conversationId || "") ? conversationId : globalThis.__csi.providers.chatId(location.href);
        if (!id) throw new Error(t("errNoChat"));
        return { ok: true, ...(await core.listMessages(providerContext(provider, core), id, { url: location.href })) };
      }
      const page = pageInfo();
      const id = UUID.test(conversationId || "") ? conversationId : page.chat || page.share;
      if (!id) throw new Error(t("errNoChat"));
      const share = !page.chat && id === page.share;
      const client = core.createClient({ origin: location.origin, token: await sessionToken(undefined, share) });
      const ctx = { client, t, status() {} };
      try {
        return { ok: true, ...(await core.listMessages(ctx, id, { share })) };
      } catch (error) {
        const fallback = share && conversationFromDom();
        if (!fallback) throw error;
        const doc = globalThis.__csi.render.buildDocument(fallback, { t, report: { attachments: [] }, includeSteps: false, id });
        return { ok: true, title: doc.title, items: globalThis.__csi.render.messageSummaries(doc) };
      }
    } catch (error) {
      return { ok: false, error: error.message };
    }
  };

  const toBase64 = bytes => {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  };
  const IMAGE_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

  globalThis.chatGPTExporter = function startExport(options) {
    const { core, zip, render } = globalThis.__csi || {};
    if (!core || !zip || !render || !globalThis.__csi.docx || !globalThis.__csi.markdown) return { started: false, error: t("errInternal") };
    if (globalThis.chatGPTExportRunning) return { started: false, error: t("errRunning") };

    // A conversation that sites.js read from the page (Google AI Mode, Antigravity, Gemini).
    const transcript = options?.transcript?.source && options.transcript.mapping ? options.transcript : null;
    const provider = transcript ? null : siteProvider();
    const idPattern = provider ? CHAT_ID : UUID;
    const opts = {
      tags: String(options.tags || "").slice(0,180), mask: Boolean(options.mask),
      pdfStyle: options?.pdfStyle === "book" || options?.pdfStyle === "compact" ? options.pdfStyle : "standard",
      scope: !transcript && ["all", "choose"].includes(options?.scope) ? options.scope : "current",
      formats: core.FORMATS.filter(format => options?.formats?.includes(format)),
      attachments: !transcript && (provider ? Boolean(globalThis.__csi.attachments && options?.attachments !== false) : options?.attachments !== false),
      textMode: options?.textMode === "2" ? "2" : "1",
      steps: options?.steps === true,
      obsidian: options?.obsidian === true,
      gallery: !transcript && !provider && options?.gallery === true,
      toc: options?.toc === true,
      fileName: String(options?.fileName || "").slice(0, 200),
      saveMode: options?.saveMode === "folder" ? "folder" : "zip",
      messageIds: Array.isArray(options?.messageIds) ? options.messageIds.filter(id => typeof id === "string" && MESSAGE_ID.test(id)) : null
    };
    if (opts.mask) {
      opts.gallery = opts.attachments = false;
      opts.tags = globalThis.__csi.formats.mask(opts.tags);
      opts.fileName = globalThis.__csi.formats.mask(opts.fileName);
    }
    if (options.encrypted) {
      const pw = typeof options.password === "string" ? options.password : "";
      if (pw.length < 12 || opts.saveMode !== "zip" || opts.formats.includes("pdf")) {
        return { started: false, error: chrome.i18n.getUILanguage().startsWith("tr")
          ? "Şifreleme için en az 12 karakterli parola, ZIP modu ve PDF içermeyen biçimler gerekir."
          : "Encryption requires a 12+ character password, ZIP mode and no PDF format." };
      }
    }
    const selection = (Array.isArray(options?.selection) ? options.selection : [])
      .filter(item => typeof item?.id === "string" && (provider ? CHAT_ID : MESSAGE_ID).test(item.id))
      .map(item => ({ id: item.id, title: String(item.title || ""), update_time: String(item.update_time || "") }));
    const known = options?.known && typeof options.known === "object" ? options.known : null;
    if (!opts.formats.length && !opts.gallery) return { started: false, error: t("errNoFormat") };
    const candidateHosts = ["copilot.microsoft.com", "aistudio.google.com", "poe.com", "huggingface.co", "openrouter.ai", "kimi.moonshot.cn", "kimi.com", "www.kimi.com"];
    const hosts = transcript ? ["www.google.com", "antigravity.google.com", "gemini.google.com", ...candidateHosts] : ["chatgpt.com"];
    if (!provider && !hosts.includes(location.hostname)) return { started: false, error: t("errWrongSite") };
    if (transcript && opts.messageIds && !opts.messageIds.some(id => Object.hasOwn(transcript.mapping, id))) return { started: false, error: t("errNoMessages") };
    const page = provider ? { chat: globalThis.__csi.providers.chatId(location.href), share: null } : pageInfo();
    const explicitId = typeof options?.conversationId === "string" && idPattern.test(options.conversationId) ? options.conversationId : null;
    const target = transcript ? { id: String(transcript.conversation_id), share: false } : explicitId ? { id: explicitId, share: false } : page.chat ? { id: page.chat, share: false } : page.share ? { id: page.share, share: true } : null;
    if (opts.scope === "current" && !target) return { started: false, error: t("errNoChat") };
    if (opts.scope === "choose" && !selection.length) return { started: false, error: t("errNoSelection") };

    globalThis.chatGPTExportRunning = true;
    for (const url of globalThis.chatGPTExportDownloadUrls || []) URL.revokeObjectURL(url);
    globalThis.chatGPTExportDownloadUrls = [];
    if (globalThis.chatGPTExportDownloadUrl) URL.revokeObjectURL(globalThis.chatGPTExportDownloadUrl);
    document.getElementById("chatgpt-export-status")?.remove();

    const controller = new AbortController();
    const jobId = typeof options?.jobId === "string" && options.jobId ? options.jobId : null;
    const notify = (state, message, fraction = null, extra = {}) => {
      try { chrome.runtime.sendMessage({ type: "csi-progress", state, message, fraction, ...(jobId ? { jobId } : {}), ...extra }).catch(() => {}); } catch {}
    };
    let paused = false;
    let pausedMs = 0;
    let lastProgress = { message: t("statusPreparing"), fraction: null };
    const checkpoint = async () => {
      if (paused) {
        const pausedAt = performance.now();
        notify("running", lastProgress.message, lastProgress.fraction, { paused: true });
        try {
          while (paused) await core.sleepFor(200, controller.signal);
        } finally {
          pausedMs += performance.now() - pausedAt;
        }
        notify("running", lastProgress.message, lastProgress.fraction, { paused: false });
      }
      controller.signal.throwIfAborted();
    };
    const onPanelMessage = message => {
      if (message?.type === "csi-cancel") controller.abort();
      if (message?.type === "csi-pause") paused = Boolean(message.paused);
    };
    try { chrome.runtime.onMessage.addListener(onPanelMessage); } catch {}

    const host = document.createElement("div");
    host.id = "chatgpt-export-status";
    host.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:2147483647;max-width:calc(100vw - 40px)";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    // ChatGPT palette: white/black in light theme; #212121 background and a white primary button in dark theme.
    style.textContent = `:host{all:initial}
[hidden]{display:none!important}
section{--bg:#fff;--fg:#0d0d0d;--muted:#6b6b6b;--line:#e5e5e5;--hover:#f4f4f4;--btn:#0d0d0d;--btn-fg:#fff;--focus:#2564c8;
font:14px/1.5 ui-sans-serif,-apple-system,system-ui,"Segoe UI",sans-serif;width:320px;max-width:calc(100vw - 72px);padding:16px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:16px;box-shadow:0 8px 40px #0003}
header{display:flex;align-items:center;justify-content:space-between;font-weight:600;margin-bottom:10px}
button,a.action{font:inherit;border:0;background:transparent;color:var(--muted);cursor:pointer;padding:0}
a.action{display:block;margin-top:10px;background:var(--btn);color:var(--btn-fg);padding:10px 14px;border-radius:999px;text-decoration:none;text-align:center;font-weight:600}
button.secondary{margin-top:10px;width:100%;padding:9px 14px;border:1px solid var(--line);border-radius:999px;color:var(--fg)}
button.secondary:hover{background:var(--hover)}
button:disabled{opacity:.4;cursor:default}p{margin:0;overflow-wrap:anywhere}
progress{width:100%;height:6px;margin-top:10px;accent-color:var(--fg)}
button:focus-visible,a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
@media(prefers-color-scheme:dark){section{--bg:#212121;--fg:#ececec;--muted:#a0a0a0;--line:#3a3a3a;--hover:#2f2f2f;--btn:#fff;--btn-fg:#0d0d0d;--focus:#6aa5ff;box-shadow:0 8px 40px #0008}}`;
    const panel = document.createElement("section");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", t("extName"));
    const heading = document.createElement("header");
    const title = document.createElement("span");
    title.textContent = t("panelTitle");
    const close = document.createElement("button");
    close.textContent = "✕";
    close.disabled = true;
    close.setAttribute("aria-label", t("panelClose"));
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.textContent = t("statusPreparing");
    const progress = document.createElement("progress");
    progress.max = 1;
    const cancel = document.createElement("button");
    cancel.className = "secondary";
    cancel.textContent = t("panelCancel");
    cancel.addEventListener("click", () => { cancel.disabled = true; controller.abort(); });
    const downloadUrls = globalThis.chatGPTExportDownloadUrls;
    let downloadUrl;
    close.addEventListener("click", () => {
      host.remove();
      for (const url of downloadUrls) URL.revokeObjectURL(url);
      downloadUrls.length = 0;
    });
    heading.append(title, close);
    panel.append(heading, status, progress, cancel);
    shadow.append(style, panel);
    document.body.append(host);

    const update = (message, fraction = null) => {
      lastProgress = { message, fraction };
      status.textContent = message;
      if (typeof fraction === "number") progress.value = Math.min(1, Math.max(0, fraction));
      else progress.removeAttribute("value");
      notify("running", message, fraction, { paused });
    };

    function offerFile(blob, filename, markdown) {
      const anchor = document.createElement("a");
      anchor.className = "action";
      anchor.href = downloadUrl = URL.createObjectURL(blob);
      downloadUrls.push(downloadUrl);
      globalThis.chatGPTExportDownloadUrl = downloadUrl;
      anchor.download = filename;
      anchor.textContent = downloadUrls.length > 1 || /-part-\d{3}\./.test(filename) ? `${t("panelDownload")} (${filename})` : t("panelDownload");
      panel.append(anchor);
      if (markdown !== undefined) {
        const copy = document.createElement("button");
        copy.className = "secondary";
        copy.textContent = t("panelCopy");
        copy.addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(markdown); copy.textContent = t("panelCopied"); }
          catch { copy.textContent = t("panelCopyFailed"); }
        });
        panel.append(copy);
      }
      anchor.click();
    }

    const dateStamp = new Date().toLocaleDateString("sv"); // yerel tarih, YYYY-MM-DD
    const MIME = { md: "text/markdown", html: "text/html", txt: "text/plain", json: "application/json", csv: "text/csv",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    const encoder = new TextEncoder();

    // PDF: the print page with data: URIs goes to the background; the print dialog opens in a new tab.
    async function openPrint(items) {
      update(t("statusPdf"), null);
      const printItems = items.map(({ doc, images }) => ({ doc, images: new Map([...images].map(([path, data]) => {
        const ext = path.split(".").pop().toLowerCase();
        return [path, `data:${IMAGE_MIME[ext] || "application/octet-stream"};base64,${toBase64(data)}`];
      })) }));
      const html = render.toPrintHtml(printItems, { t, lang: chrome.i18n.getUILanguage(), exportedAt: render.formatTime(Date.now() / 1000), toc: opts.toc, pdfStyle: opts.pdfStyle });
      const response = await chrome.runtime.sendMessage({ type: "csi-print", html });
      if (!response?.ok) throw new Error(response?.error || t("errPrint"));
    }

    // "Save to a folder": files are sent to the side panel in chunks; the next chunk goes once the previous one is acknowledged.
    async function sendToFolder(entries, manifest) {
      const port = chrome.runtime.connect({ name: "csi-folder" });
      const waiting = [];
      let failure = null;
      port.onMessage.addListener(message => {
        if (message?.type === "error") failure = new Error(message.message || t("errFolder"));
        const next = waiting.shift();
        if (next) failure ? next.reject(failure) : next.resolve();
      });
      port.onDisconnect.addListener(() => {
        failure ||= new Error(t("errFolderPanel"));
        while (waiting.length) waiting.shift().reject(failure);
      });
      const send = message => new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        const timer = setTimeout(() => reject(new Error(t("errFolderPanel"))), 60000);
        waiting.push({ resolve: () => { clearTimeout(timer); resolve(); }, reject: error => { clearTimeout(timer); reject(error); } });
        port.postMessage(message);
      });
      try {
        await send({ type: "begin", count: entries.length });
        const CHUNK = 4 * 1024 * 1024;
        for (let i = 0; i < entries.length; i++) {
          controller.signal.throwIfAborted();
          const { name, data } = entries[i];
          update(t("statusFolder", [String(i + 1), String(entries.length)]), i / entries.length);
          for (let offset = 0; offset === 0 || offset < data.length; offset += CHUNK) {
            await send({ type: "chunk", name, data: toBase64(data.subarray(offset, offset + CHUNK)), first: offset === 0, last: offset + CHUNK >= data.length });
          }
        }
        await send({ type: "end", manifest });
      } finally {
        port.disconnect();
      }
    }

    // Reports finished chats to the side panel (for incremental backups).
    const failedIds = new Set();
    const incomplete = result => result.report.incomplete || result.report.attachments.some(file => file.status === "failed");
    const finish = (message, exported = []) => {
      update(message, 1);
      notify("done", message, 1, { exported, failed: [...failedIds], sourceKey: options.sourceKey, profile: options.profile });
    };

    async function run() {
      const share = opts.scope === "current" && target.share;
      const token = transcript || provider ? null : await sessionToken(controller.signal, share);
      const client = core.createClient({ origin: location.origin, token, signal: controller.signal });
      const ctx = { client, t, signal: controller.signal, lang: chrome.i18n.getUILanguage(), status: update,
        ...(provider ? { provider, env: globalThis.__csi.providers.pageEnv() } : {}) };
      const siteName = transcript?.source.name || provider?.name || "";
      const siteTag = core.clean(transcript?.source.tag || provider?.tag || provider?.key || "chatgpt", "chatgpt");
      // "Title - Site" → "Title"
      const pageTitle = () => document.title.replace(/^ChatGPT\s*[-–—|]\s*/i, "")
        .replace(/\s*[-–—|\\/]\s*(ChatGPT|Claude|DeepSeek|Grok|Qwen( Chat)?|Le Chat|Mistral( AI)?|Perplexity|X)\s*$/i, "").trim();
      const readme = transcript ? t("readmeTranscript") : provider ? t("readmeProvider", [provider.name]) : t("readmeText");
      const zipWithProgress = entries => zip.createZip(entries, { signal: controller.signal, onProgress: (done, total) => update(t("statusZipping"), done / total) });
      async function offerArchive(entries, name, markdown) {
        const zipFile = await zipWithProgress(entries);
        if (!options.encrypted) return offerFile(zipFile, name, markdown);
        const blob = await globalThis.__csi.formats.crypt(new Uint8Array(await zipFile.arrayBuffer()), options.password);
        const part = String(name || "").match(/(-part-\d{3})\.zip$/i)?.[1] || "";
        offerFile(blob, `archive-${crypto.randomUUID().slice(0, 8)}${part}.csi`);
      }
      const downloadFormats = opts.formats.filter(format => format !== "pdf");
      const folder = opts.saveMode === "folder";

      // In folder mode a single chat also uses the archive layout (chats/<folder>/…) so it merges with later backups.
      if (opts.scope === "current" && !folder) {
        update(t("statusFetching"));
        let conversation = transcript;
        if (share) {
          try { conversation = await core.loadConversation(ctx, target.id, { share: true }); }
          catch (error) {
            if (controller.signal.aborted) throw error;
            conversation = conversationFromDom();
            if (!conversation) throw error;
          }
        }
        const result = await core.exportConversation({ id: target.id, ctx, opts: { ...opts, share, url: location.href }, conversation });
        if (incomplete(result)) failedIds.add(target.id);
        const updatedAt = result.conversation.update_time;
        const base = core.fileName(opts.fileName, { title: result.title, id: target.id, site: siteTag,
          date: updatedAt ? new Date(updatedAt * 1000).toLocaleDateString("sv") : dateStamp });
        const galleryHtml = opts.gallery
          ? render.toGalleryHtml(result.gallery.map(item => ({ ...item, href: result.names.html || result.names.md })), { t, lang: ctx.lang, multi: false }) : null;
        if (opts.formats.includes("pdf")) await openPrint([result.print]);
        // Browser anchor.click() downloads and print tabs cannot be verified as saved.
        const exported = [];
        if (!downloadFormats.length && !opts.gallery) { finish(t("statusDonePdf"), exported); return; }
        if (!options.encrypted && downloadFormats.length === 1 && !result.needsReport && !opts.gallery && downloadFormats[0] !== "code" && downloadFormats[0] !== "notion" && downloadFormats[0] !== "prompts") {
          const format = downloadFormats[0];
          const body = result.entries.find(entry => entry.name === result.names[format]).data;
          const name = format === "md" && opts.obsidian ? result.names.md : `${base}.${format}`;
          offerFile(new Blob([body], { type: MIME[format] || (format === "epub" ? "application/epub+zip" : "application/x-ndjson") }), name, result.text.md);
          finish(t("statusDoneFile"), exported);
          return;
        }
        const entries = [...result.entries];
        if (galleryHtml) entries.push({ name: "gallery.html", data: encoder.encode(galleryHtml) });
        if (result.needsReport) entries.push({ name: "download-report.json", data: encoder.encode(JSON.stringify(result.report, null, 2)) });
        entries.push({ name: "README.txt", data: encoder.encode(readme) });
        update(t("statusZipping"), 0);
        await offerArchive(entries, `${base}.zip`, result.text.md);
        const failed = result.report.attachments.filter(item => item.status === "failed").length;
        const ok = result.report.attachments.filter(item => item.status === "downloaded").length;
        // Without attachments there is no report to compare with.
        finish(result.needsReport ? t("statusDone", [String(ok), String(failed), String(result.report.unresolved_asset_pointers.length)]) : t("statusDoneFile"), exported);
        return;
      }

      // All chats / chats picked in the side panel / the open chat saved to a folder.
      // "All" skips attachments (memory and rate limits); with the gallery on, only images are downloaded.
      let conversations;
      if (opts.scope === "choose") conversations = selection;
      else if (opts.scope === "current") conversations = [{ id: target.id, title: transcript?.title || pageTitle(), update_time: "", share: target.share }];
      else {
        conversations = await core.listConversations(ctx);
        if (!conversations.length) throw new Error(t("errNoConversations"));
      }
      let skipped = 0;
      if (known) {
        const before = conversations.length;
        conversations = conversations.filter(item => !item.update_time || known[item.id] !== item.update_time);
        skipped = before - conversations.length;
      }
      const bulkOpts = { ...opts, formats: downloadFormats, attachments: opts.scope === "all" ? false : opts.attachments, sidebar: "multi" };
      const entries = [], index = [], failures = [], printItems = [], gallery = [], exported = [];
      const limit = Math.min(512, Math.max(1, Number(options.partMB) || 128)) * 1024 * 1024;
      let bytes = 0, part = 0, completed = 0;
      const start = performance.now();
      const doneMessage = () => t("statusDoneBulk", [String(completed), String(failedIds.size)]) + (skipped ? ` ${t("statusSkippedUnchanged", [String(skipped)])}` : "");
      async function flush(final) {
        if (!index.length) return;
        if (folder) {
          await sendToFolder(entries, { rows: index, gallery, formats: downloadFormats, failures, lang: ctx.lang });
        } else {
          await writePart(final);
        }
        completed += index.length;
        // Only folder writes are acknowledged by disk I/O; browser anchor.click() downloads cannot be verified.
        notify("running", doneMessage(), null, { checkpoint: folder ? [...exported] : [], failed: [...failedIds], sourceKey: options.sourceKey, profile: options.profile });
        entries.length = index.length = gallery.length = exported.length = failures.length = 0;
        bytes = 0;
      }
      for (let i = 0; i < conversations.length; i++) {
        await checkpoint();
        const item = conversations[i];
        const label = item.title || t("renderUntitled");
        const startFraction = i / conversations.length;
        const startPct = Math.round(startFraction * 100);
        const startEta = i > 0 ? Math.max(0, Math.round((performance.now() - start - pausedMs) / 1000 * (1 / startFraction - 1))) : null;
        const startPrefix = startEta === null ? `${startPct}%` : `${startPct}% · ≈ ${startEta}s`;
        update(`${startPrefix} · ${t("statusBulk", [String(i + 1), String(conversations.length), label])}`, startFraction);
        let pending;
        try {
          let conversation = transcript;
          // The open chat's title and shown branch come from the chat itself.
          if (provider && opts.scope === "current") conversation = await core.loadConversation(ctx, item.id, { url: location.href });
          if (item.share) {
            try { conversation = await core.loadConversation(ctx, item.id, { share: true }); }
            catch (error) { if (controller.signal.aborted) throw error; conversation = conversationFromDom(); if (!conversation) throw error; }
          }
          const loadedTitle = opts.mask ? globalThis.__csi.formats.mask(conversation?.title || label) : conversation?.title || label;
          const updated = conversation?.update_time ? new Date(conversation.update_time * 1000).toLocaleDateString("sv") : "";
          const day = item.update_time ? String(item.update_time).slice(0, 10) : updated || dateStamp;
          const folderName = `${siteTag}-${day}-${core.clean(loadedTitle, "chat").slice(0, 50)}-${core.shortId(item.id)}`;
          const result = await core.exportConversation({ id: item.id, ctx, opts: { ...bulkOpts, share: Boolean(item.share) }, prefix: `chats/${folderName}/`, conversation });
          if (incomplete(result)) {
            failedIds.add(item.id);
            failures.push({ id: item.id, incomplete: Boolean(result.report.incomplete),
              files: result.report.attachments.filter(f => f.status === "failed").map(f => f.name) });
          }
          pending = result;
          entries.push(...result.entries);
          bytes += result.entries.reduce((sum, entry) => sum + entry.data.length, 0);
          if (result.print) printItems.push(result.print);
          const row = { id: item.id, title: result.title, day: day === dateStamp && !item.update_time ? render.formatTime(result.conversation.update_time).slice(0, 10) || day : day, folder: folderName, md: result.names.md || "", html: result.names.html || "", ...(result.doc.source ? { source: result.doc.source } : {}) };
          row.site = result.doc.tag;
          row.first = result.entries.find(e => !e.name.includes("/attachments/"))?.name.split("/").slice(2).join("/");
          if (row.html) row.search = {
            text: render.toText(result.doc, { t }), tags: opts.tags || "",
            models: [...new Set(result.doc.messages.map(m => m.model).filter(Boolean))],
            code: render.snippets(result.doc).map(c => c.text).join("\n"),
            files: result.entries.filter(e => e.name.includes("/attachments/") || e.name.includes("/code/")).map(e => e.name)
          };
          index.push(row);
          const href = row.html ? `chats/${folderName}/${row.html}` : row.md ? `chats/${folderName}/${row.md}` : "";
          gallery.push(...result.gallery.map(image => ({ ...image, site: row.site, id: item.id, href, day: row.day })));
          if (!failedIds.has(item.id)) exported.push({ id: item.id, update_time: item.update_time || (result.conversation.update_time ? new Date(result.conversation.update_time * 1000).toISOString() : "") });
        } catch (error) {
          if (controller.signal.aborted) throw error;
          failedIds.add(item.id);
          failures.push({ id: item.id, title: opts.mask ? "" : item.title, error: opts.mask ? "failed" : error.message });
        }
        if (pending && (downloadFormats.length || opts.gallery) && (folder || bytes >= limit || entries.length >= 60000)) await flush(false);
        const fraction = (i + 1) / conversations.length;
        const seconds = Math.max(0, Math.round((performance.now() - start - pausedMs) / 1000 * (1 / fraction - 1)));
        update(`${Math.round(fraction * 100)}% · ≈ ${seconds}s`, fraction);
        await core.sleepFor(250, controller.signal);
      }
      await checkpoint();
      if (opts.formats.includes("pdf") && printItems.length) await openPrint(printItems);
      if (downloadFormats.length || opts.gallery) await flush(true);
      finish(doneMessage(), []);
      async function writePart(final) {
        const linkFormat = downloadFormats.find(format => format === "md" || format === "html") || downloadFormats[0];
        const link = row => ["chats", row.folder, linkFormat === "md" ? row.md : linkFormat === "html" ? row.html : row.first || (linkFormat ? `conversation.${linkFormat}` : "")].filter(Boolean).map(encodeURIComponent).join("/");
        const files = index.flatMap(row => (row.search?.files || []).filter(render.safeLocalPath).map(file => ({
          src: file,
          name: file.split("/").pop(),
          conversation: row.title,
          href: row.html ? `chats/${row.folder}/${row.html}` : row.md ? `chats/${row.folder}/${row.md}` : "",
          day: row.day
        })));
        const hasGallery = opts.gallery || (downloadFormats.includes("html") && (gallery.length > 0 || files.length > 0));
        entries.push({ name: "index.md", data: encoder.encode(render.toIndexMarkdown(index, { t, link })) });
        if (downloadFormats.includes("html")) {
          entries.push({ name: "index.html", data: encoder.encode(render.toHtmlIndex(index.length, { t, lang: ctx.lang, brand: siteName || undefined, hasGallery })) });
          entries.push({ name: "assets/chats.js", data: encoder.encode(render.chatsData(index.map(render.archiveRow))) });
        }
        if (hasGallery) entries.push({ name: "gallery.html", data: encoder.encode(render.toGalleryHtml(gallery, { t, lang: ctx.lang, multi: downloadFormats.includes("html"), files })) });
        entries.push({ name: "download-report.json", data: encoder.encode(JSON.stringify({
          exported_at: new Date().toISOString(),
          options: bulkOpts,
          ...(opts.mask ? { mask_scope: "Best-effort pattern masking for emails, common API keys/tokens, and phone numbers; attachments and gallery are excluded. Review before sharing." } : {}),
          total: conversations.length + skipped,
          exported: index.length,
          unchanged_skipped: skipped,
          failures
        }, null, 2)) });
        entries.push({ name: "README.txt", data: encoder.encode(readme) });
        update(t("statusZipping"), 0);
        const suffix = final && !part ? "" : `-part-${String(++part).padStart(3, "0")}`;
        await offerArchive(entries, `${siteTag}-chats-${dateStamp}${suffix}.zip`);
      }
    }

    void run().catch(error => {
      const aborted = controller.signal.aborted;
      const message = aborted ? t("statusCancelled") : `${t("statusFailed")}: ${error.message}`;
      update(message, 0);
      notify(aborted ? "cancelled" : "error", message, 0, { failed: [...failedIds], sourceKey: options.sourceKey, profile: options.profile });
      status.style.color = aborted ? "" : "#d44";
    }).finally(() => {
      globalThis.chatGPTExportRunning = false;
      close.disabled = false;
      cancel.remove();
      try { chrome.runtime.onMessage.removeListener(onPanelMessage); } catch {}
    });
    return { started: true };
  };
})();
