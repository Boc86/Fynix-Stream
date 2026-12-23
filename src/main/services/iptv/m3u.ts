// M3U/M3U8 playlist parser (plan task 2.1). Pure function — no I/O, no deps.
// Handles #EXTINF attributes, #EXTVLCOPT and #EXTHTTP header lines, and drops
// URLs that appear without a pending #EXTINF entry.

export type IptvChannel = {
  name: string;
  url: string;
  group: string;
  logo?: string;
  tvgId?: string;
  /** tvg-name attribute — kept for EPG name-fuzzy matching when tvg-id is absent. */
  tvgName?: string;
  /** From #EXTVLCOPT / #EXTHTTP lines — replayed by the main-process proxy on 403. */
  headers?: Record<string, string>;
};

const ATTR_RE = /([\w-]+)="([^"]*)"/g;

export function parseM3u(text: string): IptvChannel[] {
  const out: IptvChannel[] = [];
  let pending: Partial<IptvChannel> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const name = line.split(',').slice(1).join(',').trim();
      const a: Record<string, string> = {};
      for (const m of line.matchAll(ATTR_RE)) a[m[1]] = m[2];
      pending = {
        name: name || a['tvg-name'] || 'Unknown',
        group: a['group-title'] || 'Ungrouped',
        logo: a['tvg-logo'],
        tvgId: a['tvg-id'],
        tvgName: a['tvg-name'],
      };
    } else if (line.startsWith('#EXTVLCOPT')) {
      // real-world form is "#EXTVLCOPT:http-user-agent=..." (colon) or "#EXTVLCOPT http-user-agent=..."
      const [k, ...v] = line.replace(/^#EXTVLCOPT[: ]?/, '').split('=');
      if (k && pending) {
        pending.headers = { ...(pending.headers ?? {}), [k.trim()]: v.join('=') };
      }
    } else if (line.startsWith('#EXTHTTP')) {
      try {
        const j = JSON.parse(line.replace(/^#EXTHTTP[: ]?/, '')) as Record<string, string>;
        if (pending) pending.headers = { ...(pending.headers ?? {}), ...j };
      } catch {
        /* malformed EXTHTTP — ignore, keep the channel playable without headers */
      }
    } else if (!line.startsWith('#')) {
      if (pending) {
        out.push({ ...(pending as IptvChannel), url: line });
        pending = null;
      }
      // URL without a pending #EXTINF → not a channel entry, drop it
    }
  }
  return out;
}