'use strict';
/* Phase 7: side-by-side comparison. One prompt, two models, answered one after the other (one GPU), with timing for each. */
const CMP = { ac: null, running: false };
const cmpCols = () => [$('#cmpA'), $('#cmpB')];
function cmpFill() {
  const cols = cmpCols(); cols.forEach((col, i) => {
    const sel = col.querySelector('.cmp-sel'), prev = sel.value;
    if (cfg.mode === 'remote') { sel.outerHTML = `<input type="text" class="cmp-sel" value="${esc(prev || cfg.remote.model || '')}" placeholder="Model name">`; return; }
    if (sel.tagName === 'INPUT') sel.outerHTML = '<select class="cmp-sel"></select>';
    const s = col.querySelector('.cmp-sel'); s.innerHTML = models.map(m => `<option value="${esc(m.path)}">${esc(m.name)}</option>`).join('') || '<option value="">No models found</option>';
    s.value = prev && models.some(m => m.path === prev) ? prev : (models[i] || models[0] || {}).path || '';
  });
}
async function cmpEnsure(x, st) {
  if (loaded.ready && loaded.path === x.path && !loaded.sleeping) return true;
  st(`Loading ${x.name}...`); await loadModel(x);
  for (let i = 0; i < 600 && loaded.loading && loaded.path === x.path; i++) await new Promise(r => setTimeout(r, 500));      // loadModel returns early only on failure; wait for ready
  return loaded.ready && loaded.path === x.path;
}
async function cmpStream(col, model, prompt, sys, signal) {
  const out = col.querySelector('.cmp-out'), stats = col.querySelector('.stats'); out.innerHTML = '<span class="hint">Waiting for the first token...</span>'; stats.textContent = '';
  const p = effParams({}) || cfg.params, t = cfg.mode === 'remote' ? { base: cfg.remote.url.replace(/\/+$/, ''), key: cfg.remote.key } : { base: `http://127.0.0.1:${cfg.load.port}/v1`, key: cfg.server.apiKeyOn ? cfg.server.apiKey : '' };
  const msgs = []; if (sys && sys.trim()) msgs.push({ role: 'system', content: sys.trim() }); msgs.push({ role: 'user', content: prompt });
  const body = { model, messages: msgs, stream: true, stream_options: { include_usage: true }, temperature: p.temperature };
  if (p.limitOn) body.max_tokens = p.maxTokens; if (p.topPOn) body.top_p = p.topP; if (cfg.mode === 'local') { body.top_k = p.topK; if (p.minPOn) body.min_p = p.minP; if (p.repeatOn) body.repeat_penalty = p.repeat; }
  const th = cfg.think || { on: true }; if (cfg.mode === 'local' || th.remoteFmt === 'kwargs') body.chat_template_kwargs = { enable_thinking: !!th.on };
  const headers = { 'Content-Type': 'application/json', 'X-Target': t.base }; if (t.key) headers.Authorization = 'Bearer ' + t.key;
  const t0 = performance.now(); let tFirst = 0, content = '', reasoning = '', n = 0, usage = null, raf = 0;
  const paint = () => { raf = 0; out.innerHTML = (reasoning && (cfg.think || {}).show !== false ? `<details class="think"><summary>Thinking</summary><div>${esc(reasoning)}</div></details>` : '') + md(content); };
  try {
    const r = await fetch('/proxy/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (!r.ok) { let e = await r.text(); try { e = JSON.parse(e).error?.message || e; } catch { } throw new Error(`HTTP ${r.status}: ${String(e).slice(0, 200)}`); }
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (; ;) {
      const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line.startsWith('data:')) continue; const d = line.slice(5).trim(); if (d === '[DONE]') continue;
        try { const j = JSON.parse(d); if (j.usage) usage = j.usage; const dl = j.choices?.[0]?.delta; if (!dl) continue; if (!tFirst && (dl.content || dl.reasoning_content)) tFirst = performance.now(); if (dl.reasoning_content) reasoning += dl.reasoning_content; if (dl.content) content += dl.content; n++; if (!raf) raf = requestAnimationFrame(paint); } catch { } }
    }
    paint(); const end = performance.now(), toks = usage?.completion_tokens ?? n, gen = tFirst ? (end - tFirst) / 1000 : 0;
    stats.textContent = `${tFirst ? 'First token ' + Math.round(tFirst - t0) + ' ms' : 'No output'}  |  ${toks} tokens${gen > 0.2 ? '  |  ' + (toks / gen).toFixed(1) + ' tok/s' : ''}  |  ${((end - t0) / 1000).toFixed(1)} s total`;
    return { ok: true, content };
  } catch (e) { if (e.name === 'AbortError') { paint(); stats.textContent = 'Stopped.'; } else { out.innerHTML = `<div class="dc-err">${esc(e.message)}</div>`; stats.textContent = ''; } return { ok: false }; }
}
async function cmpRun() {
  const prompt = $('#cmpPrompt').value.trim(); if (!prompt) return toast('Type a prompt first.', 2500);
  if (CMP.running) return; CMP.running = true; CMP.ac = new AbortController(); $('#cmpRun').disabled = true; $('#cmpStop').disabled = false;
  const st = t => $('#cmpStatus').textContent = t, sys = $('#cmpSys').checked ? (cfg.systemPrompt || cfg.system || '') : '';
  try {
    for (const col of cmpCols()) {
      const v = col.querySelector('.cmp-sel').value; if (!v) { toast('Pick a model for both columns.', 3000); break; }
      col.querySelector('.cmp-out').innerHTML = ''; col.querySelector('.stats').textContent = '';
    }
    for (const col of cmpCols()) {
      if (CMP.ac.signal.aborted) break; const v = col.querySelector('.cmp-sel').value; if (!v) break;
      let model = v;
      if (cfg.mode === 'local') { const x = models.find(m => m.path === v); if (!x) continue; if (!await cmpEnsure(x, t => { st(t); col.querySelector('.cmp-out').innerHTML = `<span class="hint">${esc(t)}</span>`; })) { col.querySelector('.cmp-out').innerHTML = '<div class="dc-err">The model could not be loaded.</div>'; continue; } model = loaded.alias || apiId(x); }
      st('Answering: ' + (cfg.mode === 'local' ? models.find(m => m.path === v).name : v));
      await cmpStream(col, model, prompt, sys, CMP.ac.signal);
    }
  } finally { CMP.running = false; $('#cmpRun').disabled = false; $('#cmpStop').disabled = true; st(''); }
}
$('#cmpRun').onclick = cmpRun; $('#cmpStop').onclick = () => CMP.ac && CMP.ac.abort();
$('#cmpPrompt').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) cmpRun(); });
if (typeof onViewChange === 'function') { const _v = onViewChange; onViewChange = function (v) { _v(v); if (v === 'compare') cmpFill(); }; }
