import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IptvChannel } from './m3u';
import {
  closeIptvCatalog,
  initIptvCatalog,
  listChannels,
  markChannelsDead,
  purgeDead,
  purgeStale,
  reviveChannels,
  upsertChannels,
} from './catalog';

function ch(name: string, url: string): IptvChannel {
  return { name, url, group: 'G' };
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-cat-'));
  initIptvCatalog(path.join(dir, 'app.db'));
});
afterEach(() => {
  closeIptvCatalog();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** id lookup over the visible (dead=0) listing. */
function idsByName(): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of listChannels()) m.set(c.name, c.id);
  return m;
}

describe('iptv catalog — purge old entries, hide offline unless favorited', () => {
  it('purgeStale hard-deletes channels of a refreshed playlist that did not reappear', () => {
    upsertChannels('A', [ch('Keep', 'http://a/keep'), ch('Gone', 'http://a/gone')], 100);
    upsertChannels('A', [ch('Keep', 'http://a/keep')], 200); // only Keep re-surfaces
    expect(purgeStale(['A'], 200, new Set())).toBe(1);
    const names = listChannels().map((c) => c.name);
    expect(names).toContain('Keep');
    expect(names).not.toContain('Gone');
  });

  it('purgeStale keeps a stale channel when it is protected (favorited)', () => {
    upsertChannels('A', [ch('StaleFav', 'http://a/sf'), ch('StaleOther', 'http://a/so')], 100);
    const favId = idsByName().get('StaleFav')!;
    expect(purgeStale(['A'], 200, new Set([favId]))).toBe(1); // only StaleOther goes
    const names = listChannels().map((c) => c.name);
    expect(names).toContain('StaleFav');
    expect(names).not.toContain('StaleOther');
  });

  it('purgeStale never touches playlists it was not given', () => {
    upsertChannels('A', [ch('A1', 'http://a/a1')], 100);
    upsertChannels('B', [ch('B1', 'http://b/b1')], 100);
    purgeStale(['A'], 200, new Set()); // only A is swept
    const names = listChannels().map((c) => c.name);
    expect(names).toContain('B1'); // B unchanged → kept
    expect(names).not.toContain('A1');
  });

  it('purgeDead removes dead rows but keeps favorited ones', () => {
    upsertChannels(
      'A',
      [ch('Dead', 'http://a/d'), ch('DeadFav', 'http://a/df'), ch('Alive', 'http://a/al')],
      100,
    );
    const byName = idsByName();
    markChannelsDead([byName.get('Dead')!, byName.get('DeadFav')!]);
    expect(purgeDead(new Set([byName.get('DeadFav')!]))).toBe(1); // only 'Dead'
    expect(listChannels().map((c) => c.name)).not.toContain('Dead');
    // DeadFav survives (protected) and is visible via the favorites override:
    expect(listChannels({ favIds: [byName.get('DeadFav')!] }).map((c) => c.name)).toContain('DeadFav');
  });

  it('purgeDead honors the limit so a huge purge can be chunked', () => {
    upsertChannels(
      'A',
      Array.from({ length: 10 }, (_, i) => ch(`D${i}`, `http://a/d${i}`)),
      100,
    );
    markChannelsDead(listChannels().map((c) => c.id));
    expect(purgeDead(new Set(), 4)).toBe(4);
    expect(purgeDead(new Set(), 4)).toBe(4);
    expect(purgeDead(new Set(), 4)).toBe(2);
    expect(purgeDead(new Set(), 4)).toBe(0);
  });

  it('listChannels hides offline channels unless they are favorited', () => {
    upsertChannels(
      'A',
      [ch('Online', 'http://a/on'), ch('Offline', 'http://a/off'), ch('OfflineFav', 'http://a/of')],
      100,
    );
    const byName = idsByName();
    markChannelsDead([byName.get('Offline')!, byName.get('OfflineFav')!]);
    const names = listChannels({ favIds: [byName.get('OfflineFav')!] }).map((c) => c.name);
    expect(names).toContain('Online');
    expect(names).toContain('OfflineFav'); // favorited + offline → still visible
    expect(names).not.toContain('Offline'); // offline + not favorited → hidden
  });

  it('the favorites-only view shows dead favorites too', () => {
    upsertChannels('A', [ch('FavDead', 'http://a/fd'), ch('Alive', 'http://a/al')], 100);
    const fd = idsByName().get('FavDead')!;
    markChannelsDead([fd]);
    expect(listChannels({ favorites: [fd] }).map((c) => c.name)).toEqual(['FavDead']);
  });

  it('reviveChannels brings an offline channel back into the listing', () => {
    upsertChannels('A', [ch('X', 'http://a/x')], 100);
    const x = idsByName().get('X')!;
    markChannelsDead([x]);
    expect(listChannels().map((c) => c.name)).not.toContain('X');
    reviveChannels([x]);
    expect(listChannels().map((c) => c.name)).toContain('X');
  });
});