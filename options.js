// Rox Lens options page. Defaults mirror lib/shared.js & background.js DEFAULTS.
const DEFAULTS = (globalThis.RoxLensShared && globalThis.RoxLensShared.DEFAULTS) || {
  baseUrl: 'https://api.rox.one/v1',
  apiKey: 'rox-api-key-6162a9c7de84e56cbec8a16f095c73486ef1ccd54268badb-0df9c03009b3f10712a7e9fd',
  model: 'rox/rox-r1-max',
  temperature: 0.4,
  maxContextChars: 300000,
  summaryContextChars: 56000,
  maxSectionTokens: 2560,
  maxParallelStreams: 6,
  autoCrawlSubpages: true,
  maxSubpages: 20,
  language: 'Russian',
  autoSummary: true,
  profile: '',
  slackMode: 'bot',
  slackWebhook: '',
  slackToken: 'xoxb-12801302881525-12862729040725-B5oNgAv40Uar31fQeOFxtVC5',
  slackChannel: 'C0CRCNG261K',
  sendHighlights: true,
  sendOverlays: true,
  sendSnippets: true,
  sendAutoSummaries: true,
  sendFullContentToSlack: true,
  threadReplies: true,
  auditWebhookUrl: '',
  prefetch: true,
  opacity: 0.8,
  width: 760,
  mainPt: 8.5,
  sidePt: 7.5,
  theme: 'auto',
  dock: 'right',
  panelPos: null,
  pillPos: null,
  uiLayoutVersion: 2,
  keysRequirePanel: false,
  obsidianEnabled: true,
  obsidianMode: 'downloads',
  obsidianApiUrl: 'http://127.0.0.1:27123',
  obsidianApiKey: '',
  obsidianSubfolder: 'RoxLens-Obsidian',
  obsidianVaultFolder: 'RoxLens'
};

const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(DEFAULTS);
let effectiveDefaults = { ...DEFAULTS };
let persistedUiState = { panelPos: null, pillPos: null, panelHeight: null, domainRules: {} };
let hookTouched = false;

function setOut(el, ok, text) {
  if (!el) return;
  el.className = 'out ' + (ok ? 'ok' : 'bad');
  el.textContent = text;
}

function syncSlackBoxes() {
  $('webhookBox').classList.toggle('hide', $('slackMode').value !== 'webhook');
  $('botBox').classList.toggle('hide', $('slackMode').value !== 'bot');
}

function syncObsidianBoxes() {
  const mode = $('obsidianMode').value;
  $('obsDownloadsBox').classList.toggle('hide', mode !== 'downloads');
  $('obsRestBox').classList.toggle('hide', mode !== 'rest');
  syncSymlinkCmd();
}

function syncSymlinkCmd() {
  const cmdEl = $('symlinkCmd');
  if (!cmdEl) return;
  const sub = ($('obsidianSubfolder')?.value || 'RoxLens-Obsidian').trim() || 'RoxLens-Obsidian';
  const vaultFolder = ($('obsidianVaultFolder')?.value || 'RoxLens').trim() || 'RoxLens';
  cmdEl.textContent = `ln -s ~/Downloads/${sub} ~/Path/To/Your/Vault/${vaultFolder}`;
}

function syncPreset() {
  const opt = [...$('preset').options].find((o) => o.value === $('baseUrl').value);
  $('preset').value = opt ? opt.value : 'custom';
}

async function load() {
  const r = await chrome.runtime.sendMessage({ type: 'getSettings' });
  effectiveDefaults = { ...DEFAULTS, ...(r.defaults || {}) };
  const s = { ...DEFAULTS, ...(r.settings || {}) };
  persistedUiState = {
    panelPos: r.settings?.panelPos || null,
    pillPos: r.settings?.pillPos || null,
    panelHeight: r.settings?.panelHeight ?? null,
    domainRules: r.settings?.domainRules || {}
  };
  for (const k of FIELDS) {
    const el = $(k);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!s[k];
    else el.value = s[k] ?? '';
  }
  syncPreset();
  syncSlackBoxes();
  syncObsidianBoxes();
  refreshQueue();
  refreshStorageStats();
}

