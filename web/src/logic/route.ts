// Polyline helpers for carts driving along route points.

export interface Path {
  pts: [number, number][];
  cum: number[]; // cumulative length at each point
  length: number;
}

export interface PathPos { x: number; z: number; angle: number }

export function buildPath(points: [number, number][]): Path {
  const pts = points.length ? points : [[0, 0] as [number, number]];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dz = pts[i][1] - pts[i - 1][1];
    cum.push(cum[i - 1] + Math.hypot(dx, dz));
  }
  return { pts, cum, length: cum[cum.length - 1] };
}

/** Position at fraction t (0..1) along the path. angle = heading around Y (atan2(dx, dz)). */
export function pointAt(path: Path, t: number): PathPos {
  const { pts, cum, length } = path;
  if (pts.length === 1 || length === 0) return { x: pts[0][0], z: pts[0][1], angle: 0 };
  const target = Math.min(1, Math.max(0, t)) * length;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= target) lo = mid; else hi = mid;
  }
  const seg = cum[hi] - cum[lo] || 1;
  const f = (target - cum[lo]) / seg;
  const [ax, az] = pts[lo];
  const [bx, bz] = pts[hi];
  return { x: ax + (bx - ax) * f, z: az + (bz - az) * f, angle: Math.atan2(bx - ax, bz - az) };
}

/**
 * A cart's round trip: s in [0, 2). 0..1 drives the request out, 1..2 brings the response back.
 * The response cart keeps to the other side of the road (lateral offset).
 */
export function roundTrip(path: Path, s: number, lane = 0.45): PathPos & { returning: boolean } {
  const m = ((s % 2) + 2) % 2;
  const returning = m >= 1;
  const p = pointAt(path, returning ? 2 - m : m);
  const angle = returning ? p.angle + Math.PI : p.angle;
  // right-hand lane relative to the driving direction
  const nx = -Math.cos(angle);
  const nz = Math.sin(angle);
  return { x: p.x + nx * lane, z: p.z + nz * lane, angle, returning };
}

/** Distance from point to the polyline, used for tests and fallback picking. */
export function distanceToPath(path: Path, x: number, z: number): number {
  let best = Infinity;
  for (let i = 1; i < path.pts.length; i++) {
    const [ax, az] = path.pts[i - 1];
    const [bx, bz] = path.pts[i];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const f = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
    best = Math.min(best, Math.hypot(x - (ax + dx * f), z - (az + dz * f)));
  }
  return path.pts.length === 1 ? Math.hypot(x - path.pts[0][0], z - path.pts[0][1]) : best;
}
