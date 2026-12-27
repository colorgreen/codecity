// The fixture is the client's worked example of the contract's road network: these checks keep it honest.
import { describe, expect, it } from 'vitest';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { FixtureSource } from '../src/data/fixtureSource';
import type { NetNode, Rect, Segment } from '../src/types';

const w = buildFixtureWorld();
const nodes = new Map(w.network.nodes.map((n) => [n.id, n]));
const segs = new Map(w.network.segments.map((s) => [s.id, s]));
const ends = (s: Segment): [NetNode, NetNode] => [nodes.get(s.a)!, nodes.get(s.b)!];
const E = 1e-6;
/** Does the segment pass through the open interior of the rectangle? */
const cuts = (s: Segment, r: Rect, inset = 0) => {
  const [a, b] = ends(s);
  const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), z0 = Math.min(a.z, b.z), z1 = Math.max(a.z, b.z);
  return x1 > r.x + inset + E && x0 < r.x + r.w - inset - E && z1 > r.z + inset + E && z0 < r.z + r.d - inset - E;
};
const inside = (s: Segment, r: Rect) => ends(s).every((n) => n.x >= r.x - E && n.x <= r.x + r.w + E && n.z >= r.z - E && n.z <= r.z + r.d + E);
const onBorder = (n: NetNode, r: Rect) => (Math.abs(n.x - r.x) < E || Math.abs(n.x - r.x - r.w) < E || Math.abs(n.z - r.z) < E || Math.abs(n.z - r.z - r.d) < E);