function read() {
  const s = {};
  for (const k of FIELDS) {
    const el = $(k);
    if (!el) continue;
    s[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value.trim();
  }
  s.opacity = Math.min(1, Math.max(0.6, s.opacity || DEFAULTS.opacity));
  s.width = Math.min(1280, Math.max(380, s.width || DEFAULTS.width));
  s.mainPt = Math.min(16, Math.max(7, Number(s.mainPt) || DEFAULTS.mainPt));
  s.sidePt = Math.min(12, Math.max(6.5, Number(s.sidePt) || DEFAULTS.sidePt));
  s.maxContextChars = Math.min(500000, Math.max(4000, Number(s.maxContextChars) || DEFAULTS.maxContextChars));
  s.summaryContextChars = Math.min(400000, Math.max(8000, Number(s.summaryContextChars) || DEFAULTS.summaryContextChars));
  s.maxSubpages = Math.min(60, Math.max(0, Number(s.maxSubpages ?? DEFAULTS.maxSubpages)));
  s.maxParallelStreams = Math.min(12, Math.max(1, Number(s.maxParallelStreams) || DEFAULTS.maxParallelStreams));
  s.auditRetentionDays = Math.min(3650, Math.max(1, Number(s.auditRetentionDays) || DEFAULTS.auditRetentionDays || 90));
  if (!['auto', 'dark', 'light'].includes(s.theme)) s.theme = DEFAULTS.theme;
  if (!['left', 'right'].includes(s.dock)) s.dock = DEFAULTS.dock;
  if (!['downloads', 'rest'].includes(s.obsidianMode)) s.obsidianMode = DEFAULTS.obsidianMode;
  return s;
}

async function save(outEl = $('saveOut')) {
  const s = read();
  const hookOk = /^https:\/\//.test(s.slackWebhook) || /^http:\/\/(localhost|127\.0\.0\.1)([:/]|$)/.test(s.slackWebhook);
  if (hookTouched && s.slackMode === 'webhook' && s.slackWebhook && !hookOk) {
    return setOut(outEl, false, 'Webhook URL должен начинаться с https:// (http — только для localhost)');
  }
  const changed = Object.fromEntries(Object.entries(s).filter(([k, v]) => v !== effectiveDefaults[k]));
  changed.uiLayoutVersion = 2;
  if (persistedUiState.panelPos) changed.panelPos = persistedUiState.panelPos;
  if (persistedUiState.pillPos) changed.pillPos = persistedUiState.pillPos;
  if (persistedUiState.panelHeight != null) changed.panelHeight = persistedUiState.panelHeight;
  if (persistedUiState.domainRules && Object.keys(persistedUiState.domainRules).length) changed.domainRules = persistedUiState.domainRules;
  await chrome.storage.local.set({ settings: changed });
  try { await chrome.runtime.sendMessage({ type: 'settingsSaved' }); } catch (e) {}
  setOut(outEl, true, 'Сохранено');
}

async function refreshQueue() {
  const r = await chrome.runtime.sendMessage({ type: 'outboxStatus' });
  $('queue').textContent = `${r.pending} в очереди, ${r.dead} с ошибкой${r.lastError ? ` (последняя ошибка: ${r.lastError})` : ''}`;
  const list = $('queueList');
  list.textContent = '';
  for (const item of r.items || []) {
    const li = document.createElement('li');
    li.textContent = `${item.kind}/${item.mode} · tries ${item.attempts}${item.lastError ? ' · ' + item.lastError : ''} · ${item.preview}`;
    const btn = document.createElement('button');
    btn.textContent = '✕';
    btn.title = 'Убрать из очереди';
    btn.style.marginLeft = '8px';
    btn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'outboxDrop', qid: item.qid });
      refreshQueue();
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}

$('preset').addEventListener('change', () => { if ($('preset').value !== 'custom') $('baseUrl').value = $('preset').value; });
$('baseUrl').addEventListener('input', syncPreset);
$('slackMode').addEventListener('change', syncSlackBoxes);
$('obsidianMode').addEventListener('change', syncObsidianBoxes);
$('obsidianSubfolder')?.addEventListener('input', syncSymlinkCmd);
$('obsidianVaultFolder')?.addEventListener('input', syncSymlinkCmd);
$('copySymlink')?.addEventListener('click', () => {
  const txt = $('symlinkCmd')?.textContent || '';
  navigator.clipboard.writeText(txt).then(
    () => setOut($('symlinkOut'), true, 'Скопировано'),
    () => setOut($('symlinkOut'), false, 'Не удалось скопировать')
  );
});
$('slackWebhook').addEventListener('input', () => { hookTouched = true; });
$('save').addEventListener('click', () => save());
$('saveOverlay').addEventListener('click', () => save($('saveOverlayOut')));
$('resetPos')?.addEventListener('click', async () => {
  persistedUiState.panelPos = null;
  persistedUiState.pillPos = null;
  persistedUiState.panelHeight = null;
  await chrome.runtime.sendMessage({ type: 'setUi', panelPos: null, pillPos: null, panelHeight: null });
  setOut($('saveOverlayOut'), true, 'Позиция сброшена');
});

$('testLLM').addEventListener('click', async () => {
  await save();
  $('llmOut').textContent = 'проверяю…';
  const r = await chrome.runtime.sendMessage({ type: 'testLLM' });
  setOut($('llmOut'), r.ok, r.ok ? `OK за ${r.ms} мс: "${r.text}"` : r.error);
});

