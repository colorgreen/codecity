import { describe, expect, it } from 'vitest';
import { FLAG_WHY, FLOW_COL, bandTriangles, chevronTriangles, flowOffsets, flowTone, flowWidth, offsetPolyline } from '../src/logic/flows';
import type { FlowFlag } from '../src/types';

type XZ = [number, number];

describe('flow colouring', () => {
  it('cycles and cross-city flows are bad, mutual and upward suspicious, the rest clean', () => {
    expect(flowTone([])).toBe('clean');
    expect(flowTone(['mutual'])).toBe('warn');
    expect(flowTone(['upward'])).toBe('warn');
    expect(flowTone(['cycle'])).toBe('bad');
    expect(flowTone(['cross-city'])).toBe('bad');
    expect(flowTone(['mutual', 'cycle'])).toBe('bad');
    expect(new Set(Object.values(FLOW_COL)).size).toBe(3);
  });
  it('every flag has a Polish explanation', () => {
    for (const f of ['mutual', 'cycle', 'cross-city', 'upward'] as FlowFlag[]) expect(FLAG_WHY[f].length).toBeGreaterThan(10);
  });
  it('width grows with weight within bounds', () => {
    expect(flowWidth(0)).toBeCloseTo(0.45);
    expect(flowWidth(10)).toBeGreaterThan(flowWidth(2));
    expect(flowWidth(1e6)).toBeCloseTo(1.8);
  });
});

describe('offsetPolyline', () => {
  it('moves to the right-hand side of travel (north = -z)', () => {
    // travelling east (+x): right is south (+z)
    expect(offsetPolyline([[0, 0], [10, 0]], 1)).toEqual([[0, 1], [10, 1]]);
    // travelling north (-z): right is east (+x)
    expect(offsetPolyline([[0, 0], [0, -10]], 1)).toEqual([[1, 0], [1, -10]]);
  });
  it('mitres a right-angle corner', () => {
    const p = offsetPolyline([[0, 0], [10, 0], [10, 10]], 1);
    expect(p[1][0]).toBeCloseTo(9);
    expect(p[1][1]).toBeCloseTo(1);
  });
  it('jogs where the offset changes on a straight run', () => {
    const p = offsetPolyline([[0, 0], [10, 0], [20, 0]], [1, 2]);
    expect(p).toHaveLength(4);
    expect(p[1]).toEqual([10, 1]);
    expect(p[2][1]).toBeCloseTo(2);
    expect(p[2][0]).toBeGreaterThan(10);
  });
});

describe('flowOffsets', () => {
  const f = (id: string, points: XZ[], weight = 1, width = 0.5) => ({ id, points, weight, width });

  it('opposite flows end up on opposite sides of the road', () => {
    const o = flowOffsets([f('ab', [[0, 0], [20, 0]]), f('ba', [[20, 0], [0, 0]])]);
    const a = offsetPolyline([[0, 0], [20, 0]], o.get('ab')!), b = offsetPolyline([[20, 0], [0, 0]], o.get('ba')!);
    expect(a[0][1]).toBeGreaterThan(0);
    expect(b[0][1]).toBeLessThan(0);
    expect(o.get('ab')).toEqual(o.get('ba')); // same slot: both next to the centre line
  });

  it('same-direction flows take different slots only where they share the road, heaviest nearest', () => {
    const o = flowOffsets([
      f('heavy', [[0, 0], [20, 0], [20, 20]], 10),
      f('light', [[10, 0], [20, 0], [20, -20]], 1),
    ]);
    const h = o.get('heavy')!, l = o.get('light')!;
    expect(h[0]).toBeLessThan(l[0]); // shared piece: light stacked outside
    expect(l[1]).toBeCloseTo(h[1]); // own piece: back to slot 0
    expect(l[0] - h[0]).toBeGreaterThanOrEqual(0.5); // no overlap of 0.5 wide bands
  });
});

describe('flows on curved roads', () => {
  const f = (id: string, points: XZ[], weight = 1, width = 0.5) => ({ id, points, weight, width });
  // a quarter circle sampled every few degrees, like a rounded avenue corner
  const arc: XZ[] = Array.from({ length: 16 }, (_, i) => { const a = (i / 15) * Math.PI / 2; return [30 * Math.cos(a), 30 * Math.sin(a)] as XZ; });

  it('flows sharing a diagonal or curved stretch take different slots', () => {
    const diag = flowOffsets([f('a', [[0, 0], [20, 20]], 5), f('b', [[0, 0], [20, 20]], 1)]);
    expect(diag.get('b')![0]).toBeGreaterThan(diag.get('a')![0]);
    const o = flowOffsets([f('a', arc, 5), f('b', arc, 1), f('c', [...arc].reverse(), 1)]);
    const a = o.get('a')!, b = o.get('b')!, c = o.get('c')!;
    for (let i = 0; i < a.length; i++) expect(b[i] - a[i]).toBeGreaterThanOrEqual(0.5);
    expect(c[0]).toBeCloseTo(a[0]); // the other direction keeps its own side, next to the centre line
  });

  it('chevrons sit along a curve made of short pieces', () => {
    const t = chevronTriangles(arc, 0.5, 0.6, 7);
    expect(t.length / 12).toBeGreaterThanOrEqual(4); // arc length ≈ 47 m
    for (const [x, z] of t) expect(Math.abs(Math.hypot(x, z) - 30)).toBeLessThan(2);
  });
});

describe('bandTriangles', () => {
  it('ends in an arrowhead whose tip is at the destination', () => {
    const t = bandTriangles([[0, 0], [20, 0]], 1, 0.5);
    expect(t.length % 3).toBe(0);
    const tip = t[t.length - 2];
    expect(tip[0]).toBeCloseTo(20);
    expect(tip[1]).toBeCloseTo(1);
    // the body stays within the band (z in [0.75, 1.25]); the head is wider
    const body = t.slice(0, -3);
    for (const p of body) { expect(p[1]).toBeGreaterThanOrEqual(0.75 - 1e-6); expect(p[1]).toBeLessThanOrEqual(1.25 + 1e-6); }
    expect(Math.max(...body.map((p) => p[0]))).toBeLessThan(20);
  });
  it('returns nothing for a degenerate line', () => {
    expect(bandTriangles([[1, 1], [1, 1]], 1, 0.5)).toEqual([]);
  });
});
