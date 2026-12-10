# Rox Lens

A Chrome MV3 extension driven entirely from the keyboard. Select text and press a key: a transparent overlay streams an answer, and the highlight and the answer go to Slack.

Successor to `id-2/pzdrk-ext` (Rox Discovery 6.5). That extension was summary-first: one large 322 KB content script, hover and click panels, Obsidian and Telegram. Rox Lens is selection-first and has no build step: four files, about 1700 lines.

## Install
1. `chrome://extensions` → Developer mode → Load unpacked → this folder.
2. Options: provider, model and API key (Groq, Cerebras, OpenAI, OpenRouter, Ollama, or any OpenAI-compatible URL), then **Test model**.
3. Fill in "About me and my projects" so `w` gives advice tied to your projects.
4. Slack: a webhook is the simplest setup. A bot token (`chat:write`) plus a channel ID puts AI answers in a thread under their highlight. Then **Send test message**.

## Defaults and speed
- `defaults.local.json` (in `.gitignore`) sets the default provider, key and model: Groq, `qwen/qwen3.8-27b`. Saved settings take priority; an empty key field falls back to this file.
- The model has a 131 072-token context and up to 16 384 output tokens (Groq `/models`). Lens sends up to 120 000 characters of the page (about 30k tokens) and up to 2048 tokens per section. Both limits are in Options.
- Each card is split into sections: `q` has 4, `w` has 5, `d` has 3, `b` and `o` have 2, `m` has 1. Each section is a separate parallel request, streamed into its own part of the card. On HTTP 429 a request retries twice, following `Retry-After`.
- Measured on live Groq: `q` shows its first text after 1.3 s and finishes in 2.8 s (2656 characters); `w` shows its first text after 0.5 s and finishes in 3.6 s (4646 characters).

## Keys
| Key | Action |
|---|---|
| `/` | show or hide the overlay (also `Alt+Shift+L`, the toolbar icon, the right-click menu) |
| `q` | highlight + TL;DR → explanation → examples → where it is useful |
| `w` | highlight + how to adopt it in my projects, first 30 minutes, how to extract value |
| `d` `b` `m` | deep dive, breakdown, mind map |
| `o` | overview of the page (overlay open, nothing selected) or of the selection |
| `s` | save the selection as a yellow highlight and send it to Slack (works on the page and inside the overlay) |
| `j` `k` `c` `x` `,` | scroll, copy the newest card, clear, settings (pointer over the panel) |
| `[` `]` | dock the panel left or right (pointer over the panel) |

Keys are matched by physical position (`event.code`), so they also work with the Russian layout. Keys are ignored while you type in fields.

## Overlay
- Card toolbar (hover or Tab into a card): **Copy** (Markdown), **Slack** (whole card as a thread reply to its highlight), **Again** (new answer, bypasses the cache and any prefetched job), **Fold**.
- Click the quote at the top of a card, or focus it and press Enter, to scroll the page back to that text; it flashes for 0.9 s.
- The input above the footer asks a follow-up. Enter sends the question with the newest card and up to 6000 characters of the page; the answer arrives as an **Answer** card. Escape clears the input.
- Drag the panel's inner edge to resize it (320 to 900 px); width and dock side are saved.
- Header: logo, name, page domain, then **Settings** (same as `,`) and **Hide** (same as `/`).
- Each card's toolbar has a close button (✕) that stops its stream and removes the card.
- Theme: auto (follows the system), dark or light, in Options → Overlay.
- With Slack off, the first save or finished card on a page shows a one-time hint; with Slack on, `s` confirms "Sent to Slack".

## How it works
- `content.js`: overlay in a Shadow DOM, keyboard, safe Markdown rendering. Highlights use the CSS Custom Highlight API, which colors text without changing the page DOM, so React sites do not break. Highlights are stored per URL and found again after reload.
- Brand: the black-and-white eye logo (`icons/`, `icons/logo64.png` in the panel header and the pill) and Inter Light. `fonts/inter-variable.woff2` is Inter 4.001 (SIL OFL 1.1) subset to Latin + Cyrillic; content.js registers it on the document as `'Rox Inter'` because `@font-face` does not work inside a shadow root. Chrome is monochrome; yellow marks only highlights, key marks and the quote bar.
- `background.js`: streams SSE from the model; repeated requests come from a session cache. A persistent FIFO Slack queue sends about 1 message/second, follows `Retry-After` on 429, retries up to 7 times, and moves permanent errors (`not_in_channel`, `invalid_auth` and others) to a failed list that can be retried from Options.
- `options.html/js`: settings, tests, queue status, highlight export to JSON.

## Test
`node tests/e2e.mjs` (needs `npm i playwright && npx playwright install chromium`). Runs the extension in Chromium against a fake model and a fake webhook: 31 checks (Again, follow-up, quote flash, resize, dock, theme, header, logo, font and card close included).

## Limitations
- Chrome blocks extensions on `chrome://` pages and the Web Store.
- A highlight can only be restored when its text has not changed on the page.
- A webhook does not support threads. Threads need a bot token.
- The API key is stored locally in `chrome.storage.local` in plain text, which is the standard limitation for client extensions.
