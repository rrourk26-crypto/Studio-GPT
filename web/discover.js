'use strict';
/* Discover: search Hugging Face for GGUF models, see every quantization with a "will it fit" hint, download with pause/resume. */
const DC = { results: [], repo: '', data: null, hw: null, jobs: [], prev: {}, timer: 0, busy: false, err: '' };
const fmtN = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0);
const gb = b => b < 1e9 ? Math.round(b / 1e6) + ' MB' : (b / 1e9).toFixed(b >= 1e10 ? 0 : 1) + ' GB';
const ago = s => { const d = (Date.now() - Date.parse(s)) / 864e5; return !(d >= 0) ? '' : d < 1 ? 'today' : d < 31 ? Math.round(d) + ' d ago' : d < 365 ? Math.round(d / 30) + ' mo ago' : Math.round(d / 365) + ' y ago'; };
const eta = j => { if (!j.speed || !j.size) return ''; const s = (j.size - j.done) / j.speed; return s > 3600 ? Math.round(s / 3600) + ' h left' : s > 60 ? Math.round(s / 60) + ' min left' : Math.round(s) + ' s left'; };

/* "Will it fit": model file + about 10% + 0.6 GB for context. VRAM first, then GPU+RAM split, or RAM only on the CPU engine. */
function fitOf(size) {
  const hw = DC.hw; if (!hw) return { cls: '', txt: '' };
  const need = size * 1.1 + 0.6e9, ramB = hw.ram.total * 0.8, useGpu = hw.vram && cfg.engineChoice !== 'cpu';
  if (useGpu) {
    const v = hw.vram.total * 0.92;
    if (need <= v) return { cls: 'ok', txt: 'Fits in GPU memory' };
    if (!hw.vram.unified && need <= v + ramB) return { cls: 'warn', txt: 'Partly on GPU, rest in RAM (slower)' };
    return { cls: 'no', txt: 'Too large for this PC' };
  }
  return need <= ramB ? { cls: 'ok', txt: 'Fits in RAM (CPU, slower)' } : { cls: 'no', txt: 'Too large for this PC' };
}
function dcDirs() { const d = (scanDirs || []).filter(x => x.exists).map(x => ({ path: x.path, label: x.rel || x.path })); return d.length ? d : [{ path: '', label: 'models (default)' }]; }
const have = file => models.some(m => (m.file || '').toLowerCase() === file.toLowerCase());

