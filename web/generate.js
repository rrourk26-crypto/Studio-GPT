'use strict';
/* Writing a reply. generate() runs these steps in order:
     collectHistory   the conversation as the model should see it (attachments, earlier tool calls)
     addContext       notes, document excerpts, system prompt, tool list; trims to the context size
     requestBody      sampling settings, thinking mode, tools, structured output
     makeTypewriter   shows the text smoothly as it arrives (also the typing dots and tool steps)
     readStream       reads one streamed answer; returns the tool calls the model asked for
     finishMessage    stats, title, saving, reading aloud
   One reply can take several passes: when the model calls tools, they run (after your approval) and the model continues. */

async function collectHistory(c) {
  const msgs = [], nFiles = Math.max(1, c.messages.reduce((a, x) => a + (x.att || []).filter(f => f.kind === 'text').length, 0));
  const lastUser = [...c.messages].reverse().find(x => x.role === 'user');
  const budgetChars = (cfg.mode === 'local' ? Math.floor(cfg.load.ctx * 0.55) : 20000) * 3.6 / nFiles;
  if (c.messages.some(x => x.att && x.att.length)) toast('Preparing attachments...', 1500);
  for (const x of c.messages) {
    if (x.role === 'assistant' && x.steps && x.steps.length) msgs.push(...EXTRA.stepMessages(x));        // what the model asked for and what the tools returned
    msgs.push({ role: x.role, content: x.att && x.att.length ? await ATT.build(x, lastUser ? lastUser.content : '', budgetChars) : x.content });
  }
  return msgs;
}

async function addContext(c, opts, p, msgs) {
  if (opts.cont && cfg.mode === 'remote') msgs.push({ role: 'user', content: 'Continue your previous reply exactly where it stopped. Do not repeat anything you already wrote.' });
  let sys = effSystem(c).trim(), sources = null;
  try { const ex = await EXTRA.context(c, opts); if (ex.text) sys = (sys ? sys + '\n\n' : '') + ex.text; sources = ex.sources; } catch (e) { toast('Could not add notes or documents: ' + e.message, 5000); }
  if (sys) msgs.unshift({ role: 'system', content: sys });
  const toolDefs = (opts.cont || (p.schemaOn && p.schema.trim())) ? [] : await EXTRA.tools(c);
  const pad = toolDefs.length ? { role: 'system', content: JSON.stringify(toolDefs) } : null; if (pad) msgs.unshift(pad);     // the tool list uses context too
  let fitted = fitContext(msgs, p); if (pad) fitted = fitted.filter(x => x !== pad);
  return { msgs: fitted, toolDefs, sources };
}

function requestBody(t, p, c, msgs, opts, toolDefs) {
  const body = { model: t.model, messages: msgs, stream: true, stream_options: { include_usage: true }, temperature: p.temperature };
  if (p.limitOn) body.max_tokens = p.maxTokens;
  if (p.stop.length) body.stop = p.stop;
  if (p.topPOn) body.top_p = p.topP;
  if (p.presenceOn) body.presence_penalty = p.presence;
  if (cfg.mode === 'local') { body.top_k = p.topK; if (p.minPOn) body.min_p = p.minP; if (p.repeatOn) body.repeat_penalty = p.repeat; }
  const th = { ...(cfg.think || { on: true, show: true, remoteFmt: 'kwargs' }) };
  if (c.think === true || c.think === false) th.on = c.think;
  if (opts.cont && cfg.mode === 'local') th.on = false;      // continuing: do not open a new thinking block
  if (cfg.mode === 'local' || th.remoteFmt === 'kwargs') body.chat_template_kwargs = { enable_thinking: !!th.on };
  else if (th.remoteFmt === 'effort') body.reasoning_effort = th.on ? 'medium' : 'none';
  if (p.schemaOn && p.schema.trim()) { try { body.response_format = { type: 'json_schema', json_schema: { name: 'output', strict: true, schema: JSON.parse(p.schema) } }; } catch { toast('Structured Output: the schema is not valid JSON.', 5000); return null; } }
  if (toolDefs.length) { body.tools = toolDefs.map(d => ({ type: 'function', function: { name: d.name, description: d.description, parameters: d.parameters } })); body.tool_choice = 'auto'; }
  return body;
}

