'use strict';
/* Phase 3: right-panel tabs (Info / Load / Inference), Server tab, logs, remote access */
let infoCache = {}, paneCur = 'inf', logOff = 0, logGen = -1, logTimer = null, netIps = null;

/* ---------- panel tabs ---------- */
function setPane(p) {
  paneCur = p;
  $$('.p-tabs button').forEach(b => b.classList.toggle('on', b.dataset.pane === p));
  $$('.pane').forEach(x => x.classList.toggle('hidden', x.id !== 'pane-' + p));
  if (p === 'info') renderInfo(); if (p === 'load') syncLoadPane();
}
$$('.p-tabs button').forEach(b => b.onclick = () => setPane(b.dataset.pane));

async function getInfo() {
  if (!loaded.path) return null;
  if (!infoCache[loaded.path]) { try { infoCache[loaded.path] = await api('/api/gguf', { path: loaded.path }); } catch { return null; } }
  return infoCache[loaded.path];
}
async function renderInfo() {
  const g = await getInfo();
  const rows = g && !g.error ? [['Model', g.name || loaded.name], ['File', g.file], ['Format', 'GGUF'], ['Quantization', g.quant || '?'], ['Arch', g.arch || '?'],
  ['Parameters', g.sizeLabel || '?'], ['Capabilities', g.vision ? 'Vision (' + g.mmproj + ')' : 'Text'], ['Max context', g.ctxTrain ? g.ctxTrain.toLocaleString() : '?'], ['Layers', g.blocks || '?'], ['Size on disk', fmtSize(g.size)]]
    : [['Model', loaded.name || 'No model loaded']];
  $('#infoKv').innerHTML = rows.map(r => `<div><span>${esc(r[0])}</span><b>${esc(r[1])}</b></div>`).join('');
  $('#apiIdent').textContent = loaded.alias || '-';
  $('#apiUrlBox').textContent = reachBase();
}
$$('[data-copy]').forEach(b => b.onclick = () => navigator.clipboard.writeText($(b.dataset.copy).textContent).then(() => toast('Copied', 1200)));

/* ---------- Load pane ---------- */
function syncLoadPane() {
  const l = cfg.load, g = infoCache[loaded.path];
  const max = g && g.ctxTrain ? g.ctxTrain : 131072;
  $('#l_ctxR').max = max; $('#l_ctxMax').textContent = g && g.ctxTrain ? g.ctxTrain : '?';
  $('#l_nglR').max = Math.max(99, g && g.blocks ? g.blocks + 1 : 0); $('#l_blocks').textContent = g && g.blocks ? g.blocks : '?';
  $('#l_ctx').value = $('#l_ctxR').value = l.ctx; $('#l_ngl').value = $('#l_nglR').value = l.ngl;
  $('#l_parallel').value = l.parallel; $('#l_fa').value = l.fa; $('#l_kvK').value = l.kvK; $('#l_kvV').value = l.kvV;
  $('#l_batch').value = l.batch; $('#l_ubatch').value = l.ubatch; $('#l_noMmap').checked = l.noMmap; $('#l_mlock').checked = l.mlock; $('#l_nokv').checked = l.noKvOffload; $('#l_extra').value = l.extra;
  $('#btnApplyLoad').textContent = loaded.ready || loaded.loading ? 'Reload model with these settings' : 'Load a model first (Ctrl+L)';
  $('#btnApplyLoad').disabled = !loaded.path;
}
['f16', 'q8_0', 'q4_0', 'q4_1', 'q5_0', 'q5_1', 'iq4_nl', 'bf16', 'f32'].forEach(t => { $('#l_kvK').add(new Option(t, t)); $('#l_kvV').add(new Option(t, t)); });
function bindLoad(id, key, parse) {
  const el = $('#' + id); const on = () => { const v = parse ? parse(el.value) : (el.type === 'checkbox' ? el.checked : el.value); if (typeof v === 'number' && isNaN(v)) return; cfg.load[key] = v; saveCfg(); markDirty(); };
  el.onchange = on; return on;
}
function markDirty() { if (loaded.ready) { loaded.dirty = true; $('#loadDirty').textContent = 'Changes apply after reloading the model.'; } }
const iv = v => parseInt(v);
bindLoad('l_parallel', 'parallel', iv); bindLoad('l_fa', 'fa'); bindLoad('l_kvK', 'kvK'); bindLoad('l_kvV', 'kvV'); bindLoad('l_batch', 'batch', iv); bindLoad('l_ubatch', 'ubatch', iv);
bindLoad('l_noMmap', 'noMmap'); bindLoad('l_mlock', 'mlock'); bindLoad('l_nokv', 'noKvOffload'); bindLoad('l_extra', 'extra');
$('#l_ctx').onchange = () => { const v = iv($('#l_ctx').value); if (v > 0) { cfg.load.ctx = v; $('#l_ctxR').value = v; saveCfg(); markDirty(); } };
$('#l_ctxR').oninput = () => { cfg.load.ctx = iv($('#l_ctxR').value); $('#l_ctx').value = cfg.load.ctx; saveCfg(); markDirty(); };
$('#l_ngl').onchange = () => { const v = iv($('#l_ngl').value); if (v >= 0) { cfg.load.ngl = v; $('#l_nglR').value = v; saveCfg(); markDirty(); } };
$('#l_nglR').oninput = () => { cfg.load.ngl = iv($('#l_nglR').value); $('#l_ngl').value = cfg.load.ngl; saveCfg(); markDirty(); };
$('#btnApplyLoad').onclick = () => { const x = models.find(m => m.path === loaded.path); if (x) { loadModel(x); toast('Reloading...', 1500); } };

