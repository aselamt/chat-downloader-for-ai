// Side panel: tracks the active tab, shows chat/message lists, starts exports in the chat tab,
// mirrors progress, and in "Save to a folder" mode writes the files sent by the tab into the chosen folder.
const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;
const $ = selector => document.querySelector(selector);
const form = $("#export-form");
const button = $("#download");
const status = $("#status");
const FILES = ["vendor/katex.min.js", "src/zip.js", "src/markdown.js", "src/render.js", "src/docx.js", "src/providers.js", "src/attachments.js", "src/formats.js", "src/core.js", "src/exporter.js"];
const SETTING_FIELDS = ["scope", "formats", "attachments", "textMode", "steps", "obsidian", "gallery", "saveMode", "incremental", "messagesOnly", "toc", "fileName", "partMB", "tags", "pdfStyle", "mask", "encrypted"];

let tab = null;                 // active tab (url/title are only visible on sites the extension may access)
let windowId = null;
let conversations = null;       // [{ id, title, update_time, archived, project, gpt }]
let listState = "idle";         // idle | loading | error | ready
let listError = "";
let siteList = null;            // { tabId, frameId, kind } for DOM-captured sites (aimode, antigravity, gemini)
let reading = null;             // AbortController while reading site chats one by one
const selected = new Set();
let messages = null;            // messages of the open chat: { chatId, items: [{ id, role, preview, images }] }
let messageState = "idle";
let messageError = "";
const selectedMessages = new Set();
let lastMessageIndex = null;    // for Shift-click range selection
const progressByTab = new Map(); // tabId → { state, message, fraction }
let backupState = {};           // id → update_time (incremental backup)
let folderHandle = null;
let destination = "folder";
const profileFor = options => JSON.stringify([listSourceOf(tab) || pageKind(tab), options.formats.toSorted(),
  options.saveMode === "folder" ? destination : "zip",
  options.scope === "all" ? false : options.attachments, options.gallery, options.textMode,
  options.steps, options.obsidian, options.toc, options.mask, options.encrypted, options.tags, options.pdfStyle]);

for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
for (const element of document.querySelectorAll("[data-i18n-placeholder]")) element.placeholder = t(element.dataset.i18nPlaceholder);
for (const element of document.querySelectorAll("[data-i18n-title]")) { element.title = t(element.dataset.i18nTitle); element.setAttribute("aria-label", element.title); }
for (const element of document.querySelectorAll("[data-i18n-aria-label]")) element.setAttribute("aria-label", t(element.dataset.i18nAriaLabel));
document.documentElement.lang = chrome.i18n.getUILanguage();
const uiLang = chrome.i18n.getUILanguage();

let hintShown = false; // refresh() only clears the hint it showed itself.
function setStatus(message, isError = false) {
  status.dataset.error = String(isError);
  status.textContent = message;
}

// ---- Settings (chrome.storage; the page button and context menu use the same settings) ----
function currentOptions() {
  const data = new FormData(form);
  return {
    scope: data.get("scope"),
    tags: String(data.get("tags") || "").trim(), pdfStyle: data.get("pdfStyle"),
    mask: data.has("mask"), encrypted: data.has("encrypted"),
    partMB: Number(data.get("partMB")) || 128,
    formats: data.getAll("formats"),
    attachments: data.has("attachments"),
    textMode: data.get("textMode"),
    steps: data.has("steps"),
    obsidian: data.has("obsidian"),
    gallery: data.has("gallery"),
    saveMode: data.get("saveMode"),
    incremental: data.has("incremental"),
    messagesOnly: data.has("messagesOnly"),
    toc: data.has("toc"),
    fileName: String(data.get("fileName") || "").trim()
  };
}

function saveSettings() {
  const options = currentOptions();
  const settings = Object.fromEntries(SETTING_FIELDS.map(key => [key, options[key]]));
  chrome.storage.local.set({ settings }).catch(() => {});
}

