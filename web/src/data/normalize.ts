// Make whatever a server sends conform to the current contract, in place. A server that is mid-change may omit the
// new optional parts (areas, shapes, cargo, shared, props...) or still send the old ones (districts, entities,
// schemas, data-only building kinds): nothing missing may crash the client.
import type { AgentSummary, Outcome, PrSummary, Area, Building, BuildingDetail, Change, Flow, FlowFlag, NetNode, Network, Rect, Road, Segment, SegmentLevel, Shape, ShapeField, Smell, Street, Turn, TurnEvent, World } from '../types';
import { normalizeBuilding } from '../logic/kinds';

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

const LEVELS: SegmentLevel[] = ['highway', 'avenue', 'lane', 'drive'];
const NODE_KINDS: NetNode['kind'][] = ['junction', 'gate', 'exit', 'entrance', 'door'];
const FLAGS: FlowFlag[] = ['mutual', 'cycle', 'cross-city', 'upward'];

/** The road network; a world without one (older server) gets an empty network. Segments with unknown nodes are dropped. */
export function normalizeNetwork(v: unknown): Network {
  const raw = (v ?? {}) as Loose;
  const nodes: NetNode[] = arr<Loose>(raw.nodes).filter((n) => typeof n?.x === 'number' && typeof n?.z === 'number').map((n) => ({
    id: str(n.id), x: n.x as number, z: n.z as number,
    kind: NODE_KINDS.includes(n.kind as NetNode['kind']) ? n.kind as NetNode['kind'] : 'junction',
    cityId: strOrNull(n.cityId), refId: strOrNull(n.refId),
  }));
  const ids = new Set(nodes.map((n) => n.id));
  const segments: Segment[] = arr<Loose>(raw.segments).map((s) => ({
    id: str(s.id), a: str(s.a), b: str(s.b),
    level: LEVELS.includes(s.level as SegmentLevel) ? s.level as SegmentLevel : 'lane',
    cityId: strOrNull(s.cityId), routes: num(s.routes), imports: num(s.imports),
  })).filter((s) => s.id && ids.has(s.a) && ids.has(s.b) && s.a !== s.b);
  return { nodes, segments };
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
    }));
  }
  const districts = arr<Loose>(w.districts);
  if (districts.length) {
    return districts.map((d) => ({
      id: str(d.id), cityId: str(d.cityId), parentId: null, name: str(d.name, str(d.id)), path: str(d.name), depth: 0,
      rect: d.rect as Rect, buildings: buildings.filter((b) => (b as unknown as Loose).districtId === d.id).length, central: false,
    }));
  }
  return cities.map((c) => ({
    id: 'city-area:' + c.id, cityId: c.id, parentId: null, name: c.name, path: '', depth: 0,
    rect: { ...c.rect }, buildings: buildings.filter((b) => b.cityId === c.id).length, central: false,
  }));
}

export function normalizeWorld(input: World): World {
  const w = input as unknown as Loose;
  const buildings = arr<Building>(w.buildings);
  for (const b of buildings) {
    normalizeBuilding(b);
    const lb = b as unknown as Loose;
    b.flags = arr(lb.flags);
    b.usedBy = arr<string>(lb.usedBy);
    b.shared = typeof lb.shared === 'boolean' ? lb.shared : b.usedBy.length >= 2;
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
  const gates = arr<World['gates'][number]>(w.gates);
  for (const g of gates) g.endpoints = arr(g.endpoints).map((e) => ({ ...(e as object), callers: arr((e as Loose).callers) })) as typeof g.endpoints;
  const st = (w.stats ?? {}) as Partial<World['stats']>;
  const out: World = {
    project: { key: '', name: '', ref: '', sha: '', scannedAt: '', ...(w.project as object) } as World['project'], bounds: w.bounds as World['bounds'],
    cities: arr(w.cities), areas, buildings, gates, shapes, roads, routes, smells,
    network: normalizeNetwork(w.network), flows: arr<Loose>(w.flows).map(normalizeFlow),
    stats: {
      files: st.files ?? buildings.length, nloc: st.nloc ?? 0, functions: st.functions ?? 0, endpoints: st.endpoints ?? 0,
      shapes: st.shapes ?? shapes.length, entities: st.entities ?? shapes.filter((s) => s.kind === 'entity').length,
      routes: st.routes ?? routes.length, overCc: st.overCc ?? 0,
    },
  };
  return out;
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
  return d;
}

export function normalizeTurn(t: Turn): Turn {
  t.steps = arr<Turn['steps'][number]>(t.steps);
  for (const s of t.steps) s.changes = arr<Change>(s.changes).map((c) => ({ ...c, shapeIds: arr(c.shapeIds) }));
  t.events = arr<TurnEvent>(t.events).map((e) => ({ ...e, shapeIds: arr(e.shapeIds) }));
  t.decisions = t.decisions ?? {};
  t.agent = normalizeAgent((t as unknown as Loose).agent);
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
