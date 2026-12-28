import type { IntrodbSkipTimes } from '@shared/types';

/** TheIntroDB segment → on-screen prompt label. */
export const SKIP_LABELS: Record<keyof IntrodbSkipTimes, string> = {
  intro: 'Skip Intro',
  recap: 'Skip Recap',
  credits: 'Skip Credits',
  preview: 'Skip Preview',
};

/** A skip segment resolved for the current playhead position. */
export interface SkipSegment {
  type: keyof IntrodbSkipTimes;
  label: string;
  endSec: number;
}

/**
 * The skip segment whose window contains the playhead (latest start wins). A null
 * end falls back to the video duration; if that is unknown too the segment offers
 * no skip target and is ignored. Windows are half-open: [start, end).
 */
export function findSkipSegment(
  times: IntrodbSkipTimes,
  posMs: number,
  durMs: number,
): SkipSegment | null {
  let best: { type: keyof IntrodbSkipTimes; label: string; endSec: number; startMs: number } | null = null;
  for (const type of Object.keys(SKIP_LABELS) as Array<keyof IntrodbSkipTimes>) {
    for (const seg of times[type]) {
      const startMs = seg.startMs ?? 0;
      const endMs = seg.endMs ?? (durMs > 0 ? durMs : null);
      if (endMs === null) continue;
      if (posMs >= startMs && posMs < endMs && (!best || startMs > best.startMs)) {
        best = { type, label: SKIP_LABELS[type], endSec: endMs / 1000, startMs };
      }
    }
  }
  return best ? { type: best.type, label: best.label, endSec: best.endSec } : null;
}