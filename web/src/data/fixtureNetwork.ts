// Fixture road network (the server's role in fixture mode): lanes planned in the free ground between the rows of
// every area, drives to the doors, the planned avenues of fixtureRoads.ts, bridges, piers and a ferry, and
// shortest-path routing on it. Obeys the contract's rules; tests/fixtureNetwork.test.ts checks them.
import type { Building, NetNode, Network, NodeKind, Rect, Segment, SegmentLevel } from '../types';
import type { Container } from './fixtureLayout';
import { polyLength, type XZ } from '../logic/polyline';
import { areaRule, netRoutesFrom } from '../logic/netPath';

export const key = (x: number, z: number): string => `${Math.round(x * 100) / 100},${Math.round(z * 100) / 100}`;
export const nodeId = (p: XZ): string => 'n:' + key(p[0], p[1]);
const r2 = (v: number) => Math.round(v * 100) / 100;

interface Line { a: XZ; b: XZ; level: SegmentLevel; cityId: string | null; areaId: string | null }

/** Collects axis-aligned lines and special nodes, then cuts lines at every junction (tees and crossings). */
export class NetBuilder {
  private lines: Line[] = [];
  private marks = new Map<string, { kind: NodeKind; refId: string | null; cityId: string | null }>();

  add(a: XZ, b: XZ, level: SegmentLevel, cityId: string | null, areaId: string | null): void {
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) return;
    if (Math.abs(a[0] - b[0]) > 1e-6 && Math.abs(a[1] - b[1]) > 1e-6) throw new Error('lanes must be axis-aligned');
    this.lines.push({ a, b, level, cityId, areaId });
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
        segs.set(id, { id, a, b, level: l.level, cityId: l.cityId, areaId: l.areaId, points: [[A.x, A.z], [B.x, B.z]], routes: 0, imports: 0 });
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
  add(pts: XZ[], level: SegmentLevel, cityId: string | null, areaId: string | null = null): string | null {
    const p = pts.map(([x, z]) => [r2(x), r2(z)] as XZ);
    if (p.length < 2 || polyLength(p) < 1e-3) return null;
    const a = this.node(p[0], 'junction', cityId), b = this.node(p[p.length - 1], 'junction', cityId);
    if (a === b) return null;
    let id = 's:' + [a, b].sort().join('|');
    for (let k = 2; this.segs.has(id); k++) id = 's:' + [a, b].sort().join('|') + '#' + k;
    const A = this.nodes.get(a)!, B = this.nodes.get(b)!;
    p[0] = [A.x, A.z]; p[p.length - 1] = [B.x, B.z];
    this.segs.set(id, { id, a, b, level, cityId, areaId, points: p, routes: 0, imports: 0 });
    return id;
  }
  build(): Network { return { nodes: [...this.nodes.values()], segments: [...this.segs.values()] }; }
}

export interface PathResult { segs: string[]; points: XZ[]; nodes: string[] }

/** Shortest paths on a network (by the length of the segments' polylines), with filters for segments and pass-through nodes;
 * never through an area that holds neither end (`areaRule`). */
export class Graph {
  nodes = new Map<string, NetNode>();
  adj = new Map<string, { to: string; seg: Segment; len: number }[]>();
  constructor(private net: Network) {
    for (const n of net.nodes) { this.nodes.set(n.id, n); this.adj.set(n.id, []); }
    for (const s of net.segments) {
      const len = polyLength(s.points);
      this.adj.get(s.a)!.push({ to: s.b, seg: s, len });
      this.adj.get(s.b)!.push({ to: s.a, seg: s, len });
    }
  }

  /** Node of a kind and ref (door of a building, gate, bridgehead). */
  find(kind: NodeKind, refId: string): string | undefined { return this.all(kind, refId)[0]; }

  /** Every node of a kind and ref (an area has an entrance on each side it has partners on). */
  all(kind: NodeKind, refId: string): string[] {
    const out: string[] = [];
    for (const n of this.nodes.values()) if (n.kind === kind && n.refId === refId) out.push(n.id);
    return out;
  }

  /** The shortest of the paths between any of `from` and any of `to`. */
  best(from: string[], to: string[], opt: Parameters<Graph['path']>[2] = {}): PathResult | null {
    let got: PathResult | null = null;
    for (const a of from) for (const b of to) { const p = this.path(a, b, opt); if (p && (!got || polyLength(p.points) < polyLength(got.points))) got = p; }
    return got;
  }

