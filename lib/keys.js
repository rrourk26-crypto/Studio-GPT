'use strict';
/* Named API keys for the network API. Only a hash of each key is stored, so a key can be shown once when it is made. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
module.exports = function create(ROOT) {
  const FILE = path.join(ROOT, 'apikeys.json'); let db = null, dirty = false;
  const load = () => { if (db) return db; try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { db = { keys: [] }; } if (!Array.isArray(db.keys)) db.keys = []; return db; };
  const save = () => { dirty = false; try { fs.writeFileSync(FILE, JSON.stringify(db, null, 1)); } catch { } };
  const hash = s => crypto.createHash('sha256').update(String(s)).digest();
  const timer = setInterval(() => { if (dirty) save(); }, 20000); if (timer.unref) timer.unref();
  return {
    count: () => load().keys.length,
    list: () => load().keys.map(k => ({ id: k.id, name: k.name, prefix: k.prefix, created: k.created, lastUsed: k.lastUsed || 0, uses: k.uses || 0 })),
    create(name) {
      const secret = 'ap-' + crypto.randomBytes(24).toString('base64url'), k = { id: crypto.randomBytes(6).toString('hex'), name: String(name || 'API key').trim().slice(0, 60) || 'API key', prefix: secret.slice(0, 7) + '...', hash: hash(secret).toString('hex'), created: Date.now(), lastUsed: 0, uses: 0 };
      load().keys.push(k); save(); return { secret, key: { id: k.id, name: k.name, prefix: k.prefix, created: k.created } };
    },
    revoke(id) { const d = load(), n = d.keys.length; d.keys = d.keys.filter(k => k.id !== id); if (d.keys.length !== n) save(); },
    check(token) {                                              // -> the key entry or null (constant-time comparison)
      if (!token) return null; const h = hash(token); let hit = null;
      for (const k of load().keys) { const b = Buffer.from(k.hash, 'hex'); if (b.length === h.length && crypto.timingSafeEqual(b, h)) hit = k; }
      if (hit) { hit.lastUsed = Date.now(); hit.uses = (hit.uses || 0) + 1; dirty = true; } return hit;
    },
    flush: () => { if (dirty) save(); }, reload: () => { db = null; dirty = false; },
  };
};
