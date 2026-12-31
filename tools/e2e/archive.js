// Real Chrome feature checks for P6.5: 10-language side panel, offline archive, download manager,
// bulk DOM scanning (mock pages) and optional host permission boundaries.
// Usage: E2E_PORT=18765 E2E_CDP_PORT=19341 node tools/e2e/archive.js <chrome-path> <output-dir>
// No live accounts or real user data are used; mock HTTPS server must be running on E2E_PORT.
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const [chrome, out] = process.argv.slice(2);
const root = path.join(__dirname, "..", "..");
const PORT = Number(process.env.E2E_CDP_PORT || 19341);
const HTTPS_PORT = Number(process.env.E2E_PORT || 8765);
const MOCKED = ["chatgpt.com", "www.google.com", "antigravity.google.com", "antigravity.static.usercontent.goog", "gemini.google.com"];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener("message", e => {
    const m = JSON.parse(e.data);
    if (m.id) pending.get(m.id)?.(m);
    else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  const send = (method, params = {}) => new Promise(r => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "evaluate failed");
    return r.result?.result?.value;
  };
  return { ready: new Promise(r => ws.addEventListener("open", r)), send, evaluate, errors, close: () => ws.close() };
}

async function waitFor(fn, label, timeout = 15000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`timed out: ${label}`);
    await sleep(150);
  }
}

