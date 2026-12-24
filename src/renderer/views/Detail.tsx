import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useRouter } from '@/app/router';
import { useFocusItem } from '@/lib/focus';
import {
  profileResumePoints,
  resolveSources,
  resumePoints,
  scrobble,
  titleDetail,
  tmdbDetail,
} from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import { pickBest } from '@/lib/failover';
import { fmtTime } from '@/lib/time';
import type { MdbDetail, ResumePoint, StreamSource } from '@shared/types';

export interface DetailParams {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  poster: string | null;
  season?: number;
  episode?: number;
}

/**
 * Detail: hero (backdrop w/ poster fallback), metadata, TV season/episode
 * steppers, Play / Resume. Sources resolve silently in the background so
 * pressing Play is instant; if none are ready yet, the Player resolves them
 * itself (it shows "Finding sources…" until the first frame). Nothing on this
 * page ever auto-starts playback — the user stays in control.
 */
export function Detail() {
  const top = useRouter((s) => s.stack[s.stack.length - 1]);
  const params = top.params as DetailParams | undefined;
  const push = useRouter((s) => s.push);

  const [detail, setDetail] = useState<MdbDetail | null>(null);
  const [season, setSeason] = useState(params?.season ?? 1);
  const [episode, setEpisode] = useState(params?.episode ?? 1);
  const [resume, setResume] = useState<ResumePoint | null>(null);
  const epoch = useProfileStore((s) => s.epoch);

  const scrobbledStart = useRef(false);
  const sourcesRef = useRef<StreamSource[]>([]);

  const mediaType = params?.mediaType ?? 'movie';
  const tmdbId = params?.tmdbId ?? 0;
  const isTv = mediaType === 'tv';
  const resolveKey = `${mediaType}:${tmdbId}:${isTv ? `${season}x${episode}` : ''}`;

  // metadata + resume point
  useEffect(() => {
    if (!params) return;
    let live = true;
    // MDBList API uses 'show' for TV; app-wide MediaType uses 'tv'
    void titleDetail(mediaType === 'tv' ? 'show' : mediaType, tmdbId)
      .then(async (d) => {
        if (live && d) {
          setDetail(d);
          return;
        }
        // MDBList unavailable → TMDB fallback keeps Detail usable
        if (!live) return;
        const fb = await tmdbDetail(mediaType, tmdbId);
        if (live && fb) setDetail(fb);
      })
      .catch(() => {});
    void Promise.all([resumePoints(), profileResumePoints()]).then(([mdbPoints, profilePts]) => {
      if (!live) return;
      const match = (s: number | null, e: number | null) => !isTv || (s === season && e === episode);
      const merged: ResumePoint[] = [
        ...mdbPoints.filter((p) => p.tmdbId === tmdbId && match(p.season, p.episode)),
        ...profilePts
          .filter((p) => p.tmdbId === tmdbId && match(p.season ?? null, p.episode ?? null))
          .map((p) => ({
            tmdbId: p.tmdbId,
            mediaType: p.mediaType,
            season: p.season ?? null,
            episode: p.episode ?? null,
            positionSec: p.positionSec,
            progressPct: p.progressPct,
            durationSec: null,
          })),
      ];
      const best = merged.sort((a, b) => (b.positionSec ?? 0) - (a.positionSec ?? 0))[0];
      if (best && (best.positionSec ?? 0) > 60) setResume(best);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaType, tmdbId, isTv, season, episode, epoch]);

  // Background source pre-warm — no UI, no auto-play. Results feed Play/Resume
  // so playback starts instantly; the Player re-resolves on its own if this is
  // still empty when the user presses Play.
  useEffect(() => {
    if (!params) return;
    let cancelled = false;
    sourcesRef.current = [];
    const opts = {
      mediaType,
      tmdbId,
      ...(isTv ? { season, episode } : {}),
    };
    resolveSources(opts, (s) => {
      if (cancelled) return;
      if (!sourcesRef.current.some((x) => x.url === s.url)) {
        sourcesRef.current = [...sourcesRef.current, s];
      }
    }).catch(() => {
      /* Player surfaces resolve errors if Play is pressed with nothing ready */
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolveKey]);

  const startPlayback = useCallback(
    (startSec?: number) => {
      if (!params) return;
      const list = sourcesRef.current;
      const best = pickBest(list);
      const index = best ? list.indexOf(best) : 0;
      if (!scrobbledStart.current) {
        scrobbledStart.current = true;
        const pct =
          startSec && resume?.durationSec ? (startSec / resume.durationSec) * 100 : 0;
        void scrobble('start', {
          mediaType,
          tmdbId,
          season: isTv ? season : undefined,
          episode: isTv ? episode : undefined,
          progressPct: Math.round(pct),
        });
      }
      push('player', {
        sources: list,
        index,
        mediaType,
        tmdbId,
        title: detail?.title ?? params.title,
        season: isTv ? season : undefined,
        episode: isTv ? episode : undefined,
        startSec,
        // lets the Player resolve for itself when `list` is still empty
        resolve: { mediaType, tmdbId, ...(isTv ? { season, episode } : {}) },
      });
    },
    [params, mediaType, tmdbId, isTv, season, episode, detail, push, resume],
  );

  const playBest = useCallback(() => startPlayback(), [startPlayback]);
  const resumePlay = useCallback(
    () => startPlayback(resume?.positionSec ?? undefined),
    [startPlayback, resume],
  );

  const inputRef = useFocusItem('detail-play', { row: 0, col: 1 }, playBest);
  const resumeRef = useFocusItem('detail-resume', { row: 0, col: 0 }, resumePlay);
  const seasonDownRef = useFocusItem('detail-season-down', { row: 1, col: 0 }, () =>
    setSeason((s) => Math.max(1, s - 1)),
  );
  const seasonUpRef = useFocusItem('detail-season-up', { row: 1, col: 1 }, () => setSeason((s) => s + 1));
  const episodeDownRef = useFocusItem('detail-episode-down', { row: 1, col: 2 }, () =>
    setEpisode((e) => Math.max(1, e - 1)),
  );
  const episodeUpRef = useFocusItem('detail-episode-up', { row: 1, col: 3 }, () => setEpisode((e) => e + 1));

  if (!params) return null;

  const hero = detail?.backdrop ?? detail?.poster ?? params.poster;
  const title = detail?.title ?? params.title;
  const year = detail?.year ?? null;
  const score = detail?.score ?? null;

  return (
    <main className="detail" data-testid="detail">
      <div className="hero">
        {hero ? (
          <img
            src={hero}
            alt=""
            className={`hero-bg${detail?.backdrop ? '' : ' blurred'}`}
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
        ) : null}
        <div className="hero-scrim" />
        <div className="hero-info">
          <h1>{title}</h1>
          <div className="meta">
            {year ? <span>{year}</span> : null}
            {score != null ? (
              <span className="score">
                <Icon name="star" /> {score.toFixed(1)}
              </span>
            ) : null}
            {detail?.runtime ? <span>{detail.runtime} min</span> : null}
            {detail?.genres?.length ? <span>{detail.genres.join(' · ')}</span> : null}
          </div>
          {detail?.overview ? <p className="overview">{detail.overview}</p> : null}
          <div className="detail-actions">
            {resume && (resume.positionSec ?? 0) > 60 ? (
              <button ref={resumeRef} className="btn primary" data-testid="detail-resume" onClick={resumePlay}>
                Resume from {fmtTime(resume.positionSec)}
              </button>
            ) : null}
            <button
              ref={inputRef}
              className={`btn${resume ? '' : ' primary'}`}
              data-testid="detail-play"
              onClick={playBest}
            >
              Play
            </button>
          </div>
          {isTv ? (
            <div className="stepper-row">
              <span className="stepper-label">Season</span>
              <button ref={seasonDownRef} className="step-btn" data-testid="season-down" onClick={() => setSeason((s) => Math.max(1, s - 1))}>
                ‹
              </button>
              <span className="step-value" data-testid="season-value">{season}</span>
              <button ref={seasonUpRef} className="step-btn" data-testid="season-up" onClick={() => setSeason((s) => s + 1)}>
                ›
              </button>
              <span className="stepper-label">Episode</span>
              <button ref={episodeDownRef} className="step-btn" data-testid="episode-down" onClick={() => setEpisode((e) => Math.max(1, e - 1))}>
                ‹
              </button>
              <span className="step-value" data-testid="episode-value">{episode}</span>
              <button ref={episodeUpRef} className="step-btn" data-testid="episode-up" onClick={() => setEpisode((e) => e + 1)}>
                ›
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}