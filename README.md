# Rox Lens (v0.10.0)

Chrome MV3 extension without a build step (`Load unpacked` ready): full-page & subpage semantic extraction (incl. Shadow DOM & boilerplate deduplication), 6-stream synthesis with page-archetype analytical lenses (`<page_lens>`), cross-session `<related_knowledge>` linking, KV-prefix prompt caching, optional dual-model (`fastModel`) routing, priority-aware AIMD scheduler (`1..12` streams + `502/503/504` recovery), interactive Russian 3-block hover glossary with client auto-linker, BM25 middle-section full-bundle Q&A chat, zero-truncation Slack & IndexedDB Full Audit Log + offline KB search, and automatic Obsidian Knowledge Base sync with chat history.

## Install
1. Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select this repository folder.
2. Open **Настройки** (`,` over the panel or extension options):
   - Provider (`https://api.rox.one/v1`), model (`rox/rox-r1-max`), and Slack defaults are prefilled; switch to Groq, Cerebras, OpenAI, OpenRouter, Ollama, or any OpenAI-compatible URL if needed.
   - Fill in **Обо мне и моих проектах** so both `w` and every page's **Action Plan** tailor concrete steps to your projects.
3. **Obsidian sync setup** (choose one of two automatic zero-click modes in Settings → *Obsidian*):
   - **Silent Folder Sync (`chrome.downloads`, default):** saves notes silently without popups into `~/Downloads/RoxLens-Obsidian`. Link it once into your Obsidian Vault:
     ```bash
     ln -s ~/Downloads/RoxLens-Obsidian ~/Path/To/Your/Vault/RoxLens
     ```
     Then every visited page appears immediately inside Obsidian with no popups or extra clicks.
   - **Obsidian Local REST API:** enable the Local REST API plugin in Obsidian and configure URL (`http://127.0.0.1:27123`), Vault folder (`RoxLens`), and API key.

## Architecture (Zero Build Step, MV3 Classic Scripts)
- [`lib/shared.js`](lib/shared.js): shared `DEFAULTS`, unified `FORMATTING_GUIDE`, `MODES`, section-level `splitMarkdownSections` + BM25 + RU/EN stemming ranker preserving middle-section retrieval (`buildChatContext`), programmatic entity extractor with normalized deduplication, `signalMarkdown`-first `buildPageContext`, tolerant JSON glossary repair, and 3-block tooltip parser.
- [`lib/idb.js`](lib/idb.js): IndexedDB (`RoxLensDB`, `DB_VERSION = 3`, backed by `"unlimitedStorage"`) storing 100% raw pages (`pages`), instant-hydration page summaries (`pageSummaries`), 24h subpage cache (`subpages`), 100% untruncated `auditLog`, daily/domain `obsidianRecords`, offline full-text `searchKnowledgeBase`, cursor `exportAuditNDJSON`, `getStorageStats`, and automatic `pruneOldData`.
- [`lib/extractor.js`](lib/extractor.js):
  - `extractFullPageMarkdown` & `extractSignalMarkdown`: traverses the full semantic DOM including open **Shadow DOM** & same-origin `<iframe>` (closed `<details>`, inactive `[hidden]` tabs/accordions, `content-visibility: auto`, `<pre><code>` with language, GFM tables, nested lists, normalized absolute `[text](url)` links), strips chrome/nav noise in `signalMarkdown`, plus Next.js / RSC / JSON-LD SSR payload fallback.
  - `discoverSubpages` & `crawlSubpages`: discovers same-origin navigation links under the logical section prefix while stripping UTM/tracking params and filtering noise routes (`/login`, `/pricing`, etc.), deduplicates repeated header/footer boilerplate across subpages (`dedupeSubpageBoilerplate`), and crawls in a cached worker pool (`concurrency = 6`).
  - `extractAllUrlsAndEntities`: collects 100% of page + subpage URLs (categorized incl. `nav / chrome`) and merges programmatic entities with normalized LLM NER.
