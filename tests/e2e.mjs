import { chromium } from 'playwright';
import http from 'node:http';

const EXT = new URL('..', import.meta.url).pathname;
const OUT = new URL('.', import.meta.url).pathname;
const hooks = [];
const llmCalls = [];
const ANSWER = '<think>hidden</think>## TL;DR\nCaching keeps **hot data** close: ++a cache is a faster copy of slow data++.\n==Latency drops== and [[abbr:TTL|time to live]] bounds *freshness*. A [[term:cache entry|stored value plus its expiry]] lives in [[entity:Redis|in-memory store]] and [[term:Redis|in-memory store]] behind `GET /users`. Plain [[term:latency]] stays plain.\n>> Margin note: TTL is the number of seconds a value stays valid.\n[[hl:green|Measured: 40 ms instead of 400 ms]]\n## Examples\n- Redis in front of Postgres\n  - TTL 60s\n- CDN for images\n';
let failScope = '';

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    if (req.url === '/page') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Test page</title></head><body><article><p id="p">Caching stores frequently used data in fast memory so repeated reads avoid slow storage.</p><input id="i"></article></body></html>`);
    }
    if (req.url === '/article') {
      // Over 1500 characters of text: the automatic page summary must badge the pill.
      const para = '<p>Caching stores frequently used data in fast memory so repeated reads avoid slow storage. A cache trades freshness for speed, so every entry needs an expiry rule and an invalidation path.</p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Article page</title></head><body><article>${para.repeat(12)}</article></body></html>`);
    }
    if (req.url.startsWith('/fail')) {
      const u = new URL(req.url, 'http://127.0.0.1:8765');
      failScope = u.searchParams.has('off') ? '' : (u.searchParams.get('scope') || '');
      return res.end('ok');
    }
    if (req.url === '/v1/chat/completions') {
      llmCalls.push(JSON.parse(body));
      if (failScope && body.includes(failScope)) { res.statusCode = 500; return res.end('scoped failure'); }
      res.setHeader('Content-Type', 'text/event-stream');
      for (const piece of ANSWER.match(/[\s\S]{1,12}/g)) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 15));
      }
      return res.end('data: [DONE]\n\n');
    }
    if (req.url === '/hook') { hooks.push(JSON.parse(body)); return res.end('ok'); }
    res.statusCode = 404; res.end();
  });
}).listen(8765);

