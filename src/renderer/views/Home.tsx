import { useEffect, useState } from 'react';
import { Row } from '@/components/Row';
import { fromMdbTitle, fromUpNext, type CardTarget } from '@/components/Card';
import { hasBackend, homeRows, upNext } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import { useRouter } from '@/app/router';
import { useFocusItem } from '@/lib/focus';
import type { HomeRow, UpNextItem } from '@shared/types';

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
  const [next, setNext] = useState<UpNextItem[]>([]);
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
      setRows(r);
      setNext(u);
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

  const cw: CardTarget[] = next.map(fromUpNext);
  const hasContent = cw.length > 0 || rows.some((r) => r.items.length > 0);
  const push = useRouter((s) => s.push);
  const livetvRef = useFocusItem('home-livetv', { row: -1, col: 0 }, () => push('livetv'));

  return (
    <main data-testid="home">
      <nav className="home-nav">
        <button ref={livetvRef} className="nav-tile" data-testid="home-livetv" onClick={() => push('livetv')}>
          📺 Live TV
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