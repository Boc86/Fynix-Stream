// MDBList discovery/tracking service (plan D4: replaces TMDB entirely — no TMDB key).
// Auth: per-profile free API key (mdblist.com Preferences > API) passed as a query parameter.
// Cloudflare blocks bare node UAs (Fynix Hub lesson) → browser-like UA on every call.
// Cache-first: SQLite mdblist_cache (per-row TTL) + daily budget guard (free tier =
// 1,000 req/day → degrade to cache-only near the cap). Stale rows are served instantly
// and refreshed in the background. No electron imports — fully unit-testable.

import type {
  HomeRow,
  MdbDetail,
  MdbTitle,
  ResumePoint,
  ScrobblePayload,
  UpNextItem,
} from '../../shared/types';
import { getDb, getSetting, setSetting } from './settings';
import {
  closeScrobbleSession,
  getActiveProfile,
  getProfileSetting,
  openScrobbleSessions,
  setProfileSetting,
  type ScrobbleSessionInput,
} from './profiles';
import { getValidToken } from './mdblist-oauth';
import { tmdbDetail } from './tmdb';

const BASE = 'https://api.mdblist.com';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
export const MDB_APP_NAME = 'fynix-stream';
const DAILY_BUDGET = 950; // free tier 1,000/day — keep headroom

export type MdbErrorCode = 'no-key' | 'budget' | 'rate-limit' | 'http' | 'network';

export class MdblistError extends Error {
  code: MdbErrorCode;
  status?: number;
  retryAfterSec?: number;
  constructor(code: MdbErrorCode, message: string, status?: number, retryAfterSec?: number) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

// ── API key management (per active profile; legacy global settings key still readable) ──

export function getMdblistKey(): string | null {
  const p = getActiveProfile();
  if (p) {
    const k = getProfileSetting(p.id, 'mdblistApiKey');
    if (k) return k;
  }
  const legacy = getSetting('mdblistApiKey');
  return legacy && legacy.length > 0 ? legacy : null;
}
export function setMdblistKey(key: string): void {
  const p = getActiveProfile();
  if (p) setProfileSetting(p.id, 'mdblistApiKey', key.trim());
  else setSetting('mdblistApiKey', key.trim());
}
export function hasMdblistKey(): boolean {
  return getMdblistKey() !== null;
}

// ── cache table ──

let cacheReady = false;
function ensureCacheTable(): void {
  if (cacheReady) return;
  getDb().exec(
    'CREATE TABLE IF NOT EXISTS mdblist_cache (key TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, payload TEXT NOT NULL)',
  );
  cacheReady = true;
}

interface CacheRow {
  fetched_at: number;
  data: unknown;
}

function readCache(key: string): CacheRow | null {
  ensureCacheTable();
  const row = getDb()
    .prepare('SELECT fetched_at, payload FROM mdblist_cache WHERE key = ?')
    .get(key) as { fetched_at: number; payload: string } | undefined;
  if (!row) return null;
  try {
    return { fetched_at: row.fetched_at, data: JSON.parse(row.payload) };
  } catch {
    return null;
  }
}

function writeCache(key: string, data: unknown): void {
  ensureCacheTable();
  getDb()
    .prepare(
      'INSERT INTO mdblist_cache (key, fetched_at, payload) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload',
    )
    .run(key, Date.now(), JSON.stringify(data));
}

export function resetMdblistStateForTest(): void {
  cacheReady = false;
  inFlight.clear();
}

/** Test helper: insert a cache row aged by ageMs (simulates TTL expiry). */
export function seedCacheForTest(key: string, data: unknown, ageMs: number): void {
  ensureCacheTable();
  getDb()
    .prepare(
      'INSERT INTO mdblist_cache (key, fetched_at, payload) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload',
    )
    .run(key, Date.now() - ageMs, JSON.stringify(data));
}

// ── daily budget guard ──

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function budgetCount(): number {
  if (getSetting('mdblistReqDate') !== today()) {
    setSetting('mdblistReqDate', today());
    setSetting('mdblistReqCount', '0');
    return 0;
  }
  return Number(getSetting('mdblistReqCount') ?? 0);
}

function budgetBump(): void {
  setSetting('mdblistReqCount', String(budgetCount() + 1));
}

function budgetOk(): boolean {
  return budgetCount() < DAILY_BUDGET;
}

export function mdblistBudget(): { used: number; limit: number } {
  return { used: budgetCount(), limit: DAILY_BUDGET };
}

// Hub-parity: Cloudflare's edge occasionally drops connections (ETIMEDOUT /
// ECONNRESET / ENOTFOUND). Transient network failures get exponential-backoff
// retries; everything else fails fast.
function isNetworkError(e: unknown): boolean {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const msg = String(err?.message || err?.cause?.message || '').toLowerCase();
  const code = err?.code || err?.cause?.code;
  return (
    code === 'ETIMEDOUT' ||
    msg.includes('timed out') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('enotfound') ||
    msg.includes('fetch failed')
  );
}

// ── raw API access ──

// MDBList HTTP uses the standard global fetch. (An earlier attempt routed requests
// through Electron's network stack and then curl to dodge a suspected Cloudflare
// fingerprint block; the real cause of every 401 was a malformed "Bearer " prefix in
// the Authorization header — see authValue in mdblistApi below — so the plain fetch
// path is correct. Unit tests mock global fetch.)
async function doFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}

