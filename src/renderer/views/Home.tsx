import { useEffect, useState } from 'react';
import { Row } from '@/components/Row';
import { Hero, type HeroSlide } from '@/components/Hero';
import { Card, fromMdbTitle, fromUpNext, type CardTarget } from '@/components/Card';
import { hasBackend, homeRows, upNext, tmdbHome, tmdbDetail, tmdbTop10, tmdbSpotlight, tmdbCategories, profileResumePoints, mdblistWatchlist } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import type { HomeRow } from '@shared/types';

function SkeletonRow({ title, count, startRow }: { title: string; count: number; startRow: number }) {
  return (
    <section>
      <div className="row-title">{title}</div>
      <div className="row row-landscape">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className={`card card-landscape skeleton`} data-testid={`sk-r${startRow}c${i}`} />
        ))}
      </div>
    </section>
  );
}

/**
 * Home = Continue Watching (MDBList /upnext) + cached-first catalog rows
 * (official charts + recommended). Main process serves last-known JSON
 * instantly and refreshes in the background — this view just renders.
 */
export function Home() {
  const [rows, setRows] = useState<HomeRow[]>([]);
  const [catRows, setCatRows] = useState<HomeRow[]>([]);
  const [next, setNext] = useState<CardTarget[]>([]);
  const [watchlist, setWatchlist] = useState<CardTarget[]>([]);
  const [top10, setTop10] = useState<CardTarget[]>([]);
  const [slides, setSlides] = useState<HeroSlide[]>([]);
  const [loading, setLoading] = useState(true);
  const [backend, setBackend] = useState(true);
  const epoch = useProfileStore((s) => s.epoch);

  useEffect(() => {
    if (!hasBackend()) {
      setBackend(false);
      setLoading(false);
      return;
    }
    let live = true;
    void (async () => {
      const [r, u, w, t10, sp, cats] = await Promise.all([
        homeRows(),
        upNext(),
        mdblistWatchlist(),
        tmdbTop10(),
        tmdbSpotlight(),
        tmdbCategories(),
      ]);
      if (!live) return;
      // MDBList empty/down → TMDB trending rows so Home is never blank
      const rows2 = r.some((x) => x.items.length > 0) ? r : await tmdbHome();
      if (!live) return;
      // My Watchlist: the user's MDBList watchlist (per profile)
      setWatchlist(w.map(fromMdbTitle));
      // Top 10 Today: TMDB daily trending, movies + shows interleaved (ranked rail)
      setTop10(t10.map(fromMdbTitle));
      // Hero carousel: spotlight slides + per-slide details (cached in main)
      const det = await Promise.allSettled(sp.map((s) => tmdbDetail(s.mediaType, s.tmdbId)));
      if (!live) return;
      setSlides(
        sp.map((s, i) => ({
          title: s,
          detail: det[i].status === 'fulfilled' ? det[i].value : null,
        })),
      );
      // Extra categories (7movies-style rails) — always below the MDBList rows
      setCatRows(cats);
      // Continue Watching: MDBList upNext first, else local resume points
      const cwItems: CardTarget[] = u.map(fromUpNext);
      if (cwItems.length === 0) {
        const pts = await profileResumePoints();
        const details = await Promise.all(pts.slice(0, 10).map((p) => tmdbDetail(p.mediaType, p.tmdbId)));
        if (!live) return;
        for (const d of details) {
          if (d) cwItems.push({ mediaType: d.mediaType, tmdbId: d.tmdbId, title: d.title, poster: d.poster, backdrop: d.backdrop ?? d.poster });
        }
      }
      setRows(rows2);
      setNext(cwItems);
      setLoading(false);
    })();
    return () => {
      live = false;
    };
  }, [epoch]);

  if (!backend) {
    return (
      <main data-testid="home">
        <div className="view">
          <h1>Fynix Stream</h1>
          <p className="muted">Backend unavailable — start the app from Electron (npm start).</p>
        </div>
      </main>
    );
  }

  const cw = next;
  const hasContent =
    cw.length > 0 ||
    watchlist.length > 0 ||
    top10.length > 0 ||
    slides.length > 0 ||
    catRows.length > 0 ||
    rows.some((r) => r.items.length > 0);

  return (
    <main data-testid="home">
      {loading ? (
        <>
          <SkeletonRow title="Continue Watching" count={6} startRow={0} />
          <SkeletonRow title="Trending Now" count={8} startRow={1} />
          <SkeletonRow title="Top Rated" count={8} startRow={2} />
        </>
      ) : !hasContent ? (
        <div className="view">
          <h1>Fynix Stream</h1>
          <p className="muted">
            Nothing to show yet. Press <kbd>/</kbd> to search, or check your MDBList lists.
          </p>
        </div>
      ) : (
        <>
          {slides.length > 0 ? <Hero slides={slides} /> : null}
          {top10.length > 0 ? (
            <section data-testid="top10-row">
              <div className="row-title">Top 10 Today</div>
              <div className="row">
                {top10.map((t, i) => (
                  <Card
                    key={`t10-${t.mediaType}-${t.tmdbId}`}
                    id={`top10-r1c${i}`}
                    row={1}
                    col={i}
                    target={t}
                    rank={i + 1}
                    delay={Math.min(i * 45, 450)}
                  />
                ))}
              </div>
            </section>
          ) : null}
          <Row title="Continue Watching" items={cw} startRow={2} idPrefix="cw" landscape />
          {watchlist.length > 0 ? (
            <Row title="My Watchlist" items={watchlist} startRow={3} idPrefix="watchlist" landscape />
          ) : null}
          {rows.map((row, i) => (
            <Row
              key={row.id}
              title={row.title}
              items={row.items.map(fromMdbTitle)}
              startRow={i + 4}
              idPrefix={row.id}
              landscape
            />
          ))}
          {catRows.map((row, i) => (
            <Row
              key={row.id}
              title={row.title}
              items={row.items.map(fromMdbTitle)}
              startRow={4 + rows.length + i}
              idPrefix={row.id}
              landscape={row.landscape}
            />
          ))}
        </>
      )}
    </main>
  );
}