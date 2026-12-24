import { describe, expect, it } from 'vitest';
import { normName } from './match';

describe('normName', () => {
  it('lowercases and strips punctuation', () => {
    expect(normName('CNN--International!')).toBe('cnn international');
  });

  it('removes noise tokens (quality/feed words)', () => {
    expect(normName('BBC News HD')).toBe('bbc news');
    expect(normName('TNT Sports 1080p')).toBe('tnt sports');
    expect(normName('Movie Channel FHD')).toBe('movie');
  });

  it('maps number words to digits so "BBC One" ≡ "BBC1"', () => {
    expect(normName('BBC One')).toBe('bbc 1');
    expect(normName('Five USA')).toBe('5 usa');
  });

  it('splits letter/digit boundaries', () => {
    expect(normName('BBC1')).toBe('bbc 1');
    expect(normName('ESPN2')).toBe('espn 2');
  });

  it('converges equivalent spellings', () => {
    const a = normName('BBC One HD');
    const b = normName('BBC1');
    const c = normName('bbc  1');
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('drops parentheticals', () => {
    expect(normName('Comedy Central (VOD)')).toBe('comedy central');
  });

  it('drops country prefixes', () => {
    expect(normName('US: CNN')).toBe('cnn');
    expect(normName('uk|BBC One')).toBe('bbc 1');
  });

  it('drops time-shift suffixes (+1 / plus 1)', () => {
    expect(normName('Sky Sports +1')).toBe('sky sports');
    expect(normName('Sky Arts Plus 1')).toBe('sky arts');
  });

  it('returns empty for all-noise names (caller falls back to id)', () => {
    expect(normName('4K UHD')).toBe('');
    expect(normName('HD')).toBe('');
  });

  it('keeps squashed variants distinct pre-squash (ESPN U vs ESPNU)', () => {
    // The 2b pass squashes these; normName itself must NOT merge them.
    expect(normName('ESPN U')).toBe('espn u');
    expect(normName('ESPNU HD')).toBe('espnu');
    expect(normName('ESPN U').replace(/ /g, '')).toBe(normName('ESPNU HD').replace(/ /g, ''));
  });
});