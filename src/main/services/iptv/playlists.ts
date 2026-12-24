// IPTV-Scraper-Zilla playlist fetch/refresh job (plan task 2.2).
// Conditional GET (ETag/Last-Modified → skip parse when unchanged), transactional
// upsert into the catalog, progress events for the renderer status line.
// Runs in the background at startup + every 24h + manual "Refresh channels".

import { parseM3u } from './m3u';
import { getMeta, markStaleDead, setMeta, upsertChannels } from './catalog';

export const ZILLA_BASE = 'https://raw.githubusercontent.com/abusaeeidx/IPTV-Scraper-Zilla/main/';
export const DEFAULT_PLAYLISTS = [
  'combined-playlist.m3u', // big combined list (~5 MB)
  'US_LOCAL.m3u',
  'SportsWebcast.m3u',
  'PlutoTV-All.m3u',
  'SamsungTVPlus-All.m3u',
  'Stirr-All.m3u',
  'Roku-All.m3u',
];

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const TIMEOUT_MS = 90_000; // combined list is several MB
const REFRESH_INTERVAL_MS = 24 * 3600_000;

export type IptvProgress = {
  phase: 'downloading' | 'parsing' | 'done' | 'error';
  playlist?: string;
  index?: number;
  total?: number;
  channels?: number;
  playlists?: number;
  message?: string;
};

let refreshing = false;
let timer: ReturnType<typeof setInterval> | null = null;
let bootTimer: ReturnType<typeof setTimeout> | null = null;

type Fetched = { text: string | null; etag: string | null; lastModified: string | null };

async function fetchPlaylist(file: string): Promise<Fetched> {
  const url = ZILLA_BASE + file;
  const headers: Record<string, string> = { 'user-agent': UA };
  const cached = getMeta(`playlist:${file}`);
  if (cached) {
    try {
      const j = JSON.parse(cached) as { etag?: string | null; lastModified?: string | null };
      if (j.etag) headers['if-none-match'] = j.etag;
      else if (j.lastModified) headers['if-modified-since'] = j.lastModified;
    } catch {
      /* corrupt meta — plain GET */
    }
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 304) return { text: null, etag: null, lastModified: null };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  return {
    text,
    etag: res.headers.get('etag'),
    lastModified: res.headers.get('last-modified'),
  };
}

export async function refreshPlaylists(
  send: (p: IptvProgress) => void = () => {},
): Promise<{ playlists: number; channels: number }> {
  if (refreshing) throw new Error('IPTV refresh already running');
  refreshing = true;
  const startedAt = Date.now();
  let playlistsDone = 0;
  const fetched: string[] = [];
  let channels = 0;
  try {
    send({ phase: 'downloading', index: 0, total: DEFAULT_PLAYLISTS.length });
    for (let i = 0; i < DEFAULT_PLAYLISTS.length; i++) {
      const file = DEFAULT_PLAYLISTS[i];
      send({ phase: 'downloading', playlist: file, index: i + 1, total: DEFAULT_PLAYLISTS.length });
      try {
        const { text, etag, lastModified } = await fetchPlaylist(file);
        setMeta(`playlist:${file}`, JSON.stringify({ etag, lastModified }));
        playlistsDone++;
        fetched.push(file);
        if (text === null) continue; // 304 — unchanged, skip parse
        send({ phase: 'parsing', playlist: file, index: i + 1, total: DEFAULT_PLAYLISTS.length });
        const parsed = parseM3u(text);
        upsertChannels(file, parsed, startedAt);
        channels += parsed.length;
        send({
          phase: 'parsing',
          playlist: file,
          index: i + 1,
          total: DEFAULT_PLAYLISTS.length,
          channels,
        });
      } catch (e) {
        // one broken playlist must not kill the refresh
        send({ phase: 'error', playlist: file, message: String((e as Error)?.message ?? e) });
      }
    }
    // Only sweep stale channels for playlists we actually reached: when every
    // fetch failed (offline / rate-limited) the existing catalog stays alive
    // instead of Live TV suddenly showing nothing.
    if (fetched.length) markStaleDead(fetched, startedAt);
    setMeta('lastRefresh', String(Date.now()));
    send({ phase: 'done', channels, playlists: playlistsDone });
    return { playlists: playlistsDone, channels };
  } finally {
    refreshing = false;
  }
}

/** Background refresh at startup (+5s) and every 24h. Never blocks the UI. */
export function startIptvRefresh(send: (p: IptvProgress) => void): void {
  stopIptvRefresh();
  bootTimer = setTimeout(() => {
    void refreshPlaylists(send).catch(() => {});
  }, 5_000);
  bootTimer.unref?.();
  timer = setInterval(() => {
    void refreshPlaylists(send).catch(() => {});
  }, REFRESH_INTERVAL_MS);
  timer.unref?.();
}

export function stopIptvRefresh(): void {
  if (bootTimer) clearTimeout(bootTimer);
  if (timer) clearInterval(timer);
  bootTimer = null;
  timer = null;
}

export function lastRefreshTime(): number | null {
  const v = getMeta('lastRefresh');
  return v ? Number(v) : null;
}