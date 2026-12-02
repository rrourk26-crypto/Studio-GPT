'use strict';
/* Per-model default settings: save the current Load + Inference settings for a model; they are applied whenever that model is loaded,
   and put back the way they were when you switch to a model without defaults (unless you changed them in the meantime). */
const PF_LOAD = ['ctx', 'ngl', 'threads', 'parallel', 'fa', 'kvK', 'kvV', 'batch', 'ubatch', 'noMmap', 'mlock', 'noKvOffload', 'extra'];
const PF_PARAMS = ['temperature', 'topK', 'topP', 'topPOn', 'minP', 'minPOn', 'repeat', 'repeatOn', 'presence', 'presenceOn', 'limitOn', 'maxTokens', 'overflow'];
const pfKey = x => String((x && (x.name || x.path)) || '').toLowerCase();
const pick = (o, ks) => { const r = {}; ks.forEach(k => { if (o[k] !== undefined) r[k] = o[k]; }); return r; };
const snap = () => ({ load: pick(cfg.load, PF_LOAD), params: pick(cfg.params, PF_PARAMS), systemPrompt: cfg.systemPrompt || '', thinkOn: cfg.think.on !== false });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function curModel() { return models.find(m => m.path === loaded.path) || null; }

function applyProfile(x) {          // called by loadModel() before the load request is built
  if (loaded.path === x.path && (loaded.ready || loaded.loading)) return;   // 'reload with these settings': keep what the user just changed
  const key = pfKey(x), prof = (cfg.modelDefaults || {})[key], st = cfg.profileState;
  if (st && st.key !== key) {       // undo the previous model's defaults, section by section, if untouched
    const now = snap();
    if (same(now.load, st.applied.load)) Object.assign(cfg.load, st.base.load);
    if (same(now.params, st.applied.params)) Object.assign(cfg.params, st.base.params);
    if (now.systemPrompt === st.applied.systemPrompt) cfg.systemPrompt = st.base.systemPrompt;
    if (now.thinkOn === st.applied.thinkOn) cfg.think.on = st.base.thinkOn;
    cfg.profileState = null;
  }
  if (prof) {
    const base = cfg.profileState && cfg.profileState.key === key ? cfg.profileState.base : snap(); Object.assign(cfg.load, prof.load || {}); Object.assign(cfg.params, prof.params || {});
    if (typeof prof.systemPrompt === 'string') cfg.systemPrompt = prof.systemPrompt;
    if (typeof prof.thinkOn === 'boolean') cfg.think.on = prof.thinkOn;
    cfg.profileState = { key, base, applied: snap() };
    toast('Applied the saved defaults for ' + x.name, 2500);
  }
  saveCfg(); syncParams(); if (typeof syncLoadPane === 'function') syncLoadPane(); renderProfileBar();
}
function renderProfileBar() {
  const bar = $('#profileBar'); if (!bar) return; const x = curModel();
  if (!x) { bar.classList.add('hidden'); return; } bar.classList.remove('hidden');
  const has = !!(cfg.modelDefaults || {})[pfKey(x)];
  $('#pfStatus').textContent = has ? 'Saved defaults for this model' : 'No saved defaults for this model';
  $('#pfSave').textContent = has ? 'Update' : 'Save as model defaults'; $('#pfClear').classList.toggle('hidden', !has);
}
$('#pfSave').onclick = () => {
  const x = curModel(); if (!x) return;
  cfg.modelDefaults = cfg.modelDefaults || {}; cfg.modelDefaults[pfKey(x)] = snap();
  if (cfg.profileState && cfg.profileState.key === pfKey(x)) cfg.profileState.applied = snap();   // keep the original base so switching away still restores it
  saveCfg(); renderProfileBar(); toast('Saved. These settings now load with ' + x.name + '.');
};
$('#pfClear').onclick = () => {
  const x = curModel(); if (!x || !cfg.modelDefaults) return; delete cfg.modelDefaults[pfKey(x)];
  if (cfg.profileState && cfg.profileState.key === pfKey(x)) cfg.profileState = null; saveCfg(); renderProfileBar(); toast('Removed the saved defaults for ' + x.name);
};
