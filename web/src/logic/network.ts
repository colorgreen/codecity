// The planned road network as data: lookups, road widths by level and load, ground quads with clean joints, and the
// segments a route or a polyline rides. Pure, no three.js.
import type { NetNode, Network, Route, Segment, SegmentLevel } from '../types';

export type XZ = [number, number];

export const LEVELS: SegmentLevel[] = ['highway', 'avenue', 'lane', 'drive'];
/** Rank of a level: lower is more important. */
export const LEVEL_RANK: Record<SegmentLevel, number> = { highway: 0, avenue: 1, lane: 2, drive: 3 };
/** Width of an unloaded segment and the widest it gets under load (metres). */
export const LEVEL_W: Record<SegmentLevel, [number, number]> = {
  highway: [3.4, 5.2], avenue: [2.0, 3.2], lane: [1.05, 1.5], drive: [0.6, 0.75],
};
/** Major levels stay visible from far away; minor ones fade in when the camera is close. */
export const isMajor = (l: SegmentLevel): boolean => l === 'highway' || l === 'avenue';

/** Width of a segment: grows gently (logarithmically) with its load and is clamped to the level's maximum. */
export function segmentWidth(level: SegmentLevel, load: number): number {
  const [base, max] = LEVEL_W[level] ?? LEVEL_W.lane;
  return Math.min(max, base * (1 + 0.13 * Math.log2(1 + Math.max(0, load))));
}

export const segLoad = (s: Pick<Segment, 'routes' | 'imports'>): number => (s.routes || 0) + (s.imports || 0);

export class NetIndex {
  nodes = new Map<string, NetNode>();
  segs = new Map<string, Segment>();
  byNode = new Map<string, Segment[]>();
  /** segments bucketed by their fixed coordinate (axis-aligned lookups for polylines) */
  private lines = new Map<string, Segment[]>();

  constructor(public net: Network) {
    for (const n of net.nodes) this.nodes.set(n.id, n);
    for (const s of net.segments) {
      if (!this.nodes.has(s.a) || !this.nodes.has(s.b)) continue;
      this.segs.set(s.id, s);
      for (const id of [s.a, s.b]) { const l = this.byNode.get(id); if (l) l.push(s); else this.byNode.set(id, [s]); }
      const k = this.lineKey(s);
      if (k) { const l = this.lines.get(k); if (l) l.push(s); else this.lines.set(k, [s]); }
    }
  }

  get empty(): boolean { return this.segs.size === 0; }

  ends(s: Segment): [NetNode, NetNode] { return [this.nodes.get(s.a)!, this.nodes.get(s.b)!]; }

  private lineKey(s: Segment): string | null {
    const [a, b] = this.ends(s);
    if (Math.abs(a.z - b.z) < 1e-6) return 'h:' + a.z.toFixed(2);
    if (Math.abs(a.x - b.x) < 1e-6) return 'v:' + a.x.toFixed(2);
    return null;
  }

  /** Segments lying on the straight piece a-b (axis-aligned), in travel order. */
  along(a: XZ, b: XZ): Segment[] {
    const horiz = Math.abs(a[1] - b[1]) < 1e-6, vert = Math.abs(a[0] - b[0]) < 1e-6;
    if (horiz === vert) return [];
    const list = this.lines.get(horiz ? 'h:' + a[1].toFixed(2) : 'v:' + a[0].toFixed(2)) ?? [];
    const lo = Math.min(horiz ? a[0] : a[1], horiz ? b[0] : b[1]), hi = Math.max(horiz ? a[0] : a[1], horiz ? b[0] : b[1]);
    const out: { s: Segment; t: number }[] = [];
    for (const s of list) {
      const [p, q] = this.ends(s);
      const s0 = Math.min(horiz ? p.x : p.z, horiz ? q.x : q.z), s1 = Math.max(horiz ? p.x : p.z, horiz ? q.x : q.z);
      if (s0 >= lo - 0.01 && s1 <= hi + 0.01 && s1 - s0 > 1e-6) out.push({ s, t: s0 });
    }
    const forward = horiz ? b[0] >= a[0] : b[1] >= a[1];
    out.sort((x, y) => (forward ? x.t - y.t : y.t - x.t));
    return out.map((o) => o.s);
  }

  /** Segment ids a polyline rides (for routes or flows sent without `segments`). */
  segmentsOf(points: XZ[]): string[] {
    const out: string[] = [];
    for (let i = 1; i < points.length; i++) for (const s of this.along(points[i - 1], points[i])) if (out[out.length - 1] !== s.id) out.push(s.id);
    return out;
  }

