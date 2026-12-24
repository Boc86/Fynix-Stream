// Local HTTP proxy for IPTV streams (main process only).
//
// Why this exists: IPTV manifests/segments usually redirect to hosts that send
// no CORS headers, and many require channel-specific User-Agent/Referer
// headers that the renderer cannot set (XHR forbids UA/Referer; hls.js
// therefore fails with NETWORK_ERROR on most playlists). The proxy forwards
// requests server-side with the channel's stored headers, rewrites manifest
// URIs so segments/variants stay on the proxy, and adds permissive CORS
// headers so hls.js/the video element can consume the result.
import http from 'node:http';
import { Readable } from 'node:stream';
import { getChannel } from './catalog';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': 'content-length, content-range',
};

let server: http.Server | null = null;
let port = 0;

export function streamProxyPort(): number {
  return port;
}

/** Proxy URL for a channel stream; direct URL fallback when the proxy is down. */
export function streamUrl(channelId: number, url: string): string {
  if (!port || !url) return url;
  return `http://127.0.0.1:${port}/stream?id=${channelId}&u=${encodeURIComponent(url)}`;
}

/** Rewrite every URI in an M3U manifest (URI="…" attrs + plain URI lines) to go via the proxy. */
export function rewriteManifest(text: string, base: string, id: number): string {
  const wrap = (uri: string): string => {
    try {
      return `/stream?id=${id}&u=${encodeURIComponent(new URL(uri, base).toString())}`;
    } catch {
      return uri; // unparseable — leave as-is
    }
  };
  return text
    .split('\n')
    .map((line) => {
      // URI="..." attributes (EXT-X-KEY, EXT-X-MAP, EXT-X-STREAM-INF media, …)
      const out = line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${wrap(uri)}"`);
      const t = out.trim();
      if (!t || t.startsWith('#')) return out;
      return wrap(t); // segment or variant playlist URI line
    })
    .join('\n');
}

export function startStreamProxy(basePort = 7865): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (p: number): void => {
      const s = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${p}`);
        if (req.method === 'OPTIONS') {
          res.writeHead(204, CORS);
          res.end();
          return;
        }
        if (reqUrl.pathname !== '/stream') {
          res.writeHead(404, CORS);
          res.end('not found');
          return;
        }
        const target = reqUrl.searchParams.get('u');
        const id = Number(reqUrl.searchParams.get('id')) || 0;
        if (!target) {
          res.writeHead(400, CORS);
          res.end('missing u');
          return;
        }
        void handle(id, target, req, res);
      });
      s.once('error', () => {
        s.close();
        if (p + 1 <= basePort + 10) tryPort(p + 1);
        else reject(new Error('stream proxy: no free port'));
      });
      s.once('listening', () => {
        server = s;
        port = p;
        resolve(p);
      });
      s.listen(p, '127.0.0.1');
    };
    tryPort(basePort);
  });
}

export function stopStreamProxy(): void {
  server?.close();
  server = null;
  port = 0;
}

// ── offline detection ────────────────────────────────────────────────
// Probe whether a channel's manifest actually resolves; results cached for
// PROBE_TTL so re-scrolling/re-opening is free. LiveTV uses this to dim and
// badge offline channels before the user clicks them.
const probeCache = new Map<string, { alive: boolean; ts: number }>();
const PROBE_TTL = 6 * 3600_000;

export async function probeStreams(
  items: Array<{ id: number; url: string }>,
): Promise<{ alive: number[]; dead: number[] }> {
  const now = Date.now();
  const alive: number[] = [];
  const dead: number[] = [];
  const queue = items.slice(0, 60);
  const worker = async (): Promise<void> => {
    for (;;) {
      const it = queue.shift();
      if (!it) return;
      const hit = probeCache.get(it.url);
      if (hit && now - hit.ts < PROBE_TTL) {
        (hit.alive ? alive : dead).push(it.id);
        continue;
      }
      let ok = false;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        const res = await fetch(streamUrl(it.id, it.url), { signal: ctrl.signal });
        const ct = res.headers.get('content-type') ?? '';
        const head = (await res.text()).slice(0, 64);
        ok =
          res.ok &&
          (head.trimStart().startsWith('#EXTM3U') || /mpegurl|mp2t|video|octet-stream/i.test(ct));
        clearTimeout(timer);
      } catch {
        ok = false;
      }
      probeCache.set(it.url, { alive: ok, ts: now });
      (ok ? alive : dead).push(it.id);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { alive, dead };
}

async function handle(
  id: number,
  target: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const headers: Record<string, string> = { 'user-agent': UA };
  try {
    const ch = getChannel(id);
    if (ch?.headers) Object.assign(headers, ch.headers);
  } catch {
    /* unknown channel — proxy without extra headers */
  }
  const range = req.headers.range;
  if (range) headers.range = range;
  try {
    const up = await fetch(target, { headers, redirect: 'follow' });
    const ct = up.headers.get('content-type') ?? '';
    const finalUrl = up.url || target;
    const isManifest =
      up.ok &&
      (/\.m3u8?($|\?)/i.test(finalUrl) || /mpegurl|m3u/i.test(ct) || /\.m3u8?($|\?)/i.test(target));
    if (isManifest) {
      const text = await up.text();
      // Only rewrite real manifests — error pages (404 HTML etc.) pass through
      // verbatim so hls.js sees the actual failure instead of garbage URIs.
      if (text.trimStart().startsWith('#EXTM3U')) {
        res.writeHead(200, {
          ...CORS,
          'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(rewriteManifest(text, finalUrl, id));
        return;
      }
      res.writeHead(up.status, { ...CORS, 'content-type': ct || 'text/html; charset=utf-8' });
      res.end(text);
      return;
    }
    const out: Record<string, string> = { ...CORS, 'cache-control': 'no-store' };
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = up.headers.get(h);
      if (v) out[h] = v;
    }
    res.writeHead(up.status, out);
    if (up.body) {
      const node = Readable.fromWeb(up.body as Parameters<typeof Readable.fromWeb>[0]);
      node.on('error', () => res.destroy());
      res.on('close', () => node.destroy()); // client gone → cancel upstream
      node.pipe(res);
    } else {
      res.end();
    }
  } catch {
    if (!res.headersSent) res.writeHead(502, CORS);
    res.end('upstream error');
  }
}