import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SchulmanagerClient, extractStudents, findBundleVersion } from '../server/modules/school/schulmanager.ts';
import { loadSchool, parseExams, parseHomework, pickStudents } from '../server/modules/school/index.ts';
import { ModuleError } from '../server/core/module.ts';

const fx = JSON.parse(readFileSync(new URL('./fixtures/schulmanager.json', import.meta.url), 'utf8'));
const today = '2026-12-20';

interface Seen {
  url: string;
  body: any;
  auth: string | null;
}

/** Nachgebauter Schulmanager-Server: Login, Startseite und /api/calls. */
function fakeServer(options: { login?: (body: any) => [number, unknown]; calls?: (body: any, n: number) => [number, unknown] } = {}) {
  const seen: Seen[] = [];
  let callCount = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
    seen.push({ url, body, auth });
    if (url.endsWith('/api/login')) {
      const [s, b] = options.login ? options.login(body) : [200, fx.login];
      return json(s, b);
    }
    if (url.endsWith('/api/calls')) {
      callCount++;
      if (options.calls) {
        const [s, b] = options.calls(body, callCount);
        return json(s, b);
      }
      return json(200, {
        results: body.requests.map((r: any) =>
          r.moduleName === 'classbook' ? { status: 200, data: fx.homework } : { status: 200, data: fx.exams },
        ),
      });
    }
    if (url.endsWith('/main.js')) return new Response('x={bundleVersion:"a1b2c3d4e5"}');
    return new Response('<html><script type="module" src="/main.js"></script></html>');
  }) as typeof fetch;
  return { fetchFn, seen };
}

const client = (server: ReturnType<typeof fakeServer>) =>
  new SchulmanagerClient({ email: 'eltern@example.org', password: 'geheim', fetch: server.fetchFn });

describe('Schulmanager: Daten aufbereiten', () => {
  it('liest Hausaufgaben flach und verschachtelt, entfernt HTML und alte/leere Einträge', () => {
    expect(parseHomework(fx.homework, today)).toEqual([
      { date: '2026-12-21', days: 1, subject: 'Englisch', text: 'Vokabeln Unit 4' },
      { date: '2026-12-18', days: -2, subject: 'Deutsch', text: 'Gedicht auswendig lernen\nStrophe 1–3' },
      { date: '2026-12-18', days: -2, subject: 'Mathematik', text: 'Buch S. 54 Nr. 3 a–d' },
    ]);
  });

  it('zeigt nur kommende Leistungsnachweise, nach Datum', () => {
    expect(parseExams(fx.exams, today)).toEqual([
      { date: '2026-12-22', daysUntil: 2, subject: 'Englisch', type: 'Stegreifaufgabe' },
      { date: '2027-01-14', daysUntil: 25, subject: 'Mathematik', type: 'Schulaufgabe' },
    ]);
  });

  it('findet die Kinder eines Eltern-Kontos und filtert nach Vorname', () => {
    const students = extractStudents(fx.login.user);
    expect(students.map((s) => s.firstname)).toEqual(['Anna', 'Ben']);
    expect(pickStudents(students, 'anna').map((s) => s.id)).toEqual([1201]);
    expect(pickStudents(students, '')).toHaveLength(2);
  });

  it('erkennt die Versionskennung der Web-App', () => {
    expect(findBundleVersion('a={bundleVersion:"3505280ee7"}')).toBe('3505280ee7');
    expect(findBundleVersion('const q="00aa11bb22";o={bundleVersion:q}')).toBe('00aa11bb22');
    expect(findBundleVersion('nichts')).toBeNull();
  });
});

describe('Schulmanager: Abruf', () => {
  it('meldet sich an und holt Hausaufgaben und Schulaufgaben in einem Aufruf', async () => {
    const server = fakeServer();
    const data = await loadSchool(client(server), 'Anna', today);

    expect(data.children).toHaveLength(1);
    expect(data.children[0].name).toBe('Anna');
    expect(data.children[0].homework).toHaveLength(3);
    expect(data.children[0].exams).toHaveLength(2);

    const login = server.seen.find((s) => s.url.endsWith('/api/login'))!;
    expect(login.body).toMatchObject({ emailOrUsername: 'eltern@example.org', password: 'geheim', mobileApp: false });
    const calls = server.seen.filter((s) => s.url.endsWith('/api/calls'));
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe('Bearer test-jwt');
    expect(calls[0].body.bundleVersion).toBe('a1b2c3d4e5');
    expect(calls[0].body.requests).toEqual([
      { moduleName: 'classbook', endpointName: 'get-homework', parameters: { student: { id: 1201 } } },
      { moduleName: 'exams', endpointName: 'get-exams', parameters: { student: { id: 1201 }, start: '2026-12-20', end: '2027-02-18' } },
    ]);
  });

  it('blendet Schulaufgaben aus, wenn die Schule den Bereich nicht nutzt', async () => {
    const server = fakeServer({
      calls: () => [200, { results: [{ status: 200, data: fx.homework }, { status: 403, data: null }] }],
    });
    const data = await loadSchool(client(server), 'Anna', today);
    expect(data.children[0].exams).toBeNull();
    expect(data.children[0].homework).toHaveLength(3);
  });

  it('meldet sich nach abgelaufener Sitzung einmal neu an', async () => {
    const server = fakeServer({
      calls: (body, n) => (n === 1 ? [401, {}] : [200, { results: body.requests.map(() => ({ status: 200, data: [] })) }]),
    });
    const data = await loadSchool(client(server), '', today);
    expect(data.children.map((c) => c.name)).toEqual(['Anna', 'Ben']);
    expect(server.seen.filter((s) => s.url.endsWith('/api/login'))).toHaveLength(2);
  });

  it('gibt verständliche Fehler ohne Zugangsdaten aus', async () => {
    const refused = fakeServer({ login: () => [401, { message: 'invalid' }] });
    const err = await loadSchool(client(refused), 'Anna', today).catch((e) => e);
    expect(err).toBeInstanceOf(ModuleError);
    expect(err.message).toContain('E-Mail und Passwort prüfen');
    expect(err.message).not.toContain('geheim');

    const twoFactor = fakeServer({ login: () => [200, { requireTOTP: true }] });
    await expect(loadSchool(client(twoFactor), 'Anna', today)).rejects.toThrow('Zwei-Faktor');

    await expect(loadSchool(client(fakeServer()), 'Paul', today)).rejects.toThrow('SCHULMANAGER_STUDENT');
  });
});