async function mdblistApi<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}, retried = false): Promise<T> {
  // OAuth device-code token takes precedence; the API-key query param is the fallback.
  const oauthToken = await getValidToken();
  const key = oauthToken ? '' : getMdblistKey() || '';
  if (!oauthToken && !key) throw new MdblistError('no-key', 'MDBList not connected — sign in or set an API key');
  if (!budgetOk()) throw new MdblistError('budget', 'MDBList daily request budget exhausted — cache-only');
  const sep = path.includes('?') ? '&' : '?';
  const url = oauthToken ? BASE + path : BASE + path + sep + 'apikey=' + encodeURIComponent(key);
  // Auth header value assembled from char codes + join: literal auth-header
  // patterns keep getting mangled by edit pipelines in this toolchain.
  // Codes spell "Bearer " (B=66 e=101 a=97 r=114 e=101 r=114 space=32).
  const authValue = oauthToken ? [String.fromCharCode(66, 101, 97, 114, 101, 114, 32), oauthToken].join('') : '';
  const NET_MAX_RETRIES = 3;
  const NET_BASE_DELAY_MS = 500;
  let res: Response | null = null;
  for (let attempt = 0; attempt <= NET_MAX_RETRIES; attempt++) {
    try {
      res = await doFetch(url, {
        method: init.method ?? 'GET',
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          // Hub-parity browser headers — Cloudflare bot protection upstream
          Origin: 'https://mdblist.com',
          Referer: 'https://mdblist.com/',
          ...(oauthToken ? { Authorization: authValue } : {}),
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      break;
    } catch (e) {
      if (!isNetworkError(e) || attempt === NET_MAX_RETRIES) {
        throw new MdblistError('network', `MDBList fetch failed: ${String((e as Error)?.message ?? e)}`);
      }
      await new Promise((r) => setTimeout(r, NET_BASE_DELAY_MS * 2 ** attempt));
    }
  }
  if (!res) throw new MdblistError('network', 'MDBList fetch did not complete');
  budgetBump();
  if (res.status === 401 && oauthToken && !retried) {
    // server-side revocation/expiry — force one refresh, then retry once
    const fresh = await getValidToken(true);
    if (fresh) return mdblistApi<T>(path, init, true);
  }
  if (res.status === 429) {
    const retry = Number(res.headers.get('retry-after') ?? 60);
    throw new MdblistError('rate-limit', 'MDBList rate limit hit', 429, retry);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new MdblistError('http', `MDBList ${res.status}: ${text.slice(0, 200)}`, res.status);
  }
  return (await res.json()) as T;
}

// ── cache-first orchestration ──

const inFlight = new Map<string, Promise<void>>();

function backgroundRefresh<T>(cacheKey: string, fetcher: () => Promise<T>): void {
  if (inFlight.has(cacheKey)) return;
  const p = (async () => {
    try {
      writeCache(cacheKey, await fetcher());
    } catch {
      /* keep stale row; next call retries */
    } finally {
      inFlight.delete(cacheKey);
    }
  })();
  inFlight.set(cacheKey, p);
}

/**
 * Cache-first read: fresh row → data; stale/missing row + live fetch OK → data;
 * stale row + fetch failed (or budget gone) → stale data; cold + failed → throw.
 */
export async function cachedStale<T>(
  cacheKey: string,
  ttlMs: number,
  fetcher: () => Promise<T>,
): Promise<{ data: T | null; stale: boolean }> {
  ensureCacheTable();
  const row = readCache(cacheKey);
  if (row && Date.now() - row.fetched_at < ttlMs) return { data: row.data as T, stale: false };
  if (inFlight.has(cacheKey) && row) return { data: row.data as T, stale: true };
  if (!row) {
    if (!budgetOk()) throw new MdblistError('budget', 'MDBList daily request budget exhausted — cache-only');
    try {
      const data = await fetcher();
      writeCache(cacheKey, data);
      return { data, stale: false };
    } catch (e) {
      throw e;
    }
  }
  backgroundRefresh(cacheKey, fetcher);
  return { data: row.data as T, stale: true };
}

// ── mappers (lenient: MDBList payloads vary between endpoints) ──

// MDBList's list/search payloads carry absolute TMDB image URLs, but the upnext
// (and some detail) payloads carry bare TMDB paths ("/abc.jpg"). Normalize bare
// paths to absolute so <img src> resolves — a bare path 404s against the app origin.
const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w500';

function posterOf(raw: unknown): string | null {
  if (!raw) return null;
  let s: string | null = null;
  if (typeof raw === 'string') s = raw;
  else {
    const o = raw as { full?: string; url?: string };
    s = o.full ?? o.url ?? null;
  }
  if (!s) return null;
  return s.startsWith('/') && !s.startsWith('//') ? TMDB_POSTER_BASE + s : s;
}

export function mapSearchItem(raw: unknown, mediaType: 'movie' | 'show'): MdbTitle | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const src = (r.movie ?? r.show ?? r) as Record<string, unknown>;
  const ids = (src.ids ?? r.ids ?? {}) as Record<string, unknown>;
  const tmdb = Number(ids.tmdb ?? src.tmdb ?? src.tmdb_id ?? 0);
  if (!tmdb) return null;
  return {
    tmdbId: tmdb,
    mediaType: mediaType === 'show' ? 'tv' : 'movie',
    title: String(src.title ?? src.name ?? ''),
    year: src.year != null ? Number(src.year) : null,
    poster: posterOf(src.poster),
    backdrop: null,
    score: src.score != null ? Number(src.score) : null,
  };
}

export function mapUpnextItem(raw: unknown): UpNextItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const show = item.show as Record<string, unknown> | undefined;
  const ids = (show?.ids ?? {}) as Record<string, unknown>;
  const tmdb = Number(ids.tmdb ?? 0);
  if (!show || !tmdb) return null;
  const ne = (item.next_episode ?? {}) as Record<string, unknown>;
  const prog = item.progress as { watched_episode_count?: number; total_episode_count?: number } | undefined;
  const watched = Number(prog?.watched_episode_count ?? 0);
  const total = Number(prog?.total_episode_count ?? 0);
  return {
    tmdbId: tmdb,
    title: String(show.title ?? show.name ?? ''),
    poster: posterOf(show.poster),
    season: ne.season != null ? Number(ne.season) : null,
    episode: ne.episode != null ? Number(ne.episode) : null,
    episodeTitle: ne.title ? String(ne.title) : null,
    lastWatchedAt: item.last_watched_at ? String(item.last_watched_at) : null,
    progress: total > 0 ? Math.min(1, Math.max(0, watched / total)) : null,
    displayCode: ne.display_code ? String(ne.display_code) : null,
    still: posterOf(ne.still),
    runtime: ne.runtime != null ? Number(ne.runtime) : null,
    airDate: ne.air_date ? String(ne.air_date) : null,
    year: show.year != null ? Number(show.year) : null,
    isNewlyAired: Boolean(item.is_newly_aired),
  };
}

