// Builds a contract-conforming World for the invented shop. Positions are computed here because in fixture mode we
// play the server's role; in real mode the server does this.
import type { Area, Building, BuildingKind, City, Gate, Rect, Road, Route, Shape, ShapeField, Smell, World } from '../types';
import { rng, hashStr } from '../logic/rng';
import { CITIES, ENTITIES, GATES, IMPORTS, SCHEMAS, TYPES, type FileSpec, type GateSpec } from './fixtureCatalog';
import { LOT, areasFromPaths, layoutCity, type Container } from './fixtureLayout';
import { Graph, joinPaths, planNetwork, type Exit } from './fixtureNetwork';
import { buildFlows, tangleSmells } from './fixtureFlows';

/** File role by path, roughly like the server's heuristics (explicit kinds in the catalogue win). */
export function kindOf(path: string, role: string): BuildingKind {
  const name = path.split('/').pop()!;
  if (role === 'infra') return /\.py$/.test(name) ? 'other' : 'infra';
  if (/router\.py$/.test(name)) return 'controller';
  if (/repository\.py$/.test(name)) return 'repository';
  if (/service\.py$/.test(name)) return 'service';
  if (/^main\./.test(name)) return 'entry';
  if (role === 'frontend') {
    if (/Page\.tsx$/.test(name)) return 'page';
    if (path.includes('/layouts/') || /^App\./.test(name)) return 'layout';
    if (/^use[A-Z]/.test(name)) return 'hook';
    if (/Store\.ts$/.test(name)) return 'store';
    if (/Api\.ts$/.test(name)) return 'client';
    if (/\.tsx$/.test(name)) return 'component';
    return 'util';
  }
  if (path.includes('/core/')) return 'util';
  return 'service';
}

/** Footprint edge by size class, as the server lays lots out (2.5, 3.5, 4.5, 5.5). */
export function sizeClassOf(nloc: number): 1 | 2 | 3 | 4 {
  return nloc < 80 ? 1 : nloc < 200 ? 2 : nloc < 400 ? 3 : 4;
}

export const idOf = (path: string) => 'b-' + path.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();

/** "name:type[?][:pk|:fk=table.column]" */
export function parseField(spec: string): ShapeField {
  const [name, rawType = '', flag = ''] = spec.split(':');
  const optional = rawType.endsWith('?');
  return { name, type: optional ? rawType.slice(0, -1) : rawType, optional, pk: flag === 'pk', fk: flag.startsWith('fk=') ? flag.slice(3) : null };
}

