// YouTube playback via TizenTube injection (Fynix Hub parity).
//
// YouTube runs in its own dedicated fullscreen window (no Stream chrome):
// youtube.com/tv is only served to TV-class clients, so the window spoofs the
// PS4/Cobalt user agent Fynix Hub uses (a desktop UA gets the "you are being
// directed to youtube.com" redirect interstitial). The TizenTube bundles
// (kept current by services/tizentube.ts) are injected into every document
// with executeJavaScript — the same CDP Runtime.evaluate channel TizenTube's
// TV injector uses, which is page-CSP exempt. Escape/Backspace exits the
// player first; at the /tv root it closes the window and hands focus back to
// Stream (F1/Menu does the same from anywhere).

import { BrowserWindow, session, shell } from 'electron';
import { getTizenTubeScripts, setTizenTubeUpdatedHandler } from './services/tizentube';

const YT_URL = 'https://www.youtube.com/tv';
const PARTITION = 'persist:tizentube';
// Hub-proven TV client hint: YouTube serves the /tv app (with 4K) to this.
const TV_UA = 'Mozilla/5.0 (Linux; Android 12) Cobalt/22.2.3-gold (PS4)';
// Root of the TV SPA — Escape/Backspace here closes the window, not the player.
const ROOT_RE = /^https:\/\/www\.youtube\.com\/tv(\/#)?$/;

export type YouTubeStateName = 'closed' | 'loading' | 'ready' | 'error';
export type YouTubeStatePayload = { state: YouTubeStateName; detail?: string };
type Sender = (channel: string, payload: unknown) => void;

let ytWin: BrowserWindow | null = null;
let host: BrowserWindow | null = null; // Stream main window — state/focus-back events go here
let send: Sender | null = null;
let state: YouTubeStateName = 'closed';
let lastDetail = '';

function emit(stateName: YouTubeStateName, detail = ''): void {
  state = stateName;
  lastDetail = detail;
  send?.('youtube:state', { state: stateName, detail });
}

function prepareSession(): void {
  const ses = session.fromPartition(PARTITION);
  // Force the TV UA on every youtube.com request (belt-and-braces with
  // setUserAgent: subresource/innertube calls must identify as the TV client).
  ses.webRequest.onBeforeSendHeaders({ urls: ['*://*.youtube.com/*'] }, (details, callback) => {
    details.requestHeaders['User-Agent'] = TV_UA;
    callback({ requestHeaders: details.requestHeaders });
  });
  // Second layer under the CSP-exempt evaluate: let the scripts' injected
  // <script>/<style> and cross-origin fetches through unblocked.
  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers: Record<string, string[]> = { ...details.responseHeaders };
    let changed = false;
    for (const k of Object.keys(headers)) {
      if (/^content-security-policy/i.test(k)) {
        delete headers[k];
        changed = true;
      }
    }
    callback({ responseHeaders: changed ? headers : details.responseHeaders });
  });
}

/** Hand focus back to Stream: close the YouTube window (its 'closed'
 *  handler refocuses the main window) or, if already gone, focus directly. */
function focusBack(): void {
  if (ytWin && !ytWin.isDestroyed()) {
    ytWin.close();
  } else if (host && !host.isDestroyed()) {
    host.webContents.focus();
    send?.('youtube:focus-back', {});
  }
}

export function openYouTube(hostWin: BrowserWindow, sender: Sender, initialUrl?: string): void {
  host = hostWin;
  send = sender;
  prepareSession();
  if (ytWin && !ytWin.isDestroyed()) {
    // Already open — bring it to the front.
    if (ytWin.isMinimized()) ytWin.restore();
    ytWin.focus();
    // Deep-link (e.g. a trailer) while the window is already open.
    if (
      initialUrl &&
      (initialUrl.startsWith('https://www.youtube.com/') ||
        initialUrl.startsWith('https://youtube.com/'))
    ) {
      ytWin.webContents.loadURL(initialUrl);
    }
    return;
  }
  ytWin = new BrowserWindow({
    width: 1280,
    height: 720,
    fullscreen: true,
    autoHideMenuBar: true, // no Stream menu bar — YouTube owns the window
    backgroundColor: '#000',
    show: false,
    title: 'YouTube — Fynix Stream',
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  const wc = ytWin.webContents;
  ytWin.once('ready-to-show', () => {
    if (ytWin && !ytWin.isDestroyed()) ytWin.show();
  });
  ytWin.on('closed', () => {
    ytWin = null;
    emit('closed');
    if (host && !host.isDestroyed()) {
      host.webContents.focus();
      send?.('youtube:focus-back', {});
    }
  });
  wc.setUserAgent(TV_UA);
  wc.on('did-finish-load', () => {
    if (!ytWin || ytWin.isDestroyed()) return;
    // Inject the TizenTube bundles into every document (Hub parity):
    // wrapped so one bad bundle can't kill the rest; failures are logged.
    const scripts = getTizenTubeScripts();
    if (scripts.length === 0) {
      console.warn('[YouTubeView] No TizenTube scripts found — injection skipped');
    }
    for (const script of scripts) {
      const wrapped = `try{\n${script}\n}catch(e){console.error('[TizenTube]',e)}`;
      wc.executeJavaScript(wrapped).catch((e) =>
        console.error('[YouTubeView] TizenTube injection failed:', e),
      );
    }
    if (scripts.length) console.log(`[YouTubeView] Injected ${scripts.length} TizenTube script(s)`);
    emit('ready');
  });
  wc.on('did-fail-load', (_e, errorCode, errorDesc, failedUrl) => {
    // -3 = ABRT (navigation superseded) — ignore; only real YT failures count.
    if (errorCode === -3 || !/youtube\.com/i.test(failedUrl)) return;
    emit('error', errorDesc || `load failed (${errorCode})`);
  });
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    // F1 / Menu always returns to Stream.
    if (input.key === 'F1' || input.code === 'ContextMenu') {
      event.preventDefault();
      focusBack();
      return;
    }
    // Escape / Back / Backspace: exit the player first, then close (Hub flow).
    if (input.key === 'Escape' || input.key === 'Backspace' || input.key === 'BrowserBack') {
      event.preventDefault();
      const url = wc.getURL() || '';
      if (ROOT_RE.test(url)) {
        focusBack();
      } else {
        wc.executeJavaScript(
          'document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true}));' +
            'document.dispatchEvent(new KeyboardEvent("keyup", {key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true}));',
        ).catch(() => {});
      }
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/youtube\.com|googlevideo\.com|ytimg\.com|youtube-nocookie\.com/i.test(url)) {
      wc.loadURL(url);
    } else {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  emit('loading');
  // Trailers (and any deep link) open straight into the watch page; the TV UA +
  // TizenTube injection make it behave like the TV app (ad-free playback).
  wc.loadURL(initialUrl && /^https:\/\/(www\.)?youtube\.com\//i.test(initialUrl) ? initialUrl : YT_URL);
  wc.focus();
}

export function closeYouTube(): void {
  if (ytWin && !ytWin.isDestroyed()) {
    ytWin.close(); // 'closed' handler emits + restores focus
    return;
  }
  ytWin = null;
  emit('closed');
}

export function youtubeState(): { state: YouTubeStateName; detail: string } {
  return { state, detail: lastDetail };
}

/** Auto-apply hook: newer TizenTube scripts landed — reload the open window. */
export function initYouTubeAutoApply(): void {
  setTizenTubeUpdatedHandler(() => {
    if (ytWin && !ytWin.isDestroyed()) ytWin.webContents.reload();
  });
}