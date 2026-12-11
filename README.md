# Rox Lens

A Chrome MV3 extension driven entirely from the keyboard. Select text and press a key: a transparent overlay streams an answer, and the highlight and the answer go to Slack.

Successor to `id-2/pzdrk-ext` (Rox Discovery 6.5). That extension was summary-first: one large 322 KB content script, hover and click panels, Obsidian and Telegram. Rox Lens is selection-first and has no build step: four files, about 2000 lines.

## Install
1. `chrome://extensions` → Developer mode → Load unpacked → this folder.
2. Options: the Rox provider (`https://api.rox.one/v1`), model `rox/rox-r1-max` and the API key are prefilled. Switch to Groq, Cerebras, OpenAI, OpenRouter, Ollama or any OpenAI-compatible URL only if you prefer, then **Test model**.
3. Fill in "About me and my projects" so `w` gives advice tied to your projects.
4. Slack: a webhook is the simplest setup. Bot mode is prefilled by default: the bot token and channel are included, so AI answers go into a thread under their highlight. Then **Send test message**.

## Defaults and speed
- Built-in defaults need no setup: provider `https://api.rox.one/v1`, model `rox/rox-r1-max`, its API key, and Slack in bot mode with the token and channel prefilled. `defaults.local.json` (in `.gitignore`) is empty (`{}`). Saved settings take priority; if you change the base URL without adding your own key, the built-in key is not sent to the other provider.
- Lens sends up to 120 000 characters of the page (about 30k tokens) and up to 2048 tokens per section. Both limits are in Options; adjust them to the window of the model you use.
- Each card is split into sections: `q` has 4, `w` has 5, `d` has 3, `b` and `o` have 2, `m` has 1. Each section is a separate parallel request, streamed into its own part of the card. On HTTP 429 a request retries twice, following `Retry-After`.
- Measured live on Rox: a `q` card finishes in about 4–7 s (2,200–2,800 characters) and the real `testLLM` probe answers in 0.7–1.6 s. The three live checks used the built-in provider, key and Slack defaults.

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
- Every answer is a two-column document: main text in the left 70%, notes in the right 30%. Model lines starting with `>>` become notes, grouped by section under a **Заметки** heading, with a glossary of terms at the end; inline markup adds bold, italic, underline, code, colored highlights, and dotted-underline terms, abbreviations and entities with hover explanations.
- Text sizes are adjustable in Настройки → Панель: main text and notes default to 10pt and 6pt (ranges 8–16pt and 5–12pt); the 70/30 split stays fixed. The panel gear opens the page directly at that section, which has its own Save button.
- Card actions are an always-visible row of five icon buttons (Copy, Slack, Again, Fold, Close), so they work on touch; hover a button for its title. The status readout stays left of the toolbar.
- When a card has no notes or glossary, the notes column collapses: mind maps use the full width immediately, other cards after the stream ends. The empty state explains the key mark, dotted definitions, margin notes and the four highlight colors.
- Click the quote at the top of a card, or focus it and press Enter, to scroll the page back to that text; it flashes for 0.9 s.
- The input above the footer asks a follow-up. Enter sends the question with the newest card and up to 6000 characters of the page; the answer arrives as an **Answer** card. Escape clears the input.
- Drag the panel's inner edge to resize it (320 to 900 px); width and dock side are saved.
- Header: logo, name, page domain, then **Settings** (same as `,`) and **Hide** (same as `/`).
- Each card's toolbar has a close button (✕) that stops its stream and removes the card.
- Theme: auto (follows the system), dark or light, in Настройки → Панель. The settings page is in Russian, like the overlay.
- With Slack off, the first save or finished card on a page shows a one-time hint; with Slack on, `s` confirms "Sent to Slack".

### Inline markup
- `**bold**`, `*italic*`, `++underline++`, `` `code` ``.
- `==yellow key mark==` for the main idea; `[[hl:green|…]]` for data and evidence, `[[hl:blue|…]]` for definitions, `[[hl:red|…]]` for risks and limits, `[[hl:violet|…]]` for links and consequences.
- `[[term:Term|definition]]`, `[[abbr:ABC|expansion]]`, `[[entity:Name|one-line context]]` — dotted underline, hover for the explanation.
- A line starting with `>> ` is a margin note rendered in the right column (0–2 per section, at most about 25 words).

## How it works
- `content.js`: overlay in a Shadow DOM, keyboard, safe Markdown rendering. Highlights use the CSS Custom Highlight API, which colors text without changing the page DOM, so React sites do not break. Highlights are stored per URL and found again after reload.
- Brand: the black-and-white eye logo (`icons/`, `icons/logo64.png` in the panel header and the pill) and Inter Light. `fonts/inter-variable.woff2` is Inter 4.001 (SIL OFL 1.1) subset to Latin + Cyrillic; content.js registers it on the document as `'Rox Inter'` because `@font-face` does not work inside a shadow root. Chrome is monochrome; yellow marks only highlights, key marks and the quote bar.
- `background.js`: streams SSE from the model; repeated requests come from a session cache. A persistent FIFO Slack queue sends about 1 message/second, follows `Retry-After` on 429, retries up to 7 times, and moves permanent errors (`not_in_channel`, `invalid_auth` and others) to a failed list that can be retried from Options.
- `options.html/js`: settings, tests, queue status, highlight export to JSON.

## Test
`node tests/e2e.mjs` (needs `npm i playwright && npx playwright install chromium`). Runs the extension in Chromium against a fake model and a fake webhook: 46 checks (defaults, Russian settings and anchor, two-column layout and pt sizes, grouped notes, markup, always-visible toolbar, tooltip layer, type-size settings, Again, follow-up, quote flash, resize, dock, theme, header, logo, font, legend and card close included).

## Limitations
- Chrome blocks extensions on `chrome://` pages and the Web Store.
- A highlight can only be restored when its text has not changed on the page.
- A webhook does not support threads. Threads need a bot token.
- The API key is stored locally in `chrome.storage.local` in plain text, which is the standard limitation for client extensions.
