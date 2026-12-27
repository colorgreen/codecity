import { describe, expect, it } from 'vitest';
import type { NetNode, Segment, SegmentLevel } from '../src/types';
import { LEVEL_W, NetIndex, minorOpacity, pixelsPerMetre, quadsOverlap, roadQuads, segmentWidth } from '../src/logic/network';
import { Latest } from '../src/logic/latest';
import { normalizeFlow, normalizeNetwork, normalizeStreets, normalizeWorld } from '../src/data/normalize';
import type { World } from '../src/types';

const node = (id: string, x: number, z: number): NetNode => ({ id, x, z, kind: 'junction', cityId: 'c', refId: null });
const seg = (id: string, a: string, b: string, level: SegmentLevel = 'avenue'): Segment => ({ id, a, b, level, cityId: 'c', routes: 0, imports: 0 });
const map = (ns: NetNode[]) => new Map(ns.map((n) => [n.id, n]));
const area = (q: { pts: [number, number][] }) => {
  const xs = q.pts.map((p) => p[0]), zs = q.pts.map((p) => p[1]);
  return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs));
};

describe('segmentWidth', () => {
  it('starts at the base width, grows with the load and stops at the maximum', () => {
    for (const l of ['highway', 'avenue', 'lane', 'drive'] as SegmentLevel[]) {
      expect(segmentWidth(l, 0)).toBeCloseTo(LEVEL_W[l][0]);
      expect(segmentWidth(l, 10)).toBeGreaterThan(segmentWidth(l, 1));
      expect(segmentWidth(l, 1e9)).toBeCloseTo(LEVEL_W[l][1]);
    }
    expect(segmentWidth('drive', 1e9)).toBeLessThan(segmentWidth('lane', 0));
  });
});

describe('roadQuads joints', () => {
  // a cross: centre c, arms n/s (vertical, lane) and w/e (horizontal, avenue)
  const ns = [node('c', 0, 0), node('n', 0, -10), node('s', 0, 10), node('w', -10, 0), node('e', 10, 0)];
  const width = (s: Segment) => LEVEL_W[s.level][0];

  it('a crossing gets one pad sized by the crossing roads, arms trimmed to it, no overlaps', () => {
    const segs = [seg('cn', 'c', 'n', 'lane'), seg('cs', 'c', 's', 'lane'), seg('cw', 'c', 'w'), seg('ce', 'c', 'e')];
    const q = roadQuads(segs, map(ns), width);
    const pad = q.find((x) => x.node === 'c')!;
    expect(pad).toBeTruthy();
    expect(pad.level).toBe('avenue');
    const xs = pad.pts.map((p) => p[0]), zs = pad.pts.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(LEVEL_W.lane[0]); // x extent from the vertical roads
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(LEVEL_W.avenue[0]); // z extent from the horizontal ones
    for (let i = 0; i < q.length; i++) for (let j = i + 1; j < q.length; j++) expect(quadsOverlap(q[i], q[j])).toBe(false);
    // no gaps: arms plus the pad cover exactly the union of the full ribbons minus their overlap
    const total = q.reduce((s, x) => s + area(x), 0);
    const full = 20 * LEVEL_W.lane[0] + 20 * LEVEL_W.avenue[0] - LEVEL_W.lane[0] * LEVEL_W.avenue[0];
    expect(total).toBeCloseTo(full);
  });

  it('corners and tees have a pad and no overlaps', () => {
    for (const segs of [[seg('cn', 'c', 'n'), seg('ce', 'c', 'e')], [seg('cn', 'c', 'n'), seg('cs', 'c', 's'), seg('ce', 'c', 'e', 'lane')]]) {
      const q = roadQuads(segs, map(ns), width);
      expect(q.some((x) => x.node === 'c')).toBe(true);
      for (let i = 0; i < q.length; i++) for (let j = i + 1; j < q.length; j++) expect(quadsOverlap(q[i], q[j])).toBe(false);
    }
  });

  it('a straight run through a node has no pad and is not trimmed', () => {
    const q = roadQuads([seg('cw', 'c', 'w'), seg('ce', 'c', 'e')], map(ns), width);
    expect(q.every((x) => !x.node)).toBe(true);
    expect(q.reduce((s, x) => s + area(x), 0)).toBeCloseTo(20 * LEVEL_W.avenue[0]);
  });

  it('grow widens every quad', () => {
    const a = roadQuads([seg('ce', 'c', 'e')], map(ns), width), b = roadQuads([seg('ce', 'c', 'e')], map(ns), width, 0.5);
    expect(area(b[0]) - area(a[0])).toBeCloseTo(10 * 1);
  });
});

