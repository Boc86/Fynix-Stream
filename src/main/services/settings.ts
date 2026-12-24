// Key-value settings store. MAIN PROCESS ONLY — the renderer never touches SQLite
// (Fynix Hub lesson: bundling node:sqlite into the renderer yields "e is not a constructor").
// Uses node:sqlite (built into Electron's Node) instead of better-sqlite3: zero native
// rebuild friction in dev AND packaged builds, identical behavior under vitest.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

let db: DatabaseSync | null = null;

/** Internal handle for sibling services (mdblist cache table). Main-process only. */
export function getDb(): DatabaseSync {
  if (!db) throw new Error('settings db not initialized');
  return db;
}

export function initSettingsDb(dbPath: string): void {
  if (db) closeSettingsDb();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
  db.exec(
    'CREATE TABLE IF NOT EXISTS episode_watch (tmdb_id INTEGER NOT NULL, season INTEGER NOT NULL, episode INTEGER NOT NULL, watched_at INTEGER NOT NULL, PRIMARY KEY (tmdb_id, season, episode));',
  );
}

export function getSetting(key: string): string | null {
  if (!db) throw new Error('settings db not initialized');
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  if (!db) throw new Error('settings db not initialized');
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export interface WatchedEpisode {
  season: number;
  episode: number;
}

/** Episodes watched to ≥90% (or finished) — drives the Detail-page badges. */
export function listWatchedEpisodes(tmdbId: number): WatchedEpisode[] {
  if (!db) throw new Error('settings db not initialized');
  return db
    .prepare('SELECT season, episode FROM episode_watch WHERE tmdb_id = ?')
    .all(tmdbId) as unknown as WatchedEpisode[];
}

export function setWatchedEpisode(
  tmdbId: number,
  season: number,
  episode: number,
  watched: boolean,
): void {
  if (!db) throw new Error('settings db not initialized');
  if (watched) {
    db.prepare(
      `INSERT INTO episode_watch (tmdb_id, season, episode, watched_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (tmdb_id, season, episode) DO UPDATE SET watched_at = excluded.watched_at`,
    ).run(tmdbId, season, episode, Date.now());
  } else {
    db.prepare('DELETE FROM episode_watch WHERE tmdb_id = ? AND season = ? AND episode = ?').run(
      tmdbId,
      season,
      episode,
    );
  }
}

export function closeSettingsDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}