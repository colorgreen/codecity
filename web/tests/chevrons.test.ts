import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { chevronDir, chevronRuns, chevrons, chevronShape, MIN_PITCH, signalled } from '../src/logic/chevrons';
import { laneBands, type BandNet } from '../src/logic/bands';
import { NetIndex, ROAD_SCALES } from '../src/logic/network';
import { dist, pointAtLength, polyLength, type XZ } from '../src/logic/polyline';
import { StreetLayer, streetBands, type StreetItem } from '../src/scene/streets';
import { FlowLayer } from '../src/scene/flows';
import { DAY } from '../src/scene/theme';
import type { Flow, Network, NetNode, Segment } from '../src/types';

/** Distance of a point from a polyline. */
const off = (q: XZ, line: XZ[]): number => Math.min(...line.slice(1).map((b, i) => {
  const a = line[i], dx = b[0] - a[0], dz = b[1] - a[1], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(q[0] - a[0] - dx * t, q[1] - a[1] - dz * t);
}));
const tipOf = (t: XZ[]): XZ => t[2];
const arc = (r: number, deg: number, n = 40): XZ[] => Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * deg * Math.PI / 180; return [r * Math.sin(a), r - r * Math.cos(a)]; });

describe('chevrons along a line', () => {
  it('point the way the line runs, and the other way for the line reversed', () => {
    const line: XZ[] = [[0, 0], [30, 0]];
    const there = chevrons(line, 1), back = chevrons([...line].reverse(), 1);
    expect(there.length).toBeGreaterThan(15);
    for (const t of there) { expect(chevronDir(t)[0]).toBeCloseTo(1); expect(chevronDir(t)[1]).toBeCloseTo(0); }
    for (const t of back) expect(chevronDir(t)[0]).toBeCloseTo(-1);
  });

  it('cover the whole length at an even pitch', () => {
    const shape = chevronShape(1);
    const tips = chevrons([[0, 0], [30, 0]], 1).map((t) => tipOf(t)[0]);
    const gaps = tips.slice(1).map((x, i) => x - tips[i]);
    for (const g of gaps) { expect(g).toBeCloseTo(gaps[0]); expect(Math.abs(g - shape.pitch)).toBeLessThan(shape.pitch * 0.1); }
    expect(tips[0]).toBeLessThan(shape.pitch * 1.5);
    expect(30 - tips[tips.length - 1]).toBeLessThan(shape.pitch);
  });

  it('grow with the band and keep a pitch the eye can take at every road scale', () => {
    expect(chevronShape(3).pitch).toBeGreaterThan(chevronShape(1.6).pitch);
    for (const s of ROAD_SCALES) for (const w of [0.3, 1, 3]) {
      const c = chevronShape(w * s, s);
      expect(c.pitch).toBeGreaterThanOrEqual(MIN_PITCH * s - 1e-9);
      expect(c.thick).toBeLessThan(c.pitch * 0.6);
    }
  });

  it('follow a curve without a gap and never leave the band', () => {
    const line = arc(8, 180), width = 2.4, shape = chevronShape(width);
    const list = chevrons(line, width);
    expect(list.length).toBeGreaterThanOrEqual(Math.floor(polyLength(line) / shape.pitch) - 1);
    for (const t of list) {
      for (const q of t) expect(off(q, line)).toBeLessThanOrEqual(width / 2 + 0.01);
      // the direction is the curve's own at the chevron
      const tip = tipOf(t), s = (Math.atan2(tip[0], 8 - tip[1])) * 8, at = pointAtLength(line, s - shape.arm / 2), d = chevronDir(t);
      expect(d[0] * at.dx + d[1] * at.dz).toBeGreaterThan(0.97);
    }
  });

  it('are left out only where they would fold over themselves', () => {
    const gentle: XZ[] = [[0, 0], [15, 0], [27, 9]], hairpin: XZ[] = [[0, 0], [15, 0], [0, 0.4]];
    const straight = chevrons([[0, 0], [30, 0]], 1).length;
    expect(chevrons(gentle, 1).length).toBe(straight);
    const h = chevrons(hairpin, 1);
    expect(h.length).toBeLessThan(straight);
    expect(h.length).toBeGreaterThan(straight - 4);
  });

  it('a short line gets one smaller chevron, a much shorter one none', () => {
    const one = chevrons([[0, 0], [0.7, 0]], 1);
    expect(one).toHaveLength(1);
    for (const [x, z] of one[0]) { expect(x).toBeGreaterThanOrEqual(-1e-9); expect(x).toBeLessThanOrEqual(0.7 + 1e-9); expect(Math.abs(z)).toBeLessThan(0.5); }
    expect(chevrons([[0, 0], [0.2, 0]], 1)).toEqual([]);
    expect(chevrons([[1, 1], [1, 1]], 1)).toEqual([]);
  });

  it('carry a signal on their share, at least on every third and always on the first', () => {
    const n = (share: number) => Array.from({ length: 30 }, (_, i) => signalled(i, share)).filter(Boolean).length;
    expect(n(0)).toBe(0);
    expect(n(0.01)).toBe(10);
    expect(n(0.5)).toBe(15);
    expect(n(1)).toBe(30);
    expect(signalled(0, 0.01)).toBe(true);
  });
});

