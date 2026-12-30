// Make whatever a server sends conform to the current contract, in place. A server that is mid-change may omit the
// new optional parts (areas, shapes, cargo, shared, props...) or still send the old ones (districts, entities,
// schemas, data-only building kinds): nothing missing may crash the client.
import type { Abstraction, AbstractionKind, AbstractionRole, ChangeDetail, ChangeReason, ChangeRef, ChangeTone, AgentSummary, Outcome, PrSummary, Area, Bridge, Building, BuildingDetail, BuildingKind, Change, ChangeSite, City, Flow, FlowFlag, Gate, Island, MoveResult, NetNode, Network, Rect, River, Road, Segment, SegmentLevel, Shape, ShapeField, Smell, Street, Terrain, Turn, TurnEvent, World, Resource, ResourceKind, Traffic, TrafficKind, TrafficMeasured, PlanChanges, PlanDependency, PlanEndpoint, PlanResource, PlanStatus, PlanFlag } from '../types';
import { KINDS, normalizeBuilding } from '../logic/kinds';
import { roundedRect } from '../logic/coast';
import { isAnnexKind, normalizeHomestead } from '../logic/homestead';
import { normalizeBoundary, normalizeContexts } from '../logic/boundary';

type Loose = Record<string, unknown>;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Points as [x, z] pairs; also accepts {x, z} objects; drops anything not finite. */
export function points(v: unknown): [number, number][] {
  const out: [number, number][] = [];
  for (const p of arr<unknown>(v)) {
    const x = Array.isArray(p) ? p[0] : (p as Loose | null)?.x, z = Array.isArray(p) ? p[1] : (p as Loose | null)?.z;
    if (typeof x === 'number' && typeof z === 'number' && Number.isFinite(x) && Number.isFinite(z)) out.push([x, z]);
  }
  return out;
}

const LEVELS: SegmentLevel[] = ['bridge', 'ferry', 'avenue', 'lane', 'drive'];
const NODE_KINDS: NetNode['kind'][] = ['junction', 'gate', 'bridgehead', 'entrance', 'door', 'resource'];
const FLAGS: FlowFlag[] = ['mutual', 'cycle', 'cross-city', 'upward'];

/** Level of a segment; an older server's `highway` (between walled cities) is an avenue now. */
function levelOf(v: unknown): SegmentLevel {
  if (v === 'highway') return 'avenue';
  return LEVELS.includes(v as SegmentLevel) ? v as SegmentLevel : 'lane';
}

/**
 * The polyline of a segment, from node a to node b: its own points (reversed when they were sent from b to a, the
 * ends snapped onto the nodes), or the two nodes.
 */
export function segmentPoints(raw: unknown, a: NetNode, b: NetNode): [number, number][] {
  let p = points(raw);
  if (p.length < 2) return [[a.x, a.z], [b.x, b.z]];
  const d = (q: [number, number], n: NetNode) => Math.hypot(q[0] - n.x, q[1] - n.z);
  if (d(p[0], b) + d(p[p.length - 1], a) < d(p[0], a) + d(p[p.length - 1], b)) p = p.reverse();
  p[0] = [a.x, a.z];
  p[p.length - 1] = [b.x, b.z];
  return p;
}

