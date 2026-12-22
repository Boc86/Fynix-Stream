import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FocusProvider, useFocusItem, getFocusRegistry } from './focus';

function Item({ id, row, col, label }: { id: string; row: number; col: number; label: string }) {
  const ref = useFocusItem(id, { row, col });
  return (
    <button ref={ref} data-testid={id}>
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
});