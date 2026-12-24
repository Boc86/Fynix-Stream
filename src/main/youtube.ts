// YouTube playback via TizenTube injection (Fynix Hub parity).
//
// A dedicated WebContentsView loads youtube.com/tv — YouTube only serves the
// TV app to TV-class clients, so the view spoofs the PS4/Cobalt user agent
// Fynix Hub uses (a desktop UA gets the "you are being directed to
// youtube.com" redirect interstitial instead). The TizenTube bundles (kept
// current by services/tizentube.ts) are injected into every document with
// executeJavaScript — the same CDP Runtime.evaluate channel TizenTube's TV
// injector uses, which is page-CSP exempt. Escape/Backspace exits the player
// first, then the app (Hub's flow); F1/Menu also hands focus back to Stream.

import { BrowserWindow, WebContentsView, session, shell } from 'electron';
import { getTizenTubeScripts, setTizenTubeUpdatedHandler } from './services/tizentube';

const YT_URL = 'https://www.youtube.com/tv';
const PARTITION = 'persist:tizentube';
// Hub-proven TV client hint: YouTube serves the /tv app (with 4K) to this.
const TV_UA = 'Mozilla/5.0 (Linux; Android 12) Cobalt/22.2.3-gold (PS4)';
// Root of the TV SPA — Escape/Backspace here exits to Stream, not the player.
const ROOT_RE = /^https:\/\/www\.youtube\.com\/tv(\/#)?$/;

export type YouTubeBounds = { x: number; y: number; width: number; height: number };
export type YouTubeStateName = 'closed' | 'loading' | 'ready' | 'error';
export type YouTubeStatePayload = { state: YouTubeStateName; detail?: string };
type Sender = (channel: string, payload: unknown) => void;

let view: WebContentsView | null = null;
let owner: BrowserWindow | null = null;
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

function focusBack(): void {
  // Hand keyboard focus to the Stream renderer; it re-focuses the nav tab.
  if (owner && !owner.isDestroyed()) {
    owner.webContents.focus();
    send?.('youtube:focus-back', {});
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
  sender: Sender,
): void {
  owner = win;
  send = sender;
  prepareSession();
  if (!view || view.webContents.isDestroyed()) {
    view = new WebContentsView({ webPreferences: { partition: PARTITION } });
    const wc = view.webContents;
    wc.setUserAgent(TV_UA);
    wc.on('did-finish-load', () => {
      if (!view || view.webContents.isDestroyed()) return;
      wc.focus();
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
      closeYouTube();
      emit('error', errorDesc || `load failed (${errorCode})`);
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      // F1 / Menu always hands focus back to Stream.
      if (input.key === 'F1' || input.code === 'ContextMenu') {
        event.preventDefault();
        focusBack();
        return;
      }
      // Escape / Back / Backspace: exit the player first, then the app (Hub flow).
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

/** Auto-apply hook: newer TizenTube scripts landed — reload an open view. */
export function initYouTubeAutoApply(): void {
  setTizenTubeUpdatedHandler(() => {
    if (view && !view.webContents.isDestroyed()) view.webContents.reload();
  });
}