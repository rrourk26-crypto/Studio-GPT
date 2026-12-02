'use strict';
/* Studio backend (Node.js, no dependencies). Serves the UI, finds llama.cpp engines and models,
   launches llama-server and proxies chat requests. Everything is relative to this folder, so the
   whole app folder can be moved or shared. Electron-ready: require() it and call start(). */
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process'), crypto = require('crypto'), zlib = require('zlib'), net = require('net');


const ROOT = process.env.STUDIO_ROOT ? path.resolve(process.env.STUDIO_ROOT) : __dirname;
const WEB = process.env.STUDIO_WEB ? path.resolve(process.env.STUDIO_WEB) : path.join(ROOT, 'web'), CONFIG = path.join(ROOT, 'config.json'), LOG = path.join(ROOT, 'llama-server.log');
const IS_WIN = process.platform === 'win32', EXE = IS_WIN ? 'llama-server.exe' : 'llama-server';
const HOME = os.homedir();
let PORT = parseInt(process.env.STUDIO_PORT || '7860', 10);

const CHATS = path.join(ROOT, 'chats.json'), BACKUPS = path.join(ROOT, 'backups');
const VERSION = (() => { try { return require('./package.json').version; } catch { return ''; } })();
const shareMod = require('./lib/share.js')({ ROOT, readCfg: () => readCfg() });
const keysMod = require('./lib/keys.js')(ROOT), certMod = require('./lib/cert.js')(ROOT), actMod = require('./lib/activity.js')(ROOT);
/* Session token: every request to the app's own API must carry it (a cookie set when the page is opened with ?token=...), so other web sites and other programs that do not know it cannot use the API. */
const AUTH_ON = process.env.STUDIO_AUTH !== 'off';
const TOKEN = process.env.STUDIO_TOKEN || crypto.randomBytes(24).toString('base64url'), INTERNAL = crypto.randomBytes(24).toString('hex');
const tokEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookieOf = (req, name) => { for (const c of String(req.headers.cookie || '').split(';')) { const i = c.indexOf('='); if (i > 0 && c.slice(0, i).trim() === name) return c.slice(i + 1).trim(); } return ''; };
const S = { proc: null, model: '', llamaPort: 0, alias: '', lan: false, gen: 0, exit: null, engine: null, engineDir: '', modelPath: '', lastPath: '', last: Date.now(), readySeen: false, active: 0, waiting: 0, sleeping: false, reason: '', stoppedAt: 0 };

/* ---------------- helpers ---------------- */
const send = (res, code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(body); };
const json = (res, obj, code = 200) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj));
const readBody = req => new Promise((ok, bad) => { const a = []; let n = 0; req.on('data', d => { n += d.length; if (n > 2e9) { bad(new Error('body too large')); req.destroy(); } else a.push(d); }); req.on('end', () => ok(Buffer.concat(a))); req.on('error', bad); });
const readJson = async req => { const b = await readBody(req); if (!b.length) return {}; return JSON.parse(b.toString('utf8')); };
const resolveP = p => path.resolve(ROOT, String(p || '').trim().replace(/^"+|"+$/g, ''));
const exists = p => { try { return fs.existsSync(p); } catch { return false; } };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const rel = p => { const r = path.relative(ROOT, p); const ups = r.split(/[\\/]/).filter(x => x === '..').length; return r && !path.isAbsolute(r) && ups <= 1 ? r : p; };
const same = (a, b) => IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
const sleep = ms => new Promise(r => setTimeout(r, ms));


/* ---------------- chat storage (chats.json, with automatic backups) ---------------- */
const BK_NAME = /^(chats-\d{4}-\d{2}-\d{2}(-pre-restore)?\.json|chats\.json\.bak)$/;
const bkPath = n => n === 'chats.json.bak' ? CHATS + '.bak' : path.join(BACKUPS, n);
function writeChats(buf) {
  const j = JSON.parse(buf.toString('utf8'));
  if (!j || !Array.isArray(j.chats)) throw new Error('not a chat store');
  if (!j.chats.length && exists(CHATS)) throw new Error('refusing to overwrite saved chats with an empty list');
  fs.mkdirSync(BACKUPS, { recursive: true });
  if (exists(CHATS)) {
    try { fs.copyFileSync(CHATS, CHATS + '.bak'); } catch { }                                   // previous version
    const day = path.join(BACKUPS, 'chats-' + new Date().toISOString().slice(0, 10) + '.json');   // first save of each day keeps the state from before it
    try { if (!exists(day)) fs.copyFileSync(CHATS, day); } catch { }
    try { fs.readdirSync(BACKUPS).filter(n => /^chats-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().slice(0, -14).forEach(n => fs.unlinkSync(path.join(BACKUPS, n))); } catch { }
  }
  const tmp = CHATS + '.tmp'; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, CHATS);        // atomic replace: a crash never leaves a half-written file
}
function listBackups() {
  const names = []; try { fs.readdirSync(BACKUPS).forEach(n => BK_NAME.test(n) && names.push(n)); } catch { }
  if (exists(CHATS + '.bak')) names.push('chats.json.bak');
  return names.map(n => { const f = bkPath(n); let st, count = null; try { st = fs.statSync(f); count = (JSON.parse(fs.readFileSync(f, 'utf8')).chats || []).length; } catch { } return st ? { name: n, size: st.size, mtime: st.mtimeMs, chats: count } : null; }).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
}

/* ---------------- engine discovery ---------------- */
function findExes(dir, depth, out) {
  if (depth < 0 || !isDir(dir)) return;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.isFile() && e.name.toLowerCase() === EXE) out.push(dir);
    else if (e.isDirectory() && !/^(node_modules|\.git|models|web|node)$/i.test(e.name) && !e.name.startsWith('.')) findExes(path.join(dir, e.name), depth - 1, out);
  }
}
function classify(dir) {
  let names = []; try { names = fs.readdirSync(dir).map(n => n.toLowerCase()); } catch { }
  if (names.some(n => n.includes('ggml-cuda'))) return { kind: 'gpu', name: 'GPU (NVIDIA CUDA)' };
  if (names.some(n => n.includes('ggml-hip'))) return { kind: 'gpu', name: 'GPU (AMD HIP)' };
  if (names.some(n => n.includes('ggml-vulkan'))) return { kind: 'gpu', name: 'GPU (Vulkan)' };
  if (names.some(n => n.includes('ggml-metal'))) return { kind: 'gpu', name: 'GPU (Metal)' };
  return { kind: 'cpu', name: 'CPU' };
}
function discoverEngines() {
  const dirs = [];
  const extra = (process.env.STUDIO_RUNTIMES || '').split(path.delimiter).filter(Boolean);   // e.g. Electron resources/runtimes
  [path.join(ROOT, 'runtimes'), path.join(ROOT, 'engines'), path.join(ROOT, 'bin'), ...extra].forEach(d => findExes(d, 4, dirs));
  const parent = path.dirname(ROOT);   // sibling folders, e.g. D:\studio\llama-cpu next to D:\studio\studio
  if (!process.env.STUDIO_NO_SIBLINGS && parent !== path.dirname(parent)) {
    let sib = []; try { sib = fs.readdirSync(parent, { withFileTypes: true }); } catch { }
    for (const e of sib) if (e.isDirectory() && /llama|ggml|cuda|engine|runtime|gpu|cpu/i.test(e.name) && !same(path.join(parent, e.name), ROOT)) findExes(path.join(parent, e.name), 3, dirs);
  }
  const seen = new Set(), out = [];
  for (const d of dirs) {
    const k = d.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
    const c = classify(d); out.push({ kind: c.kind, name: c.name, dir: d, path: path.join(d, EXE), rel: rel(path.join(d, EXE)) });
  }
  return out;
}
let gpuCache = null;
function detectGpu() {
  if (gpuCache) return gpuCache;
  const tries = ['nvidia-smi'].concat(IS_WIN ? ['C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'] : []);
  gpuCache = (async () => {
    for (const t of tries) {
      const r = await new Promise(ok => cp.execFile(t, ['--query-gpu=name', '--format=csv,noheader'], { timeout: 5000, windowsHide: true }, (e, so) => ok(e ? '' : String(so).split('\n')[0].trim())));
      if (r) return r;
    }
    return '';
  })();
  return gpuCache;
}
function pickEngine(choice, engines, gpuName, customExe, prefer) {
  if (choice === 'custom') { const p = resolveP(customExe); return isFile(p) ? { kind: 'custom', name: 'Custom', path: p, dir: path.dirname(p) } : null; }
  prefer = prefer || {};
  const pick = k => { const all = engines.filter(e => e.kind === k), want = prefer[k]; return (want && all.find(e => same(e.dir, resolveP(want)))) || all[0] || null; };   // the build chosen in the engine manager, else the first found
  const gpu = pick('gpu'), cpu = pick('cpu');
  if (choice === 'gpu') return gpu;
  if (choice === 'cpu') return cpu;
  return ((gpuName || (prefer.gpu && gpu && same(gpu.dir, resolveP(prefer.gpu)))) && gpu) ? gpu : (cpu || gpu || null);   // auto: GPU if an NVIDIA card is found or you picked a GPU build yourself
}

