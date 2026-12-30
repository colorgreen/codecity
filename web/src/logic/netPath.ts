// Shortest paths over the road network (avenues, lanes, bridges, ferries; never the drives to the doors).
import type { Area, Bridge, Gate, Network, Segment, World } from '../types';
import { polyLength, type XZ } from './polyline';

/** Shortest path on the road network between two nodes, as points and segment ids (null when not connected). */
export function netPath(net: Network, from: string, to: string): { points: XZ[]; segments: string[] } | null {
  if (from === to) return { points: [], segments: [] };
  return netRoutesFrom(net, from, [to]).get(to) ?? null;
}

/** What "one gate" means for an estate on the map: each of its gates at the river, the bridge it guards, and the road
 * from the estate's entrance nearest to it by road (a gatehouse of a sealed estate) to that gate. */
export interface GateLink { gate: Gate; bridge: Bridge | null; points: XZ[] }

/** The gates of the buildings inside an estate (`inside(areaId)` true for the estate and its sub-estates), at most `max`. */
export function gateLinks(w: Pick<World, 'gates' | 'buildings' | 'network' | 'terrain'>, area: Pick<Area, 'id'>, inside: (areaId: string) => boolean, max = 3): GateLink[] {
  const bAreas = new Map(w.buildings.map((b) => [b.id, b.areaId]));
  const net = w.network;
  const entrances = net?.nodes.filter((n) => n.kind === 'entrance' && n.refId === area.id).map((n) => n.id) ?? [];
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
    let points: XZ[] = [];
    if (net && node) for (const p of netPathsFrom(net, node.id, entrances).values()) if (!points.length || polyLength(p) < polyLength(points)) points = p;
    out.push({ gate: g, bridge, points: [...points].reverse() });
    if (out.length >= max) break;
  }
  return out;
}

interface Adj { to: string; seg: number; len: number; drive: boolean; area: string | null | undefined }
interface Graph { adj: Map<string, Adj[]>; /** entrance node -> its area */ gate: Map<string, string>; /** area -> the area around it */ parent: Map<string, string | null> }
const graphCache = new WeakMap<Network, Graph>();

/** The network as an adjacency list (both directions) with the areas its entrances lead into, built once per network. */
function graphOf(net: Network): Graph {
  const got = graphCache.get(net);
  if (got) return got;
  const adj = new Map<string, Adj[]>(), gate = new Map<string, string>(), parent = new Map<string, string | null>();
  net.segments.forEach((s, i) => {
    const len = polyLength(s.points);
    for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) {
      let l = adj.get(a);
      if (!l) adj.set(a, l = []);
      l.push({ to: b, seg: i, len, drive: s.level === 'drive', area: s.areaId });
    }
  });
  for (const n of net.nodes) {
    if (n.kind !== 'entrance' || !n.refId) continue;
    gate.set(n.id, n.refId);
    const out = adj.get(n.id)?.find((e) => e.area !== undefined && e.area !== n.refId);
    if (out) parent.set(n.refId, out.area ?? null);
  }
  const g = { adj, gate, parent };
  graphCache.set(net, g);
  return g;
}

/**
 * May a path from `from` go on over an entrance node (`at`) from a segment of area `came` onto one of area `next`? Out of
 * an area only when the path began in it, into an area only when it did not: so no path runs through an area that holds
 * neither end. Always true elsewhere and where the segments do not say their area.
 */
export function areaRule(net: Network, from: string): (at: string, came: Segment, next: Segment) => boolean {
  const g = graphOf(net), home = around(g, from);
  return (at, came, next) => {
    const area = g.gate.get(at);
    if (area === undefined || came.areaId === undefined || next.areaId === undefined) return true;
    const out = came.areaId === area;
    return out === (next.areaId === area) || out === home.has(area);
  };
}

/** The areas a node lies in, from the innermost out (an entrance lies in the area around its own). */
function around(g: Graph, node: string): Set<string> {
  const own = g.gate.get(node), out = new Set<string>();
  let a = own !== undefined ? g.parent.get(own) : g.adj.get(node)?.find((e) => e.area)?.area;
  while (a && !out.has(a)) { out.add(a); a = g.parent.get(a); }
  return out;
}

/** The door node of every building on the network (building id -> node id). */
export function doorNodes(net: Network): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of net.nodes) if (n.kind === 'door' && n.refId && !out.has(n.refId)) out.set(n.refId, n.id);
  return out;
}

/**
 * Shortest paths over the road network from one node to many (one Dijkstra with a binary heap). A drive (the stub to a
 * door) is used only at the ends: leaving `from` and entering a target, so a path never cuts through another lot. No
 * path runs through an area that holds neither end: an area without `from` is entered, never left again, and one with
 * it is left, never entered again (needs `Segment.areaId`; an older server's network has no such limit). With `inside`
 * a path from an entrance starts into its area, so it stays there.
 * Returns the points from `from` to each reachable target.
 */
export function netPathsFrom(net: Network, from: string, targets: Iterable<string>): Map<string, XZ[]> {
  const out = new Map<string, XZ[]>();
  for (const [t, r] of netRoutesFrom(net, from, targets)) out.set(t, r.points);
  return out;
}

/** As `netPathsFrom`, with the segment ids each path rides, in travel order. */
export function netRoutesFrom(net: Network, from: string, targets: Iterable<string>, inside = false): Map<string, { points: XZ[]; segments: string[] }> {
  const { adj, gate } = graphOf(net), may = areaRule(net, from), start = gate.get(from), want = new Set(targets), out = new Map<string, { points: XZ[]; segments: string[] }>();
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
    if (want.has(u)) left--;
    const came = u === from ? null : net.segments[prev.get(u)!.seg];
    for (const e of adj.get(u) ?? []) {
      // a drive only out of the start or into a target
      if (e.drive && u !== from && !want.has(e.to)) continue;
      if (came ? !may(u, came, net.segments[e.seg]) : inside && start !== undefined && e.area !== undefined && e.area !== start) continue;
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
