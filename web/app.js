'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------------- config ---------------- */
let cfg = {
  mode: 'local',
  engineChoice: 'auto', customEngine: '',
  modelDirs: [],
  remote: { url: '', key: '', model: '' },
  load: { ctx: 8192, ngl: 99, port: 8081, threads: 6, draft: '', parallel: 1, fa: 'auto', kvK: 'f16', kvV: 'f16', batch: 2048, ubatch: 512, noMmap: false, mlock: false, noKvOffload: false, extra: '' },
  server: { lan: false, apiKeyOn: false, apiKey: '', onDemand: false, idleMin: 0 }, apiIds: {},
  params: {
    temperature: 0.8, limitOn: false, maxTokens: 1024, overflow: 'Truncate Middle', stop: [],
    topK: 40, repeat: 1.1, repeatOn: true, presence: 0, presenceOn: false,
    topP: 0.95, topPOn: true, minP: 0.05, minPOn: true, schemaOn: false, schema: ''
  },
  think: { on: true, show: true, remoteFmt: 'kwargs' },
  theme: 'light', userName: 'Guest',
  systemPrompt: '', presets: {}, lastModel: '', modelDefaults: {}, profileState: null, hfToken: '', render: { remoteImages: false },
  tools: { defaultOn: false, builtin: {}, policy: {}, folder: '', searchUrl: '', allowLocal: false, scripts: [], mcp: [], timeout: 60 },
  docs: { embedModel: '', gpu: false, topK: 5, defaultOn: true }, voice: { stt: 'local', autoSend: false, tts: { voice: '', rate: 1, auto: false } }, speech: { cliPath: '', model: 'ggml-base.en.bin', lang: 'en', threads: 4 }, memory: { on: true },
  enginePrefer: { gpu: '', cpu: '' }, monitor: { show: true }, fitCheck: true
};
let saveTimer = null;
function saveCfg() { clearTimeout(saveTimer); saveTimer = setTimeout(() => api('/api/config', cfg).catch(() => { }), 300); }
async function api(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return r.json();
}
function toast(msg, ms = 3500) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms); }
const fmtSize = b => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b > 1e3 ? Math.round(b / 1e3) + ' KB' : b + ' B';
let pending = [];           // attachments waiting in the composer

/* ---------------- state ---------------- */
let models = [];            // scanned local models
let remoteModels = [];
let scanDirs = [];         // per-folder scan report from the backend
let env = { engines: [], gpu: '', root: '' };
let loaded = { name: '', path: '', ready: false, loading: false };
let store = { chats: [], folders: [], current: null };
let streaming = null;       // AbortController while generating

/* chats live in chats.json on disk (backed up automatically); older versions kept them in this browser's localStorage */
const normStore = s => { const o = { chats: Array.isArray(s.chats) ? s.chats : [], folders: Array.isArray(s.folders) ? s.folders : [], current: s.current || null }; if (!o.chats.some(c => c.id === o.current)) o.current = o.chats[0] ? o.chats[0].id : null; return o; };
let storeDirty = false, storeFlushing = false, storeFailed = false, storeTimer = null;
async function loadStore() {
  let disk = null; try { disk = await fetch('/api/chats').then(r => r.json()); } catch { }
  let old = null; try { old = JSON.parse(localStorage.getItem('studio.chats') || 'null'); } catch { }
  const has = s => !!(s && Array.isArray(s.chats) && s.chats.some(c => c && c.messages && c.messages.length));
  if (disk && Array.isArray(disk.chats) && disk.chats.length && (has(disk) || !has(old))) { store = normStore(disk); return; }
  if (old && Array.isArray(old.chats) && old.chats.length) {      // first run after the upgrade: move browser-stored chats to disk (the old copy is left untouched)
    store = normStore(old); storeDirty = true;
    if (await flushStore()) toast('Your ' + store.chats.length + ' chats were moved to disk and are now backed up automatically.', 6000);
  }
}
function saveStore() { storeDirty = true; clearTimeout(storeTimer); storeTimer = setTimeout(flushStore, 400); }
async function flushStore() {
  clearTimeout(storeTimer);
  if (storeFlushing) { storeDirty = true; return false; }
  if (!storeDirty) return true;
  storeFlushing = true; storeDirty = false;
  try {
    const r = await fetch('/api/chats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(store) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    storeFailed = false; return true;
  } catch (e) {
    storeDirty = true; if (!storeFailed) { storeFailed = true; toast('Could not save chats to disk: ' + e.message + ' (retrying)', 6000); }
    storeTimer = setTimeout(flushStore, 5000); return false;
  } finally { storeFlushing = false; if (storeDirty && !storeFailed) { clearTimeout(storeTimer); storeTimer = setTimeout(flushStore, 100); } }
}
window.flushStore = flushStore;     // the Electron shell calls this before the window closes
addEventListener('beforeunload', () => { if (storeDirty) try { fetch('/api/chats', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(store) }); } catch { } });
const curChat = () => store.chats.find(c => c.id === store.current);
const uid = () => Math.random().toString(36).slice(2, 10);

function newChat() {
  const c = { id: uid(), title: 'Unnamed Chat', folder: null, messages: [], ts: Date.now() };
  store.chats.unshift(c); store.current = c.id; saveStore(); renderSidebar(); renderMessages();
  $('#input').focus();
}

/* ---------------- navigation ---------------- */
function showView(v) {
  $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  $$('.view').forEach(x => x.classList.add('hidden'));
  $('#view-' + v).classList.remove('hidden');
  if (v === 'models') renderModelsTable();
  if (v === 'settings') renderSettings();
  if (typeof onViewChange === 'function') onViewChange(v);
  if (v === 'discover' && typeof onDiscoverView === 'function') onDiscoverView();
}
$$('#nav button').forEach(b => b.onclick = () => showView(b.dataset.view));
$('#btnSidebar').onclick = () => $('#sidebar').classList.toggle('hidden');
$('#btnPanel').onclick = () => $('#params').classList.toggle('collapsed');
const slug = n => String(n).replace(/[^A-Za-z0-9._\-]/g, '-').replace(/-+/g, '-').toLowerCase();
const apiId = x => (cfg.apiIds || {})[x.path] || slug(x.name);      // the name API clients use for this model

