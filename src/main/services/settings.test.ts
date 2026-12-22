import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeSettingsDb, getSetting, initSettingsDb, setSetting } from './settings';

describe('settings KV (node:sqlite)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-settings-'));
  });

  afterEach(() => {
    closeSettingsDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns null for missing keys and round-trips values', () => {
    initSettingsDb(path.join(dir, 'app.db'));
    expect(getSetting('missing')).toBeNull();
    setSetting('k', 'v');
    expect(getSetting('k')).toBe('v');
    setSetting('k', 'v2');
    expect(getSetting('k')).toBe('v2');
  });

  it('persists across close/reopen', () => {
    const p = path.join(dir, 'app.db');
    initSettingsDb(p);
    setSetting('a', '1');
    closeSettingsDb();
    initSettingsDb(p);
    expect(getSetting('a')).toBe('1');
  });

  it('creates the parent directory when missing', () => {
    const p = path.join(dir, 'nested', 'deeper', 'app.db');
    initSettingsDb(p);
    setSetting('x', 'y');
    expect(getSetting('x')).toBe('y');
  });
});