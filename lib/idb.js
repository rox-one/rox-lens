// IndexedDB storage wrapper for Rox Lens (100% raw pages, subpage cache, full audit log, Obsidian records).
(function (root) {
  'use strict';

  const DB_NAME = 'RoxLensDB';
  const DB_VERSION = 2;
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
    return next;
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
    putBlob,
    getBlob,
    deleteBlob,
    clearBlobs
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
