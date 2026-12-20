import type { PersonRef } from '../lib/types.ts';

export function Avatar({ person, size = 40 }: { person: Pick<PersonRef, 'name' | 'color'>; size?: number }) {
  const initials = person.name
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      class="avatar"
      style={{ background: person.color, width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.4)}px` }}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}
