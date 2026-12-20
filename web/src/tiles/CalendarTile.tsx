import { useState } from 'preact/hooks';
import { useModule } from '../lib/store.tsx';
import { formatDayMonth, formatWeekday, formatWeekdayShort } from '../lib/format.ts';
import type { CalendarData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Sheet } from '../components/Sheet.tsx';

type Day = CalendarData['days'][number];
type Event = Day['events'][number];

/** Auf dem Wand-Tablet reichen die nächsten Tage; der Rest per „Mehr anzeigen“. */
const VISIBLE_DAYS = 4;

function dayTitle(day: Day): string {
  if (day.days === 0) return 'Heute';
  if (day.days === 1) return 'Morgen';
  if (day.days < 7) return formatWeekday(day.date);
  return `${formatWeekdayShort(day.date)}, ${formatDayMonth(day.date)}`;
}

const shortDate = (iso: string) => `${formatWeekdayShort(iso)} ${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;

function timeLabel(e: Event): string {
  if (e.untilDate) return e.start ? `ab ${e.start} · bis ${shortDate(e.untilDate)}` : `bis ${shortDate(e.untilDate)}`;
  if (e.allDay || !e.start) return 'ganztägig';
  return e.end ? `${e.start} – ${e.end}` : e.start;
}

export function CalendarTile() {
  const state = useModule<CalendarData>('calendar');
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<{ day: Day; event: Event } | null>(null);
  const days = state?.data?.days ?? [];
  const visible = showAll ? days : days.slice(0, VISIBLE_DAYS);
  const multiCal = (state?.data?.calendars.length ?? 0) > 1;

  return (
    <Tile title="Termine" icon="📅" tint="var(--red)" state={state}>
      {state?.data && days.length === 0 && <p class="empty">Keine Termine in den nächsten zwei Wochen.</p>}
      {visible.map((day) => (
        <div class={`cal-day${day.days === 0 ? ' cal-today' : ''}`}>
          <h3 class="cal-day-title">
            {dayTitle(day)}
            {day.days > 0 && day.days < 7 && <span class="cal-day-date"> · {formatDayMonth(day.date)}</span>}
          </h3>
          <ul class="list">
            {day.events.map((e) => (
              <li>
                <button type="button" class="cal-event" onClick={() => setOpen({ day, event: e })}>
                  <span class="cal-bar" style={{ background: e.color ?? 'var(--red)' }} />
                  <span class="list-main">
                    <span class="cal-title">{e.title}</span>
                    <span class="list-sub">
                      {timeLabel(e)}
                      {e.location && ` · ${e.location}`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {days.length > VISIBLE_DAYS && (
        <button type="button" class="link-button small" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Weniger anzeigen' : `Alle ${days.length} Tage anzeigen`}
        </button>
      )}
      {open && (
        <Sheet title={open.event.title} onClose={() => setOpen(null)} closeLabel="Fertig">
          <div class="info-card">
            <p class="info-line">
              <span aria-hidden="true">🗓️</span> {formatWeekday(open.day.date)}, {formatDayMonth(open.day.date)}
            </p>
            <p class="info-line">
              <span aria-hidden="true">🕒</span> {timeLabel(open.event)}
            </p>
            {open.event.location && (
              <p class="info-line">
                <span aria-hidden="true">📍</span> {open.event.location}
              </p>
            )}
            {multiCal && (
              <p class="info-line">
                <span aria-hidden="true">📚</span> {open.event.calendar}
              </p>
            )}
          </div>
          <p class="group-footer center">Aus TimeTree · Ändern bitte in der TimeTree-App</p>
        </Sheet>
      )}
    </Tile>
  );
}
