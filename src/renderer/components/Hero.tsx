import { useEffect, useState } from 'react';
import { useFocusItem } from '@/lib/focus';
import { useRouter } from '@/app/router';
import { fanartLogo } from '@/lib/api';
import { Icon } from '@/components/ui/Icon';
import type { MdbTitle, MdbDetail } from '@shared/types';

export interface HeroSlide {
  title: MdbTitle;
  detail: MdbDetail | null;
}

const ROTATE_MS = 8000;

/**
 * Featured banner — rotating carousel (7movies-style): auto-advances through
 * spotlight slides every 8s with clickable dots, a fanart.tv title logo when
 * available, and a dynamic ambient page tint sampled from the active
 * backdrop (falls back silently offline / on CORS failure). Focusable at
 * row 0 so the D-pad lands on it first.
 */
export function Hero({ slides }: { slides: HeroSlide[] }) {
  const push = useRouter((s) => s.push);
  const [idx, setIdx] = useState(0);
  const [logo, setLogo] = useState<string | null>(null);
  const [tint, setTint] = useState<string | null>(null);

  const count = slides.length;
  const active = slides[Math.min(idx, count - 1)];
  const featured = active?.title ?? null;
  const detail = active?.detail ?? null;

  // auto-rotate
  useEffect(() => {
    if (count <= 1) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % count), ROTATE_MS);
    return () => clearInterval(t);
  }, [count]);
  // keep the index valid when the slide list changes
  useEffect(() => {
    if (idx >= count) setIdx(0);
  }, [count, idx]);

  const open = () => {
    if (!featured) return;
    push('detail', {
      mediaType: featured.mediaType,
      tmdbId: featured.tmdbId,
      title: featured.title,
      poster: featured.poster,
    });
  };
  const ref = useFocusItem('hero-info', { row: 0, col: 0 }, open);

  // fanart.tv title logo per slide
  useEffect(() => {
    let live = true;
    setLogo(null);
    if (!featured) return;
    void fanartLogo(featured.mediaType, featured.tmdbId).then((u) => {
      if (live) setLogo(u);
    });
    return () => {
      live = false;
    };
  }, [featured?.mediaType, featured?.tmdbId]);

  // dynamic background: sample a dominant color from the active backdrop
  useEffect(() => {
    const url = detail?.backdrop ?? featured?.backdrop ?? null;
    if (!url) return;
    let live = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    // NOTE: cache-bust the query — the display <img> already cached this URL
    // without CORS, and Chrome would fail the CORS check on the cached copy
    img.onload = () => {
      if (!live) return;
      try {
        const cv = document.createElement('canvas');
        cv.width = 32;
        cv.height = 18;
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, 32, 18);
        const d = ctx.getImageData(0, 0, 32, 18).data;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          // skip near-black pixels; keep the colorful mid-tones
          if (lum > 30 && mx > 60) {
            r += d[i];
            g += d[i + 1];
            b += d[i + 2];
            n++;
          }
        }
        if (!n) return;
        // darken toward the UI palette so the wash stays ambient, not loud
        r = Math.round((r / n) * 0.5);
        g = Math.round((g / n) * 0.5);
        b = Math.round((b / n) * 0.5);
        setTint(`rgba(${r}, ${g}, ${b}, 0.45)`);
      } catch {
        // tainted canvas (offline / CORS) — keep the previous tint
      }
    };
    img.src = url.includes('?') ? `${url}&tint=1` : `${url}?tint=1`;
    return () => {
      live = false;
    };
  }, [detail?.backdrop, featured?.backdrop]);

  if (!featured) return null;
  const backdrop = detail?.backdrop ?? featured.backdrop ?? featured.poster;
  const year = featured.year ?? detail?.year ?? null;
  const score = featured.score ?? detail?.score ?? null;
  const genres = detail?.genres?.slice(0, 3).join('  ·  ');

  return (
    <section className="hero" data-testid="hero">
      <div
        className="ambient"
        aria-hidden="true"
        data-testid="hero-ambient"
        style={
          tint
            ? { background: `radial-gradient(120% 85% at 50% -10%, ${tint} 0%, transparent 62%)` }
            : undefined
        }
      />
      {backdrop ? (
        <img key={featured.tmdbId} className="hero-bg" src={backdrop} alt="" data-testid="hero-bg" />
      ) : (
        <div className="hero-bg" />
      )}
      <div className="hero-scrim" />
      <div className="hero-info" key={`info-${featured.tmdbId}`}>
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
      {count > 1 ? (
        <div className="hero-dots" data-testid="hero-dots">
          {slides.map((s, i) => (
            <button
              key={`${s.title.mediaType}-${s.title.tmdbId}`}
              className={`hero-dot${i === Math.min(idx, count - 1) ? ' active' : ''}`}
              data-testid={`hero-dot-${i}`}
              aria-label={`Featured ${i + 1}: ${s.title.title}`}
              onClick={() => setIdx(i)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}