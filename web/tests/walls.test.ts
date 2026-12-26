import { describe, expect, it } from 'vitest';
import { wallSegments } from '../src/logic/walls';

describe('walls', () => {
  const r = { x: 0, z: 0, w: 100, d: 50 };
  it('builds four sides without gates', () => {
    expect(wallSegments(r, []).length).toBe(4);
  });
  it('cuts an opening for a gate', () => {
    const segs = wallSegments(r, [{ side: 'E', x: 100, z: 25, width: 6 }]).filter((s) => s.side === 'E');
    expect(segs).toEqual([{ side: 'E', x1: 100, z1: 0, x2: 100, z2: 22 }, { side: 'E', x1: 100, z1: 28, x2: 100, z2: 50 }]);
  });
  it('merges overlapping gates', () => {
    const segs = wallSegments(r, [{ side: 'N', x: 50, z: 0, width: 6 }, { side: 'N', x: 53, z: 0, width: 6 }]).filter((s) => s.side === 'N');
    expect(segs.map((s) => [s.x1, s.x2])).toEqual([[0, 47], [56, 100]]);
  });
});
