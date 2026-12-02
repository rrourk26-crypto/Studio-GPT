'use strict';
/* A plain record of everything Studio GPT sends off this PC (or hands to a tool), so you can check it. Kept in memory and in activity.log. */
const fs = require('fs'), path = require('path');
module.exports = function create(ROOT) {
  const FILE = path.join(ROOT, 'activity.log'); let items = [];
  try { items = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).slice(-300).map(l => JSON.parse(l)); } catch { }
  const rotate = () => { try { if (fs.statSync(FILE).size > 600000) fs.writeFileSync(FILE, items.slice(-200).map(x => JSON.stringify(x)).join('\n') + '\n'); } catch { } };
  return {
    log(kind, host, detail, sent, recv) {
      const e = { t: Date.now(), kind, host: String(host || ''), detail: String(detail || '').slice(0, 300), sent: sent || 0, recv: recv || 0 };
      items.push(e); if (items.length > 500) items.shift(); try { fs.appendFileSync(FILE, JSON.stringify(e) + '\n'); rotate(); } catch { } return e;
    },
    list: n => items.slice(-(n || 200)).reverse(),
    summary() { const by = {}; for (const e of items) { if (!e.host) continue; const b = by[e.host] || (by[e.host] = { host: e.host, n: 0, sent: 0, recv: 0, last: 0 }); b.n++; b.sent += e.sent; b.recv += e.recv; b.last = Math.max(b.last, e.t); } return Object.values(by).sort((a, b) => b.last - a.last); },
    clear() { items = []; try { fs.writeFileSync(FILE, ''); } catch { } },
  };
};
