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

interface Adj { to: string; seg: number; len: number; drive: boolean }
const adjCache = new WeakMap<Network, Map<string, Adj[]>>();

/** The network as an adjacency list (both directions), built once per network. */
function adjacency(net: Network): Map<string, Adj[]> {
  let adj = adjCache.get(net);
  if (adj) return adj;
  adj = new Map();
  net.segments.forEach((s, i) => {
    let len = 0;
    for (let k = 1; k < s.points.length; k++) len += Math.hypot(s.points[k][0] - s.points[k - 1][0], s.points[k][1] - s.points[k - 1][1]);
    for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) { let l = adj!.get(a); if (!l) adj!.set(a, l = []); l.push({ to: b, seg: i, len, drive: s.level === 'drive' }); }
  });
  adjCache.set(net, adj);
  return adj;
}

/** The door node of every building on the network (building id -> node id). */
export function doorNodes(net: Network): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of net.nodes) if (n.kind === 'door' && n.refId && !out.has(n.refId)) out.set(n.refId, n.id);
  return out;
}

/**
 * Shortest paths over the road network from one node to many (one Dijkstra with a binary heap). A drive (the stub to a
 * door) is used only at the ends: leaving `from` and entering a target, so a path never cuts through another lot.
 * Returns the points from `from` to each reachable target.
 */
export function netPathsFrom(net: Network, from: string, targets: Iterable<string>): Map<string, XZ[]> {
  const out = new Map<string, XZ[]>();
  for (const [t, r] of netRoutesFrom(net, from, targets)) out.set(t, r.points);
  return out;
}

/** As `netPathsFrom`, with the segment ids each path rides, in travel order. */
export function netRoutesFrom(net: Network, from: string, targets: Iterable<string>): Map<string, { points: XZ[]; segments: string[] }> {
  const adj = adjacency(net), want = new Set(targets), out = new Map<string, { points: XZ[]; segments: string[] }>();
  want.delete(from);
  if (!want.size || !adj.has(from)) return out;
  const dist = new Map<string, number>([[from, 0]]), prev = new Map<string, { node: string; seg: number }>(), done = new Set<string>();
  const heap: [number, string][] = [[0, from]];
  const push = (d: number, n: string) => {
    heap.push([d, n]);
    for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = (): [number, string] => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  let left = want.size;
  while (heap.length && left) {
    const [d, u] = pop();
    if (done.has(u)) continue;
    done.add(u);
    if (want.has(u)) { left--; continue; }
    for (const e of adj.get(u) ?? []) {
      // a drive only out of the start or into a target
      if (e.drive && u !== from && !want.has(e.to)) continue;
      const nd = d + e.len;
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, { node: u, seg: e.seg }); push(nd, e.to); }
    }
  }
  for (const t of want) {
    if (!done.has(t)) continue;
    const segs: { seg: number; from: string }[] = [];
    for (let n = t; n !== from;) { const p = prev.get(n)!; segs.push({ seg: p.seg, from: p.node }); n = p.node; }
    segs.reverse();
    const points: XZ[] = [];
    for (const { seg, from: a } of segs) {
      const s = net.segments[seg];
      const pts = s.points.length >= 2 ? (s.a === a ? s.points : [...s.points].reverse()) : [];
      for (const p of pts) { const l = points[points.length - 1]; if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-6) points.push([p[0], p[1]]); }
    }
    if (points.length >= 2) out.set(t, { points, segments: segs.map((x) => net.segments[x.seg].id) });
  }
  return out;
}