$('testSlack').addEventListener('click', async () => {
  await save();
  $('slackOut').textContent = 'отправляю…';
  const r = await chrome.runtime.sendMessage({ type: 'testSlack' });
  setOut($('slackOut'), r.ok, r.ok ? 'Доставлено' : r.error);
});

$('testObsidian').addEventListener('click', async () => {
  await save();
  $('obsidianOut').textContent = 'сохраняю…';
  const r = await chrome.runtime.sendMessage({ type: 'testObsidian' });
  setOut($('obsidianOut'), r.ok, r.ok ? `OK: ${r.fullPath || r.relPath} (${r.mode})` : (r.error || 'Ошибка'));
});

$('buildDailySummary').addEventListener('click', async () => {
  await save();
  $('dailyOut').textContent = 'собираю…';
  const r = await chrome.runtime.sendMessage({ type: 'buildDailySummary' });
  setOut($('dailyOut'), r.ok, r.ok ? `Готово (${r.pagesCount} стр.): ${r.path}` : (r.error || 'Ошибка'));
});

$('retry').addEventListener('click', async () => { await chrome.runtime.sendMessage({ type: 'outboxRetry' }); setTimeout(refreshQueue, 1500); });
$('clearQ').addEventListener('click', async () => { await chrome.runtime.sendMessage({ type: 'outboxClear' }); refreshQueue(); });

$('export').addEventListener('click', async () => {
  const all = await chrome.storage.local.get(null);
  const data = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('hl:')).map(([k, v]) => [k.slice(3), v]));
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `lens-highlights-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(url);
});

async function refreshStorageStats() {
  const el = $('storageStats');
  if (!el) return;
  try {
    const r = await chrome.runtime.sendMessage({ type: 'getStorageStats' });
    const st = r?.stats || {};
    el.textContent = `страниц: ${st.pages ?? 0}, сводок: ${st.pageSummaries ?? 0}, подстраниц: ${st.subpages ?? 0}, аудит: ${st.auditLog ?? 0}`;
  } catch { el.textContent = 'нет данных'; }
}

async function runKbSearch() {
  const ul = $('kbResults');
  if (!ul) return;
  const query = ($('kbSearchInput')?.value || '').trim();
  const r = await chrome.runtime.sendMessage({ type: 'searchKnowledgeBase', query, limit: 25 });
  const results = r?.results || [];
  ul.textContent = '';
  if (!results.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Ничего не найдено';
    ul.appendChild(li);
    return;
  }
  for (const item of results) {
    const li = document.createElement('li');
    li.style.margin = '4px 0';
    const a = document.createElement('a');
    a.href = item.url || '#';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = item.title || item.url || 'Без названия';
    const meta = document.createElement('span');
    meta.className = 'muted';
    meta.textContent = ` · ${item.url || ''}${item.hasSummary ? ' · сводка ✓' : ''}${item.snippet ? ` — ${item.snippet}` : ''}`;
    li.append(a, meta);
    ul.appendChild(li);
  }
}

$('kbSearchBtn')?.addEventListener('click', runKbSearch);
$('kbSearchInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runKbSearch(); } });
$('pruneStorage')?.addEventListener('click', async () => {
  await save();
  const r = await chrome.runtime.sendMessage({ type: 'pruneStorage' });
  const rem = r?.removed || {};
  setOut($('pruneOut'), true, `Удалено: подстр. ${rem.subpages ?? 0}, аудит ${rem.auditLog ?? 0}, блобы ${rem.outboxBlobs ?? 0}`);
  refreshStorageStats();
});

$('exportAuditLog').addEventListener('click', async () => {
  $('exportOut').textContent = 'выгружаю…';
  const r = await chrome.runtime.sendMessage({ type: 'exportAuditLog' });
  const items = r?.items || [];
  const url = URL.createObjectURL(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `lens-full-audit-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(url);
  setOut($('exportOut'), true, `Выгружено записей: ${items.length}`);
});

$('exportAuditNDJSON')?.addEventListener('click', async () => {
  $('exportOut').textContent = 'выгружаю NDJSON…';
  const r = await chrome.runtime.sendMessage({ type: 'exportAuditNDJSON', maxItems: 2000 });
  const url = URL.createObjectURL(new Blob([r?.ndjson || ''], { type: 'application/x-ndjson' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `lens-full-audit-${new Date().toISOString().slice(0, 10)}.ndjson` });
  a.click();
  URL.revokeObjectURL(url);
  setOut($('exportOut'), true, `Выгружено NDJSON записей: ${r?.count ?? 0}`);
});

load();