/* ---------- model UI refresh (called whenever loaded state changes) ---------- */
function refreshModelUi() {
  $('#pModelName').textContent = loaded.name || 'No model loaded';
  if (loaded.path && !infoCache[loaded.path]) getInfo().then(() => { if (paneCur === 'info') renderInfo(); if (paneCur === 'load') syncLoadPane(); });
  if (paneCur === 'info') renderInfo(); if (paneCur === 'load') syncLoadPane();
  renderServerModels(); updateStatusUi();
}

/* ---------- Server view ---------- */
let netPoll = null;
function onViewChange(v) {
  const panel = $('#params');
  if (v === 'server') { $('#view-server').appendChild(panel); panel.classList.remove('collapsed'); if (!onViewChange.seen) { onViewChange.seen = 1; setPane('info'); } startLogs(); loadNet(); renderServerModels(); updateStatusUi(); renderDocs(); }
  else { stopLogs(); if (v === 'chat') $('#view-chat').appendChild(panel); }
  $('#btnPanel').style.visibility = (v === 'chat' || v === 'server') ? '' : 'hidden';
}
async function loadNet() { try { netIps = (await api('/api/netinfo')).ips || []; } catch { netIps = []; } updateStatusUi(); }
function lanIp() { const ok = (netIps || []).find(i => !i.ip.startsWith('169.254.')); return (ok || (netIps || [])[0] || {}).ip; }
const scheme = () => cfg.server.https ? 'https' : 'http';
function reachBase() { const p = cfg.load.port; return cfg.server.lan && lanIp() ? `${scheme()}://${lanIp()}:${p}/v1` : `${scheme()}://127.0.0.1:${p}/v1`; }

