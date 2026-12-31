// Shapes of the HTTP API, exactly as in docs/contract.md. Older servers are made to conform in data/normalize.ts.

export interface Rect { x: number; z: number; w: number; d: number }

export interface ProjectSummary {
  key: string; name: string; ref: string; sha: string; hasFriday: boolean; prCount: number;
  /** freshness revision (docs/contract.md "Freshness"); absent from older servers */
  revision?: number;
  /** when the world was last scanned (not in the contract's list, used when a server sends it) */
  scannedAt?: string;
  /** "Zgłoś do Friday" may send for this project (`ask_friday`, false for discreet projects); absent from older servers */
  askFriday?: boolean;
  /** refactor assessments may be ordered from Friday (missing from an older server: no) */
  assess?: boolean;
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
  /** part of the island's central quarter */
  central: boolean;
  /** placed by hand (move); false from an older server */
  moved: boolean;
  /** how the estate meets the rest (docs/contract.md, "Boundaries"); null from an older server: drawn as an open estate */
  boundary?: Boundary | null;
}

/** How an estate meets the rest of the town, counted over its whole subtree. */
export interface Boundary {
  buildings: number; gates: number; endpoints: number;
  /** its buildings imported from outside the estate */
  entrances: string[];
  /** imports from outside into it (wiring of `entry` buildings not counted) */
  inbound: { imports: number; areas: number };
  /** imports from it to the outside */
  outbound: { imports: number; areas: number };
  /** imports inside it */
  internal: number;
  /** a bounded context: at most one entrance and one gate, at least two buildings */
  sealed: boolean;
}

/** Satellite files of a homestead (docs/contract.md, "Homesteads"). */
export type AnnexKind = 'stories' | 'tests' | 'styles' | 'fixtures' | 'docs' | 'index';
export interface Annex {
  kind: AnnexKind; path: string; nloc: number;
  /** stories: number of stories, tests: number of test cases, when known */
  count: number | null;
  /** its plot inside the homestead's footprint */
  x: number; z: number; w: number; d: number;
}
export interface StoryRef { id: string; name: string }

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
  /** footprint of the whole homestead (house and annexes), minimum corner */
  x: number; z: number; w: number; d: number;
  /** where the main building's model stands (the footprint when it has no annexes); filled by normalize */
  house: Rect;
  /** satellite files (stories, tests, styles...); [] when none */
  annexes: Annex[];
  /** stories of this component in the project's Storybook; null when none */
  preview: { stories: StoryRef[] } | null;
  /** sent by older servers; ignored by the client (height carries no metric) */
  h?: number;
  nloc: number; functions: number; maxCc: number; churn: number;
  hasTests: boolean | null; flags: BuildingFlag[];
  /** used from two or more other estates */
  shared: boolean;
  /** other areas (deepest) whose buildings import this one */
  usedBy: string[];
}

export interface Endpoint {
  id: string; method: string; path: string; function: string; line: number;
  request: string | null; response: string | null;
  /** ids of the buildings (frontend files) that call this endpoint */
  callers: string[];
}
/** A toll house at the backend end of its bridge: `x, z` is the house, `angle` the direction it faces (towards the
 * bridge), in radians from +X towards +Z; `width` is the opening for the road. */
