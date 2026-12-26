// One-time disk-space reclamation for the IPTV catalog database. Purged rows
// leave free pages that SQLite never returns to the OS, so a catalog that once
// held ~1M channels keeps a multi-GB file long after the rows are gone. VACUUM
// rewrites the file compact; it runs here on a worker thread with its own
// connection so the main process (and the UI) never blocks on it.

import { Worker } from 'node:worker_threads';

/** Below this file size there is nothing worth reclaiming (fresh installs). */
export const VACUUM_MIN_FILE_BYTES = 250 * 1024 * 1024;

export type VacuumResult = { ok: boolean; error?: string };

// process.getBuiltinModule keeps this snippet valid whether the eval'd worker
// code is treated as CommonJS or ESM inside the packaged main bundle.
const WORKER_SRC = `
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
let db = null;
try {
  db = new DatabaseSync(workerData.dbPath);
  db.exec('PRAGMA busy_timeout = 15000');
  db.exec('VACUUM');
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* WAL busy — cosmetic only; a later checkpoint reclaims it */
  }
  parentPort.postMessage({ ok: true });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
} finally {
  try {
    if (db) db.close();
  } catch {
    /* ignore */
  }
}
`;

/**
 * VACUUM the catalog DB off the main thread. Never rejects — resolves with
 * { ok: false } on any failure (lock contention, timeout, worker crash) so the
 * caller can simply retry on the next refresh. VACUUM is atomic: an interrupted
 * run leaves the database untouched.
 */
export function vacuumCatalog(dbPath: string, timeoutMs = 10 * 60_000): Promise<VacuumResult> {
  return new Promise<VacuumResult>((resolve) => {
    let settled = false;
    const done = (r: VacuumResult): void => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    let worker: Worker;
    try {
      worker = new Worker(WORKER_SRC, { eval: true, workerData: { dbPath } });
    } catch (e) {
      done({ ok: false, error: String((e as Error)?.message ?? e) });
      return;
    }
    // Never let the worker keep the app alive at quit time.
    worker.unref();
    const timer = setTimeout(() => {
      worker.terminate().catch(() => {});
      done({ ok: false, error: 'vacuum timed out' });
    }, timeoutMs);
    worker.once('message', (m: VacuumResult) => {
      clearTimeout(timer);
      done(m && typeof m.ok === 'boolean' ? m : { ok: false, error: 'bad worker reply' });
    });
    worker.once('error', (e: Error) => {
      clearTimeout(timer);
      done({ ok: false, error: String(e?.message ?? e) });
    });
    worker.once('exit', () => {
      clearTimeout(timer);
      done({ ok: false, error: 'worker exited without result' });
    });
  });
}