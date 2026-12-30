import { describe, expect, it } from 'vitest';
import { boundaryFacts, boundarySentence, contextOrder, contextSentence, normalizeBoundary, normalizeContexts } from '../src/logic/boundary';
import { count, plural } from '../src/logic/plural';
import { wallPlan } from '../src/logic/wall';
import { polyLength, type XZ } from '../src/logic/polyline';
import type { Boundary, Context } from '../src/types';

const B = (o: Partial<Boundary> & { ent?: number } = {}): Boundary => ({
  buildings: 5, gates: 1, endpoints: 2, entrances: Array.from({ length: o.ent ?? 1 }, (_, i) => 'b' + i),
  inbound: { imports: 3, areas: 2 }, outbound: { imports: 6, areas: 4 }, internal: 7, sealed: true, ...o,
});

describe('Polish plurals', () => {
  it('one, few (2–4 but not 12–14), many', () => {
    const w = (n: number) => plural(n, 'brama', 'bramy', 'bram');
    expect([0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 102, 112].map(w)).toEqual(['bram', 'brama', 'bramy', 'bramy', 'bram', 'bram', 'bram', 'bram', 'bram', 'bramy', 'bram', 'bramy', 'bram']);
    expect(count(23, 'budynek', 'budynki', 'budynków')).toBe('23 budynki');
  });
});

describe('boundary sentences', () => {
  it('a sealed estate: gates, entrances and the estates it reaches', () => {
    expect(boundarySentence(B())).toBe('Osiedle za murem: 1 brama, 1 wejście, wychodzi do 4 osiedli');
    expect(boundarySentence(B({ gates: 0, ent: 0, outbound: { imports: 1, areas: 1 } }))).toBe('Osiedle za murem: bez bramy, bez wejścia z zewnątrz, wychodzi do 1 osiedla');
    expect(boundarySentence(B({ outbound: { imports: 0, areas: 0 } }))).toBe('Osiedle za murem: 1 brama, 1 wejście, nie sięga do innych osiedli');
    expect(boundarySentence(B({ outbound: { imports: 9, areas: 22 } }))).toBe('Osiedle za murem: 1 brama, 1 wejście, wychodzi do 22 osiedli');
  });
  it('an open estate with many entrances, or several gates; nothing for the rest or without a boundary', () => {
    expect(boundarySentence(B({ sealed: false, ent: 7 }))).toBe('Otwarte: z zewnątrz sięga się do 7 budynków');
    expect(boundarySentence(B({ sealed: false, ent: 2 }))).toBe('Otwarte: z zewnątrz sięga się do 2 budynków');
    expect(boundarySentence(B({ sealed: false, ent: 1, gates: 3 }))).toBe('Otwarte: 3 bramy');
    expect(boundarySentence(B({ sealed: false, ent: 1, gates: 1 }))).toBeNull();
    expect(boundarySentence(null)).toBeNull();
  });
  it('the numbers behind it go to "Więcej"', () => {
    const f = Object.fromEntries(boundaryFacts(B()));
    expect(f['Wejścia z zewnątrz']).toBe('1');
    expect(f['Importy na zewnątrz']).toBe('6 do 4 osiedli');
    expect(f['Importy do środka']).toBe('3 z 2 osiedli');
  });
  it('normalizes: absent is null, junk becomes zeros, sealed only when true', () => {
    expect(normalizeBoundary(undefined)).toBeNull();
    const b = normalizeBoundary({ buildings: '3', gates: -2, entrances: ['a', 4], sealed: 'yes' })!;
    expect(b).toMatchObject({ buildings: 0, gates: 0, entrances: ['a'], sealed: false, inbound: { imports: 0, areas: 0 } });
  });
});

