'use strict';
/* Phase 2 - chat editing: versions (branches) of a message, editing sent messages, continuing a reply,
   and per-chat system prompt / sampling settings.

   Storage model (backward compatible): chat.messages is always the ACTIVE conversation path, exactly as before.
   When you edit or regenerate a message, the old version of "that message and everything after it" is parked in
   chat.groups[gid].list and the new one becomes active. The first message of each version carries bg = gid.
   groups[gid] = { cur: <index of the active version>, list: [ <parked tail> | null for the active one, ... ] } */

/* ---------- helpers ---------- */
function allMsgs(c) { const out = [...c.messages]; Object.values(c.groups || {}).forEach(g => (g.list || []).forEach(t => t && out.push(...t))); return out; }
function branchInfo(c, m) { const g = m.bg && c.groups && c.groups[m.bg]; return g && g.list.length > 1 ? { gid: m.bg, cur: g.cur, n: g.list.length } : null; }
const headIndex = (c, gid) => c.messages.findIndex(x => x.bg === gid);

/* free attachment data of removed messages, unless another version of the chat still uses the same file */
function releaseAtt(c, removed) {
  const used = new Set(); allMsgs(c).forEach(m => (m.att || []).forEach(a => used.add(a.id)));
  removed.forEach(m => (m.att || []).forEach(a => { if (!used.has(a.id)) ATT.del(a); }));
}

/* ---------- versions ---------- */
function startBranch(c, idx) {                // park the current tail from idx on and open an empty slot for the new version
  const m = c.messages[idx]; if (!c.groups) c.groups = {};
  let gid = m.bg; if (!gid || !c.groups[gid]) { gid = m.bg = uid(); c.groups[gid] = { cur: 0, list: [null] }; }
  const g = c.groups[gid], prev = g.cur;
  g.list[g.cur] = c.messages.splice(idx); g.list.push(null); g.cur = g.list.length - 1;
  return { gid, prev };
}
function abandonBranch(c, gid, prev) {         // the new version produced nothing: put the previous one back
  const g = c.groups && c.groups[gid]; if (!g) return;
  const i = headIndex(c, gid); if (i >= 0) c.messages.splice(i);
  g.list.splice(g.cur, 1); const tail = g.list[prev]; if (!tail) return;
  g.list[prev] = null; g.cur = prev; c.messages.push(...tail);
}
function switchBranch(c, gid, k) {
  const g = c.groups && c.groups[gid], i = headIndex(c, gid); if (!g || i < 0 || k < 0 || k >= g.list.length || k === g.cur) return;
  g.list[g.cur] = c.messages.splice(i); c.messages.push(...g.list[k]); g.list[k] = null; g.cur = k;
}
function flip(idx, dir) {
  if (streaming) return toast('Stop the current reply first.', 1800);
  const c = curChat(), m = c.messages[idx], bi = branchInfo(c, m); if (!bi) return;
  const box = $('#messages'), top = box.scrollTop;
  switchBranch(c, bi.gid, (bi.cur + dir + bi.n) % bi.n); saveStore(); renderMessages(); box.scrollTop = top;
}
function regenerateAt(idx) {
  if (streaming) return toast('Stop the current reply first.', 1800);
  const c = curChat(), m = c.messages[idx]; if (!m || m.role !== 'assistant' || !genPreflight()) return;
  const b = startBranch(c, idx); saveStore(); renderMessages(); generate({ bg: b.gid, branch: b });
}
function deleteMessage(idx) {
  if (streaming) return toast('Stop the current reply first.', 1800);
  const c = curChat(), m = c.messages[idx], bi = branchInfo(c, m); let removed;
  if (bi) {                                    // delete this version (and what followed it); show the neighbouring version
    const g = c.groups[bi.gid]; removed = c.messages.splice(idx); g.list.splice(g.cur, 1);
    g.cur = Math.min(g.cur, g.list.length - 1); const tail = g.list[g.cur]; g.list[g.cur] = null; c.messages.push(...tail); toast('Deleted this version', 1800);
  } else removed = c.messages.splice(idx, 1);
  releaseAtt(c, removed); saveStore(); renderMessages();
}

