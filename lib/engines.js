'use strict';
/* Engine manager: lists the llama.cpp builds on this PC, checks the official GitHub releases, installs (checksum verified) and removes them. */
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
module.exports = function create(ctx) {
  const { EXE, IS_WIN, ROOT, S, cudaInfo, detectGpu, discoverEngines, exists, findExes, freeBytes, gpuNames, hfReq, isDir, pickEngine, same, unzipTo } = ctx;
/* ---------------- engine manager: llama.cpp builds from the official GitHub releases ---------------- */
const GH = (process.env.STUDIO_GH_API || 'https://api.github.com').replace(/\/+$/, ''), GH_REPO = process.env.STUDIO_GH_REPO || 'ggml-org/llama.cpp';
const ENG_ROOT = path.join(ROOT, 'runtimes'), ENG_MARK = '.aperture-engine.json';
const PLAT = { os: { win32: 'win', darwin: 'macos', linux: 'ubuntu' }[process.platform] || '', arch: process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : '' };
const okAssetUrl = u => process.env.STUDIO_GH_API ? /^https?:\/\//.test(u) : u.startsWith(`https://github.com/${GH_REPO}/releases/download/`);
function backendOf(mid) {
  let m;
  if (!mid) return { id: 'cpu', label: 'CPU' };
  if ((m = mid.match(/^cuda-([\d.]+)$/))) return { id: 'cuda', ver: parseFloat(m[1]), verText: m[1], label: 'NVIDIA CUDA ' + m[1] };
  if (mid === 'vulkan') return { id: 'vulkan', label: 'Vulkan (any GPU: NVIDIA, AMD, Intel)' };
  if (mid === 'hip-radeon') return { id: 'hip', label: 'AMD HIP (Radeon)' };
  if ((m = mid.match(/^rocm-([\d.]+)$/))) return { id: 'rocm', label: 'AMD ROCm ' + m[1] };
  if (/^sycl/.test(mid)) return { id: 'sycl', label: 'Intel SYCL (' + mid + ')' };
  if (/^openvino/.test(mid)) return { id: 'openvino', label: 'Intel OpenVINO' };
  return { id: mid, label: mid };
}
function parseAsset(a) {
  let m = String(a.name).match(/^llama-(b\d+)-bin-(.+?)\.(zip|tar\.gz)$/);
  if (m) {
    const parts = m[2].split('-'), osn = parts[0], arch = parts[parts.length - 1], mid = parts.slice(1, -1).join('-');
    if (osn !== PLAT.os || arch !== PLAT.arch) return null;       // only builds that run on this computer
    const be = backendOf(mid);
    return { name: a.name, flavor: m[2], ext: m[3], backend: be.id, label: be.label + (osn === 'macos' ? ' (Metal is built in)' : ''), cudaVer: be.ver || 0, size: a.size || 0, digest: a.digest || '', url: a.browser_download_url, common: ['cpu', 'cuda', 'vulkan'].includes(be.id) || osn === 'macos' };
  }
  m = String(a.name).match(/^cudart-llama-bin-(.+)\.zip$/);
  if (m) return { cudart: true, flavor: m[1], name: a.name, size: a.size || 0, digest: a.digest || '', url: a.browser_download_url };
  return null;
}
let ghCache = null;
async function ghReleases(force) {
  if (!force && ghCache && Date.now() - ghCache.t < 600000) return ghCache.v;
  const res = await hfReq(`${GH}/repos/${GH_REPO}/releases?per_page=12`, { headers: { Accept: 'application/vnd.github+json' }, timeout: 20000 });
  if (res.statusCode !== 200) {
    res.resume();
    if ((res.statusCode === 403 || res.statusCode === 429) && res.headers['x-ratelimit-remaining'] === '0') { const t = new Date(+res.headers['x-ratelimit-reset'] * 1000); throw new Error('GitHub allows only a few requests per hour without an account and that limit is used up. Try again after ' + (isNaN(t) ? 'a while' : t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) + '.'); }
    throw new Error('GitHub answered HTTP ' + res.statusCode + '.');
  }
  const a = []; let n = 0; for await (const c of res) { n += c.length; if (n > 16e6) { res.destroy(); throw new Error('response too large'); } a.push(c); }
  const list = JSON.parse(Buffer.concat(a).toString('utf8')), out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (r.draft || r.prerelease || !/^b\d+$/.test(r.tag_name || '')) continue;
    const parsed = (r.assets || []).map(parseAsset).filter(Boolean), cud = new Map(parsed.filter(x => x.cudart).map(x => [x.flavor.replace(/^win-/, ''), x]));
    const assets = parsed.filter(x => !x.cudart && okAssetUrl(x.url || '')).map(x => { const c = x.backend === 'cuda' ? cud.get(x.flavor.replace(/^win-/, '')) : null; return { ...x, companion: c && okAssetUrl(c.url || '') ? c : null }; });
    if (assets.length) out.push({ tag: r.tag_name, build: +r.tag_name.slice(1), published: r.published_at || '', assets });
  }
  if (!out.length) throw new Error('No downloadable builds found for this computer (' + process.platform + ' ' + process.arch + ').');
  ghCache = { t: Date.now(), v: out }; return out;
}
async function engRecommend(rel) {
  const has = id => rel.assets.filter(a => a.backend === id), nv = await detectGpu(), cu = await cudaInfo();
  if (PLAT.os === 'macos') return (rel.assets[0] || {}).flavor || '';
  let other = false; if (!nv) other = (await gpuNames()).some(n => /radeon|amd|intel.*(arc|graphics|uhd|iris)|nvidia|geforce/i.test(n) && !/basic|remote|virtual/i.test(n));
  if (nv && PLAT.os === 'win') { const c = has('cuda').sort((a, b) => b.cudaVer - a.cudaVer), ok = c.find(a => !cu.max || a.cudaVer <= cu.max + 1e-9); if (ok) return ok.flavor; }
  if ((nv || other) && has('vulkan')[0]) return has('vulkan')[0].flavor;
  return (has('cpu')[0] || rel.assets[0] || {}).flavor || '';
}
const readMarker = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, ENG_MARK), 'utf8')); } catch { return null; } };
const verCache = new Map();
async function engBuild(e, mk) {
  if (mk && mk.tag) return +String(mk.tag).slice(1) || null;
  const m = path.basename(e.dir).match(/(?:^|[^a-z0-9])b(\d{3,6})(?![0-9])/i); if (m) return +m[1];
  let st; try { st = fs.statSync(e.path); } catch { return null; }
  const key = e.path + '|' + st.mtimeMs; if (verCache.has(key)) return verCache.get(key);
  const out = await new Promise(ok => cp.execFile(e.path, ['--version'], { cwd: e.dir, timeout: 15000, windowsHide: true }, (err, so, se) => ok(String(so || '') + String(se || ''))));
  const v = out.match(/version:\s*(\d+)/i); const n = v ? +v[1] : null; verCache.set(key, n); return n;
}
function guessFlavor(e) {     // which release asset replaces a build somebody dropped in by hand
  let names = []; try { names = fs.readdirSync(e.dir).map(x => x.toLowerCase()); } catch { }
  const cu = names.map(x => x.match(/^cublas64_(\d+)/)).find(Boolean);
  if (names.some(n => n.includes('ggml-cuda'))) return { backend: 'cuda', major: cu ? cu[1] : '' };
  if (names.some(n => n.includes('ggml-vulkan'))) return { backend: 'vulkan' };
  if (names.some(n => n.includes('ggml-hip'))) return { backend: 'hip' };
  if (names.some(n => n.includes('ggml-metal'))) return { backend: PLAT.os === 'macos' ? 'cpu' : 'metal' };
  return { backend: 'cpu' };
}
async function engList(b) {
  const engines = discoverEngines(), gpuName = await detectGpu(), use = pickEngine(b.engine || 'auto', engines, gpuName, b.customExe, b.prefer);
  const out = [];
  for (const e of engines) {
    const mk = readMarker(e.dir), build = await engBuild(e, mk), managed = !!mk && path.resolve(e.dir).startsWith(path.resolve(ENG_ROOT) + path.sep);
    out.push({ dir: e.dir, rel: e.rel, name: mk ? path.basename(e.dir) : (path.basename(e.dir) || e.name), kind: e.kind, label: mk && mk.label ? mk.label : e.name, tag: mk ? mk.tag : (build ? 'b' + build : ''), build, flavor: mk ? mk.flavor : '', managed, inUse: !!use && same(use.dir, e.dir), running: !!S.proc && !!S.engineDir && same(S.engineDir, e.dir) });
  }
  return { engines: out, root: ENG_ROOT, platform: PLAT, cuda: await cudaInfo(), gpu: gpuName };
}
async function engAvailable(b) {
  const rels = await ghReleases(!!b.force), latest = rels[0], list = await engList(b), updates = [];
  for (const e of list.engines) {
    if (!e.build || e.build >= latest.build) continue;
    let asset = e.flavor ? latest.assets.find(a => a.flavor === e.flavor) : null;
    if (!asset) { const g = guessFlavor(discoverEngines().find(x => same(x.dir, e.dir)) || { dir: e.dir }); const cand = latest.assets.filter(a => a.backend === g.backend && (!g.major || String(a.cudaVer).startsWith(g.major + '.') || !a.cudaVer)); asset = cand[0]; }
    if (asset) updates.push({ dir: e.dir, name: e.name, from: e.tag, to: latest.tag, flavor: asset.flavor });
  }
  const cu = await cudaInfo();
  const releases = rels.map(r => ({ tag: r.tag, build: r.build, published: r.published, assets: r.assets.map(a => ({ flavor: a.flavor, label: a.label, backend: a.backend, size: a.size, companionSize: a.companion ? a.companion.size : 0, common: a.common, blocked: a.cudaVer && cu.max && a.cudaVer > cu.max + 1e-9 ? `Needs an NVIDIA driver that supports CUDA ${a.cudaVer} (yours supports up to ${cu.maxText}). Update the driver first, or pick the older CUDA build.` : '' })) }));
  return { releases, recommended: await engRecommend(latest), updates, latest: latest.tag, cuda: cu };
}


