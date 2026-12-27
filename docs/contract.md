# Code City: contract between server and web client

Code City shows a software project as a land of walled cities you can fly around in 3D, and lets you play the review of
one pull request as a turn of a game. It is a standalone application: it shares no code with Friday. It reads
repositories through read-only git commands and reads Friday's SQLite database read-only through one adapter module.

## Metaphor

| In the code | In the world |
|---|---|
| project (application) | the land |
| component (backend, frontend, infra) | a walled city |
| directory tree inside a component | nested neighbourhoods: every directory is an estate (osiedle) made of its sub-estates and its own buildings; small estates build bigger ones, the top-level ones are the districts |
| source file | a building: its model shows the role of the file (factory, church, windmill...), its overall size shows the size of the file; height carries no metric |
| group of API endpoints (one router / path prefix) | a gate in the city wall; each endpoint is a wicket of that gate |
| request / response schema of an endpoint | cargo of the carts driving through the gate |
| call from a frontend file to an endpoint | a road from that building, out of its city, through the gate to the handler building, with carts |
| data shape (database entity, DTO/schema, type declaration) | cargo, not a building: it travels on roads and streets; clicking a road lists the shapes carried and their fields |
| file used from two or more estates | a shared building: still exactly one building, standing in the central quarter of its city, with spokes to every estate that uses it |
| inside of a file (props, exports, functions, usages) | the prefab view, entered from the bottom bar of the selected building |
| import between files | a street (shown on demand), carrying the data shapes both ends use |
| pull request | a construction site: scaffolding on changed buildings |
| review finding, code smell, architecture violation | a clickable notification bubble above the building |

## Hard rules

- Repositories are read only with git plumbing against a ref (`git ls-tree`, `git cat-file --batch`, `git show <ref>:<path>`,
  `git log`, `git diff <a> <b>`). Never fetch, checkout, switch, stash, write or read the working tree.
- Never read or serve files matching `.env*`, `certs/`, `*.key`, `*.pem`, `*.crt`, `*.psw`, `*secret*`, `*credentials*`.
- Friday's database is opened with `file:<path>?mode=ro`. No writes, no schema changes, ever.
- Player decisions are stored only in Code City's own SQLite file (`server.state_db`). They do not reach Friday.
- No project-specific data in tracked files: tests use synthetic fixtures; real paths live in `local/` (git-ignored).
- The server binds to `127.0.0.1` unless told otherwise. No external network calls at runtime. UI texts are in Polish.

## Configuration (`local/config.toml`)

`[server] host, port, state_db` · `[friday] db` (optional) · `[[project]] key, name, repo, ref, friday_repo (optional),
components = [{name, role, path, stack}]`, optional `roles = [{match = ["glob", ...], kind}]`. Areas always follow the
directory tree (no configuration).

## Coordinates

Ground is the XZ plane, Y is up, units are abstract "metres". Rectangles are `{x, z, w, d}` with `(x, z)` the minimum
corner. The server computes every position; the client only renders. **Geography is stable**: positions are persisted in
`state_db` per project. Areas are nested rectangles following the directory tree: an area lies inside its parent's
rectangle and gets its own rectangle, with spare room, when first seen. A new file gets a free lot in its directory's
area; a new subdirectory gets free room in its parent, or an annex at the city edge when the parent is full; a deleted
file leaves an empty lot; nothing that already exists ever moves; cities are placed once. A rescan after new commits
must not move any existing building or area (covered by a test). Changing the layout model itself (a new layout
version) rebuilds the geography once.

Areas. A directory forms an area when its subtree holds at least two buildings; chains of single-child directories
collapse into one area named by the joined path; a lone file sits in its parent's area. Areas are packed densely (lanes
between sibling areas, buildings covering roughly a third or more of their area's ground) so building shapes read from
the overview. Each city has a **central quarter**: top-level areas whose buildings are mostly shared (used from two or
more other estates) are placed in the middle of the city, the other areas around them.

Gate geometry. `side` is the wall the gate stands in: `N` is the minimum-z wall (`z = city.rect.z`), `S` the maximum-z
wall, `W` the minimum-x wall (`x = city.rect.x`), `E` the maximum-x wall. `gate.x`/`gate.z` is the centre of the opening
and lies exactly on that wall line; `width` is the opening along the wall.

### Road network

Purpose: the roads exist so that flows can be read at a glance and bad architecture stands out. They form one planned
network, like streets in a city builder, not one line per call.

- **Levels.** `highway`: outside the walls, between cities. `avenue`: inside a city, in the lanes between top-level areas
  and along the inside of the wall. `lane`: inside an estate, between its sub-areas and rows of buildings. `drive`: the
  short stub from a lane to one building's door.
