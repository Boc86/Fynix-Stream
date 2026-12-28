import { describe, expect, it } from 'vitest';
import type { IntrodbSegment, IntrodbSkipTimes } from '@shared/types';
import { findSkipSegment, SKIP_LABELS } from './skip';

const empty: IntrodbSkipTimes = { intro: [], recap: [], credits: [], preview: [] };
const withSeg = (type: keyof IntrodbSkipTimes, ...segs: IntrodbSegment[]): IntrodbSkipTimes => ({
  ...empty,
  [type]: segs,
});

describe('findSkipSegment', () => {
  it('returns null when there are no segments', () => {
    expect(findSkipSegment(empty, 10_000, 60_000)).toBeNull();
  });

  it('matches an intro window and reports its label + end', () => {
    const t = withSeg('intro', { startMs: 0, endMs: 25_000 });
    expect(findSkipSegment(t, 10_000, 60_000)).toEqual({ type: 'intro', label: 'Skip Intro', endSec: 25 });
  });

  it('treats a null start as 0 (intro from the beginning)', () => {
    const t = withSeg('intro', { startMs: null, endMs: 20_000 });
    expect(findSkipSegment(t, 5_000, 60_000)).toEqual({ type: 'intro', label: 'Skip Intro', endSec: 20 });
  });

  it('treats a null end as the video duration', () => {
    const t = withSeg('credits', { startMs: 50_000, endMs: null });
    expect(findSkipSegment(t, 55_000, 60_000)).toEqual({ type: 'credits', label: 'Skip Credits', endSec: 60 });
  });

  it('ignores a null-end segment when the duration is unknown', () => {
    const t = withSeg('credits', { startMs: 50_000, endMs: null });
    expect(findSkipSegment(t, 55_000, 0)).toBeNull();
  });

  it('is inactive outside the window', () => {
    const t = withSeg('intro', { startMs: 0, endMs: 25_000 });
    expect(findSkipSegment(t, 30_000, 60_000)).toBeNull();
  });

  it('includes the start but excludes the end (half-open window)', () => {
    const t = withSeg('intro', { startMs: 0, endMs: 25_000 });
    expect(findSkipSegment(t, 0, 60_000)).not.toBeNull(); // pos === start → active
    expect(findSkipSegment(t, 25_000, 60_000)).toBeNull(); // pos === end → inactive
  });

  it('picks the latest-starting segment when windows overlap', () => {
    const t: IntrodbSkipTimes = {
      ...empty,
      intro: [{ startMs: 0, endMs: 40_000 }],
      recap: [{ startMs: 20_000, endMs: 35_000 }],
    };
    const r = findSkipSegment(t, 25_000, 60_000);
    expect(r?.type).toBe('recap'); // recap starts later (20s) than intro (0s)
    expect(r?.endSec).toBe(35);
  });

  it('labels every segment type', () => {
    expect(SKIP_LABELS).toEqual({
      intro: 'Skip Intro',
      recap: 'Skip Recap',
      credits: 'Skip Credits',
      preview: 'Skip Preview',
    });
  });
});