import { describe, expect, it } from 'vitest';
import type { NetNode, Segment, SegmentLevel } from '../src/types';
import { LEVEL_W, NetIndex, pixelsPerMetre, roadTris, segmentWidth, type XZ } from '../src/logic/network';
import { NetworkLayer } from '../src/scene/network';
import { DAY } from '../src/scene/theme';
import * as THREE from 'three';
import { Latest } from '../src/logic/latest';
import { normalizeFlow, normalizeNetwork, normalizeStreets, normalizeWorld } from '../src/data/normalize';
import type { World } from '../src/types';

const node = (id: string, x: number, z: number): NetNode => ({ id, x, z, kind: 'junction', cityId: 'c', refId: null });
const seg = (id: string, a: string, b: string, level: SegmentLevel = 'avenue'): Segment => ({ id, a, b, level, cityId: 'c', routes: 0, imports: 0, points: [] });

describe('segmentWidth', () => {
  it('starts at the base width, grows with the load and stops at the maximum', () => {
    for (const l of ['bridge', 'ferry', 'avenue', 'lane', 'drive'] as SegmentLevel[]) {
      expect(segmentWidth(l, 0)).toBeCloseTo(LEVEL_W[l][0]);
      expect(segmentWidth(l, 10)).toBeGreaterThan(segmentWidth(l, 1));
      expect(segmentWidth(l, 1e9)).toBeCloseTo(LEVEL_W[l][1]);
    }
    expect(segmentWidth('drive', 1e9)).toBeLessThan(segmentWidth('lane', 0));
  });
});

describe('roadTris joints', () => {
  const ns = [node('c', 0, 0), node('n', 0, -10), node('w', -10, 0), node('e', 10, 0)];
  const width = (s: Segment) => LEVEL_W[s.level][0];
  const ix = (segs: Segment[]) => new NetIndex({ nodes: ns, segments: segs });

  it('every segment is a ribbon along its points; nodes where two or more meet get a round joint', () => {
    const segs = [seg('cn', 'c', 'n', 'lane'), seg('cw', 'c', 'w'), seg('ce', 'c', 'e')];
    const one = roadTris([segs[2]], ix([segs[2]]), width);
    expect(one).toHaveLength(6);
    const all = roadTris(segs, ix(segs), width);
    // three ribbons (2 triangles each) and one joint disc at c
    expect(all.length).toBeGreaterThan(18);
    const disc = all.slice(18);
    for (const p of disc) expect(Math.hypot(p[0], p[1])).toBeLessThanOrEqual(LEVEL_W.avenue[0] / 2 + 1e-6);
  });

  it('a curved segment follows its polyline', () => {
    const curved: Segment = { ...seg('cw', 'c', 'w'), points: [[0, 0], [-5, -3], [-10, 0]] };
    const t = roadTris([curved], ix([curved]), width);
    expect(t).toHaveLength(12);
    expect(Math.min(...t.map((p) => p[1]))).toBeLessThan(-3);
  });

  it('grow widens the ribbon', () => {
    const s = [seg('ce', 'c', 'e')];
    const a = roadTris(s, ix(s), width), b = roadTris(s, ix(s), width, 0.5);
    const span = (t: XZ[]) => Math.max(...t.map((p) => p[1])) - Math.min(...t.map((p) => p[1]));
    expect(span(b) - span(a)).toBeCloseTo(1);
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
  it('draws lanes and their kerbs at every zoom, wider from far away', () => {
    const net = { nodes: [node('a', 0, 0), node('b', 20, 0)], segments: [seg('l', 'a', 'b', 'lane')] };
    const layer = new NetworkLayer({ network: net } as unknown as World, new NetIndex(net), DAY);
    const width = (name: string) => {
      const m = layer.group.getObjectByName(name) as THREE.Mesh, mat = m.material as THREE.Material;
      expect([m.visible, mat.opacity, mat.transparent]).toEqual([true, 1, false]);
      m.geometry.computeBoundingBox();
      const b = m.geometry.boundingBox!;
      return b.max.z - b.min.z;
    };
    layer.setDetail(pixelsPerMetre(900, 40));
    const near = width('roads-minor');
    expect(near).toBeCloseTo(LEVEL_W.lane[0]);
    expect(width('roads-minor-kerb')).toBeGreaterThan(near);
    layer.setDetail(pixelsPerMetre(900, 2000));
    expect(width('roads-minor')).toBeCloseTo(3 * near);
    expect(width('roads-minor-kerb')).toBeGreaterThan(3 * near);
    layer.dispose();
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
    // the area of a lane passes through; an older server's segment says nothing (undefined, not "outside every area")
    expect(n.segments[0].areaId).toBeUndefined();
    const of = (areaId: unknown) => normalizeNetwork({ nodes: [{ id: 'a', x: 0, z: 0 }, { id: 'b', x: 1, z: 0 }], segments: [{ id: 's', a: 'a', b: 'b', areaId }] }).segments[0].areaId;
    expect([of('a-1'), of(null)]).toEqual(['a-1', null]);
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

describe('a town with many roads', () => {
  it('draws the joints of thousands of lanes', () => {
    const n = 5000;
    const nodes = Array.from({ length: n + 1 }, (_, i) => node(`n${i}`, i * 4, (i % 2) * 4));
    const segments = Array.from({ length: n }, (_, i) => seg(`s${i}`, `n${i}`, `n${i + 1}`, 'lane'));
    const net = { nodes, segments };
    const layer = new NetworkLayer({ network: net } as unknown as World, new NetIndex(net), DAY);
    const g = (layer.group.getObjectByName('roads-minor') as THREE.Mesh).geometry;
    expect(g.getAttribute('position').count).toBeGreaterThan(125000);
  });
});
