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
  season?: number;
  episode?: number;
}

export function fromMdbTitle(t: MdbTitle): CardTarget {
  return { mediaType: t.mediaType, tmdbId: t.tmdbId, title: t.title, poster: t.poster };
}

export function fromUpNext(u: UpNextItem): CardTarget {
  return {
    mediaType: 'tv',
    tmdbId: u.tmdbId,
    title: u.title,
    poster: u.poster,
    season: u.season ?? undefined,
    episode: u.episode ?? undefined,
  };
}

/** Poster cards are fixed --card-w × --card-h everywhere (zero layout bounce). */
export function Card({
  id,
  row,
  col,
  target,
}: {
  id: string;
  row: number;
  col: number;
  target: CardTarget;
}) {
  const push = useRouter((s) => s.push);
  const open = useCallback(() => push('detail', target), [push, target]);
  const ref = useFocusItem(id, { row, col }, open);
  return (
    <button ref={ref} className="card" data-testid={id} onClick={open} aria-label={target.title}>
      {target.poster ? (
        <img
          src={target.poster}
          alt=""
          loading="lazy"
          className="card-poster"
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      ) : null}
      <span className="card-title">{target.title}</span>
    </button>
  );
}