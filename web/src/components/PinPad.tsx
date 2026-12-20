import { useEffect } from 'preact/hooks';

interface PinPadProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  maxLength?: number;
  minLength?: number;
  disabled?: boolean;
}

/** Großer Ziffernblock wie am iPhone-Sperrbildschirm. Tastatur funktioniert ebenfalls. */
export function PinPad({ value, onChange, onSubmit, maxLength = 6, minLength = 4, disabled }: PinPadProps) {
  const press = (digit: string) => !disabled && value.length < maxLength && onChange(value + digit);
  const back = () => !disabled && onChange(value.slice(0, -1));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Eingaben in Textfeldern (z. B. Name) nicht abfangen.
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') back();
      else if (e.key === 'Enter' && value.length >= minLength) onSubmit();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  return (
    <div class="pinpad">
      <div class="pin-dots" aria-label={`${value.length} Ziffern eingegeben`}>
        {Array.from({ length: Math.max(minLength, value.length) }, (_, i) => (
          <span class={`pin-dot${i < value.length ? ' filled' : ''}`} />
        ))}
      </div>
      <div class="pin-keys">
        {keys.map((k) => (
          <button type="button" class="pin-key" onClick={() => press(k)} disabled={disabled}>
            {k}
          </button>
        ))}
        <button type="button" class="pin-key pin-key-text" onClick={back} disabled={disabled || !value} aria-label="Löschen">
          ⌫
        </button>
        <button type="button" class="pin-key" onClick={() => press('0')} disabled={disabled}>
          0
        </button>
        <button
          type="button"
          class="pin-key pin-key-text pin-ok"
          onClick={onSubmit}
          disabled={disabled || value.length < minLength}
        >
          OK
        </button>
      </div>
    </div>
  );
}
