import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { netPathsFrom, netRoutesFrom } from '../src/logic/netPath';
import { withTails, type TailItem } from '../src/logic/streetTails';
import { NetIndex } from '../src/logic/network';
import { StreetLayer, XRAY_OPACITY, type StreetItem } from '../src/scene/streets';
import { DAY } from '../src/scene/theme';
import type { Network, NetNode, Road, Segment } from '../src/types';

const node = (id: string, x: number, z: number, kind: NetNode['kind'] = 'junction', refId: string | null = null): NetNode => ({ id, x, z, kind, cityId: null, refId });
const seg = (id: string, a: NetNode, b: NetNode, level: Segment['level'] = 'lane'): Segment =>
  ({ id, a: a.id, b: b.id, level, cityId: null, points: [[a.x, a.z], [b.x, b.z]], routes: 0, imports: 0 });

// The selected building S stands at the west; its bundle of imports to the estate E (two files, T1 and T2, and T3
// with no road to its door) runs on the avenue to E's entrance and stops there. Inside E a lane runs east from the
// entrance with T1's and T2's drives off it; U's drive hangs on the avenue (a path never rides it through).
const dS = node('dS', 0, -2, 'door', 'S'), jS = node('jS', 0, 0), eE = node('eE', 20, 0, 'entrance', 'E');
const j1 = node('j1', 30, 0), j2 = node('j2', 40, 0), d1 = node('d1', 30, 2, 'door', 'T1'), d2 = node('d2', 40, 2, 'door', 'T2');
const d3 = node('d3', 90, 90, 'door', 'T3'), dU = node('dU', 10, -2, 'door', 'U'), jU = node('jU', 10, 0);
const NET: Network = {
  nodes: [dS, jS, eE, j1, j2, d1, d2, d3, dU, jU],
  segments: [seg('sS', dS, jS, 'drive'), seg('av1', jS, jU, 'avenue'), seg('av2', jU, eE, 'avenue'), seg('l1', eE, j1), seg('l2', j1, j2),
    seg('dr1', j1, d1, 'drive'), seg('dr2', j2, d2, 'drive'), seg('sU', jU, dU, 'drive')],
};
const ROADS = new Map<string, Pick<Road, 'from' | 'to'>>([
  ['r1', { from: 'S', to: 'T1' }], ['r2', { from: 'S', to: 'T2' }], ['r2b', { from: 'S', to: 'T2' }], ['r3', { from: 'S', to: 'T3' }],
  ['q1', { from: 'T1', to: 'S' }], ['q2', { from: 'T2', to: 'S' }], ['u', { from: 'S', to: 'U' }],
]);
const road = (id: string) => ROADS.get(id);
const item = (id: string, kind: string, points: [number, number][], segments: string[], roadIds: string[]): TailItem =>
  ({ id, kind, points, segments, roadIds, count: roadIds.length });
const OUT = item('st-out', 'out', [[0, -2], [0, 0], [10, 0], [20, 0]], ['sS', 'av1', 'av2'], ['r1', 'r2', 'r2b', 'r3']);
const IN = item('st-in', 'in', [[20, 0], [10, 0], [0, 0], [0, -2]], ['av2', 'av1', 'sS'], ['q1', 'q2']);

describe('routes over the network with their segments', () => {
  it('lists the segments of each path in travel order, drives only at the ends', () => {
    const r = netRoutesFrom(NET, 'eE', ['d1', 'd2', 'd3']);
    expect(r.get('d1')).toEqual({ points: [[20, 0], [30, 0], [30, 2]], segments: ['l1', 'dr1'] });
    expect(r.get('d2')!.segments).toEqual(['l1', 'l2', 'dr2']);
    expect(r.has('d3')).toBe(false);
    // the points-only form is the same search
    expect(netPathsFrom(NET, 'eE', ['d1']).get('d1')).toEqual(r.get('d1')!.points);
  });
});

