'use strict';
/* Chat room and direct messages between signed-in people of the public chat page.
   Unlike the AI chats (which stay in each visitor's browser) these messages have to pass through this PC, so they are stored here, in <data>/messages/:
     log.jsonl  every message, written as it happens (compacted now and then)
     files/     attachments, one file each, no extension
     state.json read marks, people each person blocked, status and note
   Messages are deleted after the retention time the owner sets (default 30 days). The owner can read these files: the popup says so.
   Live updates reach the browser over a Server-Sent Events stream; a person's presence is online / inactive / away / busy / offline.
   Attachments are only ever downloaded (images that really are PNG/JPEG/GIF/WebP may be shown inline); executable file types are refused unless the owner allows them. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = function create(ctx) {
  const { ROOT, acc } = ctx, log = ctx.log || (() => { }), H = ctx.http;
  const DIR = path.join(ROOT, 'messages'), FILES = path.join(DIR, 'files'), LOGF = path.join(DIR, 'log.jsonl'), STATE = path.join(DIR, 'state.json');
  const MAX_TEXT = 2000, MAX_ATT = 5, IDLE_MS = 5 * 60e3, CONV_CAP = 5000, TMP_TTL = 3600e3, MAX_STREAMS = 400, STREAMS_PER_USER = 4;
  const BAD_EXT = /\.(exe|msi|bat|cmd|com|scr|pif|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|apk|dll|sys|lnk|reg|cpl|msc|appx|msix|iso|dmg|app|sh|bash|run)$/i;
  const STATUSES = ['online', 'away', 'busy', 'invisible'];

  let seq = 0, ready = false, stateTimer = null;
  const msgs = new Map(), convs = new Map(), userConvs = new Map(), atts = new Map(), clients = new Map(), lastActive = new Map(), shown = new Map();
  let state = { reads: {}, blocks: {}, prefs: {} };

  /* ---------- storage ---------- */
  const ensure = () => { fs.mkdirSync(FILES, { recursive: true, mode: 0o700 }); };
  const append = o => { try { ensure(); fs.appendFileSync(LOGF, JSON.stringify(o) + '\n', { mode: 0o600 }); } catch (e) { log('messages: could not write the log: ' + e.message); } };
  const saveState = now => {
    const go = () => { stateTimer = null; try { ensure(); const t = STATE + '.tmp'; fs.writeFileSync(t, JSON.stringify(state), { mode: 0o600 }); fs.renameSync(t, STATE); } catch (e) { log('messages: could not save state: ' + e.message); } };
    if (now) { if (stateTimer) clearTimeout(stateTimer); return go(); } if (!stateTimer) { stateTimer = setTimeout(go, 1500); if (stateTimer.unref) stateTimer.unref(); }
  };
  const convKey = (a, b) => b === 'room' ? 'room' : [a, b].sort().join(':');
  const members = c => c === 'room' ? null : c.split(':');
  const isMember = (c, uid) => c === 'room' || c.split(':').includes(uid);
  const otherOf = (c, uid) => c.split(':').find(x => x !== uid) || '';
  const nameOf = id => (acc.byId(id) || {}).name || '(deleted account)';
  const blocksOf = uid => state.blocks[uid] || [];
  const hiddenFor = (uid, m) => blocksOf(uid).includes(m.from);

  function index(m) {
    msgs.set(m.id, m); let l = convs.get(m.c); if (!l) convs.set(m.c, l = []); l.push(m);
    if (m.c !== 'room') for (const u of members(m.c)) { let s = userConvs.get(u); if (!s) userConvs.set(u, s = new Set()); s.add(m.c); }
  }
  function unindex(m) {
    msgs.delete(m.id); const l = convs.get(m.c); if (l) { const i = l.indexOf(m); if (i >= 0) l.splice(i, 1); if (!l.length) { convs.delete(m.c); if (m.c !== 'room') for (const u of members(m.c)) { const s = userConvs.get(u); if (s) s.delete(m.c); } } }
  }
  const rmFile = id => { try { fs.unlinkSync(path.join(FILES, id)); } catch { } };
  function dropAtt(id) { if (atts.delete(id)) { rmFile(id); append({ k: 'r', id }); } }
  function load() {
    if (ready) return; ready = true;
    try { state = Object.assign({ reads: {}, blocks: {}, prefs: {} }, JSON.parse(fs.readFileSync(STATE, 'utf8'))); } catch { }
    let text = ''; try { text = fs.readFileSync(LOGF, 'utf8'); } catch { }
    for (const line of text.split('\n')) {
      if (!line) continue; let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.k === 'a') atts.set(e.id, { id: e.id, name: e.name, size: e.size, type: e.type, img: !!e.img, uid: e.uid, t: e.t, mid: 0 });
      else if (e.k === 'r') atts.delete(e.id);
      else if (e.k === 'm') { const m = { id: e.id, t: e.t, c: e.c, from: e.from, text: e.text || '', att: (e.att || []).filter(a => atts.has(a)) }; for (const a of m.att) atts.get(a).mid = m.id; index(m); seq = Math.max(seq, m.id); }
      else if (e.k === 'd') { const m = msgs.get(e.id); if (m) unindex(m); }
    }
    for (const m of msgs.values()) seq = Math.max(seq, m.id);
    compact();
  }
  function compact() {
    try {
      if (!fs.existsSync(LOGF)) return; const t = LOGF + '.tmp', out = [];
      for (const a of atts.values()) out.push(JSON.stringify({ k: 'a', id: a.id, name: a.name, size: a.size, type: a.type, img: a.img, uid: a.uid, t: a.t }));
      for (const m of [...msgs.values()].sort((x, y) => x.id - y.id)) out.push(JSON.stringify({ k: 'm', id: m.id, t: m.t, c: m.c, from: m.from, text: m.text, att: m.att }));
      fs.writeFileSync(t, out.join('\n') + (out.length ? '\n' : ''), { mode: 0o600 }); fs.renameSync(t, LOGF);
    } catch (e) { log('messages: could not tidy the log: ' + e.message); }
  }
  /* delete what is past the retention time, attachments that were never sent, and files nothing points to */
  function purge(days) {
    load(); let n = 0; const cut = days > 0 ? Date.now() - days * 86400e3 : 0;
    if (cut) for (const m of [...msgs.values()]) if (m.t < cut) { for (const a of m.att) { atts.delete(a); rmFile(a); } unindex(m); n++; }
    for (const a of [...atts.values()]) if (!a.mid && Date.now() - a.t > TMP_TTL) { atts.delete(a.id); rmFile(a.id); n++; }
    try { for (const f of fs.readdirSync(FILES)) if (!atts.has(f) && !f.startsWith('tmp-')) rmFile(f); else if (f.startsWith('tmp-') && Date.now() - fs.statSync(path.join(FILES, f)).mtimeMs > TMP_TTL) rmFile(f); } catch { }
    if (n) compact(); return n;
  }

  /* ---------- presence and live delivery ---------- */
  function presenceOf(uid, self) {
    const set = clients.get(uid); if (!set || !set.size) return 'offline';
    const st = (state.prefs[uid] || {}).status || 'online';
    if (st === 'invisible') return self ? 'invisible' : 'offline';
    if (st === 'away' || st === 'busy') return st;
    return Date.now() - (lastActive.get(uid) || 0) > IDLE_MS ? 'idle' : 'online';
  }
  const noteOf = uid => ((state.prefs[uid] || {}).note || '');
  const sse = (res, ev, data) => { try { res.write('event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch { } };
  const toUsers = (uids, ev, data) => { for (const u of new Set(uids)) { const s = clients.get(u); if (s) for (const r of s) sse(r, ev, data); } };
  const toAll = (ev, data, filter) => { for (const [u, s] of clients) if (!filter || filter(u)) for (const r of s) sse(r, ev, data); };
  function pushPres(uid, force) {
    const p = presenceOf(uid); if (!force && shown.get(uid) === p) return; shown.set(uid, p);
    toAll('pres', { id: uid, p, note: p === 'offline' ? '' : noteOf(uid) }, u => u !== uid); toUsers([uid], 'pres', { id: uid, p: presenceOf(uid, true), note: noteOf(uid), self: true });
  }
  const sweep = setInterval(() => { for (const uid of [...clients.keys()]) pushPres(uid); }, 30e3); if (sweep.unref) sweep.unref();
  const beat = setInterval(() => { for (const s of clients.values()) for (const r of s) { try { r.write(': ping\n\n'); } catch { } } }, 20e3); if (beat.unref) beat.unref();

  /* ---------- reading ---------- */
  const unreadIn = (uid, key) => {
    const l = convs.get(key); if (!l) return 0; const rd = (state.reads[uid] || {})[key] || 0; let n = 0;
    for (let i = l.length - 1; i >= 0 && n < 99; i--) { const m = l[i]; if (m.id <= rd) break; if (m.from !== uid && !hiddenFor(uid, m)) n++; }
    return n;
  };
  const preview = m => m ? { id: m.id, t: m.t, from: m.from, text: m.text.slice(0, 80), att: m.att.length } : null;
  const lastVisible = (uid, key) => { const l = convs.get(key) || []; for (let i = l.length - 1; i >= 0; i--) if (!hiddenFor(uid, l[i])) return l[i]; return null; };
  const pubMsg = (m, as) => ({ id: m.id, t: m.t, c: m.c === 'room' ? 'room' : otherOf(m.c, as), from: m.from, fromName: nameOf(m.from), text: m.text, att: m.att.map(id => atts.get(id)).filter(Boolean).map(a => ({ id: a.id, name: a.name, size: a.size, img: !!a.img })) });
  const people = uid => acc.roster().filter(u => u.id !== uid).map(u => ({ id: u.id, name: u.name, p: presenceOf(u.id), note: presenceOf(u.id) === 'offline' ? '' : noteOf(u.id), nomsg: u.nomsg }));
  function hello(uid, c) {
    load(); const rows = [];
    for (const key of userConvs.get(uid) || []) { const last = lastVisible(uid, key); if (last) rows.push({ c: otherOf(key, uid), last: preview(last), unread: unreadIn(uid, key) }); }
    const me = acc.byId(uid) || {}, pr = state.prefs[uid] || {};
    return { me: { id: uid, name: me.name, status: pr.status || 'online', note: pr.note || '' }, people: people(uid), convs: rows, blocked: blocksOf(uid),
      room: { name: c.msgRoomName, unread: unreadIn(uid, 'room'), last: preview(lastVisible(uid, 'room')) },
      cfg: { dms: c.msgDMs, attach: c.msgAttach, maxMB: c.msgMaxMB, days: c.msgDays, muted: !!me.nomsg, anyType: c.msgAnyType } };
  }
  function history(uid, key, before, limit) {
    load(); if (!isMember(key, uid)) return { error: 'Not allowed.' };
    const l = (convs.get(key) || []).filter(m => !hiddenFor(uid, m) && (!before || m.id < before)), lim = Math.min(Math.max(+limit || 40, 1), 100);
    return { messages: l.slice(-lim).map(m => pubMsg(m, uid)), more: l.length > lim };
  }

  /* ---------- writing ---------- */
  const cleanText = t => String(t == null ? '' : t).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, MAX_TEXT);
  function send(user, to, text, attIds, c) {
    load(); text = cleanText(text); attIds = Array.isArray(attIds) ? attIds.filter(x => typeof x === 'string').slice(0, MAX_ATT) : [];
    if (acc.byId(user.id) && acc.byId(user.id).nomsg) return { code: 403, error: 'The owner has turned off messaging for your account.' };
    let key;
    if (to === 'room') key = 'room';
    else {
      if (!c.msgDMs) return { code: 403, error: 'Direct messages are turned off.' };
      const t = acc.byId(String(to || '')); if (!t || t.off || t.pending || t.id === user.id) return { code: 404, error: 'That person was not found.' };
      if (blocksOf(t.id).includes(user.id) || blocksOf(user.id).includes(t.id)) return { code: 403, error: 'You cannot message this person.' };
      key = convKey(user.id, t.id);
    }
    if (attIds.length && !c.msgAttach) return { code: 403, error: 'Attachments are turned off.' };
    const list = attIds.map(id => atts.get(id)); if (list.some(a => !a || a.uid !== user.id || a.mid)) return { code: 400, error: 'An attachment is missing. Attach it again.' };
    if (!text && !list.length) return { code: 400, error: 'Write a message first.' };
    const m = { id: ++seq, t: Date.now(), c: key, from: user.id, text, att: attIds };
    for (const a of list) a.mid = m.id; append({ k: 'm', id: m.id, t: m.t, c: key, from: m.from, text, att: attIds }); index(m);
    const l = convs.get(key); while (l.length > CONV_CAP) { const o = l[0]; for (const a of o.att) { atts.delete(a); rmFile(a); } unindex(o); }
    if (key === 'room') { for (const [u, s] of clients) if (!hiddenFor(u, m)) for (const r of s) sse(r, 'msg', pubMsg(m, u)); }
    else for (const u of members(key)) { const s = clients.get(u); if (s) for (const r of s) sse(r, 'msg', pubMsg(m, u)); }
    return { ok: true, m: pubMsg(m, user.id) };
  }
  function remove(uid, id, asOwner) {
    load(); const m = msgs.get(id); if (!m || (!asOwner && m.from !== uid)) return { code: 404, error: 'Message not found.' };
    for (const a of m.att) { atts.delete(a); rmFile(a); } unindex(m); append({ k: 'd', id });
    if (m.c === 'room') toAll('del', { id, c: 'room' }); else for (const u of members(m.c)) toUsers([u], 'del', { id, c: otherOf(m.c, u) });
    return { ok: true };
  }
  function setStatus(uid, status, note) {
    if (!STATUSES.includes(status)) return { error: 'Choose online, away, busy or invisible.' };
    state.prefs[uid] = { status, note: String(note || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 60) }; saveState(); pushPres(uid, true); return { ok: true };
  }
  function touch(uid) { lastActive.set(uid, Date.now()); pushPres(uid); }
  function markRead(uid, key, upTo) {
    if (!isMember(key, uid)) return; const r = state.reads[uid] || (state.reads[uid] = {}); if ((+upTo || 0) > (r[key] || 0)) { r[key] = +upTo; saveState(); }
  }
  function block(uid, other, on) {
    if (!acc.byId(other) || other === uid) return { error: 'That person was not found.' };
    const b = new Set(blocksOf(uid)); if (on) b.add(other); else b.delete(other); state.blocks[uid] = [...b].slice(0, 500); saveState(); return { ok: true, blocked: state.blocks[uid] };
  }
  const kick = uid => { const s = clients.get(uid); if (s) { for (const r of [...s]) { try { r.end(); } catch { } } clients.delete(uid); shown.delete(uid); toAll('pres', { id: uid, p: 'offline', note: '' }); } };
  /* an account was deleted: its direct messages and files go, its room messages stay under "(deleted account)" */
  function forget(uid) {
    load(); kick(uid);
    for (const m of [...msgs.values()]) { if (m.c !== 'room' && members(m.c).includes(uid)) { for (const a of m.att) { atts.delete(a); rmFile(a); } unindex(m); } }
    for (const a of [...atts.values()]) if (a.uid === uid) { atts.delete(a.id); rmFile(a.id); const m = msgs.get(a.mid); if (m) m.att = m.att.filter(x => x !== a.id); }
    delete state.prefs[uid]; delete state.reads[uid]; delete state.blocks[uid]; for (const k of Object.keys(state.blocks)) state.blocks[k] = state.blocks[k].filter(x => x !== uid); saveState(); compact();
  }
  const usedBytes = uid => { let n = 0; for (const a of atts.values()) if (!uid || a.uid === uid) n += a.size; return n; };
  function stats() { load(); let dm = 0; for (const [k, l] of convs) if (k !== 'room') dm += l.length; return { messages: msgs.size, room: (convs.get('room') || []).length, dms: dm, files: atts.size, bytes: usedBytes(), online: [...clients.keys()].filter(u => presenceOf(u) !== 'offline').length, connected: [...clients.values()].reduce((a, s) => a + s.size, 0) }; }
  function clear(what) {
    load(); let n = 0;
    for (const m of [...msgs.values()]) if (what === 'all' || (what === 'room' && m.c === 'room')) { for (const a of m.att) { atts.delete(a); rmFile(a); } unindex(m); n++; }
    if (what === 'all') { for (const id of [...atts.keys()]) { atts.delete(id); rmFile(id); } state.reads = {}; saveState(true); }
    compact(); toAll('cleared', { what }); return n;
  }

  /* ---------- HTTP ---------- */
  const sniff = b => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 ? 'image/png' : b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF ? 'image/jpeg' : b.length >= 6 && b.slice(0, 4).toString() === 'GIF8' ? 'image/gif' : b.length >= 12 && b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : '';
  const cleanName = n => { n = String(n || 'file').replace(/[\u0000-\u001f\u007f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/g, '_').replace(/^\.+/, '_').trim().slice(0, 120); return n || 'file'; };
  const J = (res, code, o) => H.json(res, code, o);

  async function upload(req, res, u, c, user) {
    if (!c.msgAttach) return H.fail(res, 403, 'Attachments are turned off.');
    const name = cleanName(u.searchParams.get('name')), len = parseInt(req.headers['content-length'], 10), max = c.msgMaxMB * 1048576;
    if (!(len > 0)) return H.fail(res, 411, 'The file size is needed.'); if (len > max) return H.fail(res, 413, `Files can be up to ${c.msgMaxMB} MB.`);
    if (!c.msgAnyType && BAD_EXT.test(name)) return H.fail(res, 415, 'This kind of file (programs and scripts) is not allowed. Put it in a .zip if you really need to send it.');
    if (usedBytes(user.id) + len > c.msgQuotaMB * 1048576) return H.fail(res, 413, `You have reached your ${c.msgQuotaMB} MB of stored attachments. Delete some messages with files first.`);
    if (usedBytes() + len > c.msgDiskGB * 1073741824) return H.fail(res, 507, 'The storage for attachments is full right now.');
    const w = acc.wait('mu:' + user.id, 10, 60e3); if (w) return H.fail(res, 429, `You are uploading too fast. Wait ${w} seconds.`, 'rate_limit'); acc.note('mu:' + user.id, 60e3);
    ensure(); const id = crypto.randomBytes(12).toString('base64url'), tmp = path.join(FILES, 'tmp-' + id), ws = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 });
    let got = 0, head = Buffer.alloc(0), over = false;
    const result = await new Promise(ok => {
      const fail = why => { try { ws.destroy(); } catch { } fs.unlink(tmp, () => { }); ok({ why }); };
      req.on('data', ch => { got += ch.length; if (head.length < 16) head = Buffer.concat([head, ch]).subarray(0, 16); if (got > max && !over) { over = true; req.unpipe(ws); fail('big'); } });
      req.on('aborted', () => fail('aborted')); req.on('error', () => fail('aborted')); ws.on('error', () => fail('disk')); ws.on('finish', () => ok({}));
      req.pipe(ws);
    });
    if (result.why) { if (result.why === 'aborted') return; res.writeHead(result.why === 'big' ? 413 : 500, { 'Content-Type': 'application/json', Connection: 'close' }); return res.end(JSON.stringify({ error: { message: result.why === 'big' ? 'That file is larger than it said.' : 'The file could not be saved.' } }), () => { try { req.destroy(); } catch { } }); }
    if (!got) { fs.unlink(tmp, () => { }); return H.fail(res, 400, 'The file was empty.'); }
    const type = sniff(head); fs.renameSync(tmp, path.join(FILES, id));
    const a = { id, name, size: got, type: type || 'application/octet-stream', img: !!type, uid: user.id, t: Date.now(), mid: 0 }; atts.set(id, a); append({ k: 'a', id, name, size: got, type: a.type, img: a.img, uid: user.id, t: a.t });
    return J(res, 200, { ok: true, att: { id, name, size: got, img: a.img } });
  }
  function download(req, res, u, user) {
    const id = u.pathname.split('/')[4] || '', a = atts.get(id); if (!a) return H.fail(res, 404, 'Not found.');
    const m = a.mid ? msgs.get(a.mid) : null; if (m ? !(isMember(m.c, user.id) && !hiddenFor(user.id, m)) : a.uid !== user.id) return H.fail(res, 404, 'Not found.');
    let st; try { st = fs.statSync(path.join(FILES, id)); } catch { return H.fail(res, 404, 'Not found.'); }
    const inline = u.searchParams.get('inline') === '1' && a.img, size = st.size; let start = 0, end = size - 1, code = 200; const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (rg && (rg[1] || rg[2])) { if (rg[1]) { start = +rg[1]; if (rg[2]) end = Math.min(end, +rg[2]); } else start = Math.max(0, size - +rg[2]); if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); } code = 206; }
    const h = { 'Content-Type': inline ? a.type : 'application/octet-stream', 'Content-Length': end - start + 1, 'Content-Disposition': (inline ? 'inline' : 'attachment') + `; filename="${a.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(a.name)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'", 'Accept-Ranges': 'bytes' };
    if (code === 206) h['Content-Range'] = `bytes ${start}-${end}/${size}`; res.writeHead(code, h); if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(path.join(FILES, id), { start, end }); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); rs.pipe(res);
  }
  function stream(req, res, user, c) {
    load(); const set = clients.get(user.id) || new Set();
    let total = 0; for (const s of clients.values()) total += s.size;
    if (set.size >= STREAMS_PER_USER) { const old = [...set][0]; try { old.end(); } catch { } set.delete(old); }
    if (total >= MAX_STREAMS) return H.fail(res, 503, 'Messaging is busy. Try again in a minute.', 'busy');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff', Connection: 'keep-alive' });
    res.write('retry: 4000\n\n'); set.add(res); clients.set(user.id, set); lastActive.set(user.id, Date.now());
    sse(res, 'hello', hello(user.id, c)); pushPres(user.id, true);
    res.on('close', () => { set.delete(res); if (!set.size) { clients.delete(user.id); shown.delete(user.id); toAll('pres', { id: user.id, p: 'offline', note: '' }); } });
  }

  /* Handles every /api/msg/ request. user is the signed-in person (already checked for terms and blocks by the caller). */
  async function handle(req, res, u, p, c, user) {
    load(); const post = req.method === 'POST', ip = H.ipOf(req, c);
    if (req.method === 'GET' && p === '/api/msg/stream') return stream(req, res, user, c), true;
    if (req.method === 'GET' && p === '/api/msg/people') { J(res, 200, { people: people(user.id) }); return true; }
    if (req.method === 'GET' && p === '/api/msg/history') { const r = history(user.id, u.searchParams.get('c') === 'room' ? 'room' : convKey(user.id, u.searchParams.get('c') || ''), +u.searchParams.get('before') || 0, u.searchParams.get('limit')); if (r.error) H.fail(res, 403, r.error); else J(res, 200, r); return true; }
    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/api/msg/file/')) { download(req, res, u, user); return true; }
    if (!post) return false;
    if (!H.sameOrigin(req)) { H.fail(res, 403, 'Not allowed from another site.', 'permission_error'); return true; }
    if (p === '/api/msg/upload') { await upload(req, res, u, c, user); return true; }
    let b; try { b = JSON.parse((await H.readSmall(req, 16 * 1024)).toString('utf8')); } catch { H.fail(res, 400, 'Bad request.'); return true; } if (!b || typeof b !== 'object') b = {};
    if (p === '/api/msg/send') {
      const w = acc.wait('ms:' + user.id, 30, 60e3); if (w) { H.fail(res, 429, `You are sending messages too quickly. Wait ${w} seconds.`, 'rate_limit'); return true; } acc.note('ms:' + user.id, 60e3);
      touch(user.id); const r = send(user, String(b.to || ''), b.text, b.att, c); if (r.error) H.fail(res, r.code || 400, r.error); else J(res, 200, r); return true;
    }
    if (p === '/api/msg/status') { const w = acc.wait('mt:' + user.id, 20, 60e3); if (w) { H.fail(res, 429, 'Slow down.', 'rate_limit'); return true; } acc.note('mt:' + user.id, 60e3); const r = setStatus(user.id, String(b.status || ''), b.note); if (r.error) H.fail(res, 400, r.error); else J(res, 200, r); return true; }
    if (p === '/api/msg/active') { touch(user.id); J(res, 200, { ok: true }); return true; }
    if (p === '/api/msg/read') { markRead(user.id, b.c === 'room' ? 'room' : convKey(user.id, String(b.c || '')), b.id); J(res, 200, { ok: true }); return true; }
    if (p === '/api/msg/block') { const r = block(user.id, String(b.id || ''), b.on !== false); if (r.error) H.fail(res, 400, r.error); else J(res, 200, r); return true; }
    if (p === '/api/msg/delete') { const r = remove(user.id, +b.id || 0, false); if (r.error) H.fail(res, r.code, r.error); else J(res, 200, r); return true; }
    if (p === '/api/msg/report') {
      const m = msgs.get(+b.id || 0); if (!m || !isMember(m.c, user.id) || hiddenFor(user.id, m)) { H.fail(res, 404, 'Message not found.'); return true; }
      const w = acc.wait('mr:' + user.id, 10, 3600e3); if (w) { H.fail(res, 429, 'You have sent several reports. Try again later.', 'rate_limit'); return true; } acc.note('mr:' + user.id, 3600e3);
      ctx.report({ kind: 'message', uid: m.from, who: nameOf(m.from), by: user.name, q: `Message from ${nameOf(m.from)} in ${m.c === 'room' ? 'the chat room' : 'a direct message'}`, a: m.text + (m.att.length ? '\n[attachments: ' + m.att.map(a => (atts.get(a) || {}).name).filter(Boolean).join(', ') + ']' : ''), note: typeof b.note === 'string' ? b.note : '' });
      log(`${ip} (${user.name}) reported a message`); J(res, 200, { ok: true }); return true;
    }
    return false;
  }

  const timer = setInterval(() => { if (ctx.enabled()) { try { purge(ctx.days()); } catch { } } else for (const uid of [...clients.keys()]) kick(uid); }, 3600e3); if (timer.unref) timer.unref();
  return { handle, forget, kick, stats, clear, purge, touch, enabled: ctx.enabled, _internal: { msgs, atts, state, load, send, history, hello, people, convKey, presenceOf, IDLE_MS } };
};
