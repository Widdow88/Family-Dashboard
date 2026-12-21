import { useState } from 'preact/hooks';
import { useStore } from '../lib/store.tsx';
import { Sheet } from './Sheet.tsx';
import { Avatar } from './Avatar.tsx';
import { Group } from './Form.tsx';
import { LayoutSheet } from './LayoutSheet.tsx';
import { NotificationsSheet } from './NotificationsSheet.tsx';
import { RemoteSheet } from './RemoteSheet.tsx';

/** Rechts oben: Avatar der angemeldeten Person bzw. „Anmelden“. */
export function UserMenu() {
  const { auth, ensureLogin, logout } = useStore();
  const [open, setOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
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
            <button type="button" class="row row-button" onClick={() => { setOpen(false); setNotifyOpen(true); }}>
              <span>🔔 Benachrichtigungen</span>
              <span class="chevron">›</span>
            </button>
            <button type="button" class="row row-button" onClick={() => { setOpen(false); setRemoteOpen(true); }}>
              <span>📱 Unterwegs-Zugang</span>
              <span class="chevron">›</span>
            </button>
            <button type="button" class="row row-button" onClick={() => { setOpen(false); setLayoutOpen(true); }}>
              <span>🧩 Ansicht anpassen</span>
              <span class="chevron">›</span>
            </button>
            <button type="button" class="row row-button" onClick={() => go('#/verlauf')}>
              <span>🕘 Verlauf</span>
              <span class="chevron">›</span>
            </button>
            <button type="button" class="row row-button" onClick={() => go('#/familie')}>
              <span>👨‍👩‍👧‍👦 {user.role === 'admin' ? 'Familie verwalten' : 'Mein Profil'}</span>
              <span class="chevron">›</span>
            </button>
          </Group>
          <Group>
            <button type="button" class="row row-button danger" onClick={() => { setOpen(false); void logout(); }}>
              Abmelden
            </button>
          </Group>
        </Sheet>
      )}
      {layoutOpen && <LayoutSheet onClose={() => setLayoutOpen(false)} />}
      {notifyOpen && <NotificationsSheet onClose={() => setNotifyOpen(false)} />}
      {remoteOpen && <RemoteSheet onClose={() => setRemoteOpen(false)} />}
    </>
  );
}
