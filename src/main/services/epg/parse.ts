// Streaming XMLTV parser. Feeds run 3–350 MB decompressed (millions of
// <programme> blocks), so we scan incrementally with indexOf (regex over huge
// strings is slower and allocation-heavy), decode entities/CDATA, convert
// XMLTV timestamps ("20261223.210000 +0000") to unix seconds, and batch-insert
// in per-chunk transactions. The read loop is async and yields after every
// chunk so a huge feed never freezes the main process. Committing per chunk
// (instead of one giant transaction) keeps the WAL bounded — a single
// transaction ballooned it past 300 MB on the 336 MB open-us feed — and a
// crash only loses the chunk in flight.

import fsp from 'node:fs/promises';
import type { StatementSync } from 'node:sqlite';
import { getEpgDb } from './db';

export type ParseProgress = (done: number, note: string) => void;
export type ParseResult = { channels: number; programmes: number; seconds: number };

const CHUNK = 4 * 1024 * 1024;
const DESC_MAX = 600;

export async function parseXmltvFile(file: string, onProgress?: ParseProgress): Promise<ParseResult> {
  const t0 = Date.now();
  const db = getEpgDb();
  const insChan = db.prepare(
    'INSERT INTO epg_channels (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name',
  );
  const insProg = db.prepare(
    'INSERT OR REPLACE INTO epg_programmes (channel_id, title, sub_title, descr, start, stop) VALUES (?, ?, ?, ?, ?, ?)',
  );

  const counters = { channels: 0, programmes: 0 };
  // Per-chunk transactions: bounded WAL, fast commits, crash-resilient.
  const commitChunk = async (fn: () => void | Promise<void>): Promise<void> => {
    db.exec('BEGIN');
    try {
      await fn();
      db.exec('COMMIT');
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw e;
    }
  };
  // Rolling buffer: hold back from the start of the last incomplete element.
  let buf = '';
  let pos = 0;
  const fh = await fsp.open(file, 'r');
  const decoder = new TextDecoder('utf-8');
  try {
    const chunk = Buffer.alloc(CHUNK);
    for (;;) {
      const { bytesRead } = await fh.read(chunk, 0, CHUNK, null);
      if (bytesRead === 0) break;
      // stream:true keeps multi-byte chars split across chunk boundaries intact.
      buf += decoder.decode(chunk.subarray(0, bytesRead), { stream: true });
      await commitChunk(async () => {
        pos = await scanBlocks(buf, pos, counters, insChan, insProg, false);
      });
      onProgress?.(counters.programmes, `${counters.programmes.toLocaleString()} programmes…`);
      // Drop the processed prefix so the buffer stays small.
      if (pos > CHUNK) {
        buf = buf.slice(pos);
        pos = 0;
      }
      // Yield to the event loop so IPC/window handling stays responsive.
      await new Promise<void>((r) => setImmediate(r));
    }
    buf += decoder.decode(); // flush any held bytes
    await commitChunk(async () => {
      await scanBlocks(buf, pos, counters, insChan, insProg, true);
    });
  } finally {
    await fh.close();
  }

  onProgress?.(counters.programmes, 'parse complete');
  return { channels: counters.channels, programmes: counters.programmes, seconds: Math.round((Date.now() - t0) / 1000) };
}

type Stmt = StatementSync;

/**
 * Scan `buf` from `pos` for complete <channel>…</channel> / <programme>…</programme>
 * blocks and insert them. Returns the new scan position; an incomplete trailing
 * block is left in the buffer (pos points at its start) unless `eof`.
 */