export function buildFixtureWorld(): World {
  const cities: City[] = [];
  const areas: Area[] = [];
  const buildings: Building[] = [];
  const drafts = CITIES.map((spec) => {
    const files = spec.files.map((f): FileSpec => (typeof f === 'string' ? { path: f } : f));
    return { spec, files, ...areasFromPaths(spec.id, spec.root, files.map((f) => f.path)) };
  });
  // buildings without positions first: usedBy and the central quarter do not depend on geography
  for (const { spec, files, areaOf } of drafts) {
    for (const fs of files) {
      const r = rng(hashStr(fs.path));
      const nloc = fs.nloc ?? Math.round(30 + r() * 390);
      const size = sizeClassOf(nloc);
      buildings.push({
        id: idOf(fs.path), cityId: spec.id, areaId: areaOf.get(fs.path)!, path: fs.path, name: fs.path.split('/').pop()!,
        kind: fs.kind ?? kindOf(fs.path, spec.role), size, x: 0, z: 0, w: size + 1.5, d: size + 1.5,
        nloc, functions: fs.functions ?? Math.max(1, Math.round(nloc / (18 + r() * 14))), maxCc: fs.maxCc ?? Math.round(1 + r() * 8),
        churn: fs.churn ?? Math.round(r() * r() * 12), hasTests: spec.role === 'infra' ? null : r() > 0.4, flags: [], shared: false, usedBy: [],
      });
    }
  }
  const byPath = (suffix: string) => buildings.find((b) => b.path === suffix || b.path.endsWith('/' + suffix));
  const roads: Road[] = IMPORTS.map(([a, b], i) => {
    const from = byPath(a)!, to = byPath(b)!;
    const scope = from.cityId !== to.cityId ? 'cross-city' as const : from.areaId !== to.areaId ? 'city' as const : 'area' as const;
    return { id: 'i-' + i, from: from.id, to: to.id, scope, cargo: [] };
  });
  const byId = new Map(buildings.map((b) => [b.id, b]));
  for (const r of roads) {
    const from = byId.get(r.from)!, to = byId.get(r.to)!;
    if (from.areaId !== to.areaId && !to.usedBy.includes(from.areaId)) to.usedBy.push(from.areaId);
  }
  for (const b of buildings) b.shared = b.usedBy.length >= 2;
  // central quarter: top-level areas whose buildings are mostly shared
  for (const d of drafts) {
    const parentOf = new Map(d.areas.map((a) => [a.id, a.parentId]));
    const topOf = (id: string): string => { let x = id; while (parentOf.get(x)) x = parentOf.get(x)!; return x; };
    for (const top of d.areas.filter((a) => a.parentId === null)) {
      const mine = buildings.filter((b) => b.cityId === d.spec.id && topOf(b.areaId) === top.id);
      if (mine.length >= 4 && mine.filter((b) => b.shared).length / mine.length >= 0.5) {
        for (const a of d.areas) if (topOf(a.id) === top.id) a.central = true;
      }
    }
  }
  // geography: the backend first, the frontend east of it across the highway corridor, operations below the backend;
  // the walls carrying gates and exits face the corridor
  const containers = new Map<string, Container[]>();
  let corridorX = 0;
  for (const d of drafts) {
    const api = cities.find((c) => c.id === 'c-api')?.rect;
    const origin: [number, number] = !api ? [0, 0] : d.spec.id === 'c-web' ? [api.x + api.w + CORRIDOR * 2, 4] : [api.x + 12, api.z + api.d + 26];
    if (api && d.spec.id === 'c-web') corridorX = api.x + api.w + CORRIDOR;
    const out = layoutCity({ areas: d.areas }, origin);
    containers.set(d.spec.id, out.containers);
    for (const b of buildings.filter((x) => x.cityId === d.spec.id)) {
      const lot = out.lots.get(b.path)!;
      b.x = lot.x + (LOT - b.w) / 2;
      b.z = lot.z + (LOT - b.d) / 2;
    }
    for (const a of d.areas) {
      const { files: _files, ...rest } = a;
      void _files;
      const sub = new Set<string>([a.id]);
      let grew = true;
      while (grew) { grew = false; for (const x of d.areas) if (x.parentId && sub.has(x.parentId) && !sub.has(x.id)) { sub.add(x.id); grew = true; } }
      areas.push({ ...rest, rect: out.rects.get(a.id)!, buildings: buildings.filter((b) => sub.has(b.areaId)).length });
    }
    const mine = buildings.filter((b) => b.cityId === d.spec.id);
    cities.push({ id: d.spec.id, name: d.spec.name, role: d.spec.role, stack: d.spec.stack, rect: out.city,
      stats: { buildings: mine.length, nloc: mine.reduce((s, b) => s + b.nloc, 0) } });
  }
  for (const b of buildings) {
    if (b.maxCc > 10) b.flags.push('overCc');
    if (b.nloc > 400) b.flags.push('big');
  }
  const [api, web, ops] = ['c-api', 'c-web', 'c-ops'].map((id) => cities.find((c) => c.id === id)!);
  // gates in the backend's east wall, ordered like their handlers behind it; one exit per city on its corridor wall
  const handlerZ = (gs: GateSpec) => { const h = byPath(gs.handler)!; return h.z + h.d / 2; };
  const zs0 = placeAlong(api.rect, [...GATES.map((g) => ({ id: g.id, z: handlerZ(g) })), { id: 'exit', z: api.rect.z + api.rect.d }]);
  const gates = buildGates(api, byPath, (id) => zs0.get(id)!);
  const exits: Exit[] = [
    { cityId: api.id, side: 'E', x: api.rect.x + api.rect.w, z: zs0.get('exit')! },
    { cityId: web.id, side: 'W', x: web.rect.x, z: web.rect.z + web.rect.d * 0.45 },
    { cityId: ops.id, side: 'E', x: ops.rect.x + ops.rect.w, z: ops.rect.z + ops.rect.d / 2 },
  ];
  const network = planNetwork({ cities, containers, buildings, gates, exits, corridorX });
  const graph = new Graph(network);
  const segById = new Map(network.segments.map((x) => [x.id, x]));
  const routes = buildRoutes(gates, graph, api.id, byPath);
  for (const r of routes) for (const id of r.segments) segById.get(id)!.routes++;
  const shapes = buildShapes(gates, byPath);
  // road cargo: shapes referenced by both ends
  const usersOf = new Map<string, Set<string>>();
  for (const s of shapes) for (const u of s.users) usersOf.set(u, (usersOf.get(u) ?? new Set()).add(s.id));
  for (const r of roads) r.cargo = [...(usersOf.get(r.from) ?? [])].filter((s) => usersOf.get(r.to)?.has(s));
  for (const r of roads) for (const id of importPath(graph, r)?.segs ?? []) segById.get(id)!.imports++;
  const flows = buildFlows({ areas, buildings, roads, routes, graph, byId });
  const smells = [...buildSmells(byPath), ...tangleSmells(flows, areas)];
  for (const s of smells) for (const id of s.buildingIds) {
    const b = byId.get(id)!;
    if (s.kind === 'cycle' && !b.flags.includes('cycle')) b.flags.push('cycle');
    if (s.kind === 'layer' && !b.flags.includes('layer')) b.flags.push('layer');
  }
  const xs = [...cities.flatMap((c) => [c.rect.x, c.rect.x + c.rect.w]), corridorX];
  const zs = cities.flatMap((c) => [c.rect.z, c.rect.z + c.rect.d]);
  return {
    project: { key: 'kramik', name: 'Kramik (sklep demo)', ref: 'main', sha: 'f1x7ur3a0c0de', scannedAt: '2026-12-20T10:00:00Z' },
    bounds: { minX: Math.min(...xs) - 20, minZ: Math.min(...zs) - 20, maxX: Math.max(...xs) + 20, maxZ: Math.max(...zs) + 20 },
    cities, areas, buildings, gates, shapes, roads, routes, smells, network, flows,
    stats: { files: buildings.length, nloc: buildings.reduce((s, b) => s + b.nloc, 0),
      functions: buildings.reduce((s, b) => s + b.functions, 0), endpoints: gates.reduce((s, g) => s + g.endpoints.length, 0),
      shapes: shapes.length, entities: shapes.filter((s) => s.kind === 'entity').length, routes: routes.length,
      overCc: buildings.filter((b) => b.maxCc > 10).length },
  };
}

