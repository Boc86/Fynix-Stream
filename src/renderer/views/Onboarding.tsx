import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useFocusItem } from '@/lib/focus';
import {
  fanartSetKey,
  getActiveProfile,
  hasBackend,
  mdbOauthStart,
  mdbOauthStatus,
  mdbSetClientId,
  onMdbOauthEvent,
  setMdbKey,
  setSetting,
  tmdbValidate,
  updateProfile,
  type MdbDeviceLogin,
  type MdbOauthStatus,
} from '@/lib/api';

type Step = 'name' | 'mdb' | 'tmdb' | 'fanart' | 'introdb';

/**
 * First-run onboarding — five steps:
 *  1. Name: what to call this profile (renames the default profile).
 *  2. MDBList: OAuth device-code sign-in (recommended) or API key, or skip.
 *  3. TMDB: API key validated live against TMDB, or skip.
 *  4. fanart.tv: API key for title logos on the spotlight/detail pages, or skip.
 *  5. TheIntroDB: optional API key — skip prompts work without it; the key lifts rate limits.
 * Finishing (or skipping) sets onboardingDone and opens the app.
 */
/** Branded shell shared by every onboarding step: Fynix Stream wordmark, the
 *  animated step content (keyed by step so each transition replays), and a
 *  5-segment progress indicator. */
function OnbShell({ step, children }: { step: number; children: ReactNode }) {
  return (
    <main className="view onboarding" data-testid="onboarding">
      <div className="onb-brand">
        <span className="onb-brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
            <path d="M8.5 5.6v12.8c0 .8.9 1.3 1.6.9l10.4-6.4c.6-.4.6-1.4 0-1.8L10.1 4.7c-.7-.4-1.6.1-1.6.9z" />
          </svg>
        </span>
        <span className="onb-brand-name">
          FYNIX<em>STREAM</em>
        </span>
      </div>
      <div className="onb-step" key={step} data-onb-step={step}>
        {children}
      </div>
      <div className="onb-dots" aria-label={`Step ${step} of 5`}>
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={i <= step ? 'on' : ''} />
        ))}
      </div>
    </main>
  );
}

