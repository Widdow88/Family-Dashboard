import type { DashboardModule } from '../../core/module.ts';
import { isValidIsoDate, todayIn } from '../../core/dates.ts';
import { ValidationError, readMeta, registerCrud, selectWithAuthors, textField, type RecordMeta } from '../../core/records.ts';

export const NOTE_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export interface Note {
  id: number;
  text: string;
  color: NoteColor;
  /** Letzter Tag, an dem die Notiz sichtbar ist; null = bleibt, bis jemand sie löscht. */
  expiresOn: string | null;
  meta: RecordMeta;
}

export interface NotesData {
  today: string;
  notes: Note[];
}

export function buildNotes(rows: Record<string, unknown>[], today: string): NotesData {
  const notes = rows
    .map((row) => ({
      id: Number(row.id),
      text: String(row.text),
      color: (NOTE_COLORS as readonly string[]).includes(String(row.color)) ? (row.color as NoteColor) : 'yellow',
      expiresOn: (row.expires_on as string | null) ?? null,
      meta: readMeta(row),
    }))
    .filter((n) => n.expiresOn === null || n.expiresOn >= today)
    .sort((a, b) => b.meta.createdAt.localeCompare(a.meta.createdAt));
  return { today, notes };
}

const shorten = (text: string) => (text.length > 40 ? `${text.slice(0, 40).trimEnd()} …` : text);

export const notesModule: DashboardModule<NotesData> = {
  id: 'notes',
  title: 'Pinnwand',
  // Neu rechnen, damit abgelaufene Notizen kurz nach Mitternacht verschwinden.
  intervalMs: 5 * 60_000,
  staleAfterMs: Number.POSITIVE_INFINITY,
  load: (ctx) => {
    const rows = ctx.db.prepare(selectWithAuthors('notes')).all() as Record<string, unknown>[];
    return buildNotes(rows, todayIn(ctx.config.timeZone, ctx.now()));
  },
  routes: (app, ctx) =>
    registerCrud(app, ctx, {
      module: 'notes',
      table: 'notes',
      noun: 'die Notiz',
      describe: (row) => shorten(String(row.text)),
      validate: (body, existing) => {
        const text = body.text === undefined && existing ? String(existing.text) : textField(body.text, 'Text', { max: 280 })!;

        let color = body.color === undefined && existing ? String(existing.color) : body.color ?? 'yellow';
        if (!(NOTE_COLORS as readonly unknown[]).includes(color)) throw new ValidationError('Ungültige Farbe.');

        let expiresOn: unknown = body.expiresOn === undefined && existing ? existing.expires_on : body.expiresOn;
        if (expiresOn === '' || expiresOn === undefined) expiresOn = null;
        if (expiresOn !== null && (typeof expiresOn !== 'string' || !isValidIsoDate(expiresOn))) {
          throw new ValidationError('Bitte ein gültiges Ablaufdatum angeben.');
        }
        return { text, color: color as string, expires_on: expiresOn as string | null };
      },
    }),
};