/** Half the width of the free strip between the backend and the frontend; the highway trunk runs in its middle. */
const CORRIDOR = 22;

/** Positions along a wall (z) for openings wanted at `z`, in order, at least `spacing` apart and clear of the corners. */
export function placeAlong(r: Rect, wants: { id: string; z: number }[], spacing = 11, margin = 10): Map<string, number> {
  const list = [...wants].sort((a, b) => a.z - b.z);
  const lo = r.z + margin, hi = r.z + r.d - margin;
  const z = list.map((w) => Math.min(hi, Math.max(lo, w.z)));
  for (let i = 1; i < z.length; i++) z[i] = Math.max(z[i], z[i - 1] + spacing);
  for (let i = z.length - 1; i >= 0; i--) z[i] = Math.min(z[i], i === z.length - 1 ? hi : z[i + 1] - spacing);
  return new Map(list.map((w, i) => [w.id, Math.round(z[i] * 100) / 100]));
}

/** The path of an import: door to door, never through a gate (imports leave a city through its exit). */
export function importPath(graph: Graph, r: Pick<Road, 'from' | 'to'>) {
  const a = graph.find('door', r.from), b = graph.find('door', r.to);
  return a && b ? graph.path(a, b, { through: (n) => n.kind !== 'gate' }) : null;
}

type ByPath = (p: string) => Building | undefined;

function buildGates(api: City, byPath: ByPath, zOf: (id: string) => number): Gate[] {
  const r = api.rect;
  return GATES.map((gs) => ({
    id: gs.id, cityId: api.id, name: gs.name, side: gs.side, x: r.x + r.w, z: zOf(gs.id), width: 7, buildingId: byPath(gs.handler)!.id,
    endpoints: gs.endpoints.map((e, i) => ({
      id: `${gs.id}-e${i}`, method: e.method, path: e.path, function: e.fn, line: 24 + i * 19,
      request: e.req ? 's-' + e.req : null, response: e.res ? 's-' + e.res : null, callers: e.callers.map((c) => byPath(c)!.id),
    })),
  }));
}