export function Onboarding({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>('name');
  const [profileName, setProfileName] = useState('');
  const [status, setStatus] = useState<MdbOauthStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [device, setDevice] = useState<MdbDeviceLogin | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [tmdbKey, setTmdbKey] = useState('');
  const [tmdbErr, setTmdbErr] = useState<string | null>(null);
  const [tmdbBusy, setTmdbBusy] = useState(false);
  const [fanartKey, setFanartKey] = useState('');
  const [introdbKey, setIntrodbKey] = useState('');
  const busyRef = useRef(false);

  const finish = useCallback(async () => {
    await setSetting('onboardingDone', 'true');
    onDone();
  }, [onDone]);

  // Already connected via OAuth (tokens from an earlier run)? The MDB step
  // render below checks `status.connected`; the name step still comes first.
  useEffect(() => {
    void mdbOauthStatus().then((s) => setStatus(s));
  }, []);

  const submitName = useCallback(async () => {
    const n = profileName.trim();
    if (!n) return;
    const active = await getActiveProfile();
    if (active) await updateProfile(active.id, { name: n });
    const s = await mdbOauthStatus();
    setStatus(s);
    setStep(s.connected ? 'tmdb' : 'mdb');
  }, [profileName]);

  // Device-code login stage events.
  useEffect(() => {
    if (!device) return;
    return onMdbOauthEvent((ev) => {
      setStage(ev.stage);
      if (ev.stage === 'approved') setStep('tmdb');
      else if (ev.stage === 'denied') {
        setError('Access denied on MDBList — press Sign in to retry.');
        setDevice(null);
      } else if (ev.stage === 'expired') {
        setError('Code expired — press Sign in for a new code.');
        setDevice(null);
      } else if (ev.stage === 'error') {
        setError(`MDBList sign-in failed: ${ev.message ?? 'unknown'}`);
        setDevice(null);
      }
    });
  }, [device]);

  const connect = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (clientId.trim()) {
        const s = await mdbSetClientId(clientId.trim());
        setStatus(s);
      }
      const d = await mdbOauthStart();
      if (!d) {
        setError('Could not start sign-in — check the client id and try again.');
        return;
      }
      setDevice(d);
      setStage('pending');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [clientId]);

  const submitKey = useCallback(async () => {
    const k = key.trim();
    if (!k || busy) return;
    setBusy(true);
    setError(null);
    const ok = await setMdbKey(k);
    setBusy(false);
    if (ok) setStep('tmdb');
    else setError('Could not save the API key — try again.');
  }, [key, busy]);

  const validateTmdb = useCallback(async () => {
    const k = tmdbKey.trim();
    if (!k || tmdbBusy) return;
    setTmdbBusy(true);
    setTmdbErr(null);
    const r = await tmdbValidate(k);
    if (r.valid) {
      await setSetting('tmdbApiKey', k);
      setTmdbBusy(false);
      setStep('fanart');
      return;
    }
    setTmdbBusy(false);
    setTmdbErr(r.message || 'TMDB rejected this key — check themoviedb.org/settings/api');
  }, [tmdbKey, tmdbBusy]);

  const submitFanart = useCallback(async () => {
    const k = fanartKey.trim();
    if (k) await fanartSetKey(k);
    setStep('introdb');
  }, [fanartKey]);

  const submitIntrodb = useCallback(async () => {
    const k = introdbKey.trim();
    if (k) await setSetting('introDbApiKey', k);
    await finish();
  }, [introdbKey, finish]);

  // Step 1 focus (name)
  const nameInputRef = useFocusItem('onb-name-input', { row: 0, col: 0 });
  const nameBtnRef = useFocusItem('onb-name-btn', { row: 1, col: 0 }, () => void submitName());
  // Step 2 focus (MDBList)
  const cidRef = useFocusItem('onb-cid', { row: 0, col: 0 });
  const connectRef = useFocusItem('onb-connect', { row: 1, col: 0 }, () => void connect());
  const keyInputRef = useFocusItem('onb-input', { row: 2, col: 0 });
  const keyBtnRef = useFocusItem('onb-btn', { row: 3, col: 0 }, submitKey);
  const mdbSkipRef = useFocusItem('onb-mdb-skip', { row: 4, col: 0 }, () => setStep('tmdb'));
  // Step 3 focus (TMDB)
  const tmdbInputRef = useFocusItem('onb-tmdb-input', { row: 0, col: 0 });
  const tmdbBtnRef = useFocusItem('onb-tmdb-btn', { row: 1, col: 0 }, () => void validateTmdb());
  const tmdbSkipRef = useFocusItem('onb-tmdb-skip', { row: 2, col: 0 }, () => setStep('fanart'));
  // Step 4 focus (fanart.tv)
  const fanartInputRef = useFocusItem('onb-fanart-input', { row: 0, col: 0 });
  const fanartBtnRef = useFocusItem('onb-fanart-btn', { row: 1, col: 0 }, () => void submitFanart());
  const fanartSkipRef = useFocusItem('onb-fanart-skip', { row: 2, col: 0 }, () => setStep('introdb'));
  // Step 5 focus (TheIntroDB)
  const introdbInputRef = useFocusItem('onb-introdb-input', { row: 0, col: 0 });
  const introdbBtnRef = useFocusItem('onb-introdb-btn', { row: 1, col: 0 }, () => void submitIntrodb());
  const introdbSkipRef = useFocusItem('onb-introdb-skip', { row: 2, col: 0 }, () => void finish());

  if (step === 'name') {
    return (
      <OnbShell step={1}>
        <h1>Welcome to Fynix Stream</h1>
        <p className="muted">
          What should we call you? Each profile keeps its own MDBList sign-in, watchlist
          and playback history — you can add more profiles later.
        </p>
        <input
          ref={nameInputRef}
          className="onb-input"
          data-testid="onb-name-input"
          type="text"
          value={profileName}
          placeholder="Your name"
          maxLength={24}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setProfileName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void submitName();
            }
          }}
        />
        <button
          ref={nameBtnRef}
          className="onb-btn"
          data-testid="onb-name-btn"
          onClick={() => void submitName()}
          disabled={profileName.trim().length === 0}
        >
          Continue
        </button>
        {!hasBackend() ? (
          <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
        ) : null}
      </OnbShell>
    );
  }

  if (step === 'fanart') {
    return (
      <OnbShell step={4}>
        <h1>Add title logos</h1>
        <p className="muted">
          fanart.tv provides the logo artwork shown on the spotlight and detail pages. Paste
          your API key from fanart.tv → My Profile → API Keys — or skip and add it later in
          Settings.
        </p>
        <input
          ref={fanartInputRef}
          className="onb-input"
          data-testid="onb-fanart-input"
          type="text"
          value={fanartKey}
          placeholder="fanart.tv API key"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setFanartKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void submitFanart();
            }
          }}
        />
        <button
          ref={fanartBtnRef}
          className="onb-btn"
          data-testid="onb-fanart-btn"
          onClick={() => void submitFanart()}
        >
          Save &amp; continue
        </button>
        <button
          ref={fanartSkipRef}
          className="onb-btn ghost"
          data-testid="onb-fanart-skip"
          onClick={() => setStep('introdb')}
        >
          Skip for now
        </button>
        {!hasBackend() ? (
          <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
        ) : null}
      </OnbShell>
    );
  }

  if (step === 'introdb') {
    return (
      <OnbShell step={5}>
        <h1>Skip intros &amp; credits</h1>
        <p className="muted">
          TheIntroDB supplies the timestamps behind the skip-intro / recap / credits prompts.
          Skipping works without a key — paste one from theintrodb.org only if you want the
          higher rate limits. You can add or change it later in Settings.
        </p>
        <input
          ref={introdbInputRef}
          className="onb-input"
          data-testid="onb-introdb-input"
          type="text"
          value={introdbKey}
          placeholder="TheIntroDB API key (optional)"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setIntrodbKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void submitIntrodb();
            }
          }}
        />
        <button
          ref={introdbBtnRef}
          className="onb-btn"
          data-testid="onb-introdb-btn"
          onClick={() => void submitIntrodb()}
        >
          Save &amp; finish
        </button>
        <button
          ref={introdbSkipRef}
          className="onb-btn ghost"
          data-testid="onb-introdb-skip"
          onClick={() => void finish()}
        >
          Skip for now
        </button>
        {!hasBackend() ? (
          <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
        ) : null}
      </OnbShell>
    );
  }

  if (step === 'tmdb') {
    return (
      <OnbShell step={3}>
        <h1>Add your TMDB key</h1>
        <p className="muted">
          TMDB powers catalogs, search and metadata whenever MDBList is unavailable.
          Paste your v3 API key (or read-access token) from themoviedb.org → Settings → API.
        </p>
        <input
          ref={tmdbInputRef}
          className="onb-input"
          data-testid="onb-tmdb-input"
          type="text"
          value={tmdbKey}
          placeholder="TMDB API key or read-access token"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setTmdbKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void validateTmdb();
            }
          }}
        />
        <button
          ref={tmdbBtnRef}
          className="onb-btn"
          data-testid="onb-tmdb-btn"
          onClick={() => void validateTmdb()}
          disabled={tmdbBusy || tmdbKey.trim().length === 0}
        >
          {tmdbBusy ? 'Validating…' : 'Validate & continue'}
        </button>
        <button
          ref={tmdbSkipRef}
          className="onb-btn ghost"
          data-testid="onb-tmdb-skip"
          onClick={() => void finish()}
        >
          Skip for now
        </button>
        {tmdbErr ? (
          <p className="error" data-testid="onb-tmdb-error">
            {tmdbErr}
          </p>
        ) : null}
        {!hasBackend() ? (
          <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
        ) : null}
      </OnbShell>
    );
  }

  return (
    <OnbShell step={2}>
      <h1>Connect MDBList</h1>
      <p className="muted">
        Fynix Stream uses MDBList for lists, watch tracking and recommendations. Sign in
        with OAuth (recommended), or paste an API key. You can also skip and do this later
        in Settings.
      </p>

      {device ? (
        <div className="onb-device" data-testid="onb-device">
          <p className="muted">
            Enter this code at <strong>{device.verificationUri}</strong> on any device:
          </p>
          <div
            className="onb-code"
            data-testid="onb-code"
            style={{ fontSize: '2.6rem', letterSpacing: '0.35rem', fontWeight: 700, margin: '0.6rem 0' }}
          >
            {device.userCode}
          </div>
          <p className="muted" style={{ wordBreak: 'break-all' }}>{device.verificationUriComplete}</p>
          <p className="muted">
            {stage === 'slowed' ? 'MDBList slowed polling — still waiting…' : 'Waiting for approval…'}
          </p>
        </div>
      ) : (
        <>
          <input
            ref={cidRef}
            className="onb-input"
            data-testid="onb-cid"
            type="text"
            value={clientId}
            placeholder={
              status?.hasClientId
                ? 'Client id saved — Sign in to connect'
                : 'MDBList app client id (mdblist.com/developer)'
            }
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setClientId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void connect();
              }
            }}
          />
          <button
            ref={connectRef}
            className="onb-btn"
            data-testid="onb-connect"
            onClick={() => void connect()}
            disabled={busy || (!clientId.trim() && !status?.hasClientId)}
          >
            {busy ? 'Starting…' : 'Sign in with MDBList'}
          </button>

          <p className="muted" style={{ margin: '1rem 0 0.4rem' }}>Or paste an API key:</p>
          <input
            ref={keyInputRef}
            className="onb-input"
            data-testid="onb-input"
            type="text"
            value={key}
            placeholder="MDBList API key"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submitKey();
              }
            }}
          />
          <button
            ref={keyBtnRef}
            className="onb-btn"
            data-testid="onb-btn"
            onClick={() => void submitKey()}
            disabled={busy || key.trim().length === 0}
          >
            {busy ? 'Connecting…' : 'Use API key'}
          </button>
          <button
            ref={mdbSkipRef}
            className="onb-btn ghost"
            data-testid="onb-mdb-skip"
            onClick={() => setStep('tmdb')}
          >
            Skip for now
          </button>
        </>
      )}
      {error ? <p className="error" data-testid="onb-error">{error}</p> : null}
      {!hasBackend() ? (
        <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
      ) : null}
    </OnbShell>
  );
}