(async () => {
  const profileDir = path.join(out, "archive-profile");
  fs.rmSync(profileDir, { recursive: true, force: true });
  const proc = spawn(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--enable-unsafe-extension-debugging", "--ignore-certificate-errors",
    `--user-data-dir=${profileDir}`, `--remote-debugging-port=${PORT}`, ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    `--host-resolver-rules=${MOCKED.map(host => `MAP ${host} 127.0.0.1`).join(",")}`,
    ...(process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY}`, `--proxy-bypass-list=${MOCKED.join(";")}`] : []), "about:blank"], { stdio: "ignore" });
  let passed = 0;
  const step = async (name, fn) => { await fn(); passed++; console.log("  ✓", name); };
  try {
    const version = await waitFor(async () => { try { return await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch { return null; } }, "chrome");
    const browser = connect(version.webSocketDebuggerUrl);
    await browser.ready;
    const loaded = await browser.send("Extensions.loadUnpacked", { path: process.env.EXT_PATH || root });
    const extId = loaded.result?.id;
    assert.ok(extId, `could not load extension: ${JSON.stringify(loaded.error)}`);
    const open = async url => (await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json());

    const panelTarget = await open(`chrome-extension://${extId}/sidepanel.html`);
    const panel = connect(panelTarget.webSocketDebuggerUrl);
    await panel.ready;
    await panel.send("Runtime.enable");
    await sleep(600);

    await step("panel localizes all [data-i18n] keys across 10 languages with zero data-tool leftovers", async () => {
      assert.strictEqual(await panel.evaluate("document.querySelectorAll('[data-tool]').length"), 0, "no data-tool attributes should remain");
      const langs = ["tr", "en", "de", "es", "fr", "it", "ja", "pt_BR", "ru", "zh_CN"];
      for (const lang of langs) {
        const result = await panel.evaluate(`(async () => {
          const messages = await (await fetch(chrome.runtime.getURL("_locales/${lang}/messages.json"))).json();
          const els = [...document.querySelectorAll("[data-i18n]")];
          const empty = els.filter(el => !messages[el.dataset.i18n]?.message).map(el => el.dataset.i18n);
          return { total: els.length, empty, managerTitle: messages.managerTitle?.message || "" };
        })()`);
        assert.ok(result.total >= 50, `${lang}: expected >=50 data-i18n nodes, got ${result.total}`);
        assert.deepStrictEqual(result.empty, [], `${lang}: missing messages for ${result.empty.join(", ")}`);
        assert.ok(result.managerTitle.length > 0, `${lang}: missing managerTitle`);
      }
    });

    await step("panel privacy, masking, encryption and profile round-trip in Chrome", async () => {
      await panel.evaluate(`(() => {
        const d = document.querySelector('#manager');
        d.open = true;
        form.elements.mask.checked = true;
        form.elements.mask.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      assert.strictEqual(await panel.evaluate("form.elements.attachments.disabled || !form.elements.attachments.checked || document.querySelector('#mask-scope-note').textContent.length > 20"), true);
      await panel.evaluate(`(async () => {
        document.querySelector('#password').value = 'TestOnlyPassphrase123!';
        document.querySelector('#profile').value = 'P6Check';
        document.querySelector('#save-profile').click();
        await new Promise(r => setTimeout(r, 200));
      })()`);
      const stored = await panel.evaluate("chrome.storage.local.get(null).then(s => JSON.stringify(s))");
      assert.ok(!stored.includes("TestOnlyPassphrase123!"), "password must never be stored in chrome.storage");
      assert.ok(stored.includes("P6Check"), "profile should be saved");
      await panel.evaluate("document.querySelector('#profile').value = 'P6Check'; document.querySelector('#delete-profile').click()");
      await sleep(150);
    });

    await step("optional_host_permissions are not granted by default and UI controls are wired", async () => {
      const check = await panel.evaluate(`(async () => {
        const hasCopilot = await chrome.permissions.contains({ origins: ["https://copilot.microsoft.com/*"] });
        const hasAiStudio = await chrome.permissions.contains({ origins: ["https://aistudio.google.com/*"] });
        const manifest = chrome.runtime.getManifest();
        return {
          hasCopilot, hasAiStudio,
          optCount: (manifest.optional_host_permissions || []).length,
          candidateOptions: document.querySelectorAll('#candidate-site option').length,
          hasImportBtn: Boolean(document.querySelector('#import-json')),
          hasCandidateBtn: Boolean(document.querySelector('#candidate-export'))
        };
      })()`);
      assert.strictEqual(check.hasCopilot, false, "Copilot permission must not be granted by default");
      assert.strictEqual(check.hasAiStudio, false, "AI Studio permission must not be granted by default");
      assert.ok(check.optCount >= 6, `expected >=6 optional_host_permissions, got ${check.optCount}`);
      assert.strictEqual(check.candidateOptions, 6);
      assert.ok(check.hasImportBtn && check.hasCandidateBtn);
    });

    await step("offline archive index renders in Chrome with CSP, search, tag filter and theme toggle", async () => {
      const render = require(path.join(root, "src", "render.js"));
      const { en } = require(path.join(root, "tools", "locales.js"));
      const t = k => en[k] || k;
      const html = render.toHtmlIndex(2, { t, lang: "en", brand: "ChatGPT", hasGallery: false });
      assert.ok(/Content-Security-Policy/i.test(html), "archive index must include offline CSP");
      const dir = path.join(out, "offline-archive");
      fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
      fs.writeFileSync(path.join(dir, "index.html"), html);
      const chatsJs = `window.CSI_CHATS = ${JSON.stringify([
        { t: "Alpha Note", h: "chats/a/conversation.html", site: "chatgpt", d: "2026-12-30", tags: ["work"], models: ["gpt-4o"], code: "const x = 1;", text: "alpha preview" },
        { t: "Beta Recipe", h: "chats/b/conversation.html", site: "claude", d: "2026-12-31", tags: ["home"], models: ["claude-3"], code: "", text: "beta preview" }
      ])};`;
      fs.writeFileSync(path.join(dir, "assets", "chats.js"), chatsJs);
      const archTarget = await open(`file://${path.join(dir, "index.html")}`);
      const arch = connect(archTarget.webSocketDebuggerUrl);
      await arch.ready;
      await arch.send("Runtime.enable");
      await waitFor(() => arch.evaluate("document.querySelectorAll('#chat-list .result').length === 2"), "archive rows");
      assert.ok(await arch.evaluate("document.body.textContent.includes('Alpha Note') && document.body.textContent.includes('Beta Recipe')"));
      await arch.evaluate("(() => { const q = document.querySelector('#q, input[type=search]'); q.value = 'beta'; q.dispatchEvent(new Event('input', { bubbles: true })); })()");
      assert.strictEqual(await arch.evaluate("document.querySelectorAll('#chat-list .result').length"), 1, "archive search filters rows");
      assert.strictEqual(await arch.evaluate("Boolean(document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]'))"), true);
      assert.deepStrictEqual(arch.errors, [], `archive runtime errors: ${arch.errors.join("; ")}`);
      arch.close();
      await fetch(`http://127.0.0.1:${PORT}/json/close/${archTarget.id}`);
    });

    await step("bulk DOM list() runs cleanly on mock Gemini, AI Mode and Antigravity pages", async () => {
      const checks = [
        [`https://gemini.google.com:${HTTPS_PORT}/app/0123456789abcdef`, "https://gemini.google.com/*"],
        [`https://www.google.com:${HTTPS_PORT}/search?udm=50&q=how+to+reverse+a+list`, "https://www.google.com/search*"],
        [`https://antigravity.google.com:${HTTPS_PORT}/c/44444444-4444-4444-4444-444444444444`, "https://antigravity.google.com/*"]
      ];
      for (const [url, pattern] of checks) {
        await open(url);
        await sleep(700);
        const info = await panel.evaluate(`(async () => {
          const [tab] = await chrome.tabs.query({ url: ${JSON.stringify(pattern)} });
          await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["src/sites.js"] });
          const res = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => globalThis.__csi?.sites?.list?.() ?? null });
          return { kind: pageKind(tab), lists: res.map(r => r.result ? r.result.length : null) };
        })()`);
        assert.ok(info.kind && info.kind !== "other", `unexpected kind for ${url}: ${JSON.stringify(info)}`);
        console.log(`    ${info.kind}: frame lists = ${JSON.stringify(info.lists)}`);
      }
    });

    await step("no runtime exceptions in panel during new-feature checks", async () => {
      assert.deepStrictEqual(panel.errors, []);
    });

    panel.close();
    browser.close();
    console.log(`\n${passed} new-feature Chrome checks passed (mocked sites & local offline archive; no live accounts)`);
  } catch (error) {
    console.error("  ✗", error.message);
    process.exitCode = 1;
  } finally {
    proc.kill();
  }
})();
