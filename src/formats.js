// Extra formats operate on the selected, rendered messages, never the raw API payload.
(() => {
  const ns = globalThis.__csi ||= {};
  const enc = new TextEncoder();
  const mask = value => String(value)
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(?:sk-|ghp_|github_pat_|AIza|AKIA|xox[baprs]-)[\w-]{10,}/g, "[key]")
    .replace(/(["'](?:(?:proxy-)?authorization|x-api-key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_ -]?key|apikey|password|passwd|pwd|secret|token)["']\s*:\s*)(["'])(?:(?:Bearer|Basic|Token)\s+)?(?:\\.|[^"'\\\r\n])+\2/gi, "$1$2[secret]$2")
    .replace(/\b(?:(?:proxy-)?authorization|x-api-key)\s*[:=]\s*["']?(?:(?:Bearer|Basic|Digest|Token)\s+)?[^\s"',;}\]]{4,}["']?/gi, "[secret]")
    .replace(/\b(?:Bearer|Basic)\s+[\w./+=:-]{6,}/gi, "[secret]")
    .replace(/\b(?:(?:access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_ -]?key|apikey|password|passwd|pwd|secret|token)\s*[:=]\s*["']?)[\w./+=-]{6,}["']?/gi, "[secret]")
    .replace(/(?<!\w)\+?\d(?:[ ().-]*\d){9,14}(?!\w)/g, "[phone]");
  function redact(value) {
    if (typeof value === "string") return mask(value);
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  }
  function records(doc, t) {
    return doc.messages.map(m => ({ role: m.role, content: ns.render.textLines(m.blocks, t).join("\n"), model: m.model, time: m.time }));
  }
  const stripXmlIllegal = s => String(s ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
  async function epub(doc, ctx) {
    const xml = s => ns.render.escapeHtml(stripXmlIllegal(s));
    const title = xml(doc.title || "Conversation");
    const lang = xml(ctx.lang || "en");
    const body = records(doc, ctx.t)
      .map(m => `<section class="msg"><h2>${xml(m.role)}</h2><p>${xml(m.content).replaceAll("\n", "<br/>")}</p></section>`)
      .join("");
    const xhtml = content =>
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">` +
      `<head><meta charset="utf-8"/><title>${title}</title></head><body>${content}</body></html>`;
    const entries = [
      { name: "mimetype", data: enc.encode("application/epub+zip"), store: true },
      { name: "META-INF/container.xml", data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>') },
      { name: "book.opf", data: enc.encode(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:${crypto.randomUUID()}</dc:identifier><dc:title>${title}</dc:title><dc:language>${lang}</dc:language><meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta></metadata><manifest><item id="chapter" href="chat.xhtml" media-type="application/xhtml+xml"/><item id="nav" properties="nav" href="nav.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>`) },
      { name: "chat.xhtml", data: enc.encode(xhtml(`<h1>${title}</h1>${body}`)) },
      { name: "nav.xhtml", data: enc.encode(xhtml(`<nav epub:type="toc" id="toc"><h1>${title}</h1><ol><li><a href="chat.xhtml">${title}</a></li></ol></nav>`)) }
    ];
    const blob = await ns.zip.createZip(entries);
    return new Uint8Array(await blob.arrayBuffer());
  }
  const csvCell = value => {
    const text = String(value ?? "");
    return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
  };
  function toNotionCsv(doc, t) {
    const header = ["Name", "Role", "Speaker", "Model", "Date", "Content", "Attachments", "Source"];
    const rows = doc.messages.map((m, i) => {
      const links = [];
      for (const b of m.blocks) {
        if (b.type === "image" && b.src && ns.render.safeLocalPath(b.src)) links.push(ns.render.hrefFor(b.src));
        if (b.type === "files") {
          for (const item of b.items || []) {
            if (item.href && ns.render.safeLocalPath(item.href)) links.push(ns.render.hrefFor(item.href));
          }
        }
      }
      const name = `${doc.title || "Conversation"} #${i + 1}`;
      return [name, m.role, m.label || m.role, m.model || "", m.time || "", ns.render.textLines(m.blocks, t).join("\n"), links.join("; "), doc.url || ""];
    });
    return `\ufeff${[header, ...rows].map(row => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
  }
  function toPromptsMarkdown(doc, t) {
    const out = [`# ${doc.title || "Prompts"}`];
    const meta = [];
    if (doc.source) meta.push(`Source: ${doc.source}`);
    if (doc.url) meta.push(`URL: ${doc.url}`);
    if (doc.created) meta.push(`Created: ${doc.created}`);
    if (meta.length) out.push("", meta.join(" · "));
    const prompts = doc.messages.filter(m => m.role === "user");
    if (!prompts.length) {
      out.push("", "_No user prompts found._");
      return out.join("\n") + "\n";
    }
    prompts.forEach((m, i) => {
      const heading = [`## Prompt ${i + 1}`, m.time].filter(Boolean).join(" — ");
      const sourceRef = doc.url ? `\n\n_Source: ${doc.source ? `${doc.source} — ` : ""}${doc.url}_` : (doc.source ? `\n\n_Source: ${doc.source}_` : "");
      out.push("", heading, "", ns.render.textLines(m.blocks, t).join("\n") + sourceRef);
    });
    return out.join("\n") + "\n";
  }
  const CODE_EXT = {
    javascript: "js", mjs: "mjs", cjs: "cjs", js: "js",
    typescript: "ts", mts: "mts", cts: "cts", ts: "ts",
    jsx: "jsx", tsx: "tsx",
    python: "py", python3: "py", py: "py",
    ruby: "rb", rb: "rb",
    rust: "rs", rs: "rs",
    golang: "go", go: "go",
    bash: "sh", shell: "sh", sh: "sh", zsh: "sh", fish: "sh",
    powershell: "ps1", ps1: "ps1",
    csharp: "cs", "c#": "cs", cs: "cs",
    "c++": "cpp", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "hpp",
    c: "c", h: "h",
    java: "java", kotlin: "kt", kt: "kt", scala: "scala",
    swift: "swift", dart: "dart", php: "php", perl: "pl", pl: "pl",
    lua: "lua", r: "r", elixir: "ex", ex: "ex", erlang: "erl", erl: "erl", zig: "zig",
    html: "html", htm: "html", svg: "svg", xml: "xml",
    css: "css", scss: "scss", sass: "sass", less: "less", vue: "vue", svelte: "svelte",
    sql: "sql", graphql: "graphql", gql: "graphql",
    json: "json", jsonc: "jsonc", jsonl: "jsonl", yaml: "yaml", yml: "yaml",
    toml: "toml", ini: "ini", csv: "csv", tsv: "tsv",
    markdown: "md", md: "md",
    dockerfile: "dockerfile", docker: "dockerfile", makefile: "makefile",
    txt: "txt", text: "txt", plaintext: "txt"
  };
  function safeCodeExt(lang) {
    const key = String(lang || "").trim().toLowerCase();
    return Object.hasOwn(CODE_EXT, key) ? CODE_EXT[key] : "txt";
  }
  async function extras(doc, opts, ctx, put, names) {
    const has = f => opts.formats.includes(f);
    const add = (key, name, body) => { names[key] = name; put(name, body); };
    if (has("epub")) add("epub", "conversation.epub", await epub(doc, ctx));
    if (has("jsonl")) {
      const lines = records(doc, ctx.t).map(m => JSON.stringify(m));
      add("jsonl", "conversation.jsonl", lines.length ? lines.join("\n") + "\n" : "");
    }
    if (has("prompts")) add("prompts", "prompts.md", toPromptsMarkdown(doc, ctx.t));
    if (has("notion")) {
      add("notion", "notion.md", ns.render.toMarkdown(doc, { ...ctx, obsidian: false }));
      add("notionCsv", "notion.csv", toNotionCsv(doc, ctx.t));
    }
    if (has("code")) {
      const used = new Set();
      const files = ns.render.snippets(doc).map(({ lang, text }, i) => {
        const suffix = safeCodeExt(lang);
        let n = i + 1;
        let file = `code/${String(n).padStart(3, "0")}.${suffix}`;
        while (used.has(file)) { n++; file = `code/${String(n).padStart(3, "0")}.${suffix}`; }
        used.add(file);
        put(file, text);
        const label = lang ? ` (${lang})` : "";
        return `- [${file}](${file})${label}`;
      });
      add("code", "code.md", `# ${doc.title}\n\n${files.join("\n")}\n`);
    }
  }

  // CSI1 | 16-byte random salt | 12-byte nonce | AES-GCM ciphertext and authentication tag.
  async function crypt(input, password, decrypt = false) {
    const bytes = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : null;
    if (!bytes) throw new Error("Invalid CSI1 input");
    if (typeof password !== "string" || !password) throw new Error("Password is required");
    if (decrypt && bytes.length < 48) throw new Error("Invalid CSI1 archive");
    const header = decrypt ? bytes.slice(0, 32) : crypto.getRandomValues(new Uint8Array(32));
    if (!decrypt) header.set(enc.encode("CSI1"));
    if (new TextDecoder().decode(header.slice(0, 4)) !== "CSI1") throw new Error("Invalid CSI1 archive");
    const material = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: header.slice(4, 20) },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const params = { name: "AES-GCM", iv: header.slice(20), additionalData: header };
    if (decrypt) return new Blob([await crypto.subtle.decrypt(params, key, bytes.subarray(32))], { type: "application/zip" });
    return new Blob([header, await crypto.subtle.encrypt(params, key, bytes)], { type: "application/octet-stream" });
  }
  ns.formats = { extras, crypt, mask, redact, records, safeCodeExt, toNotionCsv, toPromptsMarkdown };
  if (typeof module !== "undefined") module.exports = ns.formats;
})();
