// Multi-profile storage (plan task 1.7): an index DB (userData/profiles.db) plus one
// SQLite DB per profile (userData/profiles/<id>.db) holding settings (MDBList API key),
// resume points, history and favorites. No electron imports — path is injected, so the
// whole module is unit-testable (same pattern as settings.ts).

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface ProfileInfo {
  id: string;
  name: string;
  color: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface ResumeInput {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season?: number | null;
  episode?: number | null;
  positionSec: number;
  progressPct: number;
}

/** Open MDBList scrobble session (crash recovery). A player that never sent a
 *  terminal scrobble (crash / force-quit / renderer kill) leaves this row behind;
 *  startup closes it with a 'stop' so the stale live check-in stops blocking
 *  new playback tracking. */
export interface ScrobbleSessionInput {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season?: number | null;
  episode?: number | null;
  progressPct: number;
}

const PALETTE = ['#4f8cff', '#e50914', '#f5c518', '#2ecc71', '#b16cec', '#ff7f50', '#00bcd4', '#ff4081'];
const ID_RE = /^[A-Za-z0-9_-]+$/;

let indexDb: DatabaseSync | null = null;
let rootDir = '';
let activeId: string | null = null;
const profileDbs = new Map<string, DatabaseSync>();

function requireIndex(): DatabaseSync {
  if (!indexDb) throw new Error('profiles not initialized');
  return indexDb;
}

function profileRow(id: string): ProfileInfo | null {
  const row = requireIndex()
    .prepare('SELECT id, name, color, created_at, last_used_at FROM profiles WHERE id = ?')
    .get(id) as { id: string; name: string; color: string; created_at: number; last_used_at: number | null } | undefined;
  return row ? { id: row.id, name: row.name, color: row.color, createdAt: row.created_at, lastUsedAt: row.last_used_at } : null;
}

/** Rename and/or recolor a profile. Returns the updated row, or null if the id is unknown. */
export function updateProfile(id: string, patch: { name?: string; color?: string }): ProfileInfo | null {
  const name = patch.name?.trim() || null;
  const color = patch.color?.trim() || null;
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error('invalid color');
  if (!name && !color) return profileRow(id);
  requireIndex()
    .prepare('UPDATE profiles SET name = COALESCE(?, name), color = COALESCE(?, color) WHERE id = ?')
    .run(name, color, id);
  return profileRow(id);
}

/** Open (and lazily schema-init) a profile's own DB. */
function pdb(id: string): DatabaseSync {
  if (!ID_RE.test(id)) throw new Error(`invalid profile id: ${id}`);
  let d = profileDbs.get(id);
  if (!d) {
    const file = path.join(rootDir, 'profiles', `${id}.db`);
    d = new DatabaseSync(file);
    d.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS resume (
        tmdb_id INTEGER NOT NULL,
        media_type TEXT NOT NULL,
        season INTEGER NOT NULL DEFAULT -1,
        episode INTEGER NOT NULL DEFAULT -1,
        position_sec REAL NOT NULL,
        progress_pct REAL NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tmdb_id, media_type, season, episode)
      );
      CREATE TABLE IF NOT EXISTS scrobble_session (
        tmdb_id INTEGER NOT NULL,
        media_type TEXT NOT NULL,
        season INTEGER NOT NULL DEFAULT -1,
        episode INTEGER NOT NULL DEFAULT -1,
        progress_pct REAL NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tmdb_id, media_type, season, episode)
      );
      CREATE TABLE IF NOT EXISTS history (
        tmdb_id INTEGER NOT NULL,
        media_type TEXT NOT NULL,
        watched_at INTEGER NOT NULL,
        PRIMARY KEY (tmdb_id, media_type, watched_at)
      );
      CREATE TABLE IF NOT EXISTS favorites (
        tmdb_id INTEGER NOT NULL,
        media_type TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (tmdb_id, media_type)
      );
      CREATE TABLE IF NOT EXISTS iptv_fav (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id INTEGER NOT NULL UNIQUE,
        added_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS last_channel (
        channel_id INTEGER PRIMARY KEY,
        updated_at INTEGER NOT NULL
      );
    `);
    profileDbs.set(id, d);
  }
  return d;
}

export function initProfiles(userDataDir: string): void {
  if (indexDb) return;
  rootDir = userDataDir;
  fs.mkdirSync(path.join(rootDir, 'profiles'), { recursive: true });
  indexDb = new DatabaseSync(path.join(rootDir, 'profiles.db'));
  indexDb.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const count = (indexDb.prepare('SELECT COUNT(*) AS c FROM profiles').get() as { c: number }).c;
  if (count === 0) {
    indexDb
      .prepare('INSERT INTO profiles (id, name, color, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)')
      .run('default', 'Default', PALETTE[0], Date.now(), Date.now());
  }
  const meta = indexDb.prepare('SELECT value FROM meta WHERE key = ?').get('activeProfileId') as
    | { value: string }
    | undefined;
  activeId = meta?.value ?? 'default';
  if (!profileRow(activeId)) {
    activeId = (indexDb.prepare('SELECT id FROM profiles ORDER BY created_at LIMIT 1').get() as { id: string }).id;
  }
  pdb(activeId); // guarantee the active profile's DB file exists
}

export function closeProfiles(): void {
  for (const d of profileDbs.values()) d.close();
  profileDbs.clear();
  if (indexDb) {
    indexDb.close();
    indexDb = null;
  }
  rootDir = '';
  activeId = null;
}

export function listProfiles(): ProfileInfo[] {
  const rows = requireIndex()
    .prepare('SELECT id, name, color, created_at, last_used_at FROM profiles ORDER BY created_at')
    .all() as Array<{ id: string; name: string; color: string; created_at: number; last_used_at: number | null }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
}

export function getActiveProfile(): ProfileInfo | null {
  return activeId ? profileRow(activeId) : null;
}

export function createProfile(name: string, color?: string): ProfileInfo {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('profile name required');
  const id = `p_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const used = new Set(listProfiles().map((p) => p.color));
  const chosen = color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : (PALETTE.find((c) => !used.has(c)) ?? PALETTE[0]);
  requireIndex()
    .prepare('INSERT INTO profiles (id, name, color, created_at, last_used_at) VALUES (?, ?, ?, ?, NULL)')
    .run(id, trimmed, chosen, Date.now());
  pdb(id); // create the per-profile DB immediately
  return profileRow(id)!;
}

export function setActiveProfile(id: string): ProfileInfo {
  const row = profileRow(id);
  if (!row) throw new Error(`unknown profile: ${id}`);
  requireIndex()
    .prepare('UPDATE profiles SET last_used_at = ? WHERE id = ?')
    .run(Date.now(), id);
  requireIndex()
    .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('activeProfileId', id);
  activeId = id;
  pdb(id);
  return profileRow(id)!;
}

export function getProfileSetting(id: string, key: string): string | null {
  const row = pdb(id).prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setProfileSetting(id: string, key: string, value: string): void {
  pdb(id)
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

export function setResumePoint(id: string, p: ResumeInput): void {
  pdb(id)
    .prepare(
      `INSERT INTO resume (tmdb_id, media_type, season, episode, position_sec, progress_pct, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tmdb_id, media_type, season, episode)
       DO UPDATE SET position_sec = excluded.position_sec, progress_pct = excluded.progress_pct, updated_at = excluded.updated_at`,
    )
    .run(p.tmdbId, p.mediaType, p.season ?? -1, p.episode ?? -1, p.positionSec, p.progressPct, Date.now());
}

export function listResumePoints(id: string): ResumeInput[] {
  const rows = pdb(id)
    .prepare(
      'SELECT tmdb_id, media_type, season, episode, position_sec, progress_pct FROM resume ORDER BY updated_at DESC',
    )
    .all() as Array<{
    tmdb_id: number;
    media_type: string;
    season: number;
    episode: number;
    position_sec: number;
    progress_pct: number;
  }>;
  return rows.map((r) => ({
    tmdbId: r.tmdb_id,
    mediaType: r.media_type === 'movie' ? 'movie' : 'tv',
    season: r.season >= 0 ? r.season : null,
    episode: r.episode >= 0 ? r.episode : null,
    positionSec: r.position_sec,
    progressPct: r.progress_pct,
  }));
}

// ── scrobble session tracking (crash recovery; see ScrobbleSessionInput) ──

export function setScrobbleSession(id: string, p: ScrobbleSessionInput): void {
  pdb(id)
    .prepare(
      `INSERT INTO scrobble_session (tmdb_id, media_type, season, episode, progress_pct, started_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tmdb_id, media_type, season, episode)
       DO UPDATE SET progress_pct = excluded.progress_pct, updated_at = excluded.updated_at`,
    )
    .run(p.tmdbId, p.mediaType, p.season ?? -1, p.episode ?? -1, p.progressPct, Date.now(), Date.now());
}

export function updateScrobbleProgress(id: string, p: ScrobbleSessionInput): void {
  pdb(id)
    .prepare(
      'UPDATE scrobble_session SET progress_pct = ?, updated_at = ? WHERE tmdb_id = ? AND media_type = ? AND season = ? AND episode = ?',
    )
    .run(p.progressPct, Date.now(), p.tmdbId, p.mediaType, p.season ?? -1, p.episode ?? -1);
}

export function closeScrobbleSession(id: string, p: ScrobbleSessionInput): void {
  pdb(id)
    .prepare('DELETE FROM scrobble_session WHERE tmdb_id = ? AND media_type = ? AND season = ? AND episode = ?')
    .run(p.tmdbId, p.mediaType, p.season ?? -1, p.episode ?? -1);
}

export function openScrobbleSessions(id: string): ScrobbleSessionInput[] {
  const rows = pdb(id)
    .prepare('SELECT tmdb_id, media_type, season, episode, progress_pct FROM scrobble_session ORDER BY updated_at DESC')
    .all() as Array<{
    tmdb_id: number;
    media_type: string;
    season: number;
    episode: number;
    progress_pct: number;
  }>;
  return rows.map((r) => ({
    tmdbId: r.tmdb_id,
    mediaType: r.media_type === 'movie' ? 'movie' : 'tv',
    season: r.season >= 0 ? r.season : null,
    episode: r.episode >= 0 ? r.episode : null,
    progressPct: r.progress_pct,
  }));
}

// ── IPTV per-profile state (plan 2.2/2.3): favorites + last-watched channel ──

export function setIptvFavorite(id: string, channelId: number, fav: boolean): void {
  const d = pdb(id);
  if (fav) {
    d.prepare('INSERT OR IGNORE INTO iptv_fav (channel_id, added_at) VALUES (?, ?)').run(channelId, Date.now());
  } else {
    d.prepare('DELETE FROM iptv_fav WHERE channel_id = ?').run(channelId);
  }
}

export function listIptvFavorites(id: string): number[] {
  const rows = pdb(id).prepare('SELECT channel_id FROM iptv_fav ORDER BY id').all() as Array<{
    channel_id: number;
  }>;
  return rows.map((r) => r.channel_id);
}

export function setLastChannel(id: string, channelId: number): void {
  pdb(id)
    .prepare(
      `INSERT INTO last_channel (channel_id, updated_at) VALUES (?, ?)
       ON CONFLICT(channel_id) DO UPDATE SET updated_at = excluded.updated_at`,
    )
    .run(channelId, Date.now());
}

export function getLastChannel(id: string): number | null {
  const row = pdb(id)
    // rowid tiebreak: two channel switches in the same millisecond share
    // updated_at, and without it the winner is nondeterministic.
    .prepare('SELECT channel_id FROM last_channel ORDER BY updated_at DESC, rowid DESC LIMIT 1')
    .get() as { channel_id: number } | undefined;
  return row?.channel_id ?? null;
}