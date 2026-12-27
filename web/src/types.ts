// Shapes of the HTTP API, exactly as in docs/contract.md. Older servers are made to conform in data/normalize.ts.

export interface Rect { x: number; z: number; w: number; d: number }

export interface ProjectSummary {
  key: string; name: string; ref: string; sha: string; hasFriday: boolean; prCount: number;
  /** when the world was last scanned (not in the contract's list, used when a server sends it) */
  scannedAt?: string;
}

export type CityRole = 'backend' | 'frontend' | 'infra' | 'other';
export interface City {
  id: string; name: string; role: CityRole; stack: string; rect: Rect;
  stats: { buildings: number; nloc: number };
}

/** A directory estate (osiedle). depth 0 = district (top-level area of a city). */
export interface Area {
  id: string; cityId: string; parentId: string | null; name: string; path: string; depth: number;
  rect: Rect;
  /** number of buildings in the whole subtree */
  buildings: number;
  /** part of the city's central quarter */
  central: boolean;
}

/** Role of a source file (docs/contract.md, table of BuildingKind). */
export type BuildingKind =
  | 'controller' | 'service' | 'repository' | 'integration' | 'job' | 'security' | 'config' | 'entry'
  | 'util' | 'page' | 'component' | 'layout' | 'hook' | 'store' | 'client' | 'infra' | 'other';
export type SizeClass = 1 | 2 | 3 | 4;
export type BuildingFlag = 'overCc' | 'big' | 'cycle' | 'layer';
export interface Building {
  id: string; cityId: string;
  /** the deepest area containing the building */
  areaId: string;
  path: string; name: string; kind: BuildingKind;
  /** size class from nloc; the footprint w, d follows it (derived from w when an older server omits it) */
  size: SizeClass;
  x: number; z: number; w: number; d: number;
  /** sent by older servers; ignored by the client (height carries no metric) */
  h?: number;
  nloc: number; functions: number; maxCc: number; churn: number;
  hasTests: boolean | null; flags: BuildingFlag[];
  /** used from two or more other estates */
  shared: boolean;
  /** other areas (deepest) whose buildings import this one */
  usedBy: string[];
}

export type Side = 'N' | 'E' | 'S' | 'W';
export interface Endpoint {
  id: string; method: string; path: string; function: string; line: number;
  request: string | null; response: string | null;
  /** ids of the buildings (frontend files) that call this endpoint */
  callers: string[];
}
export interface Gate {
  id: string; cityId: string; name: string; side: Side; x: number; z: number; width: number;
  buildingId: string; endpoints: Endpoint[];
}

export type ShapeKind = 'entity' | 'schema' | 'type';
export interface ShapeField { name: string; type: string; optional: boolean; pk: boolean; fk: string | null }
/** A data shape (database entity, DTO/schema, type declaration). It is cargo, not a building. */
export interface Shape {
  id: string; name: string; kind: ShapeKind; file: string; line: number | null;
  fields: ShapeField[];
  /** entity only: who writes / reads it */
  writers: string[]; readers: string[];
  /** every building that references the shape */
  users: string[];
}

export type RoadScope = 'area' | 'city' | 'cross-city';
/** An import: `from` imports `to`. Shown on demand as a street. */
export interface Road { id: string; from: string; to: string; scope: RoadScope; cargo: string[] }
export interface Route {
  id: string; fromBuildingId: string; gateId: string; endpointId: string; toBuildingId: string;
  /** follows network segments exactly, from the caller's door to the handler's door */
  points: [number, number][];
  /** network segment ids in order (empty from an older server) */
  segments: string[];
  cargo: { request: string | null; response: string | null };
}

// Road network (docs/contract.md, "Road network"). `NetNode` is the contract's `Node` (renamed: DOM has a Node).
export type NodeKind = 'junction' | 'gate' | 'exit' | 'entrance' | 'door';
export interface NetNode {
  id: string; x: number; z: number; kind: NodeKind; cityId: string | null;
  /** gateId (gate), areaId (entrance) or buildingId (door) */
  refId: string | null;
}
export type SegmentLevel = 'highway' | 'avenue' | 'lane' | 'drive';
export interface Segment {
  id: string; a: string; b: string; level: SegmentLevel; cityId: string | null;
  /** load: endpoint calls and imports routed over this segment */
  routes: number; imports: number;
}
export interface Network { nodes: NetNode[]; segments: Segment[] }

