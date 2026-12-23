import { describe, expect, it } from 'vitest';
import { nextAfter, pickBest, qualityOf } from './failover';
import type { StreamSource } from '@shared/types';

const s = (label: string): StreamSource => ({ key: label, label, url: `https://x/${label}` });

describe('source selection', () => {
  it('qualityOf parses resolution from label', () => {
    expect(qualityOf(s('VidStream 1080p'))).toBe(1080);
    expect(qualityOf(s('4K'))).toBe(0);
    expect(qualityOf(s('CAM'))).toBe(0);
    expect(qualityOf(s('Pstream 2160'))).toBe(2160);
  });

  it('pickBest prefers highest quality regardless of order', () => {
    expect(pickBest([s('720p'), s('1080p'), s('480p')])?.label).toBe('1080p');
    expect(pickBest([s('CAM'), s('720p')])?.label).toBe('720p');
    expect(pickBest([])).toBeNull();
    expect(pickBest([s('CAM')])?.label).toBe('CAM');
    // ties keep the first
    expect(pickBest([s('1080p A'), s('1080p B')])?.label).toBe('1080p A');
  });

  it('nextAfter walks the list and stops at the end', () => {
    const list = [s('a'), s('b'), s('c')];
    expect(nextAfter(list, 0)?.label).toBe('b');
    expect(nextAfter(list, 1)?.label).toBe('c');
    expect(nextAfter(list, 2)).toBeNull();
  });
});