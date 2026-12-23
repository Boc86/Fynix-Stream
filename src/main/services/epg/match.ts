// IPTV-channel → EPG-channel matching. Three passes, cheapest first:
//   1. exact tvg-id (feeds share conventions: "CNN.us" etc.; country suffix
//      is stripped as a second chance, e.g. "BBCOne.uk" ↔ "BBCOne")
//   2. normalized-name equality (lowercase, punctuation → space, noise tokens
//      like HD/SD/FHD/TV/CHANNEL removed)
//   3. token-overlap fuzzy within a 4-char prefix bucket (catches "Sky Sports
//      Main Event" vs "Sky Sports Main Event +1"), threshold 0.75 Jaccard.
// Results land in epg_map; unmatched iptv channels are removed from the map.

import { getEpgDb } from './db';
import { listAllChannelKeys } from '../iptv/catalog';

const NOISE = new Set(['hd', 'sd', 'fhd', 'uhd', 'tv', 'channel', 'the', 'plus', 'hq', 'fhd1']);

export function normName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((t) => t && !NOISE.has(t))
    .join(' ');
}

export type MatchStats = { mapped: number; total: number; byType: { id: number; name: number; fuzzy: number } };

export function buildMatches(): MatchStats {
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
  const byPrefix = new Map<string, Array<{ id: string; tokens: Set<string> }>>();
  for (const c of epgChans) {
    byId.set(c.id.toLowerCase(), c.id);
    const base = c.id.toLowerCase().replace(/\.[a-z]{2}$/, '');
    if (base !== c.id.toLowerCase()) byId.set(base, c.id);
    const n = normName(c.name ?? '') || normName(c.id);
    if (!n) continue;
    if (!byName.has(n)) byName.set(n, c.id);
    const pre = n.slice(0, 4);
    let bucket = byPrefix.get(pre);
    if (!bucket) {
      bucket = [];
      byPrefix.set(pre, bucket);
    }
    bucket.push({ id: c.id, tokens: new Set(n.split(' ')) });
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

  db.exec('BEGIN');
  try {
    for (const ch of iptv) {
      let hit: { id: string; type: 'id' | 'name' | 'fuzzy' } | null = null;

      // 1. tvg-id exact (with country-suffix fallback already folded into byId).
      if (!hit && ch.tvgId) {
        const epgId = byId.get(ch.tvgId.toLowerCase());
        if (epgId) hit = { id: epgId, type: 'id' };
      }

      // 2. normalized-name equality (prefer tvg-name, fall back to display name).
      if (!hit) {
        const candidates: string[] = [];
        if (ch.tvgName) candidates.push(normName(ch.tvgName));
        candidates.push(normName(ch.name));
        for (const n of candidates) {
          if (n && byName.has(n)) {
            hit = { id: byName.get(n)!, type: 'name' };
            break;
          }
        }
      }

      // 3. fuzzy token overlap inside the 4-char prefix bucket.
      if (!hit) {
        const n = normName(ch.tvgName ?? '') || normName(ch.name);
        if (n) {
          const tokens = new Set(n.split(' '));
          const bucket = byPrefix.get(n.slice(0, 4)) ?? [];
          let best: { id: string; score: number } | null = null;
          for (const cand of bucket) {
            let inter = 0;
            for (const t of tokens) if (cand.tokens.has(t)) inter++;
            const union = tokens.size + cand.tokens.size - inter;
            const score = union > 0 ? inter / union : 0;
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
  return stats;
}