  /** The segments of a route: its own list (unknown ids dropped), or the network under its points. */
  routeSegments(r: Pick<Route, 'segments' | 'points'>): string[] {
    const own = (r.segments ?? []).filter((id) => this.segs.has(id));
    return own.length ? own : this.segmentsOf(r.points ?? []);
  }
}

/** A flat quad on the ground: four corners in order, its level and the segment or node it draws. */
export interface Quad { level: SegmentLevel; pts: [XZ, XZ, XZ, XZ]; seg?: string; node?: string }

/**
 * Ground quads of a set of segments with clean joints. Every node where segments meet gets a pad as wide as the
 * widest crossing segments (x extent from the vertical ones, z extent from the horizontal ones); segments stop at
 * the pad's edge. So corners, tees and crossings have no gaps and no overlaps; a straight run through a node needs no pad.
 * `grow` widens everything (outlines, highlights).
 */
export function roadQuads(segments: Segment[], nodes: Map<string, NetNode>, widthOf: (s: Segment) => number, grow = 0): Quad[] {
  const at = new Map<string, Segment[]>();
  for (const s of segments) for (const id of [s.a, s.b]) { const l = at.get(id); if (l) l.push(s); else at.set(id, [s]); }
  const w = new Map(segments.map((s) => [s.id, widthOf(s) + grow * 2]));
  const isVert = (s: Segment) => { const a = nodes.get(s.a)!, b = nodes.get(s.b)!; return Math.abs(b.z - a.z) > Math.abs(b.x - a.x); };
  const pads = new Map<string, { hx: number; hz: number; level: SegmentLevel }>();
  for (const [id, list] of at) {
    if (list.length < 2) continue;
    let hx = 0, hz = 0, level: SegmentLevel = 'drive';
    for (const s of list) {
      if (isVert(s)) hx = Math.max(hx, w.get(s.id)! / 2); else hz = Math.max(hz, w.get(s.id)! / 2);
      if (LEVEL_RANK[s.level] < LEVEL_RANK[level]) level = s.level;
    }
    if (hx > 0 && hz > 0) pads.set(id, { hx, hz, level });
    else pads.set(id, { hx: 0, hz: 0, level }); // straight run: no pad, no trim
  }
  const out: Quad[] = [];
  for (const s of segments) {
    const a = nodes.get(s.a), b = nodes.get(s.b);
    if (!a || !b) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-6) continue;
    const ux = (b.x - a.x) / len, uz = (b.z - a.z) / len;
    const vert = isVert(s);
    const trim = (id: string) => { const p = pads.get(id); return p ? (vert ? p.hz : p.hx) : 0; };
    const ta = trim(s.a), tb = trim(s.b);
    if (ta + tb >= len - 1e-6) continue; // covered by the pads
    const hw = w.get(s.id)! / 2, nx = -uz * hw, nz = ux * hw;
    const sx = a.x + ux * ta, sz = a.z + uz * ta, ex = b.x - ux * tb, ez = b.z - uz * tb;
    out.push({ level: s.level, seg: s.id, pts: [[sx + nx, sz + nz], [ex + nx, ez + nz], [ex - nx, ez - nz], [sx - nx, sz - nz]] });
  }
  for (const [id, p] of pads) {
    if (!p.hx || !p.hz) continue;
    const n = nodes.get(id)!;
    out.push({ level: p.level, node: id, pts: [[n.x - p.hx, n.z - p.hz], [n.x + p.hx, n.z - p.hz], [n.x + p.hx, n.z + p.hz], [n.x - p.hx, n.z + p.hz]] });
  }
  return out;
}

/** True when two axis-aligned quads overlap with positive area (joint checks). */
export function quadsOverlap(p: Quad, q: Quad, eps = 1e-4): boolean {
  const bb = (x: Quad) => {
    const xs = x.pts.map((v) => v[0]), zs = x.pts.map((v) => v[1]);
    return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
  };
  const [a0, a1, a2, a3] = bb(p), [b0, b1, b2, b3] = bb(q);
  return Math.min(a2, b2) - Math.max(a0, b0) > eps && Math.min(a3, b3) - Math.max(a1, b1) > eps;
}

/** Pixels per metre at the camera target: the measure for the level of detail. */
export function pixelsPerMetre(viewportH: number, distance: number, fovDeg = 45): number {
  return viewportH / (2 * Math.max(1, distance) * Math.tan((fovDeg * Math.PI) / 360));
}

/** Opacity of lanes and drives by zoom: hidden when a lane would be thinner than ~4 px, fully shown from ~7 px. */
export function minorOpacity(ppm: number): number {
  const lanePx = ppm * LEVEL_W.lane[0];
  return Math.max(0, Math.min(1, (lanePx - 4) / 3));
}
