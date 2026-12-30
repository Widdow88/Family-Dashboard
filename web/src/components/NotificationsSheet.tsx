import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import { currentSubscription, disablePush, enablePush, isIos, pushDiagnostics, pushSupport } from '../lib/push.ts';
import { useStore } from '../lib/store.tsx';
import { Sheet } from './Sheet.tsx';
import { ErrorText, Field, Group, Toggle } from './Form.tsx';

type Kind = 'waste' | 'birthdays' | 'calendar' | 'todos';
type Rules = Record<Kind, { enabled: boolean; time: string }> & { doorbell: { enabled: boolean }; garage: { enabled: boolean }; laundry: { enabled: boolean }; oven: { enabled: boolean }; ntfy: { enabled: boolean } };
interface Settings {
  server: string;
  topic: string;
  rules: Rules;
  /** Türklingel eingerichtet? */
  doorbell: boolean;
  /** Garagentor mit „abends automatisch schließen“ eingerichtet? */
  garage: boolean;
  /** Hausgeräte: Waschmaschine & Co. bzw. Backofen über Home Connect vorhanden? */
  laundry: boolean;
  oven: boolean;
  /** Mitteilungen in der App: Schlüssel fürs Abo, Anzahl der Geräte dieser Person */
  push: { publicKey: string; devices: number };
}

const PUSH_HINT: Record<string, string> = {
  'needs-https': 'Geht nur über die Adresse für unterwegs (https). Unter „📱 Unterwegs-Zugang“ dieses Gerät freischalten und das Dashboard von dort öffnen.',
  'needs-homescreen': 'Auf dem iPhone/iPad erst in Safari „Teilen → Zum Home-Bildschirm“ wählen und das Dashboard über das neue Symbol öffnen (ab iOS 16.4).',
  unsupported: 'Dieser Browser kann keine Mitteilungen empfangen.',
  denied: 'Mitteilungen sind für das Dashboard in den Einstellungen des Geräts ausgeschaltet.',
  'denied-ios':
    'Geht nur in der App vom Home-Bildschirm, die über die Adresse für unterwegs (https) angelegt wurde – nicht in einem Fenster mit ✕ und nicht über die Heimnetz-Adresse. Ist es diese App: iPhone-Einstellungen → Mitteilungen → Familie (Name des Symbols) erlauben.',
};

const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: 'waste', label: '🗑️ Müll am Vorabend', hint: 'Welche Tonne morgen abgeholt wird' },
  { kind: 'birthdays', label: '🎂 Geburtstage', hint: 'Wer heute Geburtstag hat' },
  { kind: 'calendar', label: '📅 Termine des Tages', hint: 'Die Termine von heute aus TimeTree' },
  { kind: 'todos', label: '✅ Meine To-Dos', hint: 'Mir zugewiesene To-Dos, die heute fällig oder überfällig sind' },
];

