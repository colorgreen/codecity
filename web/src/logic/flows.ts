// Flows between estates and cities: colour by flags, width by volume, bands offset to the right-hand side of travel
// (so opposite flows on one road are both readable and flows sharing a stretch lie side by side), arrowheads, and
// plain-language explanations of the flags. Pure, no three.js.
import type { Flow, FlowFlag, Route, Street } from '../types';
import type { AreaTree } from './areas';
import type { XZ } from './network';

export type FlowTone = 'clean' | 'warn' | 'bad';
/** Red: cycles and imports between cities; amber: mutual imports and upward imports; neutral otherwise. */
export function flowTone(flags: FlowFlag[]): FlowTone {
  if (flags.includes('cycle') || flags.includes('cross-city')) return 'bad';
  if (flags.includes('mutual') || flags.includes('upward')) return 'warn';
  return 'clean';
}
export const FLOW_COL: Record<FlowTone, number> = { clean: 0x546a86, warn: 0xf2a516, bad: 0xd8362f };
export const FLOW_TONE_LABEL: Record<FlowTone, string> = { clean: 'czysta zależność', warn: 'podejrzana', bad: 'zła architektura' };

export const FLAG_LABEL: Record<FlowFlag, string> = {
  mutual: 'wzajemne importy', cycle: 'cykl osiedli', 'cross-city': 'import między miastami', upward: 'import w górę warstw',
};
/** One plain sentence per flag: why it is suspicious. */
export const FLAG_WHY: Record<FlowFlag, string> = {
  mutual: 'Oba osiedla importują się nawzajem, więc żadnego nie da się zmienić ani przetestować bez drugiego: to jeden moduł rozcięty na dwa katalogi.',
  cycle: 'Ta zależność zamyka cykl kilku osiedli, więc zmiana w dowolnym z nich może wrócić do niego samego okrężną drogą.',
  'cross-city': 'Kod jednego komponentu importuje pliki innego zamiast iść przez API, więc komponenty nie dadzą się wdrożyć ani zmienić osobno.',
  upward: 'Niższa warstwa importuje wyższą (np. logika handler API albo wspólny kod konkretną funkcję), więc zależności biegną pod prąd.',
};

export const flowWeight = (f: Pick<Flow, 'imports' | 'calls'>): number => (f.imports || 0) + (f.calls || 0);
/** Band width by volume (logarithmic, clamped). */
export function flowWidth(weight: number): number {
  return Math.max(0.45, Math.min(1.8, 0.45 + 0.3 * Math.log2(1 + Math.max(0, weight))));
}

/** Drop repeated points. */
export function dedupe(points: XZ[]): XZ[] {
  const p: XZ[] = [];
  for (const q of points) if (!p.length || Math.hypot(q[0] - p[p.length - 1][0], q[1] - p[p.length - 1][1]) > 1e-6) p.push(q);
  return p;
}

/** Drop repeated points and middle points of straight runs. */
export function simplify(points: XZ[]): XZ[] {
  const p = dedupe(points);
  if (p.length < 3) return p;
  const out: XZ[] = [p[0]];
  for (let i = 1; i < p.length - 1; i++) {
    const a = out[out.length - 1], b = p[i], c = p[i + 1];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
    if (Math.abs(cross) > 1e-6 || dot < 0) out.push(b);
  }
  out.push(p[p.length - 1]);
  return out;
}

/** Right-hand normal of travel along (dx, dz) on the ground (y up, north = -z): east-bound traffic keeps south. */
export const rightOf = (dx: number, dz: number): XZ => { const l = Math.hypot(dx, dz) || 1; return [-dz / l, dx / l]; };

/**
 * A polyline moved sideways (positive = right-hand side of travel). `d` is one offset, or one per piece (between
 * consecutive distinct points). Corners are mitred; where the offset changes on a straight run the line moves over
 * with a short 45° jog.
 */