/* ---------------- model scanning / loading ---------------- */
async function scanModels() {
  if (cfg.mode !== 'local') return;
  try { const r = await api('/api/scan', { dirs: cfg.modelDirs }); models = r.models || []; scanDirs = r.dirs || []; } catch { models = []; scanDirs = []; }
  renderDraftSelect(); renderModelMenu(); if (!$('#view-settings').classList.contains('hidden')) renderSettings();
}

function updatePickerText() {
  if (typeof renderProfileBar === 'function') setTimeout(renderProfileBar, 0);
  const t = $('#modelPickerText');
  if (cfg.mode === 'remote') {
    t.textContent = cfg.remote.model ? cfg.remote.model : 'Set a model in Settings';
    $('#btnEject').disabled = true;
  } else if (loaded.loading) { t.textContent = 'Loading ' + loaded.name + (loaded.progress ? ' ' + loaded.progress.pct + '%' : '...'); $('#btnEject').disabled = false; }
  else if (loaded.ready) { t.textContent = loaded.name + (loaded.sleeping ? ' (sleeping)' : ''); $('#btnEject').disabled = false; }
  else { t.innerHTML = 'Select a model to load <kbd>Ctrl+L</kbd>'; $('#btnEject').disabled = true; }
  updateSend();
  if (typeof refreshModelUi === 'function') refreshModelUi();
}

function renderModelMenu() {
  const m = $('#modelMenu'); m.innerHTML = '';
  if (cfg.mode === 'remote') {
    m.innerHTML = '<div class="mh">Remote endpoint</div>';
    const list = remoteModels.length ? remoteModels : (cfg.remote.model ? [cfg.remote.model] : []);
    if (!list.length) m.innerHTML += '<div class="mh">Use Settings to fetch the model list</div>';
    list.forEach(id => { const d = document.createElement('div'); d.className = 'mi'; d.innerHTML = `<span>${esc(id)}</span>`; d.onclick = () => { cfg.remote.model = id; saveCfg(); updatePickerText(); m.classList.add('hidden'); }; m.appendChild(d); });
    return;
  }
  m.innerHTML = '<div class="mh">Local models</div>';
  if (!models.length) m.innerHTML += '<div class="mh">No .gguf files found. Add folders in Settings.</div>';
  models.forEach(x => {
    const d = document.createElement('div'); d.className = 'mi';
    d.innerHTML = `<span>${esc(x.name)}</span><small>${fmtSize(x.size)}</small>`;
    d.onclick = () => { m.classList.add('hidden'); loadModel(x); };
    m.appendChild(d);
  });
}
$('#modelPicker').onclick = e => { e.stopPropagation(); $('#modelMenu').classList.toggle('hidden'); };
document.addEventListener('click', () => $('#modelMenu').classList.add('hidden'));
document.addEventListener('keydown', e => { if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); $('#modelMenu').classList.toggle('hidden'); } });

function loadPayload(x) {
  const l = cfg.load;
  return { engine: cfg.engineChoice, customExe: cfg.customEngine, prefer: cfg.enginePrefer, model: x.path, ctx: l.ctx, ngl: l.ngl, threads: l.threads, port: l.port, draft: l.draft, parallel: l.parallel, fa: l.fa, kvK: l.kvK, kvV: l.kvV,
    batch: l.batch, ubatch: l.ubatch, noMmap: l.noMmap, mlock: l.mlock, noKvOffload: l.noKvOffload, extra: l.extra,
    lan: cfg.server.lan, apiKey: cfg.server.apiKeyOn ? cfg.server.apiKey : '', alias: apiId(x) };
}
async function loadModel(x) {
  if (typeof applyProfile === 'function') applyProfile(x);
  if (typeof fitGate === 'function' && !(await fitGate(x))) return;      // memory check (Phase 5)
  loaded = { name: x.name, path: x.path, ready: false, loading: true, alias: apiId(x) }; updatePickerText(); if (typeof renderServerModels === 'function') { renderServerModels(); if (typeof updateStatusUi === 'function') updateStatusUi(); }
  const r = await api('/api/load', loadPayload(x));
  if (r.error) { loaded = { name: '', path: '', ready: false, loading: false }; updatePickerText(); return toast(r.error, 7000); }
  loaded.alias = r.alias || loaded.alias; loaded.dirty = false; loaded.engine = r.engine || ''; if (typeof renderProfileBar === 'function') renderProfileBar();
  cfg.lastModel = x.path; saveCfg();
  for (let i = 0; i < 600; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!loaded.loading || loaded.path !== x.path) return;
    const s = await fetch('/api/status', { method: 'POST' }).then(r => r.json()).catch(() => null);
    if (!s) continue;
    if (s.progress && loaded.path === x.path) { loaded.progress = s.progress; updatePickerText(); if (typeof renderServerModels === 'function') renderServerModels(); }
    if (s.ready) { loaded.ready = true; loaded.loading = false; loaded.progress = null; updatePickerText(); renderModelsTable(); if (typeof renderServerModels === 'function') renderServerModels(); toast('Loaded ' + x.name + (loaded.engine ? ' on ' + loaded.engine : '')); return; }
    if (!s.running) { loaded = { name: '', path: '', ready: false, loading: false }; updatePickerText(); renderModelsTable(); return toast('Model failed to load: ' + (s.log || []).slice(-2).join(' | '), 9000); }
  }
  toast('Timed out waiting for the model to load.');
}
async function eject() { await api('/api/unload'); loaded = { name: '', path: '', ready: false, loading: false }; updatePickerText(); renderModelsTable(); }
$('#btnEject').onclick = eject;


