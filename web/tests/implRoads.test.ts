import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AbsIndex, implLinks, implPaths, implSelection, trimEnd, type ImplLink } from '../src/logic/abstractions';
import { doorNodes, netPath, netPathsFrom } from '../src/logic/netPath';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { AbstractionLayer } from '../src/scene/abstractions';
import { sealedWalls } from '../src/scene/walls';
import { DAY } from '../src/scene/theme';
import type { Network, NetNode, Segment } from '../src/types';

const node = (id: string, x: number, z: number, kind: NetNode['kind'] = 'junction', refId: string | null = null): NetNode => ({ id, x, z, kind, cityId: null, refId });
const seg = (id: string, a: NetNode, b: NetNode, level: Segment['level'] = 'lane', via: [number, number][] = []): Segment =>
  ({ id, a: a.id, b: b.id, level, cityId: null, points: [[a.x, a.z], ...via, [b.x, b.z]], routes: 0, imports: 0 });

// B's door and C1's door hang on a lane that bends north through j1; a "drive" straight from jB to jC1 is shorter but
// no road (a path never cuts through a lot); C2's door stands alone (no road reaches it)
const dB = node('dB', 0, -2, 'door', 'bB'), jB = node('jB', 0, 0), j1 = node('j1', 10, 10), jC = node('jC', 20, 0), dC1 = node('dC1', 20, -2, 'door', 'bC1');
const dC2 = node('dC2', 100, 100, 'door', 'bC2'), jX = node('jX', 100, 102);
const NET: Network = {
  nodes: [dB, jB, j1, jC, dC1, dC2, jX],
  segments: [seg('s1', dB, jB, 'drive'), seg('s2', jB, j1), seg('s3', j1, jC), seg('s4', jC, dC1, 'drive'), seg('cut', jB, jC, 'drive'), seg('s5', dC2, jX, 'drive')],
};
const link = (from: string, to: string): ImplLink => ({ from, to, abstractionId: 'ab', style: 'szkic', structural: false });

describe('implementation links along the roads', () => {
  it('shows the links of a single selected building only, with the group on', () => {
    expect(implSelection({ t: 'b', id: 'bB' }, true)).toBe('bB');
    expect(implSelection({ t: 'b', id: 'bB' }, false)).toBeNull();
    expect(implSelection({ t: 'a', id: 'area-1' }, true)).toBeNull();
    expect(implSelection({ t: 'st', id: 'r1' }, true)).toBeNull();
    expect(implSelection(null, true)).toBeNull();
  });

  it('finds the door nodes and routes door to door, using drives only at the ends', () => {
    expect([...doorNodes(NET)]).toEqual([['bB', 'dB'], ['bC1', 'dC1'], ['bC2', 'dC2']]);
    const p = netPathsFrom(NET, 'dB', ['dC1', 'dC2']);
    expect(p.get('dC1')).toEqual([[0, -2], [0, 0], [10, 10], [20, 0], [20, -2]]);
    expect(p.has('dC2')).toBe(false);
    expect(netPathsFrom(NET, 'dB', ['dB']).size).toBe(0);
  });

  it('runs each path from the implementation to the abstraction, null where no road connects them', () => {
    // B is selected: C1 -> B comes reversed from the one search out of B's door
    const ofB = implPaths(NET, [link('bC1', 'bB'), link('bC2', 'bB')], 'bB');
    expect(ofB[0]).toEqual([[20, -2], [20, 0], [10, 10], [0, 0], [0, -2]]);
    expect(ofB[1]).toBeNull();
    // C1 is selected: its link to B as found
    expect(implPaths(NET, [link('bC1', 'bB')], 'bC1')[0]![0]).toEqual([20, -2]);
    // no network, or no door of the selection: the arcs
    expect(implPaths(null, [link('bC1', 'bB')], 'bB')).toEqual([null]);
    expect(implPaths(NET, [link('bQ', 'bB')], 'bQ')).toEqual([null]);
  });

  it('cuts a line short of its end for the arrowhead', () => {
    expect(trimEnd([[0, 0], [10, 0], [10, 10]], 4)).toEqual([[0, 0], [10, 0], [10, 6]]);
    expect(trimEnd([[0, 0], [10, 0], [10, 2]], 5)).toEqual([[0, 0], [7, 0]]);
    // never more than `max` of the line
    expect(trimEnd([[0, 0], [2, 0]], 5)).toEqual([[0, 0], [0.8, 0]]);
    expect(trimEnd([[1, 1], [1, 1]], 1)).toEqual([]);
  });

  it('agrees with netPath on the fixture network and reaches every implementation door to door', () => {
    const w = buildFixtureWorld(), net = w.network, doors = doorNodes(net);
    const ix = new AbsIndex(w.abstractions);
    let routed = 0;
    for (const a of w.abstractions) {
      if (!a.buildingId) continue;
      const links = implLinks(ix, { t: 'b', id: a.buildingId }, 'auto');
      const paths = implPaths(net, links, a.buildingId);
      links.forEach((l, k) => {
        const p = paths[k];
        if (!p) return;
        routed++;
        const f = net.nodes.find((n) => n.id === doors.get(l.from))!, t = net.nodes.find((n) => n.id === doors.get(l.to))!;
        expect(p[0]).toEqual([f.x, f.z]);
        expect(p[p.length - 1]).toEqual([t.x, t.z]);
      });
    }
    expect(routed).toBeGreaterThan(0);
    // between two junctions (no drives involved) the one-to-many search finds the same length as netPath
    const js = net.nodes.filter((n) => n.kind === 'junction');
    const len = (pts: [number, number][]) => pts.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]), 0);
    for (const b of [js[3], js[js.length - 1]]) {
      const one = netPath(net, js[0].id, b.id), many = netPathsFrom(net, js[0].id, [b.id]).get(b.id);
      expect(!!one).toBe(!!many);
      if (one && many) expect(len(many)).toBeCloseTo(len(one.points), 6);
    }
  });

  it('builds the links once per selection, not per call', () => {
    const w = buildFixtureWorld(), ix = new AbsIndex(w.abstractions), bIndex = new Map(w.buildings.map((b, i) => [b.id, i]));
    const l = new AbstractionLayer(w.buildings, w.areas, sealedWalls(w.areas, w.network), ix, 'auto', DAY);
    const a = w.abstractions.find((x) => x.buildingId && x.implementations.some((i) => i.buildingId && i.buildingId !== x.buildingId))!;
    const links = implLinks(ix, { t: 'b', id: a.buildingId! }, 'auto');
    const mesh = () => l.group.children.find((o) => o.name === 'abstraction-links') as THREE.Mesh | undefined;
    l.setLinks(links, bIndex, w.network, a.buildingId);
    const first = mesh();
    expect(first).toBeDefined();
    l.setLinks(links, bIndex, w.network, a.buildingId);
    expect(mesh()).toBe(first);
    l.setLinks([], bIndex, w.network, null);
    expect(mesh()).toBeUndefined();
    l.dispose();
  });
});
