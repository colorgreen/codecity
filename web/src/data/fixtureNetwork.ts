// Fixture road network (the server's role in fixture mode): lanes planned in the free ground between the rows of
// every area, drives to the doors, the planned avenues of fixtureRoads.ts, bridges, piers and a ferry, and
// shortest-path routing on it. Obeys the contract's rules; tests/fixtureNetwork.test.ts checks them.
import type { Building, NetNode, Network, NodeKind, Segment, SegmentLevel } from '../types';
import type { Container } from './fixtureLayout';
import { polyLength, type XZ } from '../logic/polyline';

export const key = (x: number, z: number): string => `${Math.round(x * 100) / 100},${Math.round(z * 100) / 100}`;
export const nodeId = (p: XZ): string => 'n:' + key(p[0], p[1]);
const r2 = (v: number) => Math.round(v * 100) / 100;

interface Line { a: XZ; b: XZ; level: SegmentLevel; cityId: string | null }

/** Collects axis-aligned lines and special nodes, then cuts lines at every junction (tees and crossings). */
export class NetBuilder {
  private lines: Line[] = [];
  private marks = new Map<string, { kind: NodeKind; refId: string | null; cityId: string | null }>();

  add(a: XZ, b: XZ, level: SegmentLevel, cityId: string | null): void {
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) return;
    if (Math.abs(a[0] - b[0]) > 1e-6 && Math.abs(a[1] - b[1]) > 1e-6) throw new Error('lanes must be axis-aligned');
    this.lines.push({ a, b, level, cityId });
  }

  mark(p: XZ, kind: NodeKind, refId: string | null, cityId: string | null): string {
    const k = key(p[0], p[1]);
    this.marks.set(k, { kind, refId, cityId });
    return 'n:' + k;
  }

  build(): Network {
    const cuts = this.lines.map(() => new Set<number>([0, 1]));
    const horiz = (l: Line) => Math.abs(l.a[1] - l.b[1]) < 1e-6;
    const param = (l: Line, p: XZ) => {
      const t = horiz(l) ? (p[0] - l.a[0]) / (l.b[0] - l.a[0]) : (p[1] - l.a[1]) / (l.b[1] - l.a[1]);
      const off = horiz(l) ? Math.abs(p[1] - l.a[1]) : Math.abs(p[0] - l.a[0]);
      return off < 1e-6 && t > 1e-9 && t < 1 - 1e-9 ? t : null;
    };
    const marked = [...this.marks.keys()].map((k) => k.split(',').map(Number) as XZ);
    this.lines.forEach((l, i) => {
      for (const m of this.lines) for (const p of [m.a, m.b]) { const t = param(l, p); if (t !== null) cuts[i].add(t); }
      for (const p of marked) { const t = param(l, p); if (t !== null) cuts[i].add(t); }
      if (!horiz(l)) return;
      for (const m of this.lines) {
        if (horiz(m)) continue;
        const x = m.a[0], z = l.a[1];
        const inL = x > Math.min(l.a[0], l.b[0]) + 1e-6 && x < Math.max(l.a[0], l.b[0]) - 1e-6;
        const inM = z > Math.min(m.a[1], m.b[1]) + 1e-6 && z < Math.max(m.a[1], m.b[1]) - 1e-6;
        if (inL && inM) { cuts[i].add(param(l, [x, z])!); cuts[this.lines.indexOf(m)].add(param(m, [x, z])!); }
      }
    });
    const nodes = new Map<string, NetNode>();
    const node = (x: number, z: number, cityId: string | null): string => {
      const k = key(x, z), id = 'n:' + k;
      if (!nodes.has(id)) {
        const m = this.marks.get(k);
        nodes.set(id, { id, x: r2(x), z: r2(z), kind: m?.kind ?? 'junction', cityId: m ? m.cityId : cityId, refId: m?.refId ?? null });
      }
      return id;
    };
    const segs = new Map<string, Segment>();
    this.lines.forEach((l, i) => {
      const ts = [...cuts[i]].sort((a, b) => a - b);
      for (let k = 1; k < ts.length; k++) {
        const p = (t: number): XZ => [l.a[0] + (l.b[0] - l.a[0]) * t, l.a[1] + (l.b[1] - l.a[1]) * t];
        const [ax, az] = p(ts[k - 1]), [bx, bz] = p(ts[k]);
        const a = node(ax, az, l.cityId), b = node(bx, bz, l.cityId);
        const id = 's:' + [a, b].sort().join('|');
        if (segs.has(id)) throw new Error('overlapping segments at ' + id);
        const A = nodes.get(a)!, B = nodes.get(b)!;
        segs.set(id, { id, a, b, level: l.level, cityId: l.cityId, points: [[A.x, A.z], [B.x, B.z]], routes: 0, imports: 0 });
      }
    });
    return { nodes: [...nodes.values()], segments: [...segs.values()] };
  }
}

