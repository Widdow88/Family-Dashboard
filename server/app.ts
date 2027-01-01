import { HttpError } from './core/http.ts';
import { existsSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { Config } from './config.ts';
import type { Db } from './db/database.ts';
import { AuditLog } from './core/audit.ts';
import { EventHub } from './core/events.ts';
import { ModuleRegistry, type DashboardModule } from './core/module.ts';
import { isAllowedHost, notFound } from './core/http.ts';
import { registerAuth } from './auth/auth.ts';
import { allModules } from './modules/index.ts';
import { registerNotifications, type Fetch } from './notifications/index.ts';
import type { PushFetch } from './notifications/webpush.ts';

export interface AppOptions {
  config: Config;
  db: Db;
  now?: () => Date;
  modules?: DashboardModule<any>[];
  logger?: FastifyServerOptions['logger'];
  /** Für Tests: Versand an ntfy abfangen */
  notifyFetch?: Fetch;
  /** Für Tests: Versand an die Push-Dienste abfangen */
  pushFetch?: PushFetch;
}

export interface App {
  app: FastifyInstance;
  registry: ModuleRegistry;
  events: EventHub;
  /** Erinnerungen jetzt prüfen und verschicken (läuft sonst jede Minute von selbst) */
  notifyTick: () => Promise<void>;
  /** Interne Ereignisse (z. B. „doorbell“) */
  bus: EventEmitter;
}

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));

export async function buildApp(opts: AppOptions): Promise<App> {
  const now = opts.now ?? (() => new Date());
  const { config, db } = opts;
  // Einzelne Anfragen nicht loggen (Gesundheitscheck alle 30 s würde das Log fluten); Fehler werden weiterhin geloggt.
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, disableRequestLogging: true });
  const events = new EventHub();
  const audit = new AuditLog(db, now);
  const bus = new EventEmitter();
  const registry = new ModuleRegistry({ config, db, audit, now, bus, log: app.log }, events, app.log);

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    const status = err.statusCode ?? 500;
    // 502/503 mit eigener Meldung (z. B. „Bring! ist nicht erreichbar“) dürfen durch, alles andere bleibt allgemein.
    if (status >= 500 && !(err instanceof HttpError && status !== 500)) {
      req.log.error({ err }, 'Unerwarteter Fehler');
      return reply.code(500).send({ error: 'Interner Fehler. Bitte später erneut versuchen.' });
    }
    const message = err.validation ? 'Ungültige Eingabe.' : err.message;
    return reply.code(status).send({ error: message });
  });

  const publicHost = config.publicUrl ? new URL(config.publicUrl).hostname.toLowerCase() : null;
  app.addHook('onRequest', async (req, reply) => {
    if (!isAllowedHost(req.headers.host, publicHost, config.allowedHosts)) {
      return reply.code(421).send({ error: 'Unbekannte Adresse. Namen im Heimnetz bei ALLOWED_HOSTS eintragen.' });
    }
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    // Nicht in fremde Seiten einbetten (Klick-Fallen), nur eigene Skripte, keine fremden Verbindungen
    reply.header('X-Frame-Options', 'DENY');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; " +
        "font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const route = req.routeOptions.url ?? '';
    if (route.startsWith('/api/') && !route.startsWith('/api/photos/') && !route.startsWith('/api/doorbell/')) reply.header('Cache-Control', 'no-store');
  });

  registerAuth(app, { db, audit, events, now, sessionDays: config.sessionDays, publicUrl: config.publicUrl });

  for (const module of opts.modules ?? allModules) {
    const ctx = registry.register(module);
    if (ctx && module.routes) module.routes(app, ctx);
  }

  const notify = registerNotifications(app, { db, config, registry, bus, now, log: app.log, fetch: opts.notifyFetch, pushFetch: opts.pushFetch });

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/dashboard', async (req) => ({
    timeZone: config.timeZone,
    modules: registry.all().filter((m) => registry.visible(m.id, req.user)),
  }));

  app.get('/api/modules/:id', async (req) => {
    const id = (req.params as { id: string }).id;
    const state = registry.visible(id, req.user) ? registry.get(id) : undefined;
    if (!state) throw notFound('Modul');
    return state;
  });

  // Live-Updates: die Oberfläche lädt eine Kachel neu, sobald ihr Modul sich meldet.
  app.get('/api/events', (req, reply) => {
    reply.hijack();
    events.add(reply.raw);
  });

  if (existsSync(WEB_ROOT)) {
    await app.register(fastifyStatic, {
      root: WEB_ROOT,
      setHeaders: (reply, path) => {
        // Gebaute Dateien mit Hash im Namen dürfen lange gecacht werden, index.html nie.
        reply.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }

  app.addHook('onClose', async () => {
    registry.stop();
    events.close();
  });

  return { app, registry, events, bus, notifyTick: notify.tick };
}