export function offsetPolyline(points: XZ[], d: number | number[]): XZ[] {
  const p = dedupe(points);
  if (p.length < 2) return p.map((q) => [q[0], q[1]] as XZ);
  const D = (i: number) => (typeof d === 'number' ? d : d[Math.min(i, d.length - 1)] ?? 0);
  const n = (i: number) => rightOf(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]);
  const len = (i: number) => Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]);
  const out: XZ[] = [[p[0][0] + n(0)[0] * D(0), p[0][1] + n(0)[1] * D(0)]];
  for (let i = 1; i < p.length - 1; i++) {
    const a = n(i - 1), b = n(i), da = D(i - 1), db = D(i), q = p[i];
    const cross = a[0] * b[1] - a[1] * b[0], dot = a[0] * b[0] + a[1] * b[1];
    if (Math.abs(cross) < 1e-6) {
      if (dot > 0 && Math.abs(da - db) < 1e-6) { out.push([q[0] + a[0] * da, q[1] + a[1] * da]); continue; }
      // straight on with a new offset (a jog) or a U-turn: end the old lane, start the new one a little further on
      out.push([q[0] + a[0] * da, q[1] + a[1] * da]);
      const u: XZ = [b[1], -b[0]]; // travel direction of the next piece (b = (-dz, dx) is its right normal)
      const j = dot > 0 ? Math.min(Math.abs(db - da), len(i) / 2) : 0;
      out.push([q[0] + u[0] * j + b[0] * db, q[1] + u[1] * j + b[1] * db]);
    } else if (Math.abs(dot) < 1e-6) {
      out.push([q[0] + a[0] * da + b[0] * db, q[1] + a[1] * da + b[1] * db]);
    } else {
      const k = (da + db) / 2 / Math.max(0.2, 1 + dot);
      out.push([q[0] + (a[0] + b[0]) * k, q[1] + (a[1] + b[1]) * k]);
    }
  }
  const last = p.length - 2;
  out.push([p[last + 1][0] + n(last)[0] * D(last), p[last + 1][1] + n(last)[1] * D(last)]);
  return out;
}

/**
 * Directed straight pieces of a polyline (one per pair of consecutive distinct points), bucketed for overlap tests by
 * their line: the direction (whole degrees) and the side distance of the line from the origin (0.3 m steps); lo/hi
 * are the ends along that direction. Two flows on the same road share its points exactly, so they land in the same
 * bucket on straight and curved roads alike; opposite directions never share one.
 */
interface Piece { key: string | null; lo: number; hi: number }
function pieces(points: XZ[]): Piece[] {
  const p = dedupe(points), out: Piece[] = [];
  for (let i = 1; i < p.length; i++) {
    const [ax, az] = p[i - 1], [bx, bz] = p[i];
    if (Math.hypot(bx - ax, bz - az) < 0.05) { out.push({ key: null, lo: 0, hi: 0 }); continue; }
    const deg = ((Math.round((Math.atan2(bz - az, bx - ax) * 180) / Math.PI) % 360) + 360) % 360;
    const t = (deg * Math.PI) / 180, ux = Math.cos(t), uz = Math.sin(t);
    const side = Math.round((-uz * ax + ux * az) / 0.3);
    const a = ux * ax + uz * az, b = ux * bx + uz * bz;
    out.push({ key: `${deg}|${side}`, lo: Math.min(a, b), hi: Math.max(a, b) });
  }
  return out;
}

export const FLOW_GAP = 0.25;
export const MAX_SLOTS = 4;

/**
 * Side offsets of flow bands, one per piece of each flow. Where flows run the same stretch in the same direction they
 * take different slots (heaviest first, nearest the centre line), stacked to the right of travel; elsewhere a flow
 * keeps to slot 0, next to the centre line. Opposite directions never share a side.
 */
export function flowOffsets(flows: { id: string; points: XZ[]; width: number; weight: number }[]): Map<string, number[]> {
  const order = [...flows].sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1));
  const taken = new Map<string, { lo: number; hi: number; slot: number; width: number }[]>();
  const placed = new Map<string, { ps: Piece[]; slots: number[]; width: number }>();
  const overlaps = (a: { lo: number; hi: number }, b: { lo: number; hi: number }) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > 0.5;
  for (const f of order) {
    const ps = pieces(f.points);
    const slots = ps.map((p) => {
      if (!p.key) return 0;
      const list = taken.get(p.key) ?? [];
      let slot = 0;
      while (slot < MAX_SLOTS - 1 && list.some((t) => t.slot === slot && overlaps(t, p))) slot++;
      list.push({ lo: p.lo, hi: p.hi, slot, width: f.width });
      taken.set(p.key, list);
      return slot;
    });
    placed.set(f.id, { ps, slots, width: f.width });
  }
  const out = new Map<string, number[]>();
  for (const [id, { ps, slots, width }] of placed) {
    out.set(id, ps.map((p, i) => {
      let off = FLOW_GAP;
      const list = p.key ? taken.get(p.key) ?? [] : [];
      for (let k = 0; k < slots[i]; k++) off += Math.max(0, ...list.filter((t) => t.slot === k && overlaps(t, p)).map((t) => t.width)) + FLOW_GAP;
      return off + width / 2;
    }));
  }
  return out;
}

