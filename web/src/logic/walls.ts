// Wall geometry of a city: four sides with gate openings cut out.
import type { Gate, Rect, Side } from '../types';

export interface WallSegment { side: Side; x1: number; z1: number; x2: number; z2: number }

/** North is the minimum-z side, south the maximum-z side, west min-x, east max-x. */
export function sideLine(r: Rect, side: Side): { x1: number; z1: number; x2: number; z2: number } {
  switch (side) {
    case 'N': return { x1: r.x, z1: r.z, x2: r.x + r.w, z2: r.z };
    case 'S': return { x1: r.x, z1: r.z + r.d, x2: r.x + r.w, z2: r.z + r.d };
    case 'W': return { x1: r.x, z1: r.z, x2: r.x, z2: r.z + r.d };
    case 'E': return { x1: r.x + r.w, z1: r.z, x2: r.x + r.w, z2: r.z + r.d };
  }
}

/** Position of a gate along its side (gate x/z is the centre of the opening). */
export function gateOffset(r: Rect, g: Pick<Gate, 'side' | 'x' | 'z'>): number {
  return g.side === 'N' || g.side === 'S' ? g.x - r.x : g.z - r.z;
}

export function wallSegments(r: Rect, gates: Pick<Gate, 'side' | 'x' | 'z' | 'width'>[], corner = 2.5): WallSegment[] {
  const out: WallSegment[] = [];
  for (const side of ['N', 'E', 'S', 'W'] as Side[]) {
    const line = sideLine(r, side);
    const len = side === 'N' || side === 'S' ? r.w : r.d;
    const holes = gates
      .filter((g) => g.side === side)
      .map((g) => {
        const c = Math.min(len - corner, Math.max(corner, gateOffset(r, g)));
        return [Math.max(0, c - g.width / 2), Math.min(len, c + g.width / 2)] as [number, number];
      })
      .sort((a, b) => a[0] - b[0]);
    let cur = 0;
    const emit = (a: number, b: number) => {
      if (b - a < 0.2) return;
      // sides are axis-aligned, so step along a unit direction (exact for integer inputs)
      const ux = Math.sign(line.x2 - line.x1), uz = Math.sign(line.z2 - line.z1);
      out.push({ side, x1: line.x1 + ux * a, z1: line.z1 + uz * a, x2: line.x1 + ux * b, z2: line.z1 + uz * b });
    };
    for (const [a, b] of holes) {
      emit(cur, a);
      cur = Math.max(cur, b);
    }
    emit(cur, len);
  }
  return out;
}

/**
 * Posterns: openings for the points where a route polyline crosses a city wall other than at a gate
 * (the frontend city has no gates, its carts still have to leave through the wall).
 */
export function posterns(cities: { id: string; rect: Rect }[], gates: Pick<Gate, 'cityId' | 'x' | 'z'>[],
  routes: { points: [number, number][] }[], width = 5): (Pick<Gate, 'side' | 'x' | 'z' | 'width'> & { cityId: string })[] {
  const out = new Map<string, Pick<Gate, 'side' | 'x' | 'z' | 'width'> & { cityId: string }>();
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  for (const r of routes) {
    for (const [x, z] of r.points) {
      for (const c of cities) {
        const { x: rx, z: rz, w, d } = c.rect;
        let side: Side | null = null;
        if (near(x, rx) && z > rz && z < rz + d) side = 'W';
        else if (near(x, rx + w) && z > rz && z < rz + d) side = 'E';
        else if (near(z, rz) && x > rx && x < rx + w) side = 'N';
        else if (near(z, rz + d) && x > rx && x < rx + w) side = 'S';
        if (!side) continue;
        if (gates.some((g) => g.cityId === c.id && near(g.x, x) && near(g.z, z))) continue;
        out.set(`${c.id}:${x}:${z}`, { cityId: c.id, side, x, z, width });
      }
    }
  }
  // openings closer than a short stub of wall are merged into one wide gateway
  type P = Pick<Gate, 'side' | 'x' | 'z' | 'width'> & { cityId: string };
  const merged: P[] = [];
  const groups = new Map<string, P[]>();
  for (const p of out.values()) {
    const k = p.cityId + p.side;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  for (const list of groups.values()) {
    const along = (p: P) => (p.side === 'N' || p.side === 'S' ? p.x : p.z);
    list.sort((a, b) => along(a) - along(b));
    let cur: P[] = [];
    const flush = () => {
      if (!cur.length) return;
      const lo = along(cur[0]) - width / 2, hi = along(cur[cur.length - 1]) + width / 2, mid = (lo + hi) / 2;
      const f = cur[0];
      merged.push({ cityId: f.cityId, side: f.side, x: f.side === 'N' || f.side === 'S' ? mid : f.x, z: f.side === 'N' || f.side === 'S' ? f.z : mid, width: hi - lo });
      cur = [];
    };
    for (const p of list) {
      if (cur.length && along(p) - along(cur[cur.length - 1]) > width + 4) flush();
      cur.push(p);
    }
    flush();
  }
  return merged;
}

/** Outward unit normal of a side. */
export function outward(side: Side): [number, number] {
  return side === 'N' ? [0, -1] : side === 'S' ? [0, 1] : side === 'W' ? [-1, 0] : [1, 0];
}

/** Rectangle shrunk by `inset` on every side. */
export function insetRect(r: Rect, inset: number): Rect {
  return { x: r.x + inset, z: r.z + inset, w: Math.max(0, r.w - inset * 2), d: Math.max(0, r.d - inset * 2) };
}

/**
 * Openings in a low estate border: wherever a polyline (road segment or route) crosses a side, and, when `entrance`
 * is set (no road network), one gap of that width in the middle of every side.
 */
export function borderOpenings(r: Rect, lines: [number, number][][], width = 2.6, entrance = 3): Pick<Gate, 'side' | 'x' | 'z' | 'width'>[] {
  const out: Pick<Gate, 'side' | 'x' | 'z' | 'width'>[] = !entrance ? [] : [
    { side: 'N', x: r.x + r.w / 2, z: r.z, width: entrance }, { side: 'S', x: r.x + r.w / 2, z: r.z + r.d, width: entrance },
    { side: 'W', x: r.x, z: r.z + r.d / 2, width: entrance }, { side: 'E', x: r.x + r.w, z: r.z + r.d / 2, width: entrance },
  ];
  const sides: { side: Side; fixed: 'x' | 'z'; at: number; lo: number; hi: number }[] = [
    { side: 'N', fixed: 'z', at: r.z, lo: r.x, hi: r.x + r.w }, { side: 'S', fixed: 'z', at: r.z + r.d, lo: r.x, hi: r.x + r.w },
    { side: 'W', fixed: 'x', at: r.x, lo: r.z, hi: r.z + r.d }, { side: 'E', fixed: 'x', at: r.x + r.w, lo: r.z, hi: r.z + r.d },
  ];
  for (const pts of lines) {
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
      for (const s of sides) {
        const a = s.fixed === 'x' ? ax : az, b = s.fixed === 'x' ? bx : bz;
        if ((a - s.at) * (b - s.at) > 0 || a === b) continue;
        const t = (s.at - a) / (b - a);
        const along = s.fixed === 'x' ? az + (bz - az) * t : ax + (bx - ax) * t;
        if (along < s.lo || along > s.hi) continue;
        out.push(s.fixed === 'x' ? { side: s.side, x: s.at, z: along, width } : { side: s.side, x: along, z: s.at, width });
      }
    }
  }
  return out;
}
