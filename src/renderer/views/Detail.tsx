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
  tmdbCredits,
  tmdbDetail,
  tmdbSeason,
  tmdbSeasons,
  tmdbTrailers,
  watchedEpisodes,
  mdblistWatchedEpisodes,
  fanartLogo,
  youtubeOpen,
  type EpisodeInfo,
  type SeasonInfo,
} from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import { pickBest } from '@/lib/failover';
import { fmtTime } from '@/lib/time';
import type { CastMember, MdbDetail, ResumePoint, StreamSource, TrailerInfo } from '@shared/types';

export interface DetailParams {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  poster: string | null;
  season?: number;
  episode?: number;
}

/**
 * Detail: hero (backdrop w/ poster fallback), metadata, Play / Resume, and for
 * TV shows a season-chip + episode-list panel (thumbnails, titles, air dates)
 * replacing the old stepper arrows. Sources resolve silently in the background
 * so pressing Play is instant; if none are ready yet, the Player resolves them
 * itself. Nothing on this page ever auto-starts playback.
 */
export function Detail() {
  const top = useRouter((s) => s.stack[s.stack.length - 1]);
  const params = top.params as DetailParams | undefined;
  const push = useRouter((s) => s.push);

  const [detail, setDetail] = useState<MdbDetail | null>(null);
  const [season, setSeason] = useState(params?.season ?? 1);
  const [episode, setEpisode] = useState(params?.episode ?? 1);
  const [resume, setResume] = useState<ResumePoint | null>(null);
  const [seasons, setSeasons] = useState<SeasonInfo[]>([]);
  const [episodes, setEpisodes] = useState<EpisodeInfo[]>([]);
  const [epLoading, setEpLoading] = useState(false);
  const [watched, setWatched] = useState<Set<string>>(new Set());
  const [logo, setLogo] = useState<string | null>(null);
  const [cast, setCast] = useState<CastMember[]>([]);
  const [trailers, setTrailers] = useState<TrailerInfo[]>([]);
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

  // fanart.tv title logo (best-effort; text title is the fallback)
  useEffect(() => {
    let live = true;
    setLogo(null);
    void fanartLogo(mediaType, tmdbId).then((u) => {
      if (live) setLogo(u);
    });
    return () => {
      live = false;
    };
  }, [mediaType, tmdbId]);

  // cast + trailers (TMDB; both cached main-side, silently ignored on failure)
  useEffect(() => {
    if (!tmdbId) return;
    let live = true;
    setCast([]);
    setTrailers([]);
    void Promise.all([tmdbCredits(mediaType, tmdbId), tmdbTrailers(mediaType, tmdbId)]).then(
      ([c, t]) => {
        if (!live) return;
        setCast(c);
        setTrailers(t);
      },
    );
    return () => {
      live = false;
    };
  }, [mediaType, tmdbId]);

  // season chips (TV) — from TMDB regardless of which detail source succeeded
  useEffect(() => {
    if (!isTv || !tmdbId) return;
    let live = true;
    void tmdbSeasons(tmdbId).then((s) => {
      if (!live) return;
      setSeasons(s);
      // snap to a season that exists if the incoming one is stale
      setSeason((cur) =>
        s.length && !s.some((x) => x.number === cur)
          ? (s.find((x) => x.number > 0)?.number ?? s[0].number)
          : cur,
      );
    });
    return () => {
      live = false;
    };
  }, [isTv, tmdbId]);

  // episode list for the selected season
  useEffect(() => {
    if (!isTv || !tmdbId) return;
    let live = true;
    setEpLoading(true);
    void tmdbSeason(tmdbId, season)
      .then((eps) => {
        if (live) setEpisodes(eps);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setEpLoading(false);
      });
    return () => {
      live = false;
    };
  }, [isTv, tmdbId, season]);

  // watched episodes (badges) — local watch marks UNION MDBList watched
  // episodes (sync/watched); refetch when Detail becomes top again
  useEffect(() => {
    if (!tmdbId) return;
    let live = true;
    void Promise.all([
      watchedEpisodes(tmdbId),
      mdblistWatchedEpisodes().catch(() => []),
    ]).then(([rows, mdb]) => {
      if (!live) return;
      const next = new Set(rows.map((r) => `${r.season}-${r.episode}`));
      for (const m of mdb) if (m.tmdbId === tmdbId) next.add(`${m.season}-${m.episode}`);
      setWatched(next);
    });
    return () => {
      live = false;
    };
  }, [tmdbId, top]);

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
    (startSec?: number, epOverride?: number) => {
      if (!params) return;
      const ep = epOverride ?? episode;
      // A freshly-selected episode hasn't been pre-warmed (sourcesRef still
      // holds the previous episode's list) — hand the Player an empty list plus
      // resolve opts so it fetches this episode's sources itself.
      const list = epOverride !== undefined && epOverride !== episode ? [] : sourcesRef.current;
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
          episode: isTv ? ep : undefined,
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
        episode: isTv ? ep : undefined,
        startSec,
        // lets the Player resolve for itself when `list` is still empty
        resolve: { mediaType, tmdbId, ...(isTv ? { season, episode: ep } : {}) },
      });
    },
    [params, mediaType, tmdbId, isTv, season, episode, detail, push, resume],
  );

  const playBest = useCallback(() => startPlayback(), [startPlayback]);
  const resumePlay = useCallback(
    () => startPlayback(resume?.positionSec ?? undefined),
    [startPlayback, resume],
  );
  // Trailers play in the dedicated YouTube window (TV UA + TizenTube — the
  // same path as the YouTube tab, Hub parity).
  const playTrailer = useCallback(() => {
    const t = trailers[0];
    if (t) void youtubeOpen(`https://www.youtube.com/watch?v=${t.key}`);
  }, [trailers]);

  const inputRef = useFocusItem('detail-play', { row: 0, col: 1 }, playBest);
  const resumeRef = useFocusItem('detail-resume', { row: 0, col: 0 }, resumePlay);
  const trailerRef = useFocusItem('detail-trailer', { row: 0, col: 2 }, playTrailer);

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
          {logo ? (
            <img className="detail-logo" src={logo} alt={title} data-testid="detail-logo" />
          ) : (
            <h1>{title}</h1>
          )}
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
              Play{isTv ? ` · S${season}E${episode}` : ''}
            </button>
            {trailers.length ? (
              <button
                ref={trailerRef}
                className="btn"
                data-testid="detail-trailer"
                onClick={playTrailer}
              >
                <Icon name="play" /> Trailer
              </button>
            ) : null}
          </div>
          {isTv ? (
            <div className="ep-panel">
              <div className="ep-seasons" data-testid="ep-seasons">
                {seasons.map((s, i) => (
                  <SeasonChip
                    key={s.number}
                    s={s}
                    on={season === s.number}
                    row={-(1 + Math.floor(i / 6))}
                    col={i % 6}
                    onPick={() => {
                      setSeason(s.number);
                      setEpisode(1);
                    }}
                  />
                ))}
              </div>
              <div className="ep-list" data-testid="ep-list">
                {epLoading ? (
                  <p className="muted pad">Loading episodes…</p>
                ) : null}
                {episodes.map((ep, i) => (
                  <EpisodeCard
                    key={ep.episode}
                    ep={ep}
                    selected={episode === ep.episode}
                    watched={watched.has(`${season}-${ep.episode}`)}
                    row={10 + i}
                    onSelect={() => {
                      setEpisode(ep.episode);
                      startPlayback(undefined, ep.episode);
                    }}
                  />
                ))}
                {!epLoading && episodes.length === 0 ? (
                  <p className="muted pad">No episode data for this season.</p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {cast.length ? (
        <section className="detail-cast pad">
          <h2 className="row-title">Cast</h2>
          <div className="cast-row" data-testid="cast-row">
            {cast.map((m, i) => (
              <CastCard key={`${m.name}-${i}`} m={m} />
            ))}
          </div>
        </section>
      ) : null}
    </main>
  );
}

/** Cast portrait card (informational — not a focus stop). */
function CastCard({ m }: { m: CastMember }) {
  return (
    <div className="cast-card">
      {m.photo ? (
        <img src={m.photo} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.display = 'none')} />
      ) : (
        <span className="cast-ph">
          <Icon name="user" />
        </span>
      )}
      <span className="cast-name">{m.name}</span>
      {m.character ? <span className="cast-char">{m.character}</span> : null}
    </div>
  );
}

