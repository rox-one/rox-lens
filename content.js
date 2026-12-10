// Rox Lens content script: keyboard control, overlay, highlights.
(() => {
  if (window.__lensLoaded) return;
  window.__lensLoaded = true;

  // ============ CONSTANTS ============
  const MODES = {
    quick: { label: 'TL;DR', key: 'KeyQ' },
    adopt: { label: 'Внедрить', key: 'KeyW' },
    deep: { label: 'Разбор вглубь', key: 'KeyD' },
    breakdown: { label: 'По частям', key: 'KeyB' },
    mindmap: { label: 'Карта', key: 'KeyM' },
    overview: { label: 'Обзор', key: 'KeyO' },
    page: { label: 'Сводка страницы' }, // automatic on load, no key
    ask: { label: 'Ответ' } // follow-up input only, no key
  };
  const KEY_TO_MODE = Object.fromEntries(Object.entries(MODES).filter(([, v]) => v.key).map(([m, v]) => [v.key, m]));
  const WIDTH_MIN = 320;
  const WIDTH_MAX = 900;
  const ASK_PAGE_MAX = 6000;
  const SLACK_HINT = 'Сохранено локально. Slack не настроен: нажмите , над панелью';
  const RELOAD_HINT = 'Перезагрузите страницу: Rox Lens обновился';
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pageKey = () => 'hl:' + location.origin + location.pathname + location.search;
  const pageInfo = () => ({ url: location.href, title: document.title });
  const uid = () => crypto.randomUUID();
  const MAX_SEL = 20000; // characters sent per selection
  const AUTO_MAX = 24000; // page characters for the automatic summary (3 parallel requests)

  // CSS Custom Highlight API: colors text without touching the page DOM.
  const hasHL = typeof Highlight !== 'undefined' && CSS.highlights;
  const pageHL = hasHL ? new Highlight() : null;
  const snipHL = hasHL ? new Highlight() : null;
  if (hasHL) {
    CSS.highlights.set('lens-hl', pageHL);
    CSS.highlights.set('lens-snip', snipHL);
    const st = document.createElement('style');
    st.textContent = '::highlight(lens-hl){background-color:#ffe066;color:#111}::highlight(lens-flash){background-color:#ffc400;color:#000}';
    (document.head || document.documentElement).appendChild(st);
  }

  // @font-face is ignored inside a shadow root, so the overlay font is registered on the document.
  // This style holds only the @font-face rule; nothing on the page uses the 'Rox Inter' family.
  const LOGO_URL = chrome.runtime.getURL('icons/logo64.png');
  if (!document.getElementById('rox-lens-font')) {
    const ff = document.createElement('style');
    ff.id = 'rox-lens-font';
    ff.textContent = `@font-face{font-family:'Rox Inter';src:url(${chrome.runtime.getURL('fonts/inter-variable.woff2')}) format('woff2');font-weight:100 900;font-display:swap}`;
    (document.head || document.documentElement).appendChild(ff);
  }

  // Some sites enforce Trusted Types; our HTML is built from escaped text only.
  let ttPolicy = null;
  try { ttPolicy = window.trustedTypes?.createPolicy('lens-md', { createHTML: (s) => s }); } catch { /* policy name not allowed */ }
  const setHTML = (el, html) => { el.innerHTML = ttPolicy ? ttPolicy.createHTML(html) : html; };

  // ============ MARKDOWN (escape first, then a small safe subset) ============
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function inline(s) {
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    // [[term:Термин|определение]] -> underlined term, definition on hover/focus
    s = s.replace(/\[\[term:([^|\]]+)\|([^\]]+)\]\]/g, '<span class="term" tabindex="0" data-tip="$2">$1</span>');
    s = s.replace(/\[\[term:([^\]]+)\]\]/g, '<span class="term">$1</span>');
    s = s.replace(/\[\[entity:([^\]]+)\]\]/g, '<span class="ent">$1</span>');
    s = s.replace(/==([^=]+)==/g, '<mark class="key">$1</mark>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return s;
  }
  function md(src) {
    const lines = src.replace(/\r/g, '').split('\n');
    let html = '';
    let para = [];
    const stack = [];
    let inCode = false;
    let code = [];
    const flushPara = () => { if (para.length) { html += `<p>${inline(para.join(' '))}</p>`; para = []; } };
    const closeLists = (to = -1) => { while (stack.length && stack[stack.length - 1].indent > to) html += `</li></${stack.pop().type}>`; };
    for (const raw of lines) {
      if (inCode) {
        if (/^\s*```/.test(raw)) { html += `<pre><code>${esc(code.join('\n'))}</code></pre>`; code = []; inCode = false; } else code.push(raw);
        continue;
      }
      if (/^\s*```/.test(raw)) { flushPara(); closeLists(); inCode = true; continue; }
      const li = raw.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (li) {
        flushPara();
        const indent = li[1].replace(/\t/g, '  ').length;
        const type = /\d/.test(li[2]) ? 'ol' : 'ul';
        const top = stack[stack.length - 1];
        if (!top || indent > top.indent) { html += `<${type}><li>`; stack.push({ type, indent }); } else {
          closeLists(indent);
          const t2 = stack[stack.length - 1];
          if (t2 && t2.indent === indent) html += '</li><li>'; else { html += `<${type}><li>`; stack.push({ type, indent }); }
        }
        html += inline(li[3]);
        continue;
      }
      const h = raw.match(/^(#{1,6})\s+(.*)$/);
      if (h) { flushPara(); closeLists(); html += `<h4>${inline(h[2])}</h4>`; continue; }
      const q = raw.match(/^>\s?(.*)$/);
      if (q) { flushPara(); closeLists(); html += `<blockquote>${inline(q[1])}</blockquote>`; continue; }
      if (!raw.trim()) { flushPara(); continue; }
      if (stack.length && /^\s/.test(raw)) { html += ' ' + inline(raw.trim()); continue; }
      closeLists();
      para.push(raw.trim());
    }
    flushPara();
    closeLists();
    if (inCode) html += `<pre><code>${esc(code.join('\n'))}</code></pre>`;
    return html;
  }

  // ============ OVERLAY UI ============
  let host, root, wrap, panel, list, empty, pill, chip, grip, shield, askInput;
  let overPanel = false;
  let visible = false;
  let dragging = false;
  let slackHintShown = false;
  const cards = [];
  // Mirrors the `ui` reply from background; content scripts cannot read storage directly.
  const ui = { opacity: 0.8, width: 620, theme: 'auto', dock: 'right', slackMode: 'off', sendHighlights: true, sendSnippets: true };

  // Theme tokens. Chrome is monochrome like the logo; yellow (--hl*) is reserved for highlights:
  // page highlights, ==key== marks and the quote bar. --ink is the RGB for translucent lines and fills.
  const DARK = `--glass:18,18,20;--ink:255,255,255;--fg:#f1f1f3;--muted:#b4b5bc;--strong:#fff;--acc:#fff;--acc-fg:#fff;
    --acc-soft:rgba(255,255,255,.12);--quote-bg:rgba(255,224,102,.08);--quote-fg:#f1f1f3;--quote-line:#ffe066;--link:#fff;
    --mark-bg:rgba(255,224,102,.22);--mark-line:rgba(255,224,102,.6);--err:#ff9a9a;--focus:#fff;--shadow:rgba(0,0,0,.4);
    --toast-bg:#f1f1f3;--toast-fg:#121214`;
  const LIGHT = `--glass:250,250,250;--ink:0,0,0;--fg:#1d1d22;--muted:#4a4b53;--strong:#000;--acc:#111;--acc-fg:#111;
    --acc-soft:rgba(0,0,0,.08);--quote-bg:rgba(255,200,0,.14);--quote-fg:#1d1d22;--quote-line:#e0a800;--link:#000;
    --mark-bg:rgba(255,205,0,.3);--mark-line:#e0a800;--err:#b3261e;--focus:#000;--shadow:rgba(0,0,0,.14);
    --toast-bg:#141416;--toast-fg:#fff`;
  const SANS = `'Rox Inter',Inter,-apple-system,system-ui,sans-serif`;
  const MONO = 'ui-monospace,SFMono-Regular,Menlo,monospace';

  const CSS_TEXT = `
  :host{all:initial}
  .lens{${DARK}}
  .lens.t-light{${LIGHT}}
  @media (prefers-color-scheme:light){.lens.t-auto{${LIGHT}}}
  :focus-visible{outline:2px solid var(--focus);outline-offset:2px}
  .panel{position:fixed;top:12px;right:12px;bottom:12px;width:var(--w,440px);max-width:calc(100vw - 24px);box-sizing:border-box;
    background:rgba(var(--glass),var(--a,.8));backdrop-filter:blur(16px) saturate(150%);-webkit-backdrop-filter:blur(16px) saturate(150%);
    color:var(--fg);border:1px solid rgba(var(--ink),.12);border-radius:16px;box-shadow:0 12px 40px var(--shadow);
    font:300 14px/1.6 ${SANS};-webkit-font-smoothing:antialiased;display:flex;flex-direction:column;
    z-index:2147483647;opacity:0;transform:translateX(16px);pointer-events:none;transition:opacity .16s ease,transform .16s ease}
  .left .panel{right:auto;left:12px;transform:translateX(-16px)}
  .panel.on{opacity:1;transform:none;pointer-events:auto}
  .resizing .panel{transition:none;user-select:none}
  .grip{position:absolute;top:16px;bottom:16px;left:-3px;width:6px;border-radius:3px;cursor:ew-resize;z-index:1;transition:background .12s ease}
  .left .grip{left:auto;right:-3px}
  .grip:hover,.grip:focus-visible,.grip.drag{background:rgba(var(--ink),.4)}
  .grip:focus-visible{outline-offset:1px}
  .shield{position:fixed;inset:0;z-index:2147483647;cursor:ew-resize;display:none}
  .shield.on{display:block}
  header{display:flex;align-items:center;gap:8px;min-height:48px;box-sizing:border-box;padding:8px 8px 8px 16px;border-bottom:1px solid rgba(var(--ink),.08)}
  header .logo{width:20px;height:20px;border-radius:5px;flex:none;display:block;box-shadow:0 0 0 1px rgba(var(--ink),.12)}
  header .brand{font-weight:500;color:var(--strong);white-space:nowrap}
  header .host{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px}
  header .host:before{content:"·";margin-right:8px}
  header .host:empty{visibility:hidden}
  .hbtns{display:flex;gap:4px;flex:none}
  .hbtn{all:unset;box-sizing:border-box;width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;
    border-radius:8px;color:var(--muted);cursor:pointer;transition:background .12s ease,color .12s ease}
  .hbtn:hover{background:rgba(var(--ink),.08);color:var(--strong)}
  .hbtn:focus-visible{outline:2px solid var(--focus);outline-offset:0;color:var(--strong)}
  .hbtn svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
  .list{flex:1;overflow:auto;padding:4px 12px 12px;scroll-behavior:smooth;overscroll-behavior:contain}
  .empty{padding:24px 8px;color:var(--muted);font-size:13px}
  .empty .lead{margin:0 0 16px;color:var(--strong);font-weight:500;font-size:14px}
  .keys{display:grid;grid-template-columns:auto 1fr;gap:8px 12px;align-items:center;margin:0}
  .keys dt,.keys dd{margin:0}
  .keys kbd{display:inline-block;min-width:16px;text-align:center;padding:2px 4px}
  .ask{padding:8px 12px;border-top:1px solid rgba(var(--ink),.08)}
  .ask input{all:unset;box-sizing:border-box;display:block;width:100%;padding:8px 12px;border-radius:8px;
    background:rgba(var(--ink),.06);border:1px solid rgba(var(--ink),.12);color:var(--fg);font:300 13px/1.4 ${SANS};transition:border-color .12s ease}
  .ask input::placeholder{color:var(--muted)}
  .ask input:focus{border-color:rgba(var(--ink),.5);outline:none}
  .ask input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
  footer{padding:8px 12px;border-top:1px solid rgba(var(--ink),.08);color:var(--muted);font-size:12px;display:flex;flex-wrap:wrap;gap:4px 12px}
  kbd{font:11px ${MONO};background:rgba(var(--ink),.1);border:1px solid rgba(var(--ink),.16);border-radius:4px;padding:0 4px;color:var(--strong)}
  .card{position:relative;background:rgba(var(--ink),.05);border:1px solid rgba(var(--ink),.08);border-radius:12px;padding:12px 16px;margin:8px 0;animation:in .18s ease}
  @keyframes in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
  .meta{display:flex;justify-content:space-between;align-items:center;min-height:24px;font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
  .meta b{color:var(--strong);font-weight:500}
  .status{font-variant-numeric:tabular-nums}
  .tools{position:absolute;top:8px;right:8px;display:flex;gap:4px;padding:2px;border-radius:8px;
    background:rgba(var(--glass),.96);border:1px solid rgba(var(--ink),.12);box-shadow:0 4px 12px var(--shadow);
    opacity:0;pointer-events:none;transition:opacity .12s ease}
  .card:hover .tools,.card:focus-within .tools{opacity:1;pointer-events:auto}
  .tools button{all:unset;display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:4px 8px;box-sizing:border-box;border-radius:6px;
    font:500 11px/16px ${SANS};color:var(--muted);cursor:pointer;white-space:nowrap}
  .tools button[data-act=close]{padding:4px}
  .tools button:hover{background:rgba(var(--ink),.08);color:var(--strong)}
  .tools button:focus-visible{outline:2px solid var(--focus);outline-offset:0;color:var(--strong)}
  .tools svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
  .src{margin:8px 0 4px;padding:4px 8px;border-left:3px solid var(--quote-line);border-radius:0 6px 6px 0;background:var(--quote-bg);
    color:var(--quote-fg);font-size:13px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
  .src[role=button]{cursor:pointer;transition:background .12s ease}
  .src[role=button]:hover{background:var(--mark-bg)}
  .src.q{border-left-color:rgba(var(--ink),.3);background:rgba(var(--ink),.05);color:var(--fg)}
  .body p{margin:4px 0}.body ul,.body ol{margin:4px 0;padding-left:20px}.body li{margin:4px 0}
  .body code{font:12.5px ${MONO};background:rgba(var(--ink),.08);padding:0 4px;border-radius:4px}
  .body pre{background:rgba(var(--ink),.06);padding:8px;border-radius:8px;overflow:auto}
  .body blockquote{margin:8px 0;padding-left:8px;border-left:2px solid rgba(var(--ink),.3);color:var(--muted)}
  .body a{color:var(--link);text-decoration:underline;text-decoration-color:rgba(var(--ink),.4);text-underline-offset:2px}
  .body a:hover{text-decoration-color:currentColor}
  .body strong{color:var(--strong);font-weight:600}
  .body h4{margin:16px 0 4px;text-transform:uppercase;letter-spacing:.05em;font-size:12px;font-weight:500;color:var(--strong)}
  .body h4:first-child{margin-top:4px}
  .body.mindmap>ul{padding-left:4px;list-style:none}
  .body.mindmap ul ul{list-style:none;border-left:1px dashed rgba(var(--ink),.3);margin-left:8px;padding-left:16px}
  .body.mindmap li{position:relative}
  .body.mindmap ul ul>li:before{content:"";position:absolute;left:-16px;top:.8em;width:12px;border-top:1px dashed rgba(var(--ink),.3)}
  .body.mindmap>ul>li>:first-child{font-weight:600}
  .err{color:var(--err)}
  .cursor:after{content:"▍";animation:blink 1s steps(1) infinite;color:var(--strong)}
  @keyframes blink{50%{opacity:0}}
  ::highlight(lens-snip){background-color:#ffe066;color:#111}
  .bar{height:2px;margin:8px -16px 0;background:rgba(var(--ink),.06);overflow:hidden;border-radius:2px}
  .bar i{display:block;height:100%;width:0;background:var(--acc);transition:width .25s ease}
  .card.old .body{max-height:5.6em;overflow:hidden;-webkit-mask-image:linear-gradient(#000 55%,transparent);mask-image:linear-gradient(#000 55%,transparent)}
  .card.old:not(.held):hover .body,.card.old:not(.held):focus-within .body{max-height:none;-webkit-mask-image:none;mask-image:none}
  .card.old{background:rgba(var(--ink),.03)}
  .skel{display:block;height:.75em;margin:8px 0;border-radius:4px;width:var(--sw,90%);
    background:linear-gradient(90deg,rgba(var(--ink),.06),rgba(var(--ink),.14),rgba(var(--ink),.06));background-size:200% 100%;animation:sh 1.2s linear infinite}
  @keyframes sh{to{background-position:-200% 0}}
  .pill{appearance:none;position:fixed;right:16px;bottom:16px;z-index:2147483646;display:flex;align-items:center;gap:8px;
    background:rgba(var(--glass),.8);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:var(--fg);
    border:1px solid rgba(var(--ink),.14);border-radius:999px;padding:4px 12px 4px 4px;font:500 12px/20px ${SANS};
    cursor:pointer;transition:background .15s ease,transform .15s ease;user-select:none}
  .left .pill{right:auto;left:16px}
  .pill:not(.sel):not(:hover){background:rgba(var(--glass),.6);color:var(--muted)}
  .pill.sel{transform:translateY(-2px);box-shadow:0 6px 20px var(--shadow)}
  .pill .logo{width:14px;height:14px;border-radius:50%;display:block;flex:none;margin-left:4px;box-shadow:0 0 0 1px rgba(var(--ink),.16)}
  .pill.hide{display:none}
  .chip{position:fixed;z-index:2147483647;display:flex;gap:4px;padding:4px;border-radius:10px;
    background:rgba(var(--glass),.94);border:1px solid rgba(var(--ink),.14);box-shadow:0 6px 22px var(--shadow);
    font:500 12px ${SANS};color:var(--fg);opacity:0;transform:translateY(4px);transition:opacity .12s,transform .12s;pointer-events:none}
  .chip.on{opacity:1;transform:none;pointer-events:auto}
  .chip button{all:unset;cursor:pointer;color:var(--fg);padding:4px 8px;border-radius:6px;white-space:nowrap}
  .chip button:hover,.chip button:focus-visible{background:var(--acc-soft);color:var(--strong)}
  .chip button:focus-visible{outline:2px solid var(--focus);outline-offset:0}
  .chip kbd{background:none;border:0;color:var(--muted);padding:0 4px 0 0;font:inherit}
  .toast{position:fixed;bottom:24px;right:24px;max-width:min(360px,calc(100vw - 48px));background:var(--toast-bg);color:var(--toast-fg);padding:8px 12px;
    border-radius:8px;box-shadow:0 6px 20px var(--shadow);font:500 12.5px/1.4 ${SANS};z-index:2147483647;opacity:0;transition:opacity .2s}
  .left .toast{right:auto;left:24px}
  .toast.on{opacity:1}
  .cols{display:grid;grid-template-columns:1.15fr 1fr;gap:16px;align-items:start}
  .cols .side{border-left:1px solid rgba(var(--ink),.1);padding-left:16px;font-size:13px;color:var(--fg)}
  .full{margin-top:8px;border-top:1px solid rgba(var(--ink),.1);padding-top:8px}
  .full:empty,.full:has(> h4:only-child){display:none}
  @container lenspanel (max-width:520px){.cols{grid-template-columns:1fr}.cols .side{border-left:0;padding-left:0;border-top:1px solid rgba(var(--ink),.1);padding-top:8px}
    .tools button span{display:none}.tools button{padding:4px}}
  .list{container:lenspanel/inline-size}
  .body .col:not(.side) > h4 + p:first-of-type,.body > h4:first-child + p{font-size:15.5px;line-height:1.5;font-weight:400;color:var(--strong)}
  .body mark.key{background:var(--mark-bg);color:inherit;padding:0 2px;border-radius:3px;box-shadow:inset 0 -2px 0 var(--mark-line)}
  .body .term{border-bottom:1px dashed currentColor;cursor:help;position:relative;text-decoration:none}
  .body .term[data-tip]:hover::after,.body .term[data-tip]:focus::after{content:attr(data-tip);position:absolute;left:0;top:calc(100% + 8px);z-index:5;
    width:max-content;max-width:280px;padding:8px;border-radius:8px;font-size:12.5px;line-height:1.45;font-weight:300;
    background:rgb(var(--glass));color:var(--fg);border:1px solid rgba(var(--ink),.16);box-shadow:0 8px 24px var(--shadow);white-space:normal}
  .body .ent{font-weight:500;color:var(--strong)}
  .body p,.body li{transition:background .12s}
  .body li:hover{background:rgba(var(--ink),.04);border-radius:4px}
  .toast.above{bottom:132px} /* panel open: sit above the follow-up input and footer */
  @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;

  const EMPTY_KEYS = [['q', 'TL;DR, объяснение, примеры'], ['w', 'Внедрить в мои проекты'], ['d', 'Разбор вглубь'], ['b', 'По частям'],
    ['m', 'Карта'], ['o', 'Обзор страницы (без выделения)'], ['s', 'Сохранить выделение'], ['/', 'Показать или скрыть панель']];

  // Static icon markup (no model or page text), 16-unit grid drawn with strokes.
  const ICONS = {
    copy: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h.5"/></svg>',
    slack: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M14 2 7 9"/><path d="M14 2 9.5 14 7 9 2 6.5z"/></svg>',
    again: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.7-4"/><path d="M13.5 2v3.5H10"/></svg>',
    fold: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>',
    close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    settings: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h6M12.5 4.5h1M2.5 11.5h1M7.5 11.5h6"/><circle cx="10.5" cy="4.5" r="2"/><circle cx="5.5" cy="11.5" r="2"/></svg>',
    hide: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M10 2.5v11"/><path d="M5.5 6.5 7 8l-1.5 1.5"/></svg>'
  };
  // [action, visible label, title and accessible name]. Close is icon-only.
  const TOOLS_HTML = [['copy', 'Копировать', 'Копировать как Markdown'], ['slack', 'Slack', 'Отправить карточку в Slack'],
    ['again', 'Заново', 'Сгенерировать заново'], ['fold', 'Свернуть', 'Свернуть или развернуть'], ['close', '', 'Закрыть карточку']]
    .map(([act, label, title]) => `<button type="button" data-act="${act}" title="${title}" aria-label="${title}">${ICONS[act]}${label ? `<span>${label}</span>` : ''}</button>`).join('');

  function ensureUI() {
    if (host) return;
    host = document.createElement('lens-overlay');
    // Closed: page scripts cannot read answers or inject fake cards.
    root = host.attachShadow({ mode: 'closed' });
    window.__lensRoot = root; // visible only in this extension's isolated world
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    wrap = document.createElement('div');
    wrap.className = 'lens t-auto';
    panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'complementary');
    panel.setAttribute('aria-label', 'Rox Lens');
    setHTML(panel, `
      <div class="grip" role="separator" aria-orientation="vertical" aria-label="Изменить ширину панели" tabindex="0"
        aria-valuemin="${WIDTH_MIN}" aria-valuemax="${WIDTH_MAX}" aria-valuenow="440"></div>
      <header><img class="logo" src="${esc(LOGO_URL)}" alt="" width="20" height="20" draggable="false"><span class="brand">Rox Lens</span>
        <span class="host" title="${esc(location.hostname)}">${esc(location.hostname)}</span>
        <span class="hbtns"><button type="button" class="hbtn" data-act="settings" aria-label="Настройки" title="Настройки (,)">${ICONS.settings}</button><button type="button" class="hbtn" data-act="hide" aria-label="Скрыть панель" title="Скрыть панель (/)">${ICONS.hide}</button></span></header>
      <div class="list"><div class="empty">
        <p class="lead">Выделите текст на странице</p>
        <dl class="keys">${EMPTY_KEYS.map(([k, t]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(t)}</dd>`).join('')}</dl>
      </div></div>
      <div class="ask"><input type="text" placeholder="Спросить дальше… (Enter)" aria-label="Задать уточняющий вопрос" autocomplete="off" spellcheck="false"></div>
      <footer><span><kbd>/</kbd> скрыть</span><span><kbd>j</kbd><kbd>k</kbd> прокрутка</span><span><kbd>c</kbd> копировать</span>
        <span><kbd>x</kbd> очистить</span><span><kbd>[</kbd><kbd>]</kbd> сторона</span><span><kbd>,</kbd> настройки</span></footer>`);
    panel.addEventListener('mouseenter', () => { overPanel = true; });
    panel.addEventListener('mouseleave', () => { overPanel = false; });
    list = panel.querySelector('.list');
    empty = panel.querySelector('.empty');
    grip = panel.querySelector('.grip');
    askInput = panel.querySelector('.ask input');
    const hbtns = panel.querySelector('.hbtns');
    hbtns.addEventListener('mousedown', (e) => { if (e.target.closest('.hbtn')) e.preventDefault(); }); // keep the page selection
    hbtns.addEventListener('click', (e) => {
      const act = e.target.closest('.hbtn')?.dataset.act;
      if (act === 'settings') openOptions();
      else if (act === 'hide') show(false);
    });
    shield = document.createElement('div');
    shield.className = 'shield';
    // Always-visible indicator: shows Rox Lens is active and which keys work right now.
    pill = document.createElement('button');
    pill.className = 'pill';
    pill.title = 'Rox Lens: нажмите /, чтобы открыть';
    pill.addEventListener('mousedown', (e) => e.preventDefault()); // keep the page selection
    pill.addEventListener('click', () => show(!visible));
    chip = document.createElement('div');
    chip.className = 'chip';
    chip.setAttribute('role', 'toolbar');
    chip.setAttribute('aria-label', 'Действия Rox Lens');
    for (const [mode, key, label] of [['quick', 'q', 'TL;DR'], ['adopt', 'w', 'Внедрить'], ['deep', 'd', 'Вглубь'], ['breakdown', 'b', 'Части'], ['mindmap', 'm', 'Карта'], ['save', 's', 'Сохранить']]) {
      const b = document.createElement('button');
      setHTML(b, `<kbd>${key}</kbd>${label}`);
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the page selection
      b.addEventListener('click', () => { hideChip(); command(mode); });
      chip.appendChild(b);
    }
    wireResize();
    wireAsk();
    wrap.append(panel, pill, chip, shield);
    root.append(style, wrap);
    updatePill();
    document.documentElement.appendChild(host);
  }

  async function applySettings() {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'ui' });
      if (!r) return null;
      Object.assign(ui, r);
      paintUi();
      return r;
    } catch { return null; /* extension reloaded */ }
  }

  function paintUi() {
    if (!panel) return;
    panel.style.setProperty('--a', Math.max(0.6, ui.opacity ?? 0.8));
    if (!dragging) setWidth(ui.width ?? 440);
    const theme = ui.theme === 'dark' || ui.theme === 'light' ? ui.theme : 'auto';
    wrap.classList.remove('t-auto', 't-dark', 't-light');
    wrap.classList.add(`t-${theme}`);
    wrap.classList.toggle('left', ui.dock === 'left');
  }

  const persistUi = (patch) => { try { chrome.runtime.sendMessage({ type: 'setUi', ...patch }).catch(() => {}); } catch { /* extension reloaded */ } };

  function setWidth(w) {
    ui.width = Math.round(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Number(w) || 440)));
    panel.style.setProperty('--w', `${ui.width}px`);
    grip.setAttribute('aria-valuenow', String(ui.width));
  }

  function setDock(side) {
    if (ui.dock === side) return;
    ui.dock = side;
    paintUi();
    persistUi({ dock: side });
  }

  // Drag the inner edge to resize. A transparent shield keeps iframes and page text from eating the drag.
  function wireResize() {
    const move = (e) => setWidth(ui.dock === 'left' ? e.clientX - 12 : innerWidth - 12 - e.clientX);
    const up = () => {
      dragging = false;
      wrap.classList.remove('resizing');
      shield.classList.remove('on');
      grip.classList.remove('drag');
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      persistUi({ width: ui.width });
    };
    grip.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      wrap.classList.add('resizing');
      shield.classList.add('on');
      grip.classList.add('drag');
      window.addEventListener('mousemove', move, true);
      window.addEventListener('mouseup', up, true);
    });
    let saveTimer = 0;
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      const wider = (e.key === 'ArrowLeft') === (ui.dock !== 'left');
      setWidth(ui.width + (wider ? 16 : -16));
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => persistUi({ width: ui.width }), 400);
    });
  }

  function wireAsk() {
    askInput.addEventListener('keydown', (e) => {
      // Keystrokes here are text: keep them away from page shortcuts listening on the document.
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); askFollowUp(askInput.value); }
      else if (e.key === 'Escape') { e.preventDefault(); askInput.value = ''; askInput.blur(); }
    });
    for (const t of ['keyup', 'keypress']) askInput.addEventListener(t, (e) => e.stopPropagation());
  }

  const openOptions = () => { try { chrome.runtime.sendMessage({ type: 'openOptions' }).catch(() => {}); } catch { toast(RELOAD_HINT); } };

  function hideChip() { chip?.classList.remove('on'); }
  function placeChip() {
    const p = pageSelection();
    if (!chip || !p || p.text.length < 2) return hideChip();
    const rects = p.range.getClientRects();
    const r = rects[rects.length - 1] || p.range.getBoundingClientRect();
    if (!r || (!r.width && !r.height)) return hideChip();
    const w = chip.offsetWidth || 330;
    const x = Math.min(Math.max(8, r.right - w / 2), innerWidth - w - 8);
    const y = r.bottom + 8 + 34 > innerHeight ? r.top - 38 : r.bottom + 8;
    chip.style.left = `${x}px`;
    chip.style.top = `${Math.max(8, y)}px`;
    chip.classList.add('on');
  }
  window.addEventListener('scroll', hideChip, { passive: true, capture: true });
  window.addEventListener('mouseup', (e) => { if (e.isTrusted) setTimeout(placeChip, 10); }, true);

  const pillLogo = () => `<img class="logo" src="${esc(LOGO_URL)}" alt="" width="14" height="14" draggable="false">`;
  function updatePill() {
    if (!pill) return;
    const hasSel = !!pageSelection();
    pill.classList.toggle('hide', visible);
    pill.classList.toggle('sel', hasSel);
    setHTML(pill, hasSel
      ? `${pillLogo()}q TL;DR · w внедрить · d вглубь · b части · m карта · s сохранить`
      : `${pillLogo()}Rox Lens · / открыть`);
  }

  // The open/closed state is shared by all sites, so the overlay stays open when you navigate.
  function show(on = true, persist = true) {
    ensureUI();
    visible = on;
    panel.classList.toggle('on', on);
    updatePill();
    if (on) applySettings();
    if (persist) chrome.runtime.sendMessage({ type: 'setOpen', open: on }).catch(() => {});
  }

  let selTimer = 0;
  let prefetchTimer = 0;
  let lastPrefetch = '';
  let lastRealInput = 0;
  for (const ev of ['mouseup', 'keyup']) window.addEventListener(ev, (e) => { if (e.isTrusted) lastRealInput = Date.now(); }, true);
  document.addEventListener('selectionchange', () => {
    clearTimeout(selTimer);
    clearTimeout(prefetchTimer);
    selTimer = setTimeout(() => { updatePill(); if (!pageSelection()) hideChip(); }, 120);
    // Once a selection settles, TL;DR starts in the background so q opens instantly.
    prefetchTimer = setTimeout(() => {
      const p = pageSelection();
      // Only selections the user just made with mouse or keyboard; pages cannot trigger requests.
      if (Date.now() - lastRealInput > 1500) return;
      if (!p || p.text.length < 40 || p.text.length > 8000 || p.text === lastPrefetch) return;
      lastPrefetch = p.text;
      try {
        chrome.runtime.sendMessage({ type: 'prefetch', mode: 'quick', selection: p.text, context: surrounding(p.range), page: pageInfo() });
      } catch { /* extension reloaded */ }
    }, 450);
  });

  function toast(text, ms = 1400) {
    ensureUI();
    const t = document.createElement('div');
    t.className = visible ? 'toast above' : 'toast';
    t.setAttribute('role', 'status');
    t.textContent = text;
    wrap.appendChild(t);
    requestAnimationFrame(() => t.classList.add('on'));
    setTimeout(() => { t.classList.remove('on'); setTimeout(() => t.remove(), 250); }, ms);
  }

  // kind: 'highlight' (s on the page), 'snippet' (s in the overlay) or 'card' (a card finished).
  // With Slack off, explain once per page why nothing was sent; later saves just confirm.
  function slackFeedback(kind) {
    if (ui.slackMode === 'off') {
      if (!slackHintShown) { slackHintShown = true; return toast(SLACK_HINT, 3200); }
      if (kind !== 'card') toast('Сохранено');
      return;
    }
    if (kind === 'card') return;
    const sends = kind === 'snippet' ? ui.sendSnippets !== false : ui.sendHighlights !== false;
    toast(sends ? 'Отправлено в Slack' : 'Сохранено');
  }

  // ============ CARDS ============
  // Card markdown without the placeholders used for sections that are still pending.
  const cardText = (card) => (card?.text || '').replace(/%%SKEL%%/g, '').replace(/\n{3,}/g, '\n\n').trim();

  function setFold(card, on, held) {
    card.el.classList.toggle('old', on);
    card.el.classList.toggle('held', on && held);
    const b = card.el.querySelector('[data-act=fold]');
    b.setAttribute('aria-pressed', String(on));
    b.querySelector('span').textContent = on ? 'Развернуть' : 'Свернуть';
  }

  function makeCard(mode, sourceText, highlightId, range) {
    empty.style.display = 'none';
    const el = document.createElement('div');
    el.className = 'card';
    // The quote is a button only when it can scroll back to text on this page.
    const srcAttrs = range ? ' role="button" tabindex="0" title="Показать на странице"' : '';
    setHTML(el, `<div class="meta"><b>${esc(MODES[mode].label)}</b><span class="status">думаю…</span></div>
      <div class="tools" role="toolbar" aria-label="Действия с карточкой">${TOOLS_HTML}</div>
      ${sourceText ? `<div class="src${mode === 'ask' ? ' q' : ''}"${srcAttrs}>${esc(sourceText)}</div>` : ''}<div class="body cursor${mode === 'mindmap' ? ' mindmap' : ''}"></div><div class="bar"><i></i></div>`);
    const card = { el, mode, highlightId, range, text: '', port: null, body: el.querySelector('.body'), status: el.querySelector('.status'), bar: el.querySelector('.bar i') };
    for (const c of cards) if (!c.el.classList.contains('old')) setFold(c, true, false); // older cards fold to a preview; hover to expand
    el.addEventListener('mousedown', (e) => { if (e.target.closest('.tools button')) e.preventDefault(); }); // keep the page selection
    el.addEventListener('click', (e) => {
      const b = e.target.closest('.tools button');
      if (b) return cardAction(card, b.dataset.act);
      if (range && e.target.closest('.src')) reveal(card);
    });
    el.querySelector('.src[role=button]')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(card); }
    });
    list.prepend(el);
    list.scrollTop = 0;
    cards.unshift(card);
    setFold(card, false, false);
    return card;
  }

  function cardAction(card, act) {
    if (act === 'copy') {
      const t = cardText(card);
      if (!t) return toast('Пока нечего копировать');
      navigator.clipboard.writeText(t).then(() => toast('Скопировано'), () => toast('Копирование заблокировано'));
    } else if (act === 'slack') {
      const t = cardText(card);
      if (!t) return toast('Пока нечего отправлять');
      if (ui.slackMode === 'off') return toast('Slack не настроен: нажмите , над панелью', 3200);
      if (ui.sendSnippets === false) return toast('Отправка сохранённого текста в Slack выключена в настройках', 3200);
      try {
        chrome.runtime.sendMessage({ type: 'snippet', text: t, mode: card.mode, parentId: card.highlightId || null, page: pageInfo() });
        toast('Отправлено в Slack');
      } catch { toast(RELOAD_HINT); }
    } else if (act === 'again') {
      const r = card.req;
      run(r.mode, r.selection, r.context, r.highlightId, { range: card.range, card: r.card, fresh: true });
    } else if (act === 'fold') {
      setFold(card, !card.el.classList.contains('old'), true);
    } else if (act === 'close') {
      closeCard(card);
    }
  }

  // Remove one card: stop its stream first, then let the next card take its place.
  function closeCard(card) {
    const hadFocus = card.el.contains(root.activeElement);
    card.port?.disconnect();
    card.port = null;
    const i = cards.indexOf(card);
    if (i >= 0) cards.splice(i, 1);
    card.el.remove();
    if (!cards.length) { empty.style.display = ''; if (hadFocus) askInput.focus(); return; }
    if (i === 0 && cards[0].el.classList.contains('old')) setFold(cards[0], false, false);
    if (hadFocus) cards[Math.min(i, cards.length - 1)].el.querySelector('[data-act=close]').focus();
  }

  // Scroll the page back to the text a card was made from and flash it briefly.
  let flashTimer = 0;
  function reveal(card) {
    let r = card.range;
    if (!r || r.collapsed || !r.startContainer.isConnected) r = card.req?.selection ? findRange(card.req.selection) : null;
    if (!r) return toast('Этого текста больше нет на странице');
    const n = r.startContainer;
    const el = n.nodeType === 1 ? n : n.parentElement;
    el?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
    if (!hasHL) return;
    const h = new Highlight(r);
    h.priority = 1; // paint over the saved lens-hl yellow
    CSS.highlights.set('lens-flash', h);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => CSS.highlights.delete('lens-flash'), 900);
  }

  // opts: range (page text the card came from), card (previous card text for ask), fresh (bypass cache).
  function run(mode, selection, context, highlightId, opts = {}) {
    show(true);
    const card = makeCard(mode, (mode === 'overview' || mode === 'page') && !highlightId ? document.title : selection, highlightId, opts.range || null);
    card.req = { mode, selection, context, highlightId, card: opts.card };
    let frame = 0;
    let titles = [];
    let parts = [];
    let finished = [];
    // Sections stream in parallel; a pending section shows a placeholder until its first tokens arrive.
    const compose = () => titles.map((t, i) => {
      const head = t ? `## ${t}\n` : '';
      return parts[i] ? head + parts[i] : (finished[i] ? '' : head + '%%SKEL%%');
    }).filter(Boolean).join('\n\n');
    const selectingInCard = () => { const s = root.getSelection?.(); return !!(s && !s.isCollapsed && s.rangeCount && card.el.contains(s.getRangeAt(0).commonAncestorContainer)); };
    const paint = () => {
      frame = 0;
      if (selectingInCard()) { frame = setTimeout(paint, 250); return; }
      const SKEL = '<span class="skel"></span><span class="skel" style="--sw:70%"></span>';
      if (mode === 'page' && titles.length) {
        const sec = (i) => (titles[i] === undefined ? '' : `<h4>${esc(titles[i])}</h4>${parts[i] ? md(parts[i]) : (finished[i] ? '' : SKEL)}`);
        setHTML(card.body, `<div class="cols"><div class="col">${sec(0)}</div><div class="col side">${sec(1)}</div></div><div class="full">${sec(2)}</div>`);
      } else {
        setHTML(card.body, md(titles.length ? compose() : card.text).replace(/<p>%%SKEL%%<\/p>/g, SKEL));
      }
      if (titles.length) card.bar.style.width = `${Math.max(6, (100 * finished.filter(Boolean).length) / titles.length)}%`;
    };
    let port;
    try { port = chrome.runtime.connect({ name: 'lens-llm' }); } catch {
      card.status.textContent = 'ошибка';
      setHTML(card.body, '<p class="err">Rox Lens обновился. Перезагрузите страницу.</p>');
      card.body.classList.remove('cursor');
      return;
    }
    card.port = port;
    const t0 = performance.now();
    port.onMessage.addListener((m) => {
      if (m.type === 'start') {
        titles = m.titles;
        parts = titles.map(() => '');
        finished = titles.map(() => false);
        card.status.textContent = titles.length > 1 ? `${titles.length} параллельно…` : 'думаю…';
        paint();
      } else if (m.type === 'delta' || m.type === 'section') {
        parts[m.section] = m.text;
        if (m.type === 'section') finished[m.section] = true;
        card.text = compose();
        const n = finished.filter(Boolean).length;
        card.status.textContent = titles.length > 1 ? `пишу ${n}/${titles.length}…` : 'пишу…';
        if (!frame) frame = requestAnimationFrame(paint);
      } else if (m.type === 'done') {
        // Keep per-section structure (needed for the two-column page summary).
        if (m.sections && m.titles) { titles = m.titles; parts = m.sections; finished = titles.map(() => true); } else titles = [];
        card.text = m.text;
        if (frame) cancelAnimationFrame(frame);
        paint();
        const failed = (m.errors || []).filter(Boolean);
        if (failed.length) card.body.insertAdjacentHTML('beforeend', `<p class="err">Разделов с ошибкой: ${failed.length}. ${esc(failed[0])}</p>`);
        card.body.classList.remove('cursor');
        card.el.querySelector('.bar')?.remove();
        card.status.textContent = m.cached ? 'из кэша' : `${((performance.now() - t0) / 1000).toFixed(1)}s`;
        card.done = true;
        port.disconnect();
        if (!opts.auto) slackFeedback('card');
      } else if (m.type === 'error') {
        card.body.classList.remove('cursor');
        card.status.textContent = 'ошибка';
        setHTML(card.body, `<p class="err">${esc(m.message)}</p>`);
        port.disconnect();
      }
    });
    port.onDisconnect.addListener(() => { card.port = null; });
    port.postMessage({ type: 'run', mode, selection, context, card: opts.card, page: pageInfo(), highlightId, fresh: !!opts.fresh, noSlack: !!opts.auto });
  }

  // Follow-up question: answered from the newest card plus the start of the page.
  function askFollowUp(raw) {
    const q = raw.trim();
    if (!q) return;
    const prev = cards[0];
    askInput.value = '';
    run('ask', q.slice(0, 2000), pageText().slice(0, ASK_PAGE_MAX), prev?.highlightId || null, { card: cardText(prev) });
  }

  // ============ SELECTION & HIGHLIGHTS ============
  let lastPointer = null;
  window.addEventListener('mousedown', (e) => { if (e.isTrusted) lastPointer = null; }, true);
  window.addEventListener('mousemove', (e) => { if (e.buttons) lastPointer = { x: e.clientX, y: e.clientY }; }, { passive: true, capture: true });
  window.addEventListener('keydown', (e) => { if (e.shiftKey) lastPointer = null; }, true); // keyboard selection
  function clampToPanelEdge(sel, range) {
    if (!host || !visible || !lastPointer) return range;
    // Chrome extends a drag that ends over the overlay to the last text of the page; detect it by where the drag ended.
    const edge = panel.getBoundingClientRect();
    const overPanelEnd = lastPointer.x >= edge.left && lastPointer.x <= edge.right && lastPointer.y >= edge.top && lastPointer.y <= edge.bottom;
    const endsOutside = host.contains(range.endContainer) || range.endContainer === document.documentElement || !document.body.contains(range.endContainer);
    if (!overPanelEnd && !endsOutside) return range;
    const x = ui.dock === 'left' ? edge.right + 4 : edge.left - 4;
    const caret = document.caretPositionFromPoint?.(x, lastPointer.y);
    const node = caret?.offsetNode;
    if (!node || host.contains(node)) return range;
    const r = range.cloneRange();
    try { r.setEnd(node, caret.offset); } catch { return range; }
    if (r.collapsed) return range;
    sel.removeAllRanges();
    sel.addRange(r);
    return r;
  }

  function pageSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const range = clampToPanelEdge(sel, sel.getRangeAt(0));
    if (host && host.contains(range.commonAncestorContainer)) return null;
    // sel.toString() keeps line breaks between list items ("reuse.\nVoice"), range.toString() does not.
    let text = sel.toString().replace(/\n{3,}/g, '\n\n').trim();
    if (text.length > MAX_SEL) text = text.slice(0, MAX_SEL);
    const raw = range.toString().trim().slice(0, MAX_SEL);
    return text.length >= 2 ? { sel, range: range.cloneRange(), text, raw } : null;
  }

  function overlaySelection() {
    if (!visible || !root?.getSelection) return null;
    const sel = root.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!panel.contains(range.commonAncestorContainer)) return null;
    const text = range.toString().trim();
    return text.length >= 2 ? { sel, range: range.cloneRange(), text } : null;
  }

  function surrounding(range) {
    let n = range.commonAncestorContainer;
    if (n.nodeType === 3) n = n.parentElement;
    const block = n.closest('p,li,td,blockquote,pre,section,article,div') || n;
    const t = (block.innerText || '').replace(/\s+\n/g, '\n').trim();
    return t.length > 8000 ? t.slice(0, 8000) : t;
  }

  function pageText() {
    const el = document.querySelector('article') || document.querySelector('main,[role=main]') || document.body;
    return (el.innerText || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 400000); // background trims to the configured max context
  }

  async function saveHighlight(range, text, mode, raw = text) {
    const id = uid();
    pageHL?.add(range);
    try {
      chrome.runtime.sendMessage({ type: 'highlight', key: pageKey(), id, text, raw, mode, page: pageInfo() });
    } catch { toast(RELOAD_HINT); }
    return id;
  }

  // Re-color saved highlights by finding their text again (no DOM changes).
  function findRange(text) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && !n.parentElement.closest('script,style,noscript,textarea,lens-overlay') ? 1 : 2)
    });
    const nodes = [];
    let full = '';
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push([n, full.length]); full += n.data; }
    const start = full.indexOf(text);
    if (start < 0) return null;
    const end = start + text.length;
    const at = (pos) => { for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i][1] <= pos) return [nodes[i][0], pos - nodes[i][1]]; return null; };
    const a = at(start);
    const b = at(end);
    if (!a || !b) return null;
    const r = document.createRange();
    r.setStart(a[0], Math.min(a[1], a[0].data.length));
    r.setEnd(b[0], Math.min(b[1], b[0].data.length));
    return r;
  }

  const restored = new Set();
  async function restore() {
    if (!pageHL || !document.body) return;
    let items = [];
    try { items = (await chrome.runtime.sendMessage({ type: 'hlList', key: pageKey() }))?.items || []; } catch { return; }
    for (const h of items) {
      if (restored.has(h.id)) continue;
      const r = findRange(h.raw || h.text);
      if (r) { pageHL.add(r); restored.add(h.id); }
    }
  }
  restore();
  setTimeout(restore, 1500);
  setTimeout(restore, 5000);

  ensureUI();
  applySettings().then((r) => { if (r?.autoSummary) scheduleAutoSummary(); });

  // Automatic page summary (pzdrk-style): opens the panel with a two-column TL;DR on pages with real text.
  const SKIP_HOSTS = /(^|\.)(mail\.google|docs\.google|calendar\.google|meet\.google|drive\.google|app\.slack|web\.whatsapp|web\.telegram|figma)\.com$/;
  let autoDoneFor = '';
  function eligibleForSummary() {
    if (SKIP_HOSTS.test(location.hostname)) return false;
    if (/[?&](q|query|search)=/.test(location.search) && /search|google|bing|duckduckgo|yandex/.test(location.href)) return false;
    if (document.querySelector('input[type=password]')) return false;
    return pageText().length >= 1500;
  }
  function scheduleAutoSummary() {
    const go = () => {
      if (autoDoneFor === location.href || document.visibilityState !== 'visible' || !eligibleForSummary()) return;
      autoDoneFor = location.href;
      run('page', pageText().slice(0, AUTO_MAX), '', null, { auto: true });
    };
    if (document.visibilityState === 'visible') setTimeout(go, 900);
    else document.addEventListener('visibilitychange', function once() { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', once); setTimeout(go, 600); } });
  }

  // ============ ACTIONS ============
  async function command(mode) {
    hideChip();
    const o = mode === 'save' ? overlaySelection() : null;
    if (o) return saveSnippet(o);
    const p = pageSelection();
    if (mode === 'save') {
      if (!p) return;
      await saveHighlight(p.range, p.text, 'save', p.raw);
      p.sel.removeAllRanges();
      await applySettings(); // Slack settings may have changed in another tab
      return slackFeedback('highlight');
    }
    if (mode === 'overview' && !p) return run('overview', pageText(), '', null);
    if (!p) return;
    const ctx = surrounding(p.range);
    p.sel.removeAllRanges();
    const id = await saveHighlight(p.range, p.text, mode, p.raw);
    run(mode, p.text, ctx, id, { range: p.range });
  }

  function saveSnippet(o) {
    snipHL?.add(o.range);
    o.sel.removeAllRanges();
    const cardEl = (o.range.commonAncestorContainer.nodeType === 3 ? o.range.commonAncestorContainer.parentElement : o.range.commonAncestorContainer).closest('.card');
    const card = cards.find((c) => c.el === cardEl);
    try {
      chrome.runtime.sendMessage({ type: 'snippet', text: o.text, mode: card?.mode || 'quick', parentId: card?.highlightId || null, page: pageInfo() });
      slackFeedback('snippet');
    } catch { toast(RELOAD_HINT); }
  }

  function clearCards() {
    for (const c of cards) c.port?.disconnect();
    cards.length = 0;
    for (const el of list.querySelectorAll('.card')) el.remove();
    snipHL?.clear();
    empty.style.display = '';
  }

  // ============ KEYBOARD ============
  function isTyping(e) {
    let t = e.composedPath()[0];
    // Our shadow root is closed, so for this window listener the path stops at the host; ask the root instead.
    if (host && t === host) t = root.activeElement || t;
    if (!(t instanceof Element)) return false;
    if (t.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role=textbox],[role=combobox],[role=searchbox]')) return true;
    return !!document.activeElement?.isContentEditable;
  }

  // Latin letters use e.key (correct on Dvorak/Colemak); other scripts fall back to the
  // physical key (e.code), so "й" on the Russian layout still acts as q.
  function keyId(e) {
    if (/^[a-z]$/i.test(e.key)) return 'Key' + e.key.toUpperCase();
    if (e.key === ',') return 'Comma';
    if (e.key === '[') return 'BracketLeft';
    if (e.key === ']') return 'BracketRight';
    return e.code;
  }

  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return; // pages cannot press Rox Lens keys for the user
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTyping(e)) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === '/' || (e.code === 'Slash' && !e.shiftKey && !/^[a-z]$/i.test(e.key))) { stop(); return show(!visible); }
    if (e.shiftKey) return;
    if (e.key === 'Escape' && visible) { stop(); return show(false); }

    const k = keyId(e);
    const hasSel = !!(overlaySelection() || pageSelection());
    if (k === 'KeyS' && hasSel) { stop(); return command('save'); }
    const mode = KEY_TO_MODE[k];
    if (mode && (hasSel || (mode === 'overview' && visible))) { stop(); return command(mode); }
    // j/k/c/x/,/[/] only while the pointer is over the panel, so site shortcuts
    // (Gmail j/k, YouTube j/k, X/Twitter j/k) keep working with the overlay open.
    if (!visible || hasSel || !overPanel) return;
    if (k === 'KeyJ') { stop(); list.scrollBy({ top: 120 }); }
    else if (k === 'KeyK') { stop(); list.scrollBy({ top: -120 }); }
    else if (k === 'KeyX') { stop(); clearCards(); }
    else if (k === 'KeyC' && cardText(cards[0])) { stop(); navigator.clipboard.writeText(cardText(cards[0])).then(() => toast('Скопировано'), () => toast('Копирование заблокировано')); }
    else if (k === 'Comma') { stop(); openOptions(); }
    else if (k === 'BracketLeft') { stop(); setDock('left'); }
    else if (k === 'BracketRight') { stop(); setDock('right'); }
  }, true);

  // Single-page apps change the URL without reloading: re-apply saved highlights.
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    pageHL?.clear();
    restored.clear();
    slackHintShown = false; // "once per page" restarts on a new route
    setTimeout(restore, 800);
  }, 1000);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'toggle') show(!visible);
    else if (msg.type === 'command') command(msg.mode);
  });
})();