- **Rules.** Segments are axis-aligned. They cross or join only at nodes. They never pass through a building footprint.
  They never cut across an area: a segment lies in the free ground between areas, and enters an area only through that
  area's entrance (a node on its border) to reach something inside it. Highways never overlap a city rectangle. Parallel
  segments keep a clear distance; calls that share a stretch share the same segments instead of running side by side.
- **Cities are arranged for the flows.** Cities stand side by side, south of one common highway trunk; their north
  walls share a line. Every gate and every exit is in the north wall, facing the trunk. A city has at most one exit node per wall
  (a postern on its wall line). Gates are ordered along their wall in the same order as their handler buildings stand
  behind it, and handler buildings stand in the area nearest that wall, so the stubs from gates to handlers do not
  cross. A trunk highway runs parallel to a gate wall with one short spur per gate (a comb), never a fan of diagonals.
- **Routes ride the network.** `Route.points` follows network segments exactly, from the caller's door to the handler's
  door through the exit node and the gate node; `Route.segments` lists the segment ids in order. Each segment carries
  its load (`routes`, `imports`) so the client can draw busy roads wider.
- **Streets on demand.** Imports (`Road`) carry no geometry in the world. `GET .../streets` returns them routed on the
  same network and bundled (imports between the same pair of estates share one street).
- **Flows.** `World.flows` aggregates all imports and calls between areas (between sibling top-level areas of a city and
  between cities), routed on avenues and highways, with flags that mark suspicious architecture.

## HTTP API (JSON, camelCase, UTF-8)

| Method and path | Result |
|---|---|
| `GET /api/health` | `{ok, version}` |
| `GET /api/projects` | `[{key, name, ref, sha, hasFriday, prCount}]` |
| `GET /api/projects/{key}/world` | `World` |
| `GET /api/projects/{key}/building?id=` | `BuildingDetail` |
| `GET /api/projects/{key}/streets?buildingId=` or `?areaId=` or `?shapeId=` | `[Street]`: the imports of that building or estate (both directions), or every import carrying that shape, routed and bundled |
| `GET /api/projects/{key}/source?path=&line=&context=` | `{path, start, lines: [string]}` (tracked, non-sensitive files only) |
| `GET /api/projects/{key}/prs?limit=&withFindings=1` | `[PrSummary]`, newest first |
| `GET /api/projects/{key}/prs/{prId}/turn` | `Turn` |
| `POST /api/projects/{key}/prs/{prId}/decisions` body `{eventId, action}` | `Turn` (`action`: `fix`, `defer`, `accept` or `null` to clear) |
| `POST /api/projects/{key}/prs/{prId}/phase` body `{phase}` | `Turn` |
| `POST /api/projects/{key}/prs/{prId}/reset` | `Turn` |
| `POST /api/projects/{key}/rescan` | `{sha, changed}` |

Errors: `{error: {code, message}}` with a 4xx/5xx status. Everything else (`/`, assets) serves the built web client from
`web/dist`.

### World

