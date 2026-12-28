// Typed wrapper over window.fynix. Every call degrades gracefully when the
// bridge is missing (plain-browser mode): empty results, never throws into UI.
import type {
  CastMember,
  DiscoverOpts,
  FynixApi,
  HomeRow,
  IntrodbSkipTimes,
  MdbDetail,
  MdbTitle,
  ResolveOptions,
  ResumePoint,
  ScrobblePayload,
  StreamSource,
  TmdbGenre,
  TrailerInfo,
  UpNextItem,
  VylaStatus,
  VylaSubtitle,
} from '@shared/types';

function bridge(): FynixApi | undefined {
  return typeof window !== 'undefined' ? window.fynix : undefined;
}

export function hasBackend(): boolean {
  return bridge() !== undefined;
}

async function call<T>(channel: string, fallback: T, ...args: unknown[]): Promise<T> {
  const a = bridge();
  if (!a) return fallback;
  try {
    return await a.invoke<T>(channel, ...args);
  } catch (e) {
    console.error(`[api] ${channel} failed:`, e);
    return fallback;
  }
}

export const searchTitles = (q: string, mediaType: 'movie' | 'show') =>
  call<MdbTitle[]>('mdblist:search', [], q, mediaType);
export const homeRows = () => call<HomeRow[]>('mdblist:home', []);
export const upNext = () => call<UpNextItem[]>('mdblist:upnext', []);
export const resumePoints = () => call<ResumePoint[]>('mdblist:resume', []);
export const titleDetail = (mediaType: 'movie' | 'show', tmdbId: number) =>
  call<MdbDetail | null>('mdblist:detail', null, mediaType, tmdbId);
export const vylaStatus = () => call<VylaStatus | null>('vyla:status', null);
export const hasMdbKey = () => call<boolean>('mdblist:hasKey', false);
export const setMdbKey = (key: string) => call<boolean>('mdblist:setKey', false, key);

// MDBList OAuth (device code) — preferred sign-in; API-key param is the fallback.
export interface MdbOauthStatus {
  connected: boolean;
  expiresAt: number | null;
  hasClientId: boolean;
}
export interface MdbDeviceLogin {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
}
export interface MdbOauthEvent {
  stage: string;
  userCode?: string;
  verificationUri?: string;
  verificationUriComplete?: string;
  expiresIn?: number;
  interval?: number;
  message?: string;
}
const OFFLINE_STATUS: MdbOauthStatus = { connected: false, expiresAt: null, hasClientId: false };
export const mdbOauthStatus = () => call<MdbOauthStatus>('mdblist:oauthStatus', OFFLINE_STATUS);
export const mdbSetClientId = (id: string) => call<MdbOauthStatus>('mdblist:setClientId', OFFLINE_STATUS, id);
export const mdbOauthStart = () => call<MdbDeviceLogin | null>('mdblist:oauthStart', null);
export const mdbOauthDisconnect = () => call<boolean>('mdblist:oauthDisconnect', false);
export function onMdbOauthEvent(cb: (ev: MdbOauthEvent) => void): () => void {
  const a = bridge();
  if (!a) return () => {};
  return a.on('mdblist:oauthEvent', (ev) => cb(ev as MdbOauthEvent));
}

// TMDB fallback catalog
export const tmdbStatus = () => call<{ hasKey: boolean }>('tmdb:status', { hasKey: false });
export const tmdbSearch = (q: string, mediaType: 'movie' | 'tv') =>
  call<MdbTitle[]>('tmdb:search', [], q, mediaType);
export const tmdbDetail = (mediaType: 'movie' | 'tv', tmdbId: number) =>
  call<MdbDetail | null>('tmdb:detail', null, mediaType, tmdbId);
export const tmdbHome = () => call<HomeRow[]>('tmdb:home', []);
// Discovery (7movies-style filter zone) + Top 10 rail
export const tmdbDiscover = (opts: DiscoverOpts) => call<MdbTitle[]>('tmdb:discover', [], opts).catch(() => []);
export const tmdbGenres = (mediaType: 'movie' | 'tv') => call<TmdbGenre[]>('tmdb:genres', [], mediaType).catch(() => []);
export const tmdbTop10 = () => call<MdbTitle[]>('tmdb:top10', []).catch(() => []);
export const tmdbSpotlight = () => call<MdbTitle[]>('tmdb:spotlight', []).catch(() => []);
export const tmdbCategories = () => call<HomeRow[]>('tmdb:categories', []).catch(() => []);
export const tmdbCredits = (mediaType: 'movie' | 'tv', tmdbId: number) =>
  call<CastMember[]>('tmdb:credits', [], mediaType, tmdbId).catch(() => []);
