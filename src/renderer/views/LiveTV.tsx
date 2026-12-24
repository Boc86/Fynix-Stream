import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Icon } from '@/components/ui/Icon';
import { getFocusRegistry, useFocusItem } from '@/lib/focus';
import {
  epgNowNext,
  getSetting,
  iptvChannels,
  iptvChannel,
  iptvFavorites,
  iptvGroups,
  iptvLastChannel,
  iptvNeighbor,
  iptvStatus,
  iptvToggleFavorite,
  type EpgNowNext,
  type EpgProgramme,
  type IptvChannelRow,
  type IptvGroup,
} from '@/lib/api';

const ROW_H = 56;
const PAGE = 2000; // catalog caps queries; windowed rendering handles the rest
const DEBOUNCE_MS = 250;
const MAX_RETRIES = 3;

/** % progress through a programme, clamped to 0-100. */
function progPct(p: EpgProgramme): number {
  const total = Math.max(1, p.stop - p.start);
  return Math.min(100, Math.max(0, ((Date.now() / 1000 - p.start) / total) * 100));
}
/** Human remaining time, e.g. "1h 12m" / "8m". */
function fmtRemain(stop: number): string {
  const s = Math.max(0, Math.round(stop - Date.now() / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function GroupItem({
  group,
  count,
  row,
  active,
  onPick,
}: {
  group: string;
  count: number;
  row: number;
  active: boolean;
  onPick: () => void;
}) {
  const ref = useFocusItem(`grp-${row}`, { row, col: 0 }, onPick);
  return (
    <button
      ref={ref}
      className="grp-item"
      data-active={active ? 'true' : undefined}
      data-testid={`grp-${group}`}
      onClick={onPick}
    >
      <span>{group}</span>
      <span className="count">{count}</span>
    </button>
  );
}

/**
 * Live TV (plan 2.3/2.4): group pane + windowed channel list (remote D-pad),
 * per-profile favorites, resume last channel, and a fullscreen live player
 * with low-latency hls, auto-retry (3×) then channel-zap failover.
 */
export function LiveTV() {
  const [groups, setGroups] = useState<IptvGroup[]>([]);
  const [group, setGroup] = useState<string | null>(null); // null = All channels
  const [channels, setChannels] = useState<IptvChannelRow[]>([]);
  const [filter, setFilter] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favs, setFavs] = useState<Set<number>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const [status, setStatus] = useState<{ channels: number; lastRefresh: number | null } | null>(null);
  const [live, setLive] = useState<IptvChannelRow | null>(null);
  const [liveBar, setLiveBar] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [epg, setEpg] = useState<Map<number, EpgNowNext>>(() => new Map());
  const [liveProg, setLiveProg] = useState<{ now: EpgProgramme | null; next: EpgProgramme | null } | null>(null);
  const [tick, setTick] = useState(0);
  const [attachTick, setAttachTick] = useState(0);

  const listRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const retriesRef = useRef(0);
  const barTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── data loading ──
  useEffect(() => {
    void iptvGroups().then(setGroups);
    void iptvStatus().then(setStatus);
    void iptvFavorites().then((f) => setFavs(new Set(f)));
  }, []);

  // EPG now/next for the current catalog (chunked IPC; re-polls while open).
  // EPG is optional — if the guide hasn't downloaded yet, rows just show no info.
  useEffect(() => {
    if (channels.length === 0) return;
    let cancelled = false;
    const ids = channels.map((c) => c.id);
    const loadEpg = async () => {
      const out = new Map<number, EpgNowNext>();
      for (let i = 0; i < ids.length; i += 500) {
        try {
          const rows = await epgNowNext(ids.slice(i, i + 500));
          for (const r of rows) out.set(r.channelId, r);
        } catch {
          /* ignore — EPG is best-effort */
        }
      }
      if (!cancelled) setEpg(out);
    };
    void loadEpg();
    const t = setInterval(() => void loadEpg(), 90_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [channels]);

  // now/next for the playing channel + periodic re-render for the progress bar
  useEffect(() => {
    if (!live) {
      setLiveProg(null);
      return;
    }
    let cancelled = false;
    void epgNowNext([live.id])
      .then((rows) => {
        if (!cancelled) setLiveProg(rows[0] ? { now: rows[0].now, next: rows[0].next } : { now: null, next: null });
      })
      .catch(() => {});
    const t = setInterval(() => setTick((x) => x + 1), 20_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.id]);

  const load = useCallback(
    async (g: string | null, q: string, favOnly: boolean) => {
      // Channel-manager prefs (hide/show + custom order), read fresh on every
      // load so edits in Settings apply the next time the list loads.
      let excludeIds: number[] | undefined;
      let orderIds: number[] | undefined;
      try {
        const h = await getSetting('livetvHidden');
        const hArr: unknown = h ? JSON.parse(h) : null;
        if (Array.isArray(hArr) && hArr.length) excludeIds = hArr as number[];
        const o = await getSetting('livetvOrder');
        const oArr: unknown = o ? JSON.parse(o) : null;
        if (Array.isArray(oArr) && oArr.length) orderIds = oArr as number[];
      } catch {
        /* corrupt prefs are ignored — defaults apply */
      }
      const rows = await iptvChannels({
        group: g ?? undefined,
        query: q.trim() || undefined,
        favoritesOnly: favOnly,
        excludeIds,
        orderIds,
        limit: PAGE,
      });
      setChannels(rows);
      setCursor(0);
      setScrollTop(0);
      if (listRef.current) listRef.current.scrollTop = 0;
    },
    [],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(group, filter, favoritesOnly), filter ? DEBOUNCE_MS : 0);
    return () => clearTimeout(t);
  }, [group, filter, favoritesOnly, load]);

  // resume last-watched channel on view open (per profile)
  const resumedRef = useRef(false);
  useEffect(() => {
    if (resumedRef.current) return;
    resumedRef.current = true;
    void (async () => {
      const lastId = await iptvLastChannel();
      if (lastId == null) return;
      const ch = await iptvChannel(lastId);
      if (ch) play(ch);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── live player ──
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2500);
  }, []);

  const stopStream = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    const v = videoRef.current;
    if (v) {
      v.removeAttribute('src');
      v.load();
    }
  }, []);

  const zap = useCallback(
    async (dir: 1 | -1) => {
      if (!live) return;
      const next = await iptvNeighbor(live.id, dir);
      if (next) {
        showToast(dir === 1 ? `Channel up: ${next.name}` : `Channel down: ${next.name}`);
        play(next);
      } else {
        showToast('No more channels in this group');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live, showToast],
  );

  const play = useCallback(
    (ch: IptvChannelRow) => {
      setLive(ch);
      setLiveBar(true);
      retriesRef.current = 0;
      void iptvLastChannel(ch.id); // persist per profile
      if (barTimer.current) clearTimeout(barTimer.current);
      barTimer.current = setTimeout(() => setLiveBar(false), 4000);
      // stream attach happens in the effect below (video ref exists once overlay mounts)
    },
    [],
  );

  // attach stream whenever the live channel changes
  useEffect(() => {
    if (!live) return;
    stopStream();
    const v = videoRef.current;
    if (!v) return;
    const isHls = /\.m3u8($|\?)/i.test(live.url) || live.url.includes('/m3u8');
    const fail = (msg: string) => {
      showToast(msg);
      if (retriesRef.current < MAX_RETRIES) {
        retriesRef.current += 1;
        // bump attachTick to re-run this effect — same id/url would not retrigger it
        setTimeout(() => setAttachTick((x) => x + 1), 1500);
      } else {
        void zap(1); // live sources die often — fail over to next channel
      }
    };
    if (isHls && Hls.isSupported()) {
      const hls = new Hls({ lowLatencyMode: true, enableWorker: true });
      hlsRef.current = hls;
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) fail('Stream error — retrying…');
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else fail('Stream unavailable');
      });
      hls.loadSource(live.url);
      hls.attachMedia(v);
    } else {
      v.src = live.url; // progressive TS/MP4
      v.onerror = () => fail('Stream unavailable');
    }
    v.play().catch(() => {});
    return stopStream;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.id, live?.url, attachTick]);

  const closeLive = useCallback(() => {
    stopStream();
    setLive(null);
  }, [stopStream]);

  // ── list interaction ──
  const onListKey = useCallback(
    (e: React.KeyboardEvent) => {
      const max = channels.length - 1;
      let handled = true;
      switch (e.key) {
        case 'ArrowDown':
          setCursor((c) => Math.min(max, c + 1));
          break;
        case 'ArrowUp':
          setCursor((c) => Math.max(0, c - 1));
          break;
        case 'PageDown':
          setCursor((c) => Math.min(max, c + 10));
          break;
        case 'PageUp':
          setCursor((c) => Math.max(0, c - 10));
          break;
        case 'Enter':
        case 'MediaPlayPause': {
          const ch = channels[cursor];
          if (ch) play(ch);
          break;
        }
        case 'f':
        case 'F': {
          const ch = channels[cursor];
          if (ch) {
            const on = !favs.has(ch.id);
            void iptvToggleFavorite(ch.id, on).then((f) => setFavs(new Set(f)));
          }
          break;
        }
        case '/':
          getFocusRegistry().focus('livetv-filter');
          break;
        default:
          handled = false;
      }
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    [channels, cursor, favs, play],
  );

  // keep cursor row in view
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const top = cursor * ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
  }, [cursor]);

  useEffect(() => {
    const el = listRef.current;
    if (el) setViewH(el.clientHeight || 600);
  }, [channels]);

  const onLiveKey = useCallback(
    (e: React.KeyboardEvent) => {
      let handled = true;
      switch (e.key) {
        case 'Escape':
        case 'Backspace':
        case 'MediaPlayPause':
        case ' ':
          if (e.key === 'Escape' || e.key === 'Backspace') closeLive();
          break;
        case 'ChannelUp':
        case 'PageUp':
          void zap(1);
          break;
        case 'ChannelDown':
        case 'PageDown':
          void zap(-1);
          break;
        default:
          handled = false;
      }
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
        setLiveBar(true);
        if (barTimer.current) clearTimeout(barTimer.current);
        barTimer.current = setTimeout(() => setLiveBar(false), 4000);
      }
    },
    [closeLive, zap],
  );

  const listRefItem = useFocusItem('livetv-list', { row: 0, col: 1 }, () => {
    const ch = channels[cursor];
    if (ch) play(ch);
  });
  const filterRef = useFocusItem('livetv-filter', { row: 0, col: 2 });
  const favRef = useFocusItem('livetv-favs', { row: 0, col: 3 }, () =>
    setFavoritesOnly((f) => !f),
  );

  const progFill = useMemo(() => (liveProg?.now ? progPct(liveProg.now) : 0), [liveProg, tick]);

  // windowed rendering
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 5);
  const end = Math.min(channels.length, start + Math.ceil(viewH / ROW_H) + 10);
  const visible = channels.slice(start, end);

  return (
    <main className="view livetv" data-testid="livetv">
      <aside className="livetv-groups" aria-label="Channel groups">
        <GroupItem
          group="All channels"
          count={status?.channels ?? 0}
          row={0}
          active={group === null}
          onPick={() => setGroup(null)}
        />
        {groups.map((g, i) => (
          <GroupItem
            key={g.group}
            group={g.group}
            count={g.count}
            row={i + 1}
            active={group === g.group}
            onPick={() => setGroup(g.group)}
          />
        ))}
      </aside>
      <section className="livetv-main">
        <div className="livetv-toolbar">
          <input
            ref={filterRef}
            className="livetv-filter"
            data-testid="livetv-filter"
            type="text"
            placeholder="Filter channels…  ( / )"
            value={filter}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape' && filter === '') return;
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                // let the focus registry move between panes
                return;
              }
              e.preventDefault();
            }}
          />
          <button
            ref={favRef}
            className="btn"
            data-testid="livetv-favs-toggle"
            data-active={favoritesOnly ? 'true' : undefined}
            onClick={() => setFavoritesOnly((f) => !f)}
          >
            {favoritesOnly ? 'Favorites' : 'All'}
          </button>
          <span className="livetv-count">
            {channels.length} channel{channels.length === 1 ? '' : 's'}
            {group ? ` in ${group}` : ''}
          </span>
        </div>
        <div
          ref={(el) => {
            listRef.current = el;
            listRefItem(el); // useFocusItem returns a callback ref — register with the focus registry
          }}
          className="livetv-list"
          data-testid="livetv-list"
          tabIndex={-1}
          onKeyDown={onListKey}
          onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
        >
          {channels.length === 0 ? (
            <div className="livetv-empty">
              {status && status.channels === 0
                ? 'Playlists are still downloading — the catalog refreshes in the background (~1 min after first launch).'
                : favoritesOnly
                  ? 'No favorite channels yet — use the star on a channel.'
                  : 'No channels match.'}
            </div>
          ) : (
            <>
              <div style={{ height: start * ROW_H }} />
              {visible.map((ch, i) => {
                const idx = start + i;
                const e = epg.get(ch.id);
                const nowProg = e?.now ?? null;
                const nextProg = e?.next ?? null;
                return (
                  <div
                    key={ch.id}
                    className="ch-row"
                    data-cursor={idx === cursor ? 'true' : undefined}
                    data-testid={`ch-${ch.id}`}
                    style={{ height: ROW_H }}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => play(ch)}
                  >
                    {ch.logo ? (
                      <img className="ch-logo" src={ch.logo} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    ) : (
                      <span className="ch-logo" aria-hidden />
                    )}
                    <span className="ch-text">
                      <span className="ch-name">{ch.name}</span>
                      {nowProg ? (
                        <span className="ch-now" data-testid={`ch-now-${ch.id}`}>
                          <span className="ch-now-dot" aria-hidden />
                          {nowProg.title}
                        </span>
                      ) : nextProg ? (
                        <span className="ch-next">Up next · {nextProg.title}</span>
                      ) : null}
                    </span>
                    <button
                      className={`ch-fav${favs.has(ch.id) ? ' on' : ''}`}
                      aria-label={favs.has(ch.id) ? 'Remove favorite' : 'Add favorite'}
                      onClick={(e) => {
                        e.stopPropagation();
                        const on = !favs.has(ch.id);
                        void iptvToggleFavorite(ch.id, on).then((f) => setFavs(new Set(f)));
                      }}
                    >
                      <Icon name="star" />
                    </button>
                  </div>
                );
              })}
              <div style={{ height: Math.max(0, (channels.length - end) * ROW_H) }} />
            </>
          )}
        </div>
      </section>

      {live ? (
        <div className="live-overlay" data-testid="live-overlay" onKeyDown={onLiveKey} tabIndex={-1} ref={(el) => el?.focus()}>
          <video ref={videoRef} controls={false} autoPlay playsInline />
          <div className={`live-bar${liveBar ? '' : ' hidden'}`}>
            {live.logo ? <img src={live.logo} alt="" referrerPolicy="no-referrer" /> : null}
            <div className="live-id">
              <div className="live-name">{live.name}</div>
              <div className="live-group">{live.group}</div>
            </div>
            {liveProg?.now ? (
              <div className="live-prog">
                <div className="live-prog-title" data-testid="live-prog-title">
                  {liveProg.now.title}
                  {liveProg.now.subTitle ? <span className="live-prog-sub"> · {liveProg.now.subTitle}</span> : null}
                  <span className="live-prog-remain">{fmtRemain(liveProg.now.stop)} left</span>
                </div>
                <div className="live-prog-bar">
                  <div className="live-prog-fill" style={{ width: `${progFill}%` }} />
                </div>
                {liveProg.next ? <div className="live-prog-next">Next · {liveProg.next.title}</div> : null}
              </div>
            ) : null}
          </div>
          <div className="live-status">CH+/CH- zap · Esc back</div>
        </div>
      ) : null}
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  );
}