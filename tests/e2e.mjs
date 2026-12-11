import { chromium } from 'playwright';
import http from 'node:http';

const EXT = new URL('..', import.meta.url).pathname;
const OUT = new URL('.', import.meta.url).pathname;
const hooks = [];
const llmCalls = [];
const ANSWER = '<think>hidden</think>## TL;DR\nCaching keeps **hot data** close: ++a cache is a faster copy of slow data++.\n==Latency drops== and [[abbr:TTL|time to live]] bounds *freshness*. A [[term:cache entry|stored value plus its expiry]] lives in [[entity:Redis|in-memory store]] and [[term:Redis|in-memory store]] behind `GET /users`. Plain [[term:latency]] stays plain.\n>> Margin note: TTL is the number of seconds a value stays valid.\n[[hl:green|Measured: 40 ms instead of 400 ms]]\n## Examples\n- Redis in front of Postgres\n  - TTL 60s\n- CDN for images\n';

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    if (req.url === '/page') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Test page</title></head><body><article><p id="p">Caching stores frequently used data in fast memory so repeated reads avoid slow storage.</p><input id="i"></article></body></html>`);
    }
    if (req.url === '/article') {
      // Over 1500 characters of text: the automatic page summary must open the panel.
      const para = '<p>Caching stores frequently used data in fast memory so repeated reads avoid slow storage. A cache trades freshness for speed, so every entry needs an expiry rule and an invalidation path.</p>';
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<html><head><title>Article page</title></head><body><article>${para.repeat(12)}</article></body></html>`);
    }
    if (req.url === '/v1/chat/completions') {
      llmCalls.push(JSON.parse(body));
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
  check('manifest 0.2.0 allows api.rox.one', manifest.version === '0.2.0' && manifest.host_permissions.includes('https://api.rox.one/*'), manifest.version);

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
  check('70/30 two columns with 10pt main and 6pt notes',
    Math.abs(layout.ratio - 0.7) < 0.02 && layout.mainFont === '13.3333px' && layout.sideFont === '8px' && layout.sideHeads === 0,
    JSON.stringify(layout));
  check('margin notes and glossary fill the right column',
    layout.notes === 1 && /Margin note: TTL/.test(await shadow(`r.querySelector('.card .side .note')?.textContent || ''`)) && layout.gloss >= 2 &&
    layout.notesH === 'Заметки' && layout.noteTags >= 1 && new Set(layout.glossNames).size === layout.glossNames.length, `notes=${layout.notes} gloss=${layout.gloss} names=${layout.glossNames.join('|')}`);
  check('card toolbar is visible at rest with 5 icon buttons; status stays lowercase',
    Math.abs(parseFloat(layout.toolbar.opacity) - 0.62) < 0.02 && layout.toolbar.events === 'auto' && layout.toolbar.buttons === 5 &&
    layout.toolbar.labels.every((d) => d === 'none') && layout.statusTransform === 'none', JSON.stringify(layout.toolbar));
  check('a definition-less term has no fake dotted affordance', layout.plainTerm === 'none', String(layout.plainTerm));
  check('rich formatting: bold, italic, underline, code, colored highlight, key mark',
    layout.strong > 0 && layout.em > 0 && layout.u > 0 && layout.code > 0 && layout.green > 0 && layout.key > 0, JSON.stringify(layout));
  check('tooltip carriers: term, abbr and entity',
    layout.term > 0 && layout.abbr > 0 && layout.ent > 0, `term=${layout.term} abbr=${layout.abbr} ent=${layout.ent}`);

  // The fixed tooltip layer appears on hover and is not clipped by the card.
  const tipAt = await shadow(`(() => { const b = r.querySelector('.card .term[data-tip]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  await page.mouse.move(tipAt.x, tipAt.y);
  const tipShown = await waitFor(() => shadow(`(() => { const t = r.querySelector('#lens-tip'); return t.classList.contains('on') && t.textContent.length > 0; })()`), 2000);
  const tip = await shadow(`(() => { const t = r.querySelector('#lens-tip'); return { text: t.textContent, fixed: getComputedStyle(t).position }; })()`);
  await page.mouse.move(8, 8);
  const tipHidden = await waitFor(() => shadow(`!r.querySelector('#lens-tip').classList.contains('on')`), 2000);
  check('hovering a term shows the fixed tooltip with its definition', tipShown && tipHidden && tip.fixed === 'fixed' && /stored value plus its expiry/.test(tip.text), JSON.stringify(tip));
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
  check('q runs 4 parallel section requests with voice', llmCalls.length === 4 && llmCalls.every((c) => /^Ты — спокойный, профессиональный и доказательный помощник/.test(c.messages[0].content) && /Пиши только на языке: русский/.test(c.messages[0].content)) && /Ты пишешь ОДИН раздел[^]*«TL;DR»/.test(llmCalls[0].messages[0].content));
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
  check('o makes page overview in 2 parallel sections', llmCalls.length === 6 && /Ты пишешь ОДИН раздел[^]*«TL;DR и главное»/.test(llmCalls[4]?.messages[0].content || ''));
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

  // B: Again regenerates the newest card (Russian-layout TL;DR, already in the session cache) with fresh calls.
  const callsB = llmCalls.length;
  const cardsB = await shadow(`r.querySelectorAll('.card').length`);
  const againBtn = await center('.card .tools [data-act=again]');
  await page.mouse.move(againBtn.x, againBtn.y);
  await page.waitForTimeout(150);
  await page.mouse.click(againBtn.x, againBtn.y);
  const againOk = await waitFor(async () => llmCalls.length === callsB + 4 && (await shadow(`r.querySelectorAll('.card').length`)) === cardsB + 1 && (await newestDone()));
  const againStatus = await shadow(`r.querySelector('.card .status').textContent`);
  check('B: Again adds a card and makes 4 fresh (uncached) LLM calls', againOk && againStatus !== 'из кэша', `calls +${llmCalls.length - callsB}, status ${againStatus}`);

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

  // Type sizes come from settings; defaults stay 10pt/6pt.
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
  await setSizes(10, 6);
  const sizeBack = await waitFor(() => shadow(`Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .body')).fontSize) - 13.3333) < 0.01 && Math.abs(parseFloat(getComputedStyle(r.querySelector('.card .side')).fontSize) - 8) < 0.01`), 3000);
  check('type sizes return to 10pt/6pt', sizeBack);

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
  // Earlier cards (Again, Ответ) are still queued for Slack; let the outbox drain before counting.
  const drainedE = await waitFor(() => sw.evaluate(async () => (await chrome.storage.local.get('outbox')).outbox?.length === 0), 15000);
  await page.waitForTimeout(300);
  const callsE = llmCalls.length;
  const hooksE = hooks.length;
  await page.goto('http://127.0.0.1:8765/article');
  const summaryDone = await waitFor(() => shadow(`(() => { const c = r && r.querySelector('.card'); return !!c && c.querySelector('.meta b')?.textContent === 'Сводка страницы' && /s$/.test(c.querySelector('.status').textContent); })()`), 10000);
  const summary = await shadow(`(() => { const c = r.querySelector('.card'); const cols = c.querySelector('.body .cols');
    return { open: r.querySelector('.panel').classList.contains('on'), label: c.querySelector('.meta b')?.textContent,
      cols: cols ? cols.querySelectorAll(':scope > .col').length : 0,
      mainHead: cols?.querySelector('.col.main h4')?.textContent, sideHead: cols?.querySelector('.col.side h4')?.textContent,
      notes: cols?.querySelectorAll('.col.side .note').length || 0 }; })()`);
  await page.waitForTimeout(1500); // give the Slack outbox time to post anything it would post
  check('E: >=1500-char article auto-opens a Сводка страницы card with 2 .col columns, 3 calls, no Slack message',
    hiddenBefore && drainedE && summaryDone && summary.open && summary.cols === 2 && summary.mainHead === 'Главное' && summary.sideHead === 'Что это значит' && summary.notes > 0 && llmCalls.length === callsE + 3 && hooks.length === hooksE,
    `hidden=${hiddenBefore} done=${summaryDone} ${JSON.stringify(summary)} calls +${llmCalls.length - callsE} new hooks ${JSON.stringify(hooks.slice(hooksE).map((h) => h.text.slice(0, 30)))}`);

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
  const legend = await shadow(`(() => { const l = r.querySelector('.empty .legend'); return l ? l.textContent.replace(/\\s+/g, ' ') : ''; })()`);
  check('empty state explains marks, notes and tooltips', /важное/.test(legend) && /термин или аббревиатура/.test(legend) && /заметка на полях/.test(legend), legend);
} finally {
  console.log(results.join('\n'));
  console.log(`hooks=${hooks.length} llmCalls=${llmCalls.length}`);
  await ctx.close();
  server.close();
}
