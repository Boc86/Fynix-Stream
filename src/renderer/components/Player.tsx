import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import Hls from 'hls.js';
import { useRouter } from '@/app/router';
import { getSetting, introdbTimes, resolveSources, scrobble, setResumePoint, setWatched, vylaSubtitles } from '@/lib/api';
import { matchLanguage } from '@/lib/language';
import { findSkipSegment } from '@/lib/skip';
import { fmtTime } from '@/lib/time';
import { Toast } from '@/components/Toast';
import { Icon } from '@/components/ui/Icon';
import type { IntrodbSkipTimes, StreamSource, VylaSubtitle } from '@shared/types';

export interface PlayerParams {
  sources: StreamSource[];
  index: number;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  season?: number;
  episode?: number;
  startSec?: number;
  /** Present when Detail couldn't pre-warm anything: the Player resolves itself. */
  resolve?: { mediaType: 'movie' | 'tv'; tmdbId: number; season?: number; episode?: number };
}

const resumeKey = (p: PlayerParams) =>
  `fynix:resume:${p.tmdbId}:${p.mediaType === 'tv' ? `${p.season ?? 0}x${p.episode ?? 0}` : 'm'}`;

function isHlsUrl(url: string): boolean {
  return /\.m3u8($|\?)/i.test(url) || url.includes('/m3u8');
}

/** No first frame within this window → the source is dead weight; skip it. */
const STALL_MS = 15_000;

/**
 * Fullscreen player: hls.js for .m3u8 (native src otherwise), auto-hiding
 * controls, source failover on fatal errors AND stalls (watchdog — dead streams
 * often never fire an error event, they just hang black), self-resolve when
 * opened without sources, resume point persisted (localStorage every 5 s +
 * MDBList scrobble on pause/exit). A center status pill is shown until the
 * first frame renders — never a silent black screen.
 */