/** The road network; a world without one (older server) gets an empty network. Segments with unknown nodes are dropped. */
export function normalizeNetwork(v: unknown): Network {
  const raw = (v ?? {}) as Loose;
  const nodes: NetNode[] = arr<Loose>(raw.nodes).filter((n) => typeof n?.x === 'number' && typeof n?.z === 'number').map((n) => ({
    id: str(n.id), x: n.x as number, z: n.z as number,
    // an older server's exits (posterns in a wall) are plain junctions now
    kind: NODE_KINDS.includes(n.kind as NetNode['kind']) ? n.kind as NetNode['kind'] : 'junction',
    cityId: strOrNull(n.cityId), refId: strOrNull(n.refId),
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const segments: Segment[] = arr<Loose>(raw.segments).filter((s) => byId.has(str(s.a)) && byId.has(str(s.b)) && s.a !== s.b && str(s.id)).map((s) => ({
    id: str(s.id), a: str(s.a), b: str(s.b), level: levelOf(s.level),
    cityId: strOrNull(s.cityId), ...('areaId' in s ? { areaId: strOrNull(s.areaId) } : {}), points: segmentPoints(s.points, byId.get(str(s.a))!, byId.get(str(s.b))!),
    routes: num(s.routes), imports: num(s.imports),
  }));
  return { nodes, segments };
}

/** Gates: `angle` (radians, +X towards +Z, facing the bridge) and `bridgeId`; an older server's wall `side` gives the angle. */
export function normalizeGate(g: Loose): Gate {
  const side = g.side as string | undefined;
  const fromSide = side === 'N' ? -Math.PI / 2 : side === 'S' ? Math.PI / 2 : side === 'W' ? Math.PI : 0;
  return {
    id: str(g.id), cityId: str(g.cityId), name: str(g.name, str(g.id)), x: num(g.x), z: num(g.z),
    angle: num(g.angle, fromSide), width: num(g.width, 6), bridgeId: strOrNull(g.bridgeId), buildingId: str(g.buildingId),
    endpoints: arr<Loose>(g.endpoints).map((e) => ({ ...(e as object), callers: arr((e as Loose).callers) })) as Gate['endpoints'],
  };
}

/**
 * Land, river and bridges. Without terrain (an older server) every city gets a rounded island around its rectangle
 * so the map still reads as land in the sea; there is no river and no bridge then.
 */
export function normalizeTerrain(v: unknown, cities: City[]): Terrain {
  const t = (v ?? {}) as Loose;
  let islands: Island[] = arr<Loose>(t.islands).map((i, k) => ({ id: str(i.id, 'island-' + k), cityId: str(i.cityId), outline: points(i.outline) }))
    .filter((i) => i.outline.length >= 3);
  if (!islands.length) {
    islands = cities.map((c) => {
      const m = 14, r = c.rect;
      return { id: 'island:' + c.id, cityId: c.id, outline: roundedRect({ x: r.x - m, z: r.z - m, w: r.w + 2 * m, d: r.d + 2 * m }, 22, 6) };
    });
  }
  const rv = t.river as Loose | null | undefined;
  const rp = rv ? points(rv.points) : [];
  const river: River | null = rp.length >= 2 ? { points: rp, width: Math.max(4, num(rv!.width, 30)) } : null;
  const bridges: Bridge[] = arr<Loose>(t.bridges).map((b, k) => ({
    id: str(b.id, 'bridge-' + k), name: str(b.name), gateIds: arr<string>(b.gateIds).filter((x) => typeof x === 'string'),
    fromCityId: str(b.fromCityId), toCityId: strOrNull(b.toCityId), points: points(b.points), width: Math.max(1.5, num(b.width, 4)),
    routes: num(b.routes), segmentId: strOrNull(b.segmentId),
  })).filter((b) => b.points.length >= 2);
  return { islands, river, bridges };
}

/** Bounds that hold every island (an older server's bounds may only hold the cities). */
function landBounds(b: unknown, islands: Island[]): World['bounds'] {
  const raw = (b ?? {}) as Loose;
  const out = { minX: num(raw.minX, Infinity), minZ: num(raw.minZ, Infinity), maxX: num(raw.maxX, -Infinity), maxZ: num(raw.maxZ, -Infinity) };
  for (const i of islands) for (const [x, z] of i.outline) {
    out.minX = Math.min(out.minX, x - 4); out.minZ = Math.min(out.minZ, z - 4); out.maxX = Math.max(out.maxX, x + 4); out.maxZ = Math.max(out.maxZ, z + 4);
  }
  if (!Number.isFinite(out.minX)) return { minX: 0, minZ: 0, maxX: 100, maxZ: 100 };
  return out;
}

export function normalizeFlow(f: Loose, i: number): Flow {
  return {
    id: str(f.id, 'flow-' + i), fromAreaId: strOrNull(f.fromAreaId), toAreaId: strOrNull(f.toAreaId),
    fromCityId: str(f.fromCityId), toCityId: str(f.toCityId), imports: num(f.imports), calls: num(f.calls),
    cargo: arr<string>(f.cargo).filter((x) => typeof x === 'string'), points: points(f.points), segments: arr<string>(f.segments),
    flags: arr<string>(f.flags).filter((x): x is FlowFlag => FLAGS.includes(x as FlowFlag)),
    reverse: f.reverse && typeof f.reverse === 'object' && strOrNull((f.reverse as Loose).flowId)
      ? { flowId: str((f.reverse as Loose).flowId), imports: num((f.reverse as Loose).imports) } : null,
    wiring: Math.max(0, num(f.wiring)),
  };
}

/** Streets from `GET .../streets`; tolerates a bare list or `{streets: [...]}` and missing fields. */
export function normalizeStreets(v: unknown): Street[] {
  const list = Array.isArray(v) ? v : arr<Loose>((v as Loose | null)?.streets);
  return (list as Loose[]).map((s, i) => {
    const roadIds = arr<string>(s.roadIds);
    return {
      id: str(s.id, 'street-' + i), roadIds, fromBuildingId: strOrNull(s.fromBuildingId), toBuildingId: strOrNull(s.toBuildingId),
      fromAreaId: strOrNull(s.fromAreaId), toAreaId: strOrNull(s.toAreaId), count: num(s.count, roadIds.length),
      cargo: arr<string>(s.cargo), points: points(s.points), segments: arr<string>(s.segments),
    };
  }).filter((s) => s.points.length >= 2);
}

function boundsRect(list: { x: number; z: number; w: number; d: number }[], pad = 1): Rect {
  if (!list.length) return { x: 0, z: 0, w: 1, d: 1 };
  const x0 = Math.min(...list.map((b) => b.x)) - pad, z0 = Math.min(...list.map((b) => b.z)) - pad;
  const x1 = Math.max(...list.map((b) => b.x + b.w)) + pad, z1 = Math.max(...list.map((b) => b.z + b.d)) + pad;
  return { x: x0, z: z0, w: x1 - x0, d: z1 - z0 };
}

function field(f: Loose): ShapeField {
  const fk = f.fk;
  return {
    name: str(f.name, '?'), type: str(f.type), optional: !!f.optional, pk: !!f.pk,
    fk: typeof fk === 'string' ? fk : fk ? 'tak' : null,
  };
}

function shape(s: Loose, kind: Shape['kind'], fileOf: (id: string) => string): Shape {
  const writers = arr<string>(s.writers), readers = arr<string>(s.readers);
  const owner = typeof s.buildingId === 'string' ? [s.buildingId] : [];
  const users = arr<string>(s.users);
  return {
    id: str(s.id), name: str(s.name, str(s.id)), kind: (s.kind === 'entity' || s.kind === 'schema' || s.kind === 'type') ? s.kind : kind,
    file: str(s.file, owner[0] ? fileOf(owner[0]) : ''), line: typeof s.line === 'number' ? s.line : null,
    fields: arr<Loose>(s.fields).map(field), writers, readers,
    users: users.length ? users : [...new Set([...owner, ...writers, ...readers])],
  };
}

/** Areas: the contract's tree, or the old flat districts as depth-0 areas, or one area per city. */
function areasOf(w: Loose, buildings: Building[]): Area[] {
  const cities = arr<World['cities'][number]>(w.cities);
  const raw = arr<Loose>(w.areas);
  if (raw.length) {
    return raw.map((a) => ({
      id: str(a.id), cityId: str(a.cityId), parentId: typeof a.parentId === 'string' ? a.parentId : null,
      name: str(a.name, str(a.path, str(a.id))), path: str(a.path), depth: typeof a.depth === 'number' ? a.depth : 0,
      rect: (a.rect as Rect) ?? { x: 0, z: 0, w: 1, d: 1 }, buildings: typeof a.buildings === 'number' ? a.buildings : 0, central: !!a.central,
      moved: !!a.moved, boundary: normalizeBoundary(a.boundary),
    }));
  }
  const districts = arr<Loose>(w.districts);
  if (districts.length) {
    return districts.map((d) => ({
      id: str(d.id), cityId: str(d.cityId), parentId: null, name: str(d.name, str(d.id)), path: str(d.name), depth: 0,
      rect: d.rect as Rect, buildings: buildings.filter((b) => (b as unknown as Loose).districtId === d.id).length, central: false, moved: false, boundary: null,
    }));
  }
  return cities.map((c) => ({
    id: 'city-area:' + c.id, cityId: c.id, parentId: null, name: c.name, path: '', depth: 0,
    rect: { ...c.rect }, buildings: buildings.filter((b) => b.cityId === c.id).length, central: false, moved: false, boundary: null,
  }));
}

const RESOURCE_KINDS: ResourceKind[] = ['database', 'files', 'cache', 'queue', 'mail', 'external', 'storage'];

/** A resource with defaults; one without an id or a position is dropped (null). An unknown kind reads as `external`. */
export function normalizeResource(r: Loose): Resource | null {
  if (typeof r.id !== 'string' || typeof r.x !== 'number' || typeof r.z !== 'number') return null;
  const kind = RESOURCE_KINDS.includes(r.kind as ResourceKind) ? r.kind as ResourceKind : 'external';
  const readers = arr<string>(r.readers), writers = arr<string>(r.writers);
  return {
    id: r.id, cityId: str(r.cityId), kind, name: str(r.name) || RESOURCE_DEFAULT_NAME[kind], tech: typeof r.tech === 'string' ? r.tech : null,
    x: r.x, z: r.z, w: Math.max(4, num(r.w, 12)), d: Math.max(4, num(r.d, 12)),
    readers, writers, users: [...new Set([...arr<string>(r.users), ...readers, ...writers])], shapes: arr<string>(r.shapes),
    evidence: arr<Loose>(r.evidence).slice(0, 40).map((e) => ({ buildingId: str(e.buildingId), line: typeof e.line === 'number' ? e.line : null, what: str(e.what) })),
    links: arr<Loose>(r.links).map((l) => ({
      areaId: str(l.areaId), buildings: num(l.buildings), reads: num(l.reads), writes: num(l.writes),
      points: points(l.points), segments: arr<string>(l.segments), flags: arr<string>(l.flags).filter((f): f is 'bypass' => f === 'bypass'),
    })),
  };
}

const TRAFFIC_KINDS: TrafficKind[] = ['request', 'response', 'write', 'read'];

/** Telemetry numbers, or null when absent (today always: nothing is measured yet). */
export function normalizeMeasured(v: unknown): TrafficMeasured | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Loose;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const out = { perMinute: n(m.perMinute), p95Ms: n(m.p95Ms), errorRate: n(m.errorRate) };
  return out.perMinute === null && out.p95Ms === null && out.errorRate === null ? null : out;
}

/** One traffic line; dropped (null) without an id, a known kind or a drawable path. */
export function normalizeTraffic(t: Loose): Traffic | null {
  const pts = points(t.points);
  if (typeof t.id !== 'string' || !TRAFFIC_KINDS.includes(t.kind as TrafficKind) || pts.length < 2) return null;
  return {
    id: t.id, kind: t.kind as TrafficKind, fromAreaId: strOrNull(t.fromAreaId), toAreaId: strOrNull(t.toAreaId),
    resourceId: strOrNull(t.resourceId), bridgeId: strOrNull(t.bridgeId), fromCityId: str(t.fromCityId), toCityId: str(t.toCityId),
    count: Math.max(0, Math.round(num(t.count, 1))), cargo: arr<string>(t.cargo).filter((x) => typeof x === 'string'),
    points: pts, segments: arr<string>(t.segments), measured: normalizeMeasured(t.measured),
  };
}

const PLAN_STATUS: PlanStatus[] = ['added', 'removed', 'modified'];
const PLAN_FLAGS: PlanFlag[] = ['mutual', 'cycle', 'upward', 'cross-city', 'forbidden'];

/** What a PR changes in the plan; null when the server does not send it (older servers). */
export function normalizePlan(v: unknown): PlanChanges | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Loose;
  const status = (x: unknown): PlanStatus => (PLAN_STATUS.includes(x as PlanStatus) ? x as PlanStatus : 'modified');
  const basis = p.basis === 'diff' || p.basis === 'scenario' || p.basis === 'refactor' || p.basis === 'unavailable' ? p.basis : 'diff';
  const dependencies: PlanDependency[] = arr<Loose>(p.dependencies).map((d) => ({
    status: status(d.status), fromAreaId: str(d.fromAreaId), toAreaId: str(d.toAreaId), fromCityId: str(d.fromCityId), toCityId: str(d.toCityId),
    importsBefore: num(d.importsBefore), importsAfter: num(d.importsAfter), flowId: strOrNull(d.flowId),
    flags: arr<string>(d.flags).filter((f): f is PlanFlag => PLAN_FLAGS.includes(f as PlanFlag)),
    examples: arr<Loose>(d.examples).slice(0, 5).map((e) => ({ from: str(e.from), to: str(e.to) })),
    points: points(d.points), segments: arr<string>(d.segments),
  }));
  const endpoints: PlanEndpoint[] = arr<Loose>(p.endpoints).map((e) => ({
    status: status(e.status), method: str(e.method, 'GET').toUpperCase(), path: str(e.path), gateId: strOrNull(e.gateId), bridgeId: strOrNull(e.bridgeId),
    buildingId: strOrNull(e.buildingId), request: !!e.request, response: !!e.response,
  }));
  const resources: PlanResource[] = arr<Loose>(p.resources).map((r) => ({
    status: r.status === 'removed' ? 'removed' : 'added', resourceId: strOrNull(r.resourceId),
    kind: RESOURCE_KINDS.includes(r.kind as ResourceKind) ? r.kind as ResourceKind : 'external', name: str(r.name),
    areaId: str(r.areaId), buildingId: strOrNull(r.buildingId), flags: arr<string>(r.flags).filter((f): f is 'bypass' => f === 'bypass'),
    points: points(r.points), segments: arr<string>(r.segments),
  }));
  return { basis, note: strOrNull(p.note), dependencies, endpoints, resources };
}

const RESOURCE_DEFAULT_NAME: Record<ResourceKind, string> = {
  database: 'Baza danych', files: 'Pliki', cache: 'Pamięć podręczna', queue: 'Kolejka', mail: 'Poczta', external: 'System zewnętrzny', storage: 'Pamięć przeglądarki',
};

export function normalizeWorld(input: World): World {
  const w = input as unknown as Loose;
  const buildings = arr<Building>(w.buildings);
  for (const b of buildings) {
    normalizeBuilding(b);
    const lb = b as unknown as Loose;
    b.flags = arr(lb.flags);
    b.usedBy = arr<string>(lb.usedBy);
    b.shared = typeof lb.shared === 'boolean' ? lb.shared : b.usedBy.length >= 2;
    normalizeHomestead(b);
  }
  const areas = areasOf(w, buildings);
  const areaIds = new Set(areas.map((a) => a.id));
  const cityArea = new Map<string, string>();
  for (const a of areas) if (a.parentId === null && !cityArea.has(a.cityId)) cityArea.set(a.cityId, a.id);
  for (const b of buildings) {
    const lb = b as unknown as Loose;
    if (!areaIds.has(b.areaId)) b.areaId = typeof lb.districtId === 'string' && areaIds.has(lb.districtId) ? lb.districtId : cityArea.get(b.cityId) ?? '';
  }
  // areas whose rectangle is missing get the bounds of their buildings
  for (const a of areas) if (!a.rect || !Number.isFinite(a.rect.w)) a.rect = boundsRect(buildings.filter((b) => b.areaId === a.id));
  const fileOf = (id: string) => buildings.find((b) => b.id === id)?.path ?? '';
  let shapes: Shape[];
  if (Array.isArray(w.shapes)) shapes = arr<Loose>(w.shapes).map((s) => shape(s, 'schema', fileOf));
  else shapes = [...arr<Loose>(w.entities).map((s) => shape(s, 'entity', fileOf)), ...arr<Loose>(w.schemas).map((s) => shape(s, 'schema', fileOf))];
  const roads: Road[] = arr<Loose>(w.roads).map((r) => ({
    id: str(r.id), from: str(r.from), to: str(r.to),
    scope: r.scope === 'city' || r.scope === 'cross-city' ? r.scope : 'area', cargo: arr<string>(r.cargo),
  }));
  const routes = arr<World['routes'][number]>(w.routes);
  for (const r of routes) {
    r.cargo = r.cargo ?? { request: null, response: null };
    r.points = points(r.points);
    r.segments = arr<string>((r as unknown as Loose).segments);
  }
  const smells: Smell[] = arr<Smell>(w.smells).map((s) => ({ ...s, buildingIds: arr<string>(s.buildingIds), areaIds: arr<string>((s as unknown as Loose).areaIds),
    file: str(s.file), line: typeof s.line === 'number' ? s.line : null, function: typeof s.function === 'string' ? s.function : null,
    value: s.value ?? null, limit: s.limit ?? null }));
  const gates = arr<Loose>(w.gates).map(normalizeGate);
  const cities = arr<City>(w.cities);
  const terrain = normalizeTerrain(w.terrain, cities);
  // a gate without a bridge id finds its bridge by the bridge's gate list
  for (const g of gates) if (!g.bridgeId) g.bridgeId = terrain.bridges.find((b) => b.gateIds.includes(g.id))?.id ?? null;
  const st = (w.stats ?? {}) as Partial<World['stats']>;
  const out: World = {
    project: normalizeProject(w.project), bounds: landBounds(w.bounds, terrain.islands),
    cities, areas, buildings, gates, shapes, roads, routes, smells,
    network: normalizeNetwork(w.network), flows: arr<Loose>(w.flows).map(normalizeFlow), terrain,
    resources: arr<Loose>(w.resources).map(normalizeResource).filter((r): r is Resource => !!r),
    traffic: arr<Loose>(w.traffic).map(normalizeTraffic).filter((t): t is Traffic => !!t),
    abstractions: arr<Loose>(w.abstractions).map(normalizeAbstraction).filter((a): a is Abstraction => !!a),
    stats: {
      files: st.files ?? buildings.length, nloc: st.nloc ?? 0, functions: st.functions ?? 0, endpoints: st.endpoints ?? 0,
      shapes: st.shapes ?? shapes.length, entities: st.entities ?? shapes.filter((s) => s.kind === 'entity').length,
      routes: st.routes ?? routes.length, overCc: st.overCc ?? 0, roads: normalizeRoadStats((st as Loose).roads),
    },
  };
  return out;
}

const ABS_KINDS: AbstractionKind[] = ['interface', 'abstract', 'protocol', 'family', 'facade'];
const ABS_ROLES: AbstractionRole[] = ['port', 'strategy', 'base'];

/** One abstraction; dropped (null) without an id or a known kind. An unknown role is a `base`. */
export function normalizeAbstraction(a: Loose): Abstraction | null {
  const kind = ABS_KINDS.find((k) => k === a.kind);
  if (typeof a.id !== 'string' || !kind) return null;
  return {
    id: a.id, name: str(a.name), kind, role: ABS_ROLES.find((r) => r === a.role) ?? 'base',
    buildingId: strOrNull(a.buildingId), path: str(a.path), line: typeof a.line === 'number' ? a.line : null,
    methods: arr<string>(a.methods).filter((m) => typeof m === 'string'),
    implementations: arr<Loose>(a.implementations).map((i) => ({ buildingId: strOrNull(i.buildingId), name: str(i.name), path: str(i.path), structural: i.structural === true })),
    users: arr<string>(a.users).filter((u) => typeof u === 'string'),
    registryBuildingId: strOrNull(a.registryBuildingId),
  };
}

/** The project block: the Storybook build (null without one) and whether this is the town after a PR. */
export function normalizeProject(v: unknown): World['project'] {
  const p = (v ?? {}) as Loose;
  const pv = p.preview as Loose | null | undefined;
  return {
    ...(p as object), key: str(p.key), name: str(p.name), ref: str(p.ref), sha: str(p.sha), scannedAt: str(p.scannedAt),
    preview: pv && typeof pv === 'object' ? { sha: strOrNull(pv.sha), builtAt: strOrNull(pv.builtAt), stale: pv.stale === true } : null,
    hypothetical: p.hypothetical === true,
    revision: typeof p.revision === 'number' && Number.isFinite(p.revision) ? p.revision : 0,
  } as World['project'];
}

/** Road statistics of the planner, or null when absent or empty. */
export function normalizeRoadStats(v: unknown): NonNullable<World['stats']['roads']> | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Loose;
  const by: Partial<Record<SegmentLevel, number>> = {};
  const l = (r.lengthByLevel ?? {}) as Loose;
  for (const k of LEVELS) if (typeof l[k] === 'number' && Number.isFinite(l[k] as number)) by[k] = l[k] as number;
  if (!Object.keys(by).length) return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { lengthByLevel: by, meanDetour: n(r.meanDetour), ...('maxDetour' in r ? { maxDetour: n(r.maxDetour) } : {}), ...('entrances' in r ? { entrances: n(r.entrances) } : {}) };
}

