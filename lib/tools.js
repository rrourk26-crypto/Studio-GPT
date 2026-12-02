'use strict';
/* Phase 7: tools the model can call.
   Built-in tools (date/time, calculator, web search, fetch a page, files inside one folder, notes), your own scripts,
   and MCP servers (stdio or streamable HTTP). The model never runs anything itself: the interface asks you first. */
const fs = require('fs'), path = require('path'), cp = require('child_process'), dns = require('dns'), net = require('net'), http = require('http'), https = require('https'), zlib = require('zlib');

module.exports = function create(ctx) {
  const { ROOT, readCfg, IS_WIN } = ctx, act = ctx.act || { log() { } };
  const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
  const T = () => Object.assign({ builtin: {}, folder: '', searchUrl: '', allowLocal: false, scripts: [], mcp: [], timeout: 60 }, readCfg().tools || {});
  const clip = (s, n = 20000) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + `\n[... ${s.length - n} more characters cut off]` : s; };
  const safeName = s => String(s).replace(/[^A-Za-z0-9_\-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'tool';
  const obj = (props, req) => ({ type: 'object', properties: props || {}, required: req || [] });

  /* ---------------- safe web access ---------------- */
  const PRIV4 = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|22[4-9]\.|2[3-5]\d\.)/;
  const isPrivate = ip => { ip = String(ip).replace(/^\[|\]$/g, '').toLowerCase(); if (net.isIPv4(ip)) return PRIV4.test(ip); const m = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (m) return PRIV4.test(m[1]); return ip === '::1' || ip === '::' || /^(fe[89ab]|f[cd])/.test(ip); };
  const lookupFor = allow => (host, opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    dns.lookup(host, opts, (err, addr, fam) => {
      if (err) return cb(err);
      const list = Array.isArray(addr) ? addr.map(a => a.address) : [addr];
      if (!allow && list.some(isPrivate)) return cb(new Error('That address is on your own network. Turn on "allow local network addresses" in Settings > Tools if you want this.'));
      cb(null, addr, fam);
    });
  };
  function httpGet(url, o = {}, hops = 0) {
    return new Promise((ok, bad) => {
      let u; try { u = new URL(url); } catch { return bad(new Error('Not a valid URL.')); }
      if (!/^https?:$/.test(u.protocol)) return bad(new Error('Only http and https addresses are allowed.'));
      if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && isPrivate(u.hostname) && !o.allowLocal) return bad(new Error('That address is on your own network (blocked; see Settings > Tools).'));
      const lib = u.protocol === 'https:' ? https : http, body = o.body ? Buffer.from(o.body) : null;
      const req = lib.request(u, { method: o.method || 'GET', lookup: lookupFor(!!o.allowLocal), timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Studio GPT)', 'Accept': o.accept || 'text/html,application/json,text/plain,*/*;q=0.8', 'Accept-Encoding': 'gzip, deflate', ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': body.length } : {}), ...(o.headers || {}) } }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume(); if (hops >= 5) return bad(new Error('Too many redirects.'));
          return httpGet(new URL(res.headers.location, u).toString(), { ...o, method: res.statusCode === 307 || res.statusCode === 308 ? o.method : 'GET', body: res.statusCode === 307 || res.statusCode === 308 ? o.body : null }, hops + 1).then(ok, bad);
        }
        const enc = String(res.headers['content-encoding'] || ''), src = enc.includes('gzip') ? res.pipe(zlib.createGunzip()) : enc.includes('deflate') ? res.pipe(zlib.createInflate()) : res;
        const parts = []; let n = 0, over = false;
        src.on('data', c => { n += c.length; if (n > (o.max || 2e6)) { over = true; res.destroy(); src.destroy(); } else parts.push(c); });
        src.on('error', e => over ? 0 : bad(e)); res.on('error', e => over ? 0 : bad(e));
        const fin = () => { act.log('web', u.host, o.note || ((o.method || 'GET') + ' ' + u.toString()), body ? body.length : 0, n); ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts), url: u.toString(), cut: over }); };
        src.on('end', fin); src.on('close', () => { if (over) fin(); });
      });
      req.on('timeout', () => req.destroy(new Error('The website took too long to answer.'))); req.on('error', bad);
      if (body) req.write(body); req.end();
    });
  }
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };
  const decode = s => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => { if (e[0] === '#') { const c = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(c); } catch { return ''; } } return ENT[e.toLowerCase()] ?? m; });
  function htmlToText(h) {
    const title = (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
    h = h.replace(/<(script|style|noscript|svg|head|nav|footer|form|iframe)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
    h = h.replace(/<\/?(p|div|section|article|li|ul|ol|h[1-6]|tr|table|br|blockquote|pre)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ');
    const text = decode(h).replace(/[ \t\r\f\v\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return { title: decode(title).replace(/\s+/g, ' ').trim(), text };
  }
  function parseDdg(html) {
    const out = [], parts = html.split(/class="result__a"/).slice(1);
    for (const p of parts) {
      const href = (p.match(/href="([^"]+)"/) || [])[1]; if (!href) continue;
      const title = decode((p.match(/>([\s\S]*?)<\/a>/) || [])[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      const sn = (p.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/) || [])[1] || '';
      let url = decode(href); const m = url.match(/[?&]uddg=([^&]+)/); if (m) { try { url = decodeURIComponent(m[1]); } catch { } } else if (url.startsWith('//')) url = 'https:' + url;
      if (!/^https?:/.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue;
      out.push({ title, url, snippet: decode(sn.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() });
    }
    return out;
  }
  async function webSearch(args) {
    const q = String(args.query || '').trim(); if (!q) throw new Error('query is required');
    const n = Math.max(1, Math.min(10, parseInt(args.max_results, 10) || 5)), t = T(); let list;
    if (t.searchUrl) {
      const r = await httpGet(t.searchUrl.replace(/\/+$/, '') + '/search?format=json&q=' + encodeURIComponent(q), { allowLocal: true, accept: 'application/json', note: 'web search (your SearXNG): ' + q });
      if (r.status !== 200) throw new Error('The search server answered HTTP ' + r.status + '. SearXNG needs "json" enabled under search.formats.');
      list = (JSON.parse(r.body.toString('utf8')).results || []).map(x => ({ title: x.title, url: x.url, snippet: x.content || '' }));
    } else {
      const r = await httpGet('https://html.duckduckgo.com/html/', { method: 'POST', body: 'q=' + encodeURIComponent(q), note: 'web search (DuckDuckGo): ' + q });
      const html = r.body.toString('utf8');
      if (r.status !== 200 || /anomaly|captcha|unusual traffic/i.test(html)) throw new Error('DuckDuckGo refused the automated search (HTTP ' + r.status + '). Set the address of a SearXNG server in Settings > Tools for reliable search.');
      list = parseDdg(html);
    }
    if (!list.length) return 'No results.';
    return list.slice(0, n).map((x, i) => `${i + 1}. ${x.title}\n${x.url}\n${x.snippet}`).join('\n\n');
  }
  async function fetchUrl(args, opt) {
    const r = await httpGet(String(args.url || ''), { allowLocal: opt && 'allowLocal' in opt ? !!opt.allowLocal : T().allowLocal, max: opt && opt.max }), ct = String(r.headers['content-type'] || '');
    if (r.status >= 400) throw new Error('The website answered HTTP ' + r.status + '.');
    if (/pdf|image|audio|video|zip|octet/i.test(ct)) throw new Error('This address is a ' + (ct.split(';')[0] || 'binary') + ' file; only web pages and text can be read.');
    const raw = r.body.toString('utf8'); let text = raw, title = '';
    if (/html/i.test(ct) || /^\s*<(!doctype|html)/i.test(raw)) ({ title, text } = htmlToText(raw));
    const max = Math.max(1000, Math.min(40000, parseInt(args.max_chars, 10) || 12000));
    return (title ? title + '\n\n' : '') + clip(text, max) + (r.cut ? '\n[page was larger than 2 MB and was cut off]' : '');
  }

  /* ---------------- calculator ---------------- */
  function calc(src) {
    const toks = String(src).replace(/\*\*/g, '^').match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[a-z_][a-z0-9_]*|[-+*\/%^(),]/gi);
    if (!toks || toks.join('').length < String(src).replace(/\s+/g, '').replace(/\*\*/g, '^').length) throw new Error('Unsupported characters in the expression.');
    const F = { sqrt: Math.sqrt, abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp, floor: Math.floor, ceil: Math.ceil, round: Math.round, min: Math.min, max: Math.max, pow: Math.pow, cbrt: Math.cbrt }, C = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    let i = 0; const peek = () => toks[i], next = () => toks[i++];
    const expect = t => { if (next() !== t) throw new Error('Expected ' + t); };
    function prim() {
      const t = next(); if (t === undefined) throw new Error('Unexpected end');
      if (t === '(') { const v = add(); expect(')'); return v; }
      if (t === '-') return -pow(); if (t === '+') return pow();
      if (/^[\d.]/.test(t)) return parseFloat(t);
      const k = t.toLowerCase();
      if (peek() === '(') { next(); const a = []; if (peek() !== ')') { do a.push(add()); while (peek() === ',' && next()); } expect(')'); if (!has(F, k)) throw new Error('Unknown function ' + t); return F[k](...a); }
      if (has(C, k)) return C[k]; throw new Error('Unknown name ' + t);
    }
    function pow() { const b = prim(); if (peek() === '^') { next(); return Math.pow(b, pow()); } return b; }
    function mul() { let v = pow(); while (['*', '/', '%'].includes(peek())) { const o = next(), r = pow(); v = o === '*' ? v * r : o === '/' ? v / r : v % r; } return v; }
    function add() { let v = mul(); while (['+', '-'].includes(peek())) { const o = next(), r = mul(); v = o === '+' ? v + r : v - r; } return v; }
    const v = add(); if (i < toks.length) throw new Error('Unexpected ' + toks[i]);
    if (typeof v !== 'number') throw new Error('Not a number');
    return v;
  }

  /* ---------------- files inside one folder ---------------- */
  function sandbox(p, forWrite) {
    const folder = T().folder; if (!folder) throw new Error('No folder is set. Choose one in Settings > Tools.');
    const base = fs.realpathSync(folder), tgt = path.resolve(base, String(p || '.').replace(/^[\\/]+/, ''));
    let real = tgt; if (fs.existsSync(tgt)) real = fs.realpathSync(tgt); else if (forWrite) { const d = path.dirname(tgt); if (!fs.existsSync(d)) { const rel = path.relative(base, d); if (rel.startsWith('..')) throw new Error('Outside the allowed folder.'); } else real = path.join(fs.realpathSync(d), path.basename(tgt)); }
    if (real !== base && !real.startsWith(base + path.sep)) throw new Error('That path is outside the allowed folder.');
    return { base, full: real };
  }
  function listFiles(args) {
    const { base, full } = sandbox(args.path); const out = [], maxDepth = args.recursive ? 3 : 0;
    const walk = (d, depth) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= 300) return; if (e.name === 'node_modules' || e.name === '.git') continue;
      const f = path.join(d, e.name), rel = path.relative(base, f).replace(/\\/g, '/');
      if (e.isDirectory()) { out.push(rel + '/'); if (depth < maxDepth) walk(f, depth + 1); } else { let s = 0; try { s = fs.statSync(f).size; } catch { } out.push(`${rel}  (${s} bytes)`); } } };
    walk(full, 0); return out.length ? out.join('\n') : '(empty)';
  }
  function readFile(args) {
    const { full } = sandbox(args.path), st = fs.statSync(full); if (!st.isFile()) throw new Error('Not a file.');
    const fd = fs.openSync(full, 'r'); try {
      const head = Buffer.alloc(Math.min(4096, st.size)); fs.readSync(fd, head, 0, head.length, 0); if (head.includes(0)) throw new Error('This looks like a binary file; only text files can be read.');
      const off = Math.max(0, parseInt(args.offset, 10) || 0), len = Math.max(500, Math.min(60000, parseInt(args.max_chars, 10) || 20000)), buf = Buffer.alloc(Math.min(len * 4, Math.max(0, st.size - off)));
      fs.readSync(fd, buf, 0, buf.length, off); const txt = buf.toString('utf8').slice(0, len);
      return txt + (off + Buffer.byteLength(txt) < st.size ? `\n[... file continues; call again with offset=${off + Buffer.byteLength(txt)}]` : '');
    } finally { fs.closeSync(fd); }
  }
  function writeFile(args) {
    const { full } = sandbox(args.path, true), content = String(args.content == null ? '' : args.content); if (content.length > 1e6) throw new Error('Too large (1 MB limit).');
    fs.mkdirSync(path.dirname(full), { recursive: true }); fs[args.append ? 'appendFileSync' : 'writeFileSync'](full, content, 'utf8'); return `Wrote ${content.length} characters to ${path.relative(sandbox('.').base, full).replace(/\\/g, '/')}.`;
  }

  /* ---------------- notes (memory) ---------------- */
  const MEM = path.join(ROOT, 'memory.json');
  const memRead = () => { try { const j = JSON.parse(fs.readFileSync(MEM, 'utf8')); return Array.isArray(j.notes) ? j.notes : []; } catch { return []; } };
  const memWrite = n => fs.writeFileSync(MEM, JSON.stringify({ notes: n }, null, 1));
  const memId = () => Math.random().toString(36).slice(2, 10);

  /* ---------------- built-in registry ---------------- */
  const BUILTIN = {
    get_datetime: { desc: "Get the user's current date, time and time zone.", params: obj(), safe: true, run: async () => { const d = new Date(); return `${d.toString()}\nISO: ${d.toISOString()}\nTime zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`; } },
    calculate: { desc: 'Evaluate a math expression exactly. Supports + - * / % ^, parentheses, pi, e and functions such as sqrt, sin, cos, ln, log, round, min, max, pow.', params: obj({ expression: { type: 'string', description: 'For example: (3.5 + 2) * sqrt(16)' } }, ['expression']), safe: true, run: async a => { const v = calc(a.expression); return Number.isFinite(v) ? String(+v.toPrecision(15)) : String(v); } },
    web_search: { desc: 'Search the web. Returns titles, addresses and short snippets. Use fetch_url to read a result.', params: obj({ query: { type: 'string' }, max_results: { type: 'integer', description: '1-10, default 5' } }, ['query']), run: webSearch },
    fetch_url: { desc: 'Download a web page or text file and return its readable text.', params: obj({ url: { type: 'string' }, max_chars: { type: 'integer', description: 'Limit, default 12000' } }, ['url']), run: fetchUrl },
    list_files: { desc: 'List files and folders inside the user\'s shared folder.', params: obj({ path: { type: 'string', description: 'Folder inside the shared folder; empty for the top' }, recursive: { type: 'boolean' } }), needsFolder: true, safe: true, run: async a => listFiles(a) },
    read_file: { desc: 'Read a text file from the user\'s shared folder.', params: obj({ path: { type: 'string' }, offset: { type: 'integer', description: 'Start position in bytes for long files' }, max_chars: { type: 'integer' } }, ['path']), needsFolder: true, safe: true, run: async a => readFile(a) },
    write_file: { desc: 'Create or overwrite a text file in the user\'s shared folder (append=true adds to the end).', params: obj({ path: { type: 'string' }, content: { type: 'string' }, append: { type: 'boolean' } }, ['path', 'content']), needsFolder: true, danger: true, run: async a => writeFile(a) },
    remember: { desc: 'Save a short note about the user (a preference, a fact, an ongoing project) so you can use it in future chats. Only save things that will stay useful.', params: obj({ note: { type: 'string', description: 'One short sentence' } }, ['note']), run: async a => { const t = String(a.note || '').trim().slice(0, 400); if (!t) throw new Error('note is empty'); const n = memRead(); if (n.some(x => x.text.toLowerCase() === t.toLowerCase())) return 'Already saved.'; n.push({ id: memId(), text: t, at: Date.now() }); memWrite(n.slice(-200)); return 'Saved.'; } },
    search_documents: { desc: "Search the user's document library for passages relevant to a question. Returns excerpts with the document name.", params: obj({ query: { type: 'string' }, max_results: { type: 'integer' } }, ['query']), run: async a => { const r = await ctx.docs.search(String(a.query || ''), Math.max(1, Math.min(10, parseInt(a.max_results, 10) || 5))); return r.length ? r.map((h, i) => `[${i + 1}] ${h.doc}\n${h.text}`).join('\n\n') : 'Nothing relevant found in the library.'; } },
  };
  Object.assign(BUILTIN, {
    share_list: { desc: 'List the files in the share folder that can be downloaded. Use only when the user asks for a file or which files are available.', params: obj({ query: { type: 'string', description: 'Optional part of a file name' } }), safe: true, needsShare: true, run: async a => { const q = String(a.query || '').trim().toLowerCase(), all = ctx.share.list().filter(f => !q || f.name.toLowerCase().includes(q)); return all.length ? all.slice(0, 100).map(f => `${f.name} (${ctx.share.human(f.size)})`).join('\n') : 'No shared files' + (q ? ' match that.' : ' right now.'); } },
    share_link: { desc: 'Give the user a download link for one file in the share folder. Use only when asked. Write the returned markdown link in your answer exactly as given.', params: obj({ name: { type: 'string', description: 'Exact file name from share_list' } }, ['name']), safe: true, needsShare: true, run: async a => { const f = ctx.share.find(String(a.name || '').slice(0, 300)); if (f.file) return `Link: [${f.file.name.split('/').pop()} (${ctx.share.human(f.file.size)})](/share/${f.file.name.split('/').map(encodeURIComponent).join('/')})`; return f.many ? 'Several files match: ' + f.many.slice(0, 20).map(x => x.name).join(', ') + '. Ask which one.' : 'No such file. Files: ' + (f.all.length ? f.all.slice(0, 40).map(x => x.name).join(', ') : 'none') + '.'; } },
  });
  const DEFAULT_ON = new Set(['get_datetime', 'calculate', 'share_list', 'share_link']);

  /* ---------------- scripts ---------------- */
  function runScript(s, args) {
    return new Promise((ok, bad) => {
      if (!String(s.command || '').trim()) return bad(new Error('This script has no command.'));
      const p = cp.spawn(s.command, { shell: true, cwd: s.cwd || undefined, windowsHide: true, env: { ...process.env, TOOL_ARGS: JSON.stringify(args || {}) } });
      let out = '', err = '', done = false; const lim = x => x.length > 200000 ? x.slice(0, 200000) : x;
      const kill = setTimeout(() => { if (!done) { done = true; try { p.kill(); } catch { } bad(new Error(`The script took longer than ${s.timeout || 30} seconds and was stopped.`)); } }, (s.timeout || 30) * 1000);
      p.stdout.on('data', d => out = lim(out + d)); p.stderr.on('data', d => err = lim(err + d));
      p.on('error', e => { if (!done) { done = true; clearTimeout(kill); bad(e); } });
      p.on('close', code => { if (done) return; done = true; clearTimeout(kill); if (code !== 0) bad(new Error(`Exit code ${code}. ${clip(err || out, 2000)}`)); else ok(out.trim() || err.trim() || '(no output)'); });
      p.stdin.on('error', () => { }); p.stdin.end(JSON.stringify(args || {}));
    });
  }
  const scriptDefs = () => T().scripts.filter(s => s && s.on !== false && s.name && s.command).map(s => ({ name: 'script_' + safeName(s.name), desc: s.description || 'Custom script ' + s.name, params: obj(Object.fromEntries((s.params || []).filter(p => p.name).map(p => [p.name, { type: ['string', 'number', 'integer', 'boolean'].includes(p.type) ? p.type : 'string', description: p.description || '' }])), (s.params || []).filter(p => p.name && p.required).map(p => p.name)), script: s }));

  /* ---------------- MCP client ---------------- */
  const PROTO = '2025-06-18';
  class Mcp {
    constructor(def) { this.def = def; this.state = 'idle'; this.err = ''; this.tools = []; this.seq = 1; this.pending = new Map(); this.sig = JSON.stringify(def); this.starting = null; this.errTail = ''; this.session = ''; this.info = ''; }
    start() { if (this.starting) return this.starting; this.state = 'starting'; this.err = ''; return this.starting = (async () => {
      try {
        if (this.def.type === 'http') { if (!/^https?:\/\//.test(this.def.url || '')) throw new Error('Enter the full http(s) address of the server.'); } else await this.spawn();
        const r = await this.rpc('initialize', { protocolVersion: PROTO, capabilities: {}, clientInfo: { name: 'Studio GPT', version: '1' } }, 120000);
        this.info = (r.serverInfo && r.serverInfo.name) || ''; this.proto = r.protocolVersion || PROTO;
        await this.notify('notifications/initialized');
        await this.refresh(); this.state = 'ready';
      } catch (e) { this.state = 'error'; this.err = e.message + (this.errTail ? ' | ' + this.errTail.trim().slice(-300) : ''); this.stop(true); }
      finally { this.starting = null; }
    })(); }
    async refresh() { const all = []; let cursor; for (let i = 0; i < 20; i++) { const r = await this.rpc('tools/list', cursor ? { cursor } : {}, 30000); all.push(...(r.tools || [])); cursor = r.nextCursor; if (!cursor) break; } this.tools = all; }
    spawn() {
      return new Promise((ok, bad) => {
        const d = this.def; if (!String(d.command || '').trim()) return bad(new Error('Enter the command that starts the server.'));
        const q = a => IS_WIN && /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a, args = Array.isArray(d.args) ? d.args : String(d.args || '').match(/"[^"]*"|\S+/g)?.map(x => x.replace(/^"|"$/g, '')) || [];
        const env = { ...process.env, ...(d.env || {}) };
        const p = IS_WIN ? cp.spawn([q(d.command), ...args.map(q)].join(' '), { shell: true, env, windowsHide: true, cwd: d.cwd || undefined }) : cp.spawn(d.command, args, { env, cwd: d.cwd || undefined });
        this.proc = p; let buf = ''; let spawned = false;
        p.on('error', e => { if (!spawned) bad(new Error('Could not start: ' + e.message)); else this.fail(e.message); }); p.on('spawn', () => { spawned = true; ok(); });
        p.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) try { this.onMsg(JSON.parse(line)); } catch { } } });
        p.stderr.on('data', c => { this.errTail = (this.errTail + c).slice(-1500); });
        p.on('close', code => { if (this.proc === p) { this.proc = null; this.fail('The server stopped (exit code ' + code + ').'); } });
        p.stdin.on('error', () => { });
      });
    }
    fail(m) { for (const [, w] of this.pending) { clearTimeout(w.t); w.bad(new Error(m)); } this.pending.clear(); if (this.state === 'ready') { this.state = 'error'; this.err = m + (this.errTail ? ' | ' + this.errTail.trim().slice(-200) : ''); } }
    onMsg(m) {
      if (m.id !== undefined && (m.result !== undefined || m.error) && this.pending.has(m.id)) { const w = this.pending.get(m.id); this.pending.delete(m.id); clearTimeout(w.t); return m.error ? w.bad(new Error(m.error.message || 'MCP error')) : w.ok(m.result || {}); }
      if (m.method === 'notifications/tools/list_changed') { this.dirty = true; return; }
      if (m.id !== undefined && m.method) this.send({ jsonrpc: '2.0', id: m.id, ...(m.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Not supported by this client' } }) });
    }
    send(m) { if (this.def.type === 'http') return this.post(m); if (!this.proc) return Promise.reject(new Error('Server is not running.')); this.proc.stdin.write(JSON.stringify(m) + '\n'); return Promise.resolve(); }
    async post(m, wantId) {
      const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(this.def.headers || {}) }; if (this.session) h['Mcp-Session-Id'] = this.session; if (this.proto) h['MCP-Protocol-Version'] = this.proto;
      const bodyStr = JSON.stringify(m); act.log('mcp', hostOf(this.def.url), (this.def.name || 'MCP') + ': ' + m.method + (m.params && m.params.name ? ' ' + m.params.name : ''), bodyStr.length);
      const r = await fetch(this.def.url, { method: 'POST', headers: h, body: bodyStr, signal: AbortSignal.timeout(120000) });
      const sid = r.headers.get('mcp-session-id'); if (sid) this.session = sid;
      if (r.status === 202 || r.status === 204) { await r.arrayBuffer(); return; }
      if (!r.ok) { const t = await r.text(); throw new Error(`HTTP ${r.status}: ${t.slice(0, 200)}`); }
      const ct = r.headers.get('content-type') || '';
      if (ct.includes('text/event-stream')) { const rd = r.body.getReader(), dec = new TextDecoder(); let b = ''; for (;;) { const { done, value } = await rd.read(); if (done) break; b += dec.decode(value, { stream: true }); let i; while ((i = b.indexOf('\n\n')) >= 0) { const ev = b.slice(0, i); b = b.slice(i + 2); const data = ev.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join(''); if (data) try { this.onMsg(JSON.parse(data)); } catch { } } if (wantId !== undefined && !this.pending.has(wantId)) { try { rd.cancel(); } catch { } break; } } }
      else { const j = await r.json(); (Array.isArray(j) ? j : [j]).forEach(x => this.onMsg(x)); }
    }
    rpc(method, params, timeout = 120000) {
      const id = this.seq++;
      return new Promise((ok, bad) => {
        const t = setTimeout(() => { this.pending.delete(id); bad(new Error(`${method} timed out after ${Math.round(timeout / 1000)} s.`)); }, timeout);
        this.pending.set(id, { ok, bad, t });
        const sent = this.def.type === 'http' ? this.post({ jsonrpc: '2.0', id, method, params }, id) : this.send({ jsonrpc: '2.0', id, method, params });
        sent.then(() => { if (this.def.type === 'http' && this.pending.has(id)) { clearTimeout(t); this.pending.delete(id); bad(new Error('The server sent no answer.')); } }, e => { if (this.pending.has(id)) { clearTimeout(t); this.pending.delete(id); bad(e); } });
      });
    }
    notify(method, params) { return this.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }).catch(() => { }); }
    async call(name, args) {
      if (this.state !== 'ready') { await this.start(); if (this.state !== 'ready') throw new Error('MCP server not available: ' + this.err); }
      if (this.dirty) { this.dirty = false; await this.refresh().catch(() => { }); }
      return this.rpc('tools/call', { name, arguments: args || {} }, Math.max(10, T().timeout) * 1000);
    }
    stop(keepErr) { const p = this.proc; this.proc = null; if (p) { try { p.stdin.end(); } catch { } setTimeout(() => { try { p.kill(); } catch { } }, 400); } if (this.def.type === 'http' && this.session) { fetch(this.def.url, { method: 'DELETE', headers: { 'Mcp-Session-Id': this.session, ...(this.def.headers || {}) } }).catch(() => { }); } this.session = ''; if (!keepErr) { this.state = 'idle'; this.tools = []; } }
  }
  const conns = new Map();
  function syncMcp() {                              // match running connections to the saved list
    const defs = T().mcp.filter(d => d && d.id && d.on !== false);
    for (const [id, c] of conns) { const d = defs.find(x => x.id === id); if (!d || JSON.stringify(d) !== c.sig) { c.stop(); conns.delete(id); } }
    for (const d of defs) if (!conns.has(d.id)) conns.set(d.id, new Mcp(d));
  }
  const mcpText = r => {
    const parts = [], images = [];
    for (const c of r.content || []) {
      if (c.type === 'text') parts.push(c.text); else if (c.type === 'image' && c.data) { parts.push(`[image: ${c.mimeType || 'image'}]`); if (c.data.length < 3e6) images.push(`data:${c.mimeType || 'image/png'};base64,${c.data}`); }
      else if (c.type === 'resource' && c.resource) parts.push(c.resource.text != null ? c.resource.text : `[resource ${c.resource.uri}]`); else if (c.type === 'resource_link') parts.push(`[link: ${c.uri}]`); else if (c.type === 'audio') parts.push('[audio omitted]');
    }
    if (!parts.length && r.structuredContent) parts.push(JSON.stringify(r.structuredContent, null, 1));
    return { text: parts.join('\n') || '(no output)', images, isError: !!r.isError };
  };

  /* ---------------- registry ---------------- */
  const egressOf = name => name === 'web_search' ? 'Sends your search text to ' + (T().searchUrl ? hostOf(T().searchUrl) : 'DuckDuckGo (html.duckduckgo.com)') : name === 'fetch_url' ? 'Contacts the website in the address (the address is visible to that site)' : 'Stays on this PC';
  let reg = new Map();
  async function listTools(wait) {
    const t = T(), out = []; reg = new Map(); syncMcp();
    for (const [name, b] of Object.entries(BUILTIN)) {
      const on = t.builtin[name] ? t.builtin[name].on !== false : DEFAULT_ON.has(name);
      if (!on || (b.needsFolder && !t.folder)) continue;
      if (name === 'search_documents' && !(await ctx.docs.count())) continue;
      if (b.needsShare && !(ctx.share && ctx.share.list().length)) continue;       // nothing in the share folder: no extra tools, no extra prompt
      out.push({ name, description: b.desc, parameters: b.params, source: 'built-in', safe: !!b.safe, danger: !!b.danger, egress: egressOf(name) }); reg.set(name, { run: b.run });
    }
    for (const s of scriptDefs()) { out.push({ name: s.name, description: s.desc, parameters: s.params, source: 'script', danger: true, egress: 'Runs a program on this PC. The program can use the network.' }); reg.set(s.name, { run: a => runScript(s.script, a) }); }
    const starts = [...conns.values()].filter(c => c.state === 'idle' || c.state === 'starting' ? (c.start(), true) : false);
    if (wait && starts.length) await Promise.race([Promise.all(starts.map(c => c.starting || Promise.resolve())), new Promise(r => setTimeout(r, 90000))]);
    const used = new Set(out.map(x => x.name));
    for (const c of conns.values()) {
      if (c.state !== 'ready') continue; const pre = 'mcp_' + safeName(c.def.name || c.def.id);
      for (const tl of c.tools) {
        let nm = (pre + '__' + safeName(tl.name)).slice(0, 64), k = 2; while (used.has(nm)) nm = nm.slice(0, 60) + '_' + k++; used.add(nm);
        out.push({ name: nm, description: (tl.description || tl.title || tl.name).slice(0, 1500), parameters: tl.inputSchema && tl.inputSchema.type ? tl.inputSchema : obj(), source: 'MCP: ' + (c.def.name || c.def.id), readOnly: !!(tl.annotations && tl.annotations.readOnlyHint), egress: c.def.type === 'http' ? 'Sends the arguments to ' + hostOf(c.def.url) : 'Runs a local program. It can use the network.' });
        reg.set(nm, { mcp: c, tool: tl.name });
      }
    }
    return out;
  }
  async function callTool(name, args) {
    if (!reg.has(name)) await listTools(true);
    const e = reg.get(name); if (!e) throw new Error('Unknown tool ' + name);
    act.log('tool', '', name + ' ' + JSON.stringify(args || {}).slice(0, 220));
    if (e.mcp) { const r = mcpText(await e.mcp.call(e.tool, args)); return { text: clip(r.text), images: r.images, isError: r.isError }; }
    return { text: clip(await e.run(args || {})), images: [], isError: false };
  }
  const mcpState = () => [...conns.values()].map(c => ({ id: c.def.id, name: c.def.name, state: c.state, error: c.err }));
  const mcpStatus = () => { syncMcp(); return [...conns.values()].map(c => ({ id: c.def.id, name: c.def.name, state: c.state, error: c.err, tools: c.tools.map(t => t.name), server: c.info })); };

  async function handle(p, req, res, h) {
    const { json, readJson } = h;
    if (p === '/api/tools/list') { const b = await readJson(req); return json(res, { tools: await listTools(!!b.wait) }); }
    if (p === '/api/tools/call') {
      const b = await readJson(req);
      try { const r = await callTool(String(b.name || ''), b.args || {}); return json(res, { ok: true, ...r }); } catch (e) { return json(res, { ok: false, text: 'Error: ' + (e.code === 'ENOENT' ? 'File or folder not found.' : e.code === 'EACCES' ? 'Permission denied.' : e.message), images: [], isError: true }); }
    }
    if (p === '/api/mcp/status') return json(res, { servers: mcpStatus() });
    if (p === '/api/mcp/connect') { const b = await readJson(req); syncMcp(); const c = conns.get(b.id); if (!c) return json(res, { error: 'Turn the server on and save first.' }); if (c.state === 'error' || c.state === 'ready') { c.stop(); c.state = 'idle'; } await c.start(); return json(res, { servers: mcpStatus() }); }
    if (p === '/api/mcp/stop') { const b = await readJson(req); const c = conns.get(b.id); if (c) c.stop(); return json(res, { servers: mcpStatus() }); }
    if (p === '/api/memory') {
      const b = await readJson(req);
      if (b.op === 'add') { const t = String(b.text || '').trim().slice(0, 400); if (t) { const n = memRead(); n.push({ id: memId(), text: t, at: Date.now() }); memWrite(n.slice(-200)); } }
      else if (b.op === 'edit') { const n = memRead(), x = n.find(y => y.id === b.id); if (x && String(b.text || '').trim()) { x.text = String(b.text).trim().slice(0, 400); memWrite(n); } }
      else if (b.op === 'delete') memWrite(memRead().filter(x => x.id !== b.id)); else if (b.op === 'clear') memWrite([]);
      return json(res, { notes: memRead() });
    }
    return false;
  }
  /* For the public chat page: just search and read pages, never the local network, whatever Settings > Tools says */
  const web = { search: webSearch, fetch: a => fetchUrl(a, { allowLocal: false, max: 1.5e6 }) };
  return { web, handle, mcpState, stopAll: () => { for (const c of conns.values()) c.stop(); }, syncMcp, _t: { calc, parseDdg, htmlToText, isPrivate, httpGet, sandbox, Mcp } };
};
