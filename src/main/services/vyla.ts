// Supervised Vyla stream-api child process.
//
// Lifecycle (learned from Fynix Hub + scripts/smoke-vyla.mjs):
//  1. copy-once: vendor/vyla-api-source (dev) or resources/vyla-api-source (packaged)
//     -> userData/vyla-api, EXCLUDING data/ and .env (fresh provisioning per install)
//  2. provision API key BEFORE first boot (keys load into memory at server start;
//     the 5-min refresh is too slow for first launch)
//  3. write .env with a generated TOKEN_SECRET (+ optional TMDB_API_KEY from settings);
//     the vendored server reads it via dotenv with override:true
//  4. spawn `process.execPath server.js` with ELECTRON_RUN_AS_NODE=1 (RunAsNode fuse
//     must be true — see forge.config.mts / plan Risk 8)
//  5. readiness = TCP port open (NOT /health — it closes the socket, see vendor-patches.md)
//  6. unexpected exit -> auto-restart with exponential backoff
//
// MAIN PROCESS ONLY (imports electron + node APIs).

import { app } from 'electron';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ResolveOptions, StreamSource, VylaStatus, VylaSubtitle } from '../../shared/types';
import { getSetting, setSetting } from './settings';
import { parseSseBuffer, toStreamSource } from './sse';

const PORT_BASE = 7860;
const PORT_RANGE = 100;
const START_TIMEOUT_MS = 30_000;
const RESOLVE_DEADLINE_MS = 60_000;

let proc: ChildProcess | null = null;
let baseUrl: string | null = null;
let restarts = 0;
let stopping = false;
let restartTimer: NodeJS.Timeout | null = null;
let lastError: string | null = null;

function runtimeSourceDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'vyla-api-source')
    : path.join(app.getAppPath(), 'vendor', 'vyla-api-source');
}

function runtimeDir(): string {
  return path.join(app.getPath('userData'), 'vyla-api');
}

/** Copy the vendored server (with node_modules) into userData once. */
export function ensureRuntimeDir(): string {
  const src = runtimeSourceDir();
  const dst = runtimeDir();
  if (!fs.existsSync(path.join(src, 'server.js'))) {
    throw new Error(`vyla: vendor source missing at ${src} (run: npm run prepare:vyla)`);
  }
  if (!fs.existsSync(path.join(dst, 'server.js'))) {
    fs.mkdirSync(dst, { recursive: true });
    fs.cpSync(src, dst, {
      recursive: true,
      filter: (s) => {
        const rel = path.relative(src, s);
        if (!rel) return true;
        const top = rel.split(path.sep)[0];
        // never ship or seed keys/secrets from the dev checkout
        return top !== 'data' && top !== '.env' && !top.startsWith('.env.');
      },
    });
  }
  return dst;
}

function nodeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...extra };
}

/** Provision an API key into the runtime DB — must happen BEFORE the server boots. */
function provisionApiKey(dst: string): void {
  fs.mkdirSync(path.join(dst, 'data'), { recursive: true });
  const dbJs = pathToFileURL(path.join(dst, 'db.js')).href;
  execFileSync(
    process.execPath,
    [
      '-e',
      `import(${JSON.stringify(dbJs)}).then(async (m) => { await m.ensureApiKeysTable(); await m.ensurePublicKey(); })`,
    ],
    { cwd: dst, env: nodeEnv(), encoding: 'utf-8', timeout: 30_000 },
  );
  // Self-heal: the runtime dir is re-staged on SDK updates and data/ is excluded,
  // so a stored key may no longer exist in the fresh runtime key DB → 401s.
  const stored = getSetting('vylaApiKey');
  if (stored && runtimeHasKey(dst, stored)) return;
  const out = execFileSync(process.execPath, [path.join(dst, 'add-key.mjs'), 'standard', '100'], {
    cwd: dst,
    env: nodeEnv(),
    encoding: 'utf-8',
    timeout: 30_000,
  });
  const m = out.match(/sk_[a-f0-9]+/);
  if (!m) throw new Error(`vyla: key provisioning failed: ${out.slice(0, 200)}`);
  setSetting('vylaApiKey', m[0]);
}

