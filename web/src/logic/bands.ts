// One band per network segment and kind (docs/contract.md, "Two maps of one town", Drawing): whatever rides a
// segment (dependencies, traffic lines, resource uses, plan changes, streets) is summed per segment, kind and direction
// of travel, and drawn as ONE band there, never one line per pair. The two directions keep to their own side of the
// road (right-hand traffic), the kinds of one side lie in a fixed order from the centre line outwards, the width
// follows a log scale of the summed weight, and all bands of a segment together are never wider than the road under
// them, so lanes, doors and buildings stay visible. Bands that continue through a node form runs, which carry the
// (sparse) direction marks. Pure, no three.js.
import type { NetNode, Segment } from '../types';
import { offsetPolyline } from './flows';
import { dedupePts, polyLength, ribbon, type XZ } from './polyline';

/** Something that rides the network: a flow, a traffic line, a resource use, a line of a plan change, a street. */
export interface BandItem { id: string; kind: string; weight: number; segments: string[]; points: XZ[] }

export interface Band {
  /** `${seg}|${kind}|${dir}` */
  key: string;
  seg: string;
  kind: string;
  /** +1: travels from node a to node b of the segment, -1: from b to a */
  dir: 1 | -1;
  /** summed weight of the items on it */
  weight: number;
  /** the items riding it */
  ids: string[];
  /** metres */
  width: number;
  /** side offset of the band's centre from the road's centre line, in metres to the right of travel (> 0 on its own side) */
  offset: number;
}

export interface BandNet {
  segs: Map<string, Segment>;
  nodes: Map<string, NetNode>;
  pts(s: Segment): XZ[];
  segmentsOf?(points: XZ[]): string[];
}

export interface BandOpts {
  /** kinds in their fixed order, from the centre line outwards */
  order: readonly string[];
  /** the width of the road as drawn now (metres) */
  roadWidth: (s: Segment) => number;
  /** the width a band wants for its summed weight (metres), before the cap */
  want: (weight: number, kind: string, s: Segment) => number;
  /** the part of the road the bands may cover (0..1, default 0.9): a thin line where less is wanted */
  fill?: (s: Segment) => number;
  /** where only one direction rides a segment, it may use the whole road, centred (a road-wide band) */
  solo?: boolean;
}

/** The segments an item rides, each with the direction it travels them (unknown segment ids are dropped). */
export function travel(item: Pick<BandItem, 'segments' | 'points'>, net: BandNet): { seg: Segment; dir: 1 | -1 }[] {
  let ids = item.segments.filter((id) => net.segs.has(id));
  if (!ids.length && net.segmentsOf && item.points.length >= 2) ids = net.segmentsOf(item.points).filter((id) => net.segs.has(id));
  const segs = ids.map((id) => net.segs.get(id)!);
  const out: { seg: Segment; dir: 1 | -1 }[] = [];
  let at: string | null = null;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    let from: string | null = at === s.a || at === s.b ? at : null;
    if (!from) {
      // the start, or a gap in the chain: the end shared with the next segment is where this one goes to
      const next = segs[i + 1];
      if (next && next.id !== s.id && (s.b === next.a || s.b === next.b) && !(s.a === next.a || s.a === next.b)) from = s.a;
      else if (next && next.id !== s.id && (s.a === next.a || s.a === next.b) && !(s.b === next.a || s.b === next.b)) from = s.b;
      else from = nearerStart(s, item.points, net);
    }
    const dir: 1 | -1 = from === s.a ? 1 : -1;
    out.push({ seg: s, dir });
    at = dir > 0 ? s.b : s.a;
  }
  return out;
}

/** Which end of a segment an item's points reach first (by the index of the nearest point). */
function nearerStart(s: Segment, points: XZ[], net: BandNet): string {
  const a = net.nodes.get(s.a), b = net.nodes.get(s.b);
  if (!a || !b || points.length < 2) return s.a;
  const near = (n: NetNode) => { let best = 0, bd = Infinity; points.forEach((p, i) => { const d = Math.hypot(p[0] - n.x, p[1] - n.z); if (d < bd) { bd = d; best = i; } }); return best; };
  return near(a) <= near(b) ? s.a : s.b;
}

/** Default fill of the road: the bands keep a little kerb free. */
export const BAND_FILL = 0.9;

