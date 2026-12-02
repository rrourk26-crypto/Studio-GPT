'use strict';
/* Phase 8: the desktop shell. Tray icon, start minimized, launch at login, close-to-tray and updates.
   Everything Electron-specific is passed in (so it can be tested without Electron). main.js wires the real thing. */
const fs = require('fs'), path = require('path');

module.exports = function createShell(d) {
  const FILE = path.join(d.dataDir, 'shell.json');
  const DEFAULTS = { tray: true, closeToTray: false, startMinimized: false, launchAtLogin: false, autoUpdate: true };
  let S = { ...DEFAULTS }; try { Object.assign(S, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch { }
  for (const k of Object.keys(DEFAULTS)) S[k] = typeof S[k] === 'boolean' ? S[k] : DEFAULTS[k];
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(S, null, 1)); } catch { } };
  let tray = null, trayErr = '', quitting = false, trayTimer = null, lastMenuKey = '';
  const portable = d.env && d.env.PORTABLE_EXECUTABLE_FILE;

  /* ---------------- what this computer / build can do ---------------- */
  const support = () => ({
    tray: d.trayOk !== false,
    login: !!d.isPackaged && (d.platform === 'win32' || d.platform === 'darwin'),
    loginWhy: !d.isPackaged ? 'Only in the installed app.' : (d.platform === 'linux' ? 'Not supported on Linux; add Studio GPT to your desktop\'s startup applications.' : ''),
  });

  /* ---------------- updates ---------------- */
  const U = { status: 'idle', version: '', notes: '', percent: 0, speed: 0, error: '', checkedAt: 0 };
  const au = d.autoUpdater;
  function updSupport() {
    if (!au) return { ok: false, reason: 'The update component is not part of this build.' };
    if (!d.isPackaged) return { ok: false, reason: 'Updates only work in the installed app, not when running from source.' };
    if (portable) return { ok: false, reason: 'The portable version cannot update itself. Download the new portable file instead.' };
    if (!d.updateConfigured) return { ok: false, reason: 'This build was made without an update address (see the README, "Updates").' };
    return { ok: true, reason: '' };
  }
  const notesText = info => { let n = info && info.releaseNotes; if (Array.isArray(n)) n = n.map(x => (x && x.note) || '').join('\n\n'); return String(n || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').trim().slice(0, 1200); };
  const fail = e => { U.status = 'error'; U.error = String((e && e.message) || e || 'Update failed').split('\n')[0].slice(0, 300); refreshTray(true); };
  if (au) {
    au.autoDownload = false; au.autoInstallOnAppQuit = false; au.allowPrerelease = false; au.allowDowngrade = false;
    au.on('checking-for-update', () => { U.status = 'checking'; U.error = ''; });
    au.on('update-available', info => { U.status = 'available'; U.version = info.version || ''; U.notes = notesText(info); U.checkedAt = Date.now(); refreshTray(true); });
    au.on('update-not-available', () => { U.status = 'none'; U.checkedAt = Date.now(); });
    au.on('download-progress', p => { U.status = 'downloading'; U.percent = Math.round(p.percent || 0); U.speed = p.bytesPerSecond || 0; });
    au.on('update-downloaded', info => { U.status = 'ready'; U.percent = 100; U.version = info.version || U.version; refreshTray(true); });
    au.on('error', fail);
  }
  const busy = () => U.status === 'checking' || U.status === 'downloading';
  const update = {
    state: () => ({ ...U, supported: updSupport().ok, reason: updSupport().reason, current: d.version }),
    check() { const s = updSupport(); if (!s.ok || busy()) return update.state(); U.status = 'checking'; U.error = ''; try { Promise.resolve(au.checkForUpdates()).catch(fail); } catch (e) { fail(e); } return update.state(); },
    download() { if (U.status !== 'available' || !updSupport().ok) return update.state(); U.status = 'downloading'; U.percent = 0; try { Promise.resolve(au.downloadUpdate()).catch(fail); } catch (e) { fail(e); } return update.state(); },
    install() { if (U.status !== 'ready') return update.state(); quitting = true; if (d.beforeInstall) d.beforeInstall(); setImmediate(() => au.quitAndInstall(false, true)); return update.state(); },
  };
  let autoTimer = null;
  function scheduleAutoCheck() {
    clearTimeout(autoTimer); if (!S.autoUpdate || !updSupport().ok) return;
    autoTimer = setTimeout(() => { if (S.autoUpdate) update.check(); scheduleAutoCheck(); }, U.checkedAt || U.status !== 'idle' ? 12 * 3600e3 : (d.firstCheckMs != null ? d.firstCheckMs : 20000));
    if (autoTimer.unref) autoTimer.unref();
  }

  /* ---------------- tray ---------------- */
  function menuTemplate() {
    const st = d.control ? d.control.status() : { running: false, model: '' };
    const items = [
      { label: 'Open Studio GPT', click: () => d.showWindow() }, { type: 'separator' },
      { label: st.running ? 'Model: ' + (st.model || 'loaded').replace(/\.gguf$/i, '').slice(0, 48) : 'No model loaded', enabled: false },
      { label: 'Eject model', enabled: !!st.running, click: () => d.control && d.control.unload() },
    ];
    if (U.status === 'available' || U.status === 'ready') items.push({ type: 'separator' }, { label: U.status === 'ready' ? 'Restart to update to ' + U.version : 'Update available: ' + U.version, click: () => { d.showWindow(); d.openSettings && d.openSettings(); } });
    items.push({ type: 'separator' }, { label: 'Quit Studio GPT', click: () => { quitting = true; d.quit(); } });
    return items;
  }
  function refreshTray(force) {
    if (!tray) return; const t = menuTemplate(), key = JSON.stringify(t.map(x => [x.label, x.enabled]));
    if (!force && key === lastMenuKey) return; lastMenuKey = key;
    tray.setContextMenu(d.Menu.buildFromTemplate(t)); const st = d.control ? d.control.status() : {}; tray.setToolTip(st.running ? 'Studio GPT - ' + (st.model || 'model loaded').replace(/\.gguf$/i, '') : 'Studio GPT');
  }
  function applyTray() {
    const want = S.tray && support().tray;
    if (want && !tray) {
      try { const img = d.nativeImage.createFromPath(d.iconPath); tray = new d.Tray(img.isEmpty && img.isEmpty() ? img : img.resize({ width: 16, height: 16 })); tray.on('click', () => d.showWindow()); lastMenuKey = ''; refreshTray(true); trayTimer = setInterval(() => refreshTray(false), 4000); if (trayTimer.unref) trayTimer.unref(); } catch (e) { tray = null; trayErr = e && e.message || String(e); }
    } else if (!want && tray) { clearInterval(trayTimer); try { tray.destroy(); } catch { } tray = null; }
  }
  function applyLogin() {
    if (!support().login) return;
    const wantHidden = S.startMinimized;
    if (d.platform === 'win32') { try { d.app.setLoginItemSettings({ openAtLogin: false, name: 'Aperture' }); } catch { } }      // remove the start-up entry the app had under its old name
    try { d.app.setLoginItemSettings({ openAtLogin: S.launchAtLogin, ...(portable ? { path: portable } : {}), args: wantHidden ? ['--hidden'] : [] }); } catch { }
  }

  /* ---------------- public ---------------- */
  const api = {
    update, refreshTray,
    settings: () => ({ ...S }),
    get() { const lg = (() => { try { return support().login ? !!d.app.getLoginItemSettings().openAtLogin : false; } catch { return false; } })(); return { available: true, trayActive: !!tray, trayError: trayErr, version: d.version, platform: d.platform, packaged: !!d.isPackaged, portable: !!portable, settings: { ...S, launchAtLogin: support().login ? lg : S.launchAtLogin }, support: support(), update: update.state(), dataDir: d.dataDir }; },
    set(patch) {
      for (const k of Object.keys(DEFAULTS)) if (typeof (patch || {})[k] === 'boolean') S[k] = patch[k];
      if (!S.tray) { S.closeToTray = false; }                 // nothing to come back from without a tray icon
      save(); applyTray(); applyLogin(); scheduleAutoCheck(); return api.get();
    },
    init() { applyTray(); if (support().login) { try { const li = d.app.getLoginItemSettings().openAtLogin; if (li !== S.launchAtLogin) { S.launchAtLogin = li; save(); } } catch { } } scheduleAutoCheck(); },
    startHidden: argv => (argv || []).includes('--hidden') || S.startMinimized,
    open(what) { const m = { models: path.join(d.dataDir, 'models'), runtimes: path.join(d.dataDir, 'runtimes'), data: d.dataDir }; if (m[what] && d.openPath) { try { fs.mkdirSync(m[what], { recursive: true }); } catch { } d.openPath(m[what]); return true; } return false; },
    hasTray: () => !!tray,
    willHideOnClose: () => !quitting && S.closeToTray && !!tray,
    markQuitting: () => { quitting = true; },
    isQuitting: () => quitting,
    destroy() { clearInterval(trayTimer); clearTimeout(autoTimer); if (tray) { try { tray.destroy(); } catch { } tray = null; } },
  };
  return api;
};
