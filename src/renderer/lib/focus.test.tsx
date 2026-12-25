import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
});