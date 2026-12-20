import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModuleRegistry, RETRY_MS, type DashboardModule, type ModuleContext } from '../server/core/module.ts';
import type { EventHub } from '../server/core/events.ts';

afterEach(() => vi.useRealTimers());

describe('Modul-Neuversuch', () => {
  it('versucht es nach einem Fehler schon nach einer Minute erneut', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const mod: DashboardModule = {
      id: 'weather',
      title: 'Wetter',
      intervalMs: 15 * 60_000,
      load: async () => {
        calls++;
        if (calls === 1) throw new Error('Open-Meteo antwortet mit HTTP 503');
        return { ok: true };
      },
    };
    const base = { config: { disabledModules: new Set<string>() }, now: () => new Date() } as unknown as Omit<ModuleContext, 'refresh'>;
    const events = { publish: () => {} } as unknown as EventHub;
    const registry = new ModuleRegistry(base, events, { warn: () => {} });
    registry.register(mod);
    await registry.start();
    expect(registry.get('weather')?.status).toBe('error');

    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(calls).toBe(2);
    expect(registry.get('weather')?.status).toBe('ok');
    registry.stop();
  });
});
