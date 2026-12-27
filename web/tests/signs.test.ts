// Plan signs of a PR on the map: only the worst warnings as pills (one "+N" pill for the rest), pills beside the
// estates where there is room, and signs that crowd collapse into one badge.
import { describe, expect, it } from 'vitest';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { coloursPlan } from '../src/data/fixturePlan';
import { moreWarningsText, warningKeys, warningOrder, warningPills, WARN_PILLS, WARN_PILLS_SMALL, withRules } from '../src/logic/planChanges';
import { nearGroups, placeBeside } from '../src/ui/signs';
import type { PlanChanges, PlanDependency } from '../src/types';

const dep = (flags: PlanDependency['flags'], i: number): PlanDependency => ({
  status: 'added', fromAreaId: 'a' + i, toAreaId: 'b' + i, fromCityId: 'c', toCityId: 'c', importsBefore: 0, importsAfter: 2,
  flowId: null, flags, examples: [], points: [[0, 0], [10, 0]], segments: [],
});

describe('warning pills on the map', () => {
  const p = { basis: 'scan', note: null, endpoints: [], resources: [
    { status: 'added', resourceId: null, kind: 'database', name: 'db', areaId: 'x', buildingId: null, flags: ['bypass'], points: [], segments: [] },
  ], dependencies: [dep(['mutual'], 0), dep([], 1), dep(['cycle'], 2), dep(['forbidden', 'mutual'], 3), dep(['upward'], 4)] } as unknown as PlanChanges;

  it('keeps the worst first (the owner\'s broken rule, then the worst flag), resource bypasses last', () => {
    expect(warningKeys(p)).toEqual([...warningOrder(p).map((i) => 'd' + i), 'r0']);
    expect(warningKeys(p)[0]).toBe('d3');
  });
  it('shows 3 pills on a desktop and 2 on a phone, and counts the rest for one "+N" pill', () => {
    expect(WARN_PILLS).toBe(3);
    expect(WARN_PILLS_SMALL).toBe(2);
    const keys = warningKeys(p);
    const d = warningPills(p, WARN_PILLS), m = warningPills(p, WARN_PILLS_SMALL);
    expect([...d.shown]).toEqual(keys.slice(0, 3));
    expect(d.rest).toBe(keys.length - 3);
    expect([...m.shown]).toEqual(keys.slice(0, 2));
    expect(m.rest).toBe(keys.length - 2);
    expect(warningPills({ ...p, dependencies: [], resources: [] }, 3)).toEqual({ shown: new Set(), rest: 0 });
  });
  it('says "+N ostrzeżeń" in proper Polish', () => {
    expect(moreWarningsText(1)).toBe('+1 ostrzeżenie');
    expect(moreWarningsText(2)).toBe('+2 ostrzeżenia');
    expect(moreWarningsText(5)).toBe('+5 ostrzeżeń');
    expect(moreWarningsText(12)).toBe('+12 ostrzeżeń');
    expect(moreWarningsText(22)).toBe('+22 ostrzeżenia');
  });
  it('works on the fixture plan under the owner rules', () => {
    const plan = withRules(coloursPlan(buildFixtureWorld()), [])!;
    const all = warningKeys(plan);
    const pills = warningPills(plan, WARN_PILLS_SMALL);
    expect(pills.shown.size + pills.rest).toBe(all.length);
  });
});

describe('placing a pill beside the estates', () => {
  const screen = { x0: 0, y0: 0, x1: 1000, y1: 800 };
  it('takes its own place when that is free', () => {
    expect(placeBeside({ sx: 500, sy: 400 }, 100, 20, [], [], screen)).toEqual({ sx: 500, sy: 400 });
  });
  it('steps beside an estate it would cover, the nearest side first', () => {
    const estate = { x0: 400, y0: 300, x1: 600, y1: 500 };
    const q = placeBeside({ sx: 580, sy: 400 }, 100, 20, [estate], [], screen);
    // right of the estate (nearer than the left), at the anchor's height
    expect(q.sx - 50).toBeGreaterThanOrEqual(600);
    expect(q.sy).toBe(400);
  });
  it('steps past the pills already placed and stays off the estates', () => {
    const estate = { x0: 400, y0: 300, x1: 600, y1: 500 };
    const first = placeBeside({ sx: 580, sy: 400 }, 100, 20, [estate], [], screen);
    const box = { x0: first.sx - 50, y0: first.sy - 10, x1: first.sx + 50, y1: first.sy + 10 };
    const second = placeBeside({ sx: 580, sy: 400 }, 100, 20, [estate], [box], screen);
    const b2 = { x0: second.sx - 50, y0: second.sy - 10, x1: second.sx + 50, y1: second.sy + 10 };
    const over = (a: typeof box, b: typeof box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
    expect(over(b2, box)).toBe(false);
    expect(over(b2, estate)).toBe(false);
  });
  it('stays at its place (stepping down) when there is no room within reach', () => {
    const estate = { x0: 0, y0: 0, x1: 1000, y1: 800 };
    expect(placeBeside({ sx: 500, sy: 400 }, 100, 20, [estate], [], screen, 200)).toEqual({ sx: 500, sy: 400 });
  });
});

describe('signs that crowd collapse', () => {
  it('groups points closer than 40 px (single linkage), leaving lone points alone', () => {
    const g = nearGroups([{ sx: 0, sy: 0, id: 'a' }, { sx: 30, sy: 0, id: 'b' }, { sx: 60, sy: 0, id: 'c' }, { sx: 300, sy: 0, id: 'd' }]);
    expect(g).toHaveLength(1);
    expect(g[0].map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(nearGroups([{ sx: 0, sy: 0 }, { sx: 100, sy: 0 }])).toEqual([]);
  });
});
