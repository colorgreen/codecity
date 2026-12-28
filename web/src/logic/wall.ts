// The wall of a sealed estate (docs/contract.md, "Boundaries"): its outline with one opening for the gatehouse at
// the estate's entrance. Pure, no three.js.
import { pointAtLength, polyLength, subPath, type XZ } from './polyline';

export interface WallPlan {
  /** the wall, an open polyline from one side of the opening around the estate to the other */
  path: XZ[];
  /** the middle of the opening, the wall's direction there and the outward normal */
  gate: { x: number; z: number; dx: number; dz: number; nx: number; nz: number };
}

/**
 * A wall along a closed ring with an opening of `gap` metres centred on the point of the ring nearest to `entrance`
 * (the gatehouse stands there). `centre` tells outside from inside.
 */
export function wallPlan(ring: XZ[], entrance: XZ, centre: XZ, gap: number): WallPlan | null {
  if (ring.length < 3) return null;
  const closed: XZ[] = [...ring, ring[0]];
  const L = polyLength(closed);
  if (L < gap * 2) return null;
  // arc length of the point of the ring nearest to the entrance
  let best = Infinity, at = 0, walked = 0;
  for (let i = 1; i < closed.length; i++) {
    const a = closed[i - 1], b = closed[i], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    if (l < 1e-9) continue;
    const t = Math.max(0, Math.min(1, ((entrance[0] - a[0]) * dx + (entrance[1] - a[1]) * dz) / (l * l)));
    const d = Math.hypot(a[0] + dx * t - entrance[0], a[1] + dz * t - entrance[1]);
    if (d < best) { best = d; at = walked + l * t; }
    walked += l;
  }
  const twice: XZ[] = [...closed, ...closed.slice(1)];
  const path = subPath(twice, at + gap / 2, at + L - gap / 2);
  const p = pointAtLength(closed, at);
  // the normal on the side away from the middle of the estate
  let nx = p.dz, nz = -p.dx;
  if ((p.x - centre[0]) * nx + (p.z - centre[1]) * nz < 0) { nx = -nx; nz = -nz; }
  return { path, gate: { x: p.x, z: p.z, dx: p.dx, dz: p.dz, nx, nz } };
}
