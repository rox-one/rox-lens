// Rox Lens background service worker: 5-stream parallel LLM orchestration, zero-truncation Slack outbox,
// IndexedDB full audit log & page cache, and automatic Obsidian vault sync.

importScripts('lib/shared.js', 'lib/idb.js', 'lib/obsidian.js');

const S = globalThis.RoxLensShared;
const IDB = globalThis.RoxLensIDB;
const OBS = globalThis.RoxLensObsidian;

// Content scripts run inside web pages; keep keys, tokens and highlights out of their reach.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

// ============ SETTINGS ============
const DEFAULTS = S.DEFAULTS;
const WIDTH_MIN = S.WIDTH_MIN;
const WIDTH_MAX = S.WIDTH_MAX;

let localDefaults = null;
async function getLocalDefaults() {
  if (localDefaults) return localDefaults;
  try {
    const res = await fetch(chrome.runtime.getURL('defaults.local.json'));
    localDefaults = res.ok ? await res.json() : {};
  } catch { localDefaults = {}; }
  return localDefaults;
}

async function getDefaults() {
  return { ...DEFAULTS, ...(await getLocalDefaults()) };
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const stored = { ...(settings || {}) };
  let migrated = false;
  if (settings && !(Number(stored.uiLayoutVersion) >= 2)) {
    if (stored.width === 580) { stored.width = DEFAULTS.width; migrated = true; }
    if (stored.mainPt === 10) { stored.mainPt = DEFAULTS.mainPt; migrated = true; }
    if (stored.sidePt === 8) { stored.sidePt = DEFAULTS.sidePt; migrated = true; }
    if (stored.maxParallelStreams === 5) { stored.maxParallelStreams = DEFAULTS.maxParallelStreams; migrated = true; }
    stored.uiLayoutVersion = 2;
  }
  const local = await getLocalDefaults();
  if (!stored.apiKey) delete stored.apiKey;
  const merged = { ...DEFAULTS, ...local, ...stored };
  if (!stored.apiKey) {
    const src = local.apiKey ? local : DEFAULTS;
    if (src.apiKey && merged.baseUrl !== src.baseUrl) merged.apiKey = '';
  }
  if (migrated) {
    chrome.storage.local.set({ settings: { ...settings, ...stored } }).catch(() => {});
  }
  return merged;
}

// ============ PROMPTS ============
const FORMATTING_GUIDE = S.FORMATTING_GUIDE;
const MODES = S.MODES;
const OWNERSHIP = S.OWNERSHIP;
const ASK_CARD_MAX = 24000;
const ASK_QUESTION_MAX = 4000;

function formatChatHistory(history = []) {
  if (!Array.isArray(history) || !history.length) return '';
  return history
    .slice(-10)
    .map((h) => `${h.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${String(h.text || '').slice(0, 4000)}`)
    .join('\n\n');
}

function pickModel(s, req, sectionIndex) {
  const fast = String(s.fastModel || '').trim();
  if (!fast) return s.model;
  if (req?.speculative || (req?.mode === 'quick' && req?.prefetch)) return fast;
  if (req?.mode === 'page' && (sectionIndex === 1 || sectionIndex === 3 || sectionIndex === 4)) return fast;
  return s.model;
}

function buildMessages(s, req, sectionIndex) {
  const mode = MODES[req.mode];
  const [title, task] = mode.sections[sectionIndex];
  const others = mode.sections.filter((_, i) => i !== sectionIndex).map(([t]) => t).filter(Boolean);
  const lang = s.language === 'auto'
    ? (req.mode === 'ask'
        ? 'Пиши на языке <question>; термины — в оригинале с переводом в скобках.'
        : 'Пиши на языке <selected_text>/<page_bundle> (первые 500 символов определяют язык); смешанный текст — на языке большинства.')
    : `Пиши только на языке: ${s.language === 'Russian' ? 'русский' : s.language}. Термины и имена собственные можно оставлять в оригинале.`;

  const scope = title
    ? `Ты пишешь ТОЛЬКО раздел «${title}». Твой раздел владеет: ${OWNERSHIP[req.mode]?.[sectionIndex] || 'своей темой'}. Факты из чужих зон (${others.join('; ')}) не повторяй — ссылайся («см. «${others[0]}»») или опускай. Начинай сразу с содержания, без заголовка.`
    : '';

  const max = Math.max(4000, Number(s.maxContextChars) || DEFAULTS.maxContextChars);
  const sumMax = Math.min(max, Math.max(8000, Number(s.summaryContextChars) || DEFAULTS.summaryContextChars));
  const parts = [`Страница: ${req.page?.title || ''}`, `URL: ${req.page?.url || ''}`];

  if (req.mode === 'page' || req.mode === 'ask' || req.mode === 'overview') {
    const kind = req.pageKind || S.detectPageKind?.(req.page?.url, req.page?.title, req.bundle?.mainPage?.markdown || req.selection || '');
    const lens = kind && S.PAGE_LENS_DIRECTIVES?.[kind];
    if (lens) parts.push(`<page_lens>\n${lens}\n</page_lens>`);
    if (req.relatedKnowledge?.length && S.formatRelatedKnowledge) {
      const rel = S.formatRelatedKnowledge(req.relatedKnowledge);
      if (rel) parts.push(rel);
    }
  }

  if (req.mode === 'adopt' || req.mode === 'page') {
    parts.push(`<reader_profile>\n${(s.profile || '').trim() || '(не заполнен)'}\n</reader_profile>`);
  }

  if (req.mode === 'ask') {
    const bundle = req.bundle || {
      mainPage: { title: req.page?.title || '', url: req.page?.url || '', markdown: String(req.context || '') },
      subpages: []
    };
    const bundleText = S.buildChatContext(bundle, req.selection, max);
    if (bundleText) parts.push(`<page_bundle>\n${bundleText}\n</page_bundle>`);
    if (req.pageSummary) parts.push(`<page_summary>\n${String(req.pageSummary).slice(0, 60000)}\n</page_summary>`);
    const hist = formatChatHistory(req.chatHistory);
    if (hist) parts.push(`<chat_history>\n${hist}\n</chat_history>`);
    if (req.pinnedCard && req.card) {
      parts.push(`<pinned_card>\n${String(req.card).slice(0, ASK_CARD_MAX)}\n</pinned_card>`);
    } else if (req.card) {
      parts.push(`<card>\n${String(req.card).slice(0, ASK_CARD_MAX)}\n</card>`);
    } else {
      parts.push('<card>\n(нет предыдущей карточки)\n</card>');
    }
    parts.push(`<question>\n${String(req.selection || '').slice(0, ASK_QUESTION_MAX)}\n</question>`);
  } else if (req.mode === 'page') {
    const bundle = req.bundle || {
      mainPage: { title: req.page?.title || '', url: req.page?.url || '', markdown: String(req.selection || '') },
      subpages: []
    };
    const pageBundleText = S.buildPageContext(bundle, sumMax);
    parts.push(`<page_bundle>\n${pageBundleText}\n</page_bundle>`);
  } else if (req.mode === 'daily') {
    parts.push(`<daily_index>\n${String(req.selection || '').slice(0, max)}\n</daily_index>`);
  } else if (req.mode === 'overview' && !req.context && req.bundle?.subpages?.length) {
    parts.push(`<page_bundle>\n${S.buildPageContext(req.bundle, sumMax)}\n</page_bundle>`);
  } else {
    if (req.context && req.context !== req.selection) {
      parts.push(`<surrounding_text>\n${String(req.context).slice(0, Math.min(16000, max))}\n</surrounding_text>`);
    }
    parts.push(`<selected_text>\n${String(req.selection || '').slice(0, max)}\n</selected_text>`);
  }

  // Shared 3-message structure for multi-section modes keeps system + document prefix
  // byte-identical across parallel threads so providers can reuse KV prompt cache.
  if (mode.sections.length > 1) {
    return [
      { role: 'system', content: `${FORMATTING_GUIDE}\n${lang}\n\nРаботай строго с опорой на <page_bundle>/<selected_text> ниже; далее отдельным сообщением указана твоя секция и контракт вывода.` },
      { role: 'user', content: parts.join('\n\n') },
      { role: 'user', content: `${scope}\n\n${task}` }
    ];
  }

  return [
    { role: 'system', content: `${FORMATTING_GUIDE}\n${lang}\n\n${scope}\n\n${task}` },
    { role: 'user', content: parts.join('\n\n') }
  ];
}