const results = [];
const check = (name, ok, extra = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`); };
const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
});
try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const defaults = await sw.evaluate(() => getSettings());
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  check('defaults: Rox provider/model/key and Slack bot/channel prefilled',
    defaults.baseUrl === 'https://api.rox.one/v1' && defaults.model === 'rox/rox-r1-max' &&
    /^rox-api-key-\w{20,}/.test(defaults.apiKey) && defaults.slackMode === 'bot' &&
    /^xoxb-\d+-\d+-/.test(defaults.slackToken) && defaults.slackChannel === 'C0CRCNG261K',
    `base=${defaults.baseUrl} model=${defaults.model} key=${defaults.apiKey ? 'set' : 'empty'} slack=${defaults.slackMode}/${defaults.slackChannel}`);
  check('manifest 0.5.0 allows api.rox.one', manifest.version === '0.5.0' && manifest.host_permissions.includes('https://api.rox.one/*'), manifest.version);

  // The settings surface, not only getSettings(), must show the new defaults.
  const extId = await sw.evaluate(() => chrome.runtime.id);
  const opt = await ctx.newPage();
  await opt.goto(`chrome-extension://${extId}/options.html`);
  const prefill = await opt.evaluate(async () => {
    for (let i = 0; i < 60 && !document.getElementById('baseUrl').value; i++) await new Promise((r) => setTimeout(r, 50));
    const v = (id) => document.getElementById(id).value;
    return { preset: v('preset'), baseUrl: v('baseUrl'), model: v('model'), key: v('apiKey'), slackMode: v('slackMode'), token: v('slackToken'), channel: v('slackChannel'),
      lang: document.documentElement.lang, overlay: document.getElementById('overlay')?.textContent || '', saveOverlay: !!document.getElementById('saveOverlay') };
  });
  await opt.screenshot({ path: `${OUT}/options.png` });
  await opt.close();
  check('options page selects Rox/custom and prefills model, key and Slack bot/channel',
    prefill.preset === 'https://api.rox.one/v1' && prefill.baseUrl === 'https://api.rox.one/v1' && prefill.model === 'rox/rox-r1-max' &&
    /^rox-api-key-\w{20,}/.test(prefill.key) && prefill.slackMode === 'bot' && /^xoxb-\d+-\d+-/.test(prefill.token) && prefill.channel === 'C0CRCNG261K',
    JSON.stringify({ preset: prefill.preset, baseUrl: prefill.baseUrl, model: prefill.model, key: !!prefill.key, slackMode: prefill.slackMode, channel: prefill.channel }));
  check('options page is Russian and has an overlay-section save button',
    prefill.lang === 'ru' && prefill.overlay.trim() === 'Панель' && prefill.saveOverlay,
    JSON.stringify({ lang: prefill.lang, overlay: prefill.overlay, saveOverlay: prefill.saveOverlay }));
  await sw.evaluate(() => chrome.storage.local.set({ settings: {
    baseUrl: 'http://127.0.0.1:8765/v1', apiKey: 'test', model: 'm', slackMode: 'webhook', slackWebhook: 'http://127.0.0.1:8765/hook'
  } }));

  const page = await ctx.newPage();
  // The overlay's shadow root is closed; content.js exposes it only in the extension's
  // isolated world as window.__lensRoot. Track that world's context id over CDP.
  const cdp = await ctx.newCDPSession(page);
  let lensCtx = null;
  cdp.on('Runtime.executionContextCreated', ({ context: c }) => {
    if (c.auxData?.type === 'isolated' && (c.name === 'Rox Lens' || c.origin?.startsWith('chrome-extension://'))) lensCtx = c.id;
  });
  cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => { if (executionContextId === lensCtx) lensCtx = null; });
  cdp.on('Runtime.executionContextsCleared', () => { lensCtx = null; });
  await cdp.send('Runtime.enable');
  await page.goto('http://127.0.0.1:8765/page');
  await page.waitForTimeout(500);
  const isolated = async (expr) => {
    if (!(await waitFor(() => lensCtx !== null, 5000))) throw new Error('Lens isolated world not found');
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression: `(() => { const r = window.__lensRoot; return ${expr}; })()`, contextId: lensCtx, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const shadow = isolated;
  // Trusted key press via CDP (the keydown handler ignores synthetic events).
  const trustedKey = async (key, code, vk) => {
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code, text: type === 'keyDown' ? key : undefined, windowsVirtualKeyCode: vk });
  };

  // q on page selection
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 47); });
  await page.keyboard.press('q');
  const done = await waitFor(() => shadow(`r && /s$|из кэша/.test(r.querySelector('.status')?.textContent || '')`));
  check('q streams a card to done', done, await shadow(`r?.querySelector('.status')?.textContent`));
  const html = await shadow(`r?.querySelector('.body')?.innerHTML || ''`);
  // UI adds the 4 section headings; cleanSection drops the answer's own leading "## TL;DR", so TL;DR appears once.
  // The answer's inner "## Examples" heading stays.
  const uiHeads = ['TL;DR', 'Что это значит', 'Примеры', 'Где пригодится'].every((t) => html.includes(`<h4>${t}</h4>`));
  check('markdown rendered with 4 section headings + nested list',
    uiHeads && (html.match(/<h4>TL;DR<\/h4>/g) || []).length === 1 && /<h4>Examples<\/h4>/.test(html) && /<ul><li>Redis[^]*<ul><li>TTL/.test(html), html.slice(0, 160));
  check('think tags stripped', !/hidden/.test(html));

  // Two-column document, pt sizes and rich inline markup.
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
      toolbar: (() => { const t = r.querySelector('.card .tools'), cs = getComputedStyle(t);
        return { opacity: cs.opacity, events: cs.pointerEvents, buttons: t.querySelectorAll('button').length,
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
    layout.notesH === 'Заметки' && layout.noteTags >= 1 && new Set(layout.glossNames).size === layout.glossNames.length, `notes=${layout.notes} gloss=${layout.gloss} names=${layout.glossNames.join('|')}`);
  check('card toolbar is a visible labeled row with 5 buttons; status stays lowercase',
    Math.abs(parseFloat(layout.toolbar.opacity) - 0.85) < 0.02 && layout.toolbar.events === 'auto' && layout.toolbar.buttons === 5 &&
    layout.toolbar.labels.every((d) => d !== 'none') && layout.statusTransform === 'none', JSON.stringify(layout.toolbar));
  check('a definition-less term has no fake dotted affordance', layout.plainTerm === 'none', String(layout.plainTerm));
  check('rich formatting: bold, italic, underline, code, colored highlight, key mark',
    layout.strong > 0 && layout.em > 0 && layout.u > 0 && layout.code > 0 && layout.green > 0 && layout.key > 0, JSON.stringify(layout));
  check('tooltip carriers: term, abbr and entity',
    layout.term > 0 && layout.abbr > 0 && layout.ent > 0, `term=${layout.term} abbr=${layout.abbr} ent=${layout.ent}`);

  // The compact footer names no settings or docking; the empty-state keys list documents both.
  // Pill and badge shapes come from computed style, so hidden-DOM queries are fine.
  const chromeBits = await shadow(`(() => ({ foot: r.querySelector('footer').textContent, keys: r.querySelector('.keys').textContent,
    radius: getComputedStyle(r.querySelector('.card .meta b')).borderRadius, kbd: getComputedStyle(r.querySelector('.keys kbd')).fontSize }))()`);
  check('footer stays compact while the keys list documents settings and docking',
    !/настройки/.test(chromeBits.foot) && !/влево/.test(chromeBits.foot) && /настройки/.test(chromeBits.keys) && /влево\/вправо/.test(chromeBits.keys),
    `foot=${chromeBits.foot.slice(0, 60)} keys=${chromeBits.keys.slice(0, 80)}`);
  check('meta label is a 999px pill; keys kbd set at 12px',
    chromeBits.radius === '999px' && chromeBits.kbd === '12px', `radius=${chromeBits.radius} kbd=${chromeBits.kbd}`);

  // The fixed tooltip layer appears on hover (after a 250ms delay) and is not clipped by the card.
  const tipAt = await shadow(`(() => { const b = r.querySelector('.card .term[data-tip]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  await page.mouse.move(tipAt.x, tipAt.y);
  const tipEarly = await shadow(`r.querySelector('#lens-tip').classList.contains('on')`);
  const tipShown = await waitFor(() => shadow(`(() => { const t = r.querySelector('#lens-tip'); return t.classList.contains('on') && t.textContent.length > 0; })()`), 2000);
  const tip = await shadow(`(() => { const t = r.querySelector('#lens-tip'); return { text: t.textContent, fixed: getComputedStyle(t).position }; })()`);
  await page.mouse.move(8, 8);
  const tipHidden = await waitFor(() => shadow(`!r.querySelector('#lens-tip').classList.contains('on')`), 2000);
  check('hovering a term shows the fixed tooltip with its definition (after a 250ms delay)',
    !tipEarly && tipShown && tipHidden && tip.fixed === 'fixed' && /stored value plus its expiry/.test(tip.text), JSON.stringify(tip));
  check('page highlight added', await page.evaluate(() => CSS.highlights.get('lens-hl')?.size === 1));

  // Branding: header name and domain, logo served from the extension, Inter registered on the document.
  const head = await shadow(`(() => { const h = r.querySelector('header'); return { brand: h.querySelector('.brand')?.textContent, host: h.querySelector('.host')?.textContent,
    btns: [...h.querySelectorAll('.hbtn')].map((b) => b.getAttribute('aria-label')) }; })()`);
  check('header shows "Rox Lens", the page domain and 2 labelled icon buttons',
    head.brand === 'Rox Lens' && head.host === '127.0.0.1' && head.btns.join('|') === 'Настройки|Скрыть панель', JSON.stringify(head));
  const logoOk = await waitFor(() => shadow(`(() => { const i = r.querySelector('header img.logo'); const p = r.querySelector('.pill img.logo');
    return !!i && i.src.startsWith('chrome-extension://') && i.complete && i.naturalWidth > 0 && !!p && p.src === i.src; })()`), 3000);
  const logo = await shadow(`(() => { const i = r.querySelector('header img.logo'); const cs = getComputedStyle(i); return { src: new URL(i.src).protocol + '//<id>' + new URL(i.src).pathname, natural: i.naturalWidth, w: cs.width, radius: cs.borderRadius }; })()`);
  check('logo <img> is a chrome-extension:// URL that loads (naturalWidth>0), 20px, radius 5px',
    logoOk && logo.natural === 64 && logo.w === '20px' && logo.radius === '5px', JSON.stringify(logo));
  await page.waitForTimeout(500);
  const fontMain = await waitFor(() => page.evaluate(() => document.fonts.check('300 16px "Rox Inter"') &&
    [...document.fonts].some((f) => f.family.replace(/["']/g, '') === 'Rox Inter' && f.status === 'loaded')), 4000);
  const fontUse = await shadow(`(() => { const cs = getComputedStyle(r.querySelector('.panel')); return { family: cs.fontFamily, weight: cs.fontWeight }; })()`);
  check('document.fonts has a loaded "Rox Inter" face and the overlay uses it at 300',
    fontMain && /^"?'?Rox Inter/.test(fontUse.family) && fontUse.weight === '300', JSON.stringify(fontUse));
  check('q runs 4 parallel section requests with voice', llmCalls.length === 4 && llmCalls.every((c) => /^Ты — спокойный, профессиональный и доказательный помощник/.test(c.messages[0].content) && /Пиши только на языке: русский/.test(c.messages[0].content)) && /ТОЛЬКО раздел[^]*«TL;DR»/.test(llmCalls[0].messages[0].content) && /владеет: суть и действие/.test(llmCalls[0].messages[0].content));
  check('selection + context sent', /<selected_text>\nCaching stores frequently used data in fast mem\n<\/selected_text>/.test(llmCalls[0]?.messages[1].content) && /<surrounding_text>\nCaching stores/.test(llmCalls[0]?.messages[1].content), llmCalls[0]?.messages[1].content.slice(0, 200).replace(/\n/g, ' | '));
  await waitFor(() => hooks.length >= 2);
  check('slack: highlight then overlay', hooks[0]?.text?.startsWith('Highlight') && hooks[1]?.text?.startsWith('TL;DR'), JSON.stringify(hooks.map((h) => h.text)));
  check('slack mrkdwn conversion', /\*TL;DR\*/.test(JSON.stringify(hooks[1]?.blocks)) && /• Redis/.test(JSON.stringify(hooks[1]?.blocks)));

  // s inside overlay
  await isolated(`(() => { const li = r.querySelector('.body li').firstChild; getSelection().setBaseAndExtent(li, 0, li, 5); return true; })()`);
  await page.keyboard.press('s');
  await waitFor(() => hooks.length >= 3);
  check('s in overlay sends snippet', hooks[2]?.text?.startsWith('Saved: Redis'), hooks[2]?.text);
  check('overlay snippet colored', await page.evaluate(() => CSS.highlights.get('lens-snip')?.size === 1));

  // same selection again hits cache, no new Slack overlay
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

  // overview with overlay open and no selection
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.keyboard.press('o');
  await waitFor(() => llmCalls.length === 6);
  check('o makes page overview in 2 parallel sections', llmCalls.length === 6 && /ТОЛЬКО раздел[^]*«TL;DR и главное»/.test(llmCalls[4]?.messages[0].content || '') && /владеет: факты/.test(llmCalls[4]?.messages[0].content || ''));
  await waitFor(() => shadow(`/s$/.test(r.querySelector('.status').textContent)`));
  await page.screenshot({ path: `${OUT}/overlay.png` });

  // toggle
  await page.keyboard.press('/');
  check('/ hides overlay', !(await shadow(`r.querySelector('.panel').classList.contains('on')`)));
  await page.keyboard.press('/');
  check('/ shows overlay', await shadow(`r.querySelector('.panel').classList.contains('on')`));

  // restore after reload
  await page.reload();
  const restored = await waitFor(() => page.evaluate(() => CSS.highlights.get('lens-hl')?.size >= 1), 4000);
  check('highlight restored after reload', restored);

  // Russian layout: physical Q key produces "й"
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 48, p, 80); });
  await trustedKey('й', 'KeyQ', 81);
  check('works on Russian layout (code KeyQ)', await waitFor(() => llmCalls.length === 10));
  // 8 = highlight, TL;DR, snippet, highlight + cached TL;DR (cached cards are sent too), overview, highlight, TL;DR.
  const expected = ['Highlight: Caching', 'TL;DR: Caching', 'Saved: Redis', 'Highlight: Caching', 'TL;DR: Caching', 'Обзор', 'Highlight: ry so', 'TL;DR: ry so'];
  const drained = await waitFor(() => hooks.length >= 8, 15000);
  const inOrder = hooks.length === expected.length && expected.every((p, i) => hooks[i].text.startsWith(p));
  check('slack outbox drains all 8 messages', drained && inOrder, JSON.stringify(hooks.map((h) => h.text.slice(0, 20))));
  check('outbox empty', await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 5000));

  // ---- UI upgrade. Runs after the outbox drain check, so new Slack posts do not change its count. ----
  const center = (sel) => shadow(`(() => { const b = r.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  const newestDone = () => shadow(`/s$/.test(r.querySelector('.card .status').textContent)`);
  const storedSettings = () => sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings || {});

  // The gear must open the panel section, not the top of the long settings page.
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
  if (optTab) await optTab.screenshot({ path: `${OUT}/options-overlay.png` });
  check('gear opens options at #overlay with the panel save button',
    anchorOk && anchorState.lang === 'ru' && anchorState.save && anchorState.top >= 0 && anchorState.top < 200,
    optTab ? `${optTab.url()} top=${Math.round(anchorState.top)}` : 'no tab');
  if (optTab) await optTab.close();

  // B: Again regenerates the newest card in place (Russian-layout TL;DR): the same element,
  // the same card count, 4 fresh calls, and a real duration rather than "из кэша".
  const callsB = llmCalls.length;
  const cardsB = await shadow(`r.querySelectorAll('.card').length`);
  await isolated(`(r.querySelector('.card').dataset.t = 'again', true)`);
  const againBtn = await center('.card .tools [data-act=again]');
  await page.mouse.move(againBtn.x, againBtn.y);
  await page.waitForTimeout(150);
  await page.mouse.click(againBtn.x, againBtn.y);
  const againOk = await waitFor(async () => llmCalls.length === callsB + 4 && (await shadow(`r.querySelectorAll('.card').length`)) === cardsB && (await newestDone()));
  const againState = await shadow(`({ status: r.querySelector('.card .status').textContent, mark: r.querySelector('.card').dataset.t })`);
  check('B: Again reuses the same card in place with 4 fresh (uncached) LLM calls',
    againOk && againState.mark === 'again' && againState.status !== 'из кэша', `calls +${llmCalls.length - callsB}, status ${againState.status}, same=${againState.mark === 'again'}`);

  // Partial retry: arming failScope fails exactly the «Где пригодится» section (other sections
  // only mention that title in their others-list, without the ТОЛЬКО раздел «…» wrapper).
  // All counts relative; arm/disarm go through node fetch, not the page.
  const SCOPE = 'ТОЛЬКО раздел «Где пригодится»';
  await fetch(`http://127.0.0.1:8765/fail?scope=${encodeURIComponent(SCOPE)}`);
  const callsP = llmCalls.length;
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, p.length); });
  await page.keyboard.press('q');
  const partialOk = await waitFor(async () => llmCalls.length === callsP + 4 && (await newestDone()));
  const partial = await shadow(`(() => { const c = r.querySelector('.card'); return { status: c.querySelector('.status').textContent,
    err: c.querySelector('.err')?.textContent || '', heads: [...c.querySelectorAll('.body h4')].map((h) => h.textContent) }; })()`);
  check('partial: one failed section still finishes the card, error names Где пригодится (+4 calls)',
    partialOk && partial.status !== 'из кэша' && /Где пригодится/.test(partial.err) && partial.heads.filter((h) => ['TL;DR', 'Что это значит', 'Примеры', 'Где пригодится'].includes(h)).length === 4,
    `status=${partial.status} err=${partial.err.slice(0, 60)} heads=${partial.heads.join('|')}`);
  await fetch('http://127.0.0.1:8765/fail?off=1');
  const callsR = llmCalls.length;
  const retryBtn = await center('.card .tools [data-act=again]');
  await page.mouse.click(retryBtn.x, retryBtn.y);
  const retryOk = await waitFor(async () => llmCalls.length === callsR + 1 && (await newestDone()));
  const retried = await shadow(`(() => { const c = r.querySelector('.card'); return { err: !!c.querySelector('.err'),
    heads: [...c.querySelectorAll('.body h4')].map((h) => h.textContent) }; })()`);
  check('partial: Again retries exactly the failed section (+1 call), error gone, 4 heads',
    retryOk && !retried.err && retried.heads.filter((h) => ['TL;DR', 'Что это значит', 'Примеры', 'Где пригодится'].includes(h)).length === 4, `calls +${llmCalls.length - callsR} heads=${retried.heads.join('|')}`);

  // C: follow-up question. Typed with trusted input; q and s inside the text must not trigger Lens keys.
  const callsC = llmCalls.length;
  await isolated(`(r.querySelector('.ask input').focus(), true)`);
  await page.keyboard.type('Is a quick TTL safe?');
  await page.keyboard.press('Enter');
  const askSent = await waitFor(() => llmCalls.length === callsC + 1);
  const askMsg = llmCalls.at(-1)?.messages?.[1]?.content || '';
  await waitFor(newestDone);
  const askLabel = await shadow(`r.querySelector('.card .meta b').textContent`);
  const askCleared = await shadow(`r.querySelector('.ask input').value === ''`);
  await page.keyboard.type('draft');
  await page.keyboard.press('Escape');
  const escOk = await shadow(`r.querySelector('.ask input').value === '' && r.activeElement === null && r.querySelector('.panel').classList.contains('on')`);
  check('C: follow-up Enter makes an Ответ card with question and <card> context',
    askSent && askLabel === 'Ответ' && askCleared && escOk &&
    /<question>\nIs a quick TTL safe\?\n<\/question>/.test(askMsg) && /<card>\n[^]*hot data[^]*<\/card>/.test(askMsg) && /<page_text>\nCaching stores/.test(askMsg),
    `label=${askLabel} cleared=${askCleared} esc=${escOk} ${askMsg.slice(0, 120).replace(/\n/g, ' | ')}`);

  // Ask targeting: clicking a card body retargets the follow-up input ("Отвечаю по карточке: …").
  // DOM-only: no new LLM calls. The 2nd card is the retried TL;DR, the newest is the Ответ.
  const callsT = llmCalls.length;
  await isolated(`(r.querySelectorAll('.card')[1].scrollIntoView({block:'center',behavior:'instant'}), true)`);
  await waitFor(() => shadow(`(() => { const b = r.querySelectorAll('.card')[1].getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()`), 3000);
  const secondBody = await shadow(`(() => { const b = r.querySelectorAll('.card')[1].querySelector('.body').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  await page.mouse.click(secondBody.x, secondBody.y);
  const titleSecond = await shadow(`r.querySelector('.ask input').title`);
  const newestLabel = await shadow(`r.querySelector('.card .meta b').textContent`);
  const newestBox = await shadow(`(() => { const b = r.querySelector('.card').querySelector('.body').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  await page.mouse.click(newestBox.x, newestBox.y);
  const titleNewest = await shadow(`r.querySelector('.ask input').title`);
  check('ask input targets the clicked card (Отвечаю по карточке), no LLM calls',
    /TL;DR/.test(titleSecond) && titleNewest.includes(newestLabel) && newestLabel === 'Ответ' && llmCalls.length === callsT,
    `second=${titleSecond} newest=${titleNewest}`);

  // G: clicking the quote scrolls to the page text and flashes it for 900 ms.
  const src = await center('.card .src[role=button]');
  await page.mouse.click(src.x, src.y);
  const flashOn = await waitFor(() => page.evaluate(() => CSS.highlights.has('lens-flash')), 500);
  const flashOff = await waitFor(() => page.evaluate(() => !CSS.highlights.has('lens-flash')), 2000);
  await isolated(`(r.querySelector('.card .src[role=button]').focus(), true)`);
  await page.keyboard.press('Enter');
  const flashKey = await waitFor(() => page.evaluate(() => CSS.highlights.has('lens-flash')), 500);
  check('G: quote click and Enter flash lens-flash, cleared after 900 ms', flashOn && flashOff && flashKey, `on=${flashOn} off=${flashOff} enter=${flashKey}`);
  await isolated(`(r.activeElement?.blur(), true)`);

  // D: drag the inner edge 100 px wider; width persists through setUi into stored settings.
  // Expected width comes from the measured start width, not from the default.
  const startW = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
  const g = await center('.grip');
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(g.x - 50, g.y, { steps: 5 });
  await page.mouse.move(g.x - 100, g.y, { steps: 5 });
  await page.mouse.up();
  const shown = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
  const widthSaved = await waitFor(async () => (await storedSettings()).width === shown, 3000);
  const st = await storedSettings();
  check('D: drag resizes and setUi persists width', widthSaved && shown >= startW + 90 && shown <= startW + 110 && st.baseUrl === 'http://127.0.0.1:8765/v1', `start=${startW} panel=${shown} stored=${st.width}`);

  // D: [ and ] dock the panel while the pointer is over it.
  const mid = await center('.panel');
  await page.mouse.move(mid.x, mid.y);
  await page.keyboard.press('[');
  const docked = await waitFor(async () => (await storedSettings()).dock === 'left' && (await shadow(`r.querySelector('.lens').classList.contains('left') && r.querySelector('.panel').getBoundingClientRect().left < 20`)), 3000);
  const mid2 = await center('.panel');
  await page.mouse.move(mid2.x, mid2.y);
  await page.keyboard.press(']');
  const back = await waitFor(async () => (await storedSettings()).dock === 'right', 3000);
  check('D: [ docks left, ] docks right, both persisted', docked && back);

  // A: theme setting reaches the overlay through the ui message.
  await sw.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, theme: 'light' } }); });
  await page.keyboard.press('/');
  await page.keyboard.press('/');
  const light = await waitFor(() => shadow(`r.querySelector('.lens').classList.contains('t-light') && getComputedStyle(r.querySelector('.panel')).color === 'rgb(29, 29, 34)'`), 3000);
  check('A: theme light applies light tokens', light);

  // Type sizes come from settings; defaults stay 10pt/8pt.
  const setSizes = async (mainPt, sidePt) => {
    await sw.evaluate(async ({ mainPt: m, sidePt: s }) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, mainPt: m, sidePt: s } });
    }, { mainPt, sidePt });
    await page.keyboard.press('/');
    await page.keyboard.press('/');
  };
  await setSizes(11, 7);
  const scaled = await waitFor(() => shadow(`Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .body')).fontSize) - 14.6667) < 0.01 && Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .side')).fontSize) - 9.33333) < 0.01`), 3000);
  check('type size settings scale main and notes', scaled, await shadow(`getComputedStyle(r.querySelector('.card .body')).fontSize + '/' + getComputedStyle(r.querySelector('.card .side')).fontSize`));
  await setSizes(10, 8);
  const sizeBack = await waitFor(() => shadow(`Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .body')).fontSize) - 13.3333) < 0.01 && Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .side')).fontSize) - 10.6667) < 0.01`), 3000);
  check('type sizes return to 10pt/8pt', sizeBack);

  // Narrow panel (container <=560px) stacks .cols to one track; the side drops below with a 10px gap.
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
  const stackedInfo = await shadow(`(() => { const c = r.querySelector('.card .cols'); const s = r.querySelector('.card .side'); return c ? getComputedStyle(c).gridTemplateColumns + ' / ' + getComputedStyle(s).marginTop : 'no card'; })()`);
  check('narrow panel stacks .cols to one track with 10px side margin', stacked, stackedInfo);
  await setWidth(580);
  await waitFor(() => shadow(`getComputedStyle(r.querySelector('.card .cols')).gridTemplateColumns.split(' ').filter(Boolean).length === 2`), 3000);

  // Header hide button hides the panel like /; / brings it back.
  const hideBtn = await center('.hbtn[data-act=hide]');
  await page.mouse.click(hideBtn.x, hideBtn.y);
  const hiddenByBtn = await waitFor(async () => !(await shadow(`r.querySelector('.panel').classList.contains('on')`)), 2000);
  await page.keyboard.press('/');
  const reshown = await waitFor(() => shadow(`r.querySelector('.panel').classList.contains('on')`), 2000);
  check('header hide button hides the panel, / shows it again', hiddenByBtn && reshown, `hidden=${hiddenByBtn} reshown=${reshown}`);

  // E: automatic page summary. Hide the panel first (persisted), then open a page with >=1500 chars of text.
  await page.keyboard.press('/');
  const hiddenBefore = await waitFor(async () => !(await shadow(`r.querySelector('.panel').classList.contains('on')`)), 2000);
  // Earlier cards (partial retry, Ответ) are still queued for Slack; let the outbox drain before counting.
  const drainedE = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await page.waitForTimeout(300);
  const callsE = llmCalls.length;
  const hooksE = hooks.length;
  await page.goto('http://127.0.0.1:8765/article');
  // The panel stays closed; the pill badges instead. Up to 10s for the summary to stream.
  const badgeOk = await waitFor(() => shadow(`r && !r.querySelector('.panel').classList.contains('on') && r.querySelector('.pill').classList.contains('ready') && [...r.querySelectorAll('.card')].some((c) => c.querySelector('.meta b')?.textContent === 'Сводка страницы')`), 10000);
  const pillBtn = await center('.pill');
  await page.mouse.click(pillBtn.x, pillBtn.y);
  const openedByBadge = await waitFor(() => shadow(`r.querySelector('.panel').classList.contains('on')`), 3000);
  const summaryDone = await waitFor(newestDone, 10000);
  const summary = await shadow(`(() => { const c = r.querySelector('.card'); const cols = c.querySelector('.body .cols');
    return { open: r.querySelector('.panel').classList.contains('on'), label: c.querySelector('.meta b')?.textContent,
      cols: cols ? cols.querySelectorAll(':scope > .col').length : 0,
      mainHead: cols?.querySelector('.col.main h4')?.textContent, sideHead: cols?.querySelector('.col.side h4')?.textContent,
      notes: cols?.querySelectorAll('.col.side .note').length || 0,
      main: cols?.querySelector('.col.main')?.textContent || '' }; })()`);
  await page.waitForTimeout(1500); // give the Slack outbox time to post anything it would post
  check('E: >=1500-char article badges the pill instead of opening; click opens a Сводка страницы card, 3 calls, no Slack message',
    hiddenBefore && drainedE && badgeOk && openedByBadge && summaryDone && summary.open && summary.cols === 2 && summary.mainHead === 'Главное' && summary.sideHead === 'Что это значит' && summary.notes === 0 && /Margin note: TTL/.test(summary.main) && llmCalls.length === callsE + 3 && hooks.length === hooksE,
    `hidden=${hiddenBefore} badge=${badgeOk} opened=${openedByBadge} done=${summaryDone} ${JSON.stringify(summary)} calls +${llmCalls.length - callsE} new hooks ${JSON.stringify(hooks.slice(hooksE).map((h) => h.text.slice(0, 30)))}`);

  // P2-1: Again on the auto Сводка card retries locally — fresh calls, no Slack posts.
  const callsA = llmCalls.length;
  const hooksA = hooks.length;
  const againAuto = await center('.card .tools [data-act=again]');
  await page.mouse.move(againAuto.x, againAuto.y);
  await page.waitForTimeout(150);
  await page.mouse.click(againAuto.x, againAuto.y);
  const autoOk = await waitFor(async () => llmCalls.length === callsA + 3 && (await newestDone()), 15000);
  check('P2-1: Again on the auto summary retries locally (+3 calls, hooks unchanged)',
    autoOk && hooks.length === hooksA, `calls +${llmCalls.length - callsA} hooks +${hooks.length - hooksA}`);

  // Card close: the toolbar ✕ removes the card; with no cards left the empty state returns.
  const cardsBefore = await shadow(`r.querySelectorAll('.card').length`);
  const cardMid = await center('.card');
  await page.mouse.move(cardMid.x, cardMid.y);
  await page.waitForTimeout(150);
  const xBtn = await center('.card .tools [data-act=close]');
  await page.mouse.click(xBtn.x, xBtn.y);
  const closed = await waitFor(() => shadow(`r.querySelectorAll('.card').length === ${cardsBefore - 1}`), 2000);
  const emptyBack = await shadow(`getComputedStyle(r.querySelector('.empty')).display !== 'none'`);
  check('card ✕ removes the card and the empty state returns', cardsBefore === 1 && closed && emptyBack, `before=${cardsBefore} closed=${closed} empty=${emptyBack}`);
  const legend = await shadow(`(() => { const l = r.querySelector('.empty .legend'); return l ? l.textContent.replace(/\s+/g, ' ') : ''; })()`);
  check('empty state explains marks, notes and tooltips', /важное/.test(legend) && /термин или аббревиатура/.test(legend) && /заметка на полях/.test(legend), legend);

  // ---- Service-worker unit checks: background.js top-level functions run in the worker. ----
  const cleanRes = await sw.evaluate(() => [
    cleanSection('## Главное\nBody', 'Главное'),
    cleanSection('**Главное:**\nBody', 'Главное'),
    cleanSection('Главное:\nBody', 'Главное'),
    cleanSection('Выяснилось:\n- a', 'Что делать и что выяснилось'),
    cleanSection('Глав:\nBody', 'Главное'),
    cleanSection('plain body', 'Главное')
  ]);
  check('sw cleanSection strips repeated titles and keeps real body', cleanRes[0] === 'Body' && cleanRes[1] === 'Body' && cleanRes[2] === 'Body' && /- a/.test(cleanRes[3]) && /Body/.test(cleanRes[4]) && cleanRes[5] === 'plain body', JSON.stringify(cleanRes));
  const mrOut = await sw.evaluate(() => mdToMrkdwn('**жирно** и *оговорка*, ++опр++, [[hl:red|риск]], ==ключ==, `код`'));
  check('sw mdToMrkdwn golden converts bold, italic, red highlight and key', mrOut.includes('*жирно*') && mrOut.includes('_оговорка_') && mrOut.includes('⚠️ *риск*') && mrOut.includes('*ключ* 🔑') && !/\*оговорка\*/.test(mrOut), mrOut);
  const bmScope = await sw.evaluate(async () => {
    const s = await getSettings();
    const sel = 'текст '.repeat(200);
    const page0 = buildMessages(s, { mode: 'page', selection: sel, page: { title: 'T', url: 'http://example.com/' } }, 0)[0].content;
    const page1 = buildMessages(s, { mode: 'page', selection: sel, page: { title: 'T', url: 'http://example.com/' } }, 1)[0].content;
    const ask = buildMessages(s, { mode: 'ask', selection: 'вопрос?', card: 'карточка', context: 'страница' }, 0)[0].content;
    return { page0, page1, ask };
  });
  check('sw buildMessages scopes page sections and ask fallback', /ТОЛЬКО раздел/.test(bmScope.page0) && /см. «Главное»/.test(bmScope.page1) && /в тексте и карточке этого нет/.test(bmScope.ask), `page0=${bmScope.page0.slice(0, 120).replace(/\n/g, ' | ')} ask=${bmScope.ask.slice(0, 120).replace(/\n/g, ' | ')}`);
  const ckRes = await sw.evaluate(async () => {
    const s = await getSettings();
    const req = { mode: 'quick', selection: 'sel', context: 'ctx', page: { url: 'http://x/', title: 'T' } };
    const k1 = await cacheKey(s, req);
    const k2 = await cacheKey(s, req);
    const kT = await cacheKey({ ...s, temperature: Number(s.temperature) + 1 }, req);
    const kC = await cacheKey(s, { ...req, context: 'other' });
    return { k1, k2, kT, kC };
  });
  check('sw cacheKey v4 prefix is stable and varies with temperature and context', ckRes.k1 === ckRes.k2 && ckRes.k1.startsWith('c:') && ckRes.kT !== ckRes.k1 && ckRes.kC !== ckRes.k1, JSON.stringify(ckRes));
  // An overlay whose highlight is still queued waits for the parent thread instead of posting.
  const deferRes = await sw.evaluate(async () => {
    await chrome.storage.local.set({ outbox: [{ kind: 'highlight', highlightId: 'p1', text: 'h', page: {}, qid: 'q1', attempts: 0, nextAt: 0, at: Date.now() }], outboxDead: [] });
    const r = await deliver({ kind: 'overlay', mode: 'quick', text: 't', source: 's', page: {}, parentId: 'p1' }, { slackMode: 'bot', slackToken: 'x', slackChannel: 'C', threadReplies: true });
    await chrome.storage.local.set({ outbox: [] });
    return r;
  });
  check('sw deliver defers an overlay whose highlight is still queued', deferRes?.defer === true, JSON.stringify(deferRes));
  // P2-2: an overlay whose parent can never resolve is dropped without touching the network.
  const fatalRes = await sw.evaluate(async () => {
    await chrome.storage.local.set({ outbox: [] });
    return deliver({ kind: 'overlay', mode: 'quick', text: 't', source: 's', page: {}, parentId: 'gone-xyz' }, { slackMode: 'bot', slackToken: 'x', slackChannel: 'C', threadReplies: true });
  });
  check('sw deliver drops an overlay with an unresolvable parent', fatalRes?.fatal === 'parent_failed', JSON.stringify(fatalRes));
  const truncRes = await sw.evaluate(() => {
    const p = buildPayload({ kind: 'overlay', mode: 'quick', text: ('P' + 'x'.repeat(3000) + '\n\n').repeat(60), source: 's', page: { url: 'http://e/', title: 't' } });
    return { tail: p.blocks.at(-1).text.text.slice(-60), n: p.blocks.length };
  });
  check('sw buildPayload caps a huge overlay with a truncation note (46 blocks max)', /\(truncated, see panel\)/.test(truncRes.tail) && truncRes.n <= 46, `tail=${truncRes.tail} blocks=${truncRes.n}`);

  // ---- Options queue: pause, resume on save, drop. Runs on /article after the legend check. ----
  await sw.evaluate(async () => {
    const st = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...st, baseUrl: 'http://127.0.0.1:8765/v1', apiKey: 'test', model: 'm', slackMode: 'webhook', slackWebhook: 'http://127.0.0.1:8765/missing' } });
  });
  const hooksQ = hooks.length;
  await page.evaluate(() => { const p = document.querySelector('article p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 30); });
  await page.keyboard.press('s');
  const pausedOk = await waitFor(() => sw.evaluate(async () => {
    const { outbox = [] } = await chrome.storage.local.get('outbox');
    return outbox.length === 1 && /paused/.test(outbox[0].lastError || '');
  }), 8000);
  check('queue: webhook 404 pauses the highlight in the outbox, nothing posted', pausedOk && hooks.length === hooksQ, `paused=${pausedOk} hooks +${hooks.length - hooksQ}`);
  const extId2 = await sw.evaluate(() => chrome.runtime.id);
  const opt2 = await ctx.newPage();
  await opt2.goto(`chrome-extension://${extId2}/options.html`);
  const rowShown = await waitFor(async () => /highlight/.test(await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')), 8000);
  const rowText = await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '');
  check('queue: options queueList shows the paused highlight with its error', rowShown && /paused|404/.test(rowText), rowText.slice(0, 160));
  await opt2.fill('#slackWebhook', 'http://127.0.0.1:8765/hook');
  await opt2.click('#save'); // fires settingsSaved, which auto-flushes the queue
  const flushedOk = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await opt2.reload();
  const listEmpty = await waitFor(async () => (await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')) === '', 8000);
  check('queue: fixing the webhook in options and saving auto-flushes (+1 hook, list empties)',
    flushedOk && hooks.length === hooksQ + 1 && listEmpty, `flushed=${flushedOk} hooks +${hooks.length - hooksQ} empty=${listEmpty}`);
  // Pause a second item the same way, then Drop it from the list.
  const hooksD = hooks.length;
  await sw.evaluate(async () => {
    const st = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...st, slackWebhook: 'http://127.0.0.1:8765/missing' } });
  });
  await page.evaluate(() => { const p = document.querySelector('article p').firstChild; getSelection().setBaseAndExtent(p, 10, p, 50); });
  await page.keyboard.press('s');
  const paused2 = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 1), 8000);
  await opt2.reload();
  const row2 = await waitFor(async () => /highlight/.test(await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')), 8000);
  await opt2.click('#queueList li button'); // the Drop ✕ of the paused item
  const droppedOk = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 8000);
  const droppedEmpty = await waitFor(async () => (await opt2.evaluate(() => document.getElementById('queueList')?.textContent || '')) === '', 8000);
  check('queue: Drop ✕ discards the paused item, outbox empty, hooks unchanged',
    paused2 && row2 && droppedOk && droppedEmpty && hooks.length === hooksD, `paused=${paused2} dropped=${droppedOk} hooks +${hooks.length - hooksD}`);
  await opt2.close();

  // ---- Prefetch: a settled mouse selection warms only the TL;DR section; q joins and extends it. ----
  await page.goto('http://127.0.0.1:8765/page');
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
    preOk && /ТОЛЬКО раздел «TL;DR»/.test(preCall?.messages?.[0]?.content || ''),
    (preCall?.messages?.[0]?.content || '').slice(0, 120).replace(/\n/g, ' | '));
  await page.keyboard.press('q');
  const joinOk = await waitFor(() => llmCalls.length === callsF + 4, 15000);
  const joinDone = await waitFor(() => shadow(`r && /s$|из кэша/.test(r.querySelector('.card .status')?.textContent || '')`), 10000);
  check('q joins the prefetched job: card done, exactly +3 more calls', joinOk && joinDone, `calls +${llmCalls.length - callsF}`);
  // Ask with zero cards: clearing the panel leaves the <card> slot empty, and the
  // follow-up still answers as an Ответ card.
  const midZ = await center('.panel');
  await page.mouse.move(midZ.x, midZ.y);
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.keyboard.press('x');
  const zeroOk = await waitFor(() => shadow(`r.querySelectorAll('.card').length === 0`), 3000);
  const callsZ = llmCalls.length;
  await isolated(`(r.querySelector('.ask input').focus(), true)`);
  await page.keyboard.type('What is a cache?');
  await page.keyboard.press('Enter');
  const askZeroSent = await waitFor(() => llmCalls.length === callsZ + 1, 8000);
  const askZeroMsg = llmCalls.at(-1)?.messages?.[1]?.content || '';
  await waitFor(newestDone, 10000);
  const askZeroLabel = await shadow(`r.querySelector('.card .meta b').textContent`);
  await page.keyboard.press('Escape'); // clears + blurs the ask input, same as check C
  const askZeroBlurred = await shadow(`r.activeElement === null`);
  check('ask with zero cards sends (нет предыдущей карточки) and makes an Ответ card',
    zeroOk && askZeroSent && askZeroLabel === 'Ответ' && /\(нет предыдущей карточки\)/.test(askZeroMsg) && askZeroBlurred,
    `zero=${zeroOk} label=${askZeroLabel} blurred=${askZeroBlurred} ${askZeroMsg.slice(0, 120).replace(/\n/g, ' | ')}`);

  // Full failure: every section prompt contains ТОЛЬКО раздел, so arming that scope fails all four.
  await fetch(`http://127.0.0.1:8765/fail?scope=${encodeURIComponent('ТОЛЬКО раздел')}`);
  const callsF2 = llmCalls.length;
  // Cache keys are exact-selection strings, so ranges must stay unique across checks.
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 10, p, 70); });
  await page.keyboard.press('q');
  const failOk = await waitFor(async () => llmCalls.length === callsF2 + 4 && /ошибка/.test(await shadow(`r.querySelector('.card .status')?.textContent || ''`)), 15000);
  const failCard = await shadow(`(() => { const c = r.querySelector('.card'); return { err: c.querySelector('.err')?.textContent || '' }; })()`);
  await fetch('http://127.0.0.1:8765/fail?off=1');
  check('full failure of all 4 sections reports ошибка with a non-empty error (+4 calls)',
    failOk && failCard.err.length > 0, `err=${failCard.err.slice(0, 60)} calls +${llmCalls.length - callsF2}`);

  // Width extremes: the stored width applies on toggle, edge to edge.
  for (const w of [380, 900, 580]) {
    await setWidth(w);
    const shownW = await shadow(`Math.round(r.querySelector('.panel').getBoundingClientRect().width)`);
    check(`width ${w} applies on toggle`, Math.abs(shownW - w) <= 2, `panel=${shownW}`);
  }

  // Key-gating: with keysRequirePanel, hidden-panel letter keys send nothing; shown-panel q works.
  await sw.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, keysRequirePanel: true } }); });
  await page.keyboard.press('/'); // hide
  await page.keyboard.press('/'); // show: pulls keysRequirePanel into the overlay
  await page.keyboard.press('/'); // hide for the probe
  await page.evaluate(() => { const p = document.getElementById('p').firstChild; getSelection().setBaseAndExtent(p, 0, p, 10); });
  const callsK = llmCalls.length;
  const cardsK = await shadow(`r.querySelectorAll('.card').length`);
  await page.keyboard.press('q');
  await page.waitForTimeout(800);
  check('keysRequirePanel: hidden-panel q sends nothing and adds no card',
    llmCalls.length === callsK && (await shadow(`r.querySelectorAll('.card').length`)) === cardsK,
    `calls +${llmCalls.length - callsK}`);
  await page.keyboard.press('/'); // show; the 10-char selection persists
  await page.keyboard.press('q');
  const gateOk = await waitFor(() => llmCalls.length === callsK + 4, 15000);
  const gateDone = await waitFor(newestDone, 10000);
  check('keysRequirePanel: shown-panel q streams a card (+4 calls)', gateOk && gateDone, `calls +${llmCalls.length - callsK}`);

  // Editor guard: a focused CodeMirror pane swallows Lens keys even with the panel open.
  await page.evaluate(() => {
    const d = document.createElement('div');
    d.className = 'cm-editor'; d.tabIndex = 0; d.textContent = 'x'; d.id = 'lens-ed';
    document.body.appendChild(d);
    document.getElementById('lens-ed').focus();
    const p = document.getElementById('p').firstChild;
    getSelection().setBaseAndExtent(p, 20, p, 30);
  });
  const callsG = llmCalls.length;
  await page.keyboard.press('q');
  await page.waitForTimeout(500);
  check('editor guard: q inside .cm-editor sends nothing', llmCalls.length === callsG, `calls +${llmCalls.length - callsG}`);
  await page.evaluate(() => { document.getElementById('lens-ed')?.remove(); if (document.activeElement) document.activeElement.blur(); });
  await sw.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, keysRequirePanel: false } }); });
  await page.keyboard.press('/'); // hide
  await page.keyboard.press('/'); // show: pulls the restored value into the overlay
} finally {
  console.log(results.join('\n'));
  console.log(`hooks=${hooks.length} llmCalls=${llmCalls.length}`);
  await ctx.close();
  server.close();
}