export interface Gate {
  id: string; cityId: string; name: string; x: number; z: number; angle: number; width: number;
  /** its bridge (or pier); null from an older server */
  bridgeId: string | null;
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
export type NodeKind = 'junction' | 'gate' | 'bridgehead' | 'entrance' | 'door' | 'resource';
export interface NetNode {
  id: string; x: number; z: number; kind: NodeKind; cityId: string | null;
  /** gateId (gate), bridgeId (bridgehead: the far end of a bridge), areaId (entrance) or buildingId (door) */
  refId: string | null;
}
/** bridge: over the river (and piers); ferry: over water between islands (imports); avenue: on an island between the
 * top-level areas; lane: inside an area; drive: the stub to one building's door */
export type SegmentLevel = 'bridge' | 'ferry' | 'avenue' | 'lane' | 'drive';
export interface Segment {
  id: string; a: string; b: string; level: SegmentLevel; cityId: string | null;
  /** the area whose lanes it belongs to (null: outside the areas; undefined from an older server) */
  areaId?: string | null;
  /** from node a to node b, smoothed; two points when straight (filled from the nodes for an older server) */
  points: [number, number][];
  /** load: endpoint calls and imports routed over this segment */
  routes: number; imports: number;
}
export interface Network { nodes: NetNode[]; segments: Segment[] }

export type FlowFlag = 'mutual' | 'cycle' | 'cross-city' | 'upward';
/** All imports and calls between two areas (or two cities when the area ids are null), routed on avenues, bridges and ferries. */
export interface Flow {
  id: string; fromAreaId: string | null; toAreaId: string | null; fromCityId: string; toCityId: string;
  imports: number; calls: number;
  /** most frequent shapes first, at most 12 */
  cargo: string[];
  points: [number, number][]; segments: string[];
  flags: FlowFlag[];
  /** the opposite direction, when it exists (newer servers) */
  reverse?: { flowId: string; imports: number } | null;
  /** imports that come from the application's entry file (composition root); not counted for flags (0 when absent) */
  wiring: number;
}

/** Imports routed on the network and bundled (imports between the same pair of estates share one street). */
export interface Street {
  id: string; roadIds: string[]; fromBuildingId: string | null; toBuildingId: string | null;
  fromAreaId: string | null; toAreaId: string | null;
  count: number; cargo: string[]; points: [number, number][]; segments: string[];
}
export type StreetQuery = { buildingId: string } | { areaId: string } | { shapeId: string } | { prId: string };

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
  /** what the road planner built (newer servers): metres of road per level and the traffic-weighted detour */
  roads?: { lengthByLevel: Partial<Record<SegmentLevel, number>>; meanDetour: number | null; maxDetour?: number | null; entrances?: number | null } | null;
}

export type TrafficKind = 'request' | 'response' | 'write' | 'read';
/** Live numbers from telemetry; null until a telemetry source (OTLP) is connected. */
export interface TrafficMeasured { perMinute: number | null; p95Ms: number | null; errorRate: number | null }
/**
 * Data in motion, read from the code (docs/contract.md, "Two maps of one town"): a request from the calling estate
 * over the bridge to the handler's estate and its response back; a write from an estate to a resource and a read from
 * the resource to an estate. `count` is the number of places in the code, never volume.
 */
export interface Traffic {
  id: string; kind: TrafficKind;
  /** top-level areas; null on the resource side */
  fromAreaId: string | null; toAreaId: string | null;
  resourceId: string | null; bridgeId: string | null;
  fromCityId: string; toCityId: string;
  count: number;
  /** request/response schemas, or the entities written / read */
  cargo: string[];
  /** in the direction the data travels */
  points: [number, number][]; segments: string[];
  measured: TrafficMeasured | null;
}

