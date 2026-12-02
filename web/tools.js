'use strict';
/* Phase 7: tools (built-in, scripts, MCP), approvals, notes (memory), and what gets added to each request.
   generate() in app.js calls EXTRA.* and stepsHtml/sourcesHtml. */
const TL = { defs: [], mcpTimer: 0, mem: [] };
const BI = [   // name, label, what it does, on by default, can change things
  ['get_datetime', 'Date and time', 'Tells the model the current date and time.', true, false],
  ['calculate', 'Calculator', 'Exact arithmetic (models are often wrong at maths).', true, false],
  ['web_search', 'Web search', 'Searches the web (DuckDuckGo, or your SearXNG server).', false, false],
  ['fetch_url', 'Read web pages', 'Downloads a page and gives the model its text.', false, false],
  ['list_files', 'List files', 'Lists files in the shared folder.', false, false],
  ['read_file', 'Read files', 'Reads text files in the shared folder.', false, false],
  ['write_file', 'Write files', 'Creates or overwrites files in the shared folder.', false, true],
  ['remember', 'Remember notes', 'Lets the model save short notes about you for later chats.', false, false],
  ['search_documents', 'Search my documents', 'Lets the model look things up in your library (when the library has documents).', false, false],
];
const biOn = n => { const e = cfg.tools.builtin[n]; return e ? e.on !== false : (BI.find(x => x[0] === n) || [])[3]; };
const policyOf = (name, d) => (cfg.tools.policy || {})[name] || (d && d.safe ? 'allow' : 'ask');
const toolsOnFor = c => !!c && (c.tools === undefined ? !!cfg.tools.defaultOn : !!c.tools);
const short = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; };

/* ---------------- what generate() asks for ---------------- */
const EXTRA = {
  stepMessages(x) {
    const out = [];
    for (const st of x.steps) {
      out.push({ role: 'assistant', content: st.text || '', tool_calls: st.calls.map(k => ({ id: k.id, type: 'function', function: { name: k.name, arguments: k.argsText || '{}' } })) });
      for (const k of st.calls) out.push({ role: 'tool', tool_call_id: k.id, content: k.result || '(no result)' });
    }
    return out;
  },
  async tools(c) {
    if (!toolsOnFor(c)) return [];
    let r; try { if (cfg.tools.mcp.some(s => s.on !== false)) toast('Connecting tools...', 1500); r = await api('/api/tools/list', { wait: true }); } catch { return []; }
    TL.defs = (r.tools || []).filter(d => policyOf(d.name, d) !== 'deny');
    return TL.defs;
  },
  async context(c, opts) {
    const parts = []; let sources = null;
    if (cfg.memory && cfg.memory.on !== false) {
      try { const m = await api('/api/memory', {}); if (m.notes && m.notes.length) parts.push('Notes about the user (saved earlier; use them when relevant, do not mention them unless it helps):\n' + m.notes.map(n => '- ' + n.text).join('\n')); } catch { }
    }
    if (!opts.cont && typeof LIB !== 'undefined' && LIB.on(c)) {
      const last = [...c.messages].reverse().find(x => x.role === 'user');
      if (last && last.content) {
        const prev = c.messages.filter(x => x.role === 'user'); const q = (last.content.length < 40 && prev.length > 1 ? prev[prev.length - 2].content + ' ' : '') + last.content;
        const hits = await LIB.retrieve(q);
        if (hits.length) {
          sources = hits.map((h, i) => ({ n: i + 1, doc: h.doc, part: h.n, of: h.of, text: h.text, via: h.via }));
          parts.push("Excerpts from the user's documents. Use them to answer when they are relevant and cite them like [1]. If they do not contain the answer, say so instead of guessing.\n\n" + hits.map((h, i) => `[${i + 1}] ${h.doc} (part ${h.n} of ${h.of})\n${h.text}`).join('\n\n'));
        }
      }
    }
    return { text: parts.join('\n\n'), sources };
  },
  async runRound({ c, m, msgs, calls, ac, defs, repaint, resetText }) {
    const step = { text: m.content, reasoning: m.reasoning, calls: [] };
    (m.steps || (m.steps = [])).push(step);
    const recs = calls.map(k => { let args = null, err = ''; try { args = JSON.parse(k.args || '{}'); if (typeof args !== 'object' || args === null || Array.isArray(args)) throw 0; } catch { err = 'The arguments were not a valid JSON object.'; } return { id: k.id || 'call_' + Math.random().toString(36).slice(2, 10), name: k.name, argsText: k.args || '{}', args, status: err ? 'error' : 'waiting', result: err ? 'Error: ' + err : '', images: [], ms: 0 }; });
    step.calls.push(...recs);
    msgs.push({ role: 'assistant', content: step.text || '', tool_calls: recs.map(k => ({ id: k.id, type: 'function', function: { name: k.name, arguments: k.argsText } })) });
    repaint();
    for (const k of recs) {
      if (k.status === 'waiting') {
        const d = defs.find(x => x.name === k.name);
        if (ac.signal.aborted) { k.status = 'denied'; k.result = 'Canceled by the user.'; }
        else if (!d) { k.status = 'error'; k.result = `Error: there is no tool called "${k.name}". Available: ${defs.map(x => x.name).join(', ')}.`; }
        else {
          const pol = policyOf(k.name, d), allowedChat = (c.toolAllow || []).includes(k.name);
          let ok = pol === 'allow' || allowedChat; if (d.danger && pol !== 'allow' && !allowedChat) ok = false;
          if (pol === 'deny') { k.status = 'denied'; k.result = 'The user has turned this tool off.'; }
          else {
            if (!ok) { k.status = 'asking'; repaint(); const dec = await TOOLS.approve(k, d, ac.signal); if (dec === 'chat') (c.toolAllow || (c.toolAllow = [])).push(k.name); if (dec === 'always') { cfg.tools.policy[k.name] = 'allow'; saveCfg(); } ok = dec !== 'deny'; }
            if (!ok) { k.status = 'denied'; k.result = ac.signal.aborted ? 'Canceled by the user.' : 'The user did not allow this tool call.'; }
            else { k.status = 'running'; repaint(); const t0 = performance.now(); try { const r = await api('/api/tools/call', { name: k.name, args: k.args }); k.result = r.text || ''; k.images = (r.images || []).filter(u => u.length < 400000).slice(0, 3); k.status = r.isError || r.ok === false ? 'error' : 'done'; } catch (e) { k.status = 'error'; k.result = 'Error: ' + e.message; } k.ms = Math.round(performance.now() - t0); }
          }
        }
      }
      msgs.push({ role: 'tool', tool_call_id: k.id, content: k.result || '(no result)' });
      repaint();
    }
    m.content = ''; m.reasoning = ''; resetText(); repaint(); saveStore();
  },
};

