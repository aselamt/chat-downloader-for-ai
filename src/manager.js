// Side panel only. Never persist transcript bodies, passwords or previews.
(() => {
  const tr = uiLang.startsWith("tr");
  const label = pair => pair.split("|")[tr ? 1 : 0];
  for (const el of document.querySelectorAll("[data-tool]")) el.textContent = label(el.dataset.tool);
  const local = chrome.storage.local;
  const maskText = text => globalThis.__csi?.formats?.mask ? globalThis.__csi.formats.mask(String(text || "")) : String(text || "");
  const cleanOptions = opts => {
    const copy = { ...opts };
    delete copy.password;
    delete copy.transcript;
    delete copy.known;
    delete copy.token;
    return copy;
  };
  const on = (id, fn) => $(id).addEventListener("click", async () => {
    try { await fn(); } catch (error) { setStatus(error.message, true); }
  });
  on("#unlock", async () => {
    const file = $("#locked").files[0];
    if (!file) return $("#locked").click();
    const password = $("#password").value;
    if (!password) throw new Error(label("Enter the archive password first.|Önce arşiv parolasını gir."));
    const zip = await globalThis.__csi.formats.crypt(new Uint8Array(await file.arrayBuffer()), password, true);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(zip);
    a.download = "archive.zip";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    $("#password").value = "";
  });

  const paused = new Set();
  const syncPauseLabel = () => {
    const id = tab?.id;
    const isPaused = id !== undefined && paused.has(id);
    $("#pause").textContent = label(isPaused ? "Resume|Devam et" : "Pause|Duraklat");
  };
  globalThis.__csiManagerSync = syncPauseLabel;
  on("#pause", async () => {
    const id = tab.id;
    const pause = !paused.has(id);
    await chrome.tabs.sendMessage(id, { type: "csi-pause", paused: pause }).catch(() => {});
    if (pause) paused.add(id); else paused.delete(id);
    syncPauseLabel();
  });
  chrome.runtime.onMessage.addListener((m, sender) => {
    if (m.type !== "csi-progress") return;
    const senderId = sender.tab?.id;
    if (m.state !== "running") {
      paused.delete(senderId);
    } else if (typeof m.paused === "boolean" && senderId !== undefined) {
      if (m.paused) paused.add(senderId); else paused.delete(senderId);
    }
    syncPauseLabel();
  });

  document.addEventListener("keydown", e => {
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.repeat) return;
    if (e.code === "KeyS" && !button.disabled) { e.preventDefault(); button.click(); }
    if (e.code === "KeyP" && !$("#progress").hidden && !$("#pause").hidden) { e.preventDefault(); $("#pause").click(); }
  });

  let previewLines = null;
  function computeEstimate(opts) {
    let lines = [];
    let count = 0;
    let total = 0;
    let ready = false;
    if (opts.scope === "current") {
      if (messageState === "ready" && messages?.items) {
        const picked = messages.items.filter(m => !opts.messagesOnly || selectedMessages.has(m.id));
        count = picked.length ? 1 : 0;
        total = messages.items.length;
        lines = picked.map(m => {
          const role = m.role === "user" ? t("renderUser") : messages.assistant || t("renderAssistant");
          const body = m.preview || (m.images ? `[${t("renderImage")}]` : "…");
          return `${role}: ${opts.mask ? maskText(body) : body}`;
        });
        ready = true;
      } else {
        count = 1;
      }
    } else if (listState === "ready" && Array.isArray(conversations)) {
      const picked = conversations.filter(c => opts.scope === "all" || selected.has(c.id));
      count = picked.length;
      total = conversations.length;
      lines = picked.map(c => opts.mask ? maskText(c.title || t("renderUntitled")) : (c.title || t("renderUntitled")));
      ready = true;
    } else {
      count = opts.scope === "choose" ? selected.size : 0;
    }
    const formatCount = opts.formats.length;
    const kb = count && formatCount ? Math.ceil(Math.max(count * 32, lines.join("").length / 300) * formatCount) : 0;
    const seconds = count && formatCount ? Math.ceil(count * 1.5) : 0;
    return { lines, count, total, ready, kb, seconds, formatCount };
  }

  function renderEstimate(withPreview = false) {
    const opts = currentOptions();
    const est = computeEstimate(opts);
    const formatsText = opts.formats.length ? opts.formats.join(", ").toUpperCase() : label("None|Yok");
    const header = `${label("Approximate estimate (excluding files)|Yaklaşık tahmin (ekler hariç)")} ≈ ${est.kb} KB · ≈ ${est.seconds}s`;
    const scopeInfo = opts.scope === "current"
      ? (est.ready ? `${est.lines.length}/${est.total} ${label("messages|mesaj")}` : label("Current chat|Açık sohbet"))
      : (est.ready ? `${est.count}/${est.total} ${label("chats|sohbet")}` : `${est.count} ${label("chats|sohbet")}`);
    const flags = [
      opts.obsidian ? "Obsidian" : "",
      opts.toc ? "TOC" : "",
      opts.mask ? label("Masked|Maskeli") : "",
      opts.formats.includes("pdf") ? `PDF:${opts.pdfStyle}` : ""
    ].filter(Boolean).join(" · ");
    const meta = `${scopeInfo} · ${label("Formats|Biçimler")}: ${formatsText}${flags ? ` · ${flags}` : ""}`;
    const lines = withPreview ? est.lines : previewLines;
    if (withPreview && est.ready) previewLines = est.lines;
    const body = lines?.length
      ? "\n" + lines.slice(0, 100).join("\n") + (lines.length > 100 ? `\n… (+${lines.length - 100})` : "")
      : (withPreview && est.ready ? `\n${label("No matching items|Eşleşen öğe yok")}` : "");
    $("#estimate").textContent = `${header}\n${meta}${body}`;
  }

  on("#preview", async () => {
    const opts = currentOptions();
    if (opts.scope === "current") {
      await loadMessages();
      if (messageState !== "ready") throw new Error(messageError || t("errOpenChat"));
    } else {
      await loadList();
      if (listState !== "ready") throw new Error(listError || t("errListFailed"));
    }
    renderEstimate(true);
  });

  const refreshEstimate = () => {
    previewLines = null;
    renderEstimate(false);
  };
  form.addEventListener("change", refreshEstimate);
  $("#pick-list").addEventListener("change", refreshEstimate);
  $("#msg-list").addEventListener("click", refreshEstimate);
  for (const id of ["#pick-all", "#pick-none", "#msg-all", "#msg-answers", "#msg-prompts", "#msg-none"]) {
    $(id).addEventListener("click", refreshEstimate);
  }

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
    refreshEstimate();
    if (job.settings.encrypted) { setStatus(label("Enter password and download|Parolayı girip indir")); return; }
    button.click();
  }
  on("#resume", () => restore(false));
  on("#retry", () => restore(true));

  const HISTORY_LABELS = {
    done: "Success|Başarılı",
    partial: "Partial|Kısmi",
    error: "Error|Hata",
    cancelled: "Cancelled|İptal",
    "no open tab": "No open tab|Açık sekme yok",
    skipped: "Skipped|Atlandı"
  };
  const intervalLabel = hours => hours === 24 ? label("Daily|Günlük") : hours === 168 ? label("Weekly|Haftalık") : `${hours} h`;

  async function render() {
    const { profiles = [], history = [], schedule } = await local.get(["profiles", "history", "schedule"]);
    $("#profiles").replaceChildren(...profiles.map(p => new Option(p.name, p.name)));
    if (!history.length) {
      const li = document.createElement("li");
      li.dataset.state = "empty";
      li.textContent = label("No history yet|Henüz geçmiş yok");
      $("#history").replaceChildren(li);
    } else {
      $("#history").replaceChildren(...history.map(item => {
        const li = document.createElement("li");
        const state = String(item.state || "");
        li.dataset.state = state;
        const stateText = HISTORY_LABELS[state] ? label(HISTORY_LABELS[state]) : state;
        li.textContent = `${new Date(item.time).toLocaleString()} · ${item.host || "-"} · ${stateText}`;
        return li;
      }));
    }
    $("#scheduled").textContent = schedule
      ? `${schedule.host} · ${intervalLabel(schedule.hours)}`
      : label("No active schedule|Aktif zamanlama yok");
    $("#interval").value = String(schedule?.hours || 0);
  }

  for (const action of ["save", "apply", "delete"]) on("#" + action + "-profile", async () => {
    const name = $("#profile").value.trim();
    if (!name) return $("#profile").focus();
    const { profiles = [] } = await local.get("profiles");
    const match = profiles.find(p => p.name === name);
    if (action === "apply") {
      if (!match) { setStatus(label("Profile not found|Profil bulunamadı"), true); return; }
      applySettings(cleanOptions(match.options));
      refresh();
      refreshEstimate();
      form.dispatchEvent(new Event("change"));
      setStatus(label("Profile applied|Profil uygulandı"));
      return;
    }
    const rest = profiles.filter(p => p.name !== name);
    if (action === "save") {
      rest.push({ name, options: cleanOptions(currentOptions()) });
      rest.sort((a, b) => a.name.localeCompare(b.name));
      await local.set({ profiles: rest });
      setStatus(label("Profile saved|Profil kaydedildi"));
      return;
    }
    if (!match) { setStatus(label("Profile not found|Profil bulunamadı"), true); return; }
    await local.set({ profiles: rest });
    $("#profile").value = "";
    setStatus(label("Profile deleted|Profil silindi"));
  });

  on("#clear-history", async () => {
    await local.remove("history");
    setStatus(label("History cleared|Geçmiş temizlendi"));
  });

  on("#schedule", async () => {
    const hours = Number($("#interval").value);
    if (![0, 24, 168].includes(hours)) throw new Error(label("Invalid schedule interval|Geçersiz zamanlama aralığı"));
    if (!hours) {
      await chrome.alarms.clear("backup");
      await local.remove("schedule");
      setStatus(label("Schedule cancelled|Zamanlama iptal edildi"));
      return;
    }
    const options = cleanOptions(currentOptions());
    const kind = pageKind(tab);
    const isDomSite = kind === "aimode" || kind === "antigravity" || kind === "gemini";
    if (!hasList(kind) || isDomSite || options.formats.includes("pdf") || !options.formats.length || options.encrypted || options.saveMode === "folder")
      throw new Error(label("Choose a supported API site (not a DOM-captured site) and ZIP without PDF or password.|API destekli bir site (DOM yakalama sitesi değil) ve PDF içermeyen parolasız ZIP seç."));
    await local.set({ schedule: { hours, host: new URL(tab.url).hostname, options } });
    await chrome.alarms.create("backup", { periodInMinutes: hours * 60 });
    setStatus(label("Schedule saved|Zamanlama kaydedildi"));
  });

  chrome.storage.onChanged.addListener(changes => {
    if (changes.history || changes.profiles || changes.schedule) render();
  });
  render();
  refreshEstimate();
})();
