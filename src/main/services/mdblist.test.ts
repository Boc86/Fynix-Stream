import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildScrobblePayload,
  cachedStale,
  mapDetail,
  mapSearchItem,
  mapUpnextItem,
  mdblistScrobble,
  mdblistSearch,
  MdblistError,
  reconcileOpenScrobbleSessions,
  resetMdblistStateForTest,
  seedCacheForTest,
} from './mdblist';
import { closeSettingsDb, initSettingsDb, setSetting } from './settings';
import { closeProfiles, getActiveProfile, initProfiles, openScrobbleSessions, setScrobbleSession } from './profiles';

describe('mdblist mappers', () => {
  it('maps nested search items (movie/show)', () => {
    expect(mapSearchItem({ movie: { title: 'The Dark Knight', year: 2008, ids: { tmdb: 155 } } }, 'movie')).toEqual({
      tmdbId: 155, mediaType: 'movie', title: 'The Dark Knight', year: 2008, poster: null, backdrop: null, score: null,
    });
    expect(mapSearchItem({ show: { name: 'Breaking Bad', year: 2008, ids: { tmdb: 1396 } } }, 'show')?.tmdbId).toBe(1396);
  });

  it('maps flat items with top-level ids', () => {
    expect(mapSearchItem({ title: 'Inception', year: 2010, ids: { tmdb: 27205 }, score: 8.4 }, 'movie')?.tmdbId).toBe(27205);
  });

  it('returns null without a tmdb id', () => {
    expect(mapSearchItem({ title: 'x' }, 'movie')).toBeNull();
    expect(mapSearchItem(null, 'movie')).toBeNull();
  });

  it('maps upnext items (hub-proven shape)', () => {
    const item = {
      show: { title: 'Breaking Bad', year: 2008, ids: { tmdb: 1396 }, poster: { full: 'p.jpg' } },
      next_episode: { season: 5, episode: 14, title: 'Felina', air_date: '2013-09-29' },
      progress: { watched_episode_count: 61, total_episode_count: 62 },
      last_watched_at: '2026-12-20T10:00:00Z',
    };
    expect(mapUpnextItem(item)).toEqual({
      tmdbId: 1396, title: 'Breaking Bad', poster: 'p.jpg', season: 5, episode: 14,
      episodeTitle: 'Felina', lastWatchedAt: '2026-12-20T10:00:00Z',
      progress: 61 / 62, displayCode: null, still: null, runtime: null,
      airDate: '2013-09-29', year: 2008, isNewlyAired: false,
    });
    expect(mapUpnextItem({ show: {} })).toBeNull();
  });

  it('normalizes bare TMDB poster paths (real upnext shape) to absolute URLs', () => {
    const item = {
      show: { title: 'Crime in Progress', ids: { tmdb: 308762 }, poster: '/1sfAau6iipRgi671BtVbYYHEfgU.jpg' },
      next_episode: { season: 1, episode: 3, title: 'Twin Baby Abduction' },
    };
    expect(mapUpnextItem(item)?.poster).toBe('https://image.tmdb.org/t/p/w500/1sfAau6iipRgi671BtVbYYHEfgU.jpg');
  });

  it('maps detail payloads leniently', () => {
    expect(
      mapDetail({ id: 155, title: 'The Dark Knight', year: 2008, type: 'movie', score: 8.5, imdb_id: 'tt0468569' }, 'movie'),
    ).toMatchObject({ tmdbId: 155, mediaType: 'movie', title: 'The Dark Knight', score: 8.5, imdbId: 'tt0468569' });
    expect(mapDetail(null, 'movie')).toBeNull();
  });

  it('builds Trakt-style scrobble payloads with app_name', () => {
    expect(buildScrobblePayload({ mediaType: 'movie', tmdbId: 155, progressPct: 42.5 })).toEqual({
      movie: { ids: { tmdb: 155 } }, progress: 42.5, app_name: 'fynix-stream',
    });
    expect(
      buildScrobblePayload({ mediaType: 'tv', tmdbId: 1396, season: 1, episode: 2, progressPct: 10 }),
    ).toEqual({ show: { ids: { tmdb: 1396 }, season: 1, episode: 2 }, progress: 10, app_name: 'fynix-stream' });
  });
});

