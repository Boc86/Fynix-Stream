// YouTube playback via TizenTube injection.
//
// A dedicated WebContentsView loads youtube.com/tv in its own session; the
// TizenTube userscript (kept current by services/tizentube.ts) is injected
// into every document with executeJavaScript — the same CDP
// Runtime.evaluate channel TizenTube's own TV injector uses, which is
// page-CSP exempt. YouTube's CSP headers are also stripped from this
// session as a second layer so the script's injected tags/styles survive.

import { BrowserWindow, WebContentsView, session, shell } from 'electron';
import fs from 'node:fs';
import { getTizenTubeScriptPath, setTizenTubeUpdatedHandler } from './services/tizentube';

const YT_URL = 'https://www.youtube.com/tv';
const PARTITION = 'persist:tizentube';
// YouTube serves the /tv app only to TV-class clients: a desktop UA gets the
// "you are being directed to youtube.com" redirect interstitial instead. This
// is TizenTube's own spoofed Cobalt/Starboard ATV UA (google Chromecast
// profile from mods/features/userAgentSpoofing.js) — the same client hint the
// TV webview sends.
const UA =
  'Mozilla/5.0 (Linux armeabi-v7a; Android 14) Cobalt/25.lts.30.1034958-gold (unlike Gecko) ' +
  'v8/8.8.278.17-jit gles Starboard/15, Google_ATV_sabrina_2020/UTTC.250917.004 ' +
  '(google, Chromecast) com.google.android.youtube.tv/5.30.301';

export type YouTubeBounds = { x: number; y: number; width: number; height: number };
export type YouTubeStateName = 'closed' | 'loading' | 'ready' | 'error';
export type YouTubeStatePayload = { state: YouTubeStateName; detail?: string };

let view: WebContentsView | null = null;
let owner: BrowserWindow | null = null;
let sendState: ((payload: YouTubeStatePayload) => void) | null = null;
let state: YouTubeStateName = 'closed';
let lastDetail = '';

function emit(stateName: YouTubeStateName, detail = ''): void {
  state = stateName;
  lastDetail = detail;
  sendState?.({ state: stateName, detail });
}

function prepareSession(): void {
  const ses = session.fromPartition(PARTITION);
  // Second layer under the CSP-exempt evaluate: let the userscript's
  // injected <script>/<style> and cross-origin fetches through unblocked.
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

function injectScript(wc: Electron.WebContents): void {
  try {
    const code = fs.readFileSync(getTizenTubeScriptPath(), 'utf8');
    if (code.length < 1000) return;
    // Runtime.evaluate under the hood → not subject to the page CSP.
    wc.executeJavaScript(code).catch(() => {});
  } catch {
    /* script not downloaded yet — ensureScript runs at startup; a later
       dom-ready (navigation) picks it up */
  }
}

function normalizeBounds(b: Partial<YouTubeBounds>): YouTubeBounds {
  return {
    x: Math.round(b.x ?? 0),
    y: Math.round(b.y ?? 0),
    width: Math.max(1, Math.round(b.width ?? 1)),
    height: Math.max(1, Math.round(b.height ?? 1)),
  };
}

export function openYouTube(
  bounds: Partial<YouTubeBounds>,
  win: BrowserWindow,
  sender: (payload: YouTubeStatePayload) => void,
): void {
  owner = win;
  sendState = sender;
  prepareSession();
  if (!view || view.webContents.isDestroyed()) {
    view = new WebContentsView({ webPreferences: { partition: PARTITION } });
    const wc = view.webContents;
    wc.setUserAgent(UA);
    wc.on('dom-ready', () => {
      injectScript(wc);
      emit('ready');
    });
    wc.on('did-fail-load', (_e, errorCode, errorDesc, failedUrl) => {
      // -3 = ABRT (navigation superseded) — ignore; only real YT failures count.
      if (errorCode === -3 || !/youtube\.com/i.test(failedUrl)) return;
      closeYouTube();
      emit('error', errorDesc || `load failed (${errorCode})`);
    });
    wc.on('before-input-event', (_e, input) => {
      // F1 / Menu key hands keyboard focus back to the Stream renderer (NavBar).
      if (input.type === 'keyDown' && (input.key === 'F1' || input.code === 'ContextMenu')) {
        if (owner && !owner.isDestroyed()) owner.webContents.focus();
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
    wc.loadURL(YT_URL);
  }
  if (owner && !owner.isDestroyed()) {
    if (view && !owner.contentView.children.includes(view)) owner.contentView.addChildView(view);
    view?.setBounds(normalizeBounds(bounds));
    emit('loading');
    // Give the view keyboard focus so D-pad/arrow keys drive YouTube.
    setTimeout(() => {
      if (view && !view.webContents.isDestroyed()) view.webContents.focus();
    }, 50);
  }
}

export function setYouTubeBounds(bounds: Partial<YouTubeBounds>): void {
  if (view && !view.webContents.isDestroyed()) view.setBounds(normalizeBounds(bounds));
}

export function closeYouTube(): void {
  if (!view) return;
  try {
    owner?.contentView.removeChildView(view);
  } catch {
    /* window already gone */
  }
  try {
    view.webContents.close();
  } catch {
    /* already destroyed */
  }
  view = null;
  emit('closed');
}

export function youtubeState(): { state: YouTubeStateName; detail: string } {
  return { state, detail: lastDetail };
}

/** Auto-apply hook: a newer TizenTube script landed — reload an open view. */
export function initYouTubeAutoApply(): void {
  setTizenTubeUpdatedHandler(() => {
    if (view && !view.webContents.isDestroyed()) view.webContents.reload();
  });
}