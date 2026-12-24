// EPG orchestrator: source download → XMLTV parse → channel matching → query
// API for the renderer. Zero-config: on first run (or when the guide is older
// than 12h) a background refresh kicks off automatically; afterwards it re-runs
// every 12h and on demand from Settings. Progress is pushed to the renderer
// via the onProgress callback (wired to the 'epg:progress' IPC event).

import path from 'node:path';
import { app } from 'electron';
import {
  closeEpgDb,
  epgGetMeta,
  epgSetMeta,
  getEpgDb,
  initEpgDb,
  mappedChannelCount,
  pruneEpg,
  programmeCount,
  type EpgProgramme,
} from './db';
import { buildMatches } from './match';
import { parseXmltvFile } from './parse';
import { DEFAULT_EPG_SOURCE_IDS, EPG_SOURCES, downloadSource, type EpgSource } from './sources';
import { getSetting, setSetting } from '../settings';
import { channelCount } from '../iptv/catalog';

export type EpgProgress = { phase: 'download' | 'parse' | 'match' | 'done' | 'error'; source?: string; message: string };
export type RefreshSummary = { sources: number; programmes: number; mapped: number; seconds: number };

let progressCb: ((p: EpgProgress) => void) | null = null;
let refreshLock: Promise<RefreshSummary> | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let refreshing = false;

const REFRESH_EVERY_MS = 12 * 3600_000;

export function initEpg(onProgress?: (p: EpgProgress) => void): void {
  initEpgDb(path.join(app.getPath('userData'), 'epg', 'epg.db'));
  progressCb = onProgress ?? null;
  // Cache-first: only schedule a startup refresh when the guide is missing or
  // older than the interval — a fresh guide must not re-download hundreds of MB
  // on every launch. The interval timer keeps it fresh while running.
  const last = Number(epgGetMeta('lastRefresh') ?? 0);
  if (!last || Date.now() - last > REFRESH_EVERY_MS) {
    const delay = !last ? 15_000 : 45_000;
    setTimeout(() => {
      refreshEpg().catch((e) => console.error('[epg] background refresh failed (non-fatal):', e));
    }, delay);
  }
  refreshTimer = setInterval(() => {
    refreshEpg().catch(() => {});
  }, REFRESH_EVERY_MS);
  refreshTimer.unref?.();
}

export function stopEpg(): void {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}

export { closeEpgDb };

// ---- source selection (global setting, JSON array of source ids) ----

export function getEnabledSources(): EpgSource[] {
  let ids: string[] = DEFAULT_EPG_SOURCE_IDS;
  try {
    const raw = getSetting('epgSources');
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    /* corrupted setting → defaults */
  }
  const set = new Set(ids);
  return EPG_SOURCES.filter((s) => set.has(s.id));
}

export function setEnabledSources(ids: string[]): void {
  const valid = new Set(EPG_SOURCES.map((s) => s.id));
  setSetting('epgSources', JSON.stringify(ids.filter((i) => valid.has(i))));
}

export function isEpgRefreshing(): boolean {
  return refreshing;
}

// ---- refresh pipeline ----

export async function refreshEpg(): Promise<RefreshSummary> {
  if (refreshLock) return refreshLock; // join the in-flight run
  const p = doRefresh().finally(() => {
    refreshLock = null;
  });
  refreshLock = p;
  return p;
}

async function doRefresh(): Promise<RefreshSummary> {
  const t0 = Date.now();
  refreshing = true;
  const emit = (phase: EpgProgress['phase'], message: string, source?: string) =>
    progressCb?.({ phase, message, source });
  try {
    const sources = getEnabledSources();
    if (sources.length === 0) {
      emit('done', 'No EPG sources enabled — enable some in Settings → Live TV & EPG.');
      return { sources: 0, programmes: 0, mapped: 0, seconds: 0 };
    }
    emit('download', `EPG: refreshing ${sources.length} source(s)…`);
    let ok = 0;
    let parsedProgs = 0;
    const haveData = programmeCount() > 0;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      emit('download', `Downloading ${s.label} (${i + 1}/${sources.length})…`, s.id);
      const dl = await downloadSource(s, {
        etag: epgGetMeta(`etag:${s.id}`) ?? undefined,
        lastModified: epgGetMeta(`lastmod:${s.id}`) ?? undefined,
      });
      if (dl.state === 'error') {
        emit('error', `${s.label}: ${dl.error}`, s.id);
        epgSetMeta(`err:${s.id}`, dl.error ?? 'error');
        continue;
      }
      epgSetMeta(`err:${s.id}`, '');
      if (dl.etag) epgSetMeta(`etag:${s.id}`, dl.etag);
      if (dl.lastModified) epgSetMeta(`lastmod:${s.id}`, dl.lastModified);
      if (!dl.file) continue;
      // 304 + we already parsed this exact file → nothing to do.
      if (dl.state === 'unchanged' && haveData) continue;
      emit('parse', `Parsing ${s.label}…`, s.id);
      const r = await parseXmltvFile(dl.file, (_done, note) => emit('parse', note, s.id));
      ok++;
      parsedProgs += r.programmes;
      emit('parse', `${s.label}: ${r.programmes.toLocaleString()} programmes in ${r.seconds}s`, s.id);
    }
    emit('match', 'Matching channels…');
    const m = await buildMatches();
    const pruned = pruneEpg(Math.floor(Date.now() / 1000));
    epgSetMeta('lastRefresh', String(Date.now()));
    emit(
      'done',
      `EPG ready — ${programmeCount().toLocaleString()} programmes · ${m.mapped.toLocaleString()}/${m.total.toLocaleString()} channels matched` +
        (pruned ? ` · ${pruned.toLocaleString()} stale pruned` : ''),
    );
    return { sources: ok, programmes: parsedProgs, mapped: m.mapped, seconds: Math.round((Date.now() - t0) / 1000) };
  } finally {
    refreshing = false;
  }
}

