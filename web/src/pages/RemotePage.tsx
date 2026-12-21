import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import { ErrorText, Group } from '../components/Form.tsx';

/** Code aus „#/unterwegs?code=…“ (steht hinter #, geht also nicht über das Netz) */
export function codeFromHash(hash = location.hash): string | null {
  const m = /^#\/unterwegs\?code=([A-Za-z0-9-]{8,9})$/.exec(hash);
  return m ? m[1] : null;
}

/** Von unterwegs, Gerät noch nicht freigeschaltet: nur Code eingeben, sonst nichts sichtbar. */
export function RemotePage() {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const redeem = async (value: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/remote/redeem', { code: value });
      // Code aus der Adresse entfernen und das Dashboard laden
      location.replace('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Freischalten hat nicht geklappt.');
      setBusy(false);
    }
  };

  useEffect(() => {
    const fromLink = codeFromHash();
    if (fromLink) {
      history.replaceState(null, '', '/');
      void redeem(fromLink);
    }
  }, []);

  return (
    <div class="remote-page">
      <div class="remote-icon">🏡</div>
      <h1>Familien-Dashboard</h1>
      <p class="remote-lead">Dieses Gerät ist für unterwegs noch nicht freigeschaltet.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void redeem(code);
        }}
      >
        <Group footer="Zuhause im Dashboard anmelden, dann oben rechts auf deinen Kreis → „📱 Unterwegs-Zugang“ → „Anderes Gerät freischalten“. Der Code gilt 10 Minuten.">
          <label class="row field">
            <span class="row-label">Code</span>
            <input
              class="remote-code-input"
              value={code}
              placeholder="XXXX-XXXX"
              maxLength={9}
              autoCapitalize="characters"
              autoComplete="one-time-code"
              spellcheck={false}
              onInput={(e) => setCode((e.target as HTMLInputElement).value.toUpperCase())}
            />
          </label>
          <button type="submit" class="row row-button accent" disabled={busy || code.replace(/[^A-Za-z0-9]/g, '').length !== 8}>
            {busy ? 'Schalte frei …' : 'Freischalten'}
          </button>
        </Group>
      </form>
      <ErrorText message={error} />
    </div>
  );
}
