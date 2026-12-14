import { chromium } from 'playwright';
import http from 'node:http';

const EXT = new URL('..', import.meta.url).pathname;
const OUT = new URL('.', import.meta.url).pathname;
const hooks = [];
const slackBotCalls = [];
const llmCalls = [];
const obsidianWrites = [];
const auditPosts = [];
let failSlackFileUpload = false;
let slackTsSeq = 1000;

const ANSWER = '<think>hidden</think>## TL;DR\nCaching keeps **hot data** close: ++a cache is a faster copy of slow data++.\n==Latency drops== and [[abbr:TTL|time to live]] bounds *freshness*. A [[term:cache entry|stored value plus its expiry]] lives in [[entity:Redis|in-memory store]] and [[term:Redis|in-memory store]] behind `GET /users`. Plain [[term:latency]] stays plain.\n>> Margin note: TTL is the number of seconds a value stays valid.\n[[hl:green|Measured: 40 ms instead of 400 ms]]\n## Examples\n- Redis in front of Postgres\n  - TTL 60s\n- CDN for images\n';

const PAGE_S0 = '### Executive TL;DR\n==Система использует SSE и CRDT для синхронизации без конфликтов.==\n\n### Суть, архитектура и факты\n- [[hl:green|Задержка < 15 мс]] при передаче через SSE и слиянии CRDT.\n- [[hl:blue|Инвариант]]: состояние сходится детерминированно.\n>> [Архитектура]: CRDT устраняет необходимость центральной блокировки.\n\n### Что из этого следует (Выводы второго порядка)\n1. [[hl:violet|Офлайн-работа становится нативной.]]';
const PAGE_S1 = '1. **Как работает синхронизация?**\n   - **Краткий точный ответ:** Через SSE и CRDT без координатора.\n   - **Практическое пояснение:** Клиенты обмениваются дельтами состояний.';
const PAGE_S2 = '### 1. Как применить в моём проекте (Action Plan)\n1. Внедрить локальный индекс в `lib/idb.js`.\n\n### 2. Кандидаты в отдельные атомарные заметки (Zettelkasten)\n- **Заметка: «Паттерн локального CRDT-индекса»** — самодостаточная идея для хранения состояния без сервера.\n\n### 3. Правила, памятки и принципы для работы с AI-агентом (Agent Rules / Skills)\n```markdown\n- Всегда хранить полный raw markdown в IndexedDB.\n```\n\n### 4. Что важно запомнить и повторить в будущем (Памятка / Якоря)\n1. Проверяйте сходимость после перезапуска.';
const PAGE_S3 = '### 1. Что нового выяснилось (Новые знания / Инсайты)\n1. Потоковый SSE можно объединить с локальным кешем.\n\n### 2. Контент-идеи и готовые заготовки для публикаций\n#### Twitter / X\n```text\nПочему CRDT + SSE меняют UX локальных расширений.\n```\n#### Telegram-канал\n```text\nРазбор архитектуры: как держать 100% контекста локально.\n```\n#### Блог / Статья\n- **Угол подачи и заголовок:** Архитектура локальных знаний.';
const PAGE_S4 = '```json\n' + JSON.stringify({
  glossary: [
    {
      term: 'SSE',
      kind: 'abbr',
      what: 'Server-Sent Events — однонаправленный поток событий от сервера к браузеру поверх HTTP.',
      whyNeed: 'Чтобы стримить ответы модели токен за токеном без WebSocket.',
      whyImportant: 'Уменьшает задержку первого байта и упрощает ретраи.'
    },
    {
      term: 'CRDT',
      kind: 'abbr',
      what: 'Conflict-free Replicated Data Type — структура данных, которая сама разрешает конфликты слияния.',
      whyNeed: 'Чтобы несколько вкладок или устройств редактировали данные без блокировок.',
      whyImportant: 'Гарантирует eventual consistency без центрального арбитра.'
    }
  ],
  entities: [
    { name: 'Rox Lens', category: 'Репозитории и проекты', context: 'Расширение Chrome для глубокого анализа страниц' },
    { name: 'IndexedDB', category: 'Технологии и фреймворки', context: 'Браузерное хранилище для полного текста и логов' }
  ]
}, null, 2) + '\n```';