export type PlanStatus = 'added' | 'removed' | 'modified';
export type PlanFlag = 'mutual' | 'cycle' | 'upward' | 'cross-city' | 'forbidden';
export interface PlanDependency {
  status: PlanStatus; fromAreaId: string; toAreaId: string; fromCityId: string; toCityId: string;
  importsBefore: number; importsAfter: number; flowId: string | null; flags: PlanFlag[];
  examples: { from: string; to: string }[];
  points: [number, number][]; segments: string[];
}
export interface PlanEndpoint {
  status: PlanStatus; method: string; path: string; gateId: string | null; bridgeId: string | null; buildingId: string | null;
  /** that schema changes */
  request: boolean; response: boolean;
}
export interface PlanResource {
  status: 'added' | 'removed'; resourceId: string | null; kind: ResourceKind; name: string; areaId: string; buildingId: string | null;
  flags: 'bypass'[]; points: [number, number][]; segments: string[];
}
/** What a PR changes in the plan of the town (dependencies, contracts, resources). */
export interface PlanChanges {
  basis: 'diff' | 'scenario' | 'refactor' | 'unavailable';
  /** Polish, shown when unavailable or partial */
  note: string | null;
  dependencies: PlanDependency[]; endpoints: PlanEndpoint[]; resources: PlanResource[];
}
/** One island per component: a closed, smooth coastline (counter-clockwise seen from above). */
export interface Island { id: string; cityId: string; outline: [number, number][] }
/** The river: a smooth centreline through the whole land, upstream first. */
export interface River { points: [number, number][]; width: number }
/** An API contract: a bridge from the backend island over the river (toCityId null: a pier nobody calls). */
export interface Bridge {
  id: string; name: string; gateIds: string[]; fromCityId: string; toCityId: string | null;
  /** from the backend bridgehead to the far end */
  points: [number, number][]; width: number; routes: number;
  /** its network segment (null when the server sent none) */
  segmentId: string | null;
}
export interface Terrain { islands: Island[]; river: River | null; bridges: Bridge[] }
/** An external resource the code integrates with (docs/contract.md, "Resources"). */
export type ResourceKind = 'database' | 'files' | 'cache' | 'queue' | 'mail' | 'external' | 'storage';
export interface ResourceLink {
  areaId: string; buildings: number; reads: number; writes: number;
  points: [number, number][]; segments: string[];
  /** `bypass`: a building of the API or UI layer uses the resource directly */
  flags: 'bypass'[];
}
export interface Resource {
  id: string; cityId: string; kind: ResourceKind; name: string; tech: string | null;
  x: number; z: number; w: number; d: number;
  readers: string[]; writers: string[]; users: string[];
  shapes: string[];
  evidence: { buildingId: string; line: number | null; what: string }[];
  links: ResourceLink[];
}

/** The project's Storybook build (docs/contract.md, "Previews"). */
export interface PreviewBuild { sha: string | null; builtAt: string | null; stale: boolean }
export interface World {
  project: {
    key: string; name: string; ref: string; sha: string; scannedAt: string;
    /** null when the project has no Storybook build */
    preview: PreviewBuild | null;
    /** true for the town after a pull request (`.../prs/{prId}/world`) */
    hypothetical: boolean;
    /** the freshness revision this world was built at (docs/contract.md "Freshness"); 0 from older servers */
    revision?: number;
    /** what the planner could not do in a hypothetical world (Polish), e.g. a split estate that had to grow */
    warnings?: string[];
  };
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  cities: City[]; areas: Area[]; buildings: Building[]; gates: Gate[];
  shapes: Shape[]; roads: Road[]; routes: Route[]; smells: Smell[];
  network: Network; flows: Flow[];
  terrain: Terrain;
  /** databases, file storage, outside systems...: where the raw materials come from (empty from an older server) */
  resources: Resource[];
  /** data in motion (empty from an older server) */
  traffic: Traffic[];
  /** interfaces, strategies and ports (docs/contract.md "Abstractions"); empty from an older server */
  abstractions: Abstraction[];
  stats: WorldStats;
}

export type AbstractionKind = 'interface' | 'abstract' | 'protocol' | 'family' | 'facade';
export type AbstractionRole = 'port' | 'strategy' | 'base';
export interface AbstractionImpl { buildingId: string | null; name: string; path: string; structural: boolean }
/** An abstraction the code depends on instead of a concrete file (docs/contract.md "Abstractions"). */
export interface Abstraction {
  id: string; name: string; kind: AbstractionKind; role: AbstractionRole;
  /** where it is declared; null: a file that is no building (a TS file of types only) */
  buildingId: string | null; path: string; line: number | null;
  methods: string[];
  implementations: AbstractionImpl[];
  /** buildings importing it (never its implementations) */
  users: string[];
  /** the file that picks an implementation at runtime */
  registryBuildingId: string | null;
}

