// EPG storage (SQLite, userData/epg/epg.db). Schema is intentionally small:
// channels + programmes + an iptv→epg match map + meta. Programme rows are
// pruned to a rolling window after every refresh so the db stays bounded
// (~2 weeks of listings), per the zero-config / low-footprint principles.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db: DatabaseSync | null = null;

export type EpgProgramme = {
  id: number;
  channelId: string;
  title: string | null;
  subTitle: string | null;
  descr: string | null;
  start: number; // unix seconds
  stop: number; // unix seconds
};

export type EpgChannel = { id: string; name: string | null };

export function initEpgDb(dbPath: string): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS epg_channels (
      id TEXT PRIMARY KEY,
      name TEXT
    );
    CREATE TABLE IF NOT EXISTS epg_programmes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id TEXT NOT NULL,
      title TEXT,
      sub_title TEXT,
      descr TEXT,
      start INTEGER NOT NULL,
      stop INTEGER NOT NULL,
      UNIQUE(channel_id, start)
    );
    CREATE INDEX IF NOT EXISTS idx_epg_prog_ch ON epg_programmes(channel_id, start);
    CREATE INDEX IF NOT EXISTS idx_epg_prog_start ON epg_programmes(start);
    CREATE TABLE IF NOT EXISTS epg_map (
      iptv_channel_id INTEGER PRIMARY KEY,
      epg_channel_id TEXT NOT NULL,
      match_type TEXT NOT NULL,
      matched_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS epg_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return db;
}

export function getEpgDb(): DatabaseSync {
  if (!db) throw new Error('epg db not initialized');
  return db;
}

export function closeEpgDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

export function epgGetMeta(key: string): string | null {
  const r = getEpgDb().prepare('SELECT value FROM epg_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return r?.value ?? null;
}

export function epgSetMeta(key: string, value: string): void {
  getEpgDb()
    .prepare('INSERT INTO epg_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

/** Drop listings outside [now-2d, now+14d] so repeated refreshes don't grow the db forever. */
export function pruneEpg(nowSec: number): number {
  const res = getEpgDb()
    .prepare('DELETE FROM epg_programmes WHERE stop < ? OR start > ?')
    .run(nowSec - 2 * 86400, nowSec + 14 * 86400);
  return Number(res.changes);
}

export function programmeCount(): number {
  const r = getEpgDb().prepare('SELECT COUNT(*) AS n FROM epg_programmes').get() as { n: number };
  return Number(r.n);
}

export function mappedChannelCount(): number {
  const r = getEpgDb().prepare('SELECT COUNT(*) AS n FROM epg_map').get() as { n: number };
  return Number(r.n);
}