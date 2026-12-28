import { describe, expect, it } from 'vitest';
import { arrowDir, arrowHead, dashRuns, DEP_GROUPS, DEP_SHOW_DEFAULT, depGroups, dirShown, streetDir, type DepContext } from '../src/logic/deps';
import type { Road, Street } from '../src/types';
import type { XZ } from '../src/logic/polyline';

// buildings: b1 (the selection) in area A, b2 and b3 in B, b4 in A/sub (inside the estate A)
const roads: Record<string, Pick<Road, 'from' | 'to'>> = {
  r1: { from: 'b1', to: 'b2' }, r2: { from: 'b1', to: 'b3' }, r3: { from: 'b2', to: 'b1' }, r4: { from: 'b4', to: 'b1' }, r5: { from: 'b3', to: 'b4' },
};
const area: Record<string, string> = { b1: 'A', b2: 'B', b3: 'B', b4: 'A/sub' };
const road = (id: string) => roads[id];
const areaOf = (b: string) => area[b];
const st = (id: string, roadIds: string[], extra: Partial<Street> = {}): Street => ({
  id, roadIds, fromBuildingId: null, toBuildingId: null, fromAreaId: null, toAreaId: null, count: roadIds.length, cargo: [], points: [], segments: [], ...extra,
});

describe('dependencies of a selection, in two groups', () => {
  const bctx: DepContext = { t: 'b', id: 'b1' };
  const actx: DepContext = { t: 'a', id: 'A', inside: new Set(['A', 'A/sub']) };
  const streets = [st('s1', ['r1', 'r2']), st('s2', ['r3']), st('s3', ['r4']), st('s4', ['r5'])];

  it('reads the direction of a street from its roads, else from its ends', () => {
    expect(streetDir(bctx, streets[0], road, areaOf)).toBe('out');
    expect(streetDir(bctx, streets[1], road, areaOf)).toBe('in');
    // unknown roads: the street's own ends decide
    expect(streetDir(bctx, st('x', ['nope'], { toBuildingId: 'b1' }), road, areaOf)).toBe('in');
    expect(streetDir(bctx, st('x', [], { fromBuildingId: 'b1' }), road, areaOf)).toBe('out');
    // an estate: a road from inside to outside is "Zależy od", into it "Używają go", both ends inside neither
    expect(streetDir(actx, streets[0], road, areaOf)).toBe('out');
    expect(streetDir(actx, streets[1], road, areaOf)).toBe('in');
    expect(streetDir(actx, streets[2], road, areaOf)).toBe('internal');
    expect(streetDir(actx, st('x', [], { fromAreaId: 'B', toAreaId: 'A/sub' }), road, areaOf)).toBe('in');
  });

  it('counts the files on the other end and the imports of each group', () => {
    const g = depGroups(bctx, streets.slice(0, 3), road, areaOf);
    expect(g.out).toEqual({ buildings: ['b2', 'b3'], imports: 2, streets: 1 });
    expect(g.in).toEqual({ buildings: ['b2', 'b4'], imports: 2, streets: 2 });
    const a = depGroups(actx, streets, road, areaOf);
    expect(a.out.buildings).toEqual(['b2', 'b3']);
    // r4 runs inside the estate; r3 and r5 come in from B
    expect(a.in.buildings).toEqual(['b2', 'b3']);
    expect(a.in.imports).toBe(2);
    // the internal import (r4, b4 -> b1) is counted only in its own group
    expect(a.internal).toEqual({ buildings: ['b1', 'b4'], imports: 1, streets: 1 });
    expect(a.out.imports + a.in.imports).toBe(4);
    expect(g.internal.imports).toBe(0);
  });

  it('switches the groups independently; both are on by default, and so is "Implementuje / Implementacje"', () => {
    expect(DEP_SHOW_DEFAULT.out && DEP_SHOW_DEFAULT.in).toBe(true);
    expect(dirShown('out', { ...DEP_SHOW_DEFAULT, out: false })).toBe(false);
    expect(dirShown('in', { ...DEP_SHOW_DEFAULT, out: false })).toBe(true);
    expect(dirShown('in', { ...DEP_SHOW_DEFAULT, in: false })).toBe(false);
    // imports inside the estate: their own switch, off by default
    expect(DEP_SHOW_DEFAULT.internal).toBe(false);
    expect(dirShown('internal', DEP_SHOW_DEFAULT)).toBe(false);
    expect(dirShown('internal', { ...DEP_SHOW_DEFAULT, internal: true })).toBe(true);
    expect(dirShown('out', { ...DEP_SHOW_DEFAULT, internal: true, out: false })).toBe(false);
    const impl = DEP_GROUPS.find((g) => g.id === 'impl')!;
    expect(impl.hidden).toBe(false);
    expect(impl.label).toBe('Implementuje / Implementacje');
    expect(DEP_SHOW_DEFAULT.impl).toBe(true);
    expect(DEP_GROUPS.filter((g) => !g.hidden).map((g) => g.label)).toEqual(['Zależy od', 'Używają go', 'Wewnątrz osiedla', 'Implementuje / Implementacje']);
  });
});

describe('arrows along a street', () => {
  it('points from the first end of the line to its last', () => {
    const line: XZ[] = [[0, 0], [10, 0], [10, 10]];
    const t = arrowHead(line, 2, 1);
    expect(t).toHaveLength(3);
    expect(t[1]).toEqual([10, 10]);
    expect(arrowDir(t)).toEqual([0, 1]);
    const back = arrowHead([...line].reverse(), 2, 1);
    expect(back[1]).toEqual([0, 0]);
    expect(arrowDir(back)![0]).toBeCloseTo(-1);
    // the base is `len` back and `half` to each side
    expect(t[0]).toEqual([9, 8]);
    expect(t[2]).toEqual([11, 8]);
  });
  it('looks back far enough on a curved end, and has nothing for a line without length', () => {
    const curve: XZ[] = [[0, 0], [5, 0], [5.1, 0.05], [5.15, 0.1]];
    const d = arrowDir(arrowHead(curve, 2, 0.5))!;
    expect(d[0]).toBeGreaterThan(0.9);
    expect(arrowHead([[1, 1], [1, 1]], 2, 1)).toEqual([]);
  });
  it('dashes a line, and a short one keeps one dash in its middle', () => {
    const long = dashRuns([[0, 0], [20, 0]], 3, 2);
    expect(long.length).toBe(4);
    expect(long[0][0]).toEqual([1, 0]);
    expect(long[0][long[0].length - 1]).toEqual([4, 0]);
    const short = dashRuns([[0, 0], [2, 0]], 3, 2);
    expect(short).toHaveLength(1);
    expect(short[0][0][0]).toBeCloseTo(0.4);
    expect(short[0][1][0]).toBeCloseTo(1.6);
  });
});