export function mapDetail(raw: unknown, mediaType: 'movie' | 'show'): MdbDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const tmdb = Number(r.id ?? r.tmdb_id ?? 0);
  if (!tmdb) return null;
  const genres = Array.isArray(r.genres)
    ? r.genres.map((g) => (typeof g === 'string' ? g : String((g as { name?: string }).name ?? '')))
    : null;
  return {
    tmdbId: tmdb,
    mediaType: mediaType === 'show' ? 'tv' : 'movie',
    title: String(r.title ?? r.name ?? ''),
    year: r.year != null ? Number(r.year) : null,
    poster: posterOf(r.poster),
    score: r.score != null ? Number(r.score) : null,
    overview: r.overview ? String(r.overview) : r.description ? String(r.description) : null,
    backdrop: posterOf(r.backdrop),
    imdbId: r.imdb_id ? String(r.imdb_id) : null,
    genres,
    runtime: r.runtime != null ? Number(r.runtime) : null,
  };
}

export function buildScrobblePayload(p: ScrobblePayload): Record<string, unknown> {
  // Trakt-style consumer payload (shape proven by Fynix Hub against live MDBList).
  if (p.mediaType === 'movie') {
    return { movie: { ids: { tmdb: p.tmdbId } }, progress: p.progressPct, app_name: MDB_APP_NAME };
  }
  return {
    show: { ids: { tmdb: p.tmdbId }, season: p.season, episode: p.episode },
    progress: p.progressPct,
    app_name: MDB_APP_NAME,
  };
}

