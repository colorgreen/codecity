import { describe, expect, it } from 'vitest';
import { afterMarks, contextTarget, latestChanges, viewOf } from '../src/logic/after';
import { readUrl, urlQuery } from '../src/app/state';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { NEW_AREA, refactorContexts, refactorPlan, refactorSteps, refactorWorld } from '../src/data/fixtureRefactor';
import { mapPlan, planLines } from '../src/logic/planChanges';
import { FixtureSource } from '../src/data/fixtureSource';
import { ApiError } from '../src/data/source';
import type { Area, Building, Change } from '../src/types';

const bld = (id: string, path: string, x = 0, annexes: Building['annexes'] = []) => ({ id, path, x, z: 0, w: 4, d: 4, annexes });
const area = (id: string, path: string) => ({ id, path, rect: { x: 0, z: 0, w: 10, d: 10 } }) as Area;
const ch = (path: string, status: Change['status'], o: Partial<Change> = {}): Change => ({ path, buildingId: null, status, additions: 1, deletions: 1, from: null, site: null, annex: null, ...o, shapeIds: o.shapeIds ?? [] });

describe('Przed | Po: matching the changes to the town after the PR', () => {
  const before = { buildings: [bld('b-old', 'a/old.py', 0), bld('b-main', 'a/main.py', 10), bld('b-gone', 'a/gone.py', 20), bld('b-btn', 'ui/Button.tsx', 30)], areas: [area('A', 'a'), area('U', 'ui')] };
  const after = {
    buildings: [bld('n-new', 'n/new.py', 50), bld('n-moved', 'n/moved.py', 60), bld('n-main', 'a/main.py', 10),
      bld('n-btn', 'ui/Button.tsx', 30, [{ kind: 'stories', path: 'ui/Button.stories.tsx', nloc: 9, count: 2, x: 30, z: 2, w: 2, d: 2 }])],
    areas: [area('A2', 'a'), area('U2', 'ui'), area('N', 'n')],
  };
  const turn = { steps: [
    { index: 0, title: '', layer: 'logic' as const, changes: [ch('n/new.py', 'added'), ch('n/moved.py', 'renamed', { buildingId: 'b-old', from: 'a/old.py' }), ch('a/main.py', 'modified', { buildingId: 'b-main' })] },
    { index: 1, title: '', layer: 'ui' as const, changes: [ch('a/gone.py', 'deleted', { buildingId: 'b-gone' }), ch('ui/Button.stories.tsx', 'modified', { buildingId: 'b-btn', annex: 'stories' }), ch('a/main.py', 'modified', { buildingId: 'b-main', additions: 9 })] },
  ] };
  it('the latest change of every path', () => {
    expect(latestChanges(turn).filter((c) => c.path === 'a/main.py')).toHaveLength(1);
    expect(latestChanges(turn).find((c) => c.path === 'a/main.py')!.additions).toBe(9);
  });
  it('finds each change by path (a move at its new place), an annex by its path; deleted files have no mark', () => {
    const { marks } = afterMarks(turn, before, after);
    const by = Object.fromEntries(marks.map((m) => [m.path, m]));
    expect(by['n/new.py']).toMatchObject({ status: 'added', buildingId: 'n-new' });
    expect(by['n/moved.py']).toMatchObject({ status: 'renamed', buildingId: 'n-moved' });
    expect(by['a/main.py']).toMatchObject({ status: 'modified', buildingId: 'n-main' });
    expect(by['ui/Button.stories.tsx']).toMatchObject({ buildingId: 'n-btn', annex: 'stories' });
    expect(by['a/gone.py']).toBeUndefined();
  });
  it('the lots moved and deleted buildings leave are empty lots; estates only in the after-world are new', () => {
    const { empty, newAreas } = afterMarks(turn, before, after);
    expect(empty).toEqual([{ path: 'n/moved.py', status: 'renamed', rect: { x: 0, z: 0, w: 4, d: 4 } }, { path: 'a/gone.py', status: 'deleted', rect: { x: 20, z: 0, w: 4, d: 4 } }]);
    expect(newAreas.map((a) => a.id)).toEqual(['N']);
  });
  it('a server that keeps the old path finds the moved building by `from`', () => {
    const t = { steps: [{ index: 0, title: '', layer: 'logic' as const, changes: [ch('x/unknown.py', 'renamed', { from: 'a/main.py' })] }] };
    expect(afterMarks(t, before, after).marks[0].buildingId).toBe('n-main');
  });
  it('a context line flies to its estate in the current view, or to the other world\'s rectangle', () => {
    const areas = new Map([['A', { id: 'A', rect: { x: 1, z: 2, w: 3, d: 4 } }]]);
    const other = { areas: [{ id: 'N', rect: { x: 9, z: 9, w: 9, d: 9 } }] } as never;
    expect(contextTarget({ areaIdBefore: 'A', areaIdAfter: 'A2' }, 'przed', (id) => areas.get(id), other)).toEqual({ areaId: 'A', rect: { x: 1, z: 2, w: 3, d: 4 } });
    expect(contextTarget({ areaIdBefore: null, areaIdAfter: 'N' }, 'przed', (id) => areas.get(id), other)).toEqual({ areaId: null, rect: { x: 9, z: 9, w: 9, d: 9 } });
    expect(contextTarget({ areaIdBefore: null, areaIdAfter: 'N' }, 'przed', (id) => areas.get(id), null)).toEqual({ areaId: null, rect: null });
  });
});

