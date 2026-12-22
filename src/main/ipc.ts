// Typed IPC registration (main process). Channel names are the contract with preload.

import { app, ipcMain, type BrowserWindow } from 'electron';
import { getSetting, setSetting } from './services/settings';
import { getVylaStatus, resolveSources } from './services/vyla';
import type { ResolveOptions } from '../shared/types';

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
}