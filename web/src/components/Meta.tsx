import type { RecordMeta } from '../lib/types.ts';
import { ago } from '../lib/format.ts';

/** Dezente Zeile „von Anna · gestern“ bzw. „geändert von Lena · vor 5 Min.“ */
export function Meta({ meta }: { meta: RecordMeta }) {
  const changed = meta.updatedAt !== meta.createdAt && meta.updatedBy;
  const person = changed ? meta.updatedBy : meta.createdBy;
  if (!person) return null;
  return (
    <span class="meta">
      <span class="meta-dot" style={{ background: person.color }} aria-hidden="true" />
      {changed ? 'geändert von ' : 'von '}
      {person.name} · {ago(changed ? meta.updatedAt : meta.createdAt)}
    </span>
  );
}
