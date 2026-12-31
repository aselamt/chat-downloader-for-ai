(() => {
  const root = document.documentElement;
  const themeButton = document.querySelector("#theme");
  const languages = document.querySelectorAll("[data-lang]");
  const title = document.title;
  const description = document.querySelector('meta[name="description"]');
  const english = description.content;
  const policy = Boolean(document.querySelector(".policy"));

  function preference(name, value) {
    try {
      if (value) localStorage.setItem("cdai-" + name, value);
      return localStorage.getItem("cdai-" + name);
    } catch {
      // Storage may be disabled. Controls still work on this page.
    }
  }

  function setTheme(theme) {
    root.dataset.theme = theme;
    themeButton.setAttribute("aria-pressed", String(theme === "dark"));
    themeButton.setAttribute("aria-label", root.lang === "tr" ? "Koyu tema" : "Dark mode");
  }

  function setLanguage(lang) {
    root.lang = lang;
    const tr = lang === "tr";
    document.title = tr ? (policy ? "Gizlilik politikası" : "Sohbetleri indirin") + " · Chat Downloader for AI" : title;
    description.content = !tr ? english : policy
      ? "Sohbet erişimi, Chrome izinleri ve yerel yedekleme verileri hakkında bilgi alın."
      : "Yapay zekâ sohbetlerinizi ücretsiz Chrome eklentisiyle kaydedin. Örnek dosyaları ve desteklenen siteleri inceleyin.";
    languages.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.lang === lang)));
    for (const link of document.links) {
      const href = link.getAttribute("href");
      if (/^(index|privacy)\.html/.test(href)) {
        const url = new URL(link.href);
        url.searchParams.set("lang", lang);
        link.href = url.href;
      } else if (href.startsWith("assets/")) {
        link.setAttribute("href", href.replace(/-(en|tr)\./, "-" + lang + "."));
        const image = link.querySelector("img");
        if (image) {
          image.src = link.href;
          image.alt = image.dataset[lang];
        }
      }
    }
    setTheme(root.dataset.theme);
  }

  setTheme(preference("theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const requested = new URL(location.href).searchParams.get("lang");
  const initial = ["en", "tr"].includes(requested) ? requested : preference("lang") || navigator.language;
  setLanguage(initial.toLowerCase().startsWith("tr") ? "tr" : "en");

  themeButton.onclick = () => {
    setTheme(root.dataset.theme === "dark" ? "light" : "dark");
    preference("theme", root.dataset.theme);
  };
  languages.forEach(button => button.onclick = () => {
    const lang = button.dataset.lang;
    setLanguage(lang);
    preference("lang", lang);
    const url = new URL(location.href);
    url.searchParams.set("lang", lang);
    history.replaceState(null, "", url);
  });
})();
