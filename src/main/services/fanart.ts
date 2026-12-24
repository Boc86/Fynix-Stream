// fanart.tv title logos (clear logos) for the Home spotlight + Detail hero.
// API v3.2: GET https://webservice.fanart.tv/v3.2/movies/{tmdbId}?api_key=***
//            GET https://webservice.fanart.tv/v3.2/tv/{tvdbId}?api_key=***
// TV shows are keyed by TVDB id, so TMDB→TVDB is resolved via TMDB external_ids
// (cached). Everything is best-effort: no key / no logo / API down → null, and
// the UI simply falls back to the text title.
import { getSetting, setSetting } from './settings';

const BASE = 'https://webservice.fanart.tv';
const VERSION = 'v3.2';
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const TTL_POSITIVE = 24 * 60 * 60_000; // logos never change in practice
const TTL_NEGATIVE = 60 * 60_000; // retry "no logo" after an hour

type CacheEntry = { url: string | null; at: number };
const logoCache = new Map<string, CacheEntry>();
const tvdbCache = new Map<string, CacheEntry>();

export function getFanartKey(): string {
  return (getSetting('fanartApiKey') || '').trim();
}

export function setFanartKey(key: string): boolean {
  const k = key.trim();
  setSetting('fanartApiKey', k);
  // A new key invalidates earlier "no key / failed" results.
  logoCache.clear();
  return k.length > 0;
}

export function fanartHas(): boolean {
  return getFanartKey().length > 0;
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      return null;
    }
    if (res.status === 429) {
      // rate limited — back off once, then give up for this title
      const wait = Math.min(Number(res.headers.get('retry-after') ?? 2), 5);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (!res.ok) return null;
    try {
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

/** TMDB → TVDB id for TV shows (fanart's /tv endpoint is TVDB-keyed). */
async function resolveTvdb(tmdbId: number): Promise<number | null> {
  const ck = String(tmdbId);
  const hit = tvdbCache.get(ck);
  if (hit && Date.now() - hit.at < TTL_POSITIVE) return hit.url ? Number(hit.url) : null;
  const key = (getSetting('tmdbApiKey') || '').trim();
  let id: number | null = null;
  if (key) {
    const raw = await fetchJson(
      `https://api.themoviedb.org/3/tv/${tmdbId}/external_ids?api_` + `key=${encodeURIComponent(key)}`,
    );
    const n = Number(raw?.tvdb_id ?? 0);
    if (n > 0) id = n;
  }
  tvdbCache.set(ck, { url: id ? String(id) : null, at: Date.now() });
  return id;
}

type FanartImage = { url?: string; lang?: string; likes?: string | number };

/** Pick the best logo: first type present wins; within it prefer English + most likes. */
function pickLogo(raw: Record<string, unknown>, types: string[]): string | null {
  for (const t of types) {
    const arr = raw[t];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    const imgs = arr as FanartImage[];
    const en = imgs.filter((i) => i.lang === 'en' && i.url);
    const pool = en.length > 0 ? en : imgs.filter((i) => i.url);
    if (pool.length === 0) continue;
    const best = [...pool].sort((a, b) => Number(b.likes ?? 0) - Number(a.likes ?? 0))[0];
    return best.url ?? null;
  }
  return null;
}

/**
 * Title logo URL for a TMDB id, or null (no key / no artwork / API error).
 * Movie logos are TMDB-keyed; TV logos resolve the TVDB id first (cached).
 */
export async function fanartLogo(mediaType: 'movie' | 'tv', tmdbId: number): Promise<string | null> {
  const key = getFanartKey();
  if (!key || !tmdbId) return null;
  const ck = `${mediaType}:${tmdbId}`;
  const hit = logoCache.get(ck);
  if (hit) {
    const ttl = hit.url ? TTL_POSITIVE : TTL_NEGATIVE;
    if (Date.now() - hit.at < ttl) return hit.url;
  }
  let path: string;
  if (mediaType === 'movie') {
    path = `/movies/${tmdbId}`;
  } else {
    const tvdb = await resolveTvdb(tmdbId);
    if (!tvdb) {
      logoCache.set(ck, { url: null, at: Date.now() });
      return null;
    }
    path = `/tv/${tvdb}`;
  }
  const sep = path.includes('?') ? '&' : '?';
  const raw = await fetchJson(`${BASE}/${VERSION}${path}${sep}api_` + `key=${encodeURIComponent(key)}`);
  const url = raw
    ? pickLogo(
        raw,
        mediaType === 'movie'
          ? ['hdmovielogo', 'movielogo', 'hdmovieclearart', 'movieart']
          : ['hdtvlogo', 'clearlogo', 'hdclearart', 'clearart'],
      )
    : null;
  logoCache.set(ck, { url, at: Date.now() });
  return url;
}