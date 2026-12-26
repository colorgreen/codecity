// Shapes of the HTTP API, exactly as in docs/contract.md.

export interface Rect { x: number; z: number; w: number; d: number }

export interface ProjectSummary {
  key: string; name: string; ref: string; sha: string; hasFriday: boolean; prCount: number;
}

export type CityRole = 'backend' | 'frontend' | 'infra' | 'other';
export interface City {
  id: string; name: string; role: CityRole; stack: string; rect: Rect;
  stats: { buildings: number; nloc: number };
}
export interface District { id: string; cityId: string; name: string; rect: Rect }

/** Role of a source file (docs/contract.md, table of BuildingKind). */
export type BuildingKind =
  | 'controller' | 'service' | 'model' | 'schema' | 'repository' | 'integration' | 'job' | 'security' | 'config' | 'entry'
  | 'util' | 'page' | 'component' | 'layout' | 'hook' | 'store' | 'client' | 'types' | 'infra' | 'other';
/** Kinds an older server may still send; the client maps them (logic/kinds.ts). */
export type LegacyBuildingKind = 'workshop' | 'gatehouse' | 'granary' | 'stall' | 'tower' | 'hall' | 'house';
export type SizeClass = 1 | 2 | 3 | 4;
export type BuildingFlag = 'overCc' | 'big' | 'cycle' | 'layer';
export interface Building {
  id: string; cityId: string; districtId: string; path: string; name: string; kind: BuildingKind;
  /** size class from nloc; the footprint w, d follows it (derived from w when an older server omits it) */
  size: SizeClass;
  x: number; z: number; w: number; d: number;
  /** sent by older servers; ignored by the client (height carries no metric) */
  h?: number;
  nloc: number; functions: number; maxCc: number; churn: number;
  hasTests: boolean | null; flags: BuildingFlag[];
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

export interface EntityField { name: string; type: string; pk: boolean; fk: string | boolean | null }
export interface Entity {
  id: string; name: string; buildingId: string; fields: EntityField[]; writers: string[]; readers: string[];
}
export interface SchemaField { name: string; type: string; optional: boolean }
export interface Schema { id: string; name: string; buildingId: string; fields: SchemaField[] }

export type RoadScope = 'district' | 'city' | 'cross-city';
export interface Road { id: string; from: string; to: string; scope: RoadScope }
export interface Route {
  id: string; fromBuildingId: string; gateId: string; endpointId: string; toBuildingId: string;
  points: [number, number][];
  cargo: { request: string | null; response: string | null };
}

export type SmellKind = 'complexity' | 'size' | 'cycle' | 'layer' | 'coupling';
export interface Smell {
  id: string; kind: SmellKind; severity: 'warn' | 'bad'; title: string; detail: string;
  buildingIds: string[]; file: string; line: number | null; function: string | null;
  value: number | string | null; limit: number | string | null;
}

export interface WorldStats {
  files: number; nloc: number; functions: number; endpoints: number; entities: number; routes: number; overCc: number;
}
export interface World {
  project: { key: string; name: string; ref: string; sha: string; scannedAt: string };
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  cities: City[]; districts: District[]; buildings: Building[]; gates: Gate[];
  entities: Entity[]; schemas: Schema[]; roads: Road[]; routes: Route[]; smells: Smell[];
  stats: WorldStats;
}

export interface FunctionInfo { name: string; line: number; nloc: number; cc: number }
export interface BuildingDetail extends Omit<Building, 'functions'> {
  functions: FunctionInfo[];
  importsOut: string[]; importsIn: string[]; entities: string[]; schemas: string[]; endpoints: string[];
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
}
export interface Step { index: number; title: string; layer: StepLayer; changes: Change[] }
export type EventKind = 'bug' | 'smell' | 'architecture' | 'tests' | 'security' | 'docs' | 'other';
export type Severity = 'bad' | 'warn' | 'info';
export interface TurnEvent {
  id: string; source: 'review' | 'codemap' | 'smell' | 'scenario'; kind: EventKind; severity: Severity;
  title: string; detail: string; fix: string; file: string; line: number | null;
  buildingId: string | null; cityId: string | null;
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
