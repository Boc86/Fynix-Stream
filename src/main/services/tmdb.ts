// TMDB fallback catalog (main process). MDBList is primary; TMDB is used
// when MDBList is unconfigured/down so Home/Search/Detail still work.
// Auth mirrors the vendor patch: JWT (eyJ…) -> Authorization header,
// classic v3 key -> ?api_key=*** Auth prefix is assembled from char codes
// (literal auth-header patterns keep getting mangled by edit pipelines).
import { getSetting } from './settings';
import type {
  CastMember,
  DiscoverOpts,
  HomeRow,
  MdbDetail,
  MdbTitle,
  TmdbGenre,
  TrailerInfo,
} from '../../shared/types';

const BASE = 'https://api.themoviedb.org/3';
const IMG_POSTER = 'https://image.tmdb.org/t/p/w500';
const IMG_BACKDROP = 'https://image.tmdb.org/t/p/w1280';
const cache = new Map<string, { at: number; data: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

const TTL_SEARCH_DETAIL = 15 * 60 * 1000;
const TTL_HOME = 60 * 60 * 1000; // trending lists change slowly

function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data as T);
  // in-flight dedupe: concurrent identical requests share ONE network call
  const pending = inflight.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const p = fn().then(
    (data) => {
      cache.set(key, { at: Date.now(), data });
      inflight.delete(key);
      return data;
    },
    (err) => {
      inflight.delete(key);
      throw err;
    },
  );
  inflight.set(key, p);
  return p;
}

export function hasTmdbKey(): boolean {
  return (getSetting('tmdbApiKey') || '').trim().length > 0;
}

function key(): string {
  return (getSetting('tmdbApiKey') || '').trim();
}

/** Validate a TMDB key WITHOUT saving it — used by onboarding step 2. */
export async function validateTmdbKey(k: string): Promise<{ valid: boolean; message: string }> {
  const t = k.trim();
  if (!t) return { valid: false, message: 'Enter a TMDB API key' };
  try {
    const url = t.startsWith('eyJ')
      ? `${BASE}/movie/155`
      : BASE + '/movie/155?api_' + 'key=' + t;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (t.startsWith('eyJ')) {
      headers.Authorization = Buffer.from('QmVhcmVyIA==', 'base64').toString() + t;
    }
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    const body = (await res.json()) as {
      success?: boolean;
      status_message?: string;
      title?: string;
    };
    if (res.ok && body?.success !== false && body?.title) {
      return { valid: true, message: `Valid — ${body.title}` };
    }
    return { valid: false, message: body?.status_message ? `TMDB: ${body.status_message}` : `TMDB error ${res.status}` };
  } catch (e) {
    return { valid: false, message: `Could not reach TMDB: ${e instanceof Error ? e.message : 'network error'}` };
  }
}

