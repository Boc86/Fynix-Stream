import type { FynixApi } from '@shared/types';

declare global {
  interface Window {
    /** Defined in the Electron renderer; undefined when running the UI in a plain browser
     *  (views must degrade gracefully — skeletons/empty states, never crashes). */
    fynix?: FynixApi;
  }
}

export {};