/* ---------------- theme + user name ---------------- */
const userName = () => (cfg.userName || '').trim() || 'Guest';
function applyTheme() {
  const t = cfg.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('aperture.theme', t); } catch { }
  const b = $('#btnTheme'); if (b) { b.innerHTML = t === 'dark' ? '&#9728;' : '&#9790;'; b.title = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'; }
  $$('#themeSeg button').forEach(x => x.classList.toggle('on', x.dataset.theme === t));
}
function renderUser() {
  const n = userName(), ini = n.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'G';
  $('#userName').textContent = n; $('#userAvatar').textContent = ini; $('#s_avatar').textContent = ini;
  if (document.activeElement !== $('#s_userName')) $('#s_userName').value = cfg.userName === 'Guest' ? '' : (cfg.userName || '');
}
$('#btnTheme').onclick = () => { cfg.theme = cfg.theme === 'dark' ? 'light' : 'dark'; applyTheme(); saveCfg(); };
$$('#themeSeg button').forEach(b => b.onclick = () => { cfg.theme = b.dataset.theme; applyTheme(); saveCfg(); });
$('#userBtn').onclick = () => { showView('settings'); setTimeout(() => $('#s_userName').focus(), 50); };
$('#s_userName').oninput = e => { cfg.userName = e.target.value.trim() || 'Guest'; renderUser(); saveCfg(); const c = curChat(); if (c && !c.messages.length) renderMessages(); };

/* copy button under every code block (delegated, because streaming repaints the message) */
$('#messages').addEventListener('click', e => {
  const b = e.target.closest('.codecopy'); if (!b) return;
  const code = b.closest('.codeblock').querySelector('code').textContent;
  const done = () => { b.innerHTML = '&#10003; Copied'; clearTimeout(b._t); b._t = setTimeout(() => { b.innerHTML = '&#10064; Copy code'; }, 1500); };
  const fallback = () => { const t = document.createElement('textarea'); t.value = code; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); done(); } catch { toast('Could not copy'); } t.remove(); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, fallback); else fallback();
});

/* ---------------- sidebar ---------------- */
let openMenu = null;
function renderSidebar() {
  const q = $('#chatSearch').value.toLowerCase();
  const list = $('#chatList'); list.innerHTML = '';
  const mk = c => {
    const d = document.createElement('div'); d.className = 'chat-item' + (c.id === store.current ? ' active' : '');
    d.innerHTML = `<span class="t">${esc(c.title)}</span><button class="dots">&middot;&middot;&middot;</button>`;
    d.onclick = () => { store.current = c.id; saveStore(); renderSidebar(); renderMessages(); };
    d.querySelector('.dots').onclick = e => { e.stopPropagation(); chatMenu(c, e.target); };
    return d;
  };
  const match = c => !q || c.title.toLowerCase().includes(q) || allMsgs(c).some(m => (m.content || '').toLowerCase().includes(q));
  if (store.folders.length) { const l = document.createElement('div'); l.className = 'side-label'; l.textContent = 'Folders'; list.appendChild(l); }
  store.folders.forEach(f => {
    const kids = store.chats.filter(c => c.folder === f.id && match(c));
    const fd = document.createElement('div'); fd.className = 'folder';
    const h = document.createElement('div'); h.className = 'folder-head';
    h.innerHTML = `<span>${f.open === false ? '&#9656;' : '&#9662;'}</span><span style="flex:1">${esc(f.name)}</span>`;
    h.onclick = () => { f.open = f.open === false; saveStore(); renderSidebar(); };
    h.oncontextmenu = e => { e.preventDefault(); const n = prompt('Rename folder (empty = delete folder)', f.name); if (n === null) return; if (!n.trim()) { store.chats.forEach(c => { if (c.folder === f.id) c.folder = null; }); store.folders = store.folders.filter(x => x !== f); } else f.name = n.trim(); saveStore(); renderSidebar(); };
    fd.appendChild(h);
    if (f.open !== false) { const k = document.createElement('div'); k.className = 'kids'; kids.forEach(c => k.appendChild(mk(c))); fd.appendChild(k); }
    list.appendChild(fd);
  });
  const loose = store.chats.filter(c => !c.folder && match(c));
  if (loose.length) { const l = document.createElement('div'); l.className = 'side-label'; l.textContent = 'Recents'; list.appendChild(l); }
  loose.forEach(c => list.appendChild(mk(c)));
  $('#chatTitle').textContent = curChat() ? curChat().title : 'Unnamed Chat';
}
function chatMenu(c, anchor) {
  if (openMenu) openMenu.remove();
  const m = document.createElement('div'); m.className = 'menu'; m.style.cssText = 'position:fixed;width:190px;z-index:40';
  const r = anchor.getBoundingClientRect(); m.style.left = r.left + 'px'; m.style.top = r.bottom + 'px';
  const add = (label, fn) => { const d = document.createElement('div'); d.className = 'mi'; d.textContent = label; d.onclick = () => { m.remove(); openMenu = null; fn(); }; m.appendChild(d); };
  add('Chat settings...', () => { store.current = c.id; saveStore(); renderSidebar(); renderMessages(); openChatSettings(); });
  add('Rename', () => { const n = prompt('Chat name', c.title); if (n && n.trim()) { c.title = n.trim(); saveStore(); renderSidebar(); } });
  store.folders.forEach(f => add('Move to ' + f.name, () => { c.folder = f.id; saveStore(); renderSidebar(); }));
  if (c.folder) add('Remove from folder', () => { c.folder = null; saveStore(); renderSidebar(); });
  add('Export as JSON', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(c, null, 2)], { type: 'application/json' })); a.download = c.title.replace(/[^\w\- ]/g, '') + '.json'; a.click(); });
  add('Delete', () => { allMsgs(c).forEach(x => (x.att || []).forEach(a => ATT.del(a))); store.chats = store.chats.filter(x => x !== c); if (store.current === c.id) store.current = store.chats[0]?.id || null; if (!store.current) newChat(); saveStore(); renderSidebar(); renderMessages(); });
  document.body.appendChild(m); openMenu = m; setTimeout(() => document.addEventListener('click', () => { m.remove(); openMenu = null; }, { once: true }), 0);
}
$('#btnNewChat').onclick = newChat;
$('#chatSearch').oninput = renderSidebar;
$('#btnNewFolder').onclick = () => { const n = prompt('Folder name', 'New Folder'); if (n && n.trim()) { store.folders.push({ id: uid(), name: n.trim() }); saveStore(); renderSidebar(); } };

