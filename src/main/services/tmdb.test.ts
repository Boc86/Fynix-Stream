import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeSettingsDb, getSetting, initSettingsDb, setSetting } from './settings';
import { hasTmdbKey, tmdbDetail, tmdbHomeRows, tmdbSearch, validateTmdbKey } from './tmdb';

describe('tmdb fallback service', () => {
  let dir: string;
  let calls: { url: string; headers: Record<string, string> }[];
  let queue: Record<string, unknown>[];
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-tmdb-'));
    initSettingsDb(path.join(dir, 'app.db'));
    calls = [];
    queue = [];
    globalThis.fetch = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      calls.push({ url: String(url), headers: init?.headers ?? {} });
      const body = queue.shift() ?? {};
      return { ok: true, status: 200, json: async () => body };
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    closeSettingsDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('hasTmdbKey reflects the stored key', () => {
    expect(hasTmdbKey()).toBe(false);
    setSetting('tmdbApiKey', 'abc');
    expect(hasTmdbKey()).toBe(true);
  });

  it('JWT key goes as Authorization header, not query param', async () => {
    setSetting('tmdbApiKey', 'eyJhbGciOiJIUzI1NiJ9.test.sig');
    queue.push({ results: [{ id: 155, title: 'The Dark Knight', release_date: '2008-07-18', poster_path: '/qJ2tW6WMUDux911r6m7haRef0WH.jpg', vote_average: 8.5 }] });
    const r = await tmdbSearch('dark knight', 'movie');
    expect(calls[0].headers.Authorization).toBe(Buffer.from('QmVhcmVyIA==', 'base64').toString() + getSetting('tmdbApiKey'));
    expect(calls[0].url).not.toContain('api_key');
    expect(r[0]).toMatchObject({ tmdbId: 155, mediaType: 'movie', title: 'The Dark Knight', year: 2008, score: 8.5 });
    expect(r[0].poster).toContain('image.tmdb.org');
  });

  it('v3 key goes as api_key query param', async () => {
    setSetting('tmdbApiKey', '32charhexkey');
    queue.push({ results: [{ id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17', poster_path: null }] });
    const r = await tmdbSearch('got', 'tv');
    expect(calls[0].url).toContain('api_key=' + encodeURIComponent('32charhexkey'));
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(r[0]).toMatchObject({ tmdbId: 1399, mediaType: 'tv', title: 'Game of Thrones', year: 2011, poster: null });
  });

  it('search returns empty without a key (no network)', async () => {
    expect(await tmdbSearch('dark', 'movie')).toEqual([]);
    expect(calls.length).toBe(0);
  });

  it('detail maps fields and fetches imdb id', async () => {
    setSetting('tmdbApiKey', 'k');
    queue.push({
      id: 155, title: 'The Dark Knight', release_date: '2008-07-18', overview: 'Batman...',
      poster_path: '/p.jpg', backdrop_path: '/b.jpg', vote_average: 8.5, runtime: 152,
      genres: [{ id: 18, name: 'Drama' }],
    });
    queue.push({ imdb_id: 'tt0468569' });
    const d = await tmdbDetail('movie', 155);
    expect(d).toMatchObject({ tmdbId: 155, title: 'The Dark Knight', overview: 'Batman...', imdbId: 'tt0468569', runtime: 152, genres: ['Drama'] });
    expect(d?.backdrop).toContain('w1280');
  });

  it('detail returns null when TMDB errors (no network success)', async () => {
    setSetting('tmdbApiKey', 'k');
    globalThis.fetch = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
    expect(await tmdbDetail('movie', 999999)).toBeNull();
  });

  it('home rows cover 4 lists and cache across calls', async () => {
    setSetting('tmdbApiKey', 'k');
    const movie = { id: 1, title: 'M', release_date: '2026-01-01', poster_path: '/m.jpg', vote_average: 7 };
    const tv = { id: 2, name: 'T', first_air_date: '2026-01-01', poster_path: '/t.jpg', vote_average: 7 };
    queue.push({ results: [movie] }, { results: [tv] }, { results: [movie] }, { results: [tv] });
    const rows = await tmdbHomeRows();
    expect(rows.map((r) => r.id)).toEqual(['tmdb-trending-movies', 'tmdb-trending-tv', 'tmdb-top-movies', 'tmdb-popular-tv']);
    expect(calls.length).toBe(4);
    await tmdbHomeRows(); // cache hit
    expect(calls.length).toBe(4);
  });

  it('retries on 429 and surfaces TMDB success:false as an error', async () => {
    setSetting('tmdbApiKey', 'k');
    let n = 0;
    globalThis.fetch = (async () => {
      n++;
      if (n === 1) {
        return { ok: true, status: 429, headers: { get: () => null }, json: async () => ({}) } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ success: false, status_code: 7, status_message: 'Invalid API key: You must be granted a valid key.' }),
      } as unknown as Response;
    }) as typeof fetch;
    await expect(tmdbSearch('dark', 'movie')).rejects.toThrow('TMDB 7: Invalid API key');
    expect(n).toBe(2); // one retry after the 429
  }, 10000);

  it('deduplicates concurrent identical requests into one fetch', async () => {
    setSetting('tmdbApiKey', 'k');
    let n = 0;
    const body = { results: [{ id: 1, title: 'X', release_date: '2026-01-01' }] };
    globalThis.fetch = (async () => {
      n++;
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body } as unknown as Response;
    }) as typeof fetch;
    const [a, b] = await Promise.all([tmdbSearch('xx', 'movie'), tmdbSearch('xx', 'movie')]);
    expect(n).toBe(1);
    expect(a).toEqual(b);
  });

  it('validateTmdbKey accepts a working key and rejects TMDB errors', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ title: 'The Dark Knight', success: true }),
    })) as unknown as typeof fetch;
    const good = await validateTmdbKey('06ad5367f0b07d8f02ffacd097bebbf8');
    expect(good.valid).toBe(true);
    expect(good.message).toContain('The Dark Knight');

    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: false, status_code: 7, status_message: 'Invalid API key: You must be granted a valid key.' }),
    })) as unknown as typeof fetch;
    const bad = await validateTmdbKey('badkey');
    expect(bad.valid).toBe(false);
    expect(bad.message).toContain('Invalid API key');

    const empty = await validateTmdbKey('  ');
    expect(empty.valid).toBe(false);
  });
});
