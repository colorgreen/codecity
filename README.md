# Code City

Code City shows a software project as a land of walled cities in 3D and lets you play the review of one pull request
as a turn of a game. Components are cities, the directory tree inside a component is a tree of nested estates (the
top-level ones are districts), source files are buildings, groups of API endpoints are gates in the city wall, frontend
calls are roads with carts that drive through the gates, data shapes (entities, DTO/schemas, type declarations) are the
cargo travelling on roads and streets, and review findings and code smells are notification bubbles above buildings. The binding description of
the metaphor, the HTTP API and the JSON shapes is [docs/contract.md](docs/contract.md).

The repository has two parts: `server/` (Python 3, standard library only, `lizard` optional) and `web/` (the 3D client).

## Guarantees

- **Independent.** Code City shares no code with any other tool. Everything that knows the schema of the Friday
  database is in one module, `server/codecity/friday.py`; without a `[friday]` section the app runs on scenarios only.
- **Read-only repositories.** Repositories are read only through git plumbing against the configured ref
  (`rev-parse`, `ls-tree`, `cat-file --batch`, `log`, `diff`, `show`, `merge-base`; `server/codecity/gitrepo.py` refuses
  every other subcommand). The working tree, the index and refs of a configured checkout are never touched; nothing
  is fetched into it or pushed. Only a project with `mirror = true` is fetched, into Code City's own bare mirror
  `local/mirrors/<key>.git` (`MirrorRepo`: `clone --mirror`, `fetch` only) from the checkout's origin URL; see
  "Freshness" in `docs/contract.md` for where the map comes from and how an open map refreshes itself.
- **No secrets.** Paths matching `.env*`, `certs/`, `*.key`, `*.pem`, `*.crt`, `*.psw`, `*secret*`, `*credentials*` are
  dropped from the tree listing before anything is read, and `/source` refuses them with 403.
- **Read-only Friday database.** It is opened as `file:<path>?mode=ro` with `PRAGMA query_only`; nothing is written.
- **Own state.** Layout, analysis cache and player decisions live only in Code City's SQLite file (`server.state_db`).
- **Writes to Friday only in prod mode.** With `[friday] api` and `prod_token_file` configured, the owner may switch on
  "Tryb prod": then a few confirmed actions (review answers, decisions, code map reactions and approval, a refactor
  order as a new item, a written or dictated request from "Zgłoś do Friday") are sent to Friday's own HTTP API with
  the token; never to its database. Without the configuration the switch is disabled. A discreet project sets
  `ask_friday = false`: its "Zgłoś do Friday" window only previews. See "Prod mode" in `docs/contract.md`.
- The server binds to `127.0.0.1` by default and makes no external network calls (except the calls to the configured
  Friday API in prod mode).

## Configuration

`local/config.toml` (git-ignored; relative paths are resolved against the repository root, or against `CODECITY_HOME`
when that environment variable is set, as in an installed release; the default `web_dist` is always the `web/dist`
next to the server). A commented template is [config.example.toml](config.example.toml).

```toml
[server]
host = "127.0.0.1"
port = 8791
state_db = "local/codecity.db"
# scenarios = "local/scenarios"   web_dist = "web/dist"   (defaults)

[game]
crews = 3                         # how many events may be set to "fix" in one turn

[friday]                          # optional
db = "/path/to/friday/state.db"

[[project]]
key = "shop"
name = "Shop"
repo = "/path/to/clone"
ref = "origin/main"
friday_repo = "owner/shop"        # optional: repo name in Friday's database
components = [
  { name = "api", role = "backend",  path = "api",     stack = "python" },
  { name = "ui",  role = "frontend", path = "ui/src",  stack = "node-web" },
]
# roles = [{ match = ["api/legacy/*.py"], kind = "integration" }]                # optional, first match wins
# (areas always follow the directory tree; a `districts` key of older configs is ignored)
```

A project may span several repositories: give every component its own `repo` (and `friday_repo`) instead of the
project's. See "Projects of several repositories" in `docs/contract.md`.

Hypothetical pull requests can be added as `local/scenarios/<project key>/*.json` with `{pr, steps?, events}` in the
contract's shapes (ids get the `s-` prefix). `pr.changes: [{path, status?, additions?, deletions?}]` is an optional
extra; without `steps` the steps are derived from it, or else from the files named by the events.