/** Answer of `POST .../areas/{areaId}/move`. */
export interface MoveResult { area: Area; previous: { x: number; z: number } }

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
  /** how the agents fared (null without framework data or for scenarios) */
  outcome?: Outcome | null; costUsd?: number | null; fixups?: number | null;
  /** agent observations in the turn */
  observations?: number;
}
export type Outcome = 'clean' | 'rework' | 'trouble';
export type PrSort = 'new' | 'trouble';

export type Phase = 'build' | 'inspect' | 'result' | 'accepted';
export type Action = 'fix' | 'defer' | 'accept';
export type StepLayer = 'data' | 'logic' | 'api' | 'ui' | 'tests' | 'other';
export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'unknown';
/** A provisional lot for a changed file with no building at the ref (never persisted). */
export interface ChangeSite { x: number; z: number; w: number; d: number; areaId: string; cityId: string; kind: BuildingKind; size: SizeClass }
export interface Change {
  path: string; buildingId: string | null; status: ChangeStatus; additions: number | null; deletions: number | null;
  /** renamed: the old path */
  from: string | null;
  /** where a file with no building stands (for a rename: the other end, when it lies in another area) */
  site: ChangeSite | null;
  /** shapes defined in the changed file (cargo changes) */
  shapeIds: string[];
  /** the change is in this annex of the building (a satellite file); null for the main file */
  annex?: AnnexKind | null;
}
export interface Step { index: number; title: string; layer: StepLayer; changes: Change[] }