/* ---------------- approval dialog ---------------- */
const TOOLS = {
  approve(k, d, signal) {
    return new Promise(done => {
      const mod = $('#toolModal'), act = $('#tmActions'); act.innerHTML = '';
      const fin = v => { mod.classList.add('hidden'); document.removeEventListener('keydown', onKey); signal.removeEventListener('abort', onAbort); done(v); };
      const onKey = e => { if (e.key === 'Escape') fin('deny'); }, onAbort = () => fin('deny');
      $('#tmTitle').textContent = d.danger ? 'Allow this tool? It can change things' : 'Allow this tool?';
      $('#tmBody').innerHTML = `<div class="tm-name"><b>${esc(k.name)}</b> <span class="tag">${esc(d.source)}</span></div><div class="hint">${esc(short(d.description, 220))}</div><pre class="tm-args">${esc(short(JSON.stringify(k.args, null, 2), 2500))}</pre>${approveEgress(k, d)}${d.danger ? '<div class="hint warnc">This tool can write files or run programs on your PC. Check the details above.</div>' : ''}<div class="hint">The model asked for this while answering. Nothing runs until you allow it.</div>`;
      const mk = (label, v, cls) => { const b = document.createElement('button'); b.className = 'btn ' + (cls || ''); b.textContent = label; b.onclick = () => fin(v); act.appendChild(b); return b; };
      mk('Allow once', 'once', 'primary'); mk('Allow in this chat', 'chat'); if (!d.danger) mk('Always allow', 'always'); const deny = mk('Deny', 'deny');
      document.addEventListener('keydown', onKey); signal.addEventListener('abort', onAbort); mod.classList.remove('hidden'); deny.focus();
    });
  },
};

