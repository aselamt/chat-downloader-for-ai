// Background: side panel behavior, keyboard shortcut, context menu, the on-page "Download" button and the PDF print tab.
importScripts("sites.js", "providers.js");
const { sites, providers } = globalThis.__csi;
const t = key => chrome.i18n.getMessage(key) || key;
const FILES = ["vendor/katex.min.js", "src/zip.js", "src/markdown.js", "src/render.js", "src/docx.js", "src/providers.js", "src/attachments.js", "src/formats.js", "src/core.js", "src/exporter.js"];
const CHAT_LINK = /^https:\/\/chatgpt\.com\/(?:g\/[^/]+\/)?c\/([a-f0-9-]{36})(?:[/?#]|$)/i;
const DEFAULTS = { formats: ["md", "html"], attachments: true, textMode: "1", steps: false, obsidian: false, gallery: false, toc: false, fileName: "" };
const SITE_PAGES = ["https://www.google.com/search?*udm=50*", "https://antigravity.google.com/*", "https://gemini.google.com/*", "https://x.com/i/grok*",
  ...providers.all.filter(provider => !provider.matches).flatMap(provider => provider.origins.map(origin => `${origin}/*`))];
const prints = new Map(); // id → print HTML (print.html reads it once)

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "csi-export-link", title: t("menuExportLink"), contexts: ["link"], targetUrlPatterns: ["https://chatgpt.com/c/*", "https://chatgpt.com/g/*/c/*"] });
    chrome.contextMenus.create({ id: "csi-export-page", title: t("menuExportPage"), contexts: ["page"], documentUrlPatterns: ["https://chatgpt.com/c/*", "https://chatgpt.com/g/*", "https://chatgpt.com/share/*", ...SITE_PAGES] });
    chrome.contextMenus.create({ id: "csi-open-panel", title: t("menuOpenPanel"), contexts: ["page", "link"], documentUrlPatterns: ["https://chatgpt.com/*", ...SITE_PAGES] });
  });
});

// Exports the open (or linked) chat with the last side panel settings. Folder mode only works from the side panel.
async function quickExport(tab, conversationId = null) {
  if (!tab?.id) return;
  const { settings = {} } = await chrome.storage.local.get("settings");
  const options = { ...DEFAULTS, ...settings, scope: "current", saveMode: "zip", conversationId };
  if (options.encrypted) { await chrome.sidePanel.open({ tabId: tab.id }).catch(() => {}); return; }
  delete options.selection;
  delete options.messageIds;
  if (!options.formats?.length) options.formats = DEFAULTS.formats;
  try {
    if (sites.kindOf(tab.url)) {
      try { options.transcript = await sites.fromTab(tab.id, t); }
      catch (error) {
        // There is no panel to show the reason in, so it is shown on the page.
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: message => alert(message), args: [error.message] });
        return;
      }
    }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: FILES });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: opts => globalThis.chatGPTExporter(opts), args: [options] });
    if (result?.error) await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: message => alert(message), args: [result.error] });
  } catch (error) {
    console.warn("Chat Downloader for AI:", error.message);
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "csi-open-panel" && tab) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  else if (info.menuItemId === "csi-export-link") quickExport(tab, info.linkUrl?.match(CHAT_LINK)?.[1] || null);
  else if (info.menuItemId === "csi-export-page") quickExport(tab);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "open-side-panel" && tab?.windowId !== undefined) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only messages from this extension's own scripts are handled.
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === "csi-quick-export" && sender.tab) {
    quickExport(sender.tab);
  } else if (message?.type === "csi-print" && typeof message.html === "string") {
    const id = crypto.randomUUID();
    prints.set(id, message.html);
    setTimeout(() => prints.delete(id), 10 * 60 * 1000);
    chrome.tabs.create({ url: chrome.runtime.getURL(`print.html#${id}`), index: sender.tab ? sender.tab.index + 1 : undefined })
      .then(() => sendResponse({ ok: true }), error => sendResponse({ ok: false, error: error.message }));
    return true;
  } else if (message?.type === "csi-print-get") {
    const html = prints.get(message.id);
    prints.delete(message.id);
    sendResponse({ html: html ?? null });
  }
});

// A schedule only uses an existing signed-in tab. Never open a site or store a token.
const SCHEDULE_HOSTS = new Set(["chatgpt.com", ...providers.all.flatMap(p => p.origins.map(o => { try { return new URL(o).hostname; } catch { return ""; } }).filter(Boolean))]);
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name !== "backup") return;
  const { schedule } = await chrome.storage.local.get("schedule");
  if (!schedule) return;
  const opts = schedule.options || {};
  if (!SCHEDULE_HOSTS.has(schedule.host) || opts.encrypted || opts.formats?.includes("pdf") || !opts.formats?.length) {
    return record(schedule.host || "", "skipped");
  }
  const tabs = await chrome.tabs.query({ url: "https://" + schedule.host + "/*" });
  const target = tabs.find(tab => !tab.discarded && (schedule.host === "chatgpt.com" || providers.forUrl(tab.url)));
  if (!target) return record(schedule.host, "no open tab");
  try {
    const dest = { tabId: target.id };
    const safeOpts = { ...opts, scope: "all", saveMode: "zip", gallery: false, encrypted: false };
    delete safeOpts.password;
    await chrome.scripting.executeScript({ target: dest, files: FILES });
    const [{ result }] = await chrome.scripting.executeScript({ target: dest, func: o => globalThis.chatGPTExporter(o), args: [safeOpts] });
    if (!result?.started) await record(schedule.host, "skipped");
  } catch { await record(schedule.host, "error"); }
});
chrome.runtime.onStartup.addListener(async () => {
  const { schedule } = await chrome.storage.local.get("schedule");
  if (schedule && !await chrome.alarms.get("backup")) await chrome.alarms.create("backup", { periodInMinutes: schedule.hours * 60 });
});
async function record(host, state) {
  const { history = [] } = await chrome.storage.local.get("history");
  await chrome.storage.local.set({ history: [{ host, state, time: Date.now() }, ...history].slice(0, 40) });
}
chrome.runtime.onMessage.addListener((m, sender) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || m.type !== "csi-progress") return;
  if (m.sourceKey && m.profile && Array.isArray(m.failed)) {
    const key = "job:" + m.sourceKey;
    chrome.storage.local.get(key).then(data => {
      if (data[key]?.profile === m.profile) return chrome.storage.local.set({ [key]: { ...data[key], failed: m.failed } });
    });
  }
  if (m.state === "running") return;
  let host = "";
  try { host = new URL(sender.url).hostname; } catch {}
  const historyState = m.state === "done" && m.failed?.length ? "partial" : m.state;
  record(host, historyState);
});
