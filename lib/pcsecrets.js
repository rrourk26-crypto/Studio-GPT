'use strict';
/* Secrets for the public chat page: the email account password and the CAPTCHA secret key.
   They are kept in their own file (public-secrets.json, owner-only permissions) and NOT in config.json, so ordinary settings backups,
   the diagnostics report and the Settings page never carry them. The file is only included in a backup when you tick "include sign-in details". */
const fs = require('fs'), path = require('path');
module.exports = function create(ROOT) {
  const FILE = path.join(ROOT, 'public-secrets.json'); let cache = null;
  const load = () => { if (cache) return cache; try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { cache = {}; } if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {}; return cache; };
  const KEYS = ['smtpPass', 'turnstileSecret'];
  /* patch: a string sets a value, null removes it, a missing key leaves it alone */
  function set(patch) {
    const o = { ...load() };
    for (const k of KEYS) { if (!(k in patch)) continue; const v = patch[k]; if (v === null || v === '') delete o[k]; else if (typeof v === 'string') o[k] = v.slice(0, 500); }
    const tmp = FILE + '.tmp'; fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(tmp, FILE); cache = o;
  }
  const status = () => { const o = load(); return { smtpPass: !!o.smtpPass, turnstileSecret: !!o.turnstileSecret }; };
  return { get: () => load(), set, status, reload: () => { cache = null; }, _file: FILE };
};