/* ---------------- messages ---------------- */
function msgEl(m, idx) {
  const d = document.createElement('div'); d.className = 'msg ' + m.role;
  const attHtml = (m.att && m.att.length) ? `<div class="atts">${m.att.map((a, i) => (a.kind === 'image' || a.kind === 'video')
    ? `<div class="att-big" data-i="${i}" title="${esc(a.name)}"><img alt="">${a.kind === 'video' ? '<span class="play">&#9654;</span>' : ''}<small>${esc(a.name)}</small></div>`
    : a.kind === 'text' ? `<div class="att-card" data-i="${i}"><div class="ac-h">&#128196; <b>${esc(a.name)}</b> <small>${fmtSize(a.size)}</small></div><div class="snip"></div></div>`
    : `<span class="att${a.kind === 'meta' ? ' bad' : ''}" data-i="${i}">&#128196; ${esc(a.name)} <small>${fmtSize(a.size)}</small></span>`).join('')}</div>` : '';
  const body = m.role === 'user' ? `${attHtml}${m.content ? `<div class="body">${esc(m.content)}</div>` : ''}`
    : `${m.steps && m.steps.length ? `<div class="steps">${stepsHtml(m)}</div>` : ''}${m.reasoning && (cfg.think ? cfg.think.show !== false : true) ? `<details class="think"><summary>Thought process</summary><div>${esc(m.reasoning)}</div></details>` : ''}<div class="body">${md(m.content || '')}</div>${sourcesHtml(m)}${m.stats ? `<div class="stats">${esc(m.stats)}</div>` : ''}`;
  const cc = curChat(), isLast = !!cc && idx === cc.messages.length - 1, bi = cc ? branchInfo(cc, m) : null;
  const cut = m.role === 'assistant' && isLast && !!m.content && ['length', 'abort', 'error'].includes(m.finish);
  const pager = bi ? `<div class="pager"><button data-b="-1" title="Previous version">&#8249;</button><span>${bi.cur + 1} / ${bi.n}</span><button data-b="1" title="Next version">&#8250;</button></div>` : '';
  d.innerHTML = `<div class="who">${m.role === 'user' ? esc(userName()) : esc(m.model || 'Assistant')}</div>${body}${cut ? `<div class="cutoff">${m.finish === 'length' ? 'Reached the length limit.' : 'The response was cut off.'} <button class="btn" data-a="cont">Continue</button></div>` : ''}${pager}<div class="actions"><button data-a="copy">Copy</button>${m.role === 'user' ? '<button data-a="edit">Edit</button>' : '<button data-a="regen">Regenerate</button><button data-a="speak">Read aloud</button>'}${m.role === 'assistant' && isLast && m.content && !cut ? '<button data-a="cont">Continue</button>' : ''}<button data-a="del">Delete</button></div>`;
  d.querySelector('[data-a=copy]').onclick = () => navigator.clipboard.writeText(m.content || '').then(() => toast('Copied', 1200));
  $$('[data-i]', d).forEach(el => { const a = m.att[+el.dataset.i]; el.style.cursor = 'pointer'; el.onclick = () => ATT.preview(a);
    const im = el.querySelector('img'); if (im) ATT.thumb(a).then(u => { if (u) im.src = u; });
    const sn = el.querySelector('.snip'); if (sn) ATT.head(a, 220).then(t => { sn.textContent = t.replace(/\s+/g, ' ').trim(); }); });
  d.querySelector('[data-a=del]').onclick = () => deleteMessage(idx);
  const rg = d.querySelector('[data-a=regen]'); if (rg) rg.onclick = () => regenerateAt(idx);
  const sp = d.querySelector('[data-a=speak]'); if (sp) sp.onclick = () => VOICE.toggle(m, sp);
  if (typeof wireToolMsg === 'function') wireToolMsg(d, m);
  const ed = d.querySelector('[data-a=edit]'); if (ed) ed.onclick = () => editMessage(idx);
  $$('[data-a=cont]', d).forEach(b => b.onclick = () => continueMessage(idx));
  $$('[data-b]', d).forEach(b => b.onclick = () => flip(idx, +b.dataset.b));
  return d;
}
const RM = { chat: '', show: 40, STEP: 40 };      // long chats: only the newest messages are drawn; older ones load on request
function renderMessages(keepTop) {
  const c = curChat(), box = $('#messages'), prevH = box.scrollHeight, prevTop = box.scrollTop; box.innerHTML = '';
  if (c && RM.chat !== c.id) { RM.chat = c.id; RM.show = RM.STEP; }
  if (!c || !c.messages.length) { box.innerHTML = `<div class="empty">Ready when you are${userName() === 'Guest' ? '' : ', ' + esc(userName())}.<small>Load a model (Ctrl+L) and start chatting.</small></div>`; }
  else {
    const n = c.messages.length, start = Math.max(0, n - RM.show);
    if (start > 0) { const b = document.createElement('button'); b.className = 'earlier'; b.textContent = `Show ${Math.min(RM.STEP, start)} earlier message${Math.min(RM.STEP, start) === 1 ? '' : 's'} (${start} hidden)`; b.onclick = () => { RM.show += RM.STEP; renderMessages(true); }; box.appendChild(b); }
    for (let i = start; i < n; i++) box.appendChild(msgEl(c.messages[i], i));
  }
  $('#chatArea').classList.toggle('is-empty', !c || !c.messages.length);
  box.scrollTop = keepTop ? box.scrollHeight - prevH + prevTop : box.scrollHeight; renderSidebar();
  if (typeof updateChatSetBtn === 'function') updateChatSetBtn();
}

