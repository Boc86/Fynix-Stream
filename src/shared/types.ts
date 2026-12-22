// Shared types used by BOTH main and renderer processes (never bundle DB/native code here).

export type MediaType = 'movie' | 'tv';

/** A playable stream source resolved by the vendored Vyla server. */
export interface StreamSource {
  key: string;
  label: string;
  url: string;
}

export interface ResolveOptions {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
}

export interface VylaStatus {
  running: boolean;
  baseUrl: string | null;
  restarts: number;
  lastError: string | null;
}

/** The API surface exposed by preload via contextBridge (window.fynix). */
export interface FynixApi {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  /** Subscribe to a main->renderer event; returns an unsubscribe function. */
  on(channel: string, cb: (...args: unknown[]) => void): () => void;
}