function cleanSection(text, title) {
  let t = text.replace(/^\s+/, '');
  const want = String(title || '').trim();
  for (let i = 0; i < 2; i++) {
    const m = t.match(/^(\s*#{1,6}\s+(.+?)|(\*\*)\s*(.+?)\s*\3:?\s*|([^:\n]{1,60}):)\s*(?:\n+|$)/);
    if (!m) break;
    const isHash = /^\s*#{1,6}\s+/.test(m[0]);
    const inner = (m[2] ?? m[4] ?? m[5] ?? '').trim().replace(/:+$/, '').trim();
    if (!(isHash || (want && (inner === want || (inner.length > 4 && want.startsWith(inner)))))) break;
    const next = t.slice(m[0].length).replace(/^\s+/, '');
    if (!next.trim()) break;
    t = next;
  }
  return t;
}

const stripThink = (t) => t.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/^\s+/, '');
const sleep = (ms, signal) => new Promise((ok, no) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('Aborted', 'AbortError')); }, { once: true });
});

// ============ LLM ============
function isLocalBaseUrl(rawUrl) {
  try {
    const h = new URL(String(rawUrl || '')).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch {
    return false;
  }
}

const SSE_CHUNK_IDLE_MS = 45000;

async function readWithIdleTimeout(reader, signal, timeoutMs = SSE_CHUNK_IDLE_MS) {
  let timer = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reader.cancel().catch(() => {});
          reject(new Error(`SSE stream stalled (${Math.round(timeoutMs / 1000)}s without chunks)`));
        }, timeoutMs);
        signal?.addEventListener('abort', () => {
          if (timer) clearTimeout(timer);
        }, { once: true });
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let lastActiveTabId = null;
chrome.tabs?.onActivated?.addListener((info) => { lastActiveTabId = info?.tabId ?? null; });

const llmScheduler = (() => {
  const queue = [];
  let active = 0;
  let peakActive = 0;
  let globalLimit = DEFAULTS.maxParallelStreams || 6;
  let aimdLimit = null;
  let successStreak = 0;
  let cooldownUntil = 0;
  let cooldownTimer = null;

  const effectiveLimit = () => {
    const base = Math.max(1, Math.min(12, globalLimit));
    return aimdLimit !== null ? Math.max(1, Math.min(base, aimdLimit)) : base;
  };

  const effPriority = (entry) => {
    if (entry.tabId == null || lastActiveTabId == null) return entry.priority;
    return entry.priority + (entry.tabId === lastActiveTabId ? -0.5 : 0.5);
  };

  const pump = () => {
    if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
    const now = Date.now();
    if (now < cooldownUntil && queue.length) {
      cooldownTimer = setTimeout(() => { cooldownTimer = null; pump(); }, Math.max(50, cooldownUntil - now));
      return;
    }
    for (let k = queue.length - 1; k >= 0; k--) {
      if (queue[k].signal?.aborted) {
        const [dead] = queue.splice(k, 1);
        dead.reject(new DOMException('Aborted', 'AbortError'));
      }
    }
    queue.sort((a, b) => (effPriority(a) - effPriority(b)) || (a.seq - b.seq));
    while (active < effectiveLimit() && queue.length) {
      const task = queue.shift();
      if (task.signal?.aborted) {
        task.reject(new DOMException('Aborted', 'AbortError'));
        continue;
      }
      active++;
      if (active > peakActive) peakActive = active;
      Promise.resolve()
        .then(() => task.fn())
        .then(task.resolve, task.reject)
        .finally(() => {
          active = Math.max(0, active - 1);
          pump();
        });
    }
  };

  let seqCounter = 0;
  return {
    schedule(fn, { priority = 1, maxConc = 6, tabId = null, signal } = {}) {
      if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
      if (Number.isFinite(Number(maxConc))) globalLimit = Math.max(1, Math.min(12, Number(maxConc)));
      return new Promise((resolve, reject) => {
        const entry = { fn, priority, tabId, seq: ++seqCounter, signal, resolve, reject };
        if (signal) {
          signal.addEventListener('abort', () => {
            const idx = queue.indexOf(entry);
            if (idx >= 0) {
              queue.splice(idx, 1);
              reject(new DOMException('Aborted', 'AbortError'));
            }
          }, { once: true });
        }
        queue.push(entry);
        pump();
      });
    },
    noteRateLimit(waitSec = 2) {
      const ms = Math.min(10000, Math.max(500, Number(waitSec) * 1000 || 2000));
      const base = Math.max(1, Math.min(12, globalLimit));
      const current = aimdLimit !== null ? aimdLimit : base;
      aimdLimit = Math.max(1, Math.floor(current / 2));
      successStreak = 0;
      cooldownUntil = Math.max(cooldownUntil, Date.now() + Math.min(2500, ms));
    },
    noteSuccess() {
      const base = Math.max(1, Math.min(12, globalLimit));
      if (aimdLimit === null || aimdLimit >= base) { aimdLimit = null; successStreak = 0; return; }
      successStreak++;
      if (successStreak >= 2) {
        successStreak = 0;
        aimdLimit = Math.min(base, aimdLimit + 1);
        if (aimdLimit >= base) aimdLimit = null;
      }
    },
    resetPeak() { peakActive = active; },
    stats() { return { active, queued: queue.length, effectiveLimit: effectiveLimit(), peakActive }; }
  };
})();

const TRANSIENT_LLM_STATUSES = new Set([502, 503, 504]);

async function streamChat(s, messages, onDelta, signal, attempt = 0, meta = {}, onThink = null) {
  if (!s.apiKey && !isLocalBaseUrl(s.baseUrl)) {
    throw new Error('No API key. Open Rox Lens options (press , in the overlay).');
  }
  const tStart = Date.now();
  const modelName = meta.model || s.model;
  const res = await fetch(`${s.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apiKey}` },
    body: JSON.stringify({
      model: modelName,
      messages,
      temperature: Number(s.temperature),
      stream: true,
      max_tokens: Number(s.maxSectionTokens) || DEFAULTS.maxSectionTokens
    })
  });
  if (res.status === 429 && attempt < 2) {
    const wait = Math.min(10, Number(res.headers.get('Retry-After')) || 2);
    llmScheduler.noteRateLimit(wait);
    await sleep(wait * 1000, signal);
    return streamChat(s, messages, onDelta, signal, attempt + 1, meta, onThink);
  }
  if (TRANSIENT_LLM_STATUSES.has(res.status) && attempt < 2) {
    const waitMs = (attempt === 0 ? 450 : 1100) + Math.floor(Math.random() * 200);
    await sleep(waitMs, signal);
    return streamChat(s, messages, onDelta, signal, attempt + 1, meta, onThink);
  }
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(`LLM ${res.status}: ${body}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let raw = '';
  let rawThinkLen = 0;
  meta.complete = false;
  meta.firstTokenMs = null;
  const handle = (line) => {
    line = line.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (data === '[DONE]') { meta.complete = true; return; }
    let j;
    try { j = JSON.parse(data); } catch { return; }
    if (j.error) throw new Error(`LLM: ${j.error.message || JSON.stringify(j.error).slice(0, 200)}`);
    const c = j.choices?.[0];
    if (c?.delta?.reasoning_content) {
      if (meta.firstTokenMs === null) meta.firstTokenMs = Date.now() - tStart;
      rawThinkLen += c.delta.reasoning_content.length;
      onThink?.(rawThinkLen);
    }
    if (c?.delta?.content) {
      if (meta.firstTokenMs === null) meta.firstTokenMs = Date.now() - tStart;
      raw += c.delta.content;
      if (/<think>/.test(raw) && !/<\/think>/.test(raw)) {
        onThink?.(raw.length);
      }
      onDelta(stripThink(raw));
    }
    if (c?.finish_reason) meta.complete = c.finish_reason === 'stop';
  };
  for (;;) {
    const { done, value } = await readWithIdleTimeout(reader, signal);
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      handle(line);
    }
  }
  handle(buf + dec.decode());
  const text = stripThink(raw).trim();
  if (!text) throw new Error('The model returned an empty answer.');
  return text;
}

const joinSections = (mode, texts) => MODES[mode].sections
  .map(([title], i) => (texts[i] ? (title ? `## ${title}\n${texts[i]}` : texts[i]) : ''))
  .filter(Boolean).join('\n\n');

const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))]
  .slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');