/* ---------------- generation ---------------- */
function target() {
  if (cfg.mode === 'remote') return { base: cfg.remote.url.replace(/\/+$/, ''), model: cfg.remote.model, key: cfg.remote.key };
  return { base: `http://127.0.0.1:${cfg.load.port}/v1`, model: loaded.alias || loaded.name || 'local', key: cfg.server.apiKeyOn ? cfg.server.apiKey : '' };
}
const estTokens = s => typeof s === 'string' ? Math.ceil(s.length / 3.6) : Array.isArray(s) ? s.reduce((a, p) => a + (p.type === 'text' ? Math.ceil(p.text.length / 3.6) : 900), 0) : 0;
function fitContext(msgs, p = cfg.params) {
  const limit = cfg.mode === 'local' ? cfg.load.ctx - (p.limitOn ? p.maxTokens : 512) : Infinity;
  let total = msgs.reduce((a, m) => a + estTokens(m.content) + 4, 0);
  if (total <= limit || p.overflow === 'Stop at Limit') return msgs;
  const sys = msgs.filter(m => m.role === 'system'), rest = msgs.filter(m => m.role !== 'system');
  const last = rest[rest.length - 1];
  if (p.overflow === 'Rolling Window') {
    while (rest.length > 1 && sys.concat(rest).reduce((a, m) => a + estTokens(m.content) + 4, 0) > limit) rest.shift();
  } else { // Truncate Middle: keep first user turn + latest turns
    const first = rest.shift();
    while (rest.length > 1 && [first, ...sys, ...rest].reduce((a, m) => a + estTokens(m.content) + 4, 0) > limit) rest.shift();
    rest.unshift(first);
  }
  return sys.concat(rest);
}

function updateSend() {
  const b = $('#btnSend');
  b.className = 'send' + (streaming ? ' stop' : (($('#input').value.trim() || pending.length) ? ' ready' : ''));
  b.innerHTML = streaming ? '&#9632;' : '&#8593;';
}

function genPreflight() {
  const t = target();
  if (!t.base) { toast('Set the OpenAI-compatible URL in Settings.'); return false; }
  if (cfg.mode === 'local' && !loaded.ready) { toast(loaded.loading ? 'Model is still loading...' : 'Load a model first (Ctrl+L).'); return false; }
  if (cfg.mode === 'remote' && !t.model) { toast('Choose a model in Settings.'); return false; }
  return true;
}
/* opts: { cont: message to continue } | { bg, branch: { gid, prev } } for a new version of a message */
/* generate() and its helpers live in generate.js */

function send() {
  if (typeof VOICE !== 'undefined') VOICE.stop();
  if (streaming) { streaming.abort(); if (streaming.flush) streaming.flush(); return; }
  const v = $('#input').value.trim(); if (!v && !pending.length) return;
  if (pending.some(p => p.busy)) return toast('Still reading your files...');
  if (!curChat()) newChat();
  const att = pending.map(({ id, name, size, kind, chars, chunks, note, mime, hasBlob, frames, dur }) => ({ id, name, size, kind, chars, chunks, note, mime, hasBlob, frames, dur }));
  curChat().messages.push(att.length ? { role: 'user', content: v, att } : { role: 'user', content: v });
  pending = []; renderPending();
  $('#input').value = ''; autoGrow(); saveStore(); renderMessages(); generate();
}
function autoGrow() { const i = $('#input'); i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 240) + 'px'; updateSend(); }
$('#input').addEventListener('input', autoGrow);
$('#input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('#btnSend').onclick = send;

/* ---------------- parameters panel ---------------- */
const P = cfg.params;
function bindNum(id, key, sliderId, obj = () => cfg.params, parse = parseFloat) {
  const el = $('#' + id), sl = sliderId ? $('#' + sliderId) : null;
  const set = v => { if (!isNaN(v)) { obj()[key] = v; if (sl) sl.value = v; el.value = v; saveCfg(); } };
  el.onchange = () => set(parse(el.value)); if (sl) sl.oninput = () => set(parse(sl.value));
  return () => { el.value = obj()[key]; if (sl) sl.value = obj()[key]; };
}
function bindChk(id, key, obj = () => cfg.params, after) { const el = $('#' + id); el.onchange = () => { obj()[key] = el.checked; saveCfg(); after && after(); }; return () => { el.checked = !!obj()[key]; }; }
let syncers = [];
function initParams() {
  syncers = [
    bindNum('p_temperature', 'temperature', 'r_temperature'),
    bindChk('p_limitOn', 'limitOn', undefined, () => $('#limitRow').classList.toggle('hidden', !cfg.params.limitOn)),
    bindNum('p_maxTokens', 'maxTokens', null, undefined, v => parseInt(v)),
    bindNum('p_threads', 'threads', 'r_threads', () => cfg.load, v => parseInt(v)),
    bindNum('p_topK', 'topK', null, undefined, v => parseInt(v)),
    bindNum('p_repeat', 'repeat'), bindChk('on_repeat', 'repeatOn'),
    bindNum('p_presence', 'presence'), bindChk('on_presence', 'presenceOn'),
    bindNum('p_topP', 'topP', 'r_topP'), bindChk('on_topP', 'topPOn'),
    bindNum('p_minP', 'minP', 'r_minP'), bindChk('on_minP', 'minPOn'),
    bindChk('on_schema', 'schemaOn')
  ];
  $('#p_overflow').onchange = e => { cfg.params.overflow = e.target.value; saveCfg(); };
  $('#p_schema').onchange = e => { cfg.params.schema = e.target.value; saveCfg(); };
  $('#systemPrompt').onchange = e => { cfg.systemPrompt = e.target.value; saveCfg(); };
  $('#p_draft').onchange = e => { cfg.load.draft = e.target.value; saveCfg(); };
  $('#stopInput').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.value) { cfg.params.stop.push(e.target.value); e.target.value = ''; renderStops(); saveCfg(); } });
}
function renderStops() { $('#stopChips').innerHTML = cfg.params.stop.map((s, i) => `<span class="chip">${esc(s)} <b data-i="${i}">&times;</b></span>`).join(''); $$('#stopChips b').forEach(b => b.onclick = () => { cfg.params.stop.splice(+b.dataset.i, 1); renderStops(); saveCfg(); }); }
function syncParams() {
  syncers.forEach(f => f());
  $('#p_overflow').value = cfg.params.overflow; $('#p_schema').value = cfg.params.schema || ''; $('#systemPrompt').value = cfg.systemPrompt;
  $('#limitRow').classList.toggle('hidden', !cfg.params.limitOn); renderStops(); renderPresets(); renderDraftSelect();
}
function renderDraftSelect() {
  const s = $('#p_draft'); if (!s) return;
  s.innerHTML = '<option value="">Select a compatible draft model</option>' + models.map(m => `<option value="${esc(m.path)}">${esc(m.name)}</option>`).join('');
  s.value = cfg.load.draft || '';
}
function renderPresets() {
  const s = $('#presetSelect'); s.innerHTML = '<option value="">Select a Preset...</option>' + Object.keys(cfg.presets).map(n => `<option>${esc(n)}</option>`).join('');
}
$('#presetSelect').onchange = e => {
  const p = cfg.presets[e.target.value]; if (!p) return;
  cfg.params = JSON.parse(JSON.stringify(p.params)); cfg.systemPrompt = p.systemPrompt || ''; saveCfg(); syncParams(); e.target.value = '';
};
$('#btnSavePreset').onclick = () => { const n = prompt('Preset name'); if (!n || !n.trim()) return; cfg.presets[n.trim()] = { params: JSON.parse(JSON.stringify(cfg.params)), systemPrompt: cfg.systemPrompt }; saveCfg(); renderPresets(); toast('Saved preset ' + n.trim()); };
$('#btnDelPreset').onclick = () => { const names = Object.keys(cfg.presets); if (!names.length) return; const n = prompt('Delete which preset?\n' + names.join(', ')); if (n && cfg.presets[n]) { delete cfg.presets[n]; saveCfg(); renderPresets(); } };

