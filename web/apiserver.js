'use strict';
/* Phase 6: model identifiers (Server tab), live status sync, idle-unload / on-demand awareness.
   The server side (studio-server.js) runs the API gateway; this file keeps the interface in step with it. */
const API = { last: null, timer: 0, editing: '' };
const idOk = v => /^[A-Za-z0-9._\-]{1,64}$/.test(v);

/* identifiers exactly as the server derives them: custom name, else the file name made safe; duplicates get -2, -3... */
function idRows() {
  const used = new Set();
  return models.map(m => {
    let id = apiId(m), n = 2; const base = id; while (used.has(id.toLowerCase())) id = base + '-' + n++;
    used.add(id.toLowerCase()); return { m, id, custom: !!(cfg.apiIds || {})[m.path] };
  });
}
function renderIdList() {
  const box = $('#idList'); if (!box) return;
  if (cfg.mode !== 'local') { box.innerHTML = '<div class="hint pad">Local models are not in use (Settings > Connection).</div>'; return; }
  const rows = idRows(); if (!rows.length) { box.innerHTML = '<div class="hint pad">No models found yet. Add folders in Settings or download some in Discover.</div>'; return; }
  box.innerHTML = rows.map((r, i) => {
    const on = loaded.path === r.m.path && (loaded.ready || loaded.loading), st = on ? (loaded.sleeping ? 'Sleeping' : loaded.loading ? 'Loading' : 'Loaded') : '';
    return `<div class="id-row"><div class="id-main">${API.editing === r.m.path ? `<input type="text" class="id-edit" data-i="${i}" value="${esc(r.id)}" maxlength="64" spellcheck="false">` : `<code class="idpill" data-ren="${i}" title="Click to rename">${esc(r.id)}</code>`}${r.custom ? '<span class="tag">custom</span>' : ''}${st ? `<span class="tag ok">${st}</span>` : ''}<div class="id-sub">${esc(r.m.file)} &middot; ${fmtSize(r.m.size)}</div></div>
    <div class="id-btns"><button class="icon-btn sm" data-cp="${i}" title="Copy identifier">&#10064;</button>${on ? '' : `<button class="btn" data-ld="${i}">Load</button>`}</div></div>`;
  }).join('');
  $$('[data-cp]', box).forEach(b => b.onclick = () => navigator.clipboard.writeText(rows[+b.dataset.cp].id).then(() => toast('Copied', 1200)));
  $$('[data-ld]', box).forEach(b => b.onclick = () => loadModel(rows[+b.dataset.ld].m));
  $$('[data-ren]', box).forEach(b => b.onclick = () => { API.editing = rows[+b.dataset.ren].m.path; renderIdList(); const e = $('.id-edit', box); e.focus(); e.select(); });
  const ed = $('.id-edit', box);
  if (ed) {
    const r = rows[+ed.dataset.i];
    const done = ok => {
      API.editing = ''; const v = ed.value.trim();
      if (ok && v !== r.id) {
        if (v === '' || v === slug(r.m.name)) { delete cfg.apiIds[r.m.path]; }
        else if (!idOk(v)) toast('Use 1-64 letters, numbers, - _ . only.', 4000);
        else if (rows.some(x => x !== r && x.id.toLowerCase() === v.toLowerCase())) toast('Another model already uses that identifier.', 4000);
        else cfg.apiIds[r.m.path] = v;
        saveCfg(); if (loaded.path === r.m.path && loaded.ready && !loaded.sleeping) toast('Saved. It applies the next time this model loads.', 3500);
      }
      renderIdList();
    };
    ed.onkeydown = e => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); }; ed.onblur = () => done(true);
  }
}

/* ---- keep the interface in step with what the server is doing (API-triggered loads, idle unloads, crashes) ---- */
const mmss = s => s >= 90 ? Math.round(s / 60) + ' min' : s + ' s';
function renderIdleHint(s) {
  const el = $('#srvIdle'); if (!el) return;
  let t = '';
  if (s.gateway && s.gateway.error) t = s.gateway.error;
  else if (s.idleLeft !== null && s.idleLeft !== undefined) t = s.active ? 'In use right now.' : `Unloads in ${mmss(s.idleLeft)} if nobody uses it.`;
  else if (s.sleeping && s.onDemand) t = 'Unloaded after ' + s.idleMin + ' min idle. It loads again on the next request or chat message.';
  el.textContent = t; el.classList.toggle('warnc', !!(s.gateway && s.gateway.error));
}
function setLoaded(o) { loaded = o; updatePickerText(); renderModelsTable(); renderIdList(); }
async function pollApiStatus() {
  if (cfg.mode !== 'local' || document.hidden) return;
  const s = await fetch('/api/status', { method: 'POST' }).then(r => r.json()).catch(() => null); if (!s) return;
  API.last = s; renderIdleHint(s);
  if (loaded.loading && !loaded.external) return;                  // loadModel() is following its own load
  const name = s.model ? s.model.replace(/\.gguf$/i, '') : '';
  if (s.ready) { if (!loaded.ready || loaded.sleeping || loaded.loading || loaded.path !== s.path) { const was = loaded.sleeping || loaded.external; setLoaded({ name, path: s.path, alias: s.alias, ready: true, loading: false, engine: s.engine || '' }); if (was) toast('Loaded ' + name); } }
  else if (s.running) { if (!loaded.loading || loaded.path !== s.path) setLoaded({ name, path: s.path, alias: s.alias, ready: false, loading: true, external: true }); }
  else if (s.sleeping && s.onDemand) { if (!loaded.sleeping) setLoaded({ name, path: s.path, alias: s.alias, ready: true, loading: false, sleeping: true }); }
  else if (loaded.ready || loaded.loading) {
    setLoaded({ name: '', path: '', ready: false, loading: false });
    if (s.sleeping) toast(`${name} was unloaded after ${s.idleMin} minutes without use. Load it again from the model picker.`, 6000);
    else if (s.exit !== null && s.exit !== undefined) toast('The model server stopped (exit code ' + s.exit + '). See the Server tab logs.', 7000);
  }
}
function startApiPoll() { clearInterval(API.timer); API.timer = setInterval(pollApiStatus, 3000); pollApiStatus(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollApiStatus(); });

/* redraw the identifier list when the model list or load state changes */
if (typeof refreshModelUi === 'function') { const _m = refreshModelUi; refreshModelUi = function () { _m(); renderIdList(); }; }
if (typeof scanModels === 'function') { const _s = scanModels; scanModels = async function () { await _s(); renderIdList(); }; }
if (typeof onViewChange === 'function') { const _v = onViewChange; onViewChange = function (v) { _v(v); if (v === 'server') { renderIdList(); pollApiStatus(); } }; }
cfg.apiIds = cfg.apiIds || {};
renderIdList(); setTimeout(startApiPoll, 2500);
