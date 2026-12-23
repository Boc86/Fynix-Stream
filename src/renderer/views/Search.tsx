import { useCallback, useEffect, useState } from 'react';
import { getFocusRegistry, useFocusItem } from '@/lib/focus';
import { Card, fromMdbTitle } from '@/components/Card';
import { searchTitles, tmdbSearch } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import type { MdbTitle } from '@shared/types';

const DEBOUNCE_MS = 250;
const COLS = 6;

/** Search: auto-focused input, 250 ms debounce, movie/show toggle, results grid. */
export function Search() {
  const [q, setQ] = useState('');
  const [mediaType, setMediaType] = useState<'movie' | 'show'>('movie');
  const [results, setResults] = useState<MdbTitle[]>([]);
  const [searching, setSearching] = useState(false);
  const [ran, setRan] = useState(false);
  const epoch = useProfileStore((s) => s.epoch);

  useEffect(() => {
    getFocusRegistry().focus('search-input');
  }, []);

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setResults([]);
      setSearching(false);
      setRan(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      void (async () => {
        let r: MdbTitle[];
        try {
          r = await searchTitles(query, mediaType);
          // MDBList empty/down → TMDB fallback so Search keeps working
          if (r.length === 0) r = await tmdbSearch(query, mediaType === 'show' ? 'tv' : 'movie');
        } catch {
          r = [];
        }
        setResults(r);
        setSearching(false);
        setRan(true);
      })();
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q, mediaType, epoch]);

  const inputRef = useFocusItem('search-input', { row: 0, col: 0 });
  const pickMovie = useCallback(() => setMediaType('movie'), []);
  const pickShow = useCallback(() => setMediaType('show'), []);
  const movieRef = useFocusItem('search-type-movie', { row: 0, col: 1 }, pickMovie);
  const showRef = useFocusItem('search-type-show', { row: 0, col: 2 }, pickShow);

  return (
    <main className="view" data-testid="search">
      <div className="search-bar">
        <input
          ref={inputRef}
          data-testid="search-input"
          className="search-input"
          type="text"
          value={q}
          placeholder="Search movies & shows…"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // empty + Escape → global back(); otherwise keep keys in the input
            if (e.key === 'Escape' && q === '') return;
            e.stopPropagation();
          }}
        />
        <button
          ref={movieRef}
          data-testid="type-movie"
          className={`type-btn${mediaType === 'movie' ? ' active' : ''}`}
          onClick={pickMovie}
        >
          Movies
        </button>
        <button
          ref={showRef}
          data-testid="type-show"
          className={`type-btn${mediaType === 'show' ? ' active' : ''}`}
          onClick={pickShow}
        >
          Shows
        </button>
      </div>
      {searching ? <p className="muted">Searching…</p> : null}
      {!searching && ran && results.length === 0 ? (
        <p className="muted">No results for “{q.trim()}”.</p>
      ) : null}
      <div className="grid" data-testid="search-grid">
        {results.map((t, i) => (
          <Card
            key={`${t.mediaType}-${t.tmdbId}`}
            id={`res-r${Math.floor(i / COLS) + 1}c${i % COLS}`}
            row={Math.floor(i / COLS) + 1}
            col={i % COLS}
            target={fromMdbTitle(t)}
          />
        ))}
      </div>
    </main>
  );
}