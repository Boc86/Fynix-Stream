// IPTV channel catalog (plan task 2.2). Channels are global (shared app.db);
// favorites + last-watched channel are per-profile (see profiles.ts).

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { IptvChannel } from './m3u';

export type ChannelRow = {
  id: number;
  name: string;
  url: string;
  group: string;
  logo: string | null;
  /** tvg-id attribute — primary key for EPG channel matching. */
  tvgId: string | null;
  /** tvg-name attribute — fallback for EPG name-fuzzy matching. */
  tvgName: string | null;
  headers: Record<string, string> | null;
  playlist: string;
  lastSeen: number;
  dead: number;
};

export type ChannelQuery = {
  group?: string;
  query?: string;
  favorites?: number[];
  /** Always include these ids even when dead/offline — the active profile's
   *  favorites. Offline channels stay visible only if favorited. */
  favIds?: number[];
  /** Per-profile hidden channels — excluded via a temp table (handles big lists). */
  excludeIds?: number[];
  /** Restrict to these ids (renderer re-sorts into favorite order). */
  ids?: number[];
  /** Custom order — these ids sort first, in array order (temp-table join). */
  orderIds?: number[];
  limit?: number;
  offset?: number;
};

let db: DatabaseSync | null = null;
let catalogDbPath: string | null = null;

function ensure(): DatabaseSync {
  if (!db) throw new Error('iptv catalog not initialized');
  return db;
}

type Row = {
  id: number;
  name: string;
  url: string;
  grp: string;
  logo: string | null;
  tvg_id: string | null;
  tvg_name: string | null;
  headers: string | null;
  playlist: string;
  last_seen: number;
  dead: number;
};

function mapRow(r: Row): ChannelRow {
  let headers: Record<string, string> | null = null;
  if (r.headers) {
    try {
      headers = JSON.parse(r.headers) as Record<string, string>;
    } catch {
      headers = null;
    }
  }
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    group: r.grp,
    logo: r.logo,
    tvgId: r.tvg_id ?? null,
    tvgName: r.tvg_name ?? null,
    headers,
    playlist: r.playlist,
    lastSeen: r.last_seen,
    dead: r.dead,
  };
}

export function initIptvCatalog(dbPath: string): void {
  if (db) return;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  catalogDbPath = dbPath;
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL UNIQUE,
      grp TEXT NOT NULL DEFAULT 'Ungrouped',
      logo TEXT,
      tvg_id TEXT,
      tvg_name TEXT,
      headers TEXT,
      playlist TEXT NOT NULL,
      last_seen INTEGER NOT NULL,
      dead INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_channels_grp ON channels(grp, dead);
    CREATE TABLE IF NOT EXISTS iptv_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Migration: add tvg columns to catalogs created before EPG support.
  const cols = db.prepare('PRAGMA table_info(channels)').all() as Array<{ name: string }>;
  const have = new Set(cols.map((c) => c.name));
  if (!have.has('tvg_id')) db.exec('ALTER TABLE channels ADD COLUMN tvg_id TEXT');
  if (!have.has('tvg_name')) db.exec('ALTER TABLE channels ADD COLUMN tvg_name TEXT');
  // Index must come AFTER the migration: on pre-EPG databases the table exists
  // without tvg_id, so creating the index inside the block above would throw.
  db.exec('CREATE INDEX IF NOT EXISTS idx_channels_tvgid ON channels(tvg_id)');
}

export function closeIptvCatalog(): void {
  if (db) {
    db.close();
    db = null;
  }
  catalogDbPath = null;
}

/** Absolute path of the open catalog DB — needed for off-thread maintenance
 *  (VACUUM). Null while the catalog isn't initialized. */
export function getIptvDbPath(): string | null {
  return catalogDbPath;
}

