// Pure archive helpers: safe local path validation, URL checking, collision-free keys, and manifest merging.
// Shared by the side panel (folder archive writer) and Node tests.
(() => {
  const ns = globalThis.__csi ||= {};

  function safeLocalPath(raw) {
    if (typeof raw !== "string" || !raw || /[\x00-\x1f\x7f\\]/.test(raw) || raw.startsWith("/") || raw.includes(":")) return false;
    const decodeSafe = s => s.replace(/(?:%[0-9a-fA-F]{2})+/g, seq => {
      try { return decodeURIComponent(seq); } catch { return seq; }
    });
    const bad = seg => {
      if (!seg || seg === "." || seg === "..") return true;
      const dec = decodeSafe(seg);
      return !dec || dec === "." || dec === ".." || /[\x00-\x1f\x7f\\/:]/.test(dec);
    };
    return !raw.split("/").some(bad);
  }

  const isSafeUrl = url => typeof url === "string" && /^https?:\/\//i.test(url);

  function normalizeSite(item) {
    const raw = item?.site || item?.source || "chatgpt";
    const s = String(raw).trim().toLowerCase();
    if (!s || s === "chatgpt") return "chatgpt";
    if (s === "ai mode" || s === "google-ai-mode" || s === "google ai mode") return "google-ai-mode";
    return s.replace(/\s+/g, "-");
  }

  function rowKey(item) {
    return JSON.stringify([normalizeSite(item), String(item?.id ?? "")]);
  }

  function parseArchiveJson(text) {
    if (text === null || text === undefined) return { rows: [], gallery: [], files: [] };
    if (typeof text !== "string") throw new Error("Invalid archive index: expected JSON text");
    if (!text.trim()) throw new Error("Corrupt archive index JSON: empty file");
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw new Error(`Corrupt archive index JSON: ${error.message}`);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid archive index: expected object");
    }
    if (!Array.isArray(data.rows)) {
      throw new Error("Invalid archive index: rows must be an array");
    }
    const isPlainObj = item => Boolean(item && typeof item === "object" && !Array.isArray(item));
    for (const row of data.rows) {
      const validId = (typeof row?.id === "string" && row.id.length > 0) || typeof row?.id === "number";
      if (!isPlainObj(row) || !validId) {
        throw new Error("Invalid archive index: invalid row entry");
      }
    }
    if (data.gallery !== undefined) {
      if (!Array.isArray(data.gallery)) throw new Error("Invalid archive index: gallery must be an array");
      for (const item of data.gallery) {
        if (!isPlainObj(item) || typeof item.src !== "string") {
          throw new Error("Invalid archive index: invalid gallery entry");
        }
      }
    }
    if (data.files !== undefined) {
      if (!Array.isArray(data.files)) throw new Error("Invalid archive index: files must be an array");
      for (const item of data.files) {
        if (!isPlainObj(item) || typeof item.src !== "string") {
          throw new Error("Invalid archive index: invalid file entry");
        }
      }
    }
    return {
      rows: data.rows,
      gallery: data.gallery || [],
      files: data.files || []
    };
  }

  function collectFiles(rows) {
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const list = Array.isArray(row?.search?.files) ? row.search.files : Array.isArray(row?.files) ? row.files : [];
      const href = row?.html ? `chats/${row.folder}/${row.html}` : row?.md ? `chats/${row.folder}/${row.md}` : "";
      for (const file of list) {
        if (!safeLocalPath(file) || seen.has(file)) continue;
        seen.add(file);
        out.push({
          src: file,
          name: file.split("/").pop(),
          conversation: row?.title || "",
          href: safeLocalPath(href) ? href : "",
          day: row?.day || "",
          site: normalizeSite(row),
          id: row?.id || ""
        });
      }
    }
    return out;
  }

  function mergeManifests(previous, incoming) {
    const prev = {
      rows: Array.isArray(previous?.rows) ? previous.rows : [],
      gallery: Array.isArray(previous?.gallery) ? previous.gallery : [],
      files: Array.isArray(previous?.files) ? previous.files : []
    };
    const next = {
      rows: Array.isArray(incoming?.rows) ? incoming.rows : [],
      gallery: Array.isArray(incoming?.gallery) ? incoming.gallery : [],
      files: Array.isArray(incoming?.files) ? incoming.files : []
    };
    const ids = new Set(next.rows.map(rowKey));
    const rows = [...next.rows, ...prev.rows.filter(row => !ids.has(rowKey(row)))]
      .sort((a, b) => String(b.day || "").localeCompare(String(a.day || "")));
    const gallery = [...next.gallery, ...prev.gallery.filter(item => !ids.has(rowKey(item)))]
      .filter(item => safeLocalPath(item?.src));
    const filesFromRows = collectFiles(rows);
    const seenFiles = new Set(filesFromRows.map(f => f.src));
    const extraFiles = [...next.files, ...prev.files.filter(item => !ids.has(rowKey(item)))]
      .filter(item => safeLocalPath(item?.src) && !seenFiles.has(item.src));
    const files = [...filesFromRows, ...extraFiles];
    return { rows, gallery, files };
  }

  const api = { safeLocalPath, isSafeUrl, normalizeSite, rowKey, parseArchiveJson, collectFiles, mergeManifests };
  ns.archive = api;
  if (typeof module !== "undefined") module.exports = api;
})();
