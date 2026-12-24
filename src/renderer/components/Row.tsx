import { Card, type CardTarget } from './Card';

/** Horizontal poster row. Renders nothing when empty (rows are data-driven). */
export function Row({
  title,
  items,
  startRow,
  idPrefix,
}: {
  title: string;
  items: CardTarget[];
  startRow: number;
  idPrefix: string;
}) {
  if (items.length === 0) return null;
  const seen = new Set<string>();
  const unique = items.filter((t) => {
    const k = `${t.mediaType}:${t.tmdbId}:${t.season ?? 0}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return (
    <section>
      <div className="row-title">{title}</div>
      <div className="row">
        {unique.map((t, i) => (
          <Card
            key={`${t.mediaType}-${t.tmdbId}-${t.season ?? 0}`}
            id={`${idPrefix}-r${startRow}c${i}`}
            row={startRow}
            col={i}
            target={t}
            delay={Math.min(i * 45, 450)}
          />
        ))}
      </div>
    </section>
  );
}