export function normalizeDetail(input: BuildingDetail): BuildingDetail {
  const d = normalizeBuilding(input);
  const l = d as unknown as Loose;
  d.functions = arr(l.functions);
  d.importsOut = arr(l.importsOut);
  d.importsIn = arr(l.importsIn);
  d.exports = arr(l.exports);
  d.props = arr<Loose>(l.props).map((p) => ({ name: str(p.name, '?'), type: str(p.type), optional: !!p.optional }));
  d.shapes = Array.isArray(l.shapes) ? arr(l.shapes) : [...arr<string>(l.entities), ...arr<string>(l.schemas)];
  d.endpoints = arr(l.endpoints);
  d.usedBy = arr(l.usedBy);
  d.shared = typeof l.shared === 'boolean' ? l.shared : d.usedBy.length >= 2;
  normalizeHomestead(d as unknown as Building);
  return d;
}

const STATUSES: Change['status'][] = ['added', 'modified', 'deleted', 'renamed', 'unknown'];

/** A provisional lot of a changed file; null when it is not a usable rectangle. */
export function normalizeChangeSite(v: unknown): ChangeSite | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Loose;
  const x = num(s.x, NaN), z = num(s.z, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const size = Math.min(4, Math.max(1, Math.round(num(s.size, 2)))) as ChangeSite['size'];
  const edge = size + 1.5;
  return {
    x, z, w: Math.max(1, num(s.w, edge)), d: Math.max(1, num(s.d, edge)), areaId: str(s.areaId), cityId: str(s.cityId),
    kind: KINDS.includes(s.kind as BuildingKind) ? s.kind as BuildingKind : 'other', size,
  };
}

