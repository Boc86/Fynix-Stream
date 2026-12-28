// Shared types used by BOTH main and renderer processes (never bundle DB/native code here).

export type MediaType = 'movie' | 'tv';

/** A playable stream source resolved by the vendored Vyla server. */
export interface StreamSource {
  key: string;
  label: string;
  url: string;
}

export interface ResolveOptions {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
}

/** One skip segment from TheIntroDB (ms from start; null start = from 0, null end = to the end). */
export interface IntrodbSegment {
  startMs: number | null;
  endMs: number | null;
}

/** Skip timestamps for one title/episode (TheIntroDB GET /media). */
export interface IntrodbSkipTimes {
  intro: IntrodbSegment[];
  recap: IntrodbSegment[];
  credits: IntrodbSegment[];
  preview: IntrodbSegment[];
}

export interface VylaStatus {
  running: boolean;
  baseUrl: string | null;
  restarts: number;
  lastError: string | null;
}

/** The API surface exposed by preload via contextBridge (window.fynix). */
export interface FynixApi {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  /** Subscribe to a main->renderer event; returns an unsubscribe function. */
  on(channel: string, cb: (...args: unknown[]) => void): () => void;
}

// ── MDBList (discovery/tracking; plan D4 — replaces TMDB entirely) ──

export interface MdbTitle {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  title: string;
  year: number | null;
  poster: string | null;
  /** 16:9 still/backdrop — used by landscape cards + the hero carousel. */
  backdrop: string | null;
  score: number | null;
}

export interface MdbDetail extends MdbTitle {
  overview: string | null;
  backdrop: string | null;
  imdbId: string | null;
  genres: string[] | null;
  runtime: number | null;
}

// ── Discovery (TMDB discover — filter chips + grid, 7movies-style) ──

export interface DiscoverOpts {
  mediaType: 'movie' | 'tv';
  genreId?: number | null;
  decade?: number | null; // e.g. 2020 → 2020-01-01..2029-12-31
  ratingMin?: number | null; // vote_average.gte
  sort?: 'popularity' | 'rating' | 'newest';
  page?: number;
}

export interface TmdbGenre {
  id: number;
  name: string;
}

/** Detail page: one billed cast member (photo = TMDB profile w185). */
export interface CastMember {
  name: string;
  character: string | null;
  photo: string | null;
}

/** Detail page: a YouTube trailer/teaser (key = video id). */
export interface TrailerInfo {
  key: string;
  name: string;
  type: string; // 'Trailer' | 'Teaser'
  publishedAt: string | null;
}

/** A subtitle track offered by Vyla for a title (player OSD). */
export interface VylaSubtitle {
  label: string;
  file: string; // URL to a .vtt or .srt file
  type: string; // 'vtt' | 'srt'
  source: string;
}

export interface UpNextItem {
  tmdbId: number;
  title: string;
  poster: string | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
  lastWatchedAt: string | null;
  /** 0..1 — episodes watched / total, for the Continue Watching progress bar. */
  progress: number | null;
  /** "S01E03" style code for the next episode. */
  displayCode: string | null;
  /** Next-episode still image (absolute URL) — richer than the show poster. */
  still: string | null;
  /** Next-episode runtime in minutes. */
  runtime: number | null;
  /** Next-episode air date (ISO). */
  airDate: string | null;
  year: number | null;
  isNewlyAired: boolean;
}

export interface HomeRow {
  id: string;
  title: string;
  items: MdbTitle[];
  /** Render 16:9 landscape cards (backdrop art) instead of portrait posters. */
  landscape?: boolean;
}

export interface ResumePoint {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season: number | null;
  episode: number | null;
  progressPct: number;
  positionSec: number | null;
  durationSec: number | null;
}

export interface ScrobblePayload {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  season?: number;
  episode?: number;
  progressPct: number;
}