export const tmdbTrailers = (mediaType: 'movie' | 'tv', tmdbId: number) =>
  call<TrailerInfo[]>('tmdb:trailers', [], mediaType, tmdbId).catch(() => []);
export const vylaSubtitles = (opts: ResolveOptions) =>
  call<VylaSubtitle[]>('vyla:subtitles', [], opts).catch(() => []);
// TheIntroDB skip timestamps (intros/recaps/credits) — reads are public; the key only lifts rate limits.
export const introdbTimes = (opts: {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  season?: number;
  episode?: number;
  durationMs?: number;
}) => call<IntrodbSkipTimes>('introdb:times', { intro: [], recap: [], credits: [], preview: [] }, opts);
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
export const tmdbSeasons = (tvId: number) => call<SeasonInfo[]>('tmdb:seasons', [], tvId);
export const tmdbSeason = (tvId: number, season: number) => call<EpisodeInfo[]>('tmdb:season', [], tvId, season);
export interface WatchedEpisode {
  season: number;
  episode: number;
}
export const iptvStreamUrl = (id: number, url: string) => call<string>('iptv:streamUrl', url, id, url);
export const iptvProbe = (items: Array<{ id: number; url: string }>) =>
  call<{ alive: number[]; dead: number[] }>('iptv:probe', { alive: [], dead: [] }, items);

export type MdbWatchedEpisode = { tmdbId: number; season: number; episode: number };
export const mdblistWatchedEpisodes = () =>
  call<MdbWatchedEpisode[]>('mdblist:watchedEpisodes', []).catch(() => []);
export const mdblistWatchlist = () => call<MdbTitle[]>('mdblist:watchlist', []).catch(() => []);

export type YouTubeState = { state: 'closed' | 'loading' | 'ready' | 'error'; detail?: string };
export const youtubeOpen = (url?: string) => call<void>('youtube:open', undefined, url);
export const youtubeClose = () => call<void>('youtube:close', undefined);
/** Frameless window controls (profile submenu). */
export const windowMinimize = () => call<void>('window:minimize', undefined);
export const windowClose = () => call<void>('window:close', undefined);
export function onYouTubeState(cb: (s: YouTubeState) => void): () => void {
  const a = bridge();
  if (!a) return () => {};
  return a.on('youtube:state', (s) => cb(s as YouTubeState));
}
export function onYouTubeFocusBack(cb: () => void): () => void {
  const a = bridge();
  if (!a) return () => {};
  return a.on('youtube:focus-back', () => cb());
}
export const watchedEpisodes = (tmdbId: number) => call<WatchedEpisode[]>('watched:list', [], tmdbId);
export const setWatched = (tmdbId: number, season: number, episode: number, watched: boolean) =>
  call<void>('watched:set', undefined, tmdbId, season, episode, watched);
export const tmdbValidate = (k: string) =>
  call<{ valid: boolean; message: string }>('tmdb:validate', { valid: false, message: '' }, k);

// Settings (allowlist enforced main-side)
export const getSetting = (k: string) => call<string | null>('settings:get', null, k);
export const setSetting = (k: string, v: string) => call<boolean>('settings:set', false, k, v);

// fanart.tv title logos
export const fanartStatus = () => call<{ hasKey: boolean }>('fanart:status', { hasKey: false });
export const fanartSetKey = (k: string) => call<boolean>('fanart:setKey', false, k);
export const fanartLogo = (mediaType: 'movie' | 'tv', tmdbId: number) =>
  call<string | null>('fanart:logo', null, mediaType, tmdbId);

// IPTV refresh + app version (Settings view)
export const iptvRefresh = () => call<boolean>('iptv:refresh', false);
export const appVersion = () => call<string>('app:version', '0.0.0');

/** MDBList scrobble. `terminal: true` marks the player-exit close — main then
 *  clears the local open-session row even on the <80% 'pause' path. */
export async function scrobble(
  action: 'start' | 'pause' | 'stop',
  payload: ScrobblePayload,
  opts?: { terminal?: boolean },
): Promise<boolean> {
  const a = bridge();
  if (!a) return false;
  try {
    await a.invoke('mdblist:scrobble', action, payload, !!opts?.terminal);
    return true;
  } catch (e) {
    console.error(`[api] mdblist:scrobble(${action}) failed:`, e);
    return false;
  }
}

/** Resolve sources with progressive updates: onSource fires as each source arrives;
 *  the returned promise settles with the full list (rejects on resolution failure). */
export function resolveSources(
  opts: ResolveOptions,
  onSource: (s: StreamSource) => void,
): Promise<StreamSource[]> {
  const a = bridge();
  if (!a) return Promise.resolve([]);
  const unsub = a.on('vyla:sources', (s) => onSource(s as StreamSource));
  return a.invoke<StreamSource[]>('vyla:resolve', opts).finally(unsub);
}

