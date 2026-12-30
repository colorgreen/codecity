// Dependency roads as chevrons (docs/contract.md, "Two maps of one town", Drawing): a continuous run of V-shaped track
// arrows (›››) along a band, pointing the way of travel, from the dependent to what it depends on. Every chevron is
// laid along the line itself (its arms start further back on the line than its tip), so it bends with the road; it is
// never wider than its band. Pure, no three.js.
import type { Band, BandNet } from './bands';
import { bandLine, bandRuns } from './bands';
import { dedupePts, type XZ } from './polyline';

export interface ChevronShape {
  /** how far the arms' ends lie behind the tip, along the road */
  arm: number;
  /** the stroke, along the road */
  thick: number;
  /** from tip to tip */
  pitch: number;
}
/** Smallest pitch and stroke at road scale 1 (metres): below them the run would blur into a solid band on screen. */
export const MIN_PITCH = 1.6;
const MIN_THICK = 0.45;

/** The shape of the chevrons on a band `width` wide at a road scale (logic/network.ts `roadScale`). */
export function chevronShape(width: number, scale = 1): ChevronShape {
  const thick = Math.max(width * 0.42, Math.min(MIN_THICK * scale, width * 0.7));
  return { arm: width * 0.55, thick, pitch: Math.max(width * 1.05, thick * 1.9, MIN_PITCH * scale) };
}

/**
 * The chevrons along a line, each as its triangles, evenly spread from end to end (the pitch gives a little so that no
 * gap is left at the ends). A line shorter than one chevron gets a smaller one; one much shorter gets none. A chevron
 * is left out only where the line turns so sharply under it that it would fold over itself.
 */
export function chevrons(line: XZ[], width: number, shape: ChevronShape = chevronShape(width)): XZ[][] {
  const p = dedupePts(line), out: XZ[][] = [];
  if (p.length < 2 || width <= 0) return out;
  const cum = [0];
  for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const total = cum[cum.length - 1];
  const at = (d: number): XZ => {
    const s = Math.max(0, Math.min(total, d));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const f = (s - cum[lo]) / (cum[hi] - cum[lo] || 1);
    return [p[lo][0] + (p[hi][0] - p[lo][0]) * f, p[lo][1] + (p[hi][1] - p[lo][1]) * f];
  };
  const full = shape.arm + shape.thick, k = Math.min(1, total / full);
  if (k < 0.45) return out;
  const arm = shape.arm * k, thick = shape.thick * k, half = (width / 2) * k, depth = arm + thick;
  /** unit direction of the line around `s`, taken over a short chord so it turns smoothly on many-pointed curves */
  const dir = (s: number): XZ => {
    const r = Math.max(0.05, width * 0.2), a = at(s - r), b = at(s + r), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const margin = Math.max(0, (shape.pitch - depth) / 2);
  const first = Math.min(total, depth + margin), last = Math.max(first, total - margin);
  const n = Math.max(0, Math.round((last - first) / shape.pitch));
  for (let i = 0; i <= n; i++) {
    // alone on its line: in the middle
    const tip = n ? first + ((last - first) * i) / n : (total + depth) / 2;
    const tris = chevronAt(at, dir, tip, arm, thick, half);
    if (tris) out.push(tris);
  }
  return out;
}

function chevronAt(at: (s: number) => XZ, dir: (s: number) => XZ, tip: number, arm: number, thick: number, half: number): XZ[] | null {
  const front = at(tip), notch = at(tip - thick), heading = dir(tip - thick / 2);
  const s1 = tip - arm, s0 = s1 - thick, a1 = at(s1), a0 = at(s0), d1 = dir(s1), d0 = dir(s0);
  const tris: XZ[] = [];
  for (const side of [1, -1]) {
    // the arm's end: its front and back corner at the band's edge
    const e1: XZ = [a1[0] - d1[1] * half * side, a1[1] + d1[0] * half * side];
    const e0: XZ = [a0[0] - d0[1] * half * side, a0[1] + d0[0] * half * side];
    // folded: the end's back corner is not behind its front one any more, or the arm has turned round its tip
    const mid: XZ = [heading[0] + d0[0], heading[1] + d0[1]];
    if ((e1[0] - e0[0]) * mid[0] + (e1[1] - e0[1]) * mid[1] <= thick * 0.1 || heading[0] * d0[0] + heading[1] * d0[1] < 0.2) return null;
    for (const t of [[e0, e1, front], [e0, front, notch]] as XZ[][]) {
      const area = (t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0]);
      if (area * side > 0) return null;
      tris.push(...t.map((q): XZ => [q[0], q[1]]));
    }
  }
  return tris;
}

/** Which way a chevron points: the unit vector from the middle of its arms' ends to its tip. */
export function chevronDir(tris: XZ[]): XZ {
  const [, e1, tip] = tris, e2 = tris[7];
  const dx = tip[0] - (e1[0] + e2[0]) / 2, dz = tip[1] - (e1[1] + e2[1]) / 2, l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}

/**
 * The stretches chevrons run on without a break: the bands of a run (logic/bands.ts `bandRuns`) as long as they keep
 * their place and width on the road and carry the same (`same`).
 */
export function chevronRuns(bands: Band[], net: BandNet, same: (b: Band) => string): { bands: Band[]; line: XZ[]; width: number }[] {
  const out: { bands: Band[]; line: XZ[]; width: number }[] = [];
  for (const run of bandRuns(bands, net)) {
    let cur: { bands: Band[]; line: XZ[]; width: number } | null = null;
    for (const b of run.bands) {
      const line = bandLine(b, net), first = cur?.bands[0];
      if (cur && first && same(first) === same(b) && Math.abs(first.width - b.width) <= first.width * 0.12 && Math.abs(first.offset - b.offset) <= first.width * 0.12) {
        cur.bands.push(b);
        cur.line.push(...line);
        cur.width = Math.min(cur.width, b.width);
      } else out.push(cur = { bands: [b], line, width: b.width });
    }
  }
  return out;
}

/** Of a run shared by signalled and calm dependencies, the chevrons that carry the signal: at least every third, always the first. */
export function signalled(i: number, share: number): boolean {
  if (share <= 0) return false;
  const s = Math.max(1 / 3, Math.min(1, share));
  return Math.ceil((i + 1) * s - 1e-9) > Math.ceil(i * s - 1e-9);
}
