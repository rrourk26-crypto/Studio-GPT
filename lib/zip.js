'use strict';
/* Zip reading and writing without any library. Reading rejects unsafe paths and oversized entries; writing is used for backups. */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { pipeline } = require('stream/promises'), { Transform } = require('stream');

/* reads the zip directory, then unpacks entry by entry */
async function unzipTo(zip, dest, onBytes, canceled) {
  const fd = await fs.promises.open(zip, 'r');
  try {
    const size = (await fd.stat()).size, tl = Math.min(size, 65557), tail = Buffer.alloc(tl); await fd.read(tail, 0, tl, size - tl);
    let e = -1; for (let i = tl - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('The download is not a valid zip file.');
    const count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOff === 0xFFFFFFFF) throw new Error('This zip uses the zip64 format, which Studio GPT cannot unpack.');
    if (count > 5000 || cdSize > 8e6) throw new Error('The zip has too many files.');
    const cd = Buffer.alloc(cdSize); await fd.read(cd, 0, cdSize, cdOff);
    const ents = []; let p = 0, total = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip directory is damaged.');
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), nl = cd.readUInt16LE(p + 28), el = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32), off = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + el + cl;
      if (flags & 1) throw new Error('The zip is encrypted.');
      ents.push({ name, method, csize, usize, off }); total += usize;
    }
    if (total > 8e9) throw new Error('The zip is unreasonably large.');
    const root = path.resolve(dest);
    for (const en of ents) {
      if (canceled()) throw new Error('canceled');
      const segs = en.name.replace(/\\/g, '/').split('/').filter(x => x && x !== '.');
      if (!segs.length) continue;
      if (en.name.startsWith('/') || en.name.startsWith('\\') || segs.some(x => x === '..' || /[:*?"<>|\u0000]/.test(x))) throw new Error('Unsafe file name in the archive: ' + en.name);
      const out = path.resolve(root, ...segs); if (!out.startsWith(root + path.sep)) throw new Error('Unsafe file name in the archive: ' + en.name);
      if (/[\\/]$/.test(en.name)) { fs.mkdirSync(out, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(out), { recursive: true });
      if (!en.csize) { fs.writeFileSync(out, ''); continue; }
      const lh = Buffer.alloc(30); await fd.read(lh, 0, 30, en.off);
      if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error('The zip is damaged (bad file header).');
      const start = en.off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
      if (en.method !== 0 && en.method !== 8) throw new Error('The zip uses an unsupported compression method.');
      let written = 0;
      const limiter = new Transform({ transform(c, _e, cb) { written += c.length; if (written > en.usize) return cb(new Error('A file in the archive is larger than it claims.')); onBytes(c.length); cb(null, c); } });
      const chain = [fs.createReadStream(zip, { start, end: start + en.csize - 1 })]; if (en.method === 8) chain.push(zlib.createInflateRaw());
      await pipeline(...chain, limiter, fs.createWriteStream(out));
    }
  } finally { await fd.close(); }
}

/* ---------------- writing ---------------- */
let CRC = null;
function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf) >>> 0;
  if (!CRC) { CRC = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } }
  let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0;
}
const dos = t => { const d = new Date(t); return [((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, (((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF]; };
/* entries: [{ name, file } | { name, data }] */
function zipWrite(dest, entries) {
  const fd = fs.openSync(dest, 'w'); let off = 0; const central = [];
  const put = b => { fs.writeSync(fd, b); off += b.length; };
  try {
    for (const e of entries) {
      const data = e.data != null ? Buffer.from(e.data) : fs.readFileSync(e.file), crc = crc32(data), small = data.length < 64, comp = small ? data : zlib.deflateRawSync(data), method = small ? 0 : 8;
      if (data.length > 0xFFFFFFF0 || off > 0xFFFFFFF0) throw new Error('Too large for a zip file.');
      const name = Buffer.from(String(e.name).replace(/\\/g, '/')), [tm, dt] = dos(e.mtime || Date.now()), h = Buffer.alloc(30);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(method, 8); h.writeUInt16LE(tm, 10); h.writeUInt16LE(dt, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
      central.push({ name, method, tm, dt, crc, csize: comp.length, usize: data.length, off }); put(h); put(name); put(comp);
    }
    const cdStart = off;
    for (const c of central) {
      const h = Buffer.alloc(46); h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(c.method, 10); h.writeUInt16LE(c.tm, 12); h.writeUInt16LE(c.dt, 14); h.writeUInt32LE(c.crc, 16); h.writeUInt32LE(c.csize, 20); h.writeUInt32LE(c.usize, 24); h.writeUInt16LE(c.name.length, 28); h.writeUInt32LE(c.off, 42);
      put(h); put(c.name);
    }
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10); end.writeUInt32LE(off - cdStart, 12); end.writeUInt32LE(cdStart, 16); put(end);
  } finally { fs.closeSync(fd); }
}
module.exports = { unzipTo, zipWrite, crc32 };