/* ---------------- model discovery ---------------- */
const LMS_DIRS = [path.join(HOME, '.lmstudio', 'models'), path.join(HOME, '.cache', 'lm-studio', 'models')];
function autoModelDirs(engines) {
  const list = [path.join(ROOT, 'models')];
  engines.forEach(e => list.push(path.join(e.dir, 'models')));
  LMS_DIRS.forEach(d => list.push(d));
  const seen = new Set(), out = [];
  for (const d of list) { const k = d.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(d); } }
  return out;
}
async function walkGguf(dir, depth, out) {
  if (depth < 0 || out.length >= 2000) return;
  let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walkGguf(p, depth - 1, out);
    else if (e.isFile() && /\.gguf$/i.test(e.name) && !/mmproj/i.test(e.name)) {
      const sh = e.name.match(/-(\d{5})-of-(\d{5})\.gguf$/i); if (sh && sh[1] !== '00001') continue;   // only the first shard of split models
      try { out.push({ name: e.name.replace(/\.gguf$/i, ''), file: e.name, path: p, dir: dir, size: (await fs.promises.stat(p)).size }); } catch { }
    }
  }
}
async function scan(userDirs, engines) {
  const dirs = [], seen = new Set();
  const add = (p, auto) => { const k = p.toLowerCase(); if (!seen.has(k)) { seen.add(k); dirs.push({ path: p, auto }); } };
  autoModelDirs(engines).forEach(d => add(d, true));
  (userDirs || []).filter(Boolean).forEach(d => add(resolveP(d), false));
  const models = [], seenFiles = new Set(), report = [];
  for (const d of dirs) {
    const ok = isDir(d.path), found = [];
    if (ok) await walkGguf(d.path, 6, found);
    for (const m of found) { const k = m.path.toLowerCase(); if (!seenFiles.has(k)) { seenFiles.add(k); models.push(m); } }
    report.push({ path: d.path, rel: rel(d.path), auto: d.auto, exists: ok, count: found.length });
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  return { models, dirs: report };
}

/* ---------------- GGUF header ---------------- */
const ggufCache = new Map();
function readGguf(file) {   // header parse is cached per file (path + size + modified time); the vision file is looked up fresh
  const st = fs.statSync(file), key = file + '|' + st.size + '|' + st.mtimeMs;
  let core = ggufCache.get(key); if (!core) { core = ggufCore(file); if (ggufCache.size > 400) ggufCache.clear(); ggufCache.set(key, core); }
  const mm = findMmproj(path.dirname(file)); let mmSize = 0; try { if (mm) mmSize = fs.statSync(mm).size; } catch { }
  return { ...core, vision: !!mm, mmproj: mm ? path.basename(mm) : '', mmSize };
}
function ggufCore(file) {
  const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size;
  const buf = Buffer.alloc(Math.min(size, 4 << 20)); const got = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
  const info = {}; let p = 0;
  const need = n => { if (p + n > got) throw new Error('eof'); };
  const u32 = () => { need(4); const v = buf.readUInt32LE(p); p += 4; return v; };
  const u64 = () => { need(8); const v = Number(buf.readBigUInt64LE(p)); p += 8; return v; };
  const str = () => { const n = u64(); if (n > 1 << 20) throw new Error('bad string'); need(n); const s = buf.toString('utf8', p, p + n); p += n; return s; };
  const val = t => {
    switch (t) {
      case 0: need(1); return buf[p++]; case 1: need(1); return buf.readInt8(p++);
      case 2: need(2); p += 2; return buf.readUInt16LE(p - 2); case 3: need(2); p += 2; return buf.readInt16LE(p - 2);
      case 4: return u32(); case 5: need(4); p += 4; return buf.readInt32LE(p - 4);
      case 6: need(4); p += 4; return buf.readFloatLE(p - 4); case 7: need(1); return buf[p++] !== 0;
      case 8: return str();
      case 9: { const et = u32(), c = u64(); if (c > 200000) throw new Error('big array'); const keep = c <= 1024 && (et <= 5 || et === 10 || et === 11), arr = []; for (let i = 0; i < c; i++) { const v = val(et); if (keep) arr.push(v); } return keep ? arr : null; }
      case 10: return u64(); case 11: need(8); p += 8; return Number(buf.readBigInt64LE(p - 8));
      case 12: need(8); p += 8; return buf.readDoubleLE(p - 8);
      default: throw new Error('bad type');
    }
  };
  try {
    if (got < 24 || buf.toString('ascii', 0, 4) !== 'GGUF') throw new Error('not gguf');
    p = 4; u32(); u64(); const kv = u64();
    for (let i = 0; i < kv; i++) { const k = str(), t = u32(); if (k.startsWith('tokenizer.')) break; const v = val(t); if (k.startsWith('general.') || /\.(context_length|block_count|embedding_length|attention\.head_count|attention\.head_count_kv|attention\.key_length|attention\.value_length)$/.test(k)) info[k] = v; }
  } catch { }
  const ft = { 0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 32: 'BF16' };
  const base = path.basename(file);
  let quant = ft[info['general.file_type']] || ((base.match(/(IQ\d_[A-Z0-9]+|Q\d_[A-Z0-9_]+|BF16|F16|F32)/i) || [])[1] || '');
  const arch = info['general.architecture'] || '';
  const A = x => info[arch + '.' + x];
  return { arch, name: info['general.name'] || '', sizeLabel: info['general.size_label'] || '', quant: quant.toUpperCase(), ctxTrain: A('context_length') || 0, blocks: A('block_count') || 0, size, file: base,
    embd: A('embedding_length') || 0, heads: A('attention.head_count') || 0, headsKv: A('attention.head_count_kv') || 0, keyLen: A('attention.key_length') || 0, valLen: A('attention.value_length') || 0 };
}
function findMmproj(dir) { try { const f = fs.readdirSync(dir).filter(n => /mmproj.*\.gguf$/i.test(n)).sort(); return f.length ? path.join(dir, f[0]) : ''; } catch { return ''; } }

/* ---------------- llama-server process ---------------- */
function stopProc() {
  return new Promise(ok => {
    const pr = S.proc; if (!pr) return ok();
    S.proc = null; let done = false; const fin = () => { if (!done) { done = true; ok(); } };
    pr.once('exit', fin); try { pr.kill(); } catch { fin(); } setTimeout(() => { try { pr.kill('SIGKILL'); } catch { } fin(); }, 3000);
  });
}
const KV = ['f32', 'f16', 'bf16', 'q8_0', 'q4_0', 'q4_1', 'iq4_nl', 'q5_0', 'q5_1'];
async function load(b, engines, gpuName) {
  const eng = pickEngine(b.engine || 'auto', engines, gpuName, b.customExe, b.prefer);
  if (!eng) return { error: b.engine === 'custom' ? 'Custom engine not found: ' + b.customExe : 'No ' + (b.engine === 'gpu' ? 'GPU' : b.engine === 'cpu' ? 'CPU' : '') + ' llama-server found. Put it in the "runtimes" folder next to Studio (runtimes\\gpu or runtimes\\cpu).' };
  const model = resolveP(b.model);
  if (!/\.gguf$/i.test(model) || !isFile(model)) return { error: 'Model file not found: ' + model };
  const key = b.apiKey ? String(b.apiKey) : '';
  if (key && !/^[A-Za-z0-9_.\-]{4,128}$/.test(key)) return { error: 'API key may only contain letters, numbers, - _ . (4-128 chars)' };
  const pub = parseInt(b.port, 10) || 8081, gwErr = await gatewayEnsure({ port: pub, lan: !!b.lan, key });
  if (gwErr) return { error: gwErr };
  await stopProc();
  const port = await freePort(), ib = (v, d) => Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d;
  const a = ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-c', String(ib(b.ctx, 8192)), '-ngl', String(eng.kind === 'cpu' ? 0 : ib(b.ngl, 99)), '-t', String(ib(b.threads, 6)), '-np', String(Math.max(1, ib(b.parallel, 1))), '--jinja'];
  const alias = String(b.alias || '').replace(/[^A-Za-z0-9._\-]/g, '-'); if (alias) a.push('--alias', alias);
  const mm = findMmproj(path.dirname(model)); if (mm) a.push('--mmproj', mm);
  if (b.draft && isFile(resolveP(b.draft))) a.push('-md', resolveP(b.draft));
  if (['on', 'off'].includes(b.fa)) a.push('--flash-attn', b.fa);
  if (KV.includes(b.kvK) && b.kvK !== 'f16') a.push('-ctk', b.kvK);
  if (KV.includes(b.kvV) && b.kvV !== 'f16') a.push('-ctv', b.kvV);
  if (ib(b.batch, 0) > 0) a.push('-b', String(ib(b.batch, 0)));
  if (ib(b.ubatch, 0) > 0) a.push('-ub', String(ib(b.ubatch, 0)));
  if (b.noMmap) a.push('--no-mmap'); if (b.mlock) a.push('--mlock'); if (b.noKvOffload) a.push('--no-kv-offload');
  if (b.extra) for (const m of String(b.extra).matchAll(/"([^"]*)"|(\S+)/g)) a.push(m[1] !== undefined ? m[1] : m[2]);

  S.gen++; S.loadT0 = Date.now(); S.prog = null; S.exit = null; S.readySeen = false; S.sleeping = false; S.ejected = false; S.reason = ''; S.last = Date.now();
  const fd = fs.openSync(LOG, 'w');
  fs.writeSync(fd, `[studio] engine: ${eng.name} (${eng.path})\n[studio] ${path.basename(eng.path)} ${a.map(x => x === key && key ? '***' : (/\s/.test(x) ? '"' + x + '"' : x)).join(' ')}\n`);
  let child;
  try { child = cp.spawn(eng.path, a, { cwd: eng.dir, windowsHide: true, stdio: ['ignore', fd, fd] }); }
  catch (e) { fs.closeSync(fd); return { error: 'Could not start llama-server: ' + e.message }; }
  fs.closeSync(fd);
  child.on('error', e => { try { fs.appendFileSync(LOG, '[studio] failed to start: ' + e.message + '\n'); } catch { } if (S.proc === child) S.proc = null; S.exit = -1; });
  child.on('exit', c => { try { fs.appendFileSync(LOG, `[studio] llama-server exited (code ${c})\n`); } catch { } if (S.proc === child) { S.proc = null; S.exit = c; gatewayMaybeClose(); } });
  S.proc = child; S.model = path.basename(model); S.modelPath = model; S.lastPath = model; S.llamaPort = port; S.alias = alias; S.lan = !!b.lan; S.engine = eng.name; S.engineDir = eng.dir;
  return { ok: true, pid: child.pid, alias, engine: eng.name };
}
const health = port => new Promise(ok => { const r = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 2000 }, res => { res.resume(); ok(res.statusCode === 200); }); r.on('error', () => ok(false)); r.on('timeout', () => { r.destroy(); ok(false); }); });