// a - b - c in a row, with a side street from b to d
const node = (id: string, x: number, z: number): NetNode => ({ id, x, z, kind: 'junction', cityId: null, refId: null });
const [a, b, c, d] = [node('a', 0, 0), node('b', 20, 0), node('c', 40, 0), node('d', 20, 20)];
const seg = (id: string, p: NetNode, q: NetNode): Segment => ({ id, a: p.id, b: q.id, level: 'avenue', cityId: null, points: [[p.x, p.z], [q.x, q.z]], routes: 0, imports: 0 });
const NET: Network = { nodes: [a, b, c, d], segments: [seg('ab', a, b), seg('bc', b, c), seg('bd', b, d)] };
const net = new NetIndex(NET) as unknown as BandNet;
const ROAD = 3;
const item = (id: string, kind: StreetItem['kind'], segments: string[], points: XZ[], extra: Partial<StreetItem> = {}): StreetItem => ({ id, kind, segments, points, roadIds: [], count: 3, cargo: [], ...extra });
const meshes = (g: THREE.Object3D, color: number): THREE.Mesh[] => g.children.filter((o): o is THREE.Mesh => {
  const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial;
  return o.visible && m.color?.getHex() === color && m.opacity === 1;
});
const zs = (m: THREE.Mesh): number[] => { const p = m.geometry.getAttribute('position'); return Array.from({ length: p.count }, (_, i) => p.getZ(i)); };

