'use strict';
/* The network API gateway: serves the public API port (HTTP or HTTPS), checks keys, loads models on demand and unloads them when idle. llama-server itself only listens on a private localhost port. */
const fs = require('fs'), path = require('path'), http = require('http'), https = require('https'), net = require('net'), crypto = require('crypto');
module.exports = function create(ctx) {
  const { CONFIG, INTERNAL, LOG, S, certMod, detectGpu, discoverEngines, health, keysMod, load, readBody, readCfg, freePort, resolveP, scan, sleep, stopProc, tailLog, tokEq } = ctx;
/* ---------------- API gateway (Phase 6) ----------------
   Studio GPT serves the public API port and keeps llama-server on a private localhost port. That lets it
   load a model when a request asks for one, unload after a quiet period, and list every model by its API identifier. */
const G = { srv: null, port: 0, lan: false, key: '', error: '', sig: '', tls: null };
const SET = { onDemand: false, idleMin: 0, cors: false, corsOrigins: [] }, IDLE_UNIT = +process.env.STUDIO_IDLE_UNIT_MS || 60000;
let idleTimer = null, modelsCache = null, gwQueue = Promise.resolve();
const normOrigin = o => String(o || '').trim().toLowerCase().replace(/\/+$/, '');
function applyServerCfg(c) { const sv = (c && c.server) || {}; SET.cors = !!sv.cors; SET.corsOrigins = String(sv.corsOrigins || '').split(/[\s,;]+/).map(normOrigin).filter(x => /^(\*|https?:\/\/[^\s/]+)$/.test(x)).slice(0, 50); SET.onDemand = !!sv.onDemand; SET.idleMin = Math.max(0, Math.min(10080, Math.floor(+sv.idleMin) || 0)); }
const slugId = n => String(n).replace(/[^A-Za-z0-9._\-]/g, '-').replace(/-+/g, '-').toLowerCase();
/* CORS ("browser apps on other sites may call this address"). Off unless the owner turns it on; an empty list means any site, otherwise only the listed origins. Returns the origin to allow, or '' */
function corsAllowed(origin) {
  if (!SET.cors || !origin) return '';
  const o = normOrigin(origin); if (!SET.corsOrigins || !SET.corsOrigins.length || SET.corsOrigins.includes('*')) return o === 'null' ? '*' : o;
  return SET.corsOrigins.includes(o) ? o : '';
}
const corsAny = () => SET.cors && (!SET.corsOrigins || !SET.corsOrigins.length || SET.corsOrigins.includes('*'));
function corsHeaders(req) {
  const o = corsAllowed(req.headers.origin); if (!o) return null;
  const h = { 'Access-Control-Allow-Origin': corsAny() ? '*' : o, 'Access-Control-Expose-Headers': '*', 'Vary': 'Origin' };
  return h;
}
const apiErr = (res, code, msg, type) => { try { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }); res.end(JSON.stringify({ error: { message: msg, type: type || 'server_error', code } })); } catch { } };
function markReady() { if (!S.readySeen) { S.readySeen = true; S.last = Date.now(); } }

async function gatewayClose() {
  const srv = G.srv; G.srv = null; G.port = 0; G.sig = ''; G.tls = null; if (!srv) return;
  try { srv.closeIdleConnections && srv.closeIdleConnections(); srv.close(); } catch { }
}
function gatewayMaybeClose() { if (!SET.onDemand && !S.proc) gatewayClose(); }     // without on-demand loading the port is only open while a model runs
function tlsFor() {          // the HTTPS certificate to use for the network API, if switched on
  const sv = readCfg().server || {}; if (!sv.https) return null;
  if (sv.httpsMode === 'files') { if (!sv.certPath || !sv.keyPath) throw new Error('Enter both the certificate and key file for HTTPS.'); return certMod.fromFiles(resolveP(sv.certPath), resolveP(sv.keyPath)); }
  return certMod.ensure();
}
async function gatewayEnsure(o) {
  o = { port: o.port, lan: !!o.lan, key: o.key || '' };
  let tls = null; try { tls = tlsFor(); } catch (e) { G.error = 'HTTPS certificate problem: ' + e.message; return G.error; }
  const sig = JSON.stringify([o.port, o.lan, tls && tls.fingerprint]);
  if (G.srv && G.sig === sig) { G.key = o.key; G.error = ''; return ''; }
  await gatewayClose(); G.key = o.key; G.lan = o.lan;
  if (o.port === ctx.getPort()) return `The API port must be different from Studio's own port (${ctx.getPort()}).`;
  return new Promise(ok => {
    const srv = tls ? https.createServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, gwHandle) : http.createServer(gwHandle); let up = false;
    srv.on('error', e => { if (up) return; G.error = e.code === 'EADDRINUSE' ? `Port ${o.port} is already in use by another program. Pick another port in Server Settings.` : 'Could not open the API port: ' + e.message; ok(G.error); });
    srv.on('tlsClientError', () => { });
    srv.listen(o.port, o.lan ? '0.0.0.0' : '127.0.0.1', () => { up = true; G.srv = srv; G.port = o.port; G.sig = sig; G.tls = tls ? { cert: tls.cert, fingerprint: tls.fingerprint, notAfter: tls.notAfter, names: tls.names } : null; G.error = ''; ok(''); });
  });
}
function gatewayFromConfig() {
  const c = readCfg(), l = c.load || {}, sv = c.server || {};
  if (S.proc) return;                                   // while a model runs, port / key changes apply when it is reloaded
  if (SET.onDemand) gatewayEnsure({ port: parseInt(l.port, 10) || 8081, lan: !!sv.lan, key: sv.apiKeyOn ? sv.apiKey : '' }).then(e => { if (e) console.error('[studio] ' + e); });
  else gatewayClose();
}

