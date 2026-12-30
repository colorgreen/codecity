// The wall of a sealed estate (docs/contract.md, "Boundaries"): its outline with one opening for a gatehouse at each of
// the estate's entrances. Pure, no three.js.
import { pointAtLength, polyLength, subPath, type XZ } from './polyline';

/** The middle of an opening, the wall's direction there and the outward normal. */
export interface WallGate { x: number; z: number; dx: number; dz: number; nx: number; nz: number }
export interface WallPlan {
  /** the wall, an open polyline from each opening around the estate to the next one */
  paths: XZ[][];
  gates: WallGate[];
}

/**
 * A wall along a closed ring with an opening of `gap` metres centred on the point of the ring nearest to each of
 * `entrances` (the gatehouses stand there; openings that would overlap are one). `centre` tells outside from inside.
 */
export function wallPlan(ring: XZ[], entrances: XZ[], centre: XZ, gap: number): WallPlan | null {
  if (ring.length < 3 || !entrances.length) return null;
  const closed: XZ[] = [...ring, ring[0]];
  const L = polyLength(closed);
  if (L < gap * 2) return null;
  // arc length of the point of the ring nearest to an entrance
  const nearest = (e: XZ): number => {
    let best = Infinity, at = 0, walked = 0;
    for (let i = 1; i < closed.length; i++) {
      const a = closed[i - 1], b = closed[i], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
      if (l < 1e-9) continue;
      const t = Math.max(0, Math.min(1, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dz) / (l * l)));
      const d = Math.hypot(a[0] + dx * t - e[0], a[1] + dz * t - e[1]);
      if (d < best) { best = d; at = walked + l * t; }
      walked += l;
    }
    return at;
  };
  const ats: number[] = [];
  for (const at of entrances.map(nearest).sort((a, b) => a - b)) {
    if (ats.length && (at - ats[ats.length - 1] < gap || ats[0] + L - at < gap)) continue;
    ats.push(at);
  }
  const twice: XZ[] = [...closed, ...closed.slice(1)];
  const paths = ats.map((at, i) => subPath(twice, at + gap / 2, (i + 1 < ats.length ? ats[i + 1] : ats[0] + L) - gap / 2)).filter((p) => p.length > 1);
  const gates = ats.map((at): WallGate => {
    const p = pointAtLength(closed, at);
    // the normal on the side away from the middle of the estate
    let nx = p.dz, nz = -p.dx;
    if ((p.x - centre[0]) * nx + (p.z - centre[1]) * nz < 0) { nx = -nx; nz = -nz; }
    return { x: p.x, z: p.z, dx: p.dx, dz: p.dz, nx, nz };
  });
  return { paths, gates };
}