describe('the roads of a selection', () => {
  it('one direction takes the middle of the road, two directions a half each, never more than the road', () => {
    const out = item('o', 'out', ['ab', 'bc'], [[0, 0], [20, 0], [40, 0]]), back = item('i', 'in', ['bc', 'ab'], [[40, 0], [20, 0], [0, 0]]);
    const alone = streetBands([out], net, () => ROAD, 1, null);
    for (const x of alone) { expect(x.offset).toBeCloseTo(0); expect(x.width).toBeGreaterThan(ROAD / 2); expect(x.width).toBeLessThanOrEqual(ROAD); }
    const both = streetBands([out, back], net, () => ROAD, 1, null);
    for (const x of both) { expect(x.offset - x.width / 2).toBeGreaterThanOrEqual(0); expect(x.offset + x.width / 2).toBeLessThanOrEqual(ROAD / 2 + 1e-9); }
  });

  it('runs on through a node as long as the band stays the same', () => {
    const bands = laneBands([{ id: 'o', kind: 'out', weight: 1, segments: ['ab', 'bc'], points: [[0, 0], [20, 0], [40, 0]] }], net, { order: ['out'], roadWidth: () => ROAD, want: () => 1 });
    expect(chevronRuns(bands, net, () => '')).toHaveLength(1);
    expect(chevronRuns(bands, net, (x) => x.seg)).toHaveLength(2);
  });

  it('draws a mutual pair in the signal colour, each direction on its own half; one-way roads keep theirs', () => {
    const layer = new StreetLayer(DAY, net, () => ROAD);
    layer.set([
      item('o', 'out', ['bc'], [[20, 0], [40, 0]], { mutual: true }), item('i', 'in', ['bc'], [[40, 0], [20, 0]], { mutual: true }),
      item('o2', 'out', ['bd'], [[20, 0], [20, 20]]),
    ]);
    const signal = meshes(layer.group, DAY.mutual), calm = meshes(layer.group, DAY.street[0]);
    expect(signal).toHaveLength(1);
    expect(calm).toHaveLength(1);
    expect(meshes(layer.group, DAY.street[1])).toHaveLength(0);
    // both halves of the road, inside it
    expect(Math.min(...zs(signal[0]))).toBeLessThan(-0.5);
    expect(Math.max(...zs(signal[0]))).toBeGreaterThan(0.5);
    for (const z of zs(signal[0])) expect(Math.abs(z)).toBeLessThanOrEqual(ROAD / 2);
    expect(Math.max(...zs(calm[0]))).toBeGreaterThan(18);
    layer.dispose();
  });

  it('mixes the signal into a road shared with one-way dependencies', () => {
    const layer = new StreetLayer(DAY, net, () => ROAD);
    layer.set([item('o', 'out', ['ab'], [[0, 0], [20, 0]], { mutual: true, count: 1 }), item('o2', 'out', ['ab'], [[0, 0], [20, 0]], { count: 9 })]);
    const n = (color: number) => meshes(layer.group, color)[0].geometry.getAttribute('position').count;
    expect(n(DAY.mutual)).toBeGreaterThan(0);
    expect(n(DAY.street[0])).toBeGreaterThan(n(DAY.mutual));
    layer.dispose();
  });
});

describe('the flows of the layer "Zależności"', () => {
  const flow = (id: string, from: string, to: string, points: XZ[], over: Partial<Flow> = {}): Flow => ({
    id, fromAreaId: from, toAreaId: to, fromCityId: 'c', toCityId: 'c', imports: 4, calls: 0, cargo: [], points, segments: ['ab'], flags: [], wiring: 0, ...over });
  const there: XZ[] = [[0, 0], [20, 0]], back: XZ[] = [[20, 0], [0, 0]];
  const colours = (l: FlowLayer) => {
    const m = l.group.children.find((o) => o.name === 'flow-chevrons') as THREE.Mesh, at = m.geometry.getAttribute('color'), out = new Set<number>();
    for (let i = 0; i < (at?.count ?? 0); i++) out.add(new THREE.Color(at.getX(i), at.getY(i), at.getZ(i)).getHex());
    return out;
  };
  const pair = [flow('f1', 'A', 'B', there, { reverse: { flowId: 'f2', imports: 4 } }), flow('f2', 'B', 'A', back, { reverse: { flowId: 'f1', imports: 4 }, flags: ['mutual'] })];

  it('signals both directions of a mutual pair, unless the owner allowed it', () => {
    const l = new FlowLayer(pair, DAY, net, () => ROAD);
    l.style(true, () => 'normal', null);
    expect([...colours(l)]).toEqual([DAY.mutual]);
    l.style(true, () => 'normal', null, (f) => (f.id === 'f2' ? 'allowed' : 'none'));
    expect(colours(l).has(DAY.mutual)).toBe(false);
    l.dispose();
  });

  it('draws nothing under the selection\'s own roads', () => {
    const l = new FlowLayer(pair, DAY, net, () => ROAD);
    l.style(true, () => 'normal', null, () => 'none', [], null, { covered: () => new Set(['ab']), uses: () => new Map() });
    expect(colours(l).size).toBe(0);
    expect(l.count).toBe(2);
    l.dispose();
  });
});

it('keeps the tips of a run apart by the pitch across a bend', () => {
  const list = chevrons([[0, 0], [15, 0], [27, 9]], 1), shape = chevronShape(1);
  for (let i = 1; i < list.length; i++) expect(dist(tipOf(list[i]), tipOf(list[i - 1]))).toBeLessThan(shape.pitch * 1.2);
});
