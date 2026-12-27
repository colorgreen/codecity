// Polygons on the ground: islands and their coasts, the river's banks, rectangles and the distances between them.
// Pure, no three.js.
import type { Rect } from '../types';
import { dist, segDist, type XZ } from './polyline';

/** Signed area of a closed ring (positive when clockwise on screen, i.e. +x to +z turning: see `isCcwFromAbove`). */
export function ringArea(ring: XZ[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
    s += ax * bz - bx * az;
  }
  return s / 2;
}

/**
 * Counter-clockwise seen from above (y up, looking down, +x to the right means +z points down the screen): the
 * (x, z) shoelace area is negative. The contract asks islands in this order; the client copes with either.
 */
export const isCcwFromAbove = (ring: XZ[]): boolean => ringArea(ring) < 0;

/** Even-odd point-in-polygon test. */
export function inRing(q: XZ, ring: XZ[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > q[1]) !== (zj > q[1]) && q[0] < ((xj - xi) * (q[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from a point to the coast line of a ring. */
export function ringDist(q: XZ, ring: XZ[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) best = Math.min(best, segDist(q, ring[i], ring[(i + 1) % ring.length]));
  return best;
}

/**
 * A ring moved outwards by `d` (inwards when negative) along its vertex normals. Good for the small offsets of a
 * smooth coast (beach, shore line); not a general polygon offset.
 */
export function offsetRing(ring: XZ[], d: number): XZ[] {
  const n = ring.length;
  if (n < 3) return ring.slice();
  // outward normal depends on the orientation
  const sign = ringArea(ring) < 0 ? 1 : -1;
  const out: XZ[] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[(i - 1 + n) % n], q = ring[i], r = ring[(i + 1) % n];
    const e1 = edgeNormal(p, q, sign), e2 = edgeNormal(q, r, sign);
    let mx = e1[0] + e2[0], mz = e1[1] + e2[1];
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml; mz /= ml;
    const cos = Math.max(0.35, mx * e2[0] + mz * e2[1]);
    out.push([q[0] + (mx * d) / cos, q[1] + (mz * d) / cos]);
  }
  return out;
}

function edgeNormal(a: XZ, b: XZ, sign: number): XZ {
  const l = dist(a, b) || 1;
  // for a ring with negative (x, z) area the outward normal of edge a->b is (-dz, dx); the other order flips it
  return [(-(b[1] - a[1]) / l) * sign, ((b[0] - a[0]) / l) * sign];
}

/** Bounding box of a set of points. */
export function bbox(pts: XZ[]): { minX: number; minZ: number; maxX: number; maxZ: number } {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of pts) { minX = Math.min(minX, x); minZ = Math.min(minZ, z); maxX = Math.max(maxX, x); maxZ = Math.max(maxZ, z); }
  return { minX, minZ, maxX, maxZ };
}

/** Clear distance between two rectangles (0 when they touch or overlap). */
export function rectGap(a: Rect, b: Rect): number {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const dz = Math.max(0, Math.max(a.z, b.z) - Math.min(a.z + a.d, b.z + b.d));
  return Math.hypot(dx, dz);
}

/** Do two rectangles overlap with positive area? */
export const rectsOverlap = (a: Rect, b: Rect): boolean =>
  Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) && Math.min(a.z + a.d, b.z + b.d) > Math.max(a.z, b.z);

/** Is rectangle `r` inside `o` (with `inset` to spare)? */
export const rectInside = (r: Rect, o: Rect, inset = 0): boolean =>
  r.x >= o.x + inset - 1e-6 && r.z >= o.z + inset - 1e-6 && r.x + r.w <= o.x + o.w - inset + 1e-6 && r.z + r.d <= o.z + o.d - inset + 1e-6;

/** Corners of a rectangle. */
export const rectCorners = (r: Rect): XZ[] => [[r.x, r.z], [r.x + r.w, r.z], [r.x + r.w, r.z + r.d], [r.x, r.z + r.d]];

/** Smallest distance from a rectangle to a polyline (0 when the line crosses it). */
export function rectPolyDist(r: Rect, line: XZ[]): number {
  let best = Infinity;
  const inside = (q: XZ) => q[0] > r.x && q[0] < r.x + r.w && q[1] > r.z && q[1] < r.z + r.d;
  const c = rectCorners(r);
  for (let i = 0; i < line.length; i++) {
    if (inside(line[i])) return 0;
    if (i > 0) {
      for (let k = 0; k < 4; k++) {
        if (segmentsCross(line[i - 1], line[i], c[k], c[(k + 1) % 4])) return 0;
        best = Math.min(best, segDist(c[k], line[i - 1], line[i]));
      }
      best = Math.min(best, ...[line[i - 1], line[i]].map((q) => pointRectDist(q, r)));
    }
  }
  if (line.length === 1) best = pointRectDist(line[0], r);
  return best;
}

export function pointRectDist(q: XZ, r: Rect): number {
  const dx = Math.max(r.x - q[0], 0, q[0] - r.x - r.w), dz = Math.max(r.z - q[1], 0, q[1] - r.z - r.d);
  return Math.hypot(dx, dz);
}

/** Proper crossing of two segments (touching ends do not count). */
export function segmentsCross(a: XZ, b: XZ, c: XZ, d: XZ): boolean {
  const o = (p: XZ, q: XZ, r: XZ) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
  return d1 * d2 < -1e-9 && d3 * d4 < -1e-9;
}

/** Which side of the river a point is on: +1 right of the flow (seen downstream), -1 left, 0 without a river. */
export function riverSide(q: XZ, river: { points: XZ[] } | null): number {
  if (!river || river.points.length < 2) return 0;
  let best = Infinity, side = 0;
  const p = river.points;
  for (let i = 1; i < p.length; i++) {
    const d = segDist(q, p[i - 1], p[i]);
    if (d < best) {
      best = d;
      const cross = (p[i][0] - p[i - 1][0]) * (q[1] - p[i - 1][1]) - (p[i][1] - p[i - 1][1]) * (q[0] - p[i - 1][0]);
      side = cross >= 0 ? 1 : -1;
    }
  }
  return side;
}

/** Distance from a rectangle to the river's centre line (0 when it lies across it). */
export function rectRiverDist(r: Rect, river: { points: XZ[] } | null): number {
  return river && river.points.length >= 2 ? rectPolyDist(r, river.points) : Infinity;
}

/** A rounded rectangle as a ring (corner radius `rad`, `seg` points per corner). */
export function roundedRect(r: Rect, rad: number, seg = 4): XZ[] {
  const k = Math.max(0, Math.min(rad, r.w / 2, r.d / 2));
  if (k < 1e-3) return rectCorners(r);
  const out: XZ[] = [];
  const corners: [number, number, number][] = [
    [r.x + r.w - k, r.z + k, -Math.PI / 2], [r.x + r.w - k, r.z + r.d - k, 0], [r.x + k, r.z + r.d - k, Math.PI / 2], [r.x + k, r.z + k, Math.PI],
  ];
  for (const [cx, cz, a0] of corners) for (let i = 0; i <= seg; i++) {
    const a = a0 + (i / seg) * (Math.PI / 2);
    out.push([cx + Math.cos(a) * k, cz + Math.sin(a) * k]);
  }
  return out;
}