// An estate E with a west and an east entrance and a lane between them; roads lead from both out to X and Y, and a longer
// way goes round it. D's door is inside.
describe('no through traffic', () => {
  const X = node('x', -10, 0), Y = node('y', 50, 0), w = node('w', 0, 0, 'entrance', 'E'), e = node('e', 40, 0, 'entrance', 'E');
  const m = node('m', 20, 0), d = node('d', 20, 3, 'door', 'D'), n1 = node('n1', -10, -30), n2 = node('n2', 50, -30);
  const at = (s: Segment, areaId: string | null): Segment => ({ ...s, areaId });
  const net = (known: boolean): Network => ({
    nodes: [X, Y, w, e, m, d, n1, n2],
    segments: [at(seg('xw', X, w, 'avenue'), null), at(seg('ey', e, Y, 'avenue'), null), at(seg('wm', w, m), 'E'), at(seg('me', m, e), 'E'), at(seg('dr', m, d, 'drive'), 'E'),
      at(seg('r1', X, n1, 'avenue'), null), at(seg('r2', n1, n2, 'avenue'), null), at(seg('r3', n2, Y, 'avenue'), null)].map((s) => (known ? s : { ...s, areaId: undefined })),
  });
  const ids = (n: Network, a: string, b: string, inside = false) => netRoutesFrom(n, a, [b], inside).get(b)?.segments;

  it('goes round an estate that holds neither end, and into or out of one that holds an end by the nearer entrance', () => {
    expect(ids(net(true), 'x', 'y')).toEqual(['r1', 'r2', 'r3']);
    expect(ids(net(true), 'x', 'd')).toEqual(['xw', 'wm', 'dr']);
    expect(ids(net(true), 'd', 'y')).toEqual(['dr', 'me', 'ey']);
    // seen from outside, the two entrances are joined round the estate; a path that starts inside goes straight
    expect(ids(net(true), 'w', 'y')).toEqual(['xw', 'r1', 'r2', 'r3']);
    expect(ids(net(true), 'w', 'd', true)).toEqual(['wm', 'dr']);
    expect(ids(net(true), 'w', 'y', true)).toBeUndefined();
  });

  it('knows no limit when the server does not say whose lanes they are', () => {
    expect(ids(net(false), 'x', 'y')).toEqual(['xw', 'wm', 'me', 'ey']);
  });

  it('continues a bundle from the entrance it ends at', () => {
    const out = withTails([item('st', 'out', [[50, 0], [40, 0]], ['ey'], ['z'])], net(true), () => ({ from: 'S', to: 'D' }), 'S');
    expect(out[1].segments).toEqual(['me', 'dr']);
    expect(out[1].points[0]).toEqual([40, 0]);
  });
});

