import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from '@/app/router';
import {
  getSetting,
  iptvChannels,
  iptvGroups,
  setSetting,
  type IptvChannelRow,
  type IptvGroup,
} from '@/lib/api';

const ROW_H = 48;
const OVERSCAN = 12;

function parseIds(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as unknown[]).filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
}

/**
 * Channel manager: choose which Live TV channels are visible and the order they
 * appear in. Prefs persist to settings (livetvHidden / livetvOrder); LiveTV
 * applies them on its next load. Keyboard: ↑/↓ select, Enter show/hide,
 * Shift+↑/↓ reorder; Escape pops (global focus registry).
 */
export function ChannelManager() {
  const pop = useRouter((s) => s.pop);
  const [all, setAll] = useState<IptvChannelRow[] | null>(null);
  const [groups, setGroups] = useState<IptvGroup[]>([]);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [order, setOrder] = useState<number[]>([]);
  const [group, setGroup] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [sel, setSel] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(640);
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle');
  const listRef = useRef<HTMLDivElement | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void (async () => {
      const [rows, gs, h, o] = await Promise.all([
        iptvChannels({ limit: 20000 }),
        iptvGroups(),
        getSetting('livetvHidden'),
        getSetting('livetvOrder'),
      ]);
      setAll(rows);
      setGroups(gs);
      setHidden(new Set(parseIds(h)));
      setOrder(parseIds(o));
    })();
  }, []);

  useEffect(() => {
    listRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => setViewH(el.clientHeight || 640);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [all]);

  // Effective order: saved positions first, then alphabetical.
  const ordered = useMemo(() => {
    if (!all) return [] as IptvChannelRow[];
    const idx = new Map<number, number>();
    order.forEach((id, i) => idx.set(id, i));
    const max = Number.MAX_SAFE_INTEGER;
    return [...all].sort((a, b) => {
      const pa = idx.has(a.id) ? (idx.get(a.id) as number) : max;
      const pb = idx.has(b.id) ? (idx.get(b.id) as number) : max;
      return pa - pb || a.name.localeCompare(b.name);
    });
  }, [all, order]);

  const filtered = useMemo(() => {
    let list = ordered.filter((c) => (showHidden ? hidden.has(c.id) : !hidden.has(c.id)));
    if (group) list = list.filter((c) => c.group === group);
    const q = query.trim().toLowerCase();
    if (q) list = list.filter((c) => c.name.toLowerCase().includes(q));
    return list;
  }, [ordered, hidden, showHidden, group, query]);

  useEffect(() => {
    setSel((s) => Math.min(s, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  const toggle = useCallback(
    (id: number) => {
      const next = new Set(hidden);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setHidden(next);
      void setSetting('livetvHidden', JSON.stringify([...next]));
      setSaved('saved');
    },
    [hidden],
  );

  const move = useCallback(
    (id: number, dir: -1 | 1) => {
      const ids = filtered.map((c) => c.id);
      const i = ids.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= ids.length) return;
      const swapped = [...ids];
      const tmp = swapped[i] as number;
      swapped[i] = swapped[j] as number;
      swapped[j] = tmp;
      // Refill the slots occupied by the filtered channels with the new
      // sequence; everything else keeps its place. Channels missing from the
      // saved order (e.g. added by a playlist refresh) are appended.
      const base = order.length ? [...order] : (all ?? []).map((c) => c.id);
      const inSet = new Set(swapped);
      const queue = [...swapped];
      const next = base.map((bid) => (inSet.has(bid) ? (queue.shift() as number) : bid));
      while (queue.length) next.push(queue.shift() as number);
      setOrder(next);
      setSaved('saving');
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        void setSetting('livetvOrder', JSON.stringify(next)).then(() => setSaved('saved'));
      }, 400);
    },
    [filtered, order, all],
  );

  const scrollSelIntoView = useCallback((n: number) => {
    const el = listRef.current;
    if (!el) return;
    const top = n * ROW_H;
    const bottom = top + ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, []);

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      if (e.shiftKey) {
        const c = filtered[sel];
        if (c) move(c.id, dir as 1 | -1);
      } else {
        const n = Math.max(0, Math.min(filtered.length - 1, sel + dir));
        setSel(n);
        scrollSelIntoView(n);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const c = filtered[sel];
      if (c) toggle(c.id);
    }
  };

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const end = Math.min(filtered.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);
  const rows = filtered.slice(start, end);

  return (
    <main data-testid="channel-manager">
      <div className="view">
        <div className="cm-head">
          <button className="btn" data-testid="cm-back" onClick={() => pop()}>
            ← Back
          </button>
          <h1>Channels</h1>
          <span className="muted" data-testid="cm-stats">
            {all
              ? `${(all.length - hidden.size).toLocaleString()} visible · ${hidden.size.toLocaleString()} hidden`
              : 'Loading…'}
          </span>
          <span className="muted cm-saved" data-testid="cm-saved">
            {saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'Saved' : ''}
          </span>
        </div>
        <p className="muted cm-hint">
          Enter or double-click: show/hide · Shift+↑/↓ (or the arrow buttons): reorder · changes apply to Live TV
        </p>
        <div className="cm-controls">
          <input
            className="cm-search"
            data-testid="cm-search"
            placeholder="Search channels…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                pop();
              }
            }}
          />
          <button
            className={`chip${showHidden ? ' on' : ''}`}
            data-testid="cm-show-hidden"
            onClick={() => {
              setShowHidden(!showHidden);
              setSel(0);
            }}
          >
            {showHidden ? 'Showing hidden' : 'Showing visible'}
          </button>
        </div>
        <div className="cm-groups" data-testid="cm-groups">
          <button
            className={`chip${group === null ? ' on' : ''}`}
            onClick={() => {
              setGroup(null);
              setSel(0);
            }}
          >
            All
          </button>
          {groups.map((g) => (
            <button
              key={g.group}
              className={`chip${group === g.group ? ' on' : ''}`}
              onClick={() => {
                setGroup(g.group);
                setSel(0);
              }}
            >
              {g.group} <span className="muted">{g.count.toLocaleString()}</span>
            </button>
          ))}
        </div>
        <div
          className="cm-list"
          ref={listRef}
          tabIndex={0}
          data-testid="cm-list"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          onKeyDown={onListKey}
        >
          <div className="cm-canvas" style={{ height: Math.max(filtered.length * ROW_H, 1) }}>
            {rows.map((c, i) => {
              const idx = start + i;
              const isHidden = hidden.has(c.id);
              return (
                <div
                  key={c.id}
                  className={`cm-row${idx === sel ? ' sel' : ''}${isHidden ? ' is-hidden' : ''}`}
                  data-testid={`cm-row-${c.id}`}
                  style={{ top: idx * ROW_H }}
                  onClick={() => setSel(idx)}
                  onDoubleClick={() => toggle(c.id)}
                >
                  <button
                    className={`btn mini cm-eye${isHidden ? ' off' : ''}`}
                    data-testid={`cm-eye-${c.id}`}
                    title={isHidden ? 'Show channel' : 'Hide channel'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(c.id);
                    }}
                  >
                    {isHidden ? 'Show' : 'Hide'}
                  </button>
                  <span className="cm-name">{c.name}</span>
                  <span className="cm-group muted">{c.group}</span>
                  <span className="cm-move">
                    <button
                      className="btn mini"
                      data-testid={`cm-up-${c.id}`}
                      title="Move up"
                      disabled={idx === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        move(c.id, -1);
                      }}
                    >
                      ↑
                    </button>
                    <button
                      className="btn mini"
                      data-testid={`cm-down-${c.id}`}
                      title="Move down"
                      disabled={idx === filtered.length - 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        move(c.id, 1);
                      }}
                    >
                      ↓
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
          {!all ? <p className="muted cm-loading">Loading channels…</p> : null}
        </div>
      </div>
    </main>
  );
}