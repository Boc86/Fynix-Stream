import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusItem } from '@/lib/focus';
import {
  hasBackend,
  mdbOauthStart,
  mdbOauthStatus,
  mdbSetClientId,
  onMdbOauthEvent,
  setMdbKey,
  type MdbDeviceLogin,
  type MdbOauthStatus,
} from '@/lib/api';

/**
 * First-run onboarding: connect MDBList.
 * Preferred: OAuth device-code sign-in (register an app at mdblist.com/developer).
 * Fallback: paste an API key. Shown by App when the backend is present but
 * MDBList is not configured yet.
 */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [status, setStatus] = useState<MdbOauthStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [device, setDevice] = useState<MdbDeviceLogin | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const busyRef = useRef(false);

  // Already connected via OAuth (e.g. tokens from an earlier run)? Done.
  useEffect(() => {
    void mdbOauthStatus().then((s) => {
      setStatus(s);
      if (s.connected) onDone();
    });
  }, [onDone]);

  // Device-code login stage events (approved / denied / expired / slowed…).
  useEffect(() => {
    if (!device) return;
    return onMdbOauthEvent((ev) => {
      setStage(ev.stage);
      if (ev.stage === 'approved') onDone();
      else if (ev.stage === 'denied') {
        setError('Access denied on MDBList — press Connect to retry.');
        setDevice(null);
      } else if (ev.stage === 'expired') {
        setError('Code expired — press Connect for a new code.');
        setDevice(null);
      } else if (ev.stage === 'error') {
        setError(`MDBList sign-in failed: ${ev.message ?? 'unknown'}`);
        setDevice(null);
      }
    });
  }, [device, onDone]);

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
    if (ok) onDone();
    else setError('Could not save the API key — try again.');
  }, [key, busy, onDone]);

  const cidRef = useFocusItem('onb-cid', { row: 0, col: 0 });
  const connectRef = useFocusItem('onb-connect', { row: 1, col: 0 }, () => void connect());
  const keyInputRef = useFocusItem('onb-input', { row: 2, col: 0 });
  const keyBtnRef = useFocusItem('onb-btn', { row: 3, col: 0 }, submitKey);

  return (
    <main className="view onboarding" data-testid="onboarding">
      <h1>Connect MDBList</h1>
      <p className="muted">
        Fynix Stream uses MDBList for catalogs, search and watch tracking. Sign in with
        OAuth (recommended), or paste an API key below.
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
                ? 'Client id saved — Connect to sign in'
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
        </>
      )}
      {error ? <p className="error" data-testid="onb-error">{error}</p> : null}
      {!hasBackend() ? (
        <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
      ) : null}
    </main>
  );
}