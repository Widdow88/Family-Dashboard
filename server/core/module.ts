import type { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.ts';
import type { Db } from '../db/database.ts';
import type { EventHub } from './events.ts';
import type { AuditLog } from './audit.ts';
import type { SessionUser } from '../auth/auth.ts';

/** Gemeinsame Abhängigkeiten, die jedes Modul bekommt. */
export interface ModuleContext {
  config: Config;
  db: Db;
  audit: AuditLog;
  /** Lädt das Modul neu und benachrichtigt alle Dashboards (nach Änderungen). */
  refresh: () => Promise<void>;
  now: () => Date;
  /** Interne Ereignisse zwischen Modulen und Erinnerungen (z. B. „doorbell“ beim Klingeln) */
  bus?: EventEmitter;
  log?: { warn: (obj: object, msg: string) => void; info: (obj: object, msg: string) => void };
}

/**
 * Ein Dashboard-Modul = Adapter (load) + optional eigene API-Routen.
 * `load` liefert die Daten für die Kachel; das Ergebnis wird gecacht.
 */
export interface DashboardModule<T = unknown> {
  id: string;
  title: string;
  /** Wie oft `load` automatisch läuft. */
  intervalMs: number;
  /** Ab wann gecachte Daten als veraltet markiert werden (Standard: 3 × Intervall). */
  staleAfterMs?: number;
  /** Ist das Modul eingerichtet? Wenn nicht, wird ein Hinweis statt Daten angezeigt. */
  isConfigured?: (ctx: ModuleContext) => boolean | string;
  load: (ctx: ModuleContext) => Promise<T> | T;
  routes?: (app: FastifyInstance, ctx: ModuleContext) => void;
  /**
   * Hintergrund-Verbindung (z. B. Türklingel lauscht auf Ereignisse). Startet nach dem ersten Laden,
   * nur wenn das Modul eingerichtet ist; die zurückgegebene Funktion beendet sie wieder.
   */
  start?: (ctx: ModuleContext) => () => void;
  /** Nur für bestimmte Personen sichtbar (z. B. „Zuhause“); ohne Angabe für alle, auch ohne Anmeldung */
  visibleTo?: (user: SessionUser | null) => boolean;
}

/** Fehler mit einer Meldung, die in der Kachel angezeigt werden darf (nie mit Zugangsdaten). */
export class ModuleError extends Error {}

export type ModuleStatus = 'ok' | 'stale' | 'error' | 'loading' | 'unconfigured';

export interface ModuleState<T = unknown> {
  id: string;
  title: string;
  status: ModuleStatus;
  data: T | null;
  /** Zeitpunkt der letzten erfolgreichen Aktualisierung (ISO). */
  updatedAt: string | null;
  /** Für die Anzeige; enthält nie Zugangsdaten. */
  message: string | null;
}

interface Entry {
  module: DashboardModule;
  ctx: ModuleContext;
  state: ModuleState;
  timer: NodeJS.Timeout | null;
  running: Promise<void> | null;
  /** Einmaliger früher Neuversuch nach einem Fehler */
  retry: NodeJS.Timeout | null;
  /** Beendet die Hintergrund-Verbindung (`start`) */
  stopBackground: (() => void) | null;
}

/** Nach einem Fehler früher erneut versuchen, statt bis zum nächsten regulären Abruf zu warten. */
export const RETRY_MS = 60_000;

/** Verwaltet alle Module: Zeitplan, Cache, Fehlerstatus und Live-Benachrichtigung. */
export class ModuleRegistry {
  private entries = new Map<string, Entry>();

  private base: Omit<ModuleContext, 'refresh'>;
  private events: EventHub;
  private log: { warn: (obj: object, msg: string) => void };

  constructor(base: Omit<ModuleContext, 'refresh'>, events: EventHub, log: { warn: (obj: object, msg: string) => void }) {
    this.base = base;
    this.events = events;
    this.log = log;
  }

  register(module: DashboardModule): ModuleContext | null {
    if (this.base.config.disabledModules.has(module.id)) return null;
    const ctx: ModuleContext = { ...this.base, refresh: () => this.refresh(module.id) };
    this.entries.set(module.id, {
      module,
      ctx,
      timer: null,
      running: null,
      retry: null,
      stopBackground: null,
      state: { id: module.id, title: module.title, status: 'loading', data: null, updatedAt: null, message: null },
    });
    return ctx;
  }

  /** Darf diese Person (oder niemand angemeldet) das Modul sehen? */
  visible(id: string, user: SessionUser | null): boolean {
    const entry = this.entries.get(id);
    return !!entry && (entry.module.visibleTo ? entry.module.visibleTo(user) : true);
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  get(id: string): ModuleState | undefined {
    const entry = this.entries.get(id);
    return entry ? this.withStaleness(entry) : undefined;
  }

  all(): ModuleState[] {
    return [...this.entries.values()].map((e) => this.withStaleness(e));
  }

  /** Lädt alle Module einmal und startet die Intervalle. */
  async start(): Promise<void> {
    await Promise.all(this.ids().map((id) => this.refresh(id)));
    for (const entry of this.entries.values()) {
      entry.timer = setInterval(() => void this.refresh(entry.module.id), entry.module.intervalMs);
      entry.timer.unref();
      const { module, ctx } = entry;
      if (module.start && (module.isConfigured ? module.isConfigured(ctx) : true) === true) {
        entry.stopBackground = module.start(ctx);
      }
    }
  }

  stop(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer) clearInterval(entry.timer);
      if (entry.retry) clearTimeout(entry.retry);
      entry.stopBackground?.();
      entry.timer = null;
      entry.retry = null;
      entry.stopBackground = null;
    }
  }

  async refresh(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    // Läuft schon ein Abruf, auf diesen warten und danach erneut laden,
    // damit Änderungen nicht von einem älteren Ergebnis überschrieben werden.
    if (entry.running) await entry.running.catch(() => {});
    entry.running = this.run(entry);
    try {
      await entry.running;
    } finally {
      entry.running = null;
    }
  }

  private async run(entry: Entry): Promise<void> {
    const { module, ctx, state } = entry;
    const configured = module.isConfigured ? module.isConfigured(ctx) : true;
    if (configured !== true) {
      Object.assign(state, {
        status: 'unconfigured',
        data: null,
        message: typeof configured === 'string' ? configured : 'Noch nicht eingerichtet.',
      });
      this.events.publish({ type: 'module', id: module.id });
      return;
    }
    try {
      const data = await module.load(ctx);
      Object.assign(state, { status: 'ok', data, updatedAt: ctx.now().toISOString(), message: null });
    } catch (err) {
      // Letzten Stand behalten, nur den Status ändern.
      this.log.warn({ module: module.id, err: errorMessage(err) }, 'Modul konnte nicht geladen werden');
      const message = err instanceof ModuleError ? err.message : 'Daten konnten nicht geladen werden.';
      Object.assign(state, { status: 'error', message });
      // Kurze Störungen (z. B. HTTP 503) nicht bis zum nächsten Abruf stehen lassen
      if (module.intervalMs > RETRY_MS && !entry.retry) {
        entry.retry = setTimeout(() => {
          entry.retry = null;
          void this.refresh(module.id);
        }, RETRY_MS);
        entry.retry.unref();
      }
    }
    this.events.publish({ type: 'module', id: module.id });
  }

  private withStaleness(entry: Entry): ModuleState {
    const { state, module, ctx } = entry;
    if (state.status === 'ok' && state.updatedAt) {
      const maxAge = module.staleAfterMs ?? module.intervalMs * 3;
      if (ctx.now().getTime() - Date.parse(state.updatedAt) > maxAge) return { ...state, status: 'stale' };
    }
    return { ...state };
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