/** Sum the items per segment, kind and direction, and size and place the bands under the road-width cap. */
export function laneBands(items: BandItem[], net: BandNet, o: BandOpts): Band[] {
  const byKey = new Map<string, Band>();
  for (const it of items) {
    const seen = new Set<string>();
    for (const { seg, dir } of travel(it, net)) {
      const key = `${seg.id}|${it.kind}|${dir}`;
      // an item riding the same segment twice (a U-turn) counts once there
      if (seen.has(key)) continue;
      seen.add(key);
      let b = byKey.get(key);
      if (!b) { b = { key, seg: seg.id, kind: it.kind, dir, weight: 0, ids: [], width: 0, offset: 0 }; byKey.set(key, b); }
      b.weight += it.weight;
      b.ids.push(it.id);
    }
  }
  const bySeg = new Map<string, Band[]>();
  for (const b of byKey.values()) { const l = bySeg.get(b.seg); if (l) l.push(b); else bySeg.set(b.seg, [b]); }
  const rank = (k: string) => { const i = o.order.indexOf(k); return i < 0 ? o.order.length : i; };
  const out: Band[] = [];
  for (const [segId, list] of bySeg) {
    const s = net.segs.get(segId)!;
    const road = Math.max(0, o.roadWidth(s));
    const fill = Math.max(0, Math.min(BAND_FILL, o.fill ? o.fill(s) : BAND_FILL));
    // each direction has its own half of the road; a little gap at the centre line and between bands
    const half = (road * fill) / 2;
    const gap = Math.min(0.12, half * 0.08);
    const alone = !!o.solo && !(list.some((b) => b.dir === 1) && list.some((b) => b.dir === -1));
    for (const dir of [1, -1] as const) {
      const side = list.filter((b) => b.dir === dir).sort((x, y) => rank(x.kind) - rank(y.kind) || (x.kind < y.kind ? -1 : 1));
      if (!side.length) continue;
      const room = Math.max(0, (alone ? 2 * half : half - gap / 2) - gap * (side.length - 1));
      const want = side.map((b) => Math.max(0, o.want(b.weight, b.kind, s)));
      const sum = want.reduce((a, x) => a + x, 0);
      const k = sum > room && sum > 0 ? room / sum : 1;
      // alone on the road: the bands lie centred across it
      let at = alone ? -Math.min(room, sum * k + gap * (side.length - 1)) / 2 : gap / 2;
      side.forEach((b, i) => {
        b.width = want[i] * k;
        b.offset = at + b.width / 2;
        at += b.width + gap;
        out.push(b);
      });
    }
  }
  return out;
}

/** Sum of the band widths per segment (for the cap check). */
export function widthPerSegment(bands: Band[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const b of bands) m.set(b.seg, (m.get(b.seg) ?? 0) + b.width);
  return m;
}

/** The centre line of a band in its direction of travel, moved to its place on the road. */
export function bandLine(b: Band, net: BandNet): XZ[] {
  const s = net.segs.get(b.seg);
  if (!s) return [];
  const p = dedupePts(net.pts(s));
  return offsetPolyline(b.dir > 0 ? p : [...p].reverse(), b.offset);
}

/** Triangles of a band (or a stripe of it: `from`..`to` across its width, 0 = the side nearer the centre line). */
export function bandTris(b: Band, net: BandNet, from = 0, to = 1): XZ[] {
  const s = net.segs.get(b.seg);
  if (!s || b.width <= 0) return [];
  const p = dedupePts(net.pts(s));
  const off = b.offset - b.width / 2 + b.width * (from + to) / 2;
  return ribbon(offsetPolyline(b.dir > 0 ? p : [...p].reverse(), off), b.width * (to - from));
}

/**
 * Runs: bands of one kind that continue through a node, where exactly one band of that kind leaves the node in the
 * direction of travel and exactly one arrives. A run is a polyline (the band centre lines joined) with the narrowest
 * width on it, for the direction marks.
 */
export function bandRuns(bands: Band[], net: BandNet): { bands: Band[]; line: XZ[]; width: number }[] {
  const ends = (b: Band) => { const s = net.segs.get(b.seg)!; return b.dir > 0 ? [s.a, s.b] : [s.b, s.a]; };
  const out = new Map<string, Band[]>(), inc = new Map<string, Band[]>();
  const push = (m: Map<string, Band[]>, k: string, b: Band) => { const l = m.get(k); if (l) l.push(b); else m.set(k, [b]); };
  for (const b of bands) { if (!net.segs.has(b.seg)) continue; const [a, z] = ends(b); push(out, a + '|' + b.kind, b); push(inc, z + '|' + b.kind, b); }
  const next = (b: Band): Band | null => {
    const z = ends(b)[1], o = out.get(z + '|' + b.kind), i = inc.get(z + '|' + b.kind);
    return o?.length === 1 && i?.length === 1 && o[0].seg !== b.seg ? o[0] : null;
  };
  const hasPrev = new Set<string>();
  for (const b of bands) { const n = net.segs.has(b.seg) ? next(b) : null; if (n) hasPrev.add(n.key); }
  const done = new Set<string>(), runs: { bands: Band[]; line: XZ[]; width: number }[] = [];
  const walk = (start: Band) => {
    const chain: Band[] = [];
    for (let b: Band | null = start; b && !done.has(b.key); b = next(b)) { done.add(b.key); chain.push(b); }
    const line: XZ[] = [];
    for (const b of chain) for (const q of bandLine(b, net)) { const l = line[line.length - 1]; if (!l || Math.hypot(l[0] - q[0], l[1] - q[1]) > 1e-6) line.push(q); }
    runs.push({ bands: chain, line, width: Math.min(...chain.map((b) => b.width)) });
  };
  for (const b of bands) if (net.segs.has(b.seg) && !hasPrev.has(b.key) && !done.has(b.key)) walk(b);
  // closed loops have no start: begin anywhere
  for (const b of bands) if (net.segs.has(b.seg) && !done.has(b.key)) walk(b);
  return runs;
}