async function cacheKey(s, req) {
  const subCount = req.bundle?.subpages?.length || 0;
  let src = `v7|${s.model}|${s.fastModel || ''}|${s.language}|${s.temperature}|${s.maxSectionTokens}|${s.maxContextChars}|${s.baseUrl}|${req.mode}|${req.pageKind || ''}|${(req.mode === 'adopt' || req.mode === 'page') ? s.profile : ''}|${req.selection}`;
  if (req.mode !== 'ask') src += `|${await sha(`${req.selection}\n${req.context || ''}\n${subCount}`)}`;
  if (req.mode === 'page') src += `|${req.page?.url || ''}|sub:${subCount}`;
  if (req.mode === 'ask') {
    const histStr = JSON.stringify(req.chatHistory || []);
    src += `|${await sha(`${req.card || ''}\n${req.pinnedCard ? 'pin' : ''}\n${req.context || ''}\n${histStr}\n${subCount}`)}|${req.page?.url || ''}`;
  }
  return 'c:' + (await sha(src));
}

const jobs = new Map();

function abortJob(job) {
  job.ctrl.abort();
  if (jobs.get(job.key) === job) jobs.delete(job.key);
}

function startJob(s, req, key) {
  const titles = MODES[req.mode].sections.map(([t]) => t);
  const allIndices = titles.map((_, i) => i);
  const subset = Array.isArray(req.subset) ? req.subset.filter((i) => Number.isInteger(i) && i >= 0 && i < titles.length) : allIndices;
  const maxConc = Math.max(1, Math.min(12, Number(s.maxParallelStreams) || DEFAULTS.maxParallelStreams || 6));
  const sectionPriority = (i) => {
    if (req.speculative) return 4;
    if (req.mode === 'ask' || (req.fresh && subset.length < titles.length)) return 0;
    if (req.mode === 'page') {
      if (i === 0 || i === 4) return 1;
      if (i === 1 || i === 2) return 2;
      return 3;
    }
    return 2;
  };
  const jobStartedAt = Date.now();
  llmScheduler.resetPeak();

  const job = {
    titles,
    partial: titles.map(() => ''),
    finished: titles.map(() => false),
    started: titles.map(() => false),
    settled: titles.map(() => false),
    sections: titles.map(() => ''),
    errors: titles.map(() => ''),
    listeners: new Set(),
    owners: 0,
    key,
    s,
    req,
    ctrl: new AbortController(),
    wantComplete: req.fresh ? (subset.length ? [...subset] : [...allIndices]) : [...allIndices]
  };
  const metas = titles.map((_, i) => ({ model: pickModel(s, req, i), firstTokenMs: null }));
  const emit = (m) => { for (const l of job.listeners) l(m); };
  const last = titles.map(() => 0);
  const lastThink = titles.map(() => 0);
  let resolveDone = null;
  let doneFired = false;
  job.promise = new Promise((resolve) => { resolveDone = resolve; });
  job.promise.catch(() => {});

  const checkDone = () => {
    if (doneFired || !job.wantComplete.every((i) => job.started[i] && job.settled[i])) return;
    doneFired = true;
    const ttfts = metas.map((m) => m.firstTokenMs).filter((v) => typeof v === 'number');
    const metrics = {
      ttftMs: ttfts.length ? Math.min(...ttfts) : null,
      totalMs: Date.now() - jobStartedAt,
      peakActive: llmScheduler.stats().peakActive
    };
    (async () => {
      if (job.sections.every(Boolean) && metas.every((m) => m.complete)) {
        await chrome.storage.session.set({ [key]: [...job.sections] }).catch(() => {});
      }
    })()
      .then(() => resolveDone({ sections: [...job.sections], errors: [...job.errors], metrics }))
      .finally(() => { if (jobs.get(key) === job) jobs.delete(key); });
  };

  const launchIndex = (i) => {
    llmScheduler.schedule(() => streamChat(s, buildMessages(s, req, i), (raw) => {
      const partial = cleanSection(raw, titles[i]);
      job.partial[i] = partial;
      const now = Date.now();
      if (now - last[i] > 45) { last[i] = now; emit({ type: 'delta', section: i, text: partial }); }
    }, job.ctrl.signal, 0, metas[i], (chars) => {
      const now = Date.now();
      if (now - lastThink[i] > 220) { lastThink[i] = now; emit({ type: 'thinking', section: i, chars }); }
    }), { priority: sectionPriority(i), maxConc, tabId: req.tabId ?? null, signal: job.ctrl.signal })
      .then((raw) => {
        llmScheduler.noteSuccess();
        const text = cleanSection(raw, titles[i]);
        job.partial[i] = text;
        job.finished[i] = true;
        job.sections[i] = text;
        emit({ type: 'section', section: i, text });
      })
      .catch((e) => {
        job.errors[i] = e?.message || String(e);
      })
      .finally(() => {
        job.settled[i] = true;
        checkDone();
      });
  };

  const startIndex = (i) => {
    if (job.started[i] && !(job.settled[i] && job.errors[i])) return;
    if (job.settled[i] && job.errors[i]) {
      job.settled[i] = false;
      job.errors[i] = '';
      metas[i] = { model: pickModel(s, req, i) };
    }
    job.started[i] = true;
    launchIndex(i);
  };

  job.ensure = (indices) => {
    for (const i of indices) {
      if (Number.isInteger(i) && i >= 0 && i < titles.length) startIndex(i);
    }
  };

  job.ensure(subset.length ? subset : allIndices);
  jobs.set(key, job);
  return job;
}

async function prefetch(req) {
  const s = await getSettings();
  if (!s.prefetch || (!s.apiKey && !isLocalBaseUrl(s.baseUrl)) || req.mode !== 'quick') return;
  const prefReq = { ...req, subset: [0], speculative: true, prefetch: true };
  const key = await cacheKey(s, prefReq);
  if (jobs.has(key) || (await chrome.storage.session.get(key))[key]) return;
  for (const j of [...jobs.values()]) if (j.speculative && j.owners === 0) abortJob(j);
  startJob(s, prefReq, key).speculative = true;
}

