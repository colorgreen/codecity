// Builds a contract-conforming World for the invented shop: islands in a sea, a river between the frontend and the
// backend with the API contracts as bridges, planned curved avenues. Positions are computed here because in fixture
// mode we play the server's role; in real mode the server does this.
import { fixtureAbstractions } from './fixtureAbstractions';
import type { Area, Bridge, Building, BuildingKind, City, Gate, Island, Rect, Resource, River, Road, Route, Shape, ShapeField, SegmentLevel, Smell, World } from '../types';
import { rng, hashStr } from '../logic/rng';
import { CITIES, ENTITIES, GATES, IMPORTS, SCHEMAS, TYPES, type FileSpec } from './fixtureCatalog';
import { LOT, SPACING, areasFromPaths, layoutCity, type Container } from './fixtureLayout';
import { Graph, NetAssembly, NetBuilder, entranceAt, joinPaths, nodeId, planLanes, spotsFor, type Spot } from './fixtureNetwork';
import { buildFlows, tangleSmells } from './fixtureFlows';
import { ferryLine, islandOutline, makeRiver, riverFrame, riverX, spreadAlong } from './fixtureLand';
import { planRoads, type Demand, type Terminal } from './fixtureRoads';
import { polyLength, type XZ } from '../logic/polyline';
import { fixtureTraffic } from './fixtureTraffic';
import { applyHomesteads, fixtureBoundaries, FIXTURE_STORIES, HOMESTEAD_NLOC } from './fixtureHomesteads';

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

export interface FixtureOptions {
  /** areas moved by hand: new minimum corners (the fixture's answer to the move endpoint) */
  moves?: Record<string, { x: number; z: number }>;
  /** areas held at these minimum corners without counting as moved (the town after a PR keeps its geography) */
  pins?: Record<string, { x: number; z: number }>;
  /** the river's x where it starts (the town after a PR keeps the river where it was) */
  riverX0?: number;
  /** a refactor applied to the catalogue: the town after a pull request (fixtureRefactor.ts) */
  refactor?: FixtureRefactor;
}

/** Files renamed (old full path → new full path), files added per city, imports dropped and added (by path suffix, as in IMPORTS). */
export interface FixtureRefactor {
  rename: Record<string, string>;
  add: { cityId: string; file: FileSpec }[];
  dropImports: [string, string][];
  addImports: [string, string][];
}

/** Bridges per pair of islands before gates are merged (the contract's MAX_BRIDGES is about 14; the small shop merges sooner so the look shows). */
export const FIXTURE_MAX_BRIDGES = 4;
const RIVER_W = 34, MEANDER = 7;

