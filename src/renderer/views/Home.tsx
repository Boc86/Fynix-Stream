import { useEffect, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { Row } from '@/components/Row';
import { fromMdbTitle, fromUpNext, type CardTarget } from '@/components/Card';
import { hasBackend, homeRows, upNext, tmdbHome, tmdbDetail, profileResumePoints } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import { useRouter } from '@/app/router';
import { useFocusItem } from '@/lib/focus';
import type { HomeRow } from '@shared/types';

function SkeletonRow({ title, count, startRow }: { title: string; count: number; startRow: number }) {
  return (
    <section>
      <div className="row-title">{title}</div>
      <div className="row">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className={`card skeleton`} data-testid={`sk-r${startRow}c${i}`} />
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
  const [next, setNext] = useState<CardTarget[]>([]);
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
      const [r, u] = await Promise.all([homeRows(), upNext()]);
      if (!live) return;
      // MDBList empty/down → TMDB trending rows so Home is never blank
      const rows2 = r.some((x) => x.items.length > 0) ? r : await tmdbHome();
      if (!live) return;
      // Continue Watching: MDBList upNext first, else local resume points
      const cwItems: CardTarget[] = u.map(fromUpNext);
      if (cwItems.length === 0) {
        const pts = await profileResumePoints();
        const details = await Promise.all(pts.slice(0, 10).map((p) => tmdbDetail(p.mediaType, p.tmdbId)));
        if (!live) return;
        for (const d of details) {
          if (d) cwItems.push({ mediaType: d.mediaType, tmdbId: d.tmdbId, title: d.title, poster: d.poster });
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
  const hasContent = cw.length > 0 || rows.some((r) => r.items.length > 0);
  const push = useRouter((s) => s.push);
  const liveRef = useFocusItem('home-live', { row: -1, col: 0 }, () => push('livetv'));
  const settingsRef = useFocusItem('home-settings', { row: -1, col: 1 }, () => push('settings'));

  return (
    <main data-testid="home">
      <nav className="home-nav">
        <button ref={liveRef} className="nav-tile" data-testid="home-livetv" onClick={() => push('livetv')}>
          <Icon name="tv" /> Live TV
        </button>
        <button ref={settingsRef} className="nav-tile" data-testid="home-settings" onClick={() => push('settings')}>
          <Icon name="settings" /> Settings
        </button>
      </nav>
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
          <Row title="Continue Watching" items={cw} startRow={0} idPrefix="cw" />
          {rows.map((row, i) => (
            <Row
              key={row.id}
              title={row.title}
              items={row.items.map(fromMdbTitle)}
              startRow={i + 1}
              idPrefix={row.id}
            />
          ))}
        </>
      )}
    </main>
  );
}