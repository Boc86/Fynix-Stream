import { describe, it, expect, vi } from 'vitest';
import { Keymap, actionFromEvent } from './keymap';

describe('keymap', () => {
  it('maps Escape/Backspace to back', () => {
    expect(actionFromEvent(new KeyboardEvent('keydown', { key: 'Escape' }))).toEqual({ type: 'back' });
    expect(actionFromEvent(new KeyboardEvent('keydown', { key: 'Backspace' }))).toEqual({ type: 'back' });
  });

  it('maps media seek keys to +/-10s', () => {
    expect(actionFromEvent(new KeyboardEvent('keydown', { key: 'MediaFastForward' }))).toEqual({
      type: 'seek',
      delta: 10,
    });
    expect(actionFromEvent(new KeyboardEvent('keydown', { key: 'MediaRewind' }))).toEqual({
      type: 'seek',
      delta: -10,
    });
  });

  it('maps remote channel keys to channel +/-1', () => {
    expect(actionFromEvent(new KeyboardEvent('keydown', { key: 'MediaChannelUp' }))).toEqual({
      type: 'channel',
      delta: 1,
    });
    expect(actionFromEvent(new KeyboardEvent('keydown', { key: 'MediaChannelDown' }))).toEqual({
      type: 'channel',
      delta: -1,
    });
  });

  it('ignores unmapped keys', () => {
    expect(actionFromEvent(new KeyboardEvent('keydown', { key: 'x' }))).toBeNull();
  });

  it('dispatches actions to the top view handler; no dispatch when popped', () => {
    const km = new Keymap();
    const h = vi.fn();
    km.push('live', h);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaPlayPause', cancelable: true }));
    expect(h).toHaveBeenCalledTimes(1);
    expect(h).toHaveBeenCalledWith({ type: 'play-pause' });
    km.pop('live');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaPlayPause', cancelable: true }));
    expect(h).toHaveBeenCalledTimes(1);
    km.dispose();
  });
});