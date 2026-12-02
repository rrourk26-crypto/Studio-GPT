'use strict';
/* Backup and restore of everything that is yours: settings, chats, notes, document library (and optionally API keys).
   Models, engines and logs are not included (they are large and can be downloaded again). */
const fs = require('fs'), path = require('path');

module.exports = function create(ctx) {
  const { ROOT, version, unzipTo, zipWrite } = ctx, DIR = path.join(ROOT, 'backups', 'full');
  const FILES = ['config.json', 'chats.json', 'memory.json', 'shell.json'], OK = /^[\w.\-]{1,120}\.zip$/;
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const walk = (d, base, out) => { let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return out; } for (const e of ents) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f, base + e.name + '/', out); else if (e.isFile()) out.push({ name: base + e.name, file: f, mtime: fs.statSync(f).mtimeMs }); } return out; };

  function create(o = {}) {
    fs.mkdirSync(DIR, { recursive: true }); const entries = [], has = [];
    for (const n of FILES) { const f = path.join(ROOT, n); if (fs.existsSync(f)) { entries.push({ name: n, file: f }); has.push(n); } }
    if (o.library !== false && fs.existsSync(path.join(ROOT, 'library'))) { const l = walk(path.join(ROOT, 'library'), 'library/', []); entries.push(...l); has.push('library (' + l.filter(x => /\.json$/.test(x.name) && !/index/.test(x.name)).length + ' documents)'); }
    if (o.keys) for (const n of ['apikeys.json', 'accounts.json', 'public-secrets.json', 'public-data.json']) if (fs.existsSync(path.join(ROOT, n))) { entries.push({ name: n, file: path.join(ROOT, n) }); has.push(n); }       // sign-in details: only when asked for
    entries.unshift({ name: 'manifest.json', data: JSON.stringify({ aperture: true, studiogpt: true, version, created: new Date().toISOString(), includes: has }, null, 1) });
    const name = (o.prefix || 'studio-gpt-backup') + '-' + stamp() + '.zip', dest = path.join(DIR, name);
    zipWrite(dest + '.tmp', entries); fs.renameSync(dest + '.tmp', dest);
    return { name, size: fs.statSync(dest).size, includes: has };
  }
  const list = () => { try { return fs.readdirSync(DIR).filter(n => OK.test(n)).map(n => { const st = fs.statSync(path.join(DIR, n)); return { name: n, size: st.size, at: st.mtimeMs, auto: n.startsWith('auto-'), safety: n.startsWith('before-restore') }; }).sort((a, b) => b.at - a.at); } catch { return []; } };
  const fileOf = name => OK.test(String(name)) && fs.existsSync(path.join(DIR, name)) ? path.join(DIR, name) : '';
  const remove = name => { const f = fileOf(name); if (f) fs.unlinkSync(f); return !!f; };

  async function restore(buf) {
    fs.mkdirSync(DIR, { recursive: true }); const tmpZip = path.join(DIR, '.restore-' + Date.now() + '.zip'), stage = path.join(DIR, '.stage-' + Date.now());
    try {
      fs.writeFileSync(tmpZip, buf); fs.mkdirSync(stage);
      await unzipTo(tmpZip, stage, () => { }, () => false);
      let man = null; try { man = JSON.parse(fs.readFileSync(path.join(stage, 'manifest.json'), 'utf8')); } catch { }
      if (!(man && (man.aperture || man.studiogpt)) && !FILES.slice(0, 2).some(n => fs.existsSync(path.join(stage, n)))) throw new Error('This file is not a Studio GPT backup.');
      for (const n of ['config.json', 'chats.json', 'memory.json']) { const f = path.join(stage, n); if (fs.existsSync(f)) { try { JSON.parse(fs.readFileSync(f, 'utf8')); } catch { throw new Error(n + ' in the backup is damaged.'); } } }
      const safety = create({ prefix: 'before-restore', library: true, keys: true });     // so a mistaken restore can be undone
      const restored = [];
      for (const n of [...FILES, 'apikeys.json', 'accounts.json', 'public-secrets.json', 'public-data.json']) { const f = path.join(stage, n); if (fs.existsSync(f)) { fs.copyFileSync(f, path.join(ROOT, n)); restored.push(n); } }
      const lib = path.join(stage, 'library');
      if (fs.existsSync(lib)) { fs.rmSync(path.join(ROOT, 'library'), { recursive: true, force: true }); fs.renameSync(lib, path.join(ROOT, 'library')); restored.push('library'); }
      if (ctx.onRestored) ctx.onRestored();
      return { ok: true, restored, safety: safety.name, version: man && man.version, created: man && man.created };
    } finally { try { fs.rmSync(tmpZip, { force: true }); fs.rmSync(stage, { recursive: true, force: true }); } catch { } }
  }
  function auto() {        // one small backup a day (settings, chats, notes), keeping the last seven
    const autos = list().filter(b => b.auto); if (autos[0] && Date.now() - autos[0].at < 20 * 3600e3) return null;
    const r = create({ prefix: 'auto', library: false }); for (const b of list().filter(x => x.auto).slice(7)) remove(b.name); return r;
  }
  async function handle(p, req, res, h) {
    const { json, readJson, readBody } = h;
    if (p === '/api/backup/list') return json(res, { backups: list(), dir: DIR });
    if (p === '/api/backup/create') { const b = await readJson(req); try { return json(res, { ok: true, ...create({ library: b.library !== false, keys: !!b.keys }) }); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/backup/delete') { const b = await readJson(req); return json(res, { ok: remove(b.name) }); }
    if (p === '/api/backup/download') { const f = fileOf(new URL(req.url, 'http://x').searchParams.get('name')); if (!f) return json(res, { error: 'not found' }, 404); res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': fs.statSync(f).size, 'Content-Disposition': `attachment; filename="${path.basename(f)}"` }); return fs.createReadStream(f).pipe(res); }
    if (p === '/api/backup/restore') { const buf = await readBody(req); try { return json(res, await restore(buf)); } catch (e) { return json(res, { error: e.message }); } }
    return false;
  }
  return { handle, create, list, restore, auto, _t: { DIR } };
};
