import { useFocusItem } from '@/lib/focus';

function SkeletonCard({ id, row, col }: { id: string; row: number; col: number }) {
  const ref = useFocusItem(id, { row, col });
  return <button ref={ref} className="card skeleton" data-testid={id} aria-label={id} />;
}

function Row({ title, count, startRow }: { title: string; count: number; startRow: number }) {
  return (
    <section>
      <div className="row-title">{title}</div>
      <div className="row">
        {Array.from({ length: count }, (_, i) => (
          <SkeletonCard key={i} id={`r${startRow}c${i}`} row={startRow} col={i} />
        ))}
      </div>
    </section>
  );
}

export function Home() {
  return (
    <main data-testid="home">
      <Row title="Continue Watching" count={6} startRow={0} />
      <Row title="Trending Now" count={8} startRow={1} />
      <Row title="Top Rated" count={8} startRow={2} />
    </main>
  );
}