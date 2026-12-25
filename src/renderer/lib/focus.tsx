import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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
    // TV apps never start with nothing focused: once a freshly mounted view's
    // registrations settle, focus its TOP-LEFT content item. Deferred through a
    // microtask because registration order is NOT guaranteed to match DOM
    // order — focusing "whatever registered first" could land on a bottom rail
    // (the old "selection jumps around" bug). Negative rows are overlay rows
    // (season chips etc.) and never auto-focus.
    if (this.focused === null && pos.row >= 0) this.scheduleInitialFocus();
  }

  private initialFocusQueued = false;
  private scheduleInitialFocus() {
    if (this.initialFocusQueued) return;
    this.initialFocusQueued = true;
    queueMicrotask(() => {
      this.initialFocusQueued = false;
      if (this.focused === null) this.focusFirstContent();
    });
  }

  unregister(id: string) {
    this.items.delete(id);
    this.actions.delete(id);
    // If the focused item dies with its view, hand focus to the next view's
    // first content item as soon as it registers (focused stays null meanwhile).
    if (this.focused === id) this.focused = null;
  }

  /** Focus the top-left CONTENT item (row >= 0). Nav (row -1) is never the
   *  default target — it is one Up away, exactly as it appears on screen.
   *  `exclude` skips one element (blurInput passes the input it just left so
   *  a search box that IS the top-left content item doesn't re-capture focus). */
  private focusFirstContent(exclude?: HTMLElement | null) {
    let best: { id: string; row: number; col: number } | null = null;
    for (const [id, e] of this.items) {
      if (e.pos.row < 0) continue;
      if (exclude && e.el === exclude) continue;
      if (
        !best ||
        e.pos.row < best.row ||
        (e.pos.row === best.row && e.pos.col < best.col)
      ) {
        best = { id, row: e.pos.row, col: e.pos.col };
      }
    }
    if (best) this.focus(best.id);
  }

  focus(id: string | null) {
    if (!id || !this.items.has(id)) return;
    this.items.forEach((e, k) => e.el.setAttribute('data-focused', String(k === id)));
    this.focused = id;
    const el = this.items.get(id)!.el;
    el.focus({ preventScroll: true });
    // jsdom has no scrollIntoView — guard for tests. Smooth + scroll-margins
    // (CSS) make vertical navigation glide and keep rows clear of the nav.
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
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

  /** Leave a focused text input: blur it and hand focus back to the view's
   *  top-left content item. Escape/arrows-with-no-target use this so a text
   *  box is never a keyboard trap. */
  blurInput() {
    const ae = typeof document !== 'undefined' ? document.activeElement : null;
    if (!(ae instanceof HTMLElement)) return;
    ae.blur();
    // Don't re-focus the input we just left — a search box that is itself the
    // top-left content item would otherwise immediately re-capture focus.
    this.focusFirstContent(ae);
  }

  /** If the DOM-focused element is a registered item, make it the logical focus
   *  too — keeps move() starting from the right place when DOM focus arrived
   *  via Tab/click without a registry focus() call. */
  syncDomFocus() {
    const ae = typeof document !== 'undefined' ? document.activeElement : null;
    if (!ae) return;
    for (const [id, e] of this.items) {
      if (e.el === ae) {
        this.focused = id;
        return;
      }
    }
  }

  move(dr: number, dc: number) {
    const curId = this.focused;
    const cur = curId ? this.items.get(curId) : null;
    if (!cur) {
      this.focusFirstContent();
      return;
    }
    // Geometry-based movement: follow what is actually ON SCREEN (rects), not
    // logical row/col arithmetic — rails of different lengths, scrolled rails
    // and variable card widths all stay intuitive. jsdom (tests) has zeroed
    // rects, so fall back to the legacy logical grid there.
    const a = cur.el.getBoundingClientRect();
    const jsdom = a.width === 0 && a.height === 0;
    if (jsdom) {
      this.moveLogical(cur.pos, dr, dc);
      return;
    }
    const ax = a.left + a.width / 2;
    const ay = a.top + a.height / 2;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1920;
    // Nav LAYER = the floating pill's tabs/profile (inside .navbar AND logical
    // row < 0). The profile menu also lives inside .navbar but uses rows >= 0
    // — those are content (reachable with Down-from-profile). The nav layer
    // only receives focus as a FALLBACK when no content item exists in the
    // move direction, and Down-from-nav snaps to the topmost content row.
    const inNavLayer = (el: HTMLElement, row: number) =>
      el.closest('.navbar') !== null && row < 0;
    const curIsNav = inNavLayer(cur.el, cur.pos.row);
    let best: { id: string; d: number } | null = null;
    let bestNav: { id: string; d: number } | null = null;
    for (const [id, e] of this.items) {
      if (id === curId) continue;
      const r = e.el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue; // hidden/unmounted
      const bx = r.left + r.width / 2;
      const by = r.top + r.height / 2;
      const dx = bx - ax;
      const dy = by - ay;
      if (dr !== 0) {
        // VERTICAL: must be below/above; skip items scrolled off-screen
        // horizontally (they are not "displayed" — moving to them would jump)
        if (dy * dr <= 8) continue;
        if (r.right < -80 || r.left > vw + 80) continue;
        const isNav = inNavLayer(e.el, e.pos.row);
        if (curIsNav && dr > 0 && !isNav) {
          // Down from nav → topmost content row: weight vertical distance far
          // more than horizontal (the hero button sits left of a centred pill).
          const d = Math.abs(dy) + Math.abs(dx) * 0.25;
          if (!best || d < best.d) best = { id, d };
          continue;
        }
        // Gap-based distance, not centre distance. Centre distance misfires for
        // panels much taller than they are wide (the LiveTV channel list): its
        // mid-screen centre reads as "far away", so Down-from-the-toolbar never
        // reached it and focus jumped to the nearer sidebar groups instead.
        // Measure the gap in the move direction + perpendicular misalignment
        // (zeroed when the rects overlap on that axis) — the D-pad-correct metric.
        const gapY =
          dr > 0 ? Math.max(0, r.top - a.bottom) : Math.max(0, a.top - r.bottom);
        const hOverlap = Math.min(a.right, r.right) - Math.max(a.left, r.left);
        const gapX = hOverlap > 0 ? 0 : r.left > a.right ? r.left - a.right : a.left - r.right;
        const d = gapY + gapX * 1.5;
        if (isNav) {
          if (!bestNav || d < bestNav.d) bestNav = { id, d };
        } else if (!best || d < best.d) {
          best = { id, d };
        }
      } else {
        // HORIZONTAL: strict same-band gate (a rail never jumps to another row)
        if (dx * dc <= 8) continue;
        const band = Math.max(a.height, r.height);
        if (Math.abs(dy) > band) continue;
        // Gap-based distance (see vertical note): horizontal gap + vertical
        // misalignment, zeroed when the rects overlap vertically (a tall panel
        // beside a short control shouldn't be penalised for centre offset).
        const gapX = dc > 0 ? Math.max(0, r.left - a.right) : Math.max(0, a.left - r.right);
        const vOverlap = Math.min(a.bottom, r.bottom) - Math.max(a.top, r.top);
        const gapY = vOverlap > 0 ? 0 : r.top > a.bottom ? r.top - a.bottom : a.top - r.bottom;
        const d = gapX + gapY * 2;
        if (!best || d < best.d) best = { id, d };
      }
    }
    const target = best ?? bestNav;
    if (target) this.focus(target.id);
  }

  /** Legacy logical-grid movement (jsdom/tests + zero-rect fallback). */
  private moveLogical(cur: Pos, dr: number, dc: number) {
    let best: { id: string; d: number } | null = null;
    for (const [id, e] of this.items) {
      if (id === this.focused) continue;
      const dr2 = e.pos.row - cur.row;
      const dc2 = e.pos.col - cur.col;
      if (dr * dr2 + dc * dc2 <= 0) continue;
      const primary = dr !== 0 ? Math.abs(dr2) : Math.abs(dc2);
      const secondary = dr !== 0 ? Math.abs(dc2) : Math.abs(dr2);
      if (primary === 0 && secondary === 0) continue;
      const d = primary * 10 + secondary;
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
      // Input-aware routing: while a text box has focus, arrows/Escape/Enter
      // must NOT be swallowed into card navigation, and typing keys (incl.
      // Backspace) must reach the field. Without this, inputs were keyboard
      // traps (or, before stopPropagation was removed, Backspace navigated back).
      const ae = typeof document !== 'undefined' ? document.activeElement : null;
      const typing =
        ae instanceof HTMLElement &&
        (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
      if (typing) {
        registry.syncDomFocus();
        switch (e.key) {
          case 'Escape':
            e.preventDefault();
            registry.blurInput();
            break;
          case 'Enter':
            // The field's own onKeyDown (target phase) runs first (save/submit);
            // blur afterwards so the user is never stuck inside the box.
            e.preventDefault();
            registry.blurInput();
            break;
          case 'Backspace':
          case 'Delete':
            break; // native text editing — never navigate back while typing
          case 'ArrowUp':
          case 'ArrowDown':
          case 'ArrowLeft':
          case 'ArrowRight': {
            e.preventDefault();
            const dr = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
            const dc = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
            registry.move(dr, dc);
            // No neighbour in that direction → still get the user out of the box.
            if (document.activeElement === ae) registry.blurInput();
            break;
          }
          default:
            break; // printable keys: let the field handle them
        }
        return;
      }
      switch (e.key) {
        case 'ArrowUp':
        case 'ArrowDown': {
          e.preventDefault();
          // A self-navigating list (data-selfnav) owns its vertical arrows —
          // moving focus geometrically out of the huge LiveTV list jumped it
          // into the groups sidebar. The list's own handler moves the cursor.
          if (ae instanceof HTMLElement && ae.closest('[data-selfnav]')) break;
          registry.move(e.key === 'ArrowUp' ? -1 : 1, 0);
          break;
        }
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
  // Keep the latest onActivate in a ref so this callback-ref's identity stays
  // stable across renders. Callers pass inline arrows (closing over channels/
  // cursor), so depending on onActivate directly mints a new ref every render —
  // React then unregisters + re-registers the item, and register() re-arms
  // focusFirstContent (focused === null), snapping focus back to the top-left
  // item on every re-render. That was the "selection jumps to the groups" bug.
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  return useCallback(
    (el: HTMLElement | null) => {
      if (el) {
        registry.register(id, el, pos, () => onActivateRef.current?.());
        el.addEventListener('mouseenter', () => set(id));
      } else {
        registry.unregister(id);
      }
    },
    [id, pos.row, pos.col, set],
  );
}