/**
 * Small chevrons along a run every `spacing` metres (the first half a spacing in), pointing in travel direction,
 * never wider than 1.1x the band and skipped where the line bends sharply. A run shorter than `spacing` gets one
 * chevron in its middle when it is at least `min` metres long. `thick`: the stroke, as a part of the chevron's size.
 */
export function runChevrons(line: XZ[], width: number, spacing: number, min = 6, thick = 0.38): XZ[] {
  const p = dedupePts(line), out: XZ[] = [];
  if (p.length < 2 || width <= 0) return out;
  const cum = [0];
  for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const total = cum[cum.length - 1];
  const at = (d: number): XZ => {
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
    const f = (d - cum[lo]) / (cum[hi] - cum[lo] || 1);
    return [p[lo][0] + (p[hi][0] - p[lo][0]) * f, p[lo][1] + (p[hi][1] - p[lo][1]) * f];
  };
  const size = width * 0.55;
  const spots: number[] = [];
  if (total < spacing) { if (total >= min) spots.push(total / 2); } else for (let s = spacing / 2; s < total - size; s += spacing) spots.push(s);
  for (const s of spots) {
    if (s < size) continue;
    const a = at(s - size), c = at(s), b = at(Math.min(total, s + size));
    const ax = c[0] - a[0], az = c[1] - a[1], bx = b[0] - c[0], bz = b[1] - c[1];
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-6 || lb < 1e-6 || (ax * bx + az * bz) / (la * lb) < 0.82) continue;
    const dl = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / dl, uz = (b[1] - a[1]) / dl, nx = -uz, nz = ux;
    const tipX = c[0] + ux * size * 0.8, tipZ = c[1] + uz * size * 0.8, t = size * thick;
    for (const side of [1, -1]) {
      const bxx = c[0] - ux * size * 0.5 + nx * size * side, bzz = c[1] - uz * size * 0.5 + nz * size * side;
      out.push([bxx, bzz], [tipX, tipZ], [bxx + ux * t, bzz + uz * t], [tipX, tipZ], [tipX - ux * t, tipZ - uz * t], [bxx + ux * t, bzz + uz * t]);
    }
  }
  return out;
}

/** Length of a run's line (for tests and spacing decisions). */
export const runLength = (r: { line: XZ[] }): number => polyLength(r.line);

/**
 * The path a cart drives on one item: the centre lines of the item's own kind band on each segment it rides, joined
 * in travel order (so the cart keeps to its lane, on its side of the road).
 */
export function lanePath(item: BandItem, bands: Map<string, Band>, net: BandNet): XZ[] {
  const out: XZ[] = [];
  for (const { seg, dir } of travel(item, net)) {
    const b = bands.get(`${seg.id}|${item.kind}|${dir}`);
    const line = b ? bandLine(b, net) : (dir > 0 ? net.pts(seg) : [...net.pts(seg)].reverse());
    for (const q of line) { const l = out[out.length - 1]; if (!l || Math.hypot(l[0] - q[0], l[1] - q[1]) > 1e-6) out.push(q); }
  }
  return out.length >= 2 ? out : item.points;
}

/**
 * The stretch an item's arrowhead points along: the drive into the door where the item ends on one (so the head points
 * into the lot, not along the lane it came by), else its whole lane path.
 */
export function headLine(item: BandItem, bands: Map<string, Band>, net: BandNet): XZ[] {
  const tr = travel(item, net), last = tr[tr.length - 1];
  if (last && tr.length > 1 && last.seg.level === 'drive') {
    const b = bands.get(`${last.seg.id}|${item.kind}|${last.dir}`);
    const line = dedupePts(b ? bandLine(b, net) : (last.dir > 0 ? net.pts(last.seg) : [...net.pts(last.seg)].reverse()));
    if (line.length >= 2 && polyLength(line) > 0.2) return line;
  }
  return lanePath(item, bands, net);
}