```
World {
  project: {key, name, ref, sha, scannedAt},
  bounds: {minX, minZ, maxX, maxZ},
  cities:    [City], areas: [Area], buildings: [Building], gates: [Gate],
  shapes:    [Shape], roads: [Road], routes: [Route], smells: [Smell],
  network:   {nodes: [Node], segments: [Segment]}, flows: [Flow],
  stats: {files, nloc, functions, endpoints, shapes, entities, routes, overCc}
}
City      {id, name, role: "backend"|"frontend"|"infra"|"other", stack, rect, stats: {buildings, nloc}}
Area      {id, cityId, parentId: id|null, name, path, depth,      // depth 0 = district (top-level area of a city)
           rect, buildings,                                       // buildings = count in the whole subtree
           central: bool}                                         // part of the city's central quarter
Building  {id, cityId, areaId, path, name,                        // areaId = the deepest area containing it
           kind: BuildingKind,               // role of the file, see the table below
           size: 1|2|3|4,                    // size class from nloc; the footprint w,d follows it
           x, z, w, d,                       // x,z = minimum corner. (`h` may still be sent; clients ignore it)
           nloc, functions, maxCc, churn,    // churn = commits touching the file in the last 60 days before ref
           hasTests: bool|null, flags: ["overCc"|"big"|"cycle"|"layer"],
           shared: bool, usedBy: [areaId]}   // usedBy = other areas (deepest) whose buildings import it; shared = 2+
Gate      {id, cityId, name, side: "N"|"E"|"S"|"W", x, z, width, buildingId,   // buildingId = file with the handlers
           endpoints: [{id, method, path, function, line, request: shapeId|null, response: shapeId|null,
                       callers: [buildingId]}]}   // buildings (frontend files) calling this endpoint; count = length
Shape     {id, name, kind: "entity"|"schema"|"type", file, line,   // a data shape; it has no building
           fields: [{name, type, optional, pk, fk: string|null}],  // fk = "table.column" target or null
           writers: [buildingId], readers: [buildingId],           // entity only: who writes / reads it
           users: [buildingId]}                                    // every building that references the shape
Road      {id, from: buildingId, to: buildingId, scope: "area"|"city"|"cross-city",   // an import
           cargo: [shapeId]}                                       // shapes referenced by both ends (may be empty)
Node      {id, x, z, kind: "junction"|"gate"|"exit"|"entrance"|"door", cityId: id|null,
           refId: id|null}                   // gateId, areaId (entrance) or buildingId (door)
Segment   {id, a: nodeId, b: nodeId, level: "highway"|"avenue"|"lane"|"drive", cityId: id|null,
           routes: int, imports: int}        // load: endpoint calls and imports routed over this segment
Flow      {id, fromAreaId: id|null, toAreaId: id|null, fromCityId, toCityId,   // area ids null for a city-to-city flow
           imports: int, calls: int, cargo: [shapeId],                 // most frequent shapes first, at most 12
           points: [[x, z], ...], segments: [segmentId],
           flags: ["mutual"|"cycle"|"cross-city"|"upward"]}
Street    {id, roadIds: [roadId], fromBuildingId: id|null, toBuildingId: id|null, fromAreaId, toAreaId,
           count: int, cargo: [shapeId], points: [[x, z], ...], segments: [segmentId]}
Route     {id, fromBuildingId, gateId, endpointId, toBuildingId, points: [[x, z], ...], segments: [segmentId],
           cargo: {request: shapeId|null, response: shapeId|null}}
Smell     {id, kind: "complexity"|"size"|"cycle"|"layer"|"coupling"|"tangle", severity: "warn"|"bad",
           title, detail, buildingIds: [id], areaIds: [id], file, line: int|null, function: string|null, value, limit}
BuildingDetail = Building + {functions: [{name, line, nloc, cc}], importsOut: [buildingId], importsIn: [buildingId],
                             exports: [{name, kind: "component"|"function"|"class"|"const"|"type", line}],
                             props: [{name, type, optional}],      // props of the main exported component, or the
                                                                   // parameters of the main exported function/class
                             shapes: [shapeId],   // every shape the file references: defined in it or imported
                             endpoints: [endpointId]}
```

`BuildingKind` is the role of the file. The client draws one procedural model per kind and scales it uniformly to the
footprint, so a bigger file is a bigger building of the same shape; height never encodes a metric. Test files are not
buildings: they only set `hasTests` on the file they cover.

| kind | file role | model (Polish name in the UI) |
|---|---|---|
| `controller` | defines API endpoints / request handlers | komora celna: stone customs house with an arch and a flag |
| `service` | business logic | manufaktura: factory hall with a sawtooth roof and a chimney |
| `repository` | database access, queries, migrations helpers | magazyn: long warehouse with a barrel roof |
| `integration` | client of an external system (HTTP/SDK clients, parsers of external formats) | latarnia: lighthouse |
| `job` | scheduler, background jobs, workers, CLI tasks | młyn: windmill |
| `security` | auth, permissions, crypto | strażnica: watchtower with battlements |
| `config` | settings, constants, dependency wiring | ratusz: town hall with a clock |
| `entry` | application entry point of a component | zamek: castle keep |
| `util` | helpers, formatters, shared small functions | szopa: tool shed |
| `page` | frontend screen / route | gospoda: inn with a signboard |
| `component` | frontend UI component | kram: market stall with an awning |
| `layout` | frontend app shell, layouts, providers | kościół: church with a tower |
| `hook` | frontend hook / composable | kuźnia: smithy with a small chimney |
| `store` | frontend state (stores, contexts, reducers) | skarbiec: squat vault with a dome |
| `client` | frontend API layer (files that call endpoints) | wozownia: cart depot, carts leave from here |
| `infra` | deployment and operations files | studnia: well |
| `other` | anything unclassified | dom: plain house |