const PARSE_BATCH = 256;
async function scanBlocks(buf: string, pos: number, c: { channels: number; programmes: number }, insChan: Stmt, insProg: Stmt, eof: boolean): Promise<number> {
  let sinceYield = 0;
  for (;;) {
    const iChan = buf.indexOf('<channel ', pos);
    const iProg = buf.indexOf('<programme ', pos);
    if (iChan === -1 && iProg === -1) return buf.length;
    let start: number;
    let isChan: boolean;
    if (iChan === -1) {
      start = iProg;
      isChan = false;
    } else if (iProg === -1) {
      start = iChan;
      isChan = true;
    } else if (iChan < iProg) {
      start = iChan;
      isChan = true;
    } else {
      start = iProg;
      isChan = false;
    }
    const closeTag = isChan ? '</channel>' : '</programme>';
    const end = buf.indexOf(closeTag, start);
    if (end === -1) {
      if (!eof) return start; // wait for more data
      return buf.length; // truncated tail — drop
    }
    const block = buf.slice(start, end);
    if (isChan) {
      const id = attr(block, 'id');
      if (id) {
        insChan.run(id, firstText(block, 'display-name'));
        c.channels++;
      }
    } else {
      const ch = attr(block, 'channel');
      const st = xmltvTime(attr(block, 'start'));
      const sp = xmltvTime(attr(block, 'stop'));
      if (ch && st && sp && sp > st) {
        // Prefer an English title when the feed is multilingual.
        const title = langText(block, 'title', 'en') ?? textOf(block, 'title');
        const sub = langText(block, 'sub-title', 'en') ?? textOf(block, 'sub-title');
        let desc = langText(block, 'desc', 'en') ?? textOf(block, 'desc');
        if (desc && desc.length > DESC_MAX) desc = desc.slice(0, DESC_MAX);
        insProg.run(ch, title || null, sub || null, desc || null, st, sp);
        c.programmes++;
      }
    }
    pos = end + closeTag.length;
    if (++sinceYield >= PARSE_BATCH) {
      sinceYield = 0;
      await new Promise<void>((r) => setImmediate(r));
    }
  }
}

/** First <tag>…</tag> text content (any lang), CDATA-aware. */
function firstText(block: string, tag: string): string | null {
  return textOf(block, tag);
}

// Attribute/lang regexes are compiled once per distinct name/lang — the old
// per-call `new RegExp` allocated millions of throwaway objects on big feeds.
const attrReCache = new Map<string, RegExp>();
const langReCache = new Map<string, RegExp>();

/** Extract an attribute value from the first tag of an XML block. */
function attr(block: string, name: string): string | null {
  const gt = block.indexOf('>');
  if (gt === -1) return null;
  const head = block.slice(0, gt);
  let re = attrReCache.get(name);
  if (!re) {
    re = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i');
    attrReCache.set(name, re);
  }
  const m = head.match(re);
  return m ? decode(m[1]) : null;
}

/** First <tag>…</tag> text content (any lang), CDATA-aware. */
function textOf(block: string, tag: string): string | null {
  const open = `<${tag}`;
  const i = block.indexOf(open);
  if (i === -1) return null;
  const gt = block.indexOf('>', i);
  if (gt === -1) return null;
  const close = `</${tag}>`;
  const j = block.indexOf(close, gt);
  if (j === -1) return null;
  return decode(stripCdata(block.slice(gt + 1, j)).trim()) || null;
}

/** <tag lang="xx">…</tag> text for a specific language, else null. */
function langText(block: string, tag: string, lang: string): string | null {
  const open = `<${tag}`;
  let i = block.indexOf(open);
  let re = langReCache.get(lang);
  if (!re) {
    re = new RegExp(`lang\\s*=\\s*"${lang}"`, 'i');
    langReCache.set(lang, re);
  }
  while (i !== -1) {
    const gt = block.indexOf('>', i);
    if (gt === -1) return null;
    const head = block.slice(i, gt);
    if (re.test(head)) {
      const close = `</${tag}>`;
      const j = block.indexOf(close, gt);
      if (j === -1) return null;
      return decode(stripCdata(block.slice(gt + 1, j)).trim()) || null;
    }
    i = block.indexOf(open, gt);
  }
  return null;
}

function stripCdata(s: string): string {
  const m = s.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return m ? m[1] : s;
}

function decode(s: string): string {
  if (!s.includes('&')) return s;
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeFromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeFromCode(parseInt(d, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function safeFromCode(n: number): string {
  try {
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  } catch {
    return '';
  }
}

/**
 * XMLTV timestamp → unix seconds. Accepts "20261223.210000 +0000",
 * "20261223210000 +0200", "20261223210000" (assumed UTC), "…Z".
 */
export function xmltvTime(v: string | null): number | null {
  if (!v) return null;
  const m = v.match(/^(\d{8})[.]?(\d{2})?(\d{2})?(\d{2})?\s*([+-]\d{4}|Z)?$/i);
  if (!m) return null;
  const [, d, hh = '00', mm = '00', ss = '00', off] = m;
  const y = +d.slice(0, 4);
  const mo = +d.slice(4, 6);
  const day = +d.slice(6, 8);
  if (!y || !mo || !day) return null;
  let utc = Date.UTC(y, mo - 1, day, +hh, +mm, +ss) / 1000;
  if (off && off !== 'Z') {
    const sign = off[0] === '-' ? -1 : 1;
    const oh = +off.slice(1, 3);
    const om = +off.slice(3, 5);
    utc -= sign * (oh * 3600 + om * 60);
  }
  return utc;
}