/* reveals text smoothly even if the server sends it in bursts; also draws the typing dots and the tool steps */
function makeTypewriter(el, m, cont) {
  const tw = { shown: cont ? m.content.length : 0, done: false, raf: 0, last: '' };
  let resolve; tw.finished = new Promise(r => resolve = r);
  const bodyEl = () => el.querySelector('.body');
  tw.paintSteps = () => {
    let st = el.querySelector('.steps');
    if (!m.steps || !m.steps.length) { if (st) st.remove(); return; }
    if (!st) { st = document.createElement('div'); st.className = 'steps'; el.querySelector('.who').after(st); }
    st.innerHTML = stepsHtml(m);
  };
  tw.paint = () => {
    const key = tw.shown + '|' + m.content.length + '|' + m.reasoning.length; if (key === tw.last) return; tw.last = key;
    const old = el.querySelector('.think'); if (old) old.remove();
    if (m.reasoning && cfg.think.show !== false) bodyEl().insertAdjacentHTML('beforebegin', `<details class="think" open><summary>Thinking...</summary><div>${esc(m.reasoning)}</div></details>`);
    const complete = tw.done && tw.shown >= m.content.length;
    bodyEl().innerHTML = !m.content.length && !m.reasoning && !tw.done ? '<span class="typing" title="Waiting for the model"><i></i><i></i><i></i></span>' : md(m.content.slice(0, tw.shown), { live: !complete }) + (complete ? '' : '<span class="caret-blink"></span>');
    const box = $('#messages'); if (box.scrollHeight - box.scrollTop - box.clientHeight < 140) box.scrollTop = box.scrollHeight;
  };
  tw.frame = () => {
    tw.raf = 0; const back = m.content.length - tw.shown;
    if (back > 0) tw.shown = Math.min(m.content.length, tw.shown + Math.max(1, Math.ceil(back / 30)));
    tw.paint();
    if (tw.done && tw.shown >= m.content.length) { resolve(); return; }
    tw.raf = requestAnimationFrame(tw.frame);
  };
  tw.kick = () => { if (!tw.raf) tw.raf = requestAnimationFrame(tw.frame); };
  tw.flush = () => { tw.shown = Infinity; tw.kick(); };
  tw.reset = () => { tw.shown = 0; tw.last = ''; tw.kick(); };       // a new pass after tools: start the text area fresh
  tw.end = async () => { tw.done = true; tw.kick(); await tw.finished; };
  return tw;
}

/* one streamed answer. Returns the tool calls the model asked for (if any). `st` collects counts and timing. */
async function readStream(body, headers, signal, m, tw, st) {
  const tc = {}; let roundTok = 0, roundUsage = null;
  const r = await fetch('/proxy/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!r.ok) { let e = await r.text(); try { e = JSON.parse(e).error?.message || e; } catch { } throw new Error(`HTTP ${r.status}: ${String(e).slice(0, 300)}`); }
  const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '';
  for (; ;) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue; const data = line.slice(5).trim(); if (data === '[DONE]') continue;
      try {
        const j = JSON.parse(data); if (j.usage) { st.usage = j.usage; roundUsage = j.usage; } const fr = j.choices?.[0]?.finish_reason; if (fr) m.finish = fr;
        const dl = j.choices?.[0]?.delta; if (!dl) continue;
        if (!st.tFirst && (dl.content || dl.reasoning_content)) st.tFirst = performance.now();
        if (dl.reasoning_content) m.reasoning += dl.reasoning_content;
        if (dl.content) m.content += dl.content;
        if (dl.tool_calls) for (const d of dl.tool_calls) { const o = tc[d.index ?? 0] || (tc[d.index ?? 0] = { id: '', name: '', args: '' }); if (d.id) o.id = d.id; if (d.function?.name) o.name = d.function.name; if (d.function?.arguments) o.args += d.function.arguments; }
        st.nTok++; roundTok++; tw.kick();
      } catch { }
    }
  }
  st.comp += roundUsage?.completion_tokens ?? roundTok;
  return Object.keys(tc).sort((x, y) => x - y).map(k => tc[k]).filter(x => x.name);
}