function buildFullBundleMarkdown(req, sections, parsedG) {
  const bundle = req.bundle || {};
  const mainMd = bundle.mainPage?.markdown || req.selection || '';
  const subpages = Array.isArray(bundle.subpages) ? bundle.subpages : [];
  const urls = Array.isArray(bundle.urls) ? bundle.urls : [];
  const mergedEntities = S.mergeEntities(bundle.entities || [], parsedG.entities || []);
  const lines = [
    `# ${req.page?.title || req.page?.url || 'Rox Lens'}`,
    `URL: ${req.page?.url || ''}`,
    `Дата: ${new Date().toISOString()}`,
    ''
  ];
  if (sections?.length) {
    lines.push('## Полный разбор Rox Lens', joinSections(req.mode, sections), '');
  }
  if (parsedG.glossary?.length) {
    lines.push('## Глоссарий терминов и аббревиатур');
    for (const g of parsedG.glossary) {
      lines.push(`- **${g.term}** (${g.kind}): Что это значит: ${g.what} | Нахрена это нужно: ${g.whyNeed} | Почему важно: ${g.whyImportant}`);
    }
    lines.push('');
  }
  lines.push(
    '## Сущности и URL (JSON)',
    '```json',
    JSON.stringify({
      pageUrl: req.page?.url || '',
      extractedAt: new Date().toISOString(),
      subpages: subpages.map((sp) => ({ url: sp.url, title: sp.title })),
      entities: mergedEntities,
      urls
    }, null, 2),
    '```',
    '',
    '## Полный исходный контент страницы',
    mainMd
  );
  if (subpages.length) {
    lines.push('', '## Собранные подстраницы');
    for (const sp of subpages) {
      lines.push(`### ${sp.title || sp.url}\nURL: ${sp.url}\n\n${sp.markdown || ''}`);
    }
  }
  return lines.join('\n');
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'lens-llm') return;
  let detach = () => {};
  let closed = false;
  let pingTimer = null;
  const clearPing = () => { if (pingTimer) { clearInterval(pingTimer); pingTimer = null; } };
  port.onDisconnect.addListener(() => { closed = true; clearPing(); detach(); });
  port.onMessage.addListener(async (req) => {
    if (req.type !== 'run' || !MODES[req.mode]) return;
    const send = (m) => { if (!closed) try { port.postMessage(m); } catch { /* port closed */ } };
    const titles = MODES[req.mode].sections.map(([t]) => t);
    clearPing();
    pingTimer = setInterval(() => send({ type: 'ping', at: Date.now() }), 15000);
    try {
      const s = await getSettings();
      const tabId = port.sender?.tab?.id ?? null;
      const docText = req.bundle?.mainPage?.markdown || req.selection || '';
      const pageKind = (req.mode === 'page' || req.mode === 'ask' || req.mode === 'overview')
        ? S.detectPageKind?.(req.page?.url, req.page?.title, docText) || 'article'
        : null;
      let relatedKnowledge = [];
      if ((req.mode === 'page' || req.mode === 'ask') && req.page?.url) {
        const seed = `${req.page?.title || ''} ${req.mode === 'ask' ? req.selection : ''} ${docText.slice(0, 2500)}`;
        relatedKnowledge = await Promise.race([
          IDB.findRelatedKnowledge(req.page.url, seed, 4).catch(() => []),
          new Promise((resolve) => setTimeout(() => resolve([]), 150))
        ]);
      }
      const enrichedReq = { ...req, tabId, pageKind, relatedKnowledge };
      const key = await cacheKey(s, enrichedReq);
      let result = null;
      let cached = false;
      const fresh = enrichedReq.fresh === true;
      const hit = fresh ? null : (await chrome.storage.session.get(key))[key];
      if (hit) {
        result = { sections: hit, errors: [], metrics: null };
        cached = true;
      } else {
        let job = null;
        if (!fresh) job = jobs.get(key);
        if (job) job.ensure(job.titles.map((_, i) => i));
        else job = startJob(s, enrichedReq, key);
        cached = !!job.speculative;
        send({ type: 'start', titles, pageKind, relatedCount: relatedKnowledge.length });
        job.partial.forEach((p, i) => { if (p) send({ type: job.finished[i] ? 'section' : 'delta', section: i, text: p }); });
        job.listeners.add(send);
        job.owners += 1;
        job.speculative = false;
        detach = () => {
          detach = () => {};
          job.listeners.delete(send);
          job.owners -= 1;
          if (job.owners <= 0) abortJob(job);
        };
        if (closed) { detach(); return; }
        try { result = await job.promise; } finally { job.listeners.delete(send); }
        if (closed) return;
      }

      const { sections, errors, metrics } = result;
      if (!sections.some(Boolean)) {
        send({ type: 'error', message: errors.find(Boolean) || 'Generation failed.' });
        return;
      }
      const text = joinSections(req.mode, sections);
      const parsedG = req.mode === 'page' ? S.parseGlossaryAndEntities(sections[4] || '') : { glossary: [], entities: [] };
      const mergedEntities = req.mode === 'page'
        ? S.mergeEntities(req.bundle?.entities || [], parsedG.entities || [])
        : [];

      send({
        type: 'done', titles, sections, errors, text, cached,
        glossary: parsedG.glossary, entities: mergedEntities,
        pageKind, relatedCount: relatedKnowledge.length, metrics: metrics || null
      });

      const isSubsetRetry = Array.isArray(req.subset) && req.subset.length > 0 && req.subset.length < titles.length;

      // Full Audit Log in IndexedDB + optional local HTTP webhook (100% untruncated)
      const fullMarkdown = req.mode === 'page' ? buildFullBundleMarkdown(req, sections, parsedG) : '';
      const contentHash = await sha(req.bundle?.mainPage?.markdown || req.selection || '');
      if (req.mode === 'page' && req.page?.url) {
        IDB.savePageSummary({
          url: req.page.url,
          title: req.page?.title || '',
          contentHash,
          sections,
          glossary: parsedG.glossary,
          entities: mergedEntities,
          subpagesCount: req.bundle?.subpages?.length || 0,
          savedAt: Date.now()
        }).catch(() => {});
      }
      const auditEntry = {
        id: crypto.randomUUID(),
        at: Date.now(),
        date: S.formatDateParts().date,
        mode: req.mode,
        page: req.page || {},
        selection: req.selection || '',
        sections,
        analysisText: text,
        rawPageMd: req.bundle?.mainPage?.markdown || (req.mode === 'page' ? req.selection : ''),
        subpages: req.bundle?.subpages || [],
        glossary: parsedG.glossary,
        entities: mergedEntities,
        urls: req.bundle?.urls || []
      };
      IDB.appendAudit(auditEntry).catch(() => {});
      if (s.auditWebhookUrl) {
        fetch(s.auditWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(auditEntry)
        }).catch(() => {});
      }

      // Automatic Obsidian vault sync on page cards
      if (req.mode === 'page' && !isSubsetRetry && s.obsidianEnabled !== false) {
        const tldrMatch = (sections[0] || '').split('\n').find((l) => l.trim() && !/^#/.test(l.trim())) || '';
        OBS.savePageToObsidian(s, {
          url: req.page?.url || '',
          title: req.page?.title || req.page?.url || '',
          contentHash,
          tldr: tldrMatch,
          sections,
          glossary: parsedG.glossary,
          entities: mergedEntities,
          urls: req.bundle?.urls || [],
          subpages: req.bundle?.subpages || [],
          rawPageMd: req.bundle?.mainPage?.markdown || req.selection || '',
          fullAnalysisMd: text
        }).then((obsRes) => {
          send({ type: 'obsidianSaved', ...obsRes });
        }).catch((err) => {
          send({ type: 'obsidianSaved', ok: false, error: err?.message || String(err) });
        });
      }

      // Slack delivery: zero truncation, respects sendAutoSummaries for page mode
      const allowSlack = req.mode === 'page'
        ? (s.sendOverlays && s.sendAutoSummaries !== false)
        : (s.sendOverlays && !req.noSlack);

      if (allowSlack && !isSubsetRetry) {
        await enqueue(s, {
          kind: 'overlay',
          mode: req.mode,
          text,
          source: req.selection,
          page: req.page,
          parentId: req.highlightId || null,
          fullMarkdown: req.mode === 'page' ? fullMarkdown : undefined
        });
      }
    } catch (e) {
      if (e.name !== 'AbortError') send({ type: 'error', message: e.message });
    } finally {
      clearPing();
    }
  });
});

// ============ SLACK FORMATTING (ZERO TRUNCATION) ============
const escSlack = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function mdToMrkdwn(md) {
  let t = escSlack(md);
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s|]+)\)/g, (m, label, url) => {
    try { return `<${url}|${new URL(url.replace(/&amp;/g, '&')).hostname}>`; } catch { return label; }
  });
  t = t.replace(/^(\s*)[-*+]\s+/gm, '$1• ');
  t = t.replace(/\*\*(.+?)\*\*/g, '\uE000$1\uE000');
  t = t.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1_$2_');
  t = t.replace(/^#{1,6}\s+(.+)$/gm, '*$1*');
  t = t.replace(/\[\[term:([^\]|]+)\|([^\]]+)\]\]/g, '*$1* — $2');
  t = t.replace(/\[\[abbr:([^\]|]+)\|([^\]]+)\]\]/g, '$1 ($2)');
  t = t.replace(/\[\[entity:([^\]|]+)\|([^\]]+)\]\]/g, '*$1* ($2)');
  t = t.replace(/\[\[entity:([^\]|]+)\]\]/g, '*$1*');
  t = t.replace(/\[\[hl:green\|([^\]]+)\]\]/g, '✅ *$1*');
  t = t.replace(/\[\[hl:blue\|([^\]]+)\]\]/g, 'ℹ️ *$1*');
  t = t.replace(/\[\[hl:red\|([^\]]+)\]\]/g, '⚠️ *$1*');
  t = t.replace(/\[\[hl:violet\|([^\]]+)\]\]/g, '🔗 *$1*');
  t = t.replace(/\[\[hl:[^\]|]+\|([^\]]+)\]\]/g, '*$1*');
  t = t.replace(/==([^=\n]+)==/g, '*$1* 🔑');
  t = t.replace(/\+\+([^+\n]+)\+\+/g, '_$1_');
  t = t.replace(/^[ \t]*&gt;&gt;[ \t]?/gm, '> ');
  t = t.replace(/\uE000/g, '*');
  return t;
}