function applySettings(saved = {}) {
  for (const name of ["tags", "pdfStyle"]) if (typeof saved[name] === "string") form.elements[name].value = saved[name];
  for (const name of ["mask", "encrypted"]) if (typeof saved[name] === "boolean") form.elements[name].checked = saved[name];
  if (saved.partMB) form.elements.partMB.value = saved.partMB;
  if (saved.scope) form.elements.scope.value = saved.scope;
  if (Array.isArray(saved.formats)) for (const box of form.elements.formats) box.checked = saved.formats.includes(box.value);
  for (const key of ["attachments", "steps", "obsidian", "gallery", "incremental", "messagesOnly", "toc"]) {
    if (typeof saved[key] === "boolean") form.elements[key].checked = saved[key];
  }
  if (saved.textMode) form.elements.textMode.value = saved.textMode;
  if (saved.saveMode) form.elements.saveMode.value = saved.saveMode;
  if (typeof saved.fileName === "string") form.elements.fileName.value = saved.fileName;
}

// ---- Folder handle (kept in IndexedDB; permission is renewed by a user action each session) ----
function idb(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("chat-downloader", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("handles");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = action(open.result.transaction("handles", mode).objectStore("handles"));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    };
  });
}

function renderFolder() {
  const name = $("#folder-name");
  name.dataset.set = String(Boolean(folderHandle));
  name.textContent = folderHandle ? folderHandle.name : t("folderNone");
}

$("#folder-pick").addEventListener("click", async () => {
  try {
    folderHandle = await showDirectoryPicker({ id: "chat-downloader", mode: "readwrite" });
    destination = crypto.randomUUID();
    await chrome.storage.local.set({ destination });
    await idb("readwrite", store => store.put(folderHandle, "folder"));
  } catch (error) {
    if (error.name !== "AbortError") setStatus(error.message, true);
  }
  renderFolder();
  refresh();
});

async function ensureFolderPermission() {
  if (!folderHandle) throw new Error(t("errNoFolder"));
  if (await folderHandle.queryPermission({ mode: "readwrite" }) === "granted") return;
  if (await folderHandle.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error(t("errFolderPermission"));
}

async function fileAt(path, create = true) {
  const parts = path.split("/");
  let directory = folderHandle;
  for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part, { create });
  return directory.getFileHandle(parts.at(-1), { create });
}

async function readText(path) {
  let handle;
  try {
    handle = await fileAt(path, false);
  } catch (error) {
    if (error?.name === "NotFoundError") return null;
    throw error;
  }
  return await (await handle.getFile()).text();
}

async function writeText(path, text) {
  const writable = await (await fileAt(path)).createWritable();
  await writable.write(text);
  await writable.close();
}

const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

// Archive index: assets/archive.json is merged with new chats; index.md, index.html, the sidebar and the gallery are rewritten.
async function writeArchiveIndex(manifest) {
  const { render, archive } = globalThis.__csi;
  const previous = archive.parseArchiveJson(await readText("assets/archive.json"));
  const { rows, gallery, files } = archive.mergeManifests(previous, manifest);
  await writeText("assets/archive.json", JSON.stringify({ updated: new Date().toISOString(), rows, gallery, files }, null, 2));
  const link = row => ["chats", row.folder, row.md || row.html || row.first || "conversation.json"].map(encodeURIComponent).join("/");
  await writeText("index.md", render.toIndexMarkdown(rows, { t, link }));
  const withHtml = rows.filter(row => row.html);
  const hasGallery = gallery.length > 0 || files.length > 0;
  if (withHtml.length) {
    const sources = new Set(rows.map(row => archive.normalizeSite(row)));
    const brand = sources.size > 1 ? t("panelTitle") : (rows.find(row => row.source)?.source || undefined);
    await writeText("index.html", render.toHtmlIndex(withHtml.length, { t, lang: uiLang, brand, hasGallery }));
    await writeText("assets/chats.js", render.chatsData(withHtml.map(render.archiveRow)));
  }
  if (hasGallery) await writeText("gallery.html", render.toGalleryHtml(gallery, { t, lang: uiLang, multi: withHtml.length > 0, files }));
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "csi-folder" || port.sender?.id !== chrome.runtime.id) return;
  let writable = null;
  let queue = Promise.resolve();
  const handle = async message => {
    if (message.type === "begin") {
      if (!folderHandle || await folderHandle.queryPermission({ mode: "readwrite" }) !== "granted") throw new Error(t("errNoFolder"));
    } else if (message.type === "chunk") {
      if (!globalThis.__csi.archive.safeLocalPath(message.name)) throw new Error(t("errFolder"));
      if (message.first) writable = await (await fileAt(message.name)).createWritable();
      await writable.write(fromBase64(message.data));
      if (message.last) { await writable.close(); writable = null; }
    } else if (message.type === "end") {
      await writeArchiveIndex(message.manifest);
    }
  };
  port.onMessage.addListener(message => {
    queue = queue.then(() => handle(message))
      .then(() => port.postMessage({ type: "ack" }), error => port.postMessage({ type: "error", message: error.message }));
  });
  port.onDisconnect.addListener(() => { writable?.abort?.().catch(() => {}); });
});

