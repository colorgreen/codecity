// The planned road network as data: lookups, road widths by level and load, ground triangles along the (curved)
// segments with round joints at the nodes, and the segments a route or a polyline rides. Pure, no three.js.
import type { NetNode, Network, Route, Segment, SegmentLevel } from '../types';
import { dedupePts, disc, ribbon, type XZ } from './polyline';

export type { XZ } from './polyline';

export const LEVELS: SegmentLevel[] = ['bridge', 'ferry', 'avenue', 'lane', 'drive'];
/** Rank of a level: lower is more important. */
export const LEVEL_RANK: Record<SegmentLevel, number> = { bridge: 0, ferry: 1, avenue: 1, lane: 2, drive: 3 };
/** Width of an unloaded segment and the widest it gets under load (metres). A ferry is a dashed line on the water. */
export const LEVEL_W: Record<SegmentLevel, [number, number]> = {
  bridge: [3.2, 5.2], ferry: [0.55, 0.8], avenue: [2.2, 3.4], lane: [1.05, 1.5], drive: [0.6, 0.75],
};
/** Major levels stay visible from far away; minor ones fade in when the camera is close. */
export const isMajor = (l: SegmentLevel): boolean => l === 'bridge' || l === 'ferry' || l === 'avenue';
/** Levels drawn as land roads (bridges have their own deck, ferries their own dashes). */
export const onLand = (l: SegmentLevel): boolean => l === 'avenue' || l === 'lane' || l === 'drive';

/** Width of a segment: grows gently (logarithmically) with its load and is clamped to the level's maximum. */
export function segmentWidth(level: SegmentLevel, load: number): number {
  const [base, max] = LEVEL_W[level] ?? LEVEL_W.lane;
  return Math.min(max, base * (1 + 0.13 * Math.log2(1 + Math.max(0, load))));
}

export const segLoad = (s: Pick<Segment, 'routes' | 'imports'>): number => (s.routes || 0) + (s.imports || 0);

const posKey = (x: number, z: number) => `${Math.round(x * 20) / 20},${Math.round(z * 20) / 20}`;

export class NetIndex {
  nodes = new Map<string, NetNode>();
  segs = new Map<string, Segment>();
  byNode = new Map<string, Segment[]>();
  /** node ids by rounded position (polylines sent without segment ids) */
  private at = new Map<string, string>();
  /** straight two-point segments bucketed by their fixed coordinate (axis-aligned lookups of an older server) */
  private lines = new Map<string, Segment[]>();

  constructor(public net: Network) {
    for (const n of net.nodes) { this.nodes.set(n.id, n); this.at.set(posKey(n.x, n.z), n.id); }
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

  /** The polyline of a segment from node a to node b (the two nodes when it has no points of its own). */
  pts(s: Segment): XZ[] {
    if (s.points && s.points.length >= 2) return s.points;
    const [a, b] = this.ends(s);
    return [[a.x, a.z], [b.x, b.z]];
  }

  /** The polyline of a segment in travel direction, starting at node `from`. */
  ptsFrom(s: Segment, from: string): XZ[] { return from === s.a ? this.pts(s) : [...this.pts(s)].reverse(); }

  private lineKey(s: Segment): string | null {
    if (s.points && s.points.length > 2) return null;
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

  /** The segment joining two nodes, if any. */
  between(a: string, b: string): Segment | undefined {
    return this.byNode.get(a)?.find((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a));
  }

  /**
   * Segment ids a polyline rides (for routes or flows sent without `segments`): the points that are nodes are walked
   * in order and joined by the segment between them; a straight piece between two points of an older,
   * axis-aligned network is matched to the segments lying on it.
   */
  segmentsOf(points: XZ[]): string[] {
    const out: string[] = [];
    const push = (id: string) => { if (out[out.length - 1] !== id) out.push(id); };
    let last: string | null = null;
    for (let i = 0; i < points.length; i++) {
      const id = this.at.get(posKey(points[i][0], points[i][1]));
      if (id) {
        const s = last && last !== id ? this.between(last, id) : undefined;
        if (s) push(s.id);
        else if (last && i > 0) for (const x of this.along(points[i - 1], points[i])) push(x.id);
        last = id;
      } else if (i > 0) for (const x of this.along(points[i - 1], points[i])) push(x.id);
    }
    return out;
  }

  /** The segments of a route: its own list (unknown ids dropped), or the network under its points. */
  routeSegments(r: Pick<Route, 'segments' | 'points'>): string[] {
    const own = (r.segments ?? []).filter((id) => this.segs.has(id));
    return own.length ? own : this.segmentsOf(r.points ?? []);
  }
}

/**
 * Ground triangles of a set of segments: a ribbon along each segment's points (mitred joins) and a round joint at
 * every node where two or more of them meet, as wide as the widest road there, so corners, tees and crossings have
 * no gaps. `grow` widens everything (outlines, highlights).
 */
export function roadTris(segments: Segment[], idx: Pick<NetIndex, 'pts' | 'nodes'>, widthOf: (s: Segment) => number, grow = 0): XZ[] {
  const out: XZ[] = [];
  const joint = new Map<string, { n: number; w: number }>();
  for (const s of segments) {
    const w = widthOf(s) + grow * 2;
    out.push(...ribbon(dedupePts(idx.pts(s)), w));
    for (const id of [s.a, s.b]) { const j = joint.get(id) ?? { n: 0, w: 0 }; j.n++; j.w = Math.max(j.w, w); joint.set(id, j); }
  }
  for (const [id, j] of joint) {
    if (j.n < 2) continue;
    const n = idx.nodes.get(id);
    if (n) out.push(...disc(n.x, n.z, j.w / 2, j.w > 2.5 ? 16 : 10));
  }
  return out;
}

/** Steps of the far-view road scale (so geometry is rebuilt only when a step is crossed). */
export const ROAD_SCALES = [1, 1.25, 1.6, 2, 2.5, 3] as const;
/**
 * From far away roads are drawn wider, as on a map, so the network (and the bands, which never get wider than the road
 * under them) stays readable: the widest avenue keeps about 10 px while it can, at most three times its width. Avenues
 * run in the 14 m of green between estates, so even then they stay off the buildings; lanes are faded out at that zoom.
 */
export function roadScale(ppm: number): number {
  const want = 10 / (Math.max(0.05, ppm) * LEVEL_W.avenue[1]);
  return ROAD_SCALES.find((x) => x >= want * 0.95) ?? ROAD_SCALES[ROAD_SCALES.length - 1];
}

/**
 * Width of a road as drawn at a road scale: bridges are their own deck (`deck` from the terrain), every other level
 * its width by load times the scale.
 */
export function drawnWidth(s: Pick<Segment, 'level' | 'routes' | 'imports'>, scale: number, deck?: number): number {
  if (s.level === 'bridge') return deck ?? segmentWidth('bridge', segLoad(s));
  return segmentWidth(s.level, segLoad(s)) * scale;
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
