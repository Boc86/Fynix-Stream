import { useEffect, useState } from 'react';
import { useFocusItem } from '@/lib/focus';
import { useRouter } from '@/app/router';
import { useProfileStore } from '@/app/profiles-store';
import {
  appVersion,
  getActiveProfile,
  hasMdbKey,
  iptvRefresh,
  iptvStatus,
  mdbOauthDisconnect,
  mdbOauthStart,
  mdbOauthStatus,
  onMdbOauthEvent,
  tmdbStatus,
  type MdbDeviceLogin,
  type MdbOauthEvent,
  type MdbOauthStatus,
  type ProfileInfo,
} from '@/lib/api';

function fmtExpiry(ts: number | null): string {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString();
}

/**
 * Settings: MDBList connection (device-code sign-in / disconnect), TMDB
 * status, IPTV playlist refresh, profile switch, app version.
 * D-pad navigable; Escape/Back pops.
 */
export function Settings() {
  const push = useRouter((s) => s.push);
  const pop = useRouter((s) => s.pop);
  const activeProfile = useProfileStore((s) => s.profile);

  const [mdb, setMdb] = useState<MdbOauthStatus | null>(null);
  const [keySet, setHasKey] = useState(false);
  const [tmdb, setTmdb] = useState<{ hasKey: boolean } | null>(null);
  const [iptv, setIptv] = useState<{ channels: number; lastRefresh: number | null } | null>(null);
  const [profile, setProfile] = useState<ProfileInfo | null>(activeProfile ?? null);
  const [version, setVersion] = useState('');
  const [device, setDevice] = useState<MdbDeviceLogin | null>(null);
  const [stage, setStage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      setMdb(await mdbOauthStatus());
      setHasKey(await hasMdbKey());
      setTmdb(await tmdbStatus());
      setIptv(await iptvStatus());
      setProfile(await getActiveProfile());
      setVersion(await appVersion());
    })();
  }, []);

  // device-flow events while signing in
  useEffect(() => {
    const off = onMdbOauthEvent((ev: MdbOauthEvent) => {
      if (ev.stage === 'approved') {
        setStage('Approved — connecting…');
        setDevice(null);
        void (async () => {
          setMdb(await mdbOauthStatus());
          setHasKey(await hasMdbKey());
        })();
        return;
      }
      if (ev.stage === 'error') {
        setStage(ev.message || 'Sign-in failed');
        setDevice(null);
        return;
      }
      if (ev.stage === 'auth-cleared') {
        // Refresh token died server-side — tokens are gone; re-prompt sign-in.
        setStage('Session expired — sign in again');
        setDevice(null);
        void (async () => {
          setMdb(await mdbOauthStatus());
          setHasKey(await hasMdbKey());
        })();
        return;
      }
      setStage(ev.message || ev.stage);
    });
    return off;
  }, []);

  const startSignIn = async () => {
    setBusy(true);
    setStage('Requesting device code…');
    const d = await mdbOauthStart();
    setBusy(false);
    if (!d) {
      setStage('Could not start sign-in — check your connection');
      return;
    }
    setDevice(d);
    setStage(`Enter code ${d.userCode} at ${d.verificationUri}`);
  };

  const disconnect = async () => {
    setBusy(true);
    await mdbOauthDisconnect();
    setBusy(false);
    setDevice(null);
    setStage('');
    setMdb(await mdbOauthStatus());
    setHasKey(await hasMdbKey());
  };

  const doRefreshIptv = async () => {
    setBusy(true);
    setStage('Refreshing IPTV playlists…');
    await iptvRefresh();
    setIptv(await iptvStatus());
    setStage('');
    setBusy(false);
  };

  const backRef = useFocusItem('set-back', { row: -1, col: 0 }, () => pop());
  const signinRef = useFocusItem('set-mdb-signin', { row: 0, col: 0 }, () => void startSignIn());
  const disconnectRef = useFocusItem('set-mdb-disconnect', { row: 0, col: 1 }, () => void disconnect());
  const iptvRef = useFocusItem('set-iptv-refresh', { row: 1, col: 0 }, () => void doRefreshIptv());
  const profilesRef = useFocusItem('set-profiles', { row: 1, col: 1 }, () => push('profiles'));

  const connected = mdb?.connected || keySet;

  return (
    <main data-testid="settings">
      <div className="view">
        <h1>Settings</h1>

        <section className="settings-section">
          <h2>MDBList</h2>
          <p className="muted" data-testid="set-mdb-status">
            {connected
              ? `Connected${mdb?.expiresAt ? ` — token expires ${fmtExpiry(mdb.expiresAt)}` : ''}`
              : 'Not connected — sign in to enable lists, tracking and recommendations'}
          </p>
          {device ? (
            <div className="settings-device" data-testid="set-device-panel">
              <p className="settings-usercode">{device.userCode}</p>
              <p className="muted">
                Open <span className="settings-url">{device.verificationUri}</span> on any device and enter the code.
              </p>
              <p className="muted" data-testid="set-device-stage">{stage}</p>
            </div>
          ) : (
            <div className="btn-row">
              <button
                ref={signinRef}
                className="btn primary"
                data-testid="set-mdb-signin"
                disabled={busy || connected}
                onClick={() => void startSignIn()}
              >
                {connected ? 'Connected' : 'Sign in with MDBList'}
              </button>
              <button
                ref={disconnectRef}
                className="btn"
                data-testid="set-mdb-disconnect"
                disabled={busy || !connected}
                onClick={() => void disconnect()}
              >
                Disconnect
              </button>
            </div>
          )}
          {stage && !device ? <p className="muted" data-testid="set-mdb-stage">{stage}</p> : null}
        </section>

        <section className="settings-section">
          <h2>TMDB</h2>
          <p className="muted" data-testid="set-tmdb-status">
            {tmdb?.hasKey ? 'API key configured — fallback catalog active' : 'No API key — catalog fallback disabled'}
          </p>
        </section>

        <section className="settings-section">
          <h2>Live TV</h2>
          <p className="muted" data-testid="set-iptv-status">
            {iptv ? `${iptv.channels.toLocaleString()} channels` : '…'}
            {iptv?.lastRefresh ? ` — updated ${new Date(iptv.lastRefresh).toLocaleString()}` : ''}
          </p>
          <div className="btn-row">
            <button
              ref={iptvRef}
              className="btn"
              data-testid="set-iptv-refresh"
              disabled={busy}
              onClick={() => void doRefreshIptv()}
            >
              Refresh playlists
            </button>
          </div>
        </section>

        <section className="settings-section">
          <h2>Profile</h2>
          <p className="muted" data-testid="set-profile-name">
            {profile ? profile.name : '—'}
          </p>
          <div className="btn-row">
            <button
              ref={profilesRef}
              className="btn"
              data-testid="set-profiles"
              onClick={() => push('profiles')}
            >
              Switch profile
            </button>
          </div>
        </section>

        <section className="settings-section">
          <h2>About</h2>
          <p className="muted" data-testid="set-version">Fynix Stream {version}</p>
        </section>

        <div className="btn-row">
          <button ref={backRef} className="btn" data-testid="set-back" onClick={() => pop()}>
            Back
          </button>
        </div>
      </div>
    </main>
  );
}