export function buildFixtureWorld(opt: FixtureOptions = {}): World {
  const areas: Area[] = [];
  const buildings: Building[] = [];
  const ref = opt.refactor;
  const renamed = (p: string) => ref?.rename[p] ?? p;
  // a suffix that named a renamed file (in the catalogue's imports, gates, entities) names its new path
  const alias = (suffix: string) => { for (const [o, n] of Object.entries(ref?.rename ?? {})) if (o === suffix || o.endsWith('/' + suffix)) return n; return suffix; };
  const drafts = CITIES.map((spec) => {
    const files = [...spec.files.map((f): FileSpec => (typeof f === 'string' ? { path: renamed(f) } : { ...f, path: renamed(f.path) })),
      ...(ref?.add ?? []).filter((x) => x.cityId === spec.id).map((x) => x.file)];
    return { spec, files, ...areasFromPaths(spec.id, spec.root, files.map((f) => f.path)) };
  });
  // buildings without positions first: usedBy and the central quarter do not depend on geography
  for (const { spec, files, areaOf } of drafts) {
    for (const fs of files) {
      const r = rng(hashStr(fs.path));
      const nloc = fs.nloc ?? HOMESTEAD_NLOC[fs.path] ?? Math.round(30 + r() * 390);
      const size = sizeClassOf(nloc);
      buildings.push({
        id: idOf(fs.path), cityId: spec.id, areaId: areaOf.get(fs.path)!, path: fs.path, name: fs.path.split('/').pop()!,
        kind: fs.kind ?? kindOf(fs.path, spec.role), size, x: 0, z: 0, w: size + 1.5, d: size + 1.5,
        nloc, functions: fs.functions ?? Math.max(1, Math.round(nloc / (18 + r() * 14))), maxCc: fs.maxCc ?? Math.round(1 + r() * 8),
        churn: fs.churn ?? Math.round(r() * r() * 12), hasTests: spec.role === 'infra' ? null : r() > 0.4, flags: [], shared: false, usedBy: [],
        house: { x: 0, z: 0, w: size + 1.5, d: size + 1.5 }, annexes: [], preview: FIXTURE_STORIES[fs.path] ? { stories: FIXTURE_STORIES[fs.path] } : null,
      });
    }
  }
  const byPath = (raw: string) => { const suffix = alias(raw); return buildings.find((b) => b.path === suffix || b.path.endsWith('/' + suffix)); };
  const dropped = new Set((ref?.dropImports ?? []).map(([a, b]) => a + '>' + b));
  const imports = [...IMPORTS.filter(([a, b]) => !dropped.has(a + '>' + b)), ...(ref?.addImports ?? [])];
  const roads: Road[] = imports.map(([a, b], i) => {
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
  const topOfDraft = new Map<string, string>();
  for (const d of drafts) {
    const parentOf = new Map(d.areas.map((a) => [a.id, a.parentId]));
    for (const a of d.areas) { let x = a.id; while (parentOf.get(x)) x = parentOf.get(x)!; topOfDraft.set(a.id, x); }
    // central quarter: top-level areas whose buildings are mostly shared
    for (const top of d.areas.filter((a) => a.parentId === null)) {
      const mine = buildings.filter((b) => b.cityId === d.spec.id && topOfDraft.get(b.areaId) === top.id);
      if (mine.length >= 4 && mine.filter((b) => b.shared).length / mine.length >= 0.5) {
        for (const a of d.areas) if (topOfDraft.get(a.id) === top.id) a.central = true;
      }
    }
  }
  // the graph layout pulls areas that import each other together; handlers lean towards the river, callers too
  const handlers = new Set(GATES.map((g) => byPath(g.handler)!.id));
  const callers = new Set(GATES.flatMap((g) => g.endpoints.flatMap((e) => e.callers.map((c) => byPath(c)!.id))));
  const layoutInput = (d: (typeof drafts)[number], moves?: Map<string, { x: number; z: number }>) => {
    const links = new Map<string, number>();
    for (const r of roads) {
      const a = byId.get(r.from)!, b = byId.get(r.to)!;
      if (a.cityId !== d.spec.id || b.cityId !== d.spec.id) continue;
      const ta = topOfDraft.get(a.areaId)!, tb = topOfDraft.get(b.areaId)!;
      if (ta === tb) continue;
      const k = [ta, tb].sort().join('|');
      links.set(k, (links.get(k) ?? 0) + 1);
    }
    const lean = new Map<string, number>();
    for (const top of d.areas.filter((a) => a.parentId === null)) {
      const mine = buildings.filter((b) => topOfDraft.get(b.areaId) === top.id);
      const k = d.spec.role === 'backend' ? mine.filter((b) => handlers.has(b.id)).length : d.spec.role === 'frontend' ? -mine.filter((b) => callers.has(b.id)).length : 0;
      lean.set(top.id, Math.max(-1, Math.min(1, k / 2)));
    }
    return { areas: d.areas, links: [...links].map(([k, weight]) => ({ a: k.split('|')[0], b: k.split('|')[1], weight })), lean, moves };
  };
  // geography: the backend on the west bank, the frontend facing it on the east bank, operations downstream (south)
  // on the backend's side across a strait; origins come from the layout without manual moves, so a move moves
  // nothing else
  const spec = (id: string) => drafts.find((d) => d.spec.id === id)!;
  const bare = (id: string) => layoutCity(layoutInput(spec(id)), [0, 0]).city;
  const rb = bare('c-api'), rf = bare('c-web'), ro = bare('c-ops');
  const riverX0 = opt.riverX0 ?? rb.x + rb.w + SPACING.coast + 12 + MEANDER * 1.35 + RIVER_W / 2;
  const origins = new Map<string, [number, number]>([
    ['c-api', [0, 0]],
    ['c-web', [riverX0 + MEANDER * 1.35 + RIVER_W / 2 + SPACING.coast + 12 - rf.x, rb.z + rb.d / 2 - (rf.z + rf.d / 2)]],
    ['c-ops', [rb.x + rb.w * 0.32 - (ro.x + ro.w / 2), rb.z + rb.d + 62 - ro.z]],
  ]);
  const moves = new Map(Object.entries(opt.moves ?? {}));
  const placed = new Map([...Object.entries(opt.pins ?? {}), ...moves]);
  const containers = new Map<string, Container[]>();
  const cities: City[] = [];
  for (const d of drafts) {
    const out = layoutCity(layoutInput(d, placed), origins.get(d.spec.id)!);
    containers.set(d.spec.id, out.containers);
    for (const b of buildings.filter((x) => x.cityId === d.spec.id)) {
      const lot = out.lots.get(b.path)!;
      b.x = lot.x + (LOT - b.w) / 2;
      b.z = lot.z + (LOT - b.d) / 2;
      b.house = { x: b.x, z: b.z, w: b.w, d: b.d };
    }
    // files with satellites become homesteads: the whole lot, the house at its north edge, annexes around it
    applyHomesteads(buildings.filter((x) => x.cityId === d.spec.id), (b) => out.lots.get(b.path)!, LOT);
    for (const a of d.areas) {
      const { files: _files, ...rest } = a;
      void _files;
      const sub = new Set<string>([a.id]);
      for (let grew = true; grew;) { grew = false; for (const x of d.areas) if (x.parentId && sub.has(x.parentId) && !sub.has(x.id)) { sub.add(x.id); grew = true; } }
      areas.push({ ...rest, rect: out.rects.get(a.id)!, buildings: buildings.filter((b) => sub.has(b.areaId)).length, moved: moves.has(a.id) });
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
  const all = cities.map((c) => c.rect);
  const minZ = Math.min(...all.map((r) => r.z)), maxZ = Math.max(...all.map((r) => r.z + r.d));
  const river = makeRiver(riverX0, minZ - 60, maxZ + 50, MEANDER, 190, RIVER_W);
  // bridges along the bank in the order of their handlers; gates nobody calls get a pier on their own bank
  const land = bridgesAndGates(api, web, river, byPath);
  const { gates, bridges } = land;
  // the ferry over the strait between operations and the backend (imports between islands)
  const l1: XZ = [Math.round(ops.rect.x + ops.rect.w / 2), Math.round(ops.rect.z - 6.5)];
  const l2: XZ = [l1[0], Math.round(api.rect.z + api.rect.d + 6.5)];
  const ferry = ferryLine(l1, l2);
  // islands: the built-up ground with its coast margin, the toll houses, bridgeheads and landings
  const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, z: r.z - m, w: r.w + 2 * m, d: r.d + 2 * m });
  const around = (p: XZ, m = 6): Rect => ({ x: p[0] - m, z: p[1] - m, w: 2 * m, d: 2 * m });
  const tops = (cityId: string) => areas.filter((a) => a.cityId === cityId && a.parentId === null);
  // resources (mines, quarries, harbours) in clearings away from the river; their ground joins the island
  const res = placeResources(cities, areas, byPath);
  const groundOf = (c: City, extra: XZ[]) => [...tops(c.id).map((a) => grow(a.rect, SPACING.coast)), ...extra.map((p) => around(p)),
    ...res.filter((r) => r.cityId === c.id).map((r) => grow(r, r.kind === 'external' ? 1.5 : 10))];
  const islands: Island[] = [
    { id: 'i-api', cityId: api.id, outline: islandOutline(groundOf(api, [...gates.map((g) => [g.x, g.z] as XZ), ...bridges.map((b) => b.points[0]), l2]), { seed: 11, side: 1, river }) },
    { id: 'i-web', cityId: web.id, outline: islandOutline(groundOf(web, bridges.filter((b) => b.toCityId).map((b) => b.points[b.points.length - 1])), { seed: 23, side: -1, river }) },
    { id: 'i-ops', cityId: ops.id, outline: islandOutline(groundOf(ops, [l1]), { seed: 37 }) },
  ];
  const shapes = buildShapes(gates, byPath);
  // road cargo: shapes referenced by both ends
  const usersOf = new Map<string, Set<string>>();
  for (const s of shapes) for (const u of s.users) usersOf.set(u, (usersOf.get(u) ?? new Set()).add(s.id));
  for (const r of roads) r.cargo = [...(usersOf.get(r.from) ?? [])].filter((s) => usersOf.get(r.to)?.has(s));
  // what travels on each island: between its top-level areas, and between them and the gates, bridgeheads, landings and resources
  const topOf = (areaId: string): Area => { let a = areas.find((x) => x.id === areaId)!; while (a.parentId) a = areas.find((x) => x.id === a.parentId)!; return a; };
  type End = Area | XZ;
  const isArea = (e: End): e is Area => !Array.isArray(e);
  const endKey = (e: End) => (isArea(e) ? e.id : nodeId(e));
  const wants = new Map<string, { a: End; b: End; w: number }[]>(cities.map((c) => [c.id, []]));
  const want = (cityId: string, a: End, b: End, w: number) => {
    if (endKey(a) === endKey(b)) return;
    const l = wants.get(cityId)!, had = l.find((x) => endKey(x.a) === endKey(a) && endKey(x.b) === endKey(b));
    if (had) had.w += w; else l.push({ a, b, w });
  };
  for (const g of gates) {
    const far = bridges.find((b) => b.id === g.bridgeId)!.points[1];
    want(api.id, [g.x, g.z], topOf(byId.get(g.buildingId)!.areaId), 1 + g.endpoints.reduce((s, e) => s + e.callers.length, 0));
    for (const e of g.endpoints) for (const cid of e.callers) want(web.id, far, topOf(byId.get(cid)!.areaId), 2);
  }
  for (const r of res) for (const id of r.users) want(r.cityId, r.door, topOf(byId.get(id)!.areaId), 1);
  for (const r of roads) {
    const a = byId.get(r.from)!, b = byId.get(r.to)!;
    for (const c of new Set([a.cityId, b.cityId])) {
      // an import that leaves the island goes to the ferry
      const end = (x: Building): End | null => (x.cityId === c ? topOf(x.areaId) : c === api.id ? l2 : c === ops.id ? l1 : null);
      const [ea, eb] = [end(a), end(b)].sort((x, y) => (x && y && endKey(x) < endKey(y) ? -1 : 1));
      if (ea && eb) want(c, ea, eb, 1);
    }
  }
  const containerOf = new Map([...containers.values()].flat().map((c) => [c.id, c]));
  let spots = new Map<string, Spot[]>(cities.flatMap((c) => tops(c.id)).map((a) => [a.id, spotsFor(containerOf.get(a.id)!, wants.get(a.cityId)!
    .filter((x) => x.a === a || x.b === a).map((x): End => (x.a === a ? x.b : x.a)).map((e) => (isArea(e) ? e.rect : { x: e[0], z: e[1], w: 0, d: 0 })))]));
  // what travels between the sub-areas of a graph area, and from them out of it (to the area at the other end)
  const inner = [...containerOf.values()].filter((c) => c.graph).map((c) => {
    const kid = (areaId: string): Area | null => { let a = areas.find((x) => x.id === areaId) ?? null; while (a && a.parentId !== c.id) a = areas.find((x) => x.id === a!.parentId) ?? null; return a; };
    const ties = new Map<string, { a: Area; b: Area; out: boolean; w: number }>();
    for (const r of roads) {
      const a = byId.get(r.from)!, b = byId.get(r.to)!, ka = kid(a.areaId), kb = kid(b.areaId);
      if (!ka && !kb || ka === kb) continue;
      const [x, y] = ka && kb ? [ka, kb].sort((p, q) => (p.id < q.id ? -1 : 1)) : [ka ?? kb!, topOf((ka ? b : a).areaId)];
      const k = x.id + '|' + y.id;
      ties.set(k, { a: x, b: y, out: !(ka && kb), w: (ties.get(k)?.w ?? 0) + 1 });
    }
    return { c, ties: [...ties.values()] };
  });
  for (const { c, ties } of inner) for (const it of c.rows[0].items) if (it.kind === 'area') {
    spots.set(it.id, spotsFor(containerOf.get(it.id)!, ties.filter((t) => t.a.id === it.id || t.b.id === it.id).map((t) => (t.a.id === it.id ? t.b : t.a).rect)));
  }
  // the road network: lanes and drives inside the areas, then bridges, the ferry and the planned avenues
  const layRoads = () => {
    const nb = new NetBuilder();
    for (const c of cities) planLanes(nb, c.id, containers.get(c.id)!, buildings.filter((b) => b.cityId === c.id), spots);
    const asm = new NetAssembly(nb.build());
    for (const g of gates) asm.node([g.x, g.z], 'gate', g.cityId, g.id);
    for (const br of bridges) {
      const w = br.points[0], far = br.points[br.points.length - 1];
      asm.node(w, 'junction', null);
      asm.node(far, 'bridgehead', br.toCityId, br.id);
      br.segmentId = asm.add(br.points, 'bridge', null);
      // the road from each toll house onto the bridge
      for (const gid of br.gateIds) { const g = gates.find((x) => x.id === gid)!; asm.add([[g.x, g.z], w], 'avenue', null); }
    }
    asm.node(l1, 'junction', ops.id);
    asm.node(l2, 'junction', api.id);
    asm.add(ferry, 'ferry', null);
    for (const c of cities) {
      const island = islands.find((i) => i.cityId === c.id)!;
      const doorsOf = (e: End) => (isArea(e) ? spots.get(e.id)!.map((s) => entranceAt(containerOf.get(e.id)!, s)) : [{ p: e, out: e }]);
      const terms: Terminal[] = tops(c.id).flatMap((a) => doorsOf(a).map(({ p, out }) => ({ id: nodeId(p), p, out })));
      if (c.id === api.id) {
        for (const g of gates) terms.push({ id: nodeId([g.x, g.z]), p: [g.x, g.z] });
        terms.push({ id: nodeId(l2), p: l2, out: [l2[0] + 6, l2[1]] });
      }
      if (c.id === web.id) for (const br of bridges.filter((b) => b.toCityId)) {
        const far = br.points[br.points.length - 1], fr = riverFrame(river, far[1]);
        terms.push({ id: nodeId(far), p: far, out: [far[0] + fr.n[0] * 6, far[1] + fr.n[1] * 6] });
      }
      if (c.id === ops.id) terms.push({ id: nodeId(l1), p: l1, out: [l1[0] + 6, l1[1]] });
      // the access track of every resource
      for (const r of res.filter((x) => x.cityId === c.id)) terms.push({ id: nodeId(r.door), p: r.door, out: r.out });
      // every demand between the two entrances with the shortest way between them
      const demands: Demand[] = wants.get(c.id)!.map(({ a, b, w }) => {
        const pairs = doorsOf(a).flatMap((x) => doorsOf(b).map((y) => ({ a: nodeId(x.p), b: nodeId(y.p), l: Math.hypot(x.out[0] - y.out[0], x.out[1] - y.out[1]) })));
        const best = pairs.reduce((m, x) => (x.l < m.l ? x : m));
        return { a: best.a, b: best.b, w };
      });
      const planned = planRoads({ coast: island.outline, blocks: [...tops(c.id).map((a) => a.rect), ...res.filter((r) => r.cityId === c.id)], terminals: terms, demands });
      for (const road of planned) {
        for (const end of [road.a, road.b]) if (end.startsWith('j:')) asm.node(end.slice(2).split(',').map(Number) as XZ, 'junction', c.id);
        asm.add(road.pts, 'avenue', c.id);
      }
    }
    // the roads between the sub-areas of a graph area: planned the same way inside its rectangle, closer and with tighter bends
    for (const { c, ties } of inner) {
      const r = c.rect, cityId = areas.find((a) => a.id === c.id)!.cityId, kids = c.rows[0].items.flatMap((it) => (it.kind === 'area' ? [it] : []));
      const doors = (id: string) => spots.get(id)!.map((s) => entranceAt(containerOf.get(id)!, s, id === c.id ? -3 : 3));
      const terms: Terminal[] = [c.id, ...kids.map((k) => k.id)].flatMap((id) => doors(id).map(({ p, out }) => ({ id: nodeId(p), p, out })));
      const demands: Demand[] = ties.flatMap((t) => {
        const far: XZ = [t.b.rect.x + t.b.rect.w / 2, t.b.rect.z + t.b.rect.d / 2];
        const pairs = doors(t.a.id).flatMap((x) => doors(t.out ? c.id : t.b.id).map((y) => ({ a: nodeId(x.p), b: nodeId(y.p),
          l: Math.hypot(x.out[0] - y.out[0], x.out[1] - y.out[1]) + (t.out ? Math.hypot(y.p[0] - far[0], y.p[1] - far[1]) : 0) })));
        const best = pairs.reduce((m, x) => (x.l < m.l ? x : m));
        return [{ a: best.a, b: best.b, w: t.w }];
      });
      for (const { p } of doors(c.id)) asm.node(p, 'entrance', cityId, c.id);
      const coast: XZ[] = [[r.x, r.z], [r.x, r.z + r.d], [r.x + r.w, r.z + r.d], [r.x + r.w, r.z]];
      for (const road of planRoads({ coast, blocks: kids.map((k) => k.rect), terminals: terms, demands, cell: 1.5, coastGap: 1, areaGap: 1.5, radius: 5 })) {
        for (const end of [road.a, road.b]) if (end.startsWith('j:')) asm.node(end.slice(2).split(',').map(Number) as XZ, 'junction', cityId);
        asm.add(road.pts, 'lane', cityId, c.id);
      }
    }
    for (const r of res) asm.node(r.door, 'resource', r.cityId, r.id);
    const network = asm.build(), graph = new Graph(network);
    const routes = buildRoutes(gates, graph, api.id, byPath);
    const imports = roads.flatMap((r) => importPath(graph, r)?.segs ?? []);
    const flows = buildFlows({ areas, buildings, roads, routes, graph, byId });
    const resources = resourceLinks(res, graph, areas, byId, topOf);
    const used = new Set([...imports, ...routes.flatMap((r) => r.segments), ...flows.flatMap((f) => f.segments), ...resources.flatMap((r) => r.links.flatMap((l) => l.segments))]);
    const busy = new Set(network.segments.filter((x) => used.has(x.id)).flatMap((x) => [x.a, x.b]));
    return { network, routes, imports, flows, resources, busy };
  };
  // an entrance nobody passes goes away (an area keeps one), and the roads are laid again without it
  let laid = layRoads();
  for (let k = 0; k < 3; k++) {
    let idle = false;
    spots = new Map([...spots].map(([id, l]) => {
      const left = l.filter((s) => laid.busy.has(nodeId(entranceAt(containerOf.get(id)!, s).p)));
      if (left.length === l.length || l.length === 1) return [id, l];
      idle = true;
      return [id, left.length ? left : l.slice(0, 1)];
    }));
    if (!idle) break;
    laid = layRoads();
  }
  const { network, routes, flows, resources } = laid;
  const segById = new Map(network.segments.map((x) => [x.id, x]));
  for (const r of routes) for (const id of r.segments) segById.get(id)!.routes++;
  for (const id of laid.imports) segById.get(id)!.imports++;
  for (const br of bridges) br.routes = br.segmentId ? segById.get(br.segmentId)!.routes : 0;
  for (const br of bridges) br.width = Math.round((4.2 + Math.min(2.2, 0.55 * Math.log2(1 + br.routes))) * 10) / 10;
  const smells = [...buildSmells(byPath), ...tangleSmells(flows, areas)];
  for (const s of smells) for (const id of s.buildingIds) {
    const b = byId.get(id)!;
    if (s.kind === 'cycle' && !b.flags.includes('cycle')) b.flags.push('cycle');
    if (s.kind === 'layer' && !b.flags.includes('layer')) b.flags.push('layer');
  }
  fixtureBoundaries(areas, buildings, roads, gates);
  for (const r of resources) if (r.kind === 'database') r.shapes = shapes.filter((x) => x.kind === 'entity').map((x) => x.id);
  const pts = islands.flatMap((i) => i.outline);
  const traffic = fixtureTraffic({ areas, buildings, gates, routes, resources, shapes, cities });
  const lengthByLevel: Partial<Record<SegmentLevel, number>> = {};
  for (const sg of network.segments) lengthByLevel[sg.level] = Math.round((lengthByLevel[sg.level] ?? 0) + polyLength(sg.points));
  // how much longer than a straight line the dependencies between areas travel (weighted, and the worst one)
  const trips = flows.map((f) => ({ w: f.imports + f.calls, way: polyLength(f.points), line: Math.hypot(f.points[0][0] - f.points[f.points.length - 1][0], f.points[0][1] - f.points[f.points.length - 1][1]) })).filter((t) => t.line > 1);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const meanDetour = r3(trips.reduce((s, t) => s + t.w * t.way, 0) / trips.reduce((s, t) => s + t.w * t.line, 0)), maxDetour = r3(Math.max(...trips.map((t) => t.way / t.line)));
  const entrances = network.nodes.filter((n) => n.kind === 'entrance').length;
  return {
    project: { key: 'kramik', name: 'Kramik (sklep demo)', ref: 'main', sha: 'f1x7ur3a0c0de', scannedAt: '2026-12-20T10:00:00Z',
      preview: { sha: 'f1x7ur3a0c0de', builtAt: '2026-12-20T10:05:00Z', stale: false }, hypothetical: false },
    bounds: { minX: Math.min(...pts.map((p) => p[0])) - 20, minZ: Math.min(...pts.map((p) => p[1])) - 20, maxX: Math.max(...pts.map((p) => p[0])) + 20, maxZ: Math.max(...pts.map((p) => p[1])) + 20 },
    cities, areas, buildings, gates, shapes, roads, routes, smells, network, flows,
    terrain: { islands, river, bridges }, resources, traffic, abstractions: fixtureAbstractions(byPath),
    stats: { roads: { lengthByLevel, entrances, meanDetour, maxDetour }, files: buildings.length, nloc: buildings.reduce((s, b) => s + b.nloc, 0),
      functions: buildings.reduce((s, b) => s + b.functions, 0), endpoints: gates.reduce((s, g) => s + g.endpoints.length, 0),
      shapes: shapes.length, entities: shapes.filter((s) => s.kind === 'entity').length, routes: routes.length,
      overCc: buildings.filter((b) => b.maxCc > 10).length },
  };
}

/** The path of an import: door to door, never through a gate (imports between islands take the ferry). */
export function importPath(graph: Graph, r: Pick<Road, 'from' | 'to'>) {
  const a = graph.find('door', r.from), b = graph.find('door', r.to);
  return a && b ? graph.path(a, b, { through: (n) => n.kind !== 'gate' }) : null;
}

interface ResourceDraft extends Omit<Resource, 'links'> { door: XZ; out: XZ }

/**
 * The shop's raw materials, as a server would detect them from the code: the backend's database (a mine, its ore the
 * entities), export files (a quarry), the payment provider (a harbour on the coast) and the browser's localStorage on
 * the frontend (a pantry). The cart's controller writes the database directly: its link is flagged `bypass`.
 */
function placeResources(cities: City[], areas: Area[], byPath: ByPath): ResourceDraft[] {
  const ids = (paths: string[]) => paths.map((p) => byPath(p)!.id);
  const ev = (path: string, line: number, what: string) => ({ buildingId: byPath(path)!.id, line, what });
  const list: ResourceDraft[] = [];
  const box = (cityId: string) => {
    const t = areas.filter((a) => a.cityId === cityId && !a.parentId).map((a) => a.rect);
    return { minX: Math.min(...t.map((r) => r.x)), maxX: Math.max(...t.map((r) => r.x + r.w)), minZ: Math.min(...t.map((r) => r.z)), maxZ: Math.max(...t.map((r) => r.z + r.d)) };
  };
  const api = cities.find((c) => c.role === 'backend')!, web = cities.find((c) => c.role === 'frontend')!;
  const ab = box(api.id), wb = box(web.id), gap = SPACING.top;
  const add = (r: Omit<ResourceDraft, 'door' | 'out' | 'users'>, side: 'E' | 'W' | 'S') => {
    const users = [...new Set([...r.readers, ...r.writers])];
    const door: XZ = side === 'E' ? [r.x + r.w, r.z + r.d / 2] : side === 'W' ? [r.x, r.z + r.d / 2] : [r.x + r.w / 2, r.z + r.d];
    const out: XZ = side === 'E' ? [door[0] + 5, door[1]] : side === 'W' ? [door[0] - 5, door[1]] : [door[0], door[1] + 5];
    list.push({ ...r, users, door, out });
  };
  const midZ = (ab.minZ + ab.maxZ) / 2;
  add({ id: 'r-db', cityId: api.id, kind: 'database', name: 'Baza danych', tech: 'SQLAlchemy · PostgreSQL', x: ab.minX - gap - 18, z: midZ - 34, w: 18, d: 16,
    readers: ids(['catalog/repository.py', 'orders/repository.py', 'core/db.py', 'users/service.py', 'orders/reports/daily.py']),
    writers: ids(['orders/repository.py', 'catalog/repository.py', 'core/db.py', 'cart/router.py', 'payments/ledger.py']),
    shapes: [], evidence: [ev('core/db.py', 12, 'create_engine(DATABASE_URL)'), ev('orders/repository.py', 31, 'session.add(order)'),
      ev('catalog/repository.py', 18, 'session.execute(select(Product))'), ev('cart/router.py', 12, 'discount.uses_left -= 1; session.commit()'),
      ev('payments/ledger.py', 22, 'session.add(LedgerEntry(...))')] }, 'E');
  add({ id: 'r-files', cityId: api.id, kind: 'files', name: 'Pliki eksportów', tech: 'pathlib', x: ab.minX - gap - 16, z: midZ + 18, w: 16, d: 14,
    readers: ids(['catalog/importer.py']), writers: ids(['orders/reports/exports.py', 'catalog/images.py']), shapes: [],
    evidence: [ev('orders/reports/exports.py', 40, "Path(EXPORT_DIR).write_text(csv)"), ev('catalog/images.py', 15, 'shutil.copyfileobj(upload, f)'),
      ev('catalog/importer.py', 9, "open(path, newline='')")] }, 'E');
  add({ id: 'r-payu', cityId: api.id, kind: 'external', name: 'PayU', tech: 'httpx → secure.payu.com', x: (ab.minX + ab.maxX) / 2 - 34, z: ab.minZ - gap - 10, w: 16, d: 10,
    readers: ids(['payments/webhooks.py']), writers: ids(['payments/gateway.py']), shapes: [],
    evidence: [ev('payments/gateway.py', 27, 'httpx.post(PAYU_URL + "/api/v2_1/orders")'), ev('payments/webhooks.py', 14, 'verify_signature(payload)')] }, 'S');
  add({ id: 'r-ls', cityId: web.id, kind: 'storage', name: 'localStorage', tech: 'window.localStorage', x: wb.maxX + gap, z: (wb.minZ + wb.maxZ) / 2 + 10, w: 12, d: 12,
    readers: ids(['features/cart/cartStore.ts', 'features/account/userStore.ts']), writers: ids(['features/cart/cartStore.ts']), shapes: [],
    evidence: [ev('features/cart/cartStore.ts', 8, "localStorage.setItem('cart', JSON.stringify(state))"), ev('features/account/userStore.ts', 5, "localStorage.getItem('user')")] }, 'W');
  return list;
}

/** One link per top-level area that uses a resource, routed on the network from the resource to the area's nearest entrance. */
function resourceLinks(drafts: ResourceDraft[], graph: Graph, areas: Area[], byId: Map<string, Building>, topOf: (id: string) => Area): Resource[] {
  const LAYER = new Set(['controller', 'page', 'component', 'layout']);
  return drafts.map(({ door: _d, out: _o, ...r }) => {
    void _d; void _o;
    const from = graph.find('resource', r.id);
    const tops = [...new Set(r.users.map((id) => topOf(byId.get(id)!.areaId).id))];
    const links = tops.map((areaId) => {
      const mine = r.users.filter((id) => topOf(byId.get(id)!.areaId).id === areaId);
      const p = from ? graph.best([from], graph.all('entrance', areaId), { through: (n) => n.kind !== 'gate' && n.kind !== 'door' }) : null;
      return { areaId, buildings: mine.length, reads: mine.filter((id) => r.readers.includes(id)).length, writes: mine.filter((id) => r.writers.includes(id)).length,
        points: p?.points ?? [], segments: p?.segs ?? [], flags: mine.some((id) => LAYER.has(byId.get(id)!.kind)) ? ['bypass' as const] : [] };
    });
    void areas;
    return { ...r, links };
  });
}

type ByPath = (p: string) => Building | undefined;

/**
 * Toll houses and bridges: one bridge per gate that a frontend file calls, the lightest neighbours merged into one
 * bridge when there are more than FIXTURE_MAX_BRIDGES; a gate nobody calls gets a pier. Bridges are spread along the
 * bank in the order of their handler buildings and stand perpendicular to the river.
 */
function bridgesAndGates(api: City, web: City, river: River, byPath: ByPath): { gates: Gate[]; bridges: Bridge[] } {
  const handlerZ = (id: string) => { const h = byPath(GATES.find((g) => g.id === id)!.handler)!; return h.z + h.d / 2; };
  const calls = (id: string) => GATES.find((g) => g.id === id)!.endpoints.reduce((s, e) => s + e.callers.length, 0);
  const called = GATES.filter((g) => calls(g.id) > 0).sort((a, b) => handlerZ(a.id) - handlerZ(b.id));
  let groups = called.map((g) => [g.id]);
  while (groups.length > FIXTURE_MAX_BRIDGES) {
    let best = 0;
    for (let i = 1; i < groups.length - 1; i++) {
      const w = (k: number) => groups[k].reduce((s, id) => s + calls(id), 0) + groups[k + 1].reduce((s, id) => s + calls(id), 0);
      if (w(i) < w(best)) best = i;
    }
    groups = [...groups.slice(0, best), [...groups[best], ...groups[best + 1]], ...groups.slice(best + 2)];
  }
  const piers = GATES.filter((g) => calls(g.id) === 0).map((g) => [g.id]);
  const all = [...groups.map((ids) => ({ ids, pier: false })), ...piers.map((ids) => ({ ids, pier: true }))];
  const lo = Math.max(api.rect.z, web.rect.z), hi = Math.min(api.rect.z + api.rect.d, web.rect.z + web.rect.d);
  const span = hi - lo;
  const zs = spreadAlong(all.map((b) => ({ id: b.ids.join('+'), z: b.ids.reduce((s, id) => s + handlerZ(id), 0) / b.ids.length })), lo + span * 0.12, hi - span * 0.12, 21);
  const gates: Gate[] = [], bridges: Bridge[] = [];
  const r2 = (v: number) => Math.round(v * 100) / 100;
  for (const b of all) {
    const z = zs.get(b.ids.join('+'))!, { t, n } = riverFrame(river, z);
    const c: XZ = [riverX(river, z), z], half = river.width / 2 + 4;
    const w: XZ = [r2(c[0] - n[0] * half), r2(c[1] - n[1] * half)];
    const far: XZ = b.pier ? [r2(w[0] + n[0] * 15), r2(w[1] + n[1] * 15)] : [r2(c[0] + n[0] * half), r2(c[1] + n[1] * half)];
    const id = 'br-' + b.ids.map((x) => x.replace(/^g-/, '')).join('-');
    const specs = b.ids.map((gid) => GATES.find((g) => g.id === gid)!);
    specs.forEach((gs, i) => {
      const off = (i - (specs.length - 1) / 2) * 7.5;
      gates.push({
        id: gs.id, cityId: api.id, name: gs.name, x: r2(w[0] - n[0] * 6.5 + t[0] * off), z: r2(w[1] - n[1] * 6.5 + t[1] * off),
        angle: Math.round(Math.atan2(n[1], n[0]) * 1e4) / 1e4, width: 5, bridgeId: id, buildingId: byPath(gs.handler)!.id,
        endpoints: gs.endpoints.map((e, k) => ({
          id: `${gs.id}-e${k}`, method: e.method, path: e.path, function: e.fn, line: 24 + k * 19,
          request: e.req ? 's-' + e.req : null, response: e.res ? 's-' + e.res : null, callers: e.callers.map((x) => byPath(x)!.id),
        })),
      });
    });
    bridges.push({ id, name: specs.map((g) => g.name).join(' · '), gateIds: b.ids, fromCityId: api.id, toCityId: b.pier ? null : web.id,
      points: [w, far], width: 4.5, routes: 0, segmentId: null });
  }
  return { gates, bridges };
}

/** Calls ride the network: caller's door, over its island's avenues and the bridge, through the toll house, to the handler's door. */
function buildRoutes(gates: Gate[], graph: Graph, apiId: string, byPath: ByPath): Route[] {
  const routes: Route[] = [];
  GATES.forEach((gs) => {
    const gate = gates.find((g) => g.id === gs.id)!;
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
