import { describe, expect, it } from 'vitest';
import { buildFixtureWorld } from '../src/data/fixtureWorld';
import { COLOURS_PR, fixtureTurn } from '../src/data/fixtureTurn';
import { normalizeTurn } from '../src/data/normalize';
import { coloursPlan } from '../src/data/fixturePlan';
import {
  dependencySentence, endpointSentence, endpointWhich, isForbidden, isWarning, planBox, warningOrder, withRules, planColor, planCounts, planLines, planShown, planState, resourceSentence, unionBox,
} from '../src/logic/planChanges';
import { CHANGE_STYLE } from '../src/logic/changes';
import type { PlanChanges, PlanDependency, Turn } from '../src/types';

const dep = (status: PlanDependency['status'], flags: PlanDependency['flags'] = [], points: [number, number][] = [[0, 0], [10, 0]]): PlanDependency => ({
  status, fromAreaId: 'services', toAreaId: 'api', fromCityId: 'c', toCityId: 'c', importsBefore: status === 'added' ? 0 : 2, importsAfter: status === 'removed' ? 0 : 3,
  flowId: null, flags, examples: [], points, segments: [],
});
const name = (id: string) => id;

describe('plan changes: mapping and sentences', () => {
  it('maps statuses to the building change colours and icons', () => {
    expect(planShown('added')).toBe('added');
    expect(planShown('removed')).toBe('deleted');
    expect(planShown('modified')).toBe('modified');
    expect(planColor('removed')).toBe(CHANGE_STYLE.deleted.color);
  });
  it('says in plain Polish what a flagged new dependency does', () => {
    expect(dependencySentence(dep('added', ['cycle']), name)).toBe('PR dodaje import z services do api: zamyka cykl');
    expect(dependencySentence(dep('added', ['forbidden']), name)).toBe('PR dodaje import z services do api: łamie Twoją regułę: zakazane w planie');
    // the worst flag first
    expect(dependencySentence(dep('added', ['upward', 'cycle', 'forbidden']), name)).toBe('PR dodaje import z services do api: łamie Twoją regułę: zakazane w planie, zamyka cykl, kierunek pod prąd warstw');
    expect(dependencySentence(dep('removed', ['cycle']), name)).toBe('PR usuwa zależność services → api');
    expect(dependencySentence(dep('modified'), name)).toBe('PR zmienia zależność services → api (importy: 2 → 3)');
    expect(isWarning(dep('added', ['cycle']))).toBe(true);
    expect(isWarning(dep('modified', ['mutual']))).toBe(true);
    expect(isWarning(dep('removed', ['cycle']))).toBe(false);
    expect(isWarning(dep('added'))).toBe(false);
  });
  it('names the schema that changes at an endpoint', () => {
    const e = { status: 'modified' as const, method: 'GET', path: '/api/cart', gateId: 'g', bridgeId: null, buildingId: null, request: false, response: true };
    expect(endpointSentence(e)).toBe('Zmieniona furtka GET /api/cart: zmienia się odpowiedź');
    expect(endpointWhich({ request: true, response: true })).toBe('zmienia się zapytanie i odpowiedź');
    expect(endpointSentence({ ...e, status: 'removed' })).toBe('Usunięta furtka GET /api/cart');
    expect(endpointSentence({ ...e, status: 'added', request: false, response: false })).toBe('Nowa furtka GET /api/cart');
  });
  it('warns of a new resource use that bypasses the logic', () => {
    const r = { status: 'added' as const, resourceId: 'r', kind: 'files' as const, name: 'Pliki', areaId: 'a', buildingId: null, flags: ['bypass' as const], points: [], segments: [] };
    expect(resourceSentence(r, 'payments')).toMatch(/^Nowe użycie zasobu Pliki z payments: .*z pominięciem logiki$/);
    expect(resourceSentence({ ...r, status: 'removed', flags: [] }, 'payments')).toBe('payments przestaje używać zasobu Pliki');
  });
  it('never reads an unavailable comparison as "no changes"', () => {
    expect(planState(null)).toBe('none');
    expect(planState({ basis: 'unavailable', note: 'brak bazy', dependencies: [], endpoints: [], resources: [] })).toBe('unavailable');
    expect(planState({ basis: 'diff', note: null, dependencies: [], endpoints: [], resources: [] })).toBe('empty');
    expect(planState({ basis: 'diff', note: null, dependencies: [dep('added')], endpoints: [], resources: [] })).toBe('changes');
    // an unavailable plan with stray entries still draws nothing and counts nothing
    const odd: PlanChanges = { basis: 'unavailable', note: null, dependencies: [dep('added', ['cycle'])], endpoints: [], resources: [] };
    expect(planLines(odd)).toEqual([]);
    expect(planCounts(odd)).toEqual({ added: 0, removed: 0, modified: 0, warnings: 0 });
  });
  it('frames the warnings, and the union of boxes', () => {
    const p: PlanChanges = { basis: 'diff', note: null, dependencies: [dep('added', ['cycle'], [[100, 100], [140, 120]]), dep('added', [], [[-500, 0], [-400, 0]])], endpoints: [], resources: [] };
    expect(planBox(planLines(p))).toEqual([100, 100, 140, 120]);
    expect(planBox(planLines(p), false)).toEqual([-500, 0, 140, 120]);
    expect(unionBox(null, [0, 0, 1, 1])).toEqual([0, 0, 1, 1]);
    expect(unionBox([0, 0, 1, 1], [-1, 2, 0, 3])).toEqual([-1, 0, 1, 3]);
  });
});

