// Fixture road network (the server's role in fixture mode): lanes planned in the free ground between the rows of
// every container (city or estate), drives to the doors, avenues inside the walls, a highway trunk with one spur per
// gate and exit (a comb), and shortest-path routing on it. Obeys the contract's rules; tests/fixtureNetwork.test.ts
// checks them.
import type { Building, City, Gate, NetNode, Network, NodeKind, Segment, SegmentLevel, Side } from '../types';
import type { Container } from './fixtureLayout';
import type { XZ } from '../logic/network';

const key = (x: number, z: number) => `${Math.round(x * 100) / 100},${Math.round(z * 100) / 100}`;

interface Line { a: XZ; b: XZ; level: SegmentLevel; cityId: string | null }

/** Collects axis-aligned lines and special nodes, then cuts lines at every junction (tees and crossings). */
export class NetBuilder {
  private lines: Line[] = [];
  private marks = new Map<string, { kind: NodeKind; refId: string | null; cityId: string | null }>();

  add(a: XZ, b: XZ, level: SegmentLevel, cityId: string | null): void {
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) return;
    if (Math.abs(a[0] - b[0]) > 1e-6 && Math.abs(a[1] - b[1]) > 1e-6) throw new Error('segments must be axis-aligned');
    this.lines.push({ a, b, level, cityId });
  }

  mark(p: XZ, kind: NodeKind, refId: string | null, cityId: string | null): string {
    const k = key(p[0], p[1]);
    this.marks.set(k, { kind, refId, cityId });
    return 'n:' + k;
  }

  build(): Network {
    const cuts = this.lines.map(() => new Set<number>([0, 1]));
    const pts = (l: Line) => ({ horiz: Math.abs(l.a[1] - l.b[1]) < 1e-6 });
    const param = (l: Line, p: XZ) => {
      const { horiz } = pts(l);
      const t = horiz ? (p[0] - l.a[0]) / (l.b[0] - l.a[0]) : (p[1] - l.a[1]) / (l.b[1] - l.a[1]);
      const off = horiz ? Math.abs(p[1] - l.a[1]) : Math.abs(p[0] - l.a[0]);
      return off < 1e-6 && t > 1e-9 && t < 1 - 1e-9 ? t : null;
    };
    const marked = [...this.marks.keys()].map((k) => k.split(',').map(Number) as XZ);
    this.lines.forEach((l, i) => {
      for (const m of this.lines) for (const p of [m.a, m.b]) { const t = param(l, p); if (t !== null) cuts[i].add(t); }
      for (const p of marked) { const t = param(l, p); if (t !== null) cuts[i].add(t); }
      // crossings of a horizontal and a vertical line
      if (!pts(l).horiz) return;
      for (const m of this.lines) {
        if (pts(m).horiz) continue;
        const x = m.a[0], z = l.a[1];
        const inL = x > Math.min(l.a[0], l.b[0]) + 1e-6 && x < Math.max(l.a[0], l.b[0]) - 1e-6;
        const inM = z > Math.min(m.a[1], m.b[1]) + 1e-6 && z < Math.max(m.a[1], m.b[1]) - 1e-6;
        if (inL && inM) { cuts[i].add(param(l, [x, z])!); const j = this.lines.indexOf(m); cuts[j].add(param(m, [x, z])!); }
      }
    });
    const nodes = new Map<string, NetNode>();
    const node = (x: number, z: number, cityId: string | null): string => {
      const k = key(x, z), id = 'n:' + k;
      if (!nodes.has(id)) {
        const m = this.marks.get(k);
        nodes.set(id, { id, x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, kind: m?.kind ?? 'junction', cityId: m ? m.cityId : cityId, refId: m?.refId ?? null });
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
        segs.set(id, { id, a, b, level: l.level, cityId: l.cityId, routes: 0, imports: 0 });
      }
    });
    return { nodes: [...nodes.values()], segments: [...segs.values()] };
  }
}

/** Shortest paths on a network, with filters for segments and pass-through nodes. */
export class Graph {
  nodes = new Map<string, NetNode>();
  adj = new Map<string, { to: string; seg: Segment; len: number }[]>();
  constructor(net: Network) {
    for (const n of net.nodes) { this.nodes.set(n.id, n); this.adj.set(n.id, []); }
    for (const s of net.segments) {
      const a = this.nodes.get(s.a)!, b = this.nodes.get(s.b)!;
      const len = Math.hypot(a.x - b.x, a.z - b.z);
      this.adj.get(s.a)!.push({ to: s.b, seg: s, len });
      this.adj.get(s.b)!.push({ to: s.a, seg: s, len });
    }
  }

  /** Node of a kind and ref (door of a building, entrance of an area, gate, exit). */
  find(kind: NodeKind, refId: string): string | undefined {
    for (const n of this.nodes.values()) if (n.kind === kind && (kind === 'exit' ? n.cityId : n.refId) === refId) return n.id;
    return undefined;
  }

