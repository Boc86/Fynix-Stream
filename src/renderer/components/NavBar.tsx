import { useCallback, useEffect, useState } from 'react';
import { useRouter } from '@/app/router';
import { getFocusRegistry, useFocusItem } from '@/lib/focus';
import { useProfileStore } from '@/app/profiles-store';
import { windowClose, windowMinimize, youtubeOpen } from '@/lib/api';
import { Icon, type IconName } from '@/components/ui/Icon';

const TABS: { view: string; label: string; icon: IconName; action?: () => void }[] = [
  { view: 'home', label: 'Home', icon: 'home' },
  { view: 'discovery', label: 'Discovery', icon: 'compass' },
  { view: 'livetv', label: 'Live TV', icon: 'tv' },
  // YouTube opens its own fullscreen window — no in-app screen, no navigation.
  { view: 'youtube', label: 'YouTube', icon: 'youtube', action: () => void youtubeOpen() },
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
 * at focus row -1 so D-pad up from any content reaches them. The profile avatar
 * opens a small menu (Change user / Settings) instead of navigating directly.
 */
export function NavBar({ active }: { active: string }) {
  const nav = useRouter((s) => s.navigate);
  const profile = useProfileStore((s) => s.profile);
  const [menuOpen, setMenuOpen] = useState(false);
  const toggleMenu = useCallback(() => setMenuOpen((o) => !o), []);
  const avatarRef = useFocusItem('nav-profile', { row: -1, col: TABS.length }, toggleMenu);
  const menuUserRef = useFocusItem(
    'nav-menu-user',
    { row: 0, col: TABS.length },
    () => {
      setMenuOpen(false);
      nav('profiles');
    },
  );
  const menuSettingsRef = useFocusItem(
    'nav-menu-settings',
    { row: 1, col: TABS.length },
    () => {
      setMenuOpen(false);
      nav('settings');
    },
  );
  // Frameless-window controls (no title bar): minimise + exit live here.
  const menuMinimizeRef = useFocusItem(
    'nav-menu-minimize',
    { row: 2, col: TABS.length },
    () => {
      setMenuOpen(false);
      void windowMinimize();
    },
  );
  const menuExitRef = useFocusItem(
    'nav-menu-exit',
    { row: 3, col: TABS.length },
    () => {
      setMenuOpen(false);
      void windowClose();
    },
  );

  // Opening the menu drops focus onto its first item; Escape/Backspace closes it
  // (the registry's back notification also reaches the router — a no-op on
  // single-level stacks).
  useEffect(() => {
    if (!menuOpen) return;
    getFocusRegistry().focus('nav-menu-user');
    return getFocusRegistry().subscribe((id) => {
      if (id === '__back__') setMenuOpen(false);
    });
  }, [menuOpen]);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    getFocusRegistry().focus('nav-profile');
  }, []);

  const pick = useCallback(
    (view: string) => {
      setMenuOpen(false);
      nav(view);
    },
    [nav],
  );

  const initial = (profile?.name?.[0] ?? '?').toUpperCase();
  return (
    <nav className="navbar" data-testid="navbar">
      <span className="navbar-brand">Fynix Stream</span>
      <div className="nav-pill">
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
      </div>
      <span className="navbar-spacer" />
      <div className="navbar-profile">
        <button
          ref={avatarRef}
          className="navbar-avatar"
          data-testid="nav-profile"
          style={profile?.color ? { background: profile.color } : undefined}
          onClick={toggleMenu}
          aria-label="Profile menu"
          aria-expanded={menuOpen}
        >
          {initial}
        </button>
        {menuOpen ? (
          <>
            <div className="navbar-menu-backdrop" data-testid="nav-menu-backdrop" onClick={closeMenu} />
            <div className="profile-menu" data-testid="profile-menu" role="menu">
              <button
                ref={menuUserRef}
                className="profile-menu-item"
                data-testid="nav-menu-user"
                role="menuitem"
                onClick={() => pick('profiles')}
              >
                <Icon name="user" /> Change user
              </button>
              <button
                ref={menuSettingsRef}
                className="profile-menu-item"
                data-testid="nav-menu-settings"
                role="menuitem"
                onClick={() => pick('settings')}
              >
                <Icon name="settings" /> Settings
              </button>
              <div className="profile-menu-sep" />
              <button
                ref={menuMinimizeRef}
                className="profile-menu-item"
                data-testid="nav-menu-minimize"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void windowMinimize();
                }}
              >
                <Icon name="minus" /> Minimise
              </button>
              <button
                ref={menuExitRef}
                className="profile-menu-item danger"
                data-testid="nav-menu-exit"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void windowClose();
                }}
              >
                <Icon name="log-out" /> Exit
              </button>
            </div>
          </>
        ) : null}
      </div>
    </nav>
  );
}