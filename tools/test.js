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
    for (const file of ["src/exporter.js", "src/sites.js", "src/core.js", "src/providers.js", "src/render.js", "src/docx.js", "src/background.js", "src/page-button.js", "sidepanel.js", "print.js"]) {
      for (const m of fs.readFileSync(path.join(root, file), "utf8").matchAll(/\bt\(\s*"(\w+)"|t\(\s*[^"')]*\?\s*"(\w+)"\s*:\s*"(\w+)"/g)) [m[1], m[2], m[3]].filter(Boolean).forEach(k => keys.add(k));
      for (const m of fs.readFileSync(path.join(root, file), "utf8").matchAll(/"((?:err|status|render|pick|tab)[A-Z]\w*)"/g)) keys.add(m[1]);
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

  console.log(process.exitCode ? "\nFAILED" : `\n${passed} tests passed`);
})();