export function normalizeChange(c: Loose): Change {
  return {
    path: str(c.path), buildingId: strOrNull(c.buildingId), status: STATUSES.includes(c.status as Change['status']) ? c.status as Change['status'] : 'unknown',
    additions: typeof c.additions === 'number' ? c.additions : null, deletions: typeof c.deletions === 'number' ? c.deletions : null,
    from: strOrNull(c.from), site: normalizeChangeSite(c.site), shapeIds: arr<string>(c.shapeIds),
    annex: isAnnexKind(c.annex) ? c.annex : null,
  };
}

/** Answer of the move endpoint; tolerates a bare area or a missing `previous`. */
export function normalizeMove(v: unknown, fallback: { x: number; z: number }): MoveResult {
  const r = (v ?? {}) as Loose;
  const a = (r.area ?? r) as Loose;
  const prev = r.previous as Loose | undefined;
  return {
    area: a as unknown as Area,
    previous: prev && typeof prev.x === 'number' && typeof prev.z === 'number' ? { x: prev.x, z: prev.z } : fallback,
  };
}

export function normalizeTurn(t: Turn): Turn {
  t.steps = arr<Turn['steps'][number]>(t.steps);
  for (const s of t.steps) s.changes = arr<Loose>(s.changes).map(normalizeChange);
  t.events = arr<TurnEvent>(t.events).map((e) => ({ ...e, shapeIds: arr(e.shapeIds) }));
  t.decisions = t.decisions ?? {};
  t.agent = normalizeAgent((t as unknown as Loose).agent);
  t.plan = normalizePlan((t as unknown as Loose).plan);
  t.after = (t as unknown as Loose).after === true;
  t.contexts = normalizeContexts((t as unknown as Loose).contexts);
  if (t.pr) t.pr = normalizePr(t.pr as unknown as Loose) as Turn['pr'];
  return t;
}

