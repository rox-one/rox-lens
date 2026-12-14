// IndexedDB storage wrapper for Rox Lens (100% raw pages, subpage cache, full audit log, Obsidian records).
(function (root) {
  'use strict';

  const DB_NAME = 'RoxLensDB';
  const DB_VERSION = 3;
  const SUBPAGE_TTL_MS = 24 * 60 * 60 * 1000;

  let dbPromise = null;

  function openDB() {
    if (typeof location !== 'undefined' && /^https?:$/i.test(location.protocol || '')) {
      return Promise.reject(new Error('RoxLensIDB must only run in chrome-extension:// origin'));
    }
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('pages')) {
          const pages = db.createObjectStore('pages', { keyPath: 'url' });
          pages.createIndex('byUpdatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('subpages')) {
          const sub = db.createObjectStore('subpages', { keyPath: 'url' });
          sub.createIndex('byFetchedAt', 'fetchedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('auditLog')) {
          const audit = db.createObjectStore('auditLog', { keyPath: 'id' });
          audit.createIndex('byAt', 'at', { unique: false });
          audit.createIndex('byDate', 'date', { unique: false });
        }
        if (!db.objectStoreNames.contains('obsidianRecords')) {
          const obs = db.createObjectStore('obsidianRecords', { keyPath: 'key' });
          obs.createIndex('byDate', 'date', { unique: false });
          obs.createIndex('byDateDomain', ['date', 'domain'], { unique: false });
        }
        if (!db.objectStoreNames.contains('outboxBlobs')) {
          db.createObjectStore('outboxBlobs', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('pageSummaries')) {
          const ps = db.createObjectStore('pageSummaries', { keyPath: 'url' });
          ps.createIndex('bySavedAt', 'savedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    });
    return dbPromise;
  }

  function reqAsPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function savePage(record) {
    if (!record?.url) return null;
    const db = await openDB();
    const tx = db.transaction('pages', 'readwrite');
    const store = tx.objectStore('pages');
    const now = Date.now();
    const payload = { ...record, updatedAt: now };
    await reqAsPromise(store.put(payload));
    return payload;
  }

  async function getPage(url) {
    if (!url) return null;
    const db = await openDB();
    const tx = db.transaction('pages', 'readonly');
    return reqAsPromise(tx.objectStore('pages').get(url));
  }

  async function getSubpages(urls = [], ttlMs = SUBPAGE_TTL_MS) {
    if (!Array.isArray(urls) || !urls.length) return {};
    const db = await openDB();
    const tx = db.transaction('subpages', 'readonly');
    const store = tx.objectStore('subpages');
    const now = Date.now();
    const out = {};
    await Promise.all(urls.map(async (u) => {
      try {
        const rec = await reqAsPromise(store.get(u));
        if (rec && now - (rec.fetchedAt || 0) <= ttlMs) out[u] = rec;
      } catch { /* ignore */ }
    }));
    return out;
  }

  async function putSubpage(record) {
    if (!record?.url) return null;
    const db = await openDB();
    const tx = db.transaction('subpages', 'readwrite');
    const payload = { ...record, fetchedAt: record.fetchedAt || Date.now() };
    await reqAsPromise(tx.objectStore('subpages').put(payload));
    return payload;
  }

  async function appendAudit(entry) {
    const db = await openDB();
    const tx = db.transaction('auditLog', 'readwrite');
    const now = entry?.at || Date.now();
    const date = entry?.date || new Date(now).toISOString().slice(0, 10);
    const payload = {
      id: entry?.id || crypto.randomUUID(),
      at: now,
      date,
      ...entry
    };
    await reqAsPromise(tx.objectStore('auditLog').put(payload));
    return payload;
  }

  async function getAllAudit() {
    const db = await openDB();
    const tx = db.transaction('auditLog', 'readonly');
    const all = await reqAsPromise(tx.objectStore('auditLog').getAll());
    return (all || []).sort((a, b) => (b.at || 0) - (a.at || 0));
  }

  async function clearAudit() {
    const db = await openDB();
    const tx = db.transaction('auditLog', 'readwrite');
    await reqAsPromise(tx.objectStore('auditLog').clear());
    return true;
  }

  async function upsertObsidianRecord(record) {
    const db = await openDB();
    const tx = db.transaction('obsidianRecords', 'readwrite');
    const store = tx.objectStore('obsidianRecords');
    const key = `${record.date}|${record.url}`;
    const existing = await reqAsPromise(store.get(key));
    const nowIso = new Date().toISOString();
    let next;
    if (existing) {
      const visits = Array.isArray(existing.visits) ? [...existing.visits] : [];
      visits.push({ at: nowIso, hash: record.contentHash || '' });
      next = {
        ...existing,
        ...record,
        key,
        relPath: existing.relPath || record.relPath,
        createdAt: existing.createdAt || nowIso,
        updatedAt: nowIso,
        visitCount: (existing.visitCount || 1) + 1,
        visits
      };
    } else {
      next = {
        ...record,
        key,
        createdAt: nowIso,
        updatedAt: nowIso,
        visitCount: 1,
        visits: [{ at: nowIso, hash: record.contentHash || '' }]
      };
    }
    await reqAsPromise(store.put(next));
    return { ...next, _prevContentHash: existing?.contentHash || '', _wasExisting: !!existing };
  }

  async function savePageSummary(record) {
    if (!record?.url) return null;
    const db = await openDB();
    const tx = db.transaction('pageSummaries', 'readwrite');
    const payload = { ...record, savedAt: record.savedAt || Date.now() };
    await reqAsPromise(tx.objectStore('pageSummaries').put(payload));
    return payload;
  }

  async function getPageSummary(url) {
    if (!url) return null;
    const db = await openDB();
    const tx = db.transaction('pageSummaries', 'readonly');
    return reqAsPromise(tx.objectStore('pageSummaries').get(url));
  }

  async function appendObsidianChat(date, url, qaPairs = []) {
    if (!url || !qaPairs.length) return null;
    const db = await openDB();
    const tx = db.transaction('obsidianRecords', 'readwrite');
    const store = tx.objectStore('obsidianRecords');
    const key = `${date}|${url}`;
    const existing = await reqAsPromise(store.get(key));
    if (!existing) return null;
    const chatLog = [...(existing.chatLog || []), ...qaPairs];
    const next = { ...existing, chatLog, updatedAt: new Date().toISOString() };
    await reqAsPromise(store.put(next));
    return next;
  }

  async function searchKnowledgeBase(query = '', limit = 40) {
    const db = await openDB();
    const q = String(query || '').trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    const byUrl = new Map();

    const [sums, obs, pages] = await Promise.all([
      reqAsPromise(db.transaction('pageSummaries', 'readonly').objectStore('pageSummaries').getAll()),
      reqAsPromise(db.transaction('obsidianRecords', 'readonly').objectStore('obsidianRecords').getAll()),
      reqAsPromise(db.transaction('pages', 'readonly').objectStore('pages').getAll())
    ]);

    for (const s of sums || []) {
      byUrl.set(s.url, {
        url: s.url,
        title: s.title || s.url,
        domain: (() => { try { return new URL(s.url).hostname; } catch { return ''; } })(),
        tldr: (s.sections?.[0] || '').split('\n').find((l) => l.trim() && !/^#/.test(l.trim())) || '',
        entities: s.entities || [],
        glossary: s.glossary || [],
        subpagesCount: s.subpagesCount || 0,
        savedAt: s.savedAt || 0,
        hasSummary: true
      });
    }
    for (const o of obs || []) {
      const prev = byUrl.get(o.url) || { url: o.url };
      byUrl.set(o.url, {
        ...prev,
        title: o.title || prev.title || o.url,
        domain: o.domain || prev.domain || '',
        tldr: prev.tldr || o.tldr || '',
        entities: prev.entities?.length ? prev.entities : (o.entities || []),
        glossary: prev.glossary?.length ? prev.glossary : (o.glossary || []),
        visitCount: o.visitCount || 1,
        savedAt: Math.max(prev.savedAt || 0, Date.parse(o.updatedAt || '') || 0),
        date: o.date
      });
    }
    for (const p of pages || []) {
      const prev = byUrl.get(p.url) || { url: p.url };
      byUrl.set(p.url, {
        ...prev,
        title: prev.title || p.title || p.url,
        domain: prev.domain || (() => { try { return new URL(p.url).hostname; } catch { return ''; } })(),
        markdownSnippet: (p.markdown || '').slice(0, 600),
        savedAt: Math.max(prev.savedAt || 0, p.updatedAt || 0)
      });
    }

    const hits = [];
    for (const item of byUrl.values()) {
      const hay = [
        item.title,
        item.url,
        item.domain,
        item.tldr,
        item.markdownSnippet,
        ...(item.entities || []).map((e) => `${e.name} ${e.context || ''}`),
        ...(item.glossary || []).map((g) => `${g.term} ${g.what || ''}`)
      ].filter(Boolean).join(' ').toLowerCase();
      if (!terms.length || terms.every((t) => hay.includes(t))) {
        let score = item.hasSummary ? 5 : 1;
        for (const t of terms) {
          if ((item.title || '').toLowerCase().includes(t)) score += 6;
          if ((item.tldr || '').toLowerCase().includes(t)) score += 4;
        }
        const rawPreviewSrc = String(item.tldr || item.markdownSnippet || '').replace(/\s+/g, ' ').trim();
        let snippet = rawPreviewSrc.slice(0, 140);
        if (terms.length && rawPreviewSrc) {
          const hitTerm = terms.find((t) => rawPreviewSrc.toLowerCase().includes(t));
          if (hitTerm) {
            const pos = rawPreviewSrc.toLowerCase().indexOf(hitTerm);
            const start = Math.max(0, pos - 40);
            snippet = (start > 0 ? '…' : '') + rawPreviewSrc.slice(start, start + 140);
          }
        }
        hits.push({ ...item, snippet, score });
      }
    }
    hits.sort((a, b) => b.score - a.score || (b.savedAt || 0) - (a.savedAt || 0));
    return hits.slice(0, limit);
  }

  async function findRelatedKnowledge(currentUrl = '', seedText = '', limit = 4) {
    const db = await openDB();
    const sMod = root.RoxLensShared || {};
    const tokenizeFn = sMod.tokenize || ((t) => String(t || '').toLowerCase().split(/[^a-z0-9а-яё_-]+/i).filter((w) => w.length >= 3));
    const stemFn = sMod.stemToken || ((w) => w);
    const seedTokens = [];
    const seenStems = new Set();
    for (const tok of tokenizeFn(String(seedText || '').slice(0, 4500))) {
      const st = stemFn(tok);
      if (st.length < 3 || seenStems.has(st)) continue;
      seenStems.add(st);
      seedTokens.push({ raw: tok.toLowerCase(), stem: st });
      if (seedTokens.length >= 28) break;
    }
    if (!seedTokens.length) return [];

    const byUrl = new Map();
    const [sums, obs] = await Promise.all([
      reqAsPromise(db.transaction('pageSummaries', 'readonly').objectStore('pageSummaries').getAll()),
      reqAsPromise(db.transaction('obsidianRecords', 'readonly').objectStore('obsidianRecords').getAll())
    ]);
    for (const s of sums || []) {
      if (!s?.url || s.url === currentUrl) continue;
      byUrl.set(s.url, {
        url: s.url,
        title: s.title || s.url,
        domain: (() => { try { return new URL(s.url).hostname; } catch { return ''; } })(),
        tldr: (s.sections?.[0] || '').split('\n').find((l) => l.trim() && !/^#/.test(l.trim())) || '',
        entities: s.entities || [],
        glossary: s.glossary || [],
        savedAt: s.savedAt || 0
      });
    }
    for (const o of obs || []) {
      if (!o?.url || o.url === currentUrl) continue;
      const prev = byUrl.get(o.url) || { url: o.url, domain: o.domain || '' };
      byUrl.set(o.url, {
        ...prev,
        title: prev.title || o.title || o.url,
        tldr: prev.tldr || o.tldr || '',
        entities: prev.entities?.length ? prev.entities : (o.entities || []),
        glossary: prev.glossary?.length ? prev.glossary : (o.glossary || []),
        savedAt: Math.max(prev.savedAt || 0, Date.parse(o.updatedAt || '') || 0)
      });
    }

    const out = [];
    for (const item of byUrl.values()) {
      const titleStems = new Set(tokenizeFn(item.title).map(stemFn));
      const entStems = new Set(tokenizeFn((item.entities || []).map((e) => e.name).join(' ')).map(stemFn));
      const glossStems = new Set(tokenizeFn((item.glossary || []).map((g) => g.term).join(' ')).map(stemFn));
      const tldrStems = new Set(tokenizeFn(item.tldr).map(stemFn));

      let score = 0;
      const sharedTerms = [];
      for (const { raw, stem } of seedTokens) {
        let w = 0;
        if (titleStems.has(stem)) w += 5;
        if (entStems.has(stem)) w += 3;
        if (glossStems.has(stem)) w += 3;
        if (tldrStems.has(stem)) w += 2;
        if (w > 0) {
          score += w;
          if (sharedTerms.length < 5) sharedTerms.push(raw);
        }
      }
      if (score >= 4) out.push({ url: item.url, title: item.title, domain: item.domain, tldr: item.tldr, sharedTerms, score, savedAt: item.savedAt });
    }
    out.sort((a, b) => b.score - a.score || (b.savedAt || 0) - (a.savedAt || 0));
    return out.slice(0, limit);
  }

  async function exportAuditNDJSON({ maxItems = 5000 } = {}) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const lines = [];
      const tx = db.transaction('auditLog', 'readonly');
      const idx = tx.objectStore('auditLog').index('byAt');
      const req = idx.openCursor(null, 'prev');
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor || lines.length >= maxItems) return resolve({ ndjson: lines.join('\n'), count: lines.length });
        lines.push(JSON.stringify(cursor.value));
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function pruneOldData({ subpageTtlMs = 7 * 86400000, auditRetentionDays = 90, blobTtlMs = 3 * 86400000 } = {}) {
    const db = await openDB();
    const now = Date.now();
    const pruneStore = (storeName, cutoff) => new Promise((resolve) => {
      let deleted = 0;
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor) return;
        const ts = cursor.value.fetchedAt || cursor.value.at || 0;
        if (ts && ts < cutoff) { cursor.delete(); deleted++; }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => resolve(deleted);
    });
    const [deletedSubpages, deletedAudit, deletedBlobs] = await Promise.all([
      pruneStore('subpages', now - Math.max(60000, subpageTtlMs)),
      pruneStore('auditLog', now - Math.max(1, Number(auditRetentionDays) || 90) * 86400000),
      pruneStore('outboxBlobs', now - Math.max(60000, blobTtlMs))
    ]);
    return {
      removed: { subpages: deletedSubpages, auditLog: deletedAudit, outboxBlobs: deletedBlobs },
      deletedSubpages, deletedAudit, deletedBlobs
    };
  }

  async function getStorageStats() {
    const db = await openDB();
    const count = (name) => reqAsPromise(db.transaction(name, 'readonly').objectStore(name).count());
    const [pages, subpages, auditLog, obsidianRecords, pageSummaries, outboxBlobs] = await Promise.all([
      count('pages'), count('subpages'), count('auditLog'), count('obsidianRecords'), count('pageSummaries'), count('outboxBlobs')
    ]);
    let usageBytes = 0;
    let quotaBytes = 0;
    try {
      const est = await navigator.storage?.estimate?.();
      usageBytes = est?.usage || 0;
      quotaBytes = est?.quota || 0;
    } catch { /* ignore */ }
    return { pages, subpages, auditLog, obsidianRecords, pageSummaries, outboxBlobs, usageBytes, quotaBytes };
  }

  async function getObsidianRecordsByDate(date) {
    const db = await openDB();
    const tx = db.transaction('obsidianRecords', 'readonly');
    const idx = tx.objectStore('obsidianRecords').index('byDate');
    const list = await reqAsPromise(idx.getAll(date));
    return (list || []).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }

  async function getObsidianRecordsByDateDomain(date, domain) {
    const db = await openDB();
    const tx = db.transaction('obsidianRecords', 'readonly');
    const idx = tx.objectStore('obsidianRecords').index('byDateDomain');
    const list = await reqAsPromise(idx.getAll([date, domain]));
    return (list || []).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }

  async function putBlob(id, text) {
    if (!id) return null;
    const db = await openDB();
    const tx = db.transaction('outboxBlobs', 'readwrite');
    await reqAsPromise(tx.objectStore('outboxBlobs').put({ id, text: String(text || ''), at: Date.now() }));
    return id;
  }

  async function getBlob(id) {
    if (!id) return '';
    const db = await openDB();
    const tx = db.transaction('outboxBlobs', 'readonly');
    const rec = await reqAsPromise(tx.objectStore('outboxBlobs').get(id));
    return rec?.text || '';
  }

  async function deleteBlob(id) {
    if (!id) return;
    const db = await openDB();
    const tx = db.transaction('outboxBlobs', 'readwrite');
    await reqAsPromise(tx.objectStore('outboxBlobs').delete(id));
  }

  async function clearBlobs() {
    const db = await openDB();
    const tx = db.transaction('outboxBlobs', 'readwrite');
    await reqAsPromise(tx.objectStore('outboxBlobs').clear());
  }

  root.RoxLensIDB = {
    openDB,
    savePage,
    getPage,
    getSubpages,
    putSubpage,
    appendAudit,
    getAllAudit,
    clearAudit,
    upsertObsidianRecord,
    getObsidianRecordsByDate,
    getObsidianRecordsByDateDomain,
    appendObsidianChat,
    savePageSummary,
    getPageSummary,
    searchKnowledgeBase,
    findRelatedKnowledge,
    exportAuditNDJSON,
    pruneOldData,
    getStorageStats,
    putBlob,
    getBlob,
    deleteBlob,
    clearBlobs
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
