import { useEffect, useState } from 'react';
import { useFocusItem } from '@/lib/focus';
import { LANGUAGES } from '@/lib/language';
import {
  SHORTCUT_ACTIONS,
  getBindings,
  keyLabel,
  loadBindings,
  setBinding,
  type ShortcutAction,
} from '@/lib/shortcuts';
import { useRouter } from '@/app/router';
import { useProfileStore } from '@/app/profiles-store';
import {
  appVersion,
  epgRefresh,
  epgSetSources,
  epgStatus,
  fanartSetKey,
  fanartStatus,
  getActiveProfile,
  getSetting,
  hasMdbKey,
  iptvRefresh,
  iptvStatus,
  mdbOauthDisconnect,
  mdbOauthStart,
  mdbOauthStatus,
  onEpgProgress,
  onMdbOauthEvent,
  setSetting,
  tmdbStatus,
  tmdbValidate,
  type EpgSourceStatus,
  type EpgStatus,
  type MdbDeviceLogin,
  type MdbOauthEvent,
  type MdbOauthStatus,
  type ProfileInfo,
} from '@/lib/api';

function fmtExpiry(ts: number | null): string {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString();
}

/** One EPG source toggle (D-pad focusable; rendered in a 2-column grid). */
function SourceToggle({
  src,
  pos,
  onToggle,
}: {
  src: EpgSourceStatus;
  pos: { row: number; col: number };
  onToggle: () => void;
}) {
  const ref = useFocusItem(`set-epg-src-${src.id}`, pos, onToggle);
  return (
    <button
      ref={ref}
      className={`btn src-toggle${src.enabled ? ' on' : ''}`}
      data-testid={`set-epg-src-${src.id}`}
      onClick={onToggle}
    >
      <span className="src-dot" aria-hidden="true" />
      <span className="src-label">{src.label}</span>
      {src.error ? (
        <span className="src-err" title={src.error}>
          ⚠
        </span>
      ) : null}
    </button>
  );
}

/** One programmable shortcut row: capture the next key the user presses. */
function ShortcutRow({
  action,
  pos,
  binding,
  capturing,
  onCapture,
}: {
  action: (typeof SHORTCUT_ACTIONS)[number];
  pos: { row: number; col: number };
  binding: string;
  capturing: boolean;
  onCapture: () => void;
}) {
  const ref = useFocusItem(`set-shortcut-${action.id}`, pos, onCapture);
  return (
    <div className="shortcut-row">
      <span className="shortcut-name">
        {action.label}
        <span className="muted shortcut-hint"> — {action.hint}</span>
      </span>
      <span
        className={`shortcut-key${capturing ? ' capturing' : ''}`}
        data-testid={`shortcut-key-${action.id}`}
      >
        {capturing ? 'Press a key…' : keyLabel(binding)}
      </span>
      <button
        ref={ref}
        className={`btn${capturing ? ' primary' : ''}`}
        data-testid={`set-shortcut-${action.id}`}
        onClick={onCapture}
      >
        {capturing ? 'Capturing…' : 'Capture'}
      </button>
    </div>
  );
}

/**
 * Settings: MDBList connection (device-code sign-in / disconnect), TMDB
 * status, Live TV (playlist refresh + channel manager), EPG guide (source
 * toggles + manual refresh + progress), playback (autoplay), profile switch,
 * app version. D-pad navigable; Escape/Back pops.
 */