## Running

```sh
PYTHONPATH=server python3 -m codecity serve --config local/config.toml [--host H] [--port P]
PYTHONPATH=server python3 -m codecity scan  --config local/config.toml <project key>   # prints a summary
PYTHONPATH=server python3 -m codecity version                                       # release version, `dev` in a checkout
PYTHONPATH=server python3 -m unittest discover -s server/tests                        # tests (synthetic fixtures)
```

The server serves the JSON API under `/api/` and the built client from `web/dist` (`cd web && npm run build`); without
`web/dist` it shows a placeholder page. The world is built on the first request for a project and cached in memory per
(project, commit); the ref is re-resolved on every request, so a moved ref triggers a rescan. `world` is sent
gzip-compressed when the client accepts it.

## Install

`install.sh` installs or upgrades a release next to Friday (no sudo, no package installs; Python 3.14 from
`/usr/bin/python3`, `python3` on `PATH` or Friday's `.venv`). The payload comes from, in this order: `--zip FILE`; the
unpacked release the script sits in; `gh release download` of the latest release (or `--version V`) of
`colorgreen/codecity`, checked against its `.sha256`. `install.sh --help` lists the options.

```
<prefix>/releases/<version>/   unpacked releases (the three newest are kept)
<prefix>/current               -> releases/<version>
<prefix>/local/                config.toml, codecity.db, scenarios/, previews/ (never touched by an upgrade)
```

The prefix defaults to the one of an existing service, else `codecity/` next to the Friday directory, else
`~/codecity`. The first install writes `local/config.toml` (add your `[[project]]` sections there) or, with
`--from-local DIR`, copies the config, scenarios, previews and state database of another instance. The service is
`~/.config/systemd/user/codecity.service` (`CODECITY_HOME=<prefix>`); the installer restarts it and waits for
`/api/health`. `--no-service` prints the command to start it by hand. Host and port belong to the config; `--host` and
`--port` on an existing config go into the unit's command line. `0.0.0.0` and `::` are refused: there is no login, so
listen on loopback or a private/tailnet address.

Upgrade: run `install.sh` again. Uninstall: `systemctl --user disable --now codecity`, remove
`~/.config/systemd/user/codecity.service`, `systemctl --user daemon-reload`, remove the prefix.

## CI and releases

`.github/workflows/ci.yml` runs on pull requests, pushes to `main` and by hand: the server tests, the client checks,
tests and build, then `tools/package.sh <version>` (the zip: server, built client, `install.sh`, docs, `VERSION`) and
`tools/smoke.sh <zip>` (install with `--no-service` into a temp prefix, start, check `/api/health` and `/`). The
version is `<VERSION_BASE>.<run number>`, with `-pr<number>` on pull requests and `-dev` for manual runs off `main`.
Each run uploads the zip, its `.sha256` and `install.sh` as the artifact `codecity-<version>`; a push to `main` also
publishes them as the GitHub release `v<version>`. `ci-ok` is the summary check. Runners are GitHub-hosted unless the
repo variable `CI_RUNS_ON` names others (JSON, e.g. `["self-hosted"]`).

## How it works

**Scan.** `ls-tree` at the ref, then one `git cat-file --batch` for the blobs not yet in the cache. Each file is
analysed once per blob sha and analyser version (cached in `state_db`), in parallel processes on a cold scan. Churn is
the number of commits touching the file in the 60 days before the ref's commit (`git log`).

**Geography** (`layout.py`, persisted per project in `state_db`). Areas follow the directory tree: a directory whose
subtree has two or more buildings is an area, single-child chains collapse into one area named by the joined path
(`deep/er`), a lone file stands in its parent's area, files in the component root form the root area. An area holds
its own lots and its child areas; lots are the footprint plus 1 m, each area keeps about 25% spare lots (at least
one). The child areas and the block of own lots are placed like a graph: the one that exchanges most imports with the
others in the middle, the strongest ties side by side, the untied at the edge, with curved roads between them. Top-level areas whose buildings are mostly shared form the central quarter: at the first layout of a city they go
in the middle and the other districts in rows and columns around them (`Area.central`, never changed later). Growth
never moves anything: a new file takes a never-used lot of its directory's area, then a lot left by a deleted file,
then a new lot in free room of that area, then an annex area; two or more new files in a new directory get a new
area in free room of the nearest existing ancestor area, else an annex at the city's +Z edge (cities grow only
towards +Z, so the N, E and W walls and their gates never move). The footprint (`size` 1 to 4) comes from the lines of
code at first placement. Changing the layout model bumps `LAYOUT_VERSION`: the geography of each project is then
discarded and rebuilt once (decisions and turns are kept). Cities stand side by side with their N walls on one line
(the busiest pair next to each other); the district holding most endpoint handlers stands in the row at the N wall and
the gates are spread along the N wall in the order of their handler buildings (persisted; a later gate takes the middle
between its neighbours).

