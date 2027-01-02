import { describe, expect, it } from 'vitest';
import type { Area } from '../src/types';
import { annexesOf, annexOwner } from '../src/logic/areas';
import { EXPAND_COLORS, expandFacts, expandMarks, expandVerdict, normalizeExpansion, shiftText } from '../src/logic/expand';

const area = (id: string, path: string, name = path, x = 0, cityId = 'c'): Area => ({
  id, cityId, parentId: null, name, path, depth: 0, rect: { x, z: 0, w: 10, d: 10 }, buildings: 1, central: false, moved: false,
});
const RAW = {
  areaId: 'lib', path: 'src/lib', name: 'lib', stamp: 's1', mode: 'push', files: 3, spareLots: 2, grow: { w: 0, d: 14.2 },
  annexes: [{ id: 'x1', path: 'src/lib', name: 'lib (aneks)', files: 2 }, { id: 'x2', path: 'src/lib/new', name: 'src/lib/new (aneks)', files: 1 }],
  subEstates: [{ id: 'n1', path: 'src/lib/new', name: 'new' }], grown: [{ id: 'src', path: 'src', name: 'src' }],
  shifted: [{ id: 'ui', path: 'src/ui', name: 'ui', dx: 0, dz: -14.2 }], shiftedResources: 0, movedBuildings: 8,
};

describe('annexes of an estate', () => {
  const list = [area('src', 'src'), area('lib', 'src/lib'), area('x1', 'src/lib', 'lib (aneks)'), area('x2', 'src/lib/new', 'src/lib/new (aneks)'),
    area('x3', 'src/library', 'src/library (aneks)'), area('o', 'src/lib/new', 'new', 0, 'other')];
  it('belong to the area of their directory, else of the nearest one above', () => {
    expect(annexesOf(list, 'lib').map((a) => a.id)).toEqual(['x1', 'x2']);
    expect(annexOwner(list, list[4])?.id).toBe('src');
    expect(annexesOf(list, 'o')).toEqual([]);
  });
});

describe('expansion proposal', () => {
  const e = normalizeExpansion(RAW);
  it('reads a broken answer without throwing', () => {
    expect(normalizeExpansion(null)).toMatchObject({ mode: 'free', annexes: [], shifted: [], files: 0 });
  });
  it('says what moves', () => {
    expect(expandVerdict(e)).toEqual({ text: 'Przesuwa: 1 osiedle', tone: 'warn' });
    expect(expandVerdict({ ...e, shifted: [] }).tone).toBe('ok');
    expect(expandFacts(e)).toEqual(['2 aneksy znikają: 3 pliki wracają do osiedla', 'Osiedle rośnie o 14 m w głąb (razem z: src), z zapasem na 2 nowe pliki',
      '5 innych budynków zmienia miejsce']);
    expect(shiftText({ dx: 20, dz: -14.2 })).toBe('20 m na wschód, 14 m na północ');
  });
  it('outlines the annexes before, and after it the new places with the old ones faint', () => {
    const before = { areas: [area('lib', 'src/lib'), area('x1', 'src/lib', 'lib (aneks)', 50), area('x2', 'src/lib/new', 'a (aneks)', 70), area('ui', 'src/ui', 'ui', 20), area('z', 'z')] };
    const after = { areas: [area('lib', 'src/lib'), area('n1', 'src/lib/new'), area('ui', 'src/ui', 'ui', 34), area('z', 'z')] };
    const a = expandMarks(e, 'przed', before, after), b = expandMarks(e, 'po', before, after);
    expect(a.areas.map((x) => x.id)).toEqual(['lib', 'x1', 'x2', 'ui']);
    expect(a.colors.get('x1')).toBe(EXPAND_COLORS.annex);
    expect(a.empty).toEqual([]);
    expect(b.areas.map((x) => x.id)).toEqual(['lib', 'n1', 'ui']);
    expect(b.areas[2].rect.x).toBe(34);
    expect(b.empty.map((x) => [x.path, x.rect.x])).toEqual([['x1', 50], ['x2', 70], ['ui', 20]]);
  });
});
