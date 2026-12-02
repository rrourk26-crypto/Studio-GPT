'use strict';
/* Studio GPT (Studio) - Electron main process.
   Runs the existing Node server (studio-server.js) inside Electron and shows it in a window.
   Writable data (config.json, models, llama-server.log) lives in the user data folder,
   while the app code and the llama.cpp runtimes ship with the app. */
const { app, BrowserWindow, Menu, Tray, nativeImage, shell, dialog, session } = require('electron');
const path = require('path'), fs = require('fs'), net = require('net');

const PREFERRED_PORT = 7860;           // keep fixed: chats are stored per web address (localhost:7860)
const PORT_TRIES = 10;

/* ---- paths ---- */
/* The app used to be called Aperture, so its profile folder (chats, settings, attachments, theme) was called Aperture too.
   Move it to the new name once; if that is not possible (folder in use) keep using the old one so nothing is lost. */
if (app.isPackaged) {
  try {
    const oldDir = path.join(app.getPath('appData'), 'Aperture'), newDir = app.getPath('userData');
    if (oldDir !== newDir && fs.existsSync(path.join(oldDir, 'data')) && !fs.existsSync(path.join(newDir, 'data'))) {
      try { fs.mkdirSync(path.dirname(newDir), { recursive: true }); if (fs.existsSync(newDir)) fs.rmSync(newDir, { recursive: true, force: true }); fs.renameSync(oldDir, newDir); }
      catch { app.setPath('userData', oldDir); }
    }
  } catch { }
}
const DATA = app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(__dirname, 'data');
const WEB = path.join(__dirname, 'web');   // inside the asar when packaged, which is fine for reading
// llama.cpp builds: unpacked next to the app when packaged (extraResources), project folder in development
const RUNTIMES = app.isPackaged ? path.join(process.resourcesPath, 'runtimes') : path.join(__dirname, 'runtimes');
fs.mkdirSync(path.join(DATA, 'models'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'runtimes'), { recursive: true });   // users can also drop an engine here

process.env.STUDIO_ROOT = DATA;
process.env.STUDIO_WEB = WEB;
process.env.STUDIO_PUBLIC = path.join(__dirname, 'web-public'); // packaged public page lives with app assets
process.env.STUDIO_RUNTIMES = [RUNTIMES].join(path.delimiter);
process.env.STUDIO_NO_SIBLINGS = '1';  // do not scan folders next to the data folder

const studio = require('./studio-server.js');
const createShell = require('./lib/shell.js');
let autoUpdater = null; try { autoUpdater = require('electron-updater').autoUpdater; } catch { }     // only present in builds that include it

/* ---- single instance ---- */
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
let win = null, server = null, port = 0, firstWindow = true;
const showWin = () => { if (!win) return createWindow(); if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
app.on('second-instance', showWin);
app.on('before-quit', () => { if (desk) desk.markQuitting(); });     // quitting for real (menu, tray, installer, shutdown): do not hide to the tray instead
let desk = null;                       // tray, start options and updates (lib/shell.js)
const page = js => { try { return win && !win.isDestroyed() ? win.webContents.executeJavaScript(js) : null; } catch { return null; } };

/* ---- helpers ---- */
const portFree = p => new Promise(ok => { const s = net.createServer(); s.once('error', () => ok(false)); s.once('listening', () => s.close(() => ok(true))); s.listen(p, '127.0.0.1'); });
async function pickPort() { for (let i = 0; i < PORT_TRIES; i++) if (await portFree(PREFERRED_PORT + i)) return PREFERRED_PORT + i; return 0; }
const stateFile = path.join(DATA, 'window.json');
function loadState() { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } }
function saveState() { try { if (win && !win.isDestroyed()) { const s = win.isMaximized() ? { ...loadState(), max: true } : { ...win.getBounds(), max: false }; fs.writeFileSync(stateFile, JSON.stringify(s)); } } catch { } }

