'use strict';
/* Phase 7: voice input. Audio is recorded in the interface, turned into 16 kHz WAV, and transcribed on this PC by whisper.cpp
   (whisper-cli). Studio GPT can download the Windows build from the official releases and a model from Hugging Face. */
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');

module.exports = function create(ctx) {
  const { ROOT, readCfg, IS_WIN, hfReq } = ctx;
  const DIR = path.join(ROOT, 'speech'), BIN = path.join(DIR, 'bin'), MOD = path.join(DIR, 'models');
  const S = () => Object.assign({ cliPath: '', model: 'ggml-base.en.bin', lang: 'en', threads: 4 }, readCfg().speech || {});
  const GH = (process.env.STUDIO_GH_API || 'https://api.github.com').replace(/\/+$/, ''), REPO = process.env.STUDIO_WHISPER_REPO || 'ggml-org/whisper.cpp';
  const HFM = (process.env.STUDIO_HF_BASE || 'https://huggingface.co').replace(/\/+$/, '') + '/ggerganov/whisper.cpp/resolve/main/';
  const MODELS = [
    { file: 'ggml-tiny.en.bin', label: 'Tiny, English (about 75 MB) - fastest', size: 77704715 },
    { file: 'ggml-base.en.bin', label: 'Base, English (about 142 MB) - good balance', size: 147964211 },
    { file: 'ggml-small.en.bin', label: 'Small, English (about 466 MB) - most accurate', size: 487614201 },
    { file: 'ggml-base.bin', label: 'Base, any language (about 142 MB)', size: 147951465 },
    { file: 'ggml-small.bin', label: 'Small, any language (about 466 MB)', size: 487601967 },
  ];
  const EXES = IS_WIN ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'whisper-cpp', 'main'];
  function findCli() {
    const c = S().cliPath; if (c) { const p = ctx.resolveP(c); return ctx.isFile(p) ? p : ''; }
    const walk = (d, depth) => { let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return ''; } for (const n of EXES) { const e = ents.find(x => x.isFile() && x.name === n); if (e) return path.join(d, n); } if (depth > 0) for (const e of ents) if (e.isDirectory() && !e.name.startsWith('.')) { const r = walk(path.join(d, e.name), depth - 1); if (r) return r; } return ''; };
    const found = walk(BIN, 3); if (found) return found;
    if (!IS_WIN) for (const d of (process.env.PATH || '').split(path.delimiter)) for (const n of ['whisper-cli', 'whisper-cpp']) { const p = path.join(d, n); if (ctx.isFile(p)) return p; }
    return '';
  }
  const installedModels = () => { try { return fs.readdirSync(MOD).filter(f => /\.bin$/i.test(f)).map(f => ({ file: f, size: fs.statSync(path.join(MOD, f)).size })); } catch { return []; } };

  /* ---- download jobs ---- */
  const J = { state: 'idle' };
  const busy = () => ['downloading', 'verifying', 'extracting'].includes(J.state);
  const pub = () => ({ state: J.state, what: J.what || '', done: J.done || 0, total: J.total || 0, speed: J.speed || 0, error: J.error || '' });
  async function download(url, dest, o = {}) {
    const res = await hfReq(url, { timeout: 30000 }); if (res.statusCode !== 200) { res.resume(); throw new Error('Download failed: HTTP ' + res.statusCode); }
    const total = +res.headers['content-length'] || o.size || 0; J.total = total; J.done = 0; J.res = res;
    const h = crypto.createHash('sha256'), ws = fs.createWriteStream(dest); let lt = Date.now(), lb = 0;
    res.on('data', c => { h.update(c); J.done += c.length; const n = Date.now(); if (n - lt > 700) { J.speed = (J.done - lb) * 1000 / (n - lt); lt = n; lb = J.done; } });
    res.pipe(ws);
    await new Promise((ok, bad) => { ws.on('finish', ok); ws.on('error', bad); res.on('error', bad); res.on('close', () => { if (!res.complete) bad(new Error(J.cancel ? 'canceled' : 'The connection was lost during the download. Try again.')); }); });
    J.res = null; if (total && fs.statSync(dest).size !== total) throw new Error('The download is incomplete.');
    return h.digest('hex');
  }
  const finish = (e) => { J.res = null; J.speed = 0; if (!e) { J.state = 'done'; return; } if (J.cancel || e.message === 'canceled') { J.state = 'canceled'; J.error = ''; } else { J.state = 'error'; J.error = e.message || String(e); } };
  function installModel(file) {
    const m = MODELS.find(x => x.file === file); if (!m) throw new Error('Unknown model.'); if (busy()) throw new Error('Another download is running.');
    Object.keys(J).forEach(k => delete J[k]); Object.assign(J, { state: 'downloading', what: m.file, done: 0, total: m.size, speed: 0, error: '', cancel: false });
    fs.mkdirSync(MOD, { recursive: true }); const part = path.join(MOD, m.file + '.part');
    (async () => { try { await download(HFM + m.file, part, { size: m.size }); const fd = fs.openSync(part, 'r'), b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); if (b.toString('latin1') !== 'lmgg') throw new Error('The file is not a whisper model.'); fs.renameSync(part, path.join(MOD, m.file)); finish(); } catch (e) { try { fs.unlinkSync(part); } catch { } finish(e); } })();
  }
  function installEngine() {
    if (!IS_WIN || process.arch !== 'x64') throw new Error('Automatic install is only available for Windows (64-bit). Install whisper.cpp yourself (for example with brew install whisper-cpp) and enter the path to whisper-cli below.');
    if (busy()) throw new Error('Another download is running.');
    Object.keys(J).forEach(k => delete J[k]); Object.assign(J, { state: 'downloading', what: 'whisper.cpp (speech engine)', done: 0, total: 0, speed: 0, error: '', cancel: false });
    (async () => {
      const tmp = path.join(DIR, '.dl-' + Date.now()), stage = path.join(DIR, '.install');
      try {
        const r = await hfReq(`${GH}/repos/${REPO}/releases?per_page=6`, { headers: { Accept: 'application/vnd.github+json' }, timeout: 20000 });
        if (r.statusCode !== 200) { r.resume(); throw new Error(r.statusCode === 403 ? 'GitHub allows only a few requests per hour and that limit is used up. Try again later.' : 'GitHub answered HTTP ' + r.statusCode); }
        let b = ''; for await (const c of r) b += c; const rel = JSON.parse(b).find(x => !x.draft && (x.assets || []).some(a => a.name === 'whisper-bin-x64.zip')); if (!rel) throw new Error('No whisper-bin-x64.zip found in the latest releases.');
        const a = rel.assets.find(x => x.name === 'whisper-bin-x64.zip'); if (!(process.env.STUDIO_GH_API ? /^https?:/ : /^https:\/\/github\.com\/ggml-org\/whisper\.cpp\/releases\/download\//).test(a.browser_download_url)) throw new Error('Unexpected download address.');
        fs.mkdirSync(tmp, { recursive: true }); fs.mkdirSync(stage, { recursive: true }); const zip = path.join(tmp, a.name);
        const sha = await download(a.browser_download_url, zip, { size: a.size });
        if (/^sha256:/i.test(a.digest || '')) { J.state = 'verifying'; if (sha !== a.digest.slice(7).toLowerCase()) throw new Error('Checksum mismatch: the download is corrupt and was discarded.'); }
        J.state = 'extracting'; await ctx.unzipTo(zip, stage, () => { }, () => J.cancel);
        const dest = path.join(BIN, rel.tag_name); fs.mkdirSync(BIN, { recursive: true }); fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(stage, dest);
        if (!findCli()) throw new Error('whisper-cli.exe was not found in the download.');
        finish();
      } catch (e) { finish(e); } finally { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
    })();
  }

  /* ---- transcription ---- */
  function transcribe(wav) {
    return new Promise((ok, bad) => {
      const cli = findCli(); if (!cli) return bad(new Error('Speech recognition is not installed. Open Settings > Voice.'));
      const s = S(), model = path.join(MOD, path.basename(s.model || '')); if (!ctx.isFile(model)) return bad(new Error('The speech model is not installed. Open Settings > Voice.'));
      fs.mkdirSync(DIR, { recursive: true }); const f = path.join(DIR, '.rec-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '.wav'); fs.writeFileSync(f, wav);
      const args = ['-m', model, '-f', f, '-nt', '-np', '-t', String(Math.max(1, Math.min(32, +s.threads || 4)))]; if (s.lang && s.lang !== 'auto') args.push('-l', s.lang); else args.push('-l', 'auto');
      const p = cp.spawn(cli, args, { cwd: path.dirname(cli), windowsHide: true }); let out = '', err = '';
      const t = setTimeout(() => { try { p.kill(); } catch { } }, 120000);
      p.stdout.on('data', d => out += d); p.stderr.on('data', d => err = (err + d).slice(-600));
      p.on('error', e => { clearTimeout(t); try { fs.unlinkSync(f); } catch { } bad(new Error('Could not start whisper: ' + e.message)); });
      p.on('close', code => { clearTimeout(t); try { fs.unlinkSync(f); } catch { } if (code !== 0) return bad(new Error('Speech recognition failed (exit ' + code + '). ' + err.trim().slice(-200))); ok(out.replace(/\[BLANK_AUDIO\]|\(.*?\)|\[.*?\]/g, ' ').replace(/\s+/g, ' ').trim()); });
    });
  }
  async function handle(p, req, res, h) {
    const { json, readJson, readBody } = h;
    if (p === '/api/speech/status') { const cli = findCli(), inst = installedModels(); return json(res, { cli, canInstall: IS_WIN && process.arch === 'x64', models: MODELS.map(m => ({ ...m, installed: inst.some(i => i.file === m.file && i.size > 1e6) })), job: pub(), cfg: S() }); }
    if (p === '/api/speech/install-model') { const b = await readJson(req); try { installModel(b.file); return json(res, { ok: true }); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/speech/install-engine') { try { installEngine(); return json(res, { ok: true }); } catch (e) { return json(res, { error: e.message }); } }
    if (p === '/api/speech/job') return json(res, pub());
    if (p === '/api/speech/cancel') { if (busy()) { J.cancel = true; if (J.res) J.res.destroy(); } return json(res, { ok: true }); }
    if (p === '/api/speech/transcribe') { const wav = await readBody(req); if (wav.length < 100 || wav.length > 60e6) return json(res, { error: 'No audio received.' }); try { return json(res, { text: await transcribe(wav) }); } catch (e) { return json(res, { error: e.message }); } }
    return false;
  }
  return { handle, _t: { findCli, transcribe } };
};