Classification is heuristic, in this order: explicit `roles = [{match = ["glob"], kind = "..."}]` in the project config;
content signals (defines endpoints, entities, only schemas, calls endpoints, exports a JSX component, only types);
path and name conventions (`controllers/`, `api/`, `routes/`, `services/`, `models/`, `schemas/`, `repositories/`,
`db/`, `jobs/`, `scheduler/`, `utils/`, `lib/`, `hooks/`, `use*.ts`, `pages/`, `*-page.*`, `components/`, `store/`,
`context`, `layouts/`, `App.*`, `main.*`, `*Controller`, `*Service`, `*Repository`, ...); otherwise `other`.

Data-only files are **not buildings**: a file that only defines database entities, DTO/schema classes or type
declarations contributes `Shape`s (cargo) and nothing else. A file that defines shapes and also holds real logic stays
a building under its other role, and its shapes are still cargo. Imports of a data-only file do not become roads; they
make the importing building a `user` of the shapes it imports.

Detection is heuristic and must degrade gracefully (an unknown stack still yields buildings with metrics). Minimum
detectors: Python (`ast`): imports, FastAPI/Flask-style route decorators with router prefixes, Pydantic/dataclass
schemas, SQLAlchemy entities; TypeScript/JavaScript (regex or light parsing): imports, `fetch`/axios/wrapper calls with
string or template-literal paths matched to backend endpoints (`{id}` vs `${id}`), exported interfaces/types as schemas.
Metrics come from `lizard` when installed (functions, nloc, cyclomatic complexity), with a simple line-count fallback.
Smell limits: function CC above 10, file above 400 lines, import cycles, a `controller` writing an entity directly
(`layer`), a new or existing import crossing cities (`coupling`), two estates that import each other or a cycle of
estates (`tangle`, located on the areas through `areaIds`).

Flow flags: `mutual` = imports run in both directions between the two areas; `cycle` = the flow closes a cycle of three or more areas (it runs against the dominant direction of that cycle; the
imports to cut are these); `cross-city` = an import (not an endpoint call) between cities; `upward` = a lower layer importing a
higher one (for example logic importing an API handler, or a shared/central area importing a feature area).

### Pull requests and the turn

```
PrSummary {id, number: int|null, title, state, author, updatedAt, additions, deletions, files, findings,
           verdict: string|null, source: "friday"|"scenario"}
Turn {
  pr: PrSummary + {headSha, baseRef},
  review: {id, createdAt, verdict, summary, headSha} | null,     // the review the events come from
  steps:  [Step],                                               // construction replay, foundations first
  events: [Event],
  budget: {crews: int, avgFixupUsd: number|null},                // avgFixupUsd = real average from Friday's model_runs
  decisions: {eventId: "fix"|"defer"|"accept"},
  phase: "build"|"inspect"|"result"|"accepted",
  summary: {fixed, deferred, accepted, open, crewsUsed}
}
Step  {index, title, layer: "data"|"logic"|"api"|"ui"|"tests"|"other",
       changes: [{path, buildingId: id|null, status: "added"|"modified"|"deleted"|"renamed"|"unknown",
                  additions: int|null, deletions: int|null,
                  shapeIds: [shapeId]}]}                           // shapes defined in the changed file (cargo changes)
Event {id, source: "review"|"codemap"|"smell"|"scenario",
       kind: "bug"|"smell"|"architecture"|"tests"|"security"|"docs"|"other",
       severity: "bad"|"warn"|"info", title, detail, fix, file, line: int|null,
       buildingId: id|null, cityId: id|null, shapeIds: [shapeId],     // shapes defined in `file`, if any
       verdict: "confirmed"|"refuted"|"unclear"|null, evidence: string|null}
```

Sources. `friday`: PRs from `items` (kind `pr`, repo = `friday_repo`); changed files from `items.files` and, when the
commits exist in the clone, from `git diff`/`git show --name-status --numstat`; events from the latest row of `reviews`
for that PR that has findings, joined with `finding_checks` verdicts; `smell` events are the world's smells located in
buildings the PR changes. `scenario`: JSON files `local/scenarios/<project key>/*.json` holding `{pr, steps?, events}`
in the shapes above (ids prefixed `s-`), for hypothetical pull requests; steps are derived when omitted. A scenario has exactly its authored events (no `smell` events are added).

Rules of the turn (enforced by the server). At most `budget.crews` events may be set to `fix` (default 3, configurable).
`phase` moves `build → inspect → result → accepted`; moving to `result` requires a decision for every event whose
verdict is not `refuted`. `reset` clears decisions and returns to `build`. Decisions can change only in `build` and `inspect`. Errors of the turn
(409): `crew_limit`, `undecided`, `phase_locked`, `phase_order`; the client shows its own Polish text per code.
