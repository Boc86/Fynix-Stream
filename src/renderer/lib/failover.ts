// Pure source-selection helpers (player failover + Detail auto-play). No DOM — unit tested.
import type { StreamSource } from '@shared/types';

/** Parse a resolution (720/1080/2160…) out of a source label; 0 when absent. */
export function qualityOf(s: StreamSource): number {
  const m = s.label.match(/(\d{3,4})/);
  return m ? Number(m[1]) : 0;
}

/** Best source: highest quality number in the label; ties → first in list. */
export function pickBest(sources: StreamSource[]): StreamSource | null {
  if (sources.length === 0) return null;
  let best = sources[0];
  let bestQ = qualityOf(best);
  for (const s of sources) {
    const q = qualityOf(s);
    if (q > bestQ) {
      best = s;
      bestQ = q;
    }
  }
  return best;
}

/** Next source after the current index (failover order), or null when exhausted. */
export function nextAfter(sources: StreamSource[], index: number): StreamSource | null {
  return sources[index + 1] ?? null;
}