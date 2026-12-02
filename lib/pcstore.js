'use strict';
/* Usage numbers and "report this answer" reports for the public chat page, in one small file: <data>/public-data.json (written atomically).
   Usage = counts only (messages a day, who was active), never message text.
   Reports = text the visitor chose to send with the Report button: the one question, the one answer and an optional note. Nothing else from anyone's chats. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = function create(ctx) {
  const { ROOT } = ctx, log = ctx.log || (() => { }), FILE = path.join(ROOT, 'public-data.json');
  const KEEP_DAYS = 60, MAX_REPORTS = 300;
  let db = null, timer = null, dirty = false;
  const day = (t = Date.now()) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  function load() {
    if (db) return db;
    try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (!db || typeof db !== 'object' || Array.isArray(db)) throw new Error('bad'); }
    catch (e) { if (e.code !== 'ENOENT') { try { fs.renameSync(FILE, FILE + '.damaged-' + Date.now()); log('public-data.json could not be read and was moved aside'); } catch { } } db = null; }
    db = Object.assign({ v: 1, days: {}, reports: [] }, db || {}); if (!db.days || typeof db.days !== 'object') db.days = {}; if (!Array.isArray(db.reports)) db.reports = [];
    return db;
  }
  function flush() {
    if (timer) { clearTimeout(timer); timer = null; } if (!dirty || !db) return; dirty = false;
    try { fs.mkdirSync(ROOT, { recursive: true }); const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(tmp, FILE); } catch (e) { dirty = true; log('could not save public-data.json: ' + e.message); }
  }
  const save = now => { dirty = true; if (now) return flush(); if (!timer) { timer = setTimeout(flush, 1500); if (timer.unref) timer.unref(); } };
  process.on('exit', flush);

  const today = () => { const d = load().days, k = day(); if (!d[k]) { d[k] = { m: 0, s: 0, q: 0, x: 0, r: 0, e: 0, u: {}, anon: 0 }; const keys = Object.keys(d).sort(); while (keys.length > KEEP_DAYS) delete d[keys.shift()]; } return d[k]; };

  /* counters: m messages answered or started, s sign-ups, q waited in the queue, x turned away (busy / limits), r reports, e errors */
  function bump(kind, n = 1) { const t = today(); t[kind] = (t[kind] || 0) + n; save(); }
  function active(uid) { const t = today(); if (uid) t.u[uid] = (t.u[uid] || 0) + 1; else t.anon = (t.anon || 0) + 1; save(); }

  /* the last n days, oldest first */
  function days(n = 14) {
    const out = [], d = load().days;
    for (let i = n - 1; i >= 0; i--) { const k = day(Date.now() - i * 86400e3), r = d[k] || {}; out.push({ date: k, msgs: r.m || 0, users: Object.keys(r.u || {}).length, anon: r.anon || 0, signups: r.s || 0, queued: r.q || 0, turned: r.x || 0, reports: r.r || 0 }); }
    return out;
  }
  /* who used it most over the last n days: [{id, today, week}] */
  function top(n = 7, limit = 8) {
    const d = load().days, sum = new Map(), tk = day();
    for (let i = 0; i < n; i++) { const r = d[day(Date.now() - i * 86400e3)]; if (!r) continue; for (const [id, c] of Object.entries(r.u || {})) { const o = sum.get(id) || { id, today: 0, week: 0 }; o.week += c; if (day(Date.now() - i * 86400e3) === tk) o.today += c; sum.set(id, o); } }
    return [...sum.values()].sort((a, b) => b.week - a.week).slice(0, limit);
  }

  /* ---------- reports ---------- */
  const cut = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').slice(0, n);
  function addReport(r) {
    const o = { id: crypto.randomBytes(6).toString('base64url'), t: Date.now(), uid: cut(r.uid, 40), who: cut(r.who, 40), q: cut(r.q, 4000), a: cut(r.a, 12000), note: cut(r.note, 1000), status: 'new', ...(r.kind === 'message' ? { kind: 'message', by: cut(r.by, 40) } : {}) };
    const L = load().reports; L.unshift(o);
    while (L.length > MAX_REPORTS) { let i = L.map(x => x.status).lastIndexOf('done'); if (i < 0) i = L.length - 1; L.splice(i, 1); }
    save(true); return o;
  }
  const reports = () => load().reports.slice();
  const newCount = () => load().reports.filter(r => r.status === 'new').length;
  function setReport(id, op) {
    const L = load().reports, i = L.findIndex(r => r.id === id); if (i < 0) return false;
    if (op === 'delete') L.splice(i, 1); else if (op === 'done' || op === 'new') L[i].status = op; else return false;
    save(true); return true;
  }
  function clearDone() { const L = load().reports, n = L.length; db.reports = L.filter(r => r.status !== 'done'); save(true); return n - db.reports.length; }
  const reload = () => { flush(); db = null; load(); };

  load();
  return { bump, active, days, top, addReport, reports, newCount, setReport, clearDone, reload, flush, _file: FILE };
};
