'use strict';
/* Phase 7: chat with documents.
   Text comes from the interface (it already reads PDF / Word / Excel / PowerPoint / text). It is cut into passages and stored in
   <data>/library. Search is keyword ranking (BM25) and, when an embedding model is chosen, meaning-based ranking from a small
   second llama-server; the two rankings are merged. */
const fs = require('fs'), path = require('path'), http = require('http'), cp = require('child_process');

module.exports = function create(ctx) {
  const { ROOT, readCfg, IS_WIN } = ctx;
  const DIR = path.join(ROOT, 'library'), INDEX = path.join(DIR, 'index.json');
  const D = () => Object.assign({ embedModel: '', gpu: false, topK: 5 }, readCfg().docs || {});
  const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  let idx = null;
  const load = () => { if (idx) return idx; try { idx = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { idx = { docs: [] }; } if (!Array.isArray(idx.docs)) idx.docs = []; return idx; };
  const save = () => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(INDEX, JSON.stringify(idx)); };
  const chunkFile = id => path.join(DIR, id + '.json'), vecFile = id => path.join(DIR, id + '.vec');
  const cache = new Map();           // id -> { chunks, tf[], len[], vec? }

  /* ---- cutting text into passages (about 900 characters, with a little overlap) ---- */
  function chunkText(text) {
    text = String(text).replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    const paras = text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean), out = [], MAX = 1000, OV = 150; let cur = '';
    const push = s => { s = s.trim(); if (s.length > 20 || (s && !out.length)) out.push(s); };
    const pieces = []; for (const p of paras) { if (p.length <= MAX) pieces.push(p); else { const sents = p.match(/[^.!?\n]+[.!?]*\s*|\n/g) || [p]; let b = ''; for (const s of sents) { if ((b + s).length > MAX && b) { pieces.push(b); b = ''; } if (s.length > MAX) { for (let i = 0; i < s.length; i += MAX) pieces.push(s.slice(i, i + MAX)); } else b += s; } if (b.trim()) pieces.push(b); } }
    for (const p of pieces) { if (cur && (cur.length + p.length + 2) > MAX) { push(cur); cur = cur.slice(-OV).replace(/^\S*\s/, '') + '\n\n' + p; } else cur = cur ? cur + '\n\n' + p : p; }
    if (cur.trim()) push(cur); return out;
  }
  /* ---- keyword ranking ---- */
  const STOP = new Set('the a an and or of to in on at for with is are was were be been it this that these those as by from not but if then than so do does did can could will would should have has had you your i we they he she his her their our its about what which who whom how when where why into over under also just like please tell me give show'.split(' '));
  const toks = s => (String(s).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []).filter(w => !STOP.has(w));
  function prep(id) {
    let c = cache.get(id); if (c) return c;
    let chunks; try { chunks = JSON.parse(fs.readFileSync(chunkFile(id), 'utf8')).chunks; } catch { return null; }
    const tf = chunks.map(t => { const m = new Map(); for (const w of toks(t)) m.set(w, (m.get(w) || 0) + 1); return m; });
    c = { chunks, tf, len: tf.map(m => { let n = 0; for (const v of m.values()) n += v; return n; }), vec: null };
    const d = load().docs.find(x => x.id === id);
    if (d && d.emb && d.emb.state === 'done') { try { const b = fs.readFileSync(vecFile(id)); c.vec = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); c.dim = d.emb.dim; } catch { } }
    cache.set(id, c); return c;
  }
  /* ---- embedding model: a second llama-server, started when needed and stopped when idle ---- */
  const E = { proc: null, port: 0, model: '', ready: false, last: 0, starting: null, err: '' };
  const prefixes = name => /nomic/i.test(name) ? ['search_query: ', 'search_document: '] : /e5/i.test(name) ? ['query: ', 'passage: '] : /bge/i.test(name) ? ['Represent this sentence for searching relevant passages: ', ''] : ['', ''];
  const stopEmbed = () => { const p = E.proc; E.proc = null; E.ready = false; E.starting = null; if (p) try { p.kill(); } catch { } };
  async function startEmbed() {
    const d = D(); if (!d.embedModel) return false;
    if (E.proc && E.model === d.embedModel && E.ready) { E.last = Date.now(); return true; }
    if (E.starting && E.model === d.embedModel) return E.starting;
    stopEmbed(); E.model = d.embedModel; E.err = '';
    return E.starting = (async () => {
      const model = ctx.resolveP(d.embedModel); if (!ctx.isFile(model)) { E.err = 'The embedding model file was not found.'; return false; }
      const c = readCfg(), eng = ctx.pickEngine(c.engineChoice || 'auto', ctx.discoverEngines(), d.gpu ? 'gpu' : '', c.customEngine, c.enginePrefer) ; const cpuEng = ctx.discoverEngines().find(e => e.kind === 'cpu'); const use = d.gpu ? eng : (cpuEng || eng);
      if (!use) { E.err = 'No llama-server found.'; return false; }
      E.port = await ctx.freePort();
      const args = ['-m', model, '--embeddings', '--host', '127.0.0.1', '--port', String(E.port), '-c', '2048', '-b', '2048', '-ub', '2048', '-ngl', d.gpu ? '99' : '0', '--no-webui'];
      const p = cp.spawn(use.path, args, { cwd: use.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); E.proc = p; let tail = '';
      p.stdout.on('data', x => tail = (tail + x).slice(-800)); p.stderr.on('data', x => tail = (tail + x).slice(-800));
      p.on('close', () => { if (E.proc === p) { E.proc = null; E.ready = false; } });
      for (let i = 0; i < 180; i++) {
        if (E.proc !== p) { E.err = 'The embedding server stopped: ' + tail.trim().slice(-200); return false; }
        if (await new Promise(ok => http.get({ host: '127.0.0.1', port: E.port, path: '/health', timeout: 1500 }, r => { r.resume(); ok(r.statusCode === 200); }).on('error', () => ok(false)).on('timeout', function () { this.destroy(); ok(false); }))) { E.ready = true; E.last = Date.now(); return true; }
        await new Promise(r => setTimeout(r, 500));
      }
      E.err = 'The embedding server did not become ready.'; stopEmbed(); return false;
    })().finally(() => { E.starting = null; });
  }
  async function embed(texts, isQuery) {
    if (!(await startEmbed())) throw new Error(E.err || 'Embedding model unavailable');
    const [pq, pd] = prefixes(path.basename(E.model)), pre = isQuery ? pq : pd, out = [];
    for (let i = 0; i < texts.length; i += 8) {
      const body = JSON.stringify({ input: texts.slice(i, i + 8).map(t => pre + t), model: 'embed' });
      const r = await new Promise((ok, bad) => { const q = http.request({ host: '127.0.0.1', port: E.port, path: '/v1/embeddings', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 120000 }, res => { let b = ''; res.on('data', c => b += c); res.on('end', () => res.statusCode === 200 ? ok(JSON.parse(b)) : bad(new Error('Embedding server: HTTP ' + res.statusCode + ' ' + b.slice(0, 150)))); }); q.on('error', bad); q.on('timeout', () => q.destroy(new Error('embedding timed out'))); q.end(body); });
      for (const x of r.data.sort((a, b) => a.index - b.index)) { const v = Float32Array.from(x.embedding); let n = 0; for (const y of v) n += y * y; n = Math.sqrt(n) || 1; for (let k = 0; k < v.length; k++) v[k] /= n; out.push(v); }
    }
    E.last = Date.now(); return out;
  }
  setInterval(() => { if (E.proc && !E.starting && Date.now() - E.last > 180000) stopEmbed(); }, 15000).unref();

  /* ---- background embedding of a document ---- */
  const queue = []; let working = false;
  async function work() {
    if (working) return; working = true;
    try { while (queue.length) {
      const id = queue.shift(), d = load().docs.find(x => x.id === id); if (!d) continue;
      const model = D().embedModel; if (!model) { d.emb = null; save(); continue; }
      const c = prep(id); if (!c) continue; d.emb = { state: 'working', model, done: 0, total: c.chunks.length, dim: 0, err: '' }; save();
      try {
        const vs = []; for (let i = 0; i < c.chunks.length; i += 8) { vs.push(...await embed(c.chunks.slice(i, i + 8), false)); d.emb.done = vs.length; }
        const dim = vs[0].length, buf = new Float32Array(vs.length * dim); vs.forEach((v, i) => buf.set(v, i * dim)); fs.writeFileSync(vecFile(id), Buffer.from(buf.buffer));
        d.emb = { state: 'done', model, done: vs.length, total: vs.length, dim, err: '' }; cache.delete(id);
      } catch (e) { d.emb = { state: 'error', model, done: 0, total: 0, dim: 0, err: e.message }; }
      save();
    } } finally { working = false; }
  }
  const enqueue = id => { if (!queue.includes(id)) queue.push(id); work(); };

  /* ---- public operations ---- */
  async function add(name, text, kind) {
    const chunks = chunkText(text); if (!chunks.length) throw new Error('No readable text in this file.');
    const id = rid(); fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(chunkFile(id), JSON.stringify({ chunks }));
    const d = { id, name: String(name).slice(0, 200), kind: kind || '', chars: text.length, chunks: chunks.length, at: Date.now(), emb: null, pub: false }; load().docs.push(d); save();
    if (D().embedModel) enqueue(id); return d;
  }
  function remove(id) { const i = load().docs.findIndex(x => x.id === id); if (i < 0) return; load().docs.splice(i, 1); save(); cache.delete(id); for (const f of [chunkFile(id), vecFile(id)]) try { fs.unlinkSync(f); } catch { } }
  async function search(query, k, ids) {
    const docs = load().docs.filter(d => !ids || ids.includes(d.id)); if (!docs.length || !String(query).trim()) return [];
    const q = toks(query), items = [];
    for (const d of docs) { const c = prep(d.id); if (!c) continue; c.chunks.forEach((t, i) => items.push({ d, c, i, t })); }
    if (!items.length) return [];
    const N = items.length, df = new Map(), avg = items.reduce((a, x) => a + x.c.len[x.i], 0) / N || 1;
    for (const w of new Set(q)) { let n = 0; for (const x of items) if (x.c.tf[x.i].has(w)) n++; df.set(w, n); }
    for (const x of items) { let s = 0; for (const w of new Set(q)) { const f = x.c.tf[x.i].get(w) || 0; if (!f) continue; const n = df.get(w), idf = Math.log(1 + (N - n + .5) / (n + .5)); s += idf * f * 2.2 / (f + 1.2 * (1 - .75 + .75 * x.c.len[x.i] / avg)); } x.bm = s; }
    const rank = (arr, key) => { const o = arr.filter(x => x[key] > 0).sort((a, b) => b[key] - a[key]); o.forEach((x, r) => x['r_' + key] = r); return o; };
    rank(items, 'bm'); let usedVec = false;
    const emb = items.filter(x => x.c.vec && x.d.emb && x.d.emb.model === D().embedModel);
    if (emb.length && D().embedModel) {
      try {
        const qv = (await embed([query], true))[0];
        for (const x of emb) { const dim = x.c.dim; if (dim !== qv.length) continue; let s = 0; const o = x.i * dim; for (let j = 0; j < dim; j++) s += x.c.vec[o + j] * qv[j]; x.cos = s; }
        rank(emb, 'cos'); usedVec = true;
      } catch { }
    }
    for (const x of items) { x.sc = (x.r_bm !== undefined ? 1 / (60 + x.r_bm) : 0) + (usedVec && x.r_cos !== undefined ? 1 / (60 + x.r_cos) : 0); }
    return items.filter(x => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, k || D().topK).map(x => ({ docId: x.d.id, doc: x.d.name, n: x.i + 1, of: x.c.chunks.length, text: x.t, score: +x.sc.toFixed(4), via: usedVec && x.r_cos !== undefined ? 'meaning + keywords' : 'keywords' }));
  }
  /* ---- documents shared with the public chat's assistant: only the AI reads them, visitors never get the files or a list ---- */
  const sharedIds = () => load().docs.filter(d => d.pub).map(d => d.id);
  function setPub(id, on) { const d = load().docs.find(x => x.id === id); if (!d) return false; d.pub = !!on; save(); return true; }
  const searchPublic = async (query, k) => { const ids = sharedIds(); return ids.length ? search(query, k, ids) : []; };
  const list = () => ({ docs: load().docs.map(d => ({ ...d })), embedModel: D().embedModel, embedding: { running: !!E.proc, ready: E.ready, error: E.err } });

  async function handle(p, req, res, h) {
    const { json, readJson } = h;
    if (p === '/api/docs/list') return json(res, list());
    if (p === '/api/docs/add') { const b = await readJson(req); try { return json(res, { ok: true, doc: await add(b.name || 'document', b.text || '', b.kind) }); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/docs/share') { const b = await readJson(req); if (Array.isArray(b.ids)) { for (const id of b.ids) setPub(id, b.pub); return json(res, { ok: true }); } return json(res, { ok: setPub(b.id, b.pub) }); }
    if (p === '/api/docs/delete') { const b = await readJson(req); remove(b.id); return json(res, { ok: true }); }
    if (p === '/api/docs/search') { const b = await readJson(req); try { return json(res, { hits: await search(b.query, b.k, Array.isArray(b.ids) ? b.ids : null) }); } catch (e) { return json(res, { error: e.message, hits: [] }); } }
    if (p === '/api/docs/reembed') { const m = D().embedModel; for (const d of load().docs) if (m && !(d.emb && d.emb.state === 'done' && d.emb.model === m)) enqueue(d.id); if (!m) { for (const d of load().docs) { d.emb = null; cache.delete(d.id); } save(); stopEmbed(); } return json(res, list()); }
    return false;
  }
  return { handle, search, sharedIds, searchPublic, reload: () => { idx = null; cache.clear(); }, count: async () => load().docs.length, stopAll: stopEmbed, onConfig: () => { if (E.proc && E.model !== D().embedModel) stopEmbed(); }, _t: { chunkText, toks } };
};
