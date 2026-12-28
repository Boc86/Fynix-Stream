// Typed IPC registration (main process). Channel names are the contract with preload.

import { app, ipcMain, type BrowserWindow } from 'electron';
import { getSetting, listWatchedEpisodes, setSetting, setWatchedEpisode } from './services/settings';
import { getVylaStatus, resolveSources, vylaSubtitles } from './services/vyla';
import {
  hasMdblistKey,
  mdblistBudget,
  mdblistDetail,
  MdblistError,
  mdblistHomeRows,
  mdblistResume,
  mdblistScrobble,
  mdblistSearch,
  mdblistUpNext,
  mdblistWatchedEpisodes,
  mdblistWatchlist,
  setMdblistKey,
  toScrobblePayload,
} from './services/mdblist';
import {
  disconnect as oauthDisconnect,
  getTokens,
  oauthStatus,
  setClientId as oauthSetClientId,
  setOauthNotifier,
  startDeviceLogin,
} from './services/mdblist-oauth';
import {
  hasTmdbKey,
  tmdbCategories,
  tmdbCredits,
  tmdbDetail,
  tmdbDiscover,
  tmdbGenres,
  tmdbHomeRows,
  tmdbSearch,
  tmdbSeason,
  tmdbSeasons,
  tmdbSpotlight,
  tmdbTop10,
  tmdbTrailers,
  validateTmdbKey,
} from './services/tmdb';
import type { ResolveOptions, ScrobblePayload } from '../shared/types';
import {
  closeScrobbleSession,
  createProfile,
  getActiveProfile,
  getLastChannel,
  listIptvFavorites,
  listProfiles,
  listResumePoints,
  openScrobbleSessions,
  setActiveProfile,
  setIptvFavorite,
  setLastChannel,
  setResumePoint,
  setScrobbleSession,
  updateProfile,
  updateScrobbleProgress,
  type ResumeInput,
  type ScrobbleSessionInput,
} from './services/profiles';
import {
  channelCount,
  getChannel,
  listChannels,
  listGroups,
  markChannelsDead,
  nextInGroup,
  reviveChannels,
} from './services/iptv/catalog';
import { lastRefreshTime, refreshPlaylists } from './services/iptv/playlists';
import { probeStreams, streamUrl } from './services/iptv/proxy';
import { closeYouTube, openYouTube, youtubeState } from './youtube';
import { tizenTubeStatus } from './services/tizentube';
import {
  epgGuide,
  epgNowNext,
  epgProgramme,
  epgStatus,
  getEnabledSources,
  refreshEpg,
  setEnabledSources,
} from './services/epg';
import { fanartHas, fanartLogo, setFanartKey } from './services/fanart';
import { getSkipTimes } from './services/introdb';

