import { useEffect, useState } from 'react';
import { useFocusItem } from '@/lib/focus';
import { useRouter } from '@/app/router';
import { fanartLogo } from '@/lib/api';
import { Icon } from '@/components/ui/Icon';
import type { MdbTitle, MdbDetail } from '@shared/types';

/**
 * Featured banner at the top of Home — backdrop, title (or fanart.tv title logo
 * when available), meta, overview, and a "More Info" CTA into Detail. Focusable
 * at row 0 so the D-pad lands on it first.
 */
export function Hero({ featured, detail }: { featured: MdbTitle; detail: MdbDetail | null }) {
  const push = useRouter((s) => s.push);
  const [logo, setLogo] = useState<string | null>(null);
  const open = () =>
    push('detail', {
      mediaType: featured.mediaType,
      tmdbId: featured.tmdbId,
      title: featured.title,
      poster: featured.poster,
    });
  const ref = useFocusItem('hero-info', { row: 0, col: 0 }, open);

  useEffect(() => {
    let live = true;
    setLogo(null);
    void fanartLogo(featured.mediaType, featured.tmdbId).then((u) => {
      if (live) setLogo(u);
    });
    return () => {
      live = false;
    };
  }, [featured.mediaType, featured.tmdbId]);

  const backdrop = detail?.backdrop ?? featured.poster;
  const year = featured.year ?? detail?.year ?? null;
  const score = featured.score ?? detail?.score ?? null;
  const genres = detail?.genres?.slice(0, 3).join('  ·  ');

  return (
    <section className="hero" data-testid="hero">
      {backdrop ? <img className="hero-bg" src={backdrop} alt="" /> : <div className="hero-bg" />}
      <div className="hero-scrim" />
      <div className="hero-info">
        {logo ? (
          <img className="hero-logo" src={logo} alt={featured.title} data-testid="hero-logo" />
        ) : (
          <h1>{featured.title}</h1>
        )}
        <div className="meta">
          {score != null ? (
            <span className="score">
              <Icon name="star" /> {score.toFixed(1)}
            </span>
          ) : null}
          {year ? <span>{year}</span> : null}
          {genres ? <span>{genres}</span> : null}
        </div>
        {detail?.overview ? <p className="overview">{detail.overview}</p> : null}
        <div className="detail-actions">
          <button ref={ref} className="btn primary" data-testid="hero-info" onClick={open}>
            <Icon name="film" /> More Info
          </button>
        </div>
      </div>
    </section>
  );
}