// Pure SSE parsing helpers for the Vyla resolve stream — no electron imports so they are
// unit-testable under vitest. The Vyla server sends `data: {json}\n\n` events of types
// meta | source | debug | done | error.

export interface ParsedSse {
  events: Array<Record<string, unknown>>;
  /** Unprocessed tail (a partial line) to prepend to the next chunk. */
  rest: string;
}

export function parseSseBuffer(buf: string): ParsedSse {
  const lines = buf.split('\n');
  const rest = lines.pop() ?? '';
  const events: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    if (!line.startsWith('data: ')) continue;
    try {
      events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
    } catch {
      /* malformed line — skip */
    }
  }
  return { events, rest };
}

export interface StreamSourceOut {
  key: string;
  label: string;
  url: string;
}

/** Map a parsed SSE event to a playable source, or null for non-source events. */
export function toStreamSource(ev: Record<string, unknown> | null | undefined): StreamSourceOut | null {
  if (!ev || ev.type !== 'source') return null;
  const s = ev.source as { source?: string; label?: string; url?: string } | undefined;
  if (!s?.url) return null;
  return { key: s.source || 'source', label: s.label || s.source || 'source', url: s.url };
}