function runtimeHasKey(dst: string, key: string): boolean {
  const dbPath = path.join(dst, 'data', 'api_keys.db');
  if (!fs.existsSync(dbPath)) return false;
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT 1 AS ok FROM api_keys WHERE key = ? AND active = 1').get(key);
    db.close();
    return !!row;
  } catch {
    return false;
  }
}

function writeEnvFile(dst: string): void {
  let secret = getSetting('vylaTokenSecret');
  if (!secret) {
    secret =
      crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    setSetting('vylaTokenSecret', secret);
  }
  const tmdb = getSetting('tmdbApiKey');
  const lines = ['TOKEN_SECRET=' + secret];
  if (tmdb) lines.push('TMDB_API_KEY=' + tmdb);
  fs.writeFileSync(path.join(dst, '.env'), lines.join('\n') + '\n', { mode: 0o600 });
}

async function findPort(): Promise<number> {
  for (let p = PORT_BASE; p < PORT_BASE + PORT_RANGE; p++) {
    const free = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(p, '127.0.0.1');
    });
    if (free) return p;
  }
  throw new Error('vyla: no free port in ' + PORT_BASE + '..' + (PORT_BASE + PORT_RANGE));
}

async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const up = await new Promise<boolean>((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port }, () => {
        s.destroy();
        resolve(true);
      });
      s.on('error', () => {
        s.destroy();
        resolve(false);
      });
    });
    if (up) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function scheduleRestart(): void {
  if (restartTimer) return;
  const delay = Math.min(30_000, 1000 * 2 ** Math.min(restarts, 5));
  restarts += 1;
  console.error(`[vyla] server exited — restarting in ${delay}ms (#${restarts})`);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startVyla().catch((e) => {
      lastError = String(e?.message ?? e);
      console.error('[vyla] restart failed:', lastError);
      scheduleRestart();
    });
  }, delay);
}

