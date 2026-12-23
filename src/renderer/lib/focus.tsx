import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

type Pos = { row: number; col: number };
type Entry = { el: HTMLElement; pos: Pos };

class Registry {
  items = new Map<string, Entry>();
  actions = new Map<string, () => void>();
  activations: string[] = [];
  subs = new Set<(id: string) => void>();
  focused: string | null = null;

  register(id: string, el: HTMLElement, pos: Pos, onActivate?: () => void) {
    this.items.set(id, { el, pos });
    if (onActivate) this.actions.set(id, onActivate);
  }
  unregister(id: string) {
    this.items.delete(id);
    this.actions.delete(id);
  }

  focus(id: string | null) {
    if (!id || !this.items.has(id)) return;
    this.items.forEach((e, k) => e.el.setAttribute('data-focused', String(k === id)));
    this.focused = id;
    const el = this.items.get(id)!.el;
    el.focus({ preventScroll: true });
    // jsdom has no scrollIntoView — guard for tests
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  /** Router hook: fires on activate (focused id) and back ('__back__'). */
  subscribe(fn: (id: string) => void) {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }
  private notify(id: string) {
    this.subs.forEach((fn) => fn(id));
  }

  activate() {
    if (!this.focused) return;
    this.activations.push(this.focused);
    const fn = this.actions.get(this.focused);
    if (fn) fn();
    else this.notify(this.focused);
  }
  back() {
    this.activations.push('__back__');
    this.notify('__back__');
  }

  move(dr: number, dc: number) {
    const cur = this.focused ? this.items.get(this.focused) : null;
    if (!cur) {
      this.focus(this.items.keys().next().value ?? null);
      return;
    }
    let best: { id: string; d: number } | null = null;
    for (const [id, e] of this.items) {
      if (id === this.focused) continue;
      const dr2 = e.pos.row - cur.pos.row;
      const dc2 = e.pos.col - cur.pos.col;
      // only candidates in the pressed direction
      if (dr * dr2 + dc * dc2 <= 0) continue;
      const primary = dr !== 0 ? Math.abs(dr2) : Math.abs(dc2);
      const secondary = dr !== 0 ? Math.abs(dc2) : Math.abs(dr2);
      if (primary === 0 && secondary === 0) continue;
      const d = primary * 10 + secondary; // prefer aligned items
      if (!best || d < best.d) best = { id, d };
    }
    if (best) this.focus(best.id);
  }
}

const registry = new Registry();
export const getFocusRegistry = () => registry;

const FocusCtx = createContext<{ id: string | null; set: (id: string) => void }>({
  id: null,
  set: () => {},
});
export const useFocusCtx = () => useContext(FocusCtx);

export function FocusProvider({ initial, children }: { initial?: string; children: ReactNode }) {
  const [focused, setFocused] = useState<string | null>(initial ?? null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          registry.move(-1, 0);
          break;
        case 'ArrowDown':
          e.preventDefault();
          registry.move(1, 0);
          break;
        case 'ArrowLeft':
          e.preventDefault();
          registry.move(0, -1);
          break;
        case 'ArrowRight':
          e.preventDefault();
          registry.move(0, 1);
          break;
        case 'Enter':
          e.preventDefault();
          registry.activate();
          break;
        case 'Escape':
        case 'Backspace':
          e.preventDefault();
          registry.back();
          break;
        case 'MediaPlayPause':
          e.preventDefault();
          registry.activate();
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    registry.focus(focused);
  }, [focused]);

  const value = useMemo(() => ({ id: focused, set: setFocused }), [focused]);
  return <FocusCtx.Provider value={value}>{children}</FocusCtx.Provider>;
}

/** Callback-ref variant: works on any element type and unregisters on unmount.
 *  onActivate fires on Enter/MediaPlayPause while this item is focused (remote OK). */
export function useFocusItem(id: string, pos: Pos, onActivate?: () => void) {
  const { set } = useFocusCtx();
  return useCallback(
    (el: HTMLElement | null) => {
      if (el) {
        registry.register(id, el, pos, onActivate);
        el.addEventListener('mouseenter', () => set(id));
      } else {
        registry.unregister(id);
      }
    },
    [id, pos.row, pos.col, set, onActivate],
  );
}