// What a change of one file does in a PR (docs/contract.md, "What a change does (the change card)").
export type ChangeBasis = 'diff' | 'scenario' | 'refactor' | 'unavailable';
export type ChangeNature = 'new' | 'deleted' | 'moved' | 'cosmetic' | 'code' | 'unknown';
export type ChangeTone = 'ok' | 'warn' | 'bad';
/** What a reason points at: event, building, area, endpoint, shape, or a plan dependency (its index in `Turn.plan.dependencies`). */
export interface ChangeRef { t: 'ev' | 'b' | 'a' | 'ep' | 'sh' | 'dep'; id: string }
export interface ChangeReason { kind: string; tone: ChangeTone; text: string; ref: ChangeRef | null }
export interface ChangeFunction {
  name: string; status: 'added' | 'removed' | 'changed'; line: number | null;
  ccBefore: number | null; ccAfter: number | null; nlocBefore: number | null; nlocAfter: number | null;
}
export interface ChangeImport { status: 'added' | 'removed'; path: string; buildingId: string | null; areaId: string | null }
export interface ChangeEndpoint { status: 'added' | 'removed' | 'modified'; method: string; path: string; endpointId: string | null; callers: number }
export interface ChangeShape { status: 'added' | 'removed' | 'modified'; name: string; shapeId: string | null; fields: { added: string[]; removed: string[] } }
export interface DiffHunk { header: string; oldStart: number; newStart: number; lines: string[] }
export interface ChangeDetail {
  path: string; from: string | null; status: ChangeStatus; buildingId: string | null; annex: AnnexKind | null;
  basis: ChangeBasis;
  /** Polish, when the basis is not "diff" or the diff is partial */
  note: string | null;
  additions: number | null; deletions: number | null;
  nature: ChangeNature;
  verdict: { text: string; tone: ChangeTone };
  /** every signal found, worst first (the card shows three) */
  reasons: ChangeReason[];
  /** the file's role in this PR from Friday's code map */
  role: string | null;
  functions: ChangeFunction[];
  imports: ChangeImport[];
  /** the files that import this one after the PR (tests left out) */
  usedBy: { path: string; buildingId: string | null; areaId: string | null }[];
  endpoints: ChangeEndpoint[];
  shapes: ChangeShape[];
  tests: { changed: string[]; hasTests: boolean | null };
  diff: { hunks: DiffHunk[]; truncated: boolean } | null;
}
export type EventKind = 'bug' | 'smell' | 'architecture' | 'tests' | 'security' | 'docs' | 'other';
export type Severity = 'bad' | 'warn' | 'info';
export interface TurnEvent {
  /** `agent` = an observation of how the agent worked: no decision, never blocks acceptance */
  id: string; source: 'review' | 'codemap' | 'smell' | 'scenario' | 'agent'; kind: EventKind | AgentKind; severity: Severity;
  title: string; detail: string; fix: string; file: string; line: number | null;
  buildingId: string | null; cityId: string | null;
  /** shapes defined in `file`, if any */
  shapeIds: string[];
  verdict: 'confirmed' | 'refuted' | 'unclear' | null; evidence: string | null;
  /** `codemap` events: the code map and its finding in Friday, and the reaction Friday already has (prod mode) */
  codeMap?: { id: number; finding: string; headSha: string; sent: string | null; draft: string | null };
}
export type AgentKind = 'given-back' | 'tests-touched' | 'rework' | 'scattered' | 'lookalike' | 'costly' | 'flagged-flow';
/** What the framework's records say about how the change was made. */
export interface AgentSummary {
  outcome: Outcome; costUsd: number; fixups: number; failedWork: number; givenBack: number;
  estates: number; medianEstates: number; observations: number;
}
export interface TurnSummary { fixed: number; deferred: number; accepted: number; open: number; crewsUsed: number }
export interface Turn {
  pr: PrSummary & { headSha: string; baseRef: string };
  review: { id: string; createdAt: string; verdict: string; summary: string; headSha: string } | null;
  steps: Step[];
  events: TurnEvent[];
  budget: { crews: number; avgFixupUsd: number | null };
  /** what the PR changes in the plan; null from an older server */
  plan: PlanChanges | null;
  decisions: Record<string, Action>;
  phase: Phase;
  summary: TurnSummary;
  /** null for scenarios and without framework data */
  agent: AgentSummary | null;
  /** the town after the PR can be fetched (`.../prs/{prId}/world`); false from an older server */
  after: boolean;
  /** estates whose boundary the PR changes, new estates first (at most 8) */
  contexts: Context[];
}
/** An estate whose boundary a PR changes. Ids are of the current world and of the world after the PR. */
export interface Context {
  path: string; name: string; status: 'added' | 'removed' | 'changed';
  areaIdBefore: string | null; areaIdAfter: string | null;
  before: Boundary | null; after: Boundary | null;
}

