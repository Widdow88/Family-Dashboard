import { useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import type { HomeDevice, ShellyProbe } from '../lib/types.ts';
import { Sheet } from './Sheet.tsx';
import { DangerButton, ErrorText, Field, Group, Segmented, Toggle } from './Form.tsx';

type Kind = HomeDevice['kind'];

const KIND_OPTIONS: { value: Kind; label: string }[] = [
  { value: 'switch', label: 'Schalter' },
  { value: 'cover', label: 'Leinwand' },
  { value: 'garage', label: 'Garagentor' },
];

const errorOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/** Gerät für „Zuhause“ anlegen/ändern (nur Admins). „Shelly prüfen“ zeigt, was der Shelly kann. */
export function HomeDeviceSheet({ device, onClose }: { device: HomeDevice | null; onClose: () => void }) {
  const [name, setName] = useState(device?.name ?? '');
  const [kind, setKind] = useState<Kind>(device?.kind ?? 'switch');
  const [host, setHost] = useState(device?.host ?? '');
  const [channel, setChannel] = useState(device?.channel ?? 0);
  const [sensorInput, setSensorInput] = useState<number | null>(device ? device.sensorInput : 0);
  const [sensorHost, setSensorHost] = useState(device?.sensorHost ?? '');
  const [sensorInvert, setSensorInvert] = useState(device?.sensorInvert ?? false);
  const [autoOn, setAutoOn] = useState(device ? device.autoClose !== null : true);
  const [autoTime, setAutoTime] = useState(device?.autoClose ?? '20:00');
  const [probe, setProbe] = useState<ShellyProbe | null>(null);
  const [sensorProbe, setSensorProbe] = useState<ShellyProbe | null>(null);
  const [probing, setProbing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setProbing(true);
    setError(null);
    try {
      const p = await api.post<ShellyProbe>('/api/home/probe', { host });
      setProbe(p);
      if (!name && p.name) setName(p.name);
      // Shelly im Rollladen-Modus → vermutlich die Leinwand
      if (!device && p.status.covers.length && !p.status.switches.length) setKind('cover');
      setSensorProbe(kind === 'garage' && sensorHost.trim() ? await api.post<ShellyProbe>('/api/home/probe', { host: sensorHost }) : null);
    } catch (err) {
      setProbe(null);
      setError(errorOf(err, 'Der Shelly antwortet nicht.'));
    } finally {
      setProbing(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      name,
      kind,
      host,
      channel,
      sensorInput: kind === 'garage' ? sensorInput : null,
      sensorHost: kind === 'garage' ? sensorHost : '',
      sensorInvert,
      autoClose: kind === 'garage' && autoOn && sensorInput !== null ? autoTime : null,
    };
    try {
      if (device) await api.put(`/api/home/devices/${device.id}`, body);
      else await api.post('/api/home/devices', body);
      onClose();
    } catch (err) {
      setError(errorOf(err, 'Speichern hat nicht geklappt.'));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!device || !confirm(`„${device.name}“ entfernen?`)) return;
    try {
      await api.del(`/api/home/devices/${device.id}`);
      onClose();
    } catch (err) {
      setError(errorOf(err, 'Entfernen hat nicht geklappt.'));
    }
  };

  // Kanäle zur Auswahl: Relais (Schalter/Garagentor) bzw. Rollläden (Leinwand)
  const channels = probe ? (kind === 'cover' ? probe.status.covers : probe.status.switches).map((c) => c.id) : [];
  const inputs = (sensorProbe ?? probe)?.status.inputs ?? [];
  const sensorNow = inputs.find((i) => i.id === sensorInput);
  const garageNow = sensorNow ? (sensorNow.on !== sensorInvert ? 'geschlossen' : 'offen') : null;

  return (
    <Sheet title={device ? device.name : 'Neues Gerät'} onClose={onClose} action={{ label: 'Sichern', disabled: busy || !name.trim() || !host.trim(), onClick: () => void save() }}>
      <Group>
        <Field label="Name" value={name} onInput={setName} placeholder="z. B. Garagentor" maxLength={60} autoFocus={!device} />
      </Group>
      <div class="group-wrap">
        <Segmented value={kind} options={KIND_OPTIONS} onChange={setKind} />
      </div>

      <Group footer="IP-Adresse des Shelly (am besten in der Fritz!Box fest vergeben). „Shelly prüfen“ zeigt, was er kann.">
        <Field label="Shelly-IP" value={host} onInput={(v) => (setHost(v), setProbe(null))} placeholder="192.168.178.50" />
        <button type="button" class="row row-button accent" disabled={probing || !host.trim()} onClick={() => void check()}>
          {probing ? 'Prüfe …' : probe ? `✓ ${probe.model} (Gen ${probe.gen})${probe.name ? ` · ${probe.name}` : ''}` : 'Shelly prüfen'}
        </button>
      </Group>

      {channels.length > 1 && (
        <div class="group-wrap">
          <p class="group-title">Ausgang</p>
          <Segmented value={String(channel)} options={channels.map((c) => ({ value: String(c), label: `Kanal ${c + 1}` }))} onChange={(v) => setChannel(Number(v))} />
        </div>
      )}
      {probe && kind === 'cover' && !probe.status.covers.length && <p class="sheet-warning">⚠️ Dieser Shelly ist nicht im Rollladen-Modus (Shelly-App → Gerät → Einstellungen → Gerätetyp „Rollladen“).</p>}
      {probe && kind !== 'cover' && !probe.status.switches.length && <p class="sheet-warning">⚠️ Dieser Shelly hat keinen Schalt-Ausgang (oder ist im Rollladen-Modus).</p>}

      {kind === 'garage' && (
        <>
          <div class="group-wrap">
            <p class="group-title">Tor-Sensor</p>
            <Segmented
              value={sensorInput === null ? 'none' : String(sensorInput)}
              options={[
                { value: 'none', label: 'Ohne' },
                ...(inputs.length ? inputs.map((i) => i.id) : [0, 1]).map((id) => ({ value: String(id), label: id >= 100 ? `Add-on ${id - 99}` : `Eingang ${id + 1}` })),
              ]}
              onChange={(v) => setSensorInput(v === 'none' ? null : Number(v))}
            />
          </div>
          <Group
            footer={
              garageNow
                ? `Laut Sensor ist das Tor gerade ${garageNow}. Stimmt das nicht, „Sensor umgekehrt“ umschalten.`
                : 'Der Tor-Sensor (Reedkontakt) hängt an einem Eingang des Shelly. Ohne Sensor kennt das Dashboard den Zustand nicht und kann abends nicht prüfen.'
            }
          >
            <Toggle label="Sensor umgekehrt (an = offen)" checked={sensorInvert} onChange={setSensorInvert} disabled={sensorInput === null} />
            <Field label="Sensor-Shelly" value={sensorHost} onInput={(v) => (setSensorHost(v), setSensorProbe(null))} placeholder="leer = derselbe" />
          </Group>
          {sensorInput !== null && (
            <Group footer="Jeden Abend zu dieser Uhrzeit prüfen: Ist das Tor offen, wird es geschlossen. Wer unter „Benachrichtigungen“ „Garagentor“ einschaltet, bekommt dann Bescheid.">
              <Toggle label="🌙 Abends automatisch schließen" checked={autoOn} onChange={setAutoOn} />
              {autoOn && <Field label="Uhrzeit" type="time" value={autoTime} onInput={setAutoTime} />}
            </Group>
          )}
        </>
      )}

      <ErrorText message={error} />
      {device && <DangerButton label="Gerät entfernen" onClick={() => void remove()} />}
    </Sheet>
  );
}
