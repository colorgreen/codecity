// Polylines on the ground: length, resampling, smoothing into arcs, simplification, ribbons with mitred joins, round
// joints at nodes and dashes. Pure, no three.js.
export type XZ = [number, number];

export const dist = (a: XZ, b: XZ): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Length of a polyline. */
export function polyLength(p: XZ[]): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += dist(p[i - 1], p[i]);
  return s;
}

/** Drop repeated points (closer than `eps`). */
export function dedupePts(points: XZ[], eps = 1e-6): XZ[] {
  const out: XZ[] = [];
  for (const q of points) if (!out.length || dist(q, out[out.length - 1]) > eps) out.push(q);
  return out;
}

/** Point and unit direction at arc length `s` (clamped to the polyline). */
export function pointAtLength(p: XZ[], s: number): { x: number; z: number; dx: number; dz: number } {
  if (!p.length) return { x: 0, z: 0, dx: 1, dz: 0 };
  if (p.length === 1) return { x: p[0][0], z: p[0][1], dx: 1, dz: 0 };
  let left = Math.max(0, s);
  for (let i = 1; i < p.length; i++) {
    const l = dist(p[i - 1], p[i]);
    if (l < 1e-9) continue;
    if (left <= l || i === p.length - 1) {
      const f = Math.min(1, left / l);
      const dx = (p[i][0] - p[i - 1][0]) / l, dz = (p[i][1] - p[i - 1][1]) / l;
      return { x: p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f, z: p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f, dx, dz };
    }
    left -= l;
  }
  const n = p.length - 1;
  return { x: p[n][0], z: p[n][1], dx: 1, dz: 0 };
}

/** Douglas-Peucker: drop points closer than `tol` to the line through their neighbours (ends kept). */
export function simplifyDP(p: XZ[], tol: number): XZ[] {
  if (p.length < 3) return p.slice();
  const keep = new Array(p.length).fill(false);
  keep[0] = keep[p.length - 1] = true;
  const stack: [number, number][] = [[0, p.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let best = -1, bd = tol;
    for (let k = i + 1; k < j; k++) {
      const d = segDist(p[k], p[i], p[j]);
      if (d > bd) { bd = d; best = k; }
    }
    if (best >= 0) { keep[best] = true; stack.push([i, best], [best, j]); }
  }
  return p.filter((_, i) => keep[i]);
}

/** Distance from point q to the segment a-b. */
export function segDist(q: XZ, a: XZ, b: XZ): number {
  const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
  const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dz) / l2));
  return Math.hypot(q[0] - a[0] - dx * t, q[1] - a[1] - dz * t);
}

/** Distance from a point to a polyline. */
export function polyDist(q: XZ, p: XZ[]): number {
  if (p.length === 1) return dist(q, p[0]);
  let best = Infinity;
  for (let i = 1; i < p.length; i++) best = Math.min(best, segDist(q, p[i - 1], p[i]));
  return best;
}

/**
 * Round the corners of a polyline into arcs: every inner corner is replaced by a circular arc of radius `radius`
 * (smaller where the legs are short), sampled every `step` metres of arc. Ends stay where they are.
 */
export function roundCorners(points: XZ[], radius: number, step = 2.5): XZ[] {
  const p = dedupePts(points);
  if (p.length < 3) return p;
  const out: XZ[] = [p[0]];
  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i - 1], b = p[i], c = p[i + 1];
    const l1 = dist(a, b), l2 = dist(b, c);
    const u1: XZ = [(b[0] - a[0]) / l1, (b[1] - a[1]) / l1], u2: XZ = [(c[0] - b[0]) / l2, (c[1] - b[1]) / l2];
    const cos = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]));
    const turn = Math.acos(cos);
    if (turn < 0.02) { out.push(b); continue; }
    // tangent length for the wanted radius, limited to half of each leg so neighbouring arcs never overlap
    const half = turn / 2;
    let t = radius * Math.tan(half);
    t = Math.min(t, l1 / 2, l2 / 2);
    const r = t / Math.tan(half);
    const s: XZ = [b[0] - u1[0] * t, b[1] - u1[1] * t];
    const cross = u1[0] * u2[1] - u1[1] * u2[0];
    // centre of the arc: from the arc start, along the normal towards the inside of the turn
    const nx = cross > 0 ? -u1[1] : u1[1], nz = cross > 0 ? u1[0] : -u1[0];
    const cx = s[0] + nx * r, cz = s[1] + nz * r;
    const a0 = Math.atan2(s[1] - cz, s[0] - cx);
    const n = Math.max(1, Math.ceil((r * turn) / step));
    const dir = cross > 0 ? 1 : -1;
    for (let k = 0; k <= n; k++) {
      const ang = a0 + dir * turn * (k / n);
      out.push([cx + Math.cos(ang) * r, cz + Math.sin(ang) * r]);
    }
  }
  out.push(p[p.length - 1]);
  return dedupePts(out, 0.05);
}

