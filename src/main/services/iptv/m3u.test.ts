import { describe, expect, it } from 'vitest';
import { parseM3u } from './m3u';

const FIXTURE = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="cnn.us" tvg-name="CNN" group-title="News" tvg-logo="https://x/cnn.png",CNN',
  '#EXTVLCOPT:http-user-agent=Mozilla/5.0',
  '#EXTHTTP:{"referer":"https://www.pluto.tv/"}',
  'https://playout.example/cnn/master.m3u8',
  '#EXTINF:-1 group-title="Sports",ESPN 2',
  'https://playout.example/espn2/index.m3u8',
  '#EXTINF:-1,Unknown Name Only',
  'https://playout.example/unknown/stream.ts',
  'https://orphan.example/no-extinf.m3u8',
].join('\n');

describe('parseM3u', () => {
  it('parses attributes, groups, logos and merged header lines', () => {
    const ch = parseM3u(FIXTURE);
    expect(ch).toHaveLength(3); // the orphan URL is dropped
    const cnn = ch[0];
    expect(cnn.name).toBe('CNN');
    expect(cnn.group).toBe('News');
    expect(cnn.tvgId).toBe('cnn.us');
    expect(cnn.logo).toBe('https://x/cnn.png');
    expect(cnn.url).toBe('https://playout.example/cnn/master.m3u8');
    expect(cnn.headers).toEqual({
      'http-user-agent': 'Mozilla/5.0',
      referer: 'https://www.pluto.tv/',
    });
  });

  it('falls back: missing display name → tvg-name → Unknown; missing group → Ungrouped', () => {
    const ch = parseM3u(FIXTURE);
    expect(ch[1].name).toBe('ESPN 2');
    expect(ch[1].group).toBe('Sports');
    expect(ch[1].headers).toBeUndefined();
    const only = parseM3u('#EXTINF:-1 tvg-name="Fallback Name",\nhttps://x/f.m3u8');
    expect(only[0].name).toBe('Fallback Name');
    const bare = parseM3u('#EXTINF:-1,\nhttps://x/b.m3u8');
    expect(bare[0].name).toBe('Unknown');
    expect(bare[0].group).toBe('Ungrouped');
  });

  it('handles CRLF line endings', () => {
    const ch = parseM3u('#EXTINF:-1 group-title="News",CNN\r\nhttps://x/cnn.m3u8\r\n');
    expect(ch).toHaveLength(1);
    expect(ch[0].group).toBe('News');
  });

  it('ignores malformed EXTHTTP but keeps the channel', () => {
    const ch = parseM3u('#EXTINF:-1,X\n#EXTHTTP:{broken json\nhttps://x/x.m3u8');
    expect(ch).toHaveLength(1);
    expect(ch[0].headers).toBeUndefined();
  });

  it('names with commas survive (split on first comma only)', () => {
    const ch = parseM3u('#EXTINF:-1 group-title="G",CCX, The Series\nhttps://x/c.m3u8');
    expect(ch[0].name).toBe('CCX, The Series');
  });

  it('recovers the title from rows with an embedded attribute blob', () => {
    // combined-playlist.m3u quirk: a second attribute blob after the first comma
    const ch = parseM3u(
      '#EXTINF:-1 group-title="Persiana",-1 tvg-id="4Afghanistan.fr@SD",4 Afghanistan\nhttps://x/a.m3u8',
    );
    expect(ch[0].name).toBe('4 Afghanistan');
    expect(ch[0].tvgId).toBe('4Afghanistan.fr@SD');
    expect(ch[0].group).toBe('Persiana');
  });
});