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

export function closeSettingsDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}