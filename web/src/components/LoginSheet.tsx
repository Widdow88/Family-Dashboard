import { useState } from 'preact/hooks';
import { api, ApiError } from '../lib/api.ts';
import { useStore } from '../lib/store.tsx';
import type { User } from '../lib/types.ts';
import { Sheet } from './Sheet.tsx';
import { Avatar } from './Avatar.tsx';
import { PinPad } from './PinPad.tsx';
import { ErrorText } from './Form.tsx';

/** Schritt 1: Person antippen. Schritt 2: PIN eingeben. */
export function LoginSheet() {
  const { auth, finishLogin } = useStore();
  const [person, setPerson] = useState<User | null>(auth.users.length === 1 ? auth.users[0] : null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!person) return;
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.post<{ user: User }>('/api/auth/login', { userId: person.id, pin });
      finishLogin(user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Anmeldung fehlgeschlagen.');
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Anmelden" onClose={() => finishLogin(null)} closeLabel="Abbrechen">
      {!person ? (
        <>
          <p class="sheet-intro">Wer bist du?</p>
          <div class="people">
            {auth.users.map((u) => (
              <button type="button" class="person" onClick={() => setPerson(u)}>
                <Avatar person={u} size={64} />
                <span>{u.name}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div class="login-pin">
          <Avatar person={person} size={64} />
          <p class="sheet-intro">Hallo {person.name}, deine PIN bitte.</p>
          <PinPad value={pin} onChange={setPin} onSubmit={submit} disabled={busy} />
          <ErrorText message={error} />
          {auth.users.length > 1 && (
            <button type="button" class="link-button" onClick={() => { setPerson(null); setPin(''); setError(null); }}>
              Andere Person
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}
