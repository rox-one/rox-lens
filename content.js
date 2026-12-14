// Rox Lens content script: full-page + SPA extraction, subpage crawl integration,
// zero-jank 5-stream UI, Russian 3-block hover glossary + auto-linker, full-bundle chat, highlights.
(() => {
  if (window.__lensLoaded) return;
  window.__lensLoaded = true;

  const S = globalThis.RoxLensShared || {};
  const EXT = globalThis.RoxLensExtractor || {};

  // ============ CONSTANTS ============
  const MODES = {
    quick: { label: 'TL;DR', key: 'KeyQ' },
    adopt: { label: 'Внедрить', key: 'KeyW' },
    deep: { label: 'Разбор вглубь', key: 'KeyD' },
    breakdown: { label: 'По частям', key: 'KeyB' },
    mindmap: { label: 'Карта', key: 'KeyM' },
    overview: { label: 'Обзор', key: 'KeyO' },
    page: { label: 'Сводка страницы' },
    ask: { label: 'Ответ' },
    daily: { label: 'Саммари за день' }
  };
  const KEY_TO_MODE = Object.fromEntries(Object.entries(MODES).filter(([, v]) => v.key).map(([m, v]) => [v.key, m]));
  const WIDTH_MIN = S.WIDTH_MIN || 380;
  const WIDTH_MAX = S.WIDTH_MAX || 900;
  const SLACK_HINT = 'Сохранено локально. Slack не настроен: нажмите , над панелью';
  const RELOAD_HINT = 'Перезагрузите страницу: Rox Lens обновился';
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pageKey = () => 'hl:' + location.origin + location.pathname + location.search;
  const pageInfo = () => ({ url: location.href, title: document.title });
  const uid = () => crypto.randomUUID();
  const MAX_SEL = 20000;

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

  // @font-face is ignored inside a shadow root, so register 'Rox Inter' on the document.
  const LOGO_URL = chrome.runtime.getURL('icons/logo64.png');
  if (!document.getElementById('rox-lens-font')) {
    const ff = document.createElement('style');
    ff.id = 'rox-lens-font';
    ff.textContent = `@font-face{font-family:'Rox Inter';src:url(${chrome.runtime.getURL('fonts/inter-variable.woff2')}) format('woff2');font-weight:100 900;font-display:swap}`;
    (document.head || document.documentElement).appendChild(ff);
  }

  let ttPolicy = null;
  try { ttPolicy = window.trustedTypes?.createPolicy('lens-md', { createHTML: (s) => s }); } catch { /* ignore */ }
  const setHTML = (el, html) => { el.innerHTML = ttPolicy ? ttPolicy.createHTML(html) : html; };

  // ============ MARKDOWN ============
  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function inline(s, glossary) {
    s = esc(s);
    const stash = [];
    const hold = (html) => `\u0000${stash.push(html) - 1}\u0000`;
    const mini = (t) => t.replace(/==([^=]+)==/g, '<mark class="key">$1</mark>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\+\+([^+]+)\+\+/g, '<u>$1</u>')
      .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>');
    const addGloss = (kind, name, def) => {
      if (!glossary || !def) return;
      const key = name.trim().toLowerCase();
      if (!glossary.has(key)) glossary.set(key, { kind, name, def });
    };
    s = s.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${code}</code>`));
    s = s.replace(/\[\[hl:(green|blue|red|violet)\|([^\]]+)\]\]/g, (_, color, text) => hold(`<span class="hl hl-${color}">${mini(text)}</span>`));
    s = s.replace(/\[\[term:([^|\]]+)\|([^\]]+)\]\]/g, (_, term, def) => {
      addGloss('term', term, def);
      return hold(`<span class="term" tabindex="0" data-tip="${def}">${mini(term)}</span>`);
    });
    s = s.replace(/\[\[term:([^\]]+)\]\]/g, (_, term) => hold(`<span class="term">${mini(term)}</span>`));
    s = s.replace(/\[\[abbr:([^|\]]+)\|([^\]]+)\]\]/g, (_, abbr, def) => {
      addGloss('abbr', abbr, def);
      return hold(`<abbr class="abbr" tabindex="0" data-tip="${def}">${mini(abbr)}</abbr>`);
    });
    s = s.replace(/\[\[abbr:([^\]]+)\]\]/g, (_, abbr) => hold(`<abbr class="abbr">${mini(abbr)}</abbr>`));
    s = s.replace(/\[\[entity:([^|\]]+)\|([^\]]+)\]\]/g, (_, name, ctx) => {
      addGloss('entity', name, ctx);
      return hold(`<span class="ent" tabindex="0" data-tip="${ctx}">${mini(name)}</span>`);
    });
    s = s.replace(/\[\[entity:([^\]]+)\]\]/g, (_, name) => hold(`<span class="ent">${mini(name)}</span>`));
    s = s.replace(/==([^=]+)==/g, '<mark class="key">$1</mark>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\+\+([^+]+)\+\+/g, '<u>$1</u>');
    s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)]);
  }

  function md(src, glossary) {
    const lines = String(src || '').replace(/\r/g, '').split('\n');
    let html = '';
    let para = [];
    const stack = [];
    let inCode = false;
    let codeLang = '';
    let code = [];
    const flushPara = () => { if (para.length) { html += `<p>${inline(para.join(' '), glossary)}</p>`; para = []; } };
    const closeLists = (to = -1) => { while (stack.length && stack[stack.length - 1].indent > to) html += `</li></${stack.pop().type}>`; };
    const splitRow = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
    const isTableSep = (row) => /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?\s*\|?)?\s*$/.test(row);

    for (let idx = 0; idx < lines.length; idx++) {
      const raw = lines[idx];
      if (inCode) {
        if (/^\s*```/.test(raw)) {
          html += `<div class="rx-pre-wrap"><button type="button" class="rx-code-copy" title="Копировать код">Копировать</button><pre data-lang="${esc(codeLang)}"><code>${esc(code.join('\n'))}</code></pre></div>`;
          code = []; codeLang = ''; inCode = false;
        } else code.push(raw);
        continue;
      }
      const fenceStart = raw.match(/^\s*```([a-zA-Z0-9_-]*)/);
      if (fenceStart) { flushPara(); closeLists(); inCode = true; codeLang = fenceStart[1] || ''; continue; }

      // GFM pipe tables
      if (raw.includes('|') && idx + 1 < lines.length && isTableSep(lines[idx + 1])) {
        flushPara(); closeLists();
        const headers = splitRow(raw);
        const aligns = splitRow(lines[idx + 1]).map((s) => (s.startsWith(':') && s.endsWith(':') ? 'center' : (s.endsWith(':') ? 'right' : 'left')));
        idx += 2;
        const rows = [];
        while (idx < lines.length && lines[idx].includes('|') && lines[idx].trim() && !/^\s*```/.test(lines[idx])) {
          rows.push(splitRow(lines[idx]));
          idx++;
        }
        idx--;
        const ths = headers.map((h, ci) => `<th style="text-align:${aligns[ci] || 'left'}">${inline(h, glossary)}</th>`).join('');
        const trs = rows.map((r) => `<tr>${headers.map((_, ci) => `<td style="text-align:${aligns[ci] || 'left'}">${inline(r[ci] || '', glossary)}</td>`).join('')}</tr>`).join('');
        html += `<div class="rx-table-wrap"><table><thead><tr>${ths}</tr></thead>${trs ? `<tbody>${trs}</tbody>` : ''}</table></div>`;
        continue;
      }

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
        const taskMatch = li[3].match(/^\[( |x|X)\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x';
          html += `<label class="rx-task"><input type="checkbox" disabled${checked ? ' checked' : ''}><span>${inline(taskMatch[2], glossary)}</span></label>`;
        } else {
          html += inline(li[3], glossary);
        }
        continue;
      }
      const h = raw.match(/^(#{1,6})\s+(.*)$/);
      if (h) { flushPara(); closeLists(); const lvl = h[1].length >= 4 ? 'h5' : 'h4'; html += `<${lvl}>${inline(h[2], glossary)}</${lvl}>`; continue; }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) { flushPara(); closeLists(); html += '<hr>'; continue; }
      const q = raw.match(/^>\s?(.*)$/);
      if (q) { flushPara(); closeLists(); html += `<blockquote>${inline(q[1], glossary)}</blockquote>`; continue; }
      if (!raw.trim()) { flushPara(); continue; }
      if (stack.length && /^\s/.test(raw)) { html += ' ' + inline(raw.trim(), glossary); continue; }
      closeLists();
      para.push(raw.trim());
    }
    flushPara();
    closeLists();
    if (inCode) html += `<div class="rx-pre-wrap"><button type="button" class="rx-code-copy" title="Копировать код">Копировать</button><pre data-lang="${esc(codeLang)}"><code>${esc(code.join('\n'))}</code></pre></div>`;
    return html;
  }

  // ============ PAGE BUNDLE & CRAWLER STATE ============
  let currentPageBundle = null;
  let crawlController = null;
  let bundleCrawlPromise = null;
  let bundleCrawlUrl = '';
  let bundleCrawledUrl = '';
  let subpageLoadingText = '';
  let streamProgressText = '';
  let tabChatHistory = [];
  let latestPageSummaryText = '';

  async function extractAndCacheMainPage() {
    const url = location.href;
    const title = document.title;
    const mainMd = EXT.extractFullPageMarkdown ? EXT.extractFullPageMarkdown(document, url) : ((document.body?.innerText || '').trim());
    const signalMd = EXT.extractSignalMarkdown ? EXT.extractSignalMarkdown(document, url) : mainMd;
    const extracted = EXT.extractAllUrlsAndEntities ? EXT.extractAllUrlsAndEntities(document, url, []) : { urls: [], entities: [], mainMarkdown: mainMd };
    currentPageBundle = {
      mainPage: { url, title, markdown: mainMd, signalMarkdown: signalMd },
      subpages: [],
      urls: extracted.urls || [],
      entities: extracted.entities || [],
      fullCombinedMarkdown: mainMd
    };
    try {
      chrome.runtime.sendMessage({ type: 'savePageBundle', bundle: currentPageBundle }).catch(() => {});
    } catch { /* ignore */ }
    return currentPageBundle;
  }

  function updateSubpagesBadges(count, loading = false, total = 0) {
    subpageLoadingText = loading
      ? (total > 0 ? `Собираю разделы (${count}/${total})…` : 'Собираю разделы…')
      : '';
    if (!panel) return;
    const text = loading
      ? subpageLoadingText
      : (count > 0 ? `Страница + ${count} разд.` : '');
    const hb = panel.querySelector('.subpages-header-badge');
    if (hb) {
      hb.textContent = text;
      hb.style.display = text ? 'inline-flex' : 'none';
    }
    for (const c of cards) {
      if (c.mode !== 'page' && c.mode !== 'overview') continue;
      const sb = c.el.querySelector('.subpages-badge');
      if (sb) {
        sb.textContent = loading
          ? subpageLoadingText
          : (count > 0 ? `Страница + ${count} разделов` : '');
        sb.style.display = sb.textContent ? 'inline-block' : 'none';
      }
    }
    if (pill && !visible) updatePill();
  }

  function applySubpagesSnapshot(subpages, loading = false, total = 0) {
    if (!currentPageBundle) return;
    const rawSub = Array.isArray(subpages) ? subpages.filter((s) => s && s.markdown) : [];
    const listSub = EXT.dedupeSubpageBoilerplate
      ? EXT.dedupeSubpageBoilerplate(currentPageBundle.mainPage.markdown, rawSub)
      : rawSub;
    const extracted = EXT.extractAllUrlsAndEntities
      ? EXT.extractAllUrlsAndEntities(document, location.href, listSub)
      : { urls: currentPageBundle.urls, entities: currentPageBundle.entities };
    const combined = [
      currentPageBundle.mainPage.markdown,
      ...listSub.map((sp) => `\n\n## Подстраница: ${sp.title || sp.url}\nURL: ${sp.url}\n\n${sp.markdown}`)
    ].join('');
    currentPageBundle = {
      mainPage: currentPageBundle.mainPage,
      subpages: listSub,
      urls: extracted.urls || [],
      entities: extracted.entities || [],
      fullCombinedMarkdown: combined
    };
    updateSubpagesBadges(listSub.length, loading, total);
    refreshAskHint();
  }

  function refreshPageBundle({ crawl = true } = {}) {
    const targetUrl = location.href;
    bundleCrawlUrl = targetUrl;

    const p = (async () => {
      try {
        await extractAndCacheMainPage();
        if (!crawl || ui.autoCrawlSubpages === false || !EXT.crawlSubpages) {
          bundleCrawledUrl = targetUrl;
          updateSubpagesBadges(0, false, 0);
          return currentPageBundle;
        }
        if (crawlController) crawlController.abort();
        crawlController = new AbortController();
        const sig = crawlController.signal;
        const links = EXT.discoverSubpages ? EXT.discoverSubpages(document, targetUrl, ui.maxSubpages || 20) : [];
        if (!links.length) {
          bundleCrawledUrl = targetUrl;
          updateSubpagesBadges(0, false, 0);
          return currentPageBundle;
        }

        updateSubpagesBadges(0, true, links.length);
        const partialByUrl = new Map();

        let lastSnapAt = 0;
        let snapTimer = 0;
        const subpages = await EXT.crawlSubpages(document, targetUrl, {
          maxSubpages: ui.maxSubpages || 20,
          concurrency: 8,
          perPageTimeoutMs: 1800,
          signal: sig,
          getCached: async (urls) => {
            try {
              const r = await chrome.runtime.sendMessage({ type: 'subpageCacheGet', urls });
              return r?.cached || {};
            } catch { return {}; }
          },
          putCached: async (subpage) => {
            try {
              await chrome.runtime.sendMessage({ type: 'subpageCachePut', subpage });
            } catch { /* ignore */ }
          },
          onProgress: (done, total, item) => {
            if (sig.aborted || location.href !== targetUrl) return;
            if (item && item.url && item.markdown) partialByUrl.set(item.url, item);
            updateSubpagesBadges(done, done < total, total);
            const flushSnap = () => {
              snapTimer = 0;
              lastSnapAt = performance.now();
              if (!sig.aborted && location.href === targetUrl) {
                applySubpagesSnapshot([...partialByUrl.values()], done < total, total);
              }
            };
            const now = performance.now();
            if (done >= total || lastSnapAt === 0 || now - lastSnapAt >= 140) {
              if (snapTimer) { clearTimeout(snapTimer); snapTimer = 0; }
              flushSnap();
            } else if (!snapTimer) {
              snapTimer = setTimeout(flushSnap, Math.max(20, 140 - (now - lastSnapAt)));
            }
          }
        });
        if (snapTimer) { clearTimeout(snapTimer); snapTimer = 0; }
        if (sig.aborted || location.href !== targetUrl) return currentPageBundle;
        bundleCrawledUrl = targetUrl;
        applySubpagesSnapshot(subpages, false, links.length);
        try {
          chrome.runtime.sendMessage({ type: 'savePageBundle', bundle: currentPageBundle }).catch(() => {});
        } catch { /* ignore */ }
        for (const c of cards) {
          if ((c.mode === 'page' || c.mode === 'overview') && c.done) refreshCardSpoiler(c);
        }
        return currentPageBundle;
      } finally {
        if (bundleCrawlPromise === p) bundleCrawlPromise = null;
      }
    })();

    bundleCrawlPromise = p;
    return p;
  }

  async function ensureBundleReady(softTimeoutMs = 650) {
    const targetUrl = location.href;
    if (ui.autoCrawlSubpages !== false && EXT.crawlSubpages && bundleCrawledUrl !== targetUrl) {
      const p = (bundleCrawlPromise && bundleCrawlUrl === targetUrl)
        ? bundleCrawlPromise
        : refreshPageBundle({ crawl: true });
      if (p) {
        await Promise.race([
          p,
          new Promise((resolve) => setTimeout(resolve, softTimeoutMs))
        ]);
      }
    } else if (!currentPageBundle || currentPageBundle.mainPage?.url !== targetUrl) {
      await extractAndCacheMainPage();
    }
    return currentPageBundle;
  }

  // ============ OVERLAY UI ============
  let host, root, wrap, panel, list, empty, pill, chip, grip, shield, askInput, askPinBar, tipEl, tipOwner, legendPop;
  let overPanel = false;
  let visible = false;
  let dragging = false;
  let slackHintShown = false;
  const cards = [];
  let pinnedCard = null;
  let activeCard = null;

  const ui = {
    opacity: 0.8, width: 760, panelHeight: null, theme: 'auto', dock: 'right', panelPos: null, pillPos: null, slackMode: 'off',
    sendHighlights: true, sendSnippets: true, sendAutoSummaries: true, mainPt: 8.5, sidePt: 7.5,
    keysRequirePanel: false, maxContextChars: 300000, summaryContextChars: 56000, autoCrawlSubpages: true, maxSubpages: 20,
    maxParallelStreams: 6, obsidianEnabled: true, obsidianMode: 'downloads', domainRules: {}, skipHostsExtra: ''
  };

  const DARK = `--glass:18,18,20;--ink:255,255,255;--fg:#f1f1f3;--muted:#b4b5bc;--strong:#fff;--acc:#fff;--acc-fg:#fff;
    --acc-soft:rgba(255,255,255,.12);--quote-bg:rgba(255,224,102,.08);--quote-fg:#f1f1f3;--quote-line:#ffe066;--link:#8ab4ff;
    --mark-bg:rgba(255,224,102,.22);--mark-line:rgba(255,224,102,.6);--err:#ff9a9a;--focus:#fff;--shadow:rgba(0,0,0,.4);
    --toast-bg:#f1f1f3;--toast-fg:#121214`;
  const LIGHT = `--glass:250,250,250;--ink:0,0,0;--fg:#1d1d22;--muted:#4a4b53;--strong:#000;--acc:#111;--acc-fg:#111;
    --acc-soft:rgba(0,0,0,.08);--quote-bg:rgba(255,200,0,.14);--quote-fg:#1d1d22;--quote-line:#e0a800;--link:#0b57d0;
    --mark-bg:rgba(255,205,0,.3);--mark-line:#e0a800;--err:#b3261e;--focus:#000;--shadow:rgba(0,0,0,.14);
    --toast-bg:#141416;--toast-fg:#fff`;
  const SANS = `'Rox Inter',Inter,-apple-system,system-ui,sans-serif`;
  const MONO = 'ui-monospace,SFMono-Regular,Menlo,monospace';

  const CSS_TEXT = `
  :host{all:initial;position:fixed!important;inset:0!important;width:0!important;height:0!important;overflow:visible!important;pointer-events:none!important;z-index:2147483640!important}
  .lens{${DARK};pointer-events:none}
  .lens.t-light{${LIGHT}}
  @media (prefers-color-scheme:light){.lens.t-auto{${LIGHT}}}
  :focus-visible{outline:2px solid var(--focus);outline-offset:2px}
  .panel{--main-pt:8.5pt;--side-pt:7.5pt;position:fixed;top:12px;right:12px;bottom:12px;width:var(--w,760px);max-width:calc(100vw - 16px);box-sizing:border-box;
    container:lenshost/inline-size;background:rgba(var(--glass),var(--a,.8));backdrop-filter:blur(16px) saturate(150%);-webkit-backdrop-filter:blur(16px) saturate(150%);
    color:var(--fg);border:1px solid rgba(var(--ink),.12);border-radius:16px;box-shadow:0 12px 40px var(--shadow);
    font:300 12.5px/1.48 ${SANS};-webkit-font-smoothing:antialiased;display:flex;flex-direction:column;
    z-index:2147483647;opacity:0;visibility:hidden;transform:translateX(16px);pointer-events:none;transition:opacity .16s ease,transform .16s ease}
  .left .panel{right:auto;left:12px;transform:translateX(-16px)}
  .panel.floating{right:auto;bottom:auto;transform:none;height:var(--panel-h,calc(100vh - 24px));max-height:calc(100vh - 16px)}
  .panel.on,.panel.is-open{opacity:1;visibility:visible;transform:none;pointer-events:auto}
  .resizing .panel,.dragging-panel .panel{transition:none;user-select:none}
  .grip{position:absolute;top:16px;bottom:16px;left:-5px;width:10px;border-radius:3px;cursor:ew-resize;z-index:5;transition:background .12s ease}
  .left .grip{left:auto;right:-5px}
  .grip:hover,.grip:focus-visible,.grip.drag{background:rgba(var(--ink),.4)}
  .grip::after{content:"";position:absolute;inset:16px 4px;border-radius:1px;background:rgba(var(--ink),.25)}
  .grip:hover::after,.grip:focus-visible::after,.grip.drag::after{background:rgba(var(--ink),.55)}
  .grip-b,.grip-se{display:none;position:absolute;z-index:6}
  .panel.floating .grip-b{display:block;left:18px;right:18px;bottom:-5px;height:10px;cursor:ns-resize;border-radius:3px}
  .panel.floating .grip-b:hover,.panel.floating .grip-b.drag{background:rgba(var(--ink),.3)}
  .panel.floating .grip-se{display:block;left:-5px;bottom:-5px;width:14px;height:14px;cursor:nesw-resize;border-radius:4px}
  .left .panel.floating .grip-se{left:auto;right:-5px;cursor:nwse-resize}
  .panel.floating .grip-se:hover,.panel.floating .grip-se.drag{background:rgba(var(--ink),.4)}
  .shield{position:fixed;inset:0;z-index:2147483647;cursor:ew-resize;display:none;pointer-events:none}
  .shield.on{display:block;pointer-events:auto}
  header{position:relative;z-index:35;display:flex;align-items:center;gap:6px;min-height:42px;box-sizing:border-box;padding:6px 8px 6px 10px;border-bottom:1px solid rgba(var(--ink),.08);cursor:grab;user-select:none}
  .dragging-panel header{cursor:grabbing}
  header .drag-dots{color:var(--muted);font-size:12px;letter-spacing:-1px;line-height:1;opacity:.65;flex:none}
  header button{cursor:pointer}
  header .logo{width:20px;height:20px;border-radius:5px;flex:none;display:block;box-shadow:0 0 0 1px rgba(var(--ink),.12)}
  header .brand{font-weight:500;color:var(--strong);white-space:nowrap}
  header .host{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px}
  header .host:before{content:"·";margin-right:6px}
  header .host:empty{visibility:hidden}
  .subpages-header-badge,.subpages-badge{display:none;align-items:center;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:500;background:rgba(56,132,255,.16);color:var(--strong);white-space:nowrap}
  .htools,.hbtns{display:flex;gap:4px;flex:none;align-items:center}
  .hbtn-txt{all:unset;box-sizing:border-box;padding:4px 8px;border-radius:7px;font:500 11px/16px ${SANS};color:var(--muted);cursor:pointer;border:1px solid rgba(var(--ink),.12);white-space:nowrap}
  .hbtn-txt:hover,.hbtn-txt.active{background:rgba(var(--ink),.08);color:var(--strong)}
  .hbtn-txt[data-domain-mode="manual"]{border-color:rgba(224,168,0,.45);color:var(--strong)}
  .hbtn-txt[data-domain-mode="never"]{border-color:rgba(229,72,77,.45);color:var(--err)}
  .hbtn{all:unset;box-sizing:border-box;width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;
    border-radius:8px;color:var(--muted);cursor:pointer;transition:background .12s ease,color .12s ease}
  .hbtn:hover,.hbtn.active{background:rgba(var(--ink),.08);color:var(--strong)}
  .hbtn:focus-visible{outline:2px solid var(--focus);outline-offset:0;color:var(--strong)}
  .hbtn svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
  @container lenshost (max-width:520px){header .brand,header .host{display:none}.hbtn-txt{padding:3px 6px;font-size:10.5px}}
  .legend-pop{position:absolute;top:52px;right:12px;left:12px;z-index:45;background:rgb(var(--glass));border:1px solid rgba(var(--ink),.18);
    border-radius:12px;padding:12px 14px;box-shadow:0 12px 32px var(--shadow);display:none;pointer-events:none;font-size:12px}
  .legend-pop.on{display:block;pointer-events:auto}
  .legend-pop h4{margin:0 0 8px;font-size:12.5px;font-weight:600;color:var(--strong);display:flex;justify-content:space-between;align-items:center}
  .legend-pop ul{margin:0;padding-left:16px}
  .legend-pop li{margin:4px 0}
  .list{flex:1;overflow:auto;padding:6px 14px 14px;scroll-behavior:smooth;overscroll-behavior:contain;container:lenspanel/inline-size}
  .empty{padding:20px 8px;color:var(--muted);font-size:13px}
  .empty .lead{margin:0 0 14px;color:var(--strong);font-weight:500;font-size:14px}
  .keys{display:grid;grid-template-columns:auto 1fr;gap:8px 12px;align-items:center;margin:0}
  .keys dt,.keys dd{margin:0}
  .keys kbd{display:inline-block;min-width:16px;text-align:center;padding:2px 4px}
  .legend{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;margin:16px 0 0;padding-top:12px;
    border-top:1px solid rgba(var(--ink),.08);font-size:11px;line-height:1.4}
  .legend dt,.legend dd{margin:0}
  .legend dd{color:var(--muted)}
  .legend .lg-key{padding:0 3px;border-radius:3px;background:var(--mark-bg);box-shadow:inset 0 -2px 0 var(--mark-line);color:var(--fg);font-weight:500}
  .legend .lg-tip{border-bottom:1.5px dotted currentColor;color:var(--fg)}
  .legend .lg-note{color:var(--muted)}
  .legend .lg-sw{display:inline-block;width:12px;height:8px;border-radius:2px;margin-right:3px;vertical-align:middle}
  .ask{padding:8px 12px;border-top:1px solid rgba(var(--ink),.08)}
  .ask-pin{display:none;align-items:center;gap:6px;margin-bottom:6px;font-size:11.5px;color:var(--strong);background:var(--acc-soft);padding:3px 8px;border-radius:6px;width:fit-content}
  .ask-pin.on{display:inline-flex}
  .ask-pin button{all:unset;cursor:pointer;padding:0 4px;border-radius:4px;font-weight:600}
  .ask-pin button:hover{background:rgba(var(--ink),.14)}
  .ask-chips{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px}
  .ask-chip{all:unset;cursor:pointer;padding:2px 8px;border-radius:999px;font:500 10.5px/16px ${SANS};color:var(--muted);
    background:rgba(var(--ink),.05);border:1px solid rgba(var(--ink),.1)}
  .ask-chip:hover{background:var(--acc-soft);color:var(--strong)}
  .ask textarea{all:unset;box-sizing:border-box;display:block;width:100%;min-height:34px;max-height:110px;overflow-y:auto;padding:7px 11px;border-radius:8px;
    background:rgba(var(--ink),.06);border:1px solid rgba(var(--ink),.12);color:var(--fg);font:300 13px/1.4 ${SANS};transition:border-color .12s ease;resize:none;white-space:pre-wrap}
  .ask textarea::placeholder{color:var(--muted)}
  .ask textarea:focus{border-color:rgba(var(--ink),.5);outline:none}
  .ask textarea:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
  footer{padding:8px 12px;border-top:1px solid rgba(var(--ink),.08);color:var(--muted);font-size:12px;display:flex;flex-wrap:wrap;gap:4px 12px}
  kbd{font:12px ${MONO};background:rgba(var(--ink),.1);border:1px solid rgba(var(--ink),.16);border-radius:4px;padding:0 4px;color:var(--strong)}
  .card{position:relative;background:rgba(var(--ink),.05);border:1px solid rgba(var(--ink),.08);border-radius:12px;padding:10px 14px;margin:6px 0;animation:in .18s ease}
  @keyframes in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
  .rx-card-header{position:relative;z-index:30;pointer-events:auto}
  .meta{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;min-height:24px;margin-bottom:2px;font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
  .meta b{color:var(--strong);font-weight:500;background:var(--acc-soft);padding:2px 8px;border-radius:999px;white-space:nowrap}
  .rx-rel-badge,.rx-kind-badge{display:none;align-items:center;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:500;text-transform:none;letter-spacing:0;background:rgba(148,92,214,.18);color:var(--strong);white-space:nowrap}
  .rx-kind-badge{background:rgba(var(--ink),.08);color:var(--muted)}
  .status{font-variant-numeric:tabular-nums;text-transform:none;margin-left:auto;display:inline-flex;align-items:center;gap:6px}
  .obs-badge{all:unset;cursor:pointer;padding:1px 6px;border-radius:999px;font-size:11px;border:1px solid rgba(var(--ink),.16);background:rgba(var(--ink),.06);color:var(--strong)}
  .obs-badge:hover{background:var(--acc-soft)}
  .obs-badge.err{border-color:rgba(229,72,77,.45);color:var(--err)}
  .tools{position:relative;z-index:30;margin:6px 0 0 auto;display:flex;flex-wrap:wrap;gap:3px;padding:2px;border-radius:8px;
    background:rgba(var(--glass),.96);border:1px solid rgba(var(--ink),.12);box-shadow:0 4px 12px var(--shadow);
    opacity:.85;pointer-events:auto;transition:opacity .12s ease;width:fit-content}
  .card:hover .tools,.card:focus-within .tools{opacity:1}
  .tools button{all:unset;display:inline-flex;align-items:center;gap:4px;min-height:26px;padding:3px 6px;box-sizing:border-box;border-radius:6px;
    font:500 11px/16px ${SANS};color:var(--muted);cursor:pointer;white-space:nowrap;pointer-events:auto}
  .tools button[data-act=close]{padding:4px}
  .tools button[data-act=pin-ask].active{background:var(--mark-bg);color:var(--strong)}
  .card.is-done .tools button[data-act=stop]{display:none!important}
  .tools button:hover{background:rgba(var(--ink),.08);color:var(--strong)}
  .tools button:focus-visible{outline:2px solid var(--focus);outline-offset:0;color:var(--strong)}
  .tools svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
  .tools [data-act=fold] svg{transition:transform .15s ease}
  .card.is-folded .tools [data-act=fold] svg,.card.old .tools [data-act=fold] svg{transform:rotate(180deg)}
  .card.is-folded .rx-card-body{display:none!important}
  .card.old{background:rgba(var(--ink),.03)}
  .src{margin:8px 0 4px;padding:4px 8px;border-left:3px solid var(--quote-line);border-radius:0 6px 6px 0;background:var(--quote-bg);
    color:var(--quote-fg);font-size:13px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
  .src[role=button]{cursor:pointer;transition:background .12s ease}
  .src[role=button]:hover{background:var(--mark-bg)}
  .src.q{border-left-color:rgba(var(--ink),.3);background:rgba(var(--ink),.05);color:var(--fg)}
  .rx-card-body{margin-top:6px}
  .rx-sec-nav{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 8px}
  .rx-sec-pill{all:unset;cursor:pointer;padding:2px 8px;border-radius:999px;font:500 10.5px/16px ${SANS};color:var(--muted);
    background:rgba(var(--ink),.05);border:1px solid rgba(var(--ink),.1)}
  .rx-sec-pill:hover{background:var(--acc-soft);color:var(--strong)}
  .body{font:300 var(--main-pt)/1.46 ${SANS}}
  .body p{margin:4px 0}.body ul,.body ol{margin:3px 0;padding-left:18px}.body li{margin:3px 0}
  .body code{font:11px ${MONO};background:rgba(var(--ink),.08);padding:0 4px;border-radius:4px}
  .rx-pre-wrap{position:relative;margin:6px 0}
  .rx-code-copy{all:unset;position:absolute;top:5px;right:6px;z-index:2;cursor:pointer;padding:2px 6px;border-radius:5px;
    font:500 10px/14px ${SANS};background:rgba(var(--glass),.85);border:1px solid rgba(var(--ink),.16);color:var(--fg);opacity:.75}
  .rx-pre-wrap:hover .rx-code-copy,.rx-code-copy:focus-visible{opacity:1;background:var(--acc-soft)}
  .body pre{background:rgba(var(--ink),.06);padding:7px 9px;border-radius:8px;overflow:auto;position:relative;font-size:11px;margin:0}
  .rx-table-wrap{overflow-x:auto;margin:6px 0;border:1px solid rgba(var(--ink),.12);border-radius:8px}
  .body table{width:100%;border-collapse:collapse;font-size:calc(var(--main-pt) * 0.94)}
  .body th,.body td{padding:5px 8px;border-bottom:1px solid rgba(var(--ink),.08);border-right:1px solid rgba(var(--ink),.06);vertical-align:top}
  .body th:last-child,.body td:last-child{border-right:0}
  .body th{background:rgba(var(--ink),.06);font-weight:600;color:var(--strong)}
  .rx-task{display:inline-flex;align-items:flex-start;gap:6px}
  .rx-task input{margin:3px 0 0;accent-color:var(--strong)}
  .body blockquote{margin:6px 0;padding-left:8px;border-left:2px solid rgba(var(--ink),.3);color:var(--muted)}
  .body hr{border:0;border-top:1px solid rgba(var(--ink),.14);margin:10px 0}
  .body a{color:var(--link);text-decoration:underline;text-decoration-color:rgba(var(--ink),.4);text-underline-offset:2px}
  .body strong{color:var(--strong);font-weight:600}
  .body h4{margin:10px 0 3px;text-transform:uppercase;letter-spacing:.05em;font-size:var(--main-pt);font-weight:600;color:var(--strong)}
  .body h5{margin:8px 0 2px;font-size:calc(var(--main-pt) * 0.95);font-weight:600;color:var(--strong)}
  .body h4:first-child{margin-top:2px}
  .rx-sec{margin-bottom:10px}
  .rx-sec-head{display:flex;align-items:center;gap:6px;margin:14px 0 4px}
  .rx-sec:first-child .rx-sec-head{margin-top:2px}
  .rx-sec-head h4{margin:0!important}
  .rx-sec-badge{font-size:10.5px;color:var(--muted);font-weight:400;line-height:1}
  .rx-sec-retry{all:unset;cursor:pointer;font-size:11px;padding:1px 6px;border-radius:5px;border:1px solid rgba(var(--ink),.18);color:var(--strong);background:rgba(var(--ink),.06)}
  .rx-sec-retry:hover{background:var(--acc-soft)}
  .rx-inline-btn{all:unset;display:inline-flex;align-items:center;gap:4px;margin:4px 0 4px 6px;padding:2px 8px;border-radius:6px;
    border:1px solid rgba(var(--ink),.16);background:rgba(var(--ink),.06);color:var(--fg);font:500 11px/16px ${SANS};cursor:pointer}
  .rx-inline-btn:hover{background:var(--acc-soft);color:var(--strong)}
  .body.mindmap>ul{padding-left:4px;list-style:none}
  .body.mindmap ul ul{list-style:none;border-left:1px dashed rgba(var(--ink),.3);margin-left:8px;padding-left:16px}
  .body.mindmap li{position:relative}
  .body.mindmap ul ul>li:before{content:"";position:absolute;left:-16px;top:.8em;width:12px;border-top:1px dashed rgba(var(--ink),.3)}
  .body.mindmap>ul>li>:first-child{font-weight:600}
  .err{color:var(--err)}
  .cursor:after{content:"▍";animation:blink 1s steps(1) infinite;color:var(--strong)}
  @keyframes blink{50%{opacity:0}}
  ::highlight(lens-snip){background-color:#ffe066;color:#111}
  .bar{height:3px;margin:8px -16px 0;background:rgba(var(--ink),.1);overflow:hidden;border-radius:2px}
  .bar i{display:block;height:100%;width:0;background:var(--acc);transition:width .25s ease}
  .skel{display:block;height:.75em;margin:8px 0;border-radius:4px;width:var(--sw,90%);
    background:linear-gradient(90deg,rgba(var(--ink),.06),rgba(var(--ink),.14),rgba(var(--ink),.06));background-size:200% 100%;animation:sh 1.2s linear infinite}
  @keyframes sh{to{background-position:-200% 0}}
  .pill{appearance:none;position:fixed;right:16px;bottom:16px;z-index:2147483646;display:flex;align-items:center;gap:8px;
    background:rgba(var(--glass),.8);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:var(--fg);
    border:1px solid rgba(var(--ink),.14);border-radius:999px;padding:4px 12px 4px 4px;font:500 12px/20px ${SANS};
    cursor:grab;pointer-events:auto;transition:background .15s ease,transform .15s ease;user-select:none}
  .pill.dragging{cursor:grabbing;transition:none}
  .left .pill{right:auto;left:16px}
  .pill:not(.sel):not(:hover){background:rgba(var(--glass),.6);color:var(--muted)}
  .pill.sel{transform:translateY(-2px);box-shadow:0 6px 20px var(--shadow)}
  .pill .logo{width:14px;height:14px;border-radius:50%;display:block;flex:none;margin-left:4px;box-shadow:0 0 0 1px rgba(var(--ink),.16)}
  .pill.hide{display:none;pointer-events:none}
  .pill.ready::after{content:"";width:8px;height:8px;border-radius:50%;background:var(--quote-line);flex:none}
  .chip{position:fixed;z-index:2147483647;display:flex;gap:4px;padding:4px;border-radius:10px;
    background:rgba(var(--glass),.94);border:1px solid rgba(var(--ink),.14);box-shadow:0 6px 22px var(--shadow);
    font:500 12px ${SANS};color:var(--fg);opacity:0;transform:translateY(4px);transition:opacity .12s,transform .12s;pointer-events:none}
  .chip.on{opacity:1;transform:none;pointer-events:auto}
  .chip button{all:unset;cursor:pointer;color:var(--fg);padding:4px 8px;border-radius:6px;white-space:nowrap}
  .chip button:hover,.chip button:focus-visible{background:var(--acc-soft);color:var(--strong)}
  .chip kbd{background:none;border:0;color:var(--muted);padding:0 4px 0 0;font:inherit}
  .toast{position:fixed;bottom:24px;right:24px;max-width:min(360px,calc(100vw - 48px));background:var(--toast-bg);color:var(--toast-fg);padding:8px 12px;
    border-radius:8px;box-shadow:0 6px 20px var(--shadow);font:500 12.5px/1.4 ${SANS};z-index:2147483647;opacity:0;pointer-events:none;transition:opacity .2s}
  .left .toast{right:auto;left:24px}
  .toast.on{opacity:1}
  .toast.above{bottom:132px}
  .cols{display:grid;grid-template-columns:62% 38%;align-items:start}
  .cols.solo{grid-template-columns:1fr}
  .cols>.col{min-width:0;box-sizing:border-box;overflow-wrap:anywhere}
  .cols>.main{padding-right:12px;max-width:none}
  .cols.solo>.main{padding-right:0}
  .cols>.main>h4:first-child{font-size:calc(var(--main-pt) + 1.5pt);text-transform:none;letter-spacing:0;font-weight:600;margin:2px 0 6px}
  @container lenspanel (max-width:480px){.cols{grid-template-columns:1fr}.cols>.main{padding-right:0;max-width:65ch}.cols>.side{margin-top:10px;position:static;max-height:none}}
  .cols>.side{position:sticky;top:8px;max-height:calc(100vh - 140px);overflow-y:auto;background:rgba(var(--ink),.045);border:1px solid rgba(var(--ink),.09);border-radius:10px;padding:8px 10px;
    font-size:var(--side-pt);font-weight:400;line-height:1.55;color:var(--fg);hyphens:auto;text-wrap:pretty}
  .side h4{font-size:var(--side-pt);margin:0 0 4px;letter-spacing:.06em}
  .side h5{font-size:var(--side-pt);margin:8px 0 4px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--strong)}
  .side p,.side ul,.side ol{margin:2px 0}.side ul,.side ol{padding-left:10px}.side strong{color:var(--strong)}
  .notes{margin-top:10px}.notes:first-child{margin-top:0}
  .side .notes-h{display:flex;align-items:center;gap:5px;margin:0 0 6px;font-size:var(--side-pt);font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
  .notes-h:before{content:"";width:5px;height:5px;border-radius:50%;background:var(--quote-line);flex:none}
  .side .note-tag{display:flex;align-items:center;gap:5px;margin:7px 0 3px;font-size:var(--side-pt);font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .note-tag:before{content:"";width:8px;height:1px;background:rgba(var(--ink),.35);flex:none}
  .note{margin:0 0 5px;padding-left:6px;border-left:2px solid var(--quote-line);font-size:var(--side-pt);line-height:1.5;color:var(--fg);text-wrap:pretty}
  .note:before{content:"↳";color:var(--muted);margin-right:3px}
  .gloss{margin-top:8px;border-top:1px solid rgba(var(--ink),.1);padding-top:6px}
  .gloss:first-child{margin-top:0;border-top:0;padding-top:0}
  .gloss-filter{all:unset;box-sizing:border-box;width:100%;margin:4px 0 6px;padding:4px 7px;border-radius:6px;
    border:1px solid rgba(var(--ink),.14);background:rgba(var(--ink),.05);font-size:11px;color:var(--fg)}
  .gloss-filter:focus{border-color:rgba(var(--ink),.4)}
  .gloss-card{margin:6px 0;padding:6px 7px;border-radius:6px;background:rgba(var(--ink),.04);border:1px solid rgba(var(--ink),.08)}
  .gloss-card .gc-term{font-weight:600;color:var(--strong);display:flex;align-items:center;justify-content:space-between;gap:4px}
  .gloss-card .gc-kind{font-size:9px;text-transform:uppercase;padding:0 4px;border-radius:4px;background:var(--acc-soft);color:var(--muted)}
  .gloss-card .gc-row{margin-top:3px;color:var(--fg);font-size:var(--side-pt)}
  .gloss-card .gc-row b{color:var(--strong)}
  .gloss dl{margin:0}.gloss dt{font-weight:600;color:var(--strong);margin-top:3px}.gloss dd{margin:0;color:var(--muted)}
  @container lenspanel (max-width:420px){.tools button span{display:none}.tools button{padding:4px}}
  .body mark.key{background:var(--mark-bg);color:inherit;padding:0 2px;border-radius:3px;box-shadow:inset 0 -2px 0 var(--mark-line)}
  .body .term[data-tip],.body .abbr[data-tip],.body .ent[data-tip]{border-bottom:1.5px dotted currentColor;cursor:help;text-decoration:none}
  .body .term[data-tip]:focus-visible,.body .abbr[data-tip]:focus-visible,.body .ent[data-tip]:focus-visible{outline:2px solid var(--focus);outline-offset:1px}
  .body .ent{font-weight:500;color:var(--strong)}
  .hl{border-radius:2px;padding:0 1px;-webkit-box-decoration-break:clone;box-decoration-break:clone}
  .hl-green{background:rgba(46,160,67,.22);box-shadow:inset 0 -2px 0 rgba(46,160,67,.55)}
  .hl-blue{background:rgba(56,132,255,.22);box-shadow:inset 0 -2px 0 rgba(56,132,255,.55)}
  .hl-red{background:rgba(229,72,77,.22);box-shadow:inset 0 -2px 0 rgba(229,72,77,.55)}
  .hl-violet{background:rgba(148,92,214,.24);box-shadow:inset 0 -2px 0 rgba(148,92,214,.55)}
  .tip{position:fixed;left:0;top:0;z-index:2147483647;max-width:min(360px,calc(100vw - 24px));max-height:280px;overflow-y:auto;padding:10px 12px;border-radius:10px;
    background:rgb(var(--glass));color:var(--fg);border:1px solid rgba(var(--ink),.2);box-shadow:0 10px 28px var(--shadow);
    font:400 12px/1.45 ${SANS};white-space:normal;pointer-events:none;user-select:text;opacity:0;transform:translateY(3px);transition:opacity .12s,transform .12s}
  .tip.on{opacity:1;transform:none;pointer-events:auto}
  .tip-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;padding-bottom:4px;border-bottom:1px solid rgba(var(--ink),.12)}
  .tip-head strong{font-size:12.5px;color:var(--strong)}
  .tip-copy{all:unset;cursor:pointer;font-size:11px;padding:1px 6px;border-radius:4px;background:var(--acc-soft);color:var(--strong)}
  .tip-block{margin:4px 0}.tip-block b{color:var(--strong);display:block;font-size:11px;text-transform:uppercase;letter-spacing:.03em}
  .rx-entities-urls-spoiler{margin-top:12px;padding:8px 10px;border-radius:8px;border:1px solid rgba(var(--ink),.12);background:rgba(var(--ink),.03)}
  .rx-entities-urls-spoiler summary{cursor:pointer;font-weight:500;color:var(--strong);font-size:12px}
  .rx-eu-controls{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
  .rx-eu-filter{all:unset;flex:1;min-width:140px;padding:4px 8px;border-radius:6px;border:1px solid rgba(var(--ink),.16);background:rgba(var(--ink),.05);font-size:12px;color:var(--fg)}
  .rx-eu-btn{all:unset;cursor:pointer;padding:4px 8px;border-radius:6px;border:1px solid rgba(var(--ink),.16);background:rgba(var(--ink),.06);font-size:11px;font-weight:500;color:var(--fg)}
  .rx-eu-btn:hover{background:var(--acc-soft);color:var(--strong)}
  .rx-eu-list{max-height:220px;overflow:auto;font-size:11.5px;margin:6px 0}
  .rx-eu-json{max-height:180px;overflow:auto;font-size:11px}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;

  const EMPTY_KEYS = [
    ['q', 'TL;DR, объяснение, примеры'], ['w', 'Внедрить в мои проекты'], ['d', 'Разбор вглубь'],
    ['b', 'По частям'], ['m', 'Карта'], ['o', 'Обзор страницы (без выделения)'],
    ['s', 'Сохранить выделение'], ['/', 'Показать или скрыть панель'], ['[ ]', 'прикрепить панель влево/вправо'], [',', 'настройки']
  ];

  const ICONS = {
    copy: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h.5"/></svg>',
    slack: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M14 2 7 9"/><path d="M14 2 9.5 14 7 9 2 6.5z"/></svg>',
    obsidian: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 13.5 5v6L8 14.5 2.5 11V5z"/><path d="M8 1.5v13M2.5 5l5.5 3 5.5-3"/></svg>',
    'pin-ask': '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.5h10v7H6l-3 2.5z"/></svg>',
    again: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.7-4"/><path d="M13.5 2v3.5H10"/></svg>',
    fold: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>',
    stop: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1"/></svg>',
    close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    pin: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5h6l-1 4.5 2 2v1H4v-1l2-2-1-4.5zM8 10v4"/></svg>',
    settings: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.5h6M12.5 4.5h1M2.5 11.5h1M7.5 11.5h6"/><circle cx="10.5" cy="4.5" r="2"/><circle cx="5.5" cy="11.5" r="2"/></svg>',
    hide: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M10 2.5v11"/><path d="M5.5 6.5 7 8l-1.5 1.5"/></svg>'
  };

  const TOOLS_HTML = [
    ['copy', 'Копировать', 'Копировать как Markdown'],
    ['slack', 'Slack', 'Отправить карточку в Slack'],
    ['obsidian', 'Obsidian', 'Сохранить карточку в Obsidian'],
    ['pin-ask', 'По карточке', 'Ответить по этой карточке'],
    ['again', 'Заново', 'Сгенерировать заново'],
    ['stop', 'Стоп', 'Остановить генерацию'],
    ['fold', 'Свернуть', 'Свернуть или развернуть'],
    ['close', '', 'Закрыть карточку']
  ].map(([act, label, title]) => `<button type="button" data-act="${act}" title="${title}" aria-label="${title}">${ICONS[act]}${label ? `<span>${label}</span>` : ''}</button>`).join('');

  const ASK_QUICK_PROMPTS = [
    ['Суть и вердикт', 'Дай суть в 3 тезисах, вердикт сигнал/шум и главное отличие от альтернатив.'],
    ['Слепые зоны и риски', 'Какие допущения не доказаны, где этот подход ломается под нагрузкой и в чём главные trade-offs?'],
    ['Альтернативы', 'Сравни описанный подход с 2–3 сильнейшими альтернативами: плюсы, минусы и критерии выбора.'],
    ['План внедрения', 'Составь пошаговый план внедрения для моих проектов: действие → проверка эффекта → стоимость/риск.'],
    ['Связь с моей базой', 'Как этот материал связан с ранее изученными страницами и что стоит закрепить в Obsidian?']
  ];

  function ensureUI() {
    if (host) return;
    host = document.createElement('lens-overlay');
    host.id = 'rox-lens';
    root = host.attachShadow({ mode: 'closed' });
    window.__lensRoot = root;
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    wrap = document.createElement('div');
    wrap.className = 'lens t-auto';
    panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'complementary');
    panel.setAttribute('aria-label', 'Rox Lens');

    const legendRows = (S.FORMATTING_LEGEND_ITEMS || []).map((item) => `<li><strong>${esc(item.label)}</strong>: ${esc(item.desc)}</li>`).join('');
    const quickChipsHtml = ASK_QUICK_PROMPTS.map(([label, q]) => `<button type="button" class="ask-chip" data-quick-q="${esc(q)}">${esc(label)}</button>`).join('');

    setHTML(panel, `
      <div class="grip" role="separator" aria-orientation="vertical" aria-label="Изменить ширину панели" title="Потяните, чтобы изменить ширину" tabindex="0"
        aria-valuemin="${WIDTH_MIN}" aria-valuemax="${WIDTH_MAX}" aria-valuenow="760"></div>
      <div class="grip-b" role="separator" aria-orientation="horizontal" aria-label="Изменить высоту панели" title="Потяните, чтобы изменить высоту"></div>
      <div class="grip-se" aria-label="Изменить ширину и высоту панели" title="Потяните, чтобы изменить размер"></div>
      <header title="Перетащите панель; двойной клик — прикрепить обратно к краю">
        <span class="drag-dots" aria-hidden="true">⋮⋮</span>
        <img class="logo" src="${esc(LOGO_URL)}" alt="" width="20" height="20" draggable="false">
        <span class="brand">Rox Lens</span>
        <span class="host" title="${esc(location.hostname)}">${esc(location.hostname)}</span>
        <span class="subpages-header-badge" title="Собранные подстраницы"></span>
        <span class="htools">
          <button type="button" class="hbtn-txt" data-act="domain" data-domain-mode="auto" title="Режим авто-анализа для этого сайта (Авто → Вручную → Выкл)">Авто</button>
          <button type="button" class="hbtn-txt" data-act="legend" title="Легенда стандарта форматирования">? Разметка</button>
          <button type="button" class="hbtn-txt" data-act="daily" title="Собрать саммари за день в Obsidian">День</button>
        </span>
        <span class="hbtns">
          <button type="button" class="hbtn" data-act="float" aria-label="Открепить / прикрепить панель" title="Плавающий режим / прикрепить к краю">${ICONS.pin}</button>
          <button type="button" class="hbtn" data-act="settings" aria-label="Настройки" title="Настройки (,)">${ICONS.settings}</button>
          <button type="button" class="hbtn" data-act="hide" aria-label="Скрыть панель" title="Скрыть панель (/)">${ICONS.hide}</button>
        </span>
      </header>
      <div class="legend-pop" role="dialog" aria-label="Стандарт форматирования Rox Lens">
        <h4><span>Стандарт форматирования Rox Lens</span><button type="button" class="hbtn-txt" data-act="legend-close">✕</button></h4>
        <ul>${legendRows}</ul>
      </div>
      <div class="list"><div class="empty">
        <p class="lead">Выделите текст на странице или задайте вопрос внизу</p>
        <dl class="keys">${EMPTY_KEYS.map(([k, t]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(t)}</dd>`).join('')}</dl>
        <dl class="legend" aria-label="Обозначения в ответах">
          <dt><span class="lg-key">важное</span></dt><dd>ключевой тезис / вывод</dd>
          <dt><span class="lg-tip">термин / АББР</span></dt><dd>пунктир на всех терминах: 3-блочный русский разбор при наведении</dd>
          <dt><span class="lg-note">↳ правая (38%)</span></dt><dd>синхронизированные заметки и инженерный глоссарий</dd>
          <dt><span class="lg-sw hl-green"></span><span class="lg-sw hl-blue"></span><span class="lg-sw hl-red"></span><span class="lg-sw hl-violet"></span></dt><dd>факты · определения · риски · следствия</dd>
        </dl>
      </div></div>
      <div class="ask">
        <div class="ask-pin"><span class="ask-pin-label"></span><button type="button" class="ask-unpin" aria-label="Снять фильтр карточки" title="Снять фильтр и отвечать по всей странице">×</button></div>
        <div class="ask-chips">${quickChipsHtml}</div>
        <textarea rows="1" placeholder="Спросить по всей странице и разделам… (Enter — отправить, Shift+Enter — новая строка)" aria-label="Задать уточняющий вопрос" autocomplete="off" spellcheck="false"></textarea>
      </div>
      <footer><span><kbd>/</kbd> скрыть</span><span><kbd>j</kbd><kbd>k</kbd> прокрутка</span><span><kbd>c</kbd> копировать</span><span><kbd>x</kbd> очистить</span></footer>`);

    panel.addEventListener('mouseenter', () => { overPanel = true; });
    panel.addEventListener('mouseleave', () => { overPanel = false; });
    list = panel.querySelector('.list');
    list.addEventListener('click', (e) => {
      const codeBtn = e.target.closest('.rx-code-copy');
      if (codeBtn) {
        e.stopPropagation();
        const code = codeBtn.parentElement?.querySelector('pre code')?.textContent || codeBtn.parentElement?.querySelector('pre')?.textContent || '';
        navigator.clipboard.writeText(code).then(() => toast('Скопировано'), () => toast('Копирование заблокировано'));
      }
    });
    empty = panel.querySelector('.empty');
    grip = panel.querySelector('.grip');
    askInput = panel.querySelector('.ask textarea');
    askPinBar = panel.querySelector('.ask-pin');
    legendPop = panel.querySelector('.legend-pop');

    panel.querySelector('.ask-unpin').addEventListener('click', () => {
      setPinnedCard(null);
    });
    panel.querySelector('.ask-chips')?.addEventListener('click', (e) => {
      const chipBtn = e.target.closest('.ask-chip');
      if (!chipBtn) return;
      const q = chipBtn.getAttribute('data-quick-q');
      if (q) askFollowUp(q);
    });

    const headerEl = panel.querySelector('header');
    headerEl.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    headerEl.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'settings') openOptions();
      else if (act === 'hide') show(false);
      else if (act === 'legend') toggleLegend();
      else if (act === 'daily') triggerDailySummary();
      else if (act === 'float') toggleFloatMode();
      else if (act === 'domain') cycleDomainRule();
    });
    legendPop.querySelector('[data-act="legend-close"]').addEventListener('click', () => toggleLegend(false));

    shield = document.createElement('div');
    shield.className = 'shield';
    pill = document.createElement('button');
    pill.className = 'pill';
    pill.title = 'Rox Lens: нажмите / или потяните в любое место экрана';

    chip = document.createElement('div');
    chip.className = 'chip';
    chip.setAttribute('role', 'toolbar');
    chip.setAttribute('aria-label', 'Действия Rox Lens');
    for (const [mode, key, label] of [['quick', 'q', 'TL;DR'], ['adopt', 'w', 'Внедрить'], ['deep', 'd', 'Вглубь'], ['breakdown', 'b', 'Части'], ['mindmap', 'm', 'Карта'], ['save', 's', 'Сохранить']]) {
      const b = document.createElement('button');
      setHTML(b, `<kbd>${key}</kbd>${label}`);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => { hideChip(); command(mode); });
      chip.appendChild(b);
    }

    tipEl = document.createElement('div');
    tipEl.className = 'tip';
    tipEl.id = 'lens-tip';
    tipEl.setAttribute('role', 'tooltip');

    wireResize();
    wirePanelDrag(headerEl);
    wirePillDrag();
    wireAsk();
    wireTips();
    wrap.append(panel, pill, chip, shield, tipEl);
    root.append(style, wrap);
    updatePill();
    document.documentElement.appendChild(host);
  }

  function toggleLegend(force) {
    if (!legendPop) return;
    const on = typeof force === 'boolean' ? force : !legendPop.classList.contains('on');
    legendPop.classList.toggle('on', on);
    panel.querySelector('[data-act="legend"]')?.classList.toggle('active', on);
  }

  async function triggerDailySummary() {
    toast('Собираю саммари за день…', 2000);
    try {
      const res = await chrome.runtime.sendMessage({ type: 'buildDailySummary' });
      if (res?.ok) {
        toast(`Саммари за ${res.date} сохранено (${res.pagesCount} стр.)`, 3200);
        if (res.summaryMd) {
          show(true);
          const card = makeCard('daily', `Саммари за ${res.date} (${res.pagesCount} стр.)`, null, null);
          card.text = res.summaryMd;
          card.parts = [res.summaryMd];
          card.titles = [''];
          const g = new Map();
          setHTML(card.body, `<div class="cols solo"><div class="col main">${md(res.summaryMd, g)}</div></div>`);
          card.body.classList.remove('cursor');
          card.el.querySelector('.bar')?.remove();
          card.status.textContent = `готово · Obsidian ✓`;
          card.done = true;
        }
      } else {
        toast(res?.error || 'Не удалось собрать саммари', 3200);
      }
    } catch { toast(RELOAD_HINT); }
  }

  // ============ HOVER TOOLTIPS (3-block Russian explanation, hoverable/copyable) ============
  let tipTimer = 0;
  let tipHideTimer = 0;
  let overTip = false;

  function hideTip() {
    tipEl?.classList.remove('on');
    if (tipOwner) { tipOwner.removeAttribute('aria-describedby'); tipOwner = null; }
  }
  const cancelTip = () => {
    clearTimeout(tipTimer); tipTimer = 0;
    clearTimeout(tipHideTimer); tipHideTimer = 0;
    hideTip();
  };
  function scheduleHideTip() {
    clearTimeout(tipTimer); tipTimer = 0;
    clearTimeout(tipHideTimer);
    tipHideTimer = setTimeout(() => { if (!overTip) hideTip(); }, 180);
  }
  function placeTip(el) {
    const r = el.getBoundingClientRect();
    const w = tipEl.offsetWidth || 300;
    const h = tipEl.offsetHeight || 120;
    const x = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - w - 8));
    let y = r.bottom + 6;
    if (y + h > innerHeight - 8) y = r.top - h - 6;
    tipEl.style.left = `${x}px`;
    tipEl.style.top = `${Math.max(8, y)}px`;
  }
  function showTip(el) {
    const rawTip = el.getAttribute('data-tip');
    if (!rawTip || !tipEl) return;
    clearTimeout(tipHideTimer);
    if (tipOwner && tipOwner !== el) tipOwner.removeAttribute('aria-describedby');
    tipOwner = el;
    el.setAttribute('aria-describedby', 'lens-tip');

    const termTitle = (el.textContent || '').trim();
    const parsed = S.parseTipBlocks ? S.parseTipBlocks(rawTip) : { plain: rawTip };
    if (parsed.what || parsed.whyNeed || parsed.whyImportant) {
      setHTML(tipEl, `
        <div class="tip-head"><strong>${esc(termTitle)}</strong><button type="button" class="tip-copy">Копировать</button></div>
        ${parsed.what ? `<div class="tip-block"><b>Что это значит</b><span>${esc(parsed.what)}</span></div>` : ''}
        ${parsed.whyNeed ? `<div class="tip-block"><b>Нахрена это нужно</b><span>${esc(parsed.whyNeed)}</span></div>` : ''}
        ${parsed.whyImportant ? `<div class="tip-block"><b>Почему важно</b><span>${esc(parsed.whyImportant)}</span></div>` : ''}
      `);
      tipEl.querySelector('.tip-copy')?.addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(`${termTitle}\n${rawTip}`).then(() => toast('Термин скопирован'), () => {});
      });
    } else {
      tipEl.textContent = parsed.plain || rawTip;
    }

    tipEl.classList.add('on');
    placeTip(el);
  }
  function wireTips() {
    tipEl.addEventListener('mouseenter', () => { overTip = true; clearTimeout(tipHideTimer); });
    tipEl.addEventListener('mouseleave', () => { overTip = false; scheduleHideTip(); });
    panel.addEventListener('mouseover', (e) => {
      const el = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
      if (!el) return;
      clearTimeout(tipHideTimer);
      if (tipOwner === el && tipEl.classList.contains('on')) return;
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => showTip(el), 160);
    });
    panel.addEventListener('mouseout', (e) => {
      const el = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
      const to = e.relatedTarget;
      if (el && !(to && to.nodeType && el.contains(to))) scheduleHideTip();
    });
    panel.addEventListener('focusin', (e) => {
      clearTimeout(tipTimer);
      const el = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
      if (el) showTip(el);
    });
    panel.addEventListener('focusout', (e) => {
      const el = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
      if (el) scheduleHideTip();
    });
    list.addEventListener('scroll', cancelTip, { passive: true });
  }

  // ============ SETTINGS & CHROME ============
  async function applySettings() {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'ui' });
      if (!r) return null;
      Object.assign(ui, r);
      paintUi();
      return r;
    } catch { return null; }
  }

  function applyPanelPos() {
    if (!panel) return;
    const p = ui.panelPos;
    if (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) {
      const w = Math.min(ui.width || 760, Math.max(300, innerWidth - 16));
      const x = Math.round(Math.min(Math.max(8, Number(p.x)), Math.max(8, innerWidth - w - 8)));
      const y = Math.round(Math.min(Math.max(8, Number(p.y)), Math.max(8, innerHeight - 140)));
      const maxH = Math.max(220, innerHeight - y - 8);
      const rawH = ui.panelHeight ? Math.max(220, Math.min(maxH, Number(ui.panelHeight))) : Math.min(maxH, innerHeight - 24);
      panel.classList.add('floating');
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.setProperty('--panel-h', `${Math.round(rawH)}px`);
    } else {
      panel.classList.remove('floating');
      panel.style.left = '';
      panel.style.top = '';
      panel.style.right = '';
      panel.style.bottom = '';
      panel.style.removeProperty('--panel-h');
    }
    const floatBtn = panel.querySelector('[data-act="float"]');
    if (floatBtn) floatBtn.classList.toggle('active', !!ui.panelPos);
  }

  function updateDomainBadge() {
    if (!panel) return;
    const btn = panel.querySelector('[data-act="domain"]');
    if (!btn) return;
    const hostKey = (location.hostname || '').toLowerCase();
    const mode = (ui.domainRules && ui.domainRules[hostKey]) || 'auto';
    btn.setAttribute('data-domain-mode', mode);
    btn.textContent = mode === 'manual' ? 'Вручную' : (mode === 'never' ? 'Выкл' : 'Авто');
    btn.title = `Режим авто-анализа для ${hostKey}: ${btn.textContent} (нажмите, чтобы переключить)`;
  }

  function toggleFloatMode() {
    if (ui.panelPos) {
      ui.panelPos = null;
      applyPanelPos();
      persistUi({ panelPos: null });
      toast('Панель прикреплена к краю');
    } else {
      const rect = panel.getBoundingClientRect();
      ui.panelPos = { x: Math.round(rect.left || Math.max(12, innerWidth - (ui.width || 760) - 12)), y: Math.round(rect.top || 12) };
      ui.panelHeight = ui.panelHeight || Math.round(Math.max(280, Math.min(innerHeight - 24, rect.height || innerHeight - 24)));
      applyPanelPos();
      persistUi({ panelPos: ui.panelPos, panelHeight: ui.panelHeight });
      toast('Плавающий режим: потяните за заголовок или нижний край');
    }
  }

  async function cycleDomainRule() {
    const hostKey = (location.hostname || '').toLowerCase();
    if (!hostKey) return;
    const cur = (ui.domainRules && ui.domainRules[hostKey]) || 'auto';
    const next = cur === 'auto' ? 'manual' : (cur === 'manual' ? 'never' : 'auto');
    ui.domainRules = { ...(ui.domainRules || {}) };
    if (next === 'auto') delete ui.domainRules[hostKey];
    else ui.domainRules[hostKey] = next;
    updateDomainBadge();
    try {
      await chrome.runtime.sendMessage({ type: 'setDomainRule', host: hostKey, mode: next });
      toast(next === 'auto' ? `Авто-сводка включена для ${hostKey}` : (next === 'manual' ? `Только вручную (o) на ${hostKey}` : `Авто-анализ отключён на ${hostKey}`), 2200);
    } catch { /* ignore */ }
  }

  function applyPillPos() {
    if (!pill) return;
    const p = ui.pillPos;
    if (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) {
      const pw = pill.offsetWidth || 150;
      const ph = pill.offsetHeight || 28;
      const x = Math.round(Math.min(Math.max(8, Number(p.x)), Math.max(8, innerWidth - pw - 8)));
      const y = Math.round(Math.min(Math.max(8, Number(p.y)), Math.max(8, innerHeight - ph - 8)));
      pill.style.left = `${x}px`;
      pill.style.top = `${y}px`;
      pill.style.right = 'auto';
      pill.style.bottom = 'auto';
    } else {
      pill.style.left = '';
      pill.style.top = '';
      pill.style.right = '';
      pill.style.bottom = '';
    }
  }

  function paintUi() {
    if (!panel) return;
    panel.style.setProperty('--a', Math.max(0.6, ui.opacity ?? 0.8));
    panel.style.setProperty('--main-pt', `${Math.min(16, Math.max(7, Number(ui.mainPt) || 8.5))}pt`);
    panel.style.setProperty('--side-pt', `${Math.min(12, Math.max(6.5, Number(ui.sidePt) || 7.5))}pt`);
    if (!dragging) setWidth(ui.width ?? 760);
    const theme = ui.theme === 'dark' || ui.theme === 'light' ? ui.theme : 'auto';
    wrap.classList.remove('t-auto', 't-dark', 't-light');
    wrap.classList.add(`t-${theme}`);
    wrap.classList.toggle('left', ui.dock === 'left');
    updateDomainBadge();
    if (!dragging) {
      applyPanelPos();
      applyPillPos();
    }
  }

  const persistUi = (patch) => { try { chrome.runtime.sendMessage({ type: 'setUi', ...patch }).catch(() => {}); } catch { /* ignore */ } };

  function setWidth(w) {
    ui.width = Math.round(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, Number(w) || 760)));
    panel.style.setProperty('--w', `${ui.width}px`);
    grip.setAttribute('aria-valuenow', String(ui.width));
  }

  function setDock(side) {
    if (ui.dock === side && !ui.panelPos) return;
    ui.dock = side;
    ui.panelPos = null;
    paintUi();
    persistUi({ dock: side, panelPos: null });
  }

  function wireResize() {
    const gripB = panel.querySelector('.grip-b');
    const gripSE = panel.querySelector('.grip-se');
    let startRight = 0;
    let resizeMode = 'w';
    let activeGrip = grip;

    const move = (e) => {
      if (resizeMode === 'w' || resizeMode === 'wh') {
        if (ui.panelPos) {
          if (ui.dock === 'left') {
            setWidth(e.clientX - ui.panelPos.x);
          } else {
            const nextW = Math.round(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, startRight - e.clientX)));
            setWidth(nextW);
            ui.panelPos = { x: Math.max(8, startRight - nextW), y: ui.panelPos.y };
            applyPanelPos();
          }
        } else {
          setWidth(ui.dock === 'left' ? e.clientX - 12 : innerWidth - 12 - e.clientX);
        }
      }
      if ((resizeMode === 'h' || resizeMode === 'wh') && ui.panelPos) {
        const nextH = Math.round(Math.max(220, Math.min(innerHeight - ui.panelPos.y - 8, e.clientY - ui.panelPos.y)));
        ui.panelHeight = nextH;
        applyPanelPos();
      }
    };
    const up = () => {
      dragging = false;
      wrap.classList.remove('resizing');
      shield.classList.remove('on');
      shield.style.cursor = '';
      activeGrip?.classList.remove('drag');
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      const patch = { width: ui.width };
      if (ui.panelPos) patch.panelPos = ui.panelPos;
      if (ui.panelHeight && (resizeMode === 'h' || resizeMode === 'wh')) patch.panelHeight = ui.panelHeight;
      persistUi(patch);
    };
    const startResize = (mode, gripEl, cursorFn) => (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      resizeMode = mode;
      activeGrip = gripEl;
      dragging = true;
      startRight = panel.getBoundingClientRect().right;
      wrap.classList.add('resizing');
      shield.classList.add('on');
      shield.style.cursor = typeof cursorFn === 'function' ? cursorFn() : cursorFn;
      gripEl.classList.add('drag');
      window.addEventListener('mousemove', move, true);
      window.addEventListener('mouseup', up, true);
    };
    grip.addEventListener('mousedown', startResize('w', grip, 'ew-resize'));
    gripB?.addEventListener('mousedown', startResize('h', gripB, 'ns-resize'));
    gripSE?.addEventListener('mousedown', startResize('wh', gripSE, () => (ui.dock === 'left' ? 'nwse-resize' : 'nesw-resize')));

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

  function wirePanelDrag(headerEl) {
    if (!headerEl) return;
    headerEl.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, a, input')) return;
      ui.panelPos = null;
      applyPanelPos();
      persistUi({ panelPos: null });
      toast('Позиция панели сброшена');
    });
    headerEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('button, a, input')) return;
      e.preventDefault();
      const rect = panel.getBoundingClientRect();
      const sx = e.clientX;
      const sy = e.clientY;
      const ox = rect.left;
      const oy = rect.top;
      let moved = false;

      const onMove = (ev) => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        if (!moved) {
          moved = true;
          dragging = true;
          wrap.classList.add('dragging-panel');
          shield.classList.add('on');
          shield.style.cursor = 'grabbing';
        }
        ui.panelPos = { x: ox + (ev.clientX - sx), y: oy + (ev.clientY - sy) };
        applyPanelPos();
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('mouseup', onUp, true);
        if (!moved) return;
        dragging = false;
        wrap.classList.remove('dragging-panel');
        shield.classList.remove('on');
        shield.style.cursor = '';
        persistUi({ panelPos: ui.panelPos });
      };

      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('mouseup', onUp, true);
    });
  }

  function wirePillDrag() {
    if (!pill) return;
    let suppressClick = false;
    pill.addEventListener('click', (e) => {
      if (suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); suppressClick = false; return; }
      show(!visible);
    });
    pill.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const rect = pill.getBoundingClientRect();
      const sx = e.clientX;
      const sy = e.clientY;
      const ox = rect.left;
      const oy = rect.top;
      let moved = false;

      const onMove = (ev) => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        if (!moved) {
          moved = true;
          pill.classList.add('dragging');
          shield.classList.add('on');
          shield.style.cursor = 'grabbing';
        }
        ui.pillPos = { x: ox + (ev.clientX - sx), y: oy + (ev.clientY - sy) };
        applyPillPos();
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('mouseup', onUp, true);
        if (!moved) return;
        pill.classList.remove('dragging');
        shield.classList.remove('on');
        shield.style.cursor = '';
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
        persistUi({ pillPos: ui.pillPos });
      };

      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('mouseup', onUp, true);
    });
  }

  window.addEventListener('resize', () => {
    applyPanelPos();
    applyPillPos();
  }, { passive: true });

  function autoGrowAsk() {
    if (!askInput) return;
    askInput.style.height = 'auto';
    askInput.style.height = `${Math.min(110, Math.max(34, askInput.scrollHeight))}px`;
  }

  function wireAsk() {
    askInput.addEventListener('input', autoGrowAsk);
    askInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); askFollowUp(askInput.value); }
      else if (e.key === 'Escape') { e.preventDefault(); askInput.value = ''; autoGrowAsk(); askInput.blur(); }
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
    pill.title = pill.classList.contains('ready')
      ? 'Готова сводка страницы — нажмите, чтобы открыть'
      : (streamProgressText || subpageLoadingText || 'Rox Lens: нажмите /, чтобы открыть');
    setHTML(pill, hasSel
      ? `${pillLogo()}q TL;DR · w внедрить · d вглубь · b части · m карта · s сохранить`
      : `${pillLogo()}${streamProgressText || subpageLoadingText || 'Rox Lens · / открыть'}`);
  }

  function setPinnedCard(card) {
    pinnedCard = card && cards.includes(card) ? card : null;
    for (const c of cards) {
      c.el.querySelector('[data-act="pin-ask"]')?.classList.toggle('active', c === pinnedCard);
    }
    refreshAskHint();
  }

  function refreshAskHint() {
    if (!askInput) return;
    if (pinnedCard && !cards.includes(pinnedCard)) pinnedCard = null;
    if (pinnedCard) {
      const label = MODES[pinnedCard.mode]?.label || pinnedCard.mode;
      askInput.title = `Отвечаю по карточке: ${label}`;
      askInput.placeholder = `Вопрос по карточке «${label}»… (Enter — отправить)`;
      if (askPinBar) {
        askPinBar.querySelector('.ask-pin-label').textContent = `Фильтр: «${label}»`;
        askPinBar.classList.add('on');
      }
    } else {
      const subCount = currentPageBundle?.subpages?.length || 0;
      askInput.title = subCount
        ? `Отвечаю по всей странице и ${subCount} подстраницам`
        : 'Отвечаю по всей странице и сводке';
      askInput.placeholder = 'Спросить по всей странице и разделам… (Enter — отправить, Shift+Enter — новая строка)';
      askPinBar?.classList.remove('on');
    }
  }

  function show(on = true, persist = true) {
    ensureUI();
    visible = on;
    panel.classList.toggle('on', on);
    panel.classList.toggle('is-open', on);
    if (on) pill.classList.remove('ready');
    updatePill();
    if (!on) { cancelTip(); toggleLegend(false); }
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
    prefetchTimer = setTimeout(() => {
      const p = pageSelection();
      if (Date.now() - lastRealInput > 1500) return;
      if (!p || p.text.length < 40 || p.text.length > 8000 || p.text === lastPrefetch) return;
      lastPrefetch = p.text;
      try {
        chrome.runtime.sendMessage({ type: 'prefetch', mode: 'quick', selection: p.text, context: surrounding(p.range), page: pageInfo() });
      } catch { /* ignore */ }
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
  const cardText = (card) => (card?.text || '').replace(/%%SKEL%%/g, '').replace(/\n{3,}/g, '\n\n').trim();

  function setFold(card, on, held) {
    card.el.classList.toggle('is-folded', on);
    card.el.classList.toggle('old', on);
    card.el.classList.toggle('held', on && held);
    const b = card.el.querySelector('[data-act=fold]');
    if (b) {
      b.setAttribute('aria-pressed', String(on));
      const sp = b.querySelector('span');
      if (sp) sp.textContent = on ? 'Развернуть' : 'Свернуть';
    }
  }

  function makeCard(mode, sourceText, highlightId, range) {
    empty.style.display = 'none';
    const el = document.createElement('div');
    el.className = 'card';
    const srcAttrs = range ? ' role="button" tabindex="0" title="Показать на странице"' : '';
    setHTML(el, `
      <div class="rx-card-header">
        <div class="meta"><b>${esc(MODES[mode].label)}</b><span class="rx-kind-badge"></span><span class="subpages-badge"></span><span class="rx-rel-badge" title="Связанные страницы из вашей базы знаний"></span><span class="status">думаю…</span></div>
        <div class="tools" role="toolbar" aria-label="Действия с карточкой">${TOOLS_HTML}</div>
        ${sourceText ? `<div class="src${mode === 'ask' ? ' q' : ''}"${srcAttrs}>${esc(sourceText)}</div>` : ''}
      </div>
      <div class="rx-card-body body cursor${mode === 'mindmap' ? ' mindmap' : ''}"></div>
      <div class="bar"><i></i></div>`);
    const card = {
      el,
      mode,
      highlightId,
      range,
      text: '',
      port: null,
      header: el.querySelector('.rx-card-header'),
      body: el.querySelector('.rx-card-body'),
      status: el.querySelector('.status'),
      bar: el.querySelector('.bar i'),
      glossary: [],
      entities: []
    };
    for (const c of cards) if (!c.el.classList.contains('is-folded')) setFold(c, true, false);
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('.tools button')) e.preventDefault();
      activeCard = card;
    });
    el.addEventListener('focusin', () => { activeCard = card; });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('.tools button');
      if (b) { e.stopPropagation(); return cardAction(card, b.dataset.act); }
      if (range && e.target.closest('.src')) reveal(card);
    });
    el.querySelector('.src[role=button]')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(card); }
    });
    list.prepend(el);
    list.scrollTop = 0;
    cards.unshift(card);
    activeCard = card;
    refreshAskHint();
    setFold(card, false, false);
    if ((mode === 'page' || mode === 'overview') && (currentPageBundle?.subpages?.length || bundleCrawlPromise)) {
      updateSubpagesBadges(currentPageBundle?.subpages?.length || 0, !!bundleCrawlPromise);
    }
    return card;
  }

  function setObsidianBadge(card, obsRes) {
    if (!card?.status || !obsRes) return;
    card.status.querySelector('.obs-badge')?.remove();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `obs-badge${obsRes.ok ? '' : ' err'}`;
    if (obsRes.ok) {
      btn.textContent = obsRes.skippedDuplicate ? 'Obsidian ✓ (актуально)' : 'Obsidian ✓';
      btn.title = obsRes.relPath ? `Файл: ${obsRes.relPath}` : 'Сохранено в Obsidian';
      if (obsRes.downloadId != null) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          try { chrome.runtime.sendMessage({ type: 'revealDownload', downloadId: obsRes.downloadId }).catch(() => {}); } catch { /* ignore */ }
        });
      }
    } else {
      btn.textContent = 'Obsidian ⚠️ повторить';
      btn.title = obsRes.error || 'Ошибка сохранения в Obsidian';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        saveCardToObsidian(card);
      });
    }
    card.status.appendChild(btn);
  }

  async function saveCardToObsidian(card) {
    const t = cardText(card);
    if (!t) return toast('Пока нечего сохранять');
    try {
      const tldr = (card.parts?.[0] || t).split('\n').find((l) => l.trim() && !/^#/.test(l.trim())) || '';
      const res = await chrome.runtime.sendMessage({
        type: 'saveObsidianCard',
        page: pageInfo(),
        tldr,
        sections: card.parts || [],
        glossary: card.glossary || [],
        entities: card.entities || currentPageBundle?.entities || [],
        urls: currentPageBundle?.urls || [],
        subpages: currentPageBundle?.subpages || [],
        rawPageMd: currentPageBundle?.mainPage?.markdown || '',
        fullAnalysisMd: t
      });
      setObsidianBadge(card, res);
      if (res?.ok) toast(`Сохранено в Obsidian (${res.relPath})`, 2400);
      else toast(`Obsidian: ${res?.error || 'ошибка'}`, 3200);
    } catch { toast(RELOAD_HINT); }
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
    } else if (act === 'obsidian') {
      saveCardToObsidian(card);
    } else if (act === 'pin-ask') {
      setPinnedCard(pinnedCard === card ? null : card);
    } else if (act === 'stop') {
      card.port?.disconnect();
      card.port = null;
      card.done = true;
      if (card.mode === 'page') { streamProgressText = ''; updatePill(); }
      card.el.classList.add('is-done');
      card.body.classList.remove('cursor');
      card.el.querySelector('.bar')?.remove();
      card.body.querySelectorAll('.skel').forEach((s) => s.remove());
      card.status.textContent = card.text ? 'остановлено' : 'отменено';
    } else if (act === 'again') {
      const r = card.req;
      if (!r) return;
      const ok = Array.isArray(card.titles) && card.titles.length;
      const failed = card.done && ok ? (card.failed || []).filter((i) => i >= 0 && i < card.titles.length) : [];
      card.port?.disconnect();
      card.port = null;
      run(r.mode, r.selection, r.context, r.highlightId, {
        range: card.range, card: r.card, pinnedCard: r.pinnedCard, pageSummary: r.pageSummary,
        chatHistory: r.chatHistory, bundle: currentPageBundle || r.bundle,
        fresh: true, auto: r.auto, reuse: card, ...(failed.length ? { subset: failed } : {})
      });
    } else if (act === 'fold') {
      setFold(card, !card.el.classList.contains('is-folded'), true);
    } else if (act === 'close') {
      closeCard(card);
    }
  }

  function closeCard(card) {
    const hadFocus = card.el.contains(root.activeElement);
    card.port?.disconnect();
    card.port = null;
    const i = cards.indexOf(card);
    if (i >= 0) cards.splice(i, 1);
    if (activeCard === card) activeCard = null;
    if (pinnedCard === card) setPinnedCard(null);
    refreshAskHint();
    cancelTip();
    card.el.remove();
    if (!cards.length) { empty.style.display = ''; if (hadFocus) askInput.focus(); return; }
    if (i === 0 && cards[0].el.classList.contains('is-folded')) setFold(cards[0], false, false);
    if (hadFocus) cards[Math.min(i, cards.length - 1)].el.querySelector('[data-act=close]')?.focus();
  }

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
    h.priority = 1;
    CSS.highlights.set('lens-flash', h);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => CSS.highlights.delete('lens-flash'), 900);
  }

  function splitNotes(src) {
    const main = [];
    const notes = [];
    let fenced = false;
    for (const line of String(src || '').replace(/\r/g, '').split('\n')) {
      if (/^\s*```/.test(line)) fenced = !fenced;
      const m = !fenced && line.match(/^\s*>>\s?(.*)$/);
      if (m) { if (m[1].trim()) notes.push(m[1].trim()); }
      else main.push(line);
    }
    return { main: main.join('\n'), notes };
  }

  function notesHtml(notes, glossary) {
    if (!notes.length) return '';
    const groups = new Map();
    for (const { text, group } of notes) {
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(text);
    }
    const body = [...groups].map(([group, items]) => `${group ? `<h6 class="note-tag" title="${esc(group)}">${esc(group)}</h6>` : ''}${
      items.map((n) => `<div class="note">${inline(n, glossary)}</div>`).join('')}`).join('');
    return `<section class="notes" aria-label="Заметки"><h5 class="notes-h">Заметки</h5>${body}</section>`;
  }

  function glossaryHtml(inlineGlossary, streamGlossary = []) {
    const blocks = [];
    if (streamGlossary.length) {
      const cardsHtml = streamGlossary.map((g) => {
        const pipe = S.formatTipPipe ? S.formatTipPipe(g) : (g.what || '');
        const kindLabel = g.kind === 'abbr' ? 'АББР' : 'ТЕРМИН';
        return `<div class="gloss-card" data-gloss-term="${esc(String(g.term || '').toLowerCase())}">
          <div class="gc-term"><span class="term" tabindex="0" data-tip="${esc(pipe)}">${esc(g.term)}</span><span class="gc-kind">${kindLabel}</span></div>
          ${g.what ? `<div class="gc-row"><b>Что это:</b> ${esc(g.what)}</div>` : ''}
          ${g.whyNeed ? `<div class="gc-row"><b>Нахрена:</b> ${esc(g.whyNeed)}</div>` : ''}
          ${g.whyImportant ? `<div class="gc-row"><b>Почему важно:</b> ${esc(g.whyImportant)}</div>` : ''}
        </div>`;
      }).join('');
      const filterInput = streamGlossary.length >= 2
        ? '<input type="search" class="gloss-filter" placeholder="Фильтр терминов…" aria-label="Фильтр терминов глоссария">'
        : '';
      blocks.push(`<div class="gloss"><h5>Термины и инженерный разбор</h5>${filterInput}${cardsHtml}</div>`);
    }
    if (inlineGlossary && inlineGlossary.size) {
      const existing = new Set(streamGlossary.map((g) => g.term.toLowerCase()));
      const extra = [...inlineGlossary.values()].filter((g) => !existing.has(g.name.toLowerCase()));
      if (extra.length) {
        blocks.push(`<div class="gloss"><h5>Глоссарий</h5><dl>${extra.map(({ name, def }) => `<dt>${name}</dt><dd>${def}</dd>`).join('')}</dl></div>`);
      }
    }
    return blocks.join('');
  }

  // Client-side Auto-Linker: wraps all occurrences of glossary terms & abbreviations across text nodes
  function applyAutoLinker(container, streamGlossary = [], inlineGlossary = null) {
    const terms = new Map();
    for (const g of streamGlossary) {
      const pipe = S.formatTipPipe ? S.formatTipPipe(g) : (g.what || '');
      if (g.term && pipe) terms.set(g.term, { term: g.term, kind: g.kind, tip: pipe });
    }
    if (inlineGlossary) {
      for (const g of inlineGlossary.values()) {
        if (g.name && g.def && !terms.has(g.name)) terms.set(g.name, { term: g.name, kind: g.kind, tip: g.def });
      }
    }
    if (!terms.size || !container) return;

    const sorted = [...terms.values()]
      .filter((t) => t.term.length >= 2)
      .sort((a, b) => b.term.length - a.term.length);

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement;
        if (!p || !n.nodeValue?.trim()) return NodeFilter.FILTER_REJECT;
        if (p.closest('code,pre,a,kbd,button,summary,.term,.abbr,.ent,.rx-entities-urls-spoiler,.rx-sec-nav')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    const textNodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) textNodes.push(n);

    for (const tn of textNodes) {
      const val = tn.nodeValue;
      // Find earliest non-overlapping matches (including inside mark.key; hyphen boundary protects slugs)
      const matches = [];
      for (const item of sorted) {
        const isShortUpper = item.term.length <= 5 && /^[A-ZА-ЯЁ0-9_-]+$/.test(item.term);
        const flags = isShortUpper ? 'g' : 'gi';
        const pat = S.escapeRegex ? S.escapeRegex(item.term) : item.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?<![\\p{L}\\p{N}_-])${pat}(?![\\p{L}\\p{N}_-])`, flags + 'u');
        let m;
        while ((m = re.exec(val))) {
          const start = m.index;
          const end = start + m[0].length;
          if (!matches.some((x) => !(end <= x.start || start >= x.end))) {
            matches.push({ start, end, text: m[0], item });
          }
        }
      }
      if (!matches.length) continue;
      matches.sort((a, b) => a.start - b.start);
      const frag = document.createDocumentFragment();
      let pos = 0;
      for (const m of matches) {
        if (m.start > pos) frag.appendChild(document.createTextNode(val.slice(pos, m.start)));
        const tag = m.item.kind === 'abbr' ? 'abbr' : 'span';
        const el = document.createElement(tag);
        el.className = `${m.item.kind === 'abbr' ? 'abbr' : 'term'} rx-autolink`;
        el.tabIndex = 0;
        el.setAttribute('data-tip', m.item.tip);
        el.textContent = m.text;
        frag.appendChild(el);
        pos = m.end;
      }
      if (pos < val.length) frag.appendChild(document.createTextNode(val.slice(pos)));
      tn.parentNode.replaceChild(frag, tn);
    }
  }

  function wireGlossaryFilter(sideEl) {
    const flt = sideEl?.querySelector('.gloss-filter');
    if (!flt) return;
    flt.addEventListener('keydown', (ev) => ev.stopPropagation());
    flt.addEventListener('input', () => {
      const q = flt.value.trim().toLowerCase();
      for (const cNode of sideEl.querySelectorAll('.gloss-card')) {
        const hay = `${cNode.dataset.glossTerm || ''} ${cNode.textContent || ''}`.toLowerCase();
        cNode.style.display = !q || hay.includes(q) ? '' : 'none';
      }
    });
  }

  function enhanceSectionActions(secEl, card) {
    if (!secEl) return;
    // Zettelkasten 1-click Obsidian save buttons
    for (const li of secEl.querySelectorAll('li')) {
      const text = (li.textContent || '').trim();
      const zMatch = text.match(/^(?:Заметка:\s*)?[«"]([^»"]+)[»"]\s*[—–-]\s*([\s\S]+)/i) || text.match(/^Заметка:\s*([^—–\n]+)[—–-]\s*([\s\S]+)/i);
      if (zMatch && !li.querySelector('.rx-zettel-btn')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rx-inline-btn rx-zettel-btn';
        btn.textContent = '→ В отдельную заметку Obsidian';
        btn.addEventListener('click', async () => {
          try {
            const res = await chrome.runtime.sendMessage({
              type: 'saveAtomicNote',
              idea: { title: zMatch[1].trim(), body: zMatch[2].trim() },
              page: pageInfo()
            });
            if (res?.ok) toast(`Заметка создана: ${res.relPath}`, 2400);
            else toast(res?.error || 'Ошибка сохранения заметки');
          } catch { toast(RELOAD_HINT); }
        });
        li.appendChild(btn);
      }
    }
  }

  function buildSpoilerHtml(card) {
    const urls = currentPageBundle?.urls || [];
    const entities = (card.entities && card.entities.length) ? card.entities : (currentPageBundle?.entities || []);
    const subpages = currentPageBundle?.subpages || [];
    const payload = {
      pageUrl: location.href,
      extractedAt: new Date().toISOString(),
      subpages: subpages.map((sp) => ({ url: sp.url, title: sp.title || sp.url })),
      entities,
      urls
    };

    const grouped = new Map();
    for (const e of entities) {
      const cat = e.category || 'Прочее';
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(e);
    }

    const entHtml = [...grouped].map(([cat, items]) => `
      <div><strong>${esc(cat)} (${items.length})</strong>
      <ul>${items.map((e) => `<li data-eu-item="${esc((e.name + ' ' + (e.context || '')).toLowerCase())}"><strong>${esc(e.name)}</strong>${e.context ? ` — ${esc(e.context)}` : ''}</li>`).join('')}</ul></div>
    `).join('') || '<p>Сущности будут дополнены по завершении Потока 5…</p>';

    const urlHtml = urls.map((u) => `<li data-eu-item="${esc((u.url + ' ' + u.text + ' ' + u.category).toLowerCase())}"><span>[${esc(u.category)}]</span> <a href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">${esc(u.text || u.url)}</a></li>`).join('');

    return `
      <summary>Сущности (${entities.length}) и все URL страницы (${urls.length}) — развернуть / JSON</summary>
      <div class="rx-eu-controls">
        <input type="search" class="rx-eu-filter" placeholder="Фильтр сущностей и URL…">
        <button type="button" class="rx-eu-btn" data-eu="copy-urls">Копировать все URL (список)</button>
        <button type="button" class="rx-eu-btn" data-eu="copy-json">Копировать JSON (Entities + URLs)</button>
      </div>
      <div class="rx-eu-list">
        <div><strong>Сущности (Entities)</strong>${entHtml}</div>
        <div><strong>Все URL (${urls.length})</strong><ul>${urlHtml || '<li>Ссылок не найдено</li>'}</ul></div>
      </div>
      <pre class="rx-eu-json"><code>${esc(JSON.stringify(payload, null, 2))}</code></pre>
    `;
  }

  function wireSpoiler(spoilerEl, card) {
    if (!spoilerEl) return;
    const filterInput = spoilerEl.querySelector('.rx-eu-filter');
    filterInput?.addEventListener('input', () => {
      const q = filterInput.value.trim().toLowerCase();
      for (const li of spoilerEl.querySelectorAll('[data-eu-item]')) {
        li.style.display = !q || li.dataset.euItem.includes(q) ? '' : 'none';
      }
    });
    filterInput?.addEventListener('keydown', (e) => e.stopPropagation());
    spoilerEl.querySelector('[data-eu="copy-urls"]')?.addEventListener('click', () => {
      const text = (currentPageBundle?.urls || []).map((u) => u.url).join('\n');
      navigator.clipboard.writeText(text).then(() => toast('URL скопированы'), () => {});
    });
    spoilerEl.querySelector('[data-eu="copy-json"]')?.addEventListener('click', () => {
      const text = spoilerEl.querySelector('.rx-eu-json code')?.textContent || '{}';
      navigator.clipboard.writeText(text).then(() => toast('JSON скопирован'), () => {});
    });
  }

  function refreshCardSpoiler(card) {
    const existing = card.body.querySelector('.rx-entities-urls-spoiler');
    const wasOpen = existing?.open;
    const spoiler = existing || document.createElement('details');
    spoiler.className = 'rx-entities-urls-spoiler';
    if (wasOpen) spoiler.open = true;
    setHTML(spoiler, buildSpoilerHtml(card));
    wireSpoiler(spoiler, card);
    if (!existing) card.body.appendChild(spoiler);
  }

  function run(mode, selection, context, highlightId, opts = {}) {
    const reuse = opts.reuse || null;
    if (reuse) show(true);
    else if (opts.auto) { ensureUI(); if (visible) show(true); }
    else show(true);

    const prevSec = reuse ? { titles: reuse.titles, parts: reuse.parts, finished: reuse.finished } : null;
    const subsetIdx = Array.isArray(opts.subset) && opts.subset.length
      ? [...new Set(opts.subset.filter((i) => Number.isInteger(i) && i >= 0))]
      : null;

    let card;
    if (reuse) {
      card = reuse;
      card.el.classList.remove('is-done');
      card.el.querySelectorAll('.err').forEach((n) => n.remove());
      card.status.textContent = 'думаю…';
      card.body.classList.add('cursor');
      let bar = card.el.querySelector('.bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'bar';
        setHTML(bar, '<i></i>');
        card.el.appendChild(bar);
      }
      card.bar = bar.querySelector('i');
      setFold(card, false, false);
      card.done = false;
      card.failed = null;
      card.req = { mode, selection, context, highlightId, card: opts.card, pinnedCard: opts.pinnedCard, pageSummary: opts.pageSummary, chatHistory: opts.chatHistory, bundle: opts.bundle, auto: !!opts.auto };
      activeCard = card;
      refreshAskHint();
    } else {
      card = makeCard(mode, (mode === 'overview' || mode === 'page') && !highlightId ? document.title : selection, highlightId, opts.range || null);
      card.req = { mode, selection, context, highlightId, card: opts.card, pinnedCard: opts.pinnedCard, pageSummary: opts.pageSummary, chatHistory: opts.chatHistory, bundle: opts.bundle, auto: !!opts.auto };
    }

    let frame = 0;
    let lastPaintAt = 0;
    let paintTimer = 0;
    let titles = [];
    let parts = [];
    let finished = [];
    let thinking = [];
    let complete = false;
    let scaffoldReady = false;
    const lastSecSrc = [];

    const updateStreamStatus = () => {
      if (complete) return;
      if (titles.length <= 1) {
        if (parts[0]) card.status.textContent = 'пишу…';
        else if (thinking[0]) card.status.textContent = '🧠 думаю…';
        else card.status.textContent = 'думаю…';
        return;
      }
      const doneN = finished.filter(Boolean).length;
      const writeN = parts.filter((p, i) => p && !finished[i]).length;
      const thinkN = thinking.filter((t, i) => t && !parts[i] && !finished[i]).length;
      const segs = [];
      if (doneN) segs.push(`${doneN} ✓`);
      if (writeN) segs.push(`${writeN} ✍️`);
      if (thinkN) segs.push(`${thinkN} 🧠`);
      card.status.textContent = segs.length
        ? `${titles.length} пот.: ${segs.join(' · ')}`
        : `${titles.length} пот. старт…`;
      if (mode === 'page' && !visible) {
        streamProgressText = `Сводка ${doneN}/${titles.length} ✓…`;
        updatePill();
      }
    };

    const compose = () => titles.map((t, i) => {
      const head = t ? `## ${t}\n` : '';
      return parts[i] ? head + parts[i] : (finished[i] ? '' : head + '%%SKEL%%');
    }).filter(Boolean).join('\n\n');

    const selectingInCard = () => {
      const s = root.getSelection?.();
      return !!(s && !s.isCollapsed && s.rangeCount && card.el.contains(s.getRangeAt(0).commonAncestorContainer));
    };

    const PAGE_NAV_LABELS = ['Главное', 'Q&A', 'Внедрить', 'Инсайты'];
    const ensureScaffold = () => {
      if (scaffoldReady) return;
      if (mode === 'page' && titles.length) {
        const navPills = [0, 1, 2, 3].map((i) => `<button type="button" class="rx-sec-pill" data-nav-sec="${i}">${PAGE_NAV_LABELS[i] || `Раздел ${i + 1}`}</button>`).join('');
        const leftSecs = [0, 1, 2, 3].map((i) => `<section class="rx-sec" data-sec="${i}"></section>`).join('');
        setHTML(card.body, `<nav class="rx-sec-nav" aria-label="Разделы">${navPills}</nav><div class="cols"><div class="col main">${leftSecs}</div><aside class="col side" aria-label="Термины и заметки"></aside></div>`);
        card.body.querySelector('.rx-sec-nav')?.addEventListener('click', (ev) => {
          const b = ev.target.closest('[data-nav-sec]');
          if (!b) return;
          card.body.querySelector(`.rx-sec[data-sec="${b.dataset.navSec}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        refreshCardSpoiler(card);
      } else {
        const secs = titles.length
          ? titles.map((_, i) => `<section class="rx-sec" data-sec="${i}"></section>`).join('')
          : '<section class="rx-sec" data-sec="0"></section>';
        setHTML(card.body, `<div class="cols${mode === 'mindmap' ? ' solo' : ''}"><div class="col main">${secs}</div>${mode === 'mindmap' ? '' : '<aside class="col side" aria-label="Пояснения и заметки"></aside>'}</div>`);
      }
      scaffoldReady = true;
    };

    const paintNow = () => {
      frame = 0;
      paintTimer = 0;
      lastPaintAt = performance.now();
      if (selectingInCard()) { paintTimer = setTimeout(schedulePaint, 250); return; }
      hideTip();
      ensureScaffold();

      const SKEL = '<span class="skel"></span><span class="skel" style="--sw:70%"></span>';
      const glossary = new Map();
      const notes = [];
      const seenNotes = new Set();

      const take = (src, group) => {
        const s = splitNotes(src);
        for (const n of s.notes) {
          const key = n.replace(/\s+/g, ' ').trim();
          if (key && !seenNotes.has(key)) { seenNotes.add(key); notes.push({ text: n, group: group || '' }); }
        }
        return s.main;
      };

      const renderSec = (i, rawSrc, title) => {
        const secEl = card.body.querySelector(`.rx-sec[data-sec="${i}"]`);
        if (!secEl) return;
        const isFailed = Array.isArray(card.failed) && card.failed.includes(i);
        const badgeIcon = isFailed ? '⚠️' : (finished[i] ? '✓' : (rawSrc ? '✍️' : (thinking[i] ? '🧠' : '⏳')));
        const head = title
          ? `<div class="rx-sec-head"><h4>${esc(title)}</h4><span class="rx-sec-badge" title="Статус потока">${badgeIcon}</span>${isFailed ? `<button type="button" class="rx-sec-retry" data-sec-retry="${i}" title="Повторить этот раздел">↻ Повторить</button>` : ''}</div>`
          : '';
        const cleaned = rawSrc ? take(rawSrc, title) : '';
        const stateKey = `${finished[i]}::${!!thinking[i]}::${isFailed}::${cleaned}`;
        if (lastSecSrc[i] !== stateKey) {
          lastSecSrc[i] = stateKey;
          if (!rawSrc) {
            setHTML(secEl, finished[i] ? head : head + SKEL);
          } else {
            setHTML(secEl, head + md(cleaned, glossary));
            if (mode === 'page' && (i === 2 || i === 3)) enhanceSectionActions(secEl, card);
          }
          const retryBtn = secEl.querySelector('[data-sec-retry]');
          retryBtn?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const r = card.req;
            if (!r) return;
            card.port?.disconnect();
            card.port = null;
            run(r.mode, r.selection, r.context, r.highlightId, {
              range: card.range, card: r.card, pinnedCard: r.pinnedCard, pageSummary: r.pageSummary,
              chatHistory: r.chatHistory, bundle: currentPageBundle || r.bundle,
              fresh: true, auto: r.auto, reuse: card, subset: [i]
            });
          });
        } else if (rawSrc) {
          // Still collect glossary & notes even if section unchanged
          md(cleaned, glossary);
        }
      };

      let streamGlossary = card.glossary || [];
      if (mode === 'page' && titles.length) {
        for (const i of [0, 1, 2, 3]) {
          if (titles[i] !== undefined) renderSec(i, parts[i], titles[i]);
        }
        const parsed4 = S.parseGlossaryAndEntities ? S.parseGlossaryAndEntities(parts[4] || '') : { glossary: [], entities: [] };
        if (parsed4.glossary?.length) {
          streamGlossary = parsed4.glossary;
          card.glossary = streamGlossary;
        }
        if (parsed4.entities?.length) {
          card.entities = S.mergeEntities ? S.mergeEntities(currentPageBundle?.entities || [], parsed4.entities) : parsed4.entities;
        }
      } else if (titles.length) {
        for (let i = 0; i < titles.length; i++) renderSec(i, parts[i], titles[i]);
      } else {
        renderSec(0, card.text, '');
      }

      const sideEl = card.body.querySelector('.col.side');
      const colsEl = card.body.querySelector('.cols');
      const sideContent = notesHtml(notes, glossary) + glossaryHtml(glossary, streamGlossary);

      if (mode === 'page') {
        if (sideEl) {
          const placeholder = !sideContent && !complete
            ? '<div class="gloss"><h5>Термины и инженерный разбор</h5><span class="skel"></span><span class="skel" style="--sw:75%"></span></div>'
            : '';
          const prevFilter = sideEl.querySelector('.gloss-filter')?.value || '';
          const sideFocused = sideEl.contains(root.activeElement);
          if (!sideFocused || !prevFilter) {
            setHTML(sideEl, sideContent || placeholder);
            const flt = sideEl.querySelector('.gloss-filter');
            if (flt && prevFilter) flt.value = prevFilter;
            wireGlossaryFilter(sideEl);
          }
        }
        if (complete && !sideContent && colsEl) {
          colsEl.classList.add('solo');
          sideEl?.remove();
        }
        if (streamGlossary.length || glossary.size) {
          const mainCol = card.body.querySelector('.col.main');
          applyAutoLinker(mainCol, streamGlossary, glossary);
        }
      } else {
        const solo = !sideContent && (complete || mode === 'mindmap');
        if (colsEl) colsEl.classList.toggle('solo', solo);
        if (solo) sideEl?.remove();
        else if (sideEl) setHTML(sideEl, sideContent);
      }

      if (titles.length && card.bar) {
        card.bar.style.width = `${Math.max(6, (100 * finished.filter(Boolean).length) / titles.length)}%`;
      }
    };

    const schedulePaint = () => {
      if (frame || paintTimer) return;
      const elapsed = performance.now() - lastPaintAt;
      if (elapsed >= 65) {
        frame = requestAnimationFrame(paintNow);
      } else {
        paintTimer = setTimeout(() => { frame = requestAnimationFrame(paintNow); }, Math.max(16, 65 - elapsed));
      }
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
        const kindMap = { repo: 'Repo', docs: 'Docs', paper: 'Paper', discussion: 'Thread', article: 'Article' };
        const kb = card.el.querySelector('.rx-kind-badge');
        if (kb && m.pageKind && mode === 'page') {
          kb.textContent = kindMap[m.pageKind] || m.pageKind;
          kb.style.display = 'inline-flex';
        }
        const rb = card.el.querySelector('.rx-rel-badge');
        if (rb && m.relatedCount > 0) {
          rb.textContent = `🔗 ${m.relatedCount} связ.`;
          rb.style.display = 'inline-flex';
        }
        const sub = subsetIdx?.length ? subsetIdx.filter((i) => i < titles.length) : null;
        parts = titles.map((_, i) => (sub && !sub.includes(i) ? (prevSec?.parts?.[i] || '') : ''));
        finished = titles.map((_, i) => !!(sub && !sub.includes(i)));
        thinking = titles.map(() => false);
        card.titles = titles; card.parts = parts; card.finished = finished;
        updateStreamStatus();
        paintNow();
      } else if (m.type === 'thinking') {
        thinking[m.section] = true;
        updateStreamStatus();
        schedulePaint();
      } else if (m.type === 'delta' || m.type === 'section') {
        parts[m.section] = m.text;
        thinking[m.section] = false;
        if (m.type === 'section') finished[m.section] = true;
        if (mode === 'page' && m.section === 4 && m.type === 'section') lastSecSrc.length = 0;
        card.text = compose();
        updateStreamStatus();
        schedulePaint();
      } else if (m.type === 'done') {
        card.el.querySelectorAll('.err').forEach((n) => n.remove());
        if (m.sections && m.titles) {
          titles = m.titles;
          if (subsetIdx?.length) {
            const prevParts = prevSec?.parts || [];
            parts = titles.map((_, i) => (subsetIdx.includes(i) ? (m.sections[i] || prevParts[i] || '') : (prevParts[i] || '')));
            finished = titles.map((_, i) => (subsetIdx.includes(i) ? !m.errors?.[i] : !!prevSec?.finished?.[i]));
            card.text = compose();
          } else {
            parts = m.sections;
            finished = titles.map(() => true);
            card.text = m.text;
          }
        } else titles = [];

        if (m.glossary?.length) card.glossary = m.glossary;
        if (m.entities?.length) card.entities = m.entities;
        complete = true;
        if (frame) cancelAnimationFrame(frame);
        if (paintTimer) clearTimeout(paintTimer);
        lastSecSrc.length = 0; // force clean final render + autolink
        paintNow();
        if (mode === 'page') refreshCardSpoiler(card);

        if (mode === 'page') latestPageSummaryText = card.text;
        if (mode === 'ask') {
          tabChatHistory.push({ role: 'user', text: selection });
          tabChatHistory.push({ role: 'assistant', text: card.text });
          if (ui.obsidianEnabled !== false && tabChatHistory.length >= 2) {
            try {
              chrome.runtime.sendMessage({
                type: 'appendChatToObsidian',
                url: location.href,
                title: document.title,
                qaPairs: [{ question: selection, answer: card.text }]
              }).catch(() => {});
            } catch { /* ignore */ }
          }
        }

        const failed = (m.errors || []).map((e, i) => (e ? i : -1)).filter((i) => i >= 0);
        card.failed = failed;
        for (const i of failed) if (finished[i] !== undefined) finished[i] = false;
        card.titles = titles; card.parts = parts; card.finished = finished;
        if (failed.length) {
          lastSecSrc.length = 0;
          paintNow();
          const names = failed.map((i) => titles[i] || `раздел ${i + 1}`).join(', ');
          const errP = document.createElement('p');
          errP.className = 'err';
          errP.textContent = `Не удалось: ${names}. Нажмите «Заново» или ↻ рядом с разделом.`;
          card.body.appendChild(errP);
        }
        card.body.classList.remove('cursor');
        card.el.querySelector('.bar')?.remove();
        card.status.textContent = m.cached ? 'из кэша' : `${((performance.now() - t0) / 1000).toFixed(1)}s`;
        if (m.metrics) {
          const tipParts = [];
          if (m.metrics.ttftMs != null) tipParts.push(`TTFT: ${m.metrics.ttftMs}ms`);
          if (m.metrics.totalMs != null) tipParts.push(`Всего: ${(m.metrics.totalMs / 1000).toFixed(2)}s`);
          if (m.metrics.peakActive) tipParts.push(`Пик потоков: ${m.metrics.peakActive}`);
          if (m.pageKind) tipParts.push(`Линза: ${m.pageKind}`);
          if (m.relatedCount) tipParts.push(`Связей из БД: ${m.relatedCount}`);
          card.status.title = tipParts.join(' · ');
        }
        card.done = true;
        card.el.classList.add('is-done');
        if (mode === 'page') streamProgressText = '';
        if (mode === 'page' && ui.obsidianEnabled !== false && !subsetIdx?.length) {
          setTimeout(() => { if (card.port === port) { port.disconnect(); card.port = null; } }, 4000);
        } else {
          port.disconnect();
        }
        if (!opts.auto) slackFeedback('card');
        else if (!visible) { pill.classList.add('ready'); updatePill(); }
      } else if (m.type === 'obsidianSaved') {
        setObsidianBadge(card, m);
        if (card.port === port) { port.disconnect(); card.port = null; }
      } else if (m.type === 'error') {
        if (mode === 'page') { streamProgressText = ''; updatePill(); }
        card.body.classList.remove('cursor');
        card.el.classList.add('is-done');
        card.status.textContent = 'ошибка';
        setHTML(card.body, `<p class="err">${esc(m.message)}</p>`);
        if (opts.auto && !visible) { pill.classList.add('ready'); pill.title = 'Не удалось подготовить сводку'; }
        port.disconnect();
      }
    });
    port.onDisconnect.addListener(() => { if (card.port === port) card.port = null; });
    port.postMessage({
      type: 'run',
      mode,
      selection,
      context,
      card: opts.card,
      pinnedCard: !!opts.pinnedCard,
      pageSummary: opts.pageSummary,
      chatHistory: opts.chatHistory,
      bundle: opts.bundle || currentPageBundle,
      page: pageInfo(),
      highlightId,
      fresh: !!opts.fresh,
      ...(subsetIdx?.length ? { subset: subsetIdx } : {}),
      noSlack: !!opts.auto
    });
  }

  function askFollowUp(raw) {
    const q = raw.trim();
    if (!q) return;
    askInput.value = '';
    autoGrowAsk();
    const bundle = currentPageBundle || { mainPage: { url: location.href, title: document.title, markdown: pageText() }, subpages: [], urls: [], entities: [] };
    run('ask', q.slice(0, 4000), bundle.mainPage.markdown, pinnedCard?.highlightId || null, {
      card: pinnedCard ? cardText(pinnedCard) : '',
      pinnedCard: !!pinnedCard,
      pageSummary: latestPageSummaryText,
      chatHistory: [...tabChatHistory],
      bundle
    });
  }

  // ============ SELECTION & HIGHLIGHTS ============
  let lastPointer = null;
  window.addEventListener('mousedown', (e) => { if (e.isTrusted) lastPointer = null; }, true);
  window.addEventListener('mousemove', (e) => { if (e.buttons) lastPointer = { x: e.clientX, y: e.clientY, t: Date.now() }; }, { passive: true, capture: true });
  window.addEventListener('keydown', (e) => { if (e.shiftKey) lastPointer = null; }, true);

  function clampToPanelEdge(sel, range) {
    if (!host || !visible || !lastPointer || Date.now() - (lastPointer.t || 0) > 1500) return range;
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
    const t = (block.textContent || '').replace(/\s+\n/g, '\n').trim();
    return t.length > 16000 ? t.slice(0, 16000) : t;
  }

  function pageText() {
    if (EXT.extractFullPageMarkdown) return EXT.extractFullPageMarkdown(document, location.href);
    const el = document.querySelector('article') || document.querySelector('main,[role=main]') || document.body;
    return (el?.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  async function saveHighlight(range, text, mode, raw = text) {
    const id = uid();
    pageHL?.add(range);
    restored.add(id);
    try {
      await chrome.runtime.sendMessage({ type: 'highlight', key: pageKey(), id, text, raw, mode, page: pageInfo() });
    } catch { toast(RELOAD_HINT); }
    return id;
  }

  function findRange(text) {
    if (!document.body || !text) return null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && !n.parentElement.closest('script,style,noscript,textarea,lens-overlay') ? 1 : 2)
    });
    const nodes = [];
    let full = '';
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push([n, full.length]); full += n.data; }
    const starts = [];
    for (let i = full.indexOf(text); i >= 0; i = full.indexOf(text, i + 1)) starts.push(i);
    if (!starts.length) return null;
    const at = (pos) => { for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i][1] <= pos) return [nodes[i][0], pos - nodes[i][1]]; return null; };
    const toRange = (start) => {
      const end = start + text.length;
      const a = at(start);
      const b = at(end);
      if (!a || !b) return null;
      const r = document.createRange();
      r.setStart(a[0], Math.min(a[1], a[0].data.length));
      r.setEnd(b[0], Math.min(b[1], b[0].data.length));
      return r;
    };
    if (starts.length === 1) return toRange(starts[0]);
    const words = [...new Set(String(text).toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length > 4))];
    let best = starts[0];
    let bestScore = -1;
    for (const s of starts) {
      const ctx = (full.slice(Math.max(0, s - 200), s) + ' ' + full.slice(s + text.length, s + text.length + 200)).toLowerCase();
      let score = 0;
      for (const w of words) if (ctx.includes(w)) score++;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return toRange(best);
  }

  let restoreObserver = null;
  let restoreDebounce = 0;
  function armRestoreWatch() {
    if (restoreObserver || !document.body) return;
    restoreObserver = new MutationObserver(() => {
      clearTimeout(restoreDebounce);
      restoreDebounce = setTimeout(() => restore(), 800);
    });
    restoreObserver.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => { restoreObserver?.disconnect(); restoreObserver = null; }, 30000);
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
    if (items.some((h) => !restored.has(h.id))) armRestoreWatch();
    else if (restoreObserver) { restoreObserver.disconnect(); restoreObserver = null; }
  }
  restore();
  setTimeout(restore, 1500);
  setTimeout(restore, 5000);

  // ============ SPA STABILIZATION & AUTO SUMMARY ============
  function waitForDomStable(debounceMs = 450, maxWaitMs = 1800) {
    return new Promise((resolve) => {
      if (!document.body) return resolve();
      let debTimer = 0;
      let obs = null;
      const finish = () => {
        clearTimeout(debTimer);
        clearTimeout(maxTimer);
        obs?.disconnect();
        resolve();
      };
      const maxTimer = setTimeout(finish, maxWaitMs);
      debTimer = setTimeout(finish, debounceMs);
      obs = new MutationObserver((muts) => {
        if (muts.every((m) => host && host.contains(m.target))) return;
        clearTimeout(debTimer);
        debTimer = setTimeout(finish, debounceMs);
      });
      obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
  }

  const SKIP_HOSTS = /(^|\.)(mail\.google|docs\.google|calendar\.google|meet\.google|drive\.google|app\.slack|web\.whatsapp|web\.telegram|figma)\.com$/;
  const SEARCH_HOSTS = /(^|\.)(google|bing|duckduckgo|yandex|search\.yahoo|ya)\./i;
  let autoDoneFor = '';
  let visHooked = false;

  async function shaShort(t) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(t || '')));
    return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function matchesExtraSkip(hostname, rawList) {
    if (!rawList) return false;
    const h = String(hostname || '').toLowerCase();
    const parts = String(rawList).split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (const pat of parts) {
      const clean = pat.replace(/^\*\./, '');
      if (!clean) continue;
      if (h === clean || h.endsWith(`.${clean}`)) return true;
    }
    return false;
  }

  function eligibleForSummary() {
    const hostKey = (location.hostname || '').toLowerCase();
    const rule = ui.domainRules?.[hostKey];
    if (rule === 'never' || rule === 'manual') return false;
    if (SKIP_HOSTS.test(hostKey) || matchesExtraSkip(hostKey, ui.skipHostsExtra)) return false;
    if (/[?&](q|query|search|text)=/.test(location.search) && SEARCH_HOSTS.test(hostKey)) return false;
    if (document.querySelector('input[type=password]')) return false;
    const len = currentPageBundle?.mainPage?.markdown?.length || pageText().length;
    return len >= 1500;
  }

  function hydrateFromSavedSummary(saved, bundle) {
    ensureUI();
    if (visible) show(true, false);
    const titles = (S.MODES?.page?.sections || []).map(([t]) => t);
    const parts = titles.map((_, i) => saved.sections?.[i] || '');
    const card = makeCard('page', document.title || location.href, null, null);
    card.titles = titles;
    card.parts = parts;
    card.finished = titles.map((_, i) => !!parts[i]);
    card.glossary = Array.isArray(saved.glossary) ? saved.glossary : [];
    card.entities = Array.isArray(saved.entities) && saved.entities.length ? saved.entities : (bundle.entities || []);
    card.text = titles.map((t, i) => (parts[i] ? `## ${t}\n${parts[i]}` : '')).filter(Boolean).join('\n\n');
    card.req = { mode: 'page', selection: bundle.mainPage.markdown, context: '', highlightId: null, bundle, auto: true };

    const glossary = new Map();
    const notes = [];
    const seenNotes = new Set();
    const take = (src, group) => {
      const sp = splitNotes(src);
      for (const n of sp.notes) {
        const key = n.replace(/\s+/g, ' ').trim();
        if (key && !seenNotes.has(key)) { seenNotes.add(key); notes.push({ text: n, group: group || '' }); }
      }
      return sp.main;
    };
    const navPills = [0, 1, 2, 3].map((i) => `<button type="button" class="rx-sec-pill" data-nav-sec="${i}">${['Главное', 'Q&A', 'Внедрить', 'Инсайты'][i]}</button>`).join('');
    const leftHtml = [0, 1, 2, 3].map((i) => {
      const cleaned = parts[i] ? take(parts[i], titles[i]) : '';
      return `<section class="rx-sec" data-sec="${i}"><div class="rx-sec-head"><h4>${esc(titles[i])}</h4><span class="rx-sec-badge">✓</span></div>${cleaned ? md(cleaned, glossary) : ''}</section>`;
    }).join('');
    const sideContent = notesHtml(notes, glossary) + glossaryHtml(glossary, card.glossary);
    setHTML(card.body, `<nav class="rx-sec-nav" aria-label="Разделы">${navPills}</nav><div class="cols${sideContent ? '' : ' solo'}"><div class="col main">${leftHtml}</div>${sideContent ? `<aside class="col side" aria-label="Термины и заметки">${sideContent}</aside>` : ''}</div>`);
    wireGlossaryFilter(card.body.querySelector('.col.side'));
    card.body.querySelector('.rx-sec-nav')?.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-nav-sec]');
      if (!b) return;
      card.body.querySelector(`.rx-sec[data-sec="${b.dataset.navSec}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    for (const i of [2, 3]) enhanceSectionActions(card.body.querySelector(`.rx-sec[data-sec="${i}"]`), card);
    if (card.glossary.length || glossary.size) applyAutoLinker(card.body.querySelector('.col.main'), card.glossary, glossary);
    refreshCardSpoiler(card);
    card.body.classList.remove('cursor');
    card.el.querySelector('.bar')?.remove();
    card.el.classList.add('is-done');
    card.done = true;
    card.status.textContent = 'из базы';
    latestPageSummaryText = card.text;
    if (!visible) { pill.classList.add('ready'); updatePill(); }
  }

  async function initPageFlow({ waitStable = true } = {}) {
    if (waitStable) await waitForDomStable(250, 1000);
    await extractAndCacheMainPage();
    if (ui.autoSummary && autoDoneFor !== location.href && eligibleForSummary()) {
      if (document.visibilityState === 'visible') {
        autoDoneFor = location.href;
        const crawlP = (ui.autoCrawlSubpages !== false && EXT.crawlSubpages && bundleCrawledUrl !== location.href)
          ? refreshPageBundle({ crawl: true })
          : null;
        try {
          const [savedRes, curHash] = await Promise.all([
            chrome.runtime.sendMessage({ type: 'getPageSummary', url: location.href }).catch(() => null),
            shaShort(currentPageBundle?.mainPage?.markdown || '')
          ]);
          if (savedRes?.summary && savedRes.summary.contentHash === curHash && savedRes.summary.sections?.some(Boolean)) {
            hydrateFromSavedSummary(savedRes.summary, currentPageBundle);
            return;
          }
        } catch { /* fallback to fresh LLM run */ }
        if (crawlP) {
          await Promise.race([crawlP, new Promise((resolve) => setTimeout(resolve, 900))]);
        }
        const bundle = currentPageBundle || await extractAndCacheMainPage();
        run('page', bundle.mainPage.markdown, '', null, { auto: true, bundle });
      } else if (!visHooked) {
        visHooked = true;
        document.addEventListener('visibilitychange', function onVis() {
          if (document.visibilityState !== 'visible') return;
          document.removeEventListener('visibilitychange', onVis);
          visHooked = false;
          initPageFlow({ waitStable: false });
        });
      }
    }
  }

  ensureUI();
  applySettings().then((r) => {
    if (r?.overlayOpen && !visible) show(true, false);
    if (r) refreshAskHint();
    initPageFlow({ waitStable: false });
  });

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
      await applySettings();
      return slackFeedback('highlight');
    }
    if (mode === 'overview' && !p) {
      const bundle = await ensureBundleReady(1500);
      return run('overview', bundle.mainPage.markdown, '', null, { bundle });
    }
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
    cancelTip();
    for (const c of cards) c.port?.disconnect();
    cards.length = 0;
    for (const el of list.querySelectorAll('.card')) el.remove();
    snipHL?.clear();
    empty.style.display = '';
    activeCard = null;
    streamProgressText = '';
    updatePill();
    setPinnedCard(null);
    refreshAskHint();
  }

  // ============ KEYBOARD ============
  function isTyping(e) {
    let t = e.composedPath()[0];
    if (host && t === host) t = root.activeElement || t;
    if (!(t instanceof Element)) return false;
    if (t.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role=textbox],[role=combobox],[role=searchbox],.cm-editor,.monaco-editor,[data-slate-editor=true]')) return true;
    return !!document.activeElement?.isContentEditable;
  }

  function keyId(e) {
    if (/^[a-z]$/i.test(e.key)) return 'Key' + e.key.toUpperCase();
    if (e.key === ',') return 'Comma';
    if (e.key === '[') return 'BracketLeft';
    if (e.key === ']') return 'BracketRight';
    return e.code;
  }

  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTyping(e)) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === '/' || (e.code === 'Slash' && !e.shiftKey && !/^[a-z]$/i.test(e.key))) { stop(); return show(!visible); }
    if (e.shiftKey) return;
    if (e.key === 'Escape' && visible) {
      stop();
      if (legendPop?.classList.contains('on')) { toggleLegend(false); return; }
      return show(false);
    }

    const k = keyId(e);
    const hasSel = !!(overlaySelection() || pageSelection());
    if (k === 'KeyS' && hasSel && (visible || !ui.keysRequirePanel)) { stop(); return command('save'); }
    const mode = KEY_TO_MODE[k];
    if (mode && (hasSel || (mode === 'overview' && visible)) && (visible || !ui.keysRequirePanel)) { stop(); return command(mode); }
    if (!visible || hasSel || !overPanel) return;
    if (k === 'KeyJ') { stop(); list.scrollBy({ top: 120 }); }
    else if (k === 'KeyK') { stop(); list.scrollBy({ top: -120 }); }
    else if (k === 'KeyX') { stop(); clearCards(); }
    else if (k === 'KeyC' && cardText(cards[0])) { stop(); navigator.clipboard.writeText(cardText(cards[0])).then(() => toast('Скопировано'), () => toast('Копирование заблокировано')); }
    else if (k === 'Comma') { stop(); openOptions(); }
    else if (k === 'BracketLeft') { stop(); setDock('left'); }
    else if (k === 'BracketRight') { stop(); setDock('right'); }
  }, true);

  // SPA navigation watcher (popstate, hashchange, and main-world pushState/replaceState detection)
  let lastUrl = location.href;
  function handleRouteChange() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    if (crawlController) crawlController.abort();
    for (const c of cards) {
      if (c.req?.auto && !c.done && c.port) {
        c.port.disconnect();
        c.port = null;
        c.done = true;
        c.el.classList.add('is-done');
        c.body.classList.remove('cursor');
        c.el.querySelector('.bar')?.remove();
        c.status.textContent = c.text ? 'остановлено' : 'отменено';
      }
    }
    const hostSpan = panel?.querySelector('header .host');
    if (hostSpan) {
      hostSpan.textContent = location.hostname;
      hostSpan.title = location.hostname;
    }
    updateDomainBadge();
    bundleCrawlPromise = null;
    bundleCrawlUrl = '';
    bundleCrawledUrl = '';
    subpageLoadingText = '';
    streamProgressText = '';
    updatePill();
    tabChatHistory = [];
    latestPageSummaryText = '';
    pageHL?.clear();
    restored.clear();
    slackHintShown = false;
    setTimeout(restore, 800);
    initPageFlow({ waitStable: true });
  }
  window.addEventListener('popstate', handleRouteChange);
  window.addEventListener('hashchange', handleRouteChange);
  setInterval(handleRouteChange, 400);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'toggle') show(!visible);
    else if (msg.type === 'command') command(msg.mode);
    else if (msg.type === 'settingsUpdated') applySettings();
  });
})();