function chunk(text, max = 2850) {
  const lines = String(text || '').split('\n');
  const segs = [];
  let buf = [];
  let fenceBuf = null;

  for (const line of lines) {
    if (fenceBuf) {
      fenceBuf.push(line);
      if (/^\s*```/.test(line)) { segs.push({ fence: true, text: fenceBuf.join('\n') }); fenceBuf = null; }
    } else if (/^\s*```/.test(line)) {
      const t = buf.join('\n');
      if (t) segs.push({ fence: false, text: t });
      buf = [];
      fenceBuf = [line];
    } else {
      buf.push(line);
    }
  }
  if (fenceBuf) { fenceBuf.push('```'); segs.push({ fence: true, text: fenceBuf.join('\n') }); }
  else { const t = buf.join('\n'); if (t) segs.push({ fence: false, text: t }); }

  const out = [];
  let cur = '';
  const push = () => { if (cur) out.push(cur); cur = ''; };
  const append = (block) => {
    if (!cur) { cur = block; return; }
    if ((cur + '\n\n' + block).length <= max) cur = cur + '\n\n' + block;
    else { push(); cur = block; }
  };
  const hardSplitFence = (block) => {
    let rest = block;
    while (rest.length > max) {
      const cut = Math.max(1, max - 4);
      out.push(rest.slice(0, cut) + '\n```');
      rest = '```\n' + rest.slice(cut);
    }
    return rest;
  };

  for (const seg of segs) {
    if (seg.fence) {
      let block = seg.text;
      if (block.length > max) block = hardSplitFence(block);
      if (cur && (cur + '\n\n' + block).length > max) push();
      cur = cur ? cur + '\n\n' + block : block;
      if (cur.length >= max) push();
      continue;
    }
    for (const p of seg.text.split(/\n\s*\n/)) {
      if (!p.trim()) continue;
      if (p.length > max) {
        for (const line of p.split('\n')) {
          if ((cur + '\n' + line).length > max && cur) push();
          let piece = line;
          while (piece.length > max) {
            out.push(piece.slice(0, max));
            piece = piece.slice(max);
          }
          cur = cur ? cur + '\n' + piece : piece;
        }
        continue;
      }
      append(p);
    }
  }
  push();
  return out;
}

const quote = (t) => escSlack(String(t || '').trim()).split('\n').map((l) => '> ' + l).join('\n');
const safeUrl = (u) => String(u).replace(/[|<>\s]/g, (c) => encodeURIComponent(c));
const pageLink = (p) => (/^https?:/.test(p?.url || '') ? `<${safeUrl(p.url)}|${escSlack((p.title || p.url).replace(/[|]/g, '/').slice(0, 120))}>` : '');
const short = (t, n = 80) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };

function splitBlocksIntoPayloads(headerText, baseSummaryText, bodyChunks, footerContext = '') {
  const MAX_BODY_BLOCKS = 45;
  const groups = [];
  for (let i = 0; i < bodyChunks.length; i += MAX_BODY_BLOCKS) {
    groups.push(bodyChunks.slice(i, i + MAX_BODY_BLOCKS));
  }
  if (!groups.length) groups.push(['(пусто)']);
  const total = groups.length;
  return groups.map((grp, idx) => {
    const partLabel = total > 1 ? ` [Часть ${idx + 1}/${total}]` : '';
    const blocks = [
      { type: 'context', elements: [{ type: 'mrkdwn', text: `${headerText}${partLabel}` }] },
      ...grp.map((c) => ({ type: 'section', text: { type: 'mrkdwn', text: c } }))
    ];
    if (idx === 0 && footerContext) {
      blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: footerContext }] });
    }
    return {
      text: `${baseSummaryText}${partLabel}`,
      blocks
    };
  });
}

function buildPayloads(item) {
  const link = pageLink(item.page);
  if (item.kind === 'highlight') {
    return splitBlocksIntoPayloads(`🟨 *Highlight* · ${link}`, `Highlight: ${short(item.text, 150)}`, chunk(quote(item.text)));
  }
  if (item.kind === 'snippet') {
    return splitBlocksIntoPayloads(
      `✂️ *Saved from ${MODES[item.mode]?.label || 'overlay'}* · ${link}`,
      `Saved: ${short(item.text, 150)}`,
      chunk(quote(item.text))
    );
  }
  const label = MODES[item.mode]?.label || 'Rox Lens';
  const on = item.source && item.mode !== 'overview' && item.mode !== 'page' ? ` on “${escSlack(short(item.source, 60))}”` : '';
  const legendHint = item.mode === 'page'
    ? 'Разметка: 🔑 главное · ✅ факты · ℹ️ определения · ⚠️ риски · 🔗 следствия · полный контент в треде/файле'
    : '';
  return splitBlocksIntoPayloads(
    `🧠 *${label}*${on} · ${link}`,
    `${label}${on ? ': ' + short(item.source, 60) : ''}`,
    chunk(mdToMrkdwn(item.text)),
    legendHint
  );
}

function buildPayload(item) {
  return buildPayloads(item)[0];
}

// ============ SLACK OUTBOX (strict FIFO keeps threads in order, zero truncation) ============
let lock = Promise.resolve();
const withLock = (fn) => (lock = lock.then(fn, fn));

async function enqueue(s, item) {
  if (s.slackMode === 'off') return;
  if (item.kind === 'highlight' && !s.sendHighlights) return;
  if (item.kind === 'snippet' && !s.sendSnippets) return;
  const qid = crypto.randomUUID();
  const { fullMarkdown, ...rest } = item;
  let fullMdId = item.fullMdId || null;
  if (fullMarkdown) {
    fullMdId = qid;
    await IDB.putBlob(fullMdId, fullMarkdown).catch(() => { fullMdId = null; });
  }
  await withLock(async () => {
    const { outbox = [] } = await chrome.storage.local.get('outbox');
    outbox.push({
      ...rest,
      ...(fullMdId ? { fullMdId } : (fullMarkdown ? { fullMarkdown } : {})),
      qid,
      attempts: 0,
      nextAt: 0,
      at: Date.now()
    });
    await chrome.storage.local.set({ outbox });
  });
  flush();
}

const FATAL = new Set(['invalid_blocks', 'is_archived', 'msg_too_long', 'parent_failed']);
const SETUP = new Set(['invalid_auth', 'not_authed', 'not_in_channel', 'channel_not_found', 'missing_scope', 'account_inactive', 'token_revoked', 'no_config']);

const slackApiRoot = (s) => String(s?.slackApiBase || 'https://slack.com/api').replace(/\/+$/, '');
const isRealSlackApi = (s) => slackApiRoot(s).startsWith('https://slack.com/');

async function postSlackWebhook(url, payload) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (res.ok) return { ok: true };
  if (res.status === 429) return { retryAfter: Number(res.headers.get('Retry-After')) || 30 };
  const body = (await res.text()).slice(0, 120);
  if ([403, 404, 410].includes(res.status)) return { setup: `webhook ${res.status}: ${body}` };
  if (res.status >= 400 && res.status < 500) return { fatal: `webhook ${res.status}: ${body}` };
  return { retry: `webhook ${res.status}` };
}

async function postSlackBot(s, payload) {
  const res = await fetch(`${slackApiRoot(s)}/chat.postMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${s.slackToken}` },
    body: JSON.stringify({ channel: s.slackChannel, ...payload })
  });
  if (res.status === 429) return { retryAfter: Number(res.headers.get('Retry-After')) || 30 };
  if (!res.ok) return { retry: `slack ${res.status}` };
  const j = await res.json();
  if (!j.ok) return SETUP.has(j.error) ? { setup: j.error } : FATAL.has(j.error) ? { fatal: j.error } : { retry: j.error };
  return { ok: true, ts: j.ts };
}