// ---- Sekme bilgisi ----
const isSite = kind => kind === "aimode" || kind === "antigravity" || kind === "gemini"; // pages read by sites.js
const hasList = kind => kind === "chat" || kind === "share" || kind === "site" || isSite(kind); // ChatGPT, providers.js, and sites.js DOM histories
const providerOf = target => globalThis.__csi.providers.forUrl(target?.url);
// Whose chat list the tab shows: "chatgpt", a provider key, a site kind, or null.
const listSourceOf = target => { const kind = pageKind(target); return isSite(kind) ? kind : hasList(kind) ? providerOf(target)?.key || "chatgpt" : null; };
let listSource = null;

function pageKind(target) {
  const site = globalThis.__csi.sites.kindOf(target?.url);
  if (site) return site;
  if (providerOf(target)) return globalThis.__csi.providers.chatId(target.url) ? "chat" : "site";
  let url;
  try { url = new URL(target?.url); } catch { return "other"; }
  if (url.protocol !== "https:" || url.hostname !== "chatgpt.com") return "other";
  if (/\/c\/[a-f0-9-]{36}(?:\/|$)/i.test(url.pathname)) return "chat";
  if (/\/share\/(?:e\/)?[a-f0-9-]{36}(?:\/|$)/i.test(url.pathname)) return "share";
  return "site";
}

// Identifies whose messages are listed: the chat ID, or the page address where there is none.
const messageKey = target => chatIdOf(target) || (isSite(pageKind(target)) ? target.url : null);
const chatIdOf = target => { try { if (providerOf(target)) return globalThis.__csi.providers.chatId(target.url); return new URL(target.url).pathname.match(/\/(?:c|share(?:\/e)?)\/([a-f0-9-]{36})/i)?.[1] || null; } catch { return null; } };

function renderTabInfo() {
  const info = $("#tab-info");
  const kind = pageKind(tab);
  info.dataset.kind = kind === "share" || isSite(kind) ? "chat" : kind;
  if (isSite(kind)) {
    info.textContent = t(kind === "aimode" ? "tabAiMode" : kind === "gemini" ? "tabGemini" : "tabAntigravity");
    info.title = info.textContent;
    return;
  }
  const provider = providerOf(tab);
  const title = (tab?.title || "").replace(/^ChatGPT\s*[-–—|]\s*/i, "").replace(/\s*[-–—|\\/]\s*(Claude|DeepSeek|Grok|Qwen( Chat)?|Le Chat|Mistral( AI)?|Perplexity|X)\s*$/i, "").trim();
  info.textContent = kind === "chat" || kind === "share" ? `${kind === "share" ? `${t("tabShare")}: ` : provider ? `${provider.name}: ` : ""}${title || t("tabChat")}`
    : kind !== "site" ? t("tabOther") : provider ? t("tabProviderHome", [provider.name]) : t("tabSite");
  info.title = info.textContent;
}

function listMessage(list, text, isError = false) {
  const p = document.createElement("p");
  p.className = isError ? "msg error" : "msg";
  p.textContent = text;
  list.append(p);
}

// ---- Message selection (open chat) ----
function renderMessages() {
  const list = $("#msg-list");
  list.textContent = "";
  if (messageState === "loading") return listMessage(list, t("msgLoading"));
  if (messageState === "error") return listMessage(list, messageError, true);
  if (!messages?.items.length) return listMessage(list, t("msgEmpty"));
  messages.items.forEach((item, index) => {
    const row = document.createElement("label");
    row.className = "row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = item.id;
    input.dataset.index = String(index);
    input.checked = selectedMessages.has(item.id);
    const role = document.createElement("span");
    role.className = `role ${item.role}`;
    role.textContent = item.role === "user" ? t("renderUser") : messages.assistant || t("renderAssistant");
    const text = document.createElement("span");
    text.className = "t";
    text.textContent = item.preview || (item.images ? t("renderImage") : "…");
    text.title = item.preview;
    row.append(input, role, text);
    if (item.images) {
      const pics = document.createElement("span");
      pics.className = "pics";
      pics.textContent = `🖼 ${item.images}`;
      row.append(pics);
    }
    list.append(row);
  });
  $("#msg-count").textContent = t("pickCount", [String(selectedMessages.size), String(messages.items.length)]);
}

