import { useState } from 'preact/hooks';
import { useStore, type Theme } from '../lib/store.tsx';
import { Sheet } from './Sheet.tsx';
import { Avatar } from './Avatar.tsx';
import { Group, Segmented } from './Form.tsx';

/** Rechts oben: Avatar der angemeldeten Person bzw. „Anmelden“. */
export function UserMenu() {
  const { auth, ensureLogin, logout, theme, setTheme } = useStore();
  const [open, setOpen] = useState(false);
  const user = auth.user;

  if (!user) {
    return (
      <button type="button" class="pill-button" onClick={() => void ensureLogin()}>
        Anmelden
      </button>
    );
  }

  const go = (hash: string) => {
    setOpen(false);
    location.hash = hash;
  };

  return (
    <>
      <button type="button" class="avatar-button" onClick={() => setOpen(true)} aria-label={`Menü von ${user.name}`}>
        <Avatar person={user} size={40} />
      </button>
      {open && (
        <Sheet title={user.name} onClose={() => setOpen(false)}>
          <Group>
            <button type="button" class="row row-button" onClick={() => go('#/verlauf')}>
              <span>🕘 Verlauf</span>
              <span class="chevron">›</span>
            </button>
            <button type="button" class="row row-button" onClick={() => go('#/familie')}>
              <span>👨‍👩‍👧‍👦 {user.role === 'admin' ? 'Familie verwalten' : 'Mein Profil'}</span>
              <span class="chevron">›</span>
            </button>
          </Group>
          <p class="group-title">Darstellung</p>
          <Segmented<Theme>
            value={theme}
            onChange={setTheme}
            options={[
              { value: 'auto', label: 'Automatisch' },
              { value: 'light', label: 'Hell' },
              { value: 'dark', label: 'Dunkel' },
            ]}
          />
          <Group>
            <button type="button" class="row row-button danger" onClick={() => { setOpen(false); void logout(); }}>
              Abmelden
            </button>
          </Group>
        </Sheet>
      )}
    </>
  );
}