async function uploadSlackMarkdownFile(s, threadTs, item, fullMarkdown) {
  const content = String(fullMarkdown || '');
  if (!content) return { ok: false };
  const bytes = new TextEncoder().encode(content);
  const filename = `${S.slugify(item.page?.title || item.page?.url || 'rox-lens', 48)}.md`;
  const form = new URLSearchParams({ filename, length: String(bytes.byteLength) });
  const r1 = await fetch(`${slackApiRoot(s)}/files.getUploadURLExternal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${s.slackToken}` },
    body: form.toString()
  });
  if (!r1.ok) return { ok: false };
  const j1 = await r1.json();
  if (!j1.ok || !j1.upload_url || !j1.file_id) return { ok: false };

  const r2 = await fetch(j1.upload_url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    body: bytes
  });
  if (!r2.ok) return { ok: false };

  const completeBody = {
    files: [{ id: j1.file_id, title: item.page?.title || filename }],
    channel_id: s.slackChannel,
    ...(threadTs ? { thread_ts: threadTs } : {})
  };
  const r3 = await fetch(`${slackApiRoot(s)}/files.completeUploadExternal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${s.slackToken}` },
    body: JSON.stringify(completeBody)
  });
  if (!r3.ok) return { ok: false };
  const j3 = await r3.json();
  return { ok: !!j3.ok };
}

async function deliver(item, s) {
  const payloads = buildPayloads(item);
  const fullMarkdown = item.fullMarkdown || (item.fullMdId ? await IDB.getBlob(item.fullMdId).catch(() => '') : '');
  const paceDelay = (idx) => (idx > 0 && isRealSlackApi(s) ? sleep(1100) : Promise.resolve());

  if (s.slackMode === 'webhook') {
    if (!s.slackWebhook) return { setup: 'no_config' };
    const startPart = item.sentParts || 0;
    for (let i = startPart; i < payloads.length; i++) {
      await paceDelay(i - startPart);
      const r = await postSlackWebhook(s.slackWebhook, { ...payloads[i], unfurl_links: false, unfurl_media: false });
      if (!r.ok) return { ...r, sentParts: i };
    }
    if (fullMarkdown && s.sendFullContentToSlack !== false) {
      const link = pageLink(item.page);
      const rawPayloads = splitBlocksIntoPayloads(
        `📄 *Полный контент страницы* · ${link}`,
        `Полный контент: ${item.page?.title || item.page?.url || ''}`,
        chunk(escSlack(fullMarkdown))
      );
      const startRaw = item.rawSentParts || 0;
      for (let i = startRaw; i < rawPayloads.length; i++) {
        await paceDelay(i - startRaw + 1);
        const r = await postSlackWebhook(s.slackWebhook, { ...rawPayloads[i], unfurl_links: false, unfurl_media: false });
        if (!r.ok) return { ...r, sentParts: payloads.length, rawSentParts: i };
      }
    }
    return { ok: true };
  }

  if (!s.slackToken || !s.slackChannel) return { setup: 'no_config' };

  let threadTs = item.rootTs || null;
  if (!threadTs && item.parentId && s.threadReplies) {
    const { slackThreads = {}, outboxDead = [] } = await chrome.storage.local.get(['slackThreads', 'outboxDead']);
    if (slackThreads[item.parentId]) threadTs = slackThreads[item.parentId];
    else if (outboxDead.some((d) => d.highlightId === item.parentId)) return { fatal: 'parent_failed' };
    else {
      const { outbox = [] } = await chrome.storage.local.get('outbox');
      if (outbox.some((h) => h.kind === 'highlight' && h.highlightId === item.parentId)) return { defer: true };
      return { fatal: 'parent_failed' };
    }
  }

  let rootTs = threadTs;
  const startPart = item.sentParts || 0;
  for (let i = startPart; i < payloads.length; i++) {
    await paceDelay(i - startPart);
    const body = { ...payloads[i], unfurl_links: false, unfurl_media: false, ...(rootTs ? { thread_ts: rootTs } : {}) };
    const r = await postSlackBot(s, body);
    if (!r.ok) return { ...r, sentParts: i, rootTs };
    if (i === 0 && r.ts) {
      if (!rootTs) rootTs = r.ts;
      if (item.kind === 'highlight' && item.highlightId) {
        const { slackThreads = {} } = await chrome.storage.local.get('slackThreads');
        slackThreads[item.highlightId] = r.ts;
        const keys = Object.keys(slackThreads);
        if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete slackThreads[k];
        await chrome.storage.local.set({ slackThreads });
      }
    }
  }

  if (fullMarkdown && s.sendFullContentToSlack !== false) {
    let uploaded = false;
    if (!item.rawSentParts) {
      try {
        const upRes = await uploadSlackMarkdownFile(s, rootTs, item, fullMarkdown);
        uploaded = !!upRes.ok;
      } catch { uploaded = false; }
    }
    if (!uploaded) {
      const link = pageLink(item.page);
      const rawPayloads = splitBlocksIntoPayloads(
        `📄 *Полный контент страницы* · ${link}`,
        `Полный контент: ${item.page?.title || item.page?.url || ''}`,
        chunk(escSlack(fullMarkdown))
      );
      const startRaw = item.rawSentParts || 0;
      for (let i = startRaw; i < rawPayloads.length; i++) {
        await paceDelay(i - startRaw + 1);
        const r = await postSlackBot(s, { ...rawPayloads[i], unfurl_links: false, unfurl_media: false, ...(rootTs ? { thread_ts: rootTs } : {}) });
        if (!r.ok) return { ...r, sentParts: payloads.length, rootTs, rawSentParts: i };
      }
    }
  }

  return { ok: true };
}

let flushing = false;
let flushAgain = false;
let flushTimer = 0;

async function flush() {
  if (flushing) { flushAgain = true; return; }
  flushing = true;
  try {
    do { flushAgain = false; await flushOnce(); } while (flushAgain);
  } finally {
    flushing = false;
  }
}

async function flushOnce() {
  for (;;) {
    const s = await getSettings();
    if (s.slackMode === 'off') return;
    const { outbox = [] } = await chrome.storage.local.get('outbox');
    const item = outbox[0];
    if (!item) return;
    const wait = item.nextAt - Date.now();
    if (wait > 0) {
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, Math.min(wait, 10 * 60 * 1000));
      return;
    }
    const alive = await withLock(async () => ((await chrome.storage.local.get('outbox')).outbox || []).some((x) => x.qid === item.qid));
    if (!alive) continue;
    let r;
    try { r = await deliver(item, s); } catch (e) { r = { retry: e.message }; }
    await withLock(async () => {
      const st = await chrome.storage.local.get(['outbox', 'outboxDead']);
      const ob = st.outbox || [];
      const idx = ob.findIndex((x) => x.qid === item.qid);
      if (idx < 0) return;
      if (r.defer) {
        ob[idx].lastError = 'waiting for parent thread';
        ob[idx].nextAt = Date.now() + 30000;
      } else if (r.ok) {
        if (ob[idx].fullMdId) IDB.deleteBlob(ob[idx].fullMdId).catch(() => {});
        ob.splice(idx, 1);
      } else if (r.setup) {
        if (r.sentParts != null) ob[idx].sentParts = r.sentParts;
        if (r.rawSentParts != null) ob[idx].rawSentParts = r.rawSentParts;
        if (r.rootTs) ob[idx].rootTs = r.rootTs;
        ob[idx].lastError = `paused: ${r.setup}. Fix Slack settings, then press Retry.`;
        ob[idx].nextAt = Date.now() + 10 * 60 * 1000;
      } else if (r.fatal || ob[idx].attempts >= 7) {
        if (ob[idx].fullMdId) IDB.deleteBlob(ob[idx].fullMdId).catch(() => {});
        const dead = st.outboxDead || [];
        dead.push({ ...ob[idx], error: r.fatal || r.retry });
        ob.splice(idx, 1);
        await chrome.storage.local.set({ outboxDead: dead.slice(-500) });
      } else {
        if (r.sentParts != null) ob[idx].sentParts = r.sentParts;
        if (r.rawSentParts != null) ob[idx].rawSentParts = r.rawSentParts;
        if (r.rootTs) ob[idx].rootTs = r.rootTs;
        ob[idx].attempts += 1;
        ob[idx].lastError = r.retry || 'rate limited';
        ob[idx].nextAt = Date.now() + 1000 * (r.retryAfter || Math.min(300, 2 ** ob[idx].attempts * 5));
      }
      await chrome.storage.local.set({ outbox: ob });
    });
    if (!r.ok && !r.fatal) continue;
    await sleep(1100);
  }
}

chrome.alarms.create('lens-flush', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'lens-flush') flush(); });

