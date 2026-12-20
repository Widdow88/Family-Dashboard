import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { createPortal } from 'preact/compat';

interface SheetProps {
  title: string;
  onClose: () => void;
  /** Aktion oben rechts, z. B. „Sichern“. */
  action?: { label: string; onClick: () => void; disabled?: boolean };
  /** Beschriftung links; Standard „Abbrechen“ (mit Aktion) bzw. „Fertig“. */
  closeLabel?: string;
  children: ComponentChildren;
}

/** iOS-artiges Blatt: fährt von unten hoch (iPhone) bzw. erscheint mittig (iPad/Desktop). */
export function Sheet({ title, onClose, action, closeLabel, children }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  // onClose ist oft eine neue Funktion bei jedem Neuzeichnen. Nur beim Öffnen fokussieren –
  // sonst springt der Fokus nach jedem Tastendruck aus dem Eingabefeld.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    document.body.classList.add('sheet-open');
    if (!panel.current?.contains(document.activeElement)) {
      // Feld mit autoFocus (z. B. Titel eines neuen Eintrags) bekommt den Fokus, sonst das Blatt selbst
      const auto = panel.current?.querySelector<HTMLElement>('[autofocus]');
      (auto ?? panel.current)?.focus();
    }
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('sheet-open');
    };
  }, []);

  // Direkt in <body> zeichnen: Die Kopfzeile (Milchglas/backdrop-filter) und Kacheln würden
  // „position: fixed“ sonst auf sich selbst beziehen und das Blatt abschneiden.
  return createPortal(
    <div class="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={panel}>
        <header class="sheet-bar">
          <button type="button" class="bar-button" onClick={onClose}>
            {closeLabel ?? (action ? 'Abbrechen' : 'Fertig')}
          </button>
          <h2>{title}</h2>
          {action ? (
            <button type="button" class="bar-button strong" onClick={action.onClick} disabled={action.disabled}>
              {action.label}
            </button>
          ) : (
            <span class="bar-spacer" />
          )}
        </header>
        <div class="sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
