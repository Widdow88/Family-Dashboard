import { useState } from 'preact/hooks';
import { useStore, type Theme } from '../lib/store.tsx';
import { loadNight, saveNight, type NightSettings } from '../lib/night.ts';
import { Sheet } from './Sheet.tsx';
import { Field, Group, Segmented, Toggle } from './Form.tsx';

/** Einstellungen, die nur für dieses Gerät gelten – ohne Anmeldung erreichbar (Wand-Tablet). */
export function DeviceSheet({ onClose, onPreview }: { onClose: () => void; onPreview: () => void }) {
  const { theme, setTheme } = useStore();
  const [night, setNight] = useState<NightSettings>(loadNight);

  const update = (patch: Partial<NightSettings>) => {
    const next = { ...night, ...patch };
    setNight(next);
    saveNight(next);
  };

  return (
    <Sheet title="Dieses Gerät" onClose={onClose} closeLabel="Fertig">
      <p class="group-title">Darstellung</p>
      <Segmented<Theme>
        value={theme}
        onChange={setTheme}
        options={[
          { value: 'auto', label: 'Automatisch' },
          { value: 'light', label: 'Hell' },
          { value: 'dark', label: 'Dunkel' },
        ]}
      />

      <p class="group-title">Nachtmodus</p>
      <Group footer="Zeigt nachts nur eine gedimmte Uhr mit dem Wichtigsten für morgen. Antippen weckt das Dashboard für 2 Minuten. Gut fürs Wand-Tablet.">
        <Toggle label="Nachts dimmen" checked={night.enabled} onChange={(enabled) => update({ enabled })} />
        {night.enabled && (
          <>
            <Field label="Von" type="time" value={night.from} onInput={(from) => update({ from })} />
            <Field label="Bis" type="time" value={night.to} onInput={(to) => update({ to })} />
          </>
        )}
      </Group>
      <Group>
        <button
          type="button"
          class="row row-button accent"
          onClick={() => {
            onClose();
            onPreview();
          }}
        >
          🌙 Nachtansicht jetzt zeigen
        </button>
      </Group>
    </Sheet>
  );
}
