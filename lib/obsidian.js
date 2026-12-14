// Obsidian Vault automatic sync, daily/domain index builders, Zettelkasten atomic notes, and formatting converters.
(function (root) {
  'use strict';

  function S() {
    return root.RoxLensShared || {};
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

  function toCalloutBody(mdText) {
    const lines = toObsidianInline(mdText || '').replace(/\r/g, '').split('\n');
    return lines.map((l) => (l.trim() ? `> ${l}` : '>')).join('\n');
  }

  function buildGlossaryObsidianSection(glossary = []) {
    if (!glossary.length) return '';
    const lines = ['> [!info] Термины и разбор (правая колонка)'];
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

  function buildObsidianNote(record) {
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
    if (secs[0]) parts.push(`> [!abstract] Главное, Архитектура и Следствия\n${toCalloutBody(secs[0])}`);
    if (secs[1]) parts.push(`> [!question] Вопросы и ответы (Q&A)\n${toCalloutBody(secs[1])}`);
    if (secs[2]) parts.push(`> [!tip] Применение в проекте, Zettelkasten, Правила для агента и Памятка\n${toCalloutBody(secs[2])}`);
    if (secs[3]) parts.push(`> [!example] Что нового и Контент-пакет (X, Telegram, Блог)\n${toCalloutBody(secs[3])}`);

    const glossSection = buildGlossaryObsidianSection(record.glossary || []);
    if (glossSection) parts.push(glossSection);
    else if (secs[4]) parts.push(`> [!info] Термины и разбор (правая колонка)\n${toCalloutBody(secs[4])}`);

    if (!secs.length && record.fullAnalysisMd) {
      parts.push(toObsidianInline(record.fullAnalysisMd));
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

    return parts.filter(Boolean).join('\n\n');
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
      const time = String(r.updatedAt || r.createdAt || '').slice(11, 16) || '00:00';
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
        const time = String(r.updatedAt || r.createdAt || '').slice(11, 16) || '00:00';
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

    // Silent Folder Sync via chrome.downloads
    const filename = S().sanitizeDownloadPath ? S().sanitizeDownloadPath(fullPath) : fullPath;
    const url = buildDownloadUrl(content);
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download(
        { url, filename, saveAs: false, conflictAction: 'overwrite' },
        (id) => {
          if (chrome.runtime?.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(id);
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
    const noteMd = buildObsidianNote(stored);
    const noteRes = await writeObsidianFile(settings, stored.relPath, noteMd);

    const domainRecords = idb ? await idb.getObsidianRecordsByDateDomain(date, domain) : [stored];
    const dailyRecords = idb ? await idb.getObsidianRecordsByDate(date) : [stored];

    await writeObsidianFile(settings, `${date}/${domain}/_Domain_Index.md`, buildDomainIndex(date, domain, domainRecords));
    await writeObsidianFile(settings, `${date}/_Daily_Index.md`, buildDailyIndex(date, dailyRecords));

    return { ok: true, relPath: stored.relPath, fullPath: noteRes.path, visitCount: stored.visitCount, mode: noteRes.mode };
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
    toObsidianInline,
    buildObsidianNote,
    buildDomainIndex,
    buildDailyIndex,
    buildDailySummaryNote,
    buildAtomicNote,
    buildDownloadUrl,
    getBaseFolder,
    writeObsidianFile,
    savePageToObsidian,
    saveAtomicToObsidian
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
