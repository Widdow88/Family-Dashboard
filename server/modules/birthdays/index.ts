import type { DashboardModule } from '../../core/module.ts';
import { daysBetween, formatIsoDate, isLeapYear, isValidIsoDate, todayIn } from '../../core/dates.ts';
import { ValidationError, readMeta, registerCrud, selectWithAuthors, textField, type RecordMeta } from '../../core/records.ts';

export interface Birthday {
  id: number;
  name: string;
  month: number;
  day: number;
  year: number | null;
  note: string | null;
  /** Datum des nächsten Geburtstags (YYYY-MM-DD) */
  nextDate: string;
  /** 0 = heute */
  daysUntil: number;
  /** Alter, das am nächsten Geburtstag erreicht wird (wenn Geburtsjahr bekannt) */
  turns: number | null;
  meta: RecordMeta;
}

export interface BirthdaysData {
  today: string;
  birthdays: Birthday[];
}

/** Nächster Geburtstag ab `today`. Der 29. Februar wird in Nicht-Schaltjahren am 28. Februar gefeiert. */
export function nextBirthday(month: number, day: number, today: string): string {
  const year = Number(today.slice(0, 4));
  const inYear = (y: number) => formatIsoDate(y, month, month === 2 && day === 29 && !isLeapYear(y) ? 28 : day);
  const thisYear = inYear(year);
  return daysBetween(today, thisYear) >= 0 ? thisYear : inYear(year + 1);
}

export function buildBirthdays(rows: Record<string, unknown>[], today: string): BirthdaysData {
  const birthdays = rows
    .map((row) => {
      const month = Number(row.month);
      const day = Number(row.day);
      const year = row.year == null ? null : Number(row.year);
      const nextDate = nextBirthday(month, day, today);
      return {
        id: Number(row.id),
        name: String(row.name),
        month,
        day,
        year,
        note: (row.note as string | null) ?? null,
        nextDate,
        daysUntil: daysBetween(today, nextDate),
        turns: year == null ? null : Number(nextDate.slice(0, 4)) - year,
        meta: readMeta(row),
      };
    })
    .sort((a, b) => a.daysUntil - b.daysUntil || a.name.localeCompare(b.name, 'de'));
  return { today, birthdays };
}

export const birthdaysModule: DashboardModule<BirthdaysData> = {
  id: 'birthdays',
  title: 'Geburtstage',
  intervalMs: 5 * 60_000,
  staleAfterMs: Number.POSITIVE_INFINITY,
  load: (ctx) => {
    const rows = ctx.db.prepare(selectWithAuthors('birthdays')).all() as Record<string, unknown>[];
    return buildBirthdays(rows, todayIn(ctx.config.timeZone, ctx.now()));
  },
  routes: (app, ctx) =>
    registerCrud(app, ctx, {
      module: 'birthdays',
      table: 'birthdays',
      noun: 'den Geburtstag von',
      describe: (row) => String(row.name),
      validate: (body, existing) => {
        const name = body.name === undefined && existing ? String(existing.name) : textField(body.name, 'Name', { max: 60 })!;
        const note =
          body.note === undefined && existing ? ((existing.note as string | null) ?? null) : textField(body.note, 'Notiz', { max: 120, required: false });
        // Geburtsdatum: entweder vollständig (YYYY-MM-DD) oder ohne Jahr (MM-DD).
        if (body.date === undefined && existing) {
          return { name, note, month: Number(existing.month), day: Number(existing.day), year: existing.year == null ? null : Number(existing.year) };
        }
        const date = typeof body.date === 'string' ? body.date.trim() : '';
        let month: number, day: number, year: number | null;
        if (isValidIsoDate(date)) {
          [year, month, day] = date.split('-').map(Number);
          if (year < 1900 || year > new Date().getFullYear()) throw new ValidationError('Das Geburtsjahr ist unplausibel.');
        } else if (/^\d{2}-\d{2}$/.test(date) && isValidIsoDate(`2000-${date}`)) {
          [month, day] = date.split('-').map(Number);
          year = null;
        } else {
          throw new ValidationError('Bitte ein gültiges Geburtsdatum angeben.');
        }
        return { name, note, month, day, year };
      },
    }),
};
