import { useModule } from '../lib/store.tsx';
import type { EnergyData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';

const decimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Leistung lesbar: „650 W“ bzw. „3,2 kW“. Kleinstwerte (Messrauschen) als 0. */
function power(watts: number): { value: string; unit: string } {
  const w = Math.abs(watts);
  if (w < 20) return { value: '0', unit: 'W' };
  if (w < 1000) return { value: String(Math.round(w / 10) * 10), unit: 'W' };
  return { value: decimal.format(w / 1000), unit: 'kW' };
}

function Stat({ icon, label, watts, sub, tone }: { icon: string; label: string; watts: number; sub?: string; tone: string }) {
  const p = power(watts);
  return (
    <div class={`energy-stat tone-${tone}`}>
      <span class="energy-label">
        <span aria-hidden="true">{icon}</span> {label}
      </span>
      <span class="energy-value">
        {p.value}
        <small> {p.unit}</small>
      </span>
      {sub && <span class="energy-sub">{sub}</span>}
    </div>
  );
}

export function EnergyTile() {
  const state = useModule<EnergyData>('energy');
  const d = state?.data;

  return (
    <Tile title="Energie" icon="⚡️" tint="var(--orange)" state={state}>
      {d && (
        <>
          <div class="energy-grid">
            <Stat icon="☀️" label="Erzeugung" watts={d.now.pv} tone="pv" sub={d.now.pv < 20 ? 'keine Sonne' : undefined} />
            {d.now.hasBattery ? <BatteryStat now={d.now} /> : <Stat icon="🔋" label="Akku" watts={0} tone="muted" sub="nicht vorhanden" />}
            <Stat icon="🏠" label="Haus" watts={d.now.load} tone="load" sub="Verbrauch inkl. Wärmepumpe" />
            {d.now.grid <= -20 ? (
              <Stat icon="↗️" label="Einspeisung" watts={d.now.grid} tone="export" sub="ins Netz" />
            ) : (
              <Stat icon="↘️" label="Netzbezug" watts={d.now.grid} tone={d.now.grid >= 20 ? 'import' : 'muted'} sub="aus dem Netz" />
            )}
          </div>

          {d.hint && (
            <p class="energy-hint">
              <span aria-hidden="true">{d.hint.icon}</span> {d.hint.text}
            </p>
          )}

          <p class="energy-today">
            Heute: <strong>{decimal.format(d.today.pvKwh)} kWh</strong> erzeugt · <strong>{decimal.format(d.today.exportKwh)} kWh</strong> eingespeist
            {d.today.autarky !== null && (
              <>
                {' '}
                · Autarkie <strong>{d.today.autarky} %</strong>
              </>
            )}
          </p>
        </>
      )}
    </Tile>
  );
}

function BatteryStat({ now }: { now: EnergyData['now'] }) {
  const soc = now.soc ?? 0;
  const p = power(now.battery);
  const sub = Math.abs(now.battery) < 20 ? (soc >= 99 ? 'voll' : 'in Ruhe') : now.battery < 0 ? `lädt mit ${p.value} ${p.unit}` : `entlädt mit ${p.value} ${p.unit}`;
  return (
    <div class="energy-stat tone-battery">
      <span class="energy-label">
        <span aria-hidden="true">🔋</span> Akku
      </span>
      <span class="energy-value">
        {now.soc === null ? '–' : Math.round(soc)}
        <small> %</small>
      </span>
      <span class="battery-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(soc)} aria-label="Akku-Ladestand">
        <span class={`battery-fill${soc <= 20 ? ' low' : ''}`} style={{ width: `${Math.max(2, Math.min(100, soc))}%` }} />
      </span>
      <span class="energy-sub">{sub}</span>
    </div>
  );
}