/** Adds curved segments (avenues, bridges, ferries) between nodes, creating the nodes it does not know yet. */
export class NetAssembly {
  nodes = new Map<string, NetNode>();
  segs = new Map<string, Segment>();
  constructor(base: Network) {
    for (const n of base.nodes) this.nodes.set(n.id, n);
    for (const s of base.segments) this.segs.set(s.id, s);
  }
  node(p: XZ, kind: NodeKind = 'junction', cityId: string | null = null, refId: string | null = null): string {
    const id = nodeId(p);
    const cur = this.nodes.get(id);
    if (!cur) this.nodes.set(id, { id, x: r2(p[0]), z: r2(p[1]), kind, cityId, refId });
    else if (kind !== 'junction' && cur.kind === 'junction') Object.assign(cur, { kind, refId, cityId: cityId ?? cur.cityId });
    return id;
  }
  /** A segment along `pts` (its ends become nodes); returns its id. */
  add(pts: XZ[], level: SegmentLevel, cityId: string | null): string | null {
    const p = pts.map(([x, z]) => [r2(x), r2(z)] as XZ);
    if (p.length < 2 || polyLength(p) < 1e-3) return null;
    const a = this.node(p[0], 'junction', cityId), b = this.node(p[p.length - 1], 'junction', cityId);
    if (a === b) return null;
    let id = 's:' + [a, b].sort().join('|');
    for (let k = 2; this.segs.has(id); k++) id = 's:' + [a, b].sort().join('|') + '#' + k;
    const A = this.nodes.get(a)!, B = this.nodes.get(b)!;
    p[0] = [A.x, A.z]; p[p.length - 1] = [B.x, B.z];
    this.segs.set(id, { id, a, b, level, cityId, points: p, routes: 0, imports: 0 });
    return id;
  }
  build(): Network { return { nodes: [...this.nodes.values()], segments: [...this.segs.values()] }; }
}

export interface PathResult { segs: string[]; points: XZ[]; nodes: string[] }

/** Shortest paths on a network (by the length of the segments' polylines), with filters for segments and pass-through nodes. */
export class Graph {
  nodes = new Map<string, NetNode>();
  adj = new Map<string, { to: string; seg: Segment; len: number }[]>();
  constructor(net: Network) {
    for (const n of net.nodes) { this.nodes.set(n.id, n); this.adj.set(n.id, []); }
    for (const s of net.segments) {
      const len = polyLength(s.points);
      this.adj.get(s.a)!.push({ to: s.b, seg: s, len });
      this.adj.get(s.b)!.push({ to: s.a, seg: s, len });
    }
  }

  /** Node of a kind and ref (door of a building, entrance of an area, gate, bridgehead). */
  find(kind: NodeKind, refId: string): string | undefined {
    for (const n of this.nodes.values()) if (n.kind === kind && n.refId === refId) return n.id;
    return undefined;
  }

  path(from: string, to: string, opt: { seg?: (s: Segment) => boolean; through?: (n: NetNode) => boolean } = {}): PathResult | null {
    const fromN = this.nodes.get(from)!;
    if (from === to) return { segs: [], points: [[fromN.x, fromN.z]], nodes: [from] };
    const dist = new Map<string, number>([[from, 0]]), prev = new Map<string, { n: string; s: Segment }>();
    const heap = new MinHeap();
    heap.push(0, from);
    const done = new Set<string>();
    while (heap.size) {
      const [best, u] = heap.pop()!;
      if (done.has(u)) continue;
      done.add(u);
      if (u === to) break;
      if (u !== from && opt.through && !opt.through(this.nodes.get(u)!)) continue;
      for (const e of this.adj.get(u) ?? []) {
        if (opt.seg && !opt.seg(e.seg)) continue;
        const d = best + e.len;
        if (d < (dist.get(e.to) ?? Infinity) - 1e-9) { dist.set(e.to, d); prev.set(e.to, { n: u, s: e.seg }); heap.push(d, e.to); }
      }
    }
    if (!prev.has(to)) return null;
    const segs: Segment[] = [], ids: string[] = [to];
    for (let n = to; n !== from;) { const p = prev.get(n)!; segs.unshift(p.s); ids.unshift(p.n); n = p.n; }
    return { segs: segs.map((s) => s.id), nodes: ids, points: polylineOf(segs, ids) };
  }
}