**Road network** (`network.py`, `roads.py`, rebuilt with every world, deterministic). Every island and area is a box.
Inside an area the candidate roads are the centre lines of its free ground (a ring inside the border and the middle of
each gap between neighbouring areas or buildings); on an island the avenues are routed over a mesh of the ground between
the areas. Boxes connect only through ports: an area's entrances on its border (one per side that faces a partner, two
when the partners there stand far apart), a building's door with a drive, gates, bridgeheads, ferry landings and
resources. Every dependency goes nearly its shortest way and shares the roads it can; what carries nothing is not built.
Routes, flows and streets are shortest paths (with a turn penalty) climbing the box tree and descending again, never
through an area that holds neither end; the world carries the segments with their load. Flows, their flags and `tangle`
smells: `flows.py`. The geometry rules are checked by `server/tests/netcheck.py` (also runnable against a server).

**Detectors** (heuristic, degrade gracefully; an unknown stack still gives buildings with line counts):

- Metrics: `lizard` (functions, nloc, cyclomatic complexity) when installed, otherwise `ast` for Python and a rough
  regex count for TS/JS.
- Python (`ast`): imports (relative and absolute, resolved by module suffix; function-level imports count, imports under
  `TYPE_CHECKING` do not count for cycles); FastAPI/Flask-style decorators (`@router.get`, `@app.route(methods=…)`) with
  `APIRouter(prefix=…)`/`Blueprint(url_prefix=…)` and `include_router(…, prefix=…)` chains across files; route tables
  of the form `add("GET", "/path", handler)`; Pydantic/`TypedDict`/dataclass schemas (also through own base classes);
  request schema = annotated handler parameter that is not `Depends`/`Query`/…, response = `response_model` or return
  annotation; SQLAlchemy entities (`__tablename__`, `mapped_column`/`Column`, primary and foreign keys) and tables from
  `CREATE TABLE`/`ALTER TABLE … ADD` in SQL string literals. An entity is written by a file that references it and
  calls `session.add/delete/merge…`, or whose SQL strings `INSERT`/`UPDATE`/`DELETE` its table; read otherwise.
- TS/JS (comment-stripping light parser): imports (relative, `@/`, `~/`, `src/`), calls whose first argument is a path
  literal or template (`fetch`, `api.get`, `useApi`, `useAction(b => \`/api/…\`)`, …) with the method from the callee
  name, a `method:` option or a method literal; `${base(id)}`-style path helpers defined in the same file, exported from
  an imported file or returned in an object by an imported hook are substituted. Paths are matched to endpoints segment
  by segment (`{id}` ↔ `${id}`, an optional common prefix such as `/api` added by a client wrapper). Exported
  interfaces, type aliases and enums are `type` shapes; a generic `api.get<T>()` gives the route's response cargo when the backend
  declares none.
- Java (light parser, `analyze_java.py`): imports (also static, wildcard) and types of the own package used by name, resolved
  within the component; Spring routes (`@GetMapping`, `@RequestMapping(method = …)` … with the class prefix and constants
  of the class). A controller that implements an interface generated by openapi-generator (`OrdersApi`) has its routes in
  the OpenAPI document of its module (`…/openapi/*.yml`): tag → interface, `operationId` (or path and verb) → method. A field
  of such a generated client type, or a `@FeignClient`, is a call to an endpoint of another component. `@Entity` classes
  are entities (table, `@Id`, relations); records and Lombok `@Data`/`@Value` classes that are no Spring beans are
  schemas; `repository.save/delete…` writes. Import cycles among entities and schemas only are not reported.