  path(from: string, to: string, opt: { seg?: (s: Segment) => boolean; through?: (n: NetNode) => boolean } = {}): { segs: string[]; points: XZ[] } | null {
    if (from === to) return { segs: [], points: [[this.nodes.get(from)!.x, this.nodes.get(from)!.z]] };
    const dist = new Map<string, number>([[from, 0]]), prev = new Map<string, { n: string; s: string }>();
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
        if (d < (dist.get(e.to) ?? Infinity) - 1e-9) { dist.set(e.to, d); prev.set(e.to, { n: u, s: e.seg.id }); heap.push(d, e.to); }
      }
    }
    if (!prev.has(to)) return null;
    const segs: string[] = [], ids: string[] = [to];
    for (let n = to; n !== from;) { const p = prev.get(n)!; segs.unshift(p.s); ids.unshift(p.n); n = p.n; }
    return { segs, points: ids.map((id) => [this.nodes.get(id)!.x, this.nodes.get(id)!.z] as XZ) };
  }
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
export function joinPaths(a: { segs: string[]; points: XZ[] }, b: { segs: string[]; points: XZ[] }): { segs: string[]; points: XZ[] } {
  return { segs: [...a.segs, ...b.segs], points: [...a.points, ...b.points.slice(1)] };
}

export interface Exit { cityId: string; side: Side; x: number; z: number }

export interface PlanInput {
  cities: City[]; containers: Map<string, Container[]>; buildings: Building[]; gates: Gate[]; exits: Exit[];
  /** x of the highway corridor (vertical trunk) */
  corridorX: number;
}

/** Doors are in the middle of the north side of a building. */
export const doorOf = (b: Pick<Building, 'x' | 'z' | 'w'>): XZ => [b.x + b.w / 2, b.z];

export function planNetwork(inp: PlanInput): Network {
  const nb = new NetBuilder();
  const byPath = new Map(inp.buildings.map((b) => [b.path, b]));
  for (const city of inp.cities) {
    const list = inp.containers.get(city.id) ?? [];
    for (const c of list) {
      const isCity = c.id === 'city';
      const level: SegmentLevel = isCity ? 'avenue' : 'lane';
      const r = c.rect, half = c.pad / 2;
      const top = r.z + half, left = r.x + half, right = r.x + r.w - half, bottom = r.z + r.d - half;
      const laneZ = c.rows.map((row, k) => (k === 0 ? top : (c.rows[k - 1].bottom + row.top) / 2));
      const rowXs: number[][] = c.rows.map(() => []);
      c.rows.forEach((row, k) => {
        for (const it of row.items) {
          if (it.kind === 'area') {
            const cx = it.rect.x + it.rect.w / 2;
            nb.mark([cx, it.rect.z], 'entrance', it.id, city.id);
            nb.add([cx, it.rect.z], [cx, laneZ[k]], level, city.id);
            rowXs[k].push(cx);
          } else {
            for (const f of it.files) {
              const b = byPath.get(f);
              if (!b) continue;
              const d = doorOf(b);
              nb.mark(d, 'door', b.id, city.id);
              nb.add(d, [d[0], laneZ[k]], 'drive', city.id);
              rowXs[k].push(d[0]);
            }
          }
        }
      });
      if (isCity) {
        // avenues along the inside of the wall, and between the rows of districts
        nb.add([left, top], [right, top], level, city.id); nb.add([right, top], [right, bottom], level, city.id);
        nb.add([right, bottom], [left, bottom], level, city.id); nb.add([left, bottom], [left, top], level, city.id);
        for (let k = 1; k < laneZ.length; k++) nb.add([left, laneZ[k]], [right, laneZ[k]], level, city.id);
        continue;
      }
      // an estate: its entrance in the middle of the north border, a lane along the north edge, a spine down the west
      // edge and one lane between each pair of rows
      const cx = r.x + r.w / 2;
      nb.add([cx, r.z], [cx, top], level, city.id);
      const multi = c.rows.length > 1;
      const xs0 = [...rowXs[0], cx, ...(multi ? [left] : [])];
      nb.add([Math.min(...xs0), top], [Math.max(...xs0), top], level, city.id);
      if (multi) {
        nb.add([left, top], [left, laneZ[laneZ.length - 1]], level, city.id);
        for (let k = 1; k < laneZ.length; k++) nb.add([left, laneZ[k]], [Math.max(left, ...rowXs[k]), laneZ[k]], level, city.id);
      }
    }
  }
  // gates and exits: an avenue stub inside the wall, a highway spur out to the trunk
  const spurs: number[] = [];
  const opening = (cityId: string, side: Side, x: number, z: number) => {
    const city = inp.cities.find((c) => c.id === cityId)!;
    const half = (inp.containers.get(cityId)?.find((c) => c.id === 'city')?.pad ?? 6) / 2;
    const r = city.rect;
    if (side === 'E') nb.add([x, z], [r.x + r.w - half, z], 'avenue', cityId);
    else if (side === 'W') nb.add([x, z], [r.x + half, z], 'avenue', cityId);
    else throw new Error('fixture openings face the corridor (E or W)');
    nb.add([x, z], [inp.corridorX, z], 'highway', null);
    spurs.push(z);
  };
  for (const g of inp.gates) { nb.mark([g.x, g.z], 'gate', g.id, g.cityId); opening(g.cityId, g.side, g.x, g.z); }
  for (const e of inp.exits) { nb.mark([e.x, e.z], 'exit', null, e.cityId); opening(e.cityId, e.side, e.x, e.z); }
  if (spurs.length > 1) nb.add([inp.corridorX, Math.min(...spurs)], [inp.corridorX, Math.max(...spurs)], 'highway', null);
  return nb.build();
}