export type FlowFlag = 'mutual' | 'cycle' | 'cross-city' | 'upward';
/** All imports and calls between two areas (or two cities when the area ids are null), routed on avenues and highways. */
export interface Flow {
  id: string; fromAreaId: string | null; toAreaId: string | null; fromCityId: string; toCityId: string;
  imports: number; calls: number;
  /** most frequent shapes first, at most 12 */
  cargo: string[];
  points: [number, number][]; segments: string[];
  flags: FlowFlag[];
}

/** Imports routed on the network and bundled (imports between the same pair of estates share one street). */
export interface Street {
  id: string; roadIds: string[]; fromBuildingId: string | null; toBuildingId: string | null;
  fromAreaId: string | null; toAreaId: string | null;
  count: number; cargo: string[]; points: [number, number][]; segments: string[];
}
export type StreetQuery = { buildingId: string } | { areaId: string } | { shapeId: string };

export type SmellKind = 'complexity' | 'size' | 'cycle' | 'layer' | 'coupling' | 'tangle';
export interface Smell {
  id: string; kind: SmellKind; severity: 'warn' | 'bad'; title: string; detail: string;
  /** empty for a `tangle`, which is located on areas */
  buildingIds: string[];
  areaIds: string[];
  file: string; line: number | null; function: string | null;
  value: number | string | null; limit: number | string | null;
}

export interface WorldStats {
  files: number; nloc: number; functions: number; endpoints: number; shapes: number; entities: number; routes: number; overCc: number;
}
export interface World {
  project: { key: string; name: string; ref: string; sha: string; scannedAt: string };
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  cities: City[]; areas: Area[]; buildings: Building[]; gates: Gate[];
  shapes: Shape[]; roads: Road[]; routes: Route[]; smells: Smell[];
  network: Network; flows: Flow[];
  stats: WorldStats;
}

export interface RescanResult { sha: string; changed: boolean }

export interface FunctionInfo { name: string; line: number; nloc: number; cc: number }
export type ExportKind = 'component' | 'function' | 'class' | 'const' | 'type';
export interface ExportInfo { name: string; kind: ExportKind; line: number }
export interface PropInfo { name: string; type: string; optional: boolean }
export interface BuildingDetail extends Omit<Building, 'functions'> {
  functions: FunctionInfo[];
  importsOut: string[]; importsIn: string[];
  exports: ExportInfo[];
  /** props of the main exported component, or the parameters of the main exported function/class */
  props: PropInfo[];
  shapes: string[]; endpoints: string[];
}

export interface SourceExcerpt { path: string; start: number; lines: string[] }

export interface PrSummary {
  id: string; number: number | null; title: string; state: string; author: string; updatedAt: string;
  additions: number; deletions: number; files: number; findings: number;
  verdict: string | null; source: 'friday' | 'scenario';
}

export type Phase = 'build' | 'inspect' | 'result' | 'accepted';
export type Action = 'fix' | 'defer' | 'accept';
export type StepLayer = 'data' | 'logic' | 'api' | 'ui' | 'tests' | 'other';
export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
export interface Change {
  path: string; buildingId: string | null; status: ChangeStatus; additions: number | null; deletions: number | null;
  /** shapes defined in the changed file (cargo changes) */
  shapeIds: string[];
}
export interface Step { index: number; title: string; layer: StepLayer; changes: Change[] }
export type EventKind = 'bug' | 'smell' | 'architecture' | 'tests' | 'security' | 'docs' | 'other';
export type Severity = 'bad' | 'warn' | 'info';
export interface TurnEvent {
  id: string; source: 'review' | 'codemap' | 'smell' | 'scenario'; kind: EventKind; severity: Severity;
  title: string; detail: string; fix: string; file: string; line: number | null;
  buildingId: string | null; cityId: string | null;
  /** shapes defined in `file`, if any */
  shapeIds: string[];
  verdict: 'confirmed' | 'refuted' | 'unclear' | null; evidence: string | null;
}
export interface TurnSummary { fixed: number; deferred: number; accepted: number; open: number; crewsUsed: number }
export interface Turn {
  pr: PrSummary & { headSha: string; baseRef: string };
  review: { id: string; createdAt: string; verdict: string; summary: string; headSha: string } | null;
  steps: Step[];
  events: TurnEvent[];
  budget: { crews: number; avgFixupUsd: number | null };
  decisions: Record<string, Action>;
  phase: Phase;
  summary: TurnSummary;
}
