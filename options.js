// Rox Lens options page. Defaults mirror background.js DEFAULTS.
const DEFAULTS = {
  baseUrl: 'https://api.groq.com/openai/v1', apiKey: '', model: 'qwen/qwen3.8-27b', temperature: 0.4,
  maxContextChars: 120000, maxSectionTokens: 2048,
  language: 'Russian', autoSummary: true, profile: '', slackMode: 'off', slackWebhook: '', slackToken: '', slackChannel: '',
  sendHighlights: true, sendOverlays: true, sendSnippets: true, threadReplies: true, prefetch: true, opacity: 0.8, width: 620,
  theme: 'auto', dock: 'right'
};
const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(DEFAULTS);
let effectiveDefaults = { ...DEFAULTS };

function setOut(el, ok, text) { el.className = 'out ' + (ok ? 'ok' : 'bad'); el.textContent = text; }

function syncSlackBoxes() {
  $('webhookBox').classList.toggle('hide', $('slackMode').value !== 'webhook');
  $('botBox').classList.toggle('hide', $('slackMode').value !== 'bot');
}

function syncPreset() {
  const opt = [...$('preset').options].find((o) => o.value === $('baseUrl').value);
  $('preset').value = opt ? opt.value : 'custom';
}

async function load() {
  // Background merges built-in defaults, defaults.local.json and saved settings.
  const r = await chrome.runtime.sendMessage({ type: 'getSettings' });
  effectiveDefaults = { ...DEFAULTS, ...(r.defaults || {}) };
  const s = { ...DEFAULTS, ...(r.settings || {}) };
  for (const k of FIELDS) {
    const el = $(k);
    if (el.type === 'checkbox') el.checked = !!s[k]; else el.value = s[k];
  }
  syncPreset();
  syncSlackBoxes();
  refreshQueue();
}

function read() {
  const s = {};
  for (const k of FIELDS) {
    const el = $(k);
    s[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value.trim();
  }
  s.opacity = Math.min(1, Math.max(0.6, s.opacity || DEFAULTS.opacity));
  s.width = Math.min(900, Math.max(320, s.width || DEFAULTS.width));
  if (!['auto', 'dark', 'light'].includes(s.theme)) s.theme = DEFAULTS.theme;
  if (!['left', 'right'].includes(s.dock)) s.dock = DEFAULTS.dock;
  return s;
}

async function save() {
  const s = read();
  if (s.slackMode === 'webhook' && s.slackWebhook && !/^https:\/\//.test(s.slackWebhook)) {
    return setOut($('saveOut'), false, 'Webhook URL must start with https://');
  }
  // Store only what differs from the defaults, so a rotated key in defaults.local.json still applies.
  const changed = Object.fromEntries(Object.entries(s).filter(([k, v]) => v !== effectiveDefaults[k]));
  await chrome.storage.local.set({ settings: changed });
  setOut($('saveOut'), true, 'Saved');
}

async function refreshQueue() {
  const r = await chrome.runtime.sendMessage({ type: 'outboxStatus' });
  $('queue').textContent = `${r.pending} pending, ${r.dead} failed${r.lastError ? ` (last error: ${r.lastError})` : ''}`;
}

$('preset').addEventListener('change', () => { if ($('preset').value !== 'custom') $('baseUrl').value = $('preset').value; });
$('baseUrl').addEventListener('input', syncPreset);
$('slackMode').addEventListener('change', syncSlackBoxes);
$('save').addEventListener('click', save);

$('testLLM').addEventListener('click', async () => {
  await save();
  $('llmOut').textContent = 'testing…';
  const r = await chrome.runtime.sendMessage({ type: 'testLLM' });
  setOut($('llmOut'), r.ok, r.ok ? `OK in ${r.ms} ms: "${r.text}"` : r.error);
});

$('testSlack').addEventListener('click', async () => {
  await save();
  $('slackOut').textContent = 'sending…';
  const r = await chrome.runtime.sendMessage({ type: 'testSlack' });
  setOut($('slackOut'), r.ok, r.ok ? 'Delivered' : r.error);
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

load();