/* Loading progress for the model that is starting: llama-server prints one dot per 1% of the weights it has read, so we count them. Falls back to a time estimate (marked est) when no dots appear. Never goes backwards. */
function loadProgress(ready) {
  if (!S.proc && S.exit === null) return null;
  const gen = S.gen; if (!S.prog || S.prog.gen !== gen) S.prog = { gen, pct: 0 };
  const set = (pct, stage, est) => { pct = Math.max(S.prog.pct, Math.min(100, Math.round(pct))); S.prog.pct = pct; return { pct, stage, est: !!est, secs: Math.round((Date.now() - (S.loadT0 || Date.now())) / 1000) }; };
  if (ready) return set(100, 'Ready');
  let txt = ''; try { const fd = fs.openSync(LOG, 'r'); const st = fs.fstatSync(fd), n = Math.min(st.size, 262144), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, 0); fs.closeSync(fd); txt = b.toString('utf8'); } catch { }
  const lines = txt.split('\n'); let at = lines.findIndex(l => /loading model tensors/i.test(l)), dots = 0;
  if (at >= 0) for (let i = at + 1; i < lines.length; i++) { const m = /^\.+/.exec(lines[i].trim()); if (m) dots += m[0].length; else if (dots && /\w/.test(lines[i])) break; }
  dots = Math.min(100, dots);
  const has = re => re.test(txt);
  if (has(/warming up|initializing slots|server is listening|main: model loaded/i)) return set(97, 'Almost ready');
  if (has(/llama_kv_cache|kv_size|llama_context: .*(compute|graph)/i)) return set(92, 'Preparing memory');
  if (dots >= 100 || has(/llama_context/i)) return set(88, 'Starting the model');
  if (dots > 0) return set(4 + dots * 0.82, 'Loading the model into memory');
  let gb = 0; try { gb = fs.statSync(S.modelPath).size / 1073741824; } catch { }
  const t = (Date.now() - (S.loadT0 || Date.now())) / 1000, T = Math.max(4, gb * 1.5);
  return set(Math.min(85, 85 * (1 - Math.exp(-t / T))), has(/load_tensors|llm_load/i) ? 'Loading the model into memory' : 'Starting', true);
}
function tailLog(n) { try { const t = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean); return t.slice(-n); } catch { return []; } }

