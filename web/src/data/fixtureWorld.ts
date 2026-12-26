// Builds a contract-conforming World for the invented shop. Positions are computed here because
// in fixture mode we play the server's role; in real mode the server does this.
import type { Building, BuildingKind, City, District, Gate, Rect, Route, Smell, World } from '../types';
import { rng, hashStr } from '../logic/rng';
import { CITIES, ENTITIES, GATES, IMPORTS, SCHEMAS, type FileSpec } from './fixtureCatalog';
import { outward } from '../logic/walls';

const LOT = 8;
const MARGIN = 7;

/** File role by path, roughly like the server's heuristics (explicit kinds in the catalogue win). */
export function kindOf(path: string, role: string): BuildingKind {
  const name = path.split('/').pop()!;
  if (role === 'infra') return /\.py$/.test(name) ? 'other' : 'infra';
  if (/models\.py$/.test(name)) return 'model';
  if (/router\.py$/.test(name)) return 'controller';
  if (/schemas\.py$/.test(name)) return 'schema';
  if (/repository\.py$/.test(name)) return 'repository';
  if (/service\.py$/.test(name)) return 'service';
  if (/^main\./.test(name)) return 'entry';
  if (role === 'frontend') {
    if (path.includes('/pages/')) return 'page';
    if (path.includes('/components/')) return 'component';
    if (path.includes('/layouts/') || /^App\./.test(name)) return 'layout';
    if (path.includes('/hooks/') || /^use[A-Z]/.test(name)) return 'hook';
    if (path.includes('/store/')) return 'store';
    if (path.includes('/api/')) return 'client';
    if (/^types\./.test(name)) return 'types';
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

export function buildFixtureWorld(): World {
  const cities: City[] = [];
  const districts: District[] = [];
  const buildings: Building[] = [];
  // compact land: the shop's frontend east of the backend (roads need about 40 m between them), operations below
  const origin = (id: string): [number, number] => {
    const api = cities.find((c) => c.id === 'c-api')?.rect;
    if (!api || id === 'c-api') return [0, 0];
    return id === 'c-web' ? [api.x + api.w + 40, 4] : [30, api.z + api.d + 24];
  };
  for (const spec of CITIES) {
    const [ox, oz] = origin(spec.id);
    let cx = ox + MARGIN, cz = oz + MARGIN, rowDepth = 0, maxX = cx;
    spec.districts.forEach((ds, di) => {
      const n = ds.files.length;
      const cols = Math.ceil(Math.sqrt(n * 1.3));
      const rows = Math.ceil(n / cols);
      const rect: Rect = { x: cx, z: cz, w: cols * LOT + 2, d: rows * LOT + 2 };
      const did = `${spec.id}-d${di}`;
      districts.push({ id: did, cityId: spec.id, name: ds.name, rect });
      ds.files.forEach((f, i) => {
        const fs: FileSpec = typeof f === 'string' ? { path: f } : f;
        const r = rng(hashStr(fs.path));
        const nloc = fs.nloc ?? Math.round(30 + r() * 390);
        const functions = fs.functions ?? Math.max(1, Math.round(nloc / (18 + r() * 14)));
        const kind = fs.kind ?? kindOf(fs.path, spec.role);
        const size = sizeClassOf(nloc);
        const col = i % cols, row = Math.floor(i / cols);
        const w = size + 1.5, d = w;
        buildings.push({
          id: idOf(fs.path), cityId: spec.id, districtId: did, path: fs.path, name: fs.path.split('/').pop()!, kind, size,
          x: rect.x + 1 + col * LOT + (LOT - w) / 2, z: rect.z + 1 + row * LOT + (LOT - d) / 2, w, d,
          nloc, functions, maxCc: fs.maxCc ?? Math.round(1 + r() * 8), churn: fs.churn ?? Math.round(r() * r() * 12),
          hasTests: spec.role === 'infra' ? null : r() > 0.4, flags: [],
        });
      });
      cx += rect.w + 4;
      maxX = Math.max(maxX, cx);
      rowDepth = Math.max(rowDepth, rect.d);
      if ((di + 1) % 3 === 0 && di + 1 < spec.districts.length) { cx = ox + MARGIN; cz += rowDepth + 4; rowDepth = 0; }
    });
    const rect: Rect = { x: ox, z: oz, w: maxX - 4 - ox + MARGIN, d: cz + rowDepth - oz + MARGIN };
    const mine = buildings.filter((b) => b.cityId === spec.id);
    cities.push({ id: spec.id, name: spec.name, role: spec.role, stack: spec.stack, rect,
      stats: { buildings: mine.length, nloc: mine.reduce((s, b) => s + b.nloc, 0) } });
  }
  const byPath = (suffix: string) => buildings.find((b) => b.path === suffix || b.path.endsWith('/' + suffix));
  for (const b of buildings) {
    if (b.maxCc > 10) b.flags.push('overCc');
    if (b.nloc > 400) b.flags.push('big');
  }
  const api = cities[0];
  const bySide: Record<string, number> = {};
  const gates: Gate[] = GATES.map((gs) => {
    const count = GATES.filter((g) => g.side === gs.side).length;
    const k = (bySide[gs.side] = (bySide[gs.side] ?? 0) + 1);
    const r = api.rect;
    const along = (len: number) => (len * k) / (count + 1);
    const pos = gs.side === 'E' ? { x: r.x + r.w, z: r.z + along(r.d) } : gs.side === 'W' ? { x: r.x, z: r.z + along(r.d) }
      : gs.side === 'N' ? { x: r.x + along(r.w), z: r.z } : { x: r.x + along(r.w), z: r.z + r.d };
    const handler = byPath(gs.handler)!;
    return {
      id: gs.id, cityId: api.id, name: gs.name, side: gs.side, ...pos, width: 7, buildingId: handler.id,
      endpoints: gs.endpoints.map((e, i) => ({
        id: `${gs.id}-e${i}`, method: e.method, path: e.path, function: e.fn, line: 24 + i * 19,
        request: e.req ? 's-' + e.req : null, response: e.res ? 's-' + e.res : null, callers: e.callers.map((c) => byPath(c)!.id),
      })),
    };
  });
  const routes: Route[] = [];
  const web = cities[1].rect;
  GATES.forEach((gs, gi) => {
    const gate = gates[gi];
    const [nx, nz] = outward(gate.side);
    const to = byPath(gs.handler)!;
    gs.endpoints.forEach((es, ei) => es.callers.forEach((c, ci) => {
      const from = byPath(c)!;
      const fx = from.x + from.w / 2, fz = from.z + from.d / 2;
      const ox = gate.x + nx * 9, oz = gate.z + nz * 9;
      const exitX = web.x - 5;
      const pts: [number, number][] = [[fx, fz], [web.x + 3, fz], [exitX, fz]];
      if (gate.side === 'E') pts.push([ox + 12 + gi * 3, fz], [ox + 12 + gi * 3, oz], [ox, oz]);
      else if (gate.side === 'S') pts.push([exitX, oz], [ox, oz]);
      else pts.push([exitX, oz], [ox, oz]);
      pts.push([gate.x, gate.z], [gate.x - nx * 6, gate.z - nz * 6], [to.x + to.w / 2, to.z + to.d / 2]);
      routes.push({ id: `r-${gate.id}-${ei}-${ci}`, fromBuildingId: from.id, gateId: gate.id, endpointId: gate.endpoints[ei].id,
        toBuildingId: to.id, points: pts, cargo: { request: gate.endpoints[ei].request, response: gate.endpoints[ei].response } });
    }));
  });
  const entities = ENTITIES.map((e) => ({
    id: 'e-' + e.name, name: e.name, buildingId: byPath(e.file)!.id,
    fields: e.fields.map((f) => { const [name, type, flag] = f.split(':'); return { name, type, pk: flag === 'pk', fk: flag === 'fk' }; }),
    writers: e.writers.map((p) => byPath(p)!.id), readers: e.readers.map((p) => byPath(p)!.id),
  }));
  const schemas = Object.entries(SCHEMAS).map(([name, s]) => ({
    id: 's-' + name, name, buildingId: byPath(s.file)!.id,
    fields: s.fields.map((f) => { const [n, t] = f.split(':'); return { name: n, type: t.replace('?', ''), optional: t.endsWith('?') }; }),
  }));
  const roads = IMPORTS.map(([a, b], i) => {
    const from = byPath(a)!, to = byPath(b)!;
    const scope = from.cityId !== to.cityId ? 'cross-city' as const : from.districtId !== to.districtId ? 'city' as const : 'district' as const;
    return { id: 'i-' + i, from: from.id, to: to.id, scope };
  });
  const smells = buildSmells(byPath);
  for (const s of smells) for (const id of s.buildingIds) {
    const b = buildings.find((x) => x.id === id)!;
    if (s.kind === 'cycle' && !b.flags.includes('cycle')) b.flags.push('cycle');
    if (s.kind === 'layer' && !b.flags.includes('layer')) b.flags.push('layer');
  }
  const xs = cities.flatMap((c) => [c.rect.x, c.rect.x + c.rect.w]);
  const zs = cities.flatMap((c) => [c.rect.z, c.rect.z + c.rect.d]);
  return {
    project: { key: 'kramik', name: 'Kramik (sklep demo)', ref: 'main', sha: 'f1x7ur3a0c0de', scannedAt: '2026-12-20T10:00:00Z' },
    bounds: { minX: Math.min(...xs) - 20, minZ: Math.min(...zs) - 20, maxX: Math.max(...xs) + 20, maxZ: Math.max(...zs) + 20 },
    cities, districts, buildings, gates, entities, schemas, roads, routes, smells,
    stats: { files: buildings.length, nloc: buildings.reduce((s, b) => s + b.nloc, 0),
      functions: buildings.reduce((s, b) => s + b.functions, 0), endpoints: gates.reduce((s, g) => s + g.endpoints.length, 0),
      entities: entities.length, routes: routes.length, overCc: buildings.filter((b) => b.maxCc > 10).length },
  };
}

function buildSmells(byPath: (p: string) => Building | undefined): Smell[] {
  const one = (id: string, kind: Smell['kind'], severity: Smell['severity'], file: string, title: string, detail: string,
    line: number | null, fn: string | null, value: number | null, limit: number | null, also: string[] = []): Smell => ({
    id, kind, severity, title, detail, buildingIds: [byPath(file)!.id, ...also.map((p) => byPath(p)!.id)],
    file: byPath(file)!.path, line, function: fn, value, limit,
  });
  return [
    one('sm-1', 'complexity', 'bad', 'orders/service.py', 'create_order: złożoność 17', 'Funkcja ma 17 ścieżek (limit 10).', 112, 'create_order', 17, 10),
    one('sm-2', 'size', 'warn', 'catalog/search.py', 'Plik ma 520 linii', 'Plik przekracza 400 linii.', null, null, 520, 400),
    one('sm-3', 'cycle', 'bad', 'cart/service.py', 'Cykl importów koszyk ↔ zamówienia', 'cart/service.py i orders/service.py importują się nawzajem.', 3, null, null, null, ['orders/service.py']),
    one('sm-4', 'layer', 'warn', 'orders/router.py', 'Komora celna pisze encję Order', 'Router zapisuje Order bezpośrednio, z pominięciem serwisu.', 77, 'cancel_order', null, null),
    one('sm-5', 'coupling', 'warn', 'scripts/seed.py', 'Import między miastami', 'ops/scripts/seed.py importuje api/app/core/db.py.', 2, null, null, null),
    one('sm-6', 'complexity', 'warn', 'pages/CheckoutPage.tsx', 'CheckoutPage: złożoność 12', 'Komponent ma 12 ścieżek (limit 10).', 40, 'CheckoutPage', 12, 10),
    one('sm-7', 'complexity', 'warn', 'cart/discounts.py', 'apply_discount: złożoność 14', 'Funkcja ma 14 ścieżek (limit 10).', 31, 'apply_discount', 14, 10),
  ];
}
