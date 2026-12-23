import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'solid' | 'ghost';
  primary?: boolean;
  icon?: IconName;
  loading?: boolean;
};

/** Primary CTA / action button. Accent when `primary`, outline when `ghost`. */
export function Button({ variant, primary, icon, loading, children, className, ...rest }: BtnProps) {
  const cls = ['btn', primary ? 'primary' : '', variant === 'ghost' ? 'ghost' : '', className]
    .filter(Boolean)
    .join(' ');
  return (
    <button className={cls} {...rest}>
      {loading ? <span className="spinner" /> : icon ? <Icon name={icon} className="icon" /> : null}
      {children}
    </button>
  );
}

/** Square icon-only button (>=48px target, TV-safe). */
export function IconButton({
  icon,
  label,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return (
    <button className={`icon-btn${className ? ` ${className}` : ''}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
    </button>
  );
}

/** Small uppercase tag — quality, rating, state. */
export function Badge({
  children,
  accent,
  rating,
  className,
}: {
  children: ReactNode;
  accent?: boolean;
  rating?: boolean;
  className?: string;
}) {
  const cls = ['badge', accent ? 'accent' : '', rating ? 'rating' : '', className].filter(Boolean).join(' ');
  return <span className={cls}>{children}</span>;
}

/** Horizontal progress (continue-watching, buffering). `pct` 0-100. */
export function ProgressBar({ pct, className }: { pct: number; className?: string }) {
  return (
    <div className={`progress${className ? ` ${className}` : ''}`}>
      <span style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  );
}

/** Inline loading spinner. */
export function Spinner({ className }: { className?: string }) {
  return <span className={`spinner${className ? ` ${className}` : ''}`} />;
}

/** Fixed-dimension skeleton placeholders (zero layout bounce). */
export function SkeletonCard({ testId }: { testId?: string }) {
  return <div className="card skeleton" data-testid={testId} />;
}

export function SkeletonRow({ title, count, startRow }: { title: string; count: number; startRow: number }) {
  return (
    <section>
      <div className="row-title">{title}</div>
      <div className="row">
        {Array.from({ length: count }, (_, i) => (
          <SkeletonCard key={i} testId={`sk-r${startRow}c${i}`} />
        ))}
      </div>
    </section>
  );
}