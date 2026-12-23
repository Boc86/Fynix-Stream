import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useRouter } from '@/app/router';
import { useFocusItem } from '@/lib/focus';
import { resolveSources, profileResumePoints, resumePoints, scrobble, titleDetail, tmdbDetail } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import { pickBest } from '@/lib/failover';
import { fmtTime } from '@/lib/time';
import { Toast } from '@/components/Toast';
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
 * Detail: hero (backdrop w/ poster fallback), metadata, TV season/episode steppers,
 * progressive source list (vyla:resolve events), Play / Resume actions.
 * Auto-play picks the best source 8 s after resolution starts unless the user picks.
 */
export function Detail() {
  const top = useRouter((s) => s.stack[s.stack.length - 1]);
  const params = top.params as DetailParams | undefined;
  const push = useRouter((s) => s.push);

  const [detail, setDetail] = useState<MdbDetail | null>(null);
  const [sources, setSources] = useState<StreamSource[]>([]);
  const [resolving, setResolving] = useState(true);
  const [season, setSeason] = useState(params?.season ?? 1);
  const [episode, setEpisode] = useState(params?.episode ?? 1);
  const [resume, setResume] = useState<ResumePoint | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const epoch = useProfileStore((s) => s.epoch);

  const userPicked = useRef(false);
  const autoPlayed = useRef(false);
  const scrobbledStart = useRef(false);
  const sourcesRef = useRef<StreamSource[]>([]);
  useEffect(() => {
    sourcesRef.current = sources;
  }, [sources]);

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

  // progressive source resolution
  useEffect(() => {
    if (!params) return;
    let cancelled = false;
    setSources([]);
    setResolving(true);
    autoPlayed.current = false;
    const opts = {
      mediaType,
      tmdbId,
      ...(isTv ? { season, episode } : {}),
    };
    resolveSources(opts, (s) => {
      if (cancelled) return;
      setSources((prev) => (prev.some((x) => x.url === s.url) ? prev : [...prev, s]));
    })
      .then((all) => {
        if (cancelled) return;
        setSources(all);
        setResolving(false);
      })
      .catch(() => {
        if (cancelled) return;
        setResolving(false);
        setToast('Could not resolve sources — is the backend running?');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolveKey]);

  const startPlayback = useCallback(
    (src: StreamSource, index: number, startSec?: number) => {
      if (!params) return;
      userPicked.current = true;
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
        sources,
        index,
        mediaType,
        tmdbId,
        title: detail?.title ?? params.title,
        season: isTv ? season : undefined,
        episode: isTv ? episode : undefined,
        startSec,
      });
    },
    [params, sources, mediaType, tmdbId, isTv, season, episode, detail, push, resume],
  );

  // auto-play best source 8 s in, unless the user already picked
  useEffect(() => {
    if (!params) return;
    const t = setTimeout(() => {
      if (userPicked.current || autoPlayed.current) return;
      const list = sourcesRef.current;
      if (list.length === 0) return;
      autoPlayed.current = true;
      const best = pickBest(list) ?? list[0];
      startPlayback(best, list.indexOf(best));
    }, 8000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolveKey]);

  const playBest = useCallback(() => {
    const list = sourcesRef.current;
    if (list.length === 0) return;
    const best = pickBest(list) ?? list[0];
    startPlayback(best, list.indexOf(best));
  }, [startPlayback]);

  const resumePlay = useCallback(() => {
    const list = sourcesRef.current;
    if (!resume || list.length === 0) return;
    const best = pickBest(list) ?? list[0];
    startPlayback(best, list.indexOf(best), resume.positionSec ?? undefined);
  }, [resume, startPlayback]);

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
              className="btn"
              data-testid="detail-play"
              onClick={playBest}
              disabled={sources.length === 0}
            >
              {resolving && sources.length === 0 ? 'Finding sources…' : `Play (${sources.length})`}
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
      <section className="sources">
        <div className="row-title">
          Sources{resolving ? ' — finding…' : sources.length > 0 ? ` (${sources.length})` : ''}
        </div>
        <div className="source-list-v">
          {sources.map((s, i) => (
            <SourceItem key={s.url} source={s} row={10 + i} onPick={() => startPlayback(s, i)} />
          ))}
        </div>
        {sources.length === 0 && !resolving ? <p className="muted pad">No sources found.</p> : null}
      </section>
      <Toast message={toast} />
    </main>
  );
}

function SourceItem({
  source,
  row,
  onPick,
}: {
  source: StreamSource;
  row: number;
  onPick: () => void;
}) {
  const ref = useFocusItem(`source-${row}`, { row, col: 0 }, onPick);
  return (
    <button ref={ref} className="source-item" data-testid={`source-${source.key}`} onClick={onPick}>
      <span className="source-label">{source.label}</span>
    </button>
  );
}