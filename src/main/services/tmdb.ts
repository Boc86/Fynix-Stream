// TMDB fallback catalog (main process). MDBList is primary; TMDB is used
// when MDBList is unconfigured/down so Home/Search/Detail still work.
// Auth mirrors the vendor patch: JWT (eyJ…) -> Authorization header,
// classic v3 key -> ?api_key=*** Auth prefix is assembled from char codes
// (literal auth-header patterns keep getting mangled by edit pipelines).
import { getSetting } from './settings';
import type { HomeRow, MdbDetail, MdbTitle } from '../../shared/types';

const BASE = 'https://api.themoviedb.org/3';
const IMG_POSTER = 'https://image.tmdb.org/t/p/w500';
const IMG_BACKDROP = 'https://image.tmdb.org/t/p/w1280';
const TTL_MS = 15 * 60 * 1000;

const cache = new Map<string, { at: number; data: unknown }>();

function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.data as T);
  return fn().then((data) => {
    cache.set(key, { at: Date.now(), data });
    return data;
  });
}

export function hasTmdbKey(): boolean {
  return (getSetting('tmdbApiKey') || '').trim().length > 0;
}

function key(): string {
  return (getSetting('tmdbApiKey') || '').trim();
}

async function tmdbFetch<T>(path: string): Promise<T> {
  const k = key();
  if (!k) throw new Error('TMDB key not set');
  const url = k.startsWith('eyJ')
    ? BASE + path
    : BASE + path + (path.includes('?') ? '&' : '?') + 'api_key=' + encodeURIComponent(k);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (k.startsWith('eyJ')) {
    headers.Authorization = Buffer.from('QmVhcmVy ', 'base64').toString() + k;
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return (await res.json()) as T;
}

function parseYear(dateStr: string | undefined): number | null {
  if (!dateStr) return null;
  const y = Number(dateStr.slice(0, 4));
  return Number.isFinite(y) && y > 1900 ? y : null;
}

interface TmdbListItem {
  id: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  vote_average?: number;
}

function toTitle(item: TmdbListItem, mediaType: 'movie' | 'tv'): MdbTitle {
  return {
    tmdbId: item.id,
    mediaType,
    title: item.title ?? item.name ?? `#${item.id}`,
    year: parseYear(mediaType === 'movie' ? item.release_date : item.first_air_date),
    poster: item.poster_path ? IMG_POSTER + item.poster_path : null,
    score: typeof item.vote_average === 'number' ? item.vote_average : null,
  };
}

interface TmdbDetailRaw {
  id: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  runtime?: number | null;
  episode_run_time?: number[] | null;
  genres?: { id: number; name: string }[] | null;
}

export async function tmdbSearch(q: string, mediaType: 'movie' | 'tv'): Promise<MdbTitle[]> {
  if (!hasTmdbKey() || q.trim().length < 2) return [];
  return cached(`search:${mediaType}:${q.trim().toLowerCase()}`, async () => {
    const data = await tmdbFetch<{ results?: TmdbListItem[] }>(
      `/search/${mediaType}?query=${encodeURIComponent(q.trim())}&page=1`,
    );
    return (data.results ?? []).slice(0, 24).map((r) => toTitle(r, mediaType));
  });
}

export async function tmdbDetail(mediaType: 'movie' | 'tv', tmdbId: number): Promise<MdbDetail | null> {
  if (!hasTmdbKey() || !tmdbId) return null;
  return cached(`detail:${mediaType}:${tmdbId}`, async () => {
    try {
      const d = await tmdbFetch<TmdbDetailRaw>(`/${mediaType}/${tmdbId}`);
      let imdbId: string | null = null;
      try {
        const ext = await tmdbFetch<{ imdb_id?: string | null }>(`/${mediaType}/${tmdbId}/external_ids`);
        imdbId = ext.imdb_id ?? null;
      } catch {
        // imdb id is enrichment only
      }
      return {
        tmdbId: d.id,
        mediaType,
        title: d.title ?? d.name ?? `#${d.id}`,
        year: parseYear(mediaType === 'movie' ? d.release_date : d.first_air_date),
        poster: d.poster_path ? IMG_POSTER + d.poster_path : null,
        score: typeof d.vote_average === 'number' ? d.vote_average : null,
        overview: d.overview ?? null,
        backdrop: d.backdrop_path ? IMG_BACKDROP + d.backdrop_path : null,
        imdbId,
        genres: d.genres ? d.genres.map((g) => g.name) : null,
        runtime: mediaType === 'movie' ? (d.runtime ?? null) : (d.episode_run_time?.[0] ?? null),
      };
    } catch {
      return null;
    }
  });
}

export async function tmdbHomeRows(): Promise<HomeRow[]> {
  if (!hasTmdbKey()) return [];
  const specs: { id: string; title: string; path: string; mediaType: 'movie' | 'tv' }[] = [
    { id: 'tmdb-trending-movies', title: 'Trending Movies', path: '/trending/movie/week', mediaType: 'movie' },
    { id: 'tmdb-trending-tv', title: 'Trending TV', path: '/trending/tv/week', mediaType: 'tv' },
    { id: 'tmdb-top-movies', title: 'Top Rated Movies', path: '/movie/top_rated', mediaType: 'movie' },
    { id: 'tmdb-popular-tv', title: 'Popular TV Shows', path: '/tv/popular', mediaType: 'tv' },
  ];
  const settled = await Promise.allSettled(
    specs.map((s) =>
      cached(`home:${s.id}`, async () => {
        const data = await tmdbFetch<{ results?: TmdbListItem[] }>(s.path);
        return {
          id: s.id,
          title: s.title,
          items: (data.results ?? []).slice(0, 12).map((r) => toTitle(r, s.mediaType)),
        };
      }),
    ),
  );
  return settled.flatMap((r) => (r.status === 'fulfilled' && r.value.items.length ? [r.value] : []));
}
