// Where the greenery grows: trees on open land between the estates and along the coast, bushes in the gaps between
// estates inside a district (not on the paved central quarter). Sparse, deterministic (same spots on every load), never on a road, a lot, the river or
// the beach. Pure, no three.js.
import type { Area, Rect } from '../types';
import { inRing, ringDist } from './coast';
import { segDist, type XZ } from './polyline';
import { rng } from './rng';

export interface GreeneryInput {
  islands: { outline: XZ[] }[];
  areas: Pick<Area, 'id' | 'parentId' | 'rect' | 'central'>[];
  buildings: Pick<Rect, 'x' | 'z' | 'w' | 'd'>[];
  /** road centre lines with their widths (bridges and ferries included: trees keep off the landings too) */
  roads: { points: XZ[]; width: number }[];
  river: { points: XZ[]; width: number } | null;
  /** toll houses and other spots that stay clear (radius in metres) */
  clear?: { x: number; z: number; r: number }[];
}

export interface Plant { x: number; z: number; s: number }

const CELL = 8;

/** Spatial hash of road pieces so the "not on a road" test stays cheap on big maps. */
class RoadGrid {
  private cells = new Map<string, { a: XZ; b: XZ; hw: number }[]>();
  constructor(roads: GreeneryInput['roads'], private pad: number) {
    for (const r of roads) for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1], b = r.points[i], hw = r.width / 2, m = hw + pad;
      const x0 = Math.floor((Math.min(a[0], b[0]) - m) / CELL), x1 = Math.floor((Math.max(a[0], b[0]) + m) / CELL);
      const z0 = Math.floor((Math.min(a[1], b[1]) - m) / CELL), z1 = Math.floor((Math.max(a[1], b[1]) + m) / CELL);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const k = x + ',' + z;
        const list = this.cells.get(k);
        if (list) list.push({ a, b, hw }); else this.cells.set(k, [{ a, b, hw }]);
      }
    }
  }
  near(q: XZ): boolean {
    const list = this.cells.get(Math.floor(q[0] / CELL) + ',' + Math.floor(q[1] / CELL));
    return !!list?.some((p) => segDist(q, p.a, p.b) < p.hw + this.pad);
  }
}

const inside = (q: XZ, r: Rect, m = 0) => q[0] > r.x - m && q[0] < r.x + r.w + m && q[1] > r.z - m && q[1] < r.z + r.d + m;

/**
 * Trees (open land) and bushes (gaps inside districts). `density` scales both (1 = default); the totals are capped
 * so a huge map stays cheap.
 */
export function placeGreenery(w: GreeneryInput, density = 1, cap = { trees: 650, bushes: 500 }): { trees: Plant[]; bushes: Plant[] } {
  const trees: Plant[] = [], bushes: Plant[] = [];
  if (!w.islands.length) return { trees, bushes };
  const roads = new RoadGrid(w.roads, 1.3);
  const hasKids = new Set(w.areas.filter((a) => a.parentId).map((a) => a.parentId!));
  const tops = w.areas.filter((a) => !a.parentId);
  const kidsOf = new Map<string, Rect[]>();
  for (const a of w.areas) if (a.parentId) (kidsOf.get(a.parentId) ?? kidsOf.set(a.parentId, []).get(a.parentId)!).push(a.rect);
  const nearRiver = (q: XZ) => {
    if (!w.river) return false;
    const p = w.river.points, lim = w.river.width / 2 + 3;
    for (let i = 1; i < p.length; i++) if (segDist(q, p[i - 1], p[i]) < lim) return true;
    return false;
  };
  const clear = (q: XZ) => !!w.clear?.some((c) => Math.hypot(q[0] - c.x, q[1] - c.z) < c.r);
  const onBuilding = (q: XZ, m: number) => w.buildings.some((b) => inside(q, b, m));
  const r = rng(90210);
  // open land: a jittered 7 m grid over every island, kept with a probability that grows towards the coast
  for (const isl of w.islands) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of isl.outline) { minX = Math.min(minX, x); minZ = Math.min(minZ, z); maxX = Math.max(maxX, x); maxZ = Math.max(maxZ, z); }
    for (let x = minX; x < maxX && trees.length < cap.trees; x += 7) for (let z = minZ; z < maxZ && trees.length < cap.trees; z += 7) {
      const q: XZ = [x + (r() - 0.5) * 5.5, z + (r() - 0.5) * 5.5];
      const keep = r(), s = 0.65 + r() * 0.7;
      if (!inRing(q, isl.outline)) continue;
      const coast = ringDist(q, isl.outline);
      if (coast < 3.5) continue;
      if (keep > (coast < 14 ? 0.55 : 0.3) * density) continue;
      if (tops.some((a) => inside(q, a.rect, 2.2))) continue;
      if (roads.near(q) || nearRiver(q) || clear(q)) continue;
      trees.push({ x: q[0], z: q[1], s });
    }
  }
  // gaps between estates inside a district (or estate with sub-estates): bushes, a little denser
  for (const a of w.areas) {
    if (!hasKids.has(a.id) || a.central) continue;
    const kids = kidsOf.get(a.id) ?? [];
    const R = a.rect;
    for (let x = R.x + 2; x < R.x + R.w - 2 && bushes.length < cap.bushes; x += 3.6) for (let z = R.z + 2; z < R.z + R.d - 2 && bushes.length < cap.bushes; z += 3.6) {
      const q: XZ = [x + (r() - 0.5) * 2.4, z + (r() - 0.5) * 2.4];
      const keep = r(), s = 0.6 + r() * 0.6;
      if (keep > 0.32 * density || !inside(q, R, -1.6)) continue;
      if (kids.some((k) => inside(q, k, 1.2)) || onBuilding(q, 1.6) || roads.near(q) || clear(q)) continue;
      bushes.push({ x: q[0], z: q[1], s });
    }
  }
  return { trees, bushes };
}