/** The points of a chain of segments in travel order (each segment's polyline, oriented from the node it starts at). */
export function polylineOf(segs: Segment[], nodes: string[]): XZ[] {
  const out: XZ[] = [];
  segs.forEach((s, i) => {
    const pts = nodes[i] === s.a ? s.points : [...s.points].reverse();
    out.push(...(i ? pts.slice(1) : pts));
  });
  return out;
}

class MinHeap {
  private a: [number, string][] = [];
  get size(): number { return this.a.length; }
  push(k: number, v: string): void {
    const a = this.a; a.push([k, v]);
    for (let i = a.length - 1; i > 0;) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop(): [number, string] | undefined {
    const a = this.a; if (!a.length) return undefined;
    const top = a[0], last = a.pop()!;
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

/** Joins two legs of a path that meet at a node. */
export function joinPaths(a: PathResult, b: PathResult): PathResult {
  return { segs: [...a.segs, ...b.segs], points: [...a.points, ...b.points.slice(1)], nodes: [...a.nodes, ...b.nodes.slice(1)] };
}

/** Doors are in the middle of the north side of a building. */
export const doorOf = (b: Pick<Building, 'x' | 'z' | 'w'>): XZ => [b.x + b.w / 2, b.z];

/** Entrance of an area: the middle of its north border. */
export const entranceOf = (r: { x: number; z: number; w: number }): XZ => [r.x + r.w / 2, r.z];

/**
 * Lanes and drives inside every area of a city: the entrance in the middle of the north border, a lane along the
 * north edge, a spine down the west edge, one lane between each pair of rows, a drive to every door and a connector
 * from every sub-area's entrance to the lane above its row. Top-level entrances are marked for the avenues.
 */
export function planLanes(nb: NetBuilder, cityId: string, containers: Container[], buildings: Building[], tops: Set<string>): void {
  const byPath = new Map(buildings.map((b) => [b.path, b]));
  for (const c of containers) {
    const r = c.rect, half = c.pad / 2;
    const top = r.z + half, left = r.x + half;
    const cx = r.x + r.w / 2;
    if (tops.has(c.id)) nb.mark([cx, r.z], 'entrance', c.id, cityId);
    const laneZ = c.rows.map((row, k) => (k === 0 ? top : (c.rows[k - 1].bottom + row.top) / 2));
    const rowXs: number[][] = c.rows.map(() => []);
    c.rows.forEach((row, k) => {
      for (const it of row.items) {
        if (it.kind === 'area') {
          const ex = it.rect.x + it.rect.w / 2;
          nb.mark([ex, it.rect.z], 'entrance', it.id, cityId);
          nb.add([ex, it.rect.z], [ex, laneZ[k]], 'lane', cityId);
          rowXs[k].push(ex);
        } else {
          for (const f of it.files) {
            const b = byPath.get(f);
            if (!b) continue;
            const d = doorOf(b);
            nb.mark(d, 'door', b.id, cityId);
            nb.add(d, [d[0], laneZ[k]], 'drive', cityId);
            rowXs[k].push(d[0]);
          }
        }
      }
    });
    nb.add([cx, r.z], [cx, top], 'lane', cityId);
    const multi = c.rows.length > 1;
    const xs0 = [...rowXs[0], cx, ...(multi ? [left] : [])];
    nb.add([Math.min(...xs0), top], [Math.max(...xs0), top], 'lane', cityId);
    if (multi) {
      nb.add([left, top], [left, laneZ[laneZ.length - 1]], 'lane', cityId);
      for (let k = 1; k < laneZ.length; k++) nb.add([left, laneZ[k]], [Math.max(left, ...rowXs[k]), laneZ[k]], 'lane', cityId);
    }
  }
}
