/** Symbole für „Zuhause“: zeigen den Zustand (Lampe leuchtet, Steckdose grün, Tor offen/zu, Leinwand oben/unten). */

const base = { width: 40, height: 40, viewBox: '0 0 40 40', fill: 'none', 'aria-hidden': true } as const;

export function LampIcon({ on }: { on: boolean }) {
  return (
    <svg {...base} class={`home-icon lamp${on ? ' on' : ''}`}>
      {on && <circle cx="20" cy="16" r="13" class="glow" />}
      <path
        d="M20 5.5c-5.2 0-9 3.9-9 8.8 0 3.2 1.6 5.4 3.4 7.1 1.1 1.1 1.8 2.3 1.8 3.8v1.3h7.6v-1.3c0-1.5.7-2.7 1.8-3.8 1.8-1.7 3.4-3.9 3.4-7.1 0-4.9-3.8-8.8-9-8.8Z"
        class="bulb"
      />
      <path d="M16.4 30h7.2M17.2 33.5h5.6" class="base" />
    </svg>
  );
}

export function PlugIcon({ on }: { on: boolean }) {
  return (
    <svg {...base} class={`home-icon plug${on ? ' on' : ''}`}>
      {on && <circle cx="20" cy="20" r="15" class="glow" />}
      <rect x="6.5" y="6.5" width="27" height="27" rx="8" class="frame" />
      <circle cx="20" cy="20" r="8.5" class="socket" />
      <circle cx="16.6" cy="20" r="1.6" class="hole" />
      <circle cx="23.4" cy="20" r="1.6" class="hole" />
    </svg>
  );
}

/** Garage: Tor zu = Lamellen bis unten, offen = Tor oben eingerollt, Öffnung frei */
export function GarageIcon({ state }: { state: 'open' | 'closed' | null }) {
  const open = state === 'open';
  return (
    <svg {...base} width={56} height={56} class={`home-icon garage${open ? ' open' : state === 'closed' ? ' closed' : ''}`}>
      <path d="M5 16.5 20 7l15 9.5V34H5V16.5Z" class="house" />
      {open ? (
        <>
          <rect x="10" y="17" width="20" height="4" rx="1" class="door" />
          <path d="M10 34V21M30 34V21" class="frame-line" />
        </>
      ) : (
        <>
          <rect x="10" y="17" width="20" height="17" rx="1" class="door" />
          <path d="M10 21.5h20M10 25.8h20M10 30h20" class="slat" />
        </>
      )}
    </svg>
  );
}

/** Leinwand: unten = Tuch ausgefahren, oben = nur die Kassette */
export function ScreenIcon({ down }: { down: boolean }) {
  return (
    <svg {...base} width={56} height={56} class={`home-icon screen${down ? ' down' : ''}`}>
      <rect x="4" y="8" width="32" height="4.5" rx="2.25" class="case" />
      {down && (
        <>
          <rect x="8" y="12.5" width="24" height="17" class="cloth" />
          <path d="M8 29.5h24" class="bar" />
        </>
      )}
    </svg>
  );
}
