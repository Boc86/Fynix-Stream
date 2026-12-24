import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { useRouter } from '@/app/router';
import { resolveSources, scrobble, setResumePoint, setWatched } from '@/lib/api';
import { fmtTime } from '@/lib/time';
import { Toast } from '@/components/Toast';
import type { StreamSource } from '@shared/types';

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
  const appliedStart = useRef(false);
  const overlayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedRef = useRef(false);
  const watchedMarked = useRef(false);

  const [sources, setSources] = useState<StreamSource[]>(params?.sources ?? []);
  const [idx, setIdx] = useState(params?.index ?? 0);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false); // first frame rendered for current source
  const [resolving, setResolving] = useState((params?.sources?.length ?? 0) === 0 && !!params?.resolve);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [overlay, setOverlay] = useState(true);
  const [sourceListOpen, setSourceListOpen] = useState(false);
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
      const pct = v && v.duration ? Math.min(100, Math.round((v.currentTime / v.duration) * 100)) : 0;
      if (scrobbledStart.current) {
        void scrobble(pct >= 80 ? 'stop' : 'pause', {
          mediaType: params.mediaType,
          tmdbId: params.tmdbId,
          season: params.season,
          episode: params.episode,
          progressPct: pct,
        });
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

  const switchSource = useCallback(
    (nextIdx: number) => {
      if (nextIdx === idxRef.current) return;
      saveResumeLocal();
      setSourceListOpen(false);
      setIdx(nextIdx);
      showToast(`Switched to ${sources[nextIdx]?.label ?? 'source'}`);
    },
    [saveResumeLocal, sources, showToast],
  );

  // player-scoped keys (arrows seek while the player owns the screen)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const v = videoRef.current;
      if (v?.muted) v.muted = false; // any keypress counts as a user gesture
      switch (e.key) {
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
          setSourceListOpen((o) => !o);
          showOverlay();
          break;
        default:
          showOverlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, seek, showOverlay]);

  useEffect(() => {
    showOverlay(); // initial 4 s visible
  }, [showOverlay]);

  if (!params) return null;

  return (
    <div className="player" data-testid="player">
      <video ref={videoRef} className="player-video" playsInline autoPlay />
      {!started && !sourceListOpen ? (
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
            <button className="ctl" data-testid="ctl-sources" onClick={() => setSourceListOpen((o) => !o)}>
              Sources
            </button>
            <button className="ctl" data-testid="ctl-back" onClick={() => pop()}>
              Back
            </button>
          </div>
        </div>
      </div>
      {sourceListOpen ? (
        <div className="source-switcher" data-testid="source-switcher">
          <div className="row-title">Switch source</div>
          {sources.map((s, i) => (
            <button
              key={s.url}
              className={`source-item${i === idx ? ' active' : ''}`}
              onClick={() => switchSource(i)}
            >
              <span className="source-label">{s.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      <Toast message={toast} />
    </div>
  );
}