/* ---------------- request handling ---------------- */
function proxy(req, res) {
  let target; try { target = new URL((req.headers['x-target'] || '').replace(/\/+$/, '') + req.url.slice('/proxy'.length)); } catch { return json(res, { error: { message: 'missing or bad X-Target' } }, 400); }
  if (!/^https?:$/.test(target.protocol)) return json(res, { error: { message: 'bad X-Target' } }, 400);
  readBody(req).then(body => {
    const headers = { 'Content-Type': 'application/json' }; if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    if (body.length) headers['Content-Length'] = body.length;
    const isGw = !!G.srv && /^(127\.0\.0\.1|localhost)$/.test(target.hostname) && +target.port === G.port;     // our own API port: use the private internal credential
    const local = /^(127\.|localhost$|\[?::1\]?$)/.test(target.hostname);
    let opts = { method: req.method, headers }, lib2 = target.protocol === 'https:' ? https : http, url = target;
    if (isGw) { delete headers.Authorization; headers['X-StudioGPT-Internal'] = INTERNAL; if (G.tls) { lib2 = https; opts = { ...opts, rejectUnauthorized: false }; url = new URL(target.toString().replace(/^http:/, 'https:')); } }
    if (!local) actMod.log('chat', target.host, req.method + ' ' + target.pathname, body.length);       // text that leaves this PC for a remote model
    const pr = lib2.request(url, opts, r2 => {
      res.writeHead(r2.statusCode, { 'Content-Type': r2.headers['content-type'] || 'application/json', 'Cache-Control': 'no-cache' }); r2.pipe(res);
    });
    pr.on('error', e => { if (!res.headersSent) json(res, { error: { message: 'Could not reach ' + target.origin + ': ' + e.message } }, 502); else res.end(); });
    res.on('close', () => pr.destroy());
    pr.end(body.length ? body : undefined);
  }).catch(e => json(res, { error: { message: e.message } }, 400));
}
/* ---------------- Hugging Face discovery + downloads ---------------- */
const HF = (process.env.STUDIO_HF_BASE || 'https://huggingface.co').replace(/\/+$/, '');
const DLS = path.join(ROOT, 'downloads.json');
const lib = u => String(u).startsWith('https:') ? https : http;
const httpMsg = c => c === 401 || c === 403 ? 'Access denied (HTTP ' + c + '). This model is gated: accept its license on huggingface.co and add an access token in Settings > Model downloads.' : c === 404 ? 'Not found (HTTP 404).' : c === 429 ? 'Too many requests (HTTP 429). Wait a moment and try again.' : 'Server answered HTTP ' + c + '.';
class HttpErr extends Error { constructor(code) { super(httpMsg(code)); this.http = code; } }
function hfReq(url, o = {}, hops = 0) {      // GET that follows redirects; the token is only ever sent to the Hugging Face host itself
  if (hops === 0) { try { const uu = new URL(url); actMod.log('download', uu.host, uu.host + uu.pathname, 0, 0); } catch { } }
  return new Promise((ok, bad) => {
    const h = { 'User-Agent': 'Studio GPT', ...(o.headers || {}) };
    if (o.token && new URL(url).origin === new URL(HF).origin) h.Authorization = 'Bearer ' + o.token;
    const r = lib(url).get(url, { headers: h, timeout: o.timeout || 20000 }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume(); if (hops > 6) return bad(new Error('too many redirects'));
        const nx = new URL(res.headers.location, url).href; if (!/^https?:/i.test(nx)) return bad(new Error('bad redirect'));
        return ok(hfReq(nx, o, hops + 1));
      }
      ok(res);
    });
    r.on('timeout', () => r.destroy(new Error('connection timed out'))); r.on('error', bad);
  });
}
async function hfJson(url, token) {
  const res = await hfReq(url, { token });
  if (res.statusCode !== 200) { res.resume(); throw new HttpErr(res.statusCode); }
  const a = []; let n = 0; for await (const c of res) { n += c.length; if (n > 16e6) { res.destroy(); throw new Error('response too large'); } a.push(c); }
  return JSON.parse(Buffer.concat(a).toString('utf8'));
}
const quantOf = s => { const m = String(s).match(/(?:^|[-_./])((?:UD-)?(?:IQ|Q)\d(?:_[A-Z0-9]+)*|BF16|F16|F32|MXFP4)(?=[-_./]|$)/i); return m ? m[1].toUpperCase() : ''; };
async function hfSearch(q, sort, token) {
  const sp = new URLSearchParams({ search: String(q || '').slice(0, 100), filter: 'gguf', sort: ['downloads', 'likes', 'lastModified', 'trendingScore'].includes(sort) ? sort : 'downloads', direction: '-1', limit: '30' });
  ['downloads', 'likes', 'lastModified', 'tags', 'pipeline_tag'].forEach(x => sp.append('expand[]', x));
  const a = await hfJson(HF + '/api/models?' + sp, token);
  return (Array.isArray(a) ? a : []).map(m => ({ id: m.id || m.modelId, downloads: m.downloads || 0, likes: m.likes || 0, updated: m.lastModified || '', tags: (m.tags || []).filter(t => !/^(gguf|region:|endpoints_compatible|license:|arxiv:|base_model:|autotrain)/.test(t)).slice(0, 6), task: m.pipeline_tag || '' })).filter(m => /^[\w.-]+\/[\w.-]+$/.test(m.id || ''));
}
async function hfFiles(repo, token) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new Error('bad repository name');
  const tree = await hfJson(`${HF}/api/models/${repo}/tree/main?recursive=true`, token);
  const groups = new Map(), mm = [];
  for (const e of tree) {
    if (e.type !== 'file' || !/\.gguf$/i.test(e.path)) continue;
    const f = { path: e.path, size: (e.lfs && e.lfs.size) || e.size || 0 }, base = e.path.split('/').pop();
    if (/mmproj/i.test(base)) { mm.push({ ...f, quant: quantOf(base) }); continue; }
    const sh = base.match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i), key = (e.path.includes('/') ? e.path.split('/').slice(0, -1).join('/') + '/' : '') + (sh ? sh[1] : base.replace(/\.gguf$/i, ''));
    const g = groups.get(key) || { name: key.split('/').pop(), quant: quantOf(key), files: [], size: 0, shards: sh ? +sh[3] : 1 }; g.files.push(f); g.size += f.size; groups.set(key, g);
  }
  const quants = [...groups.values()].map(g => { g.files.sort((a, b) => a.path.localeCompare(b.path)); return g; }).sort((a, b) => a.size - b.size);
  return { repo, quants, mmproj: mm.sort((a, b) => a.size - b.size) };
}
const { hardware, liveHw, cudaInfo, gpuNames, kvBytes, estimateFit, fitCtx, fitOne } = require('./lib/hardware.js')({ IS_WIN, S, detectGpu, discoverEngines, isFile, pickEngine, readGguf, resolveP });
async function freeBytes(dir) {
  let d = dir; while (d && !isDir(d)) { const up = path.dirname(d); if (up === d) break; d = up; }
  try { const s = await fs.promises.statfs(d); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

const jobs = []; let jobSeq = 0;
const pubJob = j => ({ id: j.id, repo: j.repo, file: j.file, dest: j.dest, dir: path.dirname(j.dest), size: j.size, done: j.done, state: j.state, speed: j.speed || 0, error: j.error || '', at: j.at });
function saveJobs() { try { fs.writeFileSync(DLS, JSON.stringify(jobs.slice(-60).map(pubJob)), 'utf8'); } catch { } }
function loadJobs() {
  try {
    for (const j of JSON.parse(fs.readFileSync(DLS, 'utf8'))) {
      if (!j || !j.dest || !j.repo) continue;
      if (j.state === 'downloading' || j.state === 'queued') j.state = 'paused';
      if (j.state === 'paused' || j.state === 'error') { try { j.done = fs.statSync(j.dest + '.part').size; } catch { j.done = 0; } }
      jobs.push({ ...j, remote: j.remote || j.file, speed: 0, id: ++jobSeq });
    }
  } catch { }
}
function pump() {
  if (jobs.some(j => j.state === 'downloading')) return;
  const n = jobs.find(j => j.state === 'queued'); if (n) runJob(n);
}
function finishJob(j) {
  const part = j.dest + '.part';
  const sz = fs.statSync(part).size; if (j.size && sz !== j.size) throw new Error(`Downloaded ${sz} bytes but expected ${j.size}. Press Resume to continue.`);
  const fd = fs.openSync(part, 'r'), b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd);
  if (b.toString('latin1') !== 'GGUF') { try { fs.unlinkSync(part); } catch { } j.done = 0; throw new Error('The file is not a GGUF model (it was removed). Try again.'); }
  try { fs.unlinkSync(j.dest); } catch { }
  fs.renameSync(part, j.dest); j.done = j.size = sz; j.state = 'done'; j.speed = 0; j.error = '';
}
async function runJob(j) {
  if (j.busy) { setTimeout(pump, 300); return; }          // previous attempt is still closing its file
  j.busy = true; j.state = 'downloading'; j.error = ''; j.speed = 0; j.tries = j.tries || 0; saveJobs();
  const part = j.dest + '.part'; let ws = null, retry = false;
  try {
    fs.mkdirSync(path.dirname(j.dest), { recursive: true });
    let have = isFile(part) ? fs.statSync(part).size : 0;
    if (j.size && have > j.size) { fs.truncateSync(part, 0); have = 0; }
    if (j.size && have === j.size) { finishJob(j); return; }
    const url = `${HF}/${j.repo}/resolve/main/${j.remote.split('/').map(encodeURIComponent).join('/')}`;
    const res = await hfReq(url, { token: j.token, headers: have ? { Range: 'bytes=' + have + '-' } : {}, timeout: 30000 });
    if (j.state !== 'downloading') { res.destroy(); return; }
    if (res.statusCode === 416) { res.resume(); try { fs.truncateSync(part, 0); } catch { } j.done = 0; throw new Error('The server could not resume; the partial file was reset. Press Resume to start over.'); }
    if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); throw new HttpErr(res.statusCode); }
    if (res.statusCode === 200) have = 0;                     // server ignored the Range header: start from the beginning
    const len = Number(res.headers['content-length'] || 0); if (len && !j.size) j.size = have + len;
    ws = fs.createWriteStream(part, { flags: have ? 'a' : 'w' }); j.res = res; j.done = have; j.tries = 0;
    let lt = Date.now(), lb = have;
    res.on('data', c => { j.done += c.length; const n = Date.now(); if (n - lt >= 700) { j.speed = (j.done - lb) * 1000 / (n - lt); lt = n; lb = j.done; } });
    res.pipe(ws);
    await new Promise((ok, bad) => { ws.on('finish', ok); ws.on('error', bad); res.on('error', bad); res.on('close', () => { if (!res.complete) bad(new Error('connection lost')); }); });
    finishJob(j);
  } catch (e) {
    if (j.state === 'downloading') {
      if (!e.http && j.tries < 3 && !/not a GGUF|Downloaded \d+ bytes/.test(e.message)) { j.tries++; retry = true; j.error = 'Connection problem, retrying...'; }
      else { j.state = 'error'; j.error = e.message || String(e); }
    }
  } finally {
    j.res = null; j.speed = j.state === 'done' ? 0 : j.speed;
    if (ws) await new Promise(r => ws.end(r));
    j.busy = false;
    if (j.state === 'canceled') { try { fs.unlinkSync(part); } catch { } const i = jobs.indexOf(j); if (i >= 0) jobs.splice(i, 1); }
    else if (j.state !== 'done' && !retry) { try { j.done = fs.statSync(part).size; } catch { j.done = 0; } }
    if (retry) setTimeout(() => { if (j.state === 'downloading') runJob(j); }, 1500 * j.tries);
    else { j.speed = 0; saveJobs(); pump(); }
  }
}
async function dlStart(b) {
  const repo = String(b.repo || ''); if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('bad repository name');
  const dir = resolveP(b.dir || path.join(ROOT, 'models')), files = Array.isArray(b.files) ? b.files.slice(0, 40) : [];
  if (!files.length) throw new Error('nothing to download');
  const plan = [];
  for (const f of files) {
    const rp = String(f.path || ''); const segs = rp.split('/');
    if (!/\.gguf$/i.test(rp) || segs.some(s => !s || s === '.' || s === '..' || /[\\:*?"<>|\u0000]/.test(s))) throw new Error('bad file name: ' + rp);
    const base = segs[segs.length - 1], dest = path.join(dir, ...repo.split('/'), base);
    if (!path.resolve(dest).startsWith(path.resolve(dir) + path.sep)) throw new Error('bad destination');
    plan.push({ repo, remote: rp, file: base, dest, size: Number(f.size) || 0 });
  }
  let need = 0; const todo = [], skipped = [];
  for (const p of plan) {
    if (jobs.some(j => j.dest === p.dest && ['queued', 'downloading', 'paused', 'error'].includes(j.state))) { skipped.push(p.file + ' (already in the list)'); continue; }
    if (p.size && isFile(p.dest) && fs.statSync(p.dest).size === p.size) { skipped.push(p.file + ' (already downloaded)'); continue; }
    let have = 0; try { have = fs.statSync(p.dest + '.part').size; } catch { }
    need += Math.max(0, p.size - have); todo.push(p);
  }
  const free = await freeBytes(dir);
  if (free != null && need > free - 200e6) throw new Error(`Not enough free disk space in ${dir}: need about ${(need / 1e9).toFixed(1)} GB, ${(free / 1e9).toFixed(1)} GB free.`);
  for (const p of todo) { for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].dest === p.dest) jobs.splice(i, 1); jobs.push({ ...p, id: ++jobSeq, state: 'queued', done: 0, speed: 0, error: '', token: b.token || '', at: Date.now() }); }
  saveJobs(); pump(); return { ok: true, skipped, started: todo.length };
}
function dlAct(act, id, token) {
  const j = jobs.find(x => x.id === id); if (!j) return;
  if (token) j.token = token;
  if (act === 'pause' && (j.state === 'downloading' || j.state === 'queued')) { const was = j.state; j.state = 'paused'; if (was === 'downloading' && j.res) j.res.destroy(); }
  else if (act === 'resume' && (j.state === 'paused' || j.state === 'error')) { j.state = 'queued'; j.tries = 0; j.error = ''; }
  else if (act === 'cancel') {
    if (j.state === 'downloading') { j.state = 'canceled'; if (j.res) j.res.destroy(); }
    else { try { fs.unlinkSync(j.dest + '.part'); } catch { } jobs.splice(jobs.indexOf(j), 1); }
  } else if (act === 'clear' && ['done', 'error'].includes(j.state)) jobs.splice(jobs.indexOf(j), 1);
  saveJobs(); pump();
}
loadJobs();

const { unzipTo, zipWrite } = require('./lib/zip.js');
const { engList, engAvailable, engInstall, engRemove, engBusy, pubEj, EJ, parseAsset, backendOf, cancel: engCancel } = require('./lib/engines.js')({ EXE, IS_WIN, ROOT, S, cudaInfo, detectGpu, discoverEngines, exists, findExes, freeBytes, gpuNames, hfReq, isDir, pickEngine, same, unzipTo });
/* ---------------- Phase 7 modules: documents, tools (built-in, scripts, MCP), speech ---------------- */
const docsMod = require('./lib/docs.js')({ ROOT, readCfg: () => readCfg(), IS_WIN, resolveP, isFile, pickEngine, discoverEngines, freePort: () => freePort() });
const toolsMod = require('./lib/tools.js')({ share: shareMod, ROOT, readCfg: () => readCfg(), IS_WIN, docs: docsMod, act: actMod });
const speechMod = require('./lib/speech.js')({ ROOT, readCfg: () => readCfg(), IS_WIN, hfReq, unzipTo, resolveP, isFile });
const backupMod = require('./lib/backup.js')({ ROOT, version: VERSION, unzipTo, zipWrite, onRestored: () => { try { pubChat.reloadAccounts(); } catch { } applyServerCfg(readCfg()); gw.invalidateModels(); gatewayFromConfig(); pubChat.apply().catch(() => { }); toolsMod.syncMcp(); docsMod.reload(); keysMod.reload(); } });
const P7 = /^\/api\/(tools|mcp|memory|docs|speech|backup)(\/|$)/;

/* ---------------- diagnostics: a report you can paste into a bug report, with secrets and private text removed ---------------- */
const SECRETY = /key|token|secret|password|authorization|headers|env|credential|cookie|prompt|preset/i;
function scrub(x) { let t = String(x); try { const home = os.homedir(), user = os.userInfo().username; if (home && home.length > 3) t = t.split(home).join('~'); if (user && user.length > 3) t = t.split(user).join('<user>'); } catch { } return t; }
function redact(v) { if (Array.isArray(v)) return v.map(redact); if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = SECRETY.test(k) ? (x ? '<hidden>' : x) : redact(x); return o; } return typeof v === 'string' ? scrub(v) : v; }
async function diagnostics() {
  const c = readCfg(), hw = await hardware().catch(() => ({})), eg = await engList({ engine: c.engineChoice, prefer: c.enginePrefer }).catch(() => ({ engines: [] })), live = await liveHw().catch(() => null);
  const L = []; const add = (h, t) => L.push(`## ${h}\n${t}\n`);
  const gb = b => b ? (b / 1073741824).toFixed(1) + ' GB' : '?';
  L.push(`# Studio GPT diagnostics\nGenerated ${new Date().toISOString()}\n`);
  add('App', `Studio GPT ${VERSION} (${SHELL ? 'desktop app' : 'command line / browser'})\nNode ${process.versions.node}${process.versions.electron ? ', Electron ' + process.versions.electron : ''}\n${process.platform} ${process.arch}, ${os.release()}\nData folder: ${scrub(ROOT)}`);
  add('Hardware', `CPU: ${(os.cpus()[0] || {}).model || '?'} (${os.cpus().length} threads)\nRAM: ${gb(os.totalmem())} total, ${gb(os.freemem())} free\nGPU: ${hw.gpu ? hw.gpu + ', ' + gb(hw.vram && hw.vram.total) + ' VRAM' : 'no NVIDIA GPU found'}${live && live.vram ? ', ' + gb(live.vram.used) + ' in use' : ''}`);
  add('Engines', (eg.engines || []).map(e => `- ${scrub(e.name)}: ${e.label}${e.tag ? ' ' + e.tag : ''}${e.inUse ? ' (in use)' : ''}${e.managed ? ' [installed by Studio GPT]' : ''}`).join('\n') || 'none found');
  add('Model server', `${S.proc ? 'running: ' + S.model + ' with ' + S.engine : 'no model loaded'}${S.exit !== null ? '\nlast exit code: ' + S.exit : ''}\nAPI port: ${G.port || '(closed)'}${G.tls ? ', HTTPS' : ''}${G.error ? '\nproblem: ' + G.error : ''}\nOn-demand loading: ${SET.onDemand}, idle unload: ${SET.idleMin} min, device keys: ${keysMod.count()}, shared key: ${!!G.key}`);
  const t = c.tools || {}; add('Tools', `built-in on: ${Object.entries(t.builtin || {}).filter(([, v]) => v && v.on !== false).map(([k]) => k).join(', ') || '(defaults)'}\nscripts: ${(t.scripts || []).length}\nMCP servers: ${toolsMod.mcpState().map(m => `${m.name || m.id}=${m.state}${m.error ? ' (' + scrub(m.error).slice(0, 120) + ')' : ''}`).join('; ') || 'none'}`);
  let chats = 0; try { chats = (JSON.parse(fs.readFileSync(CHATS, 'utf8')).chats || []).length; } catch { }
  add('Data', `chats: ${chats}${exists(CHATS) ? ' (' + Math.round(fs.statSync(CHATS).size / 1024) + ' KB)' : ''}\ndocuments in library: ${await docsMod.count()}${(c.docs || {}).embedModel ? ', embedding model: ' + path.basename(c.docs.embedModel) : ''}\nbackups: ${backupMod.list().length}`);
  const cfgCopy = redact({ ...c, systemPrompt: undefined, presets: undefined, hfToken: undefined, remote: c.remote ? { url: (() => { try { return new URL(c.remote.url).host; } catch { return ''; } })(), model: c.remote.model } : undefined, tools: t.scripts ? { ...t, scripts: t.scripts.map(x => ({ name: x.name, timeout: x.timeout })), mcp: (t.mcp || []).map(x => ({ name: x.name, type: x.type, on: x.on })) } : t });
  add('Settings (secrets and private text removed)', '```json\n' + JSON.stringify(cfgCopy, null, 1).slice(0, 6000) + '\n```');
  let log = ''; try { const st = fs.statSync(LOG), fd = fs.openSync(LOG, 'r'), n = Math.min(st.size, 9000), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, st.size - n); fs.closeSync(fd); log = b.toString('utf8').split('\n').slice(-70).join('\n'); } catch { }
  add('Recent model server log', '```\n' + scrub(log || '(empty)') + '\n```');
  add('Computers contacted (addresses only)', actMod.summary().map(h => `- ${h.host}: ${h.n}x`).join('\n') || 'none');
  return L.join('\n');
}

