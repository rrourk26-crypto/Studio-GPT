'use strict';
/* Phase 7: voice. Dictation records the microphone, turns it into 16 kHz mono WAV and sends it to the local whisper.cpp;
   speech output uses the voices of your system (speechSynthesis). */
const VOICE = {
  rec: null, speaking: null, voices: [], busy: false,
  stop() { try { speechSynthesis.cancel(); } catch { } if (VOICE.speaking) { VOICE.speaking.btn && (VOICE.speaking.btn.textContent = 'Read aloud'); VOICE.speaking = null; } },
  toggle(m, btn) { if (VOICE.speaking && VOICE.speaking.m === m) return VOICE.stop(); VOICE.stop(); VOICE.say(m.content || '', btn, m); },
  autoRead(m) { if (cfg.voice.tts && cfg.voice.tts.auto && !VOICE.rec) VOICE.say(m.content, null, m); },
  say(text, btn, m) {
    if (!('speechSynthesis' in window)) return toast('This browser cannot read aloud.');
    const plain = VOICE.plain(text); if (!plain) return;
    const parts = []; let cur = ''; for (const s of plain.split(/(?<=[.!?:;])\s+/)) { if ((cur + ' ' + s).length > 200 && cur) { parts.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s; } if (cur) parts.push(cur);
    const tts = cfg.voice.tts || {}, voice = speechSynthesis.getVoices().find(v => v.voiceURI === tts.voice);
    VOICE.speaking = { m, btn }; if (btn) btn.textContent = 'Stop reading';
    parts.forEach((p, i) => { const u = new SpeechSynthesisUtterance(p); if (voice) u.voice = voice; u.rate = +tts.rate || 1; u.onend = u.onerror = () => { if (i === parts.length - 1 && VOICE.speaking && VOICE.speaking.m === m) { if (btn) btn.textContent = 'Read aloud'; VOICE.speaking = null; } }; speechSynthesis.speak(u); });
  },
  plain: t => String(t || '').replace(/```[\s\S]*?```/g, ' (code block) ').replace(/`([^`]+)`/g, '$1').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, ' formula ').replace(/^#{1,6}\s*/gm, '').replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+\.\s+/gm, '').replace(/\|/g, ' ').replace(/[*_~>]/g, '').replace(/\s+/g, ' ').trim(),
};

/* ---------------- dictation ---------------- */
function wavFrom(pcm, rate) {
  const b = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(b), w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const x = Math.max(-1, Math.min(1, pcm[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
  return new Blob([b], { type: 'audio/wav' });
}
async function toWav16k(blob) {
  const ab = await blob.arrayBuffer(), AC = window.AudioContext || window.webkitAudioContext, ac = new AC();
  try { const buf = await ac.decodeAudioData(ab), n = Math.max(1, Math.ceil(buf.duration * 16000)), off = new OfflineAudioContext(1, n, 16000), src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start(); const out = await off.startRendering(); return wavFrom(out.getChannelData(0), 16000); }
  finally { ac.close && ac.close(); }
}
function micState(s) { const b = $('#btnMic'); b.classList.toggle('rec', s === 'rec'); b.disabled = s === 'busy'; b.innerHTML = s === 'rec' ? '&#9632;' : s === 'busy' ? '&hellip;' : '&#127908;'; b.title = s === 'rec' ? 'Stop and transcribe' : 'Dictate with your voice'; }
function putText(t) {
  if (!t) return toast('Nothing was heard.', 2500);
  const i = $('#input'); i.value = (i.value && !/\s$/.test(i.value) ? i.value + ' ' : i.value) + t; i.focus(); autoGrow();
  if (cfg.voice.autoSend) send();
}
async function micClick() {
  if (VOICE.rec) return VOICE.rec.stop();
  if (cfg.voice.stt === 'browser') return browserStt();
  const st = await api('/api/speech/status').catch(() => null);
  if (!st || !st.cli || !st.models.some(m => m.file === cfg.speech.model && m.installed)) { toast('Set up speech recognition first (Settings > Voice).', 5000); showView('settings'); setTimeout(() => $('#voiceCard').scrollIntoView(), 80); return; }
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch (e) { return toast('Microphone not available: ' + (e.name === 'NotAllowedError' ? 'permission was denied.' : e.message), 6000); }
  const chunks = [], mr = new MediaRecorder(stream); let timer;
  mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  mr.onstop = async () => {
    clearTimeout(timer); stream.getTracks().forEach(t => t.stop()); VOICE.rec = null; micState('busy');
    try { const wav = await toWav16k(new Blob(chunks)); const r = await fetch('/api/speech/transcribe', { method: 'POST', body: wav }).then(x => x.json()); if (r.error) toast(r.error, 7000); else putText(r.text); }
    catch (e) { toast('Could not process the recording: ' + e.message, 6000); } finally { micState('idle'); }
  };
  VOICE.stop(); mr.start(); VOICE.rec = mr; micState('rec'); timer = setTimeout(() => mr.state === 'recording' && mr.stop(), 90000);
}
function browserStt() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return toast('This browser has no speech recognition. Use the local option in Settings > Voice.', 6000);
  if (/Electron/i.test(navigator.userAgent)) return toast('Browser speech recognition does not work in the desktop app. Switch to "On this PC" in Settings > Voice.', 7000);
  const r = new SR(); r.lang = (cfg.speech.lang && cfg.speech.lang !== 'auto') ? cfg.speech.lang : navigator.language; r.interimResults = false;
  r.onresult = e => putText([...e.results].map(x => x[0].transcript).join(' ').trim()); r.onerror = e => toast('Speech recognition: ' + e.error, 5000); r.onend = () => { VOICE.rec = null; micState('idle'); };
  VOICE.rec = { stop: () => r.stop() }; micState('rec'); r.start();
}
$('#btnMic').onclick = micClick;

/* ---------------- Settings > Voice ---------------- */
const VC = { st: null, timer: 0 };
function vcVoices() { const s = $('#vc_voice'), vs = ('speechSynthesis' in window) ? speechSynthesis.getVoices() : []; s.innerHTML = '<option value="">System default</option>' + vs.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)} (${esc(v.lang)})</option>`).join(''); s.value = (cfg.voice.tts || {}).voice || ''; }
async function vcRefresh() {
  let st; try { st = await api('/api/speech/status'); } catch { return; } VC.st = st;
  $('#vc_stt').value = cfg.voice.stt || 'local';
  $('#vc_status').textContent = cfg.voice.stt === 'browser' ? 'Uses the browser\'s own recognition. Audio goes to the browser vendor\'s servers.' : st.cli ? 'Speech engine found: ' + st.cli : 'No speech engine found yet.';
  $('#vc_engine').classList.toggle('hidden', cfg.voice.stt === 'browser' || !!st.cli); $('#vc_engHint').textContent = !st.cli && !st.canInstall ? 'Automatic download is only for Windows. Install whisper.cpp (for example: brew install whisper-cpp) or enter its path below.' : '';
  const sel = $('#vc_model'); sel.innerHTML = st.models.map(m => `<option value="${m.file}">${esc(m.label)}${m.installed ? ' - installed' : ''}</option>`).join(''); sel.value = cfg.speech.model;
  const cur = st.models.find(m => m.file === sel.value); $('#vc_dl').classList.toggle('hidden', !cur || cur.installed);
  $('#vc_lang').value = cfg.speech.lang || 'en'; $('#vc_cli').value = cfg.speech.cliPath || ''; $('#vc_auto').checked = !!cfg.voice.autoSend;
  const j = st.job; renderVcJob(j); if (['downloading', 'verifying', 'extracting'].includes(j.state)) { clearTimeout(VC.timer); VC.timer = setTimeout(vcRefresh, 700); }
}
function renderVcJob(j) {
  const box = $('#vc_job'); if (!j || j.state === 'idle' || j.state === 'canceled') return box.classList.add('hidden'); box.classList.remove('hidden');
  const run = ['downloading', 'verifying', 'extracting'].includes(j.state), pct = j.state === 'done' ? 100 : j.total ? Math.min(100, j.done / j.total * 100) : 0;
  box.innerHTML = `<div class="dl-row ${j.state}"><div class="dl-top"><b>${esc(j.what)}</b><span class="spacer"></span>${run ? '<button class="btn" id="vcCancel">Cancel</button>' : '<button class="btn" id="vcDismiss">Dismiss</button>'}</div><div class="dl-bar"><i style="width:${pct}%"></i></div><div class="dl-info">${j.state === 'downloading' ? emGb(j.done) + ' / ' + emGb(j.total) : j.state === 'error' ? 'Failed: ' + esc(j.error) : j.state === 'done' ? 'Done.' : esc(j.state)}</div></div>`;
  const c = $('#vcCancel'); if (c) c.onclick = () => api('/api/speech/cancel').then(vcRefresh); const d = $('#vcDismiss'); if (d) d.onclick = () => box.classList.add('hidden');
}
$('#vc_stt').onchange = e => { cfg.voice.stt = e.target.value; saveCfg(); vcRefresh(); };
$('#vc_engine').onclick = async () => { await savedNow(); const r = await api('/api/speech/install-engine'); if (r.error) return toast(r.error, 7000); vcRefresh(); };
$('#vc_model').onchange = e => { cfg.speech.model = e.target.value; saveCfg(); vcRefresh(); };
$('#vc_dl').onclick = async () => { const r = await api('/api/speech/install-model', { file: $('#vc_model').value }); if (r.error) return toast(r.error, 6000); vcRefresh(); };
$('#vc_lang').onchange = e => { cfg.speech.lang = e.target.value.trim() || 'en'; saveCfg(); };
$('#vc_cli').onchange = async e => { cfg.speech.cliPath = e.target.value.trim(); await savedNow(); vcRefresh(); };
$('#vc_auto').onchange = e => { cfg.voice.autoSend = e.target.checked; saveCfg(); };
$('#vc_voice').onchange = e => { cfg.voice.tts = { ...cfg.voice.tts, voice: e.target.value }; saveCfg(); };
$('#vc_rate').oninput = e => { cfg.voice.tts = { ...cfg.voice.tts, rate: +e.target.value }; $('#vc_rateV').textContent = (+e.target.value).toFixed(1); saveCfg(); };
$('#vc_read').onchange = e => { cfg.voice.tts = { ...cfg.voice.tts, auto: e.target.checked }; saveCfg(); };
$('#vc_test').onclick = () => { VOICE.stop(); VOICE.say('Hello! This is how I will sound when I read a reply to you.', null, {}); };
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = vcVoices;
if (typeof renderSettings === 'function') { const _r = renderSettings; renderSettings = function () { _r(); vcVoices(); $('#vc_rate').value = (cfg.voice.tts || {}).rate || 1; $('#vc_rateV').textContent = (+((cfg.voice.tts || {}).rate || 1)).toFixed(1); $('#vc_read').checked = !!(cfg.voice.tts || {}).auto; vcRefresh(); }; }