describe('NetIndex.routeSegments', () => {
  const ns = [node('a', 0, 0), node('b', 10, 0), node('c', 20, 0), node('d', 20, 10)];
  const ix = new NetIndex({ nodes: ns, segments: [seg('ab', 'a', 'b'), seg('bc', 'b', 'c'), seg('cd', 'c', 'd'), seg('bad', 'a', 'zz')] });

  it('uses the route\'s own segment ids, dropping unknown ones', () => {
    expect(ix.routeSegments({ segments: ['cd', 'nope', 'bc'], points: [] })).toEqual(['cd', 'bc']);
    expect(ix.segs.has('bad')).toBe(false);
  });
  it('matches the points to the network when the route has no (valid) segments', () => {
    expect(ix.routeSegments({ segments: [], points: [[0, 0], [20, 0], [20, 10]] })).toEqual(['ab', 'bc', 'cd']);
    expect(ix.routeSegments({ segments: ['nope'], points: [[20, 10], [20, 0], [0, 0]] })).toEqual(['cd', 'bc', 'ab']);
    expect(ix.routeSegments({ segments: [], points: [[0, 5], [20, 5]] })).toEqual([]);
  });
});

describe('level of detail', () => {
  it('hides lanes when far away and shows them fully close up', () => {
    expect(minorOpacity(pixelsPerMetre(900, 2000))).toBe(0);
    expect(minorOpacity(pixelsPerMetre(900, 40))).toBe(1);
    const mid = minorOpacity(5.5 / LEVEL_W.lane[0]);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });
});

describe('Latest (stale responses)', () => {
  const deferred = <T>() => { let resolve!: (v: T) => void, reject!: (e: unknown) => void; const p = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

  it('drops an older answer that arrives after a newer request', async () => {
    const l = new Latest<string>();
    const got: string[] = [];
    const first = deferred<string>(), second = deferred<string>();
    l.want('a', () => first.p, (v) => got.push(v));
    l.want('b', () => second.p, (v) => got.push(v));
    second.resolve('B');
    await second.p;
    first.resolve('A');
    await first.p; await Promise.resolve();
    expect(got).toEqual(['B']);
    expect(l.value).toBe('B');
    expect(l.pending).toBe(false);
  });

  it('does not refetch the current key; reset forgets it; stale errors are ignored', async () => {
    const l = new Latest<number>();
    let calls = 0;
    const errs: unknown[] = [];
    const bad = deferred<number>();
    l.want('k', () => { calls++; return bad.p; }, () => {}, (e) => errs.push(e));
    l.want('k', () => { calls++; return bad.p; }, () => {});
    expect(calls).toBe(1);
    l.reset();
    expect(l.key).toBeNull();
    bad.reject(new Error('late'));
    await bad.p.catch(() => {}); await Promise.resolve();
    expect(errs).toEqual([]);
    l.want('k', () => { calls++; return Promise.resolve(7); }, () => {});
    await Promise.resolve(); await Promise.resolve();
    expect(calls).toBe(2);
    expect(l.value).toBe(7);
  });
});

describe('normalisation of the road network, flows and streets', () => {
  it('a world without network and flows gets empty ones', () => {
    const w = normalizeWorld({ cities: [], areas: [], buildings: [], gates: [], routes: [], roads: [], smells: [] } as unknown as World);
    expect(w.network).toEqual({ nodes: [], segments: [] });
    expect(w.flows).toEqual([]);
  });

  it('network: unknown level becomes lane, segments with unknown nodes are dropped', () => {
    const n = normalizeNetwork({ nodes: [{ id: 'a', x: 0, z: 0 }, { id: 'b', x: 1, z: 0, kind: 'weird' }], segments: [{ id: 's', a: 'a', b: 'b', level: 'boulevard' }, { id: 't', a: 'a', b: 'x' }] });
    expect(n.nodes[1].kind).toBe('junction');
    expect(n.segments).toHaveLength(1);
    expect(n.segments[0]).toMatchObject({ level: 'lane', routes: 0, imports: 0 });
  });

  it('flow: defaults and unknown flags dropped; points as pairs or objects', () => {
    const f = normalizeFlow({ fromCityId: 'c', toCityId: 'c', flags: ['mutual', 'odd'], points: [{ x: 1, z: 2 }, [3, 4]] }, 3);
    expect(f).toMatchObject({ id: 'flow-3', fromAreaId: null, imports: 0, calls: 0, cargo: [], segments: [], flags: ['mutual'] });
    expect(f.points).toEqual([[1, 2], [3, 4]]);
  });

  it('streets: a list or {streets}; count defaults to roadIds; short streets dropped', () => {
    const s = [{ id: 'x', roadIds: ['r1', 'r2'], points: [[0, 0], [1, 0]] }, { id: 'y', points: [[0, 0]] }];
    expect(normalizeStreets(s)).toHaveLength(1);
    expect(normalizeStreets({ streets: s })[0].count).toBe(2);
    expect(normalizeStreets(null)).toEqual([]);
  });
});
