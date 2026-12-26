import { describe, expect, it } from 'vitest';
import { isStrongShared, STRONG_SHARE } from '../src/logic/shared';
import { areaSpokes, AREA_STREETS_MAX } from '../src/app/sceneSync';
import type { Area, Road } from '../src/types';

const area = (id: string): Area => ({ id, cityId: 'c', parentId: null, name: id, path: id, depth: 0, rect: { x: 0, z: 0, w: 10, d: 10 }, buildings: 1, central: false });

describe('strongly shared buildings', () => {
  it('marks only buildings used from many estates', () => {
    expect(isStrongShared({ usedBy: Array(STRONG_SHARE - 1).fill('a') })).toBe(false);
    expect(isStrongShared({ usedBy: Array(STRONG_SHARE).fill('a') })).toBe(true);
  });
});

describe('streets of a big estate', () => {
  it('folds border imports into one street per neighbour and direction', () => {
    const areaOf = (b: string) => (b.startsWith('in') ? 'own' : b.startsWith('x') ? 'ax' : 'ay');
    const roads: Road[] = [];
    for (let i = 0; i < AREA_STREETS_MAX + 5; i++) roads.push({ id: 'r' + i, from: 'x' + i, to: 'in' + i, scope: 'area', cargo: [] });
    roads.push({ id: 'o1', from: 'in1', to: 'y1', scope: 'area', cargo: [] }, { id: 'o2', from: 'in2', to: 'y2', scope: 'area', cargo: [] });
    const centre = (b: string) => ({ x: b.length, z: 1 });
    const out = areaSpokes(roads, new Set(['own']), areaOf, centre, (id) => area(id), 'own');
    expect(out).toHaveLength(2);
    const inbound = out.find((s) => s.kind === 'in')!, outbound = out.find((s) => s.kind === 'out')!;
    expect(inbound.roadIds).toHaveLength(AREA_STREETS_MAX + 5);
    expect(outbound.roadIds).toEqual(['o1', 'o2']);
    expect(new Set(out.map((s) => s.id)).size).toBe(2);
  });
});
