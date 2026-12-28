import { describe, expect, it } from 'vitest';
import { matchLanguage } from './language';

describe('matchLanguage', () => {
  it('matches by full language name (case-insensitive)', () => {
    expect(matchLanguage('English', 'English')).toBe(true);
    expect(matchLanguage('English', 'english')).toBe(true);
    expect(matchLanguage('Spanish', 'Español')).toBe(true);
    expect(matchLanguage('French', 'Français')).toBe(true);
  });

  it('matches ISO codes and common aliases on track labels', () => {
    expect(matchLanguage('English', 'eng')).toBe(true);
    expect(matchLanguage('English', 'en')).toBe(true);
    expect(matchLanguage('Spanish', 'es')).toBe(true);
    expect(matchLanguage('Spanish', 'Latino')).toBe(true);
    expect(matchLanguage('Japanese', 'jpn')).toBe(true);
  });

  it('matches fuller labels that contain the language', () => {
    expect(matchLanguage('English', 'English (Forced)')).toBe(true);
    expect(matchLanguage('German', 'German Dub')).toBe(true);
  });

  it('does not false-positive when a short code is a substring', () => {
    // "en" is a substring of "French" but must not match it (codes are exact-only)
    expect(matchLanguage('English', 'French')).toBe(false);
    expect(matchLanguage('Spanish', 'English')).toBe(false);
  });

  it('returns false for empty preferred language or label', () => {
    expect(matchLanguage('', 'English')).toBe(false);
    expect(matchLanguage('English', '')).toBe(false);
  });
});