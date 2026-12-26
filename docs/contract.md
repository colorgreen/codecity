# Code City: contract between server and web client

Code City shows a software project as a land of walled cities you can fly around in 3D, and lets you play the review of
one pull request as a turn of a game. It is a standalone application: it shares no code with Friday. It reads
repositories through read-only git commands and reads Friday's SQLite database read-only through one adapter module.

## Metaphor

| In the code | In the world |
|---|---|
| project (application) | the land |
| component (backend, frontend, infra) | a walled city |
| directory group inside a component | a district of the city |
| source file | a building: its model shows the role of the file (factory, church, granary...), its overall size shows the size of the file; height carries no metric |
| group of API endpoints (one router / path prefix) | a gate in the city wall; each endpoint is a wicket of that gate |
| request / response schema of an endpoint | cargo of the carts driving through the gate |
| call from a frontend file to an endpoint | a road from that building, out of its city, through the gate to the handler building, with carts |
| database entity (ORM model) | a granary |
| import between files | a street (shown on demand) |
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
components = [{name, role, path, stack}]`, optional `districts = [{city, name, match = ["glob", ...]}]` (first match wins;
default districts = directory groups chosen so a city has roughly 4 to 14 districts).

## Coordinates

Ground is the XZ plane, Y is up, units are abstract "metres". Rectangles are `{x, z, w, d}` with `(x, z)` the minimum
corner. The server computes every position; the client only renders. **Geography is stable**: positions are persisted in
`state_db` per project. A new file gets a free lot in its district; nothing that already exists ever moves; a deleted
file leaves an empty lot; a full district gets an annex at the city edge; cities are placed once. A rescan after new
commits must not move any existing building (covered by a test).

Gate geometry. `side` is the wall the gate stands in: `N` is the minimum-z wall (`z = city.rect.z`), `S` the maximum-z
wall, `W` the minimum-x wall (`x = city.rect.x`), `E` the maximum-x wall. `gate.x`/`gate.z` is the centre of the opening
and lies exactly on that wall line; `width` is the opening along the wall. A route polyline passes through the point
`(gate.x, gate.z)` exactly. Where a route crosses another city's wall away from a gate (a frontend city has no gates) one
of its points lies exactly on that wall line; the client cuts a small opening (postern) there.

## HTTP API (JSON, camelCase, UTF-8)

| Method and path | Result |
|---|---|
| `GET /api/health` | `{ok, version}` |
| `GET /api/projects` | `[{key, name, ref, sha, hasFriday, prCount}]` |
| `GET /api/projects/{key}/world` | `World` |
| `GET /api/projects/{key}/building?id=` | `BuildingDetail` |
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
  cities:    [City], districts: [District], buildings: [Building], gates: [Gate],
  entities:  [Entity], schemas: [Schema], roads: [Road], routes: [Route], smells: [Smell],
  stats: {files, nloc, functions, endpoints, entities, routes, overCc}
}
City      {id, name, role: "backend"|"frontend"|"infra"|"other", stack, rect, stats: {buildings, nloc}}
District  {id, cityId, name, rect}
Building  {id, cityId, districtId, path, name,
           kind: BuildingKind,               // role of the file, see the table below
           size: 1|2|3|4,                    // size class from nloc; the footprint w,d follows it
           x, z, w, d,                       // x,z = minimum corner. (`h` may still be sent; clients ignore it)
           nloc, functions, maxCc, churn,    // churn = commits touching the file in the last 60 days before ref
           hasTests: bool|null, flags: ["overCc"|"big"|"cycle"|"layer"]}
Gate      {id, cityId, name, side: "N"|"E"|"S"|"W", x, z, width, buildingId,   // buildingId = file with the handlers
           endpoints: [{id, method, path, function, line, request: schemaId|null, response: schemaId|null,
                       callers: [buildingId]}]}   // buildings (frontend files) calling this endpoint; count = length
Entity    {id, name, buildingId, fields: [{name, type, pk, fk: string|null}]   // fk = "table.column" target or null, writers: [buildingId], readers: [buildingId]}
Schema    {id, name, buildingId, fields: [{name, type, optional}]}
Road      {id, from: buildingId, to: buildingId, scope: "district"|"city"|"cross-city"}        // imports
Route     {id, fromBuildingId, gateId, endpointId, toBuildingId, points: [[x, z], ...],
           cargo: {request: schemaId|null, response: schemaId|null}}
Smell     {id, kind: "complexity"|"size"|"cycle"|"layer"|"coupling", severity: "warn"|"bad",
           title, detail, buildingIds: [id], file, line: int|null, function: string|null, value, limit}
BuildingDetail = Building + {functions: [{name, line, nloc, cc}], importsOut: [buildingId], importsIn: [buildingId],
                             entities: [entityId], schemas: [schemaId], endpoints: [endpointId]}
```

`BuildingKind` is the role of the file. The client draws one procedural model per kind and scales it uniformly to the
footprint, so a bigger file is a bigger building of the same shape; height never encodes a metric. Test files are not
buildings: they only set `hasTests` on the file they cover.

| kind | file role | model (Polish name in the UI) |
|---|---|---|
| `controller` | defines API endpoints / request handlers | komora celna: stone customs house with an arch and a flag |
| `service` | business logic | manufaktura: factory hall with a sawtooth roof and a chimney |
| `model` | database entities (ORM models, table definitions) | spichlerz: round granary with a cone roof |
| `schema` | data-transfer shapes only (DTOs, request/response schemas) | skład skrzyń: open shed stacked with crates |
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
| `types` | type declarations only | biblioteka: library |
| `infra` | deployment and operations files | studnia: well |
| `other` | anything unclassified | dom: plain house |

Classification is heuristic, in this order: explicit `roles = [{match = ["glob"], kind = "..."}]` in the project config;
content signals (defines endpoints, entities, only schemas, calls endpoints, exports a JSX component, only types);
path and name conventions (`controllers/`, `api/`, `routes/`, `services/`, `models/`, `schemas/`, `repositories/`,
`db/`, `jobs/`, `scheduler/`, `utils/`, `lib/`, `hooks/`, `use*.ts`, `pages/`, `*-page.*`, `components/`, `store/`,
`context`, `layouts/`, `App.*`, `main.*`, `*Controller`, `*Service`, `*Repository`, ...); otherwise `other`.

Detection is heuristic and must degrade gracefully (an unknown stack still yields buildings with metrics). Minimum
detectors: Python (`ast`): imports, FastAPI/Flask-style route decorators with router prefixes, Pydantic/dataclass
schemas, SQLAlchemy entities; TypeScript/JavaScript (regex or light parsing): imports, `fetch`/axios/wrapper calls with
string or template-literal paths matched to backend endpoints (`{id}` vs `${id}`), exported interfaces/types as schemas.
Metrics come from `lizard` when installed (functions, nloc, cyclomatic complexity), with a simple line-count fallback.
Smell limits: function CC above 10, file above 400 lines, import cycles, a gatehouse writing an entity directly
(`layer`), a new or existing import crossing cities (`coupling`).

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
                  additions: int|null, deletions: int|null}]}
Event {id, source: "review"|"codemap"|"smell"|"scenario",
       kind: "bug"|"smell"|"architecture"|"tests"|"security"|"docs"|"other",
       severity: "bad"|"warn"|"info", title, detail, fix, file, line: int|null,
       buildingId: id|null, cityId: id|null,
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