function updateStatusUi() {
  const on = loaded.ready || loaded.loading;
  $('#srvStatusText').textContent = loaded.loading ? 'Loading' : loaded.sleeping ? 'Sleeping (idle)' : loaded.ready ? 'Running' : 'Stopped';
  $('#srvToggle').checked = on;
  $('#reachUrl').textContent = reachBase(); $('#reachLabel').textContent = cfg.server.lan ? 'Reachable on network at:' : 'Reachable at (this PC only):';
  const n = $('#srvNet'), ips = (netIps || []).filter(i => !i.ip.startsWith('169.254.'));
  if (cfg.server.lan) {
    n.classList.remove('hidden');
    n.innerHTML = `<b>Remote access is on.</b> Other devices on your network can use:<br>` + (ips.length ? ips.map(i => `<code>${scheme()}://${esc(i.ip)}:${cfg.load.port}/v1</code> <small>(${esc(i.name)})</small>`).join('<br>') : 'No network address found.') +
      `<br><small>${(cfg.server.apiKeyOn && cfg.server.apiKey) || (typeof PRIV !== 'undefined' && PRIV.keyCount > 0) ? 'API key required.' + (cfg.server.https ? ' Encrypted (HTTPS).' : ' <span class="warnc">Not encrypted.</span>') : '<span class="warnc">No API key set: anyone on your network can use this model. Set one in Server Settings.</span>'}</small>`;
  } else n.classList.add('hidden');
  const mk = $('#endpointList'), b = reachBase().replace(/\/v1$/, '');
  mk.innerHTML = ['GET /v1/models', 'POST /v1/chat/completions', 'POST /v1/completions', 'POST /v1/embeddings', 'GET /health', 'GET /props', 'GET /metrics (if enabled)'].map(e => `<div class="ep"><code>${e}</code></div>`).join('') + `<div class="hint">Base: ${esc(b)}</div>`;
}
function renderServerModels() {
  const box = $('#srvModels'); if (!box) return;
  if (!loaded.path && !loaded.loading && !loaded.ready) { box.innerHTML = '<div class="hint pad">No model loaded. Click "Load Model".</div>'; return; }
  const g = infoCache[loaded.path] || {};
  box.innerHTML = `<div class="loaded-card"><div class="lc-top"><span class="ready ${loaded.ready && !loaded.sleeping ? '' : 'wait'}">${loaded.sleeping ? 'SLEEPING' : loaded.ready ? 'READY' : 'LOADING'}</span></div>
  ${loaded.loading ? (pr => `<div class="lc-prog" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pr.pct}"><div class="lc-bar"><i style="width:${pr.pct}%"></i></div><div class="lc-pct"><b>${pr.pct}%</b><span>${esc(pr.stage || 'Starting')}${pr.est ? ' (estimated)' : ''}${pr.secs ? ' · ' + pr.secs + 's' : ''}</span></div></div>`)(loaded.progress || { pct: 0, stage: 'Starting' }) : ''}
  <div class="lc-row"><code class="idpill">llm <b>${esc(loaded.alias || loaded.name)}</b></code>${g.vision ? '<span class="cap" title="Vision">&#128065;</span>' : ''}<button class="icon-btn sm" id="lcCopy" title="Copy identifier">&#10064;</button>
  <span class="spacer"></span><span class="meta">Size ${g.size ? fmtSize(g.size) : '?'}</span><span class="meta">Parallel ${cfg.load.parallel}</span><button class="btn" id="lcEject">&#9167; Eject</button></div></div>`;
  $('#lcEject').onclick = eject; $('#lcCopy').onclick = () => navigator.clipboard.writeText(loaded.alias || loaded.name).then(() => toast('Copied', 1200));
}
$('#srvToggle').onchange = e => { if (!e.target.checked) eject(); else if (loaded.path) { const x = models.find(m => m.path === loaded.path); if (x) loadModel(x); } else { e.target.checked = false; $('#modelMenu').classList.remove('hidden'); toast('Pick a model to start the server.'); } };
$('#btnSrvLoad').onclick = e => { e.stopPropagation(); $('#modelMenu').classList.toggle('hidden'); };
$('#btnCopyUrl').onclick = () => navigator.clipboard.writeText($('#reachUrl').textContent).then(() => toast('Copied', 1200));
$$('#devSide [data-dev]').forEach(b => b.onclick = () => { $$('#devSide [data-dev]').forEach(x => x.classList.toggle('on', x === b)); $('#dev-server').classList.toggle('hidden', b.dataset.dev !== 'server'); $('#dev-docs').classList.toggle('hidden', b.dataset.dev !== 'docs'); });
function renderDocs() {
  const u = reachBase(), k = cfg.server.apiKeyOn && cfg.server.apiKey ? cfg.server.apiKey : 'not-needed', id = loaded.alias || 'your-model';
  $('#docCurl').textContent = `curl ${u}/chat/completions \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer ${k}" \\\n  -d '{"model":"${id}","messages":[{"role":"user","content":"Hello"}]}'`;
  $('#docPy').textContent = `from openai import OpenAI\nc = OpenAI(base_url="${u}", api_key="${k}")\nr = c.chat.completions.create(model="${id}", messages=[{"role":"user","content":"Hello"}])\nprint(r.choices[0].message.content)`;
  $('#docJs').textContent = `const r = await fetch("${u}/chat/completions", {\n  method: "POST",\n  headers: { "Content-Type": "application/json", "Authorization": "Bearer ${k}" },\n  body: JSON.stringify({ model: "${id}", messages: [{ role: "user", content: "Hello" }] })\n});\nconsole.log((await r.json()).choices[0].message.content);`;
}

