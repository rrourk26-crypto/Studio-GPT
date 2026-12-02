'use strict';
/* Phase 5: engine manager (Settings). Lists the llama.cpp builds Studio GPT can find, checks GitHub for new ones,
   installs (checksum verified), switches between builds and removes the ones it installed itself. */
const EM = { list: null, avail: null, rel: '', job: null, timer: 0, busy: false };
const emGb = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB';
const emDate = s => { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); };
const emBody = () => ({ engine: cfg.engineChoice, customExe: cfg.customEngine, prefer: cfg.enginePrefer });

async function emLoadList() {
  try { EM.list = await api('/api/engines/list', emBody()); } catch { EM.list = null; }
  renderEmList();
}
function emUpdateFor(e) { return EM.avail && (EM.avail.updates || []).find(u => same_(u.dir, e.dir)); }
const same_ = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
function renderEmList() {
  const box = $('#emList'); if (!box) return; const L = EM.list;
  if (!L) { box.innerHTML = '<div class="hint">Could not read the engine list.</div>'; return; }
  $('#emRoot').textContent = L.root;
  if (!L.engines.length) { box.innerHTML = '<div class="hint warnc">No llama-server found yet. Press "Check for new builds" and install one.</div>'; return; }
  box.innerHTML = L.engines.map((e, i) => {
    const up = emUpdateFor(e);
    return `<div class="em-row"><div class="em-main"><div><b>${esc(e.name)}</b> ${e.inUse ? '<span class="tag ok">In use</span>' : ''}<span class="tag">${esc(e.label)}</span>${e.tag ? `<span class="tag">${esc(e.tag)}</span>` : ''}${up ? `<span class="tag upd">Update: ${esc(up.to)}</span>` : ''}</div><div class="em-path">${esc(e.dir)}</div></div>
    <div class="em-btns">${up ? `<button class="btn primary" data-up="${i}">Update</button>` : ''}${e.inUse ? '' : `<button class="btn" data-use="${i}">Use this</button>`}${e.managed ? `<button class="btn" data-rm="${i}">Remove</button>` : ''}</div></div>`;
  }).join('');
  $$('[data-use]', box).forEach(b => b.onclick = () => emUse(L.engines[+b.dataset.use]));
  $$('[data-rm]', box).forEach(b => b.onclick = () => emRemove(L.engines[+b.dataset.rm]));
  $$('[data-up]', box).forEach(b => b.onclick = () => { const e = L.engines[+b.dataset.up], u = emUpdateFor(e); emInstall(u.to, u.flavor); });
}
async function emUse(e) {
  if (!['gpu', 'cpu'].includes(e.kind)) return;
  cfg.enginePrefer = { ...cfg.enginePrefer, [e.kind]: e.dir };
  if (cfg.engineChoice === 'custom' || (cfg.engineChoice === 'cpu' && e.kind === 'gpu') || (cfg.engineChoice === 'gpu' && e.kind === 'cpu')) cfg.engineChoice = e.kind;
  saveCfg(); await loadEnv(); await emLoadList(); if (typeof renderEngine === 'function') renderEngine();
  toast(`Using ${e.name}` + (loaded.ready || loaded.loading ? '. Reload the model to switch engines.' : ''), 4500); if (loaded.ready && typeof markDirty === 'function') markDirty();
  if (typeof schedFit === 'function') schedFit(0);
}
async function emRemove(e) {
  if (!confirm(`Delete ${e.name}?\n\nThis removes the folder ${e.dir}. Your models are not touched.`)) return;
  const r = await api('/api/engines/remove', { dir: e.dir }); if (r.error) return toast(r.error, 6000);
  ['gpu', 'cpu'].forEach(k => { if (same_(cfg.enginePrefer[k] || '', e.dir)) cfg.enginePrefer[k] = ''; }); saveCfg();
  toast('Removed ' + e.name); await loadEnv(); await emLoadList();
}

