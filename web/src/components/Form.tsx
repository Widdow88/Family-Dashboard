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
  type?: 'text' | 'date' | 'email' | 'number';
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
export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="row field toggle-row">
      <span class="row-label">{label}</span>
      <input type="checkbox" class="switch" role="switch" checked={checked} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
    </label>
  );
}