const OUTCOMES: Outcome[] = ['clean', 'rework', 'trouble'];
export const outcomeOf = (v: unknown): Outcome | null => (OUTCOMES.includes(v as Outcome) ? (v as Outcome) : null);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function normalizeAgent(v: unknown): AgentSummary | null {
  if (!v || typeof v !== 'object') return null;
  const a = v as Loose;
  return {
    outcome: outcomeOf(a.outcome) ?? 'clean', costUsd: num(a.costUsd), fixups: num(a.fixups), failedWork: num(a.failedWork),
    givenBack: num(a.givenBack), estates: num(a.estates), medianEstates: num(a.medianEstates), observations: num(a.observations),
  };
}

/** PR summaries: the agent fields are optional (older servers, scenarios). */
export function normalizePr(p: Loose): PrSummary {
  return { ...(p as unknown as PrSummary), outcome: outcomeOf(p.outcome), costUsd: numOrNull(p.costUsd), fixups: numOrNull(p.fixups), observations: num(p.observations) };
}

const pick = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
const TONES: ChangeTone[] = ['ok', 'warn', 'bad'];
const REFS: ChangeRef['t'][] = ['ev', 'b', 'a', 'ep', 'sh', 'dep'];
const intOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** What a change of one file does (the change card). Everything optional may be missing: a missing list is empty, a
 *  missing verdict is told from the status, a reason without a known ref is shown without a link. */
