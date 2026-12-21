import { createContext, type ComponentChildren } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api } from './api.ts';
import type { ModuleState, User } from './types.ts';
import { visibleTiles, type Layout } from './layout.ts';

/** Module, die eine eigene Seite statt einer Kachel haben */
export const PAGE_MODULES = new Set(['home']);

interface AuthState {
  needsSetup: boolean;
  user: User | null;
  users: User[];
  /** Eigene Ansicht des angemeldeten Benutzers (null = Standard) */
  layout: Layout | null;
  /** Aufruf von unterwegs (über die öffentliche Adresse) */
  remote: boolean;
  /** Öffentliche Adresse für unterwegs (null = nicht eingerichtet) */
  publicUrl: string | null;
}

export type Theme = 'auto' | 'light' | 'dark';

interface Store {
  ready: boolean;
  online: boolean;
  auth: AuthState;
  modules: Record<string, ModuleState>;
  /** Sichtbare Kacheln in der Reihenfolge des angemeldeten Benutzers */
  order: string[];
  /** Alle Kacheln in der Standard-Reihenfolge */
  defaultOrder: string[];
  saveLayout: (layout: Layout | null) => Promise<void>;
  reloadAuth: () => Promise<void>;
  reloadModule: (id: string) => Promise<void>;
  /** Stellt sicher, dass jemand angemeldet ist (öffnet sonst die Anmeldung). */
  ensureLogin: () => Promise<User | null>;
  loginRequested: boolean;
  finishLogin: (user: User | null) => void;
  logout: () => Promise<void>;
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

const StoreContext = createContext<Store | null>(null);

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('StoreProvider fehlt');
  return store;
}

export function useModule<T>(id: string): ModuleState<T> | undefined {
  return useStore().modules[id] as ModuleState<T> | undefined;
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

export function StoreProvider({ children }: { children: ComponentChildren }) {
  const [ready, setReady] = useState(false);
  const [online, setOnline] = useState(true);
  const [auth, setAuth] = useState<AuthState>({ needsSetup: false, user: null, users: [], layout: null, remote: false, publicUrl: null });
  const [modules, setModules] = useState<Record<string, ModuleState>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [loginRequested, setLoginRequested] = useState(false);
  const loginWaiters = useRef<((u: User | null) => void)[]>([]);
  const [theme, setThemeState] = useState<Theme>(() => (localStorage.getItem('theme') as Theme) || 'auto');

  useEffect(() => applyTheme(theme), [theme]);
  const setTheme = useCallback((t: Theme) => {
    localStorage.setItem('theme', t);
    setThemeState(t);
  }, []);

  const reloadAuth = useCallback(async () => {
    setAuth(await api.get<AuthState>('/api/auth/state'));
  }, []);

  const reloadAll = useCallback(async () => {
    const dash = await api.get<{ modules: ModuleState[] }>('/api/dashboard');
    setModules(Object.fromEntries(dash.modules.map((m) => [m.id, m])));
    // Module mit eigener Seite (Zuhause) erscheinen nicht als Kachel auf der Übersicht
    setOrder(dash.modules.map((m) => m.id).filter((id) => !PAGE_MODULES.has(id)));
  }, []);

  const reloadModule = useCallback(async (id: string) => {
    const state = await api.get<ModuleState>(`/api/modules/${id}`);
    setModules((prev) => ({ ...prev, [id]: state }));
  }, []);

  // Erstes Laden + Live-Updates per Server-Sent Events.
  useEffect(() => {
    let source: EventSource | null = null;
    let cancelled = false;

    const connect = () => {
      source = new EventSource('/api/events');
      source.onopen = () => {
        setOnline(true);
        // Nach einem Verbindungsabbruch alles frisch holen.
        void Promise.all([reloadAll(), reloadAuth()]).catch(() => {});
      };
      source.onerror = () => setOnline(false);
      source.onmessage = (msg) => {
        const event = JSON.parse(msg.data) as { type: string; id?: string };
        if (event.type === 'module' && event.id) void reloadModule(event.id).catch(() => {});
        if (event.type === 'users') void reloadAuth().catch(() => {});
      };
    };

    // Von unterwegs ohne freigeschaltetes Gerät gibt es keine Daten – dann nur die Freischalt-Seite.
    let gated = false;
    api
      .get<AuthState>('/api/auth/state')
      .then(async (state) => {
        setAuth(state);
        gated = state.remote && !state.user;
        if (!gated) {
          await reloadAll();
          connect();
        }
      })
      .then(() => !cancelled && setReady(true))
      .catch(() => {
        setOnline(false);
        setReady(true);
        if (!gated) connect();
      });

    // iOS schläft Tabs ein: beim Zurückkehren sofort aktualisieren.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !gated) void Promise.all([reloadAll(), reloadAuth()]).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      source?.close();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadAll, reloadAuth, reloadModule]);

  const ensureLogin = useCallback((): Promise<User | null> => {
    if (auth.user) return Promise.resolve(auth.user);
    setLoginRequested(true);
    return new Promise((resolve) => loginWaiters.current.push(resolve));
  }, [auth.user]);

  // Wer angemeldet ist, bestimmt, welche Module der Server liefert (z. B. „Zuhause“) → nach An-/Abmelden neu laden
  const firstAuth = useRef(true);
  useEffect(() => {
    if (firstAuth.current) {
      firstAuth.current = false;
      return;
    }
    if (ready) void reloadAll().catch(() => {});
  }, [auth.user?.id, auth.user?.home]);

  const finishLogin = useCallback(
    (user: User | null) => {
      setLoginRequested(false);
      if (user) {
        setAuth((prev) => ({ ...prev, user, needsSetup: false }));
        // Eigene Ansicht des Benutzers nachladen
        void reloadAuth().catch(() => {});
      }
      const waiters = loginWaiters.current;
      loginWaiters.current = [];
      waiters.forEach((resolve) => resolve(user));
    },
    [reloadAuth],
  );

  const saveLayout = useCallback(
    async (layout: Layout | null) => {
      await api.put('/api/me/layout', layout ?? { reset: true });
      await reloadAuth();
    },
    [reloadAuth],
  );

  const visible = useMemo(() => visibleTiles(order, auth.layout), [order, auth.layout]);

  const logout = useCallback(async () => {
    await api.post('/api/auth/logout');
    // Unterwegs: abgemeldet = Gerät nicht mehr freigeschaltet → Freischalt-Seite
    if (auth.remote) location.reload();
    else await reloadAuth();
  }, [reloadAuth, auth.remote]);

  const value = useMemo<Store>(
    () => ({
      ready,
      online,
      auth,
      modules,
      order: visible,
      defaultOrder: order,
      saveLayout,
      reloadAuth,
      reloadModule,
      ensureLogin,
      loginRequested,
      finishLogin,
      logout,
      theme,
      setTheme,
    }),
    [ready, online, auth, modules, visible, order, saveLayout, reloadAuth, reloadModule, ensureLogin, loginRequested, finishLogin, logout, theme, setTheme],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

/** Aktuelle Uhrzeit, die sich im angegebenen Takt aktualisiert. */
export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
