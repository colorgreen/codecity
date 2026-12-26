import { describe, expect, it } from 'vitest';
import { aggregate, type AggregateView, type BubbleItem } from '../src/logic/aggregate';

const item = (id: string, cityId: string, districtId: string, x: number, severity: BubbleItem['severity'] = 'warn', quiet = false, sub?: string): BubbleItem =>
  ({ id, anchorKey: id, cityId, areaChain: sub ? [districtId, sub] : [districtId], x, y: 0, z: 0, severity, quiet });

const view = (scale: number, citySize: number, distSize: number, subSize = distSize): AggregateView => ({
  project: (x) => ({ sx: x * scale, sy: 100, visible: true }),
  sizeOf: (level, id) => (level === 'city' ? citySize : id.startsWith('d') ? distSize : subSize),
  cityPx: 200, areaPx: 120, minGap: 40,
});

describe('bubble aggregation', () => {
  const items = [item('a', 'c1', 'd1', 0, 'bad'), item('b', 'c1', 'd1', 10), item('c', 'c1', 'd2', 100), item('d', 'c2', 'd3', 400, 'info')];
  it('collapses a far city into one bubble per city', () => {
    const p = aggregate(items, view(1, 100, 50));
    expect(p.map((b) => [b.key, b.items.length, b.severity])).toEqual([['c:c1', 3, 'bad'], ['c:c2', 1, 'info']]);
  });
  it('splits into districts when the city is large enough on screen', () => {
    const p = aggregate(items, view(1, 500, 80));
    expect(p.map((b) => b.key).sort()).toEqual(['a:d1', 'a:d2', 'a:d3']);
  });
  it('splits into single anchors when close and keeps them apart', () => {
    const p = aggregate(items, view(10, 5000, 1000));
    expect(p.length).toBe(4);
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) expect(Math.abs(p[i].sx - p[j].sx)).toBeGreaterThanOrEqual(40);
  });
  it('merges anchors that would overlap on screen and keeps the worst severity', () => {
    const p = aggregate(items, view(1, 5000, 1000)); // a and b are 10 px apart
    const merged = p.find((b) => b.items.some((i) => i.id === 'a'))!;
    expect(merged.items.map((i) => i.id).sort()).toEqual(['a', 'b']);
    expect(merged.severity).toBe('bad');
    expect(merged.level).toBe('area');
  });
  it('follows the area tree: a large district splits into its estates, a small estate stays one bubble', () => {
    const deep = [item('a', 'c1', 'd1', 0, 'bad', false, 's1'), item('b', 'c1', 'd1', 100, 'warn', false, 's1'),
      item('c', 'c1', 'd1', 300, 'warn', false, 's2'), item('d', 'c1', 'd1', 600, 'info')];
    const p = aggregate(deep, view(1, 5000, 800, 60));
    expect(p.map((b) => b.key).sort()).toEqual(['a:s1', 'a:s2', 'p:d']);
    expect(p.find((b) => b.key === 'a:s1')!.groupId).toBe('s1');
    const close = aggregate(deep, view(1, 5000, 800, 900));
    expect(close.every((b) => b.level === 'anchor')).toBe(true);
  });
  it('drops invisible groups and counts open items', () => {
    const v = view(1, 100, 50);
    v.project = (x) => ({ sx: x, sy: 0, visible: x < 300 });
    const p = aggregate([...items, item('e', 'c1', 'd1', 5, 'warn', true)], v);
    expect(p.length).toBe(1);
    expect(p[0].open).toBe(3);
  });
});
