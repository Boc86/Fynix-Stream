import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeProfiles,
  createProfile,
  getActiveProfile,
  getProfileSetting,
  initProfiles,
  listProfiles,
  listResumePoints,
  setActiveProfile,
  setProfileSetting,
  setResumePoint,
} from './profiles';
import {
  getLastChannel,
  listIptvFavorites,
  setIptvFavorite,
  setLastChannel,
} from './profiles';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-prof-'));
});
afterEach(() => {
  closeProfiles();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('profiles', () => {
  it('creates the default profile on first run', () => {
    initProfiles(dir);
    const list = listProfiles();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('Default');
    expect(getActiveProfile()?.id).toBe(list[0].id);
    expect(fs.existsSync(path.join(dir, 'profiles', `${list[0].id}.db`))).toBe(true);
  });

  it('is idempotent and restores the last active profile', () => {
    initProfiles(dir);
    const a = createProfile('Work', '#ff0000');
    setActiveProfile(a.id);
    closeProfiles();
    initProfiles(dir);
    expect(getActiveProfile()?.id).toBe(a.id);
    expect(listProfiles()).toHaveLength(2);
  });

  it('rejects unknown profile ids on switch', () => {
    initProfiles(dir);
    expect(() => setActiveProfile('nope')).toThrow();
    expect(getActiveProfile()?.name).toBe('Default');
  });

  it('resume points round-trip and upsert per title', () => {
    initProfiles(dir);
    const p = getActiveProfile()!;
    setResumePoint(p.id, { tmdbId: 155, mediaType: 'movie', positionSec: 123.4, progressPct: 42 });
    setResumePoint(p.id, {
      tmdbId: 1396, mediaType: 'tv', season: 1, episode: 2, positionSec: 900, progressPct: 55,
    });
    const points = listResumePoints(p.id);
    expect(points).toHaveLength(2);
    const movie = points.find((x) => x.tmdbId === 155)!;
    expect(movie.positionSec).toBeCloseTo(123.4);
    expect(movie.season).toBeNull();
    // same title+episode → upsert, not duplicate
    setResumePoint(p.id, { tmdbId: 155, mediaType: 'movie', positionSec: 200, progressPct: 60 });
    const after = listResumePoints(p.id);
    expect(after).toHaveLength(2);
    expect(after.find((x) => x.tmdbId === 155)!.positionSec).toBe(200);
  });

  it('resume points and settings are isolated per profile', () => {
    initProfiles(dir);
    const a = getActiveProfile()!;
    const b = createProfile('Kid', '#00ff00');
    setResumePoint(a.id, { tmdbId: 1, mediaType: 'movie', positionSec: 10, progressPct: 5 });
    expect(listResumePoints(b.id)).toHaveLength(0);
    setProfileSetting(a.id, 'mdblistApiKey', 'keyA');
    expect(getProfileSetting(a.id, 'mdblistApiKey')).toBe('keyA');
    expect(getProfileSetting(b.id, 'mdblistApiKey')).toBeNull();
  });

  it('iptv favorites and last channel are per-profile', () => {
    initProfiles(dir);
    const a = getActiveProfile()!;
    const b = createProfile('Kid', '#00ff00');
    setIptvFavorite(a.id, 42, true);
    setIptvFavorite(a.id, 7, true);
    expect(listIptvFavorites(a.id)).toEqual([42, 7]); // insertion order
    expect(listIptvFavorites(b.id)).toHaveLength(0);
    setIptvFavorite(a.id, 42, false);
    expect(listIptvFavorites(a.id)).toEqual([7]);
    expect(getLastChannel(a.id)).toBeNull();
    setLastChannel(a.id, 9);
    expect(getLastChannel(a.id)).toBe(9);
    expect(getLastChannel(b.id)).toBeNull();
    setLastChannel(a.id, 11);
    expect(getLastChannel(a.id)).toBe(11);
  });
});