// ---- query API (renderer) ----

const NOW_NEXT_WINDOW = 6 * 3600; // seconds ahead of "now"

type ProgRow = {
  channelId: number;
  id: number;
  epgChannelId: string;
  title: string | null;
  subTitle: string | null;
  descr: string | null;
  start: number;
  stop: number;
};

function toProg(r: ProgRow): EpgProgramme {
  return {
    id: r.id,
    channelId: r.epgChannelId,
    title: r.title,
    subTitle: r.subTitle,
    descr: r.descr,
    start: r.start,
    stop: r.stop,
  };
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function progRows(db: ReturnType<typeof getEpgDb>, from: number, to: number, channelIds: number[] | null): ProgRow[] {
  const base = `SELECT m.iptv_channel_id AS channelId, p.id, p.channel_id AS epgChannelId,
      p.title, p.sub_title AS subTitle, p.descr, p.start, p.stop
    FROM epg_map m JOIN epg_programmes p ON p.channel_id = m.epg_channel_id
    WHERE p.stop > ? AND p.start < ?`;
  if (!channelIds || channelIds.length === 0) {
    return db.prepare(`${base} ORDER BY m.iptv_channel_id, p.start`).all(from, to) as ProgRow[];
  }
  const rows: ProgRow[] = [];
  for (const c of chunk(channelIds, 800)) {
    rows.push(
      ...(db
        .prepare(`${base} AND m.iptv_channel_id IN (${c.map(() => '?').join(',')}) ORDER BY m.iptv_channel_id, p.start`)
        .all(from, to, ...c) as ProgRow[]),
    );
  }
  return rows;
}

export type EpgNowNext = { channelId: number; now: EpgProgramme | null; next: EpgProgramme | null };

/** What's on right now + what's next, for the given iptv channels (or all mapped). */
export function epgNowNext(channelIds?: number[]): EpgNowNext[] {
  const db = getEpgDb();
  const now = Math.floor(Date.now() / 1000);
  const rows = progRows(db, now, now + NOW_NEXT_WINDOW, channelIds ?? null);
  const byChannel = new Map<number, { now: EpgProgramme | null; next: EpgProgramme | null }>();
  for (const r of rows) {
    const p = toProg(r);
    const slot = byChannel.get(r.channelId) ?? { now: null, next: null };
    if (!slot.now && p.start <= now && p.stop > now) slot.now = p;
    else if (!slot.next && p.start > now) slot.next = p;
    byChannel.set(r.channelId, slot);
  }
  return [...byChannel.entries()].map(([channelId, v]) => ({ channelId, ...v }));
}

/** Timeline grid: channel id → programmes overlapping [from, to). */
export function epgGuide(channelIds: number[], from: number, to: number): Record<number, EpgProgramme[]> {
  const db = getEpgDb();
  const rows = progRows(db, from, to, channelIds);
  const out: Record<number, EpgProgramme[]> = {};
  for (const r of rows) {
    (out[r.channelId] ??= []).push(toProg(r));
  }
  return out;
}

export function epgProgramme(id: number): EpgProgramme | null {
  const r = getEpgDb()
    .prepare('SELECT id, channel_id AS epgChannelId, title, sub_title AS subTitle, descr, start, stop FROM epg_programmes WHERE id = ?')
    .get(id) as ProgRow | undefined;
  return r ? toProg(r) : null;
}

export type EpgSourceStatus = {
  id: string;
  label: string;
  enabled: boolean;
  error: string | null;
  downloaded: boolean;
};
export type EpgStatus = {
  refreshing: boolean;
  lastRefresh: number | null;
  programmes: number;
  mapped: number;
  totalChannels: number;
  sources: EpgSourceStatus[];
};

export function epgStatus(): EpgStatus {
  const enabled = new Set(getEnabledSources().map((s) => s.id));
  return {
    refreshing,
    lastRefresh: Number(epgGetMeta('lastRefresh') ?? 0) || null,
    programmes: programmeCount(),
    mapped: mappedChannelCount(),
    totalChannels: channelCount(),
    sources: EPG_SOURCES.map((s) => ({
      id: s.id,
      label: s.label,
      enabled: enabled.has(s.id),
      error: epgGetMeta(`err:${s.id}`) || null,
      downloaded: Boolean(epgGetMeta(`etag:${s.id}`) || epgGetMeta(`lastmod:${s.id}`)),
    })),
  };
}