describe('contexts of a PR ("Granice")', () => {
  const ctx = (o: Partial<Context>): Context => ({ path: 'api/x', name: 'x', status: 'changed', areaIdBefore: 'a1', areaIdAfter: 'a2', before: null, after: null, ...o });
  it('a new sealed estate, a changed one, a removed one', () => {
    expect(contextSentence(ctx({ name: 'superadmin', status: 'added', areaIdBefore: null, after: B() }))).toBe('superadmin: nowe osiedle za murem · 1 brama · 1 wejście · wychodzi do 4 osiedli');
    expect(contextSentence(ctx({ name: 'api', before: B({ sealed: false, buildings: 23, ent: 9 }), after: B({ sealed: false, buildings: 22, ent: 8 }) }))).toBe('api: 23 → 22 budynki, wejść z zewnątrz 9 → 8');
    expect(contextSentence(ctx({ name: 'core', before: B({ sealed: false, ent: 3 }), after: B({ ent: 1 }) }))).toBe('core: staje za murem, wejść z zewnątrz 3 → 1');
    expect(contextSentence(ctx({ name: 'stare', status: 'removed', areaIdAfter: null, before: B({ buildings: 3 }) }))).toBe('stare: osiedle znika (było 3 budynki)');
    expect(contextSentence(ctx({ name: 'nowe', status: 'added', after: B({ sealed: false, ent: 5 }) }))).toBe('nowe: nowe osiedle, otwarte · z zewnątrz sięga się do 5 budynków · wychodzi do 4 osiedli');
  });
  it('new estates first, then the biggest change', () => {
    const small = ctx({ name: 's', before: B({ buildings: 5 }), after: B({ buildings: 4 }) });
    const big = ctx({ name: 'b', before: B({ buildings: 20 }), after: B({ buildings: 10 }) });
    const added = ctx({ name: 'n', status: 'added', before: null, after: B() });
    expect(contextOrder([small, big, added]).map((c) => c.name)).toEqual(['n', 'b', 's']);
  });
  it('normalizes contexts from any server', () => {
    expect(normalizeContexts(undefined)).toEqual([]);
    const [c] = normalizeContexts([{ path: 'p', status: 'weird', after: { sealed: true } }]);
    expect(c).toMatchObject({ name: 'p', status: 'changed', areaIdBefore: null, before: null });
    expect(c.after?.sealed).toBe(true);
  });
});

describe('the wall of a sealed estate', () => {
  const ring: XZ[] = [[0, 0], [20, 0], [20, 10], [0, 10]];
  it('leaves one opening at the entrance, the gate facing out', () => {
    const { paths: [path], gates: [gate], ...rest } = wallPlan(ring, [[10, -3]], [10, 5], 3.4)!;
    expect(rest).toEqual({});
    expect(gate.x).toBeCloseTo(10);
    expect(gate.z).toBeCloseTo(0);
    expect(gate.nz).toBeCloseTo(-1);
    expect(polyLength(path)).toBeCloseTo(60 - 3.4, 5);
    const [a, b] = [path[0], path[path.length - 1]];
    expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(3.4, 5);
  });
  it('leaves an opening with a gate at every entrance; two that would overlap are one', () => {
    const p = wallPlan(ring, [[21, 5], [10, -1], [10, 11]], [10, 5], 3.4)!;
    expect(p.gates.map((g) => [g.x, g.z, g.nx, g.nz].map((v) => Math.round(v) + 0))).toEqual([[10, 0, 0, -1], [20, 5, 1, 0], [10, 10, 0, 1]]);
    expect(p.paths).toHaveLength(3);
    expect(p.paths.reduce((s, x) => s + polyLength(x), 0)).toBeCloseTo(60 - 3 * 3.4, 5);
    expect(wallPlan(ring, [[10, 0], [11, 0]], [10, 5], 3.4)!.gates).toHaveLength(1);
  });
  it('no wall for a degenerate ring', () => {
    expect(wallPlan([[0, 0], [1, 0]], [[0, 0]], [0, 0], 3)).toBeNull();
    expect(wallPlan([[0, 0], [1, 0], [1, 1]], [[0, 0]], [0.5, 0.5], 3)).toBeNull();
  });
});

describe('the fixture plays the contract\'s rule', () => {
  it('an estate nobody reaches (no entrance, no gate) is not sealed; one reached through one facade is', async () => {
    const { fixtureBoundaries } = await import('../src/data/fixtureHomesteads');
    const area = (id: string) => ({ id, parentId: null, path: id, name: id }) as unknown as import('../src/types').Area;
    const b = (id: string, areaId: string) => ({ id, areaId, path: `${areaId}/${id}.py`, kind: 'module' }) as unknown as import('../src/types').Building;
    const areas = [area('lone'), area('kept'), area('out')];
    const buildings = [b('l1', 'lone'), b('l2', 'lone'), b('k1', 'kept'), b('k2', 'kept'), b('o1', 'out')];
    const roads = [{ id: 'r1', from: 'o1', to: 'k1', scope: 'city', cargo: [] }, { id: 'r2', from: 'l1', to: 'l2', scope: 'area', cargo: [] }] as unknown as import('../src/types').Road[];
    fixtureBoundaries(areas, buildings, roads, []);
    expect(areas[0].boundary!.sealed).toBe(false);
    expect(areas[1].boundary!.sealed).toBe(true);
  });
});
