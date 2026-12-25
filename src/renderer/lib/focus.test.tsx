import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { FocusProvider, useFocusItem, getFocusRegistry } from './focus';

function Item({
  id,
  row,
  col,
  label,
  selfNav,
}: {
  id: string;
  row: number;
  col: number;
  label: string;
  selfNav?: boolean;
}) {
  const ref = useFocusItem(id, { row, col });
  return (
    <button ref={ref} data-testid={id} data-selfnav={selfNav ? 'true' : undefined}>
      {label}
    </button>
  );
}

function Grid() {
  return (
    <FocusProvider initial="a">
      <Item id="a" row={0} col={0} label="A" />
      <Item id="b" row={0} col={1} label="B" />
      <Item id="c" row={1} col={0} label="C" />
    </FocusProvider>
  );
}

describe('focus manager', () => {
  it('moves right with ArrowRight and activates with Enter', async () => {
    const user = userEvent.setup();
    render(<Grid />);
    expect(screen.getByTestId('a')).toHaveAttribute('data-focused', 'true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('b')).toHaveAttribute('data-focused', 'true');
    await user.keyboard('{Enter}');
    expect(getFocusRegistry().activations.at(-1)).toBe('b');
  });

  it('wraps/clamps at edges', async () => {
    const user = userEvent.setup();
    render(<Grid />);
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByTestId('a')).toHaveAttribute('data-focused', 'true');
  });

  // LiveTV regression: the channel list is a huge data-selfnav item. Without
  // the guard, ArrowDown/Up ran geometry move() OUT of it into the groups
  // sidebar ("channels jump all over the place"). The list must keep focus.
  it('data-selfnav list keeps focus on vertical arrows', async () => {
    const user = userEvent.setup();
    render(
      <FocusProvider initial="list">
        <Item id="list" row={0} col={0} label="List" selfNav />
        <Item id="below" row={1} col={0} label="Below" />
      </FocusProvider>,
    );
    expect(screen.getByTestId('list')).toHaveAttribute('data-focused', 'true');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('list')).toHaveAttribute('data-focused', 'true');
    await user.keyboard('{ArrowUp}');
    expect(screen.getByTestId('list')).toHaveAttribute('data-focused', 'true');
  });

  // Control: without data-selfnav the same vertical move DOES happen — proves
  // the guard (not a broken move()) is what keeps the list focused.
  it('moves vertically without data-selfnav', async () => {
    const user = userEvent.setup();
    render(
      <FocusProvider initial="a">
        <Item id="a" row={0} col={0} label="A" />
        <Item id="b" row={1} col={0} label="B" />
      </FocusProvider>,
    );
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('b')).toHaveAttribute('data-focused', 'true');
  });

  // LiveTV geometry regression: move() used CENTRE distance, so the tall channel
  // list (centre mid-screen) read as "far away" and Down-from-the-toolbar jumped
  // to the nearer sidebar group instead — the list was unreachable by arrow keys
  // ("channels jump all over the place"). The gap-based metric must pick the list
  // (vertical gap 17) over the group (gap 5 + horizontal misalign 19*1.5 = 33.5).
  it('geometry move() reaches a tall list from the toolbar (gap-based)', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true });
    const user = userEvent.setup();
    render(
      <FocusProvider initial="filter">
        <Item id="grp1" row={0} col={0} label="Group 1" />
        <Item id="grp2" row={1} col={0} label="Group 2" />
        <Item id="filter" row={0} col={2} label="Filter" />
        <Item id="list" row={0} col={1} label="List" />
      </FocusProvider>,
    );
    // Mimic the real LiveTV layout (1920x1080): groups sidebar left, filter at the
    // top of the main column, and the channel list as a tall panel below it.
    const rects: Record<string, DOMRect> = {
      grp1: new DOMRect(48, 131, 298, 42),
      grp2: new DOMRect(48, 181, 298, 42),
      filter: new DOMRect(365, 139, 279, 37),
      list: new DOMRect(365, 193, 1490, 833),
    };
    for (const [id, r] of Object.entries(rects)) {
      screen.getByTestId(id).getBoundingClientRect = () => r;
    }
    expect(screen.getByTestId('filter')).toHaveAttribute('data-focused', 'true');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('list')).toHaveAttribute('data-focused', 'true');
  });

  // Stable-ref regression: useFocusItem used to put the inline `onActivate` arrow
  // in its useCallback deps, so every re-render minted a new callback-ref. React
  // then unregistered+re-registered the item and register() re-armed
  // focusFirstContent (focused===null) — snapping focus back to the top-left item
  // on every re-render ("selection jumps to the groups"). The ref must stay stable
  // so focus survives re-renders.
  it('keeps focus across re-renders when onActivate is an inline arrow', async () => {
    function Harness() {
      const [, setCount] = useState(0);
      // Inline arrows: a fresh identity on every render (the old bug's trigger).
      const aRef = useFocusItem('a', { row: 0, col: 0 }, () => {});
      const bRef = useFocusItem('b', { row: 0, col: 1 }, () => {});
      return (
        <div>
          <button ref={aRef} data-testid="a">
            A
          </button>
          <button ref={bRef} data-testid="b" onClick={() => setCount((c) => c + 1)}>
            B
          </button>
        </div>
      );
    }
    const user = userEvent.setup();
    render(
      <FocusProvider>
        <Harness />
      </FocusProvider>,
    );
    getFocusRegistry().focus('b');
    expect(screen.getByTestId('b')).toHaveAttribute('data-focused', 'true');
    await user.click(screen.getByTestId('b')); // re-render with fresh inline arrows
    // Focus must stay on b — not snap back to a (the top-left item).
    expect(screen.getByTestId('b')).toHaveAttribute('data-focused', 'true');
  });
});