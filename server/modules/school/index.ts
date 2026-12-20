import { ModuleError, type DashboardModule, type ModuleContext } from '../../core/module.ts';
import { daysBetween, isValidIsoDate, todayIn } from '../../core/dates.ts';
import { SchulmanagerClient, type CallResult, type Student } from './schulmanager.ts';

export interface Homework {
  /** Datum, unter dem der Eintrag in Schulmanager steht (YYYY-MM-DD) */
  date: string;
  /** 0 = heute, negativ = vergangen */
  days: number;
  subject: string;
  text: string;
}

export interface Exam {
  date: string;
  daysUntil: number;
  subject: string;
  /** z. B. „Schulaufgabe“, „Stegreifaufgabe“ */
  type: string;
}

export interface SchoolChild {
  name: string;
  homework: Homework[];
  /** null = Schule nutzt den Bereich „Leistungsnachweise“ nicht (oder keine Freigabe) */
  exams: Exam[] | null;
}

export interface SchoolData {
  children: SchoolChild[];
}

/** Wie weit zurück Hausaufgaben angezeigt werden. */
const HOMEWORK_DAYS_BACK = 7;
const EXAM_DAYS_AHEAD = 60;
const MAX_HOMEWORK = 30;

function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Fach als Text – die API liefert mal einen String, mal ein Objekt {name, abbreviation}. */
function subjectName(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  const s = rec(value);
  return String(s.name ?? s.longName ?? s.abbreviation ?? '').trim();
}

function plain(value: unknown): string {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Hausaufgaben aus classbook/get-homework. Je nach Version flach
 * ({date, subject, homework: "Text"}) oder verschachtelt ({date, homework: {subject, title}}).
 */
export function parseHomework(data: unknown, today: string): Homework[] {
  const list = Array.isArray(data) ? data : Array.isArray(rec(data).homeworks) ? (rec(data).homeworks as unknown[]) : [];
  const from = shiftIso(today, -HOMEWORK_DAYS_BACK);
  const items: Homework[] = [];
  for (const raw of list) {
    const item = rec(raw);
    const date = String(item.date ?? '').slice(0, 10);
    if (!isValidIsoDate(date) || date < from) continue;
    const nested = rec(item.homework);
    const subject = subjectName(item.subject) || subjectName(nested.subject) || 'Hausaufgabe';
    const text = plain(typeof item.homework === 'string' ? item.homework : nested.title ?? nested.task ?? nested.text ?? item.description);
    if (!text) continue;
    items.push({ date, days: daysBetween(today, date), subject, text });
  }
  // Neueste bzw. kommende zuerst, innerhalb eines Tages nach Fach
  items.sort((a, b) => b.date.localeCompare(a.date) || a.subject.localeCompare(b.subject, 'de'));
  return items.slice(0, MAX_HOMEWORK);
}

/** Leistungsnachweise aus exams/get-exams (in Bayern: Schulaufgaben, Stegreifaufgaben, Tests …). */
export function parseExams(data: unknown, today: string): Exam[] {
  const list = Array.isArray(data) ? data : Array.isArray(rec(data).exams) ? (rec(data).exams as unknown[]) : [];
  const exams: Exam[] = [];
  for (const raw of list) {
    const item = rec(raw);
    const date = String(item.date ?? '').slice(0, 10);
    if (!isValidIsoDate(date) || date < today) continue;
    const type = rec(item.type);
    exams.push({
      date,
      daysUntil: daysBetween(today, date),
      subject: subjectName(item.subject) || 'Prüfung',
      type: String((typeof item.type === 'string' ? item.type : type.name) ?? '').trim() || 'Leistungsnachweis',
    });
  }
  return exams.sort((a, b) => a.date.localeCompare(b.date) || a.subject.localeCompare(b.subject, 'de'));
}

/** Nur die eingestellten Kinder (Vorname, Komma-getrennt); leer = alle des Kontos. */
export function pickStudents(students: Student[], filter: string): Student[] {
  const wanted = filter
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!wanted.length) return students;
  return students.filter((s) => wanted.includes(s.firstname.toLowerCase()) || wanted.includes(`${s.firstname} ${s.lastname}`.toLowerCase()));
}

function examsFrom(result: CallResult | undefined, today: string): Exam[] | null {
  // 403/404 = Bereich an der Schule nicht freigeschaltet → Abschnitt ausblenden
  if (!result || result.status !== 200) return null;
  return parseExams(result.data, today);
}

const clients = new Map<string, SchulmanagerClient>();

function clientFor(ctx: ModuleContext): SchulmanagerClient {
  const { email, password, institutionId } = ctx.config.school;
  const key = `${email}\u0000${password}\u0000${institutionId ?? ''}`;
  let client = clients.get(key);
  if (!client) {
    clients.clear();
    client = new SchulmanagerClient({ email, password, institutionId });
    clients.set(key, client);
  }
  return client;
}

export async function loadSchool(client: SchulmanagerClient, filter: string, today: string): Promise<SchoolData> {
  if (!client.students.length) await client.login();
  const students = pickStudents(client.students, filter);
  if (!client.students.length) throw new ModuleError('Im Schulmanager-Konto ist kein Kind hinterlegt (Eltern-Konto verwenden).');
  if (!students.length) throw new ModuleError('Kein Kind mit diesem Namen im Schulmanager-Konto (SCHULMANAGER_STUDENT prüfen).');

  const requests = students.flatMap((s) => [
    { moduleName: 'classbook', endpointName: 'get-homework', parameters: { student: { id: s.id } } },
    {
      moduleName: 'exams',
      endpointName: 'get-exams',
      parameters: { student: { id: s.id }, start: today, end: shiftIso(today, EXAM_DAYS_AHEAD) },
    },
  ]);
  const results = await client.calls(requests);

  return {
    children: students.map((s, i) => {
      const hw = results[i * 2];
      if (hw.status !== 200) throw new ModuleError(`Hausaufgaben konnten nicht geladen werden (Status ${hw.status}).`);
      return { name: s.firstname || s.lastname, homework: parseHomework(hw.data, today), exams: examsFrom(results[i * 2 + 1], today) };
    }),
  };
}

export const schoolModule: DashboardModule<SchoolData> = {
  id: 'school',
  title: 'Schule',
  intervalMs: 30 * 60_000,
  // Schulmanager schonen: bei kurzen Aussetzern reicht der letzte Stand
  staleAfterMs: 3 * 60 * 60_000,
  isConfigured: (ctx) =>
    ctx.config.school.email && ctx.config.school.password ? true : 'Schulmanager-Zugang fehlt: SCHULMANAGER_EMAIL und SCHULMANAGER_PASSWORD einstellen.',
  load: (ctx) => loadSchool(clientFor(ctx), ctx.config.school.student, todayIn(ctx.config.timeZone, ctx.now())),
};