/* model list + identifiers */
async function modelList() {
  if (modelsCache && Date.now() - modelsCache.t < 20000) return modelsCache.v;
  const c = readCfg(), r = await scan(c.modelDirs, discoverEngines()), ids = c.apiIds || {}, used = new Set(), out = [];
  for (const m of r.models) {
    let id = ids[m.path] || slugId(m.name), n = 2; const base = id; while (used.has(id.toLowerCase())) id = base + '-' + n++;
    used.add(id.toLowerCase()); out.push({ id, name: m.name, file: m.file, path: m.path, size: m.size });
  }
  modelsCache = { t: Date.now(), v: out }; return out;
}
const matchModel = (str, list) => { const s = String(str || '').trim().toLowerCase(); if (!s) return null; return list.find(m => [m.id, m.name, m.file, m.file.replace(/\.gguf$/i, ''), slugId(m.name)].some(x => x.toLowerCase() === s)) || null; };
function payloadFor(modelPath) {       // the load settings Studio GPT would use for this model (global Load settings + the model's saved defaults)
  const c = readCfg(), name = path.basename(modelPath).replace(/\.gguf$/i, ''), key = name.toLowerCase(), st = c.profileState;
  let base = { ...(c.load || {}) }; if (st && st.key !== key && st.base && st.base.load) base = { ...base, ...st.base.load };
  const prof = (c.modelDefaults || {})[key], load = { ...base, ...((prof && prof.load) || {}) }, sv = c.server || {};
  return { engine: c.engineChoice || 'auto', customExe: c.customEngine || '', prefer: c.enginePrefer, ...load, model: modelPath, lan: !!sv.lan, apiKey: sv.apiKeyOn ? sv.apiKey : '', alias: (c.apiIds || {})[modelPath] || slugId(name) };
}
async function waitReady() {
  for (let i = 0; i < 1800; i++) {
    if (!S.proc) throw new Error('llama-server stopped while loading: ' + tailLog(3).join(' | '));
    if (await health(S.llamaPort)) { markReady(); return; }
    await sleep(1000);
  }
  throw new Error('Timed out waiting for the model to load.');
}
function ensureModel(target) {         // one load at a time; requests for the same model wait for the same load
  const p = gwQueue.then(async () => {
    if (S.proc && S.modelPath === target) return waitReady();
    for (const t0 = Date.now(); S.active > 0 && Date.now() - t0 < 120000;) await sleep(300);   // let running answers finish before swapping models
    const r = await load(payloadFor(target), discoverEngines(), await detectGpu()); if (r.error) throw new Error(r.error);
    await waitReady();
  });
  gwQueue = p.catch(() => { }); return p;
}
const hostOf = o => { try { return new URL(o).host; } catch { return 'x'; } };
const loopback = h => /^(127\.|::1$|localhost$|\[::1\]$)/i.test(String(h || '').replace(/:\d+$/, ''));
async function gwHandle(req, res) {
  let counted = false;
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname.replace(/\/+$/, '') || '/';
    const ch = corsHeaders(req); if (ch) for (const k in ch) res.setHeader(k, ch[k]);
    if (req.method === 'OPTIONS') {              // the browser's permission check: answered here, never passed to the model
      if (!ch) { res.writeHead(SET.cors ? 403 : 204, { 'Content-Length': 0 }); return res.end(); }
      const rh = String(req.headers['access-control-request-headers'] || '').replace(/[^A-Za-z0-9,\- ]/g, '').slice(0, 300);
      const h = { 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Allow-Headers': rh || 'Authorization,Content-Type,X-Api-Key', 'Access-Control-Max-Age': '600', 'Content-Length': 0 };
      if (req.headers['access-control-request-private-network']) h['Access-Control-Allow-Private-Network'] = 'true';
      res.writeHead(204, h); return res.end();
    }
    const health_ = p === '/health';
    const internal = !!req.headers['x-studiogpt-internal'] && tokEq(req.headers['x-studiogpt-internal'], INTERNAL); delete req.headers['x-studiogpt-internal'];
    if (!SET.cors || !ch) {                      // a web page on another site, with CORS off or this site not on the list, and no key to protect the models
      const og = req.headers.origin;
      if (og && !internal && !G.key && keysMod.count() === 0 && !loopback(hostOf(og)) && hostOf(og) !== req.headers.host) return apiErr(res, 403, 'Web pages from other sites are not allowed. Turn on "CORS enabled" in Server Settings (and add the site) to use this address from a browser app.', 'permission_error');
    }
    if ((G.key || keysMod.count() > 0) && !internal && !health_ && req.method !== 'OPTIONS') {
      const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || String(req.headers['x-api-key'] || '');
      if (!((G.key && tokEq(got, G.key)) || keysMod.check(got))) return apiErr(res, 401, 'Invalid API key', 'authentication_error');
    }
    if (!health_) S.last = Date.now();
    const body = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' ? null : await readBody(req);
    let want = null, list = null, bj = null;
    if (SET.onDemand) {
      list = await modelList();
      if (body && body.length && /json/i.test(req.headers['content-type'] || '')) { try { bj = JSON.parse(body.toString('utf8')); } catch { } }
      want = bj && matchModel(bj.model, list);
      if (req.method === 'GET' && (p === '/v1/models' || p === '/models')) {       // every model, by its API identifier
        const data = list.map(m => ({ id: m.id, object: 'model', created: 0, owned_by: 'studio-gpt', meta: { loaded: !!S.proc && S.modelPath === m.path, size: m.size, file: m.file } }));
        res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ object: 'list', data, models: data }));
      }
      if (health_ && !S.proc) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ status: 'ok', model_loaded: false, note: 'a model loads on the first request' })); }
      const target = want ? want.path : (!S.proc ? (S.lastPath || (S.ejected ? '' : (readCfg().lastModel || ''))) : '');
      const needs = target && !(S.proc && S.modelPath === target) && !health_ && /^\/(v1\/)?(chat\/completions|completions|embeddings|rerank|reranking|responses|messages|infill|tokenize|detokenize|apply-template)/.test(p);
      if (needs && list.some(m => m.path === target)) {
        if (!internal && !G.key && keysMod.count() === 0 && req.headers.origin && !loopback(hostOf(req.headers.origin)) && !(ch && SET.corsOrigins && SET.corsOrigins.length && !corsAny())) return apiErr(res, 403, 'Web pages from other sites cannot load models. Set an API key in Server Settings, or list the site under CORS origins, to allow this.', 'permission_error');
        S.waiting++; counted = 'w';
        try { await ensureModel(target); } finally { S.waiting--; counted = false; }
      }
    }
    if (!S.proc) return apiErr(res, 503, SET.onDemand ? 'No model is loaded and no model was requested. Send a "model" that matches one in GET /v1/models.' : 'No model is loaded. Load one in Studio GPT first, or turn on "Load models on demand" in Server Settings.');
    if (!await health(S.llamaPort) && p !== '/health') { try { await waitReady(); } catch (e) { return apiErr(res, 503, e.message); } }
    S.active++; counted = 'a';
    const headers = { ...req.headers, host: '127.0.0.1:' + S.llamaPort }; delete headers.connection;
    if (body) { headers['content-length'] = body.length; delete headers['transfer-encoding']; }
    const pr = http.request({ host: '127.0.0.1', port: S.llamaPort, path: req.url, method: req.method, headers }, r2 => { const oh = { ...r2.headers }; for (const k of Object.keys(oh)) if (/^access-control-/i.test(k)) delete oh[k]; res.writeHead(r2.statusCode, oh); r2.pipe(res); });
    pr.on('error', e => { if (!res.headersSent) apiErr(res, 502, 'The model server did not answer: ' + e.message); else res.end(); });
    res.on('close', () => { pr.destroy(); if (counted === 'a') { S.active--; S.last = Date.now(); } counted = false; });
    pr.end(body || undefined);
  } catch (e) { if (counted === 'a') S.active--; counted = false; apiErr(res, 500, e.message); }
}
let idleBusy = false;
async function idleTick() {            // unload after N quiet minutes
  if (idleBusy || !S.proc) return; idleBusy = true;
  try {
    if (!await health(S.llamaPort)) return;
    if (!S.readySeen) { markReady(); return; }
    if (SET.idleMin <= 0 || S.active + S.waiting > 0) return;
    if (Date.now() - S.last < SET.idleMin * IDLE_UNIT) return;
    try { fs.appendFileSync(LOG, `[studio] unloading ${S.model} after ${SET.idleMin} minutes without requests\n`); } catch { }
    const keep = S.modelPath; await stopProc(); S.lastPath = keep; S.reason = 'idle'; S.sleeping = true; gatewayFromConfig();
  } finally { idleBusy = false; }
}

  return { G, SET, IDLE_UNIT, applyServerCfg, markReady, gatewayClose, gatewayEnsure, gatewayFromConfig, gatewayMaybeClose, tlsFor, idleTick, invalidateModels: () => { modelsCache = null; }, startIdleTimer: () => { idleTimer = setInterval(idleTick, 10000); if (idleTimer.unref) idleTimer.unref(); } };
};
