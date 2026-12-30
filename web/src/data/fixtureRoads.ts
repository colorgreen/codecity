// Fixture avenue planner (the server's role in fixture mode), as the contract asks: the traffic (flows between areas,
// routes to the bridges) is routed over a mesh of the island's free ground (a grid) with a cost that prefers the
// middle of the gaps and reuses roads that already carry traffic (edge bundling by routing, as in "Winding Roads"),
// every area is connected, unused mesh edges are dropped, and the result is simplified and smoothed into arcs.
import type { Rect } from '../types';
import { inRing, pointRectDist, ringDist } from '../logic/coast';
import { polyLength, roundCorners, simplifyDP, type XZ } from '../logic/polyline';

export interface Terminal {
  id: string;
  /** where the road ends (an entrance, a gate, a bridgehead, a landing) */
  p: XZ;
  /** a point just outside the obstacle the road starts from; the stub runs p -> out -> the mesh */
  out?: XZ;
}
export interface Demand { a: string; b: string; w: number }
export interface PlanInput {
  coast: XZ[];
  /** areas the avenues keep `areaGap` away from */
  blocks: Rect[];
  terminals: Terminal[];
  demands: Demand[];
  cell?: number; coastGap?: number; areaGap?: number;
  /** corner radius of the smoothed avenues */
  radius?: number;
}
/** One avenue between two ends: `t:<terminal id>` or `j:<x>,<z>` (a junction of the mesh). */
export interface PlannedRoad { a: string; b: string; pts: XZ[] }

class Heap {
  private k: number[] = []; private v: number[] = [];
  get size(): number { return this.k.length; }
  push(key: number, val: number): void {
    const k = this.k, v = this.v; k.push(key); v.push(val);
    for (let i = k.length - 1; i > 0;) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; }
  }
  pop(): [number, number] {
    const k = this.k, v = this.v, top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk; v[0] = lv;
      for (let i = 0; ;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break; [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m;
      }
    }
    return top;
  }
}

const DIRS: [number, number, number][] = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

