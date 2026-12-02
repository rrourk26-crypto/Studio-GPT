'use strict';
/* A self-signed HTTPS certificate made with Node's own crypto (no OpenSSL needed): RSA 2048, SHA-256, valid for this PC's names and addresses. */
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const len = n => n < 128 ? Buffer.from([n]) : (n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const tlv = (tag, ...c) => { const b = Buffer.concat(c); return Buffer.concat([Buffer.from([tag]), len(b.length), b]); };
const seq = (...c) => tlv(0x30, ...c), set = (...c) => tlv(0x31, ...c), octet = b => tlv(0x04, b), utf8 = s => tlv(0x0c, Buffer.from(s));
const int = b => { b = Buffer.from(b); if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); return tlv(0x02, b); };
const oid = s => { const p = s.split('.').map(Number), o = [p[0] * 40 + p[1]]; for (const n of p.slice(2)) { const t = []; let v = n; t.unshift(v & 127); while ((v >>= 7)) t.unshift((v & 127) | 128); o.push(...t); } return tlv(0x06, Buffer.from(o)); };
const utc = d => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const bool = v => tlv(0x01, Buffer.from([v ? 255 : 0]));
const ext = (o, critical, val) => seq(oid(o), ...(critical ? [bool(true)] : []), octet(val));
const SHA256RSA = seq(oid('1.2.840.113549.1.1.11'), Buffer.from([5, 0]));

function names() {          // everything this PC can be reached by
  const dns = new Set(['localhost', os.hostname()]), ips = new Set(['127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.add(a.address);
  return { dns: [...dns].filter(Boolean), ips: [...ips] };
}
function make(n) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; if (!serial[0]) serial[0] = 1;
  const nm = seq(set(seq(oid('2.5.4.3'), utf8('Studio GPT local API')))), now = new Date(Date.now() - 3600e3), end = new Date(Date.now() + 825 * 864e5);
  const san = seq(...n.dns.map(d => tlv(0x82, Buffer.from(d))), ...n.ips.map(ip => tlv(0x87, Buffer.from(ip.split('.').map(Number)))));
  const exts = tlv(0xa3, seq(ext('2.5.29.17', false, san), ext('2.5.29.19', true, seq()), ext('2.5.29.15', true, Buffer.from([3, 2, 5, 0xa0])), ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1')))));
  const tbs = seq(tlv(0xa0, int(Buffer.from([2]))), int(serial), SHA256RSA, nm, seq(utc(now), utc(end)), nm, publicKey.export({ type: 'spki', format: 'der' }), exts);
  const sig = crypto.sign('sha256', tbs, privateKey), cert = seq(tbs, SHA256RSA, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const pem = (t, b) => `-----BEGIN ${t}-----\n${b.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END ${t}-----\n`;
  return { cert: pem('CERTIFICATE', cert), key: privateKey.export({ type: 'pkcs8', format: 'pem' }), der: cert, names: n, notAfter: end.getTime() };
}
module.exports = function create(ROOT) {
  const DIR = path.join(ROOT, 'tls'), CF = path.join(DIR, 'cert.pem'), KF = path.join(DIR, 'key.pem'), MF = path.join(DIR, 'meta.json');
  const fp = pem => new crypto.X509Certificate(pem).fingerprint256;
  return {
    ensure() {          // reuse the saved certificate unless it is about to expire or this PC's addresses changed
      const n = names(); try {
        const meta = JSON.parse(fs.readFileSync(MF, 'utf8')), same = JSON.stringify(meta.names) === JSON.stringify(n);
        if (same && meta.notAfter - Date.now() > 30 * 864e5) return { cert: fs.readFileSync(CF, 'utf8'), key: fs.readFileSync(KF, 'utf8'), fingerprint: fp(fs.readFileSync(CF, 'utf8')), notAfter: meta.notAfter, names: n, generated: false };
      } catch { }
      const m = make(n); fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(CF, m.cert); fs.writeFileSync(KF, m.key, { mode: 0o600 }); fs.writeFileSync(MF, JSON.stringify({ names: n, notAfter: m.notAfter }));
      return { cert: m.cert, key: m.key, fingerprint: fp(m.cert), notAfter: m.notAfter, names: n, generated: true };
    },
    fromFiles(certPath, keyPath) { const cert = fs.readFileSync(certPath, 'utf8'), key = fs.readFileSync(keyPath, 'utf8'); const x = new crypto.X509Certificate(cert); return { cert, key, fingerprint: x.fingerprint256, notAfter: new Date(x.validTo).getTime(), names: { dns: [x.subject.replace(/^CN=/, '')], ips: [] }, generated: false }; },
    names, _make: make,
  };
};