- [`lib/obsidian.js`](lib/obsidian.js): builds Obsidian notes (callouts before glossary footnotes), optional `obsidianSkipUnchanged` hash deduplication, appended chat Q&A history (`appendChatToObsidian`), domain/daily indexes, daily summaries, and Zettelkasten atomic notes via Local REST API (`PUT /vault/...`) or silent `chrome.downloads` with >1.5 MB `.source.md` splitting.
- [`background.js`](background.js): service worker running KV-prefix 3-message prompts with archetype `<page_lens>` and cross-session `<related_knowledge>`, `pickModel` dual-model (`fastModel`) routing, priority-aware multi-tab fair AIMD `llmScheduler` (`1–12` streams, section priorities, transient `502/503/504` & `429` retry + TTFT/peak telemetry), `Retry-After` queue, session cache (`v7`), IDB `pageSummaries` 0ms persistence, daily `chrome.alarms` storage pruning, zero-truncation Slack delivery, Full Audit Log, and automatic Obsidian saving.
- [`content.js`](content.js): isolated Shadow DOM overlay (`#rox-lens`, `document_end`) with compact `760px` (`62% / 38%`) `8.5pt / 7.5pt` two-column layout, free-screen dragging & floating bottom/corner resize (`panelHeight` clamped to viewport) with float dock toggle, per-domain auto-analysis toggle (`Авто` / `Вручную` / `Выкл`) & custom `skipHostsExtra`, sticky `.col.side` + live `.gloss-filter`, `.rx-sec-nav` section pills, `■ Стоп` abort button, clickable `Obsidian ✓ / ⚠️` status badge, GFM tables, task checkboxes, universal `.rx-code-copy` code copy buttons, auto-linker inside `<mark class="key">` with hyphen boundaries, two-stage 0ms IDB reload hydration (`из базы`), and multiline auto-grow `<textarea>` chat with quick prompt chips.

## 6-Stream Page Synthesis Pipeline
- **Stream 0 (JS, 0 ms):** Full-page Markdown extraction, background subpage crawl (`Страница + N разделов`), 100% URL collection, and initial programmatic Entities.
- **Stream 1:** `Главное, Архитектура и Следствия` (Executive TL;DR, structured essence/facts/architecture across page + subpages, second-order conclusions).
- **Stream 2:** `Вопросы и ответы (Q&A)` (5–8 key questions with concise answers + practical under-the-hood explanations).
- **Stream 3:** `Применение в проекте, Правила для агента и Памятка` (numbered Action Plan, 1–3 Zettelkasten atomic note candidates with 1-click `→ В отдельную заметку Obsidian`, copyable Agent Rules block, and numbered anchor checklist).
- **Stream 4:** `Что нового и Контент-пакет (X, Telegram, Блог)` (numbered new insights + copyable drafts for Twitter/X, Telegram, and Blog).
- **Stream 5:** `Глоссарий и Entities` (structured JSON glossary rendered in the right 30% column and auto-linked across left-column sections + categorized Entities merged into the bottom spoiler).

## Full-Context Chat & Card Pinning
- Follow-up chat defaults to the entire `PageBundle` (full main page up to `maxContextChars`, default 300,000 chars + subpage TOC + BM25-ranked subpages + page summary + tab chat history).
- Dry refusals («этого нет в представленном материале») are forbidden: answers ground in page facts first and seamlessly expand with expert architectural context when needed.
- Click **По карточке** on any card toolbar to pin chat to that card; clear the filter chip in 1 click.

## Zero-Truncation Logging (Slack + IndexedDB Full Audit Log)
- No `(truncated, see panel)` cutoffs anywhere.
- Long Slack messages automatically split into `[Часть 1/N]`…`[Часть N/N]` blocks (posted into `thread_ts` in bot mode or sequentially in webhook mode).
- Auto page summaries respect `sendAutoSummaries` and attach 100% raw page + subpages Markdown via Slack File Upload API (`files.getUploadURLExternal` / `files.completeUploadExternal`) with automatic multi-part thread fallback.
- Every generation saves 100% untruncated data to IndexedDB `auditLog` (exportable as JSON from Options) and optionally POSTs to `auditWebhookUrl`.