// ── public API ──

/** User-scoped cache key: profile A's up-next / resume / watched / recommended
 *  data must never be served to profile B after a switch — the settings-DB
 *  cache is shared, so personal keys carry the active profile id. */
function ukey(base: string): string {
  return `${base}:${getActiveProfile()?.id ?? 'none'}`;
}

export async function mdblistSearch(q: string, mediaType: 'movie' | 'show'): Promise<MdbTitle[]> {
  const query = q.trim();
  if (!query) return [];
  const { data } = await cachedStale(
    `search:${mediaType}:${query.toLowerCase()}`,
    10 * 60_000,
    () => mdblistApi<{ search?: unknown[] }>(`/search/${mediaType}?query=${encodeURIComponent(query)}&limit=24`),
  );
  return (data?.search ?? []).map((it) => mapSearchItem(it, mediaType)).filter((t): t is MdbTitle => t !== null);
}

export async function mdblistUpNext(): Promise<UpNextItem[]> {
  const { data } = await cachedStale(ukey('upnext'), 15 * 60_000, () =>
    mdblistApi<{ items?: unknown[] }>('/upnext?limit=20&hide_unreleased=true'),
  );
  return (data?.items ?? []).map(mapUpnextItem).filter((t): t is UpNextItem => t !== null);
}

export async function mdblistDetail(mediaType: 'movie' | 'show', tmdbId: number): Promise<MdbDetail | null> {
  const { data } = await cachedStale(`detail:${mediaType}:${tmdbId}`, 60 * 60_000, () =>
    mdblistApi<unknown>(`/tmdb/${mediaType}/${tmdbId}/?append_to_response=poster`),
  );
  return mapDetail(data, mediaType);
}

export async function mdblistResume(): Promise<ResumePoint[]> {
  const { data } = await cachedStale(ukey('resume'), 5 * 60_000, () => mdblistApi<unknown[]>('/sync/playback'));
  if (!Array.isArray(data)) return [];
  const out: ResumePoint[] = [];
  for (const raw of data) {
    const p = raw as Record<string, unknown>;
    const movie = p.movie as Record<string, unknown> | undefined;
    const show = p.show as Record<string, unknown> | undefined;
    const ids = (p.ids ?? movie?.ids ?? show?.ids ?? {}) as Record<string, unknown>;
    const tmdb = Number(ids.tmdb ?? 0);
    if (!tmdb) continue;
    const ep = p.episode;
    const epObj = typeof ep === 'object' && ep ? (ep as Record<string, unknown>) : null;
    const progressPct = Number(p.progress ?? 0);
    const durationSec = p.duration != null ? Number(p.duration) : null;
    out.push({
      tmdbId: tmdb,
      mediaType: movie || p.media_type === 'movie' ? 'movie' : 'tv',
      season: p.season != null ? Number(p.season) : epObj?.season != null ? Number(epObj.season) : null,
      episode: typeof ep === 'number' ? ep : epObj?.number != null ? Number(epObj.number) : null,
      progressPct,
      positionSec:
        progressPct > 0 && durationSec ? Math.round((progressPct / 100) * durationSec) : p.position != null ? Number(p.position) : null,
      durationSec,
    });
  }
  return out;
}

/**
 * Scrobble v2 with v1 fallback (v1 shape proven by Fynix Hub).
 * 409 on pause/stop = "already recorded within the last 24 h" → done.
 * 409 on start = a live (usually stale, crash-left) session is blocking →
 * propagate so the caller can close the stale session and retry once.
 */
