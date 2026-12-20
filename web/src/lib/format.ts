/** Deutsche, freundliche Zeitangaben. */

const weekday = new Intl.DateTimeFormat('de-DE', { weekday: 'long' });
const weekdayShort = new Intl.DateTimeFormat('de-DE', { weekday: 'short' });
const dayMonth = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' });
const fullDate = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
const time = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });

/** 'YYYY-MM-DD' als lokales Datum (12 Uhr, damit Zeitzonen nie den Tag verschieben). */
export function parseDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

export function toIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const formatWeekday = (iso: string) => weekday.format(parseDate(iso));
export const formatWeekdayShort = (iso: string) => weekdayShort.format(parseDate(iso)).replace('.', '');
export const formatDayMonth = (iso: string) => dayMonth.format(parseDate(iso));
export const formatFullDate = (date: Date) => fullDate.format(date);
export const formatTime = (date: Date) => time.format(date);

/** „heute“, „morgen“, „in 3 Tagen“ */
export function inDays(days: number): string {
  if (days === 0) return 'heute';
  if (days === 1) return 'morgen';
  if (days === 2) return 'übermorgen';
  if (days < 0) return days === -1 ? 'gestern' : `vor ${-days} Tagen`;
  return `in ${days} Tagen`;
}

/** „gerade eben“, „vor 5 Min.“, „gestern“, „am 3. Dezember“ – für „von Anna · gestern“. */
export function ago(isoTimestamp: string, now: Date = new Date()): string {
  const then = new Date(isoTimestamp);
  const minutes = Math.round((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return 'gerade eben';
  if (minutes < 60) return `vor ${minutes} Min.`;
  const sameDay = toIsoDate(then) === toIsoDate(now);
  if (sameDay) return `heute, ${formatTime(then)}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (toIsoDate(then) === toIsoDate(yesterday)) return `gestern, ${formatTime(then)}`;
  return `am ${dayMonth.format(then)}`;
}

export function greeting(date: Date): string {
  const h = date.getHours();
  if (h < 5) return 'Gute Nacht';
  if (h < 11) return 'Guten Morgen';
  if (h < 14) return 'Mahlzeit';
  if (h < 18) return 'Guten Tag';
  if (h < 22) return 'Guten Abend';
  return 'Gute Nacht';
}

/** Heutiges Datum (Gerätezeit) als 'YYYY-MM-DD'. */
export const todayIso = () => toIsoDate(new Date());

export function addDays(iso: string, days: number): string {
  const d = parseDate(iso);
  d.setDate(d.getDate() + days);
  return toIsoDate(d);
}

/** Nächster Samstag (heute, wenn heute Samstag ist). */
export function nextSaturday(iso: string): string {
  const day = parseDate(iso).getDay(); // 0 = Sonntag
  return addDays(iso, (6 - day + 7) % 7);
}

/** Fälligkeit kurz: „Heute“, „Morgen“, „Fr, 27. Dez.“, „Überfällig (gestern)“ */
export function dueLabel(dueDate: string, dueInDays: number): string {
  if (dueInDays < 0) return `Überfällig · ${dueInDays === -1 ? 'gestern' : `seit ${-dueInDays} Tagen`}`;
  if (dueInDays === 0) return 'Heute';
  if (dueInDays === 1) return 'Morgen';
  if (dueInDays < 7) return formatWeekday(dueDate);
  return `${formatWeekdayShort(dueDate)}, ${formatDayMonth(dueDate)}`;
}