/* ---------------- models page ---------------- */
function renderModelsTable() {
  const tb = $('#modelsTable tbody'); tb.innerHTML = '';
  $('#modelsEmpty').textContent = cfg.mode === 'remote' ? 'Connection mode is set to an OpenAI-compatible URL. Switch to Local models in Settings to use files on this PC.' : (models.length ? '' : 'No .gguf models found in your folders. Add folders in Settings.');
  models.forEach(x => {
    const tr = document.createElement('tr'); if (loaded.path === x.path) tr.className = 'loaded';
    const isLoaded = loaded.path === x.path && (loaded.ready || loaded.loading);
    tr.innerHTML = `<td>${esc(x.name)}</td><td style="font-family:Consolas;font-size:11.5px;color:var(--dim)">${esc(x.dir)}</td><td>${fmtSize(x.size)}</td><td class="fitcell" data-path="${esc(x.path)}"></td><td style="text-align:right"></td>`;
    const b = document.createElement('button'); b.className = 'btn'; b.textContent = isLoaded ? 'Eject' : 'Load';
    b.onclick = () => isLoaded ? eject() : (showView('chat'), loadModel(x));
    tr.lastElementChild.appendChild(b); tb.appendChild(tr);
  });
  if (typeof fillFitBadges === 'function') fillFitBadges();
}
$('#btnRescan').onclick = async () => { await scanModels(); renderModelsTable(); toast(models.length + ' models found'); };


