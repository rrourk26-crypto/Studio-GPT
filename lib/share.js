'use strict';
/* The shared folder: files the assistant can list and, only when someone asks, hand out with a download link.
   By default it is the "share" folder next to Studio. The owner can point it at any folder, even a whole drive (Settings > Public chat page > Folder to share);
   subfolders at any depth are included.
   Read-only: nothing here writes, renames or deletes a file. Links are signed and expire, and are tied to the signed-in person when accounts are on.
   Always kept out of reach, whatever folder is chosen: Studio's own data and program folder (settings, accounts, keys), hidden files and folders (names starting with a dot),
   shortcuts and links, system folders (Windows, Program Files, $RECYCLE.BIN ...), and key / password-store files. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');

module.exports = function create(ctx) {
  const DEFAULT = path.resolve(ctx.ROOT, 'share'), KEY = crypto.randomBytes(32), TTL = 3600e3;
  const MAX_FILES = 30000, MAX_DEPTH = 12, BUDGET_MS = 1200, CACHE_MS = 60e3, WIN = process.platform === 'win32';
  try { fs.mkdirSync(DEFAULT, { recursive: true }); } catch { }
  const low = s => WIN ? String(s).toLowerCase() : String(s);
  const withSep = p => p.endsWith(path.sep) ? p : p + path.sep;
  const isUnder = (a, b) => low(a) === low(b) || low(withSep(a)).startsWith(low(withSep(b)));        // is a the same as b, or inside it?
  const PROTECTED = [...new Set([path.resolve(ctx.ROOT), path.resolve(__dirname, '..')])];          // Studio's data folder and program folder
  const isProtected = abs => !isUnder(abs, DEFAULT) && PROTECTED.some(p => isUnder(abs, p));
  const SKIP_DIR = /^(\$.*|system volume information|windows|windows\.old|program files|program files \(x86\)|programdata|appdata|recovery|msocache|node_modules)$/i;
  const SKIP_FILE = /^(pagefile\.sys|hiberfil\.sys|swapfile\.sys|ntuser\.dat.*|thumbs\.db|desktop\.ini|id_rsa.*|id_ed25519.*|.*\.(pem|key|kdbx|ppk|pfx|p12|lnk))$/i;
  const okName = n => typeof n === 'string' && n.length > 0 && n.length < 500 && !n.includes('\0') && !n.includes('\\') && !n.startsWith('/') && n.split('/').every(p => p && p !== '.' && p !== '..' && !p.startsWith('.'));
  const okParts = n => n.split('/').slice(0, -1).every(p => !SKIP_DIR.test(p)) && !SKIP_FILE.test(n.split('/').pop());

  /* ---- which folder is shared ---- */
  function checkDir(want) {
    want = String(want || '').trim(); if (!want) return { ok: true, dir: DEFAULT, custom: false, warnings: [] };
    if (want.length > 500 || want.includes('\0')) return { ok: false, error: 'That folder path is not valid.' };
    if (!path.isAbsolute(want)) return { ok: false, error: 'Type the full path of the folder, for example ' + (WIN ? 'D:\\Games' : '/home/me/games') + '.' };
    let real; try { const st = fs.statSync(want); if (!st.isDirectory()) return { ok: false, error: 'That path is a file, not a folder.' }; real = fs.realpathSync(want); }
    catch { return { ok: false, error: 'That folder was not found, or Studio cannot open it.' }; }
    if (!isUnder(real, DEFAULT) && PROTECTED.some(p => isUnder(real, p))) return { ok: false, error: 'That folder is inside Studio\'s own data or program folder, which can never be shared. Choose another folder.' };
    const warnings = [];
    if (PROTECTED.some(p => isUnder(p, real))) warnings.push('This folder contains Studio itself. Studio\'s own folders are skipped automatically, everything else under it can be downloaded.');
    if (path.parse(real).root === real) warnings.push('You are sharing a whole drive. Everyone who can use the chat can ask for any file on it (except system folders). A specific folder is safer.');
    return { ok: true, dir: real, custom: true, warnings };
  }
  let dcache = { t: 0, v: null };
  function dirInfo() {
    if (dcache.v && Date.now() - dcache.t < 3000) return dcache.v;
    let want = ''; try { want = String(((ctx.readCfg && ctx.readCfg().publicChat) || {}).shareDir || ''); } catch { }
    const c = checkDir(want), v = c.ok ? { dir: c.dir, custom: c.custom, error: '' } : { dir: DEFAULT, custom: false, error: c.error };
    dcache = { t: Date.now(), v }; return v;
  }

  /* ---- the file index: a breadth-first walk with limits, cached for a minute ---- */
  class Entry { constructor(name, base) { this.name = name; this._b = base; } get size() { if (this._s === undefined) { try { this._s = fs.statSync(path.join(this._b, ...this.name.split('/'))).size; } catch { this._s = 0; } } return this._s; } }
  let idx = { dir: '', at: 0, files: [], folders: [], dirs: new Map(), truncated: false };
  function build(dir, budget) {
    const t0 = Date.now(), files = [], top = new Map(), dirs = new Map(), queue = [{ abs: dir, rel: '', depth: 1 }]; let truncated = false;
    for (let qi = 0; qi < queue.length; qi++) {
      if (Date.now() - t0 > budget || files.length >= MAX_FILES) { truncated = true; break; }
      const { abs, rel, depth } = queue[qi]; let ents; try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
      ents.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of ents) {
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
        const a = path.join(abs, e.name), r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (depth < MAX_DEPTH && !SKIP_DIR.test(e.name) && !isProtected(a)) queue.push({ abs: a, rel: r, depth: depth + 1 }); }
        else if (e.isFile() && !SKIP_FILE.test(e.name)) { if (files.length >= MAX_FILES) { truncated = true; break; } files.push(new Entry(r, dir)); { const parts = r.split('/'); for (let k = 1; k < parts.length && k <= 6; k++) { const dp = parts.slice(0, k).join('/'); dirs.set(dp, (dirs.get(dp) || 0) + 1); } } const t = r.includes('/') ? r.slice(0, r.indexOf('/')) : ''; if (t) top.set(t, (top.get(t) || 0) + 1); }
      }
    }
    files.sort((a, b) => a.name.localeCompare(b.name));
    return { dir, at: Date.now(), files, truncated, dirs, folders: [...top.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) };
  }
  function index(force) { const d = dirInfo().dir; if (force || idx.dir !== d || Date.now() - idx.at > CACHE_MS) idx = build(d, BUDGET_MS); return idx; }
  const list = () => index().files;
  const overview = () => { const i = index(); return { total: i.files.length, truncated: i.truncated, folders: i.folders, rootFiles: i.files.filter(f => !f.name.includes('/')) }; };

  /* ---- finding files from what a person typed ---- */
  const STOP = new Set('a an and any are as at be can could do does file files folder folders for from get give got have has i if in is it its link links list me my of on or please send share shared sharing show tell that the their there these this to us want need what which whats where who with would you your yours download downloads downloading access available hi hello hey ok okay thanks thank find look looking see open one some all every'.split(' '));
  const words = q => (String(q || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 1 && !STOP.has(w)).slice(0, 8);
  const variants = w => [...new Set([w, w.replace(/(ies)$/, 'y'), w.replace(/(es|s)$/, ''), w.replace(/s$/, '')])].filter(v => v.length > 1);
  function search(q, limit = 30) {
    const tokens = words(q); if (!tokens.length) return { tokens, hits: [] };
    const hits = [];
    for (const f of list()) {
      const n = f.name.toLowerCase(), b = path.basename(n); let score = 0, all = true;
      for (const t of tokens) { const vs = variants(t); if (vs.some(v => b.includes(v))) score += 3; else if (vs.some(v => n.includes(v))) score += 1; else { all = false; break; } }
      if (all) hits.push({ f, score });
    }
    hits.sort((a, b) => b.score - a.score || a.f.name.length - b.f.name.length || a.f.name.localeCompare(b.f.name));
    return { tokens, hits: hits.slice(0, limit).map(h => h.f), total: hits.length };
  }
  /* which shared files does a piece of text name exactly (by path, or by file name on its own)? Used to decide which download buttons to show. */
  function mentioned(text, max = 6) {
    const A = String(text || '').toLowerCase(); if (!A) return [];
    const has = n => { for (let i = A.indexOf(n); i >= 0; i = A.indexOf(n, i + 1)) { const p = A[i - 1], q = A[i + n.length]; if ((!p || !/[\p{L}\p{N}]/u.test(p)) && (!q || !/[\p{L}\p{N}]/u.test(q))) return true; } return false; };
    const full = [], byBase = new Map();
    for (const f of list()) { const n = f.name.toLowerCase(); if (n.includes('/') && has(n)) { full.push(f); continue; } const b = path.basename(n); if (b.length >= 4 && has(b)) { const l = byBase.get(b) || []; l.push(f); byBase.set(b, l); } }
    const out = [...full]; for (const l of byBase.values()) if (l.length === 1 && !out.includes(l[0])) out.push(l[0]);      // a bare name that exists in several folders is ambiguous: no button
    return out.slice(0, max);
  }

  /* ---- turning a name into a real file, safely ---- */
  function resolve(name) {
    if (!okName(name) || !okParts(name)) return null;
    const base = dirInfo().dir, abs = path.join(base, ...name.split('/'));
    try {
      const ls = fs.lstatSync(abs); if (!ls.isFile() || ls.isSymbolicLink()) return null;
      const real = fs.realpathSync(abs), rb = fs.realpathSync(base);
      if (!isUnder(real, rb) || isProtected(real)) return null;
      return { abs: real, size: ls.size, name };
    } catch { return null; }
  }
  /* what the assistant asked for -> the one matching file, or a list of candidates */
  function find(q) {
    const all = list(), s = String(q || '').trim().toLowerCase(); if (!s) return { none: true, all };
    const exact = all.filter(f => f.name.toLowerCase() === s || path.basename(f.name).toLowerCase() === s); if (exact.length === 1) return { file: exact[0] };
    const part = all.filter(f => f.name.toLowerCase().includes(s)); if (part.length === 1) return { file: part[0] };
    return part.length ? { many: part } : { none: true, all };
  }
  const mac = (exp, name, uid) => crypto.createHmac('sha256', KEY).update(exp + '\n' + name + '\n' + (uid || '')).digest('base64url').slice(0, 32);
  /* /dl/<expiry>.<signature>/<file name>; uid is the signed-in person (or '' when the page has no accounts) */
  function link(name, uid) { if (!resolve(name)) return null; const exp = Math.floor((Date.now() + TTL) / 1000).toString(36); return '/dl/' + exp + '.' + mac(exp, name, uid) + '/' + name.split('/').map(encodeURIComponent).join('/'); }
  function check(urlPath, uid) {
    const m = /^\/dl\/([a-z0-9]+)\.([A-Za-z0-9_-]{32})\/(.+)$/.exec(urlPath); if (!m) return null;
    let name; try { name = m[3].split('/').map(decodeURIComponent).join('/'); } catch { return null; }
    if (parseInt(m[1], 36) * 1000 < Date.now()) return { expired: true };
    const want = Buffer.from(mac(m[1], name, uid)), got = Buffer.from(m[2]); if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    return resolve(name);
  }
  const human = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
  const disp = n => path.basename(n).replace(/[\r\n"\\]/g, '_');

  /* ---- folders: matching what a person says, seasons, and signed ZIP downloads ---- */
  const YEAR = /^(19|20)\d\d$/;
  const GENERIC = /^(season|seasons|series|specials?|extras?|bonus|disc|disk|cd|dvd|volume|vol|part|episodes?|featurettes?|\d+)$/;
  const nameWords = n => words(path.basename(n)).filter(w => !YEAR.test(w));
  const generic = n => { const w = nameWords(n); return !w.length || w.every(x => GENERIC.test(x)); };     // "Season 10", "Extras": never a show on their own
  /* texts: the person's recent messages, newest first. A folder matches when all its (distinctive) words are in one message, or the message is only some of the folder's words (at least 4 letters). */
  function matchFolders(texts, max = 3) {
    const dirs = index().dirs; if (!dirs.size) return [];
    for (const t of texts) {
      const tw = words(t); if (!tw.length) continue; const tv = new Set(tw.flatMap(variants)), out = [];
      for (const [dp, count] of dirs) {
        const fw = nameWords(dp); if (!fw.length || generic(dp)) continue;
        const full = fw.every(w => variants(w).some(v => tv.has(v))), part = !full && tw.every(w => w.length >= 4 && fw.some(f => variants(f).includes(w) || variants(w).includes(f)));
        if (full || part) out.push({ path: dp, count, score: (full ? 10 : 1) * fw.length + (dp.includes('/') ? 0 : 0.5) });
      }
      if (out.length) return out.sort((a, b) => b.score - a.score || b.count - a.count || a.path.localeCompare(b.path)).slice(0, max).map(({ path: x, count }) => ({ path: x, count }));
    }
    return [];
  }
  const filterRe = f => new RegExp('(?:' + String(f).split('|').filter(Boolean).map(x => x.replace(/[^a-z0-9 ._-]/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'i');
  /* the files in a folder (all levels), optionally only those whose file name contains one of the "a|b" words */
  function folderFiles(folder, filter) {
    const pre = folder + '/', re = filter ? filterRe(filter) : null;
    return list().filter(f => f.name.startsWith(pre) && (!re || re.test(path.basename(f.name))));
  }
  const inSeasonDir = (name, n) => name.split('/').slice(0, -1).some(seg => { const m = /^(?:season|series|s)[ ._-]*0*(\d{1,2})$/i.exec(seg.trim()); return m && +m[1] === n; });
  /* the files of season n inside a folder: by file name (S10E5) or by a sub-folder called "Season 10"; and the cheapest way to zip them */
  function seasonSel(folder, n) {
    const all = folderFiles(folder), files = all.filter(f => seasonOf(f.name) === n || inSeasonDir(f.name.slice(folder.length + 1), n)); if (!files.length) return { files: [] };
    const dirs = new Set(files.map(f => f.name.split('/').slice(0, -1).join('/')));
    if (dirs.size === 1) { const d = [...dirs][0]; if (d !== folder && index().dirs.get(d) === files.length) return { files, folder: d, filter: '' }; }      // one tidy sub-folder: zip it as it is
    return { files, folder, filter: seasonFilter(n) };
  }
  const seasonOf = name => { const m = /\bs(\d{1,2})e\d{1,3}\b/i.exec(path.basename(name)); return m ? +m[1] : null; };
  function seasonsSummary(files) {
    const c = new Map(); let n = 0; for (const f of files) { const s = seasonOf(f.name); if (s != null) { c.set(s, (c.get(s) || 0) + 1); n++; } }
    for (const f of files) { const m = /(?:^|\/)(?:season|series)[ ._-]*0*(\d{1,2})\//i.exec(f.name); if (m && !c.has(+m[1])) c.set(+m[1], files.filter(x => inSeasonDir(x.name, +m[1])).length); }
    if (!c.size) return ''; return 'Seasons here: ' + [...c.entries()].sort((a, b) => a[0] - b[0]).map(([s, k]) => `${s} (${k} episode${k === 1 ? '' : 's'})`).join(', ') + '.';
  }
  const seasonFilter = n => `s${n}e|s${String(n).padStart(2, '0')}e`;
  const sumBytes = files => files.reduce((a, f) => a + f.size, 0);
  const zipOk = (folder, filter) => index().dirs.has(folder) && (!filter || /^[a-z0-9 ._|-]{1,40}$/.test(filter));
  /* /dlz/<expiry>.<signature>/<folder>[?f=<filter>] */
  function zipLink(folder, filter, uid) {
    filter = String(filter || '').toLowerCase(); if (!okName(folder) || !zipOk(folder, filter) || SKIP_DIR.test(path.basename(folder))) return null;
    const exp = Math.floor((Date.now() + TTL) / 1000).toString(36);
    return '/dlz/' + exp + '.' + mac(exp, 'Z\n' + folder + '\n' + filter, uid) + '/' + folder.split('/').map(encodeURIComponent).join('/') + (filter ? '?f=' + encodeURIComponent(filter) : '');
  }
  function checkZip(urlPath, filter, uid) {
    const m = /^\/dlz\/([a-z0-9]+)\.([A-Za-z0-9_-]{32})\/(.+)$/.exec(urlPath); if (!m) return null;
    let folder; try { folder = m[3].split('/').map(decodeURIComponent).join('/'); } catch { return null; }
    filter = String(filter || '').toLowerCase();
    if (parseInt(m[1], 36) * 1000 < Date.now()) return { expired: true };
    const want = Buffer.from(mac(m[1], 'Z\n' + folder + '\n' + filter, uid)), got = Buffer.from(m[2]); if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    if (!okName(folder) || !zipOk(folder, filter)) return null;
    const files = folderFiles(folder, filter); return files.length ? { folder, filter, files, count: files.length, bytes: sumBytes(files) } : null;
  }
  /* A ZIP written while it is sent (nothing is stored): files are "stored" without compression, with ZIP64 records so any size works. Each file is checked again with resolve() as it is added. */
  const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = zlib.crc32 ? (b, p) => zlib.crc32(b, p) : (b, p = 0) => { let x = (~p) >>> 0; for (let i = 0; i < b.length; i++) x = crcTable[(x ^ b[i]) & 255] ^ (x >>> 8); return (~x) >>> 0; };
  const dos = t => { const d = new Date(Math.min(Math.max(t, Date.UTC(1980, 0, 2)), Date.UTC(2107, 0, 1))); return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; };
  const u64 = (b, n, o) => b.writeBigUInt64LE(BigInt(n), o);
  let zipBusy = 0; const ZIP_MAX_PARALLEL = 2;
  const zipSlots = () => ZIP_MAX_PARALLEL - zipBusy;
  async function serveZip(req, res, job, extra) {
    const bn = path.basename(job.folder), sm = /^s(\d+)e/.exec(job.filter || '');
    const base = ((generic(bn) && job.folder.includes('/') ? path.basename(path.dirname(job.folder)) + ' ' + bn : bn) + (job.filter ? (sm ? ' season ' + sm[1] : ' (part)') : '')).replace(/[\r\n"\\]/g, '_');
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${(base + '.zip').replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(base + '.zip')}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "sandbox; default-src 'none'", ...(extra || {}) });
    if (req.method === 'HEAD') return res.end();
    zipBusy++; let off = 0, cur = null; res.on('close', () => { if (cur) cur.destroy(); }); const cd = [], gone = () => res.destroyed || res.writableEnded;
    const out = async b => { off += b.length; if (!res.write(b) && !gone()) await new Promise(r => { const f = () => { res.off('drain', f); res.off('close', f); r(); }; res.on('drain', f); res.on('close', f); }); if (res.destroyed) throw new Error('closed'); };
    try {
      for (const f of job.files) {
        const r = resolve(f.name); if (!r) continue;
        const nm = Buffer.from(path.basename(job.folder) + '/' + f.name.slice(job.folder.length + 1), 'utf8'), { time, date } = dos(fs.statSync(r.abs).mtimeMs), at = off;
        const lh = Buffer.alloc(30 + nm.length + 20); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(45, 4); lh.writeUInt16LE(0x0808, 6); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12); lh.writeUInt32LE(0xFFFFFFFF, 18); lh.writeUInt32LE(0xFFFFFFFF, 22); lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(20, 28); nm.copy(lh, 30); lh.writeUInt16LE(1, 30 + nm.length); lh.writeUInt16LE(16, 32 + nm.length);
        await out(lh); let crc = 0, size = 0;
        const rs = cur = fs.createReadStream(r.abs, { highWaterMark: 1 << 20 });
        for await (const ch of rs) { crc = crc32(ch, crc); size += ch.length; await out(ch); }
        const dd = Buffer.alloc(24); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); u64(dd, size, 8); u64(dd, size, 16); await out(dd);
        cd.push({ nm, time, date, crc, size, at });
      }
      const cdStart = off;
      for (const e of cd) {
        const h = Buffer.alloc(46 + e.nm.length + 28); h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(0x032D, 4); h.writeUInt16LE(45, 6); h.writeUInt16LE(0x0808, 8); h.writeUInt16LE(e.time, 12); h.writeUInt16LE(e.date, 14); h.writeUInt32LE(e.crc, 16); h.writeUInt32LE(0xFFFFFFFF, 20); h.writeUInt32LE(0xFFFFFFFF, 24); h.writeUInt16LE(e.nm.length, 28); h.writeUInt16LE(28, 30); h.writeUInt32LE((0o100644 << 16) >>> 0, 38); h.writeUInt32LE(0xFFFFFFFF, 42);
        e.nm.copy(h, 46); const x = 46 + e.nm.length; h.writeUInt16LE(1, x); h.writeUInt16LE(24, x + 2); u64(h, e.size, x + 4); u64(h, e.size, x + 12); u64(h, e.at, x + 20); await out(h);
      }
      const cdSize = off - cdStart, z64 = off, t = Buffer.alloc(56 + 20 + 22);
      t.writeUInt32LE(0x06064b50, 0); u64(t, 44, 4); t.writeUInt16LE(45, 12); t.writeUInt16LE(45, 14); u64(t, cd.length, 24); u64(t, cd.length, 32); u64(t, cdSize, 40); u64(t, cdStart, 48);
      t.writeUInt32LE(0x07064b50, 56); u64(t, z64, 64); t.writeUInt32LE(1, 72);
      t.writeUInt32LE(0x06054b50, 76); t.writeUInt16LE(0xFFFF, 84); t.writeUInt16LE(0xFFFF, 86); t.writeUInt32LE(0xFFFFFFFF, 88); t.writeUInt32LE(0xFFFFFFFF, 92);
      await out(t); res.end(); return cd.length;
    } catch { try { res.destroy(); } catch { } return -1; }
    finally { zipBusy--; }
  }
  /* for Settings: what would be shared if this folder were chosen? */
  function inspect(want) {
    const c = checkDir(want); if (!c.ok) return { ok: false, error: c.error };
    const i = build(c.dir, 2500);
    return { ok: true, dir: c.dir, custom: c.custom, files: i.files.length, folders: i.folders.length, truncated: i.truncated, sample: i.files.slice(0, 8).map(f => f.name), warnings: c.warnings };
  }
  /* send the file (supports Range so big files resume) */
  function serve(req, res, f, extra) {
    const size = f.size; let start = 0, end = size - 1, code = 200; const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (rg && (rg[1] || rg[2])) { if (rg[1]) { start = +rg[1]; if (rg[2]) end = Math.min(end, +rg[2]); } else { start = Math.max(0, size - +rg[2]); } if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); } code = 206; }
    const h = { 'Content-Type': 'application/octet-stream', 'Content-Length': end - start + 1, 'Content-Disposition': `attachment; filename="${disp(f.name).replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(disp(f.name))}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes', 'Content-Security-Policy': "sandbox; default-src 'none'", ...(extra || {}) };
    if (code === 206) h['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(code, h); if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(f.abs, { start, end }); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); rs.pipe(res);
  }
  return { get DIR() { return dirInfo().dir; }, dirInfo, list, overview, search, mentioned, matchFolders, folderFiles, seasonOf, seasonsSummary, seasonFilter, sumBytes, seasonSel, zipLink, checkZip, serveZip, zipSlots, resolve, find, link, check, human, serve, inspect, checkDir, refresh: () => { dcache = { t: 0, v: null }; return index(true); } };
};
