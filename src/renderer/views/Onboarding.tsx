import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusItem } from '@/lib/focus';
import {
  hasBackend,
  mdbOauthStart,
  mdbOauthStatus,
  mdbSetClientId,
  onMdbOauthEvent,
  setMdbKey,
  setSetting,
  tmdbValidate,
  type MdbDeviceLogin,
  type MdbOauthStatus,
} from '@/lib/api';

type Step = 'mdb' | 'tmdb';

/**
 * First-run onboarding — two steps:
 *  1. MDBList: OAuth device-code sign-in (recommended) or API key, or skip.
 *  2. TMDB: API key validated live against TMDB, or skip.
 * Finishing (or skipping) sets onboardingDone and opens the app.
 */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>('mdb');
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
  const busyRef = useRef(false);

  const finish = useCallback(async () => {
    await setSetting('onboardingDone', 'true');
    onDone();
  }, [onDone]);

  // Already connected via OAuth (tokens from an earlier run)? → TMDB step.
  useEffect(() => {
    void mdbOauthStatus().then((s) => {
      setStatus(s);
      if (s.connected) setStep('tmdb');
    });
  }, []);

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
      await finish();
      return;
    }
    setTmdbBusy(false);
    setTmdbErr(r.message || 'TMDB rejected this key — check themoviedb.org/settings/api');
  }, [tmdbKey, tmdbBusy, finish]);

  // Step 1 focus
  const cidRef = useFocusItem('onb-cid', { row: 0, col: 0 });
  const connectRef = useFocusItem('onb-connect', { row: 1, col: 0 }, () => void connect());
  const keyInputRef = useFocusItem('onb-input', { row: 2, col: 0 });
  const keyBtnRef = useFocusItem('onb-btn', { row: 3, col: 0 }, submitKey);
  const mdbSkipRef = useFocusItem('onb-mdb-skip', { row: 4, col: 0 }, () => setStep('tmdb'));
  // Step 2 focus
  const tmdbInputRef = useFocusItem('onb-tmdb-input', { row: 0, col: 0 });
  const tmdbBtnRef = useFocusItem('onb-tmdb-btn', { row: 1, col: 0 }, () => void validateTmdb());
  const tmdbSkipRef = useFocusItem('onb-tmdb-skip', { row: 2, col: 0 }, () => void finish());

  if (step === 'tmdb') {
    return (
      <main className="view onboarding" data-testid="onboarding">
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
            e.stopPropagation();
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
          className="onb-btn"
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
        <p className="muted">Step 2 of 2 — MDBList {status?.connected ? 'connected' : 'skipped'}</p>
        {!hasBackend() ? (
          <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
        ) : null}
      </main>
    );
  }

  return (
    <main className="view onboarding" data-testid="onboarding">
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
              e.stopPropagation();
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
              e.stopPropagation();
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
            className="onb-btn"
            data-testid="onb-mdb-skip"
            onClick={() => setStep('tmdb')}
          >
            Skip for now
          </button>
        </>
      )}
      {error ? <p className="error" data-testid="onb-error">{error}</p> : null}
      <p className="muted">Step 1 of 2</p>
      {!hasBackend() ? (
        <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
      ) : null}
    </main>
  );
}