/* ---------- logs ---------- */
const logBody = $('#logBody'); let logTxt = '';
function colorize(line) {
  const m = line.match(/^(\S+ )?(.*)$/); const l = esc(line);
  if (/\b(error|failed|fatal)\b/i.test(line)) return `<div class="ll err">${l}</div>`;
  if (/\bwarn/i.test(line) || /^W /.test(line)) return `<div class="ll warn">${l}</div>`;
  if (/^\[public\]/.test(line)) return `<div class="ll pub">${l}</div>`;
  if (/prompt eval time|eval time|tokens per second/.test(line)) return `<div class="ll info">${l}</div>`;
  return `<div class="ll">${l}</div>`;
}
async function pollLogs() {
  try {
    const r = await api('/api/logs', { offset: logOff, gen: logGen });
    if (r.gen !== logGen) { logGen = r.gen; logBody.innerHTML = ''; logTxt = ''; }
    if (r.text) {
      const stick = logBody.scrollHeight - logBody.scrollTop - logBody.clientHeight < 60;
      const lines = r.text.split('\n').filter(x => x.length);
      logBody.insertAdjacentHTML('beforeend', lines.map(colorize).join('')); logTxt += r.text;
      while (logBody.childElementCount > 1500) logBody.firstChild.remove();
      if (logTxt.length > 600000) logTxt = logTxt.slice(-400000);
      if (stick) logBody.scrollTop = logBody.scrollHeight;
    }
    logOff = r.offset;
  } catch { }
}
function startLogs() { stopLogs(); pollLogs(); logTimer = setInterval(pollLogs, 1000); }
function stopLogs() { if (logTimer) clearInterval(logTimer); logTimer = null; }
$('#logClear').onclick = () => { logBody.innerHTML = ''; logTxt = ''; };
$('#logCopy').onclick = () => navigator.clipboard.writeText(logTxt).then(() => toast('Logs copied', 1200));

