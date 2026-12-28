// A refactor proposal for fixture mode (docs/contract.md, "The town after a pull request"): the admin panel and the
// daily report leave their estates for a new estate `superadmin` behind a wall with one gate and one entrance. The
// fixture plays the server: the town after the PR is laid out by the same pipeline, the existing estates pinned
// where they stand, the new one on the first free spot near the estate the admin panel leaves.
import type { Boundary, Change, Context, PlanChanges, PlanDependency, Turn, World } from '../types';
import { buildFixtureWorld, idOf, type FixtureOptions, type FixtureRefactor } from './fixtureWorld';
import { moveCheck } from '../logic/move';
import { inRing, ringDist } from '../logic/coast';
import { contextOrder } from '../logic/boundary';
import { netPath } from './fixturePlan';

export const REFACTOR_PR = 'pr-superadmin';
export const NEW_AREA = 'a-c-api-api-app-superadmin';

const ADMIN = 'api/app/core/admin.py', ADMIN_TO = 'api/app/superadmin/admin.py';
const DAILY = 'api/app/orders/reports/daily.py', DAILY_TO = 'api/app/superadmin/reports.py';
const FACADE = 'api/app/superadmin/__init__.py';

export const SUPERADMIN: FixtureRefactor = {
  rename: { [ADMIN]: ADMIN_TO, [DAILY]: DAILY_TO },
  add: [{ cityId: 'c-api', file: { path: FACADE, kind: 'controller', nloc: 40, functions: 2, maxCc: 2, churn: 0 } }],
  dropImports: [['orders/reports/exports.py', 'orders/reports/daily.py']],
  addImports: [['superadmin/__init__.py', 'superadmin/admin.py'], ['superadmin/__init__.py', 'superadmin/reports.py'],
    ['app/main.py', 'superadmin/__init__.py'], ['orders/reports/exports.py', 'superadmin/__init__.py']],
};

/** The town after the refactor: every estate of `before` pinned at its corner, the new estate at a free spot. */
export function refactorWorld(before: World, moves: FixtureOptions['moves'] = {}): World {
  const pins: Record<string, { x: number; z: number }> = {};
  for (const a of before.areas) if (!a.parentId) pins[a.id] = { x: a.rect.x, z: a.rect.z };
  const x0 = before.terrain.river?.points[0]?.[0] ?? 0;
  const opts: FixtureOptions = { moves, pins, riverX0: x0, refactor: SUPERADMIN };
  // first pass: where the layout would put it (and how far the river's meander shifts its start); then the first spot
  // the move rules allow, around the estate it comes from
  const draft = buildFixtureWorld(opts);
  opts.riverX0 = x0 - ((draft.terrain.river?.points[0]?.[0] ?? x0) - x0);
  const na = draft.areas.find((a) => a.id === NEW_AREA);
  const from = before.areas.find((a) => a.path === 'api/app/core');
  if (!na || !from) return { ...draft, project: { ...draft.project, hypothetical: true } };
  const R = from.rect, w = na.rect.w, d = na.rect.d;
  // the spot stands on today's land (geography is stable: in "Przed" its ghosts must not float on the sea), nearest
  // the estate the admin panel leaves first
  const coast = before.terrain.islands.find((i) => i.cityId === from.cityId)?.outline ?? [];
  const xs = coast.map((q) => q[0]), zs = coast.map((q) => q[1]);
  const onLand = (x: number, z: number) => [[x, z], [x + w, z], [x, z + d], [x + w, z + d]].every((q) => inRing(q as [number, number], coast) && ringDist(q as [number, number], coast) >= 4);
  const spots: { x: number; z: number }[] = [];
  for (let x = Math.min(...xs); x <= Math.max(...xs) - w; x += 2) for (let z = Math.min(...zs); z <= Math.max(...zs) - d; z += 2) if (onLand(x, z)) spots.push({ x, z });
  const cx = R.x + R.w / 2, cz = R.z + R.d / 2;
  spots.sort((a, b) => Math.hypot(a.x + w / 2 - cx, a.z + d / 2 - cz) - Math.hypot(b.x + w / 2 - cx, b.z + d / 2 - cz));
  for (const s of spots) {
    const p = { x: Math.round(s.x * 2) / 2, z: Math.round(s.z * 2) / 2 };
    if (!moveCheck(draft, NEW_AREA, p.x, p.z).ok) continue;
    try {
      const w2 = buildFixtureWorld({ ...opts, pins: { ...pins, [NEW_AREA]: p } });
      return { ...w2, project: { ...w2.project, hypothetical: true } };
    } catch { /* no roads around this spot: the next one */ }
  }
  return { ...draft, project: { ...draft.project, hypothetical: true } };
}

const ch = (path: string, status: Change['status'], additions: number, deletions: number, extra: Partial<Change> = {}): Change =>
  ({ path, buildingId: idOf(path), status, additions, deletions, shapeIds: [], from: null, site: null, annex: null, ...extra });

