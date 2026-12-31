// Run: node tools/test.js — no network; exercises the core against a mock ChatGPT API.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const root = path.join(__dirname, "..");
globalThis.katex = require(path.join(root, "vendor/katex.min.js"));
require(path.join(root, "src/zip.js"));
const markdown = require(path.join(root, "src/markdown.js"));
const render = require(path.join(root, "src/render.js"));
const docx = require(path.join(root, "src/docx.js"));
const core = require(path.join(root, "src/core.js"));
const zip = require(path.join(root, "src/zip.js"));
const sites = require(path.join(root, "src/sites.js"));
const providers = require(path.join(root, "src/providers.js"));
const attachments = require(path.join(root, "src/attachments.js"));
const bulk = require(path.join(root, "src/bulk.js"));
const { tr, en, all: allLocales, check: checkLocales } = require("./locales.js");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log("  ✓", name); }
  catch (error) { console.error("  ✗", name, "\n   ", error.stack); process.exitCode = 1; }
};
const makeT = messages => (key, subs = []) => {
  assert.ok(key in messages, `missing translation key: ${key}`);
  return messages[key].replace(/\{(\d)\}/g, (_, n) => subs[n - 1] ?? "");
};
const t = makeT(en);

const { ID, FILE_TXT, FILE_IMG, FILE_BAD, conversation, files } = require("./fixture.js");
function makeFetch({ failFirst429 = false } = {}) {
  const calls = [];
  let throttled = false;
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
  const impl = async (url, init = {}) => {
    url = new URL(url);
    calls.push({ url: url.href, init });
    if (url.origin === "https://cdn.test") {
      assert.strictEqual(init.credentials, "omit", "no cookies to external servers");
      assert.ok(!init.headers?.Authorization, "no token to external servers");
      const f = files[url.pathname.slice(1)];
      return new Response(f.body, { headers: { "content-type": f.type } });
    }
    assert.strictEqual(init.headers.Authorization, "Bearer TOKEN");
    if (url.pathname === "/backend-api/conversation/11111111-1111-1111-1111-111111111111") {
      if (failFirst429 && !throttled) { throttled = true; return new Response("", { status: 429, headers: { "retry-after": "0" } }); }
      return json(conversation);
    }
    if (url.pathname === `/backend-api/conversation/${ID}/interpreter/download`) {
      assert.strictEqual(url.searchParams.get("sandbox_path"), "/mnt/data/result.csv");
      return json({ download_url: "https://cdn.test/sandbox", file_name: "result.csv" });
    }
    const m = url.pathname.match(/^\/backend-api\/files\/(.+)\/download$/);
    if (m) return files[m[1]] ? json({ download_url: `https://cdn.test/${m[1]}`, file_name: files[m[1]].name }) : json({}, 404);
    if (url.pathname === "/backend-api/conversations") {
      const archived = url.searchParams.get("is_archived") === "true";
      const offset = Number(url.searchParams.get("offset"));
      const total = archived ? 1 : 150;
      const items = Array.from({ length: Math.min(100, total - offset) }, (_, i) => ({ id: `${archived ? "a" : "c"}-${String(offset + i).padStart(6, "0")}`, title: `S${offset + i}`, update_time: "2025-10-01T10:00:00Z" }));
      return json({ items, total });
    }
    return new Response("", { status: 404 });
  };
  return { impl, calls };
}
const makeCtx = (fetchImpl, signal) => {
  const statuses = [];
  return { statuses, ctx: { client: core.createClient({ fetchImpl, origin: "https://chatgpt.com", token: "TOKEN", signal, sleep: async () => {} }), t, signal, lang: "en", status: (m, f) => statuses.push([m, f]) } };
};
const names = r => r.entries.map(e => e.name);