/** Season selector chip (D-pad focusable). */
function SeasonChip({
  s,
  on,
  row,
  col,
  onPick,
}: {
  s: SeasonInfo;
  on: boolean;
  row: number;
  col: number;
  onPick: () => void;
}) {
  const ref = useFocusItem(`ep-season-${s.number}`, { row, col }, onPick);
  return (
    <button
      ref={ref}
      className={`chip${on ? ' on' : ''}`}
      data-testid={`ep-season-${s.number}`}
      onClick={onPick}
    >
      {s.number === 0 ? 'Specials' : `S${s.number}`}
      {s.episodeCount ? <span className="chip-count"> {s.episodeCount}</span> : null}
    </button>
  );
}

/** One episode row: thumbnail + number/title + air date/runtime + overview. */
function EpisodeCard({
  ep,
  selected,
  watched,
  row,
  onSelect,
}: {
  ep: EpisodeInfo;
  selected: boolean;
  watched: boolean;
  row: number;
  onSelect: () => void;
}) {
  const ref = useFocusItem(`ep-${ep.season}-${ep.episode}`, { row, col: 0 }, onSelect);
  return (
    <button
      ref={ref}
      className={`ep-card${selected ? ' sel' : ''}${watched ? ' watched' : ''}`}
      data-testid={`ep-card-${ep.episode}`}
      onClick={onSelect}
    >
      <span className="ep-thumb-wrap">
        {ep.thumb ? (
          <img
            className="ep-thumb"
            src={ep.thumb}
            alt=""
            loading="lazy"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
        ) : (
          <span className="ep-thumb ep-thumb-ph" />
        )}
        {watched ? (
          <span className="ep-watched" data-testid="ep-watched" title="Watched">
            <Icon name="check" />
          </span>
        ) : null}
      </span>
      <span className="ep-info">
        <span className="ep-title">
          E{ep.episode} · {ep.title}
        </span>
        <span className="ep-meta">
          {ep.airDate || 'TBA'}
          {ep.runtime ? ` · ${ep.runtime} min` : ''}
        </span>
        {ep.overview ? <span className="ep-overview">{ep.overview}</span> : null}
      </span>
    </button>
  );
}