function showMessages(next) {
  messages = next;
  selectedMessages.clear();
  next.items.forEach(item => selectedMessages.add(item.id));
  lastMessageIndex = null;
  messageState = "ready";
}

// Message list of a conversation that was read from the page.
function transcriptMessages(chatId, transcript) {
  const { render } = globalThis.__csi;
  const doc = render.buildDocument(transcript, { t, report: { attachments: [] }, includeSteps: false });
  return { chatId, conversationId: transcript.conversation_id, assistant: transcript.source.assistant, items: render.messageSummaries(doc) };
}

async function loadMessages(force = false) {
  const chatId = messageKey(tab);
  if (!chatId || messageState === "loading" || (!force && messages?.chatId === chatId)) return renderMessages();
  messageState = "loading";
  renderMessages();
  try {
    if (isSite(pageKind(tab))) showMessages(transcriptMessages(chatId, await globalThis.__csi.sites.fromTab(tab.id, t)));
    else {
      const target = { tabId: tab.id };
      await chrome.scripting.executeScript({ target, files: FILES });
      const [{ result }] = await chrome.scripting.executeScript({ target, func: id => globalThis.chatGPTListMessages(id), args: [chatId] });
      if (!result?.ok) throw new Error(result?.error || t("errListFailed"));
      showMessages({ chatId, assistant: result.assistant, items: result.items });
    }
  } catch (error) {
    messageState = "error";
    messageError = error.message;
  }
  renderMessages();
  refresh();
}

$("#msg-list").addEventListener("click", event => {
  const input = event.target.closest("input[type=checkbox]");
  if (!input) return;
  const index = Number(input.dataset.index);
  // Shift+click: sets every row from the last clicked one to this one to the same state.
  if (event.shiftKey && lastMessageIndex !== null) {
    const [from, to] = [Math.min(lastMessageIndex, index), Math.max(lastMessageIndex, index)];
    for (const item of messages.items.slice(from, to + 1)) input.checked ? selectedMessages.add(item.id) : selectedMessages.delete(item.id);
  } else {
    input.checked ? selectedMessages.add(input.value) : selectedMessages.delete(input.value);
  }
  lastMessageIndex = index;
  renderMessages();
  refresh();
});
const selectMessages = predicate => {
  selectedMessages.clear();
  for (const item of messages?.items || []) if (predicate(item)) selectedMessages.add(item.id);
  renderMessages();
  refresh();
};
$("#msg-all").addEventListener("click", () => selectMessages(() => true));
$("#msg-answers").addEventListener("click", () => selectMessages(item => item.role === "assistant"));
$("#msg-prompts").addEventListener("click", () => selectMessages(item => item.role === "user"));
$("#msg-none").addEventListener("click", () => selectMessages(() => false));

// ---- Chat list ("Choose chats") ----
function filteredConversations() {
  const query = $("#pick-search").value.trim().toLocaleLowerCase(uiLang);
  const filter = $("#pick-filter").value;
  const from = $("#pick-from").value;
  const to = $("#pick-to").value;
  return conversations.filter(item => {
    const title = (item.title || t("renderUntitled")).toLocaleLowerCase(uiLang);
    const day = item.update_time.slice(0, 10);
    if (query && !title.includes(query)) return false;
    if (from && day < from) return false;
    if (to && day > to) return false;
    if (filter === "none") return !item.project && !item.gpt;
    if (filter === "archived") return item.archived;
    if (filter === "gpt") return item.gpt;
    if (filter.startsWith("p:")) return item.project === filter.slice(2);
    return true;
  });
}

function renderProjects() {
  const select = $("#pick-filter");
  for (const option of [...select.querySelectorAll("option[data-project]")]) option.remove();
  const projects = [...new Set(conversations.map(item => item.project).filter(Boolean))].sort((a, b) => a.localeCompare(b, uiLang));
  for (const name of projects) {
    const option = document.createElement("option");
    option.value = `p:${name}`;
    option.dataset.project = "1";
    option.textContent = `${t("filterProject")}: ${name}`;
    select.append(option);
  }
}

