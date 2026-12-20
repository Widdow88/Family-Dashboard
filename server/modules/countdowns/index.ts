import type { DashboardModule } from '../../core/module.ts';
import { daysBetween, isValidIsoDate, todayIn } from '../../core/dates.ts';
import { ValidationError, readMeta, registerCrud, selectWithAuthors, textField, type RecordMeta } from '../../core/records.ts';

export interface Countdown {
  id: number;
  title: string;
  date: string;
  emoji: string | null;
  /** 0 = heute, negativ = vorbei */
  daysLeft: number;
  meta: RecordMeta;
}

export interface CountdownsData {
  today: string;
  upcoming: Countdown[];
  /** Vorbei, aber noch nicht gelöscht (zum Aufräumen in der Bearbeitung). */
  past: Countdown[];
}

export function buildCountdowns(rows: Record<string, unknown>[], today: string): CountdownsData {
  const all = rows
    .map((row) => ({
      id: Number(row.id),
      title: String(row.title),
      date: String(row.date),
      emoji: (row.emoji as string | null) ?? null,
      daysLeft: daysBetween(today, String(row.date)),
      meta: readMeta(row),
    }))
    .sort((a, b) => a.daysLeft - b.daysLeft || a.title.localeCompare(b.title, 'de'));
  return {
    today,
    upcoming: all.filter((c) => c.daysLeft >= 0),
    past: all.filter((c) => c.daysLeft < 0).reverse(),
  };
}

export const countdownsModule: DashboardModule<CountdownsData> = {
  id: 'countdowns',
  title: 'Countdowns',
  // Neu rechnen, damit der Zähler kurz nach Mitternacht umspringt.
  intervalMs: 5 * 60_000,
  staleAfterMs: Number.POSITIVE_INFINITY,
  load: (ctx) => {
    const rows = ctx.db.prepare(selectWithAuthors('countdowns')).all() as Record<string, unknown>[];
    return buildCountdowns(rows, todayIn(ctx.config.timeZone, ctx.now()));
  },
  routes: (app, ctx) =>
    registerCrud(app, ctx, {
      module: 'countdowns',
      table: 'countdowns',
      noun: 'den Countdown',
      describe: (row) => String(row.title),
      validate: (body, existing) => {
        const title = body.title === undefined && existing ? String(existing.title) : textField(body.title, 'Titel', { max: 60 })!;
        const date = body.date === undefined && existing ? String(existing.date) : body.date;
        if (typeof date !== 'string' || !isValidIsoDate(date)) throw new ValidationError('Bitte ein gültiges Datum angeben.');
        const emoji =
          body.emoji === undefined && existing ? ((existing.emoji as string | null) ?? null) : textField(body.emoji, 'Symbol', { max: 8, required: false });
        return { title, date, emoji };
      },
    }),
};