/** Smallest turning radius along a polyline, estimated from each corner and its shorter leg (Infinity when straight). */
export function minTurnRadius(points: XZ[]): number {
  const p = dedupePts(points);
  let best = Infinity;
  for (let i = 1; i < p.length - 1; i++) {
    const l1 = dist(p[i - 1], p[i]), l2 = dist(p[i], p[i + 1]);
    const u1 = [(p[i][0] - p[i - 1][0]) / l1, (p[i][1] - p[i - 1][1]) / l1], u2 = [(p[i + 1][0] - p[i][0]) / l2, (p[i + 1][1] - p[i][1]) / l2];
    const turn = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
    if (turn < 1e-3) continue;
    best = Math.min(best, Math.min(l1, l2) / 2 / Math.tan(turn / 2));
  }
  return best;
}

/** Unit right-hand normal of travel along (dx, dz) (north = -z): east-bound traffic keeps south. */
const normal = (dx: number, dz: number): XZ => { const l = Math.hypot(dx, dz) || 1; return [-dz / l, dx / l]; };

/**
 * Left and right edges of a ribbon of `width` along a polyline, with mitred joins. A mitre longer than `limit` half
 * widths is clipped (the ribbon thins a little at a very sharp corner instead of shooting out).
 */
export function ribbonEdges(points: XZ[], width: number, limit = 3): { left: XZ[]; right: XZ[] } {
  const p = dedupePts(points);
  const hw = width / 2, left: XZ[] = [], right: XZ[] = [];
  if (p.length < 2) return { left, right };
  for (let i = 0; i < p.length; i++) {
    const nA = i > 0 ? normal(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) : null;
    const nB = i < p.length - 1 ? normal(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]) : null;
    let mx: number, mz: number, k = hw;
    if (nA && nB) {
      mx = nA[0] + nB[0]; mz = nA[1] + nB[1];
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-6) { mx = nB[0]; mz = nB[1]; } else {
        mx /= ml; mz /= ml;
        const cos = mx * nB[0] + mz * nB[1];
        k = Math.min(hw * limit, hw / Math.max(1e-3, cos));
      }
    } else { const n = (nA ?? nB)!; mx = n[0]; mz = n[1]; }
    right.push([p[i][0] + mx * k, p[i][1] + mz * k]);
    left.push([p[i][0] - mx * k, p[i][1] - mz * k]);
  }
  return { left, right };
}

/** Triangles of a ribbon with mitred joins (two per piece). */
export function ribbon(points: XZ[], width: number): XZ[] {
  const { left: l, right: r } = ribbonEdges(points, width);
  const out: XZ[] = [];
  for (let i = 1; i < l.length; i++) out.push(l[i - 1], l[i], r[i], l[i - 1], r[i], r[i - 1]);
  return out;
}

/** Triangles of a flat disc (a round joint where roads meet). */
export function disc(cx: number, cz: number, r: number, sides = 14): XZ[] {
  const out: XZ[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2, b = ((i + 1) / sides) * Math.PI * 2;
    out.push([cx, cz], [cx + Math.cos(a) * r, cz + Math.sin(a) * r], [cx + Math.cos(b) * r, cz + Math.sin(b) * r]);
  }
  return out;
}

/** Dashes along a polyline: `dash` metres drawn, `gap` metres left out, `width` wide (triangles). */
export function dashes(points: XZ[], dash: number, gap: number, width: number): XZ[] {
  const total = polyLength(points), out: XZ[] = [];
  for (let s = gap / 2; s + dash <= total; s += dash + gap) out.push(...ribbon(subPath(points, s, s + dash), width));
  return out;
}

/** The part of a polyline between arc lengths s0 and s1. */
export function subPath(p: XZ[], s0: number, s1: number): XZ[] {
  const out: XZ[] = [];
  let walked = 0;
  const a = pointAtLength(p, s0);
  out.push([a.x, a.z]);
  for (let i = 1; i < p.length; i++) {
    walked += dist(p[i - 1], p[i]);
    if (walked > s0 + 1e-6 && walked < s1 - 1e-6) out.push(p[i]);
  }
  const b = pointAtLength(p, s1);
  out.push([b.x, b.z]);
  return dedupePts(out);
}

/** A polyline split into pieces of at most `step` metres (points added along long pieces). */
export function densify(p: XZ[], step: number): XZ[] {
  if (p.length < 2) return p.slice();
  const out: XZ[] = [p[0]];
  for (let i = 1; i < p.length; i++) {
    const l = dist(p[i - 1], p[i]), n = Math.max(1, Math.ceil(l / step));
    for (let k = 1; k <= n; k++) out.push([p[i - 1][0] + ((p[i][0] - p[i - 1][0]) * k) / n, p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * k) / n]);
  }
  return out;
}
