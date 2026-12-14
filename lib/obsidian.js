// Obsidian Vault automatic sync, daily/domain index builders, Zettelkasten atomic notes, and formatting converters.
(function (root) {
  'use strict';

  const DEFAULT_MAX_INLINE_BYTES = 1_500_000;
  const UTF8_ENCODER = new TextEncoder();

  function S() {
    return root.RoxLensShared || {};
  }

  function utf8ByteLength(str) {
    return UTF8_ENCODER.encode(String(str || '')).byteLength;
  }

  function yamlStr(val) {
    const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
    return JSON.stringify(s);
  }

  function toObsidianInline(text) {
    if (!text) return '';
    let t = String(text);
    const sMod = S();
    // Convert [[term:Name|...]] / [[abbr:Name|...]] / [[entity:Name|...]] into Obsidian inline footnotes Name^[...]
    t = t.replace(/\[\[(term|abbr|entity):([^|\]]+)\|([^\]]+)\]\]/g, (_, _kind, name, tip) => {
      const blocks = sMod.parseTipBlocks ? sMod.parseTipBlocks(tip) : { plain: tip };
      if (blocks.what || blocks.whyNeed || blocks.whyImportant) {
        const parts = [];
        if (blocks.what) parts.push(`Что это: ${blocks.what}`);
        if (blocks.whyNeed) parts.push(`Нахрена нужно: ${blocks.whyNeed}`);
        if (blocks.whyImportant) parts.push(`Почему важно: ${blocks.whyImportant}`);
        return `${name.trim()}^[${parts.join(' | ')}]`;
      }
      return `${name.trim()}^[${tip.trim()}]`;
    });
    t = t.replace(/\[\[(term|abbr|entity):([^\]]+)\]\]/g, '$2');
    t = t.replace(/\[\[hl:green\|([^\]]+)\]\]/g, '==$1== <!-- hl:green -->');
    t = t.replace(/\[\[hl:blue\|([^\]]+)\]\]/g, '==$1== <!-- hl:blue -->');
    t = t.replace(/\[\[hl:red\|([^\]]+)\]\]/g, '==$1== <!-- hl:red -->');
    t = t.replace(/\[\[hl:violet\|([^\]]+)\]\]/g, '==$1== <!-- hl:violet -->');
    t = t.replace(/\[\[hl:[^|\]]+\|([^\]]+)\]\]/g, '==$1==');
    t = t.replace(/\+\+([^+\n]+)\+\+/g, '<u>$1</u>');
    return t;
  }

  function extractMarginNotes(mdText) {
    const clean = [];
    const notes = [];
    let fenced = false;
    for (const line of String(mdText || '').replace(/\r/g, '').split('\n')) {
      if (/^\s*```/.test(line)) fenced = !fenced;
      const m = !fenced && line.match(/^\s*>>\s?(.*)$/);
      if (m) {
        if (m[1].trim()) notes.push(m[1].trim());
      } else {
        clean.push(line);
      }
    }
    return { clean: clean.join('\n'), notes };
  }

  function annotateGlossaryFootnotes(mdText, glossary = [], seenTerms = new Set()) {
    if (!mdText || !glossary.length) return mdText;
    const sMod = S();
    const sorted = [...glossary]
      .filter((g) => g?.term && g.term.length >= 2 && !seenTerms.has(g.term.toLowerCase()))
      .sort((a, b) => b.term.length - a.term.length);
    if (!sorted.length) return mdText;

    const lines = String(mdText).split('\n');
    let fenced = false;
    const out = lines.map((line) => {
      if (/^\s*```/.test(line)) { fenced = !fenced; return line; }
      if (fenced || /^\s*#/.test(line)) return line;

      // Protect inline code, markdown links, HTML comments, and existing footnotes ^[...]
      const stash = [];
      const hold = (x) => `\u0000${stash.push(x) - 1}\u0000`;
      let safe = line
        .replace(/`[^`]+`/g, hold)
        .replace(/<!--[\s\S]*?-->/g, hold)
        .replace(/\[[^\]]+\]\([^)]+\)/g, hold)
        .replace(/\^\[[^\]]*\]/g, hold);

      for (const g of sorted) {
        const key = g.term.toLowerCase();
        if (seenTerms.has(key)) continue;
        const isShortUpper = g.term.length <= 5 && /^[A-ZА-ЯЁ0-9_-]+$/.test(g.term);
        const pat = sMod.escapeRegex ? sMod.escapeRegex(g.term) : g.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?<![\\p{L}\\p{N}_-])${pat}(?![\\p{L}\\p{N}_-])`, isShortUpper ? 'u' : 'iu');
        const m = re.exec(safe);
        if (m) {
          seenTerms.add(key);
          const tipParts = [];
          if (g.what) tipParts.push(`Что это: ${g.what}`);
          if (g.whyNeed) tipParts.push(`Нахрена нужно: ${g.whyNeed}`);
          if (g.whyImportant) tipParts.push(`Почему важно: ${g.whyImportant}`);
          const footnote = `${m[0]}^[${tipParts.join(' | ')}]`;
          safe = safe.slice(0, m.index) + hold(footnote) + safe.slice(m.index + m[0].length);
        }
      }
      return safe.replace(/\u0000(\d+)\u0000/g, (_, idx) => stash[Number(idx)]);
    });
    return out.join('\n');
  }

  function toCalloutBody(mdText, alreadyInline = false) {
    const text = alreadyInline ? String(mdText || '') : toObsidianInline(mdText || '');
    const lines = text.replace(/\r/g, '').split('\n');
    return lines.map((l) => (l.trim() ? `> ${l}` : '>')).join('\n');
  }

  function buildGlossaryObsidianSection(glossary = [], marginNotes = []) {
    if (!glossary.length && !marginNotes.length) return '';
    const lines = ['> [!info] Термины и разбор (правая колонка)'];
    if (marginNotes.length) {
      lines.push('> #### Заметки на полях');
      for (const n of marginNotes) lines.push(`> - ↳ ${toObsidianInline(n)}`);
      if (glossary.length) lines.push('>');
    }
    for (const g of glossary) {
      const tipParts = [];
      if (g.what) tipParts.push(`Что это: ${g.what}`);
      if (g.whyNeed) tipParts.push(`Нахрена нужно: ${g.whyNeed}`);
      if (g.whyImportant) tipParts.push(`Почему важно: ${g.whyImportant}`);
      lines.push(`> - **${g.term}**^[${tipParts.join(' | ')}]`);
      if (g.what) lines.push(`>   - *Что это значит:* ${g.what}`);
      if (g.whyNeed) lines.push(`>   - *Нахрена это нужно:* ${g.whyNeed}`);
      if (g.whyImportant) lines.push(`>   - *Почему важно:* ${g.whyImportant}`);
    }
    return lines.join('\n');
  }

  function buildEntitiesUrlsJson(record) {
    return {
      pageUrl: record.url || '',
      extractedAt: record.updatedAt || record.createdAt || new Date().toISOString(),
      subpages: (record.subpages || []).map((sp) => ({ url: sp.url, title: sp.title || sp.url })),
      entities: (record.entities || []).map((e) => ({ name: e.name, category: e.category, context: e.context || '', source: e.source || 'hybrid' })),
      urls: (record.urls || []).map((u) => ({ url: u.url, text: u.text || u.url, category: u.category || 'external', isInternal: !!u.isInternal }))
    };
  }

  function formatRawArchiveBody(record) {
    const subMd = (record.subpages || [])
      .map((sp, i) => `### Подстраница ${i + 1}: ${sp.title || sp.url}\nURL: ${sp.url}\n\n${sp.markdown || ''}`)
      .join('\n\n---\n\n');
    return [
      record.rawPageMd || '',
      subMd ? `\n\n---\n\n## Собранные подстраницы\n\n${subMd}` : ''
    ].filter(Boolean).join('\n');
  }

  function buildRawSourceArchive(record, bodyOverride = null, partInfo = null) {
    const meta = [
      '---',
      `source_for: ${yamlStr(record.title || record.url)}`,
      `url: ${yamlStr(record.url)}`,
      `domain: ${yamlStr(record.domain || '')}`,
      `date: ${record.date || ''}`,
      `visited_at: ${yamlStr(record.updatedAt || record.createdAt || new Date().toISOString())}`,
      `subpages_count: ${(record.subpages || []).length}`
    ];
    if (partInfo) meta.push(`part: ${partInfo.index}`, `total_parts: ${partInfo.total}`);
    meta.push('tags:', '  - rox-lens', '  - source-archive', '---');
    const heading = partInfo
      ? `# Исходный архив (часть ${partInfo.index}/${partInfo.total}): ${record.title || record.url}`
      : `# Исходный архив: ${record.title || record.url}`;
    const body = bodyOverride !== null ? bodyOverride : formatRawArchiveBody(record);
    return `${meta.join('\n')}\n\n${heading}\n\n> Источник: [${record.url}](${record.url})\n\n${body}\n`;
  }

  function splitUtf8Markdown(text, maxBytes) {
    const str = String(text || '');
    const limit = Math.max(4096, Number(maxBytes) || 1_000_000);
    if (utf8ByteLength(str) <= limit) return [str];
    const chunks = [];
    let current = '';
    let currentBytes = 0;
    const lines = str.split('\n');
    for (const line of lines) {
      const piece = (current ? '\n' : '') + line;
      const pieceBytes = utf8ByteLength(piece);
      if (current && currentBytes + pieceBytes > limit) {
        chunks.push(current);
        current = '';
        currentBytes = 0;
      }
      if (utf8ByteLength(line) > limit) {
        if (current) {
          chunks.push(current);
          current = '';
          currentBytes = 0;
        }
        let buf = '';
        let bufBytes = 0;
        for (const ch of line) {
          const cb = utf8ByteLength(ch);
          if (buf && bufBytes + cb > limit) {
            chunks.push(buf);
            buf = '';
            bufBytes = 0;
          }
          buf += ch;
          bufBytes += cb;
        }
        if (buf) {
          current = buf;
          currentBytes = bufBytes;
        }
      } else {
        const add = (current ? '\n' : '') + line;
        current += add;
        currentBytes += utf8ByteLength(add);
      }
    }
    if (current) chunks.push(current);
    return chunks.length ? chunks : [''];
  }

  function buildObsidianNote(record, opts = {}) {
    const sMod = S();
    const parts = [];
    const domainTag = String(record.domain || 'web').replace(/[^a-z0-9._-]+/gi, '-');
    const visitsYaml = (record.visits || []).map((v) => `  - at: ${yamlStr(v.at)}\n    hash: ${yamlStr(v.hash || '')}`).join('\n');

    parts.push([
      '---',
      `title: ${yamlStr(record.title || record.url)}`,
      `url: ${yamlStr(record.url)}`,
      `domain: ${yamlStr(record.domain)}`,
      `date: ${record.date}`,
      `visited_at: ${yamlStr(record.updatedAt || record.createdAt)}`,
      `visit_count: ${record.visitCount || 1}`,
      'visits:',
      visitsYaml || `  - at: ${yamlStr(record.updatedAt || new Date().toISOString())}\n    hash: ""`,
      `subpages_count: ${(record.subpages || []).length}`,
      'tags:',
      '  - rox-lens',
      `  - domain/${domainTag}`,
      `entities_count: ${(record.entities || []).length}`,
      `urls_count: ${(record.urls || []).length}`,
      '---'
    ].join('\n'));

    parts.push(`# ${record.title || record.url}\n\n> Источник: [${record.url}](${record.url}) · Подстраниц: ${(record.subpages || []).length} · Посещений за день: ${record.visitCount || 1}`);

    if (sMod.FORMATTING_LEGEND_MD) {
      parts.push(`> [!note]- Стандарт форматирования Rox Lens\n${toCalloutBody(sMod.FORMATTING_LEGEND_MD)}`);
    }

    const secs = Array.isArray(record.sections) ? record.sections : [];
    const glossary = record.glossary || [];
    const marginNotes = [];
    const seenTerms = new Set();
    const prepSec = (raw) => {
      if (!raw) return '';
      const { clean, notes } = extractMarginNotes(raw);
      for (const n of notes) marginNotes.push(n);
      const inline = toObsidianInline(clean);
      return annotateGlossaryFootnotes(inline, glossary, seenTerms);
    };

    const s0 = prepSec(secs[0]);
    const s1 = prepSec(secs[1]);
    const s2 = prepSec(secs[2]);
    const s3 = prepSec(secs[3]);

    if (s0) parts.push(`> [!abstract] Главное, Архитектура и Следствия\n${toCalloutBody(s0, true)}`);
    if (s1) parts.push(`> [!question] Вопросы и ответы (Q&A)\n${toCalloutBody(s1, true)}`);
    if (s2) parts.push(`> [!tip] Применение в проекте, Zettelkasten, Правила для агента и Памятка\n${toCalloutBody(s2, true)}`);
    if (s3) parts.push(`> [!example] Что нового и Контент-пакет (X, Telegram, Блог)\n${toCalloutBody(s3, true)}`);

    const glossSection = buildGlossaryObsidianSection(glossary, marginNotes);
    if (glossSection) parts.push(glossSection);
    else if (secs[4]) parts.push(`> [!info] Термины и разбор (правая колонка)\n${toCalloutBody(secs[4])}`);

    if (!secs.length && record.fullAnalysisMd) {
      parts.push(toObsidianInline(record.fullAnalysisMd));
    }

    if (Array.isArray(record.chatLog) && record.chatLog.length) {
      const chatLines = [];
      for (const pair of record.chatLog) {
        const qText = pair.q ?? pair.question ?? '';
        const aText = pair.a ?? pair.answer ?? '';
        chatLines.push(`- **Q (${localHm(pair.at)}):** ${qText}`);
        chatLines.push(toObsidianInline(aText).split('\n').map((l) => `  ${l}`).join('\n'));
      }
      parts.push(`> [!question] Диалог по странице (Chat)\n${toCalloutBody(chatLines.join('\n'), true)}`);
    }

    const jsonData = buildEntitiesUrlsJson(record);
    const groupedEntities = new Map();
    for (const e of jsonData.entities) {
      const cat = e.category || 'Прочее';
      if (!groupedEntities.has(cat)) groupedEntities.set(cat, []);
      groupedEntities.get(cat).push(e);
    }

    const entLines = [];
    for (const [cat, items] of groupedEntities) {
      entLines.push(`#### ${cat} (${items.length})`);
      for (const e of items) entLines.push(`- **${e.name}**${e.context ? ` — ${e.context}` : ''}`);
    }
    const urlLines = jsonData.urls.map((u) => `- [${u.category}] [${u.text}](${u.url})`);

    parts.push([
      `<details class="rx-entities-urls-spoiler">`,
      `<summary>Сущности (${jsonData.entities.length}) и все URL страницы (${jsonData.urls.length}) — развернуть / JSON</summary>`,
      '',
      '### Сущности (Entities)',
      entLines.join('\n') || '- (не обнаружены)',
      '',
      '### Все URL страницы и подстраниц',
      urlLines.join('\n') || '- (нет ссылок)',
      '',
      '### Машиночитаемый JSON (Entities + URLs)',
      '```json',
      JSON.stringify(jsonData, null, 2),
      '```',
      '',
      '</details>'
    ].join('\n'));

    if (Array.isArray(opts.externalSourceLinks) && opts.externalSourceLinks.length) {
      const linkLines = opts.externalSourceLinks.length === 1
        ? [`> - [[${opts.externalSourceLinks[0]}|Полный исходный архив страницы]]`]
        : opts.externalSourceLinks.map((target, idx) => `> - [[${target}|Полный исходный архив страницы (часть ${idx + 1}/${opts.externalSourceLinks.length})]]`);
      parts.push([
        `> [!note] Полный исходный архив страницы (${(record.rawPageMd || '').length} симв., подстраниц: ${(record.subpages || []).length})`,
        ...linkLines
      ].join('\n'));
    } else {
      const subMd = (record.subpages || [])
        .map((sp, i) => `### Подстраница ${i + 1}: ${sp.title || sp.url}\nURL: ${sp.url}\n\n${sp.markdown || ''}`)
        .join('\n\n---\n\n');

      parts.push([
        '<details>',
        `<summary>Полный исходный текст страницы (${(record.rawPageMd || '').length} симв.) и подстраниц (${(record.subpages || []).length})</summary>`,
        '',
        record.rawPageMd || '',
        subMd ? `\n\n---\n\n## Собранные подстраницы\n\n${subMd}` : '',
        '',
        '</details>'
      ].join('\n'));
    }

    return parts.filter(Boolean).join('\n\n');
  }

  function localHm(tsOrIso) {
    const sMod = S();
    if (sMod.formatDateParts) {
      const { hm } = sMod.formatDateParts(tsOrIso ? new Date(tsOrIso).getTime() : Date.now());
      return hm.replace('-', ':');
    }
    return String(tsOrIso || '').slice(11, 16) || '00:00';
  }

  function buildDomainIndex(date, domain, records = []) {
    const lines = [
      '---',
      `title: ${yamlStr(`${domain} — индекс за ${date}`)}`,
      `date: ${date}`,
      `domain: ${yamlStr(domain)}`,
      `pages_count: ${records.length}`,
      'tags:',
      '  - rox-lens',
      '  - domain-index',
      '---',
      '',
      `# ${domain} — посещения за ${date}`,
      ''
    ];
    for (const r of records) {
      const time = localHm(r.updatedAt || r.createdAt);
      const fileName = (r.relPath || '').split('/').pop()?.replace(/\.md$/, '') || r.title;
      lines.push(`- **${time}** (визитов: ${r.visitCount || 1}) · [[${fileName}|${r.title || r.url}]] — [URL](${r.url})`);
      if (r.tldr) lines.push(`  - *TL;DR:* ${r.tldr.replace(/\n+/g, ' ').slice(0, 260)}`);
    }
    return lines.join('\n');
  }

  function buildDailyIndex(date, records = []) {
    const byDomain = new Map();
    for (const r of records) {
      const dom = r.domain || 'unknown';
      if (!byDomain.has(dom)) byDomain.set(dom, []);
      byDomain.get(dom).push(r);
    }
    const lines = [
      '---',
      `title: ${yamlStr(`Дневной индекс Rox Lens — ${date}`)}`,
      `date: ${date}`,
      `total_pages: ${records.length}`,
      `domains_count: ${byDomain.size}`,
      'tags:',
      '  - rox-lens',
      '  - daily-index',
      '---',
      '',
      `# Посещения за ${date} (${records.length} стр., ${byDomain.size} доменов)`,
      ''
    ];
    for (const [dom, list] of byDomain) {
      lines.push(`## ${dom} (${list.length})`);
      for (const r of list) {
        const time = localHm(r.updatedAt || r.createdAt);
        const noteRel = r.relPath ? r.relPath.replace(/\.md$/, '') : r.title;
        lines.push(`- **${time}** (визитов: ${r.visitCount || 1}) · [[${noteRel}|${r.title || r.url}]] ([источник](${r.url}))`);
        if (r.tldr) lines.push(`  - *TL;DR:* ${r.tldr.replace(/\n+/g, ' ').slice(0, 240)}`);
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  function buildDailySummaryNote(date, summaryMd, records = []) {
    return [
      '---',
      `title: ${yamlStr(`Дневное саммари Rox Lens — ${date}`)}`,
      `date: ${date}`,
      `pages_count: ${records.length}`,
      'tags:',
      '  - rox-lens',
      '  - daily-summary',
      '---',
      '',
      `# Саммари дня: ${date}`,
      '',
      toObsidianInline(summaryMd || ''),
      '',
      `> [!note]- Базовый дневной реестр (${records.length} стр.)`,
      toCalloutBody(buildDailyIndex(date, records))
    ].join('\n');
  }

  function buildAtomicNote(idea, meta = {}) {
    const sMod = S();
    const { date } = (sMod.formatDateParts || (() => ({ date: new Date().toISOString().slice(0, 10) })))();
    return [
      '---',
      `title: ${yamlStr(idea.title || 'Атомарная заметка')}`,
      `date: ${date}`,
      `source_url: ${yamlStr(meta.url || '')}`,
      `source_title: ${yamlStr(meta.title || '')}`,
      'tags:',
      '  - rox-lens',
      '  - zettelkasten',
      '---',
      '',
      `# ${idea.title || 'Атомарная заметка'}`,
      '',
      toObsidianInline(idea.body || ''),
      '',
      meta.url ? `> Источник: [${meta.title || meta.url}](${meta.url})` : ''
    ].filter(Boolean).join('\n');
  }

  function getBaseFolder(settings) {
    if (settings.obsidianMode === 'rest') {
      return String(settings.obsidianVaultFolder || 'RoxLens').replace(/^\/+|\/+$/g, '') || 'RoxLens';
    }
    return String(settings.obsidianSubfolder || 'RoxLens-Obsidian').replace(/^\/+|\/+$/g, '') || 'RoxLens-Obsidian';
  }

  function buildDownloadUrl(content) {
    const b64 = S().utf8ToBase64 ? S().utf8ToBase64(content) : btoa(unescape(encodeURIComponent(content)));
    return `data:text/markdown;charset=utf-8;base64,${b64}`;
  }

  const pendingDownloads = [];

  function prunePendingDownloads() {
    const cutoff = Date.now() - 60000;
    while (pendingDownloads.length && pendingDownloads[0].at < cutoff) pendingDownloads.shift();
  }

  function resolvePendingDownloadFilename(item) {
    prunePendingDownloads();
    if (!item || !pendingDownloads.length) return null;
    let idx = pendingDownloads.findIndex((p) => p.id !== null && p.id === item.id);
    if (idx < 0 && item.url) {
      idx = pendingDownloads.findIndex((p) => p.url === item.url);
    }
    const extId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
    if (idx < 0 && extId && item.byExtensionId === extId) {
      idx = 0;
    }
    if (idx < 0) return null;
    const [matched] = pendingDownloads.splice(idx, 1);
    return matched?.filename || null;
  }

  if (typeof chrome !== 'undefined' && chrome.downloads?.onDeterminingFilename) {
    chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
      const targetFilename = resolvePendingDownloadFilename(item);
      if (targetFilename) {
        suggest({ filename: targetFilename, conflictAction: 'overwrite' });
      }
    });
  }

  async function writeObsidianFile(settings, relPathWithoutBase, content) {
    const base = getBaseFolder(settings);
    const fullPath = `${base}/${String(relPathWithoutBase).replace(/^\/+/, '')}`;

    if (settings.obsidianMode === 'rest') {
      const apiBase = String(settings.obsidianApiUrl || 'http://127.0.0.1:27123').replace(/\/+$/, '');
      const encodedPath = fullPath.split('/').map(encodeURIComponent).join('/');
      const headers = { 'Content-Type': 'text/markdown; charset=utf-8' };
      if (settings.obsidianApiKey) headers.Authorization = `Bearer ${settings.obsidianApiKey}`;
      const res = await fetch(`${apiBase}/vault/${encodedPath}`, {
        method: 'PUT',
        headers,
        body: content
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 200);
        throw new Error(`Obsidian REST ${res.status}: ${body}`);
      }
      return { ok: true, mode: 'rest', path: fullPath };
    }

    // Silent Folder Sync via chrome.downloads (+ onDeterminingFilename to prevent Chromium data: URL download.md fallback)
    const filename = S().sanitizeDownloadPath ? S().sanitizeDownloadPath(fullPath) : fullPath;
    const url = buildDownloadUrl(content);
    prunePendingDownloads();
    const pendingEntry = { id: null, url, filename, at: Date.now() };
    pendingDownloads.push(pendingEntry);
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download(
        { url, filename, saveAs: false, conflictAction: 'overwrite' },
        (id) => {
          if (chrome.runtime?.lastError) {
            const idx = pendingDownloads.indexOf(pendingEntry);
            if (idx >= 0) pendingDownloads.splice(idx, 1);
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            pendingEntry.id = id;
            resolve(id);
          }
        }
      );
    });
    return { ok: true, mode: 'downloads', path: filename, downloadId };
  }

  async function savePageToObsidian(settings, payload) {
    const idb = root.RoxLensIDB;
    const sMod = S();
    const { date, hm } = (sMod.formatDateParts || (() => ({ date: new Date().toISOString().slice(0, 10), hm: '00-00' })))(payload.at || Date.now());
    let domain = 'unknown';
    let slugPart = 'page';
    try {
      const u = new URL(payload.url);
      domain = u.hostname || 'unknown';
      slugPart = sMod.slugify ? sMod.slugify(u.pathname + u.search, 56) : 'page';
    } catch { /* ignore */ }

    const defaultRelPath = `${date}/${domain}/${hm}_${slugPart}.md`;
    const recordInput = {
      date,
      domain,
      url: payload.url,
      title: payload.title || payload.url,
      relPath: defaultRelPath,
      contentHash: payload.contentHash || '',
      tldr: payload.tldr || '',
      sections: payload.sections || [],
      glossary: payload.glossary || [],
      entities: payload.entities || [],
      urls: payload.urls || [],
      subpages: payload.subpages || [],
      rawPageMd: payload.rawPageMd || '',
      fullAnalysisMd: payload.fullAnalysisMd || ''
    };

    const stored = idb ? await idb.upsertObsidianRecord(recordInput) : { ...recordInput, visitCount: 1, visits: [{ at: new Date().toISOString(), hash: '' }], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    if (
      settings.obsidianSkipUnchanged &&
      !payload.force &&
      stored._wasExisting &&
      stored._prevContentHash &&
      stored._prevContentHash === payload.contentHash
    ) {
      const mode = settings.obsidianMode || 'downloads';
      const domainRecords = idb ? await idb.getObsidianRecordsByDateDomain(date, domain) : [stored];
      const dailyRecords = idb ? await idb.getObsidianRecordsByDate(date) : [stored];
      await writeObsidianFile(settings, `${date}/${domain}/_Domain_Index.md`, buildDomainIndex(date, domain, domainRecords));
      await writeObsidianFile(settings, `${date}/_Daily_Index.md`, buildDailyIndex(date, dailyRecords));
      return { ok: true, relPath: stored.relPath, fullPath: `${getBaseFolder(settings)}/${stored.relPath}`, visitCount: stored.visitCount, mode, sourceFiles: [], skippedDuplicate: true };
    }

    const maxInlineBytes = Math.max(10_000, Number(settings?.obsidianMaxInlineBytes) || DEFAULT_MAX_INLINE_BYTES);
    let noteMd = buildObsidianNote(stored);
    const sourceFiles = [];

    if (utf8ByteLength(noteMd) > maxInlineBytes) {
      const baseSourceRel = stored.relPath.replace(/\.md$/i, '.source.md');
      const rawArchive = buildRawSourceArchive(stored);
      const externalSourceLinks = [];

      if (settings.obsidianMode === 'rest' || utf8ByteLength(rawArchive) <= maxInlineBytes) {
        await writeObsidianFile(settings, baseSourceRel, rawArchive);
        sourceFiles.push(baseSourceRel);
        externalSourceLinks.push(baseSourceRel.split('/').pop().replace(/\.md$/i, ''));
      } else {
        const bodyChunks = splitUtf8Markdown(formatRawArchiveBody(stored), Math.max(8192, maxInlineBytes - 4096));
        for (let i = 0; i < bodyChunks.length; i++) {
          const partRel = stored.relPath.replace(/\.md$/i, `.source.part${i + 1}.md`);
          const partContent = buildRawSourceArchive(stored, bodyChunks[i], { index: i + 1, total: bodyChunks.length });
          await writeObsidianFile(settings, partRel, partContent);
          sourceFiles.push(partRel);
          externalSourceLinks.push(partRel.split('/').pop().replace(/\.md$/i, ''));
        }
      }

      noteMd = buildObsidianNote(stored, { externalSourceLinks });
    }

    const noteRes = await writeObsidianFile(settings, stored.relPath, noteMd);

    const domainRecords = idb ? await idb.getObsidianRecordsByDateDomain(date, domain) : [stored];
    const dailyRecords = idb ? await idb.getObsidianRecordsByDate(date) : [stored];

    await writeObsidianFile(settings, `${date}/${domain}/_Domain_Index.md`, buildDomainIndex(date, domain, domainRecords));
    await writeObsidianFile(settings, `${date}/_Daily_Index.md`, buildDailyIndex(date, dailyRecords));

    return { ok: true, relPath: stored.relPath, fullPath: noteRes.path, visitCount: stored.visitCount, mode: noteRes.mode, downloadId: noteRes.downloadId, sourceFiles };
  }

  async function appendChatToObsidian(settings, { url, title = '', qaPairs = [] } = {}) {
    const idb = root.RoxLensIDB;
    const sMod = S();
    const { date } = (sMod.formatDateParts || (() => ({ date: new Date().toISOString().slice(0, 10) })))();
    if (!qaPairs.length) return { ok: false, error: 'Нет сообщений для сохранения' };
    let updated = idb ? await idb.appendObsidianChat(date, url, qaPairs) : null;
    if (!updated) {
      await savePageToObsidian(settings, { url, title, force: true });
      updated = idb ? await idb.appendObsidianChat(date, url, qaPairs) : null;
    }
    if (!updated) return { ok: false, error: 'Запись страницы не найдена' };
    const noteMd = buildObsidianNote(updated);
    const res = await writeObsidianFile(settings, updated.relPath, noteMd);
    return { ok: true, relPath: updated.relPath, fullPath: res.path, mode: res.mode, downloadId: res.downloadId };
  }

  async function saveAtomicToObsidian(settings, idea, meta = {}) {
    const sMod = S();
    const { date } = sMod.formatDateParts ? sMod.formatDateParts() : { date: new Date().toISOString().slice(0, 10) };
    const slug = sMod.slugify ? sMod.slugify(idea.title || 'note', 56) : 'note';
    const relPath = `Zettelkasten/${date}_${slug}.md`;
    const content = buildAtomicNote(idea, meta);
    const res = await writeObsidianFile(settings, relPath, content);
    return { ok: true, relPath, fullPath: res.path, mode: res.mode };
  }

  root.RoxLensObsidian = {
    DEFAULT_MAX_INLINE_BYTES,
    utf8ByteLength,
    toObsidianInline,
    buildObsidianNote,
    buildRawSourceArchive,
    splitUtf8Markdown,
    buildDomainIndex,
    buildDailyIndex,
    buildDailySummaryNote,
    buildAtomicNote,
    buildDownloadUrl,
    getBaseFolder,
    resolvePendingDownloadFilename,
    pendingDownloads,
    writeObsidianFile,
    savePageToObsidian,
    saveAtomicToObsidian,
    appendChatToObsidian
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