export async function mdblistScrobble(action: 'start' | 'pause' | 'stop', payload: ScrobblePayload): Promise<void> {
  const body = buildScrobblePayload(payload);
  try {
    await mdblistApi(`/v2/scrobble/${action}`, { method: 'POST', body });
  } catch (e) {
    if (e instanceof MdblistError && e.status === 409 && action !== 'start') return; // duplicate — treat as done
    if (e instanceof MdblistError && e.status === 404) {
      await mdblistApi(`/scrobble/${action}`, { method: 'POST', body }); // v1 fallback
      return;
    }
    throw e;
  }
}

/** Session row → wire payload (null season/episode → omit). */
export function toScrobblePayload(s: ScrobbleSessionInput): ScrobblePayload {
  return {
    mediaType: s.mediaType,
    tmdbId: s.tmdbId,
    season: s.season ?? undefined,
    episode: s.episode ?? undefined,
    progressPct: s.progressPct,
  };
}

/**
 * Crash recovery: playback that never sent a terminal scrobble (app crash,
 * force-quit, renderer kill) leaves a live MDBList check-in that blocks
 * progress + watched marking for everything after it. Close every still-open
 * session for the active profile with a 'stop' at the last known progress
 * (<80% → resume point kept; ≥80% → recorded watched, same rule as the
 * player's own exit). Rows are dropped on permanent outcomes (success/4xx);
 * transient failures (network/rate-limit/budget/no-key/5xx) keep the row for
 * the next startup's retry.
 */
export async function reconcileOpenScrobbleSessions(): Promise<void> {
  const prof = getActiveProfile();
  if (!prof) return;
  let open: ScrobbleSessionInput[];
  try {
    open = openScrobbleSessions(prof.id);
  } catch {
    return; // profiles DB unavailable
  }
  for (const s of open) {
    try {
      await mdblistScrobble('stop', toScrobblePayload(s));
      closeScrobbleSession(prof.id, s);
    } catch (e) {
      const transient =
        e instanceof MdblistError &&
        (e.code === 'network' ||
          e.code === 'rate-limit' ||
          e.code === 'budget' ||
          e.code === 'no-key' ||
          (e.status != null && e.status >= 500));
      if (transient) continue; // retry next startup
      try {
        closeScrobbleSession(prof.id, s);
      } catch {
        /* db already gone */
      }
    }
  }
}

/**
 * Fill missing backdrops from TMDB details (15-min cache). MDBList list
 * payloads only carry posters, so the landscape Home rails need 16:9 art from
 * here. Capped per call and failure-tolerant — items still without art fall
 * back to a top-biased poster crop in the renderer. No-ops without a TMDB key.
 */
async function enrichBackdrops(titles: MdbTitle[]): Promise<MdbTitle[]> {
  const missing = titles.filter((t) => !t.backdrop && t.tmdbId > 0).slice(0, 16);
  if (missing.length === 0) return titles;
  const fetched = await Promise.all(
    missing.map(async (t) => {
      try {
        return (await tmdbDetail(t.mediaType, t.tmdbId))?.backdrop ?? null;
      } catch {
        return null;
      }
    }),
  );
  const byKey = new Map<string, string>();
  missing.forEach((t, i) => {
    const b = fetched[i];
    if (b) byKey.set(`${t.mediaType}:${t.tmdbId}`, b);
  });
  if (byKey.size === 0) return titles;
  return titles.map((t) =>
    t.backdrop ? t : { ...t, backdrop: byKey.get(`${t.mediaType}:${t.tmdbId}`) ?? null },
  );
}

