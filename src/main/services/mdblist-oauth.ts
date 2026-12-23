// MDBList OAuth — Device Code flow (officially recommended for TV/CLI apps;
// no redirect URI registration needed). Docs: https://api.mdblist.com/docs/authentication/
//
// Flow: startDeviceLogin() -> user types the short user_code at
// verification_uri on any device -> we poll /oauth/token/ every `interval`
// seconds -> tokens persist per-profile (same store as mdblistApiKey).
// API calls then ride `Authorization: Bearer <access>` (see mdblist.ts).
// Access tokens live 30 days; getValidToken() refreshes near expiry.
import { getSetting, setSetting } from './settings';
import { getActiveProfile, getProfileSetting, setProfileSetting } from './profiles';

const TOKEN_URL = 'https://api.mdblist.com/oauth/token/';
const DEVICE_URL = 'https://api.mdblist.com/oauth/device-authorization/';
const REVOKE_URL = 'https://api.mdblist.com/oauth/revoke_token/';
const SCOPE = 'write';
const REFRESH_SKEW_MS = 2 * 24 * 60 * 60 * 1000; // refresh when <2 days remain

// Fynix Stream's MDBList Device Code app (registered at mdblist.com/developer),
// XOR-obfuscated following the Fynix Hub precedent. This baked-in client id is
// the default; the mdblistClientId setting can override it. Client ids are
// public OAuth identifiers (they appear in authorize URLs) — never secrets.
const XOR_KEY = 0xab;
const OBFUSCATED_CLIENT_ID = [
  229, 237, 205, 241, 209, 229, 225, 250, 155, 156, 206, 225, 209, 202, 232, 201,
  234, 204, 193, 209, 157, 253, 158, 243, 211, 195, 146, 202, 154, 252, 226, 195,
  219, 146, 233, 211, 194, 232, 253, 248,
];

function deobfuscate(bytes: number[]): string {
  return Buffer.from(bytes.map((b) => b ^ XOR_KEY)).toString('hex');
}

export function getBakedInClientId(): string {
  return Buffer.from(deobfuscate(OBFUSCATED_CLIENT_ID), 'hex').toString('utf-8');
}

export interface OauthStatus {
  connected: boolean;
  expiresAt: number | null;
  hasClientId: boolean;
}

export interface DeviceLoginStart {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
}

type Notifier = (ev: Record<string, unknown>) => void;

let notifier: Notifier | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pending: { deviceCode: string; interval: number; expiresAt: number } | null = null;

export function setOauthNotifier(fn: Notifier | null): void {
  notifier = fn;
}

function emit(ev: Record<string, unknown>): void {
  console.log('[mdblist-oauth]', String(ev.stage), JSON.stringify(ev).slice(0, 220));
  try {
    notifier?.(ev);
  } catch {
    // renderer may be gone — never let notifications kill the flow
  }
}

export function getClientId(): string {
  const stored = (getSetting('mdblistClientId') || '').trim();
  return stored || getBakedInClientId();
}

export function setClientId(id: string): void {
  setSetting('mdblistClientId', id.trim());
}

// Credentials live per-profile when a profile is active, else in the global KV
// (mirrors mdblist.ts key resolution).
function credStore(): { get: (k: string) => string; set: (k: string, v: string) => void } {
  const p = getActiveProfile();
  if (p) {
    const id = p.id;
    return {
      get: (k) => getProfileSetting(id, k) || '',
      set: (k, v) => setProfileSetting(id, k, v),
    };
  }
  return {
    get: (k) => getSetting(k) || '',
    set: (k, v) => setSetting(k, v),
  };
}

export interface StoredTokens {
  access: string;
  refresh: string;
  expiresAt: number;
}

export function getTokens(): StoredTokens | null {
  const s = credStore();
  const access = s.get('mdblistOauthAccess');
  const refresh = s.get('mdblistOauthRefresh');
  const expiresAt = Number(s.get('mdblistOauthExpiresAt') || 0);
  if (!access || !refresh || !expiresAt) return null;
  return { access, refresh, expiresAt };
}

export function clearTokens(): void {
  const s = credStore();
  s.set('mdblistOauthAccess', '');
  s.set('mdblistOauthRefresh', '');
  s.set('mdblistOauthExpiresAt', '');
}

export function oauthStatus(): OauthStatus {
  const t = getTokens();
  return {
    connected: !!t && t.expiresAt > Date.now(),
    expiresAt: t?.expiresAt ?? null,
    hasClientId: !!getClientId(),
  };
}

