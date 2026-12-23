# Privacy Policy

**Last updated:** 2026-12-23

**Chat Downloader for AI** (the "Extension") lets you save your ChatGPT, Google AI Mode and Antigravity conversations to your own device.

**Data we collect:** None. As the developer we do not collect, store, sell or share any data about you or your usage. There is no analytics, advertising, tracking or remote server.

**What the Extension does:**
- Its UI opens in the browser side panel. The export code runs in the open `chatgpt.com` tab only when you start an action: the Download button, the on-page "Download" button, the right-click menu, or opening a list.
- It fetches your conversation and attachments through your browser, using the account you are already signed in to. Requests go to `chatgpt.com` and to the download URLs ChatGPT provides for attachments. They go directly from your browser to ChatGPT and never pass through any server of ours.
- On Google AI Mode (`www.google.com`) and Antigravity (`antigravity.google.com` and its frame from `antigravity.static.usercontent.goog`), it reads the conversation shown on the page when you start an export or open the message or chat list. For "All chats" and "Choose chats" it reads the history list on the page and opens the chats one after the other in that tab (by clicking them in Antigravity, by their address in AI Mode). In Antigravity it scrolls the chat and the sidebar so that older entries load. It uses no login token and sends no requests of its own to these sites. Images in an answer are not downloaded. The Markdown file keeps their original address, so your Markdown viewer may load them from there.
- It builds the files (including PDF, Word and ZIP) in your browser's memory and either downloads them to your computer or writes them only to a folder you choose. PDFs are created on the Extension's own page with your browser's print feature; nothing is sent to a server.
- The session token is used only for `chatgpt.com` requests; it is never sent anywhere else and never stored.

**Stored locally on your device** (in `chrome.storage` and the Extension's IndexedDB, in your browser only):
- Your chosen formats and options, and the on-page button preference.
- For incremental backups: the IDs and last-updated times of previously exported conversations, not their content. You can clear this with "Reset backup history" in the side panel.
- The browser handle of the folder you chose for "Save to a folder". The Extension writes to it only with your permission.

**Permissions:**
- `sidePanel`: the side panel UI.
- `scripting`: runs the export code in the tab of a supported site.
- `storage`: the local settings above.
- `contextMenus`: the right-click menu on the supported sites.
- Site access to `https://chatgpt.com/*`, `https://www.google.com/*`, `https://antigravity.google.com/*` and `https://antigravity.static.usercontent.goog/*`. Chrome grants access per host, so the Google entry covers all of www.google.com; the Extension reads it only when you export an AI Mode page. The only script that runs without an action from you is on chatgpt.com, where it adds the optional "Download" button to the chat header. The Extension accesses no other site.

**Third-party components:** KaTeX (MIT license) is bundled in the package for rendering math; nothing is loaded from the network.

**Third parties:** No data is shared. What you do with the downloaded files (your conversations) is your responsibility.

**Affiliation:** The Extension is not affiliated with, endorsed by or sponsored by OpenAI or Google. "ChatGPT" is a trademark of OpenAI; "Google" and "Antigravity" are trademarks of Google. The Extension relies on ChatGPT's unofficial internal endpoints and on the page layout of the Google sites, which may change.

**Changes:** This page will be updated if the policy changes.

**Contact:** For questions and issues, open an issue at https://github.com/aselamt/chat-downloader-for-ai/issues
