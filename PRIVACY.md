# Privacy Policy

**Last updated:** 2026-12-31

**Chat Downloader for AI** (the "Extension") lets you save your conversations from ChatGPT, Claude, Gemini, DeepSeek, Grok (grok.com and x.com), Qwen, Mistral, Perplexity, Google AI Mode and Antigravity to your own device.

**Developer data collection**

The developer receives no chat or usage data. Chrome reads supported pages or contacts providers and file hosts directly. Optional scheduled backups run automatically in an open, signed-in tab and create unencrypted ZIP files. No tracking or ads.

[English](https://aselamt.github.io/chat-downloader-for-ai/privacy.html?lang=en) · [Türkçe](https://aselamt.github.io/chat-downloader-for-ai/privacy.html?lang=tr)

**What the Extension does:**
- When you open a list, preview or export, the extension reads the necessary chat titles, messages, dates, IDs, project information and selected attachments. An enabled schedule can export all chats automatically. Turn it off in the side panel to stop future runs.
- It fetches your conversation and attachments through your browser, using the account you are already signed in to. Requests go to `chatgpt.com` and to the download URLs ChatGPT provides for attachments. They go directly from your browser to ChatGPT and never pass through any server of ours.
- On Claude, DeepSeek, Grok, Qwen, Mistral and Perplexity it lists and reads your chats on request or during enabled scheduled backups, with requests to that same site using your signed-in session. To authorize them it reads what that site's own page uses: cookies (Claude's organization ID, X's `ct0` security token) and local storage tokens (DeepSeek, Qwen). These values go only to the site they belong to and are never stored by the Extension. When attachments have direct HTTPS URLs, the Extension attempts to download them without cross-origin credentials; session-gated or metadata-only items are recorded honestly in the report.
- On Gemini (`gemini.google.com`), Google AI Mode (`www.google.com`) and Antigravity (`antigravity.google.com` and its frame from `antigravity.static.usercontent.goog`), it reads the conversation shown on the page when you start an export or open the message list. Bulk DOM capture can also scan visible sidebar entries and open chats one by one in that tab. In Gemini and Antigravity it scrolls the chat so that older messages load. On these three it uses no login token and sends no requests of its own. Images in an answer are not downloaded. The Markdown file keeps their original address, so your Markdown viewer may load them from there.
- Optional site capture (Copilot, Google AI Studio, Poe, HuggingChat `/chat`, OpenRouter `/chat`, Kimi) uses Chrome's `optional_host_permissions` and requests access only for the single site you pick when you click "Grant & export open chat". It reads only visible DOM content; local JSON import (AI Studio / OpenRouter) converts files entirely offline in memory.
- Pattern-based masking (`Mask common secrets, emails and phones`) runs locally before export and disables attachments and gallery. It targets common email addresses, API keys/tokens (including Bearer/Basic headers and JSON tokens), and phone numbers; it does **not** detect names, addresses or arbitrary custom secrets, so always review output before sharing.
- Password-protected archives (`.csi`) are encrypted client-side in your browser using Web Crypto (AES-GCM with PBKDF2-derived key, random salt/IV, neutral filename). Your password is never saved or transmitted.
- It builds the files (including PDF, Word, EPUB, Notion packages, JSONL, Prompts, Code and ZIP) in your browser's memory and either downloads them to your computer or writes them only to a folder you choose. PDFs are created on the Extension's own page with your browser's print feature; nothing is sent to a server.
- The ChatGPT session token is read temporarily in memory and used only for `chatgpt.com` requests; it is never sent anywhere else and never stored.

**Stored locally on your device** (in `chrome.storage` and the Extension's IndexedDB, in your browser only):
- Your chosen formats and options, saved profiles, selection and retry IDs, the last 40 backup events (time, host and outcome), optional schedule configuration (interval, host, non-sensitive options — no tokens or passwords), and the on-page button preference.
- For incremental backups: the IDs and last-updated times of previously exported conversations, not their content. You can clear this with "Reset backup history" in the side panel.
- The browser handle of the folder you chose for "Save to a folder". The Extension writes to it only with your permission.
- Passwords, transcript bodies and authentication tokens are not saved in extension settings.
- Use **Clear history** to delete event records. Choose ZIP to stop folder writes. Removing the extension clears local extension settings and the stored folder handle. Delete downloaded files and any synced copies separately. Original conversations remain with the provider.

**Permissions:**
- `alarms`: runs optional scheduled backups from an already open, signed-in tab on a supported list site (ZIP only; no folder, PDF or password; opens no new tabs).
- `sidePanel`: the side panel UI.
- `scripting`: runs the export code in the tab of a supported site.
- `storage`: the local settings, profiles, history metadata, schedule config and incremental backup metadata above.
- `contextMenus`: the right-click menu on the supported sites.
- Site access (`host_permissions`) to `https://chatgpt.com/*`, `https://www.google.com/*`, `https://antigravity.google.com/*`, `https://antigravity.static.usercontent.goog/*`, `https://gemini.google.com/*`, `https://claude.ai/*`, `https://chat.deepseek.com/*`, `https://grok.com/*`, `https://x.com/*`, `https://chat.qwen.ai/*`, `https://chat.mistral.ai/*` and `https://www.perplexity.ai/*`. Chrome grants access per host, so the Google entry covers all of www.google.com; the Extension reads it only when you export an AI Mode page. Access to x.com is for Grok. A script adds the optional Download button on chatgpt.com at page load.
- Optional site access (`optional_host_permissions`), requested only on demand for the single site you choose: `https://copilot.microsoft.com/*`, `https://aistudio.google.com/*`, `https://poe.com/*`, `https://huggingface.co/chat/*`, `https://openrouter.ai/chat/*`, `https://kimi.moonshot.cn/*`, `https://kimi.com/*` and `https://www.kimi.com/*`. These grants are separate from attachment downloads.

**Third-party components:** KaTeX (MIT license) is bundled in the package for rendering math; nothing is loaded from the network.

**Network access**

The browser contacts the selected service and may request attachments from provider-supplied file hosts. Opening external links or remote images can contact the original hosts. GitHub Pages hosts the website, which stores theme and language preferences locally until site data is cleared.

**Affiliation:** The Extension is not affiliated with, endorsed by or sponsored by the owners of any supported site; product names are their trademarks. It relies on unofficial internal endpoints and page layouts, which may change.

**Changes:** This page will be updated if the policy changes.

**Contact**

Use [GitHub Issues](https://github.com/aselamt/chat-downloader-for-ai/issues) for general questions. Reports are public. Never post private files, chats, passwords or tokens.
