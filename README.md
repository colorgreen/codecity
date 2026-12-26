# Code City

Code City shows a software project as a land of walled cities in 3D and lets you play the review of one pull request
as a turn of a game. Components are cities, directory groups are districts, source files are buildings, groups of API
endpoints are gates in the city wall, frontend calls are roads with carts that drive through the gates, ORM entities are
granaries, and review findings and code smells are notification bubbles above buildings. The binding description of
the metaphor, the HTTP API and the JSON shapes is [docs/contract.md](docs/contract.md).

The repository has two parts: `server/` (Python 3, standard library only, `lizard` optional) and `web/` (the 3D client).

## Guarantees

- **Independent.** Code City shares no code with any other tool. Everything that knows the schema of the Friday
  database is in one module, `server/codecity/friday.py`; without a `[friday]` section the app runs on scenarios only.
- **Read-only repositories.** Repositories are read only through git plumbing against the configured ref
  (`rev-parse`, `ls-tree`, `cat-file --batch`, `log`, `diff`, `show`, `merge-base`; `server/codecity/gitrepo.py` refuses
  every other subcommand). The working tree, the index and refs are never touched; nothing is fetched or pushed.
- **No secrets.** Paths matching `.env*`, `certs/`, `*.key`, `*.pem`, `*.crt`, `*.psw`, `*secret*`, `*credentials*` are
  dropped from the tree listing before anything is read, and `/source` refuses them with 403.
- **Read-only Friday database.** It is opened as `file:<path>?mode=ro` with `PRAGMA query_only`; nothing is written.
- **Own state.** Layout, analysis cache and player decisions live only in Code City's SQLite file (`server.state_db`).
- The server binds to `127.0.0.1` by default and makes no external network calls.

## Configuration

`local/config.toml` (git-ignored; relative paths are resolved against the repository root):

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
# districts = [{ city = "api", name = "Płatności", match = ["payments/**"] }]   # optional, first match wins
# roles = [{ match = ["api/legacy/*.py"], kind = "integration" }]                # optional, first match wins
```

Hypothetical pull requests can be added as `local/scenarios/<project key>/*.json` with `{pr, steps?, events}` in the
contract's shapes (ids get the `s-` prefix). `pr.changes: [{path, status?, additions?, deletions?}]` is an optional
extra; without `steps` the steps are derived from it, or else from the files named by the events.

## Running

```sh
PYTHONPATH=server python3 -m codecity serve --config local/config.toml [--host H] [--port P]
PYTHONPATH=server python3 -m codecity scan  --config local/config.toml <project key>   # prints a summary
PYTHONPATH=server python3 -m unittest discover -s server/tests                        # tests (synthetic fixtures)
```

The server serves the JSON API under `/api/` and the built client from `web/dist` (`cd web && npm run build`); without
`web/dist` it shows a placeholder page. The world is built on the first request for a project and cached in memory per
(project, commit); the ref is re-resolved on every request, so a moved ref triggers a rescan. `world` is sent
gzip-compressed when the client accepts it.

## How it works

**Scan.** `ls-tree` at the ref, then one `git cat-file --batch` for the blobs not yet in the cache. Each file is
analysed once per blob sha and analyser version (cached in `state_db`), in parallel processes on a cold scan. Churn is
the number of commits touching the file in the 60 days before the ref's commit (`git log`).

**Geography.** Each city gets a fixed rectangle when first seen; cities stand side by side along X with a road gap.
Districts are directory groups (split until a city has about 4 to 14 districts, the rest merged into "inne") or the
configured globs; each district is created with about 50% spare lots. A new file takes a never-used lot in its
district, then a lot left by a deleted file, then an annex district in a reserved band at the city's +Z edge (the city
grows only towards +Z, so the N, E and W walls never move). The footprint comes from the file's size at first
placement and never changes; `size` (1 to 4) is that footprint class. Height carries no metric. Gates get a persisted slot on the wall facing the cities that
call them (N when there are no callers yet). Routes are polylines: caller, street, own wall, road between the cities,
gate, street, handler.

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
  interfaces and object types are schemas; a generic `api.get<T>()` gives the route's response cargo when the backend
  declares none.
- Roles (`Building.kind`, one of the 20 kinds of the contract): first an explicit `roles` rule of the project
  (`match` = globs on the repo path, first rule wins, `kind` must be a contract kind); then content signals (defines
  endpoints = `controller`, entities = `model`, only schemas = `schema`, only types = `types`, a frontend file that calls
  endpoints = `client`, exports a JSX component = `component`, state libraries = `store`, `use*` exports = `hook`); then
  conventions of the file name (last word, so `order_service.py`, `OrderService.java`, `orders-page.tsx` all work) and
  of the nearest directory (`controllers/`, `services/`, `repositories/`, `jobs/`, `pages/`, `components/`, `hooks/`...);
  then imports (HTTP/SDK clients, database drivers, schedulers, crypto) and, for backend code with functions,
  `service`; everything else is `other` (empty `__init__.py`, barrels, stylesheets). Files of a component with role `infra` are `infra`. Changing rules or detectors reclassifies buildings but never moves them.
- Smells: function CC above 10, file of 400 or more lines of code (nloc, blank and comment lines excluded), import
  cycles (one per strongly connected component), a `controller` writing an entity directly (`layer`), imports between
  cities (`coupling`). Test files are not buildings; a building has tests when a test file imports it or is named
  after it.

**Turn.** PRs come from Friday's `items`; changed files from `git diff <merge-base> <head>` when the head commit is in
the clone, else from the squash commit `… (#N)` or merge commit `Merge pull request #N` on the ref, else from
`items.files` with status `unknown`. Events are the findings of the latest review with findings (severity
blocker → bad, major → warn, minor → info; verdicts from `finding_checks`) plus up to 12 smells located in changed
buildings (scenarios have only their authored events). `budget.avgFixupUsd` is the average `fixup` cost in `model_runs`. Rules: at most `crews` events set to
`fix`; phases go `build → inspect → result → accepted` one step at a time; decisions can change only in `build` and
`inspect`; `result` needs a decision for every event not refuted; `reset` clears decisions and returns to `build`.

## Limits

- Detection is pattern-based: paths built at runtime from variables, routers mounted dynamically, other web
  frameworks and other ORMs are not recognised; a dynamic segment may match a static one when nothing better exists.
- Entity readers/writers are per file, not per function; `layer` therefore flags an endpoint file that writes anywhere.
- Python import resolution uses module-name suffixes; ambiguous single-name imports are skipped.
- For merged PRs without the head commit and without a recognisable merge or squash commit, statuses and line counts
  are unknown and the file list is Friday's (capped at 100 paths).
