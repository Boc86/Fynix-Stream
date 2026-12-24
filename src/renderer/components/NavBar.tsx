import { useRouter } from '@/app/router';
import { useFocusItem } from '@/lib/focus';
import { useProfileStore } from '@/app/profiles-store';
import { youtubeOpen } from '@/lib/api';
import { Icon, type IconName } from '@/components/ui/Icon';

const TABS: { view: string; label: string; icon: IconName; action?: () => void }[] = [
  { view: 'home', label: 'Home', icon: 'home' },
  { view: 'search', label: 'Search', icon: 'search' },
  { view: 'livetv', label: 'Live TV', icon: 'tv' },
  // YouTube opens its own fullscreen window — no in-app screen, no navigation.
  { view: 'youtube', label: 'YouTube', icon: 'youtube', action: () => void youtubeOpen() },
  { view: 'settings', label: 'Settings', icon: 'settings' },
];

function NavItem({
  view,
  label,
  icon,
  col,
  active,
  onActivate,
}: {
  view: string;
  label: string;
  icon: IconName;
  col: number;
  active: boolean;
  onActivate: () => void;
}) {
  const ref = useFocusItem(`nav-${view}`, { row: -1, col }, onActivate);
  return (
    <button
      ref={ref}
      className={`nav-item${active ? ' active' : ''}`}
      data-testid={`nav-${view}`}
      data-active={active ? 'true' : undefined}
      onClick={onActivate}
    >
      <Icon name={icon} /> {label}
    </button>
  );
}

/**
 * Persistent top navigation — the fix for "search unreachable on a remote".
 * Rendered for all browsing views (not player/profiles/onboarding). Items live
 * at focus row -1 so D-pad up from any content reaches them.
 */
export function NavBar({ active }: { active: string }) {
  const nav = useRouter((s) => s.navigate);
  const profile = useProfileStore((s) => s.profile);
  const avatarRef = useFocusItem('nav-profile', { row: -1, col: TABS.length }, () => nav('profiles'));
  const initial = (profile?.name?.[0] ?? '?').toUpperCase();
  return (
    <nav className="navbar" data-testid="navbar">
      <span className="navbar-brand">Fynix Stream</span>
      {TABS.map((t, i) => (
        <NavItem
          key={t.view}
          view={t.view}
          label={t.label}
          icon={t.icon}
          col={i}
          active={active === t.view}
          onActivate={t.action ?? (() => nav(t.view))}
        />
      ))}
      <span className="navbar-spacer" />
      <button
        ref={avatarRef}
        className="navbar-avatar"
        data-testid="nav-profile"
        style={profile?.color ? { background: profile.color } : undefined}
        onClick={() => nav('profiles')}
        aria-label="Switch profile"
      >
        {initial}
      </button>
    </nav>
  );
}