describe('Przed | Po in the URL', () => {
  it('view=po only with a PR; anything else is "Przed"', () => {
    expect(viewOf(new URLSearchParams('view=po'))).toBe('po');
    expect(viewOf(new URLSearchParams('view=x'))).toBe('przed');
    const s = readUrl('?fixture=1&project=kramik&pr=pr-superadmin&view=po');
    expect(s.view).toBe('po');
    expect(readUrl('?' + urlQuery(s))).toEqual(s);
    expect(urlQuery({ ...s, view: 'przed' })).not.toContain('view');
    expect(readUrl('?project=kramik&view=po').view).toBe('przed');
    expect(urlQuery({ ...s, pr: null })).not.toContain('view');
  });
});

describe('the fixture refactor proposal', () => {
  const before = buildFixtureWorld();
  const after = refactorWorld(before);
  it('the town after keeps the geography: every estate where it stood, the river too; the new estate on land, sealed', () => {
    for (const a of before.areas.filter((x) => !x.parentId)) {
      const b = after.areas.find((x) => x.id === a.id)!;
      expect([b.rect.x, b.rect.z]).toEqual([a.rect.x, a.rect.z]);
    }
    expect(after.terrain.river!.points[0]).toEqual(before.terrain.river!.points[0]);
    const na = after.areas.find((a) => a.id === NEW_AREA)!;
    expect(na.boundary).toMatchObject({ sealed: true, gates: 1, buildings: 3 });
    expect(na.boundary!.entrances).toHaveLength(1);
    expect(after.project.hypothetical).toBe(true);
  });
  it('its steps put the moves and the new file on their lots in the town after; the contexts start with the new estate', () => {
    const steps = refactorSteps(after);
    const moved = steps[0].changes.filter((c) => c.status === 'renamed');
    expect(moved.map((c) => c.from)).toEqual(['api/app/core/admin.py', 'api/app/orders/reports/daily.py']);
    for (const c of steps[0].changes) expect(c.site?.areaId).toBe(NEW_AREA);
    const ctx = refactorContexts(before, after);
    expect(ctx[0]).toMatchObject({ path: 'api/app/superadmin', status: 'added', areaIdBefore: null });
    expect(ctx.some((c) => c.path === 'api/app/core' && c.before!.gates === 1 && c.after!.gates === 0)).toBe(true);
    const marks = afterMarks({ steps }, before, after);
    expect(marks.marks.filter((m) => m.buildingId).length).toBe(5);
    expect(marks.empty).toHaveLength(2);
    expect(marks.newAreas.map((a) => a.id)).toEqual([NEW_AREA]);
  });
  it('the fixture source serves it: the turn has `after`, the after-world only for that PR', async () => {
    const src = new FixtureSource();
    const t = await src.turn('kramik', 'pr-superadmin');
    expect(t.after).toBe(true);
    expect(t.plan?.basis).toBe('refactor');
    expect((await src.afterWorld('kramik', 'pr-superadmin')).areas.some((a) => a.id === NEW_AREA)).toBe(true);
    await expect(src.afterWorld('kramik', 'pr-42')).rejects.toBeInstanceOf(ApiError);
    expect((await src.turn('kramik', 'pr-42')).after).toBe(false);
  });
});

describe('a refactor\'s plan is told in terms of the town after', () => {
  const before = buildFixtureWorld();
  const after = refactorWorld(before);
  const plan = refactorPlan(before, after);
  const ids = new Set(after.areas.map((a) => a.id)), segs = new Set(after.network.segments.map((s) => s.id));
  it('every dependency names after-world estates and rides after-world segments; the new estate gains flagged imports', () => {
    expect(plan.basis).toBe('refactor');
    expect(plan.note).toBeTruthy();
    expect(plan.dependencies.length).toBeGreaterThan(0);
    for (const d of plan.dependencies) {
      expect(ids.has(d.fromAreaId) && ids.has(d.toAreaId)).toBe(true);
      for (const s of d.segments) expect(segs.has(s)).toBe(true);
    }
    expect(plan.dependencies.some((d) => d.status === 'added' && d.toAreaId === NEW_AREA && d.flags.length > 0)).toBe(true);
  });
  it('on the drawn map: nothing when not shown; ids the world does not know keep their text but lose their line', () => {
    expect(mapPlan(plan, false, () => true)).toBeNull();
    expect(planLines(mapPlan(plan, true, (id) => ids.has(id))).length).toBe(planLines(plan).length);
    const beforeIds = new Set(before.areas.map((a) => a.id));
    const onBefore = mapPlan(plan, true, (id) => beforeIds.has(id))!;
    expect(onBefore.dependencies).toHaveLength(plan.dependencies.length);
    for (const d of onBefore.dependencies) if (d.fromAreaId === NEW_AREA || d.toAreaId === NEW_AREA) expect(d.points).toEqual([]);
  });
});

describe('"one gate" of an estate', () => {
  it('the new sealed estate of the town after: its gate, its bridge and one road from its entrance to the gate', async () => {
    const { gateLinks } = await import('../src/logic/netPath');
    const before = buildFixtureWorld();
    const after = refactorWorld(before);
    const na = after.areas.find((a) => a.id === NEW_AREA)!;
    const inside = (id: string) => { for (let x: string | null | undefined = id; x; x = after.areas.find((a) => a.id === x)?.parentId) if (x === NEW_AREA) return true; return false; };
    const links = gateLinks(after, na, inside);
    expect(links).toHaveLength(1);
    expect(links[0].bridge?.id).toBe(links[0].gate.bridgeId);
    const ents = after.network.nodes.filter((n) => n.kind === 'entrance' && n.refId === NEW_AREA).map((n) => [n.x, n.z]);
    expect(links[0].points.length).toBeGreaterThan(1);
    expect(ents).toContainEqual(links[0].points[0]);
  });
});
