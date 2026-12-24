// IPTV-channel → EPG-channel matching. Passes, cheapest first:
//   1. exact tvg-id (feeds share conventions: "CNN.us" etc.; country suffix
//      is stripped as a second chance, e.g. "BBCOne.uk" ↔ "BBCOne")
//   2. normalized-name equality — normalization drops parentheticals, country
//      prefixes and "+1" time-shift suffixes, maps number words to digits
//      ("BBC One" ≡ "BBC1"), splits letter/digit boundaries, and removes noise
//      tokens (HD/SD/FHD/TV/CHANNEL/LIVE/EAST/…)
//   2b. squashed-name equality (compound-word drift: "ESPN U" ↔ "ESPNU HD")
//   3. token fuzzy inside a first-token bucket: Jaccard ≥ 0.75, or one name is
//      a token-prefix of the other (≤ 2 tokens longer) — "CNN" ↔ "CNN Intl"
// Normalization pipeline and the chunked/yielded build are adapted from Fynix
// Hub's epg.service, whose synchronous O(N×M) build froze the main process on
// 10k+ channel lists. Results land in epg_map; unmatched iptv channels are
// removed from the map.

import { getEpgDb } from './db';
import { listAllChannelKeys } from '../iptv/catalog';

const NOISE = new Set([
  'hd', 'sd', 'fhd', 'uhd', 'tv', 'channel', 'the', 'plus', 'hq', 'fhd1',
  '480p', '576p', '720p', '1080p', '2160p', '4k', '8k',
  'live', 'online', 'free', 'stream', 'fta', 'east', 'west', 'backup',
]);

const NUM_WORDS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9',
};

/** Letter↔digit boundary: "bbc1" → "bbc 1", "espn2" → "espn 2". */
const SPLIT_RE = /(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/;

export function normName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ') // parentheticals: "(VOD)", "(alt)"
    .replace(/^[a-z]{2,3}[:|]\s*/, '') // country prefix: "us: cnn"
    .replace(/\+\s*\d+/g, ' ') // time-shift suffix: "+1"
    .replace(/\bplus\s*\d+\b/g, ' ') // time-shift suffix: "plus 1"
    .replace(/[^a-z0-9]+/g, ' ') // punctuation & separators → spaces
    .split(' ')
    .filter(Boolean)
    .map((t) => NUM_WORDS[t] ?? t) // "one" → "1" so "BBC One" ≡ "BBC 1"
    .filter((t) => !NOISE.has(t)) // whole-token noise: hd, 4k, …
    .flatMap((t) => t.split(SPLIT_RE)) // compound words: bbc1 → bbc 1
    .filter((t) => t && !NOISE.has(t)) // fragments exposed by the split
    .join(' ');
}

export type MatchStats = { mapped: number; total: number; byType: { id: number; name: number; fuzzy: number } };

/** iptv channels per transaction — chunked + yielding keeps the UI responsive. */
const MATCH_CHUNK = 500;

type EpgCand = { id: string; tokens: string[]; tokenSet: Set<string>; joined: string };

