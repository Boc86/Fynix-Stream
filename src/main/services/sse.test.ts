import { describe, expect, it } from 'vitest';
import { parseSseBuffer, toStreamSource } from './sse';

describe('parseSseBuffer', () => {
  it('parses complete data lines and keeps the partial tail in rest', () => {
    const { events, rest } = parseSseBuffer('data: {"type":"source"}\ndata: {"type":"done"}\ndata: {"typ');
    expect(events).toEqual([{ type: 'source' }, { type: 'done' }]);
    expect(rest).toBe('data: {"typ');
  });

  it('skips malformed JSON and non-data lines (comments, blank)', () => {
    const { events, rest } = parseSseBuffer(': ping\n\ndata: not-json\ndata: {"type":"done"}\n');
    expect(events).toEqual([{ type: 'done' }]);
    expect(rest).toBe('');
  });

  it('handles an empty buffer', () => {
    expect(parseSseBuffer('')).toEqual({ events: [], rest: '' });
  });

  it('handles a buffer with no complete lines', () => {
    const { events, rest } = parseSseBuffer('data: {"type":"x"}');
    expect(events).toEqual([]);
    expect(rest).toBe('data: {"type":"x"}');
  });
});

describe('toStreamSource', () => {
  it('maps a source event with a url', () => {
    expect(
      toStreamSource({ type: 'source', source: { source: 'vidlink', label: 'VidLink', url: 'https://x/y.m3u8' } }),
    ).toEqual({ key: 'vidlink', label: 'VidLink', url: 'https://x/y.m3u8' });
  });

  it('falls back to the source key when label is missing', () => {
    expect(toStreamSource({ type: 'source', source: { source: 'meowtv', url: 'u' } })?.label).toBe('meowtv');
  });

  it('ignores non-source events and url-less sources', () => {
    expect(toStreamSource({ type: 'meta', meta: {} })).toBeNull();
    expect(toStreamSource({ type: 'done', total: 0 })).toBeNull();
    expect(toStreamSource({ type: 'source', source: { url: '' } })).toBeNull();
    expect(toStreamSource({ type: 'source' })).toBeNull();
  });
});