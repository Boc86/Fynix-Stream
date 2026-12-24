import { useCallback, useEffect, useState } from 'react';
import { useRouter } from '@/app/router';
import { useFocusItem } from '@/lib/focus';
import { Card, fromMdbTitle } from '@/components/Card';
import { Icon } from '@/components/ui/Icon';
import { tmdbDiscover, tmdbGenres } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import type { MdbTitle, TmdbGenre } from '@shared/types';

const COLS = 6;
const DECADES: (number | null)[] = [null, 2020, 2010, 2000, 1990, 1980];
const RATINGS: (number | null)[] = [null, 6, 7, 8];
const SORTS = [
  { id: 'popularity', label: 'Most popular' },
  { id: 'rating', label: 'Top rated' },
  { id: 'newest', label: 'Newest' },
] as const;
type SortId = (typeof SORTS)[number]['id'];

function nextIn<T>(list: T[], cur: T): T {
  const i = list.indexOf(cur);
  return list[(i + 1) % list.length] ?? list[0];
}

/**
 * Discovery — 7movies-style filter zone: pill chips (type toggle, genre, year,
 * rating, sort) over a poster grid, plus a "Pick one for me" dice button.
 * Chips cycle their value on select — remote/D-pad native, no mouse dialogs.
 * Data: TMDB /discover (cached per filter combination in the main process).
 */
export function Discovery() {
  const push = useRouter((s) => s.push);
  const epoch = useProfileStore((s) => s.epoch);
  const [mediaType, setMediaType] = useState<'movie' | 'tv'>('movie');
  const [genres, setGenres] = useState<TmdbGenre[]>([]);
  const [genreId, setGenreId] = useState<number | null>(null);
  const [decade, setDecade] = useState<number | null>(null);
  const [ratingMin, setRatingMin] = useState<number | null>(null);
  const [sort, setSort] = useState<SortId>('popularity');
  const [results, setResults] = useState<MdbTitle[]>([]);
  const [loading, setLoading] = useState(true);

  // genre list follows the active type; the genre pick resets on switch
  useEffect(() => {
    let live = true;
    setGenreId(null);
    void tmdbGenres(mediaType).then((g) => {
      if (live) setGenres(g);
    });
    return () => {
      live = false;
    };
  }, [mediaType, epoch]);

  // results for the active filters — the old grid dims (is-stale) while refetching
  useEffect(() => {
    let live = true;
    setLoading(true);
    void tmdbDiscover({ mediaType, genreId, decade, ratingMin, sort }).then((r) => {
      if (!live) return;
      setResults(r);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [mediaType, genreId, decade, ratingMin, sort, epoch]);

  const cycleGenre = useCallback(() => {
    const ids: (number | null)[] = [null, ...genres.map((g) => g.id)];
    setGenreId((cur) => nextIn(ids, cur));
  }, [genres]);
  const cycleYear = useCallback(() => setDecade((cur) => nextIn(DECADES, cur)), []);
  const cycleRating = useCallback(() => setRatingMin((cur) => nextIn(RATINGS, cur)), []);
  const cycleSort = useCallback(() => setSort((cur) => nextIn(SORTS.map((s) => s.id), cur)), []);
  const pickMovie = useCallback(() => setMediaType('movie'), []);
  const pickTv = useCallback(() => setMediaType('tv'), []);
  const pickOne = useCallback(() => {
    if (!results.length) return;
    const t = results[Math.floor(Math.random() * results.length)];
    push('detail', fromMdbTitle(t));
  }, [results, push]);

  const movieRef = useFocusItem('dz-type-movie', { row: 0, col: 0 }, pickMovie);
  const tvRef = useFocusItem('dz-type-tv', { row: 0, col: 1 }, pickTv);
  const genreRef = useFocusItem('dz-genre', { row: 0, col: 2 }, cycleGenre);
  const yearRef = useFocusItem('dz-year', { row: 0, col: 3 }, cycleYear);
  const ratingRef = useFocusItem('dz-rating', { row: 0, col: 4 }, cycleRating);
  const sortRef = useFocusItem('dz-sort', { row: 0, col: 5 }, cycleSort);
  const pickRef = useFocusItem('dz-pick', { row: 0, col: 6 }, pickOne);

  const genreLabel = genreId
    ? (genres.find((g) => g.id === genreId)?.name ?? 'Genre')
    : 'Genre: any';
  const yearLabel = decade ? `${decade}s` : 'Year: any';
  const ratingLabel = ratingMin ? `${ratingMin}+` : 'Rating: any';
  const sortLabel = SORTS.find((s) => s.id === sort)?.label ?? 'Most popular';

  return (
    <main className="view discovery" data-testid="discovery">
      <h1 className="page-title">Discovery</h1>
      <div className="dz-filters" data-testid="dz-filters">
        <span className="dz-type" role="group" aria-label="Movies or TV shows">
          <button
            ref={movieRef}
            className={`dz-chip dz-type-btn${mediaType === 'movie' ? ' active' : ''}`}
            data-testid="dz-type-movie"
            aria-pressed={mediaType === 'movie'}
            onClick={pickMovie}
          >
            Movies
          </button>
          <button
            ref={tvRef}
            className={`dz-chip dz-type-btn${mediaType === 'tv' ? ' active' : ''}`}
            data-testid="dz-type-tv"
            aria-pressed={mediaType === 'tv'}
            onClick={pickTv}
          >
            TV shows
          </button>
        </span>
        <button ref={genreRef} className="dz-chip" data-testid="dz-genre" onClick={cycleGenre}>
          <Icon name="funnel" /> {genreLabel} <Icon name="chevron-down" />
        </button>
        <button ref={yearRef} className="dz-chip" data-testid="dz-year" onClick={cycleYear}>
          <Icon name="calendar" /> {yearLabel} <Icon name="chevron-down" />
        </button>
        <button ref={ratingRef} className="dz-chip" data-testid="dz-rating" onClick={cycleRating}>
          <Icon name="star" /> {ratingLabel} <Icon name="chevron-down" />
        </button>
        <button ref={sortRef} className="dz-chip" data-testid="dz-sort" onClick={cycleSort}>
          Sort: {sortLabel} <Icon name="chevron-down" />
        </button>
        <button
          ref={pickRef}
          className="dz-chip dz-pick"
          data-testid="dz-pick"
          disabled={results.length === 0}
          onClick={pickOne}
        >
          <Icon name="dice" /> Pick one for me
        </button>
      </div>
      <div className={`grid${loading ? ' is-stale' : ''}`} data-testid="dz-grid">
        {results.map((t, i) => (
          <Card
            key={`${t.mediaType}-${t.tmdbId}`}
            id={`dz-r${Math.floor(i / COLS) + 1}c${i % COLS}`}
            row={Math.floor(i / COLS) + 1}
            col={i % COLS}
            target={fromMdbTitle(t)}
            delay={Math.min(i * 30, 330)}
          />
        ))}
      </div>
      {!loading && results.length === 0 ? (
        <p className="muted" data-testid="dz-empty">
          No titles match these filters — try widening them.
        </p>
      ) : null}
    </main>
  );
}