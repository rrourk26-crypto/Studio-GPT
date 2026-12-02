'use strict';
/* Phase 5: live hardware monitor, fit estimate (Load pane + Models table), memory check before loading a model.
   Memory sizes are shown the way Windows Task Manager does (1 GB = 1024 MB). */
const HW = { last: null, hist: { cpu: [], ram: [], gpu: [], vram: [] }, timer: 0, fails: 0, fitTimer: 0, fitSeq: 0, badgeSeq: 0 };
const HIST = 90;
const hgb = b => { const g = b / 1073741824; return (g >= 100 ? g.toFixed(0) : g.toFixed(1)) + ' GB'; };
const hpct = (a, b) => b > 0 ? Math.max(0, Math.min(100, a / b * 100)) : 0;
const lvl = p => p > 90 ? 'hi' : p > 75 ? 'mid' : '';
if (!cfg.enginePrefer || typeof cfg.enginePrefer !== 'object') cfg.enginePrefer = { gpu: '', cpu: '' };

/* ---------------- live monitor ---------------- */
function sbSet(id, p, text, title) {
  const el = $('#' + id); if (!el) return;
  const bar = el.querySelector('.sb-bar i'); bar.style.width = p + '%'; bar.className = lvl(p);
  el.querySelector('.sb-v').textContent = text; el.title = title || '';
}
function renderStatusbar() {
  const bar = $('#statusbar'), v = HW.last, show = !cfg.monitor || cfg.monitor.show !== false;
  bar.classList.toggle('hidden', !show); if (!show || !v) return;
  sbSet('sbCpu', v.cpu.pct, Math.round(v.cpu.pct) + '%', `${v.cpu.model}\n${v.cpu.cores} logical cores`);
  sbSet('sbRam', hpct(v.ram.used, v.ram.total), `${hgb(v.ram.used)} / ${hgb(v.ram.total)}`, 'Memory in use by everything on this computer');
  const g = !!v.vram; $('#sbGpu').classList.toggle('hidden', !g); $('#sbVram').classList.toggle('hidden', !g);
  if (g) {
    sbSet('sbGpu', v.vram.util || 0, v.vram.util === null ? '-' : Math.round(v.vram.util) + '%', v.gpus.map(x => `${x.name}${x.temp !== null ? '  ' + x.temp + ' C' : ''}`).join('\n'));
    sbSet('sbVram', hpct(v.vram.used, v.vram.total), `${hgb(v.vram.used)} / ${hgb(v.vram.total)}`, 'Video memory in use (all programs)\n' + v.gpus.map(x => `${x.name}: ${hgb(x.used)} / ${hgb(x.total)}`).join('\n'));
  }
  const m = $('#sbModel'); m.textContent = loaded.ready ? `${loaded.name}${loaded.engine ? '  |  ' + loaded.engine : ''}` : (loaded.loading ? 'Loading ' + loaded.name + '...' : '');
}
const spark = (arr, max = 100) => {
  if (arr.length < 2) return '';
  const pts = arr.map((y, i) => `${(i / (HIST - 1) * 100 + (100 - (arr.length - 1) / (HIST - 1) * 100)).toFixed(2)},${(28 - Math.min(y, max) / max * 26 - 1).toFixed(2)}`);
  return `<svg viewBox="0 0 100 28" preserveAspectRatio="none"><polyline points="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
};
function renderHwCard() {
  const grid = $('#hwGrid'), v = HW.last; if (!grid || !v || $('#view-server').classList.contains('hidden')) return;
  const tile = (name, big, sub, arr, cls) => `<div class="hw-tile ${cls || ''}"><div class="t"><span>${name}</span><b>${big}</b></div>${spark(arr)}<div class="s">${sub}</div></div>`;
  let h = tile('CPU', Math.round(v.cpu.pct) + '%', `${v.cores || v.cpu.cores} logical cores`, HW.hist.cpu, lvl(v.cpu.pct)) + tile('RAM', hgb(v.ram.used), `of ${hgb(v.ram.total)} (${Math.round(hpct(v.ram.used, v.ram.total))}%)`, HW.hist.ram, lvl(hpct(v.ram.used, v.ram.total)));
  if (v.vram) h += tile('GPU', v.vram.util === null ? '-' : Math.round(v.vram.util) + '%', esc(v.gpus.map(x => x.name).join(' + ')) + (v.vram.temp !== null ? ` &middot; ${v.vram.temp} &deg;C` : ''), HW.hist.gpu, lvl(v.vram.util || 0)) + tile('VRAM', hgb(v.vram.used), `of ${hgb(v.vram.total)} (${Math.round(hpct(v.vram.used, v.vram.total))}%)`, HW.hist.vram, lvl(hpct(v.vram.used, v.vram.total)));
  grid.innerHTML = h;
  $('#hwSub').textContent = v.vram ? '' : (v.unified ? 'Apple Silicon: the GPU shares RAM.' : 'No NVIDIA GPU found, so only CPU and RAM are shown.');
}
async function hwTick() {
  clearTimeout(HW.timer);
  if (!document.hidden) {
    try {
      const v = await api('/api/hw/live'); HW.last = v; HW.fails = 0;
      const push = (k, x) => { HW.hist[k].push(x); if (HW.hist[k].length > HIST) HW.hist[k].shift(); };
      push('cpu', v.cpu.pct); push('ram', hpct(v.ram.used, v.ram.total)); if (v.vram) { push('gpu', v.vram.util || 0); push('vram', hpct(v.vram.used, v.vram.total)); }
      renderStatusbar(); renderHwCard();
    } catch { HW.fails++; }
  }
  HW.timer = setTimeout(hwTick, document.hidden ? 5000 : 2000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) hwTick(); });

/* ---------------- fit estimate ---------------- */
const fitTarget = () => loaded.path || (cfg.lastModel && models.some(m => m.path === cfg.lastModel) ? cfg.lastModel : '');
const fitText = {
  ok: 'Fits', tight: 'Tight fit', warn: 'Too big for GPU memory', no: 'Will not fit', unknown: 'Cannot check',
};
function fitLines(r) {
  const gpuTxt = `${hgb(r.gpu.need)} of GPU memory`, ramTxt = `${hgb(r.ram.need)} of RAM`;
  if (r.verdict === 'ok') return r.gpu.used ? 'Everything fits in GPU memory.' + (r.ram.need > 1.2e9 ? ` About ${ramTxt} is used on the CPU side.` : '') : `Runs on the CPU and needs about ${ramTxt}.`;
  if (r.verdict === 'tight') return 'It fits, but with little room to spare. Close other programs that use the GPU or RAM, or lower the context length.';
  if (r.verdict === 'warn') return `With these settings the GPU part needs about ${gpuTxt}, but only about ${hgb(r.gpu.budget)} is available. Offload fewer layers (the rest runs on the CPU from RAM, which is slower) or lower the context length.`;
  if (r.verdict === 'unknown') return `The GPU part needs about ${gpuTxt}. Studio GPT can only read the memory of NVIDIA GPUs, so it cannot check this one.`;
  if (r.gpu.used || r.unified) return `This needs about ${hgb(r.gpu.need + (r.unified ? r.ram.need - r.gpu.need : r.ram.need))} in total, more than this PC has free (GPU ${hgb(r.gpu.budget)}, RAM ${hgb(r.ram.budget)}). Choose a smaller model or a smaller quantization.`;
  return `This needs about ${ramTxt} but only about ${hgb(r.ram.budget)} is available. Choose a smaller model or quantization.`;
}
function memRow(label, need, budget, total) {
  const p = hpct(need, budget || total), over = need > budget;
  return `<div class="fit-row"><span>${label}</span><b class="${over ? 'bad' : ''}">${hgb(need)} / ${hgb(budget)} available</b></div><div class="mbar"><i class="${over ? 'hi' : lvl(p)}" style="width:${Math.min(100, p)}%"></i></div>`;
}
function suggestButtons(r) {
  const s = r.suggest || {}, out = [];
  if (s.both) out.push({ label: `Use ${s.ngl} GPU layers and ${s.ctx.toLocaleString()} context`, ngl: s.ngl, ctx: s.ctx });
  else {
    if (s.ngl !== null && s.ngl !== undefined) out.push({ label: s.ngl === 0 ? 'Run on CPU only (0 GPU layers)' : `Use ${s.ngl} of ${r.layers || '?'} GPU layers`, ngl: s.ngl });
    if (s.ctx !== null && s.ctx !== undefined) out.push({ label: `Lower context to ${s.ctx.toLocaleString()}`, ctx: s.ctx });
  }
  return out;
}
function applySuggestion(b) {
  if (b.ngl !== undefined) cfg.load.ngl = b.ngl; if (b.ctx !== undefined) cfg.load.ctx = b.ctx;
  saveCfg(); if (typeof syncLoadPane === 'function') syncLoadPane(); if (typeof markDirty === 'function') markDirty();
}
function renderFit(r) {
  const box = $('#fitBox'); if (!box) return;
  if (!r) { box.innerHTML = '<div class="hint">Pick a model to see whether it fits in memory with these settings.</div>'; return; }
  if (r.error) { box.innerHTML = `<div class="hint">${esc(r.error)}</div>`; return; }
  const cls = { ok: 'ok', tight: 'warn', warn: 'warn', no: 'no', unknown: '' }[r.verdict];
  let h = `<div class="fit-top"><span class="fit ${cls}">${fitText[r.verdict]}</span><small>${esc(r.model.replace(/\.gguf$/i, ''))} on ${esc(r.engine.name)}${r.gpu.used ? ` (${r.ngl >= r.layers ? 'all' : r.ngl} of ${r.layers || '?'} layers on GPU)` : ''}</small></div>`;
  if (r.gpu.used && r.gpu.known) h += memRow('GPU memory', r.gpu.need, r.gpu.budget, r.gpu.total);
  else if (r.gpu.used) h += `<div class="fit-row"><span>GPU memory</span><b>about ${hgb(r.gpu.need)}</b></div>`;
  h += memRow(r.unified ? 'Shared memory' : 'RAM', r.ram.need, r.ram.budget, r.ram.total);
  h += `<div class="hint">Model ${hgb(r.parts.weights)} &middot; context cache ${hgb(r.parts.kv)} (${r.ctx.toLocaleString()} tokens) &middot; overhead ${hgb(r.parts.overhead)}</div>`;
  h += `<div class="hint">${esc(fitLines(r))}</div>`;
  if (r.ctxTrain && r.ctx > r.ctxTrain) h += `<div class="hint warnc">This model was trained for ${r.ctxTrain.toLocaleString()} tokens of context; more may give poor answers.</div>`;
  const sg = r.verdict === 'warn' || r.verdict === 'no' ? suggestButtons(r) : [];
  if (sg.length) h += `<div class="fit-sg">${sg.map((b, i) => `<button class="btn" data-sg="${i}">${esc(b.label)}</button>`).join('')}</div>`;
  if (r.loaded) h += `<div class="hint">A model is loaded now; this assumes it is ejected first.</div>`;
  box.innerHTML = h;
  $$('[data-sg]', box).forEach(b => b.onclick = () => { applySuggestion(sg[+b.dataset.sg]); schedFit(0); });
}
async function refreshFit() {
  const path = fitTarget(), seq = ++HW.fitSeq;
  if (cfg.mode !== 'local' || !path) return renderFit(null);
  const r = await api('/api/fit', loadPayload({ path, name: '' })).catch(() => null);
  if (seq === HW.fitSeq) renderFit(r);
}
function schedFit(ms = 350) { clearTimeout(HW.fitTimer); HW.fitTimer = setTimeout(refreshFit, ms); }
if (typeof syncLoadPane === 'function') { const _s = syncLoadPane; syncLoadPane = function () { _s(); schedFit(); }; }
$('#pane-load').addEventListener('input', () => schedFit()); $('#pane-load').addEventListener('change', () => schedFit());

/* ---------------- Models table badges ---------------- */
const badgeText = { ok: ['ok', 'Fits'], tight: ['warn', 'Tight'], warn: ['warn', 'Fewer GPU layers'], no: ['no', 'Too large'], unknown: ['', 'GPU unknown'] };
async function fillFitBadges() {
  if (cfg.mode !== 'local' || !models.length) return;
  const seq = ++HW.badgeSeq;
  const r = await api('/api/fit/batch', { models: models.map(m => m.path), settings: loadPayload({ path: '', name: '' }) }).catch(() => null);
  if (!r || seq !== HW.badgeSeq) return;
  $$('#modelsTable td.fitcell').forEach(td => {
    const f = r.fits[td.dataset.path]; if (!f || f.error) { td.textContent = ''; return; }
    const [c, t] = badgeText[f.verdict] || ['', '']; td.innerHTML = `<span class="fit ${c}" title="Needs about ${hgb(f.gpuNeed)} GPU + ${hgb(f.ramNeed)} RAM with the current Load settings">${t}</span>`;
  });
}

/* ---------------- check before loading ---------------- */
function fitGate(x) {
  if (cfg.mode !== 'local' || cfg.fitCheck === false) return Promise.resolve(true);
  return api('/api/fit', loadPayload(x)).catch(() => null).then(r => {
    if (!r || r.error || (r.verdict !== 'warn' && r.verdict !== 'no')) return true;
    return new Promise(done => {
      const m = $('#fitModal'), act = $('#fitActions'); act.innerHTML = '';
      const close = v => { m.classList.add('hidden'); document.removeEventListener('keydown', onKey); done(v); };
      const onKey = e => { if (e.key === 'Escape') close(false); };
      $('#fitTitle').textContent = r.verdict === 'no' ? 'This model will probably not fit' : 'This model is too big for GPU memory';
      $('#fitBody').innerHTML = `<div class="fit-top"><span class="fit ${r.verdict === 'no' ? 'no' : 'warn'}">${fitText[r.verdict]}</span><small>${esc(x.name)}</small></div><div class="hint" style="font-size:12.5px">${esc(fitLines(r))}</div><div class="hint">Estimate with context ${r.ctx.toLocaleString()}${r.gpu.used ? ` and ${r.ngl >= r.layers ? 'all' : r.ngl} GPU layers` : ''}. You can turn this check off in Settings &gt; Hardware.</div>`;
      suggestButtons(r).forEach((b, i) => { const el = document.createElement('button'); el.className = 'btn' + (i === 0 ? ' primary' : ''); el.textContent = b.label; el.onclick = () => { applySuggestion(b); close(true); }; act.appendChild(el); });
      const any = document.createElement('button'); any.className = 'btn'; any.textContent = 'Load anyway'; any.onclick = () => close(true); act.appendChild(any);
      const no = document.createElement('button'); no.className = 'btn'; no.textContent = 'Cancel'; no.onclick = () => close(false); act.appendChild(no);
      document.addEventListener('keydown', onKey); m.classList.remove('hidden'); no.focus();
    });
  });
}

/* ---------------- Settings > Hardware ---------------- */
function syncHwSettings() {
  $('#s_showMonitor').checked = !cfg.monitor || cfg.monitor.show !== false; $('#s_fitCheck').checked = cfg.fitCheck !== false;
  const v = HW.last; $('#hwInfo').textContent = v ? `${v.cpu.model || 'CPU'}, ${v.cpu.cores} logical cores  |  RAM ${hgb(v.ram.total)}  |  ${v.vram ? v.gpus.map(g => `${g.name} ${hgb(g.total)}`).join(' + ') : 'no NVIDIA GPU found'}` : '';
}
$('#s_showMonitor').onchange = e => { cfg.monitor = { ...(cfg.monitor || {}), show: e.target.checked }; saveCfg(); renderStatusbar(); };
$('#s_fitCheck').onchange = e => { cfg.fitCheck = e.target.checked; saveCfg(); };
if (typeof renderSettings === 'function') { const _r = renderSettings; renderSettings = function () { _r(); syncHwSettings(); }; }

hwTick();