function buildMenu() {
  const tpl = [
    { label: 'File', submenu: [
      { label: 'Open models folder', click: () => shell.openPath(path.join(DATA, 'models')) },
      { label: 'Open runtimes folder', click: () => shell.openPath(path.join(DATA, 'runtimes')) },
      { label: 'Open data folder (config and logs)', click: () => shell.openPath(DATA) },
      { label: 'Run first-time setup again', click: () => { showWin(); page('window.SETUP && SETUP.open()'); } },
      { type: 'separator' },
      { label: 'Quit', accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Ctrl+Q', click: () => { desk.markQuitting(); app.quit(); } } ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' }, { role: 'toggleDevTools' }] },
    { label: 'Help', submenu: [
      { label: 'Keyboard shortcuts', click: () => { showWin(); page('window.showShortcuts && showShortcuts()'); } },
      { label: 'Check for updates', click: () => { showWin(); page("showView('settings')"); desk.update.check(); } },
      { type: 'separator' },
      { label: 'About Studio GPT', click: () => dialog.showMessageBox(win || undefined, { type: 'info', title: 'About Studio GPT', message: 'Studio GPT ' + app.getVersion(), detail: 'A local chat app for llama.cpp.\nElectron ' + process.versions.electron + ', Node ' + process.versions.node + '\nData folder: ' + DATA }) } ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

function createWindow() {
  const st = loadState();
  win = new BrowserWindow({
    width: st.width || 1280, height: st.height || 840, x: st.x, y: st.y, minWidth: 900, minHeight: 600,
    backgroundColor: '#1b1b1f', title: 'Studio GPT', icon: path.join(__dirname, 'build', 'icon.png'), show: false, autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  if (st.max) win.maximize();
  const hidden = firstWindow && desk.startHidden(process.argv); firstWindow = false;      // start minimized (to the tray when there is one)
  win.once('ready-to-show', () => { if (!hidden) win.show(); else if (!desk.hasTray()) win.minimize(); });
  let closing = false;       // let the page write its last chat changes to disk before the window goes away
  win.on('close', e => {
    saveState(); if (closing) return; e.preventDefault(); closing = true;
    Promise.race([win.webContents.executeJavaScript('window.flushStore ? window.flushStore() : true'), new Promise(r => setTimeout(r, 4000))])
      .catch(() => { }).finally(() => { if (!win || win.isDestroyed()) return; if (desk.willHideOnClose()) { closing = false; win.hide(); } else win.close(); });
  });
  win.on('closed', () => { win = null; });

  const origin = `http://127.0.0.1:${port}`;
  // keep the window on Studio; send every other link to the system browser
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin + '/')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL(server.authUrl || origin + '/');
}

/* ---- lifecycle ---- */
app.whenReady().then(async () => {
  // the UI needs no device permissions (camera, mic, location...); clipboard paste works without one
  // only the microphone, only for Studio GPT's own page (voice input); everything else stays blocked
  const own = u => String(u || '').startsWith('http://127.0.0.1:' + port);
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb, d) => cb(perm === 'media' && own(d && d.requestingUrl) && !((d && d.mediaTypes) || []).includes('video')));
  session.defaultSession.setPermissionCheckHandler((_wc, perm, origin) => perm === 'media' && own(origin));

  port = await pickPort();
  if (!port) { dialog.showErrorBox('Studio GPT', `Ports ${PREFERRED_PORT}-${PREFERRED_PORT + PORT_TRIES - 1} are all in use. Close the other program and start Studio again.`); return app.quit(); }
  if (port !== PREFERRED_PORT) dialog.showMessageBoxSync({ type: 'info', message: `Port ${PREFERRED_PORT} is busy, so Studio is using ${port}.`, detail: 'Chats are stored per address, so chats saved under the usual port will not appear this time.' });

  desk = createShell({ app, dataDir: DATA, Tray, Menu, nativeImage, iconPath: path.join(__dirname, 'build', 'icon.png'), showWindow: showWin, openSettings: () => page("showView('settings')"), quit: () => { desk.markQuitting(); app.quit(); }, beforeInstall: () => desk.markQuitting(),
    openPath: p => shell.openPath(p), control: studio.control, autoUpdater, platform: process.platform, isPackaged: app.isPackaged, env: process.env, version: app.getVersion(),
    updateConfigured: app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml')) });
  server = studio.start({ port, openBrowser: false, shell: desk, persistToken: false });
  await new Promise((ok, bad) => { server.once('listening', ok); server.once('error', bad); }).catch(e => { dialog.showErrorBox('Studio GPT', 'Could not start the Studio server: ' + e.message); app.quit(); });
  buildMenu(); desk.init(); createWindow();
  app.on('activate', showWin);
});
app.on('window-all-closed', () => app.quit());      // the window is only hidden (not closed) when it goes to the tray
app.on('will-quit', () => { if (desk) desk.destroy(); if (server && server.stopAll) server.stopAll(); });   // after the window has saved; also stops llama-server
