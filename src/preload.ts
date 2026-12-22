// Preload: the ONLY bridge between renderer and main. contextIsolation on, nodeIntegration
// off — the renderer sees nothing but window.fynix (see src/shared/types.ts FynixApi).

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const invoke = (channel: string, ...args: unknown[]): Promise<unknown> =>
  ipcRenderer.invoke(channel, ...args);

const on = (channel: string, cb: (...args: unknown[]) => void): (() => void) => {
  const listener = (_event: IpcRendererEvent, ...args: unknown[]) => cb(...args);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
};

contextBridge.exposeInMainWorld('fynix', { invoke, on });