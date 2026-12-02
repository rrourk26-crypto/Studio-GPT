'use strict';
/* Hardware: live CPU / RAM / GPU readings, and the memory estimate that tells you whether a model will fit. */
const fs = require('fs'), os = require('os'), cp = require('child_process');
module.exports = function create(ctx) {
  const { IS_WIN, S, detectGpu, discoverEngines, isFile, pickEngine, readGguf, resolveP } = ctx;
let hwCache = null;
/* nvidia-smi helper: remembers which executable works, and stops retrying for a minute when there is none */
let nvsmiBin = '', nvsmiFailAt = 0;
async function nvsmi(args) {
  if (!nvsmiBin && Date.now() - nvsmiFailAt < 60000) return '';
  const cands = nvsmiBin ? [nvsmiBin] : ['nvidia-smi'].concat(IS_WIN ? ['C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'] : []);
  for (const t of cands) {
    const r = await new Promise(ok => cp.execFile(t, args, { timeout: 5000, windowsHide: true }, (e, so) => ok(e ? null : String(so))));
    if (r !== null) { nvsmiBin = t; return r; }
  }
  nvsmiBin = ''; nvsmiFailAt = Date.now(); return '';
}
const numOrNull = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
async function hardware() {
  const ram = { total: os.totalmem(), free: os.freemem() }; let vram = null, name = '';
  if (!hwCache || Date.now() - hwCache.t > 3000) {
    let g = null;
    const so = await nvsmi(['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']);
    const rows = so.split('\n').map(l => l.split(',').map(x => x.trim())).filter(r => r.length >= 3 && +r[1] > 0);
    if (rows.length) g = { name: rows.map(r => r[0]).join(' + '), total: rows.reduce((a, r) => a + r[1] * 1048576, 0), free: rows.reduce((a, r) => a + r[2] * 1048576, 0) };
    if (!g && process.platform === 'darwin' && process.arch === 'arm64') g = { name: 'Apple Silicon (unified memory)', total: Math.round(ram.total * 0.7), free: Math.round(ram.total * 0.7), unified: true };
    hwCache = { t: Date.now(), g };
  }
  if (hwCache.g) { vram = { total: hwCache.g.total, free: hwCache.g.free, unified: !!hwCache.g.unified }; name = hwCache.g.name; }
  return { ram, vram, gpu: name };
}

/* ---------------- live monitor: CPU, RAM, GPU (NVIDIA) ---------------- */
let cpuPrev = null, liveCache = null;
function cpuPct() {
  let idle = 0, total = 0; for (const c of os.cpus()) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  let pct = 0; if (cpuPrev && total > cpuPrev.total) pct = 100 * (1 - (idle - cpuPrev.idle) / (total - cpuPrev.total));
  cpuPrev = { idle, total }; return Math.max(0, Math.min(100, pct));
}
cpuPct();
async function liveHw() {
  if (liveCache && Date.now() - liveCache.t < 800) return liveCache.v;   // several windows polling still cost one reading
  const cpus = os.cpus(), tot = os.totalmem(), fr = os.freemem();
  const v = { t: Date.now(), cpu: { pct: cpuPct(), cores: cpus.length, model: ((cpus[0] || {}).model || '').replace(/\s+/g, ' ').trim() }, ram: { total: tot, free: fr, used: tot - fr }, gpus: [], vram: null, unified: false, llama: !!S.proc };
  const so = await nvsmi(['--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits']);
  for (const l of so.split('\n')) { const r = l.split(',').map(x => x.trim()); if (r.length >= 5 && +r[1] > 0) v.gpus.push({ name: r[0], total: r[1] * 1048576, used: (numOrNull(r[2]) || 0) * 1048576, util: numOrNull(r[3]), temp: numOrNull(r[4]) }); }
  if (v.gpus.length) {
    const utils = v.gpus.map(g => g.util).filter(x => x !== null), temps = v.gpus.map(g => g.temp).filter(x => x !== null);
    v.vram = { total: v.gpus.reduce((a, g) => a + g.total, 0), used: v.gpus.reduce((a, g) => a + g.used, 0), util: utils.length ? Math.max(...utils) : null, temp: temps.length ? Math.max(...temps) : null };
  } else if (process.platform === 'darwin' && process.arch === 'arm64') v.unified = true;
  liveCache = { t: Date.now(), v }; return v;
}
let cudaCache = null;      // newest CUDA version the installed NVIDIA driver supports (from the nvidia-smi header)
async function cudaInfo() {
  if (cudaCache && Date.now() - cudaCache.t < 60000) return cudaCache.v;
  const so = await nvsmi([]), m = so.match(/CUDA Version:\s*(\d+)\.(\d+)/), d = so.match(/Driver Version:\s*([\d.]+)/);
  const v = { max: m ? +m[1] + (+m[2]) / 100 : 0, maxText: m ? m[1] + '.' + m[2] : '', driver: d ? d[1] : '' };
  cudaCache = { t: Date.now(), v }; return v;
}
let gpuNamesP = null;      // all graphics adapters (Windows), to recommend Vulkan to AMD / Intel owners
function gpuNames() {
  if (!gpuNamesP) gpuNamesP = new Promise(ok => {
    if (!IS_WIN) return ok([]);
    cp.execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Name'], { timeout: 9000, windowsHide: true }, (e, so) => ok(e ? [] : String(so).split(/\r?\n/).map(x => x.trim()).filter(Boolean)));
  });
  return gpuNamesP;
}

/* ---------------- fit estimate: will this model run with these settings? ---------------- */
const BPE = { f32: 4, f16: 2, bf16: 2, q8_0: 34 / 32, q5_1: 24 / 32, q5_0: 22 / 32, q4_1: 20 / 32, q4_0: 18 / 32, iq4_nl: 18 / 32 };   // bytes per cache element
function kvBytes(g, ctx, kK, kV) {
  const n = g.blocks || 0; if (!n || !ctx) return 0;
  const headsMax = Array.isArray(g.heads) ? Math.max(0, ...g.heads) : (g.heads || 0);
  const kl = g.keyLen || (headsMax && g.embd ? Math.floor(g.embd / headsMax) : 0), vl = g.valLen || kl;
  const hk = g.headsKv || g.heads, sum = Array.isArray(hk) ? hk.reduce((a, b) => a + b, 0) : (hk || 0) * n;   // per-layer lists (hybrid models) are summed
  if (!kl || !sum) return 0;      // recurrent models (Mamba, RWKV...) have no growing cache
  return ctx * sum * (kl * (BPE[kK] || 2) + vl * (BPE[kV] || 2));
}
function estimateFit(g, p, hw, o) {
  const n = g.blocks || 0, ctx = Math.max(256, Math.floor(p.ctx) || 8192), ub = Math.max(64, Math.min(p.ubatch > 0 ? p.ubatch : 512, p.batch > 0 ? p.batch : 4096));
  const weights = g.size, extra = (g.mmSize || 0) + (p.draftSize || 0), GB = 1e9;
  const plan = (c, ngl) => {
    const useGpu = o.gpuEngine && ngl > 0, lay = n ? Math.min(ngl, n) : (ngl > 0 ? 1 : 0);
    const wGpu = !o.gpuEngine ? 0 : n ? weights * (lay + (ngl > n ? 1 : 0)) / (n + 1) : (ngl > 0 ? weights : 0);
    const kv = kvBytes(g, c, p.kvK, p.kvV), kvGpu = !o.gpuEngine || p.noKvOffload ? 0 : kv * (n ? lay / n : (ngl > 0 ? 1 : 0));
    const ovGpu = useGpu ? 0.4 * GB + 0.3 * GB * (ub / 512) : 0, exGpu = useGpu ? extra : 0;
    return { gpu: wGpu + kvGpu + ovGpu + exGpu, cpu: (weights - wGpu) + (kv - kvGpu) + (extra - exGpu) + 0.4 * GB, kv, weights: weights + extra, overhead: ovGpu + 0.4 * GB };
  };
  const ngl = o.gpuEngine ? Math.max(0, Math.floor(p.ngl)) : 0, cur = plan(ctx, ngl);
  const ram = hw.ram, unified = !!(hw.vram && hw.vram.unified), haveVram = !!(hw.vram && !unified);
  const ramBudget = unified ? ram.total * (o.loaded ? 0.7 : 0.75) : (o.loaded ? ram.total * 0.8 : Math.min(ram.free * 0.95, ram.total * 0.85));
  const vramBudget = haveVram ? (o.loaded ? hw.vram.total * 0.92 : Math.min(hw.vram.free, hw.vram.total * 0.95)) : 0;
  const check = r => {
    if (unified) return r.gpu + r.cpu <= ramBudget;
    return (haveVram || r.gpu === 0 ? r.gpu <= vramBudget : true) && r.cpu <= ramBudget;
  };
  let verdict, gpuUnknown = o.gpuEngine && ngl > 0 && !haveVram && !unified;
  const fits = check(cur);
  if (fits) {
    const tight = unified ? (cur.gpu + cur.cpu) > 0.9 * ramBudget : ((haveVram && cur.gpu > 0.92 * vramBudget) || cur.cpu > 0.9 * ramBudget);
    verdict = gpuUnknown ? 'unknown' : (tight ? 'tight' : 'ok');
  } else verdict = (unified ? cur.gpu + cur.cpu > ramBudget : cur.cpu > ramBudget) ? 'no' : 'warn';
  const suggest = { ngl: null, ctx: null };
  if (verdict === 'warn' || verdict === 'no') {
    for (let k = Math.min(ngl, n ? n + 1 : 99) - 1; k >= 0; k--) if (check(plan(ctx, k))) { suggest.ngl = k; break; }
    for (let c = Math.floor((ctx - 1) / 1024) * 1024; c >= 2048; c -= 1024) if (check(plan(c, ngl))) { suggest.ctx = c; break; }
    if (suggest.ngl === null && suggest.ctx === null && ngl > 0) for (let k = ngl - 1; k >= 0 && suggest.ctx === null; k--) for (let c = Math.floor((ctx - 1) / 1024) * 1024; c >= 2048; c -= 1024) if (check(plan(c, k))) { suggest.ngl = k; suggest.ctx = c; suggest.both = true; break; }   // needs both
  }
  if (verdict === 'warn' && suggest.ngl === null && suggest.ctx === null) verdict = 'no';     // no setting makes it fit
  return { ok: true, verdict, ngl, layers: n, ctx, unified, loaded: !!o.loaded, engine: { name: o.engName, kind: o.engKind },
    gpu: { used: o.gpuEngine && ngl > 0, need: cur.gpu, budget: vramBudget, total: hw.vram ? hw.vram.total : 0, free: hw.vram ? hw.vram.free : 0, known: haveVram },
    ram: { need: unified ? cur.gpu + cur.cpu : cur.cpu, budget: ramBudget, total: ram.total, free: ram.free },
    parts: { weights: cur.weights, kv: cur.kv, overhead: cur.overhead }, suggest };
}
async function fitCtx() {
  const engines = discoverEngines(), gpuName = await detectGpu(), hw = await hardware();
  return { engines, gpuName, hw, loaded: !!S.proc };
}
function fitOne(b, c) {
  const model = resolveP(b.model); if (!/\.gguf$/i.test(model) || !isFile(model)) return { error: 'Model file not found' };
  const eng = pickEngine(b.engine || 'auto', c.engines, c.gpuName, b.customExe, b.prefer);
  if (!eng) return { error: 'No llama-server found, so the fit cannot be checked yet.' };
  let g; try { g = readGguf(model); } catch (e) { return { error: 'Could not read the model header: ' + e.message }; }
  let draftSize = 0; if (b.draft && isFile(resolveP(b.draft))) draftSize = fs.statSync(resolveP(b.draft)).size;
  const num = (v, d) => Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d;
  const r = estimateFit(g, { ctx: num(b.ctx, 8192), ngl: num(b.ngl, 99), kvK: b.kvK, kvV: b.kvV, noKvOffload: !!b.noKvOffload, ubatch: num(b.ubatch, 512), batch: num(b.batch, 2048), draftSize }, c.hw, { gpuEngine: eng.kind !== 'cpu', loaded: c.loaded, engName: eng.name, engKind: eng.kind });
  r.model = g.file; r.ctxTrain = g.ctxTrain; return r;
}

  return { hardware, liveHw, cudaInfo, gpuNames, kvBytes, estimateFit, fitCtx, fitOne };
};