export function planRoads(inp: PlanInput): PlannedRoad[] {
  const h = inp.cell ?? 2.5, coastGap = inp.coastGap ?? 4, areaGap = inp.areaGap ?? 4.5;
  const xs = inp.coast.map((p) => p[0]), zs = inp.coast.map((p) => p[1]);
  const x0 = Math.min(...xs), z0 = Math.min(...zs);
  const nx = Math.ceil((Math.max(...xs) - x0) / h) + 1, nz = Math.ceil((Math.max(...zs) - z0) / h) + 1;
  const N = nx * nz;
  const cx = (i: number) => x0 + ((i % nx) + 0.5) * h, cz = (i: number) => z0 + (Math.floor(i / nx) + 0.5) * h;
  const free = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const q: XZ = [cx(i), cz(i)];
    if (!inRing(q, inp.coast) || ringDist(q, inp.coast) < coastGap) continue;
    if (inp.blocks.some((r) => pointRectDist(q, r) < areaGap)) continue;
    free[i] = 1;
  }
  // clearance: distance (m) to the nearest blocked cell, by a two-pass chamfer transform
  const clear = new Float32Array(N).fill(1e9);
  for (let i = 0; i < N; i++) if (!free[i]) clear[i] = 0;
  const relax = (i: number, j: number, c: number) => { if (clear[j] + c < clear[i]) clear[i] = clear[j] + c; };
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const i = z * nx + x;
    if (x > 0) relax(i, i - 1, h);
    if (z > 0) { relax(i, i - nx, h); if (x > 0) relax(i, i - nx - 1, h * Math.SQRT2); if (x < nx - 1) relax(i, i - nx + 1, h * Math.SQRT2); }
  }
  for (let z = nz - 1; z >= 0; z--) for (let x = nx - 1; x >= 0; x--) {
    const i = z * nx + x;
    if (x < nx - 1) relax(i, i + 1, h);
    if (z < nz - 1) { relax(i, i + nx, h); if (x < nx - 1) relax(i, i + nx + 1, h * Math.SQRT2); if (x > 0) relax(i, i + nx - 1, h * Math.SQRT2); }
  }
  const nearest = (p: XZ): number => {
    let best = -1, bd = Infinity;
    const gx = Math.round((p[0] - x0) / h - 0.5), gz = Math.round((p[1] - z0) / h - 0.5);
    for (let rad = 0; rad < 40 && best < 0; rad++) {
      for (let z = gz - rad; z <= gz + rad; z++) for (let x = gx - rad; x <= gx + rad; x++) {
        if (x < 0 || z < 0 || x >= nx || z >= nz) continue;
        if (Math.max(Math.abs(x - gx), Math.abs(z - gz)) !== rad) continue;
        const i = z * nx + x;
        if (!free[i]) continue;
        const d = Math.hypot(cx(i) - p[0], cz(i) - p[1]);
        if (d < bd) { bd = d; best = i; }
      }
    }
    return best;
  };
  const attach = new Map<string, number>();
  for (const t of inp.terminals) { const c = nearest(t.out ?? t.p); if (c >= 0) attach.set(t.id, c); }
  const used = new Set<number>(); // edge keys: min * N + max
  const usedCell = new Uint8Array(N), nearUsed = new Uint8Array(N);
  const ek = (a: number, b: number) => (a < b ? a * N + b : b * N + a);
  const neighbours = (i: number): [number, number][] => {
    const x = i % nx, z = Math.floor(i / nx), out: [number, number][] = [];
    for (const [dx, dz, l] of DIRS) {
      const X = x + dx, Z = z + dz;
      if (X < 0 || Z < 0 || X >= nx || Z >= nz) continue;
      const j = Z * nx + X;
      // a diagonal step must not squeeze between two blocked cells
      if (dx && dz && (!free[z * nx + X] || !free[Z * nx + x])) continue;
      if (free[j]) out.push([j, l * h]);
    }
    return out;
  };
  const cost = (i: number, j: number, l: number) => {
    let c = l * (1 + 3 * Math.exp(-clear[j] / 3.5));
    if (used.has(ek(i, j))) c *= 0.3;
    else if (nearUsed[j] && !usedCell[j]) c *= 2.2;
    return c;
  };
  /** Cheapest path from `from` to any cell in `to` (cells), or null. */
  const route = (from: number, to: (i: number) => boolean): number[] | null => {
    const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
    const heap = new Heap();
    dist[from] = 0; heap.push(0, from);
    while (heap.size) {
      const [d, u] = heap.pop();
      if (d > dist[u]) continue;
      if (to(u)) {
        const path = [u];
        for (let v = u; prev[v] >= 0; v = prev[v]) path.push(prev[v]);
        return path.reverse();
      }
      for (const [v, l] of neighbours(u)) {
        const nd = d + cost(u, v, l);
        if (nd < dist[v] - 1e-9) { dist[v] = nd; prev[v] = u; heap.push(nd, v); }
      }
    }
    return null;
  };
  const mark = (path: number[]) => {
    for (let k = 0; k < path.length; k++) {
      const i = path[k];
      usedCell[i] = 1;
      for (const [j] of neighbours(i)) nearUsed[j] = 1;
      if (k) used.add(ek(path[k - 1], i));
    }
  };
  // heaviest traffic first, so lighter traffic joins the roads it already made
  const demands = [...inp.demands].filter((d) => attach.has(d.a) && attach.has(d.b) && d.a !== d.b)
    .sort((p, q) => q.w - p.w || (p.a + p.b < q.a + q.b ? -1 : 1));
  for (const d of demands) {
    const a = attach.get(d.a)!, b = attach.get(d.b)!;
    if (a === b) continue;
    const p = route(a, (i) => i === b);
    if (p) mark(p);
  }
  // every terminal joins the network; then every piece of the network joins the biggest one
  for (const t of inp.terminals) {
    const a = attach.get(t.id);
    if (a === undefined || usedCell[a]) continue;
    if (!used.size) { usedCell[a] = 1; continue; }
    const p = route(a, (i) => !!usedCell[i] && i !== a);
    if (p) mark(p);
  }
  for (let guard = 0; guard < 20; guard++) {
    const comp = components(N, used);
    if (comp.count <= 1) break;
    const sizes = new Map<number, number>();
    for (const c of comp.of.values()) sizes.set(c, (sizes.get(c) ?? 0) + 1);
    const big = [...sizes].sort((x, y) => y[1] - x[1])[0][0];
    const small = [...comp.of].find(([, c]) => c !== big)!;
    const p = route(small[0], (i) => comp.of.get(i) === big);
    if (!p) break;
    mark(p);
  }
  // the mesh that carries traffic: junctions where it branches or a terminal joins, chains between them
  const adj = new Map<number, number[]>();
  for (const e of used) {
    const a = Math.floor(e / N), b = e % N;
    adj.set(a, [...(adj.get(a) ?? []), b]);
    adj.set(b, [...(adj.get(b) ?? []), a]);
  }
  const term = new Set(attach.values());
  const isJ = (i: number) => (adj.get(i)?.length ?? 0) !== 2 || term.has(i);
  const seen = new Set<number>();
  const chains: number[][] = [];
  const walk = (start: number, next: number) => {
    const chain = [start, next];
    seen.add(ek(start, next));
    let prev = start, cur = next;
    while (!isJ(cur)) {
      const nxt = adj.get(cur)!.find((x) => x !== prev)!;
      if (seen.has(ek(cur, nxt))) break;
      seen.add(ek(cur, nxt));
      chain.push(nxt);
      prev = cur; cur = nxt;
    }
    chains.push(chain);
  };
  const cells = [...adj.keys()].sort((a, b) => a - b);
  for (const i of cells) if (isJ(i)) for (const j of adj.get(i)!) if (!seen.has(ek(i, j))) walk(i, j);
  // loops without a junction: cut them at their first cell
  for (const i of cells) for (const j of adj.get(i)!) if (!seen.has(ek(i, j))) { term.add(i); walk(i, j); }
  const jKey = (i: number) => `j:${Math.round(cx(i) * 100) / 100},${Math.round(cz(i) * 100) / 100}`;
  const radius = inp.radius ?? 9;
  const out: PlannedRoad[] = [];
  for (const ch of chains) {
    const pts = ch.map((i): XZ => [cx(i), cz(i)]);
    // a short link between two junctions has no room for a bend: straight
    const smooth = polyLength(pts) < 4 * h ? [pts[0], pts[pts.length - 1]] : roundCorners(simplifyDP(pts, h * 0.7), radius, 2.5);
    out.push({ a: jKey(ch[0]), b: jKey(ch[ch.length - 1]), pts: smooth.map(([x, z]) => [Math.round(x * 100) / 100, Math.round(z * 100) / 100] as XZ) });
  }
  // stubs from every terminal to the mesh
  for (const t of inp.terminals) {
    const c = attach.get(t.id);
    if (c === undefined || !adj.has(c)) continue;
    const cell: XZ = [cx(c), cz(c)];
    // a short leg after the stub's bend would make a sharp corner: go straight to the mesh then, else round the bend
    const pts: XZ[] = !t.out || Math.hypot(t.out[0] - cell[0], t.out[1] - cell[1]) < 4 ? [t.p, cell] : roundCorners([t.p, t.out, cell], 6, 1.5);
    out.push({ a: 't:' + t.id, b: jKey(c), pts: pts.map(([x, z]) => [Math.round(x * 100) / 100, Math.round(z * 100) / 100] as XZ) });
  }
  return out;
}

function components(N: number, used: Set<number>): { count: number; of: Map<number, number> } {
  const parent = new Map<number, number>();
  const find = (x: number): number => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  for (const e of used) {
    const a = Math.floor(e / N), b = e % N;
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const of = new Map<number, number>();
  for (const x of parent.keys()) of.set(x, find(x));
  return { count: new Set(of.values()).size, of };
}
