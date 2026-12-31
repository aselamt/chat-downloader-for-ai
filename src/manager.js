// Side panel only. Never persist transcript bodies, passwords or previews.
(() => {
  const tr = uiLang.startsWith("tr");
  const label = pair => pair.split("|")[tr ? 1 : 0];
  for (const el of document.querySelectorAll("[data-tool]")) el.textContent = label(el.dataset.tool);
  const local = chrome.storage.local;
  const on = (id, fn) => $(id).addEventListener("click", async () => {
    try { await fn(); } catch (error) { setStatus(error.message, true); }
  });
  on("#unlock", async () => {
    const file = $("#locked").files[0];
    if (!file) return $("#locked").click();
    const zip = await globalThis.__csi.formats.crypt(new Uint8Array(await file.arrayBuffer()), $("#password").value, true);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(zip);
    a.download = "archive.zip";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    $("#password").value = "";
  });
  const paused = new Set();
  on("#pause", async () => {
    const id = tab.id;
    const pause = !paused.has(id);
    await chrome.tabs.sendMessage(id, { type: "csi-pause", paused: pause }).catch(() => {});
    if (pause) paused.add(id); else paused.delete(id);
    $("#pause").textContent = label(pause ? "Resume|Devam et" : "Pause|Duraklat");
  });
  chrome.runtime.onMessage.addListener((m, sender) => {
    if (m.type === "csi-progress" && m.state !== "running") {
      paused.delete(sender.tab?.id);
      $("#pause").textContent = label("Pause|Duraklat");
    }
  });
  document.addEventListener("keydown", e => {
    if (!e.altKey || !e.shiftKey || e.repeat) return;
    if (e.code === "KeyS") button.click();
    if (e.code === "KeyP" && !$("#progress").hidden && !$("#pause").hidden) $("#pause").click();
  });
  on("#preview", async () => {
    const opts = currentOptions();
    let lines, count;
    if (opts.scope === "current") {
      await loadMessages();
      if (messageState !== "ready") throw new Error(messageError || t("errOpenChat"));
      lines = messages.items.filter(m => !opts.messagesOnly || selectedMessages.has(m.id)).map(m => m.preview);
      count = 1;
    } else {
      await loadList();
      if (listState !== "ready") throw new Error(listError || t("errListFailed"));
      lines = conversations.filter(c => opts.scope === "all" || selected.has(c.id)).map(c => c.title);
      count = lines.length;
    }
    const kb = Math.max(count * 32, lines.join("").length / 300) * opts.formats.length;
    $("#estimate").textContent = label("Rough estimate without files|Ekler hariç kaba tahmin") +
      " ≈ " + Math.ceil(kb) + " KB · " + Math.ceil(count * 1.5) + "s\n" + lines.slice(0, 100).join("\n");
  });
  async function restore(failedOnly) {
    const key = "job:" + listSourceOf(tab);
    const job = (await local.get(key))[key];
    if (!job || (failedOnly && !job.failed?.length)) throw new Error(label("No matching job|Uygun işlem yok"));
    applySettings(job.settings);
    const ids = failedOnly ? job.failed : job.ids;
    if (ids) {
      form.elements.scope.value = "choose";
      await loadList(true);
      if (listState !== "ready") throw new Error(listError);
      selected.clear();
      for (const c of conversations) if (ids.includes(c.id)) selected.add(c.id);
      renderList();
      if (!selected.size) throw new Error(label("No matching job|Uygun işlem yok"));
    }
    form.elements.incremental.checked = !failedOnly;
    refresh();
    if (job.settings.encrypted) { setStatus(label("Enter password and download|Parolayı girip indir")); return; }
    button.click();
  }
  on("#resume", () => restore(false));
  on("#retry", () => restore(true));
  async function render() {
    const { profiles = [], history = [], schedule } = await local.get(["profiles","history","schedule"]);
    $("#profiles").replaceChildren(...profiles.map(p => new Option(p.name, p.name)));
    $("#history").replaceChildren(...history.map(item => {
      const li = document.createElement("li");
      li.textContent = new Date(item.time).toLocaleString() + " · " + item.host + " · " + item.state;
      return li;
    }));
    $("#scheduled").textContent = schedule ? schedule.host + " · " + schedule.hours + " h" : "";
    $("#interval").value = String(schedule?.hours || 0);
  }
  for (const action of ["save","apply","delete"]) on("#" + action + "-profile", async () => {
    const name = $("#profile").value.trim();
    if (!name) return $("#profile").focus();
    const { profiles = [] } = await local.get("profiles");
    const rest = profiles.filter(p => p.name !== name);
    if (action === "apply") {
      const match = profiles.find(p => p.name === name);
      if (match) { applySettings(match.options); form.dispatchEvent(new Event("change")); }
    } else {
      if (action === "save") rest.push({ name, options: currentOptions() });
      await local.set({ profiles: rest });
    }
  });
  on("#clear-history", () => local.remove("history"));
  on("#schedule", async () => {
    const hours = Number($("#interval").value);
    if (!hours) { await chrome.alarms.clear("backup"); await local.remove("schedule"); return; }
    const options = currentOptions();
    if (!hasList(pageKind(tab)) || options.formats.includes("pdf") || !options.formats.length || options.encrypted || options.saveMode === "folder")
      throw new Error(label("Choose a supported list site and ZIP without PDF or password.|Liste destekli bir site ve PDF içermeyen parolasız ZIP seç."));
    await local.set({ schedule: { hours, host: new URL(tab.url).hostname, options } });
    await chrome.alarms.create("backup", { periodInMinutes: hours * 60 });
  });
  chrome.storage.onChanged.addListener(changes => {
    if (changes.history || changes.profiles || changes.schedule) render();
  });
  render();
})();