// ── profiles (plan 1.7) ──

export interface ProfileInfo {
  id: string;
  name: string;
  color: string;
}

export interface ProfileResumeInput {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season?: number | null;
  episode?: number | null;
  positionSec: number;
  progressPct: number;
}

export const listProfiles = () => call<ProfileInfo[]>('profiles:list', []);
export const getActiveProfile = () => call<ProfileInfo | null>('profiles:active', null);
export const createProfile = (name: string, color?: string) =>
  call<ProfileInfo | null>('profiles:create', null, name, color);
export const setActiveProfile = (id: string) => call<ProfileInfo | null>('profiles:set', null, id);
export const updateProfile = (id: string, patch: { name?: string; color?: string }) =>
  call<ProfileInfo | null>('profiles:update', null, id, patch);
export const profileResumePoints = () => call<ProfileResumeInput[]>('profiles:resume', []);

export async function setResumePoint(p: ProfileResumeInput): Promise<boolean> {
  const a = bridge();
  if (!a) return false;
  try {
    await a.invoke('profiles:setResume', p);
    return true;
  } catch {
    return false;
  }
}

// ── IPTV live TV (plan 2.2/2.3) ──

export interface IptvChannelRow {
  id: number;
  name: string;
  url: string;
  group: string;
  logo: string | null;
  headers: Record<string, string> | null;
  playlist: string;
  lastSeen: number;
  dead: number;
}

export interface IptvGroup {
  group: string;
  count: number;
}

export const iptvStatus = () =>
  call<{ channels: number; lastRefresh: number | null }>('iptv:status', { channels: 0, lastRefresh: null });
export const iptvGroups = () => call<IptvGroup[]>('iptv:groups', []);
export const iptvChannels = (opts?: {
  group?: string;
  query?: string;
  favoritesOnly?: boolean;
  excludeIds?: number[];
  orderIds?: number[];
  limit?: number;
  offset?: number;
}) => call<IptvChannelRow[]>('iptv:channels', [], opts);
export const iptvFavorites = () => call<number[]>('iptv:favorites', []);
export const iptvToggleFavorite = (id: number, fav: boolean) => call<number[]>('iptv:favorite', [], id, fav);
/** get (id undefined) or set the per-profile last-watched channel */
export const iptvLastChannel = (id?: number) => call<number | null>('iptv:lastChannel', null, id);
export const iptvNeighbor = (id: number, dir: 1 | -1) => call<IptvChannelRow | null>('iptv:neighbor', null, id, dir);
export const iptvChannel = (id: number) => call<IptvChannelRow | null>('iptv:channel', null, id);
// ---- EPG (electronic program guide) ----

export interface EpgProgramme {
  id: number;
  channelId: string;
  title: string | null;
  subTitle: string | null;
  descr: string | null;
  /** unix seconds */
  start: number;
  stop: number;
}
export interface EpgNowNext {
  channelId: number;
  now: EpgProgramme | null;
  next: EpgProgramme | null;
}
export interface EpgSourceStatus {
  id: string;
  label: string;
  enabled: boolean;
  error: string | null;
  downloaded: boolean;
}
export interface EpgStatus {
  refreshing: boolean;
  lastRefresh: number | null;
  programmes: number;
  mapped: number;
  totalChannels: number;
  sources: EpgSourceStatus[];
}
export interface EpgProgress {
  phase: 'download' | 'parse' | 'match' | 'done' | 'error';
  source?: string;
  message: string;
}
export interface EpgRefreshSummary {
  sources: number;
  programmes: number;
  mapped: number;
  seconds: number;
}

export const epgStatus = () =>
  call<EpgStatus>('epg:status', {
    refreshing: false,
    lastRefresh: null,
    programmes: 0,
    mapped: 0,
    totalChannels: 0,
    sources: [],
  });
export const epgNowNext = (channelIds?: number[]) => call<EpgNowNext[]>('epg:nowNext', [], channelIds);
export const epgGuide = (channelIds: number[], from: number, to: number) =>
  call<Record<number, EpgProgramme[]>>('epg:guide', {}, channelIds, from, to);
export const epgProgramme = (id: number) => call<EpgProgramme | null>('epg:programme', null, id);
export const epgRefresh = () =>
  call<EpgRefreshSummary>('epg:refresh', { sources: 0, programmes: 0, mapped: 0, seconds: 0 });
export const epgSetSources = (ids: string[]) => call<string[]>('epg:setSources', [], ids);
export function onEpgProgress(cb: (p: EpgProgress) => void): () => void {
  const a = bridge();
  if (!a) return () => {};
  return a.on('epg:progress', (p) => cb(p as EpgProgress));
}