export async function startVyla(): Promise<string> {
  if (proc && baseUrl) return baseUrl;
  const dst = ensureRuntimeDir();
  writeEnvFile(dst);
  provisionApiKey(dst); // keys load at boot — must exist BEFORE spawn
  const port = await findPort();
  stopping = false;
  proc = spawn(process.execPath, [path.join(dst, 'server.js')], {
    cwd: dst,
    // TOKEN_SECRET deliberately NOT in env: it lives in .env (override:true patch) and
    // some launch environments rewrite secret-looking env values.
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      WORKER_COUNT: '1',
      PROXY_STREAMS: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout?.on('data', (d: Buffer) => console.log(`[vyla:${port}] ${d.toString().trim()}`));
  proc.stderr?.on('data', (d: Buffer) => console.error(`[vyla:${port}] ${d.toString().trim()}`));
  proc.on('exit', (code, signal) => {
    console.error(`[vyla] exited code=${code} signal=${signal}`);
    proc = null;
    baseUrl = null;
    if (!stopping) scheduleRestart();
  });
  const ok = await waitForPort(port, START_TIMEOUT_MS);
  if (!ok) {
    lastError = `port ${port} not open within ${START_TIMEOUT_MS}ms`;
    try {
      proc.kill('SIGKILL');
    } catch {
      /* already dead */
    }
    proc = null;
    throw new Error(`vyla: ${lastError}`);
  }
  baseUrl = `http://127.0.0.1:${port}`;
  lastError = null;
  console.log(`[vyla] ready at ${baseUrl}`);
  return baseUrl;
}

export function stopVyla(): void {
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (proc) {
    try {
      proc.kill('SIGTERM');
    } catch {
      /* already dead */
    }
    proc = null;
  }
  baseUrl = null;
}

export function getVylaStatus(): VylaStatus & { lastError: string | null } {
  return { running: Boolean(proc && baseUrl), baseUrl, restarts, lastError };
}

/**
 * Resolve playable sources for a title. Emits each source via onSource as it arrives
 * (progressive), returns the full list when the server sends `done` or the deadline hits.
 */
export async function resolveSources(
  opts: ResolveOptions,
  onSource?: (s: StreamSource) => void,
  deadlineMs: number = RESOLVE_DEADLINE_MS,
): Promise<StreamSource[]> {
  if (!proc || !baseUrl) await startVyla();
  const apiKey = getSetting('vylaApiKey');
  if (!apiKey || !baseUrl) throw new Error('vyla: not provisioned');

  const authRes = await fetch(`${baseUrl}/api/auth`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!authRes.ok) throw new Error(`vyla: auth failed (${authRes.status})`);
  const { token } = (await authRes.json()) as { token?: string };
  if (!token) throw new Error('vyla: no token in auth response');

  const q =
    opts.mediaType === 'movie'
      ? `/movie?id=${opts.tmdbId}`
      : `/tv?id=${opts.tmdbId}&season=${opts.season ?? 1}&episode=${opts.episode ?? 1}`;
  const res = await fetch(`${baseUrl}${q}`, { headers: { 'X-Session-Token': token } });
  if (!res.ok || !res.body) throw new Error(`vyla: resolve failed (${res.status})`);

  const sources: StreamSource[] = [];
  const seen = new Set<string>();
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let done = false;
  const deadline = Date.now() + deadlineMs;
  // Correct streaming pattern: keep ONE pending read() and race it against ticks.
  // (Racing a fresh read() each iteration lets abandoned reads swallow chunks.)
  type ReadT = { done: boolean; value?: Uint8Array };
  type TickT = { tick: true };
  let pending: Promise<ReadT | TickT> = reader.read() as unknown as Promise<ReadT>;
  const tick = (): Promise<TickT> =>
    new Promise((r) => setTimeout(() => r({ tick: true }), 1000));
  while (!done && Date.now() < deadline) {
    const t = (await Promise.race([pending, tick()])) as ReadT | TickT;
    if ('tick' in t) continue;
    pending = reader.read() as unknown as Promise<ReadT>;
    if (t.done) break;
    if (t.value) buf += dec.decode(t.value, { stream: true });
    const parsed = parseSseBuffer(buf);
    buf = parsed.rest;
    for (const ev of parsed.events) {
      if (ev.type === 'done') {
        done = true;
        break;
      }
      const s = toStreamSource(ev);
      if (s && !seen.has(s.url)) {
        seen.add(s.url);
        sources.push(s);
        onSource?.(s);
      }
    }
  }
  await reader.cancel().catch(() => {});
  return sources;
}

/**
 * Subtitle tracks for a title (OSD: Subtitles section). Mirrors resolveSources
 * auth; returns [] when the server has none or is unreachable.
 */
export async function vylaSubtitles(opts: ResolveOptions): Promise<VylaSubtitle[]> {
  if (!proc || !baseUrl) await startVyla();
  const apiKey = getSetting('vylaApiKey');
  if (!apiKey || !baseUrl) throw new Error('vyla: not provisioned');

  const authRes = await fetch(`${baseUrl}/api/auth`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!authRes.ok) throw new Error(`vyla: auth failed (${authRes.status})`);
  const { token } = (await authRes.json()) as { token?: string };
  if (!token) throw new Error('vyla: no token in auth response');

  const q =
    opts.mediaType === 'movie'
      ? `/subtitles/movie/${opts.tmdbId}`
      : `/subtitles/tv/${opts.tmdbId}/${opts.season ?? 1}/${opts.episode ?? 1}`;
  const res = await fetch(`${baseUrl}${q}`, { headers: { 'X-Session-Token': token } });
  if (!res.ok) return []; // 404 = no subtitles for this title
  const data = (await res.json()) as Array<Record<string, string | undefined>>;
  if (!Array.isArray(data)) return [];
  return data
    .filter((s) => typeof s.file === 'string' && s.file)
    .map((s) => ({
      label: s.label || s.source || 'Subtitles',
      file: s.file as string,
      type: s.type || 'srt',
      source: s.source || '',
    }));
}