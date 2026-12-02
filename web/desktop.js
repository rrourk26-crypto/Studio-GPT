'use strict';
/* Phase 8: Settings > App (tray, start options, updates). The desktop-only options appear only inside the Electron app. */
const DK = { st: null, timer: 0, told: '' };
async function dkLoad() { try { DK.st = await api('/api/shell/get'); } catch { DK.st = null; } return DK.st; }
function dkRender() {
  const st = DK.st; if (!st) return;
  $('#app_ver').textContent = `Studio GPT ${st.version || ''}${st.portable ? ' (portable)' : ''}${st.platform ? ' on ' + ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[st.platform] || st.platform) : ''}`;
  $('#app_shell').classList.toggle('hidden', !st.available); $('#app_folder').classList.toggle('hidden', !st.available);
  if (st.available) {
    const s = st.settings, sup = st.support || {};
    $('#app_tray').checked = !!s.tray; $('#app_tray').disabled = sup.tray === false;
    $('#app_close').checked = !!s.closeToTray; $('#app_close').disabled = !s.tray;
    $('#app_min').checked = !!s.startMinimized;
    $('#app_login').checked = !!s.launchAtLogin; $('#app_login').disabled = !sup.login; $('#app_loginWhy').textContent = sup.login ? '' : (sup.loginWhy || '');
    $('#app_autoupd').checked = !!s.autoUpdate;
  }
  $('#app_autoRow').classList.toggle('hidden', !st.available || !(st.update && st.update.supported));
  dkRenderUpdate(st.update);
}
function dkRenderUpdate(u) {
  const box = $('#app_upd'); if (!u) return box.textContent = '';
  if (!u.supported) { box.innerHTML = esc(u.reason || 'Updates are not available here.'); return; }
  const btn = (id, label, cls) => `<button class="btn ${cls || ''}" id="${id}">${label}</button>`;
  let h = '';
  if (u.status === 'checking') h = 'Checking for updates...';
  else if (u.status === 'available') h = `<b>Version ${esc(u.version)}</b> is available (you have ${esc(u.current)}). ${u.notes ? `<details class="adv"><summary>What is new</summary><div class="srct">${esc(u.notes)}</div></details>` : ''}<div class="row-gap">${btn('app_dl', 'Download update', 'primary')}</div>`;
  else if (u.status === 'downloading') h = `Downloading version ${esc(u.version)}... ${u.percent}%${u.speed ? ' (' + esc(fmtSize(u.speed)) + '/s)' : ''}<div class="dl-bar"><i style="width:${u.percent}%"></i></div>`;
  else if (u.status === 'ready') h = `Version ${esc(u.version)} is ready. Studio GPT will close, install it and start again. ${loaded.ready || loaded.loading ? 'The loaded model will be ejected.' : ''}<div class="row-gap">${btn('app_inst', 'Restart and install', 'primary')}</div>`;
  else if (u.status === 'error') h = `<span class="warnc">Update check failed: ${esc(u.error)}</span><div class="row-gap">${btn('app_chk', 'Try again')}</div>`;
  else h = (u.status === 'none' ? `You are up to date (version ${esc(u.current)}).` : `Version ${esc(u.current)}.`) + `<div class="row-gap">${btn('app_chk', 'Check for updates')}</div>`;
  box.innerHTML = h;
  const c = $('#app_chk'); if (c) c.onclick = () => dkUpd('check'); const d = $('#app_dl'); if (d) d.onclick = () => dkUpd('download');
  const i = $('#app_inst'); if (i) i.onclick = async () => { try { if (window.flushStore) await window.flushStore(); } catch { } dkUpd('install'); };
  clearTimeout(DK.timer); if (['checking', 'downloading'].includes(u.status)) DK.timer = setTimeout(async () => { await dkLoad(); dkRender(); }, 700);
}
async function dkUpd(op) { const u = await api('/api/shell/update', { op }).catch(() => null); if (u && DK.st) { DK.st.update = u; dkRenderUpdate(u); } }
const dkSet = patch => api('/api/shell/set', patch).then(st => { DK.st = st; dkRender(); });
$('#app_tray').onchange = e => dkSet({ tray: e.target.checked }); $('#app_close').onchange = e => dkSet({ closeToTray: e.target.checked });
$('#app_min').onchange = e => dkSet({ startMinimized: e.target.checked }); $('#app_login').onchange = e => dkSet({ launchAtLogin: e.target.checked });
$('#app_autoupd').onchange = e => dkSet({ autoUpdate: e.target.checked });
$('#app_setup').onclick = () => window.SETUP && SETUP.open();
$('#app_folder').onclick = () => api('/api/shell/open', { what: 'data' });
if (typeof renderSettings === 'function') { const _r = renderSettings; renderSettings = function () { _r(); dkLoad().then(dkRender); }; }
/* the automatic check runs in the background; tell the person once per version */
async function dkNotice() { const st = await dkLoad(); const u = st && st.update; if (u && (u.status === 'available' || u.status === 'ready') && DK.told !== u.version) { DK.told = u.version; toast(`Studio GPT ${u.version} is available. Settings > App has the details.`, 8000); } }
setTimeout(dkNotice, 35000); setInterval(dkNotice, 6 * 3600e3);