// ============ DAILY SUMMARY GENERATOR ============
async function buildAndSaveDailySummary(s, targetDate) {
  const date = targetDate || S.formatDateParts().date;
  const records = await IDB.getObsidianRecordsByDate(date);
  if (!records.length) {
    return { ok: false, error: `За ${date} пока нет сохранённых страниц в базе Rox Lens.` };
  }
  const dailyIndexMd = OBS.buildDailyIndex(date, records);
  let summaryMd = '';
  try {
    summaryMd = await streamChat(s, buildMessages(s, { mode: 'daily', selection: dailyIndexMd, page: { title: `Daily ${date}`, url: '' } }, 0), () => {});
  } catch (e) {
    // Fallback deterministic summary if offline/error
    summaryMd = `### Сводка посещений за ${date}\n\nНе удалось вызвать LLM (${e.message}), ниже представлен полный реестр посещённых страниц.`;
  }
  const noteMd = OBS.buildDailySummaryNote(date, summaryMd, records);
  const res = await OBS.writeObsidianFile(s, `${date}/_Daily_Summary.md`, noteMd);
  return { ok: true, date, pagesCount: records.length, path: res.path, mode: res.mode, summaryMd };
}

// ============ BROWSER INTEGRATION ============
async function sendToTab(tab, msg) {
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, msg);
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['lib/shared.js', 'lib/extractor.js', 'content.js'] });
      await chrome.tabs.sendMessage(tab.id, msg);
    } catch { /* restricted page such as chrome:// or the Web Store */ }
  }
}

function ensurePruneAlarm() {
  chrome.alarms?.create?.('lens-prune', { periodInMinutes: 60 * 24 });
}

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm?.name !== 'lens-prune') return;
  getSettings().then((s) => IDB.pruneOldData({ auditRetentionDays: s.auditRetentionDays })).catch(() => {});
});

chrome.runtime.onStartup?.addListener(() => ensurePruneAlarm());