/** Length of a polyline. */
const lengthOf = (p: XZ[]) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);

/** Triangles of a band: a ribbon `width` wide along the offset centre line, ending in an arrowhead. */
export function bandTriangles(points: XZ[], offset: number | number[], width: number): XZ[] {
  const c = offsetPolyline(points, offset);
  if (c.length < 2) return [];
  const total = lengthOf(c);
  const head = Math.min(total * 0.45, Math.max(1.8, width * 2.2));
  // cut the last `head` metres off for the arrowhead
  const body: XZ[] = [c[0]];
  let left = total - head;
  for (let i = 1; i < c.length && left > 1e-6; i++) {
    const l = Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]);
    if (l >= left) { const f = left / l; body.push([c[i - 1][0] + (c[i][0] - c[i - 1][0]) * f, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * f]); left = 0; } else { body.push(c[i]); left -= l; }
  }
  const out: XZ[] = [];
  const b = dedupe(body);
  if (b.length >= 2) {
    const l = offsetPolyline(b, -width / 2), r = offsetPolyline(b, width / 2);
    for (let i = 1; i < l.length; i++) out.push(l[i - 1], l[i], r[i], l[i - 1], r[i], r[i - 1]);
  }
  // arrowhead from the end of the body to the destination
  const tail = b[b.length - 1], tip = c[c.length - 1];
  const dir = b.length >= 2 || Math.hypot(tip[0] - tail[0], tip[1] - tail[1]) > 1e-6 ? [tip[0] - tail[0], tip[1] - tail[1]] : [c[1][0] - c[0][0], c[1][1] - c[0][1]];
  const n = rightOf(dir[0], dir[1]);
  const hw = Math.max(width * 1.1, 0.8);
  out.push([tail[0] - n[0] * hw, tail[1] - n[1] * hw], tip, [tail[0] + n[0] * hw, tail[1] + n[1] * hw]);
  return out;
}

/**
 * Chevrons along a band (every `spacing` metres, pointing in travel direction), as triangles. Positions and
 * directions are taken by length along the line, so chevrons sit on curved roads (many short pieces) as well as on
 * straight ones; a chevron is skipped where the line bends sharply under it.
 */
export function chevronTriangles(points: XZ[], offset: number | number[], width: number, spacing = 7): XZ[] {
  const p = dedupe(offsetPolyline(points, offset));
  const out: XZ[] = [];
  if (p.length < 2) return out;
  const cum = [0];
  for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const total = cum[cum.length - 1];
  const at = (d: number): XZ => {
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
    const f = (d - cum[lo]) / (cum[hi] - cum[lo] || 1);
    return [p[lo][0] + (p[hi][0] - p[lo][0]) * f, p[lo][1] + (p[hi][1] - p[lo][1]) * f];
  };
  const head = Math.max(1.8, width * 2.2);
  const size = Math.max(0.32, width * 0.4);
  for (let s = spacing * 0.6; s < total - head - size; s += spacing) {
    if (s < size) continue;
    const a = at(s - size), c = at(s), b = at(s + size);
    const ax = c[0] - a[0], az = c[1] - a[1], bx = b[0] - c[0], bz = b[1] - c[1];
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-6 || lb < 1e-6 || (ax * bx + az * bz) / (la * lb) < 0.82) continue;
    const dl = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / dl, uz = (b[1] - a[1]) / dl, nx = -uz, nz = ux;
    const [cx, cz] = c;
    const tipX = cx + ux * size, tipZ = cz + uz * size;
    const t = size * 0.42;
    for (const side of [1, -1]) {
      const bxx = cx - ux * size * 0.25 + nx * size * side, bzz = cz - uz * size * 0.25 + nz * size * side;
      out.push([bxx, bzz], [tipX, tipZ], [bxx + ux * t, bzz + uz * t], [tipX, tipZ], [tipX - ux * t, tipZ - uz * t], [bxx + ux * t, bzz + uz * t]);
    }
  }
  return out;
}

