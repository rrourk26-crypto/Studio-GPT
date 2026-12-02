'use strict';
/* Studio attachments: images, text/code (any size, chunked), docx/pptx/xlsx, pdf (pdf.js loaded on demand), archives (listing). */
const ATT = (() => {
  /* ---- IndexedDB key/value store (holds file contents so localStorage stays small) ---- */
  let dbp;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('studio-files', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const run = async (mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('kv', mode); const req = fn(t.objectStore('kv'));
      t.oncomplete = () => res(req ? req.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('storage aborted'));
    });
  };
  const put = (k, v) => run('readwrite', s => s.put(v, k));
  const get = k => run('readonly', s => s.get(k));
  const delPrefix = p => run('readwrite', s => s.delete(IDBKeyRange.bound(p, p + '￿')));
  const gk = (id, g) => 'c:' + id + ':' + String(g).padStart(6, '0');

  /* ---- chunk store ---- */
  async function storeChunks(id, gen) {
    let buf = '', n = 0, chars = 0, g = 0, group = [];
    const flush = async () => { if (group.length) { await put(gk(id, g++), group); group = []; } };
    const emit = async c => { group.push(c); n++; chars += c.length; if (group.length >= 200) await flush(); };
    for await (const piece of gen) {
      buf += piece; let pos = 0;
      while (buf.length - pos >= 3000) {
        let cut = buf.lastIndexOf('\n', pos + 2400); if (cut < pos + 1200) cut = pos + 2400;
        await emit(buf.slice(pos, cut + 1)); pos = cut + 1;
      }
      buf = buf.slice(pos);
    }
    if (buf.trim()) await emit(buf);
    await flush();
    return { n, chars };
  }

  /* ---- readers ---- */
  async function sniff(file) {
    const b = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    if (!b.length) return { text: true, enc: 'utf-8' };
    if (b[0] === 0xFF && b[1] === 0xFE) return { text: true, enc: 'utf-16le' };
    for (let i = 0; i < b.length; i++) if (b[i] === 0) return { text: false };
    const s = new TextDecoder('utf-8').decode(b); let bad = 0;
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 0xFFFD) bad++;
    return { text: bad / s.length < 0.02, enc: 'utf-8' };
  }
  async function* textPieces(file, enc, st) {
    const dec = new TextDecoder(enc); const step = 4 << 20;
    for (let o = 0; o < file.size; o += step) {
      yield dec.decode(await file.slice(o, o + step).arrayBuffer(), { stream: true });
      st('reading ' + Math.min(99, Math.round(o / file.size * 100)) + '%');
    }
  }
  async function imageData(file) {
    const bmp = await createImageBitmap(file); const s = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  }

  /* ---- zip (docx/pptx/xlsx/zip) ---- */
  async function zipEntries(file) {
    const tl = Math.min(file.size, 70000); const tail = new DataView(await file.slice(file.size - tl).arrayBuffer());
    let e = -1; for (let i = tl - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('not a zip file');
    const count = tail.getUint16(e + 10, true), cdSize = tail.getUint32(e + 12, true), cdOff = tail.getUint32(e + 16, true);
    if (cdOff === 0xffffffff || count === 0xffff) throw new Error('zip64 archives are not supported');
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer()); const out = []; let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) break;
      const nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
      out.push({ method: cd.getUint16(p + 10, true), csize: cd.getUint32(p + 20, true), usize: cd.getUint32(p + 24, true), lho: cd.getUint32(p + 42, true), name: new TextDecoder().decode(new Uint8Array(cd.buffer, p + 46, nl)) });
      p += 46 + nl + el + cl;
    }
    return out;
  }
  async function zipRead(file, ent) {
    if (ent.usize > 300e6) throw new Error('entry too large');
    const lh = new DataView(await file.slice(ent.lho, ent.lho + 30).arrayBuffer());
    const start = ent.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true); const raw = file.slice(start, start + ent.csize);
    if (ent.method === 0) return new Uint8Array(await raw.arrayBuffer());
    if (ent.method !== 8) throw new Error('unsupported zip compression');
    return new Uint8Array(await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  }
  const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const xmlText = x => unesc(x.replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>|<\/a:p>|<w:br\/>/g, '\n').replace(/<[^>]+>/g, ''));
  const tNum = n => parseInt((n.match(/(\d+)\.xml$/) || [0, 0])[1], 10);

  async function* officePieces(file, ext) {
    const ents = await zipEntries(file), dec = new TextDecoder(), rd = async e => dec.decode(await zipRead(file, e)), find = n => ents.find(e => e.name === n);
    if (ext === 'docx') { const e = find('word/document.xml'); if (e) yield xmlText(await rd(e)); }
    else if (ext === 'pptx') {
      for (const e of ents.filter(e => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).sort((a, b) => tNum(a.name) - tNum(b.name))) yield `\n[Slide ${tNum(e.name)}]\n` + xmlText(await rd(e));
    } else {
      const strs = [], ss = find('xl/sharedStrings.xml');
      if (ss) for (const m of (await rd(ss)).matchAll(/<si>([\s\S]*?)<\/si>/g)) strs.push(unesc(((m[1].match(/<t[^>]*>[\s\S]*?<\/t>/g)) || []).map(s => s.replace(/<[^>]+>/g, '')).join('')));
      for (const e of ents.filter(e => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name)).sort((a, b) => tNum(a.name) - tNum(b.name))) {
        const x = await rd(e); let rows = [`\n[Sheet ${tNum(e.name)}]`];
        for (const r of x.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
          const cells = [];
          for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const t = (c[1].match(/\bt="(\w+)"/) || [])[1], v = (c[2] || '').match(/<v>([\s\S]*?)<\/v>/), is = (c[2] || '').match(/<is>([\s\S]*?)<\/is>/);
            cells.push(t === 's' && v ? (strs[+v[1]] ?? '') : is ? xmlText(is[1]) : v ? unesc(v[1]) : '');
          }
          if (cells.some(Boolean)) rows.push(cells.join('\t'));
          if (rows.length >= 2000) { yield rows.join('\n') + '\n'; rows = []; }
        }
        yield rows.join('\n') + '\n';
      }
    }
  }

  /* ---- PDF via pdf.js (downloaded once from a CDN, needs internet the first time) ---- */
  let pdfLoad;
  const loadPdfJs = () => pdfLoad || (pdfLoad = new Promise((res, rej) => {
    if (window.pdfjsLib) return res();
    const s = document.createElement('script'); s.src = 'vendor/pdf.min.js';
    s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js'; res(); };
    s.onerror = () => { pdfLoad = null; rej(new Error('Could not load the bundled pdf.js (web/vendor)')); };
    document.head.appendChild(s);
  }));
  async function* pdfPieces(file, st) {
    await loadPdfJs();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    for (let p = 1; p <= pdf.numPages; p++) {
      const tc = await (await pdf.getPage(p)).getTextContent();
      yield `\n[Page ${p}]\n` + tc.items.map(i => i.str + (i.hasEOL ? '\n' : '')).join(' ');
      st(`reading page ${p}/${pdf.numPages}`);
    }
  }

  /* ---- video: sample a few frames so a vision model can "see" it ---- */
  async function videoFrames(file, st) {
    const url = URL.createObjectURL(file), v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = url;
    try {
      await Promise.race([new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('this browser cannot decode the video (mp4 or webm work best)')); }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('video took too long to open')), 20000))]);
      const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 0, n = dur ? Math.min(6, Math.max(1, Math.round(dur / 3))) : 1, frames = [];
      const w0 = v.videoWidth || 640, h0 = v.videoHeight || 360, sc = Math.min(1, 640 / Math.max(w0, h0));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w0 * sc)); c.height = Math.max(1, Math.round(h0 * sc));
      const g = c.getContext('2d');
      for (let i = 0; i < n; i++) {
        st('sampling frame ' + (i + 1) + '/' + n);
        if (dur) await Promise.race([new Promise(r => { v.onseeked = r; v.currentTime = Math.min(dur - 0.05, dur * (i + 0.5) / n); }), new Promise(r => setTimeout(r, 8000))]);
        g.drawImage(v, 0, 0, c.width, c.height); frames.push(c.toDataURL('image/jpeg', 0.8));
      }
      return { frames, dur };
    } finally { URL.revokeObjectURL(url); v.removeAttribute('src'); try { v.load(); } catch { } }
  }

  /* ---- public: process one file (also keeps the original, up to 400 MB, for previews) ---- */
  async function process(file, id, onStatus) {
    const r = await processInner(file, id, onStatus);
    r.mime = file.type || '';
    if (file.size <= 400e6) { try { await put('b:' + id, file); r.hasBlob = true; } catch { } }
    return r;
  }
  async function processInner(file, id, onStatus) {
    const name = file.name || '', ext = (name.split('.').pop() || '').toLowerCase(), type = file.type || '';
    let last = 0; const st = s => { const n = Date.now(); if (n - last > 250) { last = n; onStatus(s); } };
    if (type.startsWith('image/') && !type.includes('svg')) {
      try { await put('f:' + id, await imageData(file)); return { kind: 'image' }; }
      catch { return { kind: 'meta', note: 'image format not readable by the browser' }; }
    }
    if (type.startsWith('video/')) {
      try { const r = await videoFrames(file, st); await put('v:' + id, r.frames); return { kind: 'video', frames: r.frames.length, dur: r.dur, note: r.frames.length + ' frames sampled, audio not read' }; }
      catch (e) { return { kind: 'meta', note: e.message }; }
    }
    if (type.startsWith('audio/')) return { kind: 'meta', note: 'audio can be played back, but the model cannot hear it' };
    let gen, note = '';
    if (['docx', 'pptx', 'xlsx'].includes(ext)) gen = officePieces(file, ext);
    else if (ext === 'pdf' || type === 'application/pdf') gen = pdfPieces(file, st);
    else {
      const s = await sniff(file);
      if (s.text) gen = textPieces(file, s.enc, st);
      else {
        let list = null; try { list = await zipEntries(file); } catch { }
        if (!list) return { kind: 'meta', note: 'binary file; Studio reads text, code, images, PDF, docx, pptx, xlsx' };
        gen = (async function* () { yield `Archive contents (${list.length} files):\n` + list.slice(0, 2000).map(e => e.name).join('\n'); })();
        note = 'archive: file list only';
      }
    }
    const r = await storeChunks(id, gen);
    if (!r.chars) return { kind: 'meta', note: ext === 'pdf' ? 'no extractable text (scanned PDF?)' : 'no readable text' };
    return { kind: 'text', chars: r.chars, chunks: r.n, note };
  }

  /* ---- build message content, with relevance retrieval when a file does not fit ---- */
  const STOP = new Set('the and for are but not you all can had her was one our out has how its who did get may then them this that with from have what when where which will your about would there their been into than just like also some these those please could should'.split(' '));
  async function fileText(a, query, budget) {
    const groups = Math.ceil(a.chunks / 200);
    if (a.chars <= budget) { let t = ''; for (let g = 0; g < groups; g++) t += ((await get(gk(a.id, g))) || []).join(''); return t; }
    const terms = [...new Set((query.toLowerCase().match(/[a-z0-9_À-￿]{3,}/g) || []).filter(w => !STOP.has(w)))].slice(0, 30);
    const K = Math.max(2, Math.floor(budget / 2400)); let top = [], head = [];
    for (let g = 0; g < groups; g++) {
      const arr = (await get(gk(a.id, g))) || [];
      for (let j = 0; j < arr.length; j++) {
        const idx = g * 200 + j, c = arr[j];
        if (idx === 0) { head.push({ idx, c }); continue; }
        if (!terms.length) { if (head.length < K) head.push({ idx, c }); continue; }
        const low = c.toLowerCase(); let s = 0;
        for (const t of terms) { let n = 0, p = -1; while (n < 20 && (p = low.indexOf(t, p + 1)) >= 0) n++; if (n) s += Math.min(3, .5 + t.length / 5) * (1 + Math.log(n)); }
        if (s > 0 && (top.length < K || s > top[top.length - 1].s)) { top.push({ idx, c, s }); top.sort((x, y) => y.s - x.s); if (top.length > K) top.pop(); }
      }
    }
    const sel = head.concat(top).sort((x, y) => x.idx - y.idx);
    const hdr = terms.length ? `[Large file: ${sel.length} of ${a.chunks} sections shown, chosen by relevance to the question]` : `[Large file: showing the beginning only. Ask about specific topics to pull in relevant parts]`;
    return hdr + '\n' + sel.map(x => x.c.trim()).join('\n[...]\n');
  }
  async function build(msg, query, budget) {
    let text = msg.content || '', imgs = [];
    for (const a of msg.att) {
      if (a.kind === 'image') { const u = await get('f:' + a.id); if (u) imgs.push(u); }
      else if (a.kind === 'video') { const fr = (await get('v:' + a.id)) || []; text += `\n\n[Video "${a.name}", about ${Math.round(a.dur || 0)}s long. ${fr.length} frames sampled evenly across it follow, in order. Audio is not available.]`; imgs.push(...fr); }
      else if (a.kind === 'text') text += `\n\n--- File: ${a.name} ---\n${await fileText(a, query, budget)}\n--- End of ${a.name} ---`;
      else text += `\n\n[Attached file "${a.name}" could not be read: ${a.note || 'unsupported'}]`;
    }
    if (!imgs.length) return text;
    return [{ type: 'text', text: text || 'Describe this image.' }, ...imgs.map(u => ({ type: 'image_url', image_url: { url: u } }))];
  }
  const thumb = async a => a.kind === 'video' ? ((await get('v:' + a.id)) || [])[0] : get('f:' + a.id);
  const del = a => { try { delPrefix('c:' + a.id + ':'); ['f:', 'b:', 'v:'].forEach(k => run('readwrite', s => s.delete(k + a.id))); } catch { } };
  const blob = a => a.hasBlob ? get('b:' + a.id) : Promise.resolve(null);
  const frames = a => get('v:' + a.id);
  const head = async (a, max) => { let t = ''; for (const c of ((await get(gk(a.id, 0))) || [])) { t += c; if (t.length >= max) break; } return t.slice(0, max); };
  const text = async a => { let t = ''; for (let g = 0; g < Math.ceil((a.chunks || 0) / 200); g++) t += ((await get(gk(a.id, g))) || []).join(''); return t; };      // the whole extracted text
  return { process, build, thumb, del, blob, frames, head, text, preview: a => openPreview(a) };
})();