// Owner's view (docs/contract.md, "Owner's view: attention, decisions, agents"). Not part of the world: it changes
// with framework data, not with the commit.
export type AttentionLevel = 'critical' | 'bad' | 'watch' | 'ok';
/** Parts of an estate's score, each 0..1 (percentile among the ranked estates). */
export interface ScoreParts { churn: number; complexity: number; tangle: number; findings: number; rework: number; attention: number }
export interface AreaRaw {
  nloc: number; buildings: number; changedLines: number; relChurn: number; overCc: number; bigFiles: number; tangles: number;
  flaggedFlows: number; findingsConfirmed: number; findingsOpen: number; prs: number; fixups: number; failedWork: number;
  revertedFiles: number; riskEvents: number; costUsd: number; ownerDecisions: number; autoDecisions: number;
  /** optional ratios (newer servers) */
  reworkPerPr?: number; questionsPerPr?: number; findingsPerKloc?: number;
}
export interface AreaInsight {
  areaId: string; score: number; level: AttentionLevel; parts: ScoreParts; raw: AreaRaw;
  /** at most 3 plain Polish sentences, strongest part first */
  reasons: string[];
  smellIds: string[]; flowIds: string[];
  /** PRs of the window that touched the estate, newest first */
  prIds: string[];
}
export type SiteStatus = 'waiting-owner' | 'ci-failing' | 'conflict' | 'fixing' | 'in-review' | 'ready' | 'open';
/** An open PR: a construction site that stands right now. */
export interface Site {
  prId: string; number: number | null; title: string; status: SiteStatus; ciState: string | null;
  /** link to the failed CI job (or the PR's checks page on GitHub) while CI is red; null otherwise */
  ciUrl: string | null; draft: boolean; updatedAt: string;
  areaIds: string[]; buildingIds: string[]; newFiles: number; files: number; costUsd: number; fixups: number; decisionIds: string[];
  /** somebody else's PR (or a question whether to take over its branch): on the map only with the layer "Cudze" */
  foreign: boolean;
}
export interface DecisionOption { key: string; label: string }
/** An open question waiting for the owner (answered in the framework, not here). */
export interface OwnerDecision {
  id: string; kind: string; question: string; summary: string; options: DecisionOption[]; recommendation: string | null;
  createdAt: string; ageHours: number | null; prNumber: number | null; prId: string | null;
  /** ranked-estate ids only (may be empty) */
  areaIds: string[]; buildingIds: string[];
  /** decisions about an issue without a PR are located only at city level */
  cityIds: string[];
  /** about somebody else's work, e.g. taking over a branch: shown only with the layer "Cudze" */
  foreign: boolean;
}
export type StopKind = 'decision' | 'site' | 'critical-area' | 'flow' | 'agent-trouble' | 'spot-check';
export type StopAction = 'open-decision' | 'open-turn' | 'order-refactor' | 'allow-flow' | 'forbid-flow' | 'look';
export interface Stop {
  id: string; kind: StopKind; title: string; reason: string;
  areaId: string | null; buildingId: string | null; flowId: string | null; prId: string | null; decisionId: string | null;
  actions: StopAction[]; rating: 'useful' | 'noise' | null;
}
export interface InsightTotals {
  costUsd: number; prs: number; fixups: number; failedWork: number; ownerDecisions: number; autoDecisions: number;
  medianDecisionHours: number | null;
}
export interface Insights {
  generatedAt: string; days: number; hasFriday: boolean; sha: string;
  areas: AreaInsight[];
  /** most critical first, levels critical and bad only, at most 12 */
  ranking: string[];
  sites: Site[];
  decisions: OwnerDecision[];
  tour: Stop[];
  totals: InsightTotals;
  tourStats: { rated: number; useful: number };
}
/** One refactor order for a whole estate, built from a template; the owner copies it, nothing is sent. */
export interface IssueDraft { title: string; body: string; type: string; components: string[]; areaId: string; files: string[] }

/** The owner's standing decision about a flow between two areas (the land-use plan). */
export interface FlowRule { id: string; fromAreaId: string; toAreaId: string; verdict: 'allow' | 'forbid'; note: string; createdAt: string }
export interface Plan {
  rules: FlowRule[];
  /** existing flows the owner forbade: the violations */
  forbidden: string[];
  /** flagged flows without a rule */
  undecided: string[];
}
/** PRs by outcome (exact counts from the server; absent from an older server) */
export type OutcomeCounts = Record<Outcome, number>;
export interface ChronicleArea { areaId: string; files: number; prs: number; outcome: Outcome; outcomes?: OutcomeCounts }
export interface ChronicleTop { prId: string; number: number | null; title: string; costUsd: number; fixups: number; outcome: Outcome }
export interface ChronicleWeek {
  start: string; prs: number; costUsd: number; fixups: number; failedWork: number;
  /** the week's PRs by outcome, summing to `prs` (newer servers) */
  outcomes?: OutcomeCounts;
  areas: ChronicleArea[];
  /** touched that week, at most 150 */
  buildingIds: string[];
  /** at most 5, costliest first */
  top: ChronicleTop[];
}
export interface Chronicle { weeks: ChronicleWeek[] }
