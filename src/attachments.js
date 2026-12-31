// Provider attachment discovery & safe download planning (P5.4, P5.5, P5.6).
// DOM-independent so Node tests can verify every provider's attachment handling directly.
// Security rule: never send session cookies or auth tokens to cross-origin URLs; never bypass 401/403;
// never report metadata-only entries as downloaded.
(() => {
  const ns = globalThis.__csi ||= {};

  const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif)$/i;
  const list = v => Array.isArray(v) ? v : [];
  const str = v => typeof v === "string" ? v.trim() : "";

  function safeHttpsUrl(href, base) {
    if (!href || typeof href !== "string") return "";
    try {
      const url = base ? new URL(href, base) : new URL(href);
      return url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  function isSameOrigin(urlStr, origin) {
    try { return new URL(urlStr).origin === new URL(origin).origin; } catch { return false; }
  }

  function inferIsImage(name, mimeType, url) {
    if (str(mimeType).toLowerCase().startsWith("image/")) return true;
    if (IMAGE_EXT.test(str(name))) return true;
    try { if (IMAGE_EXT.test(new URL(url).pathname)) return true; } catch {}
    return false;
  }

  // Claude (P5.4): supports both files_v2 nested asset objects and legacy flat URLs.
  // Note: Claude's official Files API (api.anthropic.com/v1/files/{id}/content) only allows downloading
  // tool-generated files (downloadable: true), NOT user uploads; on claude.ai web, raw uploads without
  // an asset URL are honestly marked unavailable.
  function scanClaude(raw, orgOrigin = "https://claude.ai") {
    const found = [];
    const seen = new Set();
    const add = (entry) => {
      const key = `${entry.message_id}:${entry.id || entry.url || entry.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      found.push(entry);
    };
    for (const m of list(raw?.chat_messages)) {
      const msgId = str(m?.uuid);
      for (const f of [...list(m?.files_v2), ...list(m?.files)]) {
        if (!f || typeof f !== "object") continue;
        const name = str(f.file_name || f.name) || "attachment";
        const id = str(f.file_uuid || f.uuid || f.id);
        const candidateUrl = safeHttpsUrl(
          f.document_asset?.url || f.preview_asset?.url || f.thumbnail_asset?.url || f.preview_url || f.thumbnail_url,
          orgOrigin
        );
        const isImage = f.file_kind === "image" || inferIsImage(name, f.file_type || f.mime_type, candidateUrl);
        if (candidateUrl) {
          add({
            provider: "claude",
            kind: isSameOrigin(candidateUrl, orgOrigin) ? "same_origin_url" : "external_https",
            id: id || name,
            name,
            url: candidateUrl,
            message_id: msgId,
            message_ids: msgId ? [msgId] : [],
            isImage,
            downloadable: true,
            source_field: f.document_asset?.url ? "document_asset.url" : f.preview_asset?.url ? "preview_asset.url" : f.thumbnail_asset?.url ? "thumbnail_asset.url" : f.preview_url ? "preview_url" : "thumbnail_url"
          });
        } else {
          add({
            provider: "claude",
            kind: "metadata_only",
            id: id || name,
            name,
            url: "",
            message_id: msgId,
            message_ids: msgId ? [msgId] : [],
            isImage,
            downloadable: false,
            reason: "no_download_url"
          });
        }
      }
      // Inline text attachments already extracted by Claude's payload.
      for (const a of list(m?.attachments)) {
        if (!a || typeof a !== "object") continue;
        const name = str(a.file_name || a.name) || "attachment.txt";
        if (str(a.extracted_content)) {
          add({
            provider: "claude",
            kind: "inline_text",
            id: str(a.id || a.file_uuid) || name,
            name,
            url: "",
            message_id: msgId,
            message_ids: msgId ? [msgId] : [],
            isImage: false,
            downloadable: false,
            reason: "inline_extracted_content"
          });
        }
      }
    }
    return found;
  }

  // Grok (P5.5): grok.com (generatedImageUrls + fileAttachmentsMetadata) and x.com (file_attachments).
  // Generated images on assets.grok.com may require browser session cookies; external() sends credentials:"omit"
  // so 401/403 is reported honestly as failed rather than leaking credentials or claiming fake success.
  function scanGrok(raw, key = "grok") {
    const found = [];
    const seen = new Set();
    const add = (entry) => {
      const k = `${entry.message_id}:${entry.id || entry.url || entry.name}`;
      if (seen.has(k)) return;
      seen.add(k);
      found.push(entry);
    };
    if (key === "grok") {
      for (const r of list(raw?.responses)) {
        const msgId = str(r?.responseId);
        for (const rawPath of list(r?.generatedImageUrls)) {
          const url = safeHttpsUrl(rawPath, "https://assets.grok.com/");
          if (!url) continue;
          const baseName = url.split("/").pop()?.split("?")[0] || "grok-image.png";
          add({
            provider: "grok",
            kind: "external_https",
            id: baseName,
            name: baseName,
            url,
            message_id: msgId,
            message_ids: msgId ? [msgId] : [],
            isImage: true,
            downloadable: true,
            requires_session_hint: true
          });
        }
        for (const f of list(r?.fileAttachmentsMetadata)) {
          if (!f || typeof f !== "object") continue;
          const name = str(f.fileName || f.name) || "attachment";
          const url = safeHttpsUrl(f.url || f.downloadUrl || (f.fileUri && /^https:\/\//i.test(f.fileUri) ? f.fileUri : ""), "https://assets.grok.com/");
          const isImage = inferIsImage(name, f.fileMimeType || f.mimeType, url);
          add({
            provider: "grok",
            kind: url ? "external_https" : "metadata_only",
            id: str(f.fileMetadataId || f.fileUri) || name,
            name,
            url,
            message_id: msgId,
            message_ids: msgId ? [msgId] : [],
            isImage,
            downloadable: Boolean(url),
            ...(url ? { requires_session_hint: true } : { reason: "no_download_url" })
          });
        }
      }
    } else if (key === "xgrok") {
      for (const item of list(raw?.items)) {
        const msgId = str(item?.chat_item_id);
        for (const f of list(item?.file_attachments)) {
          if (!f || typeof f !== "object") continue;
          const name = str(f.file_name || f.fileName) || "attachment";
          const url = safeHttpsUrl(f.media_url || f.url || f.download_url);
          const isImage = inferIsImage(name, f.mime_type || f.fileMimeType, url);
          add({
            provider: "xgrok",
            kind: url ? "external_https" : "metadata_only",
            id: str(f.id || f.media_id) || name,
            name,
            url,
            message_id: msgId,
            message_ids: msgId ? [msgId] : [],
            isImage,
            downloadable: Boolean(url),
            ...(url ? {} : { reason: "no_download_url" })
          });
        }
      }
    }
    return found;
  }

  // Other existing providers (P5.6): DeepSeek, Qwen, Mistral, Perplexity.
  function scanGeneric(raw, providerKey, origin) {
    const found = [];
    const seen = new Set();
    const push = (msgId, f) => {
      if (!f || typeof f !== "object") return;
      const name = str(f.file_name || f.fileName || f.name || f.file?.filename) || "attachment";
      const id = str(f.id || f.file_id || f.uuid || f.file?.id) || name;
      const url = safeHttpsUrl(f.url || f.download_url || f.downloadUrl || f.file?.url, origin);
      const key = `${msgId}:${id}:${url}`;
      if (seen.has(key)) return;
      seen.add(key);
      const isImage = inferIsImage(name, f.mime_type || f.file_type || f.type || f.file?.mime_type, url);
      found.push({
        provider: providerKey,
        kind: url ? (isSameOrigin(url, origin) ? "same_origin_url" : "external_https") : "metadata_only",
        id,
        name,
        url,
        message_id: msgId,
        message_ids: msgId ? [msgId] : [],
        isImage,
        downloadable: Boolean(url),
        ...(url ? {} : { reason: "no_download_url" })
      });
    };
    if (providerKey === "deepseek") {
      for (const m of list(raw?.chat_messages)) {
        const msgId = str(String(m?.message_id ?? ""));
        for (const f of list(m?.files)) push(msgId, f);
        for (const frag of list(m?.fragments)) if (frag?.type === "FILE") for (const f of list(frag.files)) push(msgId, f);
      }
    } else if (providerKey === "qwen") {
      const entries = raw?.chat?.history?.messages
        ? Object.entries(raw.chat.history.messages)
        : list(raw?.chat?.messages).map((m, i) => [str(m?.id || `q${i}`), m]);
      for (const [id, m] of entries) for (const f of list(m?.files)) push(id, f);
    } else if (providerKey === "mistral") {
      const items = Array.isArray(raw?.messages) ? raw.messages : list(raw?.messages?.items);
      for (const m of items) for (const f of list(m?.files)) push(str(m?.id), f);
    } else if (providerKey === "perplexity") {
      for (const entry of list(raw?.entries)) {
        const msgId = str(entry?.uuid || entry?.backend_uuid);
        for (const f of list(entry?.attachments)) push(msgId, typeof f === "string" ? { name: f.split("/").pop(), url: f } : f);
      }
    }
    return found;
  }

  function scanProviderAttachments(conversation, providerKey) {
    const raw = conversation?.raw;
    if (!raw || !providerKey) return [];
    const origin = conversation?.source?.url ? (() => { try { return new URL(conversation.source.url).origin; } catch { return ""; } })() : "";
    if (providerKey === "claude") return scanClaude(raw, origin || "https://claude.ai");
    if (providerKey === "grok" || providerKey === "xgrok") return scanGrok(raw, providerKey);
    return scanGeneric(raw, providerKey, origin || "https://localhost");
  }

  // Provider capability summary (never over-claims support).
  const CAPABILITIES = {
    chatgpt: { attachments: "api_full", notes: "Same-origin /backend-api/files & sandbox interpreter downloads." },
    claude: { attachments: "url_if_present", notes: "Downloads files_v2/files asset URLs when present; user uploads without URLs and API-restricted files are marked unavailable." },
    grok: { attachments: "url_if_present", notes: "Attempts HTTPS generatedImageUrls & fileAttachmentsMetadata without leaking credentials; session-gated 401/403 reported honestly." },
    xgrok: { attachments: "metadata_only_unless_url", notes: "X GraphQL file_attachments usually carry filenames only unless a direct HTTPS media URL is returned." },
    deepseek: { attachments: "metadata_only_unless_url", notes: "DeepSeek web history exposes file_name; downloads only when a direct HTTPS URL is present." },
    qwen: { attachments: "metadata_only_unless_url", notes: "Qwen web history exposes file metadata; downloads only when a direct HTTPS URL is present." },
    mistral: { attachments: "metadata_only_unless_url", notes: "Mistral Le Chat exposes file metadata; downloads only when a direct HTTPS URL is present." },
    perplexity: { attachments: "metadata_only_unless_url", notes: "Perplexity exposes attachment refs if present; downloads only when a direct HTTPS URL is present." }
  };

  async function downloadProviderAttachment(item, ctx) {
    if (!item?.downloadable || !item.url) {
      return { status: "unavailable", reason: item?.reason || "no_download_url" };
    }
    const url = safeHttpsUrl(item.url);
    if (!url) return { status: "failed", error: "Download URL is not HTTPS" };
    let response;
    try {
      // client.external uses credentials:"omit" for cross-origin URLs and client.api for same-origin.
      response = await ctx.client.external(url);
    } catch (error) {
      if (ctx.signal?.aborted) throw error;
      const authBlocked = /^HTTP (401|403)$/.test(error.message);
      return {
        status: "failed",
        error: authBlocked && item.requires_session_hint ? `${error.message} (session required; cross-origin credentials omitted)` : error.message
      };
    }
    const type = (response.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
    if (type === "text/html") return { status: "failed", error: ctx.t ? ctx.t("errHtmlInstead") : "HTML returned instead of file" };
    const data = new Uint8Array(await response.arrayBuffer());
    return { status: "downloaded", name: item.name, data };
  }

  const api = {
    CAPABILITIES,
    safeHttpsUrl,
    scanProviderAttachments,
    downloadProviderAttachment
  };
  ns.attachments = api;
  if (typeof module !== "undefined") module.exports = api;
})();
