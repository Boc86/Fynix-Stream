import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasBackend, homeRows, resolveSources, scrobble, searchTitles, setMdbKey } from './api';
import type { FynixApi, StreamSource } from '@shared/types';

describe('api bridge wrapper', () => {
  afterEach(() => {
    (window as { fynix?: FynixApi }).fynix = undefined;
    vi.restoreAllMocks();
  });

  it('degrades gracefully without a bridge', async () => {
    expect(hasBackend()).toBe(false);
    await expect(searchTitles('x', 'movie')).resolves.toEqual([]);
    await expect(homeRows()).resolves.toEqual([]);
    await expect(
      scrobble('start', { mediaType: 'movie', tmdbId: 1, progressPct: 0 }),
    ).resolves.toBe(false);
  });

  it('forwards calls to window.fynix', async () => {
    const invoke = vi.fn(async (ch: string) =>
      ch === 'mdblist:search' ? [{ tmdbId: 1 }] : ch === 'mdblist:setKey' ? true : undefined,
    );
    (window as { fynix?: FynixApi }).fynix = { invoke, on: () => () => {} } as unknown as FynixApi;
    expect(hasBackend()).toBe(true);
    await expect(searchTitles('q', 'show')).resolves.toEqual([{ tmdbId: 1 }]);
    expect(invoke).toHaveBeenCalledWith('mdblist:search', 'q', 'show');
    await expect(setMdbKey('k')).resolves.toBe(true);
  });

  it('returns fallback and logs when invoke rejects', async () => {
    (window as { fynix?: FynixApi }).fynix = {
      invoke: async () => {
        throw new Error('ipc down');
      },
      on: () => () => {},
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(homeRows()).resolves.toEqual([]);
    expect(spy).toHaveBeenCalled();
  });

  it('scrobble resolves true on success, false on failure', async () => {
    (window as { fynix?: FynixApi }).fynix = { invoke: async () => undefined, on: () => () => {} } as unknown as FynixApi;
    await expect(scrobble('pause', { mediaType: 'movie', tmdbId: 2, progressPct: 30 })).resolves.toBe(true);
    (window as { fynix?: FynixApi }).fynix = {
      invoke: async () => {
        throw new Error('nope');
      },
      on: () => () => {},
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(scrobble('stop', { mediaType: 'movie', tmdbId: 2, progressPct: 90 })).resolves.toBe(false);
  });

  it('resolveSources subscribes, forwards progress, unsubscribes on settle', async () => {
    const src: StreamSource = { key: 'a', label: '1080p', url: 'https://x/a.m3u8' };
    let handler: ((...a: unknown[]) => void) | null = null;
    const unsub = vi.fn();
    (window as { fynix?: FynixApi }).fynix = {
      invoke: async () => {
        handler?.(src);
        return [src];
      },
      on: (_ch: string, cb: (...a: unknown[]) => void) => {
        handler = cb;
        return unsub;
      },
    } as unknown as FynixApi;
    const seen: StreamSource[] = [];
    const res = await resolveSources({ mediaType: 'movie', tmdbId: 155 }, (s) => seen.push(s));
    expect(res).toEqual([src]);
    expect(seen).toEqual([src]);
    expect(unsub).toHaveBeenCalled();
  });
});