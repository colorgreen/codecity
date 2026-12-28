import { describe, expect, it } from 'vitest';
import { ABS_STYLE_KEY, AbsIndex, abstractionReasons, abstractionVerdict, familyColor, gateSpot, hollowHead, implArc, implLinks, readAbsStyle, reachesThrough,
  styleColor, styleFor, withoutImplRoads, writeAbsStyle } from '../src/logic/abstractions';
import { depGroups } from '../src/logic/deps';
import { normalizeAbstraction } from '../src/data/normalize';
import type { Abstraction, Road, Street } from '../src/types';
import type { PrefStore } from '../src/camera/prefs';

// A (bA) uses the interface B (bB); C1 (bC1) and C2 (bC2) implement it, C2 only structurally; R (bR) is the registry
const B: Abstraction = {
  id: 'ab-1', name: 'DataSource', kind: 'interface', role: 'strategy', buildingId: 'bB', path: 'src/source.ts', line: 3, methods: ['world', 'projects'],
  implementations: [{ buildingId: 'bC1', name: 'Http', path: 'src/http.ts', structural: false }, { buildingId: 'bC2', name: 'Fake', path: 'src/fake.ts', structural: true },
    { buildingId: 'bB', name: 'Inline', path: 'src/source.ts', structural: false }],
  users: ['bA'], registryBuildingId: 'bR',
};
const BASE: Abstraction = { ...B, id: 'ab-2', name: 'Layer', kind: 'abstract', role: 'base', buildingId: 'bL', path: 'src/layer.ts',
  implementations: [{ buildingId: 'bC1', name: 'Http', path: 'src/http.ts', structural: false }], users: [], registryBuildingId: null };
const PORT: Abstraction = { ...B, id: 'ab-3', name: 'billing', kind: 'facade', role: 'port', buildingId: 'bF', users: ['bA', 'bX'], registryBuildingId: null,
  implementations: [{ buildingId: 'bI', name: 'rates', path: 'src/billing/rates.ts', structural: false }] };

const memStore = (): PrefStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
};

describe('abstraction styles', () => {
  it('chooses the style by role unless the owner picked one', () => {
    expect(styleFor('port', 'auto')).toBe('brama');
    expect(styleFor('strategy', 'auto')).toBe('krzyz');
    expect(styleFor('base', 'auto')).toBe('szkic');
    for (const r of ['port', 'strategy', 'base'] as const) expect(styleFor(r, 'krzyz')).toBe('krzyz');
    expect(styleColor(B, 'krzyz')).toBe(familyColor(B.id));
    expect(familyColor(B.id)).toBe(familyColor(B.id));
  });

  it('persists the setting, auto as no key, and ignores rubbish', () => {
    const s = memStore();
    expect(readAbsStyle(s)).toBe('auto');
    writeAbsStyle(s, 'szkic');
    expect(s.data.get(ABS_STYLE_KEY)).toBe('szkic');
    expect(readAbsStyle(s)).toBe('szkic');
    writeAbsStyle(s, 'auto');
    expect(s.data.has(ABS_STYLE_KEY)).toBe(false);
    s.setItem(ABS_STYLE_KEY, 'wieża');
    expect(readAbsStyle(s)).toBe('auto');
    expect(readAbsStyle(null)).toBe('auto');
    const broken: PrefStore = { getItem: () => { throw new Error('private'); }, setItem: () => { throw new Error('private'); } };
    expect(readAbsStyle(broken)).toBe('auto');
    expect(() => writeAbsStyle(broken, 'brama')).not.toThrow();
  });
});

describe('use and implementation: A -> B <- C, never C -> A', () => {
  const ix = new AbsIndex([B, BASE, PORT]);

  it('indexes what each building declares, implements and uses', () => {
    expect(ix.shown('bB')?.id).toBe('ab-1');
    expect(ix.implementsOf.get('bC1')?.map((a) => a.id)).toEqual(['ab-1', 'ab-2']);
    expect(ix.usesOf.get('bA')?.map((a) => a.id)).toEqual(['ab-1', 'ab-3']);
    expect(ix.isImplRoad({ from: 'bC1', to: 'bB' })).toBe(true);
    expect(ix.isImplRoad({ from: 'bA', to: 'bB' })).toBe(false);
    // an implementation in the abstraction's own file is no road
    expect(ix.isImplRoad({ from: 'bB', to: 'bB' })).toBe(false);
    expect(ix.hasImpl('bB') && ix.hasImpl('bC1')).toBe(true);
    expect(ix.hasImpl('bA')).toBe(false);
  });

  it('links run from the implementation to the abstraction only', () => {
    const ofB = implLinks(ix, { t: 'b', id: 'bB' }, 'auto');
    expect(ofB.map((l) => [l.from, l.to])).toEqual([['bC1', 'bB'], ['bC2', 'bB']]);
    expect(ofB.find((l) => l.from === 'bC2')!.structural).toBe(true);
    expect(ofB.every((l) => l.style === 'krzyz')).toBe(true);
    const ofC = implLinks(ix, { t: 'b', id: 'bC1' }, 'auto');
    expect(ofC.map((l) => [l.from, l.to, l.style])).toEqual([['bC1', 'bB', 'krzyz'], ['bC1', 'bL', 'szkic']]);
    // the user A gets no implementation link at all, and nothing ever points from C to A
    expect(implLinks(ix, { t: 'b', id: 'bA' }, 'auto')).toEqual([]);
    for (const l of [...ofB, ...ofC]) expect(l.to).not.toBe('bA');
    // an estate: the links crossing its border
    const est = implLinks(ix, { t: 'a', inside: (b) => b === 'bC1' }, 'brama');
    expect(est.map((l) => [l.from, l.to, l.style])).toEqual([['bC1', 'bB', 'brama'], ['bC1', 'bL', 'brama']]);
  });

  it('an implementation import is no "Używają go" street; the groups count the rest', () => {
    const roads: Record<string, Pick<Road, 'from' | 'to'>> = { r1: { from: 'bA', to: 'bB' }, r2: { from: 'bC1', to: 'bB' }, r3: { from: 'bC2', to: 'bB' } };
    const road = (id: string) => roads[id];
    const st = (id: string, roadIds: string[]): Street => ({ id, roadIds, fromBuildingId: null, toBuildingId: 'bB', fromAreaId: null, toAreaId: null, count: roadIds.length, cargo: [], points: [], segments: [] });
    const streets = [st('s1', ['r1', 'r2']), st('s2', ['r3'])];
    const kept = withoutImplRoads(streets, road, ix);
    expect(kept.map((s) => [s.id, s.roadIds, s.count])).toEqual([['s1', ['r1'], 1]]);
    const g = depGroups({ t: 'b', id: 'bB' }, kept, road, () => 'X');
    expect(g.in.buildings).toEqual(['bA']);
    expect(g.in.imports).toBe(1);
    // nothing to filter without abstractions
    expect(withoutImplRoads(streets, road, new AbsIndex([]))).toBe(streets);
  });

  it('A reaches the implementations through B (folded on its card)', () => {
    expect(reachesThrough(ix, 'bA').map((r) => [r.abstraction.id, r.implementations])).toEqual([['ab-1', ['bC1', 'bC2', 'bB']], ['ab-3', ['bI']]]);
    expect(reachesThrough(ix, 'bX').map((r) => r.abstraction.id)).toEqual(['ab-3']);
  });
});

