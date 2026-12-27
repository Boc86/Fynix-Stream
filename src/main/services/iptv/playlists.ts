// IPTV-Scraper-Zilla playlist fetch/refresh job (plan task 2.2).
// Conditional GET (ETag/Last-Modified → skip parse when unchanged), transactional
// upsert into the catalog, progress events for the renderer status line.
// Runs in the background at startup + every 24h + manual "Refresh channels".

import fs from 'node:fs';
import { parseM3u } from './m3u';
import {
  allChannelUrls,
  channelCount,
  getIptvDbPath,
  getMeta,
  purgeDead,
  purgeStale,
  setMeta,
  upsertChannels,
} from './catalog';
import { listIptvFavorites, listProfiles } from '../profiles';
import { VACUUM_MIN_FILE_BYTES, vacuumCatalog } from './vacuum';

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

// Fynix-Hub-parity panel sources: a txt list of M3U panel URLs (get.php?...)
// that expand into per-hostname playlists. Shared reseller panels rotate and
// rate-limit; failures are tolerated per-panel and old channels are kept.
export const PANEL_SOURCE_LIST = 'http://magnetic.website/MAD_TITAN_SPORTS/Keep_m3u_json/zone1.txt';

// Catalog-flood exclusions: genre VOD-dump panels. swm.wtf + chicotv.top alone
// accounted for ~714K of a ~1.05M-channel catalog (measured 2026-12-27: 36% +
// 32%). Excluded panels are skipped during expansion AND marked swept, so their
// existing rows are purged on the next refresh (favorited channels are kept).
// Add hostnames here to drop further flood sources.
export const EXCLUDED_PANELS = new Set(['swm.wtf', 'chicotv.top']);

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const TIMEOUT_MS = 90_000; // combined list is several MB
const REFRESH_INTERVAL_MS = 24 * 3600_000;

