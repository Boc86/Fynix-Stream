// TizenTube userscript manager (YouTube playback enhancement).
//
// TizenTube (GPL-3.0, github.com/reisxd/TizenTube) ships a prebuilt
// userscript on npm as @foxreis/tizentube and injects it into
// youtube.com/tv via CDP (Runtime.evaluate — CSP-exempt). Stream does the
// same through a WebContentsView (src/main/youtube.ts); this service keeps
// the local copy current: first-launch download, periodic registry version
// check, atomic replacement, and an update hook so an open YouTube view
// picks up the new script automatically (auto-apply).

import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

const REGISTRY_LATEST = 'https://registry.npmjs.org/@foxreis/tizentube/latest';
const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@foxreis/tizentube';
const CHECK_EVERY_MS = 6 * 3600_000; // checked regularly while the app runs
const MIN_SCRIPT_BYTES = 50_000; // sanity floor — a truncated/captive response is not the script

const dir = () => path.join(app.getPath('userData'), 'tizentube');
const scriptPath = () => path.join(dir(), 'userScript.js');
const versionPath = () => path.join(dir(), 'version.json');

export type TizenTubeStatus = {
  version: string | null;
  lastCheck: number | null;
  checking: boolean;
  scriptReady: boolean;
};

let status: TizenTubeStatus = { version: null, lastCheck: null, checking: false, scriptReady: false };
let timer: ReturnType<typeof setInterval> | null = null;
let bootTimer: ReturnType<typeof setTimeout> | null = null;
let onUpdated: (() => void) | null = null;

function readVersion(): string | null {
  try {
    const v = JSON.parse(fs.readFileSync(versionPath(), 'utf8')) as { version?: string };
    return typeof v.version === 'string' ? v.version : null;
  } catch {
    return null;
  }
}

function writeVersion(version: string): void {
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(versionPath(), JSON.stringify({ version, updatedAt: Date.now() }));
}

async function download(url: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const text = await res.text();
  if (text.length < MIN_SCRIPT_BYTES) throw new Error(`download too small (${text.length} bytes) — rejected`);
  return text;
}

async function latestVersion(): Promise<string> {
  const res = await fetch(REGISTRY_LATEST, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`registry HTTP ${res.status}`);
  const j = (await res.json()) as { version?: string };
  if (!j.version) throw new Error('registry returned no version');
  return j.version;
}

function installScript(code: string): void {
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = `${scriptPath()}.tmp`;
  fs.writeFileSync(tmp, code);
  fs.renameSync(tmp, scriptPath()); // atomic swap — a view never sees a partial file
}

/** First launch (or missing copy): fetch the latest script so YouTube works immediately. */
export async function ensureScript(): Promise<void> {
  if (fs.existsSync(scriptPath()) && readVersion()) {
    status.scriptReady = true;
    return;
  }
  try {
    const v = await latestVersion();
    installScript(await download(`${CDN_BASE}@${v}/dist/userScript.js`));
    writeVersion(v);
    status.version = v;
  } catch {
    // registry unreachable — fall back to the unversioned CDN path (serves latest)
    installScript(await download(`${CDN_BASE}/dist/userScript.js`));
  }
  status.scriptReady = true;
  status.lastCheck = Date.now();
}

export async function checkForUpdates(): Promise<{ current: string | null; latest: string | null; updated: boolean }> {
  if (status.checking) return { current: status.version, latest: null, updated: false };
  status.checking = true;
  try {
    const latest = await latestVersion();
    const current = readVersion();
    status.lastCheck = Date.now();
    if (current === latest) return { current, latest, updated: false };
    installScript(await download(`${CDN_BASE}@${latest}/dist/userScript.js`));
    writeVersion(latest);
    status.version = latest;
    status.scriptReady = true;
    onUpdated?.(); // auto-apply: reload an open YouTube view with the new script
    return { current, latest, updated: true };
  } finally {
    status.checking = false;
  }
}

export function tizenTubeStatus(): TizenTubeStatus {
  return { ...status, version: status.version ?? readVersion(), scriptReady: fs.existsSync(scriptPath()) };
}

export function getTizenTubeScriptPath(): string {
  return scriptPath();
}

export function setTizenTubeUpdatedHandler(fn: () => void): void {
  onUpdated = fn;
}

/** Background updater: ensure the script exists at startup, then check every 6 h. */
export function startTizenTubeUpdater(): void {
  stopTizenTubeUpdater();
  void ensureScript().catch((e) => console.error('[tizentube] ensureScript failed (non-fatal):', e));
  bootTimer = setTimeout(() => {
    void checkForUpdates().catch(() => {});
  }, 60_000);
  bootTimer.unref?.();
  timer = setInterval(() => {
    void checkForUpdates().catch(() => {});
  }, CHECK_EVERY_MS);
  timer.unref?.();
}

export function stopTizenTubeUpdater(): void {
  if (bootTimer) clearTimeout(bootTimer);
  if (timer) clearInterval(timer);
  bootTimer = null;
  timer = null;
}