const readCfg = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; } };
const freePort = () => new Promise(ok => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const gw = require('./lib/gateway.js')({ CONFIG, INTERNAL, LOG, S, certMod, detectGpu, discoverEngines, health, keysMod, load, readBody, readCfg, freePort, resolveP, scan, sleep, stopProc, tailLog, tokEq, getPort: () => PORT });
const { G, SET, IDLE_UNIT, applyServerCfg, markReady, gatewayClose, gatewayEnsure, gatewayFromConfig, gatewayMaybeClose, tlsFor, idleTick } = gw;
/* Optional public chat page (off by default, port 8080): a separate locked-down server, see lib/publicchat.js */
const pubChat = require('./lib/publicchat.js')({ web: toolsMod.web, share: shareMod, act: actMod, ROOT, WEB, S, LOG, health, readCfg, tokEq, docs: docsMod, hasVision: () => !!(S.modelPath && findMmproj(path.dirname(S.modelPath))), getPort: () => PORT, getApiPort: () => G.port || parseInt((readCfg().load || {}).port, 10) || 8081 });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };

async function handle(req, res) {
  try {
    const okHosts = ['127.0.0.1:' + PORT, 'localhost:' + PORT];
    if (!okHosts.includes(req.headers.host)) return json(res, { error: 'bad host' }, 403);
    const o = req.headers.origin; if (o && !okHosts.map(h => 'http://' + h).includes(o)) return json(res, { error: 'bad origin' }, 403);
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    if (AUTH_ON) {
      const cname = 'studiogpt_' + PORT, qt = u.searchParams.get('token');
      if (p === '/' && qt) { if (!tokEq(qt, TOKEN)) return send(res, 401, 'text/plain; charset=utf-8', 'This link is not valid any more. Open Studio GPT from its app, or use the address printed in the terminal.'); res.writeHead(302, { 'Set-Cookie': `${cname}=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`, Location: '/', 'Cache-Control': 'no-store' }); return res.end(); }
      if (!(tokEq(cookieOf(req, cname), TOKEN) || tokEq(req.headers['x-studiogpt-token'] || '', TOKEN))) {
        if (p.startsWith('/api/') || p.startsWith('/proxy/')) return json(res, { error: 'unauthorized' }, 401);
        return send(res, 401, 'text/html; charset=utf-8', '<!doctype html><meta charset="utf-8"><title>Studio GPT</title><body style="font:15px system-ui;margin:12vh auto;max-width:520px;padding:0 20px"><h2>Studio GPT</h2><p>This page needs the private link that Studio GPT opens for you. Close this tab and open Studio GPT from its app, or use the address printed in the terminal window.</p>');
      }
    }
    if (p.startsWith('/proxy/')) return proxy(req, res);

    if (p === '/api/config') {
      if (req.method === 'POST') { const b = await readBody(req); const c = JSON.parse(b.toString('utf8')); fs.writeFileSync(CONFIG, b); applyServerCfg(c); gw.invalidateModels(); gatewayFromConfig(); pubChat.apply().catch(() => { }); toolsMod.syncMcp(); docsMod.onConfig(); return json(res, { ok: true }); }
      return send(res, 200, 'application/json; charset=utf-8', exists(CONFIG) ? fs.readFileSync(CONFIG) : '{}');
    }

    if (p === '/api/chats') {
      if (req.method === 'POST') { try { writeChats(await readBody(req)); } catch (e) { return json(res, { error: e.message }, e.message.startsWith('refusing') ? 409 : 400); } return json(res, { ok: true }); }
      return send(res, 200, 'application/json; charset=utf-8', exists(CHATS) ? fs.readFileSync(CHATS) : '{}');
    }
    if (p === '/api/chats/backups') return json(res, { backups: listBackups(), file: CHATS });
    if (p === '/api/chats/restore') {
      const b = await readJson(req); if (!BK_NAME.test(String(b.name || '')) || !exists(bkPath(b.name))) return json(res, { error: 'backup not found' }, 404);
      const buf = fs.readFileSync(bkPath(b.name)); JSON.parse(buf.toString('utf8'));
      fs.mkdirSync(BACKUPS, { recursive: true });
      if (exists(CHATS)) fs.copyFileSync(CHATS, path.join(BACKUPS, 'chats-' + new Date().toISOString().slice(0, 10) + '-pre-restore.json'));   // restoring is undoable
      fs.writeFileSync(CHATS + '.tmp', buf); fs.renameSync(CHATS + '.tmp', CHATS);
      return json(res, { ok: true });
    }
    if (p === '/api/env') {
      const eb = await readJson(req).catch(() => ({})), engines = discoverEngines(), gpu = await detectGpu();
      const auto = pickEngine('auto', engines, gpu, '', eb.prefer);
      return json(res, { root: ROOT, platform: process.platform, gpu, engines, autoKind: auto ? auto.kind : '', autoName: auto ? auto.name : '', autoPath: auto ? auto.rel || rel(auto.path) : '', home: HOME, lmStudio: LMS_DIRS.find(isDir) || '' });
    }
    if (p === '/api/hf/search') { const b = await readJson(req); try { return json(res, { results: await hfSearch(b.q, b.sort, b.token) }); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/hf/files') { const b = await readJson(req); try { return json(res, await hfFiles(b.repo, b.token)); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/hw') return json(res, await hardware());
    if (P7.test(p)) { const hh = { json, readJson, readBody }; for (const m of [toolsMod, docsMod, speechMod, backupMod]) { if ((await m.handle(p, req, res, hh)) !== false) return; } }
    if (p === '/api/hw/live') return json(res, await liveHw());
    if (p === '/api/fit') { const b = await readJson(req); return json(res, fitOne(b, await fitCtx())); }
    if (p === '/api/fit/batch') {
      const b = await readJson(req), c = await fitCtx(), out = {};
      for (const m of (Array.isArray(b.models) ? b.models : []).slice(0, 400)) { const r = fitOne({ ...(b.settings || {}), model: m }, c); out[m] = r.error ? { error: r.error } : { verdict: r.verdict, gpuNeed: r.gpu.need, ramNeed: r.ram.need, ngl: r.ngl, layers: r.layers, suggest: r.suggest }; }
      return json(res, { fits: out });
    }
    if (p === '/api/engines/list') { const b = await readJson(req); return json(res, await engList(b)); }
    if (p === '/api/engines/available') { const b = await readJson(req); try { return json(res, await engAvailable(b)); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/engines/install') { const b = await readJson(req); try { return json(res, await engInstall(b)); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/engines/job') return json(res, pubEj());
    if (p === '/api/engines/cancel') { engCancel(); return json(res, { ok: true }); }
    if (p === '/api/engines/remove') { const b = await readJson(req); try { engRemove(b.dir); return json(res, { ok: true }); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/dl/start') { const b = await readJson(req); try { return json(res, await dlStart(b)); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/dl/list') return json(res, { jobs: jobs.map(pubJob), hf: HF });
    if (p === '/api/dl/act') { const b = await readJson(req); dlAct(String(b.act), +b.id, b.token); return json(res, { ok: true }); }
    if (p === '/api/dl/free') { const b = await readJson(req); return json(res, { free: await freeBytes(resolveP(b.dir || path.join(ROOT, 'models'))) }); }
    if (p === '/api/scan') { const b = await readJson(req); gw.invalidateModels(); return json(res, await scan(b.dirs, discoverEngines())); }
    if (p === '/api/browse') {
      const b = await readJson(req); const quick = [{ name: 'Studio folder', path: ROOT }, { name: 'Home', path: HOME }, ...LMS_DIRS.filter(isDir).map(d => ({ name: 'LM Studio models', path: d }))];
      if (!b.path) {
        let roots = []; if (IS_WIN) for (let c = 65; c <= 90; c++) { const d = String.fromCharCode(c) + ':\\'; if (exists(d)) roots.push({ name: d, path: d }); } else roots = [{ name: '/', path: '/' }];
        return json(res, { path: '', parent: null, dirs: roots, quick, gguf: 0 });
      }
      const dir = resolveP(b.path); if (!isDir(dir)) return json(res, { error: 'Folder not found: ' + dir }, 404);
      let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return json(res, { error: 'Cannot open folder: ' + e.code }, 403); }
      const dirs = ents.filter(e => e.isDirectory() || (e.isSymbolicLink() && isDir(path.join(dir, e.name)))).map(e => ({ name: e.name, path: path.join(dir, e.name) })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      const par = path.dirname(dir);
      return json(res, { path: dir, parent: par === dir ? '' : par, dirs, quick, gguf: ents.filter(e => e.isFile() && /\.gguf$/i.test(e.name) && !/mmproj/i.test(e.name)).length });
    }
    if (p === '/api/status') {
      const running = !!S.proc, ready = running && await health(S.llamaPort);
      if (ready) markReady();
      const idleLeft = SET.idleMin > 0 && ready ? Math.max(0, Math.round((SET.idleMin * IDLE_UNIT - (Date.now() - S.last)) / 1000)) : null;
      return json(res, { running, ready, model: S.model, path: S.modelPath, port: G.port, gen: S.gen, alias: S.alias, lan: S.lan, engine: S.engine, exit: S.exit, log: running && !ready || S.exit !== null ? tailLog(8) : [], progress: running && !ready ? loadProgress(false) : null,
        sleeping: !running && S.sleeping, reason: S.reason, idleLeft, idleMin: SET.idleMin, onDemand: SET.onDemand, active: S.active + S.waiting, gateway: { on: !!G.srv, port: G.port, error: G.error, https: !!G.tls, fingerprint: G.tls ? G.tls.fingerprint : '' }, keys: keysMod.count() });
    }
    if (p === '/api/public/status') { await pubChat.apply().catch(() => { }); return json(res, pubChat.status()); }
    if (p === '/api/public/users') return json(res, { ...pubChat.status(), users: pubChat.users() });
    if (p === '/api/public/users/action') { const b = await readJson(req); return json(res, await pubChat.userAction(String(b.op || ''), b.id, { minutes: b.minutes, reason: b.reason })); }
    if (p === '/api/public/usage') return json(res, pubChat.usage());
    if (p === '/api/public/msg/stats') return json(res, pubChat.msgStats());
    if (p === '/api/public/msg/action') { const b = await readJson(req); return json(res, pubChat.msgAction(String(b.op || ''))); }
    if (p === '/api/public/sharecheck') { const b = await readJson(req); return json(res, shareMod.inspect(String(b.dir || ''))); }
    if (p === '/api/public/reports') return json(res, { reports: pubChat.reports() });
    if (p === '/api/public/reports/action') { const b = await readJson(req); return json(res, pubChat.reportAction(String(b.op || ''), b.id)); }
    if (p === '/api/public/unblock') { const b = await readJson(req); return json(res, pubChat.unblock(b.ip)); }
    if (p === '/api/public/secrets') { if (req.method === 'POST') { const b = await readJson(req); return json(res, pubChat.setSecrets(b)); } return json(res, pubChat.secretsStatus()); }
    if (p === '/api/public/mailtest') { const b = await readJson(req); return json(res, await pubChat.mailTest(String(b.to || ''))); }
    if (p === '/api/unload') { await unloadModel(); return json(res, { ok: true }); }
    if (p === '/api/keys/list') return json(res, { keys: keysMod.list(), legacy: !!G.key });
    if (p === '/api/keys/create') { const b = await readJson(req); return json(res, keysMod.create(b.name)); }
    if (p === '/api/keys/revoke') { const b = await readJson(req); keysMod.revoke(String(b.id || '')); return json(res, { keys: keysMod.list() }); }
    if (p === '/api/tls/info') { const sv = readCfg().server || {}; let t = null; if (sv.https) { try { t = tlsFor(); } catch (e) { return json(res, { error: e.message }); } } if (G.tls && sv.https) t = G.tls; return json(res, t ? { on: true, listening: !!G.tls, fingerprint: t.fingerprint, notAfter: t.notAfter, names: t.names, mode: sv.httpsMode || 'self' } : { on: false }); }
    if (p === '/api/tls/cert') { let t; try { t = tlsFor(); } catch (e) { return json(res, { error: e.message }, 400); } if (!t) return json(res, { error: 'HTTPS is off' }, 404); res.writeHead(200, { 'Content-Type': 'application/x-pem-file', 'Content-Disposition': 'attachment; filename="studio-gpt-api-certificate.pem"' }); return res.end(t.cert); }
    if (p === '/api/diagnostics') return json(res, { text: await diagnostics() });
    if (p === '/api/activity') return json(res, { items: actMod.list(200), hosts: actMod.summary() });
    if (p === '/api/activity/clear') { actMod.clear(); return json(res, { ok: true }); }
    if (p === '/api/shell/get') return json(res, SHELL ? SHELL.get() : { available: false, version: VERSION, platform: process.platform, update: { status: 'idle', supported: false, current: VERSION, reason: 'Studio GPT is running from the command line or a browser tab, which does not update itself. Download newer versions from where you got Studio GPT.' } });
    if (p === '/api/shell/set') { const b = await readJson(req); return json(res, SHELL ? SHELL.set(b) : { available: false }); }
    if (p === '/api/shell/update') { const b = await readJson(req); if (!SHELL) return json(res, { available: false }); const u = SHELL.update; return json(res, b.op === 'check' ? u.check() : b.op === 'download' ? u.download() : b.op === 'install' ? u.install() : u.state()); }
    if (p === '/api/shell/open') { const b = await readJson(req); return json(res, { ok: !!(SHELL && SHELL.open(b.what)) }); }
    if (p === '/api/load') { const b = await readJson(req); return json(res, await load(b, discoverEngines(), await detectGpu())); }
    if (p === '/api/netinfo') {
      const ips = []; for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.push({ ip: a.address, name });
      ips.sort((a, b) => a.ip.startsWith('169.254.') - b.ip.startsWith('169.254.'));
      return json(res, { ips, hostname: os.hostname() });
    }
    if (p === '/api/logs') {
      const b = await readJson(req); let text = '', off = Number(b.offset) || 0;
      try {
        const fd = fs.openSync(LOG, 'r'); const len = fs.fstatSync(fd).size;
        if (b.gen !== S.gen || off > len || off < 0) off = 0; if (len - off > 400000) off = len - 400000;
        const buf = Buffer.alloc(len - off); fs.readSync(fd, buf, 0, buf.length, off); fs.closeSync(fd);
        const last = buf.lastIndexOf(10); if (last >= 0) { text = buf.toString('utf8', 0, last + 1); off += last + 1; }
      } catch { off = 0; }
      return json(res, { text, offset: off, gen: S.gen });
    }
    if (p === '/api/gguf') {
      const b = await readJson(req); const f = resolveP(b.path);
      if (!/\.gguf$/i.test(f) || !isFile(f)) return json(res, { error: 'not found' }, 404);
      return json(res, readGguf(f));
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/share/')) {     // a file from the share folder, for the person using Studio (the private-link check above already ran)
      let nm = ''; try { nm = p.slice(7).split('/').map(decodeURIComponent).join('/'); } catch { }
      const f = shareMod.resolve(nm); if (!f) return json(res, { error: 'not found' }, 404);
      return shareMod.serve(req, res, f);
    }
    /* static */
    const rp = p === '/' ? '/index.html' : decodeURIComponent(p), full = path.normalize(path.join(WEB, rp));
    if ((full === WEB || full.startsWith(WEB + path.sep)) && isFile(full)) return send(res, 200, MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', fs.readFileSync(full));
    json(res, { error: 'not found' }, 404);
  } catch (e) { try { json(res, { error: e.message }, 500); } catch { } }
}

let SHELL = null;      // the desktop shell (tray, updates...) when running inside Electron
async function unloadModel() { await stopProc(); S.model = ''; S.modelPath = ''; S.lastPath = ''; S.ejected = true; S.sleeping = false; S.reason = ''; gatewayFromConfig(); }
const control = { status: () => ({ running: !!S.proc, model: S.model }), unload: unloadModel };
function start(opts = {}) {
  if (opts.port) PORT = opts.port;
  SHELL = opts.shell || null;
  try { fs.mkdirSync(path.join(ROOT, 'models'), { recursive: true }); } catch { }
  const srv = http.createServer(handle);
  const link = t => `http://127.0.0.1:${PORT}/` + (AUTH_ON ? '?token=' + encodeURIComponent(t) : '');
  const TFILE = path.join(ROOT, 'session-token'), persist = opts.persistToken !== false && AUTH_ON;      // command-line mode keeps the link so a second start can reopen it; the desktop app keeps it in memory only
  srv.authUrl = link(TOKEN);
  srv.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `\n  Port ${PORT} is already in use. Is Studio already running?\n` : e.message); if (e.code === 'EADDRINUSE' && opts.openBrowser !== false) { let t = ''; try { t = fs.readFileSync(TFILE, 'utf8').trim(); } catch { } openUrl(link(t)); } if (require.main === module) process.exit(1); });
  try { backupMod.auto(); } catch { } const bt = setInterval(() => { try { backupMod.auto(); } catch { } }, 6 * 3600e3); if (bt.unref) bt.unref();
  applyServerCfg(readCfg()); gatewayFromConfig(); gw.startIdleTimer(); pubChat.apply().catch(() => { });
  srv.listen(PORT, '127.0.0.1', () => {
    if (persist) { try { fs.writeFileSync(TFILE, TOKEN, { mode: 0o600 }); } catch { } }
    console.log(`\n  Studio is running. Open this private link in your browser:\n  ${link(TOKEN)}\n  Close this window (or press Ctrl+C) to stop Studio and any loaded model.\n`);
    if (opts.openBrowser !== false) openUrl(link(TOKEN));
  });
  const bye = () => { try { if (S.proc) S.proc.kill(); } catch { } try { jobs.forEach(j => j.res && j.res.destroy()); } catch { } };
  process.on('exit', bye); process.on('SIGINT', () => { bye(); process.exit(0); }); process.on('SIGTERM', () => { bye(); process.exit(0); });
  srv.stopAll = () => { bye(); gatewayClose(); pubChat.close(); toolsMod.stopAll(); docsMod.stopAll(); try { srv.close(); } catch { } };   // Electron calls this on quit
  return srv;
}
function openUrl(u) { try { if (IS_WIN) cp.exec(`start "" "${u}"`); else cp.exec(`${process.platform === 'darwin' ? 'open' : 'xdg-open'} "${u}"`); } catch { } }

module.exports = { start, ROOT, control, VERSION, _test: { estimateFit, kvBytes, unzipTo, parseAsset, backendOf } };
if (require.main === module) start({ openBrowser: !process.argv.includes('--no-browser') });
