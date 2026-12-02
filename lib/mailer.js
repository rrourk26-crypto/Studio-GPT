'use strict';
/* A small SMTP client with no outside packages, used to send password-reset and email-verification codes.
   Works with Gmail (an "app password", port 465 with SSL or port 587 with STARTTLS), Outlook, and any ordinary mail server.
   Only plain-text mail to one recipient. Nothing is queued or stored: it either goes or it fails with a plain explanation. */
const net = require('net'), tls = require('tls'), crypto = require('crypto');

const ADDR_RE = /^[^\s@<>"',;:()\[\]\\]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const okAddr = a => typeof a === 'string' && a.length <= 120 && ADDR_RE.test(a);
const clean = s => String(s == null ? '' : s).replace(/[\r\n\u0000]+/g, ' ').trim();          // nothing a person typed can add a header line
const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const word = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64(s) + '?=';                // RFC 2047 for non-ASCII headers
const fold = s => s.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');

function friendly(e, host, port) {
  const m = String((e && e.message) || e), code = e && e.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Could not find the mail server "${host}". Check the address.`;
  if (code === 'ECONNREFUSED') return `The mail server ${host} refused the connection on port ${port}. Check the port and the connection type.`;
  if (code === 'ETIMEDOUT' || /timed out|timeout/i.test(m)) return `The mail server ${host} did not answer in time.`;
  if (/CERT|self.signed|certificate|hostname/i.test(m) || /CERT/.test(String(code))) return `The mail server's security certificate was not accepted (${clean(m).slice(0, 100)}).`;
  if (/wrong version number|ssl3_get_record|EPROTO/i.test(m + code)) return `The mail server did not speak SSL on port ${port}. Try the other connection type (SSL is usually port 465, STARTTLS port 587).`;
  if (e && e.smtp === 535 || /^535|534|authentication/i.test(m)) return 'The mail server refused the username or password. With Gmail you need an App Password (Google Account > Security > App passwords), not your normal password.';
  if (e && e.smtp) return 'The mail server said: ' + clean(m).slice(0, 160);
  return clean(m).slice(0, 160) || 'The email could not be sent.';
}

module.exports = function create(ctx = {}) {
  const tlsExtra = ctx.tlsOptions || {}, TOTAL = ctx.timeout || 25000;

  /* cfg: {host, port, secure: 'ssl'|'starttls'|'none', user, pass, from, fromName}  msg: {to, subject, text} */
  function send(cfg, msg) {
    return new Promise((ok, bad) => {
      const host = clean(cfg.host), port = +cfg.port || 465, secure = ['ssl', 'starttls', 'none'].includes(cfg.secure) ? cfg.secure : 'ssl';
      const from = clean(cfg.from || cfg.user), to = clean(msg.to);
      if (!host) return bad(new Error('No mail server is set.'));
      if (!okAddr(from)) return bad(new Error('The "from" email address is not valid.'));
      if (!okAddr(to)) return bad(new Error('The recipient address is not valid.'));
      let sock = null, finished = false, buf = '', replies = [], waiters = [], cur = [], timer = null;
      const done = (err, val) => { if (finished) return; finished = true; clearTimeout(timer); try { sock && sock.destroy(); } catch { } err ? bad(Object.assign(new Error(friendly(err, host, port)), { raw: err })) : ok(val); };
      timer = setTimeout(() => done(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), TOTAL);
      const feed = d => {
        buf += d; if (buf.length > 60000) return done(new Error('The mail server sent too much data.'));
        let i; while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); cur.push(line);
          if (/^\d{3}(?: |$)/.test(line)) { const r = { code: +line.slice(0, 3), lines: cur }; cur = []; const w = waiters.shift(); if (w) w(r); else replies.push(r); }
        }
      };
      const read = () => new Promise(res => { const r = replies.shift(); if (r) res(r); else waiters.push(res); });
      const write = s => { try { sock.write(s); } catch (e) { done(e); } };
      const expect = async (want, what) => { const r = await read(); if (!want.includes(r.code)) throw Object.assign(new Error(r.lines.join(' ').slice(0, 200) || ('unexpected reply ' + r.code)), { smtp: r.code, what }); return r; };
      const cmd = async (line, want) => { write(line + '\r\n'); return expect(want, line.split(' ')[0]); };
      const attach = s => { sock = s; s.on('data', d => feed(d.toString('utf8'))); s.on('error', e => done(e)); s.on('close', () => { if (!finished) done(new Error('The mail server closed the connection.')); }); s.setTimeout(TOTAL, () => done(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }))); };

      const nm = clean(cfg.fromName).replace(/["\\]/g, ''), fromHdr = nm ? (/^[\x20-\x7e]*$/.test(nm) ? '"' + nm + '"' : word(nm)) + ' <' + from + '>' : from;
      const body = [
        'From: ' + fromHdr,
        'To: ' + to,
        'Subject: ' + word(clean(msg.subject).slice(0, 200)),
        'Date: ' + new Date().toUTCString().replace('GMT', '+0000'),
        'Message-ID: <' + crypto.randomBytes(12).toString('hex') + '@' + (from.split('@')[1] || 'localhost') + '>',
        'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', 'Auto-Submitted: auto-generated', 'X-Auto-Response-Suppress: All',
        '', fold(b64(String(msg.text || '').replace(/\r?\n/g, '\r\n'))),
      ].join('\r\n');

      (async () => {
        const connected = new Promise((res, rej) => {
          if (secure === 'ssl') { const s = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, ...tlsExtra }, () => res(s)); s.on('error', rej); attach(s); }
          else { const s = net.connect({ host, port }, () => res(s)); s.on('error', rej); attach(s); }
        });
        await connected; await expect([220], 'greeting');
        let ehlo = await cmd('EHLO localhost', [250]);
        if (secure === 'starttls') {
          if (!ehlo.lines.some(l => /STARTTLS/i.test(l))) throw new Error('This mail server does not offer STARTTLS. Choose another connection type.');
          await cmd('STARTTLS', [220]);
          sock.removeAllListeners('data'); sock.removeAllListeners('close'); sock.removeAllListeners('error'); buf = ''; replies = []; waiters = []; cur = [];
          const raw = sock; sock = null;
          await new Promise((res, rej) => { const s = tls.connect({ socket: raw, servername: net.isIP(host) ? undefined : host, ...tlsExtra }, () => res()); attach(s); s.on('error', rej); });
          ehlo = await cmd('EHLO localhost', [250]);
        }
        if (cfg.user) {
          const caps = ehlo.lines.join(' ').toUpperCase();
          if (secure === 'none' && !/127\.0\.0\.1|localhost|::1/.test(host) && !ctx.allowPlainAuth) throw new Error('Signing in over an unencrypted connection is not allowed. Choose SSL or STARTTLS.');
          if (/AUTH[^\n]*PLAIN/.test(caps) || !/AUTH/.test(caps)) await cmd('AUTH PLAIN ' + b64('\u0000' + cfg.user + '\u0000' + (cfg.pass || '')), [235]);
          else { await cmd('AUTH LOGIN', [334]); await cmd(b64(cfg.user), [334]); await cmd(b64(cfg.pass || ''), [235]); }
        }
        await cmd('MAIL FROM:<' + from + '>', [250]);
        await cmd('RCPT TO:<' + to + '>', [250, 251]);
        await cmd('DATA', [354]);
        write(body.replace(/^\./gm, '..') + '\r\n.\r\n'); await expect([250], 'message');
        try { write('QUIT\r\n'); } catch { }
        done(null, { ok: true });
      })().catch(e => done(e));
    });
  }
  return { send, okAddr, friendly };
};
