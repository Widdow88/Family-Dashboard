import { useEffect, useState } from 'preact/hooks';
import { api, ApiError } from '../lib/api.ts';
import { useStore } from '../lib/store.tsx';
import type { Role, User } from '../lib/types.ts';
import { Avatar } from '../components/Avatar.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { PinPad } from '../components/PinPad.tsx';
import { DangerButton, ErrorText, Field, Group, Segmented, Toggle } from '../components/Form.tsx';

const COLORS = ['#007aff', '#ff9500', '#34c759', '#af52de', '#ff2d55', '#5ac8fa', '#ffcc00', '#a2845e', '#ff3b30', '#5856d6'];

export function FamilyPage() {
  const { auth, ensureLogin } = useStore();
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const me = auth.user;

  useEffect(() => {
    if (!me) void ensureLogin();
  }, [me?.id]);

  if (!me) return <p class="page-note">Bitte anmelden.</p>;
  const isAdmin = me.role === 'admin';
  const people = isAdmin ? auth.users : auth.users.filter((u) => u.id === me.id);

  return (
    <div class="page">
      <Group footer={isAdmin ? 'Eltern (Admins) verwalten die Familie. Mitglieder dürfen Inhalte bearbeiten und ihre eigene Farbe und PIN ändern.' : 'Hier kannst du deine Farbe und deine PIN ändern.'}>
        {people.map((u) => (
          <button type="button" class="row row-button" onClick={() => setEditing(u)}>
            <span class="row-person">
              <Avatar person={u} size={36} />
              <span>
                {u.name}
                {u.id === me.id && <span class="muted"> (du)</span>}
              </span>
            </span>
            <span class="muted">
              {u.role === 'admin' ? 'Eltern' : 'Mitglied'} <span class="chevron">›</span>
            </span>
          </button>
        ))}
      </Group>
      {isAdmin && (
        <Group>
          <button type="button" class="row row-button accent" onClick={() => setEditing('new')}>
            ＋ Familienmitglied hinzufügen
          </button>
        </Group>
      )}
      {editing && <UserSheet user={editing === 'new' ? null : editing} me={me} onClose={() => setEditing(null)} />}
    </div>
  );
}

function UserSheet({ user, me, onClose }: { user: User | null; me: User; onClose: () => void }) {
  const { reloadAuth } = useStore();
  const isAdmin = me.role === 'admin';
  const [name, setName] = useState(user?.name ?? '');
  const [color, setColor] = useState(user?.color ?? COLORS[Math.floor(Math.random() * COLORS.length)]);
  const [role, setRole] = useState<Role>(user?.role ?? 'member');
  const [home, setHome] = useState(user?.home ?? false);
  const [pin, setPin] = useState('');
  const [pinMode, setPinMode] = useState(!user);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await reloadAuth();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Speichern fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(() => {
      if (!user) return api.post('/api/users', { name, color, role, pin });
      const body: Record<string, unknown> = { color };
      if (isAdmin) Object.assign(body, { name, role, home });
      if (pin) body.pin = pin;
      return api.patch(`/api/users/${user.id}`, body);
    });

  const pinValid = pin.length >= 4;
  return (
    <Sheet
      title={user ? user.name : 'Neues Familienmitglied'}
      onClose={onClose}
      action={{ label: 'Sichern', onClick: save, disabled: busy || !name.trim() || (!user && !pinValid) || (pinMode && !!pin && !pinValid) }}
    >
      <div class="profile-preview">
        <Avatar person={{ name: name || '?', color }} size={72} />
      </div>
      <Group>
        {isAdmin ? <Field label="Name" value={name} onInput={setName} maxLength={40} autoFocus={!user} /> : <div class="row">{name}</div>}
      </Group>
      <p class="group-title">Farbe</p>
      <div class="color-picker">
        {COLORS.map((c) => (
          <button type="button" class={c === color ? 'active' : ''} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Farbe ${c}`} />
        ))}
      </div>
      {isAdmin && (
        <>
          <p class="group-title">Rolle</p>
          <Segmented<Role>
            value={role}
            onChange={setRole}
            options={[
              { value: 'member', label: 'Mitglied' },
              { value: 'admin', label: 'Eltern (Admin)' },
            ]}
          />
          {user && role === 'member' && (
            <Group footer="Seite „Zuhause“ mit Garagentor, Leinwand und Schaltern sehen und bedienen. Eltern dürfen das immer.">
              <Toggle label="🏠 Zuhause" checked={home} onChange={setHome} />
            </Group>
          )}
        </>
      )}
      <p class="group-title">{user ? 'PIN ändern' : 'PIN festlegen'}</p>
      {pinMode ? (
        <PinPad value={pin} onChange={setPin} onSubmit={save} disabled={busy} />
      ) : (
        <Group>
          <button type="button" class="row row-button accent" onClick={() => setPinMode(true)}>
            {user?.id === me.id ? 'Meine PIN ändern' : 'Neue PIN vergeben'}
          </button>
        </Group>
      )}
      <ErrorText message={error} />
      {user && isAdmin && user.id !== me.id && (
        <DangerButton
          label={`${user.name} entfernen`}
          onClick={() => confirm(`${user.name} wirklich entfernen? Einträge bleiben erhalten.`) && run(() => api.del(`/api/users/${user.id}`))}
        />
      )}
    </Sheet>
  );
}