/** Calls ride the network: caller's door, out through its city's exit, along the highway, in through the gate, to the handler's door. */
function buildRoutes(gates: Gate[], graph: Graph, apiId: string, byPath: ByPath): Route[] {
  const routes: Route[] = [];
  GATES.forEach((gs, gi) => {
    const gate = gates[gi];
    const to = byPath(gs.handler)!;
    const gn = graph.find('gate', gate.id)!, hn = graph.find('door', to.id)!;
    const inside = graph.path(gn, hn, { seg: (x) => x.cityId === apiId })!;
    gs.endpoints.forEach((es, ei) => es.callers.forEach((c, ci) => {
      const from = byPath(c)!;
      const out = graph.path(graph.find('door', from.id)!, gn, { seg: (x) => x.cityId !== apiId, through: (n) => n.kind !== 'gate' })!;
      const p = joinPaths(out, inside);
      routes.push({ id: `r-${gate.id}-${ei}-${ci}`, fromBuildingId: from.id, gateId: gate.id, endpointId: gate.endpoints[ei].id,
        toBuildingId: to.id, points: p.points, segments: p.segs, cargo: { request: gate.endpoints[ei].request, response: gate.endpoints[ei].response } });
    }));
  });
  return routes;
}

function buildShapes(gates: Gate[], byPath: ByPath): Shape[] {
  const ids = (paths: string[]) => paths.map((p) => byPath(p)?.id).filter((x): x is string => !!x);
  const entities: Shape[] = ENTITIES.map((e, i) => {
    const writers = ids(e.writers), readers = ids(e.readers);
    return { id: 'e-' + e.name, name: e.name, kind: 'entity', file: 'api/app/' + e.file, line: 8 + i * 14, fields: e.fields.map(parseField),
      writers, readers, users: [...new Set([...writers, ...readers])] };
  });
  const schemas: Shape[] = Object.entries(SCHEMAS).map(([name, s], i) => {
    const sid = 's-' + name;
    const handlers = gates.filter((g) => g.endpoints.some((e) => e.request === sid || e.response === sid)).map((g) => g.buildingId);
    const dir = s.file.split('/')[0];
    const extra = s.file.endsWith('schemas.py') ? ids([`${dir}/service.py`]) : ids([s.file]);
    return { id: sid, name, kind: 'schema', file: 'api/app/' + s.file, line: 5 + i * 7, fields: s.fields.map(parseField),
      writers: [], readers: [], users: [...new Set([...handlers, ...extra])] };
  });
  const types: Shape[] = TYPES.map((t, i) => ({ id: 't-' + t.name, name: t.name, kind: 'type', file: 'web/src/' + t.file, line: 3 + i * 9,
    fields: t.fields.map(parseField), writers: [], readers: [], users: ids(t.users) }));
  return [...entities, ...schemas, ...types];
}

function buildSmells(byPath: ByPath): Smell[] {
  const one = (id: string, kind: Smell['kind'], severity: Smell['severity'], file: string, title: string, detail: string,
    line: number | null, fn: string | null, value: number | null, limit: number | null, also: string[] = []): Smell => ({
    id, kind, severity, title, detail, buildingIds: [byPath(file)!.id, ...also.map((p) => byPath(p)!.id)], areaIds: [],
    file: byPath(file)!.path, line, function: fn, value, limit,
  });
  return [
    one('sm-1', 'complexity', 'bad', 'orders/service.py', 'create_order: złożoność 17', 'Funkcja ma 17 ścieżek (limit 10).', 112, 'create_order', 17, 10),
    one('sm-2', 'size', 'warn', 'catalog/search/query.py', 'Plik ma 520 linii', 'Plik przekracza 400 linii.', null, null, 520, 400),
    one('sm-3', 'cycle', 'bad', 'cart/service.py', 'Cykl importów koszyk ↔ zamówienia', 'cart/service.py i orders/service.py importują się nawzajem.', 3, null, null, null, ['orders/service.py']),
    one('sm-4', 'layer', 'warn', 'orders/router.py', 'Komora celna pisze encję Order', 'Router zapisuje Order bezpośrednio, z pominięciem serwisu.', 77, 'cancel_order', null, null),
    one('sm-5', 'coupling', 'warn', 'scripts/seed.py', 'Import między miastami', 'ops/scripts/seed.py importuje api/app/core/db.py.', 2, null, null, null),
    one('sm-6', 'complexity', 'warn', 'checkout/CheckoutPage.tsx', 'CheckoutPage: złożoność 12', 'Komponent ma 12 ścieżek (limit 10).', 40, 'CheckoutPage', 12, 10),
    one('sm-7', 'complexity', 'warn', 'cart/discounts.py', 'apply_discount: złożoność 14', 'Funkcja ma 14 ścieżek (limit 10).', 31, 'apply_discount', 14, 10),
  ];
}