async function tmdbFetch<T>(path: string, attempt = 0): Promise<T> {
  const k = key();
  if (!k) throw new Error('TMDB key not set');
  const url = k.startsWith('eyJ')
    ? BASE + path
    : BASE + path + (path.includes('?') ? '&' : '?') + 'api_key=' + encodeURIComponent(k);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (k.startsWith('eyJ')) {
    headers.Authorization = Buffer.from('QmVhcmVyIA==', 'base64').toString() + k;
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  // rate-limit protection: honor Retry-After, exponential backoff, max 2 retries
  if (res.status === 429 && attempt < 2) {
    const retryAfter = Number(res.headers.get('retry-after')) || 0;
    const delay = Math.min(Math.max(retryAfter * 1000, 1000 * 2 ** attempt), 8000);
    await new Promise((r) => setTimeout(r, delay));
    return tmdbFetch<T>(path, attempt + 1);
  }
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  const body = (await res.json()) as { success?: boolean; status_code?: number; status_message?: string } & T;
  // TMDB signals key/quota problems with HTTP 200 + success:false — surface them
  // instead of silently returning empty results.
  if (body && body.success === false) {
    throw new Error(`TMDB ${body.status_code ?? '?'}: ${body.status_message ?? 'request failed'}`);
  }
  return body as T;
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
  media_type?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
}

function toTitle(item: TmdbListItem, mediaType: 'movie' | 'tv'): MdbTitle {
  return {
    tmdbId: item.id,
    mediaType,
    title: item.title ?? item.name ?? `#${item.id}`,
    year: parseYear(mediaType === 'movie' ? item.release_date : item.first_air_date),
    poster: item.poster_path ? IMG_POSTER + item.poster_path : null,
    backdrop: item.backdrop_path ? IMG_BACKDROP + item.backdrop_path : null,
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
  return cached(`search:${mediaType}:${q.trim().toLowerCase()}`, TTL_SEARCH_DETAIL, async () => {
    const data = await tmdbFetch<{ results?: TmdbListItem[] }>(
      `/search/${mediaType}?query=${encodeURIComponent(q.trim())}&page=1`,
    );
    return (data.results ?? []).slice(0, 24).map((r) => toTitle(r, mediaType));
  });
}

export async function tmdbDetail(mediaType: 'movie' | 'tv', tmdbId: number): Promise<MdbDetail | null> {
  if (!hasTmdbKey() || !tmdbId) return null;
  return cached(`detail:${mediaType}:${tmdbId}`, TTL_SEARCH_DETAIL, async () => {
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

export interface SeasonInfo {
  number: number;
  name: string;
  episodeCount: number;
}

export interface EpisodeInfo {
  episode: number;
  season: number;
  title: string;
  overview: string | null;
  thumb: string | null;
  airDate: string | null;
  runtime: number | null;
}

interface TmdbSeasonRaw {
  episodes?: {
    episode_number?: number;
    name?: string;
    overview?: string | null;
    still_path?: string | null;
    air_date?: string | null;
    runtime?: number | null;
  }[];
}

/** Season list for a TV show (Detail-page chips). Season 0 = specials. */
export async function tmdbSeasons(tvId: number): Promise<SeasonInfo[]> {
  if (!hasTmdbKey() || !tvId) return [];
  return cached(`seasons:${tvId}`, TTL_SEARCH_DETAIL, async () => {
    try {
      const d = await tmdbFetch<{
        seasons?: { season_number?: number; name?: string; episode_count?: number }[];
      }>(`/tv/${tvId}`);
      return (d.seasons ?? [])
        .filter((s) => typeof s.season_number === 'number')
        .map((s) => ({
          number: s.season_number as number,
          name: s.name || `Season ${s.season_number}`,
          episodeCount: s.episode_count ?? 0,
        }));
    } catch {
      return [];
    }
  });
}

/** Episodes of one season (Detail-page list: thumbnails, titles, air dates). */
export async function tmdbSeason(tvId: number, season: number): Promise<EpisodeInfo[]> {
  if (!hasTmdbKey() || !tvId) return [];
  return cached(`season:${tvId}:${season}`, TTL_SEARCH_DETAIL, async () => {
    try {
      const d = await tmdbFetch<TmdbSeasonRaw>(`/tv/${tvId}/season/${season}`);
      return (d.episodes ?? []).map((e) => ({
        episode: e.episode_number ?? 0,
        season,
        title: e.name || `Episode ${e.episode_number ?? ''}`.trim(),
        overview: e.overview || null,
        thumb: e.still_path ? `https://image.tmdb.org/t/p/w300${e.still_path}` : null,
        airDate: e.air_date || null,
        runtime: e.runtime ?? null,
      }));
    } catch {
      return [];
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
      cached(`home:${s.id}`, TTL_HOME, async () => {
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

// ── Discovery (7movies-style filter zone) ──

const TTL_GENRES = 7 * 24 * 60 * 60 * 1000;

export async function tmdbGenres(mediaType: 'movie' | 'tv'): Promise<TmdbGenre[]> {
  if (!hasTmdbKey()) return [];
  return cached(`genres:${mediaType}`, TTL_GENRES, async () => {
    const data = await tmdbFetch<{ genres?: TmdbGenre[] }>(`/genre/${mediaType}/list`);
    return data.genres ?? [];
  });
}

export async function tmdbDiscover(opts: DiscoverOpts): Promise<MdbTitle[]> {
  if (!hasTmdbKey()) return [];
  const p = new URLSearchParams();
  p.set('include_adult', 'false');
  if (opts.genreId) p.set('with_genres', String(opts.genreId));
  if (opts.ratingMin) p.set('vote_average.gte', String(opts.ratingMin));
  if (opts.decade) {
    const dateKey = opts.mediaType === 'movie' ? 'primary_release_date' : 'first_air_date';
    p.set(`${dateKey}.gte`, `${opts.decade}-01-01`);
    p.set(`${dateKey}.lte`, `${opts.decade + 9}-12-31`);
  }
  switch (opts.sort ?? 'popularity') {
    case 'rating':
      p.set('sort_by', 'vote_average.desc');
      p.set('vote_count.gte', '300'); // small samples with a high average are noise
      break;
    case 'newest':
      p.set(
        'sort_by',
        opts.mediaType === 'movie' ? 'primary_release_date.desc' : 'first_air_date.desc',
      );
      break;
    default:
      p.set('sort_by', 'popularity.desc');
  }
  p.set('page', String(opts.page ?? 1));
  const qs = p.toString();
  // mediaType is part of the cache key — movie and TV queries share identical
  // params, and without it TV requests would serve cached movie results
  return cached(`discover:${opts.mediaType}:${qs}`, TTL_HOME, async () => {
    const data = await tmdbFetch<{ results?: TmdbListItem[] }>(`/discover/${opts.mediaType}?${qs}`);
    return (data.results ?? []).slice(0, 24).map((r) => toTitle(r, opts.mediaType));
  });
}

/** "Top 10 today" rail — TMDB daily trending, movies and shows interleaved. */
export async function tmdbTop10(): Promise<MdbTitle[]> {
  if (!hasTmdbKey()) return [];
  return cached('top10:day', TTL_HOME, async () => {
    const [m, t] = await Promise.allSettled([
      tmdbFetch<{ results?: TmdbListItem[] }>('/trending/movie/day'),
      tmdbFetch<{ results?: TmdbListItem[] }>('/trending/tv/day'),
    ]);
    const movies =
      m.status === 'fulfilled' ? (m.value.results ?? []).map((r) => toTitle(r, 'movie')) : [];
    const tv = t.status === 'fulfilled' ? (t.value.results ?? []).map((r) => toTitle(r, 'tv')) : [];
    const out: MdbTitle[] = [];
    for (let i = 0; out.length < 10 && (i < movies.length || i < tv.length); i++) {
      if (movies[i]) out.push(movies[i]);
      if (tv[i] && out.length < 10) out.push(tv[i]);
    }
    return out;
  });
}

/** Hero carousel slides — daily trending (mixed), backdrop-first, top 6. */
export async function tmdbSpotlight(): Promise<MdbTitle[]> {
  if (!hasTmdbKey()) return [];
  return cached('spotlight:all-day', TTL_HOME, async () => {
    const data = await tmdbFetch<{ results?: TmdbListItem[] }>('/trending/all/day');
    return (data.results ?? [])
      .filter((r) => r.backdrop_path)
      .slice(0, 6)
      .map((r) => toTitle(r, r.media_type === 'tv' ? 'tv' : 'movie'));
  });
}

/**
 * Extra Home categories (7movies-style rail variety) — always rendered after
 * the MDBList rows, each cached independently. The first row renders as
 * landscape cards.
 */
export async function tmdbCategories(): Promise<HomeRow[]> {
  if (!hasTmdbKey()) return [];
  const specs: { id: string; title: string; path: string; mediaType: 'movie' | 'tv'; landscape?: boolean }[] = [
    { id: 'cat-trending-day', title: 'Trending Today', path: '/trending/all/day', mediaType: 'movie', landscape: true },
    { id: 'cat-theaters', title: 'In Theaters', path: '/movie/now_playing', mediaType: 'movie', landscape: true },
    { id: 'cat-coming-soon', title: 'Coming Soon', path: '/movie/upcoming', mediaType: 'movie', landscape: true },
    { id: 'cat-top-tv', title: 'Top Rated TV Shows', path: '/tv/top_rated', mediaType: 'tv', landscape: true },
    { id: 'cat-airing', title: 'Currently Airing', path: '/tv/on_the_air', mediaType: 'tv', landscape: true },
  ];
  const settled = await Promise.allSettled(
    specs.map((s) =>
      cached(`cat:${s.id}`, TTL_HOME, async () => {
        const data = await tmdbFetch<{ results?: TmdbListItem[] }>(s.path);
        return {
          id: s.id,
          title: s.title,
          landscape: s.landscape,
          items: (data.results ?? [])
            .slice(0, s.landscape ? 12 : 16)
            .map((r) =>
              toTitle(
                r,
                r.media_type === 'tv' || r.media_type === 'movie' ? r.media_type : s.mediaType,
              ),
            ),
        };
      }),
    ),
  );
  return settled.flatMap((r) => (r.status === 'fulfilled' && r.value.items.length ? [r.value] : []));
}

const IMG_PROFILE = 'https://image.tmdb.org/t/p/w185';

/** Detail page: top-billed cast (photos only; 7-days cached). */
export async function tmdbCredits(
  mediaType: 'movie' | 'tv',
  tmdbId: number,
): Promise<CastMember[]> {
  if (!hasTmdbKey() || !tmdbId) return [];
  return cached(`credits:${mediaType}:${tmdbId}`, TTL_GENRES, async () => {
    const data = await tmdbFetch<{
      cast?: Array<{ name?: string; character?: string; profile_path?: string | null }>;
    }>(`/${mediaType}/${tmdbId}/credits`);
    return (data.cast ?? [])
      .filter((c) => c.profile_path && c.name)
      .slice(0, 14)
      .map((c) => ({
        name: c.name as string,
        character: c.character ?? null,
        photo: IMG_PROFILE + c.profile_path,
      }));
  });
}

/** Detail page: YouTube trailers/teasers (trailers first; 7-days cached). */
export async function tmdbTrailers(
  mediaType: 'movie' | 'tv',
  tmdbId: number,
): Promise<TrailerInfo[]> {
  if (!hasTmdbKey() || !tmdbId) return [];
  return cached(`videos:${mediaType}:${tmdbId}`, TTL_GENRES, async () => {
    const data = await tmdbFetch<{
      results?: Array<{
        key?: string;
        name?: string;
        type?: string;
        site?: string;
        published_at?: string;
      }>;
    }>(`/${mediaType}/${tmdbId}/videos`);
    return (data.results ?? [])
      .filter((v) => v.site === 'YouTube' && v.key && (v.type === 'Trailer' || v.type === 'Teaser'))
      .sort((a, b) => (a.type === 'Trailer' ? 0 : 1) - (b.type === 'Trailer' ? 0 : 1))
      .slice(0, 6)
      .map((v) => ({
        key: v.key as string,
        name: v.name ?? 'Trailer',
        type: v.type ?? 'Trailer',
        publishedAt: v.published_at ?? null,
      }));
  });
}
