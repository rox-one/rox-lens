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
let activeLlm = 0;
let peakLlm = 0;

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
let transient503Left = 0;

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
    if (u.pathname === '/slow-docs/intro') {
      const para = '<p>Delayed subpage race verification article discussing distributed consensus and deterministic replay across subpages. </p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Slow Docs Intro</title></head><body>
        <nav aria-label="Slow docs sidebar">
          <a href="/slow-docs/intro">Intro</a>
          <a href="/slow-docs/arch">Slow Arch</a>
          <a href="/slow-docs/api">Slow API</a>
        </nav>
        <main><h1>Slow Docs</h1>${para.repeat(18)}</main>
      </body></html>`);
    }
    if (u.pathname === '/slow-docs/arch') {
      await new Promise((r) => setTimeout(r, 300));
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Slow Arch</title></head><body><main><h1>Slow Arch</h1><p>SLOW_ARCH_TOKEN delayed architecture specification content.</p></main></body></html>`);
    }
    if (u.pathname === '/slow-docs/api') {
      await new Promise((r) => setTimeout(r, 300));
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Slow API</title></head><body><main><h1>Slow API</h1><p>SLOW_API_TOKEN delayed API specification content.</p></main></body></html>`);
    }
    if (u.pathname === '/slow-ov/intro') {
      const para = '<p>Overview subpage race verification article testing keyboard shortcut wait before overview synthesis. </p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Slow Overview</title></head><body>
        <nav aria-label="Overview sidebar">
          <a href="/slow-ov/intro">Intro</a>
          <a href="/slow-ov/arch">Arch</a>
        </nav>
        <main><h1>Slow Overview</h1>${para.repeat(6)}</main>
      </body></html>`);
    }
    if (u.pathname === '/slow-ov/arch') {
      await new Promise((r) => setTimeout(r, 350));
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Slow Overview Arch</title></head><body><main><h1>Arch</h1><p>SLOW_OV_ARCH_TOKEN overview subpage content.</p></main></body></html>`);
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
    if (u.pathname === '/slow-stream') {
      const para = '<p>Streaming abort and global scheduler test article about incremental checkpoints and cancellation tokens. </p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Slow Stream</title></head><body><main>${para.repeat(20)}<p>SLOW_STREAM_STOP_TOKEN</p></main></body></html>`);
    }
    if (u.pathname === '/shadow-noise') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Shadow & Noise</title></head><body>
        <nav class="site-nav"><a href="/shadow-noise/login?utm_source=x">Login</a><a href="/shadow-noise/pricing">Pricing</a><a href="/shadow-noise/real-guide?utm_medium=social">Real Guide</a><a href="/shadow-noise/real-guide?utm_campaign=abc">Real Guide Dup</a></nav>
        <header>Site Header Banner</header>
        <div id="shadow-host"></div>
        <main><h1>Real Title</h1><p>${'SIGNAL_MAIN_BODY_TOKEN clean technical article body with sufficient length for signal extraction. '.repeat(5)}</p></main>
        <footer>Copyright 2026</footer>
        <script>
          const h = document.getElementById('shadow-host');
          const sr = h.attachShadow({ mode: 'open' });
          sr.innerHTML = '<section><p>SHADOW_DOM_SECRET_TOKEN inside open shadow root</p></section>';
        </script>
      </body></html>`);
    }
    if (u.pathname === '/related-test') {
      const para = '<p>Deep technical analysis of CRDT state synchronization, SSE event streaming, and Raft leader election edge cases in local-first web apps. </p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>CRDT & SSE Edge Cases</title></head><body><main><h1>CRDT & SSE Architecture</h1>${para.repeat(12)}</main></body></html>`);
    }
    if (u.pathname === '/fail') {
      failScope = u.searchParams.has('off') ? '' : (u.searchParams.get('scope') || '');
      return res.end('ok');
    }
    if (u.pathname === '/v1/chat/completions') {
      const parsed = JSON.parse(body);
      llmCalls.push(parsed);
      activeLlm++;
      if (activeLlm > peakLlm) peakLlm = activeLlm;
      if (transient503Left > 0 && body.includes('TRANSIENT_503_ONCE')) {
        transient503Left--;
        activeLlm--;
        res.statusCode = 503;
        return res.end('upstream overloaded');
      }
      if (failScope && body.includes(failScope)) { activeLlm--; res.statusCode = 500; return res.end('scoped failure'); }
      const sys = (parsed.messages?.[2]?.content || '') + '\n' + (parsed.messages?.[0]?.content || '');
      let replyText = ANSWER;
      if (sys.includes('ТОЛЬКО раздел «Главное, Архитектура и Следствия»')) replyText = '<think>stream0 internal thought process</think>' + PAGE_S0;
      else if (sys.includes('ТОЛЬКО раздел «Вопросы и ответы (Q&A)»')) replyText = PAGE_S1;
      else if (sys.includes('ТОЛЬКО раздел «Применение в проекте, Правила для агента и Памятка»')) replyText = PAGE_S2;
      else if (sys.includes('ТОЛЬКО раздел «Что нового и Контент-пакет (X, Telegram, Блог)»')) replyText = PAGE_S3;
      else if (sys.includes('ТОЛЬКО раздел «Глоссарий и Entities»')) replyText = PAGE_S4;
      else if (body.includes('RENDER_RICH_MD_TEST')) {
        replyText = '---\n- [x] Done task\n- [ ] Open task\n\n| Metric | Value |\n| --- | --- |\n| Latency | 12ms |\n\n```js\nconst ok = true;\n```';
      }
      else if (sys.includes('Саммари') || body.includes('<daily_index>')) replyText = '### Главное за день\n==Изучены документы по SSE и CRDT.==';

      const slowChunkMs = body.includes('SLOW_STREAM_STOP_TOKEN') ? 60 : 12;
      res.setHeader('Content-Type', 'text/event-stream');
      try {
        for (const piece of replyText.match(/[\s\S]{1,24}/g) || [replyText]) {
          if (res.destroyed || res.writableEnded) break;
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
          await new Promise((r) => setTimeout(r, slowChunkMs));
        }
        if (!res.destroyed && !res.writableEnded) return res.end('data: [DONE]\n\n');
      } finally {
        activeLlm--;
      }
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
    if (u.pathname === '/transient503') {
      transient503Left = Number(u.searchParams.get('n') || 1);
      return res.end('ok');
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

  check('defaults: Rox provider/model/key, Slack bot/channel, 300k/56k context, 6 parallel streams, 760px/8.5pt/7.5pt, Obsidian defaults',
    defaults.baseUrl === 'https://api.rox.one/v1' && defaults.model === 'rox/rox-r1-max' &&
    /^rox-api-key-\w{20,}/.test(defaults.apiKey) && defaults.slackMode === 'bot' &&
    /^xoxb-\d+-\d+-/.test(defaults.slackToken) && defaults.slackChannel === 'C0CRCNG261K' &&
    defaults.maxContextChars === 300000 && defaults.summaryContextChars === 56000 &&
    defaults.maxParallelStreams === 6 && defaults.width === 760 && defaults.mainPt === 8.5 && defaults.sidePt === 7.5 &&
    defaults.obsidianEnabled === true,
    `base=${defaults.baseUrl} w=${defaults.width} pt=${defaults.mainPt}/${defaults.sidePt} streams=${defaults.maxParallelStreams}`);

  check('manifest 0.10.0 runs at document_end and includes unlimitedStorage, downloads and api.rox.one',
    manifest.version === '0.10.0' && manifest.content_scripts?.[0]?.run_at === 'document_end' &&
    manifest.permissions.includes('unlimitedStorage') &&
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
      symlinkCmd: document.getElementById('symlinkCmd')?.textContent || '',
      v090Controls: !!(document.getElementById('fastModel') && document.getElementById('skipHostsExtra') &&
        document.getElementById('obsidianSkipUnchanged') && document.getElementById('auditRetentionDays') &&
        document.getElementById('kbSearchInput') && document.getElementById('storageStats') &&
        document.getElementById('exportAuditNDJSON'))
    };
  });
  await opt.screenshot({ path: `${OUT}/options.png` });
  await opt.close();

  check('options page prefills Rox/Slack and displays Obsidian, Subpages, Audit, Formatting Guide, KB Search & v0.9.0 controls',
    prefill.preset === 'https://api.rox.one/v1' && prefill.baseUrl === 'https://api.rox.one/v1' &&
    prefill.lang === 'ru' && prefill.saveOverlay && prefill.obsidianSection && prefill.symlinkHint &&
    prefill.crawlingSection && prefill.formattingGuide && prefill.exportAuditBtn && prefill.buildDailyBtn &&
    prefill.copySymlinkBtn && prefill.symlinkCmd.includes('ln -s ~/Downloads/RoxLens-Obsidian') && prefill.v090Controls,
    JSON.stringify({ symlink: prefill.symlinkHint, copyBtn: prefill.copySymlinkBtn, v090: prefill.v090Controls }));
  check('options page is Russian and has an overlay-section save button',
    prefill.lang === 'ru' && /Панель/.test(prefill.overlay) && prefill.saveOverlay,
    `${prefill.lang} heading=${prefill.overlay} save=${prefill.saveOverlay}`);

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
  const newestDone = () => shadow(`/s(?:\s*(?:·\s*)?Obsidian.*)?$|из базы/.test(r.querySelector('.card .status')?.textContent || '')`);
  const storedSettings = () => sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings || {});

  // 1. Pointer-events isolation: page button under right overlay area must be clickable when panel is hidden
  await page.click('#page-btn');
  const pageClicks1 = await page.evaluate(() => window.__pageBtnClicks || 0);
  check('UI pointer-events: hidden overlay does not block clicks on underlying page buttons', pageClicks1 === 1, `clicks=${pageClicks1}`);

  // 2. Full-page extractor captures closed <details>, hidden tabpanel, code language, table, and stores 100% in IDB (extension origin ONLY)
  const extractedPage = await isolated(`RoxLensExtractor.extractFullPageMarkdown(document, location.href)`);
  const idbSavedPage = await sw.evaluate(async (url) => (await RoxLensIDB.getPage(url))?.markdown || '', `${BASE}/page`);
  check('full-page extraction captures closed <details>, hidden tabpanel, TS code block and GFM table into IDB',
    extractedPage.includes('HIDDEN_DETAIL_XYZ') && extractedPage.includes('TAB_CONTENT_ABC') &&
    extractedPage.includes('```ts') && extractedPage.includes('| Metric | Value |') &&
    idbSavedPage.includes('HIDDEN_DETAIL_XYZ'),
    `len=${extractedPage.length} idbLen=${idbSavedPage.length}`);

  const pageIdbNames = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  const swIdbNames = await sw.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check('IDB origin isolation: RoxLensDB exists ONLY in chrome-extension:// origin, NOT on web page origin',
    !pageIdbNames.includes('RoxLensDB') && swIdbNames.includes('RoxLensDB'),
    JSON.stringify({ pageIdbNames, swIdbNames }));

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
        return { opacity: tcs.opacity, events: tcs.pointerEvents, zIndex: tcs.zIndex,
          buttons: [...t.querySelectorAll('button')].filter((b) => getComputedStyle(b).display !== 'none').length,
          totalButtons: t.querySelectorAll('button').length,
          labels: [...t.querySelectorAll('button span')].map((x) => getComputedStyle(x).display) }; })(),
      statusTransform: getComputedStyle(r.querySelector('.card .status')).textTransform,
      plainTerm: (() => { const t = r.querySelector('.card .term:not([data-tip])'); return t ? getComputedStyle(t).borderBottomStyle : null; })()
    };
  })()`);
  check('62/38 two columns with 8.5pt main and 7.5pt notes',
    Math.abs(layout.ratio - 0.62) < 0.025 &&
    Math.abs(parseFloat(layout.mainFont) - 11.3333) < 0.08 &&
    Math.abs(parseFloat(layout.sideFont) - 10) < 0.08 && layout.sideHeads === 0,
    JSON.stringify({ ratio: layout.ratio, mainFont: layout.mainFont, sideFont: layout.sideFont }));
  check('margin notes and glossary fill the right column',
    layout.notes === 1 && /Margin note: TTL/.test(await shadow(`r.querySelector('.card .side .note')?.textContent || ''`)) && layout.gloss >= 2 &&
    layout.notesH === 'Заметки' && layout.noteTags >= 1 && new Set(layout.glossNames).size === layout.glossNames.length,
    `notes=${layout.notes} gloss=${layout.gloss}`);
  check('card toolbar is a visible labeled row (z-index: 30, 7 visible buttons + hidden stop); status stays lowercase',
    parseFloat(layout.toolbar.opacity) >= 0.8 && layout.toolbar.events === 'auto' &&
    layout.toolbar.zIndex === '30' && layout.toolbar.buttons === 7 && layout.toolbar.totalButtons === 8 && layout.statusTransform === 'none',
    JSON.stringify(layout.toolbar));
  check('a definition-less term has no fake dotted affordance', layout.plainTerm === 'none', String(layout.plainTerm));
  check('rich formatting: bold, italic, underline, code, colored highlight, key mark',
    layout.strong > 0 && layout.em > 0 && layout.u > 0 && layout.code > 0 && layout.green > 0 && layout.key > 0);
  check('tooltip carriers: term, abbr and entity', layout.term > 0 && layout.abbr > 0 && layout.ent > 0);

  const chromeBits = await shadow(`(() => ({ foot: r.querySelector('footer').textContent, keys: r.querySelector('.keys').textContent,
    radius: getComputedStyle(r.querySelector('.card .meta b')).borderRadius, kbd: getComputedStyle(r.querySelector('.keys kbd')).fontSize }))()`);
  check('footer stays compact while the keys list documents settings and docking',
    !/настройки/.test(chromeBits.foot) && !/влево/.test(chromeBits.foot) && /настройки/.test(chromeBits.keys) && /влево\/вправо/.test(chromeBits.keys),
    `foot=${chromeBits.foot.slice(0, 60)} keys=${chromeBits.keys.slice(0, 80)}`);
  check('meta label is a 999px pill; keys kbd set at 12px',
    chromeBits.radius === '999px' && chromeBits.kbd === '12px', `radius=${chromeBits.radius} kbd=${chromeBits.kbd}`);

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
  check('header shows "Rox Lens", domain and 3 icon buttons (float, settings, hide)',
    head.brand === 'Rox Lens' && head.host === '127.0.0.1' && head.btns.join('|') === 'Открепить / прикрепить панель|Настройки|Скрыть панель', JSON.stringify(head));
  const logoOk = await waitFor(() => shadow(`(() => { const i = r.querySelector('header img.logo'); const p = r.querySelector('.pill img.logo');
    return !!i && i.src.startsWith('chrome-extension://') && i.complete && i.naturalWidth > 0 && !!p && p.src === i.src; })()`), 3000);
  const logo = await shadow(`(() => { const i = r.querySelector('header img.logo'); const cs = getComputedStyle(i); return { natural: i.naturalWidth, w: cs.width, radius: cs.borderRadius }; })()`);
  check('logo <img> is a chrome-extension:// URL that loads (naturalWidth>0), 20px, radius 5px',
    logoOk && logo.natural === 64 && logo.w === '20px' && logo.radius === '5px', JSON.stringify(logo));
  const fontMain = await waitFor(() => page.evaluate(() => document.fonts.check('300 16px "Rox Inter"') &&
    [...document.fonts].some((f) => f.family.replace(/["']/g, '') === 'Rox Inter' && f.status === 'loaded')), 4000);
  const fontUse = await shadow(`(() => { const cs = getComputedStyle(r.querySelector('.panel')); return { family: cs.fontFamily, weight: cs.fontWeight }; })()`);
  check('document.fonts has a loaded "Rox Inter" face and the overlay uses it at 300',
    fontMain && /^"?'?Rox Inter/.test(fontUse.family) && fontUse.weight === '300', JSON.stringify(fontUse));
  check('q runs 4 parallel section requests with unified formatting guide & KV prefix',
    llmCalls.length === 4 &&
    llmCalls.every((c) => /СТАНДАРТ ФОРМАТИРОВАНИЯ/.test(c.messages[0].content) && /Пиши только на языке: русский/.test(c.messages[0].content) && c.messages[0].content === llmCalls[0].messages[0].content && c.messages[1].content === llmCalls[0].messages[1].content) &&
    /ТОЛЬКО раздел[^]*«TL;DR»/.test(llmCalls[0].messages[2].content));
  check('selection + context sent',
    /<selected_text>\nCaching stores frequently used data in fast mem\n<\/selected_text>/.test(llmCalls[0]?.messages[1].content || '') &&
    /<surrounding_text>\nCaching stores/.test(llmCalls[0]?.messages[1].content || ''),
    (llmCalls[0]?.messages[1].content || '').slice(0, 180).replace(/\n/g, ' | '));

  await waitFor(() => hooks.length >= 2);
  check('slack: highlight then overlay', hooks[0]?.text?.startsWith('Highlight') && hooks[1]?.text?.startsWith('TL;DR'));
  check('slack mrkdwn conversion', /\*TL;DR\*/.test(JSON.stringify(hooks[1]?.blocks)) && /• Redis/.test(JSON.stringify(hooks[1]?.blocks)));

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
  const expected8 = ['Highlight: Caching', 'TL;DR: Caching', 'Saved: Redis', 'Highlight: Caching', 'TL;DR: Caching', 'Обзор', 'Highlight: ry so', 'TL;DR: ry so'];
  const drained = await waitFor(() => hooks.length >= 8, 15000);
  const inOrder = hooks.length === expected8.length && expected8.every((p, i) => hooks[i].text.startsWith(p));
  check('slack outbox drains all 8 messages', drained && inOrder, JSON.stringify(hooks.map((h) => h.text.slice(0, 20))));
  check('outbox empty', await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 5000));

  // Gear opens options#overlay at top with save button
  let optTab = null;
  try {
    const opened = ctx.waitForEvent('page', { timeout: 5000 });
    const gear = await center('.hbtn[data-act=settings]');
    await page.mouse.click(gear.x, gear.y);
    optTab = await opened;
    await optTab.waitForLoadState('domcontentloaded');
  } catch { optTab = null; }
  const anchorOk = !!optTab && optTab.url().endsWith('options.html#overlay');
  const anchorState = optTab ? await optTab.evaluate(() => ({
    top: document.getElementById('overlay')?.getBoundingClientRect().top ?? -1,
    lang: document.documentElement.lang,
    save: !!document.getElementById('saveOverlay')
  })) : { top: -1, lang: '', save: false };
  check('gear opens options at #overlay with the panel save button',
    anchorOk && anchorState.lang === 'ru' && anchorState.save && anchorState.top >= -16 && anchorState.top < 200,
    optTab ? `${optTab.url()} top=${anchorState.top}` : 'no tab');
  if (optTab) await optTab.close();

  // B: Again regenerates the newest card in place (+4 fresh calls)
  const callsB = llmCalls.length;
  const cardsB = await shadow(`r.querySelectorAll('.card').length`);
  await isolated(`(r.querySelector('.card').dataset.t = 'again', true)`);
  const againBtn = await center('.card .tools [data-act=again]');
  await page.mouse.click(againBtn.x, againBtn.y);
  const againOk = await waitFor(async () => llmCalls.length === callsB + 4 && (await shadow(`r.querySelectorAll('.card').length`)) === cardsB && (await newestDone()));
  const againState = await shadow(`({ status: r.querySelector('.card .status').textContent, mark: r.querySelector('.card').dataset.t })`);
  check('B: Again reuses the same card in place with 4 fresh (uncached) LLM calls',
    againOk && againState.mark === 'again' && againState.status !== 'из кэша',
    `calls +${llmCalls.length - callsB}, status=${againState.status}, same=${againState.mark === 'again'}`);

  // Partial failure & per-section retry
  await fetch(`${BASE}/fail?scope=${encodeURIComponent('ТОЛЬКО раздел «Где пригодится»')}`);
  const callsP = llmCalls.length;
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, p.length); });
  await page.keyboard.press('q');
  const partialOk = await waitFor(async () => llmCalls.length === callsP + 4 && (await newestDone()));
  const partialState = await shadow(`(() => { const c = r.querySelector('.card'); return { status: c.querySelector('.status').textContent,
    err: c.querySelector('.err')?.textContent || '', heads: [...c.querySelectorAll('.body h4')].map((h) => h.textContent),
    hasSecRetry: !!c.querySelector('[data-sec-retry]') }; })()`);
  check('partial: one failed section still finishes the card, error names Где пригодится (+4 calls)',
    partialOk && partialState.status !== 'из кэша' && /Где пригодится/.test(partialState.err) && partialState.hasSecRetry &&
    partialState.heads.filter((h) => ['TL;DR', 'Что это значит', 'Примеры', 'Где пригодится'].includes(h)).length === 4,
    `status=${partialState.status} secRetry=${partialState.hasSecRetry} err=${partialState.err.slice(0, 60)}`);

  await fetch(`${BASE}/fail?off=1`);
  const callsR = llmCalls.length;
  const retryBtn = await center('.card .tools [data-act=again]');
  await page.mouse.click(retryBtn.x, retryBtn.y);
  const retryOk = await waitFor(async () => llmCalls.length === callsR + 1 && (await newestDone()));
  const retriedState = await shadow(`(() => { const c = r.querySelector('.card'); return { err: !!c.querySelector('.err'),
    heads: [...c.querySelectorAll('.body h4')].map((h) => h.textContent) }; })()`);
  check('partial: Again retries exactly the failed section (+1 call), error gone, 4 heads',
    retryOk && !retriedState.err && retriedState.heads.filter((h) => ['TL;DR', 'Что это значит', 'Примеры', 'Где пригодится'].includes(h)).length === 4,
    `calls +${llmCalls.length - callsR} heads=${retriedState.heads.join('|')}`);

  // C: follow-up question + Escape clears & blurs without closing panel
  const callsC = llmCalls.length;
  await isolated(`(r.querySelector('.ask textarea').focus(), true)`);
  await page.keyboard.type('Is a quick TTL safe?');
  await page.keyboard.press('Enter');
  const askSent = await waitFor(() => llmCalls.length === callsC + 1, 8000);
  const askMsg = llmCalls.at(-1)?.messages?.[1]?.content || '';
  await waitFor(newestDone, 8000);
  const askLabel = await shadow(`r.querySelector('.card .meta b').textContent`);
  const askCleared = await shadow(`r.querySelector('.ask textarea').value === ''`);
  await page.keyboard.type('draft');
  await page.keyboard.press('Escape');
  const escOk = await shadow(`r.querySelector('.ask textarea').value === '' && r.activeElement === null && r.querySelector('.panel').classList.contains('on')`);
  check('C: follow-up Enter makes an Ответ card with question and context + Escape blurs ask',
    askSent && askLabel === 'Ответ' && askCleared && escOk &&
    /<question>\nIs a quick TTL safe\?\n<\/question>/.test(askMsg) && /<page_bundle>/.test(askMsg) && /Caching stores/.test(askMsg),
    `label=${askLabel} esc=${escOk}`);

  // G: quote click and Enter flash lens-flash, cleared after 900 ms
  await isolated(`(r.querySelector('.card .src[role=button]').scrollIntoView({block:'center',behavior:'instant'}), true)`);
  await page.waitForTimeout(100);
  const srcBtn = await center('.card .src[role=button]');
  await page.mouse.click(srcBtn.x, srcBtn.y);
  const flashOn = await waitFor(() => page.evaluate(() => CSS.highlights.has('lens-flash')), 500);
  const flashOff = await waitFor(() => page.evaluate(() => !CSS.highlights.has('lens-flash')), 2000);
  await isolated(`(r.querySelector('.card .src[role=button]').focus(), true)`);
  await page.keyboard.press('Enter');
  const flashKey = await waitFor(() => page.evaluate(() => CSS.highlights.has('lens-flash')), 500);
  await isolated(`(r.activeElement?.blur(), true)`);
  check('G: quote click and Enter flash lens-flash, cleared after 900 ms', flashOn && flashOff && flashKey, `on=${flashOn} off=${flashOff} enter=${flashKey}`);

  // Resize + persist + [ / ] dock + theme light + type sizes + narrow stacking + header hide button
  const startW = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
  const g = await center('.grip');
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(g.x - 100, g.y, { steps: 5 });
  await page.mouse.up();
  const shown = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
  const widthSaved = await waitFor(async () => (await storedSettings()).width === shown, 3000);
  const stAfterResize = await storedSettings();
  check('D: drag resizes and setUi persists width',
    widthSaved && shown >= startW + 85 && shown <= startW + 115 && stAfterResize.baseUrl === `${BASE}/v1`,
    `start=${startW} panel=${shown} stored=${stAfterResize.width}`);

  const mid = await center('.panel');
  await page.mouse.move(mid.x, mid.y);
  await page.keyboard.press('[');
  const docked = await waitFor(async () => (await storedSettings()).dock === 'left' && (await shadow(`r.querySelector('.lens').classList.contains('left') && r.querySelector('.panel').getBoundingClientRect().left < 20`)), 3000);
  const mid2 = await center('.panel');
  await page.mouse.move(mid2.x, mid2.y);
  await page.keyboard.press(']');
  const back = await waitFor(async () => (await storedSettings()).dock === 'right', 3000);
  check('D: [ docks left, ] docks right, both persisted', docked && back);

  await sw.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, theme: 'light' } }); });
  await page.keyboard.press('/');
  await page.keyboard.press('/');
  const light = await waitFor(() => shadow(`r.querySelector('.lens').classList.contains('t-light') && getComputedStyle(r.querySelector('.panel')).color === 'rgb(29, 29, 34)'`), 3000);
  check('A: theme light applies light tokens', light);

  const setSizes = async (mainPt, sidePt) => {
    await sw.evaluate(async ({ mainPt: m, sidePt: s }) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, mainPt: m, sidePt: s } });
    }, { mainPt, sidePt });
    await page.keyboard.press('/');
    await page.keyboard.press('/');
  };
  await setSizes(11, 7);
  const scaled = await waitFor(() => shadow(`Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .body')).fontSize) - 14.6667) < 0.05 && Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .side')).fontSize) - 9.33333) < 0.05`), 3000);
  check('type size settings scale main and notes', scaled);
  await setSizes(8.5, 7.5);
  const sizeBack = await waitFor(() => shadow(`Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .body')).fontSize) - 11.3333) < 0.08 && Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .side')).fontSize) - 10) < 0.08`), 3000);
  check('type sizes return to 8.5pt/7.5pt', sizeBack);

  const setWidth = async (w) => {
    await sw.evaluate(async (width) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, width } });
    }, w);
    await page.keyboard.press('/');
    await page.keyboard.press('/');
  };
  await setWidth(480);
  const stacked = await waitFor(() => shadow(`(() => { const c = r.querySelector('.card .cols'); const s = r.querySelector('.card .side'); if (!c || !s) return false; const tracks = getComputedStyle(c).gridTemplateColumns.split(' ').filter(Boolean); return tracks.length === 1 && getComputedStyle(s).marginTop === '10px'; })()`), 3000);
  check('narrow panel stacks .cols to one track with 10px side margin', stacked);
  await setWidth(760);
  await waitFor(() => shadow(`getComputedStyle(r.querySelector('.card .cols')).gridTemplateColumns.split(' ').filter(Boolean).length === 2`), 3000);

  // Full-screen drag of OPEN panel via header + double-click reset
  const hdrPos = await center('header');
  const startRect = await shadow(`(() => { const b = r.querySelector('.panel').getBoundingClientRect(); return { left: b.left, top: b.top }; })()`);
  await page.mouse.move(hdrPos.x, hdrPos.y);
  await page.mouse.down();
  await page.mouse.move(hdrPos.x - 180, hdrPos.y + 70, { steps: 6 });
  await page.mouse.up();
  const movedPanel = await shadow(`(() => { const p = r.querySelector('.panel'); const b = p.getBoundingClientRect(); return { floating: p.classList.contains('floating'), left: Math.round(b.left), top: Math.round(b.top) }; })()`);
  const savedPanelPos = await waitFor(async () => !!(await storedSettings()).panelPos, 3000);
  await page.mouse.dblclick(hdrPos.x - 180, hdrPos.y + 70);
  const resetPanelPos = await waitFor(async () => (await storedSettings()).panelPos === null && (await shadow(`!r.querySelector('.panel').classList.contains('floating')`)), 3000);
  check('open panel drags freely across screen via header, persists panelPos, and dblclick resets to edge',
    movedPanel.floating && movedPanel.left < startRect.left - 100 && movedPanel.top > startRect.top + 40 && savedPanelPos && resetPanelPos,
    JSON.stringify({ startRect, movedPanel, savedPanelPos, resetPanelPos }));

  const hideBtn = await center('.hbtn[data-act=hide]');
  await page.mouse.click(hideBtn.x, hideBtn.y);
  const hiddenByBtn = await waitFor(async () => !(await shadow(`r.querySelector('.panel').classList.contains('on')`)), 2000);
  await page.keyboard.press('/');
  const reshown = await waitFor(() => shadow(`r.querySelector('.panel').classList.contains('on')`), 2000);
  check('header hide button hides the panel, / shows it again', hiddenByBtn && reshown);

  // E: automatic page summary on /article (>=1500 chars) with sendAutoSummaries: false -> badges pill, opens on click, no Slack message
  await page.keyboard.press('/');
  const hiddenBeforeArticle = await waitFor(async () => !(await shadow(`r.querySelector('.panel').classList.contains('on')`)), 2000);
  await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, obsidianEnabled: false, sendAutoSummaries: false, theme: 'auto' } });
  });
  await page.waitForTimeout(200);
  const callsE = llmCalls.length;
  const hooksE = hooks.length;
  await page.goto(`${BASE}/article`);
  const badgeOk = await waitFor(() => shadow(`r && !r.querySelector('.panel').classList.contains('on') && r.querySelector('.pill').classList.contains('ready') && [...r.querySelectorAll('.card')].some((c) => c.querySelector('.meta b')?.textContent === 'Сводка страницы')`), 10000);
  const pillArticleBtn = await center('.pill');
  await page.mouse.click(pillArticleBtn.x, pillArticleBtn.y);
  const openedByBadge = await waitFor(() => shadow(`r.querySelector('.panel').classList.contains('on')`), 3000);
  const articleDone = await waitFor(newestDone, 10000);
  await page.waitForTimeout(800);
  check('E: >=1500-char article badges pill when closed; click opens Сводка страницы, +5 calls, no Slack when sendAutoSummaries=false',
    hiddenBeforeArticle && badgeOk && openedByBadge && articleDone && llmCalls.length === callsE + 5 && hooks.length === hooksE,
    `calls +${llmCalls.length - callsE} hooks +${hooks.length - hooksE}`);

  // P2-1: Again on auto summary retries locally (+5 calls, hooks unchanged)
  const callsA = llmCalls.length;
  const hooksA = hooks.length;
  const againAuto = await center('.card .tools [data-act=again]');
  await page.mouse.click(againAuto.x, againAuto.y);
  const autoAgainOk = await waitFor(async () => llmCalls.length === callsA + 5 && (await newestDone()), 15000);
  check('P2-1: Again on the auto summary retries (+5 calls, hooks unchanged)',
    autoAgainOk && hooks.length === hooksA, `calls +${llmCalls.length - callsA}`);

  // Card ✕ removes the card and returns empty state with formatting legend
  const cardsBeforeClose = await shadow(`r.querySelectorAll('.card').length`);
  const xBtn = await center('.card .tools [data-act=close]');
  await page.mouse.click(xBtn.x, xBtn.y);
  const cardClosed = await waitFor(() => shadow(`r.querySelectorAll('.card').length === ${cardsBeforeClose - 1}`), 2000);
  const emptyBack = await shadow(`getComputedStyle(r.querySelector('.empty')).display !== 'none'`);
  check('card ✕ removes the card and the empty state returns', cardsBeforeClose === 1 && cardClosed && emptyBack);
  const emptyLegend = await shadow(`(() => { const l = r.querySelector('.empty .legend'); return l ? l.textContent.replace(/\\s+/g, ' ') : ''; })()`);
  check('empty state explains marks, notes and tooltips',
    /важное/.test(emptyLegend) && /термин/.test(emptyLegend) && /инженерный глоссарий/.test(emptyLegend), emptyLegend);

  // ---- NEW v0.6.0 INTEGRATION FLOWS ----
  // A: Subpage Crawler + 5-Stream Page Summary + 3-Block Russian Hover + Auto-Linker + Spoiler + Obsidian REST + Zero-Truncated Slack + Audit Log
  await page.keyboard.press('/'); // hide panel
  await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  // Full-screen drag of COLLAPSED pill before /docs/intro opens it
  const pillStart = await shadow(`(() => { const b = r.querySelector('.pill').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, left: b.left, top: b.top }; })()`);
  await page.mouse.move(pillStart.x, pillStart.y);
  await page.mouse.down();
  await page.mouse.move(pillStart.x - 240, pillStart.y - 160, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const pillMoved = await shadow(`(() => { const b = r.querySelector('.pill').getBoundingClientRect(); return { left: b.left, top: b.top, panelOpen: r.querySelector('.panel').classList.contains('on') }; })()`);
  const savedPillPos = await waitFor(async () => !!(await storedSettings()).pillPos, 3000);
  check('collapsed pill drags freely across screen without accidentally opening panel and persists pillPos',
    !pillMoved.panelOpen && pillMoved.left < pillStart.left - 180 && pillMoved.top < pillStart.top - 100 && savedPillPos,
    JSON.stringify({ start: pillStart, moved: pillMoved, savedPillPos }));
  await sw.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, pillPos: null } }); });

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
  peakLlm = 0;

  await page.goto(`${BASE}/docs/intro`);
  const pageDoneOnDocs = await waitFor(() => shadow(`r && r.querySelector('.pill').classList.contains('ready') && [...r.querySelectorAll('.card')].some((c) => c.querySelector('.meta b')?.textContent === 'Сводка страницы' && /s/.test(c.querySelector('.status')?.textContent || ''))`), 15000);
  const docsPeakLlm = peakLlm;
  const pillBtn = await center('.pill');
  await page.mouse.click(pillBtn.x, pillBtn.y);
  await waitFor(() => shadow(`r.querySelector('.panel').classList.contains('on')`), 3000);
  await waitFor(() => obsidianWrites.length >= obsBeforePage + 3, 8000);
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/overlay.png` });

  const docsCard = await shadow(`(() => {
    const c = r.querySelector('.card');
    const subBadge = c.querySelector('.subpages-badge')?.textContent || '';
    const heads = [...c.querySelectorAll('.col.main h4')].map((h) => h.textContent);
    const sideGlossCards = [...c.querySelectorAll('.col.side .gloss-card')].map((g) => g.textContent);
    const autoLinked = [...c.querySelectorAll('.col.main .rx-autolink[data-tip]')].map((a) => ({ text: a.textContent, border: getComputedStyle(a).borderBottomStyle }));
    const zettelBtn = !!c.querySelector('.rx-zettel-btn');
    const copyBlockBtns = c.querySelectorAll('.rx-code-copy').length;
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

  check('5 parallel LLM streams execute concurrently (peak >= 4) for page card + profile passed to Stream 3',
    llmCalls.length === callsBeforePage + 5 &&
    docsPeakLlm >= 4 &&
    docsCard.heads.includes('Главное, Архитектура и Следствия') &&
    docsCard.heads.includes('Вопросы и ответы (Q&A)') &&
    docsCard.heads.includes('Применение в проекте, Правила для агента и Памятка') &&
    docsCard.heads.includes('Что нового и Контент-пакет (X, Telegram, Блог)') &&
    llmCalls.slice(callsBeforePage).some((c) => c.messages[1].content.includes('<reader_profile>')),
    `calls=+${llmCalls.length - callsBeforePage} peakLlm=${docsPeakLlm}`);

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
    JSON.stringify({
      note: pageNoteWrite?.path, dom: !!domainIdxWrite, day: !!dailyIdxWrite,
      vc: /visit_count: 1/.test(pageNoteWrite?.body || ''),
      abs: /> \[!abstract\]/.test(pageNoteWrite?.body || ''),
      q: /> \[!question\]/.test(pageNoteWrite?.body || ''),
      fn: /SSE\^\[Что это:/.test(pageNoteWrite?.body || ''),
      noRawGt: !/^> >>/m.test(pageNoteWrite?.body || ''),
      mn: /Заметки на полях/.test(pageNoteWrite?.body || ''),
      sub: /ARCH_SUBPAGE_TOKEN/.test(pageNoteWrite?.body || '')
    }));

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
  await isolated(`(r.querySelector('.ask textarea').focus(), true)`);
  await page.keyboard.type('Explain TAIL_UNIQUE_TOKEN_999 and compare architectures');
  await page.keyboard.press('Enter');
  await waitFor(() => llmCalls.slice(callsChat).some((c) => c.messages[1].content.includes('Explain TAIL_UNIQUE_TOKEN_999')), 8000);
  const chatCall = llmCalls.slice(callsChat).find((c) => c.messages[1].content.includes('Explain TAIL_UNIQUE_TOKEN_999'));
  await waitFor(() => shadow(`r.querySelector('.card .meta b')?.textContent === 'Ответ' && /s/.test(r.querySelector('.card .status')?.textContent || '')`), 8000);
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
  await isolated(`(r.querySelector('.ask textarea').focus(), true)`);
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

  // C2: Delayed subpage crawl waits cleanly before autoSummary & before manual `o` overview
  const callsSlowAuto = llmCalls.length;
  await page.goto(`${BASE}/slow-docs/intro`);
  await waitFor(() => llmCalls.length >= callsSlowAuto + 5, 10000);
  const slowAutoCalls = llmCalls.slice(callsSlowAuto, callsSlowAuto + 5);
  check('crawlSubpages race: autoSummary waits for 300ms delayed subpages before starting 5 streams',
    slowAutoCalls.some((c) => c.messages[1].content.includes('SLOW_ARCH_TOKEN') && c.messages[1].content.includes('SLOW_API_TOKEN')),
    `hasArch=${slowAutoCalls.some((c) => c.messages[1].content.includes('SLOW_ARCH_TOKEN'))}`);

  // Press `o` immediately after /slow-ov/intro loads (350ms subpage still in flight)
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, autoSummary: false }, overlayOpen: true });
  });
  const callsSlowOv = llmCalls.length;
  await page.goto(`${BASE}/slow-ov/intro`);
  await waitFor(() => shadow(`r && r.querySelector('.panel.on')`), 4000);
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.keyboard.press('o');
  await waitFor(() => llmCalls.length >= callsSlowOv + 2, 10000);
  const slowOvCalls = llmCalls.slice(callsSlowOv, callsSlowOv + 2);
  check('crawlSubpages race: `o` overview waits for in-flight delayed subpages and includes them in <page_bundle>',
    slowOvCalls.some((c) => c.messages[1].content.includes('SLOW_OV_ARCH_TOKEN')),
    `calls=+${slowOvCalls.length}`);
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, autoSummary: true } });
  });

  // D: Service worker unit checks (zero truncation chunking, Bot threading + File Upload API + Fallback, Obsidian >1.5MB split, v0.5.0 core checks)
  const swChecks = await sw.evaluate(async (base) => {
    const cleanRes = [
      cleanSection('## Главное\nBody', 'Главное'),
      cleanSection('**Главное:**\nBody', 'Главное'),
      cleanSection('Главное:\nBody', 'Главное'),
      cleanSection('Выяснилось:\n- a', 'Что делать и что выяснилось'),
      cleanSection('Глав:\nBody', 'Главное'),
      cleanSection('plain body', 'Главное')
    ];
    const mrOut = mdToMrkdwn('**жирно** и *оговорка*, ++опр++, [[hl:red|риск]], ==ключ==, `код`');
    const hugePayloads = buildPayloads({
      kind: 'overlay', mode: 'quick',
      text: ('Paragraph ' + 'x'.repeat(2700) + '\n\n').repeat(55),
      source: 's', page: { url: 'http://e/', title: 't' }
    });
    const dlUrl = RoxLensObsidian.buildDownloadUrl('# Привет Obsidian\nТест');

    const s = await getSettings();
    const selText = 'текст '.repeat(200);
    const m0 = buildMessages(s, { mode: 'page', selection: selText, page: { title: 'T', url: 'http://example.com/' } }, 0);
    const m1 = buildMessages(s, { mode: 'page', selection: selText, page: { title: 'T', url: 'http://example.com/' } }, 1);
    const bmScope = {
      page0: m0[2].content,
      page1: m1[2].content,
      kvSameSys: m0[0].content === m1[0].content,
      kvSameUser: m0[1].content === m1[1].content,
      fastRouting: {
        s0: pickModel({ ...s, fastModel: 'fast-m' }, { mode: 'page' }, 0),
        s1: pickModel({ ...s, fastModel: 'fast-m' }, { mode: 'page' }, 1),
        s3: pickModel({ ...s, fastModel: 'fast-m' }, { mode: 'page' }, 3),
        s4: pickModel({ ...s, fastModel: 'fast-m' }, { mode: 'page' }, 4),
        pref: pickModel({ ...s, fastModel: 'fast-m' }, { mode: 'quick', prefetch: true, speculative: true }, 0)
      },
      ask: buildMessages(s, { mode: 'ask', selection: 'вопрос?', card: 'карточка', context: 'страница' }, 0)[0].content,
      ovSub: buildMessages(s, { mode: 'overview', selection: 'main', context: '', bundle: { mainPage: { title: 'T', url: 'http://example.com/', markdown: 'main' }, subpages: [{ url: 'http://example.com/sub', title: 'Sub', markdown: 'SUB_OV_CTX' }] }, page: { title: 'T', url: 'http://example.com/' } }, 0)[1].content
    };

    const ckReq = { mode: 'quick', selection: 'sel', context: 'ctx', page: { url: 'http://x/', title: 'T' } };
    const k1 = await cacheKey(s, ckReq);
    const k2 = await cacheKey(s, ckReq);
    const kT = await cacheKey({ ...s, temperature: Number(s.temperature) + 1 }, ckReq);
    const kC = await cacheKey(s, { ...ckReq, context: 'other' });

    await chrome.storage.local.set({ outbox: [{ kind: 'highlight', highlightId: 'p1', text: 'h', page: {}, qid: 'q1', attempts: 0, nextAt: 0, at: Date.now() }], outboxDead: [] });
    const deferRes = await deliver({ kind: 'overlay', mode: 'quick', text: 't', source: 's', page: {}, parentId: 'p1' }, { slackMode: 'bot', slackToken: 'x', slackChannel: 'C', threadReplies: true });
    await chrome.storage.local.set({ outbox: [] });
    const fatalRes = await deliver({ kind: 'overlay', mode: 'quick', text: 't', source: 's', page: {}, parentId: 'gone-xyz' }, { slackMode: 'bot', slackToken: 'x', slackChannel: 'C', threadReplies: true });

    // Large >1.5 MB Obsidian downloads split (.source.md single + .source.part1..2 multi-part)
    const origDownload = chrome.downloads.download;
    const capturedDownloads = [];
    const decodeDl = (url) => {
      const b64 = url.split(',')[1] || '';
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    };
    let singleSplitRes = null;
    let multiSplitRes = null;
    const singleFiles = [];
    const multiFiles = [];
    try {
      chrome.downloads.download = (opts, cb) => {
        const txt = decodeDl(opts.url);
        capturedDownloads.push({ filename: opts.filename, bytes: RoxLensObsidian.utf8ByteLength(txt), text: txt });
        cb?.(capturedDownloads.length);
      };
      const line = 'Large Obsidian raw line with Cyrillic Кириллица token BIG_SRC_TOKEN.\n';
      // ~1.495 MB rawPageMd + ~12 KB analysis -> combined note > 1.50 MB while single rawArchive <= 1.50 MB => single .source.md
      const mediumHuge = line.repeat(Math.ceil(1_495_000 / RoxLensObsidian.utf8ByteLength(line)));
      singleSplitRes = await RoxLensObsidian.savePageToObsidian(
        { obsidianEnabled: true, obsidianMode: 'downloads', obsidianSubfolder: 'RoxLens-Test', obsidianMaxInlineBytes: 1_500_000 },
        { url: 'http://huge.example.org/single', title: 'Single Huge', rawPageMd: mediumHuge, fullAnalysisMd: '## Главное\n' + 'Анализ данных '.repeat(600) }
      );
      singleFiles.push(...capturedDownloads.splice(0));

      // ~2.2 MB rawPageMd -> rawArchive itself > 1.50 MB in downloads mode => .source.part1.md, .source.part2.md
      const ultraHuge = (line.repeat(Math.ceil(2_200_000 / RoxLensObsidian.utf8ByteLength(line)))) + '\nFINAL_PART_MARKER_999';
      multiSplitRes = await RoxLensObsidian.savePageToObsidian(
        { obsidianEnabled: true, obsidianMode: 'downloads', obsidianSubfolder: 'RoxLens-Test', obsidianMaxInlineBytes: 1_500_000 },
        { url: 'http://huge.example.org/multi', title: 'Multi Huge', rawPageMd: ultraHuge, fullAnalysisMd: '## Главное\n==Ок==' }
      );
      multiFiles.push(...capturedDownloads.splice(0));
    } finally {
      chrome.downloads.download = origDownload;
    }

    // Bot mode multi-part threading + File Upload API
    const botRes = await deliver({
      kind: 'overlay', mode: 'page',
      text: ('PartChunk ' + 'y'.repeat(2700) + '\n\n').repeat(50),
      source: 's', page: { url: `${base}/docs/intro`, title: 'Bot Docs' },
      fullMarkdown: '# Full Bot Markdown\nARCH_SUBPAGE_TOKEN'
    }, { slackMode: 'bot', slackApiBase: `${base}/slack-api`, slackToken: 'xoxb-test', slackChannel: 'C123', sendFullContentToSlack: true, threadReplies: true });

    const singleMain = singleFiles.find((f) => /single\.md$/.test(f.filename));
    const singleSource = singleFiles.find((f) => /\.source\.md$/.test(f.filename));
    const multiMain = multiFiles.find((f) => /multi\.md$/.test(f.filename));
    const multiParts = multiFiles.filter((f) => /\.source\.part\d+\.md$/.test(f.filename));

    return {
      cleanRes, mrOut,
      partCount: hugePayloads.length, hasTrunc: JSON.stringify(hugePayloads).includes('truncated'), part1Text: hugePayloads[0]?.text,
      dlUrl, bmScope, ckRes: { k1, k2, kT, kC }, deferRes, fatalRes, botRes,
      singleSplit: {
        res: singleSplitRes,
        mainUnderLimit: singleMain ? singleMain.bytes < 1_500_000 : false,
        hasWikiLink: singleMain ? /\[\[[^|\]]+\.source\|Полный исходный архив страницы\]\]/.test(singleMain.text) : false,
        sourceHasToken: singleSource ? singleSource.text.includes('BIG_SRC_TOKEN') : false
      },
      multiSplit: {
        res: multiSplitRes,
        partsCount: multiParts.length,
        allUnderLimit: multiFiles.every((f) => f.bytes <= 1_500_000),
        hasPartLinks: multiMain ? /\.source\.part1\|Полный исходный архив страницы \(часть 1\//.test(multiMain.text) : false,
        tailPreserved: multiParts.some((f) => f.text.includes('FINAL_PART_MARKER_999'))
      },
      // Obsidian footnote ordering & onDeterminingFilename fix check
      obsBugfix: await (async () => {
        const fixedMd = RoxLensObsidian.buildObsidianNote({
          url: 'https://github.com/id-2/0-macro',
          title: 'id-2/0-macro',
          domain: 'github.com',
          date: '2026-12-14',
          sections: ['Использует [[hl:green|SolidJS]] и [[hl:blue|CRDT]].', '', '', ''],
          glossary: [
            { term: 'SolidJS', kind: 'term', what: 'Фреймворк UI', whyNeed: 'Скорость', whyImportant: 'Сигналы' },
            { term: 'CRDT', kind: 'abbr', what: 'Синхронизация', whyNeed: 'Без конфликтов', whyImportant: 'Офлайн' }
          ],
          entities: [], urls: [], subpages: [], rawPageMd: 'raw'
        });
        const origDl = chrome.downloads.download;
        let detName = null;
        try {
          chrome.downloads.download = (_opts, cb) => cb?.(987);
          await RoxLensObsidian.writeObsidianFile({ obsidianMode: 'downloads', obsidianSubfolder: 'RoxLens-Obsidian' }, '2026-12-14/github.com/test.md', '# Hello');
          detName = RoxLensObsidian.resolvePendingDownloadFilename({ id: 987, url: '', byExtensionId: chrome.runtime.id });
        } finally {
          chrome.downloads.download = origDl;
        }
        return {
          validHlFootnote: fixedMd.includes('==SolidJS^[Что это:') && fixedMd.includes(']== <!-- hl:green -->') && !fixedMd.includes('<!-- hl:green -->]'),
          detName,
          thinkTriggered: await (async () => {
            let called = 0;
            const sObj = { baseUrl: `${base}/v1`, apiKey: 'test', model: 'm', temperature: 0.4, maxSectionTokens: 100 };
            await streamChat(
              sObj,
              [{ role: 'system', content: 'ТОЛЬКО раздел «Главное, Архитектура и Следствия»' }, { role: 'user', content: 'hi' }],
              () => {},
              new AbortController().signal,
              0,
              {},
              () => { called++; }
            );
            return called > 0;
          })()
        };
      })()
    };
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

  check('sw Obsidian >1.5MB safety splits single .source.md with [[...source|Полный исходный архив страницы]] and multi-part .source.partN.md within limit',
    swChecks.singleSplit.res?.sourceFiles?.length === 1 && swChecks.singleSplit.mainUnderLimit && swChecks.singleSplit.hasWikiLink && swChecks.singleSplit.sourceHasToken &&
    swChecks.multiSplit.partsCount >= 2 && swChecks.multiSplit.allUnderLimit && swChecks.multiSplit.hasPartLinks && swChecks.multiSplit.tailPreserved,
    JSON.stringify({ s: swChecks.singleSplit, m: { parts: swChecks.multiSplit.partsCount, ok: swChecks.multiSplit.allUnderLimit, tail: swChecks.multiSplit.tailPreserved } }));
  check('sw Obsidian converts [[hl:green|SolidJS]] + glossary without corrupting comment, resolves onDeterminingFilename path & detects <think> stream',
    swChecks.obsBugfix?.validHlFootnote && swChecks.obsBugfix?.detName === 'RoxLens-Obsidian/2026-12-14/github.com/test.md' && swChecks.obsBugfix?.thinkTriggered,
    JSON.stringify(swChecks.obsBugfix));

  check('sw zero-truncation buildPayloads splits huge overlays into [Часть 1/N]..[Часть N/N] with zero truncation',
    swChecks.partCount >= 2 && !swChecks.hasTrunc && /\[Часть 1\/\d+\]/.test(swChecks.part1Text),
    `parts=${swChecks.partCount} title=${swChecks.part1Text}`);
  check('sw Obsidian download URL generates valid UTF-8 base64 markdown data URL',
    swChecks.dlUrl.startsWith('data:text/markdown;charset=utf-8;base64,'));
  check('sw cleanSection strips repeated titles (6 cases) and keeps real body',
    swChecks.cleanRes[0] === 'Body' && swChecks.cleanRes[1] === 'Body' && swChecks.cleanRes[2] === 'Body' &&
    /- a/.test(swChecks.cleanRes[3]) && /Body/.test(swChecks.cleanRes[4]) && swChecks.cleanRes[5] === 'plain body',
    JSON.stringify(swChecks.cleanRes));
  check('sw mdToMrkdwn golden converts bold, italic, red highlight and key',
    swChecks.mrOut.includes('*жирно*') && swChecks.mrOut.includes('_оговорка_') &&
    swChecks.mrOut.includes('⚠️ *риск*') && swChecks.mrOut.includes('*ключ* 🔑') && !/\*оговорка\*/.test(swChecks.mrOut),
    swChecks.mrOut);
  check('sw buildMessages scopes page sections (KV 3-msg prefix identical), routes fastModel, overview subpage bundle & ask prompt',
    /ТОЛЬКО раздел/.test(swChecks.bmScope.page0) && /см. «Главное, Архитектура и Следствия»/.test(swChecks.bmScope.page1) &&
    swChecks.bmScope.kvSameSys && swChecks.bmScope.kvSameUser &&
    swChecks.bmScope.fastRouting.s0 === swChecks.bmScope.fastRouting.s0 && swChecks.bmScope.fastRouting.s0 !== 'fast-m' &&
    swChecks.bmScope.fastRouting.s1 === 'fast-m' && swChecks.bmScope.fastRouting.s3 === 'fast-m' &&
    swChecks.bmScope.fastRouting.s4 === 'fast-m' && swChecks.bmScope.fastRouting.pref === 'fast-m' &&
    /КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО/.test(swChecks.bmScope.ask) && swChecks.bmScope.ovSub.includes('SUB_OV_CTX'),
    JSON.stringify(swChecks.bmScope.fastRouting));
  check('sw cacheKey prefix is stable and varies with temperature and context',
    swChecks.ckRes.k1 === swChecks.ckRes.k2 && swChecks.ckRes.k1.startsWith('c:') &&
    swChecks.ckRes.kT !== swChecks.ckRes.k1 && swChecks.ckRes.kC !== swChecks.ckRes.k1,
    JSON.stringify(swChecks.ckRes));
  check('sw deliver defers an overlay whose highlight is still queued', swChecks.deferRes?.defer === true, JSON.stringify(swChecks.deferRes));
  check('sw deliver drops an overlay with an unresolvable parent', swChecks.fatalRes?.fatal === 'parent_failed', JSON.stringify(swChecks.fatalRes));

  // E: Options queue pause, queueList row, auto-flush + list empty on save, and Drop ✕
  await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await sw.evaluate(async (base) => {
    const st = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...st, obsidianEnabled: false, slackMode: 'webhook', slackWebhook: `${base}/missing`, sendOverlays: true, sendHighlights: true } });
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
  check('queue: webhook 404 pauses the highlight in the outbox, nothing posted', pausedOk && hooks.length === hooksQ, `paused=${pausedOk}`);

  const opt2 = await ctx.newPage();
  await opt2.goto(`chrome-extension://${extId}/options.html`);
  const rowShown = await waitFor(async () => /highlight/.test(await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')), 8000);
  const rowText = await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '');
  check('queue: options queueList shows the paused highlight with its error', rowShown && /paused|404/.test(rowText), rowText.slice(0, 120));

  await opt2.fill('#slackWebhook', `${BASE}/hook`);
  await opt2.click('#save');
  const flushedOk = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await opt2.reload();
  const listEmpty = await waitFor(async () => (await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')) === '', 8000);
  check('queue: fixing the webhook in options and saving auto-flushes (+1 hook, list empties)',
    flushedOk && hooks.length === hooksQ + 1 && listEmpty);

  const hooksD = hooks.length;
  await sw.evaluate(async (base) => {
    const st = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...st, slackWebhook: `${base}/missing` } });
  }, BASE);
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 10, p, 50); });
  await page.keyboard.press('s');
  const paused2 = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 1), 8000);
  await opt2.reload();
  const row2 = await waitFor(async () => /highlight/.test(await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')), 8000);
  await opt2.click('#queueList li button');
  const droppedOk = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 8000);
  const droppedEmpty = await waitFor(async () => (await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')) === '', 8000);
  await opt2.close();
  check('queue: Drop ✕ discards the paused item, outbox empty, hooks unchanged',
    paused2 && row2 && droppedOk && droppedEmpty && hooks.length === hooksD);

  // F: Prefetch + join + Zero-card ask + Full 4-section failure + Width extremes
  await sw.evaluate(async (base) => {
    const st = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...st, slackWebhook: `${base}/hook` }, overlayOpen: false });
  }, BASE);
  await page.goto(`${BASE}/page`);
  await page.waitForTimeout(500);
  const callsF = llmCalls.length;
  const box = await page.locator('#p').boundingBox();
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 5, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  const preOk = await waitFor(() => llmCalls.length === callsF + 1, 8000);
  const preCall = llmCalls.at(-1);
  check('prefetch warms exactly one TL;DR section while the selection settles',
    preOk && /ТОЛЬКО раздел «TL;DR»/.test(preCall?.messages?.[2]?.content || preCall?.messages?.[0]?.content || ''));
  await page.keyboard.press('q');
  const joinOk = await waitFor(() => llmCalls.length === callsF + 4, 15000);
  const joinDone = await waitFor(() => shadow(`r && /s(?:\s*(?:·\s*)?Obsidian.*)?$|из кэша/.test(r.querySelector('.card .status')?.textContent || '')`), 10000);
  check('q joins the prefetched job: card done, exactly +3 more calls', joinOk && joinDone);

  // Ask with zero cards sends (нет предыдущей карточки) and creates an Ответ card
  const midZ = await center('.panel');
  await page.mouse.move(midZ.x, midZ.y);
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.keyboard.press('x');
  const zeroOk = await waitFor(() => shadow(`r.querySelectorAll('.card').length === 0`), 3000);
  const callsZ = llmCalls.length;
  await isolated(`(r.querySelector('.ask textarea').focus(), true)`);
  await page.keyboard.type('What is a cache?');
  await page.keyboard.press('Enter');
  const askZeroSent = await waitFor(() => llmCalls.length === callsZ + 1, 8000);
  const askZeroMsg = llmCalls.at(-1)?.messages?.[1]?.content || '';
  await waitFor(newestDone, 10000);
  const askZeroLabel = await shadow(`r.querySelector('.card .meta b').textContent`);
  await page.keyboard.press('Escape');
  const askZeroBlurred = await shadow(`r.activeElement === null`);
  check('ask with zero cards sends (нет предыдущей карточки) and makes an Ответ card',
    zeroOk && askZeroSent && askZeroLabel === 'Ответ' && /\(нет предыдущей карточки\)/.test(askZeroMsg) && askZeroBlurred);

  // Full failure of all 4 sections reports ошибка
  await fetch(`${BASE}/fail?scope=${encodeURIComponent('ТОЛЬКО раздел')}`);
  const callsF2 = llmCalls.length;
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 10, p, 70); });
  await page.keyboard.press('q');
  const failOk = await waitFor(async () => llmCalls.length === callsF2 + 4 && /ошибка/.test(await shadow(`r.querySelector('.card .status')?.textContent || ''`)), 15000);
  const failErrText = await shadow(`r.querySelector('.card .err')?.textContent || ''`);
  await fetch(`${BASE}/fail?off=1`);
  check('full failure of all 4 sections reports ошибка with a non-empty error (+4 calls)',
    failOk && failErrText.length > 0);

  // Width extremes: 380 / 900 / 1100 / 760 apply on toggle
  for (const w of [380, 900, 1100, 760]) {
    await sw.evaluate(async (width) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, width } });
    }, w);
    await page.keyboard.press('/');
    await page.keyboard.press('/');
    const matchedW = await waitFor(() => shadow(`Math.abs(Math.round(r.querySelector('.panel').getBoundingClientRect().width) - ${w}) <= 2`), 3000);
    const shownW = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
    check(`width ${w} applies on toggle`, matchedW && Math.abs(shownW - w) <= 2, `panel=${shownW}`);
  }

  // G: keysRequirePanel & editor guard
  await sw.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, keysRequirePanel: true } }); });
  await page.keyboard.press('/');
  await page.keyboard.press('/');
  await page.keyboard.press('/');
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 12); });
  const callsK = llmCalls.length;
  const cardsK = await shadow(`r.querySelectorAll('.card').length`);
  await page.keyboard.press('q');
  await page.waitForTimeout(600);
  check('keysRequirePanel: hidden-panel q sends nothing and adds no card',
    llmCalls.length === callsK && (await shadow(`r.querySelectorAll('.card').length`)) === cardsK);
  await page.keyboard.press('/');
  await page.keyboard.press('q');
  const gateOk = await waitFor(() => llmCalls.length === callsK + 4, 15000);
  const gateDone = await waitFor(newestDone, 10000);
  check('keysRequirePanel: shown-panel q streams a card (+4 calls)', gateOk && gateDone);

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

  // ---- NEW v0.9.0 WAVES 1-3 CHECKS ----
  // H1: Service-worker unit checks (BM25 middle-section retrieval, JSON repair & entity norm, Obsidian skipUnchanged & chat sync, IDB KB search/stats/NDJSON/prune)
  const v090Sw = await sw.evaluate(async (base) => {
    const bigSections = [
      '# Intro\nGeneric introduction about caching and distributed state.',
      '# Middleware\nSome unrelated middle content mentioning MIDDLE_NEEDLE_XYZ telemetry pipeline and consensus epochs.',
      '# Outro\nFinal closing remarks about deployment and monitoring.'
    ];
    const hugeBody = [
      bigSections[0],
      'filler paragraph '.repeat(600),
      bigSections[1],
      'filler paragraph '.repeat(600),
      bigSections[2]
    ].join('\n\n');
    const chatCtx = RoxLensShared.buildChatContext(
      { mainPage: { title: 'HugeDoc', url: 'http://huge.test/', markdown: hugeBody }, subpages: [] },
      'MIDDLE_NEEDLE_XYZ telemetry pipeline',
      2800
    );

    const brokenJson = '```json\n{\n  "glossary": [{ "term": "QUIC", "kind": "abbr", "what": "UDP transport", }],\n  "entities": [{ "name": "Next.js", "category": "Технологии и фреймворки", }, { "name": "nextjs", "category": "Технологии и фреймворки" }]\n}\n```';
    const parsedBroken = RoxLensShared.parseGlossaryAndEntities(brokenJson);
    const mergedEnt = RoxLensShared.mergeEntities(parsedBroken.entities, [{ name: 'NEXTJS', category: 'Технологии и фреймворки' }]);

    const obsCfg = { obsidianEnabled: true, obsidianMode: 'rest', obsidianApiUrl: base, obsidianApiKey: 'k9', obsidianVaultFolder: 'RoxV9', obsidianSkipUnchanged: true };
    const rObs1 = await RoxLensObsidian.savePageToObsidian(obsCfg, { url: 'http://obs9.test/p', title: 'Obs9', contentHash: 'h9', tldr: 'T', sections: ['A', 'B', 'C', 'D'], rawPageMd: 'raw' });
    const rObs2 = await RoxLensObsidian.savePageToObsidian(obsCfg, { url: 'http://obs9.test/p', title: 'Obs9', contentHash: 'h9', tldr: 'T', sections: ['A', 'B', 'C', 'D'], rawPageMd: 'raw' });
    const rObsChat = await RoxLensObsidian.appendChatToObsidian(obsCfg, { url: 'http://obs9.test/p', title: 'Obs9', qaPairs: [{ question: 'Зачем QUIC?', answer: 'Для 0-RTT и мультиплексирования.' }] });

    await RoxLensIDB.savePageSummary({
      url: 'http://kb9.test/page', title: 'KB9 Article', contentHash: 'kbh',
      sections: ['Summary with UNIQUE_KB9_TOKEN and architecture details', '', '', ''],
      glossary: [{ term: 'QUIC', what: 'Протокол' }], entities: [{ name: 'Rox Lens' }], savedAt: Date.now()
    });
    const kbRes = await RoxLensIDB.searchKnowledgeBase('UNIQUE_KB9_TOKEN', 10);
    const stStats = await RoxLensIDB.getStorageStats();
    const ndj = await RoxLensIDB.exportAuditNDJSON({ maxItems: 50 });
    const pruned = await RoxLensIDB.pruneOldData({ auditRetentionDays: 90 });

    return {
      chatHasNeedle: chatCtx.includes('MIDDLE_NEEDLE_XYZ') && chatCtx.includes('Intro'),
      repairedGloss: parsedBroken.glossary.length === 1 && parsedBroken.glossary[0].term === 'QUIC',
      dedupEnt: mergedEnt.length === 1,
      obsSkip: !rObs1.skippedDuplicate && rObs2.skippedDuplicate === true,
      obsChatOk: !!rObsChat.ok,
      kbFound: kbRes.some((x) => x.url === 'http://kb9.test/page'),
      statsOk: (stStats.pageSummaries || 0) >= 1 && (stStats.pages || 0) >= 1,
      ndjsonOk: ndj.count >= 1 && ndj.ndjson.split('\n').every((line) => { try { JSON.parse(line); return true; } catch { return false; } }),
      pruneOk: typeof pruned.removed?.auditLog === 'number'
    };
  }, BASE);
  const obs9ChatWrite = obsidianWrites.filter((w) => /RoxV9\//.test(w.path) && /Диалог по странице \(Chat\)/.test(w.body)).pop();
  check('v0.9.0 SW: BM25 middle-section chat retrieval, broken JSON repair & entity norm, Obsidian skipUnchanged + chat append, IDB KB search/stats/NDJSON/prune',
    v090Sw.chatHasNeedle && v090Sw.repairedGloss && v090Sw.dedupEnt && v090Sw.obsSkip &&
    v090Sw.obsChatOk && !!obs9ChatWrite && /Для 0-RTT и мультиплексирования/.test(obs9ChatWrite?.body || '') &&
    v090Sw.kbFound && v090Sw.statsOk && v090Sw.ndjsonOk && v090Sw.pruneOk,
    JSON.stringify({ ...v090Sw, hasChatWrite: !!obs9ChatWrite }));

  // H2: Shadow DOM extraction, signalMarkdown chrome removal, NOISE_SUBPAGE_RE/UTM dedup, GFM table/tasks/auto-linker mark & hyphen boundary
  await page.goto(`${BASE}/shadow-noise`);
  await page.waitForTimeout(300);
  const extV090 = await shadow(`(() => {
    const full = RoxLensExtractor.extractFullPageMarkdown(document, location.href);
    const sig = RoxLensExtractor.extractSignalMarkdown(document, location.href);
    const subs = RoxLensExtractor.discoverSubpages(document, location.href, 10);
    const ddp = RoxLensExtractor.dedupeSubpageBoilerplate('Site Navigation Banner Header\\nSecondary Nav Link Row\\nUnique main text', [
      { url: 'http://e/1', title: 'S1', markdown: 'Site Navigation Banner Header\\nSecondary Nav Link Row\\nSUB1_BODY' },
      { url: 'http://e/2', title: 'S2', markdown: 'Site Navigation Banner Header\\nSecondary Nav Link Row\\nSUB2_BODY' }
    ]);
    return { full, sig, subs, ddp };
  })()`);
  check('v0.9.0 extractor: traverses Shadow DOM, strips chrome in signalMarkdown, filters /login+/pricing & UTM dups, dedupes subpage boilerplate',
    extV090.full.includes('SHADOW_DOM_SECRET_TOKEN') &&
    extV090.sig.includes('SIGNAL_MAIN_BODY_TOKEN') && !extV090.sig.includes('Site Header Banner') && !extV090.sig.includes('Copyright 2026') &&
    extV090.subs.some((s) => /real-guide$/.test(s.url)) && !extV090.subs.some((s) => /login|pricing|utm_/.test(s.url)) &&
    extV090.subs.length === 1 && !extV090.ddp[0].signalMarkdown.includes('Site Navigation Banner Header') && extV090.ddp[0].signalMarkdown.includes('SUB1_BODY'),
    JSON.stringify({ subs: extV090.subs, ddp0: extV090.ddp[0]?.signalMarkdown }));

  // H3: 0ms IDB reload hydration ('из базы') on revisiting /docs/intro + Sticky .col.side + .rx-sec-nav + .gloss-filter + clickable .obs-badge + GFM/AutoLink
  await sw.evaluate(async (base) => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, keysRequirePanel: false, obsidianEnabled: true, obsidianMode: 'rest', obsidianApiUrl: base, obsidianApiKey: 'obs-test-key', obsidianVaultFolder: 'RoxLens', sendAutoSummaries: false }, overlayOpen: true });
  }, BASE);
  const callsBeforeHydrate = llmCalls.length;
  await page.goto(`${BASE}/docs/intro`);
  const hydratedOk = await waitFor(() => shadow(`(() => {
    const c = r?.querySelector('.card');
    return c && c.classList.contains('is-done') && c.querySelector('.status')?.textContent?.includes('из базы');
  })()`), 6000);
  check('v0.9.0 0ms IDB hydration: revisiting unchanged /docs/intro renders card from IDB with 0 extra LLM calls',
    hydratedOk && llmCalls.length === callsBeforeHydrate,
    `calls=+${llmCalls.length - callsBeforeHydrate}`);

  const uiV090 = await shadow(`(() => {
    const side = r.querySelector('.card .col.side');
    const pills = [...r.querySelectorAll('.card .rx-sec-pill')];
    const stopHiddenWhenDone = getComputedStyle(r.querySelector('.card [data-act=stop]')).display === 'none';
    const gf = side?.querySelector('.gloss-filter');
    let filteredHidden = 0;
    if (gf) {
      gf.value = 'crdt';
      gf.dispatchEvent(new Event('input', { bubbles: true }));
      filteredHidden = [...side.querySelectorAll('.gloss-card')].filter((c) => c.style.display === 'none').length;
      gf.value = '';
      gf.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const mdDiv = document.createElement('div');
    mdDiv.innerHTML = '';
    const autoInMark = [...r.querySelectorAll('.col.main mark.key .rx-autolink[data-tip]')].some((e) => e.textContent === 'SSE');
    return {
      stickySide: side ? getComputedStyle(side).position : '',
      secNavCount: pills.length,
      stopHiddenWhenDone,
      filteredHidden,
      autoInMark
    };
  })()`);
  check('v0.9.0 UI: sticky .col.side, 4-pill .rx-sec-nav, hidden Stop button when done, live .gloss-filter & auto-link inside <mark class="key">',
    uiV090.stickySide === 'sticky' && uiV090.secNavCount === 4 && uiV090.stopHiddenWhenDone && uiV090.filteredHidden >= 1 && uiV090.autoInMark,
    JSON.stringify(uiV090));

  // H4: Float toggle + bottom grip resize + clamp + per-domain toggle (Авто -> Вручную -> Выкл) + quick chip & Shift+Enter textarea
  const floatBtn = await center('[data-act=float]');
  await page.mouse.click(floatBtn.x, floatBtn.y);
  const floatOn = await waitFor(() => shadow(`r.querySelector('.panel').classList.contains('floating')`), 2000);
  const gripBPos = await center('.grip-b');
  await page.mouse.move(gripBPos.x, gripBPos.y);
  await page.mouse.down();
  await page.mouse.move(gripBPos.x, Math.max(260, gripBPos.y - 140), { steps: 6 });
  await page.mouse.up();
  const resizedH = await waitFor(async () => (await storedSettings()).panelHeight > 200 && (await storedSettings()).panelHeight < 700, 3000);
  await page.mouse.click(floatBtn.x, floatBtn.y);
  await waitFor(() => shadow(`!r.querySelector('.panel').classList.contains('floating')`), 2000);

  const domBtn = await center('[data-act=domain]');
  await page.mouse.click(domBtn.x, domBtn.y);
  const domManual = await waitFor(() => shadow(`r.querySelector('[data-act=domain]').getAttribute('data-domain-mode') === 'manual'`), 2000);
  const callsAfterManual = llmCalls.length;
  await page.goto(`${BASE}/article`);
  await page.waitForTimeout(700);
  const manualSkippedAuto = llmCalls.length === callsAfterManual;
  await page.mouse.click(domBtn.x, domBtn.y); // -> never
  await page.mouse.click(domBtn.x, domBtn.y); // -> auto
  await waitFor(() => shadow(`r.querySelector('[data-act=domain]').getAttribute('data-domain-mode') === 'auto'`), 2000);

  check('v0.9.0 chrome controls: float toggle + bottom grip height resize, and domain mode Авто→Вручную suppresses auto-summary',
    floatOn && resizedH && domManual && manualSkippedAuto,
    JSON.stringify({ floatOn, resizedH, domManual, manualSkippedAuto }));

  // H5: Multi-line Shift+Enter + .ask-chip click
  await isolated(`(r.querySelector('.ask textarea').focus(), true)`);
  await page.keyboard.type('Line1');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await page.keyboard.type('Line2');
  const multiVal = await shadow(`r.querySelector('.ask textarea').value`);
  await isolated(`(r.querySelector('.ask textarea').value = '', true)`);
  const callsChip = llmCalls.length;
  const firstChip = await center('.ask-chip');
  await page.mouse.click(firstChip.x, firstChip.y);
  const chipSent = await waitFor(() => llmCalls.length === callsChip + 1, 8000);
  await waitFor(newestDone, 8000);
  check('v0.9.0 chat: Shift+Enter keeps multiline text & clicking .ask-chip submits prompt',
    multiVal === 'Line1\nLine2' && chipSent, JSON.stringify({ multiVal, chipSent }));

  // H6: Abort running streams via Stop button (■ Стоп) on /slow-stream
  await page.goto(`${BASE}/slow-stream`);
  const stopBtnReady = await waitFor(() => shadow(`(() => { const b = r?.querySelector('.card:not(.is-done) [data-act=stop]'); return b && getComputedStyle(b).display !== 'none'; })()`), 6000);
  let stoppedCleanly = false;
  if (stopBtnReady) {
    const stopPos = await center('.card:not(.is-done) [data-act=stop]');
    await page.mouse.click(stopPos.x, stopPos.y);
    stoppedCleanly = await waitFor(() => shadow(`(() => { const c = r.querySelector('.card'); return c?.classList.contains('is-done') && /остановлено|отменено/.test(c.querySelector('.status')?.textContent || ''); })()`), 3000);
  }
  await page.waitForTimeout(200);
  const schedStats = await sw.evaluate(() => llmScheduler.stats());
  check('v0.9.0 Stop button aborts streaming cleanly, marks .is-done & drains active scheduler',
    stopBtnReady && stoppedCleanly && schedStats.active === 0, JSON.stringify({ stopBtnReady, stoppedCleanly, schedStats }));

  // H7: Options Knowledge Base Search UI + snippet check
  const optKb = await ctx.newPage();
  await optKb.goto(`chrome-extension://${extId}/options.html`);
  await optKb.fill('#kbSearchInput', 'UNIQUE_KB9_TOKEN');
  await optKb.click('#kbSearchBtn');
  const kbUiOk = await waitFor(async () => {
    const txt = await optKb.evaluate(() => document.getElementById('kbResults')?.textContent || '');
    return /KB9 Article/.test(txt) && /UNIQUE_KB9_TOKEN/.test(txt);
  }, 4000);
  const statsText = await optKb.evaluate(() => document.getElementById('storageStats')?.textContent || '');
  await optKb.close();
  check('v0.9.0 options KB search finds saved UNIQUE_KB9_TOKEN entry with snippet preview and displays storage stats',
    kbUiOk && /страниц:\s*\d+/.test(statsText), statsText);

  // H8: v0.9.1 hardening & polish checks (glossary dedup, Obsidian hyphen boundary, rich <hr>/table/tasklist/code copy, Escape legend->panel, SPA abort)
  const v091Sw = await sw.evaluate(() => {
    const dupGloss = RoxLensShared.parseGlossaryAndEntities(JSON.stringify({
      glossary: [
        { term: 'SSE', kind: 'abbr', what: 'Short def' },
        { term: 'sse', kind: 'abbr', what: 'Server-Sent Events — потоковый протокол', whyNeed: 'Для токенов', whyImportant: 'Быстрее' }
      ],
      entities: []
    }));
    const obsText = RoxLensObsidian.buildObsidianNote({
      url: 'http://hyp.test/', title: 'Hyphen Test', domain: 'hyp.test', date: '2026-12-14',
      sections: ['Использует non-SSE-slug и отдельный SSE.', '', '', ''],
      glossary: [{ term: 'SSE', kind: 'abbr', what: 'Stream', whyNeed: 'RT', whyImportant: 'Latency' }],
      entities: [], urls: [], subpages: [], rawPageMd: 'raw'
    });
    return {
      dedupCount: dupGloss.glossary.length,
      keptRicher: dupGloss.glossary[0]?.whyNeed === 'Для токенов',
      safeHyphen: obsText.includes('non-SSE-slug') && !obsText.includes('non-SSE^[') && /отдельный SSE\^\[/.test(obsText)
    };
  });
  check('v0.9.1 SW: deduplicates case-insensitive glossary keeping richer entry & respects hyphen boundaries in Obsidian footnotes',
    v091Sw.dedupCount === 1 && v091Sw.keptRicher && v091Sw.safeHyphen, JSON.stringify(v091Sw));

  // Rich Markdown (<hr>, GFM table, task checkboxes, .rx-code-copy) via real ask flow + Escape hierarchy (legend -> panel)
  const legendBtn2 = await center('.hbtn-txt[data-act=legend]');
  await page.mouse.click(legendBtn2.x, legendBtn2.y);
  const legOpened = await waitFor(() => shadow(`r.querySelector('.legend-pop').classList.contains('on')`), 2000);
  await page.keyboard.press('Escape');
  const legClosedPanelOpen = await waitFor(() => shadow(`!r.querySelector('.legend-pop').classList.contains('on') && r.querySelector('.panel').classList.contains('on')`), 2000);

  await isolated(`(r.querySelector('.ask textarea').focus(), true)`);
  await page.keyboard.type('RENDER_RICH_MD_TEST');
  await page.keyboard.press('Enter');
  await waitFor(newestDone, 8000);
  const richMd = await shadow(`(() => {
    const b = r.querySelector('.card .body');
    return {
      hr: b.querySelectorAll('hr').length,
      table: b.querySelectorAll('table th').length === 2 && b.querySelectorAll('table td').length === 2,
      checked: b.querySelectorAll('input[type="checkbox"]:checked').length === 1,
      unchecked: b.querySelectorAll('input[type="checkbox"]:not(:checked)').length === 1,
      codeCopy: b.querySelectorAll('.rx-code-copy').length >= 1
    };
  })()`);
  check('v0.9.1 UI: Escape closes legend before hiding panel, and md() renders <hr>, GFM table, checkboxes & code copy',
    legOpened && legClosedPanelOpen && richMd.hr >= 1 && richMd.table && richMd.checked && richMd.unchecked && richMd.codeCopy,
    JSON.stringify({ legOpened, legClosedPanelOpen, ...richMd }));

  // SPA route change aborts in-flight auto-summary card cleanly
  await page.goto(`${BASE}/slow-stream`);
  const inFlightReady = await waitFor(() => shadow(`(() => { const c = r?.querySelector('.card'); return c && !c.classList.contains('is-done'); })()`), 5000);
  await page.evaluate(() => {
    history.pushState({}, '', '/spa/aborted-next');
    document.body.innerHTML = '<main><p>New short view after SPA route change</p></main>';
  });
  const spaAborted = await waitFor(() => shadow(`(() => { const c = r?.querySelector('.card'); return c && c.classList.contains('is-done') && /остановлено|отменено/.test(c.querySelector('.status')?.textContent || ''); })()`), 4000);
  check('v0.9.1 SPA: pushState navigation aborts in-flight auto-summary stream cleanly',
    inFlightReady && spaAborted, JSON.stringify({ inFlightReady, spaAborted }));

  // ---- NEW v0.10.0 CONCURRENCY & INSIGHTFULNESS CHECKS ----
  await fetch(`${BASE}/transient503?n=1`);
  const v0100Sw = await sw.evaluate(async (base) => {
    const s = await getSettings();
    const kinds = {
      repo: RoxLensShared.detectPageKind('https://github.com/org/proj', 'README', '```js\ncode\n```'),
      docs: RoxLensShared.detectPageKind('https://example.com/docs/api', 'API Guide', 'Endpoints'),
      paper: RoxLensShared.detectPageKind('https://arxiv.org/abs/2501.00001', 'Paper', 'Abstract ... Experiments ... References'),
      discussion: RoxLensShared.detectPageKind('https://news.ycombinator.com/item?id=1', 'HN thread', 'comments'),
      article: RoxLensShared.detectPageKind('https://blog.example.com/post', 'Essay', 'Thoughts on design')
    };

    const m0 = buildMessages(s, {
      mode: 'page', pageKind: 'repo',
      relatedKnowledge: [{ title: 'Past CRDT Note', url: 'http://past.test/crdt', domain: 'past.test', sharedTerms: ['crdt'], tldr: 'Past CRDT summary' }],
      selection: 'repo text', page: { title: 'MyRepo', url: 'https://github.com/org/myrepo' }
    }, 0);
    const m4 = buildMessages(s, {
      mode: 'page', pageKind: 'repo',
      relatedKnowledge: [{ title: 'Past CRDT Note', url: 'http://past.test/crdt', domain: 'past.test', sharedTerms: ['crdt'], tldr: 'Past CRDT summary' }],
      selection: 'repo text', page: { title: 'MyRepo', url: 'https://github.com/org/myrepo' }
    }, 4);

    // Scheduler priority check (maxConc = 1): while blocker holds active slot, priority 0 jumps ahead of priority 4
    const order2 = [];
    let rel2;
    const g2 = new Promise((r) => { rel2 = r; });
    const tBlock = llmScheduler.schedule(async () => { await g2; order2.push('block'); }, { priority: 2, maxConc: 1 });
    const tLow = llmScheduler.schedule(async () => { order2.push('low4'); }, { priority: 4, maxConc: 1 });
    const tHigh = llmScheduler.schedule(async () => { order2.push('high0'); }, { priority: 0, maxConc: 1 });
    rel2();
    await Promise.all([tBlock, tLow, tHigh]);

    // AIMD 429 halve + noteSuccess recovery
    await llmScheduler.schedule(async () => 'ok', { priority: 1, maxConc: 12 });
    llmScheduler.noteRateLimit(1);
    const halvedLimit = llmScheduler.stats().effectiveLimit;
    llmScheduler.noteSuccess();
    llmScheduler.noteSuccess();
    const recoveredLimit = llmScheduler.stats().effectiveLimit;

    // Transient 503 retry recovery
    const sRetry = { ...s, baseUrl: `${base}/v1`, apiKey: 'test', model: 'm', temperature: 0.4, maxSectionTokens: 128 };
    const retryText = await streamChat(sRetry, [{ role: 'user', content: 'TRANSIENT_503_ONCE ping' }], () => {});

    // Related knowledge lookup in IDB
    const relHits = await RoxLensIDB.findRelatedKnowledge('http://new.test/crdt', 'CRDT SSE convergence telemetry', 4);

    return {
      kinds,
      kvSame: m0[0].content === m4[0].content && m0[1].content === m4[1].content,
      hasLens: m0[1].content.includes('<page_lens>') && m0[1].content.includes('репозиторий'),
      hasRel: m0[1].content.includes('<related_knowledge>') && m0[1].content.includes('Past CRDT Note'),
      insightPrompt: /Вердикт и фильтр хайпа/.test(m0[2].content) && /Слепые зоны/.test(m0[2].content),
      prioOrder: order2,
      halvedLimit,
      recoveredLimit,
      retryOk: retryText.includes('Caching keeps'),
      relFound: relHits.length >= 1 && relHits.some((x) => /KB9 Article|Docs Intro/.test(x.title))
    };
  }, BASE);
  check('v0.10.0 SW: pageKind lenses + KV prefix, AIMD priority scheduler, 503 retry recovery & IDB findRelatedKnowledge',
    v0100Sw.kinds.repo === 'repo' && v0100Sw.kinds.docs === 'docs' && v0100Sw.kinds.paper === 'paper' &&
    v0100Sw.kinds.discussion === 'discussion' && v0100Sw.kinds.article === 'article' &&
    v0100Sw.kvSame && v0100Sw.hasLens && v0100Sw.hasRel && v0100Sw.insightPrompt &&
    v0100Sw.prioOrder.join(',') === 'block,high0,low4' &&
    v0100Sw.halvedLimit === 6 && v0100Sw.recoveredLimit === 7 &&
    v0100Sw.retryOk && v0100Sw.relFound,
    JSON.stringify(v0100Sw));

  // E2E /related-test: verifies live <related_knowledge> badge, pageKind badge, TTFT telemetry & 5 analytical chips
  await sw.evaluate(async (base) => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, baseUrl: `${base}/v1`, apiKey: 'test', model: 'm', obsidianEnabled: false, sendAutoSummaries: false }, overlayOpen: true });
  }, BASE);
  const callsRel = llmCalls.length;
  await page.goto(`${BASE}/related-test`);
  await waitFor(newestDone, 10000);
  const relUi = await shadow(`(() => {
    const c = r.querySelector('.card');
    return {
      kindBadge: c?.querySelector('.rx-kind-badge')?.textContent || '',
      relBadge: c?.querySelector('.rx-rel-badge')?.textContent || '',
      statusTitle: c?.querySelector('.status')?.title || '',
      chipCount: r.querySelectorAll('.ask-chip').length
    };
  })()`);
  const relPromptHasKnowledge = llmCalls.slice(callsRel).some((c) => c.messages?.[1]?.content?.includes('<related_knowledge>'));
  check('v0.10.0 UI & Cross-Knowledge: renders pageKind badge, 🔗 related badge, TTFT telemetry tooltip & 5 analytical chips',
    relUi.kindBadge === 'Article' && /🔗 \d+ связ\./.test(relUi.relBadge) &&
    /TTFT:/.test(relUi.statusTitle) && relUi.chipCount === 5 && relPromptHasKnowledge,
    JSON.stringify({ ...relUi, relPromptHasKnowledge }));

  // Cache-first crawlSubpages avoids fetch calls when cached
  await page.goto(`${BASE}/docs/intro`);
  const cacheFirstOk = await shadow(`(async () => {
    const origFetch = window.fetch;
    let fetches = 0;
    window.fetch = (...a) => { fetches++; return origFetch(...a); };
    try {
      const res = await RoxLensExtractor.crawlSubpages(document, location.href, {
        maxSubpages: 10,
        concurrency: 8,
        getCached: async (urls) => Object.fromEntries(urls.map((u) => [u, { url: u, title: 'Cached', markdown: 'Cached body content '.repeat(12) }]))
      });
      return { count: res.length, fetches };
    } finally {
      window.fetch = origFetch;
    }
  })()`);
  check('v0.10.0 extractor: cache-first crawlSubpages hydrates cached subpages with zero fetch calls',
    cacheFirstOk.count === 2 && cacheFirstOk.fetches === 0, JSON.stringify(cacheFirstOk));
} finally {
  console.log(results.join('\n'));
  console.log(`hooks=${hooks.length} llmCalls=${llmCalls.length} obsidianWrites=${obsidianWrites.length} auditPosts=${auditPosts.length}`);
  if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
  await ctx.close();
  server.close();
}