/* ---------- edit a sent message ---------- */
function editMessage(idx) {
  if (streaming) return toast('Stop the current reply first.', 1800);
  const c = curChat(), m = c.messages[idx], el = $('#messages').children[idx]; if (!m || !el || el.querySelector('.editbox')) return;
  const box = document.createElement('div'); box.className = 'editbox';
  box.innerHTML = `<textarea rows="3"></textarea><div class="editbtns"><span class="hint">Save &amp; regenerate keeps the old version; flip between them with the arrows.</span><button class="btn" data-e="cancel">Cancel</button><button class="btn" data-e="save">Save</button><button class="btn primary" data-e="regen">Save &amp; regenerate</button></div>`;
  const ta = box.querySelector('textarea'); ta.value = m.content || '';
  const old = el.querySelector('.body'); if (old) old.replaceWith(box); else el.querySelector('.who').after(box);
  el.querySelector('.actions').style.display = 'none';
  const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 320) + 'px'; }; ta.oninput = grow; grow(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  const text = () => ta.value.trim(), need = () => { if (!text() && !(m.att && m.att.length)) { toast('Write something first.', 1500); return false; } return true; };
  box.querySelector('[data-e=cancel]').onclick = () => renderMessages();
  box.querySelector('[data-e=save]').onclick = () => { if (!need()) return; m.content = text(); saveStore(); renderMessages(); };
  box.querySelector('[data-e=regen]').onclick = () => {
    if (!need() || !genPreflight()) return;
    const b = startBranch(c, idx), nm = { role: 'user', content: text(), bg: b.gid }; if (m.att && m.att.length) nm.att = m.att.map(a => ({ ...a }));
    c.messages.push(nm); saveStore(); renderMessages(); generate({ branch: b });
  };
  ta.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); renderMessages(); } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); box.querySelector('[data-e=regen]').click(); } });
}

/* ---------- continue a cut-off reply ---------- */
function continueMessage(idx) {
  if (streaming) return toast('Stop the current reply first.', 1800);
  const c = curChat(), m = c.messages[idx]; if (!m || m.role !== 'assistant' || idx !== c.messages.length - 1) return;
  if (!m.content || /^\s*\*\*Error:\*\*/.test(m.content)) return toast('There is nothing to continue yet. Use Regenerate.', 2500);
  if (!genPreflight()) return; generate({ cont: m });
}

/* ---------- per-chat settings ---------- */
const CS_FIELDS = [
  { k: 'temperature', label: 'Temperature', step: .05, min: 0, max: 2 },
  { k: 'topP', label: 'Top P', step: .01, min: 0, max: 1, on: 'topPOn' },
  { k: 'topK', label: 'Top K', step: 1, min: 0 },
  { k: 'minP', label: 'Min P', step: .01, min: 0, max: 1, on: 'minPOn' },
  { k: 'repeat', label: 'Repeat penalty', step: .05, min: 0, on: 'repeatOn' },
  { k: 'maxTokens', label: 'Max response tokens', step: 64, min: 1, on: 'limitOn' }
];
function effParams(c) {
  const p = { ...cfg.params }, o = (c && c.params) || {};
  CS_FIELDS.forEach(f => { if (o[f.k] !== undefined) { p[f.k] = o[f.k]; if (f.on) p[f.on] = true; } });
  return p;
}
const effSystem = c => (c && typeof c.sys === 'string') ? c.sys : (cfg.systemPrompt || '');
const hasOverrides = c => !!c && (typeof c.sys === 'string' || (c.params && Object.keys(c.params).length > 0) || (c.think !== undefined && c.think !== null));
function updateChatSetBtn() { const b = $('#btnChatSet'), c = curChat(); if (!b) return; const on = hasOverrides(c); b.classList.toggle('on', on); b.title = on ? 'This chat has its own settings (click to change)' : 'Chat settings: system prompt and sampling for this chat only'; }