export function normalizeChangeDetail(v: unknown, path = ''): ChangeDetail {
  const d = (v && typeof v === 'object' ? v : {}) as Loose;
  const status = pick(d.status, STATUSES, 'unknown');
  const vd = (d.verdict && typeof d.verdict === 'object' ? d.verdict : {}) as Loose;
  const reasons: ChangeReason[] = arr<Loose>(d.reasons).filter((r) => r && typeof r === 'object' && typeof r.text === 'string' && r.text).map((r) => {
    const ref = r.ref && typeof r.ref === 'object' ? r.ref as Loose : null;
    const id = ref ? (typeof ref.id === 'number' ? String(ref.id) : str(ref.id)) : '';
    return { kind: str(r.kind, 'other'), tone: pick(r.tone, TONES, 'warn'), text: str(r.text),
      ref: ref && REFS.includes(ref.t as ChangeRef['t']) && id ? { t: ref.t as ChangeRef['t'], id } : null };
  });
  const tone = pick(vd.tone, TONES, reasons.some((r) => r.tone === 'bad') ? 'bad' : reasons.some((r) => r.tone === 'warn') ? 'warn' : 'ok');
  const diff = d.diff && typeof d.diff === 'object' ? d.diff as Loose : null;
  const tests = (d.tests && typeof d.tests === 'object' ? d.tests : {}) as Loose;
  return {
    path: str(d.path, path), from: strOrNull(d.from), status, buildingId: strOrNull(d.buildingId), annex: isAnnexKind(d.annex) ? d.annex : null,
    basis: pick(d.basis, ['diff', 'scenario', 'refactor', 'unavailable'] as const, 'unavailable'),
    note: strOrNull(d.note),
    additions: intOrNull(d.additions), deletions: intOrNull(d.deletions),
    nature: pick(d.nature, ['new', 'deleted', 'moved', 'cosmetic', 'code', 'unknown'] as const, 'unknown'),
    verdict: { text: str(vd.text) || STATUS_VERDICT[status], tone },
    reasons,
    role: strOrNull(d.role),
    functions: arr<Loose>(d.functions).filter((f) => typeof f?.name === 'string').map((f) => ({
      name: str(f.name), status: pick(f.status, ['added', 'removed', 'changed'] as const, 'changed'), line: intOrNull(f.line),
      ccBefore: intOrNull(f.ccBefore), ccAfter: intOrNull(f.ccAfter), nlocBefore: intOrNull(f.nlocBefore), nlocAfter: intOrNull(f.nlocAfter) })),
    imports: arr<Loose>(d.imports).filter((i) => typeof i?.path === 'string').map((i) => ({
      status: pick(i.status, ['added', 'removed'] as const, 'added'), path: str(i.path), buildingId: strOrNull(i.buildingId), areaId: strOrNull(i.areaId) })),
    usedBy: arr<Loose>(d.usedBy).filter((u) => typeof u?.path === 'string').map((u) => ({ path: str(u.path), buildingId: strOrNull(u.buildingId), areaId: strOrNull(u.areaId) })),
    endpoints: arr<Loose>(d.endpoints).filter((e) => typeof e?.path === 'string').map((e) => ({
      status: pick(e.status, ['added', 'removed', 'modified'] as const, 'modified'), method: str(e.method, 'GET').toUpperCase(), path: str(e.path),
      endpointId: strOrNull(e.endpointId), callers: num(e.callers) })),
    shapes: arr<Loose>(d.shapes).filter((x) => typeof x?.name === 'string').map((x) => {
      const f = (x.fields && typeof x.fields === 'object' ? x.fields : {}) as Loose;
      return { status: pick(x.status, ['added', 'removed', 'modified'] as const, 'modified'), name: str(x.name), shapeId: strOrNull(x.shapeId),
        fields: { added: arr<unknown>(f.added).filter((n): n is string => typeof n === 'string'), removed: arr<unknown>(f.removed).filter((n): n is string => typeof n === 'string') } };
    }),
    tests: { changed: arr<unknown>(tests.changed).filter((n): n is string => typeof n === 'string'), hasTests: typeof tests.hasTests === 'boolean' ? tests.hasTests : null },
    diff: diff ? {
      hunks: arr<Loose>(diff.hunks).map((h) => ({ header: str(h.header), oldStart: num(h.oldStart), newStart: num(h.newStart),
        lines: arr<unknown>(h.lines).filter((l): l is string => typeof l === 'string') })),
      truncated: diff.truncated === true,
    } : null,
  };
}

const STATUS_VERDICT: Record<Change['status'], string> = {
  added: 'Nowy plik', modified: 'Zmieniony plik', deleted: 'Usunięty plik', renamed: 'Przeniesiony plik', unknown: 'Zmieniony plik',
};
