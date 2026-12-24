import { useCallback } from 'react';
import { useFocusItem } from '@/lib/focus';
import { useRouter } from '@/app/router';
import type { MdbTitle, UpNextItem } from '@shared/types';

/** Everything a poster card needs to open the Detail view. */
export interface CardTarget {
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  poster: string | null;
  /** 16:9 art for landscape cards (backdrop or episode still). */
  backdrop?: string | null;
  season?: number;
  episode?: number;
}

export function fromMdbTitle(t: MdbTitle): CardTarget {
  return { mediaType: t.mediaType, tmdbId: t.tmdbId, title: t.title, poster: t.poster, backdrop: t.backdrop };
}

export function fromUpNext(u: UpNextItem): CardTarget {
  return {
    mediaType: 'tv',
    tmdbId: u.tmdbId,
    title: u.title,
    poster: u.poster,
    backdrop: u.still,
    season: u.season ?? undefined,
    episode: u.episode ?? undefined,
  };
}

/** Poster cards are fixed --card-w × --card-h everywhere (zero layout bounce).
 *  Posters carry no text label (the artwork speaks); a title tile is the
 *  fallback when artwork is missing. `landscape` renders 16:9 backdrop cards
 *  with a title overlay; `delay` staggers the entrance animation. */
export function Card({
  id,
  row,
  col,
  target,
  delay = 0,
  rank,
  landscape = false,
}: {
  id: string;
  row: number;
  col: number;
  target: CardTarget;
  delay?: number;
  rank?: number;
  landscape?: boolean;
}) {
  const push = useRouter((s) => s.push);
  const open = useCallback(() => push('detail', target), [push, target]);
  const ref = useFocusItem(id, { row, col }, open);
  const art = landscape ? (target.backdrop ?? target.poster) : target.poster;
  return (
    <button
      ref={ref}
      className={landscape ? 'card card-landscape' : 'card'}
      data-testid={id}
      onClick={open}
      aria-label={rank ? `#${rank} ${target.title}` : target.title}
      style={delay ? { animationDelay: `${delay}ms` } : undefined}
    >
      {art ? (
        <img
          src={art}
          alt=""
          loading="lazy"
          className="card-poster"
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      ) : (
        <span className="card-title-fallback">{target.title}</span>
      )}
      {landscape ? (
        <span className="card-label">{target.title}</span>
      ) : null}
      {rank ? (
        <span className="card-rank" aria-hidden="true">
          {rank}
        </span>
      ) : null}
    </button>
  );
}