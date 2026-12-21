import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import { ago } from '../lib/format.ts';
import { useNow, useStore } from '../lib/store.tsx';
import { Sheet } from './Sheet.tsx';
import { ErrorText, Group } from './Form.tsx';

interface Code {
  code: string;
  expiresAt: string;
  url: string | null;
}

interface Device {
  id: number;
  userId: number;
  userName: string;
  device: string;
  createdAt: string;
}

/** „📱 Unterwegs-Zugang“: Geräte für die Adresse von unterwegs freischalten und wieder sperren. */
export function RemoteSheet({ onClose }: { onClose: () => void }) {
  const { auth } = useStore();
  const [code, setCode] = useState<Code | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = useNow(1000);
  const [qr, setQr] = useState<string | null>(null);

  // QR-Bibliothek erst laden, wenn ein Code angezeigt wird (hält das Dashboard klein)
  useEffect(() => {
    setQr(null);
    if (!code?.url) return;
    let cancelled = false;
    void import('uqr').then(({ renderSVG }) => !cancelled && setQr(renderSVG(code.url!, { border: 2 })));
    return () => {
      cancelled = true;
    };
  }, [code]);

  const loadDevices = () =>
    api
      .get<Device[]>('/api/remote/devices')
      .then(setDevices)
      .catch((err) => setError(err instanceof Error ? err.message : 'Laden hat nicht geklappt.'));

  useEffect(() => {
    void loadDevices();
  }, []);

  const newCode = async (): Promise<Code | null> => {
    setBusy(true);
    setError(null);
    try {
      const c = await api.post<Code>('/api/remote/codes');
      setCode(c);
      return c;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hat nicht geklappt.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  // Dieses Gerät: gleich die Adresse für unterwegs mit dem Code öffnen
  const pairThisDevice = async () => {
    const c = await newCode();
    if (c?.url) location.href = c.url;
  };

  const block = async (d: Device) => {
    if (!confirm(`${d.device} von ${d.userName} sperren? Es muss danach neu freigeschaltet werden.`)) return;
    try {
      await api.del(`/api/remote/devices/${d.id}`);
      await loadDevices();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sperren hat nicht geklappt.');
    }
  };

  const secondsLeft = code ? Math.max(0, Math.round((Date.parse(code.expiresAt) - now.getTime()) / 1000)) : 0;
  const expired = code !== null && secondsLeft === 0;

  return (
    <Sheet title="Unterwegs-Zugang" onClose={onClose}>
      <p class="sheet-intro">
        Von unterwegs ist das Dashboard nur auf freigeschalteten Geräten zu sehen. Eine Anmeldung mit PIN gibt es dort nicht.
      </p>

      {!auth.publicUrl ? (
        <Group footer="In Unraid beim Dashboard „PUBLIC_URL“ eintragen (z. B. familie.duckdns.org) und im Nginx Proxy Manager einrichten – siehe Anleitung im README.">
          <div class="row">Noch keine Adresse für unterwegs eingerichtet.</div>
        </Group>
      ) : (
        <>
          {!auth.remote && (
            <Group footer="Öffnet das Dashboard über die Adresse für unterwegs und schaltet dieses Gerät frei. Am iPhone dann in Safari „Teilen → Zum Home-Bildschirm“ – öffnet es sich in einem Fenster mit ✕, erst unten auf 🧭 tippen. Die neue App geht auch zuhause; ein altes Symbol mit der Heimnetz-Adresse kann weg.">
              <button type="button" class="row row-button accent" disabled={busy} onClick={() => void pairThisDevice()}>
                Dieses Gerät freischalten
              </button>
            </Group>
          )}

          {code && !expired ? (
            <Group footer={`Mit der Kamera des anderen Geräts scannen oder dort ${auth.publicUrl.replace(/^https:\/\//, '')} öffnen und den Code eingeben. Gültig noch ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')} Min., nur einmal nutzbar.`}>
              {qr && <div class="remote-qr" dangerouslySetInnerHTML={{ __html: qr }} />}
              <div class="remote-code">{code.code}</div>
            </Group>
          ) : (
            <Group footer={expired ? 'Der Code ist abgelaufen.' : 'Zeigt einen QR-Code und einen Code für ein anderes Handy oder Tablet.'}>
              <button type="button" class="row row-button accent" disabled={busy} onClick={() => void newCode()}>
                {expired ? 'Neuen Code erzeugen' : 'Anderes Gerät freischalten'}
              </button>
            </Group>
          )}
        </>
      )}

      {devices && devices.length > 0 && (
        <Group footer="Gesperrte Geräte sehen von unterwegs nichts mehr und bekommen keine Mitteilungen mehr.">
          {devices.map((d) => (
            <div class="row remote-device" key={d.id}>
              <span>
                {d.device}
                <small>
                  {auth.user?.role === 'admin' && d.userId !== auth.user.id ? `${d.userName} · ` : ''}freigeschaltet {ago(d.createdAt, now)}
                </small>
              </span>
              <button type="button" class="pill-button danger" onClick={() => void block(d)}>
                Sperren
              </button>
            </div>
          ))}
        </Group>
      )}
      <ErrorText message={error} />
    </Sheet>
  );
}
