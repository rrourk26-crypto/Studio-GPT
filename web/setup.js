'use strict';
/* Phase 8: first-run setup. Shown once on a fresh install (and from Settings > App): models folder, default engine, then what to do next. */
const SETUP = { step: 0, steps: ['welcome', 'models', 'engine', 'done'], busy: false, timer: 0, eng: null, hw: null, msg: '' };
const stH = {
  welcome: () => `<h2>Welcome to Studio GPT</h2><p>Studio GPT runs AI models on your own computer. Nothing you write leaves it unless you ask for it.</p><p>Setup takes about a minute: where your models live, and which engine runs them. You can change both later in Settings.</p>`,
  models: () => {
    const dirs = [ (env.root || '') + (env.root ? '/models' : 'models'), ...(cfg.modelDirs || []) ];
    return `<h2>Where are your models?</h2><p>Studio GPT looks for model files (<code>.gguf</code>) in these folders. Downloads from the Discover tab are saved in the first one.</p>
    <div class="setup-list">${dirs.map((d, i) => `<div class="setup-row"><code>${esc(d)}</code>${i === 0 ? '<span class="tag">default</span>' : `<button class="btn" data-rmdir="${i - 1}">Remove</button>`}</div>`).join('')}</div>
    <div class="row-gap"><button class="btn" id="stAddDir">Add another folder...</button>${env.lmStudio && !(cfg.modelDirs || []).includes(env.lmStudio) ? `<button class="btn" id="stLms">Use LM Studio's models (${esc(env.lmStudio)})</button>` : ''}<button class="btn hidden" id="stOpen">Open default folder</button></div>
    <p class="hint">${models.length ? `Found ${models.length} model${models.length === 1 ? '' : 's'} so far.` : 'No models found yet. You can download some in the next steps, or copy .gguf files into a folder above.'}</p>`;
  },
  engine: () => {
    const L = SETUP.eng, hw = SETUP.hw, job = (typeof EM !== 'undefined') ? EM.job : null, run = typeof emRunning === 'function' && emRunning(job);
    const hwTxt = hw ? `${hw.gpu ? esc(hw.gpu) : 'No NVIDIA graphics card found'}${hw.vram ? ' (' + hgb(hw.vram.total) + ' video memory)' : ''}, ${hgb(hw.ram.total)} RAM` : 'Checking your computer...';
    let body;
    if (run || (job && job.state === 'done' && !(L && L.engines.length))) body = `<div class="dl-row"><div class="dl-top"><b>${esc(job.name)}</b></div><div class="dl-bar"><i style="width:${job.state === 'extracting' ? 100 : job.total ? Math.min(100, job.done / job.total * 100) : 0}%"></i></div><div class="dl-info">${esc(job.stage || '')}${job.state === 'downloading' && job.total ? ' &middot; ' + emGb(job.done) + ' / ' + emGb(job.total) : ''}</div></div><p class="hint">This is a large download for NVIDIA cards (it includes the CUDA files). Keep this window open.</p>`;
    else if (L && L.engines.length) body = `<p>Engine found: <b>${esc((L.engines.find(e => e.inUse) || L.engines[0]).name)}</b>${L.engines.length > 1 ? ` (and ${L.engines.length - 1} more)` : ''}.</p><label>Which should Studio GPT use?</label><div class="seg" id="stSeg"><button data-v="auto" class="${cfg.engineChoice === 'auto' ? 'on' : ''}">Automatic</button><button data-v="gpu" class="${cfg.engineChoice === 'gpu' ? 'on' : ''}">Graphics card</button><button data-v="cpu" class="${cfg.engineChoice === 'cpu' ? 'on' : ''}">Processor only</button></div><p class="hint">Automatic uses your graphics card when it can and falls back to the processor. ${env.autoName ? 'Right now that means: <b>' + esc(env.autoName) + '</b>.' : ''}</p>`;
    else body = `<p>No engine was found yet. The engine is the program that actually runs the model (llama.cpp).</p><div class="row-gap"><button class="btn primary" id="stInstall">Download the recommended engine</button></div>${SETUP.msg ? `<div class="dc-err">${esc(SETUP.msg)}</div>` : ''}<p class="hint">Studio GPT picks the right build for your computer from the official llama.cpp releases and checks its checksum. You can also do this later in Settings > Engine manager, or put your own build in the runtimes folder.</p>`;
    return `<h2>Choose an engine</h2><p class="hint">Your computer: ${hwTxt}</p>${body}`;
  },
  done: () => `<h2>You are set</h2><ul class="setup-sum"><li>Models: ${models.length ? models.length + ' found' : 'none yet'}</li><li>Engine: ${esc(env.autoName || 'not installed yet')}</li></ul>${models.length ? '<p>Pick a model from the list at the top and start chatting.</p>' : '<p>The next step is to get a model. The Discover tab searches Hugging Face and tells you which ones fit your computer.</p>'}<p class="hint">Tips: press <kbd>Ctrl</kbd>+<kbd>/</kbd> for keyboard shortcuts. Tools, documents and voice are in Settings.</p>`,
};
function stRender() {
  const k = SETUP.steps[SETUP.step], el = $('#setupBody'); el.innerHTML = stH[k]();
  $('#setupDots').innerHTML = SETUP.steps.map((_, i) => `<i class="${i === SETUP.step ? 'on' : i < SETUP.step ? 'past' : ''}"></i>`).join('');
  const foot = $('#setupFoot'); foot.innerHTML = '';
  const btn = (label, fn, cls) => { const b = document.createElement('button'); b.className = 'btn ' + (cls || ''); b.textContent = label; b.onclick = fn; foot.appendChild(b); return b; };
  const job = typeof EM !== 'undefined' ? EM.job : null, installing = typeof emRunning === 'function' && emRunning(job);
  if (k === 'welcome') { btn('Skip setup', () => SETUP.close(true)); btn('Get started', () => stGo(1), 'primary'); }
  else if (k === 'done') { btn('Back', () => stGo(-1)); if (!models.length) { btn('Start chatting', () => SETUP.close(true)); btn('Find a model', () => { SETUP.close(true); showView('discover'); }, 'primary'); } else btn('Start chatting', () => SETUP.close(true), 'primary'); }
  else { btn('Back', () => stGo(-1)).disabled = installing; btn(k === 'engine' && !(SETUP.eng && SETUP.eng.engines.length) && !installing ? 'Skip for now' : 'Next', () => stGo(1), 'primary').disabled = installing; }
  // wire the step's own controls
  const add = $('#stAddDir'); if (add) add.onclick = () => pickFolder(p => { cfg.modelDirs = [...(cfg.modelDirs || []), p]; saveCfg(); scanModels().then(stRender); });
  const lms = $('#stLms'); if (lms) lms.onclick = () => { cfg.modelDirs = [...(cfg.modelDirs || []), env.lmStudio]; saveCfg(); scanModels().then(stRender); };
  $$('[data-rmdir]', el).forEach(b => b.onclick = () => { cfg.modelDirs.splice(+b.dataset.rmdir, 1); saveCfg(); scanModels().then(stRender); });
  api('/api/shell/get').then(s => { const o = $('#stOpen'); if (o && s.available) { o.classList.remove('hidden'); o.onclick = () => api('/api/shell/open', { what: 'models' }); } }).catch(() => { });
  $$('#stSeg button', el).forEach(b => b.onclick = async () => { cfg.engineChoice = b.dataset.v; saveCfg(); await loadEnv(); stRender(); });
  const ins = $('#stInstall'); if (ins) ins.onclick = stInstall;
}
async function stInstall() {
  SETUP.msg = ''; const b = $('#stInstall'); b.disabled = true; b.textContent = 'Looking up the right build...';
  const r = await api('/api/engines/available', { engine: cfg.engineChoice, prefer: cfg.enginePrefer, force: true }).catch(e => ({ error: e.message }));
  if (r.error || !r.recommended) { SETUP.msg = r.error || 'No suitable build was found for this computer.'; return stRender(); }
  await emInstall(r.latest, r.recommended); stPoll();
}
function stPoll() {
  clearTimeout(SETUP.timer); stRender();
  const job = EM.job;
  if (emRunning(job) || (job && job.state === 'running')) { SETUP.timer = setTimeout(stPoll, 700); return; }
  if (job && job.state === 'error') SETUP.msg = job.error;
  Promise.all([emLoadList(), loadEnv()]).then(async () => { SETUP.eng = EM.list; stRender(); });
}
function stGo(d) { SETUP.step = Math.max(0, Math.min(SETUP.steps.length - 1, SETUP.step + d)); if (SETUP.steps[SETUP.step] === 'engine') stEngine(); else stRender(); }
async function stEngine() {
  stRender();
  const [L, hw] = await Promise.all([api('/api/engines/list', { engine: cfg.engineChoice, prefer: cfg.enginePrefer }).catch(() => null), api('/api/hw').catch(() => null)]);
  SETUP.eng = L; SETUP.hw = hw; if (SETUP.steps[SETUP.step] === 'engine') stRender();
}
SETUP.open = function () { SETUP.step = 0; SETUP.msg = ''; $('#setupModal').classList.remove('hidden'); stRender(); };
SETUP.close = function (done) { clearTimeout(SETUP.timer); $('#setupModal').classList.add('hidden'); if (done) { cfg.setupDone = true; saveCfg(); } };
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#setupModal').classList.contains('hidden')) { const job = typeof EM !== 'undefined' ? EM.job : null; if (!(typeof emRunning === 'function' && emRunning(job))) SETUP.close(true); } });
SETUP.maybe = async function () {
  if (cfg.setupDone) return;
  const existing = (typeof store !== 'undefined' && store.chats && store.chats.some(c => c.messages && c.messages.length)) || cfg.lastModel || (cfg.modelDirs || []).length > 0;
  if (existing || cfg.mode === 'remote') { cfg.setupDone = true; saveCfg(); return; }     // people who already use the app are not interrupted
  await loadEnv().catch(() => { }); SETUP.open();
};
window.SETUP = SETUP;
setTimeout(SETUP.maybe, 2200);
