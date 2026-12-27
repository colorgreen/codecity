// Fixture land (the server's role in fixture mode): a meandering river, organic island coasts around the built-up
// ground that follow the river on the riverside, bridges perpendicular to the river in the order of their handlers,
// piers for gates nobody calls and a ferry over the sea (docs/contract.md, "The land").
import type { Rect, River } from '../types';
import { roundCorners, type XZ } from '../logic/polyline';
import { rng } from '../logic/rng';

/** A river flowing from north (min z) to south: x meanders around `x0` with amplitude `amp` and wavelength `period`. */
export function makeRiver(x0: number, z0: number, z1: number, amp: number, period: number, width: number, phase = 0.4): River {
  const points: XZ[] = [];
  for (let z = z0; z <= z1 + 1e-6; z += 6) {
    const t = (z - z0) / period;
    // two waves so the meander is not a plain sine
    points.push([Math.round((x0 + amp * Math.sin(t * Math.PI * 2 + phase) + amp * 0.35 * Math.sin(t * Math.PI * 5.2 + 1.3)) * 100) / 100, Math.round(z * 100) / 100]);
  }
  return { points, width };
}

/** x of the river's centre line at `z` (the fixture river runs monotonic in z). */
export function riverX(r: River, z: number): number {
  const p = r.points;
  if (z <= p[0][1]) return p[0][0];
  for (let i = 1; i < p.length; i++) if (z <= p[i][1]) {
    const f = (z - p[i - 1][1]) / (p[i][1] - p[i - 1][1] || 1);
    return p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f;
  }
  return p[p.length - 1][0];
}

/** Unit tangent (downstream) and the normal pointing east (+x) of the river at `z`. */
export function riverFrame(r: River, z: number): { t: XZ; n: XZ } {
  const dx = riverX(r, z + 2) - riverX(r, z - 2), dz = 4, l = Math.hypot(dx, dz);
  const t: XZ = [dx / l, dz / l];
  return { t, n: [t[1], -t[0]] };
}

/** Exit distance of a ray from `c` at angle `a` through a rectangle (0 when it misses). */
function rayExit(c: XZ, a: number, r: Rect): number {
  const dx = Math.cos(a), dz = Math.sin(a);
  let t0 = -Infinity, t1 = Infinity;
  for (const [o, d, lo, hi] of [[c[0], dx, r.x, r.x + r.w], [c[1], dz, r.z, r.z + r.d]] as const) {
    if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) return 0; continue; }
    let a0 = (lo - o) / d, a1 = (hi - o) / d;
    if (a0 > a1) [a0, a1] = [a1, a0];
    t0 = Math.max(t0, a0); t1 = Math.min(t1, a1);
  }
  return t1 >= Math.max(0, t0) ? t1 : 0;
}

const smoothstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export interface CoastOptions {
  seed: number;
  /** the riverside: +1 the river runs east of the island, -1 west of it */
  side?: 1 | -1;
  river?: River;
  samples?: number;
}

/**
 * An organic coastline around the given ground (rectangles already grown by the coast margin): a ray from the middle
 * at every angle reaches past the farthest ground, the radii are smoothed and get a gentle wobble (never inwards),
 * and on the riverside the coast follows the bank. Closed, counter-clockwise seen from above, at most 240 points.
 */
export function islandOutline(ground: Rect[], o: CoastOptions): XZ[] {
  const N = Math.min(240, o.samples ?? 180);
  const x0 = Math.min(...ground.map((r) => r.x)), z0 = Math.min(...ground.map((r) => r.z));
  const x1 = Math.max(...ground.map((r) => r.x + r.w)), z1 = Math.max(...ground.map((r) => r.z + r.d));
  const c: XZ = [(x0 + x1) / 2, (z0 + z1) / 2];
  const ang = (k: number) => (k / N) * Math.PI * 2;
  let raw = Array.from({ length: N }, (_, k) => Math.max(0, ...ground.map((r) => rayExit(c, ang(k), r))));
  const fill = Math.min(x1 - x0, z1 - z0) * 0.4;
  raw = raw.map((v) => v || fill);
  // a sample must also cover the ground between it and its neighbours
  const at = (a: number[], k: number) => a[((k % N) + N) % N];
  const cover = raw.map((_, k) => Math.max(at(raw, k - 2), at(raw, k - 1), raw[k], at(raw, k + 1), at(raw, k + 2)));
  const smooth = (a: number[], w: number) => a.map((_, k) => { let s = 0; for (let j = -w; j <= w; j++) s += at(a, k + j); return s / (2 * w + 1); });
  let R = smooth(cover, 6).map((v, k) => Math.max(v, cover[k]));
  R = smooth(R, 3).map((v, k) => Math.max(v, cover[k]));
  const r = rng(o.seed);
  const ph = [r() * 6.28, r() * 6.28, r() * 6.28];
  R = R.map((v, k) => Math.max(cover[k] + 0.5, v * (1 + 0.035 * Math.sin(3 * ang(k) + ph[0]) + 0.025 * Math.sin(5 * ang(k) + ph[1]) + 0.012 * Math.sin(9 * ang(k) + ph[2]))));
  let pts: XZ[] = R.map((v, k) => [c[0] + Math.cos(ang(k)) * v, c[1] + Math.sin(ang(k)) * v]);
  if (o.side && o.river) {
    const river = o.river, s = o.side;
    pts = pts.map(([x, z], k) => {
      const bank = riverX(river, z) - s * (river.width / 2 + 0.5);
      const f = smoothstep(0.12, 0.5, s * Math.cos(ang(k)));
      let nx = x + (bank - x) * f;
      if (s > 0) nx = Math.min(nx, bank); else nx = Math.max(nx, bank);
      return [nx, z];
    });
  }
  // counter-clockwise seen from above: the (x, z) shoelace area is negative
  return pts.reverse().map(([x, z]) => [Math.round(x * 100) / 100, Math.round(z * 100) / 100]);
}

/** A bow over open water from `a` to `b`, bent sideways by `bend` of its length, smoothed into an arc. */
export function ferryLine(a: XZ, b: XZ, bend = 0.14): XZ[] {
  const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2, dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
  const mid: XZ = [mx - (dz / l) * l * bend, mz + (dx / l) * l * bend];
  return roundCorners([a, mid, b], l * 0.8, 3);
}

/** Positions along the bank for bridges wanted at `z`, in order, at least `spacing` apart and inside [lo, hi]. */
export function spreadAlong(wants: { id: string; z: number }[], lo: number, hi: number, spacing: number): Map<string, number> {
  const list = [...wants].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
  const z = list.map((w) => Math.min(hi, Math.max(lo, w.z)));
  for (let i = 1; i < z.length; i++) z[i] = Math.max(z[i], z[i - 1] + spacing);
  for (let i = z.length - 1; i >= 0; i--) z[i] = Math.min(z[i], i === z.length - 1 ? hi : z[i + 1] - spacing);
  for (let i = 1; i < z.length; i++) z[i] = Math.max(z[i], z[i - 1] + spacing);
  return new Map(list.map((w, i) => [w.id, Math.round(z[i] * 100) / 100]));
}
