# End-to-End Tests (Mocked Sites)

These tests load the unpacked extension into headless Google Chrome / Chrome for Testing against local HTTPS mock versions of supported sites (`tools/e2e/server.py`, `tools/e2e/sites_mock.py`, `tools/e2e/fixtures/`). **No real accounts, live API calls, or personal data are used.**

## Browser Requirements

`Extensions.loadUnpacked` over CDP requires a full Chrome / Chrome for Testing binary (not `chrome-headless-shell`).

## Reproducible Run (Private Temp Dir & Alternate Port)

If port `8765` is already in use, pick another port (do not stop unrelated local services). Always keep the temporary TLS certificate, private key and Chrome profile in a private temp directory and clean it up afterward:

```bash
TMP_E2E="$(mktemp -d)"
CHROME_BIN="/Users/aselamt/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
"$CHROME_BIN" --version
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$TMP_E2E/key.pem" -out "$TMP_E2E/cert.pem" \
  -days 2 -subj "/CN=chatgpt.com" -addext "subjectAltName=DNS:chatgpt.com"
E2E_LANG=en python3 tools/e2e/server.py 18765 "$TMP_E2E" "$TMP_E2E/cert.pem" "$TMP_E2E/key.pem" &
SRV_PID=$!
trap 'kill "$SRV_PID" 2>/dev/null || true; rm -rf "$TMP_E2E"' EXIT
sleep 1
E2E_LANG=en E2E_PORT=18765 E2E_CDP_PORT=19340 node tools/e2e/extension.js "$CHROME_BIN" "$TMP_E2E"
E2E_PORT=18765 E2E_CDP_PORT=19341 node tools/e2e/archive.js "$CHROME_BIN" "$TMP_E2E"
```

## Suites

- `tools/e2e/extension.js`: full extension E2E across mocked ChatGPT, shared links, DOM fallback, folder/Obsidian merge, context menu, cancel flow, Google AI Mode, Antigravity cross-origin frame, Claude, DeepSeek, Grok (grok.com & x.com), Qwen, Mistral, Perplexity and Gemini.
- `tools/e2e/archive.js`: new-feature checks covering 10-language `[data-i18n]` parity (zero `data-tool`), privacy/masking/profile storage boundaries, `optional_host_permissions` opt-in state, offline archive CSP & search rendering, and bulk DOM `list()` scanning on mock pages.

## Live-Account Boundaries

Automated suites verify mock HTML/API shapes and local offline processing only. Live-site endpoints, DOM layouts, authentication tokens and attachment URL behavior for non-ChatGPT and optional candidate sites must be checked manually against the live sites by the user.