/** Flows touching an estate: from or to it, one of its ancestors or one of its sub-estates. */
export function flowsOfArea(flows: Flow[], tree: AreaTree, areaId: string): Flow[] {
  const near = (id: string | null) => !!id && (tree.contains(id, areaId) || tree.contains(areaId, id));
  return flows.filter((f) => near(f.fromAreaId) || near(f.toAreaId));
}

/** Flows between two estates, in either direction (for the tangle smell). */
export function flowsBetween(flows: Flow[], areaIds: string[]): Flow[] {
  const set = new Set(areaIds);
  return flows.filter((f) => f.fromAreaId && f.toAreaId && set.has(f.fromAreaId) && set.has(f.toAreaId));
}

/** Is a building on the given side of a flow (inside the area, or in the city for a city-to-city flow)? */
export function onSide(tree: AreaTree, areaOf: (bid: string) => string | undefined, cityOf: (bid: string) => string | undefined,
  areaId: string | null, cityId: string, bid: string): boolean {
  if (!areaId) return cityOf(bid) === cityId;
  const a = areaOf(bid);
  return !!a && tree.contains(areaId, a);
}

/** Routes (endpoint calls) that make up the calls of a flow. */
export function routesOfFlow(routes: Route[], flow: Flow, side: (areaId: string | null, cityId: string, bid: string) => boolean): Route[] {
  return routes.filter((r) => side(flow.fromAreaId, flow.fromCityId, r.fromBuildingId) && side(flow.toAreaId, flow.toCityId, r.toBuildingId));
}

/** Streets that belong to a flow: from its source side to its target side. */
export function streetsOfFlow(streets: Street[], flow: Flow, tree: AreaTree, roadEnds: (roadId: string) => { from: string; to: string } | undefined,
  side: (areaId: string | null, cityId: string, bid: string) => boolean): Street[] {
  const inArea = (outer: string | null, inner: string | null) => !!outer && !!inner && tree.contains(outer, inner);
  return streets.filter((s) => {
    if (flow.fromAreaId && flow.toAreaId && inArea(flow.fromAreaId, s.fromAreaId) && inArea(flow.toAreaId, s.toAreaId)) return true;
    return s.roadIds.some((id) => { const r = roadEnds(id); return !!r && side(flow.fromAreaId, flow.fromCityId, r.from) && side(flow.toAreaId, flow.toCityId, r.to); });
  });
}

/** How a band looks: colour family, width factor, opacity, whether it is drawn at all. */
export interface FlowLook { tone: FlowTone | 'forbidden' | 'allowed'; widthK: number; alpha: number; hidden: boolean }
/** Below this traffic (imports + calls) a clean flow is not drawn at overview zoom. */
export const FLOW_MIN_FAR = 3;
export const FLOW_FORBIDDEN_COL = 0xb3121a;
export const FLOW_ALLOWED_COL = 0x7f9a86;

/**
 * Level of detail of a flow band. At overview zoom (`far`) clean flows (and flows the owner allowed) become thin and
 * translucent so they do not bury the buildings, and the smallest of them are hidden; flagged and forbidden flows keep
 * full strength. A flow the selection is about (`on`) always regains its width.
 */
export function flowLook(f: Pick<Flow, 'flags' | 'imports' | 'calls'>, o: { far: boolean; state: 'normal' | 'on' | 'dim'; rule?: 'allowed' | 'forbidden' | 'undecided' | 'none' }): FlowLook {
  const rule = o.rule ?? 'none';
  const tone: FlowLook['tone'] = rule === 'forbidden' ? 'forbidden' : rule === 'allowed' && f.flags.length ? 'allowed' : flowTone(f.flags);
  const calm = tone === 'clean' || tone === 'allowed';
  if (o.state === 'on') return { tone, widthK: tone === 'forbidden' ? 1.25 : 1, alpha: 1, hidden: false };
  const dim = o.state === 'dim';
  if (!calm) return { tone, widthK: tone === 'forbidden' ? 1.25 : 1, alpha: dim ? 0.3 : tone === 'forbidden' ? 1 : 0.9, hidden: false };
  if (!o.far) return { tone, widthK: 1, alpha: dim ? 0.22 : 0.85, hidden: false };
  return { tone, widthK: 0.38, alpha: dim ? 0.14 : 0.42, hidden: flowWeight(f) < FLOW_MIN_FAR };
}
