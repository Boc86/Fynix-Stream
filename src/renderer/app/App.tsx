import { useEffect, type ComponentType } from 'react';
import { FocusProvider, getFocusRegistry } from '@/lib/focus';
import { useRouter } from '@/app/router';
import { Home } from '@/views/Home';
import { Search } from '@/views/Search';
import { Settings } from '@/views/Settings';
import { ProfilePicker } from '@/views/ProfilePicker';

const VIEWS: Record<string, ComponentType> = {
  home: Home,
  search: Search,
  settings: Settings,
  profiles: ProfilePicker,
};

export default function App() {
  const stack = useRouter((s) => s.stack);
  const pop = useRouter((s) => s.pop);
  const push = useRouter((s) => s.push);

  useEffect(() => {
    // focus registry → router: '__back__' (Escape/Backspace) pops the view stack
    const unsub = getFocusRegistry().subscribe((id) => {
      if (id === '__back__') pop();
    });
    // '/' pushes search (Phase 1 wires this through the Keymap 'search' action)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/') {
        e.preventDefault();
        push('search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      unsub();
      window.removeEventListener('keydown', onKey);
    };
  }, [pop, push]);

  const top = stack[stack.length - 1];
  const View = VIEWS[top.view] ?? Home;
  return (
    <FocusProvider initial="r0c0">
      <View />
    </FocusProvider>
  );
}