import { useState } from 'preact/hooks';
import { api, ApiError } from '../lib/api.ts';
import { useStore } from '../lib/store.tsx';
import type { User } from '../lib/types.ts';
import { Sheet } from './Sheet.tsx';
import { ErrorText, Field, Group } from './Form.tsx';
import { PinPad } from './PinPad.tsx';

/** Ersteinrichtung: legt den ersten Admin (ein Elternteil) an. */
export function SetupSheet() {
  const { finishLogin, reloadAuth } = useStore();
  const [step, setStep] = useState<'name' | 'pin' | 'repeat'>('name');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = async (confirmPin: string) => {
    if (confirmPin !== pin) {
      setError('Die PINs stimmen nicht überein. Bitte noch einmal.');
      setPin('');
      setRepeat('');
      setStep('pin');
      return;
    }
    try {
      const { user } = await api.post<{ user: User }>('/api/auth/setup', { name, pin });
      await reloadAuth();
      finishLogin(user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Einrichtung fehlgeschlagen.');
    }
  };

  return (
    <Sheet
      title="Willkommen"
      onClose={() => {}}
      action={step === 'name' ? { label: 'Weiter', onClick: () => setStep('pin'), disabled: !name.trim() } : undefined}
    >
      {step === 'name' && (
        <>
          <p class="sheet-intro">Richte zuerst dich selbst als Elternteil (Admin) ein. Weitere Familienmitglieder legst du danach an.</p>
          <Group>
            <Field label="Name" value={name} onInput={setName} placeholder="z. B. Mama" maxLength={40} autoFocus />
          </Group>
        </>
      )}
      {step === 'pin' && (
        <div class="login-pin">
          <p class="sheet-intro">Wähle eine PIN mit 4 bis 6 Ziffern.</p>
          <PinPad value={pin} onChange={setPin} onSubmit={() => { setError(null); setStep('repeat'); }} />
          <ErrorText message={error} />
        </div>
      )}
      {step === 'repeat' && (
        <div class="login-pin">
          <p class="sheet-intro">PIN zur Sicherheit wiederholen.</p>
          <PinPad value={repeat} onChange={setRepeat} onSubmit={() => save(repeat)} />
          <ErrorText message={error} />
        </div>
      )}
    </Sheet>
  );
}