// Secrets (vylaApiKey, vylaTokenSecret) are NEVER readable/writable from the renderer.
const SETTINGS_ALLOWLIST = new Set([
  'tmdbApiKey',
  'fanartApiKey',
  'introDbApiKey',
  'onboardingDone',
  'lastProfileId',
  'livetvHidden',
  'livetvOrder',
  'autoplayNext',
  'defaultLanguage',
  'shortcut.select',
  'shortcut.back',
  'shortcut.home',
  'shortcut.search',
]);

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('app:version', () => app.getVersion());

  ipcMain.handle('settings:get', (_e, key: string) => getSetting(key));
  ipcMain.handle('watched:list', (_e, tmdbId: number) => listWatchedEpisodes(Number(tmdbId) || 0));
  ipcMain.handle('iptv:streamUrl', (_e, id: number, url: string) =>
    streamUrl(Number(id) || 0, String(url ?? '')),
  );
  ipcMain.handle('iptv:probe', async (_e, items: unknown) => {
    const list = Array.isArray(items) ? (items as Array<{ id: number; url: string }>).slice(0, 60) : [];
    const res = await probeStreams(list);
    // Persist the offline classification: an offline channel drops out of the
    // listings unless favorited (listChannels' favorites override keeps it).
    try {
      if (res.dead.length) markChannelsDead(res.dead);
      if (res.alive.length) reviveChannels(res.alive);
    } catch {
      /* catalog not ready — the probe result still powers the offline badges */
    }
    return res;
  });
  ipcMain.handle('mdblist:watchedEpisodes', async () => {
    try {
      return await mdblistWatchedEpisodes();
    } catch {
      return []; // not connected / budget / offline — renderer falls back to local-only badges
    }
  });
  ipcMain.handle('mdblist:watchlist', async () => {
    try {
      return await mdblistWatchlist();
    } catch {
      return []; // not connected / no watchlist — Home just hides the row
    }
  });
  // YouTube runs in its own fullscreen window (TizenTube-injected
  // youtube.com/tv); state/focus-back events go to the Stream window.
  // Optional url: deep-link straight into a trailer/watch page.
  ipcMain.handle('youtube:open', (_e, url?: string) => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    openYouTube(win, (channel, payload) => {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }, typeof url === 'string' ? url : undefined);
  });
  ipcMain.handle('youtube:close', () => closeYouTube());
  // Frameless window controls (profile submenu: minimise / exit)
  ipcMain.handle('window:minimize', () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.minimize();
  });
  ipcMain.handle('window:close', () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.handle('youtube:status', () => ({ ...youtubeState(), tizentube: tizenTubeStatus() }));
  ipcMain.handle(
    'watched:set',
    (_e, tmdbId: number, season: number, episode: number, watched: boolean) => {
      setWatchedEpisode(Number(tmdbId) || 0, Number(season) || 0, Number(episode) || 0, !!watched);
    },
  );
  ipcMain.handle('settings:set', (_e, key: string, value: string) => {
    if (!SETTINGS_ALLOWLIST.has(key)) throw new Error(`settings:set not allowed for "${key}"`);
    setSetting(key, value);
    return true;
  });

  // TheIntroDB skip timestamps (intros / recaps / credits / previews) for the player
  ipcMain.handle(
    'introdb:times',
    async (
      _e,
      q: { mediaType?: string; tmdbId?: number; season?: number; episode?: number; durationMs?: number },
    ) => {
      try {
        return await getSkipTimes({
          mediaType: q?.mediaType === 'tv' ? 'tv' : 'movie',
          tmdbId: Number(q?.tmdbId) || 0,
          season: q?.season,
          episode: q?.episode,
          durationMs: q?.durationMs,
        });
      } catch {
        return { intro: [], recap: [], credits: [], preview: [] };
      }
    },
  );

  // fanart.tv title logos (Home spotlight + Detail hero)
  ipcMain.handle('fanart:status', () => ({ hasKey: fanartHas() }));
  ipcMain.handle('fanart:setKey', (_e, key: string) => setFanartKey(String(key ?? '')));
  ipcMain.handle('fanart:logo', async (_e, mediaType: string, tmdbId: number) => {
    try {
      return await fanartLogo(mediaType === 'tv' ? 'tv' : 'movie', Number(tmdbId) || 0);
    } catch {
      return null;
    }
  });

  ipcMain.handle('vyla:status', () => getVylaStatus());
  ipcMain.handle('vyla:resolve', async (event, opts: ResolveOptions) => {
    const win = getWindow();
    return resolveSources(opts, (s) => {
      if (win && !win.isDestroyed()) win.webContents.send('vyla:sources', s);
    });
  });

  // MDBList — discovery/tracking (plan D4). Key onboarding: mdblist:setKey once per profile.
  ipcMain.handle('mdblist:hasKey', () => hasMdblistKey() || !!getTokens());
  ipcMain.handle('mdblist:setKey', (_e, key: string) => {
    setMdblistKey(key);
    return hasMdblistKey() || !!getTokens();
  });

  // MDBList OAuth — device-code login (official flow for desktop/TV apps).
  setOauthNotifier((ev) => {
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send('mdblist:oauthEvent', ev);
  });
  ipcMain.handle('mdblist:oauthStatus', () => oauthStatus());
  ipcMain.handle('mdblist:setClientId', (_e, id: string) => {
    oauthSetClientId(String(id ?? ''));
    return oauthStatus();
  });
  ipcMain.handle('mdblist:oauthStart', () => startDeviceLogin());
  ipcMain.handle('mdblist:oauthDisconnect', async () => {
    await oauthDisconnect();
    return true;
  });

  // TMDB fallback catalog (works without MDBList)
  ipcMain.handle('tmdb:status', () => ({ hasKey: hasTmdbKey() }));
  ipcMain.handle('tmdb:seasons', (_e, tvId: number) => tmdbSeasons(Number(tvId) || 0));
  ipcMain.handle('tmdb:season', (_e, tvId: number, season: number) =>
    tmdbSeason(Number(tvId) || 0, Number(season) || 1),
  );
  ipcMain.handle('tmdb:search', (_e, q: string, mediaType: 'movie' | 'tv') =>
    tmdbSearch(String(q || ''), mediaType === 'tv' ? 'tv' : 'movie'),
  );
  ipcMain.handle('tmdb:detail', (_e, mediaType: 'movie' | 'tv', tmdbId: number) =>
    tmdbDetail(mediaType === 'tv' ? 'tv' : 'movie', Number(tmdbId)),
  );
  ipcMain.handle('tmdb:home', () => tmdbHomeRows());
  ipcMain.handle('tmdb:validate', (_e, k: string) => validateTmdbKey(String(k || '')));
  ipcMain.handle('tmdb:discover', async (_e, opts: { mediaType?: string; genreId?: number | null; decade?: number | null; ratingMin?: number | null; sort?: string; page?: number }) => {
    try {
      return await tmdbDiscover({
        mediaType: opts?.mediaType === 'tv' ? 'tv' : 'movie',
        genreId: opts?.genreId ? Number(opts.genreId) : null,
        decade: opts?.decade ? Number(opts.decade) : null,
        ratingMin: opts?.ratingMin ? Number(opts.ratingMin) : null,
        sort: opts?.sort === 'rating' || opts?.sort === 'newest' ? opts.sort : 'popularity',
        page: opts?.page ? Number(opts.page) : 1,
      });
    } catch {
      return [];
    }
  });
  ipcMain.handle('tmdb:genres', async (_e, mediaType: string) => {
    try {
      return await tmdbGenres(mediaType === 'tv' ? 'tv' : 'movie');
    } catch {
      return [];
    }
  });
  ipcMain.handle('tmdb:top10', async () => {
    try {
      return await tmdbTop10();
    } catch {
      return [];
    }
  });
  ipcMain.handle('tmdb:spotlight', async () => {
    try {
      return await tmdbSpotlight();
    } catch {
      return [];
    }
  });
  ipcMain.handle('tmdb:categories', async () => {
    try {
      return await tmdbCategories();
    } catch {
      return [];
    }
  });
  ipcMain.handle('tmdb:credits', async (_e, mediaType: string, tmdbId: number) => {
    try {
      return await tmdbCredits(mediaType === 'tv' ? 'tv' : 'movie', Number(tmdbId) || 0);
    } catch {
      return [];
    }
  });
  ipcMain.handle('tmdb:trailers', async (_e, mediaType: string, tmdbId: number) => {
    try {
      return await tmdbTrailers(mediaType === 'tv' ? 'tv' : 'movie', Number(tmdbId) || 0);
    } catch {
      return [];
    }
  });
  // Vyla subtitle tracks for the player OSD (Subtitles section)
  ipcMain.handle('vyla:subtitles', async (_e, opts: ResolveOptions) => {
    try {
      return await vylaSubtitles(opts);
    } catch {
      return [];
    }
  });
  ipcMain.handle('mdblist:budget', () => mdblistBudget());
  ipcMain.handle('mdblist:search', (_e, q: string, mediaType: 'movie' | 'show') =>
    mdblistSearch(q, mediaType),
  );
  ipcMain.handle('mdblist:home', () => mdblistHomeRows());
  ipcMain.handle('mdblist:detail', (_e, mediaType: 'movie' | 'show', tmdbId: number) =>
    mdblistDetail(mediaType, tmdbId),
  );
  ipcMain.handle('mdblist:upnext', () => mdblistUpNext());
  ipcMain.handle('mdblist:resume', () => mdblistResume());
  ipcMain.handle(
    'mdblist:scrobble',
    async (_e, action: 'start' | 'pause' | 'stop', payload: ScrobblePayload, terminal?: boolean) => {
      const prof = getActiveProfile();
      if (action === 'start') {
        try {
          await mdblistScrobble('start', payload);
        } catch (e) {
          if (e instanceof MdblistError && e.status === 409 && prof) {
            // A live session is blocking (usually a stale one from a crash):
            // close the other open sessions, then retry the start once.
            let stale: ScrobbleSessionInput[] = [];
            try {
              stale = openScrobbleSessions(prof.id);
            } catch {
              /* db issue — nothing to recover */
            }
            for (const s of stale) {
              if (s.tmdbId === payload.tmdbId && s.mediaType === payload.mediaType) continue;
              try {
                await mdblistScrobble('stop', toScrobblePayload(s));
              } catch {
                /* best effort */
              }
              try {
                closeScrobbleSession(prof.id, s);
              } catch {
                /* db issue */
              }
            }
            try {
              await mdblistScrobble('start', payload);
            } catch {
              return; // still blocked — best effort; playback continues untracked
            }
          } else {
            return; // hard failure (no key/network): nothing scrobbled — don't track
          }
        }
        if (prof) {
          try {
            setScrobbleSession(prof.id, payload);
          } catch {
            /* db issue */
          }
        }
        return;
      }
      try {
        await mdblistScrobble(action, payload);
      } catch {
        return; // transient failure — keep the row for the startup retry
      }
      if (!prof) return;
      try {
        if (action === 'stop' || terminal) closeScrobbleSession(prof.id, payload);
        else updateScrobbleProgress(prof.id, payload);
      } catch {
        /* db issue */
      }
    },
  );

  // Profiles (plan 1.7): the active profile owns the MDBList key + resume points.
  ipcMain.handle('profiles:list', () => listProfiles());
  ipcMain.handle('profiles:active', () => getActiveProfile());
  ipcMain.handle('profiles:create', (_e, name: string, color?: string) => createProfile(name, color));
  ipcMain.handle('profiles:set', (_e, id: string) => setActiveProfile(id));
  ipcMain.handle('profiles:update', (_e, id: string, patch: { name?: string; color?: string }) =>
    updateProfile(id, patch),
  );
  ipcMain.handle('profiles:setResume', (_e, p: ResumeInput) => {
    const prof = getActiveProfile();
    if (prof) setResumePoint(prof.id, p);
  });
  ipcMain.handle('profiles:resume', () => {
    const prof = getActiveProfile();
    return prof ? listResumePoints(prof.id) : [];
  });

  // IPTV (plan 2.2/2.3): Zilla catalog + per-profile favorites/last channel.
  ipcMain.handle('iptv:refresh', () =>
    refreshPlaylists((p) => getWindow()?.webContents.send('iptv:progress', p)),
  );
  ipcMain.handle('iptv:status', () => ({ channels: channelCount(), lastRefresh: lastRefreshTime() }));
  ipcMain.handle('iptv:groups', () => listGroups());
  ipcMain.handle(
    'iptv:channels',
    (_e, opts?: {
      group?: string;
      query?: string;
      favoritesOnly?: boolean;
      excludeIds?: number[];
      orderIds?: number[];
      limit?: number;
      offset?: number;
    }) => {
      const prof = getActiveProfile();
      const favIds = prof ? listIptvFavorites(prof.id) : [];
      if (opts?.favoritesOnly) return listChannels({ ...opts, favorites: favIds });
      // Normal view: pass the profile's favorites so offline channels stay
      // visible for them — everything else offline is hidden.
      return listChannels({ ...opts, favIds });
    },
  );
  ipcMain.handle('iptv:channel', (_e, id: number) => getChannel(id));
  ipcMain.handle('iptv:neighbor', (_e, id: number, dir: 1 | -1) => nextInGroup(id, dir));
  ipcMain.handle('iptv:favorites', () => {
    const prof = getActiveProfile();
    return prof ? listIptvFavorites(prof.id) : [];
  });
  ipcMain.handle('iptv:favorite', (_e, channelId: number, fav: boolean) => {
    const prof = getActiveProfile();
    if (!prof) return [];
    setIptvFavorite(prof.id, channelId, fav);
    return listIptvFavorites(prof.id);
  });
  ipcMain.handle('iptv:lastChannel', (_e, channelId?: number) => {
    const prof = getActiveProfile();
    if (!prof) return null;
    if (channelId !== undefined) setLastChannel(prof.id, channelId);
    return getLastChannel(prof.id);
  });

  // EPG (guide data): status/queries for LiveTV + source management for Settings.
  ipcMain.handle('epg:status', () => epgStatus());
  ipcMain.handle('epg:nowNext', (_e, channelIds?: number[]) => epgNowNext(channelIds));
  ipcMain.handle('epg:guide', (_e, channelIds: number[], from: number, to: number) =>
    epgGuide(Array.isArray(channelIds) ? channelIds.map(Number) : [], Number(from) || 0, Number(to) || 0),
  );
  ipcMain.handle('epg:programme', (_e, id: number) => epgProgramme(Number(id)));
  ipcMain.handle('epg:refresh', () => refreshEpg());
  ipcMain.handle('epg:setSources', (_e, ids: string[]) => {
    setEnabledSources(Array.isArray(ids) ? ids.map(String) : []);
    return getEnabledSources().map((s) => s.id);
  });
}