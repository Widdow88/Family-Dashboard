import { describe, expect, it } from 'vitest';
import { arrange, move, visibleTiles } from '../web/src/lib/layout.ts';

const defaults = ['weather', 'calendar', 'bring', 'todos'];

describe('Eigene Ansicht', () => {
  it('ohne eigene Ansicht gilt die Standard-Reihenfolge', () => {
    expect(visibleTiles(defaults, null)).toEqual(defaults);
  });

  it('nimmt die eigene Reihenfolge, hängt neue Kacheln an und lässt alte weg', () => {
    const layout = { order: ['todos', 'weather', 'old'], hidden: ['bring'] };
    expect(arrange(defaults, layout)).toEqual(['todos', 'weather', 'calendar', 'bring']);
    expect(visibleTiles(defaults, layout)).toEqual(['todos', 'weather', 'calendar']);
  });

  it('verschiebt eine Kachel, aber nicht über den Rand hinaus', () => {
    expect(move(defaults, 1, -1)).toEqual(['calendar', 'weather', 'bring', 'todos']);
    expect(move(defaults, 0, -1)).toBe(defaults);
    expect(move(defaults, 3, 1)).toBe(defaults);
  });
});
