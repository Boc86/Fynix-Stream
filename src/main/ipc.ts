// Typed IPC registration (main process). Channel names are the contract with preload.

import { app, ipcMain, type BrowserWindow } from 'electron';
import { getSetting, setSetting } from './services/settings';
import { getVylaStatus, resolveSources } from './services/vyla';
import {
  hasMdblistKey,
  mdblistBudget,
  mdblistDetail,
  mdblistHomeRows,
  mdblistResume,
  mdblistScrobble,
  mdblistSearch,
  mdblistUpNext,
  setMdblistKey,
} from './services/mdblist';
import type { ResolveOptions, ScrobblePayload } from '../shared/types';
import {
  createProfile,
  getActiveProfile,
  listProfiles,
  listResumePoints,
  setActiveProfile,
  setResumePoint,
  type ResumeInput,
} from './services/profiles';

// Secrets (vylaApiKey, vylaTokenSecret) are NEVER readable/writable from the renderer.
const SETTINGS_ALLOWLIST = new Set(['tmdbApiKey', 'onboardingDone', 'lastProfileId']);

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('app:version', () => app.getVersion());

  ipcMain.handle('settings:get', (_e, key: string) => getSetting(key));
  ipcMain.handle('settings:set', (_e, key: string, value: string) => {
    if (!SETTINGS_ALLOWLIST.has(key)) throw new Error(`settings:set not allowed for "${key}"`);
    setSetting(key, value);
    return true;
  });

  ipcMain.handle('vyla:status', () => getVylaStatus());
  ipcMain.handle('vyla:resolve', async (event, opts: ResolveOptions) => {
    const win = getWindow();
    return resolveSources(opts, (s) => {
      if (win && !win.isDestroyed()) win.webContents.send('vyla:sources', s);
    });
  });

  // MDBList — discovery/tracking (plan D4). Key onboarding: mdblist:setKey once per profile.
  ipcMain.handle('mdblist:hasKey', () => hasMdblistKey());
  ipcMain.handle('mdblist:setKey', (_e, key: string) => {
    setMdblistKey(key);
    return hasMdblistKey();
  });
  ipcMain.handle('mdblist:budget', () => mdblistBudget());
  ipcMain.handle('mdblist:search', (_e, q: string, mediaType: 'movie' | 'show') =>
    mdblistSearch(q, mediaType),
  );
  ipcMain.handle('mdblist:home', () => mdblistHomeRows());
  ipcMain.handle('mdblist:detail', (_e, mediaType: 'movie' | 'show', tmdbId: number) =>
    mdblistDetail(mediaType, tmdbId),
  );
  ipcMain.handle('mdblist:upnext', () => mdblistUpNext());
  ipcMain.handle('mdblist:resume', () => mdblistResume());
  ipcMain.handle('mdblist:scrobble', (_e, action: 'start' | 'pause' | 'stop', payload: ScrobblePayload) =>
    mdblistScrobble(action, payload),
  );

  // Profiles (plan 1.7): the active profile owns the MDBList key + resume points.
  ipcMain.handle('profiles:list', () => listProfiles());
  ipcMain.handle('profiles:active', () => getActiveProfile());
  ipcMain.handle('profiles:create', (_e, name: string, color?: string) => createProfile(name, color));
  ipcMain.handle('profiles:set', (_e, id: string) => setActiveProfile(id));
  ipcMain.handle('profiles:setResume', (_e, p: ResumeInput) => {
    const prof = getActiveProfile();
    if (prof) setResumePoint(prof.id, p);
  });
  ipcMain.handle('profiles:resume', () => {
    const prof = getActiveProfile();
    return prof ? listResumePoints(prof.id) : [];
  });
}