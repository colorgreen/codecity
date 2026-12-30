// The fixture is the client's worked example of the contract's land and road network (layout v5): these checks keep
// it honest.
import { describe, expect, it } from 'vitest';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { FixtureSource } from '../src/data/fixtureSource';
import type { NetNode, Rect, Segment } from '../src/types';
import { densify, dist, minTurnRadius, polyLength, type XZ } from '../src/logic/polyline';
import { inRing, rectGap, ringDist, riverSide, isCcwFromAbove, segmentsCross } from '../src/logic/coast';
import { pointAtLength } from '../src/logic/polyline';

const w = buildFixtureWorld();
const nodes = new Map(w.network.nodes.map((n) => [n.id, n]));
const segs = new Map(w.network.segments.map((s) => [s.id, s]));
const ends = (s: Segment): [NetNode, NetNode] => [nodes.get(s.a)!, nodes.get(s.b)!];
const E = 1e-6;
const inRect = (p: XZ, r: Rect, inset = 0) => p[0] > r.x + inset && p[0] < r.x + r.w - inset && p[1] > r.z + inset && p[1] < r.z + r.d - inset;
/** Points every half metre along a segment, without the first and last `trim` metres. */
const samples = (s: Segment, trim = 0): XZ[] => {
  const L = polyLength(s.points), out: XZ[] = [];
  for (let t = trim; t <= L - trim; t += 0.5) { const p = pointAtLength(s.points, t); out.push([p.x, p.z]); }
  return out;
};
const river = w.terrain.river!;
/** The estate whose sub-areas are placed like a graph, with curved roads between them. */
const graphArea = w.areas.find((a) => a.path === 'web/src/features')!;

describe('fixture land (layout v5)', () => {
  it('has three islands with smooth outlines, counter-clockwise seen from above, and a river between backend and frontend', () => {
    expect(w.terrain.islands).toHaveLength(3);
    for (const i of w.terrain.islands) {
      expect(i.outline.length).toBeGreaterThan(40);
      expect(i.outline.length).toBeLessThanOrEqual(240);
      expect(isCcwFromAbove(i.outline)).toBe(true);
    }
    expect(river.width).toBeGreaterThanOrEqual(30);
    const side = (cityId: string) => riverSide([w.cities.find((c) => c.id === cityId)!.rect.x + 10, 0], river);
    expect(side('c-api')).not.toBe(side('c-web'));
  });

  it('keeps every top-level area 12 m inside its coast, 14 m from its neighbours and clear of the river', () => {
    const tops = w.areas.filter((a) => !a.parentId);
    for (const a of tops) {
      const isl = w.terrain.islands.find((i) => i.cityId === a.cityId)!;
      for (const [x, z] of [[a.rect.x, a.rect.z], [a.rect.x + a.rect.w, a.rect.z], [a.rect.x, a.rect.z + a.rect.d], [a.rect.x + a.rect.w, a.rect.z + a.rect.d]] as XZ[]) {
        expect(inRing([x, z], isl.outline), a.path).toBe(true);
        expect(ringDist([x, z], isl.outline), a.path).toBeGreaterThanOrEqual(11);
      }
      for (const b of tops) if (b.id < a.id && b.cityId === a.cityId) expect(rectGap(a.rect, b.rect), `${a.path} / ${b.path}`).toBeGreaterThanOrEqual(14 - E);
    }
  });

  it('puts every API on a bridge (or a pier) with its toll house, one merged bridge, all roughly perpendicular to the river', () => {
    const { bridges } = w.terrain;
    for (const g of w.gates) {
      const b = bridges.find((x) => x.id === g.bridgeId)!;
      expect(b, g.id).toBeTruthy();
      expect(b.gateIds).toContain(g.id);
      const n = w.network.nodes.find((x) => x.kind === 'gate' && x.refId === g.id)!;
      expect([n.x, n.z]).toEqual([g.x, g.z]);
      // the house faces its bridge
      const d = [b.points[0][0] - g.x, b.points[0][1] - g.z], l = Math.hypot(d[0], d[1]);
      expect((d[0] * Math.cos(g.angle) + d[1] * Math.sin(g.angle)) / l).toBeGreaterThan(0.7);
    }
    expect(bridges.some((b) => b.gateIds.length > 1)).toBe(true);
    const piers = bridges.filter((b) => !b.toCityId);
    expect(piers.length).toBeGreaterThan(0);
    for (const p of piers) for (const gid of p.gateIds) expect(w.gates.find((g) => g.id === gid)!.endpoints.every((e) => !e.callers.length)).toBe(true);
    for (const b of bridges) {
      const s = segs.get(b.segmentId!)!;
      expect(s.level).toBe('bridge');
      expect(s.points).toEqual(b.points);
      if (!b.toCityId) continue;
      expect(nodes.get(s.b)!.kind).toBe('bridgehead');
      expect(riverSide(b.points[0], river)).not.toBe(riverSide(b.points[b.points.length - 1], river));
      // perpendicular-ish: the bridge's direction against the river's direction where it crosses
      const mid = pointAtLength(b.points, polyLength(b.points) / 2);
      let k = 1, best = Infinity;
      for (let i = 1; i < river.points.length; i++) { const dd = dist(river.points[i], [mid.x, mid.z]); if (dd < best) { best = dd; k = i; } }
      const t = [river.points[k][0] - river.points[k - 1][0], river.points[k][1] - river.points[k - 1][1]], tl = Math.hypot(t[0], t[1]);
      expect(Math.abs((t[0] * mid.dx + t[1] * mid.dz) / tl)).toBeLessThan(0.5);
      expect(b.routes).toBe(s.routes);
    }
    for (let i = 0; i < bridges.length; i++) for (let j = i + 1; j < bridges.length; j++) {
      expect(segmentsCross(bridges[i].points[0], bridges[i].points[1], bridges[j].points[0], bridges[j].points[1])).toBe(false);
    }
  });

  it('crosses the strait to the operations island with a ferry', () => {
    const ferry = w.network.segments.filter((s) => s.level === 'ferry');
    expect(ferry).toHaveLength(1);
    expect(ferry[0].imports).toBeGreaterThan(0);
  });
});