describe('fixture plan of the sample turn', () => {
  const w = buildFixtureWorld();
  const t = fixtureTurn(COLOURS_PR, w)!;
  it('has 2 added dependencies (one flagged), 1 removed, 1 modified, along road points', () => {
    const p = t.plan!;
    expect(p.basis).toBe('scenario');
    const added = p.dependencies.filter((d) => d.status === 'added');
    expect(added).toHaveLength(2);
    expect(added.filter(isWarning)).toHaveLength(1);
    expect(added.find(isWarning)!.flags).toContain('cycle');
    expect(p.dependencies.filter((d) => d.status === 'removed')).toHaveLength(1);
    expect(p.dependencies.filter((d) => d.status === 'modified')).toHaveLength(1);
    expect(p.dependencies.every((d) => d.points.length >= 2)).toBe(true);
    // the removed one is an existing dependency of the town
    expect(p.dependencies.find((d) => d.status === 'removed')!.flowId).toBeTruthy();
  });
  it('has an added and a modified endpoint at their gates, and a resource use with bypass', () => {
    const p = t.plan!;
    expect(p.endpoints.map((e) => e.status).sort()).toEqual(['added', 'modified']);
    for (const e of p.endpoints) expect(w.gates.some((g) => g.id === e.gateId), e.path).toBe(true);
    expect(p.endpoints.find((e) => e.status === 'modified')!.response).toBe(true);
    expect(p.resources).toHaveLength(1);
    expect(p.resources[0]).toMatchObject({ status: 'added', flags: ['bypass'] });
    expect(p.resources[0].points.length).toBeGreaterThanOrEqual(2);
    expect(planCounts(p)).toEqual({ added: 4, removed: 1, modified: 2, warnings: 2 });
    expect(planLines(p).filter((l) => l.warn)).toHaveLength(2);
  });
  it('another sample turn could not compare the plan and says why', () => {
    const p = fixtureTurn('pr-41', w)!.plan!;
    expect(planState(p)).toBe('unavailable');
    expect(p.note).toBeTruthy();
    expect(planState(fixtureTurn('pr-42', w)!.plan)).toBe('empty');
  });
  it('a turn from an older server has no plan, and normalize keeps a given plan tidy', () => {
    expect(normalizeTurn({ steps: [], events: [] } as unknown as Turn).plan).toBeNull();
    const n = normalizeTurn({ steps: [], events: [], plan: { dependencies: [{ status: 'added', fromAreaId: 'a', toAreaId: 'b', flags: ['cycle', 'nonsense'], points: [[0, 0], [1, 1]] }],
      endpoints: [{ status: 'added', method: 'post', path: '/x' }], resources: [{ status: 'weird', resourceId: 'r', name: 'R', areaId: 'a' }] } } as unknown as Turn).plan!;
    expect(n.basis).toBe('diff');
    expect(n.dependencies[0].flags).toEqual(['cycle']);
    expect(n.endpoints[0].method).toBe('POST');
    expect(n.resources[0].status).toBe('added');
  });
});

describe('plan changes under the owner rules', () => {
  const world = buildFixtureWorld();
  const plan = coloursPlan(world);
  const rule = (from: string, to: string, verdict: 'allow' | 'forbid') => ({ id: 'r1', fromAreaId: from, toAreaId: to, verdict, note: '', createdAt: '' });

  it('flags a dependency that gains imports in a forbidden direction as the strongest warning', () => {
    const d = plan.dependencies.find((x) => x.status === 'added' && !x.flags.length)!;
    const p = withRules(plan, [rule(d.fromAreaId, d.toAreaId, 'forbid')])!;
    const after = p.dependencies[plan.dependencies.indexOf(d)];
    expect(after.flags).toEqual(['forbidden']);
    expect(isForbidden(after)).toBe(true);
    expect(isWarning(after)).toBe(true);
    // broken rules come first among the warnings, before the cycle that was flagged already
    expect(warningOrder(p)[0]).toBe(plan.dependencies.indexOf(d));
    expect(dependencySentence(after, name)).toMatch(/łamie Twoją regułę: zakazane w planie$/);
  });

  it('drops the flag when the rule is gone and leaves removed or shrinking dependencies alone', () => {
    const d = plan.dependencies.find((x) => x.status === 'added' && !x.flags.length)!;
    const forbidden = withRules(plan, [rule(d.fromAreaId, d.toAreaId, 'forbid')])!;
    expect(withRules(forbidden, [])!.dependencies[plan.dependencies.indexOf(d)].flags).toEqual([]);
    const removed = plan.dependencies.find((x) => x.status === 'removed')!;
    expect(withRules(plan, [rule(removed.fromAreaId, removed.toAreaId, 'forbid')])!.dependencies.find((x) => x.status === 'removed')!.flags).toEqual([]);
    // an allow rule never adds a flag, and an unknown plan keeps the server's flags
    expect(withRules(plan, [rule(d.fromAreaId, d.toAreaId, 'allow')])).toBe(plan);
    const served = { ...plan, dependencies: plan.dependencies.map((x) => (x === d ? { ...x, flags: ['forbidden' as const] } : x)) };
    expect(withRules(served, null)).toBe(served);
  });
});
