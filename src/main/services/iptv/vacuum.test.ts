// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { channelCount, closeIptvCatalog, initIptvCatalog, upsertChannels } from './catalog';
import type { IptvChannel } from './m3u';
import { vacuumCatalog } from './vacuum';

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-vac-'));
  dbPath = path.join(dir, 'app.db');
});
afterEach(() => {
  closeIptvCatalog();
  fs.rmSync(dir, { recursive: true, force: true });
});

function ch(i: number): IptvChannel {
  return { name: `C${i}`, url: `http://x/${i}`, group: 'G' };
}

describe('vacuumCatalog', () => {
  it(
    'shrinks a bloated catalog file while the main connection stays open',
    async () => {
      initIptvCatalog(dbPath);
      // Bloat: 60k rows, then wipe them — SQLite keeps the freed pages in-file.
      upsertChannels('A', Array.from({ length: 60_000 }, (_, i) => ch(i)), 100);
      const raw = new DatabaseSync(dbPath);
      raw.exec('DELETE FROM channels');
      raw.close();
      const sizeBefore = fs.statSync(dbPath).size;
      expect(sizeBefore).toBeGreaterThan(4 * 1024 * 1024);

      const res = await vacuumCatalog(dbPath);
      expect(res.ok, res.error).toBe(true);
      const sizeAfter = fs.statSync(dbPath).size;
      expect(sizeAfter).toBeLessThan(sizeBefore / 2);

      // The still-open main connection must keep working after the vacuum.
      upsertChannels('A', [ch(999_999)], 200);
      expect(channelCount()).toBe(1);
    },
    60_000,
  );
});