export function Player() {
  const top = useRouter((s) => s.stack[s.stack.length - 1]);
  const params = top.params as PlayerParams | undefined;
  const pop = useRouter((s) => s.pop);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const idxRef = useRef(params?.index ?? 0);
  const scrobbledStart = useRef(false);
  const lastScrobbleAt = useRef(0);
  const lastPctRef = useRef(0); // last known-good progress % — survives a broken video element
  const appliedStart = useRef(false);
  const overlayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedRef = useRef(false);
  const watchedMarked = useRef(false);
  const flySelRef = useRef<HTMLButtonElement | null>(null); // highlighted flyout row (scroll-into-view)
  const autoSubDone = useRef(false); // auto-pick the default-language subtitle once per playback
  const skipKeyRef = useRef(''); // TheIntroDB: fetch skip times once per title/episode

  const [sources, setSources] = useState<StreamSource[]>(params?.sources ?? []);
  const [idx, setIdx] = useState(params?.index ?? 0);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false); // first frame rendered for current source
  const [resolving, setResolving] = useState((params?.sources?.length ?? 0) === 0 && !!params?.resolve);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [overlay, setOverlay] = useState(true);
  // 7movies-style OSD (Vyla playback only — Live TV / YouTube have their own UI)
  const [osdOpen, setOsdOpen] = useState(false);
  const [osdSel, setOsdSel] = useState(0);
  const [subs, setSubs] = useState<VylaSubtitle[]>([]);
  const [subUrl, setSubUrl] = useState<string | null>(null); // blob URL of the active track
  const [subIdx, setSubIdx] = useState(-1); // -1 = Off
  const [defaultLanguage, setDefaultLanguage] = useState(''); // preferred subtitle language (Settings)
  const [skipTimes, setSkipTimes] = useState<IntrodbSkipTimes | null>(null); // TheIntroDB segments
  const [activeSkip, setActiveSkip] = useState<{ type: keyof IntrodbSkipTimes; label: string; endSec: number } | null>(null);
  const [aspect, setAspect] = useState('default');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const current = sources[idx];

  useEffect(() => {
    idxRef.current = idx;
  }, [idx]);
  useEffect(() => {
    startedRef.current = started;
  }, [started]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2500);
  }, []);

  const progressPct = useCallback(() => {
    const v = videoRef.current;
    if (!v || !v.duration || !Number.isFinite(v.duration)) return 0;
    return Math.min(100, Math.round((v.currentTime / v.duration) * 100));
  }, []);

  // TV episodes: mark watched once playback reaches 90% (or the video ends)
  const markWatched = useCallback(() => {
    if (watchedMarked.current || !params) return;
    if (params.mediaType !== 'tv' || !params.tmdbId || !params.season || !params.episode) return;
    watchedMarked.current = true;
    void setWatched(params.tmdbId, params.season, params.episode, true);
  }, [params]);

  const saveResumeLocal = useCallback(() => {
    if (!params) return;
    const v = videoRef.current;
    if (!v || !v.currentTime) return;
    try {
      localStorage.setItem(
        resumeKey(params),
        JSON.stringify({ positionSec: Math.floor(v.currentTime), pct: progressPct(), ts: Date.now() }),
      );
      // profiles DB is the primary resume store; localStorage is the fallback
      void setResumePoint({
        tmdbId: params.tmdbId,
        mediaType: params.mediaType,
        season: params.season ?? null,
        episode: params.episode ?? null,
        positionSec: Math.floor(v.currentTime),
        progressPct: progressPct(),
      });
    } catch {
      /* storage unavailable — scrobble path still covers resume */
    }
  }, [params, progressPct]);

  // Self-resolve when opened without sources (Play pressed before the Detail
  // pre-warm finished). Progressive results append; the load effect reacts.
  useEffect(() => {
    if (!params?.resolve || (params.sources?.length ?? 0) > 0) return;
    let cancelled = false;
    const r = params.resolve;
    resolveSources(
      {
        mediaType: r.mediaType,
        tmdbId: r.tmdbId,
        ...(r.season != null ? { season: r.season, episode: r.episode } : {}),
      },
      (s) => {
        if (cancelled) return;
        setSources((prev) => (prev.some((x) => x.url === s.url) ? prev : [...prev, s]));
      },
    )
      .then(() => {
        if (!cancelled) setResolving(false);
      })
      .catch(() => {
        if (!cancelled) {
          setResolving(false);
          setToast('Could not resolve sources — is the backend running?');
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subtitle tracks from Vyla (OSD → Subtitles) — fetched once per title.
  useEffect(() => {
    if (!params?.tmdbId) return;
    let cancelled = false;
    void vylaSubtitles({
      mediaType: params.mediaType,
      tmdbId: params.tmdbId,
      ...(params.season != null ? { season: params.season, episode: params.episode } : {}),
    }).then((s) => {
      if (!cancelled) setSubs(s);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params?.tmdbId, params?.mediaType, params?.season, params?.episode]);

  // Preferred subtitle language (Settings → Playback). Empty = Off.
  useEffect(() => {
    void getSetting('defaultLanguage').then((v) => setDefaultLanguage(v ?? ''));
  }, []);

  // TheIntroDB skip timestamps — fetched once playback has started (duration known).
  useEffect(() => {
    if (!started || !params || duration <= 0) return;
    const key = `${params.mediaType}:${params.tmdbId}:${params.season ?? 0}:${params.episode ?? 0}`;
    if (skipKeyRef.current === key) return;
    skipKeyRef.current = key;
    setSkipTimes(null);
    let on = true;
    void introdbTimes({
      mediaType: params.mediaType,
      tmdbId: params.tmdbId,
      season: params.season,
      episode: params.episode,
      durationMs: Math.round(duration * 1000),
    }).then((t) => {
      if (on) setSkipTimes(t);
    });
    return () => {
      on = false;
    };
  }, [started, duration, params?.tmdbId, params?.mediaType, params?.season, params?.episode]);

  // Active skip segment: whichever intro/recap/credits/preview window holds the playhead.
  useEffect(() => {
    const found = skipTimes ? findSkipSegment(skipTimes, position * 1000, duration * 1000) : null;
    setActiveSkip((cur) => {
      if (!found) return cur === null ? cur : null;
      if (cur && cur.type === found.type && cur.endSec === found.endSec) return cur;
      return found;
    });
  }, [skipTimes, position, duration]);

  /** SRT → WebVTT (timestamp commas → dots; header added). */
  const srtToVtt = (srt: string): string =>
    `WEBVTT\n\n${srt.replace(/\r+/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;

  /** Pick a subtitle track (index into `subs`, -1 = Off). Fetch → VTT → blob <track>. */
  const selectSub = useCallback(
    async (i: number) => {
      setSubIdx(i);
      if (i < 0) {
        setSubUrl((u) => {
          if (u) URL.revokeObjectURL(u);
          return null;
        });
        return;
      }
      const s = subs[i];
      if (!s) return;
      try {
        const res = await fetch(s.file);
        if (!res.ok) throw new Error(`subtitle fetch ${res.status}`);
        const text = await res.text();
        const vtt = s.type === 'vtt' || /^WEBVTT/i.test(text.slice(0, 200)) ? text : srtToVtt(text);
        const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
        setSubUrl((u) => {
          if (u) URL.revokeObjectURL(u);
          return url;
        });
      } catch {
        showToast('Subtitle download failed');
      }
    },
    [subs, showToast],
  );

  // Default-language auto-select: when tracks land and nothing is showing yet,
  // turn on the first subtitle matching the user's preferred language (once).
  useEffect(() => {
    if (autoSubDone.current || !defaultLanguage || subIdx !== -1 || subs.length === 0) return;
    const match = subs.findIndex((s) => matchLanguage(defaultLanguage, s.label));
    if (match >= 0) {
      autoSubDone.current = true;
      void selectSub(match);
    }
  }, [subs, defaultLanguage, subIdx, selectSub]);

  // apply the active subtitle track to the video element
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    for (const t of Array.from(v.textTracks)) t.mode = subUrl ? 'showing' : 'disabled';
  }, [subUrl, idx]);

  const failover = useCallback(() => {
    const next = idxRef.current + 1;
    if (next < sources.length) {
      setIdx(next);
      showToast(`Switched to ${sources[next].label}`);
    } else {
      showToast(sources.length ? 'No playable sources' : 'No sources found');
      setTimeout(() => pop(), 1600);
    }
  }, [sources, showToast, pop]);
  const failoverRef = useRef(failover);
  useEffect(() => {
    failoverRef.current = failover;
  }, [failover]);

  // (re)load the current source whenever it changes (idx switch, or the first
  // source arriving via resolve). Appends beyond idx don't retrigger.
  useEffect(() => {
    const video = videoRef.current;
    const src = current;
    if (!video || !src || !params) return;
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    video.removeAttribute('src');
    video.load();
    appliedStart.current = false;
    setStarted(false);
    startedRef.current = false;

    const tryPlay = () => {
      video.play().catch(() => {
        // Autoplay blocked → retry muted (generally allowed). Overlay stays up
        // until the first frame, and any keypress unmutes.
        video.muted = true;
        video.play().catch(() => setOverlay(true));
      });
    };
    if (isHlsUrl(src.url) && Hls.isSupported()) {
      const hls = new Hls({ lowLatencyMode: false, enableWorker: true });
      hlsRef.current = hls;
      hls.loadSource(src.url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, tryPlay);
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) failoverRef.current();
      });
    } else {
      video.src = src.url;
      tryPlay();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  // Stall watchdog: no first frame within STALL_MS → next source. Dead streams
  // frequently never fire an error event; without this they hang black forever.
  useEffect(() => {
    if (started || !current || resolving) return;
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
    watchdogRef.current = setTimeout(() => failoverRef.current(), STALL_MS);
    return () => {
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
    };
  }, [started, current, resolving]);

  // video element events
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !params) return;
    const onTime = () => {
      setPosition(video.currentTime);
      if (Number.isFinite(video.duration)) setDuration(video.duration);
      if (Number.isFinite(video.duration) && video.duration > 0) {
        lastPctRef.current = Math.min(100, Math.round((video.currentTime / video.duration) * 100));
      }
      if (video.duration && video.currentTime / video.duration >= 0.9) markWatched();
    };
    const onEnded = () => markWatched();
    const onPlay = () => setPlaying(true);
    const onPlaying = () => {
      setPlaying(true);
      setStarted(true);
    };
    const onPause = () => {
      setPlaying(false);
      saveResumeLocal();
      if (params && scrobbledStart.current) {
        void scrobble('pause', {
          mediaType: params.mediaType,
          tmdbId: params.tmdbId,
          season: params.season,
          episode: params.episode,
          progressPct: progressPct(),
        });
        lastScrobbleAt.current = Date.now();
      }
    };
    const onLoaded = () => {
      if (!appliedStart.current && params.startSec && params.startSec > 5) {
        appliedStart.current = true;
        video.currentTime = params.startSec;
      }
    };
    const onErr = () => failoverRef.current();
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('play', onPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('error', onErr);
    video.addEventListener('ended', onEnded);
    return () => {
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onErr);
      video.removeEventListener('ended', onEnded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params?.tmdbId, idx]);

  // scrobble start (first frame) + periodic resume persistence
  useEffect(() => {
    if (!params) return;
    const startTimer = setInterval(() => {
      const v = videoRef.current;
      if (!v || v.paused || !scrobbledStart.current) return;
      saveResumeLocal(); // localStorage mirror every 5 s
      if (Date.now() - lastScrobbleAt.current > 30_000) {
        lastScrobbleAt.current = Date.now();
        void scrobble('pause', {
          mediaType: params.mediaType,
          tmdbId: params.tmdbId,
          season: params.season,
          episode: params.episode,
          progressPct: progressPct(),
        });
      }
    }, 5000);
    return () => clearInterval(startTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params?.tmdbId, idx]);

  // unmount: tear down hls + persist resume (stop at ≥80 %, else pause point)
  useEffect(() => {
    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (toastTimer.current) clearTimeout(toastTimer.current);
      if (overlayTimer.current) clearTimeout(overlayTimer.current);
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
      if (!params) return;
      saveResumeLocal();
      const v = videoRef.current;
      // Prefer the last known-good %: a mid-playback failure can leave the video
      // element reporting NaN/0, which must not overwrite real progress.
      const livePct =
        v && Number.isFinite(v.duration) && v.duration > 0
          ? Math.min(100, Math.round((v.currentTime / v.duration) * 100))
          : 0;
      const pct = lastPctRef.current > 0 ? lastPctRef.current : livePct;
      if (scrobbledStart.current) {
        // terminal: clears the local open-session row even on the <80% 'pause' path.
        void scrobble(
          pct >= 80 ? 'stop' : 'pause',
          {
            mediaType: params.mediaType,
            tmdbId: params.tmdbId,
            season: params.season,
            episode: params.episode,
            progressPct: pct,
          },
          { terminal: true },
        );
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showOverlay = useCallback(() => {
    setOverlay(true);
    if (overlayTimer.current) clearTimeout(overlayTimer.current);
    overlayTimer.current = setTimeout(() => {
      // keep controls visible while nothing is actually playing
      if (startedRef.current && !videoRef.current?.muted) setOverlay(false);
    }, 4000);
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.muted) v.muted = false;
    if (v.paused) {
      if (!scrobbledStart.current && params) {
        scrobbledStart.current = true;
        void scrobble('start', {
          mediaType: params.mediaType,
          tmdbId: params.tmdbId,
          season: params.season,
          episode: params.episode,
          progressPct: progressPct(),
        });
      }
      v.play().catch(() => {});
    } else {
      v.pause();
    }
    showOverlay();
  }, [params, progressPct, showOverlay]);

  const seek = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + delta));
      showOverlay();
    },
    [showOverlay],
  );

  /** Jump to the end of the active skip segment (TheIntroDB prompt). */
  const skipTo = useCallback(
    (endSec: number) => {
      const v = videoRef.current;
      if (!v) return;
      v.currentTime = Math.max(0, Math.min(v.duration || Infinity, endSec));
      setActiveSkip(null);
      showOverlay();
    },
    [showOverlay],
  );

  const switchSource = useCallback(
    (nextIdx: number) => {
      if (nextIdx === idxRef.current) return;
      saveResumeLocal();
      setIdx(nextIdx);
      showToast(`Switched to ${sources[nextIdx]?.label ?? 'source'}`);
    },
    [saveResumeLocal, sources, showToast],
  );

  // ── OSD model (TV-style: compact section menu + flyout dropdowns) ──
  type OsdOption = { label: string; active: boolean; onPick: () => void };
  type OsdSection = { id: string; label: string; value: string; options: OsdOption[] };

  const [osdSection, setOsdSection] = useState<string | null>(null); // open flyout id
  const [flySel, setFlySel] = useState(0); // selection inside the open flyout

  const osdSections = useMemo<OsdSection[]>(() => {
    // AUDIO — Vyla source labels that identify audio variants (dub/sub/language).
    // Vyla has no separate audio-track API; dub/sub variants arrive as sources.
    const audioOpts = sources
      .map((s, i) => ({ s, i }))
      .filter(({ s }) =>
        /dub|sub\b|eng|multi|latino|jpn|japan|espa|spanish|ital|french|german|audio/i.test(s.label),
      );
    const audioOptions: OsdOption[] = audioOpts.length
      ? audioOpts.map(({ s, i }) => ({ label: s.label, active: i === idx, onPick: () => switchSource(i) }))
      : [{ label: 'Default (source audio)', active: true, onPick: () => {} }];
    // SUBTITLES — from Vyla
    const subOptions: OsdOption[] = [
      { label: 'Off', active: subIdx === -1, onPick: () => void selectSub(-1) },
      ...subs.map((s, i) => ({ label: s.label, active: subIdx === i, onPick: () => void selectSub(i) })),
    ];
    // SOURCES — every resolved Vyla source
    const sourceOptions: OsdOption[] = sources.map((s, i) => ({
      label: s.label,
      active: i === idx,
      onPick: () => switchSource(i),
    }));
    // ASPECT RATIO
    const aspectOptions: OsdOption[] = (
      [
        ['default', 'Default'],
        ['fill', 'Fill'],
        ['16x9', '16:9'],
        ['4x3', '4:3'],
      ] as [string, string][]
    ).map(([k, label]) => ({ label, active: aspect === k, onPick: () => setAspect(k) }));
    const valueOf = (opts: OsdOption[]) => opts.find((o) => o.active)?.label ?? '—';
    return [
      { id: 'audio', label: 'Audio', value: valueOf(audioOptions), options: audioOptions },
      { id: 'subs', label: 'Subtitles', value: valueOf(subOptions), options: subOptions },
      { id: 'sources', label: 'Sources', value: valueOf(sourceOptions), options: sourceOptions },
      { id: 'aspect', label: 'Aspect ratio', value: valueOf(aspectOptions), options: aspectOptions },
    ];
  }, [sources, idx, subs, subIdx, aspect, switchSource, selectSub]);

  const openSection = osdSection ? (osdSections.find((s) => s.id === osdSection) ?? null) : null;

  // Keep the highlighted flyout row in view. The D-pad moves `flySel` (the
  // global key handler swallows arrows for navigation), so when a section has
  // more options than fit the 62vh flyout the selection would otherwise slide
  // off-screen — scroll the selected row into view on every move.
  useEffect(() => {
    flySelRef.current?.scrollIntoView({ block: 'nearest' });
  }, [flySel, osdSection]);

  /** D-pad navigation: menu rows when the flyout is closed, options when open. */
  const moveOsdSel = useCallback(
    (delta: number) => {
      if (osdSection) {
        const sec = osdSections.find((s) => s.id === osdSection);
        const n = sec?.options.length ?? 0;
        if (!n) return;
        setFlySel((s) => (s + delta + n) % n);
      } else {
        setOsdSel((s) => (s + delta + osdSections.length) % osdSections.length);
      }
    },
    [osdSection, osdSections],
  );

  /** Enter/OK: open the highlighted section, or apply the highlighted option. */
  const pickOsd = useCallback(() => {
    if (osdSection) {
      const sec = osdSections.find((s) => s.id === osdSection);
      sec?.options[flySel]?.onPick();
      setOsdSection(null); // apply → back to the menu
      return;
    }
    const sec = osdSections[osdSel];
    if (!sec) return;
    setOsdSection(sec.id);
    setFlySel(Math.max(0, sec.options.findIndex((o) => o.active)));
  }, [osdSection, osdSections, osdSel, flySel]);

  /** Back/Escape: close the flyout first, then the whole OSD. */
  const osdBack = useCallback(() => {
    if (osdSection) {
      setOsdSection(null);
      return;
    }
    setOsdOpen(false);
    showOverlay();
  }, [osdSection, showOverlay]);

  const openOsd = useCallback(() => {
    setOsdSel(0);
    setOsdSection(null);
    setOsdOpen(true);
    showOverlay();
  }, [showOverlay]);

  /** Aspect-ratio modes apply to the video element (default = letterbox). */
  const aspectStyle = useMemo<CSSProperties>(() => {
    if (aspect === 'fill') return { objectFit: 'fill' };
    if (aspect === '16x9' || aspect === '4x3')
      return {
        display: 'block',
        width: 'auto',
        height: '100%',
        margin: '0 auto',
        aspectRatio: aspect === '16x9' ? '16 / 9' : '4 / 3',
        objectFit: 'cover',
      };
    return { objectFit: 'contain' };
  }, [aspect]);

  // player-scoped keys — CAPTURE phase so the open OSD can swallow keys before
  // the global focus/back handlers (arrows/back) ever see them
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const v = videoRef.current;
      if (v?.muted) v.muted = false; // any keypress counts as a user gesture
      if (osdOpen) {
        switch (e.key) {
          case 'ArrowDown':
            e.preventDefault();
            e.stopPropagation();
            moveOsdSel(1);
            return;
          case 'ArrowUp':
            e.preventDefault();
            e.stopPropagation();
            moveOsdSel(-1);
            return;
          case 'Enter':
          case 'MediaPlayPause':
          case 'ArrowRight':
            e.preventDefault();
            e.stopPropagation();
            pickOsd(); // open section / apply option — never seek while the OSD is up
            return;
          case 'ArrowLeft':
          case 'Menu':
          case 'ContextMenuItem':
          case 'Escape':
            e.preventDefault();
            e.stopPropagation();
            osdBack(); // flyout → menu → close
            return;
          case ' ':
            e.preventDefault();
            e.stopPropagation();
            togglePlay();
            return;
          default:
            e.stopPropagation(); // swallow everything else while the OSD is open
            return;
        }
      }
      // TheIntroDB skip prompt is up: OK / Enter / Return / Select jumps to the segment end.
      if (activeSkip && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        skipTo(activeSkip.endSec);
        return;
      }
      switch (e.key) {
        case 'Enter':
          e.preventDefault();
          openOsd(); // OK/Enter surfaces the OSD; keys then navigate it
          break;
        case ' ':
        case 'MediaPlayPause':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowRight':
        case 'MediaFastForward':
          e.preventDefault();
          seek(10);
          break;
        case 'ArrowLeft':
        case 'MediaRewind':
          e.preventDefault();
          seek(-10);
          break;
        case 'MediaPlay':
          e.preventDefault();
          if (v) {
            v.play().catch(() => {});
            showOverlay();
          }
          break;
        case 'MediaPause':
        case 'MediaStop':
          e.preventDefault();
          if (v && !v.paused) v.pause(); // pause event persists resume + scrobbles
          showOverlay();
          break;
        case 'ArrowUp':
          if (v) {
            e.preventDefault();
            v.volume = Math.min(1, v.volume + 0.05);
            showOverlay();
          }
          break;
        case 'ArrowDown':
          if (v) {
            e.preventDefault();
            v.volume = Math.max(0, v.volume - 0.05);
            showOverlay();
          }
          break;
        case 'Menu':
        case 'ContextMenuItem':
          e.preventDefault();
          openOsd();
          break;
        default:
          showOverlay();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [togglePlay, seek, showOverlay, osdOpen, moveOsdSel, pickOsd, osdBack, openOsd, activeSkip, skipTo]);

  useEffect(() => {
    showOverlay(); // initial 4 s visible
  }, [showOverlay]);

  if (!params) return null;

  return (
    <div className="player" data-testid="player">
      <video ref={videoRef} className="player-video" playsInline autoPlay style={aspectStyle}>
        {subUrl ? (
          <track kind="subtitles" src={subUrl} srcLang="en" label="Subtitles" default />
        ) : null}
      </video>
      {!started && !osdOpen ? (
        <div className="player-status" data-testid="player-status">
          {resolving
            ? 'Finding sources…'
            : sources.length === 0
              ? 'No sources found — press Back'
              : 'Loading…'}
        </div>
      ) : null}
      <div className={`player-overlay${overlay ? '' : ' hidden'}`} data-testid="player-overlay">
        <div className="player-top">
          <span className="player-title">
            {params.title}
            {params.mediaType === 'tv' && params.season
              ? ` — S${params.season}E${params.episode ?? 1}`
              : ''}
          </span>
          <span className="player-source" data-testid="player-source">
            {current?.label ?? '—'}
          </span>
        </div>
        <div className="player-bottom">
          <span className="player-time" data-testid="player-time">
            {fmtTime(position)} / {duration ? fmtTime(duration) : '--:--'}
          </span>
          <div className="player-controls">
            <button className="ctl" data-testid="ctl-rw" onClick={() => seek(-10)}>
              −10s
            </button>
            <button className="ctl primary" data-testid="ctl-play" onClick={togglePlay}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <button className="ctl" data-testid="ctl-ff" onClick={() => seek(10)}>
              +10s
            </button>
            <button className="ctl" data-testid="ctl-osd" onClick={openOsd}>
              Options
            </button>
            <button className="ctl" data-testid="ctl-back" onClick={() => pop()}>
              Back
            </button>
          </div>
        </div>
      </div>
      {osdOpen ? (
        <div className="osd" data-testid="osd">
          {osdSections.map((sec, i) => (
            <button
              key={sec.id}
              className={`osd-section${i === osdSel && !osdSection ? ' sel' : ''}${
                osdSection === sec.id ? ' open' : ''
              }`}
              data-testid={`osd-sec-${sec.id}`}
              onClick={() => {
                setOsdSel(i);
                setOsdSection(sec.id);
                setFlySel(Math.max(0, sec.options.findIndex((o) => o.active)));
              }}
            >
              <span className="osd-section-label">{sec.label}</span>
              <span className="osd-section-value">{sec.value}</span>
              <Icon name="chevron-right" />
            </button>
          ))}
        </div>
      ) : null}
      {osdOpen && openSection ? (
        <div className="osd-flyout" data-testid="osd-flyout">
          <div className="osd-flyout-header">
            <Icon name="chevron-left" /> {openSection.label}
          </div>
          {openSection.options.map((opt, i) => (
            <button
              key={`${openSection.id}-${i}`}
              ref={flySel === i ? flySelRef : undefined}
              className={`osd-option${opt.active ? ' active' : ''}${flySel === i ? ' sel' : ''}`}
              data-testid={`osd-opt-${openSection.id}`}
              onClick={() => {
                setFlySel(i);
                opt.onPick();
                setOsdSection(null);
              }}
            >
              {opt.active ? <Icon name="check" /> : <span className="osd-dot" />}
              <span className="osd-label">{opt.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {activeSkip && !osdOpen ? (
        <button className="skip-prompt" data-testid="skip-prompt" onClick={() => skipTo(activeSkip.endSec)}>
          {activeSkip.label}
          <span className="skip-prompt-key" data-testid="skip-prompt-key">
            OK
          </span>
        </button>
      ) : null}
      <Toast message={toast} />
    </div>
  );
}