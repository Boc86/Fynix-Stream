// EPG source registry + downloader. Sources are verified-live XMLTV feeds
// (epgshare01 rippers + open-epg country files — the same ecosystem Fynix Hub
// uses). Downloads are conditional (ETag / Last-Modified) and cached on disk
// under userData/epg/files; a 304 means "nothing changed, reuse the cache".

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createUnzip } from 'node:zlib';
import { app } from 'electron';

export type EpgSource = {
  id: string;
  label: string;
  url: string;
  /** true when the URL serves gzip (epgshare01); open-epg serves plain XML. */
  gzipped: boolean;
};

// Default set: the four biggest epgshare01 rippers (US/UK/CA/IN cover most of
// the Zilla catalog) + open-epg US/UK as redundancy. Users can toggle any of
// these in Settings → Live TV & EPG.
export const EPG_SOURCES: EpgSource[] = [
  { id: 'share-us', label: 'USA · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz', gzipped: true },
  { id: 'share-uk', label: 'UK · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_UK1.xml.gz', gzipped: true },
  { id: 'share-ca', label: 'Canada · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_CA2.xml.gz', gzipped: true },
  { id: 'share-in', label: 'India · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_IN1.xml.gz', gzipped: true },
  { id: 'share-ar', label: 'Arab World · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_AR1.xml.gz', gzipped: true },
  { id: 'share-de', label: 'Germany · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_DE1.xml.gz', gzipped: true },
  { id: 'share-fr', label: 'France · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_FR1.xml.gz', gzipped: true },
  { id: 'share-it', label: 'Italy · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_IT1.xml.gz', gzipped: true },
  { id: 'share-es', label: 'Spain · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_ES1.xml.gz', gzipped: true },
  { id: 'share-pl', label: 'Poland · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_PL1.xml.gz', gzipped: true },
  { id: 'share-br', label: 'Brazil · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_BR1.xml.gz', gzipped: true },
  { id: 'share-tr', label: 'Türkiye · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_TR1.xml.gz', gzipped: true },
  { id: 'share-nl', label: 'Netherlands · epgshare01', url: 'https://epgshare01.online/epgshare01/epg_ripper_NL1.xml.gz', gzipped: true },
  { id: 'open-us', label: 'USA · open-epg', url: 'https://www.open-epg.com/files/unitedstates.xml', gzipped: false },
  { id: 'open-uk', label: 'UK · open-epg', url: 'https://www.open-epg.com/files/unitedkingdom.xml', gzipped: false },
  { id: 'open-ca', label: 'Canada · open-epg', url: 'https://www.open-epg.com/files/canada.xml', gzipped: false },
  { id: 'open-in', label: 'India · open-epg', url: 'https://www.open-epg.com/files/india.xml', gzipped: false },
  { id: 'open-de', label: 'Germany · open-epg', url: 'https://www.open-epg.com/files/germany.xml', gzipped: false },
  { id: 'open-fr', label: 'France · open-epg', url: 'https://www.open-epg.com/files/france.xml', gzipped: false },
  { id: 'open-it', label: 'Italy · open-epg', url: 'https://www.open-epg.com/files/italy.xml', gzipped: false },
  { id: 'open-es', label: 'Spain · open-epg', url: 'https://www.open-epg.com/files/spain.xml', gzipped: false },
  { id: 'open-au', label: 'Australia · open-epg', url: 'https://www.open-epg.com/files/australia.xml', gzipped: false },
];

export const DEFAULT_EPG_SOURCE_IDS = ['share-us', 'share-uk', 'share-ca', 'share-in', 'open-us', 'open-uk'];

export function epgFilesDir(): string {
  const dir = path.join(app.getPath('userData'), 'epg', 'files');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export type DownloadResult = {
  sourceId: string;
  /** 'ok' = fetched fresh, 'unchanged' = 304 (cache still valid), 'error' = failed. */
  state: 'ok' | 'unchanged' | 'error';
  /** Path to the cached, DECOMPRESSED xml file (when state === 'ok'). */
  file?: string;
  bytes?: number;
  error?: string;
  etag?: string;
  lastModified?: string;
};

const MAX_BYTES = 400 * 1024 * 1024; // refuse anything absurd (open-epg US feed is ~336 MB)
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/**
 * Fetch one source with conditional GET. On 200 the body is streamed to
 * userData/epg/files/<id>.xml (gunzipped when the source is .gz) and the
 * cache validators are returned for the caller to persist. On 304 the existing
 * cache file is reported as 'unchanged'.
 */
export async function downloadSource(
  src: EpgSource,
  validators: { etag?: string; lastModified?: string },
): Promise<DownloadResult> {
  const dir = epgFilesDir();
  const cacheFile = path.join(dir, `${src.id}.xml`);
  const headers: Record<string, string> = { 'User-Agent': UA };
  if (validators.etag) headers['If-None-Match'] = validators.etag;
  if (validators.lastModified) headers['If-Modified-Since'] = validators.lastModified;

  let res: Response;
  try {
    res = await fetch(src.url, { headers, redirect: 'follow' });
  } catch (e) {
    return { sourceId: src.id, state: 'error', error: String((e as Error)?.message ?? e) };
  }
  if (res.status === 304 && fs.existsSync(cacheFile)) {
    return { sourceId: src.id, state: 'unchanged', file: cacheFile };
  }
  if (!res.ok || !res.body) {
    return { sourceId: src.id, state: 'error', error: `HTTP ${res.status}` };
  }

  const tmp = `${cacheFile}.part`;
  try {
    const nodeStream = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream);
    const out = fs.createWriteStream(tmp);
    const source = src.gzipped ? nodeStream.pipe(createUnzip()) : nodeStream;
    await new Promise<void>((resolve, reject) => {
      let bytes = 0;
      source.on('data', (c: Buffer) => {
        bytes += c.length;
        if (bytes > MAX_BYTES) source.destroy(new Error('feed too large'));
      });
      source.pipe(out);
      out.on('finish', () => resolve());
      out.on('error', reject);
      nodeStream.on('error', reject);
    });
    fs.renameSync(tmp, cacheFile);
    return {
      sourceId: src.id,
      state: 'ok',
      file: cacheFile,
      bytes: fs.statSync(cacheFile).size,
      etag: res.headers.get('etag') ?? undefined,
      lastModified: res.headers.get('last-modified') ?? undefined,
    };
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    return { sourceId: src.id, state: 'error', error: String((e as Error)?.message ?? e) };
  }
}