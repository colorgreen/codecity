// Builds a contract-conforming World for the invented shop. Positions are computed here because in fixture mode we
// play the server's role; in real mode the server does this.
import type { Area, Building, BuildingKind, City, Gate, Road, Route, Shape, ShapeField, Smell, World } from '../types';
import { rng, hashStr } from '../logic/rng';
import { CITIES, ENTITIES, GATES, IMPORTS, SCHEMAS, TYPES, type FileSpec } from './fixtureCatalog';
import { LOT, areasFromPaths, layoutCity } from './fixtureLayout';
import { outward } from '../logic/walls';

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
  // geography: the backend first, the frontend east of it (roads need about 40 m), operations below
  for (const d of drafts) {
    const api = cities.find((c) => c.id === 'c-api')?.rect;
    const origin: [number, number] = !api ? [0, 0] : d.spec.id === 'c-web' ? [api.x + api.w + 40, 4] : [30, api.z + api.d + 24];
    const out = layoutCity({ areas: d.areas }, origin);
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
  const gates = buildGates(cities[0], byPath);
  const routes = buildRoutes(gates, cities[1].rect, byPath);
  const shapes = buildShapes(gates, byPath);
  // road cargo: shapes referenced by both ends
  const usersOf = new Map<string, Set<string>>();
  for (const s of shapes) for (const u of s.users) usersOf.set(u, (usersOf.get(u) ?? new Set()).add(s.id));
  for (const r of roads) r.cargo = [...(usersOf.get(r.from) ?? [])].filter((s) => usersOf.get(r.to)?.has(s));
  const smells = buildSmells(byPath);
  for (const s of smells) for (const id of s.buildingIds) {
    const b = byId.get(id)!;
    if (s.kind === 'cycle' && !b.flags.includes('cycle')) b.flags.push('cycle');
    if (s.kind === 'layer' && !b.flags.includes('layer')) b.flags.push('layer');
  }
  const xs = cities.flatMap((c) => [c.rect.x, c.rect.x + c.rect.w]);
  const zs = cities.flatMap((c) => [c.rect.z, c.rect.z + c.rect.d]);
  return {
    project: { key: 'kramik', name: 'Kramik (sklep demo)', ref: 'main', sha: 'f1x7ur3a0c0de', scannedAt: '2026-12-20T10:00:00Z' },
    bounds: { minX: Math.min(...xs) - 20, minZ: Math.min(...zs) - 20, maxX: Math.max(...xs) + 20, maxZ: Math.max(...zs) + 20 },
    cities, areas, buildings, gates, shapes, roads, routes, smells,
    stats: { files: buildings.length, nloc: buildings.reduce((s, b) => s + b.nloc, 0),
      functions: buildings.reduce((s, b) => s + b.functions, 0), endpoints: gates.reduce((s, g) => s + g.endpoints.length, 0),
      shapes: shapes.length, entities: shapes.filter((s) => s.kind === 'entity').length, routes: routes.length,
      overCc: buildings.filter((b) => b.maxCc > 10).length },
  };
}

type ByPath = (p: string) => Building | undefined;

function buildGates(api: City, byPath: ByPath): Gate[] {
  const bySide: Record<string, number> = {};
  return GATES.map((gs) => {
    const count = GATES.filter((g) => g.side === gs.side).length;
    const k = (bySide[gs.side] = (bySide[gs.side] ?? 0) + 1);
    const r = api.rect;
    const along = (len: number) => (len * k) / (count + 1);
    const pos = gs.side === 'E' ? { x: r.x + r.w, z: r.z + along(r.d) } : gs.side === 'W' ? { x: r.x, z: r.z + along(r.d) }
      : gs.side === 'N' ? { x: r.x + along(r.w), z: r.z } : { x: r.x + along(r.w), z: r.z + r.d };
    return {
      id: gs.id, cityId: api.id, name: gs.name, side: gs.side, ...pos, width: 7, buildingId: byPath(gs.handler)!.id,
      endpoints: gs.endpoints.map((e, i) => ({
        id: `${gs.id}-e${i}`, method: e.method, path: e.path, function: e.fn, line: 24 + i * 19,
        request: e.req ? 's-' + e.req : null, response: e.res ? 's-' + e.res : null, callers: e.callers.map((c) => byPath(c)!.id),
      })),
    };
  });
}

function buildRoutes(gates: Gate[], web: City['rect'], byPath: ByPath): Route[] {
  const routes: Route[] = [];
  GATES.forEach((gs, gi) => {
    const gate = gates[gi];
    const [nx, nz] = outward(gate.side);
    const to = byPath(gs.handler)!;
    gs.endpoints.forEach((es, ei) => es.callers.forEach((c, ci) => {
      const from = byPath(c)!;
      const fx = from.x + from.w / 2, fz = from.z + from.d / 2;
      const ox = gate.x + nx * 9, oz = gate.z + nz * 9;
      const exitX = web.x - 5;
      // the point on the wall line lets the client cut a postern
      const pts: [number, number][] = [[fx, fz], [web.x + 3, fz], [web.x, fz], [exitX, fz]];
      if (gate.side === 'E') pts.push([ox + 12 + gi * 3, fz], [ox + 12 + gi * 3, oz], [ox, oz]);
      else pts.push([exitX, oz], [ox, oz]);
      pts.push([gate.x, gate.z], [gate.x - nx * 6, gate.z - nz * 6], [to.x + to.w / 2, to.z + to.d / 2]);
      routes.push({ id: `r-${gate.id}-${ei}-${ci}`, fromBuildingId: from.id, gateId: gate.id, endpointId: gate.endpoints[ei].id,
        toBuildingId: to.id, points: pts, cargo: { request: gate.endpoints[ei].request, response: gate.endpoints[ei].response } });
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
    id, kind, severity, title, detail, buildingIds: [byPath(file)!.id, ...also.map((p) => byPath(p)!.id)],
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