function renderList() {
  const list = $("#pick-list");
  list.textContent = "";
  if (listState === "loading") return listMessage(list, t("pickLoading"));
  if (listState === "error") return listMessage(list, listError, true);
  if (!conversations) return listMessage(list, t(hasList(pageKind(tab)) ? "pickLoading" : "errWrongSite"));
  const current = chatIdOf(tab);
  const shown = filteredConversations();
  for (const item of shown) {
    const title = item.title || t("renderUntitled");
    const row = document.createElement("label");
    row.className = "row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = item.id;
    input.checked = selected.has(item.id);
    const name = document.createElement("span");
    name.className = "t";
    name.textContent = title;
    name.title = title;
    row.append(input, name);
    const tag = (text, className = "tag") => { const span = document.createElement("span"); span.className = className; span.textContent = text; span.title = text; row.append(span); };
    if (item.id === current) tag(t("pickCurrent"), "now");
    if (item.project) tag(item.project);
    else if (item.gpt) tag("GPT");
    if (item.archived) tag(t("filterArchivedShort"));
    if (item.update_time) tag(item.update_time.slice(0, 10), "d");
    list.append(row);
  }
  if (!shown.length) listMessage(list, t("pickEmpty"));
  $("#pick-count").textContent = t("pickCount", [String(selected.size), String(conversations.length)]);
}

const visibleIds = () => [...document.querySelectorAll("#pick-list input")].map(input => input.value);

async function loadList(force = false) {
  if (!hasList(pageKind(tab)) || listState === "loading" || (conversations && !force)) return renderList();
  listState = "loading";
  listSource = listSourceOf(tab);
  renderList();
  const source = listSource;
  try {
    const tabId = tab.id;
    const kind = pageKind(tab);
    if (isSite(kind)) {
      const { frameId, items } = await globalThis.__csi.sites.listFromTab(tabId, t);
      if (source !== listSource) return;
      siteList = { tabId, frameId, kind };
      conversations = items.map(item => ({ ...item, update_time: "", archived: false, gpt: false }));
    } else {
      const target = { tabId };
      await chrome.scripting.executeScript({ target, files: FILES });
      const [{ result }] = await chrome.scripting.executeScript({ target, func: () => globalThis.chatGPTListConversations() });
      if (!result?.ok) throw new Error(result?.error || t("errListFailed"));
      if (source !== listSource) return; // the tab moved to another site meanwhile
      conversations = result.items;
    }
    const known = new Set(conversations.map(item => item.id));
    for (const id of selected) if (!known.has(id)) selected.delete(id);
    const current = chatIdOf(tab);
    if (!selected.size && current && known.has(current)) selected.add(current);
    renderProjects();
    listState = "ready";
  } catch (error) {
    if (source !== listSource) return;
    listState = "error";
    listError = error.message;
  }
  renderList();
  refresh();
}

for (const id of ["#pick-search", "#pick-from", "#pick-to"]) $(id).addEventListener("input", renderList);
$("#pick-filter").addEventListener("change", renderList);
for (const id of ["#pick-search", "#pick-from", "#pick-to"]) $(id).addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); }); // don't submit the form
$("#pick-reload").addEventListener("click", () => loadList(true));
$("#pick-all").addEventListener("click", () => { visibleIds().forEach(id => selected.add(id)); renderList(); refresh(); });
$("#pick-none").addEventListener("click", () => { visibleIds().forEach(id => selected.delete(id)); renderList(); refresh(); });
$("#pick-list").addEventListener("change", event => {
  const input = event.target;
  if (input.checked) selected.add(input.value); else selected.delete(input.value);
  renderList();
  refresh();
});

// ---- Progress (messages from the chat tab) ----
function renderProgress() {
  const box = $("#progress");
  const entry = tab ? progressByTab.get(tab.id) : null;
  box.hidden = !entry;
  if (!entry) return;
  box.dataset.state = entry.state;
  $("#progress-text").textContent = entry.message;
  const bar = $("#progress-bar");
  if (typeof entry.fraction === "number" && Number.isFinite(entry.fraction)) bar.value = Math.min(1, Math.max(0, entry.fraction));
  else bar.removeAttribute("value");
  $("#pause").hidden = entry.state !== "running";
  $("#cancel").hidden = entry.state !== "running";
  globalThis.__csiManagerSync?.();
}