/* ---------- Server settings modal ---------- */
const genKey = () => 'sk-studio-' + [...crypto.getRandomValues(new Uint8Array(18))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 28);
function corsUi() {
  const on = $('#ss_cors').checked; $('#ss_corsBox').classList.toggle('hidden', !on);
  const noKey = !$('#ss_keyOn').checked && !(typeof PRIV !== 'undefined' && PRIV.keyCount > 0), any = !$('#ss_corsOrigins').value.trim();
  $('#ss_corsWarn').textContent = on && noKey && any ? 'Any web page you open, on any site, could use your model while this is on and no API key is set. Add an API key, or list only the sites you trust.' : on && noKey ? 'No API key is set: the listed sites can use your model without signing in. Add an API key if the page is public.' : '';
}
function ssWarn() { corsUi(); const noKey = !$('#ss_keyOn').checked && !(typeof PRIV !== 'undefined' && PRIV.keyCount > 0); $('#ss_warn').textContent = $('#ss_lan').checked && noKey ? 'Warning: network access without an API key lets anyone on your network use this model.' : ($('#ss_lan').checked && !$('#ss_https').checked ? 'Network traffic is not encrypted. Turn on HTTPS, or only use a network you trust.' : ''); }
$('#btnSrvSettings').onclick = () => {
  $('#ss_port').value = cfg.load.port; $('#ss_lan').checked = cfg.server.lan; $('#ss_keyOn').checked = cfg.server.apiKeyOn; $('#ss_key').value = cfg.server.apiKey; ssWarn();
  $('#ss_onDemand').checked = !!cfg.server.onDemand; $('#ss_idle').value = cfg.server.idleMin || 0; $('#ss_cors').checked = !!cfg.server.cors; $('#ss_corsOrigins').value = cfg.server.corsOrigins || ''; corsUi();
  if (typeof privOpenServer === 'function') privOpenServer();
  $('#ss_note').textContent = loaded.ready ? 'Changing the port, network access or key restarts the model.' : ''; $('#srvModal').classList.remove('hidden');
};
$('#srvModalClose').onclick = () => $('#srvModal').classList.add('hidden');
$('#ss_cors').onchange = corsUi; $('#ss_corsOrigins').addEventListener('input', corsUi); $('#ss_lan').onchange = ssWarn; $('#ss_keyOn').onchange = () => { if ($('#ss_keyOn').checked && !$('#ss_key').value) $('#ss_key').value = genKey(); ssWarn(); };
$('#ss_gen').onclick = () => { $('#ss_key').value = genKey(); $('#ss_keyOn').checked = true; ssWarn(); };
$('#ss_copy').onclick = () => navigator.clipboard.writeText($('#ss_key').value).then(() => toast('Copied', 1200));
$('#ss_save').onclick = () => {
  const port = iv($('#ss_port').value); if (!(port >= 1024 && port <= 65535) || port === location.port * 1) return toast('Pick a port between 1024 and 65535 (not ' + location.port + ').');
  const key = $('#ss_key').value.trim(); if ($('#ss_keyOn').checked && !/^[A-Za-z0-9_.\-]{4,128}$/.test(key)) return toast('API key: 4-128 characters, letters, numbers, - _ . only.');
  const changed = cfg.load.port !== port || cfg.server.lan !== $('#ss_lan').checked || cfg.server.apiKeyOn !== $('#ss_keyOn').checked || cfg.server.apiKey !== key || !!cfg.server.https !== $('#ss_https').checked || (cfg.server.httpsMode || 'self') !== $('#ss_httpsMode').value || (cfg.server.certPath || '') !== $('#ss_cert').value.trim() || (cfg.server.keyPath || '') !== $('#ss_certKey').value.trim();
  cfg.load.port = port; cfg.server = { https: $('#ss_https').checked, httpsMode: $('#ss_httpsMode').value, certPath: $('#ss_cert').value.trim(), keyPath: $('#ss_certKey').value.trim(), lan: $('#ss_lan').checked, apiKeyOn: $('#ss_keyOn').checked, apiKey: key, onDemand: $('#ss_onDemand').checked, cors: $('#ss_cors').checked, corsOrigins: $('#ss_corsOrigins').value.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean).join('\n'), idleMin: Math.max(0, Math.min(10080, iv($('#ss_idle').value) || 0)) }; saveCfg();
  $('#srvModal').classList.add('hidden'); updateStatusUi(); renderDocs();
  if (changed && loaded.path && (loaded.ready || loaded.loading)) { const x = models.find(m => m.path === loaded.path); if (x) loadModel(x); }
};

/* ---------- boot ---------- */
setPane('inf'); loadNet();
if (typeof refreshModelUi === 'function') setTimeout(refreshModelUi, 800);
