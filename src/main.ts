import { app, BrowserWindow, screen } from 'electron';
import path from 'node:path';
import started from 'electron-squirrel-startup';
import { registerIpc } from './main/ipc';
import { closeSettingsDb, initSettingsDb } from './main/services/settings';
import {
  closeProfiles,
  initProfiles,
} from './main/services/profiles';
import { reconcileOpenScrobbleSessions } from './main/services/mdblist';
import { closeIptvCatalog, initIptvCatalog } from './main/services/iptv/catalog';
import { closeEpgDb, initEpg, stopEpg } from './main/services/epg';
import { startIptvRefresh, stopIptvRefresh } from './main/services/iptv/playlists';
import { startStreamProxy, stopStreamProxy } from './main/services/iptv/proxy';
import { closeYouTube, initYouTubeAutoApply } from './main/youtube';
import { startTizenTubeUpdater, stopTizenTubeUpdater } from './main/services/tizentube';
import { startVyla, stopVyla } from './main/services/vyla';

// Dev-only: enable Chrome DevTools remote debugging (FYNIX_CDP_PORT=9222 npm start).
// Env-gated so it never affects users.
if (process.env.FYNIX_CDP_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.FYNIX_CDP_PORT);
}

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;

// Single instance: focusing the existing window beats spawning a competing
// instance — two instances would each start their own vyla server and fight
// over the playback/stream-proxy ports. A second launch just refocuses.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  // Design canvas is 1920x1080 logical; scale up for 4K TVs.
  const { height } = screen.getPrimaryDisplay().size;
  const scale = Math.max(1, Math.min(2, height / 1080));

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 960,
    minHeight: 540,
    title: 'Fynix Stream',
    // TV-style chromeless app: no title bar, launches fullscreen. Window
    // controls (minimise/exit) live in the profile submenu; the navbar is a
    // drag region so the window can still be moved when not fullscreen.
    frame: false,
    fullscreen: true,
    backgroundColor: '#0b0b0f',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Media app: playback is always user-initiated (click/remote), so allow
      // autoplay without a gesture chain instead of falling back to muted.
      autoplayPolicy: 'no-user-gesture-required',
      zoomFactor: scale, // 4K displays get 2x UI scale automatically
    },
  });

  win.once('ready-to-show', () => win.show());
  mainWindow = win;
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  // Dev-only: surface renderer console output in the terminal for debugging/verification.
  if (!app.isPackaged) {
    win.webContents.on('console-message', (_e, ...rest: unknown[]) => {
      console.log('[renderer]', ...rest.map(String));
    });
  }

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    win.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }
}

// Init only when this process holds the single-instance lock (a losing
// second launch already quit above — it must not start vyla/proxy/etc.).
if (gotLock) app.whenReady().then(() => {
  // Settings KV must exist before anything reads settings (IPC, vyla provisioning).
  initSettingsDb(path.join(app.getPath('userData'), 'app.db'));
  // Profiles index + per-profile DBs (MDBList key, resume points) — same rule: before IPC.
  initProfiles(app.getPath('userData'));
  // Crash recovery: close MDBList scrobble sessions a previous crash/force-quit
  // left live, so stale check-ins stop blocking new playback tracking.
  // Best-effort + non-blocking; open rows persist until a close succeeds.
  reconcileOpenScrobbleSessions().catch((e) => console.error('[main] scrobble reconcile failed (non-fatal):', e));
  // IPTV channel catalog shares app.db (global, not per-profile).
  initIptvCatalog(path.join(app.getPath('userData'), 'app.db'));
  // EPG guide (global): downloads/parses XMLTV feeds, matches channels, serves
  // now/next + timeline queries. Refresh runs in the background after startup.
  initEpg((p) => mainWindow?.webContents.send('epg:progress', p));
  registerIpc(() => mainWindow);
  // Stream proxy: forwards stored channel headers + CORS so hls.js can play
  // manifests/segments that would otherwise fail browser-side (non-fatal).
  startStreamProxy().catch((e) => console.error('[main] stream proxy failed (non-fatal):', e));
  createWindow();
  // Vyla child starts in the background; UI degrades gracefully until it's ready.
  startVyla().catch((e) => console.error('[main] vyla start failed (non-fatal):', e));
  // IPTV playlist refresh: background at startup + every 24h; progress → renderer.
  startIptvRefresh((p) => mainWindow?.webContents.send('iptv:progress', p));
  // YouTube/TizenTube: keep the injected userscript current (first-launch
  // download + 6-hourly registry check; auto-applies to an open view).
  initYouTubeAutoApply();
  startTizenTubeUpdater();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  stopVyla();
  stopIptvRefresh();
  stopStreamProxy();
  closeYouTube();
  stopTizenTubeUpdater();
  stopEpg();
  closeEpgDb();
  closeSettingsDb();
  closeProfiles();
  closeIptvCatalog();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});