let failScope = '';

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'PUT' && u.pathname.startsWith('/vault/')) {
      obsidianWrites.push({
        path: decodeURIComponent(u.pathname.slice('/vault/'.length)),
        body,
        auth: req.headers.authorization || ''
      });
      res.statusCode = 204;
      return res.end();
    }
    if (u.pathname === '/audit') {
      auditPosts.push(JSON.parse(body));
      return res.end('ok');
    }
    if (u.pathname === '/page') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Test page</title></head><body>
        <button id="page-btn" onclick="window.__pageBtnClicks=(window.__pageBtnClicks||0)+1" style="position:fixed;right:40px;top:160px;z-index:1;padding:8px 12px;">Page Action</button>
        <article>
          <p id="p">Caching stores frequently used data in fast memory so repeated reads avoid slow storage.</p>
          <input id="i">
          <details><summary>Hidden Section</summary><p>HIDDEN_DETAIL_XYZ secret block inside closed details</p></details>
          <div role="tabpanel" hidden><p>TAB_CONTENT_ABC inactive tab body</p></div>
          <pre class="language-ts"><code>const cacheTtl: number = 60;</code></pre>
          <table><tr><th>Metric</th><th>Value</th></tr><tr><td>Latency</td><td>12ms</td></tr></table>
        </article>
      </body></html>`);
    }
    if (u.pathname === '/article') {
      const para = '<p>Caching stores frequently used data in fast memory so repeated reads avoid slow storage. A cache trades freshness for speed, so every entry needs an expiry rule and an invalidation path.</p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Article page</title></head><body><article>${para.repeat(12)}</article></body></html>`);
    }
    if (u.pathname === '/docs/intro') {
      const para = '<p>This system relies on SSE streaming and CRDT state convergence for local-first browser extensions. Every page is indexed locally with full Markdown and entities.</p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Docs Intro</title></head><body>
        <nav aria-label="Docs sidebar">
          <a href="/docs/intro">Intro</a>
          <a href="/docs/arch">Architecture</a>
          <a href="/docs/api">API Reference</a>
        </nav>
        <main>
          <h1>Docs Intro</h1>
          ${para.repeat(12)}
          <p>Plain text raw reference URL: https://raw-url.example.org/spec for crawler coverage.</p>
          <p>Source code at <a href="https://github.com/rox-one/rox-lens">rox-one/rox-lens</a> and docs at <a href="https://docs.example.com/guide">Guide</a>.</p>
        </main>
      </body></html>`);
    }
    if (u.pathname === '/docs/arch') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Docs Architecture</title></head><body><main><h1>Architecture</h1><p>ARCH_SUBPAGE_TOKEN describes how IndexedDB and Service Workers coordinate subpages.</p><a href="https://example.com/arch-spec">Arch Spec</a></main></body></html>`);
    }
    if (u.pathname === '/docs/api') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Docs API</title></head><body><main><h1>API</h1><p>API_SUBPAGE_TOKEN exposes REST PUT endpoints and JSON export formats.</p></main></body></html>`);
    }
    if (u.pathname === '/longpage') {
      const chunkText = '<p>Long technical specification paragraph about distributed consensus, Raft leader election, WAL snapshots, and memory compaction. </p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Long Page</title></head><body><main>${chunkText.repeat(130)}<p>TAIL_UNIQUE_TOKEN_999</p></main></body></html>`);
    }
    if (u.pathname === '/spa') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>SPA Home</title></head><body><main id="app"><p>SPA_ROUTE_1_TOKEN initial view</p><button id="go-spa" onclick="history.pushState({}, '', '/spa/step2'); document.getElementById('app').innerHTML='<p>SPA_ROUTE_2_TOKEN updated view after pushState</p>';">Go Step 2</button></main></body></html>`);
    }
    if (u.pathname === '/fail') {
      failScope = u.searchParams.has('off') ? '' : (u.searchParams.get('scope') || '');
      return res.end('ok');
    }
    if (u.pathname === '/v1/chat/completions') {
      const parsed = JSON.parse(body);
      llmCalls.push(parsed);
      if (failScope && body.includes(failScope)) { res.statusCode = 500; return res.end('scoped failure'); }
      const sys = parsed.messages?.[0]?.content || '';
      let replyText = ANSWER;
      if (sys.includes('ТОЛЬКО раздел «Главное, Архитектура и Следствия»')) replyText = PAGE_S0;
      else if (sys.includes('ТОЛЬКО раздел «Вопросы и ответы (Q&A)»')) replyText = PAGE_S1;
      else if (sys.includes('ТОЛЬКО раздел «Применение в проекте, Правила для агента и Памятка»')) replyText = PAGE_S2;
      else if (sys.includes('ТОЛЬКО раздел «Что нового и Контент-пакет (X, Telegram, Блог)»')) replyText = PAGE_S3;
      else if (sys.includes('ТОЛЬКО раздел «Глоссарий и Entities»')) replyText = PAGE_S4;
      else if (sys.includes('Саммари') || body.includes('<daily_index>')) replyText = '### Главное за день\n==Изучены документы по SSE и CRDT.==';

      res.setHeader('Content-Type', 'text/event-stream');
      for (const piece of replyText.match(/[\s\S]{1,24}/g) || [replyText]) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 10));
      }
      return res.end('data: [DONE]\n\n');
    }
    if (u.pathname === '/hook') { hooks.push(JSON.parse(body)); return res.end('ok'); }
    if (u.pathname === '/slack-api/chat.postMessage') {
      const payload = JSON.parse(body);
      const ts = `${++slackTsSeq}.000100`;
      slackBotCalls.push({ op: 'postMessage', ts, payload });
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: true, ts }));
    }
    if (u.pathname === '/slack-api/files.getUploadURLExternal') {
      res.setHeader('Content-Type', 'application/json');
      if (failSlackFileUpload) return res.end(JSON.stringify({ ok: false, error: 'missing_scope' }));
      const fid = `F${++slackTsSeq}`;
      slackBotCalls.push({ op: 'getUploadURLExternal', fid, body });
      return res.end(JSON.stringify({ ok: true, upload_url: `${BASE}/slack-upload/${fid}`, file_id: fid }));
    }
    if (u.pathname.startsWith('/slack-upload/')) {
      slackBotCalls.push({ op: 'uploadBytes', path: u.pathname, len: body.length, hasRaw: body.includes('ARCH_SUBPAGE_TOKEN') || body.length > 0 });
      return res.end('ok');
    }
    if (u.pathname === '/slack-api/files.completeUploadExternal') {
      const payload = JSON.parse(body);
      slackBotCalls.push({ op: 'completeUploadExternal', payload });
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: true, files: payload.files }));
    }
    res.statusCode = 404;
    res.end();
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

const results = [];
const check = (name, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`); };
const waitFor = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
});
try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const defaults = await sw.evaluate(() => getSettings());
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());

  check('defaults: Rox provider/model/key, Slack bot/channel, 300k context, 5 parallel streams, Obsidian defaults',
    defaults.baseUrl === 'https://api.rox.one/v1' && defaults.model === 'rox/rox-r1-max' &&
    /^rox-api-key-\w{20,}/.test(defaults.apiKey) && defaults.slackMode === 'bot' &&
    /^xoxb-\d+-\d+-/.test(defaults.slackToken) && defaults.slackChannel === 'C0CRCNG261K' &&
    defaults.maxContextChars === 300000 && defaults.maxParallelStreams === 5 && defaults.obsidianEnabled === true,
    `base=${defaults.baseUrl} maxCtx=${defaults.maxContextChars} streams=${defaults.maxParallelStreams} obs=${defaults.obsidianMode}`);

  check('manifest 0.6.0 includes unlimitedStorage, downloads and api.rox.one',
    manifest.version === '0.6.0' && manifest.permissions.includes('unlimitedStorage') &&
    manifest.permissions.includes('downloads') && manifest.host_permissions.includes('https://api.rox.one/*'),
    manifest.version);

  const extId = await sw.evaluate(() => chrome.runtime.id);
  const opt = await ctx.newPage();
  await opt.goto(`chrome-extension://${extId}/options.html`);
  const prefill = await opt.evaluate(async () => {
    for (let i = 0; i < 60 && !document.getElementById('baseUrl').value; i++) await new Promise((r) => setTimeout(r, 50));
    const v = (id) => document.getElementById(id)?.value || '';
    return {
      preset: v('preset'), baseUrl: v('baseUrl'), model: v('model'), key: v('apiKey'),
      slackMode: v('slackMode'), token: v('slackToken'), channel: v('slackChannel'),
      lang: document.documentElement.lang,
      overlay: document.getElementById('overlay')?.textContent || '',
      saveOverlay: !!document.getElementById('saveOverlay'),
      obsidianSection: !!document.getElementById('obsidian'),
      symlinkHint: document.body.textContent.includes('ln -s ~/Downloads/RoxLens-Obsidian'),
      crawlingSection: !!document.getElementById('crawling'),
      formattingGuide: !!document.getElementById('formatting-guide'),
      exportAuditBtn: !!document.getElementById('exportAuditLog'),
      buildDailyBtn: !!document.getElementById('buildDailySummary'),
      copySymlinkBtn: !!document.getElementById('copySymlink'),
      symlinkCmd: document.getElementById('symlinkCmd')?.textContent || ''
    };
  });
  await opt.screenshot({ path: `${OUT}/options.png` });
  await opt.close();

  check('options page prefills Rox/Slack and displays Obsidian, Subpages, Audit, Formatting Guide & symlink copy',
    prefill.preset === 'https://api.rox.one/v1' && prefill.baseUrl === 'https://api.rox.one/v1' &&
    prefill.lang === 'ru' && prefill.saveOverlay && prefill.obsidianSection && prefill.symlinkHint &&
    prefill.crawlingSection && prefill.formattingGuide && prefill.exportAuditBtn && prefill.buildDailyBtn &&
    prefill.copySymlinkBtn && prefill.symlinkCmd.includes('ln -s ~/Downloads/RoxLens-Obsidian'),
    JSON.stringify({ symlink: prefill.symlinkHint, copyBtn: prefill.copySymlinkBtn, cmd: prefill.symlinkCmd }));

  await sw.evaluate((base) => chrome.storage.local.set({
    settings: {
      baseUrl: `${base}/v1`, apiKey: 'test', model: 'm',
      slackMode: 'webhook', slackWebhook: `${base}/hook`,
      obsidianEnabled: false
    }
  }), BASE);

  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  let lensCtx = null;
  cdp.on('Runtime.executionContextCreated', ({ context: c }) => {
    if (c.auxData?.type === 'isolated' && (c.name === 'Rox Lens' || c.origin?.startsWith('chrome-extension://'))) lensCtx = c.id;
  });
  cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => { if (executionContextId === lensCtx) lensCtx = null; });
  cdp.on('Runtime.executionContextsCleared', () => { lensCtx = null; });
  await cdp.send('Runtime.enable');
  await page.goto(`${BASE}/page`);
  await page.waitForTimeout(500);

  const isolated = async (expr) => {
    if (!(await waitFor(() => lensCtx !== null, 5000))) throw new Error('Lens isolated world not found');
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      expression: `(() => { const r = window.__lensRoot; return ${expr}; })()`,
      contextId: lensCtx, returnByValue: true, awaitPromise: true
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const shadow = isolated;
  const trustedKey = async (key, code, vk) => {
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code, text: type === 'keyDown' ? key : undefined, windowsVirtualKeyCode: vk });
  };
  const center = (sel) => shadow(`(() => { const b = r.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  const newestDone = () => shadow(`/s(?: · Obsidian ✓)?$/.test(r.querySelector('.card .status')?.textContent || '')`);
  const storedSettings = () => sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings || {});

  // 1. Pointer-events isolation: page button under right overlay area must be clickable when panel is hidden
  await page.click('#page-btn');
  const pageClicks1 = await page.evaluate(() => window.__pageBtnClicks || 0);
  check('UI pointer-events: hidden overlay does not block clicks on underlying page buttons', pageClicks1 === 1, `clicks=${pageClicks1}`);

  // 2. Full-page extractor captures closed <details>, hidden tabpanel, code language, table, and stores 100% in IDB
  const extractedPage = await isolated(`RoxLensExtractor.extractFullPageMarkdown(document, location.href)`);
  const idbSavedPage = await sw.evaluate(async (url) => (await RoxLensIDB.getPage(url))?.markdown || '', `${BASE}/page`);
  check('full-page extraction captures closed <details>, hidden tabpanel, TS code block and GFM table into IDB',
    extractedPage.includes('HIDDEN_DETAIL_XYZ') && extractedPage.includes('TAB_CONTENT_ABC') &&
    extractedPage.includes('```ts') && extractedPage.includes('| Metric | Value |') &&
    idbSavedPage.includes('HIDDEN_DETAIL_XYZ'),
    `len=${extractedPage.length} idbLen=${idbSavedPage.length}`);

  // 3. q on page selection
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 47); });
  await page.keyboard.press('q');
  const done = await waitFor(() => shadow(`r && /s$|из кэша/.test(r.querySelector('.status')?.textContent || '')`));
  check('q streams a card to done', done, await shadow(`r?.querySelector('.status')?.textContent`));
  const html = await shadow(`r?.querySelector('.body')?.innerHTML || ''`);
  const uiHeads = ['TL;DR', 'Что это значит', 'Примеры', 'Где пригодится'].every((t) => html.includes(`<h4>${t}</h4>`));
  check('markdown rendered with 4 section headings + nested list',
    uiHeads && (html.match(/<h4>TL;DR<\/h4>/g) || []).length === 1 && /<h4>Examples<\/h4>/.test(html) && /<ul><li>Redis[^]*<ul><li>TTL/.test(html), html.slice(0, 160));
  check('think tags stripped', !/hidden/.test(html));

  // 4. Two-column document, pt sizes, toolbar & fold isolation
  const layout = await shadow(`(() => {
    const c = r.querySelector('.card .body .cols'), m = c.querySelector('.col.main'), s = c.querySelector('.col.side');
    const cs = (el) => getComputedStyle(el);
    const widths = cs(c).gridTemplateColumns.split(' ').map(parseFloat);
    return {
      ratio: widths[0] / (widths[0] + widths[1]),
      mainFont: cs(m).fontSize, sideFont: cs(s).fontSize,
      notes: s.querySelectorAll('.note').length, gloss: s.querySelectorAll('.gloss dt').length,
      glossNames: [...s.querySelectorAll('.gloss dt')].map((d) => d.textContent),
      strong: m.querySelectorAll('strong').length, em: m.querySelectorAll('em').length,
      u: m.querySelectorAll('u').length, code: m.querySelectorAll('code').length,
      green: m.querySelectorAll('.hl-green').length, key: m.querySelectorAll('mark.key').length,
      term: m.querySelectorAll('.term[data-tip]').length, abbr: m.querySelectorAll('abbr[data-tip]').length,
      ent: m.querySelectorAll('.ent[data-tip]').length, sideHeads: s.querySelectorAll('h4').length,
      notesH: s.querySelector('.notes-h')?.textContent || '', noteTags: s.querySelectorAll('.note-tag').length,
      toolbar: (() => { const t = r.querySelector('.card .tools'), tcs = getComputedStyle(t);
        return { opacity: tcs.opacity, events: tcs.pointerEvents, zIndex: tcs.zIndex, buttons: t.querySelectorAll('button').length,
          labels: [...t.querySelectorAll('button span')].map((x) => getComputedStyle(x).display) }; })(),
      statusTransform: getComputedStyle(r.querySelector('.card .status')).textTransform,
      plainTerm: (() => { const t = r.querySelector('.card .term:not([data-tip])'); return t ? getComputedStyle(t).borderBottomStyle : null; })()
    };
  })()`);
  check('70/30 two columns with 10pt main and 8pt notes',
    Math.abs(layout.ratio - 0.7) < 0.02 && layout.mainFont === '13.3333px' && layout.sideFont === '10.6667px' && layout.sideHeads === 0,
    JSON.stringify(layout));
  check('margin notes and glossary fill the right column',
    layout.notes === 1 && /Margin note: TTL/.test(await shadow(`r.querySelector('.card .side .note')?.textContent || ''`)) && layout.gloss >= 2 &&
    layout.notesH === 'Заметки' && layout.noteTags >= 1 && new Set(layout.glossNames).size === layout.glossNames.length,
    `notes=${layout.notes} gloss=${layout.gloss}`);
  check('card toolbar is a visible labeled row (z-index: 30, 7 buttons); status stays lowercase',
    parseFloat(layout.toolbar.opacity) >= 0.8 && layout.toolbar.events === 'auto' &&
    layout.toolbar.zIndex === '30' && layout.toolbar.buttons === 7 && layout.statusTransform === 'none',
    JSON.stringify(layout.toolbar));
  check('a definition-less term has no fake dotted affordance', layout.plainTerm === 'none', String(layout.plainTerm));
  check('rich formatting: bold, italic, underline, code, colored highlight, key mark',
    layout.strong > 0 && layout.em > 0 && layout.u > 0 && layout.code > 0 && layout.green > 0 && layout.key > 0);
  check('tooltip carriers: term, abbr and entity', layout.term > 0 && layout.abbr > 0 && layout.ent > 0);

  // 5. Card fold (.is-folded): hides .rx-card-body cleanly and keeps toolbar 100% clickable
  const foldBtn = await center('.card .tools [data-act=fold]');
  await page.mouse.click(foldBtn.x, foldBtn.y);
  const foldedState = await shadow(`({ folded: r.querySelector('.card').classList.contains('is-folded'), bodyDisp: getComputedStyle(r.querySelector('.card .rx-card-body')).display })`);
  const unfoldBtn = await center('.card .tools [data-act=fold]');
  await page.mouse.click(unfoldBtn.x, unfoldBtn.y);
  const unfoldedState = await shadow(`({ folded: r.querySelector('.card').classList.contains('is-folded'), bodyDisp: getComputedStyle(r.querySelector('.card .rx-card-body')).display })`);
  check('card fold toggles .is-folded, hides body via display:none, and toolbar remains clickable',
    foldedState.folded && foldedState.bodyDisp === 'none' && !unfoldedState.folded && unfoldedState.bodyDisp !== 'none',
    JSON.stringify({ foldedState, unfoldedState }));

  // 6. ? Разметка formatting legend popover
  const legendBtn = await center('.hbtn-txt[data-act=legend]');
  await page.mouse.click(legendBtn.x, legendBtn.y);
  const legendPopOn = await shadow(`r.querySelector('.legend-pop').classList.contains('on') && r.querySelector('.legend-pop').textContent.includes('Жёлтый маркер')`);
  await page.mouse.click(legendBtn.x, legendBtn.y);
  const legendPopOff = await shadow(`!r.querySelector('.legend-pop').classList.contains('on')`);
  check('header ? Разметка toggles formatting legend popover', legendPopOn && legendPopOff);

  // 7. Tooltip delay & hover
  const tipAt = await shadow(`(() => { const b = r.querySelector('.card .term[data-tip]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  await page.mouse.move(tipAt.x, tipAt.y);
  const tipEarly = await shadow(`r.querySelector('#lens-tip').classList.contains('on')`);
  const tipShown = await waitFor(() => shadow(`(() => { const t = r.querySelector('#lens-tip'); return t.classList.contains('on') && t.textContent.length > 0; })()`), 2000);
  const tip = await shadow(`(() => { const t = r.querySelector('#lens-tip'); return { text: t.textContent, fixed: getComputedStyle(t).position }; })()`);
  await page.mouse.move(8, 8);
  const tipHidden = await waitFor(() => shadow(`!r.querySelector('#lens-tip').classList.contains('on')`), 2000);
  check('hovering a term shows fixed tooltip after delay and hides on leave',
    !tipEarly && tipShown && tipHidden && tip.fixed === 'fixed' && /stored value plus its expiry/.test(tip.text));
  check('page highlight added', await page.evaluate(() => CSS.highlights.get('lens-hl')?.size === 1));

  // 8. Branding, logo, Rox Inter, LLM prompt & Slack
  const head = await shadow(`(() => { const h = r.querySelector('header'); return { brand: h.querySelector('.brand')?.textContent, host: h.querySelector('.host')?.textContent,
    btns: [...h.querySelectorAll('.hbtn')].map((b) => b.getAttribute('aria-label')) }; })()`);
  check('header shows "Rox Lens", domain and 2 icon buttons',
    head.brand === 'Rox Lens' && head.host === '127.0.0.1' && head.btns.join('|') === 'Настройки|Скрыть панель', JSON.stringify(head));
  const logoOk = await waitFor(() => shadow(`(() => { const i = r.querySelector('header img.logo'); const p = r.querySelector('.pill img.logo');
    return !!i && i.src.startsWith('chrome-extension://') && i.complete && i.naturalWidth > 0 && !!p && p.src === i.src; })()`), 3000);
  check('logo <img> loads from extension URL', logoOk);
  const fontMain = await waitFor(() => page.evaluate(() => document.fonts.check('300 16px "Rox Inter"') &&
    [...document.fonts].some((f) => f.family.replace(/["']/g, '') === 'Rox Inter' && f.status === 'loaded')), 4000);
  check('Rox Inter font loaded', fontMain);
  check('q runs 4 parallel section requests with unified formatting guide',
    llmCalls.length === 4 && llmCalls.every((c) => /СТАНДАРТ ФОРМАТИРОВАНИЯ/.test(c.messages[0].content) && /Пиши только на языке: русский/.test(c.messages[0].content)));

  await waitFor(() => hooks.length >= 2);
  check('slack: highlight then overlay', hooks[0]?.text?.startsWith('Highlight') && hooks[1]?.text?.startsWith('TL;DR'));

  // s inside overlay
  await isolated(`(() => { const li = r.querySelector('.body li').firstChild; getSelection().setBaseAndExtent(li, 0, li, 5); return true; })()`);
  await page.keyboard.press('s');
  await waitFor(() => hooks.length >= 3);
  check('s in overlay sends snippet', hooks[2]?.text?.startsWith('Saved: Redis'));
  check('overlay snippet colored', await page.evaluate(() => CSS.highlights.get('lens-snip')?.size === 1));

  // same selection cached
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 47); });
  await page.keyboard.press('q');
  await waitFor(() => shadow(`r.querySelectorAll('.card').length === 2`));
  await page.waitForTimeout(400);
  check('second identical request cached', llmCalls.length === 4 && (await shadow(`r.querySelector('.status').textContent`)) === 'из кэша');

  // typing guard
  await page.click('#i');
  await page.keyboard.type('q/');
  check('keys ignored while typing', (await page.inputValue('#i')) === 'q/' && llmCalls.length === 4);
  await page.evaluate(() => document.activeElement.blur());

  // overview o
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.keyboard.press('o');
  await waitFor(() => llmCalls.length === 6);
  await waitFor(newestDone);
  check('o makes page overview in 2 parallel sections', llmCalls.length === 6);

  // toggle /
  await page.keyboard.press('/');
  check('/ hides overlay', !(await shadow(`r.querySelector('.panel').classList.contains('on')`)));
  await page.keyboard.press('/');
  check('/ shows overlay', await shadow(`r.querySelector('.panel').classList.contains('on')`));

  // reload restore
  await page.reload();
  const restored = await waitFor(() => page.evaluate(() => CSS.highlights.get('lens-hl')?.size >= 1), 4000);
  check('highlight restored after reload', restored);

  // Russian layout KeyQ
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 48, p, 80); });
  await trustedKey('й', 'KeyQ', 81);
  check('works on Russian layout (code KeyQ)', await waitFor(() => llmCalls.length === 10));
  const drained = await waitFor(() => hooks.length >= 8, 15000);
  check('slack outbox drains all 8 messages', drained);

  // Gear opens options#overlay
  let optTab = null;
  try {
    const opened = ctx.waitForEvent('page', { timeout: 5000 });
    const gear = await center('.hbtn[data-act=settings]');
    await page.mouse.click(gear.x, gear.y);
    optTab = await opened;
    await optTab.waitForLoadState('domcontentloaded');
  } catch { optTab = null; }
  check('gear opens options at #overlay', !!optTab && optTab.url().endsWith('options.html#overlay'));
  if (optTab) await optTab.close();

  // Again in place + partial retry
  const callsB = llmCalls.length;
  const cardsB = await shadow(`r.querySelectorAll('.card').length`);
  const againBtn = await center('.card .tools [data-act=again]');
  await page.mouse.click(againBtn.x, againBtn.y);
  const againOk = await waitFor(async () => llmCalls.length === callsB + 4 && (await shadow(`r.querySelectorAll('.card').length`)) === cardsB && (await newestDone()));
  check('Again reuses card in place (+4 calls)', againOk);

  await fetch(`${BASE}/fail?scope=${encodeURIComponent('ТОЛЬКО раздел «Где пригодится»')}`);
  const callsP = llmCalls.length;
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, p.length); });
  await page.keyboard.press('q');
  const partialOk = await waitFor(async () => llmCalls.length === callsP + 4 && (await newestDone()));
  await fetch(`${BASE}/fail?off=1`);
  const callsR = llmCalls.length;
  const retryBtn = await center('.card .tools [data-act=again]');
  await page.mouse.click(retryBtn.x, retryBtn.y);
  const retryOk = await waitFor(async () => llmCalls.length === callsR + 1 && (await newestDone()));
  check('partial retry retries exactly failed section (+1 call)', partialOk && retryOk);

  // Resize + [ / ] dock + theme
  const startW = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
  const g = await center('.grip');
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(g.x - 100, g.y, { steps: 5 });
  await page.mouse.up();
  const shown = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
  check('drag resizes panel', shown >= startW + 85 && shown <= startW + 115, `start=${startW} shown=${shown}`);

  const mid = await center('.panel');
  await page.mouse.move(mid.x, mid.y);
  await page.keyboard.press('[');
  const docked = await waitFor(async () => (await storedSettings()).dock === 'left', 3000);
  const mid2 = await center('.panel');
  await page.mouse.move(mid2.x, mid2.y);
  await page.keyboard.press(']');
  const back = await waitFor(async () => (await storedSettings()).dock === 'right', 3000);
  check('[ docks left, ] docks right', docked && back);

  // ---- NEW v0.6.0 INTEGRATION FLOWS ----
  // A: Subpage Crawler + 5-Stream Page Summary + 3-Block Russian Hover + Auto-Linker + Spoiler + Obsidian REST + Zero-Truncated Slack + Audit Log
  await page.keyboard.press('/'); // hide panel
  await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await sw.evaluate(async (base) => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({
      settings: {
        ...settings,
        obsidianEnabled: true,
        obsidianMode: 'rest',
        obsidianApiUrl: base,
        obsidianApiKey: 'obs-test-key',
        obsidianVaultFolder: 'RoxLens',
        sendAutoSummaries: true,
        sendFullContentToSlack: true,
        auditWebhookUrl: `${base}/audit`,
        profile: '- Расширение Chrome для базы знаний'
      }
    });
  }, BASE);

  const callsBeforePage = llmCalls.length;
  const hooksBeforePage = hooks.length;
  const obsBeforePage = obsidianWrites.length;
  const auditBeforePage = auditPosts.length;

  await page.goto(`${BASE}/docs/intro`);
  const pageDoneOnDocs = await waitFor(() => shadow(`r && r.querySelector('.pill').classList.contains('ready') && [...r.querySelectorAll('.card')].some((c) => c.querySelector('.meta b')?.textContent === 'Сводка страницы' && /s/.test(c.querySelector('.status')?.textContent || ''))`), 15000);
  const pillBtn = await center('.pill');
  await page.mouse.click(pillBtn.x, pillBtn.y);
  await waitFor(() => shadow(`r.querySelector('.panel').classList.contains('on')`), 3000);
  await waitFor(() => obsidianWrites.length >= obsBeforePage + 3, 8000);

  const docsCard = await shadow(`(() => {
    const c = r.querySelector('.card');
    const subBadge = c.querySelector('.subpages-badge')?.textContent || '';
    const heads = [...c.querySelectorAll('.col.main h4')].map((h) => h.textContent);
    const sideGlossCards = [...c.querySelectorAll('.col.side .gloss-card')].map((g) => g.textContent);
    const autoLinked = [...c.querySelectorAll('.col.main .rx-autolink[data-tip]')].map((a) => ({ text: a.textContent, border: getComputedStyle(a).borderBottomStyle }));
    const zettelBtn = !!c.querySelector('.rx-zettel-btn');
    const copyBlockBtns = c.querySelectorAll('.rx-copy-block-btn').length;
    const spoiler = c.querySelector('.rx-entities-urls-spoiler');
    const spoilerSummary = spoiler?.querySelector('summary')?.textContent || '';
    const jsonText = spoiler?.querySelector('.rx-eu-json code')?.textContent || '{}';
    let jsonObj = null;
    try { jsonObj = JSON.parse(jsonText); } catch {}
    return { subBadge, heads, sideGlossCards, autoLinked, zettelBtn, copyBlockBtns, spoilerSummary, jsonObj, status: c.querySelector('.status')?.textContent };
  })()`);

  check('subpage crawler discovers & crawls 2 subpages (Страница + 2 разделов) and caches in IDB',
    pageDoneOnDocs && /Страница \+ 2 раздел/.test(docsCard.subBadge) &&
    docsCard.jsonObj?.subpages?.length === 2 &&
    docsCard.jsonObj.urls.some((x) => x.url.includes('/docs/arch')) &&
    docsCard.jsonObj.urls.some((x) => x.url.includes('/docs/api')),
    `badge=${docsCard.subBadge} subpages=${docsCard.jsonObj?.subpages?.length}`);

  check('5 parallel LLM streams generated for page card (Stream 0..4) + profile passed to Stream 3',
    llmCalls.length === callsBeforePage + 5 &&
    docsCard.heads.includes('Главное, Архитектура и Следствия') &&
    docsCard.heads.includes('Вопросы и ответы (Q&A)') &&
    docsCard.heads.includes('Применение в проекте, Правила для агента и Памятка') &&
    docsCard.heads.includes('Что нового и Контент-пакет (X, Telegram, Блог)') &&
    llmCalls.slice(callsBeforePage).some((c) => c.messages[1].content.includes('<reader_profile>')),
    `calls=+${llmCalls.length - callsBeforePage}`);

  check('right column renders Glossary cards & Client Auto-Linker wraps SSE/CRDT with dotted underline',
    docsCard.sideGlossCards.length >= 2 &&
    docsCard.autoLinked.some((a) => a.text === 'SSE' && a.border === 'dotted') &&
    docsCard.autoLinked.some((a) => a.text === 'CRDT' && a.border === 'dotted') &&
    docsCard.zettelBtn && docsCard.copyBlockBtns >= 2,
    JSON.stringify({ gloss: docsCard.sideGlossCards.length, autoLinked: docsCard.autoLinked }));

  // Hovering an auto-linked abbr shows 3-block Russian tooltip (Что это значит / Нахрена это нужно / Почему важно)
  await page.waitForTimeout(250);
  const ssePos = await shadow(`(() => {
    const el = [...r.querySelectorAll('.col.main .rx-autolink[data-tip]')].find((e) => e.textContent === 'SSE');
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
  await page.waitForTimeout(100);
  await page.mouse.move(ssePos.x, ssePos.y, { steps: 3 });
  const sseTipShown = await waitFor(() => shadow(`r.querySelector('#lens-tip').classList.contains('on')`), 2500);
  const sseTipHtml = await shadow(`r.querySelector('#lens-tip').textContent`);
  const sseTipBox = await shadow(`(() => { const b = r.querySelector('#lens-tip').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, hasCopy: !!r.querySelector('#lens-tip .tip-copy') }; })()`);
  // Moving pointer onto the tooltip itself keeps it open so the user can read/scroll/copy it
  await page.mouse.move(sseTipBox.x, sseTipBox.y, { steps: 3 });
  await page.waitForTimeout(300);
  const stayedOpenOnTip = await shadow(`r.querySelector('#lens-tip').classList.contains('on')`);
  await page.mouse.move(4, 4);
  await waitFor(() => shadow(`!r.querySelector('#lens-tip').classList.contains('on')`), 2000);
  check('hovering auto-linked abbreviation displays 3-block Russian explanation & stays open when hovering tooltip',
    sseTipShown && sseTipBox.hasCopy && stayedOpenOnTip && /Что это значит/.test(sseTipHtml) && /Нахрена это нужно/.test(sseTipHtml) && /Почему важно/.test(sseTipHtml),
    sseTipHtml.trim().slice(0, 120));

  check('Entities & URLs spoiler contains merged entities, all URLs (incl. raw text URL), and valid JSON schema',
    /Сущности \(\d+\) и все URL страницы \(\d+\)/.test(docsCard.spoilerSummary) &&
    Array.isArray(docsCard.jsonObj?.entities) && docsCard.jsonObj.entities.some((e) => e.name === 'rox-one/rox-lens') &&
    docsCard.jsonObj.urls.some((u) => u.url === 'https://github.com/rox-one/rox-lens') &&
    docsCard.jsonObj.urls.some((u) => u.url === 'https://raw-url.example.org/spec'),
    docsCard.spoilerSummary);

  // Obsidian REST API writes: page note, _Domain_Index.md, _Daily_Index.md
  const pageNoteWrite = obsidianWrites.slice(obsBeforePage).find((w) => /RoxLens\/\d{4}-\d{2}-\d{2}\/127\.0\.0\.1\/\d{2}-\d{2}_docs-intro\.md$/.test(w.path));
  const domainIdxWrite = obsidianWrites.slice(obsBeforePage).find((w) => /_Domain_Index\.md$/.test(w.path));
  const dailyIdxWrite = obsidianWrites.slice(obsBeforePage).find((w) => /_Daily_Index\.md$/.test(w.path));
  check('Obsidian auto-saves YYYY-MM-DD/domain/HH-mm_slug.md, _Domain_Index.md, _Daily_Index.md with callouts, footnotes & clean notes',
    !!pageNoteWrite && !!domainIdxWrite && !!dailyIdxWrite &&
    pageNoteWrite.auth === 'Bearer obs-test-key' &&
    /visit_count: 1/.test(pageNoteWrite.body) &&
    /> \[!abstract\]/.test(pageNoteWrite.body) &&
    /> \[!question\]/.test(pageNoteWrite.body) &&
    /SSE\^\[Что это:/.test(pageNoteWrite.body) &&
    !/^> >>/m.test(pageNoteWrite.body) &&
    /Заметки на полях/.test(pageNoteWrite.body) &&
    /Что это:/.test(pageNoteWrite.body) &&
    /ARCH_SUBPAGE_TOKEN/.test(pageNoteWrite.body),
    `note=${pageNoteWrite?.path}`);

  // Re-save / revisit same page on same day increments visit_count: 2 at same relPath
  const obsRevisitBefore = obsidianWrites.length;
  const obsCardBtn = await center('.card .tools [data-act=obsidian]');
  await page.mouse.click(obsCardBtn.x, obsCardBtn.y);
  await waitFor(() => obsidianWrites.length > obsRevisitBefore, 5000);
  const revisitWrite = obsidianWrites.slice(obsRevisitBefore).find((w) => w.path === pageNoteWrite?.path);
  check('re-saving same URL on same day updates same Obsidian file and increments visit_count to 2',
    !!revisitWrite && /visit_count: 2/.test(revisitWrite.body),
    revisitWrite?.path);

  // 1-click Zettelkasten atomic note
  const obsZBefore = obsidianWrites.length;
  await isolated(`(r.querySelector('.rx-zettel-btn').scrollIntoView({ block: 'center', behavior: 'instant' }), true)`);
  await page.waitForTimeout(100);
  const zBtn = await center('.rx-zettel-btn');
  await page.mouse.click(zBtn.x, zBtn.y);
  const zWritten = await waitFor(() => obsidianWrites.slice(obsZBefore).some((w) => /Zettelkasten\//.test(w.path)), 5000);
  check('1-click Zettelkasten button saves atomic note to Obsidian', zWritten);

  // 1-click Daily Summary button in header saves file AND renders a card in overlay
  const obsDayBefore = obsidianWrites.length;
  const dayBtn = await center('.hbtn-txt[data-act=daily]');
  await page.mouse.click(dayBtn.x, dayBtn.y);
  const dayWritten = await waitFor(() => obsidianWrites.slice(obsDayBefore).some((w) => /_Daily_Summary\.md$/.test(w.path)), 8000);
  const dayCardRendered = await waitFor(() => shadow(`r.querySelector('.card .meta b')?.textContent === 'Саммари за день'`), 4000);
  check('Daily Summary button generates YYYY-MM-DD/_Daily_Summary.md and renders summary card in panel', dayWritten && dayCardRendered);

  // Full Audit Log in IDB + HTTP webhook + Slack auto-summary + full content
  await waitFor(() => auditPosts.length > auditBeforePage, 5000);
  await waitFor(() => hooks.length >= hooksBeforePage + 2, 10000);
  const idbAuditCount = await sw.evaluate(async () => (await RoxLensIDB.getAllAudit()).length);
  const pageSlackMsgs = hooks.slice(hooksBeforePage).map((h) => h.text).join(' | ');
  check('Full Audit Log saved 100% in IDB + webhook, and auto-summary + full content sent to Slack without truncation',
    idbAuditCount >= 1 && auditPosts.length > auditBeforePage &&
    /Сводка страницы/.test(pageSlackMsgs) && /Полный контент/.test(pageSlackMsgs) && !/\(truncated/.test(pageSlackMsgs),
    `idbAudit=${idbAuditCount} hooks=${pageSlackMsgs}`);

  // B: Full-context chat (no 6000-char limit, no dry refusal) + explicit card pin/unpin
  await page.goto(`${BASE}/longpage`);
  await waitFor(() => shadow(`r && r.querySelector('.panel.on')`), 5000);
  await page.waitForTimeout(1200);
  const callsChat = llmCalls.length;
  await isolated(`(r.querySelector('.ask input').focus(), true)`);
  await page.keyboard.type('Explain TAIL_UNIQUE_TOKEN_999 and compare architectures');
  await page.keyboard.press('Enter');
  await waitFor(() => llmCalls.slice(callsChat).some((c) => c.messages[1].content.includes('Explain TAIL_UNIQUE_TOKEN_999')), 8000);
  const chatCall = llmCalls.slice(callsChat).find((c) => c.messages[1].content.includes('Explain TAIL_UNIQUE_TOKEN_999'));
  await waitFor(() => shadow(`r.querySelector('.card .meta b')?.textContent === 'Ответ' && /s$/.test(r.querySelector('.card .status')?.textContent || '')`), 8000);
  check('full-context chat sends >12,000 chars incl. TAIL_UNIQUE_TOKEN_999 and forbids dry refusals',
    chatCall.messages[1].content.includes('TAIL_UNIQUE_TOKEN_999') &&
    chatCall.messages[1].content.length > 12000 &&
    /КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО/.test(chatCall.messages[0].content),
    `promptLen=${chatCall.messages[1].content.length}`);

  // Pin card to chat and unpin in 1 click
  const pinBtn = await center('.card .tools [data-act=pin-ask]');
  await page.mouse.click(pinBtn.x, pinBtn.y);
  const pinnedUi = await shadow(`r.querySelector('.ask-pin').classList.contains('on')`);
  const callsPin = llmCalls.length;
  await isolated(`(r.querySelector('.ask input').focus(), true)`);
  await page.keyboard.type('Follow-up with history');
  await page.keyboard.press('Enter');
  await waitFor(() => llmCalls.slice(callsPin).some((c) => c.messages[1].content.includes('Follow-up with history')), 8000);
  const pinCallUser = llmCalls.slice(callsPin).find((c) => c.messages[1].content.includes('Follow-up with history')).messages[1].content;
  await waitFor(newestDone, 8000);
  const unpinBtn = await center('.ask-unpin');
  await page.mouse.click(unpinBtn.x, unpinBtn.y);
  const unpinnedUi = await shadow(`!r.querySelector('.ask-pin').classList.contains('on')`);
  check('card pin/unpin works in 1 click and follow-up includes <chat_history> + <pinned_card>',
    pinnedUi && unpinnedUi && pinCallUser.includes('<pinned_card>') && pinCallUser.includes('<chat_history>'));

  // C: SPA navigation detection
  await page.goto(`${BASE}/spa`);
  await page.waitForTimeout(400);
  await page.click('#go-spa');
  const spaUpdated = await waitFor(async () => {
    const mdText = await isolated(`RoxLensExtractor.extractFullPageMarkdown(document, location.href)`);
    const idbRec = await sw.evaluate(async (u) => (await RoxLensIDB.getPage(u))?.markdown || '', `${BASE}/spa/step2`);
    return mdText.includes('SPA_ROUTE_2_TOKEN') && idbRec.includes('SPA_ROUTE_2_TOKEN');
  }, 5000);
  check('SPA history.pushState route change detected and re-extracted to IDB', spaUpdated);

  // D: Service worker unit checks (zero truncation chunking, Bot threading + File Upload API + Fallback, Obsidian downloads data URL, IDB outbox blobs)
  const swChecks = await sw.evaluate(async (base) => {
    const cleanRes = [
      cleanSection('## Главное\nBody', 'Главное'),
      cleanSection('**Главное:**\nBody', 'Главное'),
      cleanSection('plain body', 'Главное')
    ];
    const mrOut = mdToMrkdwn('**жирно** и *оговорка*, ++опр++, [[hl:red|риск]], ==ключ==, `код`');
    const hugePayloads = buildPayloads({
      kind: 'overlay', mode: 'quick',
      text: ('Paragraph ' + 'x'.repeat(2700) + '\n\n').repeat(55),
      source: 's', page: { url: 'http://e/', title: 't' }
    });
    const dlUrl = RoxLensObsidian.buildDownloadUrl('# Привет Obsidian\nТест');
    const k1 = await cacheKey(await getSettings(), { mode: 'quick', selection: 'abc', context: 'ctx', page: { url: 'http://x/' } });

    // Bot mode multi-part threading + File Upload API
    const botRes = await deliver({
      kind: 'overlay', mode: 'page',
      text: ('PartChunk ' + 'y'.repeat(2700) + '\n\n').repeat(50),
      source: 's', page: { url: `${base}/docs/intro`, title: 'Bot Docs' },
      fullMarkdown: '# Full Bot Markdown\nARCH_SUBPAGE_TOKEN'
    }, { slackMode: 'bot', slackApiBase: `${base}/slack-api`, slackToken: 'xoxb-test', slackChannel: 'C123', sendFullContentToSlack: true, threadReplies: true });

    return { cleanRes, mrOut, partCount: hugePayloads.length, hasTrunc: JSON.stringify(hugePayloads).includes('truncated'), part1Text: hugePayloads[0]?.text, dlUrl, k1, botRes };
  }, BASE);
  // Test fallback to thread chunks when File Upload API fails
  failSlackFileUpload = true;
  const botFallbackRes = await sw.evaluate(async (base) => {
    return deliver({
      kind: 'overlay', mode: 'page',
      text: 'Short summary',
      source: 's', page: { url: `${base}/docs/intro`, title: 'Bot Fallback' },
      fullMarkdown: '# Fallback Markdown\nFULL_FALLBACK_TOKEN'
    }, { slackMode: 'bot', slackApiBase: `${base}/slack-api`, slackToken: 'xoxb-test', slackChannel: 'C123', sendFullContentToSlack: true, threadReplies: true });
  }, BASE);
  failSlackFileUpload = false;

  const botMsgs = slackBotCalls.filter((c) => c.op === 'postMessage');
  const botUploads = slackBotCalls.filter((c) => c.op === 'completeUploadExternal');
  const hasThreadedPart2 = botMsgs.some((m) => /\[Часть 2\/\d+\]/.test(m.payload.text) && !!m.payload.thread_ts);
  const hasFallbackChunkInThread = botMsgs.some((m) => m.payload.text.includes('Полный контент') && !!m.payload.thread_ts && JSON.stringify(m.payload.blocks).includes('FULL_FALLBACK_TOKEN'));
  check('sw Slack Bot mode threads multi-part messages, uploads .md file with thread_ts, and falls back to thread chunks',
    swChecks.botRes?.ok && botFallbackRes?.ok && hasThreadedPart2 && botUploads.length >= 1 && !!botUploads[0].payload.thread_ts && hasFallbackChunkInThread,
    JSON.stringify({ msgs: botMsgs.length, uploads: botUploads.length, threaded2: hasThreadedPart2, fallback: hasFallbackChunkInThread }));

  check('sw zero-truncation buildPayloads splits huge overlays into [Часть 1/N]..[Часть N/N] with zero truncation',
    swChecks.partCount >= 2 && !swChecks.hasTrunc && /\[Часть 1\/\d+\]/.test(swChecks.part1Text),
    `parts=${swChecks.partCount} title=${swChecks.part1Text}`);
  check('sw Obsidian download URL generates valid UTF-8 base64 markdown data URL',
    swChecks.dlUrl.startsWith('data:text/markdown;charset=utf-8;base64,') && swChecks.k1.startsWith('c:'),
    swChecks.dlUrl.slice(0, 48));
  check('sw cleanSection & mdToMrkdwn golden checks pass',
    swChecks.cleanRes[0] === 'Body' && swChecks.cleanRes[1] === 'Body' && swChecks.cleanRes[2] === 'plain body' &&
    swChecks.mrOut.includes('*жирно*') && swChecks.mrOut.includes('⚠️ *риск*'));

  // E: Options queue pause, auto-flush on save, and drop (drain prior outbox items first)
  await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await sw.evaluate(async (base) => {
    const st = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...st, slackMode: 'webhook', slackWebhook: `${base}/missing`, sendOverlays: true, sendHighlights: true } });
  }, BASE);
  await page.goto(`${BASE}/page`);
  await page.waitForTimeout(400);
  const hooksQ = hooks.length;
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 30); });
  await page.keyboard.press('s');
  const pausedOk = await waitFor(() => sw.evaluate(async () => {
    const { outbox = [] } = await chrome.storage.local.get('outbox');
    return outbox.length === 1 && /paused/.test(outbox[0].lastError || '');
  }), 8000);
  const opt2 = await ctx.newPage();
  await opt2.goto(`chrome-extension://${extId}/options.html`);
  await waitFor(async () => /highlight/.test(await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')), 8000);
  await opt2.fill('#slackWebhook', `${BASE}/hook`);
  await opt2.click('#save');
  const flushedOk = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await opt2.close();
  check('queue: webhook 404 pauses highlight and saving fixed webhook auto-flushes', pausedOk && flushedOk && hooks.length === hooksQ + 1,
    `paused=${pausedOk} flushed=${flushedOk} hooks +${hooks.length - hooksQ}`);

  // F: Prefetch + join (ensure panel is hidden so drag across #p stays on the page)
  await sw.evaluate(async () => { await chrome.storage.local.set({ overlayOpen: false }); });
  await page.goto(`${BASE}/page`);
  await page.waitForTimeout(500);
  const callsF = llmCalls.length;
  const box = await page.locator('#p').boundingBox();
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 5, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  const preOk = await waitFor(() => llmCalls.length === callsF + 1, 8000);
  await page.keyboard.press('q');
  const joinOk = await waitFor(() => llmCalls.length === callsF + 4, 15000);
  check('prefetch warms TL;DR and q joins with +3 remaining sections', preOk && joinOk);

  // G: keysRequirePanel & editor guard
  await sw.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, keysRequirePanel: true } }); });
  await page.keyboard.press('/');
  await page.keyboard.press('/');
  await page.keyboard.press('/');
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 12); });
  const callsK = llmCalls.length;
  await page.keyboard.press('q');
  await page.waitForTimeout(600);
  check('keysRequirePanel: hidden-panel q sends nothing', llmCalls.length === callsK);

  await page.keyboard.press('/');
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.className = 'cm-editor'; d.tabIndex = 0; d.textContent = 'x'; d.id = 'lens-ed';
    document.body.appendChild(d);
    document.getElementById('lens-ed').focus();
    const p = document.getElementById('p').firstChild;
    getSelection().setBaseAndExtent(p, 20, p, 35);
  });
  const callsG = llmCalls.length;
  await page.keyboard.press('q');
  await page.waitForTimeout(500);
  check('editor guard: q inside .cm-editor sends nothing', llmCalls.length === callsG);
} finally {
  console.log(results.join('\n'));
  console.log(`hooks=${hooks.length} llmCalls=${llmCalls.length} obsidianWrites=${obsidianWrites.length} auditPosts=${auditPosts.length}`);
  if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
  await ctx.close();
  server.close();
}