/** Upsert parsed channels of one playlist in a transaction. */
export function upsertChannels(playlist: string, channels: IptvChannel[], seenAt: number): number {
  const d = ensure();
  d.exec('BEGIN');
  try {
    const stmt = d.prepare(`
      INSERT INTO channels (name, url, grp, logo, tvg_id, tvg_name, headers, playlist, last_seen, dead)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT(url) DO UPDATE SET
        name = excluded.name,
        grp = excluded.grp,
        logo = excluded.logo,
        tvg_id = excluded.tvg_id,
        tvg_name = excluded.tvg_name,
        headers = excluded.headers,
        playlist = excluded.playlist,
        last_seen = excluded.last_seen,
        dead = 0
    `);
    for (const c of channels) {
      stmt.run(
        c.name,
        c.url,
        c.group,
        c.logo ?? null,
        c.tvgId ?? null,
        c.tvgName ?? null,
        c.headers ? JSON.stringify(c.headers) : null,
        playlist,
        seenAt,
      );
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  return channels.length;
}

/** Hard-delete channels of refreshed playlists that did not reappear, except
 *  favorited ones (favorites are channel-id FKs — they must survive the sweep).
 *  This is the "clear old entries before loading the new ones" purge; only
 *  successfully re-parsed playlists are passed here, so failed/304 playlists
 *  never cause their channels to be wiped. */
export function purgeStale(playlists: string[], seenAt: number, protectedIds: Set<number>): number {
  if (playlists.length === 0) return 0;
  const d = ensure();
  loadProtected(d, protectedIds);
  const placeholders = playlists.map(() => '?').join(', ');
  const res = d
    .prepare(
      `DELETE FROM channels WHERE last_seen < ? AND playlist IN (${placeholders}) AND id NOT IN (SELECT id FROM _protected)`,
    )
    .run(seenAt, ...playlists);
  return Number(res.changes);
}

/** Hard-delete dead channels except favorited ones — clears stale-row bloat.
 *  `limit` > 0 caps rows per call so a huge one-time purge can be chunked (and
 *  the event loop yielded between chunks) instead of blocking the main thread. */
export function purgeDead(protectedIds: Set<number>, limit = 0): number {
  const d = ensure();
  loadProtected(d, protectedIds);
  const cap = limit > 0 ? ` LIMIT ${Number(limit)}` : '';
  const res = d
    .prepare(
      `DELETE FROM channels WHERE id IN (SELECT id FROM channels WHERE dead = 1 AND id NOT IN (SELECT id FROM _protected)${cap})`,
    )
    .run();
  return Number(res.changes);
}

function loadProtected(d: DatabaseSync, protectedIds: Set<number>): void {
  d.exec('CREATE TEMP TABLE IF NOT EXISTS _protected (id INTEGER PRIMARY KEY)');
  d.exec('DELETE FROM _protected');
  if (protectedIds.size > 0) {
    const st = d.prepare('INSERT INTO _protected (id) VALUES (?)');
    for (const id of protectedIds) st.run(id);
  }
}

/** Persist probe results: an offline channel drops out of the listings unless
 *  favorited (listChannels' favorites override keeps favorited ones visible). */
export function markChannelsDead(ids: number[]): number {
  return setDeadFlags(ids, 1);
}
export function reviveChannels(ids: number[]): number {
  return setDeadFlags(ids, 0);
}
function setDeadFlags(ids: number[], dead: number): number {
  if (ids.length === 0) return 0;
  const d = ensure();
  const stmt = d.prepare('UPDATE channels SET dead = ? WHERE id = ?');
  let n = 0;
  d.exec('BEGIN');
  try {
    for (const id of ids) n += Number(stmt.run(dead, id).changes);
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  return n;
}

export function listGroups(): Array<{ group: string; count: number }> {
  const rows = ensure()
    .prepare('SELECT grp, COUNT(*) AS count FROM channels WHERE dead = 0 GROUP BY grp ORDER BY grp')
    .all() as Array<{ grp: string; count: number }>;
  return rows.map((r) => ({ group: r.grp, count: r.count }));
}

export function listChannels(opts: ChannelQuery = {}): ChannelRow[] {
  const d = ensure();
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (opts.favorites) {
    // Favorites-only view: show exactly these channels — even dead/offline ones.
    if (opts.favorites.length === 0) return [];
    where.push(`id IN (${opts.favorites.map(() => '?').join(', ')})`);
    args.push(...opts.favorites);
  } else if (opts.favIds && opts.favIds.length > 0) {
    // Normal view: a dead/offline channel is hidden unless the user favorited it.
    where.push(`(dead = 0 OR id IN (${opts.favIds.map(() => '?').join(', ')}))`);
    args.push(...opts.favIds);
  } else {
    where.push('dead = 0');
  }
  if (opts.group) {
    where.push('grp = ?');
    args.push(opts.group);
  }
  if (opts.query) {
    where.push('name LIKE ?');
    args.push(`%${opts.query}%`);
  }
  if (opts.ids) {
    if (opts.ids.length === 0) return [];
    where.push(`id IN (${opts.ids.map(() => '?').join(', ')})`);
    args.push(...opts.ids);
  }
  if (opts.excludeIds && opts.excludeIds.length) {
    // Temp-table exclusion: hidden lists can run into the thousands, too big
    // for an IN (…) parameter list.
    d.exec('CREATE TEMP TABLE IF NOT EXISTS _excluded (id INTEGER PRIMARY KEY)');
    d.exec('DELETE FROM _excluded');
    const st = d.prepare('INSERT INTO _excluded (id) VALUES (?)');
    for (const id of opts.excludeIds) st.run(id);
    where.push('id NOT IN (SELECT id FROM _excluded)');
  }
  where.push('1=1'); // keeps the builder simple; harmless
  // Custom ordering: user-saved order first (by position), then everything
  // else alphabetically. Done in SQL via a temp table so LIMIT/OFFSET paging
  // stays correct.
  let join = '';
  let order = 'name';
  if (opts.orderIds && opts.orderIds.length) {
    d.exec('CREATE TEMP TABLE IF NOT EXISTS _ord (oid INTEGER PRIMARY KEY, pos INTEGER)');
    d.exec('DELETE FROM _ord');
    const st = d.prepare('INSERT INTO _ord (oid, pos) VALUES (?, ?)');
    opts.orderIds.forEach((id, i) => st.run(id, i));
    join = 'LEFT JOIN _ord ON _ord.oid = channels.id';
    order = 'CASE WHEN _ord.pos IS NULL THEN 1 ELSE 0 END, _ord.pos, channels.name';
  }
  const limit = Math.min(opts.limit ?? 500, 20000);
  const offset = opts.offset ?? 0;
  const rows = d
    .prepare(
      `SELECT channels.* FROM channels ${join} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset) as Row[];
  return rows.map(mapRow);
}

export function getChannel(id: number): ChannelRow | null {
  const r = ensure().prepare('SELECT * FROM channels WHERE id = ?').get(id) as Row | undefined;
  return r ? mapRow(r) : null;
}

/** Next/prev channel inside the same group (id order); null at the ends. */
export function nextInGroup(id: number, dir: 1 | -1): ChannelRow | null {
  const d = ensure();
  const cur = d.prepare('SELECT id, grp FROM channels WHERE id = ?').get(id) as
    | { id: number; grp: string }
    | undefined;
  if (!cur) return null;
  const sql =
    dir === 1
      ? 'SELECT * FROM channels WHERE dead = 0 AND grp = ? AND id > ? ORDER BY id LIMIT 1'
      : 'SELECT * FROM channels WHERE dead = 0 AND grp = ? AND id < ? ORDER BY id DESC LIMIT 1';
  const r = d.prepare(sql).get(cur.grp, cur.id) as Row | undefined;
  return r ? mapRow(r) : null;
}

export function markDead(id: number): void {
  ensure().prepare('UPDATE channels SET dead = 1 WHERE id = ?').run(id);
}

/** All live channels' matching keys (no pagination) — used by the EPG matcher. */
export function listAllChannelKeys(): Array<{ id: number; name: string; tvgId: string | null; tvgName: string | null }> {
  const rows = ensure()
    .prepare('SELECT id, name, tvg_id, tvg_name FROM channels WHERE dead = 0')
    .all() as Array<{ id: number; name: string; tvg_id: string | null; tvg_name: string | null }>;
  return rows.map((r) => ({ id: r.id, name: r.name, tvgId: r.tvg_id, tvgName: r.tvg_name }));
}

export function allChannelUrls(): Set<string> {
  const rows = ensure().prepare('SELECT url FROM channels').all() as Array<{ url: string }>;
  return new Set(rows.map((r) => r.url));
}

export function channelCount(): number {
  const r = ensure().prepare('SELECT COUNT(*) AS c FROM channels WHERE dead = 0').get() as { c: number };
  return r.c;
}

// ── meta (conditional-GET cache + last refresh timestamp) ──

export function getMeta(key: string): string | null {
  const r = ensure().prepare('SELECT value FROM iptv_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return r?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  ensure()
    .prepare('INSERT INTO iptv_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}