import { describe, expect, it } from 'vitest';
import { posterns, wallSegments } from '../src/logic/walls';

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
  it('derives a postern where a route crosses a wall away from a gate', () => {
    const cities = [{ id: 'a', rect: r }];
    const ps = posterns(cities, [{ cityId: 'a', x: 100, z: 25 }],
      [{ points: [[110, 10], [100, 10], [90, 10]] }, { points: [[110, 25], [100, 25], [90, 25]] }]);
    expect(ps).toEqual([{ cityId: 'a', side: 'E', x: 100, z: 10, width: 5 }]);
  });
  it('merges posterns that would leave only short stubs between them', () => {
    const ps = posterns([{ id: 'a', rect: r }], [], [{ points: [[100, 10], [100, 18]] }, { points: [[100, 26]] }, { points: [[100, 45]] }]);
    expect(ps.map((p) => [p.z, p.width])).toEqual([[18, 21], [45, 5]]);
  });
});