/* ---------------- data: export / import / backups ---------------- */
function download(name, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
$('#btnExportAll').onclick = () => { download('studio-gpt-chats-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify({ format: 'studio-gpt-chats', version: 1, exported: new Date().toISOString(), chats: store.chats, folders: store.folders }, null, 1)); toast('Exported ' + store.chats.length + ' chats'); };
$('#btnImportChats').onclick = () => $('#importFile').click();
$('#importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    const chats = Array.isArray(j.chats) ? j.chats : (Array.isArray(j.messages) ? [j] : null);       // all-chats export, or a single chat from the chat menu
    if (!chats) throw new Error('not a chat export');
    const have = new Set(store.chats.map(c => c.id)), haveF = new Set(store.folders.map(x => x.id)); let added = 0, skipped = 0;
    (j.folders || []).forEach(x => { if (x && x.id && !haveF.has(x.id)) { store.folders.push({ id: x.id, name: String(x.name || 'Folder') }); haveF.add(x.id); } });
    chats.forEach(c => {
      if (!c || !Array.isArray(c.messages)) { skipped++; return; }
      if (have.has(c.id)) { skipped++; return; }
      store.chats.push({ id: c.id || uid(), title: String(c.title || 'Imported Chat'), folder: haveF.has(c.folder) ? c.folder : null, messages: c.messages, ts: c.ts || Date.now(), groups: c.groups && typeof c.groups === 'object' ? c.groups : undefined, sys: typeof c.sys === 'string' ? c.sys : undefined, params: c.params && typeof c.params === 'object' ? c.params : undefined, think: typeof c.think === 'boolean' ? c.think : undefined }); have.add(c.id); added++;
    });
    saveStore(); renderSidebar(); toast(`Imported ${added} chat${added === 1 ? '' : 's'}` + (skipped ? `, skipped ${skipped} already here` : '') + '. Attached files are not included in exports.', 6000);
  } catch (err) { toast('Could not import: ' + err.message, 5000); }
};
async function renderBackups() {
  const box = $('#backupList'); let r; try { r = await fetch('/api/chats/backups').then(x => x.json()); } catch { return; }
  $('#chatsPath').textContent = r.file || '';
  box.innerHTML = r.backups.length ? '' : '<div class="hint">No backups yet. One is made automatically the first time chats are saved each day.</div>';
  r.backups.forEach(b => {
    const d = document.createElement('div'); d.className = 'listrow';
    d.innerHTML = `<span class="t">${esc(b.name === 'chats.json.bak' ? 'Previous save' : b.name.replace(/^chats-|\.json$/g, ''))}</span><small>${b.chats == null ? '?' : b.chats} chats - ${fmtSize(b.size)}</small><button class="btn">Restore</button>`;
    d.querySelector('button').onclick = async () => {
      if (!confirm('Replace your current chats with this backup? Your current chats are backed up first, so you can undo this.')) return;
      const x = await api('/api/chats/restore', { name: b.name }); if (x.error) return toast(x.error);
      store = { chats: [], folders: [], current: null }; await loadStore(); if (!store.chats.length) newChat(); renderSidebar(); renderMessages(); renderBackups(); toast('Backup restored');
    };
    box.appendChild(d);
  });
}

/* ---------------- settings page ---------------- */
function renderSettings() {
  const local = cfg.mode === 'local';
  $('#modeLocal').classList.toggle('on', local); $('#modeRemote').classList.toggle('on', !local);
  $('#localBox').classList.toggle('hidden', !local); $('#remoteBox').classList.toggle('hidden', local);
  $('#s_remoteUrl').value = cfg.remote.url; $('#s_remoteKey').value = cfg.remote.key; $('#s_remoteModel').value = cfg.remote.model;
  $('#s_ctx').value = cfg.load.ctx; $('#s_ngl').value = cfg.load.ngl; $('#s_port').value = cfg.load.port;
  renderEngine(); renderDirs();
  renderRemoteList();
  applyTheme(); renderUser(); renderBackups();
  $('#s_thinkOn').checked = !!cfg.think.on; $('#s_thinkShow').checked = cfg.think.show !== false;
  $('#s_hfToken').value = cfg.hfToken || ''; $('#s_remoteImg').checked = !!(cfg.render && cfg.render.remoteImages); $('#s_thinkFmt').value = cfg.think.remoteFmt || 'kwargs'; $('#thinkRemoteBox').classList.toggle('hidden', local);
}
$('#s_thinkOn').onchange = e => { cfg.think.on = e.target.checked; saveCfg(); };
$('#s_hfToken').onchange = e => { cfg.hfToken = e.target.value.trim(); saveCfg(); };
$('#s_remoteImg').onchange = e => { cfg.render = { ...(cfg.render || {}), remoteImages: e.target.checked }; saveCfg(); renderMessages(); };
$('#s_thinkShow').onchange = e => { cfg.think.show = e.target.checked; saveCfg(); renderMessages(); };
$('#s_thinkFmt').onchange = e => { cfg.think.remoteFmt = e.target.value; saveCfg(); };
function renderRemoteList() {
  const l = $('#remoteModelList'); l.innerHTML = '';
  remoteModels.forEach(id => { const d = document.createElement('div'); d.className = 'listrow' + (id === cfg.remote.model ? ' sel' : ''); d.innerHTML = `<span class="t">${esc(id)}</span>`; d.onclick = () => { cfg.remote.model = id; $('#s_remoteModel').value = id; saveCfg(); renderRemoteList(); updatePickerText(); }; l.appendChild(d); });
}
function setMode(m) { cfg.mode = m; saveCfg(); renderSettings(); updatePickerText(); renderModelMenu(); if (m === 'local') scanModels(); }
$('#modeLocal').onclick = () => setMode('local'); $('#modeRemote').onclick = () => setMode('remote');
$('#s_remoteUrl').onchange = e => { cfg.remote.url = e.target.value.trim(); saveCfg(); };
$('#s_remoteKey').onchange = e => { cfg.remote.key = e.target.value.trim(); saveCfg(); };
$('#s_remoteModel').onchange = e => { cfg.remote.model = e.target.value.trim(); saveCfg(); updatePickerText(); renderModelMenu(); };
$('#s_ctx').onchange = e => { cfg.load.ctx = parseInt(e.target.value) || 8192; saveCfg(); };
$('#s_ngl').onchange = e => { cfg.load.ngl = parseInt(e.target.value) || 0; saveCfg(); };
$('#s_port').onchange = e => { cfg.load.port = parseInt(e.target.value) || 8081; saveCfg(); };
$('#btnFetchModels').onclick = async () => {
  const st = $('#remoteStatus'); st.textContent = 'Fetching...';
  try {
    const h = { 'X-Target': cfg.remote.url.replace(/\/+$/, '') }; if (cfg.remote.key) h['Authorization'] = 'Bearer ' + cfg.remote.key;
    const r = await fetch('/proxy/models', { headers: h }); const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || ('HTTP ' + r.status));
    remoteModels = (j.data || []).map(x => x.id).sort(); st.textContent = remoteModels.length + ' models found. Click one to select it.';
    renderRemoteList(); renderModelMenu();
  } catch (e) { st.textContent = 'Could not fetch models: ' + e.message + ' (you can still type a model name).'; }
};
/* engine: Auto / GPU / CPU, found automatically next to Studio */
async function loadEnv() { try { env = await api('/api/env', { prefer: cfg.enginePrefer }); } catch { } if (!$('#view-settings').classList.contains('hidden')) renderSettings(); }
function renderEngine() {
  const ch = cfg.engineChoice, byKind = k => env.engines.find(e => e.kind === k);
  $$('#engineSeg button').forEach(b => { const k = b.dataset.eng; b.classList.toggle('on', ch === k); b.disabled = false; b.title = k === 'auto' ? '' : (byKind(k) ? byKind(k).rel : 'not found'); });
  let msg;
  if (ch === 'custom') msg = cfg.customEngine ? 'Using custom engine: ' + cfg.customEngine : 'Custom engine selected but no path is set.';
  else if (ch === 'auto') msg = env.autoKind ? (env.gpu ? env.gpu + ' detected, using ' : 'No NVIDIA GPU detected, using ') + env.autoName + '  -  ' + env.autoPath : 'No llama-server found. Put one in the "runtimes" folder next to Studio (runtimes\\gpu and runtimes\\cpu).';
  else { const e = byKind(ch); msg = e ? e.name + '  -  ' + e.rel : 'No ' + (ch === 'gpu' ? 'GPU' : 'CPU') + ' llama-server found. Put it in "runtimes\\' + ch + '" next to Studio.'; }
  $('#engineInfo').textContent = msg; $('#engineInfo').classList.toggle('warnc', /No .*found|no path/.test(msg));
  $('#s_customEngine').value = cfg.customEngine || '';
  const found = env.engines.length ? 'Found: ' + env.engines.map(e => e.name + ' (' + e.rel + ')').join('; ') : '';
  $('#engineFound').textContent = found;
}
$$('#engineSeg button').forEach(b => b.onclick = () => { cfg.engineChoice = b.dataset.eng; saveCfg(); renderEngine(); if (loaded.ready) markDirty(); });
$('#btnUseCustom').onclick = () => { cfg.customEngine = $('#s_customEngine').value.trim().replace(/^"|"$/g, ''); cfg.engineChoice = cfg.customEngine ? 'custom' : 'auto'; saveCfg(); renderEngine(); };

/* model folders: automatic ones (read-only) + your own */
const toRel = p => { const r = (env.root || '').toLowerCase(), q = p.toLowerCase(); return r && q.startsWith(r + '\\') || r && q.startsWith(r + '/') ? p.slice(env.root.length + 1) : p; };
function renderDirs() {
  const dl = $('#dirList'); dl.innerHTML = '';
  const rows = scanDirs.length ? scanDirs : cfg.modelDirs.map(p => ({ path: p, rel: p, auto: false, exists: true, count: '?' }));
  rows.filter(r => !(r.auto && r.exists === false)).forEach(r => {
    const d = document.createElement('div'); d.className = 'listrow';
    const status = r.exists === false ? '<small class="warnc">folder not found</small>' : '<small>' + r.count + ' model' + (r.count === 1 ? '' : 's') + '</small>';
    d.innerHTML = `<span class="t" title="${esc(r.path)}">${esc(r.rel || r.path)}</span>${status}${r.auto ? '<small class="tag">automatic</small>' : '<button class="icon-btn sm" title="Remove">&times;</button>'}`;
    const x = d.querySelector('button'); if (x) x.onclick = async () => { const i = cfg.modelDirs.findIndex(m => m === r.rel || m === r.path || toRel(m) === r.rel); if (i >= 0) cfg.modelDirs.splice(i, 1); saveCfg(); await scanModels(); renderSettings(); };
    dl.appendChild(d);
  });
  $('#scanSummary').textContent = models.length + ' model' + (models.length === 1 ? '' : 's') + ' found in total.' + (env.lmStudio ? ' LM Studio models folder detected.' : '');
}
$('#btnRescan2').onclick = async () => { await scanModels(); renderSettings(); toast(models.length + ' models found'); };

/* folder picker */
let pickCb = null, browseCur = '';
async function browse(p) {
  const r = await api('/api/browse', { path: p });
  if (r.error) { $('#browseErr').textContent = r.error; return; }
  $('#browseErr').textContent = ''; browseCur = r.path; $('#browsePath').value = r.path; $('#browseUp').dataset.parent = r.parent ?? '';
  $('#browsePick').disabled = !r.path; $('#browseInfo').textContent = r.path ? (r.gguf ? r.gguf + ' .gguf file' + (r.gguf === 1 ? '' : 's') + ' in this folder' : 'No .gguf files directly in this folder (subfolders are searched too)') : 'Pick a drive';
  const l = $('#browseList'); l.innerHTML = '';
  const add = (txt, path, cls) => { const e = document.createElement('div'); if (cls) e.className = cls; e.textContent = txt; e.onclick = () => browse(path); l.appendChild(e); };
  (r.quick || []).forEach(q => { if (!r.path) add('\u2B50 ' + q.name, q.path, 'quick'); });
  r.dirs.forEach(d => add('\uD83D\uDCC1 ' + d.name, d.path));
  if (!r.dirs.length && r.path) l.innerHTML = '<div class="hint pad">No subfolders</div>';
}
function pickFolder(cb) { pickCb = cb; $('#modal').classList.remove('hidden'); browse(env.root || ''); }
$('#browsePath').addEventListener('keydown', e => { if (e.key === 'Enter') browse(e.target.value.trim()); });
$('#browseUp').onclick = () => browse($('#browseUp').dataset.parent || '');
$('#modalClose').onclick = () => $('#modal').classList.add('hidden');
$('#browsePick').onclick = () => { if (browseCur && pickCb) pickCb(browseCur); $('#modal').classList.add('hidden'); };
$('#btnAddDir').onclick = () => pickFolder(async p => { const v = toRel(p); if (!cfg.modelDirs.includes(v)) { cfg.modelDirs.push(v); saveCfg(); await scanModels(); renderSettings(); toast(models.length + ' models found'); } });

/* ---------------- boot ---------------- */
(async function boot() {
  try { const c = await fetch('/api/config').then(r => r.json()); if (c && Object.keys(c).length) { cfg = { ...cfg, ...c, params: { ...cfg.params, ...(c.params || {}) }, load: { ...cfg.load, ...(c.load || {}) }, remote: { ...cfg.remote, ...(c.remote || {}) }, server: { ...cfg.server, ...(c.server || {}) }, think: { ...cfg.think, ...(c.think || {}) }, render: { ...cfg.render, ...(c.render || {}) }, modelDefaults: c.modelDefaults || {} }; } } catch { }
  applyTheme(); renderUser();
  if (cfg.engines) { delete cfg.engines; delete cfg.engine; }   // older versions stored absolute engine paths
  cfg.modelDirs = (cfg.modelDirs || []).filter(d => !/llama\.cpp-GPU-NVIDIA CUDA\\.*\\models$|llama-cpu-tiny\\models$/i.test(d));
  await loadStore(); if (!store.chats.length || !curChat()) { if (!store.chats.length) newChat(); else store.current = store.chats[0].id; }
  initParams(); syncParams(); renderSidebar(); renderMessages(); updatePickerText();
  await loadEnv(); await scanModels(); renderModelMenu();
  const s = await fetch('/api/status', { method: 'POST' }).then(r => r.json()).catch(() => null);   // adopt a model that is still running
  if (s && s.ready) { loaded = { alias: s.alias, name: s.model.replace(/\.gguf$/i, ''), path: (models.find(m => m.file === s.model) || {}).path || '', ready: true, loading: false }; updatePickerText(); }
  autoGrow();
  if (s && s.running && !s.ready) {          // page opened or reloaded while a model is still starting: show its progress
    loaded = { alias: s.alias, name: s.model.replace(/\.gguf$/i, ''), path: s.path || '', ready: false, loading: true, progress: s.progress }; updatePickerText();
    for (let i = 0; i < 600 && loaded.loading; i++) {
      const t = await fetch('/api/status', { method: 'POST' }).then(r => r.json()).catch(() => null);
      if (t) { loaded.progress = t.progress; if (t.ready) { loaded.ready = true; loaded.loading = false; loaded.progress = null; } else if (!t.running) { loaded = { name: '', path: '', ready: false, loading: false }; } updatePickerText(); renderModelsTable(); if (typeof renderServerModels === 'function') renderServerModels(); }
      if (!loaded.loading) break; await new Promise(r => setTimeout(r, 1000));
    }
  }
})();
