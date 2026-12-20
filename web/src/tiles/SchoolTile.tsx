import { useState } from 'preact/hooks';
import { useModule } from '../lib/store.tsx';
import { formatDayMonth, formatWeekdayShort, inDays } from '../lib/format.ts';
import type { SchoolData } from '../lib/types.ts';
import { Tile } from '../components/Tile.tsx';
import { Sheet } from '../components/Sheet.tsx';

type Child = SchoolData['children'][number];
type HomeworkItem = Child['homework'][number];

const VISIBLE_HOMEWORK = 6;
const VISIBLE_EXAMS = 3;

const SUBJECT_EMOJI: [RegExp, string][] = [
  [/deutsch/i, '📖'],
  [/mathe/i, '➗'],
  [/englisch|franz|latein|spanisch|italien/i, '🌍'],
  [/bio|natur|nt\b|hsu/i, '🌱'],
  [/chemie/i, '🧪'],
  [/physik/i, '🔭'],
  [/geschicht|geo|sozial|wirtschaft|politik/i, '🏛️'],
  [/musik/i, '🎵'],
  [/kunst/i, '🎨'],
  [/sport/i, '⚽️'],
  [/relig|ethik/i, '🕊️'],
  [/informatik/i, '💻'],
];

const subjectEmoji = (subject: string) => SUBJECT_EMOJI.find(([re]) => re.test(subject))?.[1] ?? '📚';

function dayLabel(date: string, days: number): string {
  if (days >= -1 && days <= 2) return inDays(days).replace(/^./, (c) => c.toUpperCase());
  return `${formatWeekdayShort(date)}, ${formatDayMonth(date)}`;
}

export function SchoolTile() {
  const state = useModule<SchoolData>('school');
  const children = state?.data?.children ?? [];
  const title = children.length === 1 ? `Schule · ${children[0].name}` : 'Schule';

  return (
    <Tile title={title} icon="🎒" tint="var(--purple)" state={state}>
      {children.map((child) => (
        <ChildSection child={child} showName={children.length > 1} />
      ))}
    </Tile>
  );
}

function ChildSection({ child, showName }: { child: Child; showName: boolean }) {
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<HomeworkItem | null>(null);
  const homework = showAll ? child.homework : child.homework.slice(0, VISIBLE_HOMEWORK);
  const exams = child.exams?.slice(0, VISIBLE_EXAMS) ?? [];

  let lastDate = '';
  return (
    <div class="school-child">
      {showName && <h3 class="school-name">{child.name}</h3>}

      {child.exams && (
        <>
          <h4 class="section-label">Schulaufgaben &amp; Tests</h4>
          {exams.length === 0 ? (
            <p class="muted small">Keine angekündigt.</p>
          ) : (
            <ul class="list">
              {exams.map((e) => (
                <li>
                  <div class="list-row">
                    <span class="list-emoji">📝</span>
                    <span class="list-main">
                      <span class="list-title">{e.subject}</span>
                      <span class="list-sub">
                        {e.type} · {formatWeekdayShort(e.date)} {e.date.slice(8, 10)}.{e.date.slice(5, 7)}.
                      </span>
                    </span>
                    <span class={`badge${e.daysUntil <= 7 ? ' badge-soon' : ''}`}>{inDays(e.daysUntil)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <h4 class="section-label">Hausaufgaben</h4>
      {child.homework.length === 0 ? (
        <p class="muted small">Keine Hausaufgaben eingetragen. 🎉</p>
      ) : (
        <ul class="list homework-list">
          {homework.map((h) => {
            const header = h.date !== lastDate ? dayLabel(h.date, h.days) : null;
            lastDate = h.date;
            return (
              <li>
                {header && <span class="homework-day">{header}</span>}
                <button type="button" class="list-row homework-row" onClick={() => setOpen(h)}>
                  <span class="list-emoji">{subjectEmoji(h.subject)}</span>
                  <span class="list-main">
                    <span class="list-title">{h.subject}</span>
                    <span class="homework-text">{h.text}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {child.homework.length > VISIBLE_HOMEWORK && (
        <button type="button" class="link-button small" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Weniger anzeigen' : `Alle anzeigen (${child.homework.length})`}
        </button>
      )}

      {open && (
        <Sheet title={open.subject} onClose={() => setOpen(null)} closeLabel="Fertig">
          <p class="homework-sheet-date">{dayLabel(open.date, open.days)}</p>
          <p class="homework-sheet-text">{open.text}</p>
          <p class="group-footer center">Aus Schulmanager Online · nur zum Ansehen</p>
        </Sheet>
      )}
    </div>
  );
}