/* ---- composer UI ---- */
function renderPending() {
  const bar = $('#attachBar');
  bar.innerHTML = pending.map((p, i) =>
    `<span class="att${p.kind === 'meta' ? ' bad' : ''}" data-p="${i}">${p.busy ? '<i class="spin"></i>' : ((p.kind === 'image' || p.kind === 'video') ? '<img data-pi="' + i + '" alt="">' : '&#128196;')} ${esc(p.name)} <small>${p.busy ? esc(p.status || 'reading...') : fmtSize(p.size) + (p.note ? ' - ' + esc(p.note) : '')}</small> <b data-i="${i}">&times;</b></span>`).join('');
  bar.classList.toggle('hidden', !pending.length);
  $$('#attachBar b').forEach(b => b.onclick = e => { e.stopPropagation(); const p = pending.splice(+b.dataset.i, 1)[0]; if (p && !p.busy) ATT.del(p); renderPending(); });
  $$('#attachBar [data-p]').forEach(el => { const p = pending[+el.dataset.p]; if (!p || p.busy) return; el.style.cursor = 'pointer'; el.onclick = () => openPreview(p); const im = el.querySelector('img'); if (im) ATT.thumb(p).then(u => { if (u) im.src = u; }); });
  updateSend();
}
async function addFiles(files) {
  for (const f of [...files]) {
    const p = { id: uid(), name: f.name || 'pasted-file', size: f.size, busy: true, status: 'reading...' };
    pending.push(p); renderPending();
    try { Object.assign(p, await ATT.process(f, p.id, s => { p.status = s; renderPending(); })); }
    catch (e) { p.kind = 'meta'; p.note = 'could not read: ' + e.message; }
    p.busy = false; renderPending();
  }
}
$('#btnAttach').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
const dropZone = $('#chatArea');
dropZone.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); dropZone.classList.add('drop'); } });
dropZone.addEventListener('dragleave', e => { if (e.target === dropZone || !dropZone.contains(e.relatedTarget)) dropZone.classList.remove('drop'); });
dropZone.addEventListener('drop', e => { e.preventDefault(); dropZone.classList.remove('drop'); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
$('#input').addEventListener('paste', e => { const fs = e.clipboardData?.files; if (fs && fs.length) { e.preventDefault(); addFiles(fs); } });

/* ---- preview viewer ---- */
let pvUrls = [];
function pvClose() { $('#previewModal').classList.add('hidden'); $('#pvBody').innerHTML = ''; $('#pvTabs').innerHTML = ''; pvUrls.forEach(u => URL.revokeObjectURL(u)); pvUrls = []; }
async function openPreview(a) {
  const body = $('#pvBody'), tabs = $('#pvTabs'), mk = (tag, props) => Object.assign(document.createElement(tag), props);
  pvUrls.forEach(u => URL.revokeObjectURL(u)); pvUrls = []; tabs.innerHTML = '';
  $('#pvTitle').textContent = a.name + '  -  ' + fmtSize(a.size);
  body.innerHTML = '<div class="hint pad">Loading...</div>'; $('#previewModal').classList.remove('hidden');
  const url = b => { const u = URL.createObjectURL(b); pvUrls.push(u); return u; };
  const views = [];
  try {
    const blob = await ATT.blob(a), mime = a.mime || (blob && blob.type) || '', ext = (a.name.split('.').pop() || '').toLowerCase();
    if (a.kind === 'image') {
      views.push({ name: 'Image', nodes: [mk('img', { src: blob && mime.startsWith('image/') ? url(blob) : await ATT.thumb(a), className: 'pv-img' })] });
    } else if (a.kind === 'video' || mime.startsWith('video/')) {
      const nodes = [];
      if (blob) nodes.push(mk('video', { src: url(blob), controls: true, className: 'pv-video' }));
      const fr = await ATT.frames(a);
      if (fr && fr.length) { const strip = mk('div', { className: 'pv-strip' }); strip.appendChild(mk('div', { className: 'hint', textContent: 'Frames the model receives (' + fr.length + '). Audio is not sent.' })); fr.forEach(f => strip.appendChild(mk('img', { src: f }))); nodes.push(strip); }
      if (nodes.length) views.push({ name: 'Video', nodes });
    } else if (mime.startsWith('audio/') && blob) views.push({ name: 'Audio', nodes: [mk('audio', { src: url(blob), controls: true })] });
    if ((ext === 'pdf' || mime === 'application/pdf') && blob) views.push({ name: 'Original', nodes: [mk('iframe', { src: url(new Blob([blob], { type: 'application/pdf' })), className: 'pv-frame' })] });
    if (a.kind === 'text') {
      const t = await ATT.head(a, 200000);
      views.push({ name: views.length ? 'Extracted text' : 'Text', nodes: [mk('div', { className: 'hint', textContent: 'Text the model reads: ' + a.chars.toLocaleString() + ' characters' + (t.length < a.chars ? ', showing the first ' + t.length.toLocaleString() : '') + '.' }), mk('pre', { className: 'pv-text', textContent: t })] });
    }
    if (!views.length) views.push({ name: 'Info', nodes: [mk('div', { className: 'hint pad', textContent: (a.note || 'No preview for this file type.') + (blob ? '' : ' The original was not kept (over 400 MB or unavailable).') })] });
    if (blob) { const dl = mk('a', { className: 'btn sm-btn', textContent: 'Download', href: url(blob), download: a.name }); tabs.appendChild(dl); }
  } catch (e) { views.push({ name: 'Error', nodes: [mk('div', { className: 'hint pad', textContent: 'Could not preview: ' + e.message })] }); }
  const show = i => { body.innerHTML = ''; views[i].nodes.forEach(n => body.appendChild(n)); $$('#pvTabs [data-t]').forEach(b => b.classList.toggle('on', +b.dataset.t === i)); };
  if (views.length > 1) views.forEach((v, i) => tabs.insertBefore(mk('button', { className: 'btn sm-btn', textContent: v.name, onclick: () => show(i) }), tabs.firstChild)), $$('#pvTabs button').reverse().forEach((b, i) => b.dataset.t = i);
  show(0);
}
$('#pvClose').onclick = pvClose;
$('#previewModal').addEventListener('click', e => { if (e.target.id === 'previewModal') pvClose(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { pvClose(); $('#srvModal').classList.add('hidden'); } });