async function dcSearch() {
  const q = $('#dcQ').value.trim(); $('#dcResults').innerHTML = '<div class="hint">Searching...</div>'; DC.err = '';
  const r = await api('/api/hf/search', { q, sort: $('#dcSort').value, token: cfg.hfToken }).catch(e => ({ error: e.message }));
  if (r.error) { $('#dcResults').innerHTML = `<div class="dc-err">Could not reach Hugging Face: ${esc(r.error)}<br><small>Check your internet connection, or add an access token in Settings if this keeps failing.</small></div>`; return; }
  DC.results = r.results || []; renderResults();
}
function renderResults() {
  const box = $('#dcResults');
  if (!DC.results.length) { box.innerHTML = '<div class="hint">No GGUF models found. Try a different search.</div>'; return; }
  box.innerHTML = DC.results.map(m => `<div class="dc-item${m.id === DC.repo ? ' on' : ''}" data-id="${esc(m.id)}"><div class="dc-t">${esc(m.id.split('/')[1])}</div><div class="dc-s">${esc(m.id.split('/')[0])} &middot; &#8595; ${fmtN(m.downloads)} &middot; &#9825; ${fmtN(m.likes)}${m.updated ? ' &middot; ' + esc(ago(m.updated)) : ''}</div></div>`).join('');
  $$('.dc-item', box).forEach(e => e.onclick = () => dcOpen(e.dataset.id));
}
async function dcOpen(id) {
  DC.repo = id; renderResults(); const box = $('#dcDetail'); box.innerHTML = '<div class="hint">Loading files...</div>';
  const [d, hw] = await Promise.all([api('/api/hf/files', { repo: id, token: cfg.hfToken }).catch(e => ({ error: e.message })), api('/api/hw').catch(() => null)]);
  if (DC.repo !== id) return; if (hw) DC.hw = hw; renderHw();
  if (d.error) { box.innerHTML = `<div class="dc-err">${esc(d.error)}</div>`; return; }
  DC.data = d; renderDetail();
}
function renderHw() {
  const h = DC.hw; if (!h) return;
  $('#dcHw').textContent = (h.vram ? h.gpu + ' ' + gb(h.vram.total) + ' | ' : '') + 'RAM ' + gb(h.ram.total);
}
function renderDetail() {
  const d = DC.data, box = $('#dcDetail'); if (!d) { box.innerHTML = ''; return; }
  const q = d.quants.map(x => ({ ...x, fit: fitOf(x.size), got: x.files.every(f => have(f.path.split('/').pop())) }));
  const rec = [...q].reverse().find(x => x.fit.cls === 'ok' && !/^(F16|F32|BF16)$/.test(x.quant));
  const dirs = dcDirs(), mm = d.mmproj.find(x => /f16/i.test(x.quant)) || d.mmproj[0];
  box.innerHTML = `<div class="dc-head"><h3>${esc(d.repo)}</h3><a href="https://huggingface.co/${esc(d.repo)}" target="_blank" rel="noopener noreferrer" style="color:var(--link)">Open on Hugging Face</a></div>
  <div class="dc-opts"><label>Save to</label><select id="dcDir">${dirs.map(x => `<option value="${esc(x.path)}">${esc(x.label)}</option>`).join('')}</select>
  ${mm ? `<label class="chk"><input type="checkbox" id="dcMm" checked> Include vision file (${gb(mm.size)})</label>` : ''}</div>
  ${q.length ? `<table class="dc-q"><thead><tr><th>Quant</th><th>Size</th><th>Fit</th><th></th></tr></thead><tbody>${q.map((x, i) => `<tr><td><b>${esc(x.quant || x.name)}</b>${x === rec ? ' <span class="tag ok">Recommended</span>' : ''}${x.shards > 1 ? ` <small>${x.shards} parts</small>` : ''}<div class="dc-fn">${esc(x.name)}</div></td><td>${gb(x.size)}</td><td><span class="fit ${x.fit.cls}">${esc(x.fit.txt)}</span></td><td style="text-align:right">${x.got ? '<span class="tag">Downloaded</span>' : `<button class="btn" data-q="${i}">Download</button>`}</td></tr>`).join('')}</tbody></table>` : '<div class="hint">This repository has no GGUF files.</div>'}
  <div class="hint">Fit is an estimate from the file size, your GPU memory and RAM. Longer context needs more memory.</div>`;
  $$('[data-q]', box).forEach(b => b.onclick = () => dcDownload(q[+b.dataset.q]));
}
async function dcDownload(x) {
  const files = x.files.map(f => ({ path: f.path, size: f.size })), mm = $('#dcMm'), m = DC.data.mmproj.find(y => /f16/i.test(y.quant)) || DC.data.mmproj[0];
  if (mm && mm.checked && m && !have(m.path.split('/').pop())) files.push({ path: m.path, size: m.size });
  const r = await api('/api/dl/start', { repo: DC.data.repo, files, dir: $('#dcDir').value, token: cfg.hfToken });
  if (r.error) return toast(r.error, 8000);
  toast(r.started ? 'Download started' : (r.skipped || []).join(', ')); dcPoll();
}
function renderJobs() {
  const box = $('#dcDownloads'), js = DC.jobs; box.classList.toggle('hidden', !js.length);
  const act = js.filter(j => j.state === 'downloading' || j.state === 'queued').length;
  const nb = $('#nav [data-view=discover]'); if (nb) nb.textContent = act ? `Discover (${act})` : 'Discover';
  $('#dcJobs').innerHTML = js.map(j => {
    const pct = j.size ? Math.min(100, j.done / j.size * 100) : 0, st = j.state;
    const info = st === 'downloading' ? `${gb(j.done)} / ${gb(j.size)} &middot; ${esc(fmtSize(j.speed))}/s ${esc(eta(j))}${j.error ? ' &middot; ' + esc(j.error) : ''}` : st === 'done' ? 'Done. Saved to ' + esc(j.dir) : st === 'queued' ? 'Waiting...' : st === 'paused' ? `Paused at ${gb(j.done)} / ${gb(j.size)}` : 'Failed: ' + esc(j.error);
    const btns = st === 'downloading' || st === 'queued' ? `<button class="btn" data-a="pause">Pause</button>` : st === 'paused' || st === 'error' ? `<button class="btn" data-a="resume">Resume</button>` : '';
    return `<div class="dl-row ${st}" data-id="${j.id}"><div class="dl-top"><b>${esc(j.file)}</b><span class="spacer"></span>${btns}${st === 'done' || st === 'error' ? '<button class="btn" data-a="clear">Clear</button>' : ''}${st !== 'done' ? '<button class="btn" data-a="cancel">Cancel</button>' : ''}</div><div class="dl-bar"><i style="width:${st === 'done' ? 100 : pct}%"></i></div><div class="dl-info">${info}</div></div>`;
  }).join('');
  $$('#dcJobs [data-a]').forEach(b => b.onclick = async () => { const id = +b.closest('.dl-row').dataset.id; if (b.dataset.a === 'cancel' && !confirm('Cancel and delete the partial download?')) return; await api('/api/dl/act', { act: b.dataset.a, id, token: cfg.hfToken }); dcPoll(); });
}
async function dcPoll() {
  clearTimeout(DC.timer); let r; try { r = await api('/api/dl/list'); } catch { DC.timer = setTimeout(dcPoll, 4000); return; }
  DC.jobs = r.jobs || [];
  let finished = false; DC.jobs.forEach(j => { if (j.state === 'done' && DC.prev[j.id] && DC.prev[j.id] !== 'done') { finished = true; toast('Downloaded ' + j.file + ' - added to your models', 5000); } DC.prev[j.id] = j.state; });
  renderJobs();
  if (finished) { await scanModels(); renderModelsTable(); if (DC.data) renderDetail(); }
  const active = DC.jobs.some(j => j.state === 'downloading' || j.state === 'queued'), visible = !$('#view-discover').classList.contains('hidden');
  if (active || visible) DC.timer = setTimeout(dcPoll, active ? 1000 : 3000);
}
function onDiscoverView() { if (!DC.results.length && !DC.busy) { DC.busy = true; dcSearch().finally(() => DC.busy = false); } api('/api/hw').then(h => { DC.hw = h; renderHw(); if (DC.data) renderDetail(); }).catch(() => { }); dcPoll(); }
$('#dcGo').onclick = dcSearch; $('#dcQ').addEventListener('keydown', e => { if (e.key === 'Enter') dcSearch(); }); $('#dcSort').onchange = dcSearch;
dcPoll();      // resume showing downloads that were running when the app was last open