describe('texts of the card', () => {
  it('names the abstraction by role', () => {
    expect(abstractionVerdict(PORT, 'billing')).toBe('Fasada · port osiedla billing');
    expect(abstractionVerdict(B, null)).toBe('Strategia: 3 implementacje');
    expect(abstractionVerdict(BASE, null)).toBe('Klasa bazowa');
    expect(abstractionVerdict({ ...BASE, kind: 'protocol' }, null)).toBe('Protokół: 1 implementacja');
    expect(abstractionVerdict({ ...B, implementations: Array(5).fill(B.implementations[0]) }, null)).toBe('Strategia: 5 implementacji');
  });

  it('gives at most three reasons with the numbers, without em dashes', () => {
    const r = abstractionReasons(B, 1, 'registry.ts');
    expect(r).toEqual(['Używa 1 plik, 1 spoza osiedla', 'Implementację wybiera rejestr w registry.ts', '1 z 3 implementacji bez dziedziczenia (pasują metodami)']);
    expect(abstractionReasons(PORT, 2, null)[0]).toBe('Jedyne wejście do osiedla: 2 pliki z zewnątrz importuje tylko ją');
    expect(abstractionReasons({ ...BASE, users: [] }, 0, null)).toEqual(['Nikt jej nie importuje poza implementacjami', 'Kontrakt: world, projects']);
    for (const t of [...r, ...abstractionReasons(PORT, 2, null)]) expect(t).not.toMatch(/—/);
  });
});

describe('geometry helpers', () => {
  it('puts a port gate on the estate border facing its users, off the corners', () => {
    const rect = { x: 0, z: 0, w: 40, d: 20 };
    expect(gateSpot(rect, [20, -30])).toMatchObject({ x: 20, z: 0, nx: 0, nz: -1 });
    expect(gateSpot(rect, [100, 10])).toMatchObject({ x: 40, z: 10, nx: 1, nz: 0 });
    expect(gateSpot(rect, [-5, 50])).toMatchObject({ x: 4, z: 20, nz: 1 });
    // users inside: the nearest edge
    expect(gateSpot(rect, [20, 18])).toMatchObject({ z: 20, nz: 1 });
  });

  it('draws the implementation arc short of the target, with a hollow head pointing at it', () => {
    const arc = implArc([0, 0], [20, 0], 3);
    const end = arc[arc.length - 1];
    expect(Math.hypot(end[0] - 20, end[1])).toBeGreaterThan(2.5);
    expect(arc[0]).toEqual([0, 0]);
    const head = hollowHead(arc, 2, 1);
    expect(head).toHaveLength(3);
    expect(head[0][1]).toEqual(end);
    expect(implArc([1, 1], [1, 1], 2)).toEqual([]);
  });
});

describe('normalize', () => {
  it('keeps a well-formed abstraction and drops unknown kinds', () => {
    const a = normalizeAbstraction({ id: 'ab-x', name: 'X', kind: 'protocol', role: 'weird', buildingId: '', path: 'p.py', line: 4, methods: ['a', 1],
      implementations: [{ buildingId: 'b1', name: 'Y', path: 'y.py', structural: true }, { name: 'Z' }], users: ['b2'] });
    expect(a).toMatchObject({ role: 'base', buildingId: null, methods: ['a'], registryBuildingId: null, users: ['b2'] });
    expect(a!.implementations[1]).toEqual({ buildingId: null, name: 'Z', path: '', structural: false });
    expect(normalizeAbstraction({ id: 'ab-y', kind: 'mixin' })).toBeNull();
    expect(normalizeAbstraction({ kind: 'interface' })).toBeNull();
  });
});
