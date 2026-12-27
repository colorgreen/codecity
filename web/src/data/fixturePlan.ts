// What the sample pull requests change in the plan of the town (`Turn.plan`), resolved and routed on the sample
// network the way the server resolves a scenario's plan inputs: new and removed imports between estates, contracts
// added or changed at the gates, and a new use of a resource.
import type { Network, PlanChanges, PlanDependency, PlanResource, World } from '../types';
import type { XZ } from '../logic/polyline';

/** Shortest path on the road network between two nodes, as points and segment ids (null when not connected). */
export function netPath(net: Network, from: string, to: string): { points: XZ[]; segments: string[] } | null {
  const adj = new Map<string, { to: string; seg: number; len: number }[]>();
  net.segments.forEach((s, i) => {
    if (s.level === 'drive') return;
    let len = 0;
    for (let k = 1; k < s.points.length; k++) len += Math.hypot(s.points[k][0] - s.points[k - 1][0], s.points[k][1] - s.points[k - 1][1]);
    for (const [a, b] of [[s.a, s.b], [s.b, s.a]]) { if (!adj.has(a)) adj.set(a, []); adj.get(a)!.push({ to: b, seg: i, len }); }
  });
  const dist = new Map<string, number>([[from, 0]]), prev = new Map<string, { node: string; seg: number }>();
  const open = new Set([from]);
  while (open.size) {
    let u = '', best = Infinity;
    for (const n of open) { const d = dist.get(n)!; if (d < best) { best = d; u = n; } }
    open.delete(u);
    if (u === to) break;
    for (const e of adj.get(u) ?? []) {
      const d = best + e.len;
      if (d < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, d); prev.set(e.to, { node: u, seg: e.seg }); open.add(e.to); }
    }
  }
  if (!dist.has(to)) return null;
  const segs: { seg: number; from: string }[] = [];
  for (let n = to; n !== from;) { const p = prev.get(n)!; segs.unshift({ seg: p.seg, from: p.node }); n = p.node; }
  const points: XZ[] = [];
  for (const { seg, from: a } of segs) {
    const s = net.segments[seg];
    const pts = s.a === a ? s.points : [...s.points].reverse();
    for (const p of pts) { const l = points[points.length - 1]; if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-6) points.push([p[0], p[1]]); }
  }
  return { points, segments: segs.map((s) => net.segments[s.seg].id) };
}

type W = Pick<World, 'areas' | 'buildings' | 'flows' | 'network' | 'gates' | 'resources'>;

const entrance = (w: W, areaId: string) => w.network.nodes.find((n) => n.kind === 'entrance' && n.refId === areaId)?.id ?? null;
const A = (s: string) => 'a-c-api-api-app-' + s;

/** The plan changes of the colours sample (#44): two new dependencies (one flagged), one removed, one more import on an existing one, a new and a changed contract, and a new use of the export files straight from a controller. */
export function coloursPlan(w: W | null): PlanChanges {
  if (!w?.network?.nodes?.length) return { basis: 'scenario', note: null, dependencies: [], endpoints: [], resources: [] };
  const dep = (status: PlanDependency['status'], from: string, to: string, before: number, after: number, flags: PlanDependency['flags'], examples: PlanDependency['examples']): PlanDependency | null => {
    const flow = w.flows.find((f) => f.fromAreaId === A(from) && f.toAreaId === A(to)) ?? null;
    const a = entrance(w, A(from)), b = entrance(w, A(to));
    const path = flow ? { points: flow.points, segments: flow.segments } : a && b ? netPath(w.network, a, b) : null;
    if (!path) return null;
    return { status, fromAreaId: A(from), toAreaId: A(to), fromCityId: 'c-api', toCityId: 'c-api', importsBefore: before, importsAfter: after,
      flowId: flow?.id ?? null, flags, examples, points: path.points, segments: path.segments };
  };
  const dependencies = [
    dep('added', 'core', 'payments', 0, 1, ['mutual', 'cycle', 'upward'], [{ from: 'api/app/core/db.py', to: 'api/app/payments/gateway.py' }]),
    dep('added', 'orders', 'users', 0, 1, [], [{ from: 'api/app/orders/coupons.py', to: 'api/app/users/service.py' }]),
    dep('removed', 'payments', 'orders', 1, 0, [], [{ from: 'api/app/payments/ledger.py', to: 'api/app/orders/service.py' }]),
    dep('modified', 'orders', 'core', 4, 5, [], [{ from: 'api/app/orders/coupons.py', to: 'api/app/core/db.py' }]),
  ].filter((d): d is PlanDependency => !!d);
  const gate = (id: string) => w.gates.find((g) => g.id === id);
  const routerOf = (area: string) => (w.buildings.find((b) => b.areaId === A(area) && b.kind === 'controller')
    ?? w.buildings.find((b) => b.areaId === A(area) && /router|webhooks/.test(b.path)))?.id ?? null;
  const endpoints: PlanChanges['endpoints'] = [
    { status: 'added', method: 'POST', path: '/api/orders/{id}/coupon', gateId: gate('g-orders')?.id ?? null, bridgeId: gate('g-orders')?.bridgeId ?? null,
      buildingId: routerOf('orders'), request: true, response: true },
    { status: 'modified', method: 'GET', path: '/api/cart', gateId: gate('g-cart')?.id ?? null, bridgeId: gate('g-cart')?.bridgeId ?? null,
      buildingId: routerOf('cart'), request: false, response: true },
  ];
  const resources: PlanResource[] = [];
  const files = w.resources.find((r) => r.id === 'r-files');
  const rn = files ? w.network.nodes.find((n) => n.kind === 'resource' && n.refId === files.id)?.id : undefined;
  const pe = entrance(w, A('payments'));
  const rp = rn && pe ? netPath(w.network, pe, rn) : null;
  if (files && rp) resources.push({ status: 'added', resourceId: files.id, kind: files.kind, name: files.name, areaId: A('payments'), buildingId: routerOf('payments'),
    flags: ['bypass'], points: rp.points, segments: rp.segments });
  return { basis: 'scenario', note: null, dependencies, endpoints, resources };
}

/** A PR whose commits are not in the clone: the plan cannot be compared. */
export const UNAVAILABLE_PLAN: PlanChanges = {
  basis: 'unavailable', note: 'Nie da się porównać planu: commitów tego PR nie ma w lokalnym klonie, więc importy przed i po są nieznane.',
  dependencies: [], endpoints: [], resources: [],
};

/** A PR that changes no dependency, contract or resource. */
export const EMPTY_PLAN: PlanChanges = { basis: 'diff', note: null, dependencies: [], endpoints: [], resources: [] };