describe('cachedStale (cache-first + budget guard)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-mdb-'));
    initSettingsDb(path.join(dir, 'app.db'));
    resetMdblistStateForTest();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    closeSettingsDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('cold fetch caches and returns fresh data', async () => {
    const fetcher = vi.fn().mockResolvedValue({ hello: 'world' });
    const r1 = await cachedStale('k1', 60_000, fetcher);
    expect(r1).toEqual({ data: { hello: 'world' }, stale: false });
    const r2 = await cachedStale('k1', 60_000, fetcher);
    expect(r2).toEqual({ data: { hello: 'world' }, stale: false });
    expect(fetcher).toHaveBeenCalledTimes(1); // second call served from cache
  });

  it('serves stale rows instantly and refreshes in background', async () => {
    seedCacheForTest('k2', { v: 1 }, 10 * 60_000); // 10min old -> stale vs 60s ttl
    const fetcher = vi.fn().mockResolvedValue({ v: 2 });
    const r = await cachedStale('k2', 60_000, fetcher);
    expect(r).toEqual({ data: { v: 1 }, stale: true }); // stale served immediately
    await new Promise((r2) => setTimeout(r2, 20)); // background refresh lands
    const r2 = await cachedStale('k2', 60_000, fetcher);
    expect(r2).toEqual({ data: { v: 2 }, stale: false });
  });

  it('degrades to cache when fetcher fails', async () => {
    seedCacheForTest('k3', { ok: true }, 10 * 60_000);
    const r = await cachedStale('k3', 60_000, async () => {
      throw new Error('network down');
    });
    expect(r).toEqual({ data: { ok: true }, stale: true });
  });

  it('throws on cold failure (no row to degrade to)', async () => {
    await expect(
      cachedStale('k4', 60_000, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });

  it('budget guard: over budget -> stale row served, cold fetch throws', async () => {
    setSetting('mdblistReqDate', new Date().toISOString().slice(0, 10));
    setSetting('mdblistReqCount', '9999');
    seedCacheForTest('k5', { cached: true }, 10 * 60_000);
    // Over budget, but a stale row exists -> must still serve it:
    const r = await cachedStale('k5', 60_000, async () => {
      throw new Error('should not be called');
    });
    expect(r.stale).toBe(true);
    await expect(cachedStale('k6', 60_000, async () => ({}))).rejects.toThrow(/budget|limit/i);
  });
});

describe('mdblistApi network retry (Hub parity)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-mdb-retry-'));
    initSettingsDb(path.join(dir, 'app.db'));
    resetMdblistStateForTest();
    setSetting('mdblistApiKey', 'k');
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    closeSettingsDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function netErr(): Error {
    const e = new Error('fetch failed');
    (e as unknown as { code: string }).code = 'ECONNRESET';
    return e;
  }

  it('retries transient network errors and succeeds on the 3rd attempt', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      n++;
      if (n < 3) throw netErr();
      return new Response(JSON.stringify({ search: [] }), { status: 200 });
    });
    const out = await mdblistSearch('batman', 'movie');
    expect(out).toEqual([]);
    expect(n).toBe(3);
  });

  it('gives up after 3 retries and throws a network MdblistError', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      n++;
      throw netErr();
    });
    await expect(mdblistSearch('batman', 'movie')).rejects.toThrow(MdblistError);
    expect(n).toBe(4); // 1 initial + 3 retries
  });
});

describe('scrobble session recovery (crash resilience)', () => {
  let dir: string;
  let profileId: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-mdb-scrob-'));
    initSettingsDb(path.join(dir, 'app.db'));
    initProfiles(dir);
    profileId = getActiveProfile()!.id;
    setSetting('mdblistApiKey', 'k'); // legacy global key fallback
    resetMdblistStateForTest();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    closeProfiles();
    closeSettingsDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('start 409 propagates for recovery; pause/stop 409 is swallowed', async () => {
    vi.stubGlobal('fetch', async () => new Response('conflict', { status: 409 }));
    const payload = { mediaType: 'movie' as const, tmdbId: 155, progressPct: 10 };
    await expect(mdblistScrobble('start', payload)).rejects.toThrow(MdblistError);
    await expect(mdblistScrobble('pause', payload)).resolves.toBeUndefined();
    await expect(mdblistScrobble('stop', payload)).resolves.toBeUndefined();
  });

  it('reconcile closes open sessions with stop at last progress, then clears rows', async () => {
    setScrobbleSession(profileId, { tmdbId: 1396, mediaType: 'tv', season: 1, episode: 2, progressPct: 42.5 });
    let stopUrl = '';
    let stopBody: Record<string, unknown> | null = null;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      stopUrl = String(url);
      stopBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      return new Response(JSON.stringify({}), { status: 200 });
    });
    await reconcileOpenScrobbleSessions();
    expect(stopUrl).toContain('/v2/scrobble/stop');
    expect(stopBody).toEqual({
      show: { ids: { tmdb: 1396 }, season: 1, episode: 2 },
      progress: 42.5,
      app_name: 'fynix-stream',
    });
    expect(openScrobbleSessions(profileId)).toHaveLength(0);
  });

  it('reconcile keeps rows on network failure for the next-startup retry', async () => {
    setScrobbleSession(profileId, { tmdbId: 155, mediaType: 'movie', progressPct: 30 });
    const e = new Error('fetch failed');
    (e as unknown as { code: string }).code = 'ECONNRESET';
    vi.stubGlobal('fetch', async () => {
      throw e;
    });
    await reconcileOpenScrobbleSessions();
    expect(openScrobbleSessions(profileId)).toHaveLength(1);
  }, 20_000); // network retries back off ~3.5 s

  it('reconcile is a no-op without open sessions', async () => {
    let called = false;
    vi.stubGlobal('fetch', async () => {
      called = true;
      return new Response('{}', { status: 200 });
    });
    await reconcileOpenScrobbleSessions();
    expect(called).toBe(false);
  });
});