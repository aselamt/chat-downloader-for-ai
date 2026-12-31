(function () {
  "use strict";

  const root = document.documentElement;
  const THEME_KEY = "cdai-theme";
  const LANG_KEY = "cdai-lang";

  function applyTheme(theme) {
    root.setAttribute("data-theme", theme);
    const btn = document.getElementById("theme-toggle");
    if (btn) {
      const isDark = theme === "dark";
      btn.setAttribute("aria-pressed", String(isDark));
      btn.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
      const sun = btn.querySelector(".icon-sun");
      const moon = btn.querySelector(".icon-moon");
      if (sun) sun.style.display = isDark ? "block" : "none";
      if (moon) moon.style.display = isDark ? "none" : "block";
    }
  }

  function applyLang(lang) {
    const safeLang = lang === "tr" ? "tr" : "en";
    root.setAttribute("data-lang", safeLang);
    root.setAttribute("lang", safeLang);

    document.querySelectorAll("[data-set-lang]").forEach(function (btn) {
      const active = btn.getAttribute("data-set-lang") === safeLang;
      btn.setAttribute("aria-pressed", String(active));
    });

    const shot = document.getElementById("hero-screenshot");
    if (shot) {
      shot.src = safeLang === "tr" ? "assets/screenshot-1-tr.png" : "assets/screenshot-1-en.png";
      shot.alt =
        safeLang === "tr"
          ? "Yapay Zeka Sohbet Indirici yan panel arayuzu"
          : "Chat Downloader for AI Chrome side panel interface";
    }
  }

  // Initialize theme
  const savedTheme = localStorage.getItem(THEME_KEY);
  const prefersDark =
    window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(savedTheme || (prefersDark ? "dark" : "light"));

  // Initialize language (URL param > localStorage > browser language)
  const params = new URLSearchParams(window.location.search);
  const urlLang = params.get("lang");
  const savedLang = localStorage.getItem(LANG_KEY);
  const browserLang = (navigator.language || "en").toLowerCase().startsWith("tr") ? "tr" : "en";
  applyLang(urlLang || savedLang || browserLang);

  // Bind controls
  const themeBtn = document.getElementById("theme-toggle");
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      localStorage.setItem(THEME_KEY, next);
      applyTheme(next);
    });
  }

  document.querySelectorAll("[data-set-lang]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const next = btn.getAttribute("data-set-lang");
      localStorage.setItem(LANG_KEY, next);
      applyLang(next);
    });
  });
})();