async function postForm(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json, text/plain, */*',
      // Hub-parity browser headers: MDBList sits behind Cloudflare bot
      // protection and rejects bare client fingerprints.
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Origin: 'https://mdblist.com',
      Referer: 'https://mdblist.com/',
    },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && !data.error) throw new Error(`HTTP ${res.status}`);
  return data;
}

async function saveTokens(data: Record<string, unknown>): Promise<void> {
  const access = String(data.access_token || '');
  if (!access) throw new Error('token response without access_token');
  const refresh = String(data.refresh_token || '');
  const expiresIn = Number(data.expires_in || 2592000);
  const s = credStore();
  s.set('mdblistOauthAccess', access);
  if (refresh) s.set('mdblistOauthRefresh', refresh);
  s.set('mdblistOauthExpiresAt', String(Date.now() + expiresIn * 1000));
}

// Returns a valid access token, refreshing first when expired/near-expiry.
// Null when there is nothing to use (caller falls back to the API-key param).
// MDBList rotates refresh tokens on every refresh — concurrent callers must
// share ONE refresh (Hub's refreshLock pattern) or the rotation race can
// consume the new refresh token and wipe credentials.
let refreshLock: Promise<string | null> | null = null;

async function refreshTokens(t: StoredTokens): Promise<string | null> {
  const clientId = getClientId();
  if (!clientId) return null;
  try {
    const data = await postForm(TOKEN_URL, {
      grant_type: 'refresh_token',
      refresh_token: t.refresh,
      client_id: clientId,
    });
    if (data.access_token) {
      await saveTokens(data);
      return String(data.access_token);
    }
    clearTokens();
    // Hub parity: a dead refresh token must surface as 'auth-cleared' so the
    // renderer can re-prompt for sign-in (generic 'error' is for flow failures).
    emit({ stage: 'auth-cleared', message: String(data.error || 'refresh failed') });
    return null;
  } catch {
    // network blip — keep the old token if it is not expired yet
    return t.expiresAt > Date.now() ? t.access : null;
  }
}

export async function getValidToken(force = false): Promise<string | null> {
  const t = getTokens();
  if (!t) return null;
  if (!force && t.expiresAt - Date.now() > REFRESH_SKEW_MS) return t.access;
  if (refreshLock) {
    await refreshLock.catch(() => undefined);
    return getTokens()?.access ?? null;
  }
  const p = refreshTokens(t);
  refreshLock = p;
  try {
    return await p;
  } finally {
    if (refreshLock === p) refreshLock = null;
  }
}

export async function disconnect(): Promise<void> {
  const t = getTokens();
  if (t?.refresh) {
    try {
      const clientId = getClientId();
      await postForm(REVOKE_URL, t.refresh ? { token: t.refresh, ...(clientId ? { client_id: clientId } : {}) } : {});
    } catch {
      // best-effort revocation
    }
  }
  cancelPolling();
  pending = null;
  clearTokens();
  emit({ stage: 'disconnected' });
}

function cancelPolling(): void {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

export function stopDeviceLogin(): void {
  cancelPolling();
  pending = null;
}

// Starts the device-code flow and the poll loop. Resolves with what the UI
// must display; stage transitions arrive via the notifier.
export async function startDeviceLogin(): Promise<DeviceLoginStart> {
  const clientId = getClientId();
  if (!clientId) throw new Error('MDBList client id not set');
  cancelPolling();
  const data = await postForm(DEVICE_URL, { client_id: clientId, scope: SCOPE });
  const deviceCode = String(data.device_code || '');
  const userCode = String(data.user_code || '');
  if (!deviceCode || !userCode) {
    throw new Error(`device authorization failed: ${JSON.stringify(data).slice(0, 160)}`);
  }
  const verificationUri = String(data.verification_uri || 'https://mdblist.com/oauth/device/');
  const verificationUriComplete = String(
    data.verification_uri_complete || `${verificationUri}?user_code=${encodeURIComponent(userCode)}`,
  );
  const expiresIn = Number(data.expires_in || 300);
  const me = {
    deviceCode,
    interval: Math.max(Number(data.interval || 5), 1),
    expiresAt: Date.now() + expiresIn * 1000,
  };
  pending = me;
  emit({ stage: 'pending', userCode, verificationUri, verificationUriComplete, expiresIn });
  schedulePoll(me, me.interval * 1000);
  return { userCode, verificationUri, verificationUriComplete, expiresIn };
}

function schedulePoll(me: NonNullable<typeof pending>, delayMs: number): void {
  cancelPolling();
  pollTimer = setTimeout(async () => {
    if (pending !== me) return; // superseded by a newer login attempt
    if (Date.now() > me.expiresAt) {
      pending = null;
      emit({ stage: 'expired' });
      return;
    }
    try {
      const data = await postForm(TOKEN_URL, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: me.deviceCode,
        client_id: getClientId(),
      });
      if (pending !== me) return;
      if (data.access_token) {
        pending = null;
        await saveTokens(data);
        emit({ stage: 'approved' });
        return;
      }
      const err = String(data.error || '');
      if (err && err !== 'authorization_pending') console.log('[mdblist-oauth] poll error:', err);
      if (err === 'authorization_pending') {
        schedulePoll(me, me.interval * 1000);
        return;
      }
      if (err === 'slow_down') {
        me.interval += 5;
        emit({ stage: 'slowed', interval: me.interval });
        schedulePoll(me, me.interval * 1000);
        return;
      }
      pending = null;
      emit({ stage: err === 'access_denied' ? 'denied' : 'error', message: err || 'unknown error' });
    } catch {
      // network blip — retry at the same interval until expiry
      if (pending === me) schedulePoll(me, me.interval * 1000);
    }
  }, delayMs);
  pollTimer.unref?.();
}