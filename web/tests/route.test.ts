import { describe, expect, it } from 'vitest';
import { buildPath, distanceToPath, pointAt, roundTrip } from '../src/logic/route';

describe('route interpolation', () => {
  const p = buildPath([[0, 0], [10, 0], [10, 10]]);
  it('measures length', () => { expect(p.length).toBe(20); });
  it('interpolates by distance along the path', () => {
    expect(pointAt(p, 0)).toMatchObject({ x: 0, z: 0 });
    expect(pointAt(p, 0.25)).toMatchObject({ x: 5, z: 0 });
    expect(pointAt(p, 0.75)).toMatchObject({ x: 10, z: 5 });
    expect(pointAt(p, 1)).toMatchObject({ x: 10, z: 10 });
    expect(pointAt(p, 2)).toMatchObject({ x: 10, z: 10 });
  });
  it('gives the heading of the segment', () => {
    expect(pointAt(p, 0.1).angle).toBeCloseTo(Math.PI / 2);
    expect(pointAt(p, 0.9).angle).toBeCloseTo(0);
  });
  it('drives out and back on opposite lanes', () => {
    const out = roundTrip(p, 0.25, 0.5), back = roundTrip(p, 1.75, 0.5);
    expect(out.returning).toBe(false);
    expect(back.returning).toBe(true);
    expect(out.x).toBeCloseTo(5); expect(back.x).toBeCloseTo(5);
    expect(Math.sign(out.z)).toBe(-Math.sign(back.z));
    expect(Math.abs(out.z)).toBeCloseTo(0.5);
  });
  it('handles degenerate paths', () => {
    const one = buildPath([[3, 4]]);
    expect(pointAt(one, 0.5)).toMatchObject({ x: 3, z: 4 });
    expect(distanceToPath(p, 5, 3)).toBeCloseTo(3);
  });
});
