export type Action =
  | { type: 'back' }
  | { type: 'search' }
  | { type: 'home' }
  | { type: 'play-pause' }
  | { type: 'seek'; delta: number }
  | { type: 'channel'; delta: number }
  | { type: 'menu' };

type Handler = (a: Action) => void;

export function actionFromEvent(e: KeyboardEvent): Action | null {
  switch (e.key) {
    case 'Escape':
    case 'Backspace':
      return { type: 'back' };
    case '/':
      return { type: 'search' };
    case 'h':
    case 'H':
      return { type: 'home' };
    case ' ':
    case 'MediaPlayPause':
      return { type: 'play-pause' };
    case 'MediaFastForward':
      return { type: 'seek', delta: 10 };
    case 'MediaRewind':
      return { type: 'seek', delta: -10 };
    case 'ArrowUp':
    case 'MediaChannelUp':
      return { type: 'channel', delta: 1 };
    case 'ArrowDown':
    case 'MediaChannelDown':
      return { type: 'channel', delta: -1 };
    case 'Menu':
    case 'ContextMenuItem':
      return { type: 'menu' };
    default:
      return null;
  }
}

/**
 * Per-view-scoped remote/keyboard action dispatch. The focus manager owns
 * arrows/Enter for navigation; the Keymap owns app-level actions for whichever
 * view is on top of the stack.
 */
export class Keymap {
  private stack: { view: string; handler: Handler }[] = [];

  constructor() {
    window.addEventListener('keydown', this.onKey);
  }
  push(view: string, handler: Handler) {
    this.stack.push({ view, handler });
  }
  pop(view?: string) {
    if (view) {
      this.stack = this.stack.filter(
        (s, i) => !(s.view === view && i === this.stack.length - 1),
      );
    } else {
      this.stack.pop();
    }
  }
  private onKey = (e: KeyboardEvent) => {
    const a = actionFromEvent(e);
    if (!a) return;
    const top = this.stack[this.stack.length - 1];
    if (!top) return;
    e.preventDefault();
    top.handler(a);
  };
  dispose() {
    window.removeEventListener('keydown', this.onKey);
  }
}