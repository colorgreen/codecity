import { describe, expect, it } from 'vitest';
import {
  assignLevels, clusterPoint, dec1, declutter, levelMarker, MARKER_PRIO, partBars, PART_LABEL, rankedEstates, rankingOf, rankKey, rankOf, scoreOf,
  type MarkerBox,
} from '../src/logic/insights';
import type { Area, AttentionLevel } from '../src/types';

const scores = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 'a' + String(i).padStart(2, '0'), score: 100 - i * 2 }));
const count = (m: Map<string, AttentionLevel>, ...l: AttentionLevel[]) => [...m.values()].filter((x) => l.includes(x)).length;

describe('levels under the attention budget', () => {
  it('caps critical at 5% and critical+bad at 20%', () => {
    const m = assignLevels(scores(40));
    expect(count(m, 'critical')).toBe(2);
    expect(count(m, 'critical', 'bad')).toBe(8);
    expect(m.get('a00')).toBe('critical');
  });
  it('allows at most one critical with fewer than 20 estates', () => {
    const m = assignLevels(scores(17));
    expect(count(m, 'critical')).toBe(1);
    expect(count(m, 'critical', 'bad')).toBeLessThanOrEqual(3);
  });
  it('respects the score floors (60 critical, 45 bad, 30 watch)', () => {
    const m = assignLevels([{ id: 'x', score: 59 }, { id: 'y', score: 44 }, { id: 'z', score: 30 }, { id: 'w', score: 29 },
      ...Array.from({ length: 16 }, (_, i) => ({ id: 'f' + i, score: 0 }))]);
    expect(m.get('x')).toBe('bad');
    expect(m.get('y')).toBe('watch');
    expect(m.get('z')).toBe('watch');
    expect(m.get('w')).toBe('ok');
  });
});

describe('ranking and number keys', () => {
  const areas = [
    { areaId: 'b1', score: 70, level: 'bad' as const }, { areaId: 'c', score: 65, level: 'critical' as const },
    { areaId: 'w', score: 90, level: 'watch' as const }, { areaId: 'b2', score: 80, level: 'bad' as const },
  ];
  it('puts critical first, then bad by score, and leaves out watch/ok', () => {
    expect(rankingOf(areas)).toEqual(['c', 'b2', 'b1']);
  });
  it('maps 1..9 to the ranking and nothing else', () => {
    const ins = { ranking: rankingOf(areas) };
    expect(rankKey(ins, '1')).toBe('c');
    expect(rankKey(ins, '3')).toBe('b1');
    expect(rankKey(ins, '4')).toBeNull();
    expect(rankKey(ins, '0')).toBeNull();
    expect(rankKey(ins, 'g')).toBeNull();
    expect(rankKey(null, '1')).toBeNull();
    expect(rankOf(ins, 'b2')).toBe(2);
    expect(rankOf(ins, 'w')).toBeNull();
  });
});

describe('score parts as bars', () => {
  it('keeps the contract order, Polish labels and weights', () => {
    const bars = partBars({ churn: 1, complexity: 0.5, tangle: 0, findings: 2, rework: -1, attention: 0.25 });
    expect(bars.map((b) => b.label)).toEqual(['Zmiany', 'Złożoność', 'Splątanie', 'Uwagi recenzji', 'Poprawki agentów', 'Twoje decyzje']);
    expect(bars.map((b) => b.value)).toEqual([1, 0.5, 0, 1, 0, 0.25]);
    expect(bars.map((b) => b.points)).toEqual([25, 10, 0, 15, 0, 3]);
    expect(PART_LABEL.attention).toBe('Twoje decyzje');
    expect(scoreOf({ churn: 1, complexity: 1, tangle: 1, findings: 1, rework: 1, attention: 1 })).toBe(100);
  });
});