let csBuilt = false;
function buildChatSettings() {
  if (csBuilt) return; csBuilt = true;
  const w = document.createElement('div'); w.id = 'chatSetModal'; w.className = 'modal-wrap hidden';
  w.innerHTML = `<div class="modal-box"><div class="modal-head"><b id="csTitle">Chat settings</b><button class="icon-btn" id="csClose">&#10005;</button></div>
    <div class="hint">These apply to this chat only. Anything left unticked follows your global settings.</div>
    <label class="cs-row"><input type="checkbox" id="cs_sysOn"> Custom system prompt</label>
    <textarea id="cs_sys" rows="5" placeholder="You are a helpful assistant."></textarea>
    <div id="cs_fields">${CS_FIELDS.map(f => `<label class="cs-row"><input type="checkbox" data-k="${f.k}"><span class="cs-l">${f.label}</span><input type="number" data-v="${f.k}" step="${f.step}" min="${f.min}"${f.max !== undefined ? ` max="${f.max}"` : ''}></label>`).join('')}</div>
    <label class="cs-row"><input type="checkbox" id="cs_thinkOn"><span class="cs-l">Thinking</span><select id="cs_think"><option value="on">On</option><option value="off">Off</option></select></label>
    <div class="modal-foot"><button class="btn" id="csReset">Reset to global</button><button class="btn primary" id="csDone">Done</button></div></div>`;
  document.body.appendChild(w);
  const close = () => { w.classList.add('hidden'); updateChatSetBtn(); };
  $('#csClose').onclick = $('#csDone').onclick = close;
  w.addEventListener('click', e => { if (e.target === w) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !w.classList.contains('hidden')) close(); });
  $('#cs_sysOn').onchange = e => { const c = curChat(); if (e.target.checked) c.sys = $('#cs_sys').value; else delete c.sys; $('#cs_sys').disabled = !e.target.checked; saveStore(); };
  $('#cs_sys').oninput = e => { const c = curChat(); if ($('#cs_sysOn').checked) { c.sys = e.target.value; saveStore(); } };
  CS_FIELDS.forEach(f => {
    const cb = $(`[data-k=${f.k}]`, w), num = $(`[data-v=${f.k}]`, w);
    const set = () => { const c = curChat(); if (!c.params) c.params = {}; const v = parseFloat(num.value); if (cb.checked && !isNaN(v)) c.params[f.k] = v; else delete c.params[f.k]; num.disabled = !cb.checked; saveStore(); };
    cb.onchange = () => { if (cb.checked && isNaN(parseFloat(num.value))) num.value = cfg.params[f.k]; set(); }; num.onchange = set;
  });
  const th = () => { const c = curChat(); if ($('#cs_thinkOn').checked) c.think = $('#cs_think').value === 'on'; else delete c.think; $('#cs_think').disabled = !$('#cs_thinkOn').checked; saveStore(); };
  $('#cs_thinkOn').onchange = th; $('#cs_think').onchange = th;
  $('#csReset').onclick = () => { const c = curChat(); delete c.sys; delete c.params; delete c.think; saveStore(); fillChatSettings(); updateChatSetBtn(); };
}
function fillChatSettings() {
  const c = curChat(), w = $('#chatSetModal'); $('#csTitle').textContent = 'Chat settings' + (c.title && c.title !== 'Unnamed Chat' ? ' - ' + c.title.slice(0, 40) : '');
  $('#cs_sysOn').checked = typeof c.sys === 'string'; $('#cs_sys').value = typeof c.sys === 'string' ? c.sys : (cfg.systemPrompt || ''); $('#cs_sys').disabled = typeof c.sys !== 'string';
  CS_FIELDS.forEach(f => { const has = c.params && c.params[f.k] !== undefined, cb = $(`[data-k=${f.k}]`, w), num = $(`[data-v=${f.k}]`, w); cb.checked = !!has; num.value = has ? c.params[f.k] : cfg.params[f.k]; num.disabled = !has; });
  const hasT = c.think !== undefined && c.think !== null; $('#cs_thinkOn').checked = hasT; $('#cs_think').value = hasT ? (c.think ? 'on' : 'off') : ((cfg.think && cfg.think.on === false) ? 'off' : 'on'); $('#cs_think').disabled = !hasT;
}
function openChatSettings() { if (!curChat()) newChat(); buildChatSettings(); fillChatSettings(); $('#chatSetModal').classList.remove('hidden'); }
$('#btnChatSet').onclick = openChatSettings;
