import { useEffect, useRef, useState } from 'react';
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

const slideBackdrop = (s: HeroSlide): string | null =>
  s.detail?.backdrop ?? s.title.backdrop ?? s.title.poster ?? null;

/**
 * Featured banner — rotating carousel (7movies-style): auto-advances through
 * spotlight slides every 8s with clickable dots, a fanart.tv title logo when
 * available, and a dynamic ambient page tint sampled from the active backdrop.
 *
 * Caching: ALL slide backdrops stay mounted as stacked <img> layers (loaded
 * once, browser-cached) and rotate via an opacity crossfade — changing slide
 * never re-fetches art. The tint samples those same CORS-clean elements, so
 * no extra image request is made either.
 *
 * The `?hero=1` suffix gives the carousel its OWN cache entries: the plain
 * URLs are also loaded CORS-free elsewhere (cards), and Chrome's persisted
 * cache would otherwise fail the crossOrigin check against those entries
 * ("No ACAO header" — the cache poisoning that broke hero art + tint).
 */
const HERO_CACHE_KEY = '?hero=1';
const heroSrc = (url: string): string =>
  url.includes('?') ? `${url}&hero=1` : `${url}${HERO_CACHE_KEY}`;
export function Hero({ slides }: { slides: HeroSlide[] }) {
  const push = useRouter((s) => s.push);
  const [idx, setIdx] = useState(0);
  const [logo, setLogo] = useState<string | null>(null);
  const [tint, setTint] = useState<string | null>(null);
  const bgRefs = useRef<Map<string, HTMLImageElement>>(new Map());

  const count = slides.length;
  const activeIdx = Math.min(idx, Math.max(count - 1, 0));
  const active = slides[activeIdx];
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

  // dynamic background: dominant colour of the ACTIVE slide's backdrop, sampled
  // from the already-mounted stacked <img> (crossOrigin-clean, zero extra fetch)
  const sampleTint = (img: HTMLImageElement) => {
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
      r = Math.round((r / n) * 0.55);
      g = Math.round((g / n) * 0.55);
      b = Math.round((b / n) * 0.55);
      setTint(`rgba(${r}, ${g}, ${b}, 0.62)`);
    } catch {
      // tainted canvas (offline / CORS) — keep the previous tint
    }
  };

  useEffect(() => {
    const url = active ? slideBackdrop(active) : null;
    if (!url) return;
    const el = bgRefs.current.get(url);
    if (el && el.complete && el.naturalWidth > 0) {
      sampleTint(el);
      return;
    }
    if (!el) return;
    const onLoad = () => sampleTint(el);
    el.addEventListener('load', onLoad, { once: true });
    return () => el.removeEventListener('load', onLoad);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx, count]);

  if (!featured) return null;
  const year = featured.year ?? detail?.year ?? null;
  const score = featured.score ?? detail?.score ?? null;
  const genres = detail?.genres?.slice(0, 3).join('  ·  ');

  return (
    <section className="hero carousel" data-testid="hero">
      <div
        className="ambient"
        aria-hidden="true"
        data-testid="hero-ambient"
        style={
          tint
            ? {
                background: `radial-gradient(130% 95% at 50% -10%, ${tint} 0%, transparent 70%)`,
              }
            : undefined
        }
      />
      {/* stacked layers: every slide's art mounted once, crossfaded via opacity */}
      {slides.map((s, i) => {
        const bd = slideBackdrop(s);
        if (!bd) return null;
        return (
          <img
            key={`${s.title.mediaType}-${s.title.tmdbId}`}
            ref={(el) => {
              if (el) bgRefs.current.set(bd, el);
              else bgRefs.current.delete(bd);
            }}
            className={`hero-bg stacked${i === activeIdx ? ' active' : ''}`}
            src={heroSrc(bd)}
            alt=""
            crossOrigin="anonymous"
            data-testid="hero-bg"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
        );
      })}
      <div className="hero-scrim" />
      <div className="hero-info" key={`info-${featured.tmdbId}`}>
        <div className="hero-title">
          {logo ? (
            <img className="hero-logo" src={logo} alt={featured.title} data-testid="hero-logo" />
          ) : (
            <h1>{featured.title}</h1>
          )}
        </div>
        <div className="meta">
          {score != null ? (
            <span className="score">
              <Icon name="star" /> {score.toFixed(1)}
            </span>
          ) : null}
          {year ? <span>{year}</span> : null}
          {genres ? <span>{genres}</span> : null}
        </div>
        {/* always rendered (even empty) so the hero height never jumps */}
        <p className="overview">{detail?.overview ?? ''}</p>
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
              className={`hero-dot${i === activeIdx ? ' active' : ''}`}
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