## Obsidian Vault Structure
```text
RoxLens/ (or Downloads/RoxLens-Obsidian/)
├── YYYY-MM-DD/
│   ├── _Daily_Index.md
│   ├── _Daily_Summary.md
│   └── <domain>/
│       ├── _Domain_Index.md
│       ├── <HH-mm>_<clean-url-slug>.md        # revisited same-day URLs update in place & increment visit_count
│       └── <HH-mm>_<clean-url-slug>.source.md # auto-split raw archive when combined note > 1.5 MB (chunked .source.partN.md in downloads mode)
└── Zettelkasten/
    └── YYYY-MM-DD_<note-slug>.md
```

### Entities & URLs JSON Schema (Spoiler & Exports)
```json
{
  "pageUrl": "https://example.com/docs/intro",
  "extractedAt": "2026-12-14T13:17:00.000Z",
  "subpages": [{ "url": "https://example.com/docs/arch", "title": "Architecture" }],
  "entities": [{ "name": "rox-one/rox-lens", "category": "Репозитории и проекты", "context": "..." }],
  "urls": [{ "url": "https://...", "text": "...", "category": "subpage / internal", "isInternal": true }]
}
```

## Unified Formatting Standard (`FORMATTING_GUIDE`)
Applied across all streams, chat, Slack logs, and Obsidian notes (also viewable via `? Разметка` in the overlay header and in Options):
- `==ключевой тезис==` — yellow key mark (main thesis/takeaway)
- `[[hl:green|...]]` (✅) — verified facts, metrics, evidence
- `[[hl:blue|...]]` (ℹ️) — definitions & architectural invariants
- `[[hl:red|...]]` (⚠️) — risks, limits, bottlenecks, trade-offs
- `[[hl:violet|...]]` (🔗) — links, causes & second-order consequences
- Dotted terms & abbreviations (`[[term:...|...]]`, `[[abbr:...|...]]`, `термин^[...]` in Obsidian) — Russian 3-block explanation: **Что это значит** · **Нахрена это нужно** · **Почему важно**
- `>> ...` / `> [!info]` — right 30% column margin notes & engineering glossary

## Hotkeys
Matched by physical `event.code` (works on both EN and RU layouts) and ignored inside inputs/editors:
- `/` or `Alt+Shift+L` — show/hide overlay
- `q` `w` `d` `b` `m` `o` — TL;DR, adopt, deep dive, breakdown, mind map, overview
- `s` — save highlight (on page or inside overlay) to Slack
- `j` `k` `c` `x` `,` `[` `]` — scroll, copy newest card, clear cards, settings, dock left/right (when pointer is over panel)

## Test
Requires `npm i` (`playwright`):
```bash
node tests/e2e.mjs
```
Runs Chromium with the unpacked extension against a local fake LLM, Slack webhook, Slack Bot API, Obsidian Local REST API, and Audit webhook server, verifying all checks (100+ assertions) covering compact `760px` (`62%/38%`) `8.5pt/7.5pt` layout, free-screen dragging of open panel & collapsed pill, 6-stream parallel + `<think>` telemetry, IndexedDB origin isolation, delayed subpage crawl sync, Obsidian footnote/highlight ordering + `onDeterminingFilename` + >1.5 MB `.source.md` split, extraction, SPA routes, auto-linker & 3-block tooltips, pointer-events & `.is-folded` clickability, zero-truncation Slack, Obsidian daily/domain sync + Zettelkasten + daily summary, full-context chat, and backward-compatible hotkeys/highlights/queue/retry/resize/font/theme flows.
