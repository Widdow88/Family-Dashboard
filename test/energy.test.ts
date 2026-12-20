import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../server/db/database.ts';
import { parsePowerFlow, type PowerSnapshot } from '../server/modules/energy/fronius.ts';
import { EnergyCounter } from '../server/modules/energy/counter.ts';
import { energyHint, summarize } from '../server/modules/energy/index.ts';

const gen24 = JSON.parse(readFileSync(new URL('./fixtures/fronius-gen24.json', import.meta.url), 'utf8'));

const snap = (over: Partial<PowerSnapshot>): PowerSnapshot => ({ pv: 0, load: 0, grid: 0, battery: 0, soc: null, hasBattery: false, ...over });

describe('Fronius Solar API', () => {
  it('liest Erzeugung, Hausverbrauch, Akku und Netz mit richtigen Vorzeichen', () => {
    expect(parsePowerFlow(gen24)).toEqual({ pv: 3000.4, load: 1149.9, grid: -650.2, battery: -1200.3, soc: 78.4, hasBattery: true });
  });

  it('kommt mit schlafendem Wechselrichter und Anlagen ohne Akku zurecht', () => {
    const night = structuredClone(gen24);
    night.Body.Data.Site = { P_PV: null, P_Grid: 420, P_Load: -420, P_Akku: null, Mode: 'meter' };
    night.Body.Data.Inverters = {};
    expect(parsePowerFlow(night)).toEqual({ pv: 0, load: 420, grid: 420, battery: 0, soc: null, hasBattery: false });
  });

  it('meldet Fehlerstatus des Wechselrichters', () => {
    expect(() => parsePowerFlow({ Head: { Status: { Code: 255, Reason: 'x' } } })).toThrow('Status 255');
  });
});

describe('Tageszähler', () => {
  it('summiert Leistung über die Zeit zu kWh und ignoriert Lücken', () => {
    const db = openDatabase(':memory:');
    const counter = new EnergyCounter(db);
    const t0 = Date.parse('2026-12-20T11:00:00Z');
    const s = snap({ pv: 3600, load: 1200, grid: -2400 });
    // 1 Stunde lang alle 10 Sekunden
    for (let i = 0; i <= 360; i++) counter.add(s, new Date(t0 + i * 10_000), '2026-12-20');
    // 10 Minuten Funkstille → wird nicht hochgerechnet
    counter.add(s, new Date(t0 + 3600_000 + 600_000), '2026-12-20');

    const t = counter.totals('2026-12-20');
    expect(t.pvWh).toBeCloseTo(3600, 0);
    expect(t.loadWh).toBeCloseTo(1200, 0);
    expect(t.exportWh).toBeCloseTo(2400, 0);
    expect(t.importWh).toBe(0);
    expect(summarize(t)).toEqual({ pvKwh: 3.6, loadKwh: 1.2, exportKwh: 2.4, importKwh: 0, autarky: 100 });
    db.close();
  });

  it('beginnt jeden Tag bei null', () => {
    const db = openDatabase(':memory:');
    const counter = new EnergyCounter(db);
    counter.add(snap({ pv: 1000, load: 1000 }), new Date('2026-12-20T22:59:50Z'), '2026-12-20');
    counter.add(snap({ pv: 1000, load: 1000 }), new Date('2026-12-20T23:00:00Z'), '2026-12-21');
    expect(counter.totals('2026-12-21').pvWh).toBeCloseTo(1000 / 360, 3);
    expect(counter.totals('2026-12-22').pvWh).toBe(0);
    db.close();
  });
});

describe('Hinweis', () => {
  it('meldet sich nur bei viel Überschuss', () => {
    expect(energyHint(snap({ pv: 5000, load: 800, grid: -2000, hasBattery: true, soc: 60 }))?.icon).toBe('☀️');
    expect(energyHint(snap({ pv: 5000, load: 800, grid: 0, battery: -4200, hasBattery: true, soc: 40 }))).toBeNull();
    expect(energyHint(snap({ pv: 1500, load: 800 }))).toBeNull();
  });
});
