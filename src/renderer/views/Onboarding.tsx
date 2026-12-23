import { useCallback, useState } from 'react';
import { useFocusItem } from '@/lib/focus';
import { hasBackend, setMdbKey } from '@/lib/api';

/**
 * First-run onboarding: paste the free MDBList API key once (plan D4 — per profile).
 * Shown by App whenever the backend is present but no key is stored.
 */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = useCallback(async () => {
    const k = key.trim();
    if (!k || busy) return;
    setBusy(true);
    setError(null);
    const ok = await setMdbKey(k);
    setBusy(false);
    if (ok) onDone();
    else setError('Could not save the key — try again.');
  }, [key, busy, onDone]);

  const inputRef = useFocusItem('onb-input', { row: 0, col: 0 });
  const btnRef = useFocusItem('onb-btn', { row: 1, col: 0 }, submit);

  return (
    <main className="view onboarding" data-testid="onboarding">
      <h1>Connect MDBList</h1>
      <p className="muted">
        Fynix Stream uses your free MDBList API key for catalogs, search and watch tracking.
        Create one at mdblist.com → Preferences → API.
      </p>
      <input
        ref={inputRef}
        className="onb-input"
        data-testid="onb-input"
        type="text"
        value={key}
        placeholder="MDBList API key"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setKey(e.target.value)}
        onKeyDown={(e) => {
          // keep typing/arrows out of the global focus manager while editing
          if (e.key === 'Escape' && key === '') return; // empty → let global back() work
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <button
        ref={btnRef}
        className="onb-btn"
        data-testid="onb-btn"
        onClick={() => void submit()}
        disabled={busy || key.trim().length === 0}
      >
        {busy ? 'Connecting…' : 'Connect'}
      </button>
      {error ? <p className="error">{error}</p> : null}
      {!hasBackend() ? (
        <p className="muted">Backend bridge unavailable — browser mode, data will stay empty.</p>
      ) : null}
    </main>
  );
}