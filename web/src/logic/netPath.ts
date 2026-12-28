// Shortest paths over the road network (avenues, lanes, bridges, ferries; never the drives to the doors).
import type { Area, Bridge, Gate, Network, World } from '../types';
import type { XZ } from './polyline';

/** Shortest path on the road network between two nodes, as points and segment ids (null when not connected). */
export function netPath(net: Network, from: string, to: string): { points: XZ[]; segments: string[] } | null {
  const adj = new Map<string, { to: string; seg: number; len: number }[]>();
  net.segments.forEach((s, i) => {
    if (s.level === 'drive') return;
    let len = 0;
    for (let k = 1; k < s.points.length; k++) len += Math.hypot(s.points[k][0] - s.points[k - 1][0], s.points[k][1] - s.points[k - 1][1]);
    for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) { if (!adj.has(a)) adj.set(a, []); adj.get(a)!.push({ to: b, seg: i, len }); }
  });
  const dist = new Map<string, number>([[from, 0]]), prev = new Map<string, { node: string; seg: number }>();
  const open = new Set([from]);
  while (open.size) {
    let u = '', best = Infinity;
    for (const n of open) { const d = dist.get(n)!; if (d < best) { best = d; u = n; } }
    open.delete(u);
    if (u === to) break;
    for (const e of adj.get(u) ?? []) {
      const d = best + e.len;
      if (d < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, d); prev.set(e.to, { node: u, seg: e.seg }); open.add(e.to); }
    }
  }
  if (!dist.has(to)) return null;
  const segs: { seg: number; from: string }[] = [];
  for (let n = to; n !== from;) { const p = prev.get(n)!; segs.unshift({ seg: p.seg, from: p.node }); n = p.node; }
  const points: XZ[] = [];
  for (const { seg, from: a } of segs) {
    const s = net.segments[seg];
    const pts = s.a === a ? s.points : [...s.points].reverse();
    for (const p of pts) { const l = points[points.length - 1]; if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-6) points.push([p[0], p[1]]); }
  }
  return { points, segments: segs.map((s) => net.segments[s.seg].id) };
}

/** What "one gate" means for an estate on the map: each of its gates at the river, the bridge it guards, and the road
 * from the estate's entrance (the gatehouse of a sealed estate) to that gate. */
export interface GateLink { gate: Gate; bridge: Bridge | null; points: XZ[] }

/** The gates of the buildings inside an estate (`inside(areaId)` true for the estate and its sub-estates), at most `max`. */
export function gateLinks(w: Pick<World, 'gates' | 'buildings' | 'network' | 'terrain'>, area: Pick<Area, 'id'>, inside: (areaId: string) => boolean, max = 3): GateLink[] {
  const bAreas = new Map(w.buildings.map((b) => [b.id, b.areaId]));
  const net = w.network;
  const entrance = net?.nodes.find((n) => n.kind === 'entrance' && n.refId === area.id) ?? null;
  const out: GateLink[] = [];
  for (const g of w.gates) {
    const ba = bAreas.get(g.buildingId);
    if (!ba || !inside(ba)) continue;
    const bridge = (g.bridgeId ? w.terrain.bridges.find((b) => b.id === g.bridgeId) : null) ?? null;
    // the gate's node: the one for its bridge's first gate, else the nearest gate node
    const first = bridge?.gateIds[0] ?? g.id;
    const gates = net?.nodes.filter((n) => n.kind === 'gate') ?? [];
    const node = gates.find((n) => n.refId === g.id) ?? gates.find((n) => n.refId === first)
      ?? gates.slice().sort((a, b) => Math.hypot(a.x - g.x, a.z - g.z) - Math.hypot(b.x - g.x, b.z - g.z))[0];
    const path = net && entrance && node ? netPath(net, entrance.id, node.id) : null;
    out.push({ gate: g, bridge, points: path?.points ?? [] });
    if (out.length >= max) break;
  }
  return out;
}