/** The proposal's steps; the ends of the moves and the new file stand on their lots in the town after the PR. */
export function refactorSteps(after: World | null): Turn['steps'] {
  const site = (path: string) => {
    const b = after?.buildings.find((x) => x.path === path);
    return b ? { x: b.x, z: b.z, w: b.w, d: b.d, areaId: b.areaId, cityId: b.cityId, kind: b.kind, size: b.size } : null;
  };
  const move = (from: string, to: string) => ch(to, 'renamed', 4, 4, { buildingId: idOf(from), from, site: site(to) });
  return [
    { index: 0, title: 'Nowe osiedle: superadmin za murem', layer: 'logic', changes: [
      ch(FACADE, 'added', 40, 0, { buildingId: null, site: site(FACADE) }), move(ADMIN, ADMIN_TO), move(DAILY, DAILY_TO)] },
    { index: 1, title: 'Wejście tylko przez fasadę', layer: 'logic', changes: [
      ch('api/app/main.py', 'modified', 3, 2), ch('api/app/orders/reports/exports.py', 'modified', 2, 2)] },
  ];
}

const same = (a: Boundary | null, b: Boundary | null) => !!a && !!b && a.buildings === b.buildings && a.gates === b.gates && a.sealed === b.sealed
  && a.entrances.length === b.entrances.length && a.outbound.areas === b.outbound.areas;

/** How the estates' boundaries change (the server's `Turn.contexts`): new estates, removed ones, changed ones. */
export function refactorContexts(before: World, after: World): Context[] {
  const out: Context[] = [];
  const byPath = new Map(before.areas.map((a) => [a.path, a]));
  const afterPaths = new Set(after.areas.map((a) => a.path));
  for (const a of after.areas) {
    const b = byPath.get(a.path);
    if (!b) { out.push({ path: a.path, name: a.name, status: 'added', areaIdBefore: null, areaIdAfter: a.id, before: null, after: a.boundary ?? null }); continue; }
    if (!same(b.boundary ?? null, a.boundary ?? null) && (b.depth <= 2)) out.push({ path: a.path, name: a.name, status: 'changed', areaIdBefore: b.id, areaIdAfter: a.id, before: b.boundary ?? null, after: a.boundary ?? null });
  }
  for (const b of before.areas) if (!afterPaths.has(b.path)) out.push({ path: b.path, name: b.name, status: 'removed', areaIdBefore: b.id, areaIdAfter: null, before: b.boundary ?? null, after: null });
  return contextOrder(out);
}

export const REFACTOR_NOTE = 'Propozycja przebudowy: panel administracyjny i raport dzienny w jednym osiedlu, z wejściem tylko przez fasadę superadmin/__init__.py.';

/** The refactor's `Turn.plan`: the difference between the two worlds' dependencies, told in terms of the town after
 * (its area ids, flow ids, flags, points and segments; an end that exists only before is its nearest ancestor there). */
export function refactorPlan(before: World, after: World): PlanChanges {
  const afterByPath = new Map(after.areas.map((a) => [a.path, a]));
  const beforeById = new Map(before.areas.map((a) => [a.id, a]));
  const lift = (areaId: string | null) => {
    let a = areaId ? beforeById.get(areaId) : undefined;
    while (a && !afterByPath.has(a.path)) a = a.parentId ? beforeById.get(a.parentId) : undefined;
    return a ? afterByPath.get(a.path)! : null;
  };
  const was = new Map<string, number>();
  for (const f of before.flows) {
    const a = lift(f.fromAreaId), b = lift(f.toAreaId);
    if (a && b && a.id !== b.id) was.set(a.id + '>' + b.id, (was.get(a.id + '>' + b.id) ?? 0) + f.imports);
  }
  const entrance = (id: string) => after.network.nodes.find((n) => n.kind === 'entrance' && n.refId === id)?.id ?? null;
  const city = (id: string) => after.areas.find((a) => a.id === id)?.cityId ?? '';
  const deps: PlanDependency[] = [];
  const seen = new Set<string>();
  for (const f of after.flows) {
    if (!f.fromAreaId || !f.toAreaId) continue;
    const k = f.fromAreaId + '>' + f.toAreaId, n0 = was.get(k) ?? 0;
    seen.add(k);
    if (n0 === f.imports) continue;
    deps.push({ status: n0 ? 'modified' : 'added', fromAreaId: f.fromAreaId, toAreaId: f.toAreaId, fromCityId: f.fromCityId, toCityId: f.toCityId,
      importsBefore: n0, importsAfter: f.imports, flowId: f.id, flags: f.imports > n0 ? [...f.flags] : [], examples: [],
      points: f.points, segments: f.segments });
  }
  for (const [k, n0] of was) {
    if (seen.has(k)) continue;
    const [from, to] = k.split('>');
    const a = entrance(from), b = entrance(to);
    const path = a && b ? netPath(after.network, a, b) : null;
    deps.push({ status: 'removed', fromAreaId: from, toAreaId: to, fromCityId: city(from), toCityId: city(to), importsBefore: n0, importsAfter: 0,
      flowId: null, flags: [], examples: [], points: path?.points ?? [], segments: path?.segments ?? [] });
  }
  return { basis: 'refactor', note: REFACTOR_NOTE, dependencies: deps, endpoints: [], resources: [] };
}