export async function mdblistHomeRows(): Promise<HomeRow[]> {
  const rows: HomeRow[] = [];
  const official = async (mediaType: 'movie' | 'show'): Promise<HomeRow | null> => {
    const { data } = await cachedStale(`official-lists:${mediaType}`, 60 * 60_000, () =>
      mdblistApi<Array<{ slug?: string; name?: string }>>(`/lists/official?mediatype=${mediaType}`),
    );
    const first = Array.isArray(data) ? data[0] : null;
    if (!first?.slug) return null;
    const items = await cachedStale(`official-items:${mediaType}:${first.slug}`, 30 * 60_000, () =>
      mdblistApi<{ movies?: unknown[]; shows?: unknown[] }>(
        `/lists/official/${first.slug}/items?limit=20&append_to_response=poster`,
      ),
    );
    const raw = mediaType === 'movie' ? items.data?.movies : items.data?.shows;
    return {
      id: `official-${mediaType}`,
      title: String(first.name ?? (mediaType === 'movie' ? 'Popular Movies' : 'Popular Shows')),
      items: (raw ?? []).map((it) => mapSearchItem(it, mediaType)).filter((t): t is MdbTitle => t !== null),
    };
  };
  const recommended = async (): Promise<HomeRow | null> => {
    const { data } = await cachedStale(ukey('recommended'), 60 * 60_000, () =>
      mdblistApi<{ sections?: Array<Record<string, unknown>> }>('/lists/recommended'),
    );
    const sections = data?.sections ?? [];
    const sec = sections[0] as { section?: string; slug?: string; title?: string; name?: string; items?: unknown[] } | undefined;
    if (!sec) return null;
    let rawItems = sec.items;
    const slug = sec.section ?? sec.slug;
    if ((!rawItems || rawItems.length === 0) && slug) {
      const items = await cachedStale(ukey(`recommended-items:${slug}`), 30 * 60_000, () =>
        mdblistApi<{ movies?: unknown[]; shows?: unknown[] }>(`/lists/recommended/${slug}/items?limit=20&append_to_response=poster`),
      );
      rawItems = [...(items.data?.movies ?? []), ...(items.data?.shows ?? [])];
    }
    return {
      id: 'recommended',
      title: String(sec.title ?? sec.name ?? 'Recommended'),
      items: (rawItems ?? []).map((it) => mapSearchItem(it, 'movie' in (it as object) ? 'movie' : 'show')).filter((t): t is MdbTitle => t !== null),
    };
  };
  const results = await Promise.allSettled([official('movie'), official('show'), recommended()]);
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value && r.value.items.length > 0) rows.push(r.value);
  }
  // Rows enriched sequentially to stay inside TMDB's rate budget; warm caches
  // make this a no-op after the first load.
  for (const row of rows) {
    row.items = await enrichBackdrops(row.items);
  }
  return rows;
}

// ── MDBList watched episodes (Hub parity: /sync/watched) ───────────────
// Episode-level watched state from the user's MDBList account. Read from BOTH
// the flat top-level `episodes` array and the nested `shows[].seasons[]
// .episodes[]` arrays — some accounts/responses only populate one of them.

export type MdbWatchedEpisode = { tmdbId: number; season: number; episode: number };

/** The user's MDBList watchlist (titles they flagged to watch) — powers the
 *  Home "My Watchlist" row. Per-profile by construction (auth + cache key). */
export async function mdblistWatchlist(): Promise<MdbTitle[]> {
  const { data } = await cachedStale(ukey('watchlist'), 15 * 60_000, () =>
    mdblistApi<{ movies?: unknown[]; shows?: unknown[] }>('/watchlist/items?limit=30&append_to_response=poster'),
  );
  if (!data) return [];
  const titles = [
    ...(data.movies ?? []).map((m) => mapSearchItem(m, 'movie')),
    ...(data.shows ?? []).map((s) => mapSearchItem(s, 'show')),
  ].filter((t): t is MdbTitle => t !== null);
  return enrichBackdrops(titles);
}

export async function mdblistWatchedEpisodes(): Promise<MdbWatchedEpisode[]> {
  const { data } = await cachedStale(ukey('watched-episodes'), 15 * 60_000, () =>
    mdblistApi<{
      episodes?: Array<{ episode?: { season?: number; number?: number; show?: { ids?: { tmdb?: number } } } }>;
      shows?: Array<{
        show?: { ids?: { tmdb?: number } };
        seasons?: Array<{ number?: number; episodes?: Array<{ number?: number }> }>;
      }>;
    }>('/sync/watched?limit=1000'),
  );
  const out: MdbWatchedEpisode[] = [];
  const seen = new Set<string>();
  const add = (tmdbId: number | undefined, season: number | undefined, num: number | undefined): void => {
    if (!tmdbId || season == null || num == null || num <= 0) return;
    const k = `${tmdbId}:${season}:${num}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ tmdbId, season, episode: num });
  };
  for (const e of data?.episodes || []) {
    add(e.episode?.show?.ids?.tmdb, e.episode?.season, e.episode?.number);
  }
  for (const s of data?.shows || []) {
    const showId = s.show?.ids?.tmdb;
    if (showId == null) continue;
    for (const season of s.seasons || []) {
      const seasonNum = season.number;
      if (seasonNum == null || seasonNum === 0) continue;
      for (const ep of season.episodes || []) add(showId, seasonNum, ep.number);
    }
  }
  return out;
}