/* ---- available builds ---- */
async function emCheck() {
  if (EM.busy) return; EM.busy = true; $('#emCheck').disabled = true; $('#emStatus').textContent = 'Contacting GitHub...';
  const r = await api('/api/engines/available', { ...emBody(), force: true }).catch(e => ({ error: e.message }));
  EM.busy = false; $('#emCheck').disabled = false;
  if (r.error) { $('#emStatus').textContent = ''; $('#emAvail').classList.remove('hidden'); $('#emAvail').innerHTML = `<div class="dc-err">${esc(r.error)}</div>`; return; }
  EM.avail = r; if (!EM.rel || !r.releases.some(x => x.tag === EM.rel)) EM.rel = r.latest;
  $('#emStatus').textContent = r.updates.length ? `${r.updates.length} update${r.updates.length > 1 ? 's' : ''} available` : 'Everything is up to date. Latest release: ' + r.latest;
  renderEmList(); renderEmAvail();
}
function renderEmAvail() {
  const box = $('#emAvail'), A = EM.avail; if (!A) return box.classList.add('hidden');
  box.classList.remove('hidden'); const rel = A.releases.find(x => x.tag === EM.rel) || A.releases[0], L = EM.list || { engines: [] };
  const row = a => {
    const have = L.engines.some(e => e.flavor === a.flavor && e.tag === rel.tag), rec = a.flavor === A.recommended;
    return `<tr><td><b>${esc(a.label)}</b>${rec ? ' <span class="tag ok">Recommended for this PC</span>' : ''}<div class="dc-fn">${esc(a.flavor)}</div>${a.blocked ? `<div class="hint warnc">${esc(a.blocked)}</div>` : ''}</td><td>${emGb(a.size + (a.companionSize || 0))}</td><td style="text-align:right">${have ? '<span class="tag">Installed</span>' : `<button class="btn${rec ? ' primary' : ''}" data-ins="${esc(a.flavor)}" ${a.blocked || emRunning(EM.job) ? 'disabled' : ''}>Install</button>`}</td></tr>`;
  };
  const common = rel.assets.filter(a => a.common), more = rel.assets.filter(a => !a.common);
  box.innerHTML = `<div class="em-rel"><label style="margin:0">Release</label><select id="emRel">${A.releases.map(r => `<option value="${esc(r.tag)}" ${r.tag === rel.tag ? 'selected' : ''}>${esc(r.tag)}${r.tag === A.latest ? ' (latest)' : ''} - ${esc(emDate(r.published))}</option>`).join('')}</select></div>
  <table class="dc-q"><thead><tr><th>Build</th><th>Download</th><th></th></tr></thead><tbody>${common.map(row).join('')}</tbody></table>
  ${more.length ? `<details class="adv"><summary>More builds (${more.length})</summary><table class="dc-q"><tbody>${more.map(row).join('')}</tbody></table></details>` : ''}
  <div class="hint">NVIDIA CUDA builds are the fastest on NVIDIA cards and come with the CUDA runtime files they need. Vulkan works on NVIDIA, AMD and Intel GPUs. CPU works everywhere. If the newest release misbehaves, pick an older one here; your current engine is kept until you remove it.</div>`;
  $('#emRel').onchange = e => { EM.rel = e.target.value; renderEmAvail(); };
  $$('[data-ins]', box).forEach(b => b.onclick = () => emInstall(rel.tag, b.dataset.ins));
}

/* ---- install ---- */
const emRunning = j => !!j && ['downloading', 'verifying', 'extracting'].includes(j.state);
async function emInstall(tag, flavor) {
  const r = await api('/api/engines/install', { tag, flavor }); if (r.error) return toast(r.error, 7000);
  EM.job = { state: 'downloading', name: r.name, stage: 'Starting...', done: 0, total: 0 }; renderEmJob(); renderEmAvail(); emPoll();
}
async function emPoll() {
  clearTimeout(EM.timer); let j; try { j = await api('/api/engines/job'); } catch { EM.timer = setTimeout(emPoll, 3000); return; }
  const was = emRunning(EM.job); EM.job = j; renderEmJob();
  if (was && !emRunning(j)) {       // finished while this page was watching (a job that ended before the page opened is not announced again)
    if (j.state === 'done') {
      toast(`Installed ${j.name}`, 6000); await loadEnv(); await emLoadList();
      const e = EM.list && EM.list.engines.find(x => same_(x.dir, j.dir)); if (e) await emUse(e);
      if (EM.avail) EM.avail.updates = (EM.avail.updates || []).filter(u => u.to !== j.tag);
      renderEmList();
    } else if (j.state === 'error') toast('Engine install failed: ' + j.error, 9000);
    else if (j.state === 'canceled') toast('Install canceled');
    renderEmAvail();
  }
  if (emRunning(j)) EM.timer = setTimeout(emPoll, 600);
}
function renderEmJob() {
  const box = $('#emJob'), j = EM.job; if (!box) return;
  if (!j || j.state === 'idle' || j.state === 'canceled') return box.classList.add('hidden');
  box.classList.remove('hidden'); const run = ['downloading', 'verifying', 'extracting'].includes(j.state);
  const pct = j.state === 'done' ? 100 : j.state === 'extracting' ? 100 : j.total ? Math.min(100, j.done / j.total * 100) : 0;
  const info = j.state === 'downloading' ? `${emGb(j.done)} / ${emGb(j.total)}${j.speed ? ' &middot; ' + esc(fmtSize(j.speed)) + '/s' : ''}` : j.state === 'error' ? 'Failed: ' + esc(j.error) : j.state === 'done' ? 'Installed and selected.' : esc(j.stage);
  box.innerHTML = `<div class="dl-row ${j.state}"><div class="dl-top"><b>${esc(j.name)}</b><span class="spacer"></span>${run ? '<button class="btn" id="emCancel">Cancel</button>' : '<button class="btn" id="emDismiss">Dismiss</button>'}</div><div class="dl-bar"><i style="width:${pct}%"></i></div><div class="dl-info">${j.state === 'downloading' ? esc(j.stage) + ' &middot; ' : ''}${info}</div></div>`;
  const c = $('#emCancel'); if (c) c.onclick = async () => { await api('/api/engines/cancel'); emPoll(); };
  const d = $('#emDismiss'); if (d) d.onclick = () => { EM.job = null; renderEmJob(); };
}

$('#emCheck').onclick = emCheck;
if (typeof renderSettings === 'function') { const _r2 = renderSettings; renderSettings = function () { _r2(); emLoadList(); }; }
emPoll();        // pick up an install that was running when the page was opened