describe('fixture road network obeys the contract', () => {
  it('has a network with all four levels', () => {
    expect(w.network.segments.length).toBeGreaterThan(100);
    expect(new Set(w.network.segments.map((s) => s.level))).toEqual(new Set(['highway', 'avenue', 'lane', 'drive']));
  });

  it('has axis-aligned segments that cross or join only at nodes', () => {
    const list = w.network.segments;
    for (const s of list) {
      const [a, b] = ends(s);
      expect(Math.abs(a.x - b.x) < E || Math.abs(a.z - b.z) < E).toBe(true);
    }
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const [a, b] = ends(list[i]), [c, d] = ends(list[j]);
      const ix0 = Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)), ix1 = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x));
      const iz0 = Math.max(Math.min(a.z, b.z), Math.min(c.z, d.z)), iz1 = Math.min(Math.max(a.z, b.z), Math.max(c.z, d.z));
      if (ix0 > ix1 + E || iz0 > iz1 + E) continue;
      // they touch: only in one point, and that point is a node both share
      expect(ix1 - ix0 < E && iz1 - iz0 < E, `${list[i].id} overlaps ${list[j].id}`).toBe(true);
      const shared = [list[i].a, list[i].b].filter((x) => x === list[j].a || x === list[j].b);
      expect(shared.length, `${list[i].id} crosses ${list[j].id} outside a node`).toBe(1);
    }
  });

  it('never passes through a building footprint', () => {
    for (const s of w.network.segments) for (const b of w.buildings) expect(cuts(s, b), `${s.id} through ${b.path}`).toBe(false);
  });

  it('never cuts across an area: a segment is inside the area or outside it, and enters only through the entrance', () => {
    for (const a of w.areas) {
      for (const s of w.network.segments) {
        if (!cuts(s, a.rect)) continue;
        expect(inside(s, a.rect), `${s.id} cuts across ${a.path}`).toBe(true);
        for (const n of ends(s)) if (onBorder(n, a.rect)) expect(n.kind === 'entrance' && n.refId === a.id, `${s.id} enters ${a.path} off its entrance`).toBe(true);
      }
      const ent = w.network.nodes.filter((n) => n.kind === 'entrance' && n.refId === a.id);
      expect(ent.length, a.path).toBe(1);
      expect(onBorder(ent[0], a.rect)).toBe(true);
    }
  });

  it('keeps highways outside the cities and parallel segments apart', () => {
    for (const s of w.network.segments) if (s.level === 'highway') for (const c of w.cities) expect(cuts(s, c.rect), `${s.id} in ${c.id}`).toBe(false);
    const list = w.network.segments;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const [a, b] = ends(list[i]), [c, d] = ends(list[j]);
      const h1 = Math.abs(a.z - b.z) < E, h2 = Math.abs(c.z - d.z) < E;
      if (h1 !== h2) continue;
      const along = h1 ? Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x))
        : Math.min(Math.max(a.z, b.z), Math.max(c.z, d.z)) - Math.max(Math.min(a.z, b.z), Math.min(c.z, d.z));
      if (along <= 0.5) continue;
      const gap = h1 ? Math.abs(a.z - c.z) : Math.abs(a.x - c.x);
      if (gap < E) continue; // collinear neighbours (already checked not to overlap)
      expect(gap, `${list[i].id} too close to ${list[j].id}`).toBeGreaterThanOrEqual(1.9);
    }
  });

  it('combs the gates: one short spur per gate, perpendicular to its wall; at most one exit per wall', () => {
    for (const g of w.gates) {
      const n = w.network.nodes.find((x) => x.kind === 'gate' && x.refId === g.id)!;
      expect(n).toBeTruthy();
      expect([n.x, n.z]).toEqual([g.x, g.z]);
      const hw = w.network.segments.filter((s) => s.level === 'highway' && (s.a === n.id || s.b === n.id));
      expect(hw).toHaveLength(1);
      const [a, b] = ends(hw[0]);
      if (g.side === 'E' || g.side === 'W') expect(Math.abs(a.z - b.z)).toBeLessThan(E); else expect(Math.abs(a.x - b.x)).toBeLessThan(E);
    }
    const exits = w.network.nodes.filter((n) => n.kind === 'exit');
    expect(exits.length).toBeGreaterThanOrEqual(2);
    const walls = exits.map((n) => {
      const r = w.cities.find((c) => c.id === n.cityId)!.rect;
      expect(onBorder(n, r)).toBe(true);
      return n.cityId + ':' + (Math.abs(n.x - r.x) < E ? 'W' : Math.abs(n.x - r.x - r.w) < E ? 'E' : Math.abs(n.z - r.z) < E ? 'N' : 'S');
    });
    expect(new Set(walls).size).toBe(walls.length);
  });

  it('gives every building a door and lets routes ride the network door to door through the exit and the gate', () => {
    for (const b of w.buildings) expect(w.network.nodes.filter((n) => n.kind === 'door' && n.refId === b.id), b.path).toHaveLength(1);
    expect(w.routes.length).toBeGreaterThan(10);
    const routesOn = new Map<string, number>();
    for (const r of w.routes) {
      expect(r.segments.length).toBeGreaterThan(3);
      const ids: string[] = [];
      let cur = nodes.get(w.network.nodes.find((n) => n.kind === 'door' && n.refId === r.fromBuildingId)!.id)!;
      ids.push(cur.id);
      for (const sid of r.segments) {
        const s = segs.get(sid)!;
        expect(s.a === cur.id || s.b === cur.id, `${r.id} breaks at ${sid}`).toBe(true);
        cur = nodes.get(s.a === cur.id ? s.b : s.a)!;
        ids.push(cur.id);
        routesOn.set(sid, (routesOn.get(sid) ?? 0) + 1);
      }
      expect(cur.kind === 'door' && cur.refId === r.toBuildingId).toBe(true);
      expect(r.points).toEqual(ids.map((id) => [nodes.get(id)!.x, nodes.get(id)!.z]));
      const kinds = ids.map((id) => nodes.get(id)!);
      expect(kinds.some((n) => n.kind === 'gate' && n.refId === r.gateId)).toBe(true);
      expect(kinds.some((n) => n.kind === 'exit' && n.cityId === w.buildings.find((b) => b.id === r.fromBuildingId)!.cityId)).toBe(true);
    }
    for (const s of w.network.segments) expect(s.routes, s.id).toBe(routesOn.get(s.id) ?? 0);
    expect(w.network.segments.some((s) => s.imports > 3)).toBe(true);
  });

  it('routes flows on avenues and highways and flags every kind of suspicious flow', () => {
    expect(w.flows.length).toBeGreaterThan(10);
    for (const f of w.flows) {
      expect(f.segments.length).toBeGreaterThan(0);
      for (const sid of f.segments) expect(['highway', 'avenue']).toContain(segs.get(sid)!.level);
      expect(f.points.length).toBe(f.segments.length + 1);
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
      expect(s.points.length).toBe(s.segments.length + 1);
      for (let i = 1; i < s.points.length; i++) {
        const [p, q] = [s.points[i - 1], s.points[i]];
        const seg = segs.get(s.segments[i - 1])!;
        const [a, c] = ends(seg);
        expect(new Set([`${a.x},${a.z}`, `${c.x},${c.z}`])).toEqual(new Set([`${p[0]},${p[1]}`, `${q[0]},${q[1]}`]));
      }
    }
    const area = w.areas.find((a) => a.path.endsWith('features/cart'))!;
    const byArea = await src.streets('kramik', { areaId: area.id });
    expect(byArea.some((s) => s.count > 1)).toBe(true);
    const shape = await src.streets('kramik', { shapeId: 't-CartView' });
    expect(shape.length).toBeGreaterThan(0);
  });
});