- RTK Query (`createApi`): the `url` of `builder.query`/`builder.mutation`, relative to the base URL, with its `method`.
- Shapes and data-only files: SQLAlchemy entities and SQL tables (`entity`), Pydantic/`TypedDict`/dataclass classes
  (`schema`), exported TS interfaces, type aliases and enums (`type`). A file whose main content is shapes (plus enums or the
  declarative base) is data-only even with methods, properties and small helpers: the code outside its shape classes
  (module-level statements, functions and other classes, without imports and the docstring; methods of shapes never
  count) must be at most 5 lines or under 25% of the file, and a file with routes stays a building. A package/barrel that only re-exports such files is not a building. Imports of it give no
  road; the importer becomes a `user` of the shapes it imports by name (followed through re-exports), or of all its
  shapes when no names are known. `Road.cargo` = shapes used by both ends; entity writers are users that write
  through the ORM session or whose SQL writes the table. `usedBy` = other deepest areas importing a building;
  `shared` = two or more.
- Prefab (`BuildingDetail`): `exports` (TS export statements, Python public functions/classes/constants) and `props`:
  for a React-style component the fields of its props type (inline, a local `interface`/`type`, or a shape it
  imports), otherwise the parameters of the main exported function or class constructor.
- Roles (`Building.kind`, one of the 17 kinds of the contract): first an explicit `roles` rule of the project
  (`match` = globs on the repo path, first rule wins, `kind` must be a contract kind); then content signals (defines
  endpoints = `controller`, entities with real logic = `repository`, a frontend file that calls
  endpoints = `client`, exports a JSX component = `component`, state libraries = `store`, `use*` exports = `hook`); then
  conventions of the file name (last word, so `order_service.py`, `OrderService.java`, `orders-page.tsx` all work) and
  of the nearest directory (`controllers/`, `services/`, `repositories/`, `jobs/`, `pages/`, `components/`, `hooks/`...);
  then imports (HTTP/SDK clients, database drivers, schedulers, crypto) and, for backend code with functions,
  `service`; everything else is `other` (empty `__init__.py`, barrels, stylesheets). Files of a component with role `infra` are `infra`. Changing rules or detectors reclassifies buildings but never moves them.
- Smells: function CC above 10, file of 400 or more lines of code (nloc, blank and comment lines excluded), import
  cycles (one per strongly connected component), a `controller` writing an entity directly (`layer`), imports between
  cities (`coupling`); smells in data-only files have empty `buildingIds`. Test files are not buildings; a building has tests when a test file imports it or is named
  after it.

**Turn.** PRs come from Friday's `items`; changed files from `git diff <merge-base> <head>` when the head commit is in
the clone, else from the squash commit `… (#N)` or merge commit `Merge pull request #N` on the ref, else from
`items.files` with status `unknown`. Events are the findings of the latest review with findings (severity
blocker → bad, major → warn, minor → info; verdicts from `finding_checks`) plus up to 12 smells located in changed
buildings or files (scenarios have only their authored events). Changes and events carry `shapeIds` of the shapes
defined in their file; a changed data-only file has no building and goes to the `data` step. `budget.avgFixupUsd` is the average `fixup` cost in `model_runs`. Rules: at most `crews` events set to
`fix`; phases go `build → inspect → result → accepted` one step at a time; decisions can change only in `build` and
`inspect`; `result` needs a decision for every event not refuted; `reset` clears decisions and returns to `build`.

## Limits

- Detection is pattern-based: paths built at runtime from variables, routers mounted dynamically, other web
  frameworks and other ORMs are not recognised; a dynamic segment may match a static one when nothing better exists.
- Entity readers/writers are per file, not per function; `layer` therefore flags an endpoint file that writes anywhere.
- Java: routes of other frameworks (JAX-RS, WebFlux routers), `RestTemplate`/`WebClient` URLs, Kotlin and OpenAPI documents in
  JSON or YAML flow style are not read; a generated client whose document names an endpoint the other component does
  not have gives no route.
- Python import resolution uses module-name suffixes; ambiguous single-name imports are skipped.
- For merged PRs without the head commit and without a recognisable merge or squash commit, statuses and line counts
  are unknown and the file list is Friday's (capped at 100 paths).