(async () => {
  console.log("render");
  await test("citation markers are removed, entity names kept", () => {
    assert.strictEqual(render.cleanText("aciteturn0search0b 【1†source】c"), "ab c");
    assert.strictEqual(render.cleanText('entity["x","Paris","d"]'), "Paris");
  });
  await test("markdown → html: headings, lists, tables, code", () => {
    const html = render.markdownToHtml("# H\n\n- a\n  - b\n- c\n\n1. x\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```py\nx<1\n```\n\n> quote");
    for (const piece of ["<h1>H</h1>", "<ul><li><p>a</p>\n<ul>", "<ol>", "<table>", '<div class="code"><div class="code-head"><span>py</span>', "x&lt;1</code></pre>", "<blockquote>"]) assert.ok(html.includes(piece) || html.includes(piece.replace("<p>a</p>\n", "a")), `missing: ${piece}\n${html}`);
  });
  await test("html output is XSS-safe", () => {
    const html = render.markdownToHtml('<img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](https://ok.test/?a=1&b="2") ![c](https://evil/x.png) `<s>`');
    assert.ok(!/<img src=x/i.test(html) && !html.includes('href="javascript'), html);
    assert.ok(!html.includes("<s>") && !html.includes("<img"), html);
    assert.ok(html.includes('href="https://ok.test/?a=1&amp;b=&quot;2&quot;"'), html);
  });

  console.log("core");
  await test("single chat: files, branch, steps, sources", async () => {
    const { impl, calls } = makeFetch();
    const { ctx } = makeCtx(impl);
    const r = await core.exportConversation({ id: ID, ctx, opts: { formats: ["md", "html", "txt", "json"], attachments: true, textMode: "2", steps: false } });
    assert.deepStrictEqual(names(r).filter(n => !n.startsWith("attachments/")).sort(), ["conversation.html", "conversation.json", "conversation.md", "conversation.txt"]);
    assert.ok(names(r).includes("attachments/002-notes.txt") && names(r).includes("attachments/001-g.png"), names(r).join());
    assert.strictEqual(r.report.attachments.find(a => a.id === FILE_BAD).status, "failed");
    assert.ok(r.needsReport);
    const md = r.text.md;
    assert.ok(md.startsWith("# Test <b>chat</b>"), md.slice(0, 60));
    assert.ok(md.includes("![001-g.png](attachments/001-g.png)"), "image should be inlined:\n" + md);
    assert.ok(md.includes("````text\nhello ```content```"), "nested code fence should widen:\n" + md);
    assert.ok(md.includes("Here is the result Paris and [file](attachments/004-result.csv)."), "sandbox link should point into the ZIP:\n" + md);
    assert.ok(md.includes("[Example <source>](https://example.com/a)") && !md.includes("[bad]"), md);
    assert.ok(!md.includes("Old branch") && !md.includes("hidden"), "selected branch only, no system message");
    assert.ok(!md.includes("print(") && !md.includes("Thinking it over"), "no steps when steps are off");
    assert.ok(md.includes("missing.pdf — download failed"), md);
    assert.ok(calls.every(c => !c.url.includes("cdn.test") || true));
  });
  await test("with steps on, code and reasoning are shown", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const r = await core.exportConversation({ id: ID, ctx, opts: { formats: ["md", "txt"], attachments: false, textMode: "1", steps: true } });
    assert.ok(r.text.md.includes("\n````python\nprint('```x```')\n````\n"), r.text.md);
    assert.ok(r.text.md.includes("### Reasoning") && r.text.md.includes("### python"), r.text.md);
    assert.ok(!r.text.md.includes("file-BBBB2222 — not downloaded"), "image must not be listed twice");
    assert.ok(r.text.md.includes("> Thinking it over"), r.text.md);
    assert.ok(r.text.md.includes("notes.txt — not downloaded"), "with attachments off, the name is listed");
    assert.ok(!r.needsReport || r.report.unresolved_asset_pointers.length > 0);
    assert.strictEqual(names(r).some(n => n.startsWith("attachments/")), false);
  });
  await test("html: escaping, images and CSP", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const r = await core.exportConversation({ id: ID, ctx, opts: { formats: ["html"], attachments: true, textMode: "1", steps: false } });
    const html = r.text.html;
    assert.ok(html.includes("<title>Test &lt;b&gt;chat&lt;/b&gt;</title>"));
    assert.ok(!html.includes("<script>alert") && (html.match(/<script/gi) || []).length === 1, "only our own script");
    assert.ok(html.includes('class="bubble prose"') && html.includes('class="msg assistant"'), "ChatGPT-like message structure");
    assert.strictEqual((html.match(/class="chat/g) || []).length, 1, "a single chat lists only itself in the sidebar");
    assert.ok(!html.includes("assets/chats.js") && html.includes('<aside class="sidebar">'));
    assert.ok(html.includes('<img alt="001-g.png" src="attachments/001-g.png">'));
    assert.ok(html.includes("default-src 'none'"));
  });
  await test("bulk mode: shared sidebar, relative paths, index.html", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const prefix = "chats/2025-10-01-S-abc/";
    const r = await core.exportConversation({ id: ID, ctx, prefix, opts: { formats: ["html"], attachments: false, textMode: "1", steps: false, sidebar: "multi" } });
    const html = r.text.html;
    assert.ok(html.includes('<script src="../../assets/chats.js"></script>'), "shared data file loads by relative path");
    assert.ok(html.includes('data-root="../../"') && html.includes(`data-current="${prefix}conversation.html"`));
    assert.ok(html.includes('id="q"'), "search box");
    assert.strictEqual((html.match(/class="chat/g) || []).length, 1, "the list is drawn by script; only the <noscript> fallback link is prerendered");
    const index = render.toHtmlIndex(3, { t, lang: "en" });
    assert.ok(index.includes("Pick a chat on the left") && index.includes('data-root=""'));
    const data = render.chatsData([{ t: "</script><b>x", h: "a/b.html", d: "2025-01-01" }]);
    assert.ok(!data.includes("</script>") && data.startsWith("window.CSI_CHATS=[") && JSON.parse(data.slice(17, -2).replace(/\\u003c/g, "<"))[0].t === "</script><b>x");
  });
  await test("retries after 429", async () => {
    const { impl, calls } = makeFetch({ failFirst429: true });
    const { ctx } = makeCtx(impl);
    await core.exportConversation({ id: ID, ctx, opts: { formats: ["md"], attachments: false, textMode: "1", steps: false } });
    assert.strictEqual(calls.filter(c => c.url.endsWith(ID)).length, 2);
  });
  await test("abort signal stops the export", async () => {
    const controller = new AbortController();
    const { ctx } = makeCtx(makeFetch().impl, controller.signal);
    controller.abort();
    await assert.rejects(core.exportConversation({ id: ID, ctx, opts: { formats: ["md"], attachments: true, textMode: "1", steps: false } }), e => e.name === "AbortError");
  });
  await test("chat list is paginated and includes the archive", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const list = await core.listConversations(ctx);
    assert.strictEqual(list.length, 151);
  });
  await test("API requests cannot go to another origin", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    await assert.rejects(ctx.client.api("https://evil.test/x"), /same origin/);
    await assert.rejects(ctx.client.external("http://cdn.test/x"), /HTTPS/);
  });


  console.log("v3 features");
  const PNG_1x1 = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const conv = (messages, extra = {}) => {
    const mapping = {};
    let parent = null;
    messages.forEach((m, i) => { const id = m.id || `m${i}`; mapping[id] = { id, parent, children: [], message: { id, create_time: 1760000000 + i, metadata: {}, recipient: "all", ...m } }; if (parent) mapping[parent].children.push(id); parent = id; });
    return { title: "Special <test>", create_time: 1760000000, update_time: 1760000100, current_node: parent, mapping, ...extra };
  };
  const user = (text, id) => ({ id, author: { role: "user" }, content: { content_type: "text", parts: [text] } });
  const bot = (text, id, metadata = {}) => ({ id, author: { role: "assistant" }, content: { content_type: "text", parts: [text] }, metadata });
  const emptyReport = { attachments: [] };

  await test("math: $…$ in Markdown, MathML in HTML, \\( inside code untouched", () => {
    const c = conv([user("question"), bot("Area \\(\\pi r^2\\) and\n\n\\[\\sum_{i=1}^n i\\]\n\n`\\(code\\)`")]);
    const doc = render.buildDocument(c, { t, report: emptyReport, includeSteps: false });
    const md = render.toMarkdown(doc, { t });
    assert.ok(md.includes("$\\pi r^2$") && md.includes("$$\n\\sum_{i=1}^n i\n$$") && md.includes("`\\(code\\)`"), md);
    const html = render.toHtml(doc, { t, lang: "en" });
    assert.ok(html.includes("<math") && html.includes('display="block"') && html.includes("<code>\\(code\\)</code>"), "expected MathML");
  });

  await test("Deep Research citations become footnotes (MD, HTML, TXT)", () => {
    const refs = { content_references: [
      { matched_text: "citeturn0search0", items: [{ url: "https://a.example/1", title: "Source A" }] },
      { matched_text: "citeturn0search1", items: [{ url: "https://b.example/2", title: "Source B" }, { url: "https://a.example/1", title: "Source A" }] },
      { url: "https://c.example/3", title: "Extra source" }] };
    const c = conv([user("research"), bot("Finding oneciteturn0search0. Finding twociteturn0search1.", "a1", refs)]);
    const doc = render.buildDocument(c, { t, report: emptyReport, includeSteps: false });
    const md = render.toMarkdown(doc, { t });
    assert.ok(md.includes("Finding one[^1]. Finding two[^2][^1].") && md.includes("[^1]: [Source A](https://a.example/1)") && md.includes("[^2]: [Source B](https://b.example/2)"), md);
    assert.ok(md.includes("[Extra source](https://c.example/3)"), "links without a footnote stay under Sources");
    const html = render.toHtml(doc, { t, lang: "en" });
    assert.ok(html.includes('<sup class="fn"><a href="#fn-1">1</a></sup>') && html.includes('<li id="fn-2" value="2">'), "HTML footnotes");
    assert.ok(render.toText(doc, { t }).includes("Finding one[1]"));
  });

  await test("Canvas: create plus update shows the latest content, even with steps off", () => {
    const create = { author: { role: "assistant" }, recipient: "canmore.create_textdoc", content: { content_type: "code", text: JSON.stringify({ name: "Plan", type: "document", content: "# Plan\n\nFirst draft" }) } };
    const update = { author: { role: "assistant" }, recipient: "canmore.update_textdoc", content: { content_type: "code", text: JSON.stringify({ updates: [{ pattern: "First draft", replacement: "Final version $1", multiple: false }] }) } };
    const code = { author: { role: "assistant" }, recipient: "canmore.create_textdoc", content: { content_type: "code", text: JSON.stringify({ name: "app", type: "code/python", content: "print(1)" }) } };
    const doc = render.buildDocument(conv([user("write"), create, update, code]), { t, report: emptyReport, includeSteps: false });
    const md = render.toMarkdown(doc, { t });
    assert.ok(md.includes("**Canvas — Plan**") && md.includes("Final version $1") && md.includes("(updated)") && md.includes("```python\nprint(1)\n```"), md);
    assert.ok(render.toHtml(doc, { t, lang: "en" }).includes('<div class="canvas"><div class="canvas-head">Canvas · Plan'));
  });

  await test("generated images (tool message) show as a ChatGPT message even with steps off", () => {
    const dalle = { author: { role: "tool", name: "dalle.text2im" }, content: { content_type: "multimodal_text", parts: [{ content_type: "image_asset_pointer", asset_pointer: "sediment://file_abc123" }, "DALL·E displayed 1 image"] } };
    const report = { attachments: [{ kind: "file", id: "file_abc123", status: "downloaded", archive_path: "attachments/001-x.png", message_ids: ["d1"] }] };
    const doc = render.buildDocument(conv([user("draw"), { ...dalle, id: "d1" }]), { t, report, includeSteps: false });
    assert.strictEqual(doc.messages.at(-1).role, "assistant");
    assert.ok(render.toMarkdown(doc, { t }).includes("![001-x.png](attachments/001-x.png)") && !render.toMarkdown(doc, { t }).includes("DALL·E displayed"));
  });

  await test("message selection: only picked messages, their attachments and the preceding tool step", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const r = await core.exportConversation({ id: ID, ctx, opts: { formats: ["md"], attachments: true, textMode: "1", steps: true, messageIds: ["u1"] } });
    const md = r.text.md;
    assert.ok(md.includes("Hello") && !md.includes("Heading") && !md.includes("print("), md);
    assert.deepStrictEqual(r.report.attachments.map(a => a.id).sort(), [FILE_TXT, FILE_IMG, FILE_BAD].sort(), "only the picked message's attachments (not the sandbox file)");
    const summaries = render.messageSummaries(render.buildDocument(conversation, { t, report: emptyReport, includeSteps: false }));
    assert.deepStrictEqual(summaries.map(s => [s.id, s.role]), [["u1", "user"], ["a2", "assistant"]]);
    assert.ok(summaries[1].preview.startsWith("Heading Here is the result Paris"), summaries[1].preview);
  });

  await test("Obsidian: YAML frontmatter and a note named after the title", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const r = await core.exportConversation({ id: ID, ctx, opts: { formats: ["md"], attachments: false, textMode: "1", steps: false, obsidian: true } });
    assert.strictEqual(r.names.md, "Test _b_chat__b_.md");
    const md = r.text.md;
    assert.ok(md.startsWith('---\ntitle: "Test <b>chat</b>"\nsource: "https://chatgpt.com/c/' + ID + '"'), md.slice(0, 200));
    assert.ok(/\ncreated: 2025-10-\d\dT/.test(md) && md.includes('model: "gpt-test"') && md.includes("tags:\n  - chatgpt\n---\n"), md.slice(0, 400));
  });

  await test("Word (.docx): valid package, text, table, link, image; readable by macOS textutil", async () => {
    const c = conv([user("Hello **bold** and [link](https://ex.com)"), bot("## Heading\n\n- one\n  - inner\n1. ordered\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1 < 2;\n```\n\n> quote\n\nMath \\(x^2\\) and ![g](attachments/001-g.png) & <naïve>", "a1")]);
    const doc = render.buildDocument(c, { t, report: emptyReport, includeSteps: false });
    doc.messages[1].blocks.push({ type: "image", src: "attachments/001-g.png" });
    const bytes = await docx.build([{ doc, images: new Map([["attachments/001-g.png", PNG_1x1]]) }], { t });
    const file = path.join(os.tmpdir(), `csi-${process.pid}.docx`);
    fs.writeFileSync(file, bytes);
    try {
      const out = execFileSync("python3", ["-c", `
import zipfile,sys
from xml.dom import minidom
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
for n in z.namelist():
    if n.endswith(".xml") or n.endswith(".rels"): minidom.parseString(z.read(n))
d=z.read("word/document.xml").decode()
assert d.count("<w:drawing>")==2, d.count("<w:drawing>")
assert "word/media/image1.png" in z.namelist() and "<w:tbl>" in d and "<w:hyperlink" in d and "Consolas" not in d
assert "&lt;naïve&gt;" in d and "x^2" in d
print("ok")`, file]).toString().trim();
      assert.strictEqual(out, "ok");
      let text;
      try { text = execFileSync("textutil", ["-convert", "txt", "-stdout", file]).toString(); }
      catch (error) { if (error.code !== "ENOENT") throw error; console.log("    (textutil is macOS only; skipped)"); return; }
      for (const piece of ["Special <test>", "Hello bold and link", "Heading", "const x = 1 < 2;", "quote", "one", "inner"]) assert.ok(text.includes(piece), `missing from textutil output: ${piece}\n${text}`);
    } finally { fs.unlinkSync(file); }
  });

  await test("PDF print page: no script, data: URI images, page break between chats", () => {
    const doc = render.buildDocument(conv([user("a"), bot("b \\(x\\)")]), { t, report: emptyReport, includeSteps: false });
    doc.messages[1].blocks.push({ type: "image", src: "attachments/001-g.png" });
    const html = render.toPrintHtml([{ doc, images: new Map([["attachments/001-g.png", "data:image/png;base64,AAA"]]) }, { doc, images: new Map() }], { t, lang: "en" });
    assert.ok(!/<script/i.test(html) && html.includes('src="data:image/png;base64,AAA"') && html.includes(".conv+.conv{break-before:page}") && html.includes("<math"));
    assert.ok(html.includes("default-src 'none'; img-src data:"));
    assert.strictEqual((html.match(/<section class="conv">/g) || []).length, 2);
  });

  await test("gallery: downloaded images are collected; images can be downloaded alone", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const r = await core.exportConversation({ id: ID, ctx, prefix: "chats/x/", opts: { formats: ["md"], attachments: false, gallery: true, textMode: "1", steps: false } });
    assert.deepStrictEqual(r.report.attachments.filter(a => a.status === "downloaded").map(a => a.name), ["file-BBBB2222"], "with attachments off, only images are downloaded");
    assert.deepStrictEqual(r.gallery.map(g => g.src), ["chats/x/attachments/001-g.png"]);
    const html = render.toGalleryHtml(r.gallery.map(g => ({ ...g, href: "chats/x/conversation.md" })), { t, lang: "en", multi: false });
    assert.ok(html.includes('<img loading="lazy" alt="Test &lt;b&gt;chat&lt;/b&gt;" src="chats/x/attachments/001-g.png">') && html.includes("1 images"));
  });

  await test("chat list flags projects, GPTs and the archive", async () => {
    const json = obj => new Response(JSON.stringify(obj), { headers: { "content-type": "application/json" } });
    const fetchImpl = async url => {
      url = new URL(url);
      if (url.pathname === "/backend-api/conversations") return json(url.searchParams.get("is_archived") ? { items: [{ id: "arch", title: "Old", update_time: "2025-01-01T00:00:00Z" }], total: 1 }
        : { items: [{ id: "c1", title: "Normal", update_time: "2025-03-01T00:00:00Z" }, { id: "g1", title: "With a GPT", gizmo_id: "g-abc", update_time: "2025-02-01T00:00:00Z" }], total: 2 });
      if (url.pathname === "/backend-api/gizmos/snorlax/sidebar") return json({ items: [{ gizmo: { gizmo: { id: "g-p-123", display: { name: "Thesis" } } } }], cursor: null });
      if (url.pathname === "/backend-api/gizmos/g-p-123/conversations") return json({ items: [{ id: "p1", title: "In a project", update_time: 1760000000 }], cursor: null });
      return new Response("", { status: 404 });
    };
    const { ctx } = makeCtx(fetchImpl);
    const list = await core.listConversations(ctx);
    const by = Object.fromEntries(list.map(i => [i.id, i]));
    assert.ok(by.arch.archived && !by.c1.archived && by.g1.gpt && by.p1.project === "Thesis" && !by.p1.gpt, JSON.stringify(list));
    assert.strictEqual(by.p1.update_time, new Date(1760000000 * 1000).toISOString());
    assert.deepStrictEqual(list.map(i => i.id), ["p1", "c1", "g1", "arch"], "sorted newest first");
  });

  await test("shared link: flat message list becomes a chain; no token without a session", async () => {
    let auth = "unset";
    const fetchImpl = async (url, init) => {
      auth = init.headers.Authorization;
      return new Response(JSON.stringify({ title: "Shared", linear_conversation: [{ id: "r" }, { id: "x", message: user("question", "x") }, { id: "y", message: bot("answer", "y") }] }), { headers: { "content-type": "application/json" } });
    };
    const ctx = { client: core.createClient({ fetchImpl, origin: "https://chatgpt.com", token: null, sleep: async () => {} }), t, status() {} };
    const c = await core.loadConversation(ctx, "s1", { share: true });
    assert.strictEqual(auth, undefined);
    assert.strictEqual(c.current_node, "y");
    const doc = render.buildDocument(c, { t, report: emptyReport, includeSteps: false });
    assert.deepStrictEqual(doc.messages.map(m => m.role), ["user", "assistant"]);
  });

  console.log("zip");
  await test("valid ZIP: unzip -t, contents and compression", async () => {
    const { ctx } = makeCtx(makeFetch().impl);
    const r = await core.exportConversation({ id: ID, ctx, opts: { formats: ["md", "json"], attachments: true, textMode: "2", steps: false } });
    r.entries.push({ name: "large-unicode-ğüşiöç-日本.txt", data: new TextEncoder().encode("hello world ".repeat(5000)) });
    const blob = await zip.createZip(r.entries);
    const file = path.join(os.tmpdir(), `csi-${process.pid}.zip`);
    fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
    try {
      const out = execFileSync("python3", ["-c", `
import zipfile,sys,json
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
info={i.filename:i for i in z.infolist()}
big=info["large-unicode-ğüşiöç-日本.txt"]; assert big.compress_type==8 and big.compress_size<big.file_size/10
assert info["attachments/001-g.png"].compress_type==0
assert z.read("attachments/001-g.png")[:4]==b"\\x89PNG"
assert "hello" in z.read("conversation.md").decode()
assert json.loads(z.read("conversation.json"))["title"].startswith("Test")
assert info["conversation.md"].date_time[0]>=2025
print("ok")`, file]).toString();
      assert.strictEqual(out.trim(), "ok");
      assert.ok(execFileSync("unzip", ["-tq", file]).toString().includes("No errors"));
    } finally { fs.unlinkSync(file); }
  });

  console.log("other sites (mock APIs)");
  // route(url, init) returns a JSON body, or [status, body].
  const siteCtx = (key, route, env = {}) => {
    const provider = providers.byKey[key];
    const calls = [];
    const fetchImpl = async (href, init = {}) => {
      const url = new URL(href);
      assert.strictEqual(url.origin, provider.origins[0], "only the site itself is asked");
      calls.push({ url, init });
      const answer = route(url, init);
      const [status, body] = Array.isArray(answer) && typeof answer[0] === "number" ? answer : answer === undefined ? [404, {}] : [200, answer];
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
    const storage = env.storage || {};
    return { calls, ctx: { t, lang: "en", provider, status() {}, client: core.createClient({ fetchImpl, origin: provider.origins[0], sleep: async () => {} }),
      env: { localStorage: { getItem: k => storage[k] ?? null }, sessionStorage: { getItem: k => env.session?.[k] ?? null }, cookie: env.cookie || "", resources: () => env.resources || [] } } };
  };
  const exportSite = async (ctx, id, opts = {}) => core.exportConversation({ id, ctx, opts: { formats: ["md", "html", "txt", "json", "csv", "docx"], steps: true, ...opts } });

  await test("sites: tab addresses map to the right adapter and chat ID", () => {
    const cases = [
      ["https://claude.ai/chat/11111111-1111-1111-1111-111111111111", "claude", "11111111-1111-1111-1111-111111111111"],
      ["https://chat.deepseek.com/a/chat/s/22222222-2222-2222-2222-222222222222", "deepseek", "22222222-2222-2222-2222-222222222222"],
      ["https://grok.com/c/33333333-3333-3333-3333-333333333333?rid=r", "grok", "33333333-3333-3333-3333-333333333333"],
      ["https://grok.com/", "grok", null],
      ["https://x.com/i/grok?conversation=1800000000000000001", "xgrok", "1800000000000000001"],
      ["https://x.com/i/grok", "xgrok", null],
      ["https://chat.qwen.ai/c/44444444-4444-4444-4444-444444444444", "qwen", "44444444-4444-4444-4444-444444444444"],
      ["https://chat.mistral.ai/work", "mistral", null],
      ["https://chat.mistral.ai/work/55555555-5555-5555-5555-555555555555", "mistral", "55555555-5555-5555-5555-555555555555"],
      ["https://www.perplexity.ai/search/what-is-zip-abc123", "perplexity", "what-is-zip-abc123"],
      ["https://www.perplexity.ai/session/66666666-6666-6666-6666-666666666666", "perplexity", "66666666-6666-6666-6666-666666666666"],
      ["https://www.perplexity.ai/session/new", "perplexity", null],
      ["https://www.perplexity.ai/", "perplexity", null]
    ];
    for (const [url, key, id] of cases) {
      assert.strictEqual(providers.forUrl(url)?.key, key, url);
      assert.strictEqual(providers.chatId(url), id, url);
    }
    for (const url of ["https://x.com/home", "https://x.com/i/grokking", "https://grok.com.evil.test/c/x", "http://grok.com/", "https://chatgpt.com/", "", undefined]) assert.strictEqual(providers.forUrl(url), null, String(url));
    assert.strictEqual(sites.kindOf("https://gemini.google.com/app/0123456789abcdef"), "gemini");
    assert.strictEqual(sites.kindOf("https://gemini.google.com/u/1/gem/coder/0123456789abcdef"), "gemini");
    assert.strictEqual(sites.kindOf("https://gemini.google.com/app"), null);
  });

  await test("Claude: paged list; branch, thinking, artifacts, attachments", async () => {
    const { ctx } = siteCtx("claude", url => {
      if (url.pathname === "/api/organizations/org-1/chat_conversations_v2") {
        const offset = Number(url.searchParams.get("offset"));
        return { data: [{ uuid: `c${offset}`, name: `Chat ${offset}`, updated_at: `2026-01-0${offset + 1}T00:00:00Z` }], has_more: offset < 1 };
      }
      if (url.pathname === "/api/organizations/org-1/chat_conversations/abc") return { name: "Claude chat", created_at: "2026-01-01T00:00:00Z", current_leaf_message_uuid: "m2", model: "claude-x", chat_messages: [
        { uuid: "m1", sender: "human", index: 0, content: [{ type: "text", text: "Write code" }], attachments: [{ file_name: "a.txt", extracted_content: "attached words" }] },
        { uuid: "old", sender: "assistant", index: 1, parent_message_uuid: "m1", content: [{ type: "text", text: "discarded answer" }] },
        { uuid: "m2", sender: "assistant", index: 2, parent_message_uuid: "m1", content: [{ type: "thinking", thinking: "let me think" }, { type: "text", text: "Here:" },
          { type: "tool_use", name: "artifacts", input: { id: "x", title: "Script", language: "python", content: "print(1)" } },
          { type: "tool_use", name: "create_file", input: { path: "/out/notes.md", file_text: "draft words" } },
          { type: "tool_use", name: "create_file", input: { path: "/tmp/scratch.sh", file_text: "not handed over" } },
          { type: "tool_use", name: "str_replace", input: { path: "/out/notes.md", old_str: "draft", new_str: "final" } },
          { type: "tool_use", name: "present_files", input: { filepaths: ["/out/notes.md", "/out/report.docx"] } }] }
      ] };
    }, { cookie: "a=1; lastActiveOrg=org-1" });
    assert.deepStrictEqual((await core.listConversations(ctx)).map(c => c.id), ["c1", "c0"]);
    const r = await exportSite(ctx, "abc");
    for (const piece of ["# Claude chat", "attached words", "Here:", "**Script**", "```python", "print(1)", "let me think", "## Claude"]) assert.ok(r.text.md.includes(piece), `${piece}\n${r.text.md}`);
    assert.ok(!r.text.md.includes("discarded answer"));
    for (const piece of ["**notes.md**", "```md\nfinal words\n```", "📎 report.docx"]) assert.ok(r.text.md.includes(piece), `${piece}\n${r.text.md}`);
    assert.ok(!r.text.md.includes("not handed over") && !r.text.md.includes("draft words"), r.text.md);
    assert.strictEqual(r.doc.url, "https://claude.ai/chat/abc");
  });

  await test("DeepSeek: token from storage, cursor paging, thinking and citations", async () => {
    const ok = biz_data => ({ code: 0, data: { biz_code: 0, biz_data } });
    const { ctx, calls } = siteCtx("deepseek", url => {
      if (url.pathname === "/api/v0/chat_session/fetch_page") return url.searchParams.has("lte_cursor.updated_at")
        ? ok({ chat_sessions: [{ id: "s2", title: "Older", updated_at: 1700000000 }], has_more: false })
        : ok({ chat_sessions: [{ id: "s1", title: "Newer", updated_at: 1800000000, pinned: false }], has_more: true });
      if (url.pathname === "/api/v0/chat/history_messages") return ok({ chat_session: { title: "Deep", current_message_id: 2 }, chat_messages: [
        { message_id: 1, parent_id: null, role: "USER", fragments: [{ type: "REQUEST", content: "Search it, arr[1]" }] },
        { message_id: 2, parent_id: 1, role: "ASSISTANT", fragments: [{ type: "THINK", content: "hmm" }, { type: "SEARCH", results: [{ cite_index: 1, url: "https://ex.com/a", title: "A" }] },
          { type: "RESPONSE", content: "Found [citation:1]. `x[citation:1]`" }] }] });
    }, { storage: { userToken: JSON.stringify({ value: "tk" }) } });
    assert.deepStrictEqual((await core.listConversations(ctx)).map(c => c.id), ["s1", "s2"]);
    assert.strictEqual(calls[0].init.headers.authorization, "Bearer tk");
    const r = await exportSite(ctx, "s1");
    assert.ok(r.text.md.includes("Found [^1].") && r.text.md.includes("[^1]: [A](https://ex.com/a)") && r.text.md.includes("`x[citation:1]`") && r.text.md.includes("hmm"), r.text.md);
    const signedOut = siteCtx("deepseek", () => ({}));
    await assert.rejects(core.listConversations(signedOut.ctx), /No DeepSeek session/);
  });

  await test("Grok (grok.com): response tree, shown branch, sources", async () => {
    const id = "33333333-3333-3333-3333-333333333333";
    const { ctx, calls } = siteCtx("grok", (url, init) => {
      const p = url.pathname;
      if (p === "/rest/app-chat/conversations") return url.searchParams.get("pageToken") ? { conversations: [{ conversationId: "g2", title: "Two", modifyTime: "2026-01-01T00:00:00Z" }] }
        : { conversations: [{ conversationId: "g1", title: "One", modifyTime: "2026-02-01T00:00:00Z" }], nextPageToken: "n" };
      if (p === `/rest/app-chat/conversations/${id}/response-node`) return { responseNodes: [{ responseId: "u1" }, { responseId: "a1", parentResponseId: "u1" }, { responseId: "a2", parentResponseId: "u1" }] };
      if (p === `/rest/app-chat/conversations/${id}/load-responses`) {
        assert.strictEqual(init.method, "POST");
        assert.deepStrictEqual(JSON.parse(init.body), { responseIds: ["u1", "a1", "a2"] });
        return { responses: [{ responseId: "u1", sender: "human", message: "Hi", createTime: "2026-01-01T00:00:00Z" },
          { responseId: "a1", sender: "ASSISTANT", message: "First answer", createTime: "2026-01-01T00:00:01Z" },
          { responseId: "a2", sender: "ASSISTANT", message: 'Second <grok:render card_id="k" card_type="citation_card"></grok:render>', createTime: "2026-01-01T00:00:02Z",
            cardAttachmentsJson: [JSON.stringify({ id: "k", url: "https://ex.com/g" })], generatedImageUrls: ["users/1/image.jpg"] }] };
      }
      if (p === `/rest/app-chat/conversations_v2/${id}`) return { conversation: { title: "Grok chat" } };
    });
    assert.deepStrictEqual((await core.listConversations(ctx)).map(c => c.id), ["g1", "g2"]);
    const newest = await exportSite(ctx, id);
    assert.ok(newest.text.md.includes("# Grok chat") && newest.text.md.includes("Second [^1]") && newest.text.md.includes("https://assets.grok.com/users/1/image.jpg") && !newest.text.md.includes("First answer"), newest.text.md);
    const chosen = await core.loadConversation(ctx, id, { url: `https://grok.com/c/${id}?rid=a1` });
    assert.strictEqual(chosen.current_node, "a1");
    assert.ok(calls.some(c => c.url.pathname.endsWith("load-responses")));
  });

  await test("Grok (x.com): GraphQL with the page's query ID and session", async () => {
    const { ctx, calls } = siteCtx("xgrok", url => {
      const [, queryId, operation] = url.pathname.match(/^\/i\/api\/graphql\/([\w-]+)\/(\w+)$/);
      const variables = JSON.parse(url.searchParams.get("variables"));
      if (operation === "GrokHistory") { assert.strictEqual(queryId, "FRESH-id"); return { data: { grok_conversation_history: { items: [{ grokConversation: { rest_id: "1800000000000000001" }, title: "X chat", created_at_ms: 1760000000000 }] } } }; }
      assert.strictEqual(variables.restId, "1800000000000000001");
      return { data: { grok_conversation_items_by_rest_id: { items: [
        { chat_item_id: "2", sender_type: "Agent", message: "Answer", created_at_ms: 1760000000000 },
        { chat_item_id: "1", sender_type: "User", message: "Question", created_at_ms: 1760000000000 }] } } };
    }, { cookie: "ct0=csrf123", resources: ["https://x.com/i/api/graphql/FRESH-id/GrokHistory?variables=%7B%7D"] });
    assert.deepStrictEqual((await core.listConversations(ctx)).map(c => c.title), ["X chat"]);
    const r = await exportSite(ctx, "1800000000000000001");
    assert.ok(r.text.md.indexOf("Question") < r.text.md.indexOf("Answer") && r.text.md.includes("# X chat"), r.text.md);
    assert.strictEqual(calls[0].init.headers["x-csrf-token"], "csrf123");
    assert.ok(calls[0].init.headers.authorization.startsWith("Bearer "));
    assert.strictEqual(r.doc.tag, "grok-x");
  });

  await test("Qwen: message tree, reasoning; app version header; sign-in error", async () => {
    const { ctx, calls } = siteCtx("qwen", url => {
      if (url.pathname === "/api/v2/chats/") return { success: true, data: url.searchParams.get("page") === "1" ? [{ id: "q1", title: "Q", updated_at: 1760000000 }] : [] };
      return { success: true, data: { title: "Qwen chat", chat: { history: { currentId: "b", messages: {
        a: { role: "user", content: "Ask", timestamp: 1 },
        b: { role: "assistant", parentId: "a", timestamp: 2, content_list: [{ phase: "think", content: "pondering" }, { phase: "answer", content: "Reply" }] } } } } } };
    }, { storage: { token: "tk" }, resources: ["https://assets.alicdn.com/g/qwenweb/qwen-chat-fe/1.2.3/js/main.js"] });
    assert.deepStrictEqual((await core.listConversations(ctx)).map(c => c.id), ["q1"]);
    assert.strictEqual(calls[0].init.headers.version, "1.2.3");
    const r = await exportSite(ctx, "q1");
    assert.ok(r.text.md.includes("Reply") && r.text.md.includes("pondering") && r.text.md.includes("Ask"), r.text.md);
    await assert.rejects(core.listConversations(siteCtx("qwen", () => [401, {}]).ctx), /No Qwen session/);
  });

  await test("Mistral: tRPC list and chat", async () => {
    const wrap = (...values) => values.map(json => ({ result: { data: { json } } }));
    const { ctx } = siteCtx("mistral", url => {
      if (url.pathname === "/api/trpc/chat.last") return wrap(JSON.parse(url.searchParams.get("input"))[0].json.cursor
        ? { items: [] } : { items: [{ id: "m1", generatedTitle: "M", updatedAt: "2026-01-01T00:00:00Z" }], nextCursor: "c" });
      if (url.pathname === "/api/trpc/canva.all") return wrap({ items: [{ messageId: "a", type: "text/markdown", title: "Plan", content: "# Canvas body" },
        { messageId: "a", type: "text/x-python", title: "Code", content: "print(2)" }] });
      return wrap({ title: "Mistral chat" }, { items: [
        { id: "a", role: "assistant", createdAt: "2026-01-01T00:00:02Z", contentChunks: [{ type: "text", text: "Bonjour" }] },
        { id: "first", role: "user", createdAt: "2026-01-01T00:00:01Z", content: "Earlier" },
        { id: "u0", role: "user", createdAt: "2026-01-01T00:00:02Z", content: "Premier" },
        { id: "u", role: "user", createdAt: "2026-01-01T00:00:02Z", content: "Salut", files: [{ name: "f.pdf" }] }] });
    });
    assert.deepStrictEqual((await core.listConversations(ctx)).map(c => c.title), ["M"]);
    const r = await exportSite(ctx, "m1");
    assert.match(r.text.md, /Earlier.*Premier.*Salut.*Bonjour/s);
    assert.ok(r.text.md.includes("📎 f.pdf") && r.text.md.includes("## Le Chat"), r.text.md);
    for (const piece of ["**Plan**", "# Canvas body", "**Code**", "```python\nprint(2)\n```"]) assert.ok(r.text.md.includes(piece), `${piece}\n${r.text.md}`);
  });

  await test("Perplexity: account header; thread list, paged entries, citations; library fallback", async () => {
    const entry = (n, answer) => ({ uuid: `e${n}`, query_str: `Question ${n}`, blocks: [
      { intended_usage: "ask_text", markdown_block: { answer } }, { web_result_block: { web_results: [{ url: "https://ex.com/p", name: "P" }] } }] });
    const account = "12345678-1234-1234-1234-123456789abc";
    const { ctx, calls } = siteCtx("perplexity", (url, init) => {
      if (url.pathname === "/rest/thread/list_ask_threads") return [{ slug: "what-is-zip-abc123", title: "Zip", last_query_datetime: "2026-01-01T00:00:00" }];
      if (url.pathname === "/rest/thread/what-is-zip-abc123") return url.searchParams.get("offset") === "0"
        ? { thread_metadata: { title: "Zip thread" }, entries: [entry(1, "It is an archive [1].")], has_next_page: true, next_cursor: 50 }
        : { entries: [entry(2, "Second")], has_next_page: false };
    }, { session: { "pplx-active-account": account } });
    assert.deepStrictEqual((await core.listConversations(ctx)).map(c => c.id), ["what-is-zip-abc123"]);
    const r = await exportSite(ctx, "what-is-zip-abc123");
    for (const piece of ["# Zip thread", "Question 1", "It is an archive [^1].", "[^1]: [P](https://ex.com/p)", "Question 2", "Second"]) assert.ok(r.text.md.includes(piece), `${piece}\n${r.text.md}`);
    assert.ok(calls.length && calls.every(c => c.init.headers["x-pplx-account"] === account), "every request names the account");
    const long = siteCtx("perplexity", () => ({ thread_metadata: { title: `Line one\n${"long ".repeat(100)}` }, entries: [entry(1, "A")], has_next_page: false }));
    assert.strictEqual((await core.loadConversation(long.ctx, "abc")).title, `Line one ${"long ".repeat(100)}`.slice(0, 200));
    // Signed out, the list is empty without an error: that must not pass for "no chats".
    await assert.rejects(core.listConversations(siteCtx("perplexity", url => url.pathname === "/rest/thread/list_ask_threads" ? [] : [401, {}]).ctx), /Perplexity/);
    const fallback = siteCtx("perplexity", url => url.pathname === "/api/graphql"
      ? { data: { viewer: { recentGroup: { items: { edges: [{ node: { title: "From library", object: { slug: "s-1", updatedAt: "2026-01-02T00:00:00Z" } } }] } } } } } : [500, {}]);
    assert.deepStrictEqual((await core.listConversations(fallback.ctx)).map(c => c.title), ["From library"]);
  });

  await test("a site that answers in another shape is reported, not exported empty", async () => {
    for (const key of ["claude", "deepseek", "grok", "xgrok", "qwen", "mistral", "perplexity"]) {
      const { ctx } = siteCtx(key, () => ({ unexpected: true }), { cookie: "lastActiveOrg=o; ct0=c", storage: { userToken: "t" } });
      await assert.rejects(core.loadConversation(ctx, "abc"), Error, key);
    }
  });

  console.log("CSV, table of contents, file names");
  await test("CSV: one row per message, quoted, formulas neutralised", () => {
    const doc = render.buildDocument(conv([user('=HYPERLINK("x") , "quoted"'), bot("line1\nline2")]), { t, report: emptyReport, includeSteps: false });
    const csv = render.toCsv(doc, { t });
    assert.ok(csv.startsWith("\ufeff\"index\",\"role\""), csv);
    assert.ok(csv.includes(`"'=HYPERLINK(""x"") , ""quoted"""`) && csv.includes('"line1\nline2"'), csv);
    assert.strictEqual(csv.split("\r\n").filter(Boolean).length, 3);
  });
  await test("table of contents: prompts linked in Markdown, HTML, print; listed in TXT and Word", async () => {
    const doc = render.buildDocument(conv([user("First [question]"), bot("a"), user("Second"), bot("b")]), { t, report: emptyReport, includeSteps: false });
    const md = render.toMarkdown(doc, { t, toc: true });
    assert.ok(md.includes("## Contents") && md.includes("1. [First \\[question\\]](#msg-0)") && md.includes("2. [Second](#msg-2)") && md.includes('<a id="msg-2"></a>'), md);
    const html = render.toHtml(doc, { t, toc: true });
    assert.ok(html.includes('<a href="#msg-2">Second</a>') && html.includes('<article class="msg user" id="msg-2">'));
    const print = render.toPrintHtml([{ doc }, { doc }], { t, toc: true });
    assert.ok(print.includes('href="#msg-1-2"') && print.includes('id="msg-1-2"'));
    assert.ok(render.toText(doc, { t, toc: true }).includes("Contents:\n1. First [question]\n2. Second"));
    const withToc = await docx.build([{ doc }], { t, toc: true }), without = await docx.build([{ doc }], { t });
    assert.ok(withToc.length > without.length);
    for (const plain of [render.toMarkdown(doc, { t }), render.toHtml(doc, { t })]) assert.ok(!plain.includes("msg-0") && !plain.includes("Contents"));
  });
  await test("file names: default, pattern, unsafe characters, short IDs", () => {
    const values = { title: "A/B: test?", date: "2026-03-04", site: "grok", id: "0123456789-abc" };
    assert.strictEqual(core.fileName("", values), "A_B_ test_-01234567");
    assert.strictEqual(core.fileName("{date} {site} {title}", values), "2026-03-04 grok A_B_ test_");
    assert.strictEqual(core.fileName("../{id}", values), "__01234567");
    assert.strictEqual(core.shortId("1800000000000000001"), "00000001");
    assert.strictEqual(core.shortId("what-is-zip-abc123"), "p-abc123");
  });

  console.log("translations / UI");
  await test("sites: only AI Mode and Antigravity web addresses are recognized", () => {
    assert.strictEqual(sites.kindOf("https://www.google.com/search?udm=50&q=x"), "aimode");
    assert.strictEqual(sites.kindOf("https://www.google.com/search?mtid=abc"), "aimode");
    assert.strictEqual(sites.kindOf("https://antigravity.google.com/c/11111111-1111-1111-1111-111111111111"), "antigravity");
    for (const url of ["https://www.google.com/search?q=udm=50", "https://www.google.com/maps?udm=50", "http://www.google.com/search?udm=50",
      "https://google.com.evil.test/search?udm=50", "https://antigravity.google/docs", "https://chatgpt.com/c/x", "", undefined]) assert.strictEqual(sites.kindOf(url), null, String(url));
  });

  await test("sites: windows of a scrolled list are joined at the overlap, repeats included", () => {
    const merge = (...windows) => windows.reduce((list, window) => sites.mergeWindow(list, window), []).join("");
    assert.strictEqual(merge(["a", "b", "c"], ["b", "c", "d"], ["d", "e"]), "abcde");
    assert.strictEqual(merge(["go", "x", "go"], ["go", "y", "go"]), "goxgoygo");
    assert.strictEqual(merge(["a", "b"], ["a", "b"], ["c"]), "abc");
  });

  await test("sites: a captured transcript renders with its own name, link, tag and sources", async () => {
    const transcript = sites.toConversation("aimode", { id: "0123456789abcdef", url: "https://www.google.com/search?udm=50&q=x", title: "Captured", messages: [
      { id: "t1-q", role: "user", text: "Question?" },
      { id: "t1-a", role: "assistant", text: "Answer with sandbox:/mnt/data/x.txt and file-service://file-abc", sources: [{ url: "https://example.com/a", title: "Example" }] }
    ] });
    let requests = 0;
    const ctx = { t, lang: "en", status() {}, client: { api: async () => { requests++; throw new Error("no requests expected"); } } };
    const result = await core.exportConversation({ id: transcript.conversation_id, ctx, conversation: transcript,
      opts: { formats: ["md", "html", "txt", "json"], attachments: true, textMode: "1", steps: false, obsidian: true } });
    assert.strictEqual(requests, 0, "page text must not be read as attachment references");
    assert.deepStrictEqual(result.report.attachments, []);
    const md = result.text.md;
    assert.ok(md.includes("## AI Mode") && !md.includes("ChatGPT"), md);
    assert.ok(md.includes('source: "https://www.google.com/search?udm=50&q=x"') && md.includes("  - google-ai-mode\n"), md);
    assert.ok(md.includes("- [Example](https://example.com/a)"), md);
    assert.ok(result.text.html.includes("<span>AI Mode</span>"));
    assert.deepStrictEqual(render.messageSummaries(result.doc).map(m => m.id), ["t1-q", "t1-a"]);
    const only = await core.exportConversation({ id: "x", ctx, conversation: transcript, opts: { formats: ["md"], messageIds: ["t1-q"] } });
    assert.ok(only.text.md.includes("Question?") && !only.text.md.includes("Answer with"));
  });

  await test("every key used in code exists in both languages", () => {
    const keys = new Set();
    for (const file of ["src/exporter.js", "src/sites.js", "src/core.js", "src/providers.js", "src/render.js", "src/docx.js", "src/background.js", "src/page-button.js", "src/manager.js", "src/bulk.js", "sidepanel.js", "print.js"]) {
      const content = fs.readFileSync(path.join(root, file), "utf8");
      for (const m of content.matchAll(/\bt\(\s*"(\w+)"|t\(\s*[^"')]*\?\s*"(\w+)"\s*:\s*"(\w+)"|\btrMsg\(\s*t,\s*"(\w+)"/g)) [m[1], m[2], m[3], m[4]].filter(Boolean).forEach(k => keys.add(k));
      for (const m of content.matchAll(/"((?:err|status|render|pick|tab|manager)[A-Z]\w*)"/g)) keys.add(m[1]);
    }
    for (const html of ["sidepanel.html", "print.html"]) for (const m of fs.readFileSync(path.join(root, html), "utf8").matchAll(/data-i18n(?:-[\w-]+)?="(\w+)"/g)) keys.add(m[1]);
    for (const m of fs.readFileSync(path.join(root, "manifest.json"), "utf8").matchAll(/__MSG_(\w+)__/g)) keys.add(m[1]);
    for (const key of keys) { assert.ok(key in tr, `missing in tr: ${key}`); assert.ok(key in en, `missing in en: ${key}`); }
    for (const key of Object.keys(tr)) assert.ok(keys.has(key) || key.startsWith("panel") || key === "readmeText" || key === "bulkIndexTitle", `unused key: ${key}`);
  });
  await test("package files are UTF-8 Chrome accepts (no raw control chars or noncharacters)", () => {
    const files = ["manifest.json", "sidepanel.html", "sidepanel.js", "sidepanel.css", "print.html", "print.js", "print.css",
      ...fs.readdirSync(path.join(root, "src")).map(f => `src/${f}`), ...fs.readdirSync(path.join(root, "_locales")).map(l => `_locales/${l}/messages.json`)];
    for (const file of files) {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path.join(root, file)));
      const bad = [...text].find(c => { const n = c.codePointAt(0); return (n < 32 && !"\n\r\t".includes(c)) || (n & 0xfffe) === 0xfffe || (n >= 0xfdd0 && n <= 0xfdef); });
      assert.ok(!bad, `${file}: U+${bad?.codePointAt(0).toString(16)}`);
    }
  });
  await test("all languages complete: keys, placeholders, Store limits; _locales up to date", () => {
    assert.deepStrictEqual(checkLocales(), []);
    assert.ok(Object.keys(allLocales).length >= 10, Object.keys(allLocales).join());
    for (const lang of Object.keys(allLocales)) {
      const onDisk = JSON.parse(fs.readFileSync(path.join(root, "_locales", lang, "messages.json"), "utf8"));
      assert.strictEqual(Object.keys(onDisk).length, Object.keys(en).length, `${lang}: run node tools/locales.js`);
    }
  });
  await test("placeholder counts match in both languages", () => {
    const count = s => new Set([...s.matchAll(/\{(\d)\}/g)].map(m => m[1])).size;
    for (const key of Object.keys(tr)) assert.strictEqual(count(tr[key]), count(en[key]), key);
  });
  await test("manifest: description ≤132, minimal permissions, files exist", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    assert.deepStrictEqual([...manifest.permissions].sort(), ["alarms", "contextMenus", "scripting", "sidePanel", "storage"]);
    assert.deepStrictEqual(manifest.host_permissions, ["https://chatgpt.com/*", "https://www.google.com/*", "https://antigravity.google.com/*", "https://antigravity.static.usercontent.goog/*",
      "https://gemini.google.com/*", "https://claude.ai/*", "https://chat.deepseek.com/*", "https://grok.com/*", "https://x.com/*", "https://chat.qwen.ai/*", "https://chat.mistral.ai/*", "https://www.perplexity.ai/*"], "supported sites only");
    for (const provider of providers.all) for (const origin of provider.origins) assert.ok(manifest.host_permissions.includes(`${origin}/*`), origin);
    assert.deepStrictEqual(manifest.content_scripts.map(c => c.matches), [["https://chatgpt.com/*"]]);
    for (const c of manifest.content_scripts) for (const js of c.js) assert.ok(fs.existsSync(path.join(root, js)), js);
    assert.ok(manifest.side_panel.default_path === "sidepanel.html" && fs.existsSync(path.join(root, manifest.background.service_worker)));
    for (const file of ["print.html", "print.js", "print.css", "vendor/katex.min.js", "vendor/KATEX-LICENSE.txt"]) assert.ok(fs.existsSync(path.join(root, file)), file);
    for (const lang of [tr, en]) { assert.ok(lang.extDescription.length <= 132); assert.ok(lang.extName.length <= 75); }
    for (const icon of Object.values(manifest.icons)) assert.ok(fs.existsSync(path.join(root, icon)), icon);
    for (const file of ["sidepanel.js", "src/background.js"]) for (const m of fs.readFileSync(path.join(root, file), "utf8").matchAll(/"((?:src|vendor)\/[\w.-]+)"/g)) assert.ok(fs.existsSync(path.join(root, m[1])), m[1]);
  });
  await test("side panel fields match the names sidepanel.js expects", () => {
    const html = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
    const js = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    for (const name of ["scope", "formats", "attachments", "textMode", "steps", "toc", "fileName"]) assert.ok(html.includes(`name="${name}"`), name);
    for (const m of js.matchAll(/\$\("#([\w-]+)"\)/g)) assert.ok(html.includes(`id="${m[1]}"`), `#${m[1]} missing from sidepanel.html`);
  });

  console.log("P1 backup, recovery, completeness & split ZIP");
  function makeExporterHarness({ chats = {}, list = [], folderErrorOn = null, onProgress = () => {}, onFolderWrite = () => {}, failFetch = new Set() } = {}) {
    const vm = require("vm");
    const offers = [];
    const revoked = [];
    const panelListeners = [];
    const anchors = [];
    const messages = [];
    const folderFiles = [];
    let blobSeq = 0;
    const blobs = new Map();
    const el = tag => {
      const node = {
        tag, style: {}, dataset: {}, attributes: {}, children: [], textContent: "", disabled: false, max: 1, value: 0,
        setAttribute(k, v) { this.attributes[k] = v; },
        removeAttribute() { this.value = undefined; },
        append(...kids) { this.children.push(...kids); },
        remove() {},
        attachShadow() { return { append(...kids) { this.children = kids; } }; },
        addEventListener(ev, fn) { (this._ev ||= {})[ev] = fn; },
        click() { if (tag === "a") offers.push({ href: this.href, download: this.download, text: this.textContent, blob: blobs.get(this.href) }); }
      };
      if (tag === "a") anchors.push(node);
      return node;
    };
    const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
    const sandbox = {
      console, TextEncoder, TextDecoder, URL, URLSearchParams, Response, Blob, Uint8Array, DataView, ArrayBuffer,
      CompressionStream, AbortController, AbortSignal, Map, Set, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise,
      performance, crypto: require("crypto").webcrypto, setTimeout, clearTimeout, btoa: s => Buffer.from(s, "binary").toString("base64"),
      atob: s => Buffer.from(s, "base64").toString("binary"),
      __csi: { core, zip, render, docx, markdown, providers, formats: require(path.join(root, "src/formats.js")) },
      location: { href: "https://chatgpt.com/", origin: "https://chatgpt.com", hostname: "chatgpt.com", pathname: "/" },
      document: {
        title: "ChatGPT",
        body: el("body"),
        getElementById: () => null,
        createElement: el,
        querySelectorAll: () => []
      },
      fetch: async href => {
        const u = new URL(href, "https://chatgpt.com");
        if (u.pathname === "/api/auth/session") return jsonRes({ accessToken: "TOKEN" });
        if (u.pathname === "/backend-api/conversations") {
          const archived = u.searchParams.get("is_archived") === "true";
          return jsonRes({ items: archived ? [] : list, total: archived ? 0 : list.length });
        }
        if (u.pathname.startsWith("/backend-api/gizmos/")) return jsonRes({ items: [], cursor: null });
        const convMatch = u.pathname.match(/^\/backend-api\/conversation\/([^/]+)$/);
        if (convMatch) {
          const id = decodeURIComponent(convMatch[1]);
          if (failFetch.has(id)) return new Response("boom", { status: 404 });
          return chats[id] ? jsonRes(chats[id]) : jsonRes({}, 404);
        }
        const fileMatch = u.pathname.match(/^\/backend-api\/files\/([^/]+)\/download$/);
        if (fileMatch) {
          const fid = fileMatch[1];
          if (failFetch.has(fid)) return jsonRes({}, 404);
          return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "application/octet-stream" } });
        }
        return new Response("", { status: 404 });
      },
      chrome: {
        i18n: { getMessage: t, getUILanguage: () => "en" },
        runtime: {
          sendMessage: async msg => { messages.push(msg); onProgress(msg, { sendToPanel: m => panelListeners.forEach(fn => fn(m)) }); return { ok: true }; },
          onMessage: { addListener: fn => panelListeners.push(fn), removeListener: fn => { const i = panelListeners.indexOf(fn); if (i >= 0) panelListeners.splice(i, 1); } },
          connect: () => {
            const msgListeners = [], discListeners = [];
            return {
              onMessage: { addListener: fn => msgListeners.push(fn) },
              onDisconnect: { addListener: fn => discListeners.push(fn) },
              postMessage(msg) {
                queueMicrotask(() => {
                  if (msg.type === "chunk" && msg.first) folderFiles.push(msg.name);
                  if (msg.type === "chunk" && folderErrorOn && msg.name.includes(folderErrorOn)) {
                    msgListeners.forEach(fn => fn({ type: "error", message: "disk full" }));
                    return;
                  }
                  if (msg.type === "end") onFolderWrite(msg.manifest);
                  msgListeners.forEach(fn => fn({ type: "ack" }));
                });
              },
              disconnect() { discListeners.forEach(fn => fn()); }
            };
          }
        }
      }
    };
    sandbox.globalThis = sandbox;
    sandbox.URL = class extends URL {};
    sandbox.URL.createObjectURL = blob => { const u = `blob:mock/${++blobSeq}`; blobs.set(u, blob); return u; };
    sandbox.URL.revokeObjectURL = u => revoked.push(u);
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/core.js"), "utf8"), sandbox, { filename: "src/core.js" });
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/exporter.js"), "utf8"), sandbox, { filename: "src/exporter.js" });
    return {
      sandbox, offers, revoked, anchors, messages, folderFiles,
      sendToPanel: m => panelListeners.forEach(fn => fn(m)),
      waitDone: () => new Promise(resolve => {
        const check = () => {
          if (!sandbox.chatGPTExportRunning && messages.some(m => m.type === "csi-progress" && m.state !== "running")) return resolve(messages.at(-1));
          setTimeout(check, 15);
        };
        check();
      })
    };
  }
  const makeChat = (id, title, body, extra = {}) => ({
    title, create_time: 1760000000, update_time: 1760000100, current_node: "m2",
    mapping: {
      m1: { id: "m1", parent: null, children: ["m2"], message: { id: "m1", author: { role: "user" }, content: { content_type: "text", parts: ["hi"] }, metadata: {} } },
      m2: { id: "m2", parent: "m1", children: [], message: { id: "m2", author: { role: "assistant" }, content: { content_type: "text", parts: [body] }, metadata: {} } }
    },
    ...extra
  });

  await test("P1.1: incremental profile isolates site, options, folder, format and effective attachments", () => {
    const sideJs = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    const match = sideJs.match(/const profileFor = [\s\S]*?\]\);/);
    assert.ok(match, "profileFor found in sidepanel.js");
    const evalProfile = (site, destination, options) => {
      const fn = new Function("listSourceOf", "pageKind", "tab", "destination", `return (${match[0].replace(/^const profileFor = /, "").replace(/;$/, "")})`);
      return fn(() => site, () => "site", {}, destination)(options);
    };
    const base = { scope: "choose", formats: ["md", "html"], saveMode: "folder", attachments: true, gallery: false, textMode: "1", steps: false, obsidian: false, toc: false, mask: false, encrypted: false, tags: "", pdfStyle: "standard" };
    const p0 = evalProfile("chatgpt", "folder-a", base);
    assert.strictEqual(p0, evalProfile("chatgpt", "folder-a", { ...base, formats: ["html", "md"] }), "format order independent");
    assert.notStrictEqual(p0, evalProfile("claude", "folder-a", base), "site isolated");
    assert.notStrictEqual(p0, evalProfile("chatgpt", "folder-b", base), "folder isolated");
    assert.notStrictEqual(p0, evalProfile("chatgpt", "folder-a", { ...base, saveMode: "zip" }), "saveMode isolated");
    assert.notStrictEqual(p0, evalProfile("chatgpt", "folder-a", { ...base, formats: ["md"] }), "format change isolated");
    assert.notStrictEqual(p0, evalProfile("chatgpt", "folder-a", { ...base, scope: "all" }), "scope=all effective attachments=false isolated from choose attachments=true");
    assert.notStrictEqual(p0, evalProfile("chatgpt", "folder-a", { ...base, steps: true }), "steps isolated");
    assert.notStrictEqual(p0, evalProfile("chatgpt", "folder-a", { ...base, obsidian: true }), "obsidian isolated");
    assert.notStrictEqual(p0, evalProfile("chatgpt", "folder-a", { ...base, tags: "work" }), "tags isolated");
  });

  await test("P1.2: interrupted folder job resumes completed only, retries failed chats and failed attachments", async () => {
    const c1 = "11111111-1111-1111-1111-111111111111";
    const c2 = "22222222-2222-2222-2222-222222222222";
    const c3 = "33333333-3333-3333-3333-333333333333";
    const chats = {
      [c1]: makeChat(c1, "Good", "ok"),
      [c2]: makeChat(c2, "BadAtt", "file", { mapping: {
        m1: { id: "m1", parent: null, children: ["m2"], message: { id: "m1", author: { role: "user" }, content: { content_type: "text", parts: ["see"] }, metadata: { attachments: [{ id: "file-missing1", name: "a.pdf" }] } } },
        m2: { id: "m2", parent: "m1", children: [], message: { id: "m2", author: { role: "assistant" }, content: { content_type: "text", parts: ["done"] }, metadata: {} } }
      } }),
      [c3]: makeChat(c3, "FailFetch", "never")
    };
    const selection = [{ id: c1, title: "Good", update_time: "2026-01-01T00:00:00Z" }, { id: c2, title: "BadAtt", update_time: "2026-01-02T00:00:00Z" }, { id: c3, title: "FailFetch", update_time: "2026-01-03T00:00:00Z" }];
    const h = makeExporterHarness({ chats, failFetch: new Set([c3, "file-missing1"]) });
    const start = h.sandbox.chatGPTExporter({ scope: "choose", selection, formats: ["md"], attachments: true, saveMode: "folder", sourceKey: "chatgpt", profile: "prof1" });
    assert.ok(start.started);
    const done = await h.waitDone();
    assert.deepStrictEqual([...done.failed].sort(), [c2, c3].sort(), `both failed attachment and failed fetch reported (${done.message})`);
    const checkpointed = h.messages.flatMap(m => m.checkpoint || []).map(x => x.id);
    assert.deepStrictEqual(checkpointed, [c1], "only completed chat checkpointed");
    // Resume skips c1 and retries c2 + c3
    const h2 = makeExporterHarness({ chats: { ...chats, [c3]: makeChat(c3, "Fixed", "ok") } });
    h2.sandbox.chatGPTExporter({ scope: "choose", selection, known: { [c1]: "2026-01-01T00:00:00Z" }, formats: ["md"], attachments: true, saveMode: "folder", sourceKey: "chatgpt", profile: "prof1" });
    const done2 = await h2.waitDone();
    assert.deepStrictEqual([...done2.failed], [], "retry succeeds");
    assert.deepStrictEqual(h2.messages.flatMap(m => m.checkpoint || []).map(x => x.id).sort(), [c2, c3].sort(), "only c2 and c3 re-run and checkpointed");
  });

  await test("P1.3: broken parent chain, cycle, prototype key and missing selected messages set incomplete", async () => {
    const broken = { title: "Broken", current_node: "m2", mapping: { m2: { id: "m2", parent: "missing", message: user("hi", "m2") } } };
    const rBroken = { attachments: [] };
    render.buildDocument(broken, { t, report: rBroken, includeSteps: false });
    assert.strictEqual(rBroken.incomplete, true, "broken parent chain");

    const cycle = { title: "Cycle", current_node: "m2", mapping: { m1: { id: "m1", parent: "m2", message: user("a", "m1") }, m2: { id: "m2", parent: "m1", message: bot("b", "m2") } } };
    const rCycle = { attachments: [] };
    render.buildDocument(cycle, { t, report: rCycle, includeSteps: false });
    assert.strictEqual(rCycle.incomplete, true, "cycle detected");

    const proto = { title: "Proto", current_node: "m1", mapping: { m1: { id: "m1", parent: "toString", message: user("a", "m1") } } };
    const rProto = { attachments: [] };
    render.buildDocument(proto, { t, report: rProto, includeSteps: false });
    assert.strictEqual(rProto.incomplete, true, "prototype key parent not followed");

    const { ctx } = makeCtx(makeFetch().impl);
    const missingSel = await core.exportConversation({ id: ID, ctx, opts: { formats: ["md"], attachments: false, textMode: "1", steps: false, messageIds: ["u1", "no-such-msg"] } });
    assert.strictEqual(missingSel.report.incomplete, true, "missing selected message flagged incomplete");
    assert.strictEqual(missingSel.needsReport, true, "needsReport true when incomplete");
  });

  await test("P1.4: bulk ZIP splits at chat boundaries with independent indexes, safe filenames and recovery links", async () => {
    const c1 = "aaaaaaaa-1111-1111-1111-111111111111";
    const c2 = "bbbbbbbb-2222-2222-2222-222222222222";
    const big = "x".repeat(600 * 1024);
    const chats = {
      [c1]: makeChat(c1, "Bad/../Chat:1?", big + "1"),
      [c2]: makeChat(c2, "Second:Chat*2", big + "2")
    };
    const selection = [{ id: c1, title: "Bad/../Chat:1?", update_time: "2026-01-01T00:00:00Z" }, { id: c2, title: "Second:Chat*2", update_time: "2026-01-02T00:00:00Z" }];
    // Add a missing attachment on c1 so we verify part 2's report doesn't inherit part 1's failures.
    chats[c1].mapping.m1.message.metadata = { attachments: [{ id: "file-part1err", name: "p1.bin" }] };
    const h = makeExporterHarness({ chats, failFetch: new Set(["file-part1err"]) });
    // Force split after c1 by setting partMB=1 with >1MB single chat output (md + txt = ~1.2MB)
    h.sandbox.chatGPTExporter({ scope: "choose", selection, formats: ["md", "html", "txt"], attachments: true, saveMode: "zip", partMB: 1, sourceKey: "chatgpt", profile: "pSplit" });
    const doneZip = await h.waitDone();
    assert.strictEqual(h.offers.length, 2, `expected 2 split ZIPs, got ${h.offers.length} (${doneZip.state}: ${doneZip.message})`);
    assert.match(h.offers[0].download, /-part-001\.zip$/);
    assert.match(h.offers[1].download, /-part-002\.zip$/);
    assert.ok(h.offers[0].text.includes("part-001.zip") && h.offers[1].text.includes("part-002.zip"), "recovery links show filenames");
    assert.strictEqual(h.sandbox.chatGPTExportDownloadUrls.length, 2, "all recovery URLs tracked");
    // Inspect both ZIPs with Python zipfile
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "csi-p1-"));
    try {
      const paths = [];
      for (let i = 0; i < 2; i++) {
        const p = path.join(tmp, h.offers[i].download);
        fs.writeFileSync(p, Buffer.from(await h.offers[i].blob.arrayBuffer()));
        paths.push(p);
      }
      const out = execFileSync("python3", ["-c", `
import zipfile, json, sys
z1, z2 = zipfile.ZipFile(sys.argv[1]), zipfile.ZipFile(sys.argv[2])
assert z1.testzip() is None and z2.testzip() is None
n1, n2 = z1.namelist(), z2.namelist()
for n in n1 + n2:
    assert not n.startswith("/") and all(p not in ("", ".", "..") for p in n.split("/")), n
for req in ["index.md", "index.html", "assets/chats.js", "download-report.json", "README.txt"]:
    assert req in n1 and req in n2, req
d1 = {x.split("/")[1] for x in n1 if x.startswith("chats/")}
d2 = {x.split("/")[1] for x in n2 if x.startswith("chats/")}
assert len(d1) == 1 and len(d2) == 1 and d1.isdisjoint(d2), (d1, d2)
r1 = json.loads(z1.read("download-report.json"))
r2 = json.loads(z2.read("download-report.json"))
assert len(r1["failures"]) == 1 and len(r2["failures"]) == 0, (r1["failures"], r2["failures"])
print("ok")`, ...paths]).toString().trim();
      assert.strictEqual(out, "ok");
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  await test("P1.5: sleepFor, pause, cancel and folder write errors never mark unsaved items complete", async () => {
    const pre = new AbortController();
    pre.abort(new Error("already aborted"));
    await assert.rejects(core.sleepFor(5000, pre.signal), /already aborted/);

    const c1 = "44444444-4444-4444-4444-444444444444";
    const c2 = "55555555-5555-5555-5555-555555555555";
    const chats = { [c1]: makeChat(c1, "One", "alpha"), [c2]: makeChat(c2, "Two", "beta") };
    const selection = [{ id: c1, title: "One", update_time: "2026-01-01T00:00:00Z" }, { id: c2, title: "Two", update_time: "2026-01-02T00:00:00Z" }];

    // Pause then cancel before chat 1 finishes
    const hCancel = makeExporterHarness({ chats });
    hCancel.sandbox.chatGPTExporter({ scope: "choose", selection, formats: ["md"], saveMode: "folder", sourceKey: "chatgpt", profile: "pCancel" });
    hCancel.sendToPanel({ type: "csi-pause", paused: true });
    await core.sleepFor(50);
    hCancel.sendToPanel({ type: "csi-cancel" });
    const cancelled = await hCancel.waitDone();
    assert.strictEqual(cancelled.state, "cancelled");
    assert.deepStrictEqual([...hCancel.messages.flatMap(m => m.checkpoint || [])], [], "cancelled job checkpoints nothing");

    // Folder write error must not checkpoint unsaved chat
    const hErr = makeExporterHarness({ chats, folderErrorOn: "One" });
    hErr.sandbox.chatGPTExporter({ scope: "choose", selection, formats: ["md"], saveMode: "folder", sourceKey: "chatgpt", profile: "pErr" });
    const errored = await hErr.waitDone();
    assert.strictEqual(errored.state, "error", `${errored.state}: ${errored.message}`);
    assert.deepStrictEqual([...hErr.messages.flatMap(m => m.checkpoint || [])], [], "folder error checkpoints nothing");

    // Browser anchor.click() ZIP downloads cannot be verified, so flush must not checkpoint them.
    const hZip = makeExporterHarness({ chats });
    hZip.sandbox.chatGPTExporter({ scope: "choose", selection, formats: ["md"], saveMode: "zip", sourceKey: "chatgpt", profile: "pZip" });
    const zipDone = await hZip.waitDone();
    assert.strictEqual(zipDone.state, "done");
    assert.strictEqual(hZip.offers.length, 1, "ZIP link offered");
    assert.deepStrictEqual([...hZip.messages.flatMap(m => m.checkpoint || [])], [], "unverified ZIP download checkpoints nothing");
    assert.deepStrictEqual([...(zipDone.exported || [])], [], "unverified ZIP finish exports nothing to backupState");

    // Single-chat non-folder download must also not checkpoint unverified anchor.click().
    const hSingle = makeExporterHarness({ chats });
    hSingle.sandbox.location.pathname = `/c/${c1}`;
    hSingle.sandbox.location.href = `https://chatgpt.com/c/${c1}`;
    hSingle.sandbox.chatGPTExporter({ scope: "current", conversationId: c1, formats: ["md"], saveMode: "zip", sourceKey: "chatgpt", profile: "pSingle" });
    const singleDone = await hSingle.waitDone();
    assert.strictEqual(singleDone.state, "done");
    assert.strictEqual(hSingle.offers.length, 1, "single file link offered");
    assert.deepStrictEqual([...(singleDone.exported || [])], [], "unverified single download checkpoints nothing");
  });

  console.log("P2 preview, estimate, progress, pause/resume, profiles, history, PDF, schedule & shortcuts");
  function makeManagerHarness({ lang = "en", url = "https://chatgpt.com/", initialStorage = {}, opts = {}, conversations = [], messagesData = null, listReady = true, msgReady = true } = {}) {
    const vm = require("vm");
    const store = structuredClone(initialStorage);
    const storageListeners = [];
    const runtimeListeners = [];
    const docListeners = {};
    const alarms = new Map();
    const sentTabs = [];
    const statuses = [];
    const elements = new Map();
    const appliedSettings = [];
    let activeTab = { id: 10, url };
    let currentOpts = {
      scope: "choose", formats: ["md"], attachments: true, textMode: "1", steps: false, obsidian: false,
      gallery: false, saveMode: "zip", incremental: false, messagesOnly: false, toc: false,
      fileName: "", partMB: 128, tags: "", pdfStyle: "standard", mask: false, encrypted: false,
      ...opts
    };
    const mkEl = (id = "") => {
      const el = {
        id, value: "", textContent: "", hidden: false, disabled: false, dataset: {}, children: [], files: [],
        _ev: {},
        addEventListener(ev, fn) { (this._ev[ev] ||= []).push(fn); },
        async dispatch(ev, eventObj = {}) {
          const handlers = this._ev[ev] || [];
          for (const fn of handlers) await fn({ target: this, preventDefault() { eventObj.defaultPrevented = true; }, ...eventObj });
        },
        dispatchEvent(ev) { return this.dispatch(ev.type || ev); },
        click() { return this.dispatch("click"); },
        focus() { this._focused = true; },
        replaceChildren(...kids) { this.children = kids; },
        append(...kids) { this.children.push(...kids); }
      };
      return el;
    };
    for (const id of [
      "unlock", "locked", "password", "pause", "progress", "preview", "estimate",
      "pick-list", "pick-all", "pick-none", "msg-list", "msg-all", "msg-answers", "msg-prompts", "msg-none",
      "resume", "retry", "profiles", "history", "scheduled", "interval", "profile",
      "save-profile", "apply-profile", "delete-profile", "clear-history", "schedule"
    ]) elements.set(id, mkEl(id));
    elements.get("interval").value = "0";
    elements.get("progress").hidden = true;
    elements.get("pause").hidden = true;

    const form = mkEl("export-form");
    form.elements = {
      scope: { value: currentOpts.scope },
      incremental: { checked: currentOpts.incremental }
    };
    const button = mkEl("download");
    const selected = new Set(conversations.map(c => c.id));
    const selectedMessages = new Set((messagesData?.items || []).map(m => m.id));
    const sandbox = {
      console, URL, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise, Set, Map,
      Event: class Event { constructor(type) { this.type = type; } },
      Option: class Option { constructor(text, value) { this.text = text; this.value = value; } },
      setTimeout, clearTimeout,
      uiLang: lang,
      t,
      __csi: { formats: require(path.join(root, "src/formats.js")) },
      form,
      button,
      get tab() { return activeTab; },
      setTabObj(next) { activeTab = next; },
      get conversations() { return conversations; },
      setConversations(next) { conversations = next; },
      get listState() { return listReady ? "ready" : "error"; },
      listError: "list fail",
      selected,
      get messages() { return messagesData; },
      get messageState() { return msgReady ? "ready" : "error"; },
      messageError: "msg fail",
      selectedMessages,
      setOpts(patch) { currentOpts = { ...currentOpts, ...patch }; },
      currentOptions: () => ({ ...currentOpts }),
      applySettings: s => { appliedSettings.push(s); currentOpts = { ...currentOpts, ...s }; },
      renderList: () => {},
      refresh: () => {},
      loadList: async () => {},
      loadMessages: async () => {},
      setStatus: (msg, err = false) => statuses.push({ msg, err }),
      hasList: kind => kind === "chat" || kind === "share" || kind === "site",
      pageKind: target => {
        try {
          const u = new URL(target?.url);
          if (u.hostname === "chatgpt.com") return /\/c\//.test(u.pathname) ? "chat" : "site";
          if (providers.forUrl(target.url)) return "site";
        } catch {}
        return "other";
      },
      listSourceOf: target => {
        try { return new URL(target.url).hostname === "chatgpt.com" ? "chatgpt" : providers.forUrl(target.url)?.key || null; }
        catch { return null; }
      },
      $: sel => {
        const id = sel.replace(/^#/, "");
        if (!elements.has(id)) elements.set(id, mkEl(id));
        return elements.get(id);
      },
      document: {
        createElement: tag => mkEl(tag),
        querySelectorAll: () => [],
        addEventListener: (ev, fn) => (docListeners[ev] ||= []).push(fn)
      },
      chrome: {
        storage: {
          local: {
            get: async keys => {
              if (typeof keys === "string") return { [keys]: store[keys] };
              const out = {};
              for (const k of keys) if (k in store) out[k] = store[k];
              return out;
            },
            set: async obj => {
              const changes = {};
              for (const [k, v] of Object.entries(obj)) {
                changes[k] = { oldValue: store[k], newValue: v };
                store[k] = structuredClone(v);
              }
              for (const fn of storageListeners) fn(changes);
            },
            remove: async key => {
              const changes = { [key]: { oldValue: store[key] } };
              delete store[key];
              for (const fn of storageListeners) fn(changes);
            }
          },
          onChanged: { addListener: fn => storageListeners.push(fn) }
        },
        alarms: {
          create: async (name, info) => { alarms.set(name, info); },
          clear: async name => { alarms.delete(name); }
        },
        tabs: {
          sendMessage: async (id, msg) => { sentTabs.push({ id, msg }); }
        },
        runtime: {
          onMessage: { addListener: fn => runtimeListeners.push(fn) }
        }
      }
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/manager.js"), "utf8"), sandbox, { filename: "src/manager.js" });
    return {
      sandbox, store, elements, form, button, statuses, alarms, sentTabs, appliedSettings, selected, selectedMessages,
      emitRuntime: (m, sender) => runtimeListeners.forEach(fn => fn(m, sender)),
      emitKey: ev => {
        const event = { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, repeat: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...ev };
        for (const fn of docListeners.keydown || []) fn(event);
        return event;
      }
    };
  }

  function makeBackgroundHarness({ initialStorage = {}, openTabs = [] } = {}) {
    const vm = require("vm");
    const store = structuredClone(initialStorage);
    let alarmHandler = null;
    let messageHandler = null;
    const exportedCalls = [];
    const sandbox = {
      console, URL, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise, Set, Map,
      crypto: require("crypto").webcrypto, setTimeout, clearTimeout,
      __csi: {},
      importScripts: (...files) => {
        for (const f of files) vm.runInNewContext(fs.readFileSync(path.join(root, "src", f), "utf8"), sandbox, { filename: `src/${f}` });
      },
      chrome: {
        runtime: {
          id: "ext-test",
          onInstalled: { addListener() {} },
          onStartup: { addListener() {} },
          onMessage: { addListener: fn => { messageHandler = fn; } },
          getURL: p => `chrome-extension://ext-test/${p}`
        },
        sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
        contextMenus: { removeAll: cb => cb?.(), create() {}, onClicked: { addListener() {} } },
        commands: { onCommand: { addListener() {} } },
        alarms: {
          get: async () => null,
          create: async () => {},
          onAlarm: { addListener: fn => { alarmHandler = fn; } }
        },
        tabs: {
          query: async ({ url }) => openTabs.filter(tab => tab.url.startsWith(url.replace(/\*$/, ""))),
          create: async () => {}
        },
        scripting: {
          executeScript: async ({ files, func, args }) => {
            if (files) return [];
            exportedCalls.push(args[0]);
            return [{ result: { started: true } }];
          }
        },
        storage: {
          local: {
            get: async keys => {
              if (typeof keys === "string") return { [keys]: store[keys] };
              const out = {};
              for (const k of keys) if (k in store) out[k] = store[k];
              return out;
            },
            set: async obj => {
              for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
            }
          }
        },
        i18n: { getMessage: t }
      }
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(root, "src/background.js"), "utf8"), sandbox, { filename: "src/background.js" });
    return {
      store, exportedCalls,
      sendProgress: (m, sender = { id: "ext-test", tab: { id: 1 }, url: "https://chatgpt.com/c/123" }) => messageHandler(m, sender, () => {}),
      fireAlarm: async (name = "backup") => { await alarmHandler({ name }); }
    };
  }

  await test("P2.1: preview shows selected chat/messages, output formats, masking and truncation", async () => {
    const messagesData = {
      assistant: "ChatGPT",
      items: [
        { id: "m1", role: "user", preview: "Email me at alice@example.com", images: 0 },
        { id: "m2", role: "assistant", preview: "", images: 1 },
        { id: "m3", role: "user", preview: "SECRET UNSELECTED", images: 0 }
      ]
    };
    const h = makeManagerHarness({ opts: { scope: "current", messagesOnly: true, formats: ["md", "html"], mask: true, toc: true }, messagesData });
    h.selectedMessages.delete("m3");
    await h.elements.get("preview").click();
    const out = h.elements.get("estimate").textContent;
    assert.ok(out.includes("MD, HTML"), `formats shown: ${out}`);
    assert.ok(out.includes("TOC") && out.includes("Masked"), `flags shown: ${out}`);
    assert.ok(!out.includes("alice@example.com"), `email masked: ${out}`);
    assert.ok(out.includes("m2") === false && out.includes("[" + t("renderImage") + "]"), `image-only placeholder shown: ${out}`);
    assert.ok(!out.includes("SECRET UNSELECTED"), `unselected message omitted: ${out}`);

    // Bulk truncation > 100
    const many = Array.from({ length: 105 }, (_, i) => ({ id: `c-${i}`, title: `Chat ${i}` }));
    const hBulk = makeManagerHarness({ opts: { scope: "choose", formats: ["md"] }, conversations: many });
    await hBulk.elements.get("preview").click();
    const bulkOut = hBulk.elements.get("estimate").textContent;
    assert.ok(bulkOut.includes("105/105"), `count shown: ${bulkOut}`);
    assert.ok(bulkOut.includes("(+5)"), `truncation count shown: ${bulkOut}`);
  });

  await test("P2.2: size and duration estimate updates automatically on selection/format changes and notes approximate", async () => {
    const convs = Array.from({ length: 4 }, (_, i) => ({ id: `c-${i}`, title: `Chat ${i}` }));
    const h = makeManagerHarness({ opts: { scope: "choose", formats: ["md"] }, conversations: convs });
    const est1 = h.elements.get("estimate").textContent;
    assert.ok(est1.includes("≈") && /approximate/i.test(est1), `marked approximate: ${est1}`);
    assert.ok(est1.includes("128 KB") && est1.includes("6s"), `4 chats × 1 format: ${est1}`);

    // Change formats to 2 -> doubles KB
    h.sandbox.setOpts({ formats: ["md", "html"] });
    await h.form.dispatch("change");
    const est2 = h.elements.get("estimate").textContent;
    assert.ok(est2.includes("256 KB"), `4 chats × 2 formats: ${est2}`);

    // Deselect 2 chats -> halves KB and duration
    h.selected.delete("c-2");
    h.selected.delete("c-3");
    await h.elements.get("pick-list").dispatch("change");
    const est3 = h.elements.get("estimate").textContent;
    assert.ok(est3.includes("128 KB") && est3.includes("3s"), `2 chats × 2 formats: ${est3}`);
  });

  await test("P2.3: bulk progress reports percentage and ETA with paused time excluded", async () => {
    const c1 = "10000000-0000-0000-0000-000000000001";
    const c2 = "20000000-0000-0000-0000-000000000002";
    const c3 = "30000000-0000-0000-0000-000000000003";
    const chats = {
      [c1]: makeChat(c1, "First", "a"),
      [c2]: makeChat(c2, "Second", "b"),
      [c3]: makeChat(c3, "Third", "c")
    };
    const selection = [
      { id: c1, title: "First", update_time: "2026-01-01T00:00:00Z" },
      { id: c2, title: "Second", update_time: "2026-01-02T00:00:00Z" },
      { id: c3, title: "Third", update_time: "2026-01-03T00:00:00Z" }
    ];
    const h = makeExporterHarness({ chats });
    h.sandbox.chatGPTExporter({ scope: "choose", selection, formats: ["md"], saveMode: "folder", sourceKey: "chatgpt", profile: "pProg" });
    const done = await h.waitDone();
    assert.strictEqual(done.state, "done");
    const running = h.messages.filter(m => m.type === "csi-progress" && m.state === "running" && typeof m.fraction === "number");
    assert.ok(running.some(m => /\d+%/.test(m.message) && /≈ \d+s/.test(m.message)), "percentage and ETA reported");
    for (const m of running) assert.ok(m.fraction >= 0 && m.fraction <= 1, `fraction clamped: ${m.fraction}`);
    assert.ok(running.some(m => m.message.includes("100%")), "reaches 100%");
  });

  await test("P2.4: pause and resume preserve completed chats; cancel stops cleanly", async () => {
    const c1 = "40000000-0000-0000-0000-000000000001";
    const c2 = "50000000-0000-0000-0000-000000000002";
    const chats = { [c1]: makeChat(c1, "Alpha", "1"), [c2]: makeChat(c2, "Beta", "2") };
    const selection = [
      { id: c1, title: "Alpha", update_time: "2026-01-01T00:00:00Z" },
      { id: c2, title: "Beta", update_time: "2026-01-02T00:00:00Z" }
    ];
    let pausedOnce = false;
    const h = makeExporterHarness({
      chats,
      onProgress: (msg, { sendToPanel }) => {
        if (!pausedOnce && msg.type === "csi-progress" && msg.message.includes("50%")) {
          pausedOnce = true;
          sendToPanel({ type: "csi-pause", paused: true });
          setTimeout(() => sendToPanel({ type: "csi-pause", paused: false }), 400);
        }
      }
    });
    h.sandbox.chatGPTExporter({ scope: "choose", selection, formats: ["md"], saveMode: "folder", sourceKey: "chatgpt", profile: "pPR" });
    const done = await h.waitDone();
    assert.strictEqual(done.state, "done");
    assert.ok(h.messages.some(m => m.paused === true), "paused state notified");
    assert.strictEqual(h.messages.flatMap(m => m.checkpoint || []).length, 2, "both chats saved after pause/resume");

    // Verify manager.js pause button label syncs across tabs
    const mh = makeManagerHarness();
    mh.elements.get("progress").hidden = false;
    mh.elements.get("pause").hidden = false;
    await mh.elements.get("pause").click();
    assert.strictEqual(mh.elements.get("pause").textContent, "Resume");
    mh.sandbox.setTabObj({ id: 20, url: "https://chatgpt.com/" });
    mh.sandbox.__csiManagerSync();
    assert.strictEqual(mh.elements.get("pause").textContent, "Pause");
  });

  await test("P2.5: named profiles save, load and delete without persisting passwords", async () => {
    const h = makeManagerHarness({ opts: { formats: ["md", "txt"], tags: "work", encrypted: true } });
    h.elements.get("password").value = "super-secret-password-123";
    h.elements.get("profile").value = "Work";
    await h.elements.get("save-profile").click();
    assert.strictEqual(h.store.profiles.length, 1);
    assert.strictEqual(h.store.profiles[0].name, "Work");
    assert.ok(!("password" in h.store.profiles[0].options), "no password key stored");
    assert.ok(!JSON.stringify(h.store.profiles).includes("super-secret"), "no secret value stored");

    // Apply existing profile
    h.sandbox.setOpts({ formats: ["json"], tags: "" });
    await h.elements.get("apply-profile").click();
    assert.strictEqual(h.appliedSettings.length, 1);
    assert.deepStrictEqual(h.appliedSettings[0].formats, ["md", "txt"]);

    // Missing profile reports error
    h.elements.get("profile").value = "Missing";
    await h.elements.get("apply-profile").click();
    assert.strictEqual(h.statuses.at(-1).err, true);

    // Delete profile
    h.elements.get("profile").value = "Work";
    await h.elements.get("delete-profile").click();
    assert.strictEqual(h.store.profiles.length, 0);
  });

  await test("P2.6: history distinguishes done, partial, error and cancelled and can be cleared", async () => {
    const bg = makeBackgroundHarness();
    bg.sendProgress({ type: "csi-progress", state: "done", failed: [] });
    await core.sleepFor(5);
    bg.sendProgress({ type: "csi-progress", state: "done", failed: ["c1"] });
    await core.sleepFor(5);
    bg.sendProgress({ type: "csi-progress", state: "error", failed: ["c1"] });
    await core.sleepFor(5);
    bg.sendProgress({ type: "csi-progress", state: "cancelled", failed: ["c1"] });
    await core.sleepFor(5);
    assert.deepStrictEqual(bg.store.history.map(x => x.state), ["cancelled", "error", "partial", "done"], "cancelled/error not downgraded to partial");

    const mh = makeManagerHarness({ initialStorage: { history: bg.store.history } });
    await core.sleepFor(10);
    const items = mh.elements.get("history").children;
    assert.deepStrictEqual(items.map(li => li.dataset.state), ["cancelled", "error", "partial", "done"]);
    assert.ok(items.some(li => li.textContent.includes("Cancelled")));
    assert.ok(items.some(li => li.textContent.includes("Partial")));
    assert.ok(items.some(li => li.textContent.includes("Success")));
    assert.ok(items.some(li => li.textContent.includes("Error")));

    await mh.elements.get("clear-history").click();
    await core.sleepFor(10);
    assert.strictEqual(mh.store.history, undefined);
    assert.strictEqual(mh.elements.get("history").children[0].dataset.state, "empty");
  });

  await test("P2.7: PDF layout selection is reflected in print HTML output", () => {
    const doc = render.buildDocument({ title: "PrintStyle", current_node: "m1", mapping: { m1: { id: "m1", parent: null, message: user("Hello", "m1") } } }, { t, report: { attachments: [] }, includeSteps: false });
    const std = render.toPrintHtml([{ doc, images: new Map() }], { t, lang: "en", pdfStyle: "standard" });
    const compact = render.toPrintHtml([{ doc, images: new Map() }], { t, lang: "en", pdfStyle: "compact" });
    const book = render.toPrintHtml([{ doc, images: new Map() }], { t, lang: "en", pdfStyle: "book" });
    const unknown = render.toPrintHtml([{ doc, images: new Map() }], { t, lang: "en", pdfStyle: "weird" });
    assert.ok(std.includes('data-pdf-style="standard"'));
    assert.ok(unknown.includes('data-pdf-style="standard"'), "unknown normalizes to standard");
    assert.ok(compact.includes('data-pdf-style="compact"') && compact.includes("font-size:9pt") && compact.includes("margin:9mm"));
    assert.ok(book.includes('data-pdf-style="book"') && book.includes("size:A5") && book.includes("Georgia,serif"));
  });

  await test("P2.8: schedule can be set/cancelled within permission limits and constraints are visible", async () => {
    const html = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
    assert.ok(html.includes('id="schedule-constraints"'), "visible schedule constraints element exists");

    const mh = makeManagerHarness({ url: "https://chatgpt.com/", opts: { formats: ["md"], saveMode: "folder" } });
    await core.sleepFor(10);
    mh.elements.get("interval").value = "24";
    await mh.elements.get("schedule").click();
    assert.strictEqual(mh.statuses.at(-1).err, true, "folder mode rejected");

    mh.sandbox.setOpts({ saveMode: "zip", formats: ["pdf"] });
    await mh.elements.get("schedule").click();
    assert.strictEqual(mh.statuses.at(-1).err, true, "PDF rejected");

    mh.sandbox.setOpts({ saveMode: "zip", formats: ["md"], encrypted: true });
    await mh.elements.get("schedule").click();
    assert.strictEqual(mh.statuses.at(-1).err, true, "encrypted rejected");

    mh.sandbox.setOpts({ saveMode: "zip", formats: ["md"], encrypted: false });
    await mh.elements.get("schedule").click();
    assert.strictEqual(mh.store.schedule.host, "chatgpt.com");
    assert.strictEqual(mh.store.schedule.hours, 24);
    assert.ok(mh.alarms.has("backup"));
    assert.ok(!("password" in mh.store.schedule.options));

    // Cancel schedule
    mh.elements.get("interval").value = "0";
    await mh.elements.get("schedule").click();
    assert.strictEqual(mh.store.schedule, undefined);
    assert.ok(!mh.alarms.has("backup"));

    // Background alarm respects boundaries
    const bgBad = makeBackgroundHarness({ initialStorage: { schedule: { host: "evil.example", hours: 24, options: { formats: ["md"] } } } });
    await bgBad.fireAlarm("backup");
    assert.strictEqual(bgBad.store.history[0].state, "skipped");

    const bgNoTab = makeBackgroundHarness({ initialStorage: { schedule: { host: "chatgpt.com", hours: 24, options: { formats: ["md"] } } }, openTabs: [] });
    await bgNoTab.fireAlarm("backup");
    assert.strictEqual(bgNoTab.store.history[0].state, "no open tab");

    const bgOk = makeBackgroundHarness({
      initialStorage: { schedule: { host: "chatgpt.com", hours: 24, options: { formats: ["md"], saveMode: "folder", password: "nope" } } },
      openTabs: [{ id: 7, url: "https://chatgpt.com/c/abc", discarded: false }]
    });
    await bgOk.fireAlarm("backup");
    assert.strictEqual(bgOk.exportedCalls.length, 1);
    assert.strictEqual(bgOk.exportedCalls[0].saveMode, "zip");
    assert.strictEqual(bgOk.exportedCalls[0].scope, "all");
    assert.ok(!("password" in bgOk.exportedCalls[0]));
  });

  await test("P2.9: keyboard shortcuts trigger download and pause actions with guards", async () => {
    const mh = makeManagerHarness();
    let dlClicks = 0;
    let pauseClicks = 0;
    mh.button.addEventListener("click", () => { dlClicks++; });
    mh.elements.get("pause").addEventListener("click", () => { pauseClicks++; });

    const e1 = mh.emitKey({ altKey: true, shiftKey: true, code: "KeyS" });
    await core.sleepFor(5);
    assert.strictEqual(dlClicks, 1);
    assert.strictEqual(e1.defaultPrevented, true);

    mh.button.disabled = true;
    mh.emitKey({ altKey: true, shiftKey: true, code: "KeyS" });
    await core.sleepFor(5);
    assert.strictEqual(dlClicks, 1, "disabled button not clicked");

    mh.button.disabled = false;
    mh.emitKey({ altKey: true, shiftKey: true, code: "KeyS", repeat: true });
    await core.sleepFor(5);
    assert.strictEqual(dlClicks, 1, "repeat ignored");

    // Pause hidden -> ignored
    mh.emitKey({ altKey: true, shiftKey: true, code: "KeyP" });
    await core.sleepFor(5);
    assert.strictEqual(pauseClicks, 0);

    // Progress and pause visible -> triggered
    mh.elements.get("progress").hidden = false;
    mh.elements.get("pause").hidden = false;
    const e2 = mh.emitKey({ altKey: true, shiftKey: true, code: "KeyP" });
    await core.sleepFor(10);
    assert.strictEqual(pauseClicks, 1);
    assert.strictEqual(e2.defaultPrevented, true);
  });

  console.log("P3 offline archive, search, filters, tags, gallery, links, theme & security");
  const archive = require(path.join(root, "src/archive.js"));
  const vm = require("vm");

  function makeArchiveHarness({ chats = [], lang = "en", rootPath = "", current = "", hasGallery = false, storageData = {} } = {}) {
    const store = new Map(Object.entries(storageData));
    const listeners = new Map();
    const makeNode = (tag, attrs = {}) => {
      const node = {
        tagName: tag.toUpperCase(),
        type: "",
        value: "",
        checked: false,
        textContent: "",
        title: "",
        className: "",
        href: "",
        download: "",
        placeholder: "",
        maxLength: 0,
        dataset: { ...attrs.dataset },
        style: {},
        children: [],
        parentNode: null,
        attrs: { ...attrs },
        get options() { return this.children.filter(c => c.tagName === "OPTION"); },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k] ?? null; },
        addEventListener(ev, fn) { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
        append(...kids) {
          for (const k of kids) {
            if (typeof k === "string") {
              this.children.push({ tagName: "#TEXT", textContent: k, children: [], attrs: {} });
            } else if (k) {
              k.parentNode = this;
              this.children.push(k);
            }
          }
        },
        after(nodeToInsert) {
          if (!this.parentNode) return;
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) { nodeToInsert.parentNode = this.parentNode; this.parentNode.children.splice(idx + 1, 0, nodeToInsert); }
        },
        replaceChildren(...kids) {
          this.children = [];
          this.append(...kids);
        },
        add(opt) { this.children.push(opt); },
        querySelector(sel) {
          if (sel === ".active") return this.findAll(n => String(n.className).split(/\s+/).includes("active"))[0] || null;
          return null;
        },
        findAll(pred) {
          const out = [];
          const walk = n => {
            if (pred(n)) out.push(n);
            for (const c of n.children || []) walk(c);
          };
          walk(this);
          return out;
        },
        scrollIntoView() {},
        get childElementCount() { return this.children.filter(c => c.tagName !== "#TEXT").length; }
      };
      return node;
    };
    const metaScheme = makeNode("meta", { name: "color-scheme", content: "light dark" });
    metaScheme.content = "light dark";
    const documentElement = { lang, dataset: {} };
    const aside = makeNode("aside");
    const searchWrap = makeNode("div");
    const q = makeNode("input");
    q.type = "search";
    searchWrap.append(q);
    const nav = makeNode("nav", { dataset: { multi: "1", root: rootPath, current, ...(hasGallery ? { gallery: "1" } : {}), empty: "No matches" } });
    aside.append(searchWrap, nav);
    const document = {
      documentElement,
      getElementById: id => id === "chat-list" ? nav : id === "q" ? q : null,
      querySelector: sel => sel === 'meta[name="color-scheme"]' ? metaScheme : null,
      createElement: tag => makeNode(tag),
      addEventListener() {}
    };
    const Option = function (text, value) {
      const o = makeNode("option");
      o.textContent = text;
      o.value = value ?? text;
      return o;
    };
    const localStorage = {
      getItem: k => store.has(k) ? store.get(k) : null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: k => { store.delete(k); }
    };
    const windowObj = {
      CSI_CHATS: chats,
      addEventListener(ev, fn) { (listeners.get("win:" + ev) || listeners.set("win:" + ev, []).get("win:" + ev)).push(fn); }
    };
    const html = render.toHtmlIndex(chats.length, { t, lang, hasGallery });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length >= 1, "exported HTML contains inline archive script");
    const code = scripts.at(-1)[1];
    const sandbox = {
      window: windowObj, document, Option, localStorage, navigator: {},
      setTimeout, clearTimeout, console, JSON, Array, Object, Set, Map, String, Number, Boolean, Date, RegExp, Error, decodeURIComponent, encodeURIComponent,
      fetch: () => { throw new Error("network request forbidden offline"); }
    };
    vm.runInNewContext(code, sandbox);
    const controls = aside.findAll(n => n.tagName === "DETAILS")[0];
    const findControl = labelText => {
      const lbl = controls.findAll(n => n.tagName === "LABEL").find(l => l.children.some(c => c.textContent === labelText));
      return lbl?.children.find(c => c.tagName === "INPUT" || c.tagName === "SELECT");
    };
    const trigger = (el, prop) => { if (typeof el[prop] === "function") el[prop]({ target: el, preventDefault() {} }); };
    const emitStorage = key => { for (const fn of listeners.get("win:storage") || []) fn({ key }); };
    const rows = () => nav.findAll(n => n.className === "result");
    const links = () => rows().map(r => r.children.find(c => c.tagName === "A"));
    return {
      store, nav, aside, q, controls, metaScheme, documentElement, findControl, trigger, emitStorage, rows, links, html,
      resetBtn: controls.findAll(n => n.tagName === "BUTTON")[0],
      galleryLink: aside.findAll(n => n.tagName === "A" && n.href === (rootPath + "gallery.html"))[0]
    };
  }

  const sampleChats = [
    { id: "c1", t: "Alpha Chat", d: "2026-01-10", h: "chats/cg-1/conversation.html", site: "ChatGPT", models: ["gpt-4o"], text: "quantum entanglement explained", code: "const answer = 42;\nconsole.log(answer);", tags: "physics, study", files: ["chats/cg-1/attachments/001-notes.txt"] },
    { id: "c2", t: "Beta Notes", d: "2026-02-15", h: "chats/cl-2/conversation.html", site: "Claude", models: ["claude-3-7"], text: "sourdough starter recipe", code: "", tags: "cooking" },
    { id: "c3", t: "Gamma Script", d: "", h: "chats/gm-3/conversation.html", site: "ChatGPT", models: ["o3-mini"], code: "def fib(n):\n  return n if n < 2 else fib(n-1)+fib(n-2)", tags: "" }
  ];

  await test("P3.1: offline search matches across all message texts without undefined artifacts", () => {
    const h = makeArchiveHarness({ chats: sampleChats });
    assert.strictEqual(h.links().length, 3);
    h.q.value = "entanglement";
    h.trigger(h.q, "oninput");
    assert.deepStrictEqual(h.links().map(a => a.textContent), ["Alpha Chat"]);
    h.q.value = "undefined";
    h.trigger(h.q, "oninput");
    assert.strictEqual(h.links().length, 0, "missing c.text must not stringify to 'undefined'");
  });

  await test("P3.2: code-only search inspects code snippets separately from message prose", () => {
    const h = makeArchiveHarness({ chats: sampleChats });
    const codeBox = h.findControl("Code");
    codeBox.checked = true;
    h.trigger(h.controls, "onchange");
    assert.deepStrictEqual(h.links().map(a => a.textContent), ["Alpha Chat", "Gamma Script"], "chats without code are excluded");
    h.q.value = "entanglement";
    h.trigger(h.q, "oninput");
    assert.strictEqual(h.links().length, 0, "prose text does not match in code-only mode");
    h.q.value = "def fib";
    h.trigger(h.q, "oninput");
    assert.deepStrictEqual(h.links().map(a => a.textContent), ["Gamma Script"]);
  });

  await test("P3.3: date, platform and model filters combine accurately and reset cleanly", () => {
    const h = makeArchiveHarness({ chats: sampleChats });
    const site = h.findControl("Site");
    const model = h.findControl("Model");
    const from = h.findControl("From");
    const to = h.findControl("Until");
    site.value = "ChatGPT";
    h.trigger(h.controls, "onchange");
    assert.deepStrictEqual(h.links().map(a => a.textContent), ["Alpha Chat", "Gamma Script"]);
    to.value = "2026-01-31";
    h.trigger(h.controls, "onchange");
    assert.deepStrictEqual(h.links().map(a => a.textContent), ["Alpha Chat"], "empty date must not pass Until filter");
    from.value = "2026-01-01";
    model.value = "gpt-4o";
    h.trigger(h.controls, "onchange");
    assert.deepStrictEqual(h.links().map(a => a.textContent), ["Alpha Chat"]);
    model.value = "claude-3-7";
    h.trigger(h.controls, "onchange");
    assert.strictEqual(h.links().length, 0);
    h.q.value = "nomatch";
    h.resetBtn.onclick();
    assert.strictEqual(h.q.value, "");
    assert.strictEqual(site.value, "");
    assert.strictEqual(model.value, "");
    assert.strictEqual(from.value, "");
    assert.strictEqual(to.value, "");
    assert.strictEqual(h.links().length, 3);
  });

  await test("P3.4: favorites persist across archive reload", () => {
    const shared = {};
    const h1 = makeArchiveHarness({ chats: sampleChats, storageData: shared });
    const star = h1.rows()[1].children.find(c => c.tagName === "BUTTON");
    assert.strictEqual(star.getAttribute("aria-pressed"), "false");
    star.onclick();
    const favBox1 = h1.findControl("Favorites");
    favBox1.checked = true;
    h1.trigger(h1.controls, "onchange");
    assert.deepStrictEqual(h1.links().map(a => a.textContent), ["Beta Notes"]);
    const h2 = makeArchiveHarness({ chats: sampleChats, storageData: Object.fromEntries(h1.store) });
    const favBox2 = h2.findControl("Favorites");
    favBox2.checked = true;
    h2.trigger(h2.controls, "onchange");
    assert.deepStrictEqual(h2.links().map(a => a.textContent), ["Beta Notes"]);
  });

  await test("P3.5: tags support add, remove, filter, search integration and persistence", () => {
    const h1 = makeArchiveHarness({ chats: sampleChats });
    const tagBtn = h1.rows()[1].children.find(c => c.className === "tag-toggle");
    tagBtn.onclick();
    const tagForm = h1.nav.findAll(n => n.className === "tag-form")[0];
    const tagInput = tagForm.children.find(c => c.tagName === "INPUT");
    tagInput.value = "Urgent";
    tagForm.onsubmit({ preventDefault() {} });
    // Filter by newly added tag
    const tagFilter = h1.findControl("Tag");
    tagFilter.value = "Urgent";
    h1.trigger(h1.controls, "onchange");
    assert.deepStrictEqual(h1.links().map(a => a.textContent), ["Beta Notes"]);
    // Search matches newly added tag
    tagFilter.value = "";
    h1.q.value = "urgent";
    h1.trigger(h1.q, "oninput");
    assert.deepStrictEqual(h1.links().map(a => a.textContent), ["Beta Notes"]);
    // Remove export-time tag from Alpha Chat
    h1.q.value = "";
    h1.trigger(h1.q, "oninput");
    const rmStudy = h1.nav.findAll(n => n.tagName === "BUTTON" && n.getAttribute("aria-label") === "Remove tag study")[0];
    rmStudy.onclick();
    // Reload with persisted storage
    const h2 = makeArchiveHarness({ chats: sampleChats, storageData: Object.fromEntries(h1.store) });
    const tf2 = h2.findControl("Tag");
    assert.ok(tf2.options.some(o => o.value === "Urgent"), "added tag persists");
    assert.ok(!tf2.options.some(o => o.value === "study"), "removed export-time tag stays removed");
  });

  await test("P3.6: image and file gallery opens local links and blocks unsafe paths", () => {
    const html = render.toGalleryHtml(
      [
        { src: "chats/100% complete/attachments/001-img.png", conversation: "Türkçe %50", href: "chats/100% complete/chat.html", day: "2026-01-10" },
        { src: "javascript:alert(1)", conversation: "Evil", href: "chats/cg-1/conversation.html", day: "2026-01-10" }
      ],
      {
        t, lang: "en", multi: true,
        files: [
          { src: "chats/Türkçe %50 not/attachments/002-spec.pdf", name: "002-spec.pdf", conversation: "Alpha", href: "chats/Türkçe %50 not/conversation.html", day: "2026-01-10" },
          { src: "../outside.txt", name: "outside.txt", conversation: "Bad", href: "chats/cg-1/conversation.html" }
        ]
      }
    );
    assert.ok(html.includes('src="chats/100%25%20complete/attachments/001-img.png"'), "raw % must be accepted and encoded");
    assert.ok(html.includes('href="chats/100%25%20complete/chat.html"'), "chat link with raw % must be encoded");
    assert.ok(html.includes('href="chats/T%C3%BCrk%C3%A7e%20%2550%20not/attachments/002-spec.pdf"'), "Turkish filename with % must be accepted and encoded");
    assert.ok(html.includes("1 images · 1 files"));
    assert.ok(!html.includes("javascript:alert(1)") && !html.includes("outside.txt"));
    const h = makeArchiveHarness({ chats: sampleChats, rootPath: "../../", hasGallery: true });
    assert.strictEqual(h.galleryLink.href, "../../gallery.html");
  });

  await test("P3.7: cross-chat and source links are accurate and safe", () => {
    const chats = [
      ...sampleChats,
      { id: "pct", t: "100% Complete", d: "2026-01-03", h: "chats/100% complete/chat.html", site: "ChatGPT", text: "ok", files: ["chats/Türkçe %50 not/kod.js"] },
      { id: "bad", t: "Traversal", d: "2026-01-01", h: "../secret.html", site: "ChatGPT", text: "x", files: ["../../etc/passwd", "chats/100%/%2e%2e/secret.js", "chats/cg-1/code/001.js"] }
    ];
    const h = makeArchiveHarness({ chats, rootPath: "../../", current: "chats/cg-1/conversation.html" });
    const alpha = h.links().find(a => a.textContent === "Alpha Chat");
    assert.strictEqual(alpha.href, "../../chats/cg-1/conversation.html");
    assert.strictEqual(alpha.getAttribute("aria-current"), "page");
    const pct = h.links().find(a => a.textContent === "100% Complete");
    assert.strictEqual(pct.href, "../../chats/100%25%20complete/chat.html");
    const bad = h.links().find(a => a.textContent === "Traversal");
    assert.strictEqual(bad.href, "", "unsafe cross-chat path must not become a link");
    const fileLinks = h.nav.findAll(n => n.tagName === "A" && n.download === "").map(a => a.href);
    assert.ok(fileLinks.includes("../../chats/cg-1/code/001.js"));
    assert.ok(fileLinks.includes("../../chats/T%C3%BCrk%C3%A7e%20%2550%20not/kod.js"));
    assert.ok(!fileLinks.some(href => href.includes("passwd") || href.includes("secret")));
    const doc = {
      id: "x", title: "S", url: "https://chatgpt.com/c/x", source: "ChatGPT", tag: "chatgpt", created: "", updated: "", model: "", leftover: [],
      messages: [{ id: "m1", role: "assistant", label: "Bot", time: "", model: "", blocks: [
        { type: "sources", items: [{ url: "https://safe.example/doc", title: "Safe" }, { url: "javascript:alert(1)", title: "Evil" }] },
        { type: "files", items: [{ label: "bad.txt", href: "../evil.txt" }, { label: "ok.txt", href: "attachments/ok.txt" }] }
      ] }]
    };
    const page = render.toHtml(doc, { t, lang: "en" });
    assert.ok(page.includes('href="https://chatgpt.com/c/x"') && page.includes('href="https://safe.example/doc"'));
    assert.ok(page.includes('href="attachments/ok.txt"'));
    assert.ok(!page.includes("javascript:alert(1)") && !page.includes("../evil.txt"));
  });

  await test("P3.8: light and dark theme selection persists and syncs", () => {
    const h1 = makeArchiveHarness({ chats: sampleChats });
    const theme1 = h1.findControl("Theme");
    assert.strictEqual(h1.metaScheme.content, "light dark");
    theme1.value = "Dark";
    h1.trigger(theme1, "onchange");
    assert.strictEqual(h1.documentElement.dataset.theme, "Dark");
    assert.strictEqual(h1.metaScheme.content, "dark");
    const h2 = makeArchiveHarness({ chats: sampleChats, storageData: Object.fromEntries(h1.store) });
    assert.strictEqual(h2.documentElement.dataset.theme, "Dark");
    assert.strictEqual(h2.metaScheme.content, "dark");
    const theme2 = h2.findControl("Theme");
    theme2.value = "";
    h2.trigger(theme2, "onchange");
    assert.strictEqual(h2.store.has("csi:theme"), false, "returning to System clears stored override");
    assert.strictEqual(h2.metaScheme.content, "light dark");
  });

  await test("P3.9: unified local archive merges platforms and incremental updates without ID collisions", async () => {
    const prev = {
      rows: [
        { id: "same-1", site: "chatgpt", source: "ChatGPT", title: "CG v1", day: "2026-01-01", folder: "chatgpt-same-1", html: "conversation.html", search: { files: ["chats/chatgpt-same-1/attachments/a.txt"] } },
        { id: "same-1", site: "claude", source: "Claude", title: "Claude v1", day: "2026-01-02", folder: "claude-same-1", html: "conversation.html", search: { files: ["chats/claude-same-1/code/001.js"] } }
      ],
      gallery: [
        { id: "same-1", site: "chatgpt", src: "chats/chatgpt-same-1/attachments/old.png", conversation: "CG v1", day: "2026-01-01" },
        { id: "same-1", site: "claude", src: "chats/claude-same-1/attachments/cl.png", conversation: "Claude v1", day: "2026-01-02" }
      ]
    };
    const incoming = {
      rows: [
        { id: "same-1", site: "chatgpt", source: "ChatGPT", title: "CG v2", day: "2026-01-05", folder: "chatgpt-same-1", html: "conversation.html", search: { files: ["chats/chatgpt-same-1/attachments/b.txt"] } },
        { id: "ai-9", site: "google-ai-mode", source: "AI Mode", title: "AI Mode chat", day: "2026-01-04", folder: "google-ai-mode-ai-9", html: "conversation.html" }
      ],
      gallery: [
        { id: "same-1", site: "chatgpt", src: "chats/chatgpt-same-1/attachments/new.png", conversation: "CG v2", day: "2026-01-05" }
      ]
    };
    const merged = archive.mergeManifests(prev, incoming);
    assert.strictEqual(merged.rows.length, 3, "same ID across platforms must not collide");
    assert.strictEqual(merged.rows.find(r => r.site === "chatgpt").title, "CG v2");
    assert.strictEqual(merged.rows.find(r => r.site === "claude").title, "Claude v1");
    assert.strictEqual(merged.rows.find(r => r.site === "google-ai-mode").title, "AI Mode chat");
    assert.deepStrictEqual(merged.gallery.map(g => g.src).sort(), ["chats/chatgpt-same-1/attachments/new.png", "chats/claude-same-1/attachments/cl.png"]);
    assert.deepStrictEqual(merged.files.map(f => f.src).sort(), ["chats/chatgpt-same-1/attachments/b.txt", "chats/claude-same-1/code/001.js"]);

    // Missing file returns empty; corrupt/empty/unrelated/invalid JSON must throw loudly instead of wiping archive.
    assert.deepStrictEqual(archive.parseArchiveJson(null), { rows: [], gallery: [], files: [] });
    assert.deepStrictEqual(archive.parseArchiveJson(undefined), { rows: [], gallery: [], files: [] });
    // Previous real archive format (updated, rows, gallery; without files) stays supported.
    const legacy = archive.parseArchiveJson(JSON.stringify({ updated: "2026-01-01T00:00:00Z", rows: prev.rows, gallery: prev.gallery }));
    assert.strictEqual(legacy.rows.length, 2);
    assert.strictEqual(legacy.gallery.length, 2);
    assert.deepStrictEqual(legacy.files, []);
    assert.throws(() => archive.parseArchiveJson("{bad json"), /Corrupt archive index JSON/);
    assert.throws(() => archive.parseArchiveJson("   "), /Corrupt archive index JSON/);
    assert.throws(() => archive.parseArchiveJson("[]"), /expected object/);
    assert.throws(() => archive.parseArchiveJson("{}"), /rows must be an array/);
    assert.throws(() => archive.parseArchiveJson('{"unrelated":true}'), /rows must be an array/);
    assert.throws(() => archive.parseArchiveJson('{"rows":"not-an-array"}'), /rows must be an array/);
    assert.throws(() => archive.parseArchiveJson('{"rows":[null]}'), /invalid row entry/);
    assert.throws(() => archive.parseArchiveJson('{"rows":[{}]}'), /invalid row entry/);
    assert.throws(() => archive.parseArchiveJson('{"rows":[],"gallery":{}}'), /gallery must be an array/);
    assert.throws(() => archive.parseArchiveJson('{"rows":[],"gallery":["bad"]}'), /invalid gallery entry/);
    assert.throws(() => archive.parseArchiveJson('{"rows":[],"files":123}'), /files must be an array/);
    assert.throws(() => archive.parseArchiveJson('{"rows":[],"files":[{}]}'), /invalid file entry/);

    // Verify sidepanel.js write-flow preserves existing index on read error, corrupt JSON, unrelated JSON, or invalid structure.
    const spSrc = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    const readTextMatch = spSrc.match(/async function readText\(path\)\s*\{[\s\S]*?\n\}/);
    const writeIdxMatch = spSrc.match(/async function writeArchiveIndex\(manifest\)\s*\{[\s\S]*?\n\}/);
    assert.ok(readTextMatch && writeIdxMatch, "readText and writeArchiveIndex found in sidepanel.js");
    const runWriteFlow = async ({ initialFiles = {}, readError = null } = {}) => {
      const disk = new Map(Object.entries(initialFiles));
      const writes = [];
      const fileAt = async (filePath, create = true) => {
        if (readError && !create && filePath === "assets/archive.json") throw readError;
        if (!create && !disk.has(filePath)) {
          const err = new Error("missing");
          err.name = "NotFoundError";
          throw err;
        }
        return {
          async getFile() { return { async text() { return disk.get(filePath); } }; },
          async createWritable() {
            return {
              async write(data) { disk.set(filePath, data); writes.push(filePath); },
              async close() {}
            };
          }
        };
      };
      const ctx = {
        __csi: { render, archive },
        uiLang: "en",
        t,
        fileAt,
        async writeText(p, text) {
          const w = await (await fileAt(p, true)).createWritable();
          await w.write(text);
          await w.close();
        }
      };
      vm.runInNewContext(`${readTextMatch[0]}\n${writeIdxMatch[0]}\nglobalThis.run = writeArchiveIndex;`, ctx);
      let caught = null;
      try { await ctx.run(incoming); } catch (err) { caught = err; }
      return { disk, writes, caught };
    };
    const notFound = await runWriteFlow({ initialFiles: {} });
    assert.strictEqual(notFound.caught, null, "NotFoundError creates a new index");
    assert.ok(notFound.disk.has("assets/archive.json") && notFound.writes.length >= 3);

    const permErr = Object.assign(new Error("permission denied"), { name: "NotReadableError" });
    const failedRead = await runWriteFlow({ initialFiles: { "assets/archive.json": JSON.stringify(prev) }, readError: permErr });
    assert.ok(failedRead.caught && failedRead.caught.name === "NotReadableError");
    assert.strictEqual(failedRead.writes.length, 0, "read error must not overwrite archive");

    const corrupt = await runWriteFlow({ initialFiles: { "assets/archive.json": "{corrupt" } });
    assert.ok(corrupt.caught && /Corrupt archive index JSON/.test(corrupt.caught.message));
    assert.strictEqual(corrupt.writes.length, 0, "corrupt JSON must not overwrite archive");
    assert.strictEqual(corrupt.disk.get("assets/archive.json"), "{corrupt");

    const unrelated = await runWriteFlow({ initialFiles: { "assets/archive.json": '{"unrelated":true}' } });
    assert.ok(unrelated.caught && /rows must be an array/.test(unrelated.caught.message));
    assert.strictEqual(unrelated.writes.length, 0, "unrelated JSON must not overwrite archive");
    assert.strictEqual(unrelated.disk.get("assets/archive.json"), '{"unrelated":true}');

    const emptyObj = await runWriteFlow({ initialFiles: { "assets/archive.json": "{}" } });
    assert.ok(emptyObj.caught && /rows must be an array/.test(emptyObj.caught.message));
    assert.strictEqual(emptyObj.writes.length, 0, "empty object JSON must not overwrite archive");
    assert.strictEqual(emptyObj.disk.get("assets/archive.json"), "{}");

    const badStruct = await runWriteFlow({ initialFiles: { "assets/archive.json": '{"rows":42}' } });
    assert.ok(badStruct.caught && /rows must be an array/.test(badStruct.caught.message));
    assert.strictEqual(badStruct.writes.length, 0, "invalid structure must not overwrite archive");

    const badRow = await runWriteFlow({ initialFiles: { "assets/archive.json": '{"rows":[{}]}' } });
    assert.ok(badRow.caught && /invalid row entry/.test(badRow.caught.message));
    assert.strictEqual(badRow.writes.length, 0, "invalid row must not overwrite archive");
  });

  await test("P3.10: untrusted text and paths do not execute code and archive enforces offline CSP", () => {
    for (const bad of ["../x", "a/../b", "/etc/passwd", "a\\b", "javascript:alert(1)", "file:///etc/passwd", "%2e%2e/x", "chats/100%/%2e%2e/secret.html", "chats/a%2fb/x.html", "chats/a%00b/x.html", "chats/a%5cb/x.html", "chats/a%3ab/x.html", "chats/%2e/x.html", "a\0b", "", "a//b", "./x"]) {
      assert.strictEqual(archive.safeLocalPath(bad), false, `expected unsafe: ${bad}`);
      assert.strictEqual(render.safeLocalPath(bad), false, `expected unsafe: ${bad}`);
    }
    for (const good of ["chats/cg-1/attachments/001-note.txt", "chats/100% complete/chat.html", "chats/Türkçe %50 not/dosya.pdf", "chats/100%/code/001.js"]) {
      assert.strictEqual(archive.safeLocalPath(good), true, `expected safe: ${good}`);
      assert.strictEqual(render.safeLocalPath(good), true, `expected safe: ${good}`);
    }
    const xssTitle = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const h = makeArchiveHarness({ chats: [{ id: "x", t: xssTitle, d: "2026-01-01", h: "chats/x/conversation.html", site: "ChatGPT", text: "safe", tags: "<b>tag</b>" }] });
    assert.strictEqual(h.links()[0].textContent, xssTitle);
    assert.ok(h.html.includes("default-src 'none'"));
    assert.ok(!render.browseArchive && !h.html.includes("innerHTML"));
    assert.strictEqual(archive.isSafeUrl("javascript:alert(1)"), false);
    assert.strictEqual(archive.isSafeUrl("https://example.com"), true);
  });

  console.log("P4 export formats, privacy masking & Web Crypto archives");
  const formats = require(path.join(root, "src/formats.js"));
  const zlib = require("zlib");
  const parseZipEntries = bytes => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = [];
    let offset = 0;
    const dec = new TextDecoder();
    while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
      const method = view.getUint16(offset + 8, true);
      const compSize = view.getUint32(offset + 18, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const name = dec.decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
      const start = offset + 30 + nameLen + extraLen;
      const raw = bytes.subarray(start, start + compSize);
      const data = method === 8 ? new Uint8Array(zlib.inflateRawSync(raw)) : raw;
      out.push({ name, method, data, text: dec.decode(data) });
      offset = start + compSize;
    }
    return out;
  };
  const makeP4Conv = () => ({
    conversation_id: "p4-conv-001",
    title: "Türkçe Başlık 🚀 alice@example.com sk-1234567890abcdef",
    create_time: 1735689600,
    update_time: 1735693200,
    current_node: "m3",
    mapping: {
      m1: {
        id: "m1", parent: null, children: ["m2"],
        message: {
          id: "m1", author: { role: "user" }, create_time: 1735689600,
          content: { content_type: "text", parts: ["Merhaba dünya! Contact bob@test.org or +90 555 123 45 67\n=HYPERLINK(\"http://evil\")"] },
          metadata: {}
        }
      },
      m2: {
        id: "m2", parent: "m1", children: ["m3"],
        message: {
          id: "m2", author: { role: "assistant" }, create_time: 1735689660,
          content: {
            content_type: "text",
            parts: [
              "Here is code with api_key=\"supersecretvalue\" and Bearer abcdefghij.klmnop\n\n```python\ndef selam(ad):\n    return f'Merhaba {ad} 🚀'\n```\n\n```../../../evil\nraw text stays lossless\n```\n\n```javascript\nconsole.log('ikinci');\n```"
            ]
          },
          metadata: { model_slug: "gpt-4o" }
        }
      },
      m3: {
        id: "m3", parent: "m2", children: [],
        message: {
          id: "m3", author: { role: "user" }, create_time: 1735689720,
          content: { content_type: "text", parts: ["İkinci istem: çğışöüÇĞİŞÖÜ"] },
          metadata: {}
        }
      }
    }
  });
  const entryText = (res, name) => new TextDecoder().decode(res.entries.find(e => e.name === name).data);

  await test("P4.1: EPUB ZIP has mimetype first & uncompressed, valid OPF/nav/XHTML and Unicode", async () => {
    const { ctx } = makeCtx(async () => new Response("", { status: 404 }));
    const res = await core.exportConversation({
      id: "p4-epub", ctx: { ...ctx, lang: "tr" },
      opts: { formats: ["epub"], attachments: false, textMode: "1", steps: false },
      conversation: makeP4Conv()
    });
    const epubEntry = res.entries.find(e => e.name === "conversation.epub");
    assert.ok(epubEntry, "conversation.epub emitted");
    const items = parseZipEntries(epubEntry.data);
    assert.ok(items.length >= 5, "EPUB has required entries");
    assert.strictEqual(items[0].name, "mimetype", "mimetype must be first");
    assert.strictEqual(items[0].method, 0, "mimetype must be uncompressed (stored)");
    assert.strictEqual(items[0].text, "application/epub+zip");
    const byName = Object.fromEntries(items.map(i => [i.name, i.text]));
    for (const file of ["META-INF/container.xml", "book.opf", "chat.xhtml", "nav.xhtml"]) {
      assert.ok(byName[file], `missing ${file}`);
      assert.ok(byName[file].startsWith('<?xml version="1.0" encoding="UTF-8"?>'), `${file} has XML decl`);
    }
    assert.ok(byName["book.opf"].includes('href="chat.xhtml"') && byName["book.opf"].includes('properties="nav"'));
    assert.ok(byName["nav.xhtml"].includes('epub:type="toc"') && byName["nav.xhtml"].includes('href="chat.xhtml"'));
    assert.ok(byName["chat.xhtml"].includes("Türkçe Başlık 🚀") && byName["chat.xhtml"].includes("çğışöüÇĞİŞÖÜ"));
    assert.ok(!byName["chat.xhtml"].includes("\u0000"), "no XML-illegal control chars");
  });

  await test("P4.2: JSONL emits one parseable line per message preserving order and roles", async () => {
    const { ctx } = makeCtx(async () => new Response("", { status: 404 }));
    const res = await core.exportConversation({
      id: "p4-jsonl", ctx,
      opts: { formats: ["jsonl"], attachments: false, textMode: "1", steps: false },
      conversation: makeP4Conv()
    });
    const raw = entryText(res, "conversation.jsonl");
    const lines = raw.trimEnd().split("\n");
    assert.strictEqual(lines.length, 3);
    const parsed = lines.map(line => JSON.parse(line));
    assert.deepStrictEqual(parsed.map(r => r.role), ["user", "assistant", "user"]);
    assert.ok(parsed[0].content.includes("Merhaba dünya!") && parsed[0].content.includes("\n"));
    assert.strictEqual(parsed[1].model, "gpt-4o");
    assert.ok(parsed[2].content.includes("çğışöüÇĞİŞÖÜ"));
    // Empty messages produce empty string, not a stray blank line
    const emptyDoc = { title: "Empty", messages: [], leftover: [] };
    const namesMap = {};
    const puts = new Map();
    await formats.extras(emptyDoc, { formats: ["jsonl"] }, ctx, (k, v) => puts.set(k, v), namesMap);
    assert.strictEqual(puts.get("conversation.jsonl"), "");
  });

  await test("P4.3: Notion import package emits Markdown, CSV and local attachment links", async () => {
    const { impl } = makeFetch();
    const { ctx } = makeCtx(impl);
    const res = await core.exportConversation({
      id: ID, ctx,
      opts: { formats: ["notion"], attachments: true, textMode: "1", steps: false }
    });
    assert.strictEqual(res.names.notion, "notion.md");
    assert.strictEqual(res.names.notionCsv, "notion.csv");
    const md = entryText(res, "notion.md");
    const csvBytes = res.entries.find(e => e.name === "notion.csv").data;
    assert.deepStrictEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "notion.csv has UTF-8 BOM");
    const csv = new TextDecoder("utf-8", { ignoreBOM: true }).decode(csvBytes);
    assert.ok(md.includes("attachments/"), "notion.md links local attachments");
    assert.ok(!md.startsWith("---\n"), "notion.md has no Obsidian frontmatter");
    assert.ok(csv.startsWith('\ufeff"Name","Role","Speaker","Model","Date","Content","Attachments","Source"\r\n'));
    assert.ok(csv.includes("attachments/"), "notion.csv links local attachments");
    // Formula neutralization in CSV
    const csvFormula = formats.toNotionCsv(render.buildDocument(makeP4Conv(), { t, report: { attachments: [] }, id: "p4-f" }), t);
    assert.ok(!csvFormula.includes('"=HYPERLINK'), "formula must be neutralized");
  });

  await test("P4.4: Obsidian YAML tags and wikilinks are valid with special characters", () => {
    const doc = render.buildDocument(makeP4Conv(), { t, report: { attachments: [] }, id: "p4-obs" });
    const md = render.toMarkdown(doc, { t, obsidian: true, tags: ' #yapay:zekâ, "özel", [[kötü|bağ]], yapay:zekâ, , ' });
    assert.ok(md.startsWith("---\n"), "has YAML frontmatter");
    const fm = md.split("---")[1];
    assert.ok(fm.includes("  - chatgpt\n"), "safe doc.tag stays unquoted");
    assert.ok(fm.includes('  - "yapay:zekâ"'), "colon tag is YAML-quoted");
    assert.ok(fm.includes('  - "\\"özel\\""'), "quoted tag is escaped");
    assert.strictEqual((fm.match(/yapay:zekâ/g) || []).length, 1, "duplicate tags deduplicated");
    assert.ok(md.includes("[[yapayzekâ]]"), "wikilink strips colon but preserves Unicode");
    assert.ok(md.includes("[[kötübağ]]"), "wikilink strips brackets and pipe");
    assert.ok(!md.includes("[[]]"), "no empty wikilink");
    const specialDoc = { ...doc, tag: "site:special #1" };
    const specialMd = render.toMarkdown(specialDoc, { t, obsidian: true, tags: "" });
    assert.ok(specialMd.includes('  - "site:special #1"\n'), "special doc.tag is YAML-quoted");
  });

  await test("P4.5: Prompt library contains only user prompts with source metadata", async () => {
    const { ctx } = makeCtx(async () => new Response("", { status: 404 }));
    const res = await core.exportConversation({
      id: "p4-prompts", ctx,
      opts: { formats: ["prompts"], attachments: false, textMode: "1", steps: true },
      conversation: makeP4Conv()
    });
    const pm = entryText(res, "prompts.md");
    assert.ok(pm.includes("https://chatgpt.com/c/p4-prompts"), "includes source URL");
    assert.ok(pm.includes("## Prompt 1") && pm.includes("## Prompt 2"));
    assert.ok(pm.includes("Merhaba dünya!") && pm.includes("İkinci istem: çğışöüÇĞİŞÖÜ"));
    assert.ok(!pm.includes("def selam"), "assistant code must not appear in prompts.md");
  });

  await test("P4.6: Code blocks extract losslessly to safe unique language-mapped files", async () => {
    const { ctx } = makeCtx(async () => new Response("", { status: 404 }));
    const res = await core.exportConversation({
      id: "p4-code", ctx,
      opts: { formats: ["code"], attachments: false, textMode: "1", steps: false },
      conversation: makeP4Conv()
    });
    assert.strictEqual(formats.safeCodeExt("python3"), "py");
    assert.strictEqual(formats.safeCodeExt("c#"), "cs");
    assert.strictEqual(formats.safeCodeExt("../../../etc/passwd"), "txt");
    assert.strictEqual(formats.safeCodeExt("js;rm -rf"), "txt");
    const codeEntries = res.entries.filter(e => e.name.startsWith("code/"));
    assert.strictEqual(codeEntries.length, 3);
    assert.strictEqual(new Set(codeEntries.map(e => e.name)).size, 3, "unique filenames");
    assert.deepStrictEqual(codeEntries.map(e => e.name), ["code/001.py", "code/002.txt", "code/003.js"]);
    const py = new TextDecoder().decode(codeEntries[0].data);
    assert.ok(py.includes("def selam(ad):\n    return f'Merhaba {ad} 🚀'\n"), "lossless Unicode code");
    assert.strictEqual(new TextDecoder().decode(codeEntries[1].data), "raw text stays lossless\n");
    const indexMd = entryText(res, "code.md");
    assert.ok(indexMd.includes("[code/001.py](code/001.py)"));
  });

  await test("P4.7: Masking hides sensitive samples across formats, tags, titles and reports with visible scope limits", async () => {
    // Regression checks for Authorization Bearer/Basic headers and quoted JSON token fields.
    assert.strictEqual(formats.mask("Authorization: Bearer sample_demo_value_12345"), "[secret]");
    assert.strictEqual(formats.mask("Authorization: Basic dXNlcjpwYXNzMTIz"), "[secret]");
    assert.strictEqual(formats.mask("Proxy-Authorization: Bearer proxy_tok_987654"), "[secret]");
    assert.strictEqual(formats.mask("X-Api-Key: hdr_key_123456"), "[secret]");
    assert.strictEqual(formats.mask("Bearer standalone_tok_12345"), "[secret]");
    assert.strictEqual(formats.mask("Basic dXNlcjpzZWNyZXQ="), "[secret]");
    const jsonSample = JSON.stringify({
      authorization: "Bearer sample_demo_value_12345",
      access_token: "tok_access_12345",
      refresh_token: "tok_refresh_67890",
      id_token: "tok_id_54321",
      api_key: "json_apikey_98765",
      password: "pw1",
      secret: "json_secret_11111"
    });
    const maskedJson = formats.mask(jsonSample);
    const parsedMasked = JSON.parse(maskedJson);
    for (const key of Object.keys(parsedMasked)) {
      assert.strictEqual(parsedMasked[key], "[secret]", `JSON field ${key} must be fully masked`);
    }
    assert.strictEqual(formats.mask(maskedJson), maskedJson, "masking quoted JSON is idempotent");

    const conv = makeP4Conv();
    conv.mapping.m2.message.content.parts[0] += `\nAuthorization: Bearer sample_demo_value_12345\nAuthorization: Basic dXNlcjpwYXNzMTIz\n${jsonSample}`;
    const { impl } = makeFetch();
    const { ctx } = makeCtx(impl);
    const res = await core.exportConversation({
      id: "p4-mask", ctx,
      opts: { formats: ["md", "html", "txt", "json", "csv", "jsonl", "epub", "notion", "prompts", "code"], obsidian: true, mask: true, attachments: true, gallery: true, tags: "secret@example.com, team", textMode: "1", steps: false },
      conversation: conv
    });
    assert.ok(!res.title.includes("alice@example.com") && !res.title.includes("sk-1234567890abcdef"), "title masked");
    assert.strictEqual(res.doc.url, "", "URL cleared when masked");
    assert.strictEqual(res.report.options.mask, true);
    assert.ok(res.report.mask_scope && /pattern masking/i.test(res.report.mask_scope), "report records scope limits");
    assert.strictEqual(res.report.attachments.length, 0, "attachments disabled when masked");
    const leaks = [
      "alice@example.com", "bob@test.org", "secret@example.com", "sk-1234567890abcdef",
      "+90 555 123 45 67", "supersecretvalue", "abcdefghij.klmnop",
      "sample_demo_value_12345", "dXNlcjpwYXNzMTIz", "tok_access_12345",
      "tok_refresh_67890", "tok_id_54321", "json_apikey_98765", "json_secret_11111"
    ];
    for (const entry of res.entries) {
      const content = entry.name.endsWith(".epub")
        ? parseZipEntries(entry.data).map(i => i.text).join("\n")
        : new TextDecoder().decode(entry.data);
      for (const secret of leaks) assert.ok(!content.includes(secret), `leak "${secret}" in ${entry.name}`);
    }
    const spHtml = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
    assert.ok(spHtml.includes('id="mask-scope-note"'), "UI shows masking scope limitations");
  });

  await test("P4.8 & P4.9: Web Crypto .csi encrypt/decrypt round-trip, no plaintext leak, rejects wrong password & corrupt data", async () => {
    const secretPayload = new TextEncoder().encode("PK\x03\x04ZIP-SECRET-CONTENT-TÜRKÇE-🚀");
    const password = "correct-horse-battery-staple";
    const encryptedBlob = await formats.crypt(secretPayload, password, false);
    const encryptedBytes = new Uint8Array(await encryptedBlob.arrayBuffer());
    assert.strictEqual(new TextDecoder().decode(encryptedBytes.slice(0, 4)), "CSI1", "CSI1 magic header");
    assert.ok(!new TextDecoder("latin1").decode(encryptedBytes).includes("ZIP-SECRET-CONTENT"), "no plaintext leak");
    const decryptedBlob = await formats.crypt(encryptedBytes, password, true);
    const decryptedBytes = new Uint8Array(await decryptedBlob.arrayBuffer());
    assert.deepStrictEqual(decryptedBytes, secretPayload, "original ZIP bytes recovered");

    // Wrong password must reject without producing output
    await assert.rejects(() => formats.crypt(encryptedBytes, "wrong-password-12345", true));
    // Tampered ciphertext must reject
    const tampered = encryptedBytes.slice();
    tampered[tampered.length - 1] ^= 0xff;
    await assert.rejects(() => formats.crypt(tampered, password, true));
    // Tampered header (AAD) must reject
    const badHeader = encryptedBytes.slice();
    badHeader[10] ^= 0x01;
    await assert.rejects(() => formats.crypt(badHeader, password, true));
    // Truncated / bad magic / empty password must reject
    await assert.rejects(() => formats.crypt(encryptedBytes.slice(0, 20), password, true), /Invalid CSI1 archive/);
    const badMagic = encryptedBytes.slice();
    badMagic[0] = 0x58;
    await assert.rejects(() => formats.crypt(badMagic, password, true), /Invalid CSI1 archive/);
    await assert.rejects(() => formats.crypt(secretPayload, "", false), /Password is required/);

    // Verify password is never persisted in settings or profiles
    const spSrc = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    assert.ok(!spSrc.includes('"password"'), "password not in SETTING_FIELDS");
    const mgrSrc = fs.readFileSync(path.join(root, "src/manager.js"), "utf8");
    assert.ok(mgrSrc.includes("delete copy.password"), "manager deletes password before saving");

    // Verify actual exporter.js offerArchive uses neutral random filename without leaking title/custom name, preserving part numbers
    const expSrc = fs.readFileSync(path.join(root, "src/exporter.js"), "utf8");
    const offerMatch = expSrc.match(/async function offerArchive\(entries, name, markdown\)\s*\{[\s\S]*?\n      \}/);
    assert.ok(offerMatch, "offerArchive found in src/exporter.js");
    const runOfferArchive = async ({ encrypted, archiveName, markdown = "# Secret Title" }) => {
      const offered = [];
      const ctx = {
        options: { encrypted, password },
        zipWithProgress: entries => zip.createZip(entries),
        offerFile: (blob, filename, md) => offered.push({ blob, filename, md }),
        __csi: { formats },
        crypto: globalThis.crypto,
        Uint8Array
      };
      vm.runInNewContext(`${offerMatch[0]}\nglobalThis.run = offerArchive;`, ctx);
      const entries = [{ name: "note.txt", data: new TextEncoder().encode("inside-secret-payload") }];
      await ctx.run(entries, archiveName, markdown);
      return offered[0];
    };
    const encSingle = await runOfferArchive({ encrypted: true, archiveName: "Secret Project Title-12345678.zip" });
    assert.match(encSingle.filename, /^archive-[0-9a-f]{8}\.csi$/, "neutral random single .csi filename");
    for (const leak of ["Secret", "Project", "Title", "12345678"]) {
      assert.ok(!encSingle.filename.includes(leak), `outer .csi filename leaked "${leak}"`);
    }
    assert.strictEqual(encSingle.md, undefined, "no plaintext markdown passed to offerFile when encrypted");
    const encSingleBytes = new Uint8Array(await encSingle.blob.arrayBuffer());
    const recoveredZip = await formats.crypt(encSingleBytes, password, true);
    const recoveredItems = parseZipEntries(new Uint8Array(await recoveredZip.arrayBuffer()));
    assert.strictEqual(recoveredItems[0].text, "inside-secret-payload", "encrypted offerArchive output decrypts to original ZIP");

    const encPart = await runOfferArchive({ encrypted: true, archiveName: "chatgpt-chats-2026-12-31-part-002.zip" });
    assert.match(encPart.filename, /^archive-[0-9a-f]{8}-part-002\.csi$/, "neutral random multi-part .csi preserves part number");
    assert.ok(!encPart.filename.includes("chatgpt") && !encPart.filename.includes("chats"), "multi-part .csi does not leak site/prefix");

    const plainSingle = await runOfferArchive({ encrypted: false, archiveName: "My Chat.zip", markdown: "# Hello" });
    assert.strictEqual(plainSingle.filename, "My Chat.zip", "unencrypted archive keeps requested filename");
    assert.strictEqual(plainSingle.md, "# Hello", "unencrypted archive passes markdown for copy button");
  });

  await test("P4.10: Unsupported encryption/save options are explicitly rejected", () => {
    const expSrc = fs.readFileSync(path.join(root, "src/exporter.js"), "utf8");
    assert.ok(expSrc.includes("pw.length < 12 || opts.saveMode !== \"zip\" || opts.formats.includes(\"pdf\")"), "exporter guards invalid encryption options");
    assert.ok(expSrc.includes("opts.fileName = globalThis.__csi.formats.mask(opts.fileName)"), "exporter masks fileName");
    assert.ok(expSrc.includes('downloadFormats[0] !== "notion"') && expSrc.includes('downloadFormats[0] !== "code"') && expSrc.includes('downloadFormats[0] !== "prompts"'), "multi-file extra formats always zipped");
    const spSrc = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    assert.ok(spSrc.includes("options.password.length < 12 || options.saveMode !== \"zip\" || options.formats.includes(\"pdf\")"), "sidepanel guards invalid encryption options");
  });

  console.log("P5 platforms, bulk DOM capture & provider attachments");
  const makeLink = (href, attrs = {}, text = "", childTitle = "") => ({
    href,
    innerText: text,
    textContent: text,
    getAttribute: k => (k === "href" ? href : attrs[k] ?? null),
    querySelector: sel => (sel === ".conversation-title" && childTitle ? { innerText: childTitle, textContent: childTitle } : null)
  });

  await test("P5.1: Gemini bulk sidebar extraction, dedupe & origin guard", () => {
    assert.strictEqual(bulk.SITE_BULK.gemini.supported, true);
    const fakeDoc = {
      querySelectorAll: () => [
        makeLink("https://gemini.google.com/app/1234567890abcdef", {}, "", "Sorting a list"),
        makeLink("https://gemini.google.com/app/1234567890abcdef", {}, "", "Duplicate"),
        makeLink("https://gemini.google.com/u/1/app/fedcba0987654321", { "aria-label": "Binary search notes" }, "Binary search"),
        makeLink("https://gemini.google.com/gem/coding/abcd1234efgh5678", {}, "Gem helper"),
        makeLink("https://evil.example/app/1234567890abcdef", {}, "Phish")
      ]
    };
    const list = sites.geminiThreads(fakeDoc);
    assert.strictEqual(list.length, 3);
    assert.deepStrictEqual(list.map(i => i.id), ["1234567890abcdef", "fedcba0987654321", "abcd1234efgh5678"]);
    assert.strictEqual(list[0].title, "Sorting a list");
    assert.strictEqual(list[1].title, "Binary search notes");
    assert.strictEqual(sites.isAllowedSiteUrl("gemini", "https://gemini.google.com/app/1234567890abcdef"), true);
    assert.strictEqual(sites.isAllowedSiteUrl("gemini", "https://evil.example/app/1234567890abcdef"), false);
    assert.strictEqual(sites.isAllowedSiteUrl("gemini", "http://gemini.google.com/app/1234567890abcdef"), false);
  });

  await test("P5.2: Google AI Mode bulk thread extraction, dedupe & origin guard", () => {
    assert.strictEqual(bulk.SITE_BULK.aimode.supported, true);
    const fakeDoc = {
      querySelectorAll: () => [
        makeLink("https://www.google.com/search?udm=50&mtid=thread_alpha", { "aria-label": "Reverse a list" }, "Reverse"),
        makeLink("https://www.google.com/search?udm=50&mtid=thread_alpha", { "aria-label": "Dup" }, "Dup"),
        makeLink("https://www.google.com/search?udm=50&mtid=thread_beta", {}, "Sort a dict"),
        makeLink("https://evil.example/search?udm=50&mtid=bad_thread", {}, "Bad")
      ]
    };
    const list = sites.aiModeThreads(fakeDoc);
    assert.strictEqual(list.length, 2);
    assert.deepStrictEqual(list.map(i => i.id), ["thread_alpha", "thread_beta"]);
    assert.strictEqual(list[0].title, "Reverse a list");
    assert.strictEqual(sites.isAllowedSiteUrl("aimode", "https://www.google.com/search?udm=50&mtid=thread_alpha"), true);
    assert.strictEqual(sites.isAllowedSiteUrl("aimode", "https://www.google.com/url?q=https://evil.example"), false);
    assert.strictEqual(sites.isAllowedSiteUrl("aimode", "https://evil.example/search?mtid=123"), false);
  });

  await test("P5.3: Antigravity bulk sidebar row scanning with duplicate titles", async () => {
    assert.strictEqual(bulk.SITE_BULK.antigravity.supported, true);
    const mkRow = (id, title) => ({
      innerText: `${title}\nToday`,
      textContent: `${title}\nToday`,
      isConnected: true,
      parentElement: null,
      ownerDocument: { defaultView: { getComputedStyle: () => ({ overflowY: "visible" }) } },
      getAttribute: k => (k === "data-conversation-id" ? id : null),
      querySelectorAll: () => [],
      closest: () => null
    });
    const rows = [
      mkRow("11111111-1111-4111-8111-111111111111", "Refactor the parser"),
      mkRow("", "Quick question"),
      mkRow("", "Quick question")
    ];
    const fakeDoc = { querySelectorAll: () => rows };
    const listed = await sites.antigravityRows(fakeDoc, { pause: 0 });
    assert.strictEqual(listed.length, 3);
    assert.strictEqual(listed[0].id, "11111111-1111-4111-8111-111111111111");
    assert.strictEqual(listed[1].title, "Quick question");
    assert.strictEqual(listed[2].title, "Quick question");
    assert.notStrictEqual(listed[1].id, listed[2].id, "duplicate titles get distinct positional keys");
    assert.match(listed[1].id, /-0$/);
    assert.match(listed[2].id, /-1$/);
    const wanted = await sites.antigravityRows(fakeDoc, { pause: 0, wanted: "11111111-1111-4111-8111-111111111111" });
    assert.strictEqual(wanted, rows[0]);
  });

  await test("P5.4: Claude files_v2/files attachment scan & honest unavailable/download outcomes", async () => {
    const raw = {
      chat_messages: [{
        uuid: "m1",
        files_v2: [
          { file_uuid: "f-doc", file_name: "report.pdf", document_asset: { url: "https://claude.ai/api/orgs/o1/files/f-doc/content" } },
          { file_uuid: "f-up", file_name: "upload-only.pdf", file_kind: "document" }
        ],
        files: [
          { file_uuid: "f-img", file_name: "chart.png", thumbnail_url: "https://cdn.example/chart.png" }
        ],
        attachments: [{ file_name: "notes.txt", extracted_content: "hello" }]
      }]
    };
    const found = attachments.scanProviderAttachments({ raw, source: { url: "https://claude.ai/chat/123" } }, "claude");
    assert.strictEqual(found.length, 4);
    assert.strictEqual(found[0].kind, "same_origin_url");
    assert.strictEqual(found[0].downloadable, true);
    assert.strictEqual(found[1].kind, "metadata_only");
    assert.strictEqual(found[1].downloadable, false);
    assert.strictEqual(found[2].kind, "external_https");
    assert.strictEqual(found[2].isImage, true);
    assert.strictEqual(found[3].kind, "inline_text");

    const unavailable = await attachments.downloadProviderAttachment(found[1], { client: core.createClient({ origin: "https://claude.ai" }), t });
    assert.strictEqual(unavailable.status, "unavailable");

    const seen = [];
    const client = core.createClient({
      origin: "https://claude.ai",
      fetchImpl: async (url, init) => {
        seen.push({ url: String(url), credentials: init.credentials });
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } });
      }
    });
    const downloaded = await attachments.downloadProviderAttachment(found[2], { client, t });
    assert.strictEqual(downloaded.status, "downloaded");
    assert.strictEqual(seen[0].credentials, "omit", "cross-origin asset never receives cookies");
  });

  await test("P5.5: Grok generatedImageUrls & fileAttachmentsMetadata handle 403 honestly without leaking creds", async () => {
    const raw = {
      responses: [{
        responseId: "r1",
        generatedImageUrls: ["/users/u1/img1.png"],
        fileAttachmentsMetadata: [{ fileUri: "file_meta_1", fileName: "spec.pdf", fileMimeType: "application/pdf" }]
      }]
    };
    const found = attachments.scanProviderAttachments({ raw, source: { url: "https://grok.com/c/abc" } }, "grok");
    assert.strictEqual(found.length, 2);
    assert.strictEqual(found[0].url, "https://assets.grok.com/users/u1/img1.png");
    assert.strictEqual(found[0].isImage, true);
    assert.strictEqual(found[1].downloadable, false);

    const client = core.createClient({
      origin: "https://grok.com",
      fetchImpl: async () => new Response("Forbidden", { status: 403 }),
      sleep: async () => {}
    });
    const blocked = await attachments.downloadProviderAttachment(found[0], { client, t });
    assert.strictEqual(blocked.status, "failed");
    assert.match(blocked.error, /403.*session required/i);

    const xFound = attachments.scanProviderAttachments({
      raw: { items: [{ chat_item_id: "x1", file_attachments: [{ file_name: "clip.txt" }] }] },
      source: { url: "https://x.com/i/grok?conversation=1" }
    }, "xgrok");
    assert.strictEqual(xFound.length, 1);
    assert.strictEqual(xFound[0].status, undefined);
    assert.strictEqual(xFound[0].downloadable, false);
  });

  await test("P5.6: DeepSeek, Qwen, Mistral & Perplexity attachment discovery + core export integration", async () => {
    const cases = [
      ["deepseek", { chat_messages: [{ message_id: 1, files: [{ file_name: "a.csv" }] }] }],
      ["qwen", { chat: { history: { messages: { q1: { files: [{ name: "b.pdf" }] } } } } }],
      ["mistral", { messages: { items: [{ id: "m1", files: [{ fileName: "c.md" }] }] } }],
      ["perplexity", { entries: [{ uuid: "p1", attachments: [{ name: "d.png", url: "https://cdn.example/d.png" }] }] }]
    ];
    for (const [key, raw] of cases) {
      const items = attachments.scanProviderAttachments({ raw, source: { url: "https://example.com/" } }, key);
      assert.strictEqual(items.length, 1, key);
      assert.strictEqual(items[0].provider, key);
    }
    // End-to-end core.exportConversation integration on Claude mock
    const fakeConv = providers.toConversation(providers.byKey.claude, {
      id: "c1", title: "Test", url: "https://claude.ai/chat/c1",
      turns: [{ id: "u1", role: "user", text: "hi" }],
      raw: { chat_messages: [{ uuid: "u1", files_v2: [{ file_uuid: "f1", file_name: "only-meta.pdf" }] }] }
    });
    const out = await core.exportConversation({
      id: "c1",
      ctx: { client: core.createClient({ origin: "https://claude.ai" }), t, provider: providers.byKey.claude, lang: "en", status() {} },
      opts: { formats: ["md"], attachments: true, textMode: "1", steps: false },
      conversation: fakeConv
    });
    assert.strictEqual(out.report.attachments.length, 1);
    assert.strictEqual(out.report.attachments[0].status, "unavailable");
    assert.strictEqual(out.needsReport, true, "unavailable attachment triggers download-report.json");
  });

  await test("P5.7-P5.12: Candidate platforms documented honestly with zero extra host permissions & offline parsers", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    for (const key of ["copilot", "aistudio", "poe", "huggingchat", "openrouter", "kimi"]) {
      const c = bulk.CANDIDATES[key];
      assert.ok(c, key);
      assert.strictEqual(c.liveSupport, false, `${key} does not fake live support`);
      assert.ok(c.sources.length >= 2 && c.sources.every(u => u.startsWith("https://")), `${key} cites sources`);
      assert.strictEqual(bulk.hasHostPermission(c.origins, manifest.host_permissions), false, `${key} has no extra manifest permission`);
    }
    assert.strictEqual(bulk.matchCandidateUrl("https://copilot.microsoft.com/chats/1")?.key, "copilot");
    assert.strictEqual(bulk.matchCandidateUrl("https://aistudio.google.com/prompts/1")?.key, "aistudio");
    assert.strictEqual(bulk.matchCandidateUrl("https://poe.com/chat/1")?.key, "poe");
    assert.strictEqual(bulk.matchCandidateUrl("https://huggingface.co/chat/conversation/1")?.key, "huggingchat");
    assert.strictEqual(bulk.matchCandidateUrl("https://huggingface.co/models")?.key, undefined);
    assert.strictEqual(bulk.matchCandidateUrl("https://openrouter.ai/chat")?.key, "openrouter");
    assert.strictEqual(bulk.matchCandidateUrl("https://kimi.moonshot.cn/chat/1")?.key, "kimi");

    // P5.8 offline AI Studio Drive JSON converter
    const aiConv = bulk.parseAiStudioJson({
      title: "Prompt A",
      runSettings: { model: "gemini-2.5-pro" },
      chunkedPrompt: {
        chunks: [
          { role: "user", text: "Hello AI Studio" },
          { role: "model", isThought: true, text: "hidden thinking" },
          { role: "model", text: "Hi there!" }
        ]
      }
    });
    assert.strictEqual(Object.keys(aiConv.mapping).length, 2);
    assert.strictEqual(aiConv.source.tag, "aistudio");

    // P5.11 offline OpenRouter JSON converter
    const orConv = bulk.parseOpenRouterExport({
      id: "or-1",
      title: "OR Chat",
      messages: [
        { role: "user", content: "Ping" },
        { role: "assistant", content: "Pong", model: "openai/gpt-5" }
      ]
    });
    assert.strictEqual(Object.keys(orConv.mapping).length, 2);
    assert.strictEqual(orConv.source.tag, "openrouter");
    assert.throws(() => bulk.parseAiStudioJson({}), /Invalid AI Studio JSON/);
    assert.throws(() => bulk.parseOpenRouterExport({}), /Invalid OpenRouter JSON/);
  });

  await test("P5.13: Minimal permissions, unsupported options disabled & module wiring", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    assert.deepStrictEqual([...manifest.permissions].sort(), ["alarms", "contextMenus", "scripting", "sidePanel", "storage"]);
    assert.strictEqual(manifest.host_permissions.length, 12, "no speculative host permissions added");
    const html = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
    assert.ok(html.includes('src="src/attachments.js"') && html.includes('src="src/bulk.js"'));
    assert.ok(html.includes('id="local-json"') && html.includes('id="import-json"'), "local JSON import UI exists");
    assert.ok(html.includes('src="src/zip.js"') && html.includes('src/core.js"'), "sidepanel loads core & zip for offline import");
    const sp = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    assert.ok(sp.includes('"src/attachments.js"') && sp.includes("runSiteBulkExport") && sp.includes("createTabExportWaiter"));
    assert.ok(sp.includes("noGallery = site || Boolean(provider)"));
    assert.ok(sp.includes("exportLocalJson"), "local import uses exportLocalJson");
    const bg = fs.readFileSync(path.join(root, "src/background.js"), "utf8");
    assert.ok(bg.includes('"src/attachments.js"'));
    const mgr = fs.readFileSync(path.join(root, "src/manager.js"), "utf8");
    assert.ok(mgr.includes("isDomSite"), "schedule explicitly blocks DOM-captured sites");
  });

  await test("P5-r1.1: Bulk DOM runner waits for completion per chat, isolates tabId, counts errors & cancels cleanly", async () => {
    const events = [];
    const items = [
      { id: "c1", title: "First" },
      { id: "c2", title: "Second" },
      { id: "c3", title: "Third" }
    ];
    // 1) Sequential wait + delayed exports + 1 failure
    const res = await bulk.runSiteBulkExport({
      tabId: 42,
      frameId: 0,
      kind: "gemini",
      items,
      options: { formats: ["md"] },
      signal: new AbortController().signal,
      chatFromTab: async (tid, fid, item) => {
        events.push(`open:${tid}:${item.id}`);
        return { conversation_id: item.id, title: item.title, mapping: {} };
      },
      startExport: async (tid, opts) => {
        events.push(`start:${tid}:${opts.transcript.conversation_id}`);
        return { started: true };
      },
      waitExport: async (tid) => {
        await new Promise(r => setTimeout(r, 15));
        const id = events.at(-1).split(":")[2];
        events.push(`done:${tid}:${id}`);
        return id === "c2" ? { state: "error", message: "boom", failed: ["c2"] } : { state: "done", failed: [] };
      }
    });
    assert.strictEqual(res.state, "done");
    assert.strictEqual(res.doneCount, 2);
    assert.strictEqual(res.failCount, 1);
    assert.deepStrictEqual(events, [
      "open:42:c1", "start:42:c1", "done:42:c1",
      "open:42:c2", "start:42:c2", "done:42:c2",
      "open:42:c3", "start:42:c3", "done:42:c3"
    ], "strictly waits for each export to finish before opening the next chat");

    // 2) waitForTabExport ignores other tabs and sends cancel on abort
    let listener = null;
    const cancelled = [];
    const ac = new AbortController();
    const waitPromise = bulk.waitForTabExport({
      tabId: 7,
      signal: ac.signal,
      addListener: fn => { listener = fn; },
      removeListener: () => { listener = null; },
      sendCancel: tid => cancelled.push(tid),
      timeoutMs: 5000
    });
    listener({ type: "csi-progress", state: "done", failed: [] }, { tab: { id: 999 } }); // other tab — must be ignored
    assert.ok(listener !== null, "other tab completion did not settle target tab");
    ac.abort();
    await assert.rejects(waitPromise);
    assert.deepStrictEqual(cancelled, [7], "abort sends cancel to fixed tabId");
  });

  await test("P5-r1.2: sites.chatFromTab rejects disallowed cross-origin URLs & sites.js guards list/capture", async () => {
    const origChrome = globalThis.chrome;
    let updated = false;
    globalThis.chrome = { tabs: { update: async () => { updated = true; }, onUpdated: { addListener() {}, removeListener() {} } } };
    try {
      await assert.rejects(
        sites.chatFromTab(1, 0, { id: "bad", title: "Bad", url: "https://evil.example/search?mtid=1" }, t, "aimode"),
        /Open|wrong|site/i
      );
      assert.strictEqual(updated, false, "cross-origin URL never navigated");
    } finally {
      globalThis.chrome = origChrome;
    }
    const sitesSrc = fs.readFileSync(path.join(root, "src/sites.js"), "utf8");
    assert.ok(sitesSrc.includes("async function list()") && sitesSrc.includes("async function capture("));
  });

  await test("P5-r1.3: Real provider.load + core.exportConversation strictly filters attachments by onlyIds", async () => {
    const origDoc = globalThis.document;
    const orgId = "11111111-1111-4111-8111-111111111111";
    const chatId = "22222222-2222-4222-8222-222222222222";
    const payload = {
      uuid: chatId,
      name: "Filter Test",
      chat_messages: [
        {
          uuid: "msg-1", index: 0, sender: "human", text: "First",
          files_v2: [{ file_uuid: "f-1", file_name: "keep.txt" }]
        },
        {
          uuid: "msg-2", index: 1, sender: "human", text: "Second",
          files_v2: [{ file_uuid: "f-2", file_name: "drop.txt" }]
        }
      ]
    };
    const ctx = {
      client: core.createClient({
        origin: "https://claude.ai",
        fetchImpl: async () => new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } })
      }),
      t,
      provider: providers.byKey.claude,
      env: { cookie: `lastActiveOrg=${orgId}` },
      lang: "en",
      status() {}
    };
    const loaded = await providers.byKey.claude.load(ctx, chatId);
    const out = await core.exportConversation({
      id: chatId,
      ctx,
      opts: { formats: ["md"], attachments: true, textMode: "1", steps: false, messageIds: ["msg-1"] },
      conversation: loaded
    });
    assert.deepStrictEqual(out.report.attachments.map(a => a.name), ["keep.txt"], "unselected message attachment excluded");
    globalThis.document = origDoc;
  });

  await test("P5-r1.4: Local JSON import (AI Studio & OpenRouter) exports via core & MV3 injection boundary verified", async () => {
    const aiConv = bulk.parseLocalImport({
      title: "Local Studio",
      runSettings: { model: "gemini-2.5-pro" },
      chunkedPrompt: { chunks: [{ role: "user", text: "Hi" }, { role: "model", text: "Hello from Studio" }] }
    }, "fallback");
    const aiOut = await core.exportConversation({
      id: aiConv.conversation_id,
      ctx: { client: null, t, lang: "en", status() {} },
      opts: { formats: ["md", "json"], attachments: false, textMode: "1", steps: false },
      conversation: aiConv
    });
    assert.ok(aiOut.text.md.includes("Hello from Studio"));
    assert.strictEqual(aiOut.entries.length, 2);

    const orConv = bulk.parseLocalImport({
      title: "Local OR",
      messages: [{ role: "user", content: "Ping" }, { role: "assistant", content: "Pong", model: "test/m1" }]
    }, "fallback");
    const orOut = await core.exportConversation({
      id: orConv.conversation_id,
      ctx: { client: null, t, lang: "en", status() {} },
      opts: { formats: ["md"], attachments: false, textMode: "1", steps: false },
      conversation: orConv
    });
    assert.ok(orOut.text.md.includes("Pong"));
    assert.throws(() => bulk.parseLocalImport({ foo: "bar" }), /Unsupported JSON format/);

    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    for (const url of [
      "https://copilot.microsoft.com/chats/1",
      "https://aistudio.google.com/prompts/1",
      "https://poe.com/chat/1",
      "https://huggingface.co/chat/1",
      "https://openrouter.ai/chat",
      "https://kimi.moonshot.cn/chat/1"
    ]) {
      const check = bulk.canInjectActiveTab(url, manifest);
      assert.strictEqual(check.allowed, false, url);
      assert.strictEqual(check.reason, "optional_permission_required", url);
      assert.ok(check.optionalOrigin, `${url} has narrow optionalOrigin`);
    }
    assert.strictEqual(bulk.canInjectActiveTab("https://claude.ai/chat/1", manifest).allowed, true);
  });

  await test("P5-r2.1: Pre-registered waiter catches synchronous completion, filters same-tab jobId & cleans up on failure", async () => {
    let listeners = [];
    const addListener = fn => listeners.push(fn);
    const removeListener = fn => { listeners = listeners.filter(x => x !== fn); };
    const cancelled = [];

    // 1) Synchronous completion emitted BEFORE startExport resolves + unrelated same-tab event ignored
    const syncRes = await bulk.runSiteBulkExport({
      tabId: 10,
      frameId: 0,
      kind: "gemini",
      items: [{ id: "sync1", title: "Sync Chat" }],
      options: { formats: ["md"] },
      signal: new AbortController().signal,
      chatFromTab: async () => ({ conversation_id: "sync1", title: "Sync Chat", mapping: {} }),
      prepareWait: (tabId, signal, jobId) => bulk.createTabExportWaiter({
        tabId, jobId, signal, addListener, removeListener, sendCancel: tid => cancelled.push(tid), timeoutMs: 2000
      }),
      startExport: async (tabId, opts) => {
        // Emit unrelated event on the SAME tab first — must be ignored
        for (const fn of [...listeners]) fn({ type: "csi-progress", state: "error", jobId: "other-job", message: "unrelated" }, { tab: { id: tabId } });
        // Now emit matching synchronous completion BEFORE returning
        for (const fn of [...listeners]) fn({ type: "csi-progress", state: "done", jobId: opts.jobId, failed: [] }, { tab: { id: tabId } });
        return { started: true };
      }
    });
    assert.strictEqual(syncRes.state, "done");
    assert.strictEqual(syncRes.doneCount, 1);
    assert.strictEqual(syncRes.failCount, 0);
    assert.strictEqual(listeners.length, 0, "listener cleaned up after synchronous completion");

    // 2) startExport failure cleans up waiter listener cleanly
    const failRes = await bulk.runSiteBulkExport({
      tabId: 10,
      frameId: 0,
      kind: "gemini",
      items: [{ id: "fail1", title: "Fail Chat" }],
      options: { formats: ["md"] },
      signal: new AbortController().signal,
      chatFromTab: async () => ({ conversation_id: "fail1", title: "Fail Chat", mapping: {} }),
      prepareWait: (tabId, signal, jobId) => bulk.createTabExportWaiter({
        tabId, jobId, signal, addListener, removeListener, sendCancel: tid => cancelled.push(tid), timeoutMs: 2000
      }),
      startExport: async () => ({ started: false, error: "busy" })
    });
    assert.strictEqual(failRes.state, "error");
    assert.strictEqual(failRes.failCount, 1);
    assert.strictEqual(listeners.length, 0, "listener cleaned up after startExport failure");
  });

  await test("P5-r2.2: Local JSON import enforces encryption, rejects folder/PDF, masks fileName, zips single code & rejects empty", async () => {
    const sample = JSON.stringify({
      title: "Secret alice@example.com",
      messages: [
        { role: "user", content: "Show code" },
        { role: "assistant", content: "```js\nconsole.log(1);\n```", model: "test/m1" }
      ]
    });
    const password = "strong-test-password-123";

    // Reject folder & PDF loudly
    await assert.rejects(() => bulk.exportLocalJson({
      fileText: sample, fileName: "chat.json", options: { saveMode: "folder", formats: ["md"] }, core, zip, formats, t
    }), /Folder save mode/i);
    await assert.rejects(() => bulk.exportLocalJson({
      fileText: sample, fileName: "chat.json", options: { saveMode: "zip", formats: ["md", "pdf"] }, core, zip, formats, t
    }), /PDF/i);

    // Reject short password when encrypted
    await assert.rejects(() => bulk.exportLocalJson({
      fileText: sample, fileName: "chat.json", options: { saveMode: "zip", formats: ["md"], encrypted: true }, password: "short", core, zip, formats, t
    }), /12 characters/i);

    // Encrypted export produces neutral .csi and decrypts cleanly
    const enc = await bulk.exportLocalJson({
      fileText: sample, fileName: "chat.json",
      options: { saveMode: "zip", formats: ["md"], encrypted: true, fileName: "Secret-alice@example.com" },
      password, core, zip, formats, t
    });
    assert.match(enc.filename, /^archive-[0-9a-f]{8}\.csi$/);
    assert.ok(!enc.filename.includes("Secret") && !enc.filename.includes("alice"));
    const decZip = await formats.crypt(new Uint8Array(await enc.blob.arrayBuffer()), password, true);
    assert.ok(decZip.size > 0);

    // Masking hides email in unencrypted filename
    const masked = await bulk.exportLocalJson({
      fileText: sample, fileName: "chat.json",
      options: { saveMode: "zip", formats: ["md"], mask: true, fileName: "note-alice@example.com" },
      core, zip, formats, t
    });
    assert.ok(!masked.filename.includes("alice@example.com"), "email masked in output filename");

    // Single code format is zipped, NEVER named .code
    const codeOut = await bulk.exportLocalJson({
      fileText: sample, fileName: "chat.json",
      options: { saveMode: "zip", formats: ["code"] },
      core, zip, formats, t
    });
    assert.ok(codeOut.filename.endsWith(".zip") && !codeOut.filename.endsWith(".code"));

    // Empty output rejected loudly
    await assert.rejects(() => bulk.exportLocalJson({
      fileText: sample, fileName: "chat.json",
      options: { saveMode: "zip", formats: ["md"] },
      core: { exportConversation: async () => ({ entries: [], title: "Empty" }), fileName: () => "x" },
      zip, formats, t
    }), /no output files/i);

    // Verify sidepanel.js delegates #import-json to exportLocalJson
    const sp = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    assert.ok(sp.includes("exportLocalJson") && sp.includes("prepareWait"), "sidepanel wires exportLocalJson and prepareWait");
  });

  await test("P5-r2.3: Narrow optional_host_permissions request & conservative visible DOM reader", async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    assert.deepStrictEqual([...manifest.permissions].sort(), ["alarms", "contextMenus", "scripting", "sidePanel", "storage"]);
    assert.strictEqual(manifest.host_permissions.length, 12);
    assert.ok(Array.isArray(manifest.optional_host_permissions) && manifest.optional_host_permissions.includes("https://huggingface.co/chat/*"));

    const requested = [];
    const req = await bulk.requestCandidatePermission("https://huggingface.co/chat/conv/1", {
      request: async arg => { requested.push(arg); return true; }
    });
    assert.strictEqual(req.granted, true);
    assert.deepStrictEqual(requested, [{ origins: ["https://huggingface.co/chat/*"] }]);
    const nonCand = await bulk.requestCandidatePermission("https://example.com/", { request: async () => true });
    assert.strictEqual(nonCand.granted, false);

    // Conservative DOM reader extracts visible turns & returns null when empty
    const fakeDoc = {
      title: "Copilot Demo",
      querySelectorAll: () => [
        { matches: s => s.includes("user-message"), innerText: "Hello Copilot", textContent: "Hello Copilot" },
        { matches: s => s.includes("ai-message"), innerText: "Hello User", textContent: "Hello User" }
      ]
    };
    const conv = bulk.readVisibleCandidateDom(fakeDoc, "https://copilot.microsoft.com/chats/1");
    assert.ok(conv && Object.keys(conv.mapping).length === 2 && conv.source.tag === "copilot");
    assert.strictEqual(bulk.readVisibleCandidateDom({ querySelectorAll: () => [] }, "https://copilot.microsoft.com/chats/1"), null);
  });

  await test("P5-post: End-to-end candidate permission, wrong origin/path, real bytes, masking, encryption & unique IDs", async () => {
    const html = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
    for (const k of ["copilot", "aistudio", "poe", "huggingchat", "openrouter", "kimi"]) {
      assert.ok(html.includes(`<option value="${k}">`), `UI option for ${k}`);
    }
    assert.ok(html.includes('id="candidate-site"') && html.includes('id="candidate-export"'));
    const sp = fs.readFileSync(path.join(root, "sidepanel.js"), "utf8");
    assert.ok(sp.includes("exportCandidateConversation") && sp.includes("chrome.permissions") && sp.includes("chrome.scripting"));
    const exp = fs.readFileSync(path.join(root, "src/exporter.js"), "utf8");
    assert.ok(exp.includes("candidateHosts") && exp.includes("copilot.microsoft.com"));

    // Mock executeScript that actually executes the passed func inside a simulated tab context
    const makeScripting = (href, nodes) => {
      const calls = [];
      return {
        calls,
        executeScript: async ({ target, files, func, args }) => {
          calls.push({ target, files, hasFunc: Boolean(func) });
          if (files) return [{ result: true }];
          const prevLoc = globalThis.location;
          const prevDoc = globalThis.document;
          const prevBulk = globalThis.__csi?.bulk;
          globalThis.location = { href };
          globalThis.document = { title: "Demo Chat", querySelectorAll: () => nodes };
          globalThis.__csi = { ...(globalThis.__csi || {}), bulk };
          try {
            return [{ result: func(...(args || [])) }];
          } finally {
            globalThis.location = prevLoc;
            globalThis.document = prevDoc;
            if (prevBulk) globalThis.__csi.bulk = prevBulk;
          }
        }
      };
    };

    const nodes = [
      { matches: s => s.includes("data-message-role=\"user\""), innerText: "Hello HC", textContent: "Hello HC" },
      { matches: s => s.includes("data-message-role=\"assistant\""), innerText: "Hi alice@example.com!", textContent: "Hi alice@example.com!" }
    ];

    // 1) Unsupported options rejected BEFORE permission request or injection
    let permCalls = 0;
    const sc0 = makeScripting("https://huggingface.co/chat/c1", nodes);
    await assert.rejects(() => bulk.exportCandidateConversation({
      key: "huggingchat", tabId: 5, options: { saveMode: "folder", formats: ["md"] },
      permissionsApi: { request: async () => { permCalls++; return true; } },
      scriptingApi: sc0, core, zip, formats, t
    }), /Folder/i);
    assert.strictEqual(permCalls, 0);
    assert.strictEqual(sc0.calls.length, 0);

    // 2) Denied permission never injects
    const requested = [];
    const scDenied = makeScripting("https://huggingface.co/chat/c1", nodes);
    await assert.rejects(() => bulk.exportCandidateConversation({
      key: "huggingchat", tabId: 5, options: { saveMode: "zip", formats: ["md"] },
      permissionsApi: { request: async arg => { requested.push(arg); return false; } },
      scriptingApi: scDenied, core, zip, formats, t
    }), /Permission denied/i);
    assert.deepStrictEqual(requested, [{ origins: ["https://huggingface.co/chat/*"] }]);
    assert.strictEqual(scDenied.calls.length, 0);

    // 3) Wrong path (huggingface.co/models) and wrong origin (evil.example) rejected during injection
    await assert.rejects(() => bulk.exportCandidateConversation({
      key: "huggingchat", tabId: 5, options: { saveMode: "zip", formats: ["md"] },
      permissionsApi: { request: async () => true },
      scriptingApi: makeScripting("https://huggingface.co/models", nodes),
      core, zip, formats, t
    }), /does not match/i);
    await assert.rejects(() => bulk.exportCandidateConversation({
      key: "huggingchat", tabId: 5, options: { saveMode: "zip", formats: ["md"] },
      permissionsApi: { request: async () => true },
      scriptingApi: makeScripting("https://evil.example/chat/1", nodes),
      core, zip, formats, t
    }), /does not match/i);

    // 4) Granted permission + valid page exports real bytes (plain + masked + encrypted)
    const plain = await bulk.exportCandidateConversation({
      key: "huggingchat", tabId: 5,
      options: { saveMode: "zip", formats: ["md"], mask: true, fileName: "hc-alice@example.com" },
      permissionsApi: { request: async () => true },
      scriptingApi: makeScripting("https://huggingface.co/chat/c1", nodes),
      core, zip, formats, t
    });
    const plainText = await plain.blob.text();
    assert.ok(plainText.includes("Hello HC") && !plainText.includes("alice@example.com"));
    assert.ok(!plain.filename.includes("alice@example.com"));

    const pw = "strong-test-password-9876";
    const enc = await bulk.exportCandidateConversation({
      key: "huggingchat", tabId: 5,
      options: { saveMode: "zip", formats: ["md"], encrypted: true, fileName: "SecretName" },
      password: pw,
      permissionsApi: { request: async () => true },
      scriptingApi: makeScripting("https://huggingface.co/chat/c1", nodes),
      core, zip, formats, t
    });
    assert.match(enc.filename, /^archive-[0-9a-f]{8}\.csi$/);
    const decrypted = await formats.crypt(new Uint8Array(await enc.blob.arrayBuffer()), pw, true);
    assert.ok(decrypted.size > 0);

    // 5) Two different chats on the same candidate site have distinct conversation_id values
    const copilotNodes = [
      { matches: s => s.includes("user-message"), innerText: "Question A", textContent: "Question A" },
      { matches: s => s.includes("ai-message"), innerText: "Answer A", textContent: "Answer A" }
    ];
    const c1 = bulk.readVisibleCandidateDom({ title: "Chat 1", querySelectorAll: () => copilotNodes }, "https://copilot.microsoft.com/chats/1");
    const c2 = bulk.readVisibleCandidateDom({ title: "Chat 2", querySelectorAll: () => copilotNodes }, "https://copilot.microsoft.com/chats/2");
    assert.notStrictEqual(c1.conversation_id, c2.conversation_id, "same-site chats must not share a static -dom ID");
  });

  console.log(process.exitCode ? "\nFAILED" : `\n${passed} tests passed`);
})();