  path(from: string, to: string, opt: { seg?: (s: Segment) => boolean; through?: (n: NetNode) => boolean } = {}): PathResult | null {
    const fromN = this.nodes.get(from)!;
    if (from === to) return { segs: [], points: [[fromN.x, fromN.z]], nodes: [from] };
    const dist = new Map<string, number>([[from, 0]]), prev = new Map<string, { n: string; s: Segment }>();
    const heap = new MinHeap();
    heap.push(0, from);
    const done = new Set<string>(), may = areaRule(this.net, from);
    while (heap.size) {
      const [best, u] = heap.pop()!;
      if (done.has(u)) continue;
      done.add(u);
      if (u === to) break;
      if (u !== from && opt.through && !opt.through(this.nodes.get(u)!)) continue;
      const came = prev.get(u)?.s;
      for (const e of this.adj.get(u) ?? []) {
        if (opt.seg && !opt.seg(e.seg)) continue;
        if (came && !may(u, came, e.seg)) continue;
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

/** An entrance of an area: on the north side at a share of its width, on the west or east side at the end of the lane
 * nearest to a share of its depth (the middle when not given), on the south side in the middle, reached by a lane along the south edge. */
export interface Spot { side: 'N' | 'S' | 'W' | 'E'; at?: number }

/** z of the lane above each row of an area. */
const laneRows = (c: Container): number[] => c.rows.map((row, k) => (k === 0 ? c.rect.z + c.pad / 2 : (c.rows[k - 1].bottom + row.top) / 2));

/** The row whose lane runs out to a west or east entrance. */
function wayOut(c: Container, s: Spot): number {
  const zs = laneRows(c);
  if (s.at === undefined) return Math.floor(zs.length / 2);
  const off = (z: number) => Math.abs(z - c.rect.z - c.rect.d * s.at!);
  return zs.reduce((m, z, k) => (off(z) < off(zs[m]) ? k : m), 0);
}

/** Where an entrance stands and the point `away` outside it (inside it when negative). */
export function entranceAt(c: Container, s: Spot, away = 5.5): { p: XZ; out: XZ } {
  const r = c.rect;
  if (s.side === 'N') { const x = r.x + r.w * (s.at ?? 0.5); return { p: [x, r.z], out: [x, r.z - away] }; }
  if (s.side === 'S') { const x = r.x + r.w / 2; return { p: [x, r.z + r.d], out: [x, r.z + r.d + away] }; }
  const x = s.side === 'W' ? r.x : r.x + r.w, z = c.graph ? r.z + r.d * (s.at ?? 0.5) : laneRows(c)[wayOut(c, s)];
  return { p: [x, z], out: [x + (s.side === 'W' ? -away : away), z] };
}

/** A side gets two entrances when its partners pull to two places this far apart along it. */
const SPLIT_APART = 24;

/**
 * The entrances an area needs for its partners (their grounds; a point is an empty one): one on every side that faces a
 * partner, two when the partners of a north, west or east side pull to two ends of it (SPLIT_APART).
 */
export function spotsFor(c: Container, partners: Rect[]): Spot[] {
  const r = c.rect, sides = new Map<Spot['side'], number[]>();
  for (const q of partners) {
    const gaps: [number, Spot['side']][] = [[r.z - q.z - q.d, 'N'], [r.x - q.x - q.w, 'W'], [q.x - r.x - r.w, 'E'], [q.z - r.z - r.d, 'S']];
    const side = gaps.sort((a, b) => b[0] - a[0])[0][1];
    const at = side === 'N' ? (q.x + q.w / 2 - r.x) / r.w : (q.z + q.d / 2 - r.z) / r.d;
    sides.set(side, [...(sides.get(side) ?? []), Math.min(0.85, Math.max(0.15, at))]);
  }
  if (!sides.size) return [{ side: 'N' }];
  const out: Spot[] = [];
  for (const side of ['N', 'W', 'E', 'S'] as const) {
    const at = sides.get(side)?.sort((a, b) => a - b);
    if (!at) continue;
    let k = 0;
    for (let i = 1; i < at.length; i++) if (!k || at[i] - at[i - 1] > at[k] - at[k - 1]) k = i;
    const mean = (l: number[]) => l.reduce((s, v) => s + v, 0) / l.length;
    const two: Spot[] = side === 'S' || !k ? [] : [{ side, at: mean(at.slice(0, k)) }, { side, at: mean(at.slice(k)) }];
    const [a, b] = two.map((s) => entranceAt(c, s).p);
    if (two.length && Math.hypot(a[0] - b[0], a[1] - b[1]) >= SPLIT_APART) out.push(...two);
    else out.push({ side });
  }
  return out;
}

/** The shortest network path between any of the nodes `from` and any of `to`. */
export function shortestBetween(net: Network, from: string[], to: string[]): { points: XZ[]; segments: string[] } | null {
  let got: { points: XZ[]; segments: string[] } | null = null;
  for (const a of from) for (const r of netRoutesFrom(net, a, to).values()) if (!got || polyLength(r.points) < polyLength(got.points)) got = r;
  return got;
}

/** The entrance nodes of an area. */
export const entrancesOf = (net: Network, areaId: string): string[] => net.nodes.filter((n) => n.kind === 'entrance' && n.refId === areaId).map((n) => n.id);

/**
 * Lanes and drives inside every area of a city: a lane along the north edge, a spine down the west edge, one lane between
 * each pair of rows, a drive to every door and a connector from every sub-area's entrance (in the middle of its north
 * border) to the lane above its row. The entrances of the top-level areas are given (`spots`): the lanes run out to them;
 * so are those of the sub-areas of a `graph` area, whose own roads are planned like avenues (`fixtureRoads.ts`).
 */
export function planLanes(nb: NetBuilder, cityId: string, containers: Container[], buildings: Building[], spots: Map<string, Spot[]>): void {
  const byPath = new Map(buildings.map((b) => [b.path, b]));
  for (const c of containers) {
    const r = c.rect, half = c.pad / 2;
    const top = r.z + half, left = r.x + half;
    const mine = spots.get(c.id) ?? [{ side: 'N' as const }];
    const has = (s: Spot['side']) => mine.some((x) => x.side === s);
    if (spots.has(c.id)) for (const s of mine) nb.mark(entranceAt(c, s).p, 'entrance', c.id, cityId);
    if (c.graph) continue;
    const laneZ = laneRows(c);
    const rowXs: number[][] = c.rows.map(() => []);
    c.rows.forEach((row, k) => {
      for (const it of row.items) {
        if (it.kind === 'area') {
          const ex = it.rect.x + it.rect.w / 2;
          nb.mark([ex, it.rect.z], 'entrance', it.id, cityId);
          nb.add([ex, it.rect.z], [ex, laneZ[k]], 'lane', cityId, c.id);
          rowXs[k].push(ex);
        } else {
          for (const f of it.files) {
            const b = byPath.get(f);
            if (!b) continue;
            const d = doorOf(b);
            nb.mark(d, 'door', b.id, cityId);
            nb.add(d, [d[0], laneZ[k]], 'drive', cityId, c.id);
            rowXs[k].push(d[0]);
          }
        }
      }
    });
    const norths = mine.filter((s) => s.side === 'N').map((s) => entranceAt(c, s).p[0]);
    for (const x of norths) nb.add([x, r.z], [x, top], 'lane', cityId, c.id);
    const multi = c.rows.length > 1, spine = multi || has('S');
    for (const s of mine) {
      if (s.side === 'E') rowXs[wayOut(c, s)].push(r.x + r.w);
      if (s.side === 'W' && spine) nb.add([r.x, laneZ[wayOut(c, s)]], [left, laneZ[wayOut(c, s)]], 'lane', cityId, c.id);
    }
    const xs0 = [...rowXs[0], ...norths, ...(spine ? [left] : has('W') ? [r.x] : [])];
    nb.add([Math.min(...xs0), top], [Math.max(...xs0), top], 'lane', cityId, c.id);
    const bottom = r.z + r.d - half, mid = r.x + r.w / 2;
    if (spine) nb.add([left, top], [left, has('S') ? bottom : laneZ[laneZ.length - 1]], 'lane', cityId, c.id);
    if (has('S')) {
      nb.add([left, bottom], [mid, bottom], 'lane', cityId, c.id);
      nb.add([mid, bottom], [mid, r.z + r.d], 'lane', cityId, c.id);
    }
    for (let k = 1; k < laneZ.length; k++) nb.add([left, laneZ[k]], [Math.max(left, ...rowXs[k]), laneZ[k]], 'lane', cityId, c.id);
  }
}