function finishMessage(c, m, opts, st) {
  const comp = st.comp || (st.usage?.completion_tokens ?? st.nTok);
  const ttft = st.tFirst ? (st.tFirst - st.t0) / 1000 : null, secs = Math.max(((st.tEnd || performance.now()) - (st.tFirst || st.t0)) / 1000, .001);
  m.ttft = ttft;
  m.stats = `${opts.cont ? 'continued: ' : ''}${comp} tokens - ${(comp / secs).toFixed(1)} tok/s${ttft != null ? ` - first token ${ttft < 10 ? ttft.toFixed(2) : ttft.toFixed(1)} s` : ''}`;
  $('#tokenInfo').textContent = st.usage ? `${st.usage.total_tokens} tokens` : '~' + c.messages.reduce((a, x) => a + estTokens(x.content), 0) + ' tokens';
  if (c.title === 'Unnamed Chat') { const f = c.messages.find(x => x.role === 'user'); if (f) c.title = (f.content || (f.att && f.att[0] && f.att[0].name) || 'Chat').slice(0, 40).replace(/\s+/g, ' '); }
  if (!opts.cont && !m.content && !m.reasoning) { c.messages.pop(); if (opts.branch) abandonBranch(c, opts.branch.gid, opts.branch.prev); }
  saveStore(); renderMessages(); updateSend();
  if (!opts.cont && m.content && m.finish !== 'abort' && m.finish !== 'error' && typeof VOICE !== 'undefined') VOICE.autoRead(m);
}

async function generate(opts = {}) {
  const c = curChat(), t = target();
  if (!genPreflight()) { if (opts.branch) { abandonBranch(c, opts.branch.gid, opts.branch.prev); saveStore(); renderMessages(); } return; }
  const p = effParams(c);
  if (opts.cont) opts.cont.content = opts.cont.content.replace(/\n*\*\*Error:\*\*[\s\S]*$/, '');
  let msgs;
  try { msgs = await collectHistory(c); } catch (e) { return toast('Could not read an attachment: ' + e.message, 6000); }
  const ctxInfo = await addContext(c, opts, p, msgs); msgs = ctxInfo.msgs;
  const { toolDefs, sources } = ctxInfo, body = requestBody(t, p, c, msgs, opts, toolDefs); if (!body) return;

  const m = opts.cont || { role: 'assistant', content: '', reasoning: '', model: t.model };
  if (sources && sources.length && !opts.cont) m.sources = sources;
  if (opts.bg) m.bg = opts.bg;
  if (opts.cont) m.finish = null; else c.messages.push(m);
  renderMessages();
  const el = $('#messages').lastElementChild, tw = makeTypewriter(el, m, opts.cont);
  const ac = new AbortController(); streaming = ac; ac.flush = tw.flush; updateSend();
  const st = { nTok: 0, usage: null, tFirst: 0, tEnd: 0, comp: 0, t0: performance.now() }, MAXR = 8; let rounds = 0;
  tw.paint();                                               // typing dots until the first words arrive
  try {
    const headers = { 'Content-Type': 'application/json', 'X-Target': t.base };
    if (t.key) headers['Authorization'] = 'Bearer ' + t.key;
    for (; ;) {                                             // one pass normally; more when the model calls tools
      const calls = await readStream(body, headers, ac.signal, m, tw, st);
      if (!calls.length) break;
      if (rounds >= MAXR) { m.content += (m.content ? '\n\n' : '') + '*Stopped: too many tool calls in a row.*'; break; }
      rounds++;
      await EXTRA.runRound({ c, m, msgs, calls, ac, defs: toolDefs, repaint: tw.paintSteps, resetText: tw.reset });
      if (ac.signal.aborted) { m.finish = 'abort'; break; }
      if (rounds >= MAXR) { delete body.tools; delete body.tool_choice; }      // last pass: answer without tools
    }
  } catch (e) {
    if (e.name !== 'AbortError') { m.content += (m.content ? '\n\n' : '') + '**Error:** ' + e.message; m.finish = 'error'; } else m.finish = 'abort';
  } finally {
    st.tEnd = performance.now(); await tw.end(); streaming = null;
    finishMessage(c, m, opts, st);
  }
}
