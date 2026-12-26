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

/** Outward unit normal of a side. */
export function outward(side: Side): [number, number] {
  return side === 'N' ? [0, -1] : side === 'S' ? [0, 1] : side === 'W' ? [-1, 0] : [1, 0];
}
