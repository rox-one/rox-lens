// Full-page semantic Markdown extractor, SPA DOM stabilizer, subpage crawler, and deterministic URL/Entity collector.
(function (root) {
  'use strict';

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO', 'MAP', 'OBJECT', 'EMBED', 'LENS-OVERLAY']);
  const BLOCK_TAGS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'NAV', 'FIGURE', 'FIGCAPTION', 'ADDRESS', 'DT', 'DD', 'CENTER']);

  function isCookieOrOverlay(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.id === 'rox-lens' || el.tagName === 'LENS-OVERLAY') return true;
    const idCls = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
    if (/cookie[-_ ]?(banner|consent|notice|modal|popup)|onetrust|cybotcookiebot/.test(idCls)) return true;
    return false;
  }

  const TRACK_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref_src', 'igshid', '_hsenc', '_hsmi']);
  const NOISE_SUBPAGE_RE = /\/(login|logout|signin|signup|auth|oauth|settings|account|stargazers|watchers|forks|graphs|network|pulse|activity|labels|milestones|pricing|terms|privacy|compare|archive|commits|cookie-policy)\b/i;

  function normUrl(rawHref, baseUrl) {
    if (!rawHref) return '';
    const trimmed = String(rawHref).trim();
    if (!trimmed || trimmed.startsWith('#') || /^(javascript|mailto|tel|data|blob):/i.test(trimmed)) return '';
    try {
      const u = new URL(trimmed, baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (u.hash === '#') u.hash = '';
      for (const k of [...u.searchParams.keys()]) {
        if (/^utm_/i.test(k) || TRACK_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
      }
      return u.href;
    } catch {
      return '';
    }
  }

  function detectCodeLang(preEl) {
    const codeEl = preEl.querySelector('code') || preEl;
    const cls = `${preEl.className || ''} ${codeEl.className || ''} ${preEl.getAttribute('data-language') || ''} ${codeEl.getAttribute('data-language') || ''}`;
    const m = cls.match(/(?:language-|lang-|highlight-)([a-z0-9_+#-]+)/i);
    if (m) return m[1].toLowerCase();
    const dl = preEl.getAttribute('data-lang') || codeEl.getAttribute('data-lang');
    return dl ? dl.trim().toLowerCase() : '';
  }

  function extractTableMd(tableEl, baseUrl) {
    const rows = [];
    const trs = tableEl.querySelectorAll('tr');
    for (const tr of trs) {
      const cells = [...tr.querySelectorAll('th, td')].map((cell) =>
        inlineMd(cell, baseUrl).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()
      );
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const colCount = Math.max(...rows.map((r) => r.length));
    const padRow = (r) => {
      const copy = [...r];
      while (copy.length < colCount) copy.push('');
      return `| ${copy.join(' | ')} |`;
    };
    const lines = [padRow(rows[0]), `| ${Array(colCount).fill('---').join(' | ')} |`];
    for (let i = 1; i < rows.length; i++) lines.push(padRow(rows[i]));
    return `\n\n${lines.join('\n')}\n\n`;
  }

  function inlineMd(node, baseUrl) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return (node.nodeValue || '').replace(/\s+/g, ' ');
    }
    if (node.nodeType !== 1) return '';
    const el = node;
    if (SKIP_TAGS.has(el.tagName) || isCookieOrOverlay(el)) return '';
    if (el.tagName === 'BR') return '\n';
    if (el.tagName === 'CODE' && !el.closest('pre')) {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      return txt ? `\`${txt.replace(/`/g, "'")}\`` : '';
    }
    if (el.tagName === 'A') {
      const href = normUrl(el.getAttribute('href'), baseUrl);
      const label = [...el.childNodes].map((c) => inlineMd(c, baseUrl)).join('').replace(/\s+/g, ' ').trim();
      if (!href) return label;
      return `[${label || href}](${href})`;
    }
    if (el.tagName === 'STRONG' || el.tagName === 'B') {
      const inner = [...el.childNodes].map((c) => inlineMd(c, baseUrl)).join('').trim();
      return inner ? `**${inner}**` : '';
    }
    if (el.tagName === 'EM' || el.tagName === 'I') {
      const inner = [...el.childNodes].map((c) => inlineMd(c, baseUrl)).join('').trim();
      return inner ? `*${inner}*` : '';
    }
    if (el.tagName === 'IMG') {
      const alt = (el.getAttribute('alt') || '').trim();
      return alt ? `[img: ${alt}]` : '';
    }
    return [...el.childNodes].map((c) => inlineMd(c, baseUrl)).join('');
  }

  function listMd(listEl, baseUrl, depth = 0) {
    const ordered = listEl.tagName === 'OL';
    const indent = '  '.repeat(depth);
    let idx = 1;
    const lines = [];
    for (const child of listEl.children) {
      if (child.tagName !== 'LI') continue;
      const prefix = ordered ? `${idx++}. ` : '- ';
      const inlineParts = [];
      const nested = [];
      for (const n of child.childNodes) {
        if (n.nodeType === 1 && (n.tagName === 'UL' || n.tagName === 'OL')) {
          nested.push(listMd(n, baseUrl, depth + 1));
        } else if (n.nodeType === 1 && n.tagName === 'PRE') {
          const lang = detectCodeLang(n);
          const code = (n.textContent || '').replace(/\r/g, '').trimEnd();
          if (code) nested.push(`${indent}  \`\`\`${lang}\n${code}\n\`\`\``);
        } else {
          inlineParts.push(inlineMd(n, baseUrl));
        }
      }
      const line = inlineParts.join('').replace(/\s+/g, ' ').trim();
      if (line) lines.push(`${indent}${prefix}${line}`);
      for (const sub of nested) if (sub) lines.push(sub);
    }
    return lines.join('\n');
  }

  function walkBlock(node, baseUrl, out, opts = {}) {
    if (!node) return;
    if (node.nodeType === 3) {
      const txt = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (txt) out.push(txt);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node;
    const tag = el.tagName;
    if (tag === 'IFRAME' && !isCookieOrOverlay(el)) {
      try {
        const innerBody = el.contentDocument?.body;
        if (innerBody) {
          out.push('\n\n');
          for (const c of innerBody.childNodes) walkBlock(c, baseUrl, out, opts);
          out.push('\n\n');
        }
      } catch { /* cross-origin iframe */ }
      return;
    }
    if (SKIP_TAGS.has(tag) || isCookieOrOverlay(el)) return;
    if (opts.skipChrome) {
      const role = el.getAttribute?.('role') || '';
      if (tag === 'HEADER' || tag === 'NAV' || tag === 'FOOTER' || role === 'banner' || role === 'navigation' || role === 'contentinfo') {
        if (!el.closest?.('article, main')) return;
      }
      if (el.getAttribute?.('aria-hidden') === 'true' && !el.closest?.('details, [role="tabpanel"]')) return;
    }

    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = inlineMd(el, baseUrl).replace(/\s+/g, ' ').trim();
      if (text) out.push(`\n\n${'#'.repeat(level)} ${text}\n\n`);
      return;
    }

    if (tag === 'PRE') {
      const lang = detectCodeLang(el);
      const code = (el.textContent || '').replace(/\r/g, '').replace(/^\n+|\n+$/g, '');
      if (code) out.push(`\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`);
      return;
    }

    if (tag === 'TABLE') {
      const tbl = extractTableMd(el, baseUrl);
      if (tbl) out.push(tbl);
      return;
    }

    if (tag === 'UL' || tag === 'OL') {
      const lm = listMd(el, baseUrl, 0);
      if (lm) out.push(`\n\n${lm}\n\n`);
      return;
    }

    if (tag === 'BLOCKQUOTE') {
      const inner = [...el.childNodes].map((c) => {
        const buf = [];
        walkBlock(c, baseUrl, buf, opts);
        return buf.join(' ');
      }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (inner) {
        const quoted = inner.split('\n').map((l) => `> ${l}`).join('\n');
        out.push(`\n\n${quoted}\n\n`);
      }
      return;
    }

    if (tag === 'DETAILS') {
      const summaryEl = el.querySelector(':scope > summary');
      const sumText = summaryEl ? inlineMd(summaryEl, baseUrl).replace(/\s+/g, ' ').trim() : 'Детали';
      const innerBuf = [];
      for (const c of el.childNodes) {
        if (c === summaryEl) continue;
        walkBlock(c, baseUrl, innerBuf, opts);
      }
      const bodyText = innerBuf.join('').replace(/\n{3,}/g, '\n\n').trim();
      if (sumText || bodyText) {
        out.push(`\n\n### ${sumText}\n\n${bodyText}\n\n`);
      }
      return;
    }

    if (tag === 'HR') {
      out.push('\n\n---\n\n');
      return;
    }

    // Inline-only containers (p, li-like, span without block children or open shadowRoot)
    const hasBlockChild = !!el.shadowRoot || [...el.children].some((c) =>
      /^H[1-6]$/.test(c.tagName) ||
      ['P', 'DIV', 'SECTION', 'ARTICLE', 'PRE', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'DETAILS', 'FIGURE', 'HR', 'IFRAME'].includes(c.tagName)
    );

    if (!hasBlockChild) {
      const text = inlineMd(el, baseUrl).replace(/[ \t]+/g, ' ').trim();
      if (text) {
        if (BLOCK_TAGS.has(tag) || tag === 'TR') out.push(`\n\n${text}\n\n`);
        else out.push(text + ' ');
      }
      return;
    }

    if (BLOCK_TAGS.has(tag)) out.push('\n\n');
    for (const c of el.childNodes) walkBlock(c, baseUrl, out, opts);
    if (el.shadowRoot) {
      for (const c of el.shadowRoot.childNodes) walkBlock(c, baseUrl, out, opts);
    }
    if (BLOCK_TAGS.has(tag)) out.push('\n\n');
  }

  function extractStringsFromJson(val, bucket, depth = 0) {
    if (depth > 8 || bucket.length > 400) return;
    if (typeof val === 'string') {
      const s = val.replace(/\s+/g, ' ').trim();
      if (s.length >= 24 && !/^(https?:\/\/|\/_next\/|function\s*\()/.test(s)) bucket.push(s);
    } else if (Array.isArray(val)) {
      for (const item of val) extractStringsFromJson(item, bucket, depth + 1);
    } else if (val && typeof val === 'object') {
      for (const k of Object.keys(val)) {
        if (/^(props|pageProps|dehydratedState|data|content|markdown|body|text|title|description|summary|sections|children)$/i.test(k) || depth < 4) {
          extractStringsFromJson(val[k], bucket, depth + 1);
        }
      }
    }
  }

  // Linear O(n) string-literal scanner for Next.js RSC scripts (avoids nested-quantifier ReDoS).
  function scanJsonStrings(txt, chunks, maxAdd = 120) {
    let added = 0;
    for (let i = 0; i < txt.length && added < maxAdd; i++) {
      if (txt[i] !== '"') continue;
      let j = i + 1;
      let escaped = false;
      while (j < txt.length) {
        const ch = txt[j];
        if (escaped) { escaped = false; j++; continue; }
        if (ch === '\\') { escaped = true; j++; continue; }
        if (ch === '"') break;
        j++;
      }
      if (j < txt.length && j - i - 1 >= 30) {
        try {
          const unesc = JSON.parse(txt.slice(i, j + 1));
          if (typeof unesc === 'string' && !/^[\w./:-]+$/.test(unesc) && unesc.includes(' ')) {
            chunks.push(unesc);
            added++;
          }
        } catch { /* ignore */ }
      }
      i = j;
    }
  }

  function extractNextOrSsrPayload(rootDoc) {
    if (!rootDoc?.querySelectorAll) return '';
    const chunks = [];
    const nextData = rootDoc.getElementById('__NEXT_DATA__');
    if (nextData?.textContent) {
      try {
        const parsed = JSON.parse(nextData.textContent);
        extractStringsFromJson(parsed?.props?.pageProps || parsed, chunks);
      } catch { /* ignore */ }
    }
    for (const sc of rootDoc.querySelectorAll('script')) {
      const txt = sc.textContent || '';
      if (sc.type === 'application/ld+json') {
        try {
          extractStringsFromJson(JSON.parse(txt), chunks);
        } catch { /* ignore */ }
      } else if (txt.includes('__next_f.push') && chunks.length < 200) {
        scanJsonStrings(txt, chunks, 120);
      }
    }
    const deduped = [...new Set(chunks.map((c) => c.trim()).filter((c) => c.length >= 20))];
    return deduped.join('\n\n');
  }

  function extractFullPageMarkdown(rootDoc = document, baseUrl = '') {
    const doc = rootDoc?.body ? rootDoc : document;
    const url = baseUrl || doc.location?.href || (typeof location !== 'undefined' ? location.href : 'http://localhost/');
    const semanticRoot = doc.body || doc.documentElement;

    const out = [];
    if (semanticRoot) {
      // Walk semanticRoot completely so nothing outside <main> (e.g. sidebars, closed tabs, <details>) is dropped
      walkBlock(semanticRoot, url, out);
    }

    let markdown = out
      .join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (markdown.length < 300) {
      const ssrFallback = extractNextOrSsrPayload(doc);
      if (ssrFallback && ssrFallback.length > markdown.length) {
        markdown = markdown ? `${markdown}\n\n${ssrFallback}` : ssrFallback;
      }
    }
    return markdown;
  }

  function extractSubpageMarkdown(rootDoc = document, baseUrl = '') {
    const doc = rootDoc?.body ? rootDoc : document;
    const url = baseUrl || doc.location?.href || (typeof location !== 'undefined' ? location.href : 'http://localhost/');
    const container = doc.querySelector('main, article, [role="main"]');
    if (container) {
      const out = [];
      walkBlock(container, url, out, { skipChrome: true });
      const focused = out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (focused.length >= 200) return focused;
    }
    return extractFullPageMarkdown(doc, url);
  }

  function extractSignalMarkdown(rootDoc = document, baseUrl = '') {
    const doc = rootDoc?.body ? rootDoc : document;
    const url = baseUrl || doc.location?.href || (typeof location !== 'undefined' ? location.href : 'http://localhost/');
    const mainEl = doc.querySelector('main, article, [role="main"]');
    const out = [];
    if (mainEl) {
      walkBlock(mainEl, url, out, { skipChrome: true });
      for (const extra of doc.querySelectorAll('details, [role="tabpanel"]')) {
        if (!mainEl.contains(extra)) walkBlock(extra, url, out, { skipChrome: true });
      }
    }
    let sig = out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (sig.length < 300 && doc.body) {
      const bodyOut = [];
      walkBlock(doc.body, url, bodyOut, { skipChrome: true });
      const cleanBody = bodyOut.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (cleanBody.length > sig.length) sig = cleanBody;
    }
    return sig.length >= 200 ? sig : extractFullPageMarkdown(doc, url);
  }

  function dedupeSubpageBoilerplate(mainMd, subpages = []) {
    if (!Array.isArray(subpages) || subpages.length < 2) return subpages;
    const lineCounts = new Map();
    const docs = [mainMd || '', ...subpages.map((s) => s.markdown || '')];
    for (const d of docs) {
      const seenInDoc = new Set();
      for (const raw of d.split('\n')) {
        const t = raw.trim();
        if (t.length < 16 || t.length > 180 || /^([#>*`|-]|\d+\.)/.test(t)) continue;
        if (!seenInDoc.has(t)) {
          seenInDoc.add(t);
          lineCounts.set(t, (lineCounts.get(t) || 0) + 1);
        }
      }
    }
    const minDup = Math.max(3, Math.ceil(docs.length * 0.5));
    const boilerplate = new Set();
    for (const [line, cnt] of lineCounts) {
      if (cnt >= minDup) boilerplate.add(line);
    }
    if (!boilerplate.size) return subpages;
    return subpages.map((sp) => {
      if (!sp?.markdown) return sp;
      const filtered = sp.markdown.split('\n').filter((l) => !boilerplate.has(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      return { ...sp, signalMarkdown: filtered || sp.markdown };
    });
  }

  function getLogicalPrefix(pathname, doc) {
    const segs = String(pathname || '/').split('/').filter(Boolean);
    if (segs.length >= 3) return '/' + segs.slice(0, 2).join('/');
    if (segs.length === 2) {
      const first = segs[0].toLowerCase();
      if (['docs', 'doc', 'wiki', 'guide', 'guides', 'manual', 'reference', 'api', 'learn', 'tutorial', 'handbook', 'book', 'kb', 'help'].includes(first)) {
        return '/' + segs[0];
      }
      // If nav links point to /<first>/<second>/..., keep 2 segments; otherwise share /<first>
      const navLinks = doc ? [...doc.querySelectorAll('nav a[href], aside a[href], [role="navigation"] a[href]')] : [];
      const twoSegPrefix = '/' + segs.slice(0, 2).join('/');
      const hasDeep = navLinks.some((a) => {
        try { return new URL(a.getAttribute('href'), 'http://localhost').pathname.startsWith(twoSegPrefix + '/'); } catch { return false; }
      });
      return hasDeep ? twoSegPrefix : '/' + segs[0];
    }
    if (segs.length === 1) return '/' + segs[0];
    return '/';
  }

  function discoverSubpages(doc = document, currentUrl = '', maxSubpages = 20) {
    const base = currentUrl || (typeof location !== 'undefined' ? location.href : '');
    if (!base) return [];
    let cur;
    try { cur = new URL(base); } catch { return []; }
    const prefix = getLogicalPrefix(cur.pathname, doc);
    const curNoHash = cur.origin + cur.pathname + cur.search;

    const navContainers = doc.querySelectorAll(
      'nav, aside, [role="navigation"], [class*="sidebar" i], [id*="sidebar" i], [class*="toc" i], [class*="tree" i], [class*="menu" i]'
    );
    const anchors = [];
    if (navContainers.length) {
      for (const box of navContainers) {
        if (isCookieOrOverlay(box)) continue;
        for (const a of box.querySelectorAll('a[href]')) anchors.push(a);
      }
    } else {
      for (const a of doc.querySelectorAll('a[href]')) anchors.push(a);
    }

    const seen = new Set([curNoHash]);
    const candidates = [];
    for (const a of anchors) {
      if (isCookieOrOverlay(a)) continue;
      const abs = normUrl(a.getAttribute('href'), base);
      if (!abs) continue;
      let u;
      try { u = new URL(abs); } catch { continue; }
      if (u.origin !== cur.origin) continue;
      const noHash = u.origin + u.pathname + u.search;
      if (seen.has(noHash)) continue;
      if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|mjs|pdf|zip|tar|gz|woff2?|ttf|mp4|mp3)$/i.test(u.pathname)) continue;
      if (NOISE_SUBPAGE_RE.test(u.pathname)) continue;
      if (prefix !== '/' && !(u.pathname === prefix || u.pathname.startsWith(prefix + '/'))) continue;
      seen.add(noHash);
      const title = (a.textContent || '').replace(/\s+/g, ' ').trim() || u.pathname;
      let score = 1;
      if (/\/(docs|doc|wiki|guide|guides|manual|reference|api|architecture|readme|spec|handbook|learn)/i.test(u.pathname)) score += 5;
      if (a.closest?.('aside, [class*="sidebar" i], [id*="sidebar" i], [class*="toc" i], [class*="tree" i]')) score += 3;
      if (/readme|architecture|overview|getting started|api|guide|security/i.test(title)) score += 3;
      candidates.push({ url: noHash, title, score, idx: candidates.length });
    }
    candidates.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return candidates.slice(0, maxSubpages).map(({ url, title }) => ({ url, title }));
  }

  async function crawlSubpages(doc, currentUrl, opts = {}) {
    const maxSubpages = Math.max(0, Number(opts.maxSubpages ?? 20));
    if (!maxSubpages) return [];
    const concurrency = Math.max(1, Math.min(10, Number(opts.concurrency || 8)));
    const perPageTimeoutMs = Math.max(300, Number(opts.perPageTimeoutMs || 1800));
    const links = discoverSubpages(doc, currentUrl, maxSubpages);
    if (!links.length) return [];

    let cachedMap = {};
    if (typeof opts.getCached === 'function') {
      try { cachedMap = (await opts.getCached(links.map((l) => l.url))) || {}; } catch { cachedMap = {}; }
    }

    const results = new Array(links.length);
    let doneCount = 0;
    const queue = [];

    // Hydrate cached subpages immediately so they never contend with network worker slots
    for (let idx = 0; idx < links.length; idx++) {
      const link = links[idx];
      const cached = cachedMap[link.url];
      if (cached && cached.markdown) {
        results[idx] = { url: link.url, title: cached.title || link.title, markdown: cached.markdown, urls: cached.urls || [], cached: true };
        doneCount++;
        opts.onProgress?.(doneCount, links.length, results[idx]);
      } else {
        queue.push({ link, idx });
      }
    }
    if (!queue.length) return results.filter((r) => r && r.markdown);

    const worker = async () => {
      while (queue.length) {
        if (opts.signal?.aborted) return;
        const { link, idx } = queue.shift();
        const reqCtrl = new AbortController();
        const onParentAbort = () => reqCtrl.abort();
        opts.signal?.addEventListener('abort', onParentAbort, { once: true });
        const timer = setTimeout(() => reqCtrl.abort(), perPageTimeoutMs);
        try {
          const res = await fetch(link.url, { credentials: 'same-origin', signal: reqCtrl.signal });
          if (res.ok) {
            const ct = res.headers.get('content-type') || '';
            if (!ct || /html|text|xhtml/i.test(ct)) {
              const html = await res.text();
              const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
              const title = (parsedDoc.title || link.title || link.url).trim();
              const markdown = extractSubpageMarkdown(parsedDoc, link.url);
              const urls = extractUrlsFromDoc(parsedDoc, link.url, new Set(links.map((l) => l.url)));
              const item = { url: link.url, title, markdown, urls, fetchedAt: Date.now() };
              results[idx] = item;
              if (typeof opts.putCached === 'function') {
                opts.putCached(item).catch(() => {});
              }
            }
          }
        } catch { /* ignore individual subpage failure or timeout */ }
        finally {
          clearTimeout(timer);
          opts.signal?.removeEventListener('abort', onParentAbort);
        }
        doneCount++;
        opts.onProgress?.(doneCount, links.length, results[idx] || null);
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, links.length) }, () => worker()));
    return results.filter((r) => r && r.markdown);
  }

  function categorizeUrl(urlStr, baseOrigin, subpageSet, isNavChrome = false) {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase();
      const isCodeHost = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|deepwiki\.com)$/.test(host);
      const isInternal = u.origin === baseOrigin;
      if (subpageSet?.has(u.origin + u.pathname + u.search)) return 'subpage / internal';
      if (isNavChrome && isInternal) return 'nav / chrome';
      if (isInternal) {
        if (isCodeHost || /\/(blob|tree|src|lib)\//i.test(u.pathname)) return 'repo / source file';
        return 'subpage / internal';
      }
      if (isCodeHost) return 'repo / source file';
      if (/^(docs|developer)\./.test(host) || /(^|\.)(arxiv\.org|wikipedia\.org)$/.test(host) || /\/(docs|mdn|spec|rfc|manual|guide)\b/i.test(u.pathname)) return 'docs / reference';
      return 'external';
    } catch {
      return 'external';
    }
  }

  function extractUrlsFromDoc(doc, baseUrl, subpageSet) {
    const out = [];
    if (!doc?.querySelectorAll) return out;
    let baseOrigin = '';
    try { baseOrigin = new URL(baseUrl).origin; } catch { /* ignore */ }
    for (const a of doc.querySelectorAll('a[href]')) {
      if (isCookieOrOverlay(a)) continue;
      const abs = normUrl(a.getAttribute('href'), baseUrl);
      if (!abs) continue;
      const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
      const isNavChrome = !!a.closest?.('header, footer, nav, [role="banner"], [role="navigation"], [role="contentinfo"]');
      const category = categorizeUrl(abs, baseOrigin, subpageSet, isNavChrome);
      let isInternal = false;
      try { isInternal = new URL(abs).origin === baseOrigin; } catch { /* ignore */ }
      out.push({ url: abs, text: text || abs, category, isInternal });
    }
    return out;
  }

  function extractRawTextUrls(text, baseUrl, subpageSet) {
    const out = [];
    if (!text) return out;
    let baseOrigin = '';
    try { baseOrigin = new URL(baseUrl).origin; } catch { /* ignore */ }
    const re = /https?:\/\/[^\s<>"')\]`]+/gi;
    let m;
    while ((m = re.exec(text))) {
      const cleaned = m[0].replace(/[.,;:!?]+$/, '');
      const abs = normUrl(cleaned, baseUrl);
      if (!abs) continue;
      let isInternal = false;
      try { isInternal = new URL(abs).origin === baseOrigin; } catch { /* ignore */ }
      out.push({ url: abs, text: abs, category: categorizeUrl(abs, baseOrigin, subpageSet), isInternal });
    }
    return out;
  }

  function extractAllUrlsAndEntities(rootDoc = document, baseUrl = '', subpages = []) {
    const url = baseUrl || rootDoc.location?.href || (typeof location !== 'undefined' ? location.href : '');
    const subpageSet = new Set((subpages || []).map((s) => s.url));
    const urlMap = new Map();

    const addUrl = (entry) => {
      if (!entry?.url) return;
      const existing = urlMap.get(entry.url);
      if (!existing) {
        urlMap.set(entry.url, entry);
      } else if ((!existing.text || existing.text === existing.url) && entry.text && entry.text !== entry.url) {
        urlMap.set(entry.url, { ...existing, text: entry.text });
      }
    };

    const mainMd = extractFullPageMarkdown(rootDoc, url);
    for (const item of extractUrlsFromDoc(rootDoc, url, subpageSet)) addUrl(item);
    for (const item of extractRawTextUrls(mainMd, url, subpageSet)) addUrl(item);
    for (const sp of subpages || []) {
      addUrl({
        url: sp.url,
        text: sp.title || sp.url,
        category: 'subpage / internal',
        isInternal: true
      });
      for (const su of sp.urls || []) addUrl(su);
      for (const ru of extractRawTextUrls(sp.markdown || '', sp.url, subpageSet)) addUrl(ru);
    }

    const urls = [...urlMap.values()];
    const combinedText = [mainMd, ...(subpages || []).map((s) => s.markdown || '')].join('\n\n');
    const shared = root.RoxLensShared;
    const entities = shared?.extractProgrammaticEntities ? shared.extractProgrammaticEntities(combinedText, urls) : [];
    return { urls, entities, mainMarkdown: mainMd };
  }

  root.RoxLensExtractor = {
    extractFullPageMarkdown,
    extractSubpageMarkdown,
    extractSignalMarkdown,
    dedupeSubpageBoilerplate,
    extractNextOrSsrPayload,
    discoverSubpages,
    crawlSubpages,
    extractAllUrlsAndEntities,
    normUrl
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