const EJ = { state: 'idle' };
const engBusy = () => ['downloading', 'verifying', 'extracting'].includes(EJ.state);
const pubEj = () => ({ state: EJ.state, stage: EJ.stage || '', done: EJ.done || 0, total: EJ.total || 0, speed: EJ.speed || 0, error: EJ.error || '', name: EJ.name || '', tag: EJ.tag || '', flavor: EJ.flavor || '', dir: EJ.dir || '' });
const rmrf = d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { } };
async function engDownload(a, file) {
  const res = await hfReq(a.url, { timeout: 30000 });
  if (res.statusCode !== 200) { res.resume(); throw new Error('Download failed: HTTP ' + res.statusCode); }
  EJ.res = res; const h = crypto.createHash('sha256'), ws = fs.createWriteStream(file); let lt = Date.now(), lb = EJ.done;
  res.on('data', c => { h.update(c); EJ.done += c.length; const n = Date.now(); if (n - lt >= 700) { EJ.speed = (EJ.done - lb) * 1000 / (n - lt); lt = n; lb = EJ.done; } });
  res.pipe(ws);
  await new Promise((ok, bad) => { ws.on('finish', ok); ws.on('error', bad); res.on('error', bad); res.on('close', () => { if (!res.complete) bad(new Error(EJ.cancel ? 'canceled' : 'The connection was lost during the download. Press Install to try again.')); }); });
  EJ.res = null;
  const sz = fs.statSync(file).size; if (a.size && sz !== a.size) throw new Error(`Downloaded ${sz} bytes but expected ${a.size}.`);
  if (/^sha256:/i.test(a.digest || '')) { EJ.state = 'verifying'; EJ.stage = 'Verifying ' + a.name; if (h.digest('hex') !== a.digest.slice(7).toLowerCase()) throw new Error('Checksum mismatch: the download is corrupt and was discarded. Try again.'); EJ.state = 'downloading'; }
}
async function runEngInstall(parts, dest, info) {
  const tmp = path.join(ENG_ROOT, '.dl-' + Date.now()), stage = path.join(ENG_ROOT, '.install-' + path.basename(dest));
  try {
    fs.mkdirSync(tmp, { recursive: true }); fs.mkdirSync(stage, { recursive: true });
    for (const a of parts) { EJ.stage = 'Downloading ' + a.name; await engDownload(a, path.join(tmp, a.name)); }
    EJ.state = 'extracting'; EJ.done = 0; EJ.total = 0;
    for (const a of parts) {
      EJ.stage = 'Unpacking ' + a.name; const f = path.join(tmp, a.name);
      if (/\.zip$/i.test(a.name)) { EJ.total = (EJ.total || 0) + 1; await unzipTo(f, stage, () => { }, () => EJ.cancel); }
      else await new Promise((ok, bad) => cp.execFile('tar', ['-xzf', f, '-C', stage, '--strip-components=1'], { timeout: 300000 }, e => e ? bad(new Error('Could not unpack the archive: ' + e.message)) : ok()));
      if (EJ.cancel) throw new Error('canceled');
    }
    const top = fs.readdirSync(stage);        // some archives wrap everything in one folder: move it up
    if (top.length === 1 && isDir(path.join(stage, top[0]))) { const inner = path.join(stage, top[0]); for (const n of fs.readdirSync(inner)) fs.renameSync(path.join(inner, n), path.join(stage, n)); rmrf(inner); }
    const exes = []; findExes(stage, 1, exes); if (!exes.length) throw new Error('The download did not contain ' + EXE + '.');
    if (!IS_WIN) for (const n of fs.readdirSync(stage)) if (/^llama-/.test(n) && !/\.(so|dylib|txt|md)$/.test(n)) { try { fs.chmodSync(path.join(stage, n), 0o755); } catch { } }
    fs.writeFileSync(path.join(stage, ENG_MARK), JSON.stringify({ tag: info.tag, flavor: info.flavor, label: info.label, installed: new Date().toISOString(), source: 'github.com/' + GH_REPO }));
    fs.renameSync(stage, dest); EJ.state = 'done'; EJ.stage = 'Installed'; EJ.done = EJ.total = 1; EJ.speed = 0;
  } catch (e) { if (EJ.cancel || e.message === 'canceled') { EJ.state = 'canceled'; EJ.error = ''; } else { EJ.state = 'error'; EJ.error = e.message || String(e); } }
  finally { EJ.res = null; EJ.speed = 0; rmrf(tmp); rmrf(stage); }
}
async function engInstall(b) {
  if (engBusy()) throw new Error('An engine is already being installed.');
  const rel = (await ghReleases(false)).find(r => r.tag === b.tag), a = rel && rel.assets.find(x => x.flavor === b.flavor);
  if (!a) throw new Error('That build is not available any more. Press Check again.');
  const cu = await cudaInfo(); if (a.cudaVer && cu.max && a.cudaVer > cu.max + 1e-9) throw new Error(`This build needs an NVIDIA driver that supports CUDA ${a.cudaVer}. Yours supports up to ${cu.maxText}.`);
  const name = `llama.cpp-${rel.tag}-${a.flavor}`, dest = path.join(ENG_ROOT, name);
  if (exists(dest)) throw new Error(`${name} is already installed.`);
  const parts = [a].concat(a.companion ? [a.companion] : []), total = parts.reduce((n, x) => n + (x.size || 0), 0);
  fs.mkdirSync(ENG_ROOT, { recursive: true });
  const free = await freeBytes(ENG_ROOT); if (free != null && total && total * 2.6 > free) throw new Error(`Not enough free disk space in ${ENG_ROOT}: need about ${(total * 2.6 / 1e9).toFixed(1)} GB, ${(free / 1e9).toFixed(1)} GB free.`);
  Object.keys(EJ).forEach(k => delete EJ[k]);
  Object.assign(EJ, { state: 'downloading', tag: rel.tag, flavor: a.flavor, name, total, done: 0, speed: 0, stage: 'Starting...', error: '', dir: dest, cancel: false, res: null });
  runEngInstall(parts, dest, { tag: rel.tag, flavor: a.flavor, label: a.label });
  return { ok: true, name };
}
function engRemove(dir) {
  const d = path.resolve(String(dir || '')), root = path.resolve(ENG_ROOT);
  if (!d.startsWith(root + path.sep) || path.dirname(d) !== root || !readMarker(d)) throw new Error('Only engines installed by Studio GPT can be removed here. Delete other folders yourself.');
  if (S.proc && S.engineDir && same(path.resolve(S.engineDir), d)) throw new Error('This engine is running a model. Eject the model first.');
  fs.rmSync(d, { recursive: true, force: true });
}

  return { engList, engAvailable, engInstall, engRemove, engBusy, pubEj, EJ, parseAsset, backendOf, cancel: () => { if (engBusy()) { EJ.cancel = true; if (EJ.res) EJ.res.destroy(); } } };
};