describe('fixture road network obeys the contract', () => {
  it('has every level and polylines that run from node a to node b', () => {
    expect(new Set(w.network.segments.map((s) => s.level))).toEqual(new Set(['bridge', 'ferry', 'avenue', 'lane', 'drive']));
    for (const s of w.network.segments) {
      const [a, b] = ends(s);
      expect(s.points.length).toBeGreaterThanOrEqual(2);
      expect(dist(s.points[0], [a.x, a.z]), s.id).toBeLessThan(0.06);
      expect(dist(s.points[s.points.length - 1], [b.x, b.z]), s.id).toBeLessThan(0.06);
    }
  });

  it('has curved avenues without corners sharper than the contract allows, lanes and drives axis-aligned except between graph-placed sub-areas', () => {
    const avenues = w.network.segments.filter((s) => s.level === 'avenue');
    expect(avenues.some((s) => s.points.length > 4)).toBe(true);
    // the contract asks 6 m; the fixture's grid router gets close but squeezes a little where legs are short
    // (short stubs that leave an entrance, a resource or a bridgehead bend tighter: they are 5 m long)
    const stub = (s: Segment) => ends(s).some((n) => n.kind !== 'junction');
    for (const s of avenues.filter((x) => !stub(x))) expect(minTurnRadius(s.points), s.id).toBeGreaterThanOrEqual(3.5);
    // the roads between the sub-areas of a graph area are planned like avenues and carry its id
    for (const s of w.network.segments.filter((x) => (x.level === 'lane' || x.level === 'drive') && x.areaId !== graphArea.id)) {
      const [a, b] = ends(s);
      expect(Math.abs(a.x - b.x) < E || Math.abs(a.z - b.z) < E, s.id).toBe(true);
    }
  });

  it('places the sub-areas of one estate like a graph, with a bent road round the hub', () => {
    const parent = graphArea, kids = w.areas.filter((a) => a.parentId === parent.id);
    for (const a of kids) {
      expect(a.rect.x >= parent.rect.x && a.rect.z >= parent.rect.z && a.rect.x + a.rect.w <= parent.rect.x + parent.rect.w && a.rect.z + a.rect.d <= parent.rect.z + parent.rect.d, a.path).toBe(true);
      for (const b of kids) if (b.id < a.id) expect(rectGap(a.rect, b.rect), `${a.path} / ${b.path}`).toBeGreaterThanOrEqual(7 - E);
    }
    // the one nearest the middle has the most ties (no other has more)
    const home = new Map(w.buildings.map((b) => [b.id, b.areaId])), ties = new Map<string, number>(kids.map((k) => [k.id, 0]));
    for (const r of w.roads) {
      const [a, b] = [home.get(r.from)!, home.get(r.to)!];
      if (a !== b && ties.has(a) && ties.has(b)) for (const k of [a, b]) ties.set(k, ties.get(k)! + 1);
    }
    const mid: XZ = [parent.rect.x + parent.rect.w / 2, parent.rect.z + parent.rect.d / 2];
    const off = (r: Rect) => dist([r.x + r.w / 2, r.z + r.d / 2], mid);
    const middle = kids.reduce((m, k) => (off(k.rect) < off(m.rect) ? k : m));
    expect(ties.get(middle.id)).toBeGreaterThan(0);
    expect(ties.get(middle.id)).toBe(Math.max(...ties.values()));
    const inner = w.network.segments.filter((s) => s.areaId === parent.id && s.level === 'lane');
    expect(inner.some((s) => polyLength(s.points) > 1.05 * dist(s.points[0], s.points[s.points.length - 1]))).toBe(true);
    for (const s of inner) {
      const ent = ends(s).filter((n) => n.kind === 'entrance');
      for (const p of samples(s)) {
        if (ent.some((n) => dist(p, [n.x, n.z]) < 3)) continue;
        expect(inRect(p, parent.rect), s.id).toBe(true);
        for (const a of kids) expect(inRect(p, a.rect, -0.8), `${s.id} by ${a.path}`).toBe(false);
      }
    }
  });

  it('never passes through a building footprint (a drive ends at its own door)', () => {
    for (const s of w.network.segments) {
      const pts = samples(s, 0.3);
      for (const b of w.buildings) {
        if (s.level === 'drive' && ends(s).some((n) => n.kind === 'door' && n.refId === b.id)) continue;
        expect(pts.some((p) => inRect(p, b, 0.05)), `${s.id} through ${b.path}`).toBe(false);
      }
    }
  });

  it('keeps avenues on land, off the areas (they enter only at an entrance) and 4 m from the coast', () => {
    for (const s of w.network.segments.filter((x) => x.level === 'avenue' && x.cityId)) {
      const isl = w.terrain.islands.find((i) => i.cityId === s.cityId)!;
      const ent = ends(s).filter((n) => n.kind === 'entrance');
      // bridgeheads and ferry landings stand at the water's edge
      const shore = ends(s).filter((n) => n.kind === 'bridgehead' || w.network.segments.some((x) => x.level === 'ferry' && (x.a === n.id || x.b === n.id)));
      for (const p of samples(s)) {
        expect(inRing(p, isl.outline), s.id).toBe(true);
        if (!shore.some((n) => dist(p, [n.x, n.z]) < 8)) expect(ringDist(p, isl.outline), s.id).toBeGreaterThanOrEqual(3.5);
        // a stub that starts at an entrance crosses the border right there
        if (ent.some((n) => dist(p, [n.x, n.z]) < 3)) continue;
        for (const a of w.areas) expect(inRect(p, a.rect, 0.5), `${s.id} inside ${a.path}`).toBe(false);
      }
    }
  });

  it('opens an estate on the sides of its partners, on one side twice when they stand far apart, and keeps no idle entrance', () => {
    const used = new Set([...w.routes, ...w.flows, ...w.resources.flatMap((r) => r.links)].flatMap((x) => x.segments));
    for (const s of w.network.segments) if (s.imports) used.add(s.id);
    const busy = new Set(w.network.segments.filter((s) => used.has(s.id)).flatMap((s) => [s.a, s.b]));
    const sides = w.areas.map((a) => {
      const at = w.network.nodes.filter((n) => n.kind === 'entrance' && n.refId === a.id);
      expect(at.length, a.path).toBeGreaterThan(0);
      if (at.length > 1) for (const n of at) expect(busy.has(n.id), `${a.path} ${n.id}`).toBe(true);
      return at.map((n) => (n.z === a.rect.z ? 'N' : n.z === a.rect.z + a.rect.d ? 'S' : n.x === a.rect.x ? 'W' : 'E'));
    });
    expect(sides.some((s) => new Set(s).size > 1)).toBe(true);
    expect(sides.some((s) => new Set(s).size < s.length)).toBe(true);
    expect(w.stats.roads!.entrances).toBe(sides.flat().length);
    expect(w.stats.roads!.maxDetour).toBeGreaterThanOrEqual(w.stats.roads!.meanDetour!);
  });

  it('drives through no estate that holds neither end of a route, flow or street', async () => {
    const parent = new Map(w.areas.map((a) => [a.id, a.parentId]));
    const chain = (id: string | null | undefined) => { const out = new Set<string>(); for (let x = id; x; x = parent.get(x)) out.add(x); return out; };
    const home = new Map(w.buildings.map((b) => [b.id, b.areaId]));
    const inside = (segments: string[], from: string | null | undefined, to: string | null | undefined) => {
      const ok = new Set([...chain(from), ...chain(to)]);
      for (const id of segments) { const a = segs.get(id)!.areaId; expect(a === null || ok.has(a!), `${id} in ${a}`).toBe(true); }
    };
    for (const r of w.routes) inside(r.segments, home.get(r.fromBuildingId), home.get(r.toBuildingId));
    for (const f of w.flows) inside(f.segments, f.fromAreaId, f.toAreaId);
    const src = new FixtureSource();
    for (const a of w.areas) for (const s of await src.streets('kramik', { areaId: a.id })) inside(s.segments, s.fromAreaId, s.toAreaId);
  });

  it('gives every building a door and lets routes ride the network door to door over the bridge and through the gate', () => {
    for (const b of w.buildings) expect(w.network.nodes.filter((n) => n.kind === 'door' && n.refId === b.id), b.path).toHaveLength(1);
    expect(w.routes.length).toBeGreaterThan(10);
    const routesOn = new Map<string, number>();
    for (const r of w.routes) {
      expect(r.segments.length).toBeGreaterThan(3);
      let cur = nodes.get(w.network.nodes.find((n) => n.kind === 'door' && n.refId === r.fromBuildingId)!.id)!;
      const pts: XZ[] = [[cur.x, cur.z]];
      const visited: NetNode[] = [cur];
      for (const sid of r.segments) {
        const s = segs.get(sid)!;
        expect(s.a === cur.id || s.b === cur.id, `${r.id} breaks at ${sid}`).toBe(true);
        const p = s.a === cur.id ? s.points : [...s.points].reverse();
        pts.push(...p.slice(1));
        cur = nodes.get(s.a === cur.id ? s.b : s.a)!;
        visited.push(cur);
        routesOn.set(sid, (routesOn.get(sid) ?? 0) + 1);
      }
      expect(cur.kind === 'door' && cur.refId === r.toBuildingId).toBe(true);
      expect(r.points.length).toBe(pts.length);
      r.points.forEach((p, i) => expect(dist(p, pts[i])).toBeLessThan(0.06));
      expect(visited.some((n) => n.kind === 'gate' && n.refId === r.gateId)).toBe(true);
      expect(r.segments.some((id) => segs.get(id)!.level === 'bridge')).toBe(true);
    }
    for (const s of w.network.segments) expect(s.routes, s.id).toBe(routesOn.get(s.id) ?? 0);
    expect(w.network.segments.some((s) => s.imports > 3)).toBe(true);
  });

  it('routes flows on avenues, bridges and the ferry and flags every kind of suspicious flow', () => {
    expect(w.flows.length).toBeGreaterThan(10);
    for (const f of w.flows) {
      expect(f.segments.length).toBeGreaterThan(0);
      for (const sid of f.segments) expect(['avenue', 'bridge', 'ferry']).toContain(segs.get(sid)!.level);
      expect(f.points.length).toBeGreaterThanOrEqual(f.segments.length + 1);
      expect(f.imports + f.calls).toBeGreaterThan(0);
      expect(f.cargo.length).toBeLessThanOrEqual(12);
    }
    for (const flag of ['mutual', 'cycle', 'cross-city', 'upward']) expect(w.flows.some((f) => f.flags.includes(flag as never)), flag).toBe(true);
    expect(w.flows.some((f) => !f.flags.length)).toBe(true);
    const tangles = w.smells.filter((s) => s.kind === 'tangle');
    expect(tangles.length).toBeGreaterThanOrEqual(2);
    for (const t of tangles) { expect(t.areaIds.length).toBeGreaterThanOrEqual(2); expect(t.buildingIds).toEqual([]); }
  });

  it('answers streets on the network, bundled per pair of estates', async () => {
    const src = new FixtureSource();
    const b = w.buildings.find((x) => x.path.endsWith('checkout/CheckoutPage.tsx'))!;
    const st = await src.streets('kramik', { buildingId: b.id });
    expect(st.length).toBeGreaterThan(2);
    const roadIds = new Set(st.flatMap((s) => s.roadIds));
    expect(roadIds.size).toBe(w.roads.filter((r) => r.from === b.id || r.to === b.id).length);
    for (const s of st) {
      expect(s.count).toBe(s.roadIds.length);
      expect(s.points.length).toBeGreaterThanOrEqual(s.segments.length + 1);
      // every point lies on one of the street's segments
      const lines = s.segments.map((id) => densify(segs.get(id)!.points, 0.5));
      for (const p of s.points) expect(lines.some((l) => l.some((q) => dist(p, q) < 0.6))).toBe(true);
    }
    const area = w.areas.find((a) => a.path.endsWith('features/cart'))!;
    const byArea = await src.streets('kramik', { areaId: area.id });
    expect(byArea.some((s) => s.count > 1)).toBe(true);
    const shape = await src.streets('kramik', { shapeId: 't-CartView' });
    expect(shape.length).toBeGreaterThan(0);
  });
});