/** „Benachrichtigungen“: pro Person einstellen, worüber sie in der App bzw. per ntfy benachrichtigt wird. */
export function NotificationsSheet({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [rules, setRules] = useState<Rules | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testState, setTestState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [copied, setCopied] = useState(false);
  const topicInput = useRef<HTMLInputElement>(null);
  const support = pushSupport();
  const { auth } = useStore();
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    api
      .get<Settings>('/api/me/notifications')
      .then(async (s) => {
        setSettings(s);
        setRules(s.rules);
        const sub = await currentSubscription();
        setPushOn(sub !== null);
        // Abo beim Server auffrischen (z. B. nach neuer Anmeldung dieses Geräts)
        if (sub) setSettings(await api.post<Settings>('/api/me/push', sub.toJSON()));
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Laden hat nicht geklappt.'));
  }, []);

  const save = async () => {
    if (!rules) return;
    setBusy(true);
    setError(null);
    try {
      await api.put('/api/me/notifications', { rules });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Speichern hat nicht geklappt.');
      setBusy(false);
    }
  };

  const sendTest = async () => {
    setTestState('sending');
    setError(null);
    try {
      await api.post('/api/me/notifications/test');
      setTestState('sent');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Senden hat nicht geklappt.');
      setTestState('idle');
    }
  };

  const renewTopic = async () => {
    if (!confirm('Neuen Kanal erstellen? Danach musst du ihn in der ntfy-App neu abonnieren.')) return;
    try {
      const s = await api.post<Settings>('/api/me/notifications/topic');
      setSettings(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hat nicht geklappt.');
    }
  };

  const copy = async (input: HTMLInputElement | null) => {
    if (!settings) return;
    try {
      // Im Heimnetz ohne HTTPS gibt es die Zwischenablage-Schnittstelle oft nicht → Text markieren
      await navigator.clipboard.writeText(settings.topic);
      setCopied(true);
    } catch {
      input?.select();
    }
  };

  // Wirkt sofort (die Erlaubnis muss direkt aus dem Tippen kommen)
  const togglePush = async (on: boolean) => {
    if (!settings) return;
    setPushBusy(true);
    setError(null);
    try {
      if (on) await enablePush(settings.push.publicKey);
      else await disablePush();
      setPushOn(on);
      setSettings(await api.get<Settings>('/api/me/notifications'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hat nicht geklappt.');
    } finally {
      setPushBusy(false);
    }
  };

  const setNtfy = (enabled: boolean) => rules && setRules({ ...rules, ntfy: { enabled } });
  const setDoorbell = (enabled: boolean) => rules && setRules({ ...rules, doorbell: { enabled } });
  const setGarage = (enabled: boolean) => rules && setRules({ ...rules, garage: { enabled } });
  const setLaundry = (enabled: boolean) => rules && setRules({ ...rules, laundry: { enabled } });
  const setOven = (enabled: boolean) => rules && setRules({ ...rules, oven: { enabled } });
  const update = (kind: Kind, change: Partial<Rules[Kind]>) => rules && setRules({ ...rules, [kind]: { ...rules[kind], ...change } });
  const customServer = settings && settings.server !== 'https://ntfy.sh';

  return (
    <Sheet title="Benachrichtigungen" onClose={onClose} action={{ label: 'Sichern', disabled: busy || !rules, onClick: () => void save() }}>
      <p class="sheet-intro">Benachrichtigungen kommen als Mitteilung aufs Handy: direkt hier in der Dashboard-App und/oder über die kostenlose App „ntfy“.</p>

      {settings && rules && (
        <Group
          footer={
            support === 'ok'
              ? `Gilt für dieses Gerät und wirkt sofort.${settings.push.devices > (pushOn ? 1 : 0) ? ` Insgesamt bekommen ${settings.push.devices} deiner Geräte Mitteilungen in der App.` : ''}`
              : support === 'needs-https' && auth.publicUrl
                ? `Diese App ist über ${location.host} ohne https geöffnet – dort gehen keine Mitteilungen. In Safari ${auth.publicUrl.replace(/^https:\/\//, '')} öffnen, „Teilen → Zum Home-Bildschirm“, die neue App per Code freischalten (hier unter „📱 Unterwegs-Zugang → Anderes Gerät freischalten“) und dort einschalten.`
                : `${PUSH_HINT[support === 'denied' && isIos() ? 'denied-ios' : support]} (${pushDiagnostics()})`
          }
        >
          <Toggle label="📱 Mitteilungen in dieser App" checked={pushOn} disabled={support !== 'ok' || pushBusy} onChange={(on) => void togglePush(on)} />
          <Toggle label="📨 Auch über die ntfy-App" checked={rules.ntfy.enabled} onChange={setNtfy} />
        </Group>
      )}

      {settings && rules && !pushOn && settings.push.devices === 0 && !rules.ntfy.enabled && (
        <p class="sheet-warning">⚠️ So bekommst du gerade keine Benachrichtigungen. Schalte „Mitteilungen in dieser App“ oder die ntfy-App ein.</p>
      )}

      {settings && (pushOn || settings.push.devices > 0) && !rules?.ntfy.enabled && (
        <Group>
          <button type="button" class="row row-button accent" disabled={testState === 'sending'} onClick={() => void sendTest()}>
            {testState === 'sent' ? 'Test-Nachricht gesendet ✓' : testState === 'sending' ? 'Sende …' : 'Test-Nachricht senden'}
          </button>
        </Group>
      )}

      {settings && rules?.ntfy.enabled && (
        <Group
          footer={`1. Im App Store (oder Google Play) „ntfy“ laden. 2. In der App auf „+“ tippen und diesen Kanal abonnieren${
            customServer ? ` (bei „Anderen Server verwenden“: ${settings.server})` : ''
          }. 3. „Test-Nachricht senden“ antippen. Den Kanal nicht weitergeben – wer ihn kennt, kann deine Benachrichtigungen mitlesen.`}
        >
          <label class="row field">
            <span class="row-label">Kanal</span>
            <input
              class="topic-input"
              readOnly
              value={settings.topic}
              ref={topicInput}
              onFocus={(e) => (e.target as HTMLInputElement).select()}
            />
          </label>
          <button type="button" class="row row-button accent" onClick={() => void copy(topicInput.current)}>
            {copied ? 'Kopiert ✓' : 'Kanal kopieren'}
          </button>
          <button type="button" class="row row-button accent" disabled={testState === 'sending'} onClick={() => void sendTest()}>
            {testState === 'sent' ? 'Test-Nachricht gesendet ✓' : testState === 'sending' ? 'Sende …' : 'Test-Nachricht senden'}
          </button>
        </Group>
      )}

      {rules && settings?.doorbell && (
        <Group footer="Sofort, wenn jemand an der Haustür klingelt – mit Bild der Türkamera.">
          <Toggle label="🔔 Türklingel" checked={rules.doorbell?.enabled ?? false} onChange={setDoorbell} />
        </Group>
      )}

      {rules && settings?.garage && (
        <Group footer="Wenn das Garagentor abends noch offen war und automatisch geschlossen wurde – oder sich nicht schließen ließ.">
          <Toggle label="🚗 Garagentor" checked={rules.garage?.enabled ?? false} onChange={setGarage} />
        </Group>
      )}

      {rules && settings?.laundry && (
        <Group footer="Wenn die Waschmaschine fertig ist – und noch einmal, wenn die Wäsche nach einer Stunde noch drin liegt.">
          <Toggle label="🧺 Wäsche fertig" checked={rules.laundry?.enabled ?? false} onChange={setLaundry} />
        </Group>
      )}

      {rules && settings?.oven && (
        <Group footer="Wenn der Backofen vorgeheizt ist und wenn die eingestellte Zeit abgelaufen ist.">
          <Toggle label="🔥 Backofen" checked={rules.oven?.enabled ?? false} onChange={setOven} />
        </Group>
      )}

      {rules &&
        KINDS.map(({ kind, label, hint }) => (
          <Group key={kind} footer={hint}>
            <Toggle label={label} checked={rules[kind].enabled} onChange={(enabled) => update(kind, { enabled })} />
            {rules[kind].enabled && (
              <Field label="Uhrzeit" type="time" value={rules[kind].time} onInput={(time) => update(kind, { time })} />
            )}
          </Group>
        ))}

      {settings && rules?.ntfy.enabled && (
        <Group>
          <button type="button" class="row row-button accent" onClick={() => void renewTopic()}>
            Neuen geheimen Kanal erstellen
          </button>
        </Group>
      )}
      <ErrorText message={error} />
    </Sheet>
  );
}
