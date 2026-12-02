'use strict';
/* Accounts for the public chat page: free sign-ups for the people who use it.
   There is no external database. Everything lives in one small file, <data>/accounts.json, which is written atomically
   (temporary file, then rename) so a crash or power cut cannot leave it half-written. If the file is ever unreadable it is
   moved aside (accounts.json.damaged-<time>) and never overwritten.
   - Passwords are never stored: only a salted scrypt hash. They are never logged.
   - Sign-in sessions are random 256-bit tokens kept in the visitor's cookie; only a SHA-256 hash of each token is stored here,
     so a copy of this file cannot be used to sign in as anyone.
   - Wrong-password guessing and sign-up spam are slowed down by the rate limits below.
   Email codes (verification and password reset) are 8 digits, stored only as hashes, valid 15 minutes, 5 tries each.
   Repeated bad sign-ins from one address earn an automatic, growing, temporary block (in memory; see failed()).
   Chats are NOT stored here: they stay in each visitor's own browser. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), net = require('net');

module.exports = function create(ctx) {
  const { ROOT } = ctx, log = ctx.log || (() => { });
  const FILE = path.join(ROOT, 'accounts.json');
  let db = null, timer = null, dirty = false;

  /* ---------------- the file ---------------- */
  function load() {
    if (db) return db;
    try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (!db || typeof db !== 'object' || Array.isArray(db)) throw new Error('not an object'); }
    catch (e) {
      if (e.code !== 'ENOENT') { try { fs.renameSync(FILE, FILE + '.damaged-' + Date.now()); log('accounts.json could not be read and was moved aside; starting with an empty list'); } catch { } }
      db = null;
    }
    db = Object.assign({ v: 1, users: {}, sessions: {} }, db || {}); if (!db.users || typeof db.users !== 'object') db.users = {}; if (!db.sessions || typeof db.sessions !== 'object') db.sessions = {};
    return db;
  }
  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty || !db) return; dirty = false;
    try { fs.mkdirSync(ROOT, { recursive: true }); const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(tmp, FILE); }
    catch (e) { dirty = true; log('could not save accounts.json: ' + e.message); }
  }
  const save = now => { dirty = true; if (now) return flush(); if (!timer) { timer = setTimeout(flush, 400); if (timer.unref) timer.unref(); } };
  process.on('exit', flush);
  const reload = () => { flush(); db = null; load(); };

  /* ---------------- passwords ---------------- */
  const N = 16384, R = 8, P = 1;
  const scrypt = (pw, salt, n, r, p) => new Promise((ok, bad) => crypto.scrypt(String(pw), salt, 64, { N: n, r, p, maxmem: 128 * n * r + 8 * 1024 * 1024 }, (e, k) => e ? bad(e) : ok(k)));
  async function hashPw(pw) { const salt = crypto.randomBytes(16), k = await scrypt(pw, salt, N, R, P); return ['scrypt', N, R, P, salt.toString('base64'), k.toString('base64')].join('$'); }
  async function checkPw(pw, stored) {
    const [alg, n, r, p, s, h] = String(stored || '').split('$'); if (alg !== 'scrypt' || !h) return false;
    const want = Buffer.from(h, 'base64'), k = await scrypt(pw, Buffer.from(s, 'base64'), +n, +r, +p);
    return k.length === want.length && crypto.timingSafeEqual(k, want);
  }
  let dummy = null;                                    // so "no such user" costs the same time as "wrong password"
  const burn = async pw => { if (!dummy) dummy = await hashPw('dummy-password'); await checkPw(pw, dummy); };

  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,23}$/, RESERVED = new Set(['admin', 'administrator', 'root', 'system', 'owner', 'support', 'moderator', 'staff', 'studio', 'assistant', 'null', 'undefined']);
  const COMMON = new Set(['password', 'password1', 'password12', 'password123', '12345678', '123456789', '1234567890', '11111111', 'qwertyui', 'qwerty123', 'iloveyou', 'abc12345', 'letmein1', 'welcome1', 'admin123', 'passw0rd']);
  const nameErr = n => typeof n !== 'string' || !NAME_RE.test(n) ? 'Choose a username of 3 to 24 letters, numbers, dots, dashes or underscores.' : RESERVED.has(n.toLowerCase()) ? 'That username is not available.' : '';
  function pwErr(pw, name) {
    if (typeof pw !== 'string' || pw.length < 8) return 'Use a password of at least 8 characters.';
    if (pw.length > 200) return 'That password is too long (200 characters at most).';
    if (COMMON.has(pw.toLowerCase()) || (name && pw.toLowerCase() === String(name).toLowerCase())) return 'That password is too easy to guess. Pick another.';
    return '';
  }

  /* ---------------- rate limits (in memory) ---------------- */
  const buckets = new Map();
  const fresh = (key, ms) => { const now = Date.now(), a = (buckets.get(key) || []).filter(t => now - t < ms); if (a.length) buckets.set(key, a); else buckets.delete(key); return a; };
  const wait = (key, max, ms) => { const a = fresh(key, ms); return a.length >= max ? Math.ceil((ms - (Date.now() - a[0])) / 1000) : 0; };   // seconds to wait, 0 = ok
  const note = (key, ms) => { const a = fresh(key, ms); a.push(Date.now()); buckets.set(key, a); };
  const forget = key => buckets.delete(key);
  setInterval(() => { for (const k of [...buckets.keys()]) fresh(k, 3600e3); }, 120e3).unref();

  /* ---------------- accounts ---------------- */
  const EMAIL_RE = /^[^\s@<>"',;:()\[\]\\]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
  const normEmail = e => String(e || '').trim().toLowerCase();
  const emailErr = e => !e || e.length > 120 || !EMAIL_RE.test(e) ? 'Enter a valid email address.' : '';
  const findEmail = e => { const l = normEmail(e); return l ? Object.values(load().users).find(u => u.email === l) || null : null; };
  const findLogin = id => String(id || '').includes('@') ? findEmail(id) : find(id);
  const find = name => { const l = String(name || '').toLowerCase(); return Object.values(load().users).find(u => u.lower === l) || null; };
  const count = () => Object.keys(load().users).length;
  const evOf = u => !!u.email && !!(u.ev || u.google);                 // is the email on this account proven (by an emailed code, or by Google)?
  const pub = u => ({ id: u.id, name: u.name, email: u.email || '', google: !!u.google, hasPw: !!u.hash, ev: evOf(u) });
  const isOff = u => !!u && (!!u.off || u.until > Date.now());         // switched off for good, or blocked for a while
  const span = m => m < 90 ? m + ' minute' + (m === 1 ? '' : 's') : m < 2880 ? Math.round(m / 60) + ' hours' : Math.round(m / 1440) + ' days';
  const offMsg = u => { const why = u.reason ? ' Reason: ' + u.reason : ''; return u.off ? 'This account has been switched off by the owner.' + why : 'This account is blocked for ' + span(Math.max(1, Math.ceil((u.until - Date.now()) / 60000))) + '.' + why; };
  const PENDING_TTL = 3600e3;                                          // an account waiting for its email code is forgotten after an hour
  function prunePending() { const now = Date.now(); let n = 0; for (const [k, u] of Object.entries(load().users)) if (u.pending && now - u.created > PENDING_TTL) { delete db.users[k]; n++; } if (n) save(); }

  async function signup(name, pw, max, email, needEmail, x = {}) {
    prunePending(); name = typeof name === 'string' ? name.trim() : name;
    let e = nameErr(name) || pwErr(pw, name); if (e) return { error: e };
    email = normEmail(email); if (email || needEmail) { e = emailErr(email); if (e) return { error: e }; const ex = findEmail(email); if (ex && !ex.pending) return { error: 'That email is already used by an account. Sign in instead.' }; if (ex) { delete db.users[ex.id]; save(); } }     // an unfinished sign-up never keeps a real owner out of their own address
    if (find(name)) return { error: 'That username is taken.' };
    if (count() >= max) return { error: 'Sign-ups are full right now.' };
    const hash = await hashPw(pw);
    if (find(name)) return { error: 'That username is taken.' };            // someone may have taken it while the password was being hashed
    if (email && findEmail(email)) return { error: 'That email is already used by an account. Sign in instead.' };
    const u = { id: crypto.randomBytes(9).toString('base64url'), name, lower: name.toLowerCase(), email: email || '', ev: false, hash, created: Date.now(), last: Date.now(), total: 0, day: '', n: 0, off: false };
    if (x.terms) u.terms = x.terms; if (x.pending) u.pending = true;
    load().users[u.id] = u; save(true); return { user: u };
  }
  async function login(name, pw) {
    const u = findLogin(name);
    if (!u) { await burn(pw); return { error: 'Wrong username or password.' }; }
    if (!(await checkPw(pw, u.hash))) return { error: 'Wrong username or password.' };
    if (u.pending) return { error: 'Check your email: we sent a code to finish creating this account.', verify: true, name: u.name };
    if (isOff(u)) return { error: offMsg(u), off: true };
    u.last = Date.now(); save(); return { user: u };
  }
  /* Sign in with Google (the token was already verified by lib/google.js): known Google id, else an account with the same verified email, else a new account if sign-ups allow */
  async function loginGoogle(g, o) {
    const sub = String(g.sub || ''), email = normEmail(g.email); if (!sub || emailErr(email)) return { error: 'Google did not give an email address for this account.' };
    let u = Object.values(load().users).find(x => x.google === sub) || null, made = false;
    if (!u) {                                        // an account that already has this email: only if Google proved it before; an email someone merely typed at sign-up proves nothing, so Google's verified one wins (stops pre-registering other people's emails)
      const byMail = findEmail(email);
      if (byMail && (byMail.google || byMail.ev)) { u = byMail; if (!u.google) u.google = sub; }          // both Google and an emailed code proved this inbox, so it is the same person
      else if (byMail && byMail.pending) { delete db.users[byMail.id]; save(true); }
      else if (byMail) { byMail.email = ''; byMail.ev = false; save(true); }
    }
    if (!u) {
      if (!o.signup) return { error: 'New sign-ups are closed right now.', closed: true };
      if (count() >= o.max) return { error: 'Sign-ups are full right now.' };
      if (o.needCode) return { error: 'code', needCode: true };
      if (o.termsV && !o.accepted) return { error: 'terms', needTerms: true };
      let base = String(g.name || email.split('@')[0]).normalize('NFKD').replace(/[^A-Za-z0-9_.-]+/g, '').replace(/^[^A-Za-z0-9]+/, '').slice(0, 18) || 'user'; if (base.length < 3) base += 'user';
      let name = base, i = 0; while (nameErr(name) || find(name)) { i++; name = base.slice(0, 18) + Math.floor(1000 + Math.random() * 9000); if (i > 30) return { error: 'Could not make a username. Try again.' }; }
      u = { id: crypto.randomBytes(9).toString('base64url'), name, lower: name.toLowerCase(), email, ev: true, google: sub, hash: '', created: Date.now(), last: Date.now(), total: 0, day: '', n: 0, off: false, ...(o.termsV ? { terms: { v: o.termsV, at: Date.now() } } : {}) }; load().users[u.id] = u; made = true;
    }
    if (isOff(u)) return { error: offMsg(u), off: true };
    if (u.email === email) u.ev = true;
    u.last = Date.now(); save(true); return { user: u, made };
  }
  async function changePassword(id, oldPw, newPw, keepToken) {
    const u = load().users[id]; if (!u) return { error: 'Account not found.' };
    if (u.hash && !(await checkPw(oldPw, u.hash))) return { error: 'Your current password is not right.' };
    const e = pwErr(newPw, u.name); if (e) return { error: e };
    u.hash = await hashPw(newPw); dropSessions(id, keepToken); save(true); return { ok: true };
  }
  async function resetPassword(id, newPw) {
    const u = load().users[id]; if (!u) return { error: 'Account not found.' };
    const e = pwErr(newPw, u.name); if (e) return { error: e };
    u.hash = await hashPw(newPw); dropSessions(id); save(true); return { ok: true };
  }
  /* off: block or unblock. o.minutes > 0 = blocked for that long, otherwise until the owner switches it on; o.reason is shown to the person */
  function setOff(id, off, o = {}) {
    const u = load().users[id]; if (!u) return false;
    if (!off) { u.off = false; delete u.until; delete u.reason; }
    else {
      const m = Math.floor(+o.minutes || 0); if (m > 0) { u.off = false; u.until = Date.now() + Math.min(m, 525600) * 60000; } else { u.off = true; delete u.until; }
      const why = String(o.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140); if (why) u.reason = why; else delete u.reason;
      dropSessions(id);
    }
    save(true); return true;
  }
  /* for the messaging feature: look a person up by id, list everyone who may take part, and mute someone's messaging */
  const byId = id => { const u = load().users[id]; return u ? { id: u.id, name: u.name, off: isOff(u), pending: !!u.pending, nomsg: !!u.nomsg } : null; };
  const roster = () => Object.values(load().users).filter(u => !u.pending && !isOff(u)).map(u => ({ id: u.id, name: u.name, nomsg: !!u.nomsg })).sort((a, b) => a.name.localeCompare(b.name));
  function setNoMsg(id, v) { const u = load().users[id]; if (!u) return false; if (v) u.nomsg = true; else delete u.nomsg; save(true); return true; }
  function remove(id) { if (!load().users[id]) return false; delete db.users[id]; dropSessions(id); save(true); return true; }

  /* ---------------- sessions ---------------- */
  const th = t => crypto.createHash('sha256').update(String(t)).digest('base64url');
  const DAY = 86400e3;
  function dropSessions(id, keepToken) { const keep = keepToken ? th(keepToken) : ''; for (const [k, s] of Object.entries(load().sessions)) if (s.uid === id && k !== keep) delete db.sessions[k]; }
  function prune() {
    const now = Date.now(), per = new Map();
    for (const [k, s] of Object.entries(load().sessions)) if (s.exp < now || !db.users[s.uid]) delete db.sessions[k];
    for (const [k, s] of Object.entries(db.sessions).sort((a, b) => b[1].at - a[1].at)) { const n = (per.get(s.uid) || 0) + 1; per.set(s.uid, n); if (n > 10) delete db.sessions[k]; }     // at most 10 devices per account
  }
  function startSession(uid, remember) {
    const t = crypto.randomBytes(32).toString('base64url'), ttl = remember ? 30 * DAY : DAY;
    load().sessions[th(t)] = { uid, at: Date.now(), ttl, exp: Date.now() + ttl, keep: !!remember }; prune(); save(true);
    return { token: t, maxAge: remember ? ttl / 1000 : 0 };
  }
  function userOf(token) {
    if (!token) return null; const s = load().sessions[th(token)]; if (!s) return null;
    if (s.exp < Date.now()) { delete db.sessions[th(token)]; save(); return null; }
    const u = db.users[s.uid]; if (!u || isOff(u) || u.pending) return null;
    if (s.keep && s.exp - Date.now() < s.ttl / 2) { s.exp = Date.now() + s.ttl; save(); }            // signed-in people who keep coming back stay signed in
    return u;
  }
  function endSession(token) { if (token && load().sessions[th(token)]) { delete db.sessions[th(token)]; save(true); } }

  /* ---------------- daily allowance ---------------- */
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  function allowance(u, limit) { if (u.day !== today()) { u.day = today(); u.n = 0; } return limit > 0 ? { limit, left: Math.max(0, limit - u.n) } : null; }
  function useMessage(u, limit) { const a = allowance(u, limit); if (a && a.left <= 0) return { ok: false, ...a }; u.n++; u.total++; save(); return { ok: true, ...(limit > 0 ? { limit, left: limit - u.n } : {}) }; }

  function refund(u) { if (u && u.day === today() && u.n > 0) { u.n--; if (u.total > 0) u.total--; save(); } }     // a message that never started (left the line) is not charged

  /* ---------------- for the owner ---------------- */
  function list() {
    const t = today(); return Object.values(load().users).sort((a, b) => b.created - a.created).map(u => ({ id: u.id, name: u.name, email: u.email || '', ev: evOf(u), google: !!u.google, created: u.created, last: u.last, total: u.total || 0, today: u.day === t ? u.n : 0, off: isOff(u), forever: !!u.off, until: u.until > Date.now() ? u.until : 0, reason: u.reason || '', pending: !!u.pending, nomsg: !!u.nomsg, terms: !!u.terms, sessions: Object.values(db.sessions).filter(s => s.uid === u.id && s.exp > Date.now()).length }));
  }
  const status = () => ({ users: count(), pending: Object.values(load().users).filter(u => u.pending).length, signedIn: new Set(Object.values(load().sessions).filter(s => s.exp > Date.now()).map(s => s.uid)).size });


  /* ---------------- emailed codes: verify an address, reset a password ---------------- */
  const CODE_TTL = 15 * 60e3, MAX_TRIES = 5, COOL = 45e3, BADCODE = 'That code is not right or has expired.';
  const newCode = () => String(crypto.randomInt(0, 1e8)).padStart(8, '0');
  const codeHash = (u, kind, code) => crypto.createHash('sha256').update(u.id + ':' + kind + ':' + String(code).replace(/\s+/g, '')).digest('hex');
  const sameHex = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  /* a code for proving that the person owns an email address (at sign-up, or when adding one later) */
  function startVerify(id, email) {
    const u = load().users[id]; if (!u) return { error: 'Account not found.' };
    email = normEmail(email || u.email); const e = emailErr(email); if (e) return { error: e };
    const other = findEmail(email); if (other && other.id !== id && (other.ev || other.google)) return { error: 'That email is already used by another account.' };
    if (u.ver && u.ver.email === email && Date.now() - u.ver.at < COOL) return { cool: Math.ceil((COOL - (Date.now() - u.ver.at)) / 1000) };
    const code = newCode(); u.ver = { email, h: codeHash(u, 'ver', code), at: Date.now(), exp: Date.now() + CODE_TTL, tries: 0 }; save(true); return { code, email };
  }
  function checkVerify(id, code) {
    const u = load().users[id], v = u && u.ver; if (!v) return { error: BADCODE };
    if (v.exp < Date.now() || v.tries >= MAX_TRIES) { delete u.ver; save(true); return { error: BADCODE }; }
    v.tries++; if (!sameHex(codeHash(u, 'ver', code), v.h)) { save(true); return { error: BADCODE, wrong: true }; }
    const other = findEmail(v.email);
    if (other && other.id !== id) { if (other.ev || other.google) { delete u.ver; save(true); return { error: 'That email is already used by another account.' }; } if (other.pending) delete db.users[other.id]; else { other.email = ''; other.ev = false; } }
    const wasPending = !!u.pending; u.email = v.email; u.ev = true; delete u.pending; delete u.ver; u.last = Date.now(); save(true); return { ok: true, wasPending, user: u };
  }
  /* an account waiting for its first code, found by username (or by email) */
  const pendingFor = id => { prunePending(); const u = findLogin(id); return u && u.pending ? u : null; };
  /* password reset: only for an address that was proven (emailed code or Google), so a mistyped address can never hand someone else the account */
  function startReset(email) {
    const u = findEmail(email); if (!u || !evOf(u) || u.pending || isOff(u)) return null;
    if (u.rst && Date.now() - u.rst.at < COOL) return { cool: true };
    const code = newCode(); u.rst = { h: codeHash(u, 'rst', code), at: Date.now(), exp: Date.now() + CODE_TTL, tries: 0 }; save(true); return { code, email: u.email, name: u.name };
  }
  async function finishReset(email, code, newPw) {
    const u = findEmail(email), r = u && u.rst; if (!r) return { error: BADCODE, wrong: true };
    const pe = pwErr(newPw, u.name); if (pe) return { error: pe };
    if (r.exp < Date.now() || r.tries >= MAX_TRIES) { delete u.rst; save(true); return { error: BADCODE, wrong: true }; }
    r.tries++; if (!sameHex(codeHash(u, 'rst', code), r.h)) { save(true); return { error: BADCODE, wrong: true }; }
    const hash = await hashPw(newPw); if (!load().users[u.id]) return { error: BADCODE };
    u.hash = hash; delete u.rst; u.ev = true; dropSessions(u.id); save(true); return { ok: true, user: u };
  }
  function acceptTerms(id, v) { const u = load().users[id]; if (!u) return false; u.terms = { v: String(v).slice(0, 40), at: Date.now() }; save(true); return true; }

  /* ---------------- automatic temporary blocks for addresses that keep failing ---------------- */
  const LOCK_AFTER = 10, LOCK_WINDOW = 600e3, LOCK_BASE = 15 * 60e3, LOCK_MAX = 24 * 3600e3, blocks = new Map();
  function addrKey(ip) {                                // an IPv6 visitor can switch addresses inside their /64 at will, so those are treated as one
    ip = String(ip || '').replace(/%.*$/, ''); if (!net.isIPv6(ip)) return ip;
    const [h, t] = ip.split('::'), a = h ? h.split(':') : [], b = t === undefined ? [] : t ? t.split(':') : [];
    const all = t === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
    return all.slice(0, 4).map(x => x.padStart(4, '0')).join(':') + '::/64';
  }
  function blockLeft(ip) { const b = blocks.get(addrKey(ip)); if (!b || !(b.until > Date.now())) return 0; return Math.ceil((b.until - Date.now()) / 1000); }
  /* call after every failed sign-in, wrong code or refused CAPTCHA; returns the seconds of block this failure caused (0 = none yet) */
  function failed(ip) {
    const k = addrKey(ip); note('bf:' + k, LOCK_WINDOW); if (fresh('bf:' + k, LOCK_WINDOW).length < LOCK_AFTER) return 0;
    forget('bf:' + k); const b = blocks.get(k) || { n: 0, last: 0 }; if (Date.now() - b.last > 24 * 3600e3) b.n = 0;
    b.n++; b.last = Date.now(); b.until = Date.now() + Math.min(LOCK_MAX, LOCK_BASE * 2 ** (b.n - 1)); blocks.set(k, b); return Math.ceil((b.until - Date.now()) / 1000);
  }
  const listBlocks = () => [...blocks.entries()].filter(([, b]) => b.until > Date.now()).map(([ip, b]) => ({ ip, left: Math.ceil((b.until - Date.now()) / 1000), strikes: b.n }));
  const unblock = ip => { forget('bf:' + ip); return blocks.delete(String(ip)); };
  setInterval(() => { const now = Date.now(); for (const [k, b] of blocks) if (b.until < now && now - b.last > 24 * 3600e3) blocks.delete(k); prunePending(); }, 600e3).unref();

  load(); prune(); prunePending();
  return { byId, roster, setNoMsg, signup, login, loginGoogle, emailErr, normEmail, changePassword, resetPassword, setOff, remove, startVerify, checkVerify, pendingFor, startReset, finishReset, acceptTerms, failed, blockLeft, listBlocks, unblock, addrKey, isOff, offMsg, find, findLogin, startSession, userOf, endSession, allowance, useMessage, refund, list, status, count, pub, wait, note, forget, reload, flush, nameErr, pwErr, _file: FILE };
};
