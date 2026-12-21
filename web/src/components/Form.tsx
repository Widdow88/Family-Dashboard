import type { ComponentChildren } from 'preact';

/** iOS-„Inset Grouped“-Liste für Formulare. */
export function Group({ children, footer }: { children: ComponentChildren; footer?: string }) {
  return (
    <div class="group-wrap">
      <div class="group">{children}</div>
      {footer && <p class="group-footer">{footer}</p>}
    </div>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onInput: (value: string) => void;
  type?: 'text' | 'date' | 'time' | 'email' | 'number';
  placeholder?: string;
  maxLength?: number;
  autoFocus?: boolean;
  inputMode?: 'text' | 'numeric';
}

export function Field({ label, value, onInput, type = 'text', placeholder, maxLength, autoFocus, inputMode }: FieldProps) {
  return (
    <label class="row field">
      <span class="row-label">{label}</span>
      <input
        // Preact unterscheidet Eingabefelder streng nach Typ; für unsere einfachen Felder genügt die Text-Variante.
        type={type as 'text'}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        autoFocus={autoFocus}
        inputMode={inputMode}
        onInput={(e) => onInput((e.target as HTMLInputElement).value)}
      />
    </label>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  return message ? (
    <p class="form-error" role="alert">
      {message}
    </p>
  ) : null;
}

export function DangerButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Group>
      <button type="button" class="row row-button danger" onClick={onClick}>
        {label}
      </button>
    </Group>
  );
}

/** Segment-Umschalter wie in iOS. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div class="segmented" role="radiogroup">
      {options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={o.value === value}
          class={o.value === value ? 'active' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** iOS-Schalter in einer Listenzeile. */
export function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label class={`row field toggle-row${disabled ? ' disabled' : ''}`}>
      <span class="row-label">{label}</span>
      <input
        type="checkbox"
        class="switch"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
      />
    </label>
  );
}

/** Mehrzeiliges Textfeld über die volle Breite einer Gruppe. */
export function TextArea({
  value,
  onInput,
  placeholder,
  maxLength,
  rows = 4,
  autoFocus,
}: {
  value: string;
  onInput: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  rows?: number;
  autoFocus?: boolean;
}) {
  return (
    <div class="row textarea-row">
      <textarea
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        rows={rows}
        autoFocus={autoFocus}
        onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
      />
    </div>
  );
}

/** Auswahl einer Person (oder niemand) als Avatar-Chips. */
export function PersonPicker({
  people,
  value,
  onChange,
  noneLabel = 'Alle',
}: {
  people: { id: number; name: string; color: string }[];
  value: number | null;
  onChange: (id: number | null) => void;
  noneLabel?: string;
}) {
  return (
    <div class="chips" role="radiogroup">
      <button type="button" role="radio" aria-checked={value === null} class={`chip${value === null ? ' active' : ''}`} onClick={() => onChange(null)}>
        {noneLabel}
      </button>
      {people.map((p) => (
        <button
          type="button"
          role="radio"
          aria-checked={value === p.id}
          class={`chip${value === p.id ? ' active' : ''}`}
          style={value === p.id ? { background: p.color, borderColor: p.color } : undefined}
          onClick={() => onChange(p.id)}
        >
          <span class="chip-dot" style={{ background: value === p.id ? '#fff' : p.color }} />
          {p.name}
        </button>
      ))}
    </div>
  );
}
