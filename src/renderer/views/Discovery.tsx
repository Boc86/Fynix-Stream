import { useCallback, useEffect, useState } from 'react';
import { useRouter } from '@/app/router';
import { useFocusItem } from '@/lib/focus';
import { Card, fromMdbTitle } from '@/components/Card';
import { Icon } from '@/components/ui/Icon';
import { tmdbDiscover, tmdbGenres } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import type { MdbTitle, TmdbGenre } from '@shared/types';

const COLS = 6;
const PANEL_COLS = 10;
const DECADES: number[] = [2020, 2010, 2000, 1990, 1980];
const RATINGS: number[] = [6, 7, 8];
const SORTS = [
  { id: 'popularity', label: 'Most popular' },
  { id: 'rating', label: 'Top rated' },
  { id: 'newest', label: 'Newest' },
] as const;
type SortId = (typeof SORTS)[number]['id'];
type PanelId = 'genre' | 'year' | 'rating' | 'sort';

interface Opt {
  value: number | string | null;
  label: string;
}

/** One inline filter option (own component so the focus hook isn't in a map). */
function DzOpt({
  id,
  col,
  label,
  active,
  onClick,
}: {
  id: string;
  col: number;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  const ref = useFocusItem(id, { row: 1, col }, onClick);
  return (
    <button
      ref={ref}
      className={`dz-opt${active ? ' active' : ''}`}
      data-testid={id}
      aria-pressed={active}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

/**
 * Discovery — 7movies-style filter zone. Selecting a filter chip swaps the
 * toolbar for an inline option row (no dropdown dialogs, no blind cycling);
 * picking an option applies it and collapses back. Plus a "Pick one for me"
 * dice button. Data: TMDB /discover (cached per filter combination + media
 * type in the main process).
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
  const [panel, setPanel] = useState<PanelId | null>(null);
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

  const togglePanel = (p: PanelId) => setPanel((cur) => (cur === p ? null : p));
  const pickMovie = useCallback(() => {
    setMediaType('movie');
    setPanel(null);
  }, []);
  const pickTv = useCallback(() => {
    setMediaType('tv');
    setPanel(null);
  }, []);
  const pickOne = useCallback(() => {
    if (!results.length) return;
    const t = results[Math.floor(Math.random() * results.length)];
    push('detail', fromMdbTitle(t));
  }, [results, push]);

  // option rows per open panel
  const options: Opt[] =
    panel === 'genre'
      ? [{ value: null, label: 'All genres' }, ...genres.map((g) => ({ value: g.id, label: g.name }))]
      : panel === 'year'
        ? [{ value: null, label: 'Any year' }, ...DECADES.map((d) => ({ value: d, label: `${d}s` }))]
        : panel === 'rating'
          ? [
              { value: null, label: 'Any rating' },
              ...RATINGS.map((r) => ({ value: r, label: `${r}+` })),
            ]
          : panel === 'sort'
            ? SORTS.map((s) => ({ value: s.id, label: s.label }))
            : [];

  const applyOpt = (opt: Opt) => {
    if (panel === 'genre') setGenreId(opt.value == null ? null : Number(opt.value));
    else if (panel === 'year') setDecade(opt.value == null ? null : Number(opt.value));
    else if (panel === 'rating') setRatingMin(opt.value == null ? null : Number(opt.value));
    else if (panel === 'sort') setSort(opt.value as SortId);
    setPanel(null);
  };
  const isActive = (opt: Opt): boolean =>
    panel === 'genre'
      ? genreId === opt.value
      : panel === 'year'
        ? decade === opt.value
        : panel === 'rating'
          ? ratingMin === opt.value
          : sort === opt.value;

  const movieRef = useFocusItem('dz-type-movie', { row: 0, col: 0 }, pickMovie);
  const tvRef = useFocusItem('dz-type-tv', { row: 0, col: 1 }, pickTv);
  const genreRef = useFocusItem('dz-genre', { row: 0, col: 2 }, () => togglePanel('genre'));
  const yearRef = useFocusItem('dz-year', { row: 0, col: 3 }, () => togglePanel('year'));
  const ratingRef = useFocusItem('dz-rating', { row: 0, col: 4 }, () => togglePanel('rating'));
  const sortRef = useFocusItem('dz-sort', { row: 0, col: 5 }, () => togglePanel('sort'));
  const pickRef = useFocusItem('dz-pick', { row: 0, col: 6 }, pickOne);

  const genreLabel = genreId
    ? (genres.find((g) => g.id === genreId)?.name ?? 'Genre')
    : 'Genre: any';
  const yearLabel = decade ? `${decade}s` : 'Year: any';
  const ratingLabel = ratingMin ? `${ratingMin}+` : 'Rating: any';
  const sortLabel = SORTS.find((s) => s.id === sort)?.label ?? 'Most popular';

  // with the option panel open it owns focus row 1; the grid shifts down
  const gridTop = panel ? 2 : 1;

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
        <button
          ref={genreRef}
          className={`dz-chip${panel === 'genre' ? ' panel-open' : ''}`}
          data-testid="dz-genre"
          aria-expanded={panel === 'genre'}
          onClick={() => togglePanel('genre')}
        >
          <Icon name="funnel" /> {genreLabel}
        </button>
        <button
          ref={yearRef}
          className={`dz-chip${panel === 'year' ? ' panel-open' : ''}`}
          data-testid="dz-year"
          aria-expanded={panel === 'year'}
          onClick={() => togglePanel('year')}
        >
          <Icon name="calendar" /> {yearLabel}
        </button>
        <button
          ref={ratingRef}
          className={`dz-chip${panel === 'rating' ? ' panel-open' : ''}`}
          data-testid="dz-rating"
          aria-expanded={panel === 'rating'}
          onClick={() => togglePanel('rating')}
        >
          <Icon name="star" /> {ratingLabel}
        </button>
        <button
          ref={sortRef}
          className={`dz-chip${panel === 'sort' ? ' panel-open' : ''}`}
          data-testid="dz-sort"
          aria-expanded={panel === 'sort'}
          onClick={() => togglePanel('sort')}
        >
          Sort: {sortLabel}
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
      {panel ? (
        <div className="dz-panel" data-testid="dz-panel">
          {options.map((opt, i) => (
            <DzOpt
              key={`${panel}-${i}`}
              id={`dz-opt-${panel}-${i}`}
              col={i % PANEL_COLS}
              label={opt.label}
              active={isActive(opt)}
              onClick={() => applyOpt(opt)}
            />
          ))}
        </div>
      ) : null}
      <div className={`grid${loading ? ' is-stale' : ''}`} data-testid="dz-grid">
        {results.map((t, i) => (
          <Card
            key={`${t.mediaType}-${t.tmdbId}`}
            id={`dz-r${gridTop + Math.floor(i / COLS)}c${i % COLS}`}
            row={gridTop + Math.floor(i / COLS)}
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