'use strict';
/* Phase 7: Library tab (documents for chat) and the retrieval step used by generate(). */
const LIB = {
  docs: [], count: 0, timer: 0, busy: 0,
  on(c) { if (!LIB.count) return false; if (c && c.docs !== undefined) return !!c.docs; return cfg.docs.defaultOn !== false; },
  async retrieve(q) { const r = await api('/api/docs/search', { query: q, k: cfg.docs.topK || 5 }); return r.hits || []; },
};
const libMb = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1000)) + ' KB';
async function libRefresh() {
  let r; try { r = await api('/api/docs/list'); } catch { return; }
  LIB.docs = r.docs; LIB.count = r.docs.length; LIB.embedding = r.embedding; if (typeof updateToolBtns === 'function') updateToolBtns();
  if ($('#view-library').classList.contains('hidden')) return;
  const box = $('#libList');
  box.innerHTML = r.docs.length ? `<table class="dc-q"><thead><tr><th>Document</th><th>Size</th><th>Passages</th><th>Search</th><th title="Let the public chat page's assistant read this document. Visitors never see the file."><label style="cursor:pointer"><input type="checkbox" id="libPubAll"> Public AI</label></th><th></th></tr></thead><tbody>${r.docs.map(d => {
    const e = d.emb, st = !e ? 'Keywords' : e.state === 'done' ? 'Keywords + meaning' : e.state === 'working' ? `Indexing ${e.done}/${e.total}...` : 'Embedding failed';
    return `<tr><td><b>${esc(d.name)}</b><div class="dc-fn">${esc(new Date(d.at).toLocaleDateString())}</div></td><td>${libMb(d.chars)}</td><td>${d.chunks}</td><td>${e && e.state === 'error' ? `<span class="fit no" title="${esc(e.err)}">${st}</span>` : st}</td><td><input type="checkbox" data-pub="${esc(d.id)}" ${d.pub ? 'checked' : ''} title="Let the public chat's assistant read this document"></td><td style="text-align:right"><button class="btn" data-del="${esc(d.id)}">Remove</button></td></tr>`;
  }).join('')}</tbody></table>` : '<div class="hint">No documents yet.</div>';
  $$('[data-del]', box).forEach(b => b.onclick = async () => { await api('/api/docs/delete', { id: b.dataset.del }); libRefresh(); });
  $$('[data-pub]', box).forEach(b => b.onchange = async () => { await api('/api/docs/share', { id: b.dataset.pub, pub: b.checked }); libRefresh(); });
  const all = $('#libPubAll', box); if (all) { all.checked = r.docs.length > 0 && r.docs.every(d => d.pub); all.indeterminate = !all.checked && r.docs.some(d => d.pub); all.onchange = async () => { await api('/api/docs/share', { ids: r.docs.map(d => d.id), pub: all.checked }); libRefresh(); }; }
  const working = r.docs.some(d => d.emb && d.emb.state === 'working'), err = r.embedding && r.embedding.error;
  $('#libEmbStatus').textContent = err ? err : working ? 'Indexing in the background...' : (r.embedModel ? (r.embedding.ready ? 'Embedding model is running.' : 'Embedding model starts when needed.') : '');
  clearTimeout(LIB.timer); if (working || LIB.busy) LIB.timer = setTimeout(libRefresh, 1500);
}
async function libAddFiles(files) {
  for (const f of files) {
    const id = 'lib' + uid(); LIB.busy++; $('#libStatus').textContent = `Reading ${f.name}...`;
    try {
      const a = await ATT.process(f, id, s => { $('#libStatus').textContent = `Reading ${f.name}: ${s}`; });
      if (a.kind !== 'text') { toast(`${f.name}: ${a.note || 'cannot be read as text'}`, 6000); continue; }
      a.id = id; const text = await ATT.text(a); ATT.del(a);
      $('#libStatus').textContent = `Adding ${f.name}...`;
      const r = await api('/api/docs/add', { name: f.name, text, kind: a.note || '' }); if (r.error) toast(`${f.name}: ${r.error}`, 6000);
    } catch (e) { toast(`${f.name}: ${e.message}`, 6000); } finally { LIB.busy--; }
  }
  $('#libStatus').textContent = ''; libRefresh();
}
$('#libAdd').onclick = () => $('#libFile').click();
$('#libFile').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) libAddFiles(f); };
const drop = $('#libDrop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { const f = [...(e.dataTransfer.files || [])]; if (f.length) libAddFiles(f); });
drop.onclick = () => $('#libFile').click();

function libSettings() {
  const s = $('#libEmbed'); s.innerHTML = '<option value="">None (keyword search only)</option>' + models.map(m => `<option value="${esc(m.path)}">${esc(m.name)}</option>`).join('');
  s.value = cfg.docs.embedModel || ''; $('#libGpu').checked = !!cfg.docs.gpu; $('#libK').value = cfg.docs.topK || 5; $('#libKv').textContent = cfg.docs.topK || 5; $('#libDefault').checked = cfg.docs.defaultOn !== false;
}
$('#libEmbed').onchange = async e => { cfg.docs.embedModel = e.target.value; await api('/api/config', cfg); const r = await api('/api/docs/reembed'); libRefresh(); if (e.target.value) toast('Indexing your documents with this model...', 3000); };
$('#libGpu').onchange = e => { cfg.docs.gpu = e.target.checked; saveCfg(); };
$('#libK').oninput = e => { cfg.docs.topK = +e.target.value; $('#libKv').textContent = e.target.value; saveCfg(); };
$('#libDefault').onchange = e => { cfg.docs.defaultOn = e.target.checked; saveCfg(); };
$('#libReembed').onclick = async () => { await api('/api/config', cfg); await api('/api/docs/reembed'); libRefresh(); };
$('#libQ').addEventListener('keydown', async e => {
  if (e.key !== 'Enter' || !e.target.value.trim()) return;
  $('#libHits').innerHTML = '<div class="hint">Searching...</div>';
  const r = await api('/api/docs/search', { query: e.target.value, k: cfg.docs.topK || 5 });
  $('#libHits').innerHTML = (r.hits || []).map((h, i) => `<div class="src"><b>[${i + 1}]</b> ${esc(h.doc)} <small>part ${h.n} of ${h.of} &middot; ${esc(h.via)}</small><div class="srct">${esc(h.text.slice(0, 500))}</div></div>`).join('') || `<div class="hint">${r.error ? esc(r.error) : 'Nothing relevant found.'}</div>`;
});
if (typeof onViewChange === 'function') { const _v = onViewChange; onViewChange = function (v) { _v(v); if (v === 'library') { libSettings(); libRefresh(); } }; }
libRefresh();
