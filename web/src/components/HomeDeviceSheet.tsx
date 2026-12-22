import { useState } from 'preact/hooks';
import { api } from '../lib/api.ts';
import type { HomeDevice, ShellyProbe, TuyaCloudDevice, TuyaProbe } from '../lib/types.ts';
import { Sheet } from './Sheet.tsx';
import { DangerButton, ErrorText, Field, Group, Segmented, Toggle } from './Form.tsx';

type Kind = HomeDevice['kind'];

const KIND_OPTIONS: { value: Kind; label: string }[] = [
  { value: 'switch', label: 'Schalter' },
  { value: 'cover', label: 'Leinwand' },
  { value: 'garage', label: 'Garagentor' },
];

type Driver = HomeDevice['driver'];
const DRIVER_OPTIONS: { value: Driver; label: string }[] = [
  { value: 'shelly', label: 'Shelly' },
  { value: 'tuya', label: 'Tuya' },
];

const errorOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/** Gerät für „Zuhause“ anlegen/ändern (nur Admins). „Shelly prüfen“ zeigt, was der Shelly kann. */
export function HomeDeviceSheet({ device, areas = [], onClose }: { device: HomeDevice | null; areas?: string[]; onClose: () => void }) {
  const [name, setName] = useState(device?.name ?? '');
  const [kind, setKind] = useState<Kind>(device?.kind ?? 'switch');
  const [area, setArea] = useState(device?.area ?? '');
  const [icon, setIcon] = useState<HomeDevice['icon']>(device?.icon ?? 'plug');
  const [driver, setDriver] = useState<Driver>(device?.driver ?? 'shelly');
  const [tuyaId, setTuyaId] = useState(device?.tuyaId ?? '');
  const [tuyaList, setTuyaList] = useState<TuyaCloudDevice[] | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [tuyaProbe, setTuyaProbe] = useState<TuyaProbe | null>(null);
  const [host, setHost] = useState(device?.host ?? '');
  const [channel, setChannel] = useState(device?.channel ?? 0);
  const [sensorInput, setSensorInput] = useState<number | null>(device ? device.sensorInput : 0);
  const [sensorHost, setSensorHost] = useState(device?.sensorHost ?? '');
  const [sensorInvert, setSensorInvert] = useState(device?.sensorInvert ?? false);
  const [autoOn, setAutoOn] = useState(device ? device.autoClose !== null : true);
  const [coverPos, setCoverPos] = useState(device?.coverPosition !== null && device?.coverPosition !== undefined ? String(device.coverPosition) : '');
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

  const isTuya = kind === 'switch' && driver === 'tuya';

  const changeDriver = (d: Driver) => {
    setDriver(d);
    setProbe(null);
    setTuyaProbe(null);
    setError(null);
    // Tuya zählt Schalter ab 1 (Datenpunkt 1 = erste Steckdose), Shelly ab 0
    setChannel(d === 'tuya' ? 1 : 0);
  };

  const loadTuya = async () => {
    setProbing(true);
    setError(null);
    try {
      const res = await api.post<{ devices: TuyaCloudDevice[] }>('/api/home/tuya/devices', {});
      setTuyaList(res.devices);
      setListOpen(true);
      if (!res.devices.length) setError('Im Tuya-Konto sind keine Geräte. Ist die Tuya-App im Entwicklerprojekt verknüpft?');
    } catch (err) {
      setError(errorOf(err, 'Die Tuya-Geräte ließen sich nicht laden.'));
    } finally {
      setProbing(false);
    }
  };

  const pickTuya = (d: TuyaCloudDevice) => {
    setTuyaId(d.id);
    setTuyaProbe(null);
    setListOpen(false);
    if (!name.trim() || tuyaList?.some((x) => x.name === name)) setName(d.name.slice(0, 60));
  };

  const [searching, setSearching] = useState(false);
  const findTuya = async () => {
    setSearching(true);
    setError(null);
    try {
      const p = await api.post<TuyaProbe & { host: string }>('/api/home/tuya/find', { tuyaId, deviceId: device?.id ?? null });
      setHost(p.host);
      setTuyaProbe(p);
      if (p.switches.length && !p.switches.some((sw) => sw.id === channel)) setChannel(p.switches[0].id);
    } catch (err) {
      setError(errorOf(err, 'Die Suche hat nicht geklappt.'));
    } finally {
      setSearching(false);
    }
  };

  const checkTuya = async () => {
    setProbing(true);
    setError(null);
    try {
      const p = await api.post<TuyaProbe>('/api/home/tuya/probe', { tuyaId, host });
      setTuyaProbe(p);
      if (p.switches.length && !p.switches.some((sw) => sw.id === channel)) setChannel(p.switches[0].id);
    } catch (err) {
      setTuyaProbe(null);
      setError(errorOf(err, 'Die Steckdose antwortet nicht.'));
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
      driver: isTuya ? 'tuya' : 'shelly',
      tuyaId: isTuya ? tuyaId : null,
      host,
      channel,
      sensorInput: kind === 'garage' ? sensorInput : null,
      sensorHost: kind === 'garage' ? sensorHost : '',
      sensorInvert,
      area: kind === 'switch' ? area : null,
      icon,
      coverPosition: kind === 'cover' && coverPos.trim() ? Number(coverPos) : null,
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
  const tuyaChannels = tuyaProbe?.switches.map((sw) => sw.id) ?? [];
  const tuyaName = tuyaList?.find((d) => d.id === tuyaId)?.name;
  const coverNow = probe?.status.covers.find((c) => c.id === channel)?.position ?? null;
  const channels = probe ? (kind === 'cover' ? probe.status.covers : probe.status.switches).map((c) => c.id) : [];
  const inputs = (sensorProbe ?? probe)?.status.inputs ?? [];
  const sensorNow = inputs.find((i) => i.id === sensorInput);
  const garageNow = sensorNow ? (sensorNow.on !== sensorInvert ? 'geschlossen' : 'offen') : null;

  return (
    <Sheet
      title={device ? device.name : 'Neues Gerät'}
      onClose={onClose}
      action={{
        label: busy ? 'Sichere …' : 'Sichern',
        disabled: busy || searching || !name.trim() || !host.trim() || (isTuya && !tuyaId) || (kind === 'cover' && Number(coverPos) > 100),
        onClick: () => void save(),
      }}
    >
      <Group>
        <Field label="Name" value={name} onInput={setName} placeholder="z. B. Garagentor" maxLength={60} autoFocus={!device} />
      </Group>
      <div class="group-wrap">
        <Segmented value={kind} options={KIND_OPTIONS} onChange={(k) => (setKind(k), k !== 'switch' && driver === 'tuya' && changeDriver('shelly'))} />
      </div>
      {kind === 'switch' && (
        <div class="group-wrap">
          <p class="group-title">Gerät</p>
          <Segmented value={driver} options={DRIVER_OPTIONS} onChange={changeDriver} />
        </div>
      )}

      {isTuya && (
        <>
          <Group footer="Die Liste kommt aus deinem Tuya-Entwicklerkonto (nur zum Einrichten). Geschaltet wird danach direkt im Heimnetz.">
            {tuyaList
              ?.filter((d) => listOpen || !tuyaId || d.id === tuyaId)
              .map((d) => (
                <button type="button" key={d.id} class="row row-button home-pick" onClick={() => pickTuya(d)}>
                  <span class="home-pick-name">
                    {d.id === tuyaId ? '✓ ' : ''}
                    {d.name}
                  </span>
                  <span class="home-pick-sub">
                    {[d.product, d.used && d.id !== device?.tuyaId ? 'schon eingerichtet' : '', d.online === false ? 'offline' : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </button>
              ))}
            {!tuyaList && tuyaId && (
              <div class="row">
                <span class="row-label">Tuya-ID</span>
                <span class="home-pick-sub">{tuyaId}</span>
              </div>
            )}
            {tuyaList && tuyaId && !listOpen ? (
              <button type="button" class="row row-button accent" onClick={() => setListOpen(true)}>
                Andere Steckdose wählen
              </button>
            ) : (
              <button type="button" class="row row-button accent" disabled={probing} onClick={() => void loadTuya()}>
                {probing && !tuyaList ? 'Lade …' : tuyaList ? 'Liste neu laden' : 'Tuya-Geräte laden'}
              </button>
            )}
          </Group>
          <Group
            footer={
              tuyaId && !host.trim()
                ? 'Zum Sichern fehlt noch die IP-Adresse der Steckdose: „IP automatisch suchen“ antippen oder selbst eintragen.'
                : 'Die IP am besten in der Fritz!Box fest vergeben („Diesem Netzwerkgerät immer die gleiche IPv4-Adresse zuweisen“), sonst kann sie sich ändern.'
            }
          >
            <Field label="Steckdosen-IP" value={host} onInput={(v) => (setHost(v), setTuyaProbe(null))} placeholder="192.168.178.60" />
            <button type="button" class="row row-button accent" disabled={searching || probing || !tuyaId} onClick={() => void findTuya()}>
              {searching ? 'Suche im Heimnetz … (bis zu 30 s)' : '🔍 IP automatisch suchen'}
            </button>
            <button type="button" class="row row-button accent" disabled={probing || !host.trim() || !tuyaId} onClick={() => void checkTuya()}>
              {probing && tuyaList
                ? 'Prüfe …'
                : tuyaProbe
                  ? `✓ ${tuyaName ? `${tuyaName} · ` : ''}Protokoll ${tuyaProbe.version}${tuyaProbe.power !== null ? ` · ${tuyaProbe.power} W` : ''}`
                  : 'Steckdose prüfen'}
            </button>
          </Group>
          {tuyaChannels.length > 1 && (
            <div class="group-wrap">
              <p class="group-title">Schalter</p>
              <Segmented
                value={String(channel)}
                options={tuyaChannels.map((c) => ({ value: String(c), label: `Nr. ${c}` }))}
                onChange={(v) => setChannel(Number(v))}
              />
            </div>
          )}
          {tuyaProbe && !tuyaChannels.length && <p class="sheet-warning">⚠️ Die Steckdose meldet keinen Schalter.</p>}
        </>
      )}

      {!isTuya && (
        <Group footer="IP-Adresse des Shelly (am besten in der Fritz!Box fest vergeben). „Shelly prüfen“ zeigt, was er kann.">
          <Field label="Shelly-IP" value={host} onInput={(v) => (setHost(v), setProbe(null))} placeholder="192.168.178.50" />
          <button type="button" class="row row-button accent" disabled={probing || !host.trim()} onClick={() => void check()}>
            {probing ? 'Prüfe …' : probe ? `✓ ${probe.model} (Gen ${probe.gen})${probe.name ? ` · ${probe.name}` : ''}` : 'Shelly prüfen'}
          </button>
        </Group>
      )}

      {!isTuya && channels.length > 1 && (
        <div class="group-wrap">
          <p class="group-title">Ausgang</p>
          <Segmented
            value={String(channel)}
            options={channels.map((c) => ({ value: String(c), label: `Kanal ${c + 1}` }))}
            onChange={(v) => setChannel(Number(v))}
          />
        </div>
      )}
      {kind === 'cover' && (
        <Group
          footer={`Wie die Favoriten-Position in der Shelly-App (100 % = ganz oben). „▼“ fährt dann nur bis dorthin; leer = ganz runter.${coverNow !== null ? ` Gerade steht sie auf ${coverNow} %.` : ''}`}
        >
          <Field
            label="Lieblingsposition %"
            value={coverPos}
            onInput={(v) => setCoverPos(v.replace(/[^0-9]/g, '').slice(0, 3))}
            placeholder="z. B. 47"
            inputMode="numeric"
          />
          {coverNow !== null && String(coverNow) !== coverPos && (
            <button type="button" class="row row-button accent" onClick={() => setCoverPos(String(coverNow))}>
              Aktuelle Position übernehmen ({coverNow} %)
            </button>
          )}
        </Group>
      )}
      {probe && kind === 'cover' && !probe.status.covers.length && (
        <p class="sheet-warning">⚠️ Dieser Shelly ist nicht im Rollladen-Modus (Shelly-App → Gerät → Einstellungen → Gerätetyp „Rollladen“).</p>
      )}
      {!isTuya && probe && kind !== 'cover' && !probe.status.switches.length && (
        <p class="sheet-warning">⚠️ Dieser Shelly hat keinen Schalt-Ausgang (oder ist im Rollladen-Modus).</p>
      )}

      {kind === 'garage' && (
        <>
          <div class="group-wrap">
            <p class="group-title">Tor-Sensor</p>
            <Segmented
              value={sensorInput === null ? 'none' : String(sensorInput)}
              options={[
                { value: 'none', label: 'Ohne' },
                ...(inputs.length ? inputs.map((i) => i.id) : [0, 1]).map((id) => ({
                  value: String(id),
                  label: id >= 100 ? `Add-on ${id - 99}` : `Eingang ${id + 1}`,
                })),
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

      {kind === 'switch' && (
        <>
          <div class="group-wrap">
            <p class="group-title">Symbol</p>
            <Segmented
              value={icon}
              options={[
                { value: 'lamp', label: 'Lampe' },
                { value: 'plug', label: 'Steckdose' },
              ]}
              onChange={setIcon}
            />
          </div>
          <Group footer="Jeder Bereich ist eine eigene Karte auf der Seite, z. B. „Lampen“ oder „3D-Drucker“. Leer = „Schalter“.">
            <Field label="Bereich" value={area} onInput={setArea} placeholder="z. B. Lampen" maxLength={30} />
            {areas
              .filter((a) => a !== area.trim())
              .map((a) => (
                <button type="button" key={a} class="row row-button accent" onClick={() => setArea(a)}>
                  → {a}
                </button>
              ))}
          </Group>
        </>
      )}

      <ErrorText message={error} />
      {device && <DangerButton label="Gerät entfernen" onClick={() => void remove()} />}
    </Sheet>
  );
}