export async function buildMatches(): Promise<MatchStats> {
  const db = getEpgDb();
  // Only EPG channels that actually carry programmes are matchable.
  const epgChans = db
    .prepare(
      `SELECT c.id, c.name FROM epg_channels c
       WHERE EXISTS (SELECT 1 FROM epg_programmes p WHERE p.channel_id = c.id)`,
    )
    .all() as Array<{ id: string; name: string | null }>;

  const byId = new Map<string, string>();
  const byName = new Map<string, string>();
  const byNameSquashed = new Map<string, string>();
  const byFirst = new Map<string, EpgCand[]>();
  for (const c of epgChans) {
    const lower = c.id.toLowerCase();
    byId.set(lower, c.id);
    const base = lower.replace(/\.[a-z]{2}$/, '');
    if (base !== lower) byId.set(base, c.id);
    const n = normName(c.name ?? '') || normName(c.id);
    if (!n) continue;
    if (!byName.has(n)) byName.set(n, c.id);
    const sq = n.replace(/ /g, '');
    if (!byNameSquashed.has(sq)) byNameSquashed.set(sq, c.id);
    const tokens = n.split(' ');
    let bucket = byFirst.get(tokens[0]);
    if (!bucket) {
      bucket = [];
      byFirst.set(tokens[0], bucket);
    }
    bucket.push({ id: c.id, tokens, tokenSet: new Set(tokens), joined: n });
  }

  const iptv = listAllChannelKeys();
  const upMap = db.prepare(
    `INSERT INTO epg_map (iptv_channel_id, epg_channel_id, match_type, matched_at)
     VALUES (?, ?, ?, ?) ON CONFLICT(iptv_channel_id) DO UPDATE SET
       epg_channel_id = excluded.epg_channel_id, match_type = excluded.match_type, matched_at = excluded.matched_at`,
  );
  const delMap = db.prepare('DELETE FROM epg_map WHERE iptv_channel_id = ?');
  const now = Date.now();
  const stats: MatchStats = { mapped: 0, total: iptv.length, byType: { id: 0, name: 0, fuzzy: 0 } };

  for (let i = 0; i < iptv.length; i += MATCH_CHUNK) {
    db.exec('BEGIN');
    try {
      for (const ch of iptv.slice(i, i + MATCH_CHUNK)) {
        let hit: { id: string; type: 'id' | 'name' | 'fuzzy' } | null = null;

        // 1. tvg-id exact (country-suffix fallback already folded into byId).
        if (!hit && ch.tvgId) {
          const epgId = byId.get(ch.tvgId.toLowerCase());
          if (epgId) hit = { id: epgId, type: 'id' };
        }

        // 2. normalized-name equality (prefer tvg-name, fall back to display name).
        if (!hit) {
          for (const raw of ch.tvgName ? [ch.tvgName, ch.name] : [ch.name]) {
            const n = normName(raw);
            if (n && byName.has(n)) {
              hit = { id: byName.get(n)!, type: 'name' };
              break;
            }
          }
        }

        // 2b. Squashed-name equality — compound-word drift: one side writes
        // "ESPNU HD" (→ "espnu"), the other "ESPN U" (→ "espn u"); token
        // Jaccard sees zero overlap, so also compare space-stripped names.
        if (!hit) {
          for (const raw of ch.tvgName ? [ch.tvgName, ch.name] : [ch.name]) {
            const n = normName(raw);
            if (!n) continue;
            const id = byNameSquashed.get(n.replace(/ /g, ''));
            if (id) {
              hit = { id, type: 'name' };
              break;
            }
          }
        }

        // 3. fuzzy inside the first-token bucket.
        if (!hit) {
          const n = normName(ch.tvgName ?? '') || normName(ch.name);
          if (n) {
            const tokens = n.split(' ');
            const mySet = new Set(tokens);
            const bucket = byFirst.get(tokens[0]) ?? [];
            let best: { id: string; score: number } | null = null;
            for (const cand of bucket) {
              let inter = 0;
              for (const t of mySet) if (cand.tokenSet.has(t)) inter++;
              const union = mySet.size + cand.tokenSet.size - inter;
              let score = union > 0 ? inter / union : 0;
              // Token-prefix acceptance (from Hub): "CNN" vs "CNN International"
              // scores only 0.5 on Jaccard yet is clearly the same channel.
              if (
                Math.abs(tokens.length - cand.tokens.length) <= 2 &&
                (n.startsWith(cand.joined + ' ') || cand.joined.startsWith(n + ' '))
              ) {
                score = Math.max(score, 0.8);
              }
              if (!best || score > best.score) best = { id: cand.id, score };
            }
            if (best && best.score >= 0.75) hit = { id: best.id, type: 'fuzzy' };
          }
        }

        if (hit) {
          upMap.run(ch.id, hit.id, hit.type, now);
          stats.byType[hit.type]++;
          stats.mapped++;
        } else {
          delMap.run(ch.id);
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw e;
    }
    // Yield between chunks so the window/IPC stay responsive during the build.
    await new Promise<void>((r) => setImmediate(r));
  }
  return stats;
}