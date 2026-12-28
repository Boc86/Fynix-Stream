// TheIntroDB skip timestamps (intros / recaps / credits / previews).
// https://theintrodb.org — GET /media is public (no key needed to READ);
// an optional API key (settings: introDbApiKey) is sent as Bearer to lift
// rate limits. Results are cached per title/episode/duration for the session.

import { getSetting } from './settings';
import type { IntrodbSegment, IntrodbSkipTimes } from '../../shared/types';

const BASE = 'https://api.theintrodb.org/v4';
const cache = new Map<string, IntrodbSkipTimes>();

const EMPTY: IntrodbSkipTimes = { intro: [], recap: [], credits: [], preview: [] };

function normSegs(arr: unknown): IntrodbSegment[] {
  if (!Array.isArray(arr)) return [];
  const out: IntrodbSegment[] = [];
  for (const s of arr) {
    const o = (s ?? {}) as Record<string, unknown>;
    const startMs = typeof o.start_ms === 'number' && Number.isFinite(o.start_ms) ? o.start_ms : null;
    const endMs = typeof o.end_ms === 'number' && Number.isFinite(o.end_ms) ? o.end_ms : null;
    if (startMs === null && endMs === null) continue;
    out.push({ startMs, endMs });
  }
  return out;
}

export interface IntrodbQuery {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  season?: number;
  episode?: number;
  durationMs?: number;
}

/** Fetch skip timestamps for one title/episode. Never throws; empty on any failure. */
export async function getSkipTimes(q: IntrodbQuery): Promise<IntrodbSkipTimes> {
  const durKey = q.durationMs && q.durationMs > 0 ? Math.round(q.durationMs) : 0;
  const cacheKey = `${q.mediaType}:${q.tmdbId}:${q.season ?? 0}:${q.episode ?? 0}:${durKey}`;
  const hit = cache.get(cacheKey);
  if (hit) return hit;

  const qs = new URLSearchParams({ tmdb_id: String(q.tmdbId) });
  if (q.mediaType === 'tv') {
    qs.set('season', String(q.season ?? 1));
    qs.set('episode', String(q.episode ?? 1));
  }
  if (durKey > 0) qs.set('duration_ms', String(durKey));

  const headers: Record<string, string> = { Accept: 'application/json' };
  const apiKey = (getSetting('introDbApiKey') ?? '').trim();
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let times: IntrodbSkipTimes | null = null;
  for (let attempt = 0; attempt < 2 && times === null; attempt++) {
    try {
      const res = await fetch(`${BASE}/media?${qs.toString()}`, {
        headers,
        signal: AbortSignal.timeout(12_000),
      });
      if (res.status === 404) {
        times = EMPTY; // no data for this title — cache the miss for the session
        break;
      }
      if (res.status === 429) {
        // rate-limited: brief backoff then one retry
        if (attempt < 1) await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      if (!res.ok) break;
      const d = (await res.json()) as Record<string, unknown>;
      times = {
        intro: normSegs(d.intro),
        recap: normSegs(d.recap),
        credits: normSegs(d.credits),
        preview: normSegs(d.preview),
      };
    } catch {
      break; // network/timeout — don't cache, allow a future retry
    }
  }
  if (times) {
    cache.set(cacheKey, times);
    return times;
  }
  return EMPTY; // transient failure — not cached
}