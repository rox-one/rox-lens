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
- While text is still selected, only the TL;DR section is prefetched, so `q` opens instantly; `q` then joins that job and streams the remaining sections. With prefetch off, selections stay on the page until you press a key — automatic page summaries are a separate switch and still send the page text on load when on.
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

Keys are matched by physical position (`event.code`), so they also work with the Russian layout. Keys are ignored while you type in fields. `keysRequirePanel` (Настройки → Панель) makes `q w d b m o s` work only while the panel is open — hidden-panel presses send nothing.

## Overlay
- Every answer is a two-column document: main text in the left 70%, notes in the right 30%. Model lines starting with `>>` become notes, grouped by section under a **Заметки** heading, with a glossary of terms at the end; inline markup adds bold, italic, underline, code, colored highlights, and dotted-underline terms, abbreviations and entities with hover explanations. When the card list narrows to container ≤480px (≈510px panel, the list loses 28px to padding) the columns stack into one; at container ≤420px (≈450px panel) the toolbar labels collapse to icons.
- Text sizes are adjustable in Настройки → Панель: main text and notes default to 10pt and 8pt (ranges 8–16pt and 7–12pt); the 70/30 split stays fixed. The panel gear opens the page directly at that section, which has its own Save button.
- Card actions are an always-visible row of labeled buttons (Copy, Slack, Again, Fold, Close), so they work on touch; hover a button for its title. The status readout stays left of the toolbar.
- Again regenerates the card in place: the same element resets and streams a fresh answer. If only some sections failed, only those retry; the good ones are kept.
- Automatic page summaries never pop the panel open: the pill gets a dot badge instead, and clicking it opens the Сводка страницы card. Auto summaries are never sent to Slack.
- TL;DR is exactly 2 sentences, and each section keeps a markup budget of at most 2 decorations, so cards stay scannable.
- When a card has no notes or glossary, the notes column collapses: mind maps use the full width immediately, other cards after the stream ends, so text does not jump mid-answer. The empty state explains the key mark, dotted definitions, margin notes and the four highlight colors.
- Click the quote at the top of a card, or focus it and press Enter, to scroll the page back to that text; it flashes for 0.9 s.
- The input above the footer asks a follow-up. Enter sends the question with the newest card and up to 6000 characters of the page; the answer arrives as an **Answer** card. Clicking any card retargets the input ("Отвечаю по карточке: …"). Escape clears the input.
- Drag the panel's inner edge to resize it (380 to 900 px); width and dock side are saved.
- Header: logo, name, page domain, then **Settings** (same as `,`) and **Hide** (same as `/`). The footer stays compact (hide, scroll, copy, clear); docking and settings are documented in the empty-state keys list.
- Each card's toolbar has a close button (✕) that stops its stream and removes the card.
- Theme: auto (follows the system), dark or light, in Настройки → Панель. The settings page is in Russian, like the overlay.
- With Slack off, the first save or finished card on a page shows a one-time hint; with Slack on, `s` confirms "Sent to Slack".

### Inline markup
- `**bold**`, `*italic*`, `++underline++`, `` `code` `` — at most 2 techniques per section total; `++underline++` at most once per card, only for a term just defined.
- `==yellow key mark==` only when the section has a single key phrase, otherwise skip it; `[[hl:green|…]]` for data and evidence, `[[hl:blue|…]]` for definitions, `[[hl:red|…]]` for risks and limits, `[[hl:violet|…]]` for links and consequences (one color per section).
- `[[term:Term|definition up to 12 words]]`, `[[abbr:ABC|expansion]]`, `[[entity:Name|one-line context]]` — dotted underline, hover for the explanation after a 250 ms delay; at most 3 `[[term]]` per card, never on common words.
- A line starting with `>> ` is a margin note rendered in the right column (0–1 per section, up to ~15 words, banned in page mode).

## How it works
- `content.js`: overlay in a Shadow DOM, keyboard, safe Markdown rendering. Highlights use the CSS Custom Highlight API, which colors text without changing the page DOM, so React sites do not break. Highlights are stored per URL and found again after reload by scored rare-word overlap, with a bounded observer (800 ms debounce, 30 s cap) catching late DOM from SPAs and lazy content.
- Brand: the black-and-white eye logo (`icons/`, `icons/logo64.png` in the panel header and the pill) and Inter Light. `fonts/inter-variable.woff2` is Inter 4.001 (SIL OFL 1.1) subset to Latin + Cyrillic; content.js registers it on the document as `'Rox Inter'` because `@font-face` does not work inside a shadow root. Chrome is monochrome; yellow marks only highlights, key marks and the quote bar.
- `background.js`: streams SSE from the model; repeated requests come from a session cache keyed on temperature, limits, provider and context, not just the text. A persistent FIFO Slack queue sends about 1 message/second, follows `Retry-After` on 429, retries up to 7 times, and moves permanent errors (`not_in_channel`, `invalid_auth` and others) to a failed list that can be retried from Options. An overlay whose highlight is still queued waits for its parent (deferred) instead of breaking thread order. Long messages are capped (45 blocks for overlays, 10 for highlights/snippets) with a "(truncated, see panel)" note. Slack messages render italic as _…_ and colored highlights with emoji tags: ✅ green facts, ℹ️ blue definitions, ⚠️ red risks, 🔗 violet links, 🔑 key phrase.
- `options.html/js`: settings, tests, a queue list with per-item drop (fixing the webhook and saving auto-flushes a paused queue), highlight export to JSON.

## Test
`node tests/e2e.mjs` (needs `npm i playwright && npx playwright install chromium`). Runs the extension in Chromium against a fake model and a fake webhook: 74 checks for v0.5.0 (defaults, Russian settings and anchor, two-column layout and pt sizes, grouped notes, markup, labeled toolbar, compact footer and keys, tooltip delay, type-size settings, narrow-panel stacking, service-worker unit checks, Again in place, auto-summary retry, partial retry, unresolvable-parent drop, follow-up and ask targeting, empty ask, full failure, width extremes, key gating, editor guard, quote flash, resize, dock, theme, header, logo, font, legend and card close, options queue pause/resume/drop, prefetch join included).

## Limitations
- Chrome blocks extensions on `chrome://` pages and the Web Store.
- A highlight can only be restored when its text has not changed on the page.
- A webhook does not support threads. Threads need a bot token.
- The API key is stored locally in `chrome.storage.local` in plain text, which is the standard limitation for client extensions.