chrome.runtime.onInstalled.addListener(() => {
  ensurePruneAlarm();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'lens', title: 'Rox Lens', contexts: ['selection', 'page'] });
    for (const [id, m] of Object.entries(MODES)) {
      if (m.menu === false) continue;
      chrome.contextMenus.create({ id: `lens:${id}`, parentId: 'lens', title: m.label, contexts: id === 'overview' ? ['selection', 'page'] : ['selection'] });
    }
    chrome.contextMenus.create({ id: 'lens:save', parentId: 'lens', title: 'Save highlight to Slack', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'lens:toggle', parentId: 'lens', title: 'Show / hide overlay', contexts: ['page', 'selection'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const cmd = String(info.menuItemId).split(':')[1];
  if (cmd === 'toggle') sendToTab(tab, { type: 'toggle' });
  else if (cmd) sendToTab(tab, { type: 'command', mode: cmd });
});

chrome.action.onClicked.addListener((tab) => sendToTab(tab, { type: 'toggle' }));
chrome.commands.onCommand.addListener((name, tab) => {
  if (name === 'toggle-overlay') sendToTab(tab, { type: 'toggle' });
});

const fromExtensionPage = (sender) => (sender.url || '').startsWith(chrome.runtime.getURL(''));
const PAGE_ALLOWED = new Set([
  'highlight', 'snippet', 'prefetch', 'openOptions', 'ui', 'setOpen', 'setUi', 'hlList',
  'savePageBundle', 'subpageCacheGet', 'subpageCachePut', 'saveObsidianCard', 'saveAtomicNote', 'buildDailySummary',
  'getPageSummary', 'appendChatToObsidian', 'revealDownload', 'setDomainRule'
]);
const hlKey = (k) => (typeof k === 'string' && k.startsWith('hl:') ? k : null);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (!PAGE_ALLOWED.has(msg?.type) && !fromExtensionPage(sender)) { reply({ ok: false, error: 'forbidden' }); return false; }
  (async () => {
    const s = await getSettings();
    switch (msg.type) {
      case 'ui': {
        const { overlayOpen = false } = await chrome.storage.local.get('overlayOpen');
        return reply({
          opacity: s.opacity, width: s.width, panelHeight: s.panelHeight ?? null,
          mainPt: s.mainPt, sidePt: s.sidePt, theme: s.theme, dock: s.dock,
          panelPos: s.panelPos || null, pillPos: s.pillPos || null,
          domainRules: s.domainRules || {}, skipHostsExtra: s.skipHostsExtra || '',
          fastModel: s.fastModel || '', obsidianSkipUnchanged: !!s.obsidianSkipUnchanged,
          overlayOpen, autoSummary: s.autoSummary, slackMode: s.slackMode, sendHighlights: s.sendHighlights,
          sendSnippets: s.sendSnippets, sendAutoSummaries: s.sendAutoSummaries, keysRequirePanel: s.keysRequirePanel,
          maxContextChars: s.maxContextChars, summaryContextChars: s.summaryContextChars,
          autoCrawlSubpages: s.autoCrawlSubpages, maxSubpages: s.maxSubpages,
          maxParallelStreams: s.maxParallelStreams, obsidianEnabled: s.obsidianEnabled, obsidianMode: s.obsidianMode
        });
      }
      case 'setOpen':
        await chrome.storage.local.set({ overlayOpen: !!msg.open });
        return reply({ ok: true });
      case 'setUi': {
        const patch = {};
        const w = Number(msg.width);
        if (msg.width != null && Number.isFinite(w)) patch.width = Math.round(Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, w)));
        if ('panelHeight' in msg) {
          const h = Number(msg.panelHeight);
          patch.panelHeight = msg.panelHeight === null ? null : (Number.isFinite(h) ? Math.round(Math.min(2400, Math.max(220, h))) : null);
        }
        if (msg.dock === 'left' || msg.dock === 'right') patch.dock = msg.dock;
        const normPos = (p) => (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))
          ? { x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) }
          : null);
        if ('panelPos' in msg) patch.panelPos = normPos(msg.panelPos);
        if ('pillPos' in msg) patch.pillPos = normPos(msg.pillPos);
        if (!Object.keys(patch).length) return reply({ ok: false, error: 'invalid' });
        await withLock(async () => {
          const { settings } = await chrome.storage.local.get('settings');
          await chrome.storage.local.set({ settings: { ...(settings || {}), ...patch } });
        });
        return reply({ ok: true, ...patch });
      }
      case 'setDomainRule': {
        const host = String(msg.host || '').toLowerCase().trim();
        const mode = msg.mode === 'never' || msg.mode === 'manual' ? msg.mode : 'auto';
        if (!host) return reply({ ok: false, error: 'missing host' });
        let domainRules = {};
        await withLock(async () => {
          const { settings } = await chrome.storage.local.get('settings');
          const cur = { ...(settings?.domainRules || {}) };
          if (mode === 'auto') delete cur[host];
          else cur[host] = mode;
          domainRules = cur;
          await chrome.storage.local.set({ settings: { ...(settings || {}), domainRules: cur } });
        });
        return reply({ ok: true, host, mode, domainRules });
      }
      case 'getPageSummary': {
        const summary = msg.url ? await IDB.getPageSummary(msg.url).catch(() => null) : null;
        return reply({ ok: true, summary });
      }
      case 'appendChatToObsidian': {
        if (s.obsidianEnabled === false) return reply({ ok: false, error: 'Obsidian disabled' });
        const res = await OBS.appendChatToObsidian(s, {
          url: msg.url || '',
          title: msg.title || '',
          qaPairs: msg.qaPairs || []
        }).catch((e) => ({ ok: false, error: e?.message || String(e) }));
        return reply(res);
      }
      case 'revealDownload': {
        if (msg.downloadId != null && chrome.downloads?.show) {
          try { chrome.downloads.show(Number(msg.downloadId)); } catch { /* ignore */ }
        }
        return reply({ ok: true });
      }
      case 'hlList': {
        const key = hlKey(msg.key);
        return reply({ items: key ? (await chrome.storage.local.get(key))[key] || [] : [] });
      }
      case 'highlight': {
        const key = hlKey(msg.key);
        if (key) {
          await withLock(async () => {
            const stored = (await chrome.storage.local.get(key))[key] || [];
            stored.push({ id: msg.id, text: String(msg.text).slice(0, 20000), raw: String(msg.raw || '').slice(0, 20000) || undefined, mode: msg.mode, at: Date.now() });
            await chrome.storage.local.set({ [key]: stored.slice(-300) });
          });
        }
        await enqueue(s, { kind: 'highlight', text: msg.text, page: msg.page, highlightId: msg.id });
        return reply({ ok: true });
      }
      case 'snippet':
        await enqueue(s, { kind: 'snippet', text: msg.text, mode: msg.mode, page: msg.page, parentId: msg.parentId || null });
        return reply({ ok: true });
      case 'prefetch':
        prefetch(msg).catch(() => {});
        return reply({ ok: true });
      case 'savePageBundle': {
        if (msg.bundle?.mainPage?.url) {
          await IDB.savePage({
            url: msg.bundle.mainPage.url,
            title: msg.bundle.mainPage.title || '',
            markdown: msg.bundle.mainPage.markdown || '',
            subpages: msg.bundle.subpages || [],
            urls: msg.bundle.urls || [],
            entities: msg.bundle.entities || []
          }).catch(() => {});
        }
        return reply({ ok: true });
      }
      case 'subpageCacheGet': {
        const map = await IDB.getSubpages(msg.urls || []).catch(() => ({}));
        return reply({ cached: map });
      }
      case 'subpageCachePut': {
        if (msg.subpage?.url) await IDB.putSubpage(msg.subpage).catch(() => {});
        return reply({ ok: true });
      }
      case 'saveObsidianCard': {
        try {
          const contentHash = await sha(msg.rawPageMd || msg.fullAnalysisMd || '');
          const res = await OBS.savePageToObsidian(s, {
            url: msg.page?.url || '',
            title: msg.page?.title || '',
            contentHash,
            tldr: msg.tldr || '',
            sections: msg.sections || [],
            glossary: msg.glossary || [],
            entities: msg.entities || [],
            urls: msg.urls || [],
            subpages: msg.subpages || [],
            rawPageMd: msg.rawPageMd || '',
            fullAnalysisMd: msg.fullAnalysisMd || ''
          });
          return reply(res);
        } catch (e) {
          return reply({ ok: false, error: e.message });
        }
      }
      case 'saveAtomicNote': {
        try {
          const res = await OBS.saveAtomicToObsidian(s, msg.idea || {}, msg.page || {});
          return reply(res);
        } catch (e) {
          return reply({ ok: false, error: e.message });
        }
      }
      case 'buildDailySummary': {
        try {
          const res = await buildAndSaveDailySummary(s, msg.date);
          return reply(res);
        } catch (e) {
          return reply({ ok: false, error: e.message });
        }
      }
      case 'testObsidian': {
        try {
          const res = await OBS.savePageToObsidian(s, {
            url: 'https://example.com/rox-lens-obsidian-test',
            title: 'Rox Lens Obsidian Test',
            contentHash: 'test-hash',
            tldr: 'Тестовая заметка Rox Lens для проверки синхронизации с Obsidian.',
            sections: [
              '### Executive TL;DR\n==Rox Lens успешно сохраняет заметки в Obsidian.==\n\n[[hl:green|Тест прошёл без ошибок]]',
              '1. **Работает ли автосохранение?**\n   - **Краткий точный ответ:** Да, файл записан.',
              '### 1. Как применить в моём проекте (Action Plan)\n1. Проверьте папку Vault.',
              '### 1. Что нового выяснилось (Инсайты)\n1. Группировка по дням и доменам активна.'
            ],
            glossary: [{ term: 'MV3', kind: 'abbr', what: 'Manifest V3 для расширений Chrome', whyNeed: 'Безопасный формат расширений', whyImportant: 'Работает в современном Chrome' }],
            entities: [{ name: 'Obsidian', category: 'Компании и продукты', context: 'Локальная база знаний Markdown' }],
            urls: [{ url: 'https://example.com/rox-lens-obsidian-test', text: 'Test URL', category: 'external', isInternal: false }],
            subpages: [],
            rawPageMd: '# Rox Lens Test\n\nFull raw markdown test.',
            fullAnalysisMd: 'Test'
          });
          return reply(res);
        } catch (e) {
          return reply({ ok: false, error: e.message });
        }
      }
      case 'exportAuditLog': {
        const items = await IDB.getAllAudit().catch(() => []);
        return reply({ ok: true, items });
      }
      case 'exportAuditNDJSON': {
        const out = await IDB.exportAuditNDJSON({ maxItems: msg.maxItems || 1000 }).catch(() => ({ ndjson: '', count: 0 }));
        return reply({ ok: true, ...out });
      }
      case 'searchKnowledgeBase': {
        const results = await IDB.searchKnowledgeBase(msg.query || '', msg.limit || 25).catch(() => []);
        return reply({ ok: true, results });
      }
      case 'getStorageStats': {
        const stats = await IDB.getStorageStats().catch(() => ({}));
        return reply({ ok: true, stats });
      }
      case 'pruneStorage': {
        const res = await IDB.pruneOldData({ auditRetentionDays: s.auditRetentionDays }).catch(() => ({}));
        return reply({ ok: true, ...res });
      }
      case 'getSettings':
        return reply({ settings: s, defaults: await getDefaults() });
      case 'openOptions':
        await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${msg.anchor || 'overlay'}`) });
        return reply({ ok: true });
      case 'testLLM': {
        const t0 = Date.now();
        try {
          const text = await streamChat(s, [{ role: 'user', content: 'Reply with the single word: ready' }], () => {});
          return reply({ ok: true, text: text.slice(0, 80), ms: Date.now() - t0 });
        } catch (e) { return reply({ ok: false, error: e.message }); }
      }
      case 'testSlack': {
        try {
          const r = await deliver({ kind: 'snippet', mode: 'quick', text: 'Rox Lens is connected.', page: { url: 'https://example.com', title: 'Rox Lens test' } }, s);
          return reply(r.ok ? { ok: true } : { ok: false, error: r.setup || r.fatal || r.retry || 'rate limited' });
        } catch (e) { return reply({ ok: false, error: e.message }); }
      }
      case 'outboxStatus': {
        const { outbox = [], outboxDead = [] } = await chrome.storage.local.get(['outbox', 'outboxDead']);
        return reply({
          pending: outbox.length,
          dead: outboxDead.length,
          lastError: outbox[0]?.lastError || outboxDead.at(-1)?.error || '',
          items: outbox.map(({ qid, kind, mode, attempts, lastError, nextAt, at, text, source }) => ({ qid, kind, mode, attempts, lastError: lastError || '', nextAt, at, preview: short((text || source || ''), 60) }))
        });
      }
      case 'outboxDrop':
        await withLock(async () => {
          const { outbox = [] } = await chrome.storage.local.get('outbox');
          const dropped = outbox.find((x) => x.qid === msg.qid);
          if (dropped?.fullMdId) IDB.deleteBlob(dropped.fullMdId).catch(() => {});
          await chrome.storage.local.set({ outbox: outbox.filter((x) => x.qid !== msg.qid) });
        });
        return reply({ ok: true });
      case 'settingsSaved':
        await withLock(async () => {
          const { outbox = [] } = await chrome.storage.local.get('outbox');
          for (const item of outbox) {
            if (typeof item.lastError === 'string' && item.lastError.startsWith('paused:')) {
              item.nextAt = 0;
              item.lastError = '';
            }
          }
          await chrome.storage.local.set({ outbox });
        });
        flush();
        chrome.tabs.query({}).then((tabs) => {
          for (const t of tabs) if (t.id) chrome.tabs.sendMessage(t.id, { type: 'settingsUpdated' }).catch(() => {});
        }).catch(() => {});
        return reply({ ok: true });
      case 'outboxRetry':
        await withLock(async () => {
          const { outbox = [], outboxDead = [] } = await chrome.storage.local.get(['outbox', 'outboxDead']);
          const all = [...outboxDead.map(({ error, ...x }) => x), ...outbox]
            .map((x) => ({ ...x, attempts: 0, nextAt: 0, lastError: undefined }))
            .sort((a, b) => (a.at || 0) - (b.at || 0));
          await chrome.storage.local.set({ outbox: all, outboxDead: [] });
        });
        flush();
        return reply({ ok: true });
      case 'outboxClear':
        await withLock(() => chrome.storage.local.set({ outbox: [], outboxDead: [] }));
        IDB.clearBlobs().catch(() => {});
        return reply({ ok: true });
      default:
        return reply({ ok: false });
    }
  })();
  return true;
});