function approveEgress(k, d) {       // plain words about where the data goes
  let t = d.egress || '', leaves = !/^Stays on this PC/.test(t);
  if (k.name === 'fetch_url' && k.args && k.args.url) { try { t = 'Contacts ' + new URL(k.args.url).host + ' (the address you see above is sent to that site)'; } catch { } }
  return t ? `<div class="tm-egress ${leaves ? 'leaves' : ''}"><b>${leaves ? 'Leaves this PC:' : 'Stays here:'}</b> ${esc(t.replace(/^Stays on this PC$/, 'nothing is sent anywhere'))}</div>` : '';
}

/* ---------------- how tool steps and sources look in a message ---------------- */
const STATUS = { waiting: 'queued', asking: 'waiting for you', running: 'running...', done: 'done', error: 'failed', denied: 'not allowed' };
function stepsHtml(m) {
  return (m.steps || []).map(st => `${st.text && st.text.trim() ? `<div class="st-text">${esc(short(st.text.trim(), 600))}</div>` : ''}${st.calls.map(k => {
    const args = k.args ? Object.entries(k.args).map(([a, b]) => `${a}: ${typeof b === 'string' ? '"' + short(b, 40) + '"' : short(JSON.stringify(b), 40)}`).join(', ') : '';
    return `<details class="toolcall ${k.status}"${k.status === 'asking' ? ' open' : ''}><summary><span class="ti">&#128295;</span> <b>${esc(k.name)}</b> <span class="targs">${esc(short(args, 70))}</span> <span class="tst">${STATUS[k.status] || ''}${k.ms ? ' &middot; ' + (k.ms / 1000).toFixed(1) + ' s' : ''}</span></summary><div class="tbody"><div class="tl">Arguments</div><pre>${esc(short(JSON.stringify(k.args ?? k.argsText, null, 2), 4000))}</pre>${k.result ? `<div class="tl">Result</div><pre>${esc(short(k.result, 6000))}</pre>` : ''}${(k.images || []).map(u => `<img class="timg" src="${esc(u)}" alt="">`).join('')}</div></details>`;
  }).join('')}`).join('');
}
function sourcesHtml(m) {
  if (!m.sources || !m.sources.length) return '';
  return `<details class="sources"><summary>Sources (${m.sources.length})</summary>${m.sources.map(s => `<div class="src"><b>[${s.n}]</b> ${esc(s.doc)} <small>part ${s.part} of ${s.of} &middot; found by ${esc(s.via)}</small><div class="srct">${esc(short(s.text, 700))}</div></div>`).join('')}</details>`;
}
function wireToolMsg() { }

/* ---------------- composer buttons ---------------- */
function updateToolBtns() {
  const c = curChat(), t = $('#btnTools'), d = $('#btnDocs'); if (!t) return;
  const on = toolsOnFor(c); t.classList.toggle('on', on);
  const n = BI.filter(b => biOn(b[0])).length + cfg.tools.scripts.filter(s => s.on !== false).length + cfg.tools.mcp.filter(s => s.on !== false).length;
  t.title = on ? `Tools are ON for this chat (${n} enabled). Click to turn off. Set them up in Settings > Tools.` : 'Tools are off for this chat. Click to turn on (set them up in Settings > Tools).';
  if (typeof LIB !== 'undefined') { const lo = LIB.on(c); d.classList.toggle('on', lo); d.title = lo ? 'Your document library is used in this chat. Click to turn off.' : (LIB.count ? 'Click to use your document library in this chat.' : 'Your library is empty. Add documents in the Library tab.'); }
}
$('#btnTools').onclick = () => { if (!curChat()) newChat(); const c = curChat(); c.tools = !toolsOnFor(c); saveStore(); updateToolBtns(); if (c.tools && !BI.some(b => biOn(b[0]))) toast('Tools are on, but none are enabled yet. See Settings > Tools.', 4000); };
$('#btnDocs').onclick = () => { if (!curChat()) newChat(); const c = curChat(); c.docs = !LIB.on(c); saveStore(); updateToolBtns(); };
if (typeof updateChatSetBtn === 'function') { const _u = updateChatSetBtn; updateChatSetBtn = function () { _u(); updateToolBtns(); }; }

/* ---------------- Settings > Tools ---------------- */
const ESCV = s => esc(String(s == null ? '' : s));
const savedNow = () => api('/api/config', cfg).catch(() => { });
function renderBuiltin() {
  $('#tl_builtin').innerHTML = BI.map(([n, label, desc, , danger]) => `<div class="tl-row"><label class="lbl chk"><input type="checkbox" data-bi="${n}" ${biOn(n) ? 'checked' : ''}> <b>${label}</b></label><select data-pol="${n}"><option value="">${danger ? 'Ask' : (BI.find(x => x[0] === n)[3] && n !== 'remember' ? 'Allow' : 'Ask')}</option><option value="ask">Ask every time</option><option value="allow">Allow</option><option value="deny">Never</option></select><div class="hint">${desc}</div></div>`).join('');
  $$('#tl_builtin [data-bi]').forEach(b => b.onchange = () => { cfg.tools.builtin[b.dataset.bi] = { on: b.checked }; saveCfg(); updateToolBtns(); });
  $$('#tl_builtin [data-pol]').forEach(s => { s.value = (cfg.tools.policy || {})[s.dataset.pol] || ''; s.onchange = () => { if (s.value) { if (s.value === 'allow' && ['write_file'].includes(s.dataset.pol) && !confirm('Allow the model to create and overwrite files in your shared folder without asking?')) { s.value = (cfg.tools.policy || {})[s.dataset.pol] || ''; return; } cfg.tools.policy[s.dataset.pol] = s.value; } else delete cfg.tools.policy[s.dataset.pol]; saveCfg(); }; });
}
function renderScripts() {
  const box = $('#tl_scripts');
  box.innerHTML = cfg.tools.scripts.map((s, i) => `<div class="tl-card" data-i="${i}"><div class="row-gap"><label class="lbl chk" style="margin:0"><input type="checkbox" data-f="on" ${s.on !== false ? 'checked' : ''}> On</label><select data-f="policy" title="Approval"><option value="">Ask every time</option><option value="allow">Allow</option><option value="deny">Never</option></select><span class="spacer"></span><button class="btn" data-del>Remove</button></div>
    <input type="text" data-f="name" placeholder="Name (letters, numbers, _)" value="${ESCV(s.name)}"><input type="text" data-f="description" placeholder="What it does (the model reads this)" value="${ESCV(s.description)}"><input type="text" data-f="command" placeholder="Command, for example: python C:\\tools\\lookup.py" value="${ESCV(s.command)}"><input type="text" data-f="cwd" placeholder="Working folder (optional)" value="${ESCV(s.cwd)}"><input type="number" data-f="timeout" min="1" max="600" placeholder="Seconds" value="${s.timeout || 30}" style="max-width:110px">
    <div class="hint">Arguments the model can give:</div>${(s.params || []).map((p, j) => `<div class="row-gap" data-j="${j}"><input type="text" data-p="name" placeholder="name" value="${ESCV(p.name)}" style="width:120px"><select data-p="type">${['string', 'number', 'integer', 'boolean'].map(t => `<option ${p.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select><input type="text" data-p="description" placeholder="description" value="${ESCV(p.description)}" style="flex:1"><label class="lbl chk" style="margin:0"><input type="checkbox" data-p="required" ${p.required ? 'checked' : ''}> needed</label><button class="btn" data-pdel>&times;</button></div>`).join('')}<button class="btn" data-padd>Add argument</button></div>`).join('') || '<div class="hint">No scripts yet.</div>';
  $$('.tl-card', box).forEach(card => { const s = cfg.tools.scripts[+card.dataset.i], pk = 'script_' + String(s.name || '').replace(/[^A-Za-z0-9_\-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
    const pol = card.querySelector('[data-f=policy]'); pol.value = (cfg.tools.policy || {})[pk] || '';
    pol.onchange = () => { const k = 'script_' + String(s.name || '').replace(/[^A-Za-z0-9_\-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40); if (pol.value === 'allow' && !confirm('Allow this script to run without asking each time? It runs with your permissions.')) { pol.value = ''; return; } if (pol.value) cfg.tools.policy[k] = pol.value; else delete cfg.tools.policy[k]; saveCfg(); };
    $$('[data-f]', card).forEach(el => { if (el.dataset.f === 'policy') return; el.onchange = () => { s[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (parseInt(el.value, 10) || 30) : el.value.trim(); saveCfg(); updateToolBtns(); }; });
    $$('[data-j]', card).forEach(row => { const p = s.params[+row.dataset.j]; $$('[data-p]', row).forEach(el => el.onchange = () => { p[el.dataset.p] = el.type === 'checkbox' ? el.checked : el.value.trim(); saveCfg(); }); row.querySelector('[data-pdel]').onclick = () => { s.params.splice(+row.dataset.j, 1); saveCfg(); renderScripts(); }; });
    card.querySelector('[data-padd]').onclick = () => { (s.params || (s.params = [])).push({ name: '', type: 'string', description: '', required: false }); renderScripts(); };
    card.querySelector('[data-del]').onclick = () => { if (confirm('Remove this script?')) { cfg.tools.scripts.splice(+card.dataset.i, 1); saveCfg(); renderScripts(); updateToolBtns(); } }; });
}
function mcpStatusHtml(st) { if (!st) return '<span class="hint">Not connected yet.</span>'; const cls = st.state === 'ready' ? 'ok' : st.state === 'error' ? 'no' : ''; return `<span class="fit ${cls}">${st.state === 'ready' ? 'Connected' : st.state === 'error' ? 'Problem' : st.state === 'starting' ? 'Starting...' : 'Not connected'}</span> ${st.state === 'ready' ? `<span class="hint">${st.tools.length} tool${st.tools.length === 1 ? '' : 's'}: ${ESCV(short(st.tools.join(', '), 160))}</span>` : ''}${st.error ? `<div class="hint warnc">${ESCV(st.error)}</div>` : ''}`; }
async function renderMcp() {
  const box = $('#tl_mcp'); let status = {}; try { (await api('/api/mcp/status')).servers.forEach(s => status[s.id] = s); } catch { }
  box.innerHTML = cfg.tools.mcp.map((s, i) => `<div class="tl-card" data-i="${i}"><div class="row-gap"><label class="lbl chk" style="margin:0"><input type="checkbox" data-f="on" ${s.on !== false ? 'checked' : ''}> On</label><select data-f="type"><option value="stdio" ${s.type !== 'http' ? 'selected' : ''}>Local program (stdio)</option><option value="http" ${s.type === 'http' ? 'selected' : ''}>Remote address (HTTP)</option></select><span class="spacer"></span><button class="btn" data-con>Connect / test</button><button class="btn" data-del>Remove</button></div>
    <input type="text" data-f="name" placeholder="Name" value="${ESCV(s.name)}">
    ${s.type === 'http' ? `<input type="text" data-f="url" placeholder="https://example.com/mcp" value="${ESCV(s.url)}"><textarea data-f="headersText" rows="2" placeholder="Headers, one per line, for example:&#10;Authorization: Bearer ...">${ESCV(s.headersText)}</textarea>` : `<input type="text" data-f="command" placeholder="Command and arguments, for example: npx -y @modelcontextprotocol/server-filesystem C:\\folder" value="${ESCV(s.commandLine)}"><textarea data-f="envText" rows="2" placeholder="Environment variables, one per line: NAME=value">${ESCV(s.envText)}</textarea>`}
    <div class="mcp-st">${mcpStatusHtml(status[s.id])}</div></div>`).join('') || '<div class="hint">No MCP servers yet.</div>';
  $$('.tl-card', box).forEach(card => { const s = cfg.tools.mcp[+card.dataset.i];
    $$('[data-f]', card).forEach(el => el.onchange = () => { const f = el.dataset.f; if (f === 'on') s.on = el.checked; else if (f === 'type') { s.type = el.value; saveCfg(); renderMcp(); return; } else if (f === 'command') s.commandLine = el.value.trim(); else s[f] = el.value; applyMcpFields(s); saveCfg(); updateToolBtns(); });
    card.querySelector('[data-del]').onclick = async () => { if (!confirm('Remove this server?')) return; cfg.tools.mcp.splice(+card.dataset.i, 1); await savedNow(); renderMcp(); updateToolBtns(); };
    card.querySelector('[data-con]').onclick = async e => { e.target.disabled = true; card.querySelector('.mcp-st').innerHTML = '<span class="hint">Connecting... (the first run of an npx server can take a minute)</span>'; applyMcpFields(s); await savedNow(); const r = await api('/api/mcp/connect', { id: s.id }).catch(() => ({})); const st = (r.servers || []).find(x => x.id === s.id); card.querySelector('.mcp-st').innerHTML = r.error ? `<span class="hint warnc">${ESCV(r.error)}</span>` : mcpStatusHtml(st); e.target.disabled = false; }; });
}
function splitCmd(line) { const a = String(line || '').match(/"[^"]*"|'[^']*'|\S+/g) || []; return a.map(x => x.replace(/^["']|["']$/g, '')); }
function applyMcpFields(s) {      // the server wants command/args/env/headers; the form keeps simple text
  if (s.type === 'http') { s.headers = {}; String(s.headersText || '').split('\n').forEach(l => { const i = l.indexOf(':'); if (i > 0) s.headers[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }); }
  else { const p = splitCmd(s.commandLine); s.command = p[0] || ''; s.args = p.slice(1); s.env = {}; String(s.envText || '').split('\n').forEach(l => { const i = l.indexOf('='); if (i > 0) s.env[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }); }
}
function renderMemory() {
  api('/api/memory', {}).then(m => {
    TL.mem = m.notes || []; const box = $('#mem_list');
    box.innerHTML = TL.mem.map((n, i) => `<div class="tl-row mem-row" data-i="${i}"><input type="text" value="${ESCV(n.text)}" maxlength="400"><button class="btn" data-del>&times;</button></div>`).join('') || '<div class="hint">No notes yet.</div>';
    $$('.mem-row', box).forEach(r => { const n = TL.mem[+r.dataset.i]; r.querySelector('input').onchange = e => api('/api/memory', { op: 'edit', id: n.id, text: e.target.value }); r.querySelector('[data-del]').onclick = () => api('/api/memory', { op: 'delete', id: n.id }).then(renderMemory); });
  }).catch(() => { });
}
function renderToolsSettings() {
  $('#tl_default').checked = !!cfg.tools.defaultOn; $('#tl_folder').value = cfg.tools.folder || ''; $('#tl_search').value = cfg.tools.searchUrl || ''; $('#tl_local').checked = !!cfg.tools.allowLocal; $('#tl_timeout').value = cfg.tools.timeout || 60;
  renderBuiltin(); renderScripts(); renderMcp(); renderMemory(); $('#mem_on').checked = !cfg.memory || cfg.memory.on !== false; updateToolBtns();
}
$('#tl_default').onchange = e => { cfg.tools.defaultOn = e.target.checked; saveCfg(); };
$('#tl_folder').onchange = e => { cfg.tools.folder = e.target.value.trim(); saveCfg(); };
$('#tl_pick').onclick = () => pickFolder(p => { cfg.tools.folder = p; $('#tl_folder').value = p; saveCfg(); });
$('#tl_search').onchange = e => { cfg.tools.searchUrl = e.target.value.trim(); saveCfg(); };
$('#tl_local').onchange = e => { cfg.tools.allowLocal = e.target.checked; saveCfg(); };
$('#tl_timeout').onchange = e => { cfg.tools.timeout = Math.max(10, Math.min(900, parseInt(e.target.value, 10) || 60)); saveCfg(); };
$('#tl_addScript').onclick = () => { cfg.tools.scripts.push({ id: uid(), name: 'my_script', description: '', command: '', params: [], timeout: 30, on: true }); saveCfg(); renderScripts(); };
$('#tl_addMcp').onclick = () => { cfg.tools.mcp.push({ id: uid(), name: 'Server ' + (cfg.tools.mcp.length + 1), type: 'stdio', command: '', args: [], on: true }); saveCfg(); renderMcp(); };
$('#mem_on').onchange = e => { cfg.memory = { ...(cfg.memory || {}), on: e.target.checked }; saveCfg(); };
$('#mem_add').onclick = () => { const v = $('#mem_new').value.trim(); if (v) api('/api/memory', { op: 'add', text: v }).then(() => { $('#mem_new').value = ''; renderMemory(); }); };
$('#mem_new').addEventListener('keydown', e => { if (e.key === 'Enter') $('#mem_add').click(); });
$('#mem_clear').onclick = () => { if (confirm('Delete all saved notes?')) api('/api/memory', { op: 'clear' }).then(renderMemory); };
if (typeof renderSettings === 'function') { const _r = renderSettings; renderSettings = function () { _r(); renderToolsSettings(); }; }
cfg.tools.mcp.forEach(s => { if (!s.id) s.id = uid(); });
updateToolBtns();
