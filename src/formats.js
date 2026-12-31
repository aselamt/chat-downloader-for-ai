// Extra formats operate on the selected, rendered messages, never the raw API payload.
(() => {
  const ns = globalThis.__csi ||= {};
  const enc = new TextEncoder();
  const mask = value => String(value)
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b(?:sk-|ghp_|github_pat_|AIza|AKIA|xox[baprs]-)[\w-]{10,}/g, "[key]")
    .replace(/\b(?:Bearer\s+|(?:api[_ -]?key|password|token)\s*[:=]\s*["']?)[\w./+=-]{6,}/gi, "[secret]")
    .replace(/(?<!\w)\+?\d(?:[ ().-]*\d){9,14}(?!\w)/g, "[phone]");
  function redact(value) {
    if (typeof value === "string") return mask(value);
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, redact(v)]));
  }
  function records(doc, t) {
    return doc.messages.map(m => ({ role: m.role, content: ns.render.textLines(m.blocks, t).join("\n"), model: m.model, time: m.time }));
  }
  async function epub(doc, ctx) {
    const xml = s => ns.render.escapeHtml(String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ""));
    const title = xml(doc.title), lang = xml(ctx.lang || "en");
    const body = records(doc, ctx.t).map(m => `<h2>${xml(m.role)}</h2><p>${xml(m.content).replaceAll("\n", "<br/>")}</p>`).join("");
    const xhtml = content => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}"><head><title>${title}</title></head><body>${content}</body></html>`;
    const files = {
      mimetype: "application/epub+zip",
      "META-INF/container.xml": '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      "book.opf": `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:${crypto.randomUUID()}</dc:identifier><dc:title>${title}</dc:title><dc:language>${lang}</dc:language><meta property="dcterms:modified">${new Date().toISOString().slice(0,19)}Z</meta></metadata>
        <manifest><item id="chapter" href="chat.xhtml" media-type="application/xhtml+xml"/><item id="nav" properties="nav" href="nav.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>`,
      "chat.xhtml": xhtml("<h1>" + title + "</h1>" + body),
      "nav.xhtml": xhtml(`<nav epub:type="toc"><h1>${title}</h1><ol><li><a href="chat.xhtml">${title}</a></li></ol></nav>`)
    };
    const blob = await ns.zip.createZip(Object.entries(files).map(([name, text]) => ({ name, data: enc.encode(text) })));
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function extras(doc, opts, ctx, put, names) {
    const has = f => opts.formats.includes(f);
    const add = (key, name, body) => { names[key] = name; put(name, body); };
    if (has("epub")) add("epub", "conversation.epub", await epub(doc, ctx));
    if (has("jsonl")) add("jsonl", "conversation.jsonl", records(doc, ctx.t).map(m => JSON.stringify(m)).join("\n") + "\n");
    if (has("prompts")) add("prompts", "prompts.md", records(doc, ctx.t).filter(m => m.role === "user").map(m => m.content).join("\n\n---\n\n"));
    if (has("notion")) add("notion", "notion.md", ns.render.toMarkdown(doc, { ...ctx, obsidian: false }));
    if (has("code")) {
      const ext = { javascript:"js", typescript:"ts", python:"py", ruby:"rb", rust:"rs", bash:"sh", shell:"sh", csharp:"cs", "c++":"cpp" };
      const files = ns.render.snippets(doc).map(({ lang, text }, i) => {
        const key = (lang || "").toLowerCase();
        const suffix = Object.hasOwn(ext, key) ? ext[key] : /^(js|ts|jsx|tsx|py|go|java|html|css|sql|json|xml|c|cpp|php|sh|swift|yaml|md)$/.test(key) ? key : "txt";
        const file = "code/" + String(i + 1).padStart(3,"0") + "." + suffix;
        put(file, text);
        return "- [" + file + "](" + file + ")";
      });
      add("code", "code.md", "# " + doc.title + "\n\n" + files.join("\n"));
    }
  }

  // CSI1 | 16-byte random salt | 12-byte nonce | AES-GCM ciphertext and authentication tag.
  async function crypt(input, password, decrypt = false) {
    const header = decrypt ? input.slice(0, 32) : crypto.getRandomValues(new Uint8Array(32));
    if (!decrypt) header.set(enc.encode("CSI1"));
    if (new TextDecoder().decode(header.slice(0,4)) !== "CSI1") throw new Error("Invalid CSI1 archive");
    const material = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: header.slice(4,20) },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt","decrypt"]);
    const params = { name: "AES-GCM", iv: header.slice(20), additionalData: header };
    if (decrypt) return new Blob([await crypto.subtle.decrypt(params, key, input.subarray(32))], { type: "application/zip" });
    return new Blob([header, await crypto.subtle.encrypt(params, key, input)], { type: "application/octet-stream" });
  }
  ns.formats = { extras, crypt, mask, redact, records };
  if (typeof module !== "undefined") module.exports = ns.formats;
})();
