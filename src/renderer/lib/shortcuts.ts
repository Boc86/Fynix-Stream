// User-programmable remote/keyboard shortcuts (Settings → Remote & Shortcuts).
//
// USB remotes emit ordinary key events — whatever key the remote sends, the
// user captures it here and binds it to an app action (select / back / home /
// search). Bindings persist through the settings store and are applied by a
// single global keydown dispatcher installed once from App.
//
// Keys FocusProvider already owns natively (Enter, Escape, Backspace,
// MediaPlayPause → activate/back) are skipped by the dispatcher so the
// defaults never double-fire.

import { getSetting, setSetting } from '@/lib/api';
import { getFocusRegistry } from '@/lib/focus';
import { useRouter } from '@/app/router';

export type ShortcutAction = 'select' | 'back' | 'home' | 'search';

export const SHORTCUT_ACTIONS: {
  id: ShortcutAction;
  label: string;
  hint: string;
  defaultKey: string;
}[] = [
  { id: 'select', label: 'Select / OK', hint: 'Activate the focused item', defaultKey: 'Enter' },
  { id: 'back', label: 'Back', hint: 'Go back or exit', defaultKey: 'Escape' },
  { id: 'home', label: 'Home', hint: 'Jump to the home screen', defaultKey: 'Home' },
  { id: 'search', label: 'Search', hint: 'Open search', defaultKey: 's' },
];

const storeKey = (a: ShortcutAction) => `shortcut.${a}`;

/** Pretty-print a KeyboardEvent.key for display. */
export function keyLabel(key: string): string {
  const map: Record<string, string> = {
    Escape: 'Esc',
    ' ': 'Space',
    Backspace: 'Bksp',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    MediaPlayPause: 'Play/Pause',
    MediaPlay: 'Play',
    MediaPause: 'Pause',
    MediaStop: 'Stop',
    MediaFastForward: 'Ffwd',
    MediaRewind: 'Rewind',
    MediaTrackNext: 'Next',
    MediaTrackPrevious: 'Prev',
    AudioVolumeUp: 'Vol+',
    AudioVolumeDown: 'Vol-',
    AudioVolumeMute: 'Mute',
    ContextMenuItem: 'Menu',
    PageUp: 'PgUp',
    PageDown: 'PgDn',
    Delete: 'Del',
    Insert: 'Ins',
    BrowserBack: 'Back (browser)',
    BrowserHome: 'Home (browser)',
    TV: 'TV',
  };
  if (map[key]) return map[key];
  if (key.length === 1) return key.toUpperCase();
  return key;
}

function defaults(): Record<ShortcutAction, string> {
  return { select: 'Enter', back: 'Escape', home: 'Home', search: 's' };
}

let bindings: Record<ShortcutAction, string> | null = null;
let installed = false;

/** Load persisted bindings over the defaults (once; idempotent-ish). */
export function loadBindings(): Promise<Record<ShortcutAction, string>> {
  return (async () => {
    const b = defaults();
    for (const a of SHORTCUT_ACTIONS) {
      try {
        const v = await getSetting(storeKey(a.id));
        if (v) b[a.id] = v;
      } catch {
        /* keep default */
      }
    }
    bindings = b;
    return b;
  })();
}

/** Live bindings (defaults until loaded, then persisted overrides). */
export function getBindings(): Record<ShortcutAction, string> {
  return bindings ?? defaults();
}

/** Persist a new binding and apply it immediately. */
export async function setBinding(action: ShortcutAction, key: string): Promise<void> {
  bindings = { ...getBindings(), [action]: key };
  await setSetting(storeKey(action), key);
}

// Keys FocusProvider handles natively (activate/back) — never double-fire.
const NATIVE = new Set(['Enter', 'Escape', 'Backspace', 'MediaPlayPause']);

function isEditable(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable === true;
}

function runAction(action: ShortcutAction): void {
  const reg = getFocusRegistry();
  if (action === 'select') reg.activate();
  else if (action === 'back') reg.back();
  else if (action === 'home') useRouter.getState().navigate('home');
  else useRouter.getState().navigate('search');
}

/** Install the global dispatcher once (App startup). */
export function installShortcuts(): void {
  if (installed) return;
  installed = true;
  void loadBindings();
  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if (NATIVE.has(e.key)) return; // FocusProvider owns these
    const b = getBindings();
    for (const { id } of SHORTCUT_ACTIONS) {
      if (b[id] !== e.key) continue;
      // Single-character bindings must not hijack typing in text fields.
      if (e.key.length === 1 && isEditable(e.target)) return;
      e.preventDefault();
      runAction(id);
      return;
    }
  });
}