describe('tails of a building\'s bundles inside the far estate', () => {
  it('goes on from the entrance to each file\'s door; the arrowheads move to the doors', () => {
    const out = withTails([OUT], NET, road, 'S');
    expect(out.map((i) => [i.id, i.tail ?? false, i.head ?? true, i.count])).toEqual([
      ['st-out', false, false, 4], ['st-out', true, true, 1], ['st-out', true, true, 2],
    ]);
    expect(out[1].points).toEqual([[20, 0], [30, 0], [30, 2]]);
    expect(out[1].segments).toEqual(['l1', 'dr1']);
    expect(out[1].roadIds).toEqual(['r1']);
    expect(out[2].roadIds).toEqual(['r2', 'r2b']);
    expect(out[2].points[out[2].points.length - 1]).toEqual([40, 2]);
  });

  it('starts a "Używają go" bundle at each file\'s door; the head stays at the selection', () => {
    const out = withTails([IN], NET, road, 'S');
    expect(out.map((i) => [i.tail ?? false, i.head ?? true])).toEqual([[false, true], [true, false], [true, false]]);
    // a tail runs from the door to the entrance, where the bundle goes on
    expect(out[1].points).toEqual([[30, 2], [30, 0], [20, 0]]);
    expect(out[1].segments).toEqual(['dr1', 'l1']);
    expect(out[1].points[out[1].points.length - 1]).toEqual(out[0].points[0]);
  });

  it('gives every bundle its tails when bundles of both directions share the far entrance', () => {
    // the "Używają go" bundle from E comes first and stands only for T1; the "Zależy od" bundle into E goes on to T2
    // (a search shared per entrance must not keep only the first bundle's doors)
    const inT1 = { ...IN, roadIds: ['q1'], count: 1 };
    const outT2 = { ...OUT, roadIds: ['r2'], count: 1 };
    const out = withTails([inT1, outT2], NET, road, 'S');
    const tailOf = (kind: string) => out.filter((i) => i.kind === kind && i.tail);
    expect(tailOf('in').map((i) => i.points[0])).toEqual([[30, 2]]);
    expect(tailOf('out').map((i) => i.points[i.points.length - 1])).toEqual([[40, 2]]);
    expect(tailOf('out')[0].segments).toEqual(['l1', 'l2', 'dr2']);
    // the "Zależy od" bundle hands its arrowhead to its tail at T2's door
    expect(out.find((i) => i.kind === 'out' && !i.tail)!.head).toBe(false);
    // the same in the other order, and with two bundles of one direction ending at the same entrance
    expect(withTails([outT2, inT1], NET, road, 'S').filter((i) => i.tail).length).toBe(2);
    const outT1 = { ...OUT, id: 'st-out1', roadIds: ['r1'], count: 1 };
    expect(withTails([outT1, outT2], NET, road, 'S').filter((i) => i.tail).map((i) => i.roadIds)).toEqual([['r1'], ['r2']]);
  });

  it('leaves bundles that end at a door, other kinds, and maps without a network as they are', () => {
    const toDoor = item('st-u', 'out', [[0, -2], [0, 0], [10, 0], [10, -2]], ['sS', 'av1', 'sU'], ['u']);
    expect(withTails([toDoor], NET, road, 'S')).toEqual([toDoor]);
    const cargo = { ...OUT, kind: 'cargo' };
    expect(withTails([cargo], NET, road, 'S')).toEqual([cargo]);
    expect(withTails([OUT], null, road, 'S')).toEqual([OUT]);
    // no door reachable: the bundle keeps its own head
    const lost = { ...OUT, roadIds: ['r3'] };
    expect(withTails([lost], NET, road, 'S')).toEqual([lost]);
  });
});

describe('the street layer', () => {
  it('draws a selection\'s arrows once more without the depth test, so a house in front never hides them', () => {
    const idx = new NetIndex(NET);
    const layer = new StreetLayer(DAY, idx, () => 1.2);
    const items: StreetItem[] = withTails([OUT, IN], NET, road, 'S').map((i) => ({ ...i, kind: i.kind as StreetItem['kind'], cargo: [] }));
    layer.set(items);
    const meshes = layer.group.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh && o.visible);
    const xray = meshes.filter((m) => (m.material as THREE.Material).depthTest === false);
    expect(xray.length).toBe(2);
    for (const m of xray) expect((m.material as THREE.Material).opacity).toBe(XRAY_OPACITY);
    // every band of the tails is drawn (the lanes and drives inside the far estate)
    expect(new Set(layer.drawn.map((b) => b.seg))).toEqual(new Set(['sS', 'av1', 'av2', 'l1', 'l2', 'dr1', 'dr2']));
    expect(layer.drawn.some((b) => b.seg === 'dr1' && b.kind === 'out')).toBe(true);
    expect(layer.drawn.some((b) => b.seg === 'dr1' && b.kind === 'in')).toBe(true);
    // a picked tail is its bundle
    expect(layer.items.filter((i) => i.id === 'st-out').length).toBe(3);
    layer.dispose();
  });
});
