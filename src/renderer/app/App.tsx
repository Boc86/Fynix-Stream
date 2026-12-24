import { useEffect, useState, type ComponentType } from 'react';
import { FocusProvider, getFocusRegistry } from '@/lib/focus';
import { useRouter } from '@/app/router';
import { getActiveProfile, getSetting, hasBackend, listProfiles, onYouTubeFocusBack } from '@/lib/api';
import { useProfileStore } from '@/app/profiles-store';
import { Home } from '@/views/Home';
import { Search } from '@/views/Search';
import { Discovery } from '@/views/Discovery';
import { Detail } from '@/views/Detail';
import { Player } from '@/components/Player';
import { Settings } from '@/views/Settings';
import { ProfilePicker } from '@/views/ProfilePicker';
import { Onboarding } from '@/views/Onboarding';
import { LiveTV } from '@/views/LiveTV';
import { ChannelManager } from '@/views/ChannelManager';
import { installShortcuts } from '@/lib/shortcuts';
import { NavBar } from '@/components/NavBar';

const VIEWS: Record<string, ComponentType> = {
  home: Home,
  search: Search,
  discovery: Discovery,
  detail: Detail,
  player: Player,
  settings: Settings,
  profiles: ProfilePicker,
  livetv: LiveTV,
  channels: ChannelManager,
};

export default function App() {
  const stack = useRouter((s) => s.stack);
  const pop = useRouter((s) => s.pop);
  const push = useRouter((s) => s.push);
  const [keyReady, setKeyReady] = useState<boolean | null>(null);

  useEffect(() => {
    // focus registry → router: '__back__' (Escape/Backspace) pops the view stack
    const unsub = getFocusRegistry().subscribe((id) => {
      if (id === '__back__') pop();
    });
    // Closing the YouTube window hands keyboard focus back to its nav item.
    const unsubYt = onYouTubeFocusBack(() => getFocusRegistry().focus('nav-youtube'));
    // User-programmable remote shortcuts (select/back/home/search — S by default).
    installShortcuts();
    // '/' pushes search (never on top of the player)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const st = useRouter.getState().stack;
      if (st[st.length - 1]?.view === 'player') return;
      e.preventDefault();
      useRouter.getState().navigate('search');
    };
    window.addEventListener('keydown', onKey);
    return () => {
      unsub();
      unsubYt();
      window.removeEventListener('keydown', onKey);
    };
  }, [pop]);

  // startup: resolve the active profile (picker when several exist), then the
  // onboarding gate — backend present but no MDBList key for this profile yet
  useEffect(() => {
    if (!hasBackend()) {
      setKeyReady(true); // browser mode: no gate, views degrade on their own
      return;
    }
    void (async () => {
      const active = await getActiveProfile();
      useProfileStore.getState().setProfile(active);
      const list = await listProfiles();
      if (list.length > 1) push('profiles');
      const done = await getSetting('onboardingDone');
      setKeyReady(done === 'true');
    })();
  }, [push]);

  const top = stack[stack.length - 1];
  if (keyReady === null) {
    // key check in flight — render nothing yet (avoids premature mdblist calls)
    return null;
  }
  if (keyReady === false && top.view !== 'profiles') {
    return (
      <FocusProvider initial="onb-name-input">
        <Onboarding onDone={() => setKeyReady(true)} />
      </FocusProvider>
    );
  }
  const View = VIEWS[top.view] ?? Home;
  const NAV_VIEWS = new Set(['home', 'search', 'discovery', 'livetv', 'settings', 'detail']);
  const TAB_VIEWS = new Set(['home', 'discovery', 'livetv', 'settings']);
  let active = 'home';
  for (const e of stack) if (TAB_VIEWS.has(e.view)) active = e.view;
  return (
    <FocusProvider initial="r0c0">
      {NAV_VIEWS.has(top.view) ? <NavBar active={active} /> : null}
      <View />
    </FocusProvider>
  );
}