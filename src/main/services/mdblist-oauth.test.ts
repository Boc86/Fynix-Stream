import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeSettingsDb, initSettingsDb, setSetting } from './settings';
import {
  getTokens,
  getValidToken,
  setClientId,
  startDeviceLogin,
  stopDeviceLogin,
} from './mdblist-oauth';

const DEVICE_URL_FRAG = 'device-authorization';
const TOKEN_URL_FRAG = 'oauth/token';

describe('mdblist-oauth (device code flow)', () => {
  let dir: string;
  let fetchCalls: { url: string; body: string }[];
  let fetchQueue: (Record<string, unknown> | Error)[];
  let events: Record<string, unknown>[];
  const realFetch = globalThis.fetch;

  beforeEach(async () => {
    vi.useFakeTimers();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fynix-oauth-'));
    initSettingsDb(path.join(dir, 'app.db'));
    fetchCalls = [];
    fetchQueue = [];
    events = [];
    globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
      fetchCalls.push({ url: String(url), body: String(init?.body ?? '') });
      const next = fetchQueue.shift();
      if (next instanceof Error) throw next;
      return { ok: true, json: async () => next ?? {} };
    }) as typeof fetch;
    const { setOauthNotifier } = await import('./mdblist-oauth');
    setOauthNotifier((ev) => events.push(ev));
  });

  afterEach(() => {
    stopDeviceLogin();
    globalThis.fetch = realFetch;
    vi.useRealTimers();
    closeSettingsDb();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const startResponse = {
    device_code: 'dc1',
    user_code: 'WDJB-MJHT',
    verification_uri: 'https://mdblist.com/oauth/device/',
    verification_uri_complete: 'https://mdblist.com/oauth/device/?user_code=WDJB-MJHT',
    expires_in: 300,
    interval: 5,
  };

  it('startDeviceLogin posts client_id + scope and emits pending', async () => {
    setClientId('cid-123');
    fetchQueue.push(startResponse);
    const r = await startDeviceLogin();
    expect(r.userCode).toBe('WDJB-MJHT');
    expect(r.verificationUriComplete).toContain('user_code=WDJB-MJHT');
    expect(fetchCalls[0].url).toContain(DEVICE_URL_FRAG);
    expect(fetchCalls[0].body).toContain('client_id=cid-123');
    expect(fetchCalls[0].body).toContain('scope=write');
    expect(events[0]).toMatchObject({ stage: 'pending', userCode: 'WDJB-MJHT' });
  });

  it('falls back to the baked-in client id when none is stored', async () => {
    const { getBakedInClientId } = await import('./mdblist-oauth');
    expect(getBakedInClientId()).toHaveLength(40);
    fetchQueue.push(startResponse);
    await startDeviceLogin();
    expect(fetchCalls[0].body).toContain('client_id=' + encodeURIComponent(getBakedInClientId()));
  });

  it('polls until approved and stores tokens', async () => {
    setClientId('cid');
    fetchQueue.push(startResponse);
    fetchQueue.push({ error: 'authorization_pending' });
    fetchQueue.push({ access_token: 'at1', refresh_token: 'rt1', expires_in: 2592000 });
    await startDeviceLogin();
    await vi.advanceTimersByTimeAsync(5000); // poll 1: pending
    expect(fetchCalls.length).toBe(2);
    await vi.advanceTimersByTimeAsync(5000); // poll 2: approved
    const t = getTokens();
    expect(t?.access).toBe('at1');
    expect(t?.refresh).toBe('rt1');
    expect(t && t.expiresAt - Date.now()).toBeGreaterThan(29 * 24 * 3600 * 1000);
    expect(events.some((e) => e.stage === 'approved')).toBe(true);
  });

  it('access_denied stops polling', async () => {
    setClientId('cid');
    fetchQueue.push(startResponse);
    fetchQueue.push({ error: 'access_denied' });
    await startDeviceLogin();
    await vi.advanceTimersByTimeAsync(5000);
    expect(events.some((e) => e.stage === 'denied')).toBe(true);
    const calls = fetchCalls.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(fetchCalls.length).toBe(calls);
  });

  it('slow_down increases the polling interval by 5s', async () => {
    setClientId('cid');
    fetchQueue.push(startResponse);
    fetchQueue.push({ error: 'slow_down' });
    fetchQueue.push({ error: 'authorization_pending' });
    await startDeviceLogin();
    await vi.advanceTimersByTimeAsync(5000); // poll 1: slow_down -> interval 10
    expect(fetchCalls.length).toBe(2);
    await vi.advanceTimersByTimeAsync(5000); // not due yet (10s interval)
    expect(fetchCalls.length).toBe(2);
    await vi.advanceTimersByTimeAsync(5000); // now due: poll 2
    expect(fetchCalls.length).toBe(3);
    expect(fetchCalls[2].body).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code');
  });

  it('getValidToken refreshes an expired token', async () => {
    setClientId('cid');
    setSetting('mdblistOauthAccess', 'old-at');
    setSetting('mdblistOauthRefresh', 'rt-old');
    setSetting('mdblistOauthExpiresAt', String(Date.now() - 1000));
    fetchQueue.push({ access_token: 'new-at', refresh_token: 'new-rt', expires_in: 2592000 });
    const t = await getValidToken();
    expect(t).toBe('new-at');
    expect(fetchCalls[0].url).toContain(TOKEN_URL_FRAG);
    expect(fetchCalls[0].body).toContain('grant_type=refresh_token');
    expect(fetchCalls[0].body).toContain('refresh_token=rt-old');
    expect(getTokens()?.access).toBe('new-at');
  });

  it('getValidToken returns a fresh token without network', async () => {
    setClientId('cid');
    setSetting('mdblistOauthAccess', 'fresh-at');
    setSetting('mdblistOauthRefresh', 'rt');
    setSetting('mdblistOauthExpiresAt', String(Date.now() + 10 * 24 * 3600 * 1000));
    const t = await getValidToken();
    expect(t).toBe('fresh-at');
    expect(fetchCalls.length).toBe(0);
  });

  it('refresh failure clears tokens and emits auth-cleared (Hub parity)', async () => {
    setClientId('cid');
    setSetting('mdblistOauthAccess', 'old-at');
    setSetting('mdblistOauthRefresh', 'rt-old');
    setSetting('mdblistOauthExpiresAt', String(Date.now() - 1000));
    fetchQueue.push({ error: 'invalid_grant' });
    const t = await getValidToken();
    expect(t).toBeNull();
    expect(getTokens()).toBeNull();
    expect(events.some((e) => e.stage === 'auth-cleared')).toBe(true);
  });
});