export type IptvProgress = {
  phase: 'downloading' | 'parsing' | 'vacuum' | 'done' | 'error';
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

async function fetchAbsolute(url: string, metaKey: string, force = false): Promise<Fetched> {
  const headers: Record<string, string> = { 'user-agent': UA };
  // force (empty catalog) → ignore cached ETags so unchanged playlists still
  // re-deliver their channels
  const cached = force ? null : getMeta(metaKey);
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

async function fetchPlaylist(file: string, force = false): Promise<Fetched> {
  return fetchAbsolute(ZILLA_BASE + file, `playlist:${file}`, force);
}

/** Channel ids favorited by ANY profile — protected from the stale/dead purge.
 *  Favorites are stored as channel-id FKs, so deleting a channel would orphan
 *  every profile's favorite that points at it. */
function collectProtectedChannelIds(): Set<number> {
  const ids = new Set<number>();
  try {
    for (const p of listProfiles()) {
      for (const cid of listIptvFavorites(p.id)) ids.add(cid);
    }
  } catch {
    /* profiles not initialized yet — nothing to protect */
  }
  return ids;
}

export async function refreshPlaylists(
  send: (p: IptvProgress) => void = () => {},
): Promise<{ playlists: number; channels: number }> {
  if (refreshing) throw new Error('IPTV refresh already running');
  refreshing = true;
  const startedAt = Date.now();
  // Empty catalog (first run, or a bad sweep) → re-fetch everything, ETags ignored.
  const force = channelCount() === 0;
  let playlistsDone = 0;
  const swept: string[] = []; // playlists actually re-downloaded AND parsed
  let channels = 0;
  try {
    send({ phase: 'downloading', index: 0, total: DEFAULT_PLAYLISTS.length });
    for (let i = 0; i < DEFAULT_PLAYLISTS.length; i++) {
      const file = DEFAULT_PLAYLISTS[i];
      send({ phase: 'downloading', playlist: file, index: i + 1, total: DEFAULT_PLAYLISTS.length });
      try {
        const { text, etag, lastModified } = await fetchPlaylist(file, force);
        setMeta(`playlist:${file}`, JSON.stringify({ etag, lastModified }));
        playlistsDone++;
        if (text === null) continue; // 304 — unchanged: no re-upsert, no sweep
        swept.push(file);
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
    // Panel sources (Fynix Hub parity): expand the source-list txt into
    // per-panel M3U fetches. One dead/rate-limited panel never kills the rest,
    // and a failed panel is NOT swept, so its existing channels stay alive.
    try {
      send({
        phase: 'downloading',
        playlist: 'panel-sources',
        index: DEFAULT_PLAYLISTS.length + 1,
        total: DEFAULT_PLAYLISTS.length + 1,
      });
      const { text: listText } = await fetchAbsolute(PANEL_SOURCE_LIST, 'playlist:panel-sources', force);
      if (listText) {
        // URLs already in the catalog (Zilla + earlier panels) — resellers share
        // identical content, so dedupe by URL across playlists.
        const seenUrls = allChannelUrls();
        const panelUrls = [
          ...new Set(
            listText
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l && !l.startsWith('#')),
          ),
        ];
        for (const pu of panelUrls) {
          let label = pu;
          try {
            label = new URL(pu).hostname;
          } catch {
            /* keep raw string */
          }
          const playlistKey = `panel:${label}`;
          if (EXCLUDED_PANELS.has(label) || EXCLUDED_PANELS.has(label.replace(/^www\./, ''))) {
            // Excluded flood panel: skip the fetch and mark it swept so
            // purgeStale wipes its existing rows this refresh (favorites kept).
            swept.push(playlistKey);
            continue;
          }
          try {
            const { text, etag, lastModified } = await fetchAbsolute(pu, `playlist:${pu}`, force);
            setMeta(`playlist:${pu}`, JSON.stringify({ etag, lastModified }));
            if (text === null) continue; // 304 — unchanged: no re-upsert, no sweep
            if (!text.includes('#EXTINF')) continue; // not an M3U — skip
            // m3u_plus panels ship VOD + series alongside live channels — Live
            // TV only wants live. Dedupe by URL across panels as well.
            const parsed = parseM3u(text).filter((c) => {
              if (/\/(movie|series)\//i.test(c.url)) return false;
              if (seenUrls.has(c.url)) return false;
              seenUrls.add(c.url);
              return true;
            });
            upsertChannels(playlistKey, parsed, startedAt);
            swept.push(playlistKey);
            channels += parsed.length;
            playlistsDone++;
            send({ phase: 'parsing', playlist: playlistKey, channels });
          } catch (e) {
            send({ phase: 'error', playlist: playlistKey, message: String((e as Error)?.message ?? e) });
          }
        }
      }
    } catch (e) {
      send({ phase: 'error', playlist: 'panel-sources', message: String((e as Error)?.message ?? e) });
    }
    // Purge only playlists that were actually re-downloaded and parsed. A 304
    // means "unchanged" — purging after one would wipe the entire unchanged
    // catalog (Live TV goes empty). If every fetch failed (offline /
    // rate-limited), the existing catalog stays untouched.
    if (swept.length) {
      // "Clear out the old entries before loading the new ones": hard-delete the
      // channels that did not reappear — except favorited ones (favorites are
      // channel-id FKs and must survive).
      const protectedIds = collectProtectedChannelIds();
      purgeStale(swept, startedAt, protectedIds);
      // One-time cleanup of the legacy dead-row bloat (~1M rows left by earlier
      // soft sweeps). Deliberately NOT run every refresh: probe-offline rows
      // (dead=1) are revived by the upsert above whenever their playlist is
      // re-fetched, so they don't accumulate — a recurring purge would wrongly
      // delete temporarily-offline channels from unchanged (304) playlists.
      if (!getMeta('legacyDeadPurged')) {
        let purged: number;
        do {
          purged = purgeDead(protectedIds, 100_000);
          if (purged >= 100_000) await new Promise((resolve) => setImmediate(resolve));
        } while (purged >= 100_000);
        setMeta('legacyDeadPurged', String(Date.now()));
      }
    }
    // Reclaim disk space when the catalog file is bloated: purged rows leave
    // free pages that SQLite never returns to the OS, so a catalog that once
    // held ~1M channels keeps a multi-GB file long after the rows are gone.
    // One-time (meta flag), only above the size threshold, and on a worker
    // thread so the UI never blocks. Failure is non-fatal — retried next
    // refresh.
    if (!getMeta('dbVacuumed')) {
      try {
        const dbPath = getIptvDbPath();
        if (dbPath && fs.statSync(dbPath).size >= VACUUM_MIN_FILE_BYTES) {
          send({ phase: 'vacuum' });
          const res = await vacuumCatalog(dbPath);
          if (res.ok) setMeta('dbVacuumed', String(Date.now()));
          else send({ phase: 'error', playlist: 'vacuum', message: res.error ?? 'vacuum failed' });
        }
      } catch (e) {
        send({ phase: 'error', playlist: 'vacuum', message: String((e as Error)?.message ?? e) });
      }
    }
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
  // Cache-first: no startup download when the catalog is populated and the
  // last refresh is inside the interval. The 24 h timer keeps it fresh while
  // the app runs; Settings still offers a manual refresh.
  const last = lastRefreshTime();
  if (!last || Date.now() - last > REFRESH_INTERVAL_MS || channelCount() === 0) {
    bootTimer = setTimeout(() => {
      void refreshPlaylists(send).catch(() => {});
    }, 5_000);
    bootTimer.unref?.();
  }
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