// TizenTube userscript manager (YouTube playback enhancement).
//
// TizenTube (GPL-3.0, github.com/reisxd/TizenTube) ships prebuilt bundles on
// npm as @foxreis/tizentube: dist/userScript.js (the page userscript) and
// dist/service.js (feature bundles). Fynix Hub injects both into a
// youtube.com/tv view and it works; Stream does the same (src/main/youtube.ts).
// This service keeps the local copies current: first-launch download,
// periodic registry version check, atomic replacement, and an update hook so
// an open YouTube view picks up new scripts automatically (auto-apply).

import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

const REGISTRY_LATEST = 'https://registry.npmjs.org/@foxreis/tizentube/latest';
const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@foxreis/tizentube';
const CHECK_EVERY_MS = 6 * 3600_000; // checked regularly while the app runs
const MIN_USERSCRIPT_BYTES = 50_000; // sanity floors — truncated/captive responses are not the scripts
const MIN_SERVICE_BYTES = 500_000; // service.js is ~4MB

const dir = () => path.join(app.getPath('userData'), 'tizentube');
const scriptPath = (name: string) => path.join(dir(), name);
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

async function download(url: string, minBytes: number): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const text = await res.text();
  if (text.length < minBytes) throw new Error(`download too small (${text.length} bytes) — rejected`);
  return text;
}

async function latestVersion(): Promise<string> {
  const res = await fetch(REGISTRY_LATEST, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`registry HTTP ${res.status}`);
  const j = (await res.json()) as { version?: string };
  if (!j.version) throw new Error('registry returned no version');
  return j.version;
}

function install(name: string, code: string): void {
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = `${scriptPath(name)}.tmp`;
  fs.writeFileSync(tmp, code);
  fs.renameSync(tmp, scriptPath(name)); // atomic swap — a view never sees a partial file
}

/** Fetch both bundles for a version; service.js is best-effort (userScript.js is required). */
async function fetchScripts(version: string | null): Promise<void> {
  const pin = version ? `@${version}` : '';
  install('userScript.js', await download(`${CDN_BASE}${pin}/dist/userScript.js`, MIN_USERSCRIPT_BYTES));
  try {
    install('service.js', await download(`${CDN_BASE}${pin}/dist/service.js`, MIN_SERVICE_BYTES));
  } catch (e) {
    console.error('[tizentube] service.js download failed (userScript.js still installed):', e);
  }
}

/** First launch (or missing/partial copy): fetch the latest scripts so YouTube works immediately. */
export async function ensureScript(): Promise<void> {
  if (
    fs.existsSync(scriptPath('userScript.js')) &&
    fs.existsSync(scriptPath('service.js')) &&
    readVersion()
  ) {
    status.scriptReady = true;
    return;
  }
  let version: string | null = null;
  try {
    version = await latestVersion();
  } catch {
    /* registry unreachable — fall back to the unversioned CDN path */
  }
  try {
    await fetchScripts(version);
  } catch {
    await fetchScripts(null); // unversioned jsDelivr (serves latest)
  }
  if (version) {
    writeVersion(version);
    status.version = version;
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
    await fetchScripts(latest);
    writeVersion(latest);
    status.version = latest;
    status.scriptReady = true;
    onUpdated?.(); // auto-apply: reload an open YouTube view with the new scripts
    return { current, latest, updated: true };
  } finally {
    status.checking = false;
  }
}

export function tizenTubeStatus(): TizenTubeStatus {
  return { ...status, version: status.version ?? readVersion(), scriptReady: fs.existsSync(scriptPath('userScript.js')) };
}

/** Scripts to inject into the YouTube view (Hub parity: userScript.js + service.js). */
export function getTizenTubeScripts(): string[] {
  const scripts: string[] = [];
  for (const name of ['userScript.js', 'service.js']) {
    try {
      const p = scriptPath(name);
      if (fs.existsSync(p)) scripts.push(fs.readFileSync(p, 'utf8'));
    } catch {
      /* skip unreadable bundle */
    }
  }
  return scripts;
}

export function setTizenTubeUpdatedHandler(fn: () => void): void {
  onUpdated = fn;
}

/** Background updater: ensure the scripts exist at startup, then check every 6 h. */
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