function renderBackupInfo() {
  const count = Object.keys(backupState).length;
  $("#incremental-info").textContent = count ? t("incrementalInfo", [String(count)]) : t("incrementalHint");
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "csi-progress" || !sender.tab || sender.id !== chrome.runtime.id) return;
  progressByTab.set(sender.tab.id, { state: message.state, message: String(message.message || ""), fraction: message.fraction });
  const finished = message.checkpoint || message.exported;
  if (message.profile && finished?.length && message.state !== "cancelled" && message.state !== "error") {
    for (const item of finished) if (item?.id && item.update_time) backupState[message.profile + ":" + item.id] = item.update_time;
    chrome.storage.local.set({ backupState }).catch(() => {});
    renderBackupInfo();
  }
  if (tab && sender.tab.id === tab.id) { renderProgress(); refresh(); }
});

$("#cancel").addEventListener("click", () => {
  if (reading) reading.abort();
  if (tab) chrome.tabs.sendMessage(tab.id, { type: "csi-cancel" }).catch(() => {});
});

$("#page-button").addEventListener("change", event => chrome.storage.local.set({ pageButton: event.target.checked }).catch(() => {}));
$("#import-json")?.addEventListener("click", async () => {
  try {
    const file = $("#local-json")?.files?.[0];
    if (!file) { $("#local-json")?.click(); return; }
    const { blob, filename } = await globalThis.__csi.bulk.exportLocalJson({
      fileText: await file.text(),
      fileName: file.name,
      options: currentOptions(),
      password: $("#password")?.value || "",
      core: globalThis.__csi.core,
      zip: globalThis.__csi.zip,
      formats: globalThis.__csi.formats,
      t,
      uiLang
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    setStatus(t("statusDoneFile"));
  } catch (error) {
    setStatus(error.message, true);
  }
});
$("#candidate-export")?.addEventListener("click", async () => {
  try {
    const key = $("#candidate-site")?.value || "";
    const { blob, filename } = await globalThis.__csi.bulk.exportCandidateConversation({
      key,
      tabId: tab?.id,
      options: currentOptions(),
      password: $("#password")?.value || "",
      permissionsApi: chrome.permissions,
      scriptingApi: chrome.scripting,
      core: globalThis.__csi.core,
      zip: globalThis.__csi.zip,
      formats: globalThis.__csi.formats,
      t,
      uiLang
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    setStatus(t("statusDoneFile"));
  } catch (error) {
    setStatus(error.message, true);
  }
});
$("#reset-backup").addEventListener("click", () => {
  backupState = {};
  chrome.storage.local.set({ backupState }).catch(() => {});
  renderBackupInfo();
  setStatus(t("resetBackupDone"));
});

// Updates the UI and button state for the scope and selections.
function refresh() {
  const options = currentOptions();
  const { scope, formats, attachments, saveMode } = options;
  const all = scope === "all";
  const choose = scope === "choose";
  const current = scope === "current";
  const messagesOnly = current && options.messagesOnly;
  const kind = pageKind(tab);
  const site = isSite(kind);
  const provider = providerOf(tab);
  const noFiles = site; // DOM-captured sites have no downloadable attachments; providers use safe URL-only downloads
  const noGallery = site || Boolean(provider); // verified gallery only for ChatGPT
  const gallery = options.gallery && !noGallery;
  form.elements.attachments.disabled = all || noFiles;
  $("#site-note").hidden = !site && !provider;
  $("#site-note").textContent = provider && !site
    ? `${t("providerNote", [provider.name])} ${uiLang.startsWith("tr")
      ? "Doğrudan HTTPS bağlantısı bulunan ekler denenir; oturum kısıtlı veya yalnızca ad içeren ekler raporda belirtilir."
      : "Direct HTTPS attachments are attempted without cross-origin credentials; session-gated or metadata-only items are reported."}`
    : t("siteNote");
  for (const value of ["archived", "gpt"]) $(`#pick-filter option[value="${value}"]`).hidden = Boolean(provider) || site;
  $("#scope-row").hidden = false;
  $("#gallery-row").hidden = noGallery;
  $("#steps-row").hidden = site;
  $("#attachment-fieldset").hidden = all || noFiles;
  $("#text-mode").hidden = all || noFiles || !attachments || !formats.some(format => ["md", "html", "docx", "pdf"].includes(format));
  $("#bulk-note").hidden = !all;
  $("#picker").hidden = !choose;
  $("#messages").hidden = !current;
  $("#msg-picker").hidden = !messagesOnly;
  $("#incremental-row").hidden = current;
  $("#pdf-style").hidden = !formats.includes("pdf");
  $("#pdf-note").hidden = !formats.includes("pdf");
  $("#folder-row").hidden = saveMode !== "folder";
  $("#folder-note").hidden = saveMode !== "folder";
  $("#download-label").textContent = choose ? t("pickStart", [String(selected.size)]) : t("downloadButton");
  const running = progressByTab.get(tab?.id)?.state === "running";
  const ready = current ? kind === "chat" || kind === "share" || site : hasList(kind);
  const problem = !ready ? (current ? "errOpenChat" : "errWrongSite")
    : formats.length === 0 && !gallery ? "errNoFormat"
    : choose && selected.size === 0 && listState === "ready" ? "errNoSelection"
    : messagesOnly && messageState === "ready" && selectedMessages.size === 0 ? "errNoMessages"
    : saveMode === "folder" && !folderHandle ? "errNoFolder" : "";
  button.disabled = Boolean(problem) || running || (choose && selected.size === 0) || (messagesOnly && messageState !== "ready");
  if (problem) {
    setStatus(t(problem), true);
    hintShown = true;
  } else if (hintShown) {
    setStatus("");
    hintShown = false;
  }
}

form.addEventListener("change", event => {
  if (event.target.closest("#picker, #msg-list") || event.target.id === "page-button") return;
  saveSettings();
  refresh();
  const options = currentOptions();
  if (options.scope === "choose") loadList();
  if (options.scope === "current" && options.messagesOnly) loadMessages();
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  button.disabled = true;
  setStatus(t("statusStarting"));
  hintShown = false;
  try {
    const options = currentOptions();
    if (options.encrypted) {
      options.password = $("#password").value;
      if (options.password.length < 12 || options.saveMode !== "zip" || options.formats.includes("pdf"))
        throw new Error(uiLang.startsWith("tr") ? "Şifreleme için en az 12 karakter, ZIP ve PDF dışındaki biçimleri seç." : "Encryption requires 12+ characters, ZIP and no PDF.");
    }
    // Folder permission must be requested right after a user action.
    if (options.saveMode === "folder") await ensureFolderPermission();
    const kind = pageKind(tab);
    const site = isSite(kind);
    if (options.scope === "current" ? !(kind === "chat" || kind === "share" || site) : !hasList(kind)) throw new Error(t(options.scope === "current" ? "errOpenChat" : "errWrongSite"));
    if (options.scope === "choose") options.selection = conversations.filter(item => selected.has(item.id));
    if (options.scope === "current" && options.messagesOnly) options.messageIds = [...selectedMessages];
    if (options.scope !== "current") {
      options.sourceKey = listSourceOf(tab);
      options.profile = profileFor(options);
      if (options.incremental) options.known = Object.fromEntries(Object.entries(backupState)
        .filter(([key]) => key.startsWith(options.profile + ":")).map(([key, value]) => [key.slice(options.profile.length + 1), value]));
    }
    const target = { tabId: tab.id };
    if (options.profile) await chrome.storage.local.set({ ["job:" + listSourceOf(tab)]: {
      settings: { ...currentOptions(), incremental: true }, ids: options.selection?.map(item => item.id), profile: options.profile
    } });
    if (site && options.scope !== "current") {
      const controller = reading = new AbortController();
      const targetTabId = tab.id;
      const target = { tabId: targetTabId };
      const { frameId, items: found } = siteList?.tabId === targetTabId && siteList?.kind === kind && conversations
        ? { frameId: siteList.frameId, items: conversations }
        : await globalThis.__csi.sites.listFromTab(targetTabId, t);
      const todo = options.scope === "choose" ? found.filter(item => selected.has(item.id)) : found;
      if (!todo.length) throw new Error(t("errNoSelection"));
      const report = (state, message, fraction) => {
        progressByTab.set(targetTabId, { state, message, fraction });
        if (tab?.id === targetTabId) renderProgress();
      };
      try {
        const summary = await globalThis.__csi.bulk.runSiteBulkExport({
          tabId: targetTabId,
          frameId,
          kind,
          items: todo,
          options,
          signal: controller.signal,
          chatFromTab: (id, fid, item, k) => globalThis.__csi.sites.chatFromTab(id, fid, item, t, k),
          startExport: async (id, opts) => {
            await chrome.scripting.executeScript({ target: { tabId: id }, files: FILES });
            const [{ result }] = await chrome.scripting.executeScript({
              target: { tabId: id },
              func: o => globalThis.chatGPTExporter(o),
              args: [opts]
            });
            return result;
          },
          prepareWait: (id, sig, jobId) => globalThis.__csi.bulk.createTabExportWaiter({
            tabId: id,
            jobId,
            signal: sig,
            addListener: fn => chrome.runtime.onMessage.addListener(fn),
            removeListener: fn => chrome.runtime.onMessage.removeListener(fn),
            sendCancel: tid => chrome.tabs.sendMessage(tid, { type: "csi-cancel" }).catch(() => {})
          }),
          onProgress: report
        });
        const label = summary.state === "cancelled"
          ? t("statusCancelled")
          : t("statusDoneBulk", [String(summary.doneCount), String(summary.failCount)]);
        report(summary.state, label, summary.state === "done" ? 1 : 0);
      } finally {
        reading = null;
      }
      setStatus("");
      return;
    }
    if (site) {
      setStatus(t("statusReading"));
      options.transcript = await globalThis.__csi.sites.fromTab(tab.id, t);
      // The page may show another conversation than the one whose messages were listed.
      if (options.messageIds && options.transcript.conversation_id !== messages?.conversationId) {
        showMessages(transcriptMessages(messageKey(tab), options.transcript));
        renderMessages();
        throw new Error(t("errStaleMessages"));
      }
    }
    await chrome.scripting.executeScript({ target, files: FILES });
    // Marked as running before the start: a transcript export can report "done" before this call returns.
    const previous = progressByTab.get(target.tabId);
    progressByTab.set(target.tabId, { state: "running", message: t("statusStarted"), fraction: null });
    const [{ result }] = await chrome.scripting.executeScript({ target, func: opts => globalThis.chatGPTExporter(opts), args: [options] });
    if (!result?.started) {
      if (previous) progressByTab.set(target.tabId, previous); else progressByTab.delete(target.tabId);
      throw new Error(result?.error || t("errCouldNotStart"));
    }
    setStatus("");
    renderProgress();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    refresh();
  }
});

// ---- Aktif sekmeyi izleme ----
async function setTab(next) {
  const previous = tab;
  tab = next;
  const source = listSourceOf(tab);
  if (source && listSource && source !== listSource) { // another site: its own chats
    listSource = null;
    siteList = null;
    conversations = null;
    listState = "idle";
    selected.clear();
  }
  renderTabInfo();
  renderProgress();
  const options = currentOptions();
  if (options.scope === "choose" && source && (!hasList(pageKind(previous)) || !conversations)) loadList();
  else if (options.scope === "choose") renderList();
  if (options.scope === "current" && options.messagesOnly && messageKey(previous) !== messageKey(tab)) loadMessages();
  refresh();
}

chrome.tabs.onActivated.addListener(async info => {
  if (info.windowId !== windowId) return;
  try { setTab(await chrome.tabs.get(info.tabId)); } catch {}
});
chrome.tabs.onUpdated.addListener((tabId, change, updated) => {
  if (tab && tabId === tab.id && (change.url || change.title || change.status === "complete")) setTab(updated);
});
chrome.tabs.onRemoved.addListener(tabId => progressByTab.delete(tabId));

(async () => {
  const stored = await chrome.storage.local.get(["settings", "pageButton", "backupState", "destination"]).catch(() => ({}));
  applySettings(stored.settings);
  $("#page-button").checked = stored.pageButton !== false;
  destination = stored.destination || "folder";
  backupState = stored.backupState || {};
  renderBackupInfo();
  try { folderHandle = await idb("readonly", store => store.get("folder")) || null; } catch {}
  renderFolder();
  windowId = (await chrome.windows.getCurrent()).id;
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  await setTab(active || null);
  const options = currentOptions();
  if (options.scope === "choose") loadList();
  if (options.scope === "current" && options.messagesOnly) loadMessages();
})();
