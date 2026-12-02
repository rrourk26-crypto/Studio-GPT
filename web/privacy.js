'use strict';
/* Phase 9: per-device API keys + HTTPS controls (in Server Settings) and the Privacy card (Settings). */
const PRIV = { keyCount: 0 };
const agoTxt = t => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); };
async function privKeys() {
  let r; try { r = await api('/api/keys/list'); } catch { return; } PRIV.keyCount = r.keys.length;
  const box = $('#ss_keys'); if (!box) return;
  box.innerHTML = r.keys.length ? r.keys.map(k => `<div class="id-row"><div class="id-main"><b>${esc(k.name)}</b> <code>${esc(k.prefix)}</code><div class="id-sub">created ${esc(new Date(k.created).toLocaleDateString())} &middot; ${k.lastUsed ? 'last used ' + agoTxt(k.lastUsed) + ' (' + k.uses + ' requests)' : 'never used'}</div></div><div class="id-btns"><button class="btn" data-rev="${esc(k.id)}">Revoke</button></div></div>`).join('') : '<div class="hint">No device keys yet.</div>';
  $$('[data-rev]', box).forEach(b => b.onclick = async () => { if (confirm('Revoke this key? Anything using it stops working immediately.')) { await api('/api/keys/revoke', { id: b.dataset.rev }); privKeys(); } });
  if (typeof ssWarn === 'function') ssWarn();
}
function privHttps() {
  const on = $('#ss_https').checked; $('#ss_httpsBox').classList.toggle('hidden', !on); $('#ss_httpsFiles').classList.toggle('hidden', $('#ss_httpsMode').value !== 'files');
  if (typeof ssWarn === 'function') ssWarn();
  if (!on) return; const info = $('#ss_httpsInfo'); info.textContent = '';
  api('/api/tls/info').then(t => { if (t.error) { info.innerHTML = `<span class="warnc">${esc(t.error)}</span>`; return; } if (t.on) info.innerHTML = `Certificate fingerprint (SHA-256):<br><code style="word-break:break-all">${esc(t.fingerprint)}</code><br>Valid until ${esc(new Date(t.notAfter).toLocaleDateString())}${t.names && t.names.ips && t.names.ips.length ? ' &middot; for ' + esc([...t.names.dns, ...t.names.ips].join(', ')) : ''}.<br><a href="/api/tls/cert" download>Download the certificate</a> to trust it on another device.`; else info.textContent = 'The certificate is made when you save.'; }).catch(() => { });
}
function privOpenServer() {
  const s = cfg.server; $('#ss_https').checked = !!s.https; $('#ss_httpsMode').value = s.httpsMode || 'self'; $('#ss_cert').value = s.certPath || ''; $('#ss_certKey').value = s.keyPath || '';
  $('#ss_keyNew').classList.add('hidden'); privKeys(); privHttps();
}
$('#ss_https').onchange = privHttps; $('#ss_httpsMode').onchange = privHttps;
$('#ss_keyMake').onclick = async () => {
  const r = await api('/api/keys/create', { name: $('#ss_keyName').value }); $('#ss_keyName').value = '';
  const b = $('#ss_keyNew'); b.classList.remove('hidden'); b.innerHTML = `<b>Copy this key now. It will not be shown again.</b><div class="row-gap"><code id="ss_keyShown">${esc(r.secret)}</code><button class="btn" id="ss_keyCopy">Copy</button></div>`;
  $('#ss_keyCopy').onclick = () => navigator.clipboard.writeText(r.secret).then(() => toast('Copied', 1200)); privKeys();
};
/* ---- Privacy card ---- */
const kb = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1000 ? Math.round(n / 1000) + ' KB' : n + ' B';
const KIND = { web: 'Web request', tool: 'Tool call', mcp: 'MCP server', download: 'Download', chat: 'Chat to remote model', mail: 'Email sent', captcha: 'CAPTCHA check' };
async function privLoad() {
  let r; try { r = await api('/api/activity'); } catch { return; }
  $('#privHosts').innerHTML = r.hosts.length ? `<label>Computers contacted</label><table class="dc-q"><thead><tr><th>Address</th><th>Times</th><th>Sent</th><th>Last</th></tr></thead><tbody>${r.hosts.map(h => `<tr><td><code>${esc(h.host)}</code></td><td>${h.n}</td><td>${kb(h.sent)}</td><td>${agoTxt(h.last)}</td></tr>`).join('')}</tbody></table>` : '<div class="hint">Nothing has left this PC yet.</div>';
  $('#privList').innerHTML = r.items.length ? `<label>Recent activity</label><div class="privlist">${r.items.slice(0, 80).map(e => `<div class="privrow"><span class="tag">${esc(KIND[e.kind] || e.kind)}</span> <small>${agoTxt(e.t)}${e.host ? ' &middot; ' + esc(e.host) : ''}${e.sent ? ' &middot; sent ' + kb(e.sent) : ''}</small><div class="privd">${esc(e.detail)}</div></div>`).join('')}</div>` : '';
}
$('#priv_refresh').onclick = privLoad; $('#priv_clear').onclick = async () => { await api('/api/activity/clear'); privLoad(); };
if (typeof renderSettings === 'function') { const _r = renderSettings; renderSettings = function () { _r(); privLoad(); }; }
privKeys();
