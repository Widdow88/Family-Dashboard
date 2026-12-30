/** Eigene Ansicht eines Benutzers: Reihenfolge und ausgeblendete Kacheln (Modul-IDs). */
export interface Layout {
  order: string[];
  hidden: string[];
  /** Eigene Ansicht der Seite „Zuhause“ (Karten: device:<id>, area:<Name>, appliances) */
  home?: { order: string[]; hidden: string[] } | null;
}

/**
 * Alle Kacheln in der Reihenfolge des Benutzers. Kacheln, die der Benutzer noch nicht kennt
 * (z. B. ein neues Modul), kommen hinten dazu; Kacheln, die es nicht mehr gibt, fallen weg.
 */
export function arrange(defaults: string[], layout: Layout | null): string[] {
  if (!layout) return defaults;
  const known = layout.order.filter((id) => defaults.includes(id));
  return [...known, ...defaults.filter((id) => !known.includes(id))];
}

/** Die sichtbaren Kacheln in der Reihenfolge des Benutzers. */
export function visibleTiles(defaults: string[], layout: Layout | null): string[] {
  const hidden = new Set(layout?.hidden ?? []);
  return arrange(defaults, layout).filter((id) => !hidden.has(id));
}

/** Kachel an Position `index` um `delta` Plätze verschieben. */
export function move(list: string[], index: number, delta: number): string[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return list;
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