describe('markers', () => {
  it('has one marker kind per signalling level and none for ok', () => {
    expect(levelMarker('critical')).toBe('critical');
    expect(levelMarker('bad')).toBe('bad');
    expect(levelMarker('watch')).toBe('watch');
    expect(levelMarker('ok')).toBeNull();
    expect(MARKER_PRIO.decision > MARKER_PRIO.critical && MARKER_PRIO.critical > MARKER_PRIO.site
      && MARKER_PRIO.site > MARKER_PRIO.bad && MARKER_PRIO.bad > MARKER_PRIO.watch).toBe(true);
  });
  const box = (id: string, kind: MarkerBox['kind'], sx: number, sy: number, w = 30, h = 30): MarkerBox => ({ id, kind, sx, sy, w, h });
  it('places higher priority first and collapses what cannot step aside into +N', () => {
    // a ring of markers around a decision: nobody has room to step aside
    const items = [box('w', 'watch', 100, 100, 12, 12), box('b', 'bad', 100, 100), box('c', 'critical', 100, 100), box('d', 'decision', 100, 100),
      box('s', 'site', 100, 100), ...[[-40, 0], [40, 0], [0, -40], [0, 40], [40, -40], [-40, -40], [40, 40], [-40, 40]].map(([x, y], i) => box('x' + i, 'decision', 100 + x, 100 + y, 30, 30))];
    const out = declutter(items);
    const top = out.find((p) => p.item.id === 'd')!;
    expect(top.sx).toBe(100);
    expect(top.hidden.map((h) => h.id)).toEqual(expect.arrayContaining(['c', 's', 'b', 'w']));
    expect(out.find((p) => p.item.id === 'w')).toBeUndefined();
  });
  it('lets a lower marker step aside next to the one in its way', () => {
    const out = declutter([box('c', 'critical', 100, 100), box('b', 'bad', 104, 104)]);
    expect(out).toHaveLength(2);
    const b = out.find((p) => p.item.id === 'b')!;
    expect(b.hidden).toEqual([]);
    expect(Math.hypot(b.sx - 104, b.sy - 104)).toBeLessThanOrEqual(60);
    // no overlap after the step
    const c = out.find((p) => p.item.id === 'c')!;
    expect(Math.abs(b.sx - c.sx) >= 30 || Math.abs(b.sy - c.sy) >= 30).toBe(true);
  });
  it('never moves watch dots: they collapse', () => {
    const out = declutter([box('b', 'bad', 100, 100), box('w', 'watch', 102, 100, 12, 12)]);
    expect(out).toHaveLength(1);
    expect(out[0].hidden.map((h) => h.id)).toEqual(['w']);
  });
  it('anchors a multi-place marker on its biggest group of buildings', () => {
    const b = (x: number, areaId: string) => ({ x, z: 0, w: 2, d: 2, areaId });
    expect(clusterPoint([b(0, 'a'), b(10, 'a'), b(500, 'z')])).toEqual({ x: 6, z: 1 });
    expect(clusterPoint([])).toBeNull();
  });
});

describe('ranked estates and numbers', () => {
  const A = (id: string, depth: number, parentId: string | null, buildings: number): Area =>
    ({ id, cityId: 'c', parentId, name: id, path: id, depth, rect: { x: 0, z: 0, w: 1, d: 1 }, buildings, central: false, moved: false });
  it('drops a district covered 80% by its estates and keeps depth 0/1 with 3+ buildings', () => {
    const ids = rankedEstates([A('d1', 0, null, 10), A('e1', 1, 'd1', 5), A('e2', 1, 'd1', 3), A('m', 2, 'e1', 3),
      A('d2', 0, null, 10), A('e3', 1, 'd2', 3), A('tiny', 0, null, 2)]).map((a) => a.id);
    expect(ids).toEqual(['e1', 'e2', 'd2', 'e3']);
  });
  it('formats fractional counts with one decimal and a comma', () => {
    expect(dec1(2.5)).toBe('2,5');
    expect(dec1(3)).toBe('3');
    expect(dec1(0.04)).toBe('0');
    expect(dec1(1.96)).toBe('2');
  });
});