export function Settings() {
  const push = useRouter((s) => s.push);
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
  const [epg, setEpg] = useState<EpgStatus | null>(null);
  const [epgStage, setEpgStage] = useState('');
  const [epgBusy, setEpgBusy] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [defaultLanguage, setDefaultLanguage] = useState('');
  const [hiddenCount, setHiddenCount] = useState(0);
  const [bindings, setBindingsState] = useState<Record<ShortcutAction, string>>(getBindings());
  const [capturing, setCapturing] = useState<ShortcutAction | null>(null);
  const [fanart, setFanart] = useState<{ hasKey: boolean } | null>(null);
  const [fanartInput, setFanartInput] = useState('');
  const [fanartErr, setFanartErr] = useState<string | null>(null);
  const [tmdbInput, setTmdbInput] = useState('');
  const [tmdbErr, setTmdbErr] = useState<string | null>(null);
  const [tmdbBusy, setTmdbBusy] = useState(false);
  const [introDbInput, setIntroDbInput] = useState('');
  const [introDbHas, setIntroDbHas] = useState(false);

  // persisted shortcut bindings
  useEffect(() => {
    void loadBindings().then(setBindingsState);
  }, []);

  // Capture phase wins over the global dispatcher; modifier-only presses are
  // ignored so the user can press the remote's actual button.
  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const action = capturing;
      setCapturing(null);
      void setBinding(action, e.key).then(() => setBindingsState(getBindings()));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing]);

  useEffect(() => {
    void (async () => {
      setMdb(await mdbOauthStatus());
      setHasKey(await hasMdbKey());
      setTmdb(await tmdbStatus());
      setIptv(await iptvStatus());
      setProfile(await getActiveProfile());
      setVersion(await appVersion());
      setEpg(await epgStatus());
      setAutoplay((await getSetting('autoplayNext')) === '1');
      setDefaultLanguage((await getSetting('defaultLanguage')) ?? '');
      setFanart(await fanartStatus());
      setFanartInput((await getSetting('fanartApiKey')) ?? '');
      setTmdbInput((await getSetting('tmdbApiKey')) ?? '');
      const ik = (await getSetting('introDbApiKey')) ?? '';
      setIntroDbInput(ik);
      setIntroDbHas(!!ik.trim());
      try {
        const h = await getSetting('livetvHidden');
        const arr: unknown = h ? JSON.parse(h) : [];
        setHiddenCount(Array.isArray(arr) ? arr.length : 0);
      } catch {
        setHiddenCount(0);
      }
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

  // EPG progress (background or manual refresh)
  useEffect(() => {
    const off = onEpgProgress((p) => {
      setEpgStage(p.message);
      if (p.phase === 'done' || p.phase === 'error') {
        setEpgBusy(false);
        void epgStatus().then(setEpg);
      }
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

  const toggleSource = async (s: EpgSourceStatus) => {
    if (!epg) return;
    const enabled = epg.sources.filter((x) => x.enabled).map((x) => x.id);
    const next = s.enabled ? enabled.filter((id) => id !== s.id) : [...enabled, s.id];
    await epgSetSources(next);
    setEpg(await epgStatus());
  };

  const doRefreshEpg = async () => {
    setEpgBusy(true);
    setEpgStage('Refreshing guide…');
    try {
      await epgRefresh();
    } catch (e) {
      setEpgStage(`Refresh failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    setEpg(await epgStatus());
    setEpgBusy(false);
  };

  const saveFanartKey = async () => {
    const k = fanartInput.trim();
    if (!k) return;
    try {
      await fanartSetKey(k);
      setFanart({ hasKey: true });
      setFanartErr(null);
    } catch (e) {
      setFanartErr(e instanceof Error ? e.message : String(e));
    }
  };

  const saveTmdbKey = async () => {
    const k = tmdbInput.trim();
    if (!k || tmdbBusy) return;
    setTmdbBusy(true);
    setTmdbErr(null);
    try {
      const r = await tmdbValidate(k);
      if (!r.valid) {
        setTmdbErr(r.message || 'TMDB rejected this key — check themoviedb.org/settings/api');
        setTmdbBusy(false);
        return;
      }
      await setSetting('tmdbApiKey', k);
      setTmdb({ hasKey: true });
    } catch (e) {
      setTmdbErr(e instanceof Error ? e.message : String(e));
    }
    setTmdbBusy(false);
  };

  const saveIntroDbKey = async () => {
    const k = introDbInput.trim();
    if (!k) return;
    await setSetting('introDbApiKey', k);
    setIntroDbHas(true);
  };

  const toggleAutoplay = async () => {
    const v = autoplay ? '0' : '1';
    await setSetting('autoplayNext', v);
    setAutoplay(!autoplay);
  };

  // Cycle the preferred subtitle language: Off → English → … → Arabic → Off.
  const cycleLanguage = async () => {
    const opts = ['', ...LANGUAGES];
    const next = opts[(opts.indexOf(defaultLanguage) + 1) % opts.length];
    await setSetting('defaultLanguage', next);
    setDefaultLanguage(next);
  };

  const srcCount = epg?.sources.length ?? 6;
  const epgRow = 6 + Math.ceil(srcCount / 2); // rows 0-5: mdb, profiles, tmdb, fanart, introdb, iptv
  const shortcutRow = epgRow + 3; // after default language (epgRow + 2)

  const signinRef = useFocusItem('set-mdb-signin', { row: 0, col: 0 }, () => void startSignIn());
  const disconnectRef = useFocusItem('set-mdb-disconnect', { row: 0, col: 1 }, () => void disconnect());
  const iptvRef = useFocusItem('set-iptv-refresh', { row: 5, col: 0 }, () => void doRefreshIptv());
  const manageRef = useFocusItem('set-manage-channels', { row: 5, col: 1 }, () => push('channels'));
  const epgRefreshRef = useFocusItem('set-epg-refresh', { row: epgRow, col: 0 }, () => void doRefreshEpg());
  const autoplayRef = useFocusItem('set-autoplay', { row: epgRow + 1, col: 0 }, () => void toggleAutoplay());
  const langRef = useFocusItem('set-default-language', { row: epgRow + 2, col: 0 }, () => void cycleLanguage());
  const tmdbInputRef = useFocusItem('set-tmdb-input', { row: 2, col: 0 });
  const tmdbSaveRef = useFocusItem('set-tmdb-save', { row: 2, col: 1 }, () => void saveTmdbKey());
  const fanartInputRef = useFocusItem('set-fanart-input', { row: 3, col: 0 });
  const fanartSaveRef = useFocusItem('set-fanart-save', { row: 3, col: 1 }, () => void saveFanartKey());
  const introdbInputRef = useFocusItem('set-introdb-input', { row: 4, col: 0 });
  const introdbSaveRef = useFocusItem('set-introdb-save', { row: 4, col: 1 }, () => void saveIntroDbKey());
  const profilesRef = useFocusItem('set-profiles', { row: 1, col: 0 }, () => push('profiles'));

  const connected = mdb?.connected || keySet;

  return (
    <main data-testid="settings">
      <div className="view">
        <h1>Settings</h1>

        <div className="settings-group">
          <div className="settings-group-title">Account</div>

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
        </div>

        <div className="settings-group">
          <div className="settings-group-title">Catalog</div>

        <section className="settings-section">
          <h2>TMDB</h2>
          <p className="muted" data-testid="set-tmdb-status">
            {tmdb?.hasKey ? 'API key configured — fallback catalog active' : 'No API key — catalog fallback disabled (themoviedb.org → Settings → API)'}
          </p>
          <div className="btn-row">
            <input
              ref={tmdbInputRef}
              className="picker-input"
              data-testid="set-tmdb-input"
              type="text"
              value={tmdbInput}
              placeholder="TMDB API key"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setTmdbInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void saveTmdbKey();
                }
              }}
            />
            <button
              ref={tmdbSaveRef}
              className="btn"
              data-testid="set-tmdb-save"
              disabled={tmdbInput.trim().length === 0 || tmdbBusy}
              onClick={() => void saveTmdbKey()}
            >
              {tmdbBusy ? 'Checking…' : 'Save key'}
            </button>
          </div>
          {tmdbErr ? (
            <p className="muted settings-err" data-testid="set-tmdb-err">{tmdbErr}</p>
          ) : null}
        </section>

        <section className="settings-section">
          <h2>Title Logos</h2>
          <p className="muted" data-testid="set-fanart-status">
            {fanart?.hasKey
              ? 'fanart.tv key configured — logos show on the spotlight and detail pages'
              : 'No fanart.tv API key — title logos disabled (fanart.tv → My Profile → API Keys)'}
          </p>
          <div className="btn-row">
            <input
              ref={fanartInputRef}
              className="picker-input"
              data-testid="set-fanart-input"
              type="text"
              value={fanartInput}
              placeholder="fanart.tv API key"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setFanartInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void saveFanartKey();
                }
              }}
            />
            <button
              ref={fanartSaveRef}
              className="btn"
              data-testid="set-fanart-save"
              disabled={fanartInput.trim().length === 0}
              onClick={() => void saveFanartKey()}
            >
              Save key
            </button>
          </div>
          {fanartErr ? (
            <p className="muted settings-err" data-testid="set-fanart-err">{fanartErr}</p>
          ) : null}
        </section>

        <section className="settings-section">
          <h2>Skip Intros</h2>
          <p className="muted" data-testid="set-introdb-status">
            {introDbHas
              ? 'TheIntroDB key configured — skip prompts run against higher rate limits'
              : 'Skip prompts (intros / recaps / credits) work without a key — add one at theintrodb.org to lift rate limits'}
          </p>
          <div className="btn-row">
            <input
              ref={introdbInputRef}
              className="picker-input"
              data-testid="set-introdb-input"
              type="text"
              value={introDbInput}
              placeholder="TheIntroDB API key (optional)"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setIntroDbInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void saveIntroDbKey();
                }
              }}
            />
            <button
              ref={introdbSaveRef}
              className="btn"
              data-testid="set-introdb-save"
              disabled={introDbInput.trim().length === 0}
              onClick={() => void saveIntroDbKey()}
            >
              Save key
            </button>
          </div>
        </section>
        </div>

        <div className="settings-group">
          <div className="settings-group-title">Live TV</div>

        <section className="settings-section">
          <h2>Live TV</h2>
          <p className="muted" data-testid="set-iptv-status">
            {iptv ? `${iptv.channels.toLocaleString()} channels` : '…'}
            {iptv?.lastRefresh ? ` — updated ${new Date(iptv.lastRefresh).toLocaleString()}` : ''}
          </p>
          <p className="muted" data-testid="set-hidden-count">
            {hiddenCount > 0
              ? `${hiddenCount.toLocaleString()} channels hidden`
              : 'All channels visible'}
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
            <button
              ref={manageRef}
              className="btn"
              data-testid="set-manage-channels"
              onClick={() => push('channels')}
            >
              Manage channels…
            </button>
          </div>
        </section>

        <section className="settings-section">
          <h2>EPG Guide</h2>
          <p className="muted" data-testid="set-epg-status">
            {epg
              ? `${epg.programmes.toLocaleString()} programmes · ${epg.mapped.toLocaleString()}/${epg.totalChannels.toLocaleString()} channels matched` +
                (epg.lastRefresh ? ` — updated ${new Date(epg.lastRefresh).toLocaleString()}` : '')
              : '…'}
          </p>
          <div className="src-grid" data-testid="set-epg-sources">
            {(epg?.sources ?? []).map((s, i) => (
              <SourceToggle
                key={s.id}
                src={s}
                pos={{ row: 4 + Math.floor(i / 2), col: i % 2 }}
                onToggle={() => void toggleSource(s)}
              />
            ))}
          </div>
          <div className="btn-row">
            <button
              ref={epgRefreshRef}
              className="btn"
              data-testid="set-epg-refresh"
              disabled={busy || epgBusy || !!epg?.refreshing}
              onClick={() => void doRefreshEpg()}
            >
              {epgBusy || epg?.refreshing ? 'Refreshing…' : 'Refresh guide now'}
            </button>
          </div>
          {epgStage ? (
            <p className="muted" data-testid="set-epg-stage">
              {epgStage}
            </p>
          ) : null}
        </section>
        </div>

        <div className="settings-group">
          <div className="settings-group-title">Playback</div>

        <section className="settings-section">
          <h2>Playback</h2>
          <div className="btn-row">
            <button
              ref={autoplayRef}
              className={`btn${autoplay ? ' primary' : ''}`}
              data-testid="set-autoplay"
              onClick={() => void toggleAutoplay()}
            >
              Auto-play next episode: {autoplay ? 'On' : 'Off'}
            </button>
          </div>
          <p className="muted">When on, the next episode starts automatically after the current one ends.</p>
          <div className="btn-row">
            <button
              ref={langRef}
              className="btn"
              data-testid="set-default-language"
              onClick={() => void cycleLanguage()}
            >
              Default language: {defaultLanguage || 'Off'}
            </button>
          </div>
          <p className="muted">Auto-selects a matching subtitle track when playback starts.</p>
        </section>
        </div>

        <div className="settings-group">
          <div className="settings-group-title">Remote</div>

        <section className="settings-section">
          <h2>Remote &amp; Shortcuts</h2>
          <p className="muted" data-testid="set-shortcuts-hint">
            Program a USB remote: press Capture, then the key or button it sends. Search also
            answers to S; the player accepts play/pause, fast-forward and rewind media keys.
          </p>
          <div className="shortcut-list" data-testid="set-shortcuts">
            {SHORTCUT_ACTIONS.map((a, i) => (
              <ShortcutRow
                key={a.id}
                action={a}
                pos={{ row: shortcutRow + i, col: 0 }}
                binding={bindings[a.id]}
                capturing={capturing === a.id}
                onCapture={() => setCapturing((c) => (c === a.id ? null : a.id))}
              />
            ))}
          </div>
        </section>
        </div>

        <div className="settings-group">
          <div className="settings-group-title">About</div>

        <section className="settings-section">
          <h2>About</h2>
          <p className="muted" data-testid="set-version">Fynix Stream {version}</p>
        </section>
        </div>
      </div>
    </main>
  );
}