# Code City: contract between server and web client

Code City shows a software project as a land of islands with towns on them you can fly around in 3D, and lets you play the review of
one pull request as a turn of a game. It is a standalone application: it shares no code with Friday. It reads
repositories through read-only git commands and reads Friday's SQLite database read-only through one adapter module.
Only in prod mode, switched on by the owner with a token, does it ask Friday to carry out some of his actions, through
Friday's own HTTP API (see "Prod mode: actions executed by Friday").

## Metaphor

| In the code | In the world |
|---|---|
| project (application) | the land |
| component (backend, frontend, infra) | an island with a town on it; frontends and backends lie on opposite banks of the river |
| directory tree inside a component | nested neighbourhoods: every directory is an estate (osiedle) made of its sub-estates and its own buildings; small estates build bigger ones, the top-level ones are the districts |
| source file | a building: its model shows the role of the file (factory, church, windmill...), its overall size shows the size of the file; height carries no metric |
| group of API endpoints (one router / path prefix) | a bridge over the river with a toll house (gate) at its backend end; each endpoint is a wicket of that gate |
| request / response schema of an endpoint | cargo of the carts driving over the bridge |
| call from a frontend file to an endpoint | a road from that building, across the bridge and through the gate to the handler building, with carts |
| data shape (database entity, DTO/schema, type declaration) | cargo, not a building: it travels on roads and streets; clicking a road lists the shapes carried and their fields |
| file used from two or more estates | a shared building: still exactly one building, standing in the central quarter of its city, with spokes to every estate that uses it |
| a file with its satellite files of the same name (stories, tests, styles, fixtures, docs) | a homestead (zagroda): ONE building with annexes on its lot: a garden for the stories, a watchtower for the tests, and so on; the satellites are not buildings, and a directory that holds just one homestead is not an estate |
| an estate nothing outside reaches into except through one entrance and one gate | a walled estate (osiedle za murem): a bounded context; open estates have no wall |
| the look of a UI component (its Storybook stories) | the preview in the building's card |
| inside of a file (props, exports, functions, usages) | the prefab view, entered from the bottom bar of the selected building |
| import between files | a dependency: a connection (przyłącze) between the two buildings, shown on demand along the streets; the data shapes both ends use are listed as shared shapes, not as traffic |
| external resource the code integrates with (database, file system, cache, queue, mail, an outside system such as a payment or tax API, a model, a CLI tool) | a resource site on the island that uses it: a mine for a database, a quarry for the file system, a harbour with a ship for an outside system; tracks lead from it to the estates that use it |
| pull request | a construction site: changed buildings are coloured by what happens to them (blue = modified, green = new, red = removed, yellow = renamed or moved) |
| review finding, code smell, architecture violation | a clickable notification bubble above the building |

The town is drawn like a quiet town plan with simple models on it, in earth colours ("sage and sand", the owner's choice
of 2026-12-30 over a stronger and a monochrome palette): sand islands, grey-green water, light roads, slab bridges, one
static sun shadow map; no greenery. Colour on the ground is zoning only: every district has its own muted sage, sand or
clay tint (`web/src/logic/zones.ts`: eight zones, chosen by the path so a new directory does not recolour the others),
its estates the same hue, lighter; a district that only wraps three or more estates (`src`) is neutral and gives each
its own zone. Each kind of building keeps its silhouette, a muted roof in its kind's colour and walls with a hint of it.
A lens, "Krytyczność" or a PR's review turns the zoning down to a hint, so their colours read. Signals stand above the
map as badges: gold = a decision waits, red and orange = a problem, blue = work in progress, pink = somebody else's.

The window: warm white cards on sand with sage as the one accent; each layer has its own muted colour on its button
(orange, violet, teal, pink). Dark mode is a neutral graphite window and map without zones.

## Hard rules

- Repositories are read only with git plumbing against a ref (`git ls-tree`, `git cat-file --batch`, `git show <ref>:<path>`,
  `git log`, `git diff <a> <b>`). Never fetch into a configured checkout, checkout, switch, stash, write or read the
  working tree.
- Code City fetches only into its own bare mirrors under `local/mirrors/` (`mirror = true`, see "Freshness"), read-only
  towards the remote (the configured checkout's `origin` URL); configured checkouts stay untouched.
- Never read or serve files matching `.env*`, `certs/`, `*.key`, `*.pem`, `*.crt`, `*.psw`, `*secret*`, `*credentials*`.
- Friday's database is opened with `file:<path>?mode=ro`. No writes, no schema changes, ever.
- Player decisions are stored only in Code City's own SQLite file (`server.state_db`). They do not reach Friday, except
  in prod mode: Code City writes to Friday only through Friday's HTTP API (`[friday] api`, the API Friday's own GUI
  uses), only in prod mode and only with the prod token; never into Friday's database (see "Prod mode").
- One exception to "only in prod mode": with `[friday] assess = true` a refactor assessment may be ordered without prod
  mode (it costs model money, changes no repository and writes nothing to GitHub); see "Refactor assessments". A second one:
  with `[friday] orders = true` the owner may turn a finding of a file into an issue or a fix, each after a confirmation;
  see "Findings of a file". Code City itself never calls a model.
- No project-specific data in tracked files: tests use synthetic fixtures; real paths live in `local/` (git-ignored).
- The server binds to `127.0.0.1` unless told otherwise. No external network calls at runtime, except the fetch of an
  own mirror from its origin and the calls to the configured Friday API (prod mode, refactor assessments). UI texts are in Polish.

## Configuration (`local/config.toml`)

`[server] host, port, state_db, watch_seconds (default 30, 0 = off), fetch_minutes (default 10)` · `[friday] db`
(optional), `api`, `prod_token_file`, `gui_url` (optional, prod mode, see "Prod mode"), `assess`
(default false, needs `api`, see "Refactor assessments"), `orders` (default false, needs `api`, see "Findings of a file") · `[[project]] key, name, repo,
ref, friday_repo (optional), friday_app (optional, prod mode), prod (default true; false: prod mode is never available for the project),
ask_friday (default true, see "Zgłoś do Friday"), mirror (default
false, see "Freshness"), mirror_url (optional),
components = [{name, role, path, stack}]`, optional `roles = [{match = ["glob", ...], kind}]`, optional `preview = "dir"` (a
static Storybook build of the project, see Previews). A project of several repositories has `repo` and `friday_repo` in
every component instead (see "Projects of several repositories"). Areas always follow the
directory tree (no configuration). Relative paths resolve against the app root (the directory holding `server/` and
`web/`), or against env `CODECITY_HOME` when it is set; the default `web_dist` is always `<app root>/web/dist`.

### Projects of several repositories

With `components = [{name, role, path, stack, repo, friday_repo?}]` and no `repo`/`friday_repo` of the project, every
component is a repository of its own (all components or none; `path` is then a directory inside it, default all of it).

- **Paths.** Each repository is mounted at its component's name: everywhere in the API a file is `<name>/<path>`.
- **Commits.** `World.project.sha` is a *snapshot*: the hash of the commits of `ref` in all the repositories. It changes
  when any of them moves. The snapshots handed out are kept in `local/snapshots/<key>.json`, so `changes?since=` works
  after a restart. Churn has one window for all, ending at the newest commit.
- **Friday.** PRs, reviews, code maps, costs and decisions of all the `friday_repo`s are put together. A PR is known by its
  number alone, so the numbers must be unique across the repositories, as they are in an Azure DevOps organization
  (merges named `Merged PR <n>: ...` are recognized); of two equal ones the first component's is shown. `upstream` of
  `/revision` is a repository whose head the clone has not got yet, else the newest synced one.
- **Read-only for now.** `prod`, `ask_friday` and `mirror` are off and cannot be switched on: orders, assessments and
  requests need one repository to go to.

## Coordinates

Ground is the XZ plane, Y is up, units are abstract "metres". Rectangles are `{x, z, w, d}` with `(x, z)` the minimum
corner; polylines and outlines are `[[x, z], ...]`. The server computes every position; the client only renders.
**Geography is stable**: positions are persisted in `state_db` per project. A rescan after new commits must not move
any existing building, area, island coast point that still has land behind it, or bridge (covered by a test); roads
may be re-routed locally. A new file gets a free lot in its directory's area; a new subdirectory gets free room in its
parent, or new ground next to it (the island grows there); a deleted file leaves an empty lot. Changing the layout
model itself (a new layout version) rebuilds the geography once, including manual moves.

### The land: islands, the river, bridges (layout version 9)

- **Sea and islands.** The land lies in a sea. Every component is one **island** with an organic, smooth coastline
  that follows the built-up ground with a green margin (`COAST_MARGIN`); it is not a rectangle and has no wall.
- **The river.** A meandering river (a smooth centreline with a width) runs through the land. Islands of role
  `backend` lie on one bank, islands of role `frontend` on the other, facing each other; their riverside coasts follow
  the river so that it reads as a river, not as open sea. With several islands on a bank, a new island is placed
  opposite the ones it exchanges calls with, as near as its row allows. Islands of other roles lie downstream or off the coast,
  never between a frontend and its backend.
- **Bridges are the API contracts.** A call from a frontend file to an endpoint crosses the river on a bridge. One
  bridge carries one gate (one router / path prefix); when a pair of islands would get more than `MAX_BRIDGES` (about
  14), gates are merged into one bridge per common path prefix so the bank stays readable, and the bridge lists its
  gates. Bridges are spread along the bank in the order of their handler buildings, do not cross each other and are
  roughly perpendicular to the river; their width follows their traffic. A gate that no frontend file calls gets a
  short **pier** on its own bank (a bridge with `toCityId: null`): an API nobody on the map uses. A gate has one
  bridge, to the island that calls it most; calls from other islands (and gates of a backend that is not at the
  river: `bridgeId: null`, the house stands at its handler; and calls from one backend to another) cross the water as a
  `ferry`. Bridges stay on their island's side of the water to its neighbours, so two islands do not grow together.
- **Gates** are the toll houses at the backend end of their bridge (several stand side by side on a merged bridge);
  `gate.x, gate.z` is the house, `gate.angle` the direction it faces (towards the bridge), in radians from +X towards +Z.
- **Imports across islands** are not bridges. Such a flow (`cross-city`) crosses the water as a `ferry` segment. A ferry
  goes round an island that lies in its way.

### Resources (mines, quarries, harbours)

A project's map shows where its raw materials come from. A **resource** exists only when the code shows the
integration; nothing is invented and nothing is configured by hand.

| kind | what it is | detected from (heuristic) | on the map (Polish name) |
|---|---|---|---|
| `database` | a database the component reads or writes | database libraries and sessions (SQLAlchemy, sqlite3, psycopg, asyncpg, Django ORM, Prisma, pg, ...), entities with readers/writers (a file that only names entity classes and makes no database call itself is no reader) | kopalnia: a mine; its ore is the entities |
| `files` | the file system used as data storage | writes and reads of data files (`open` with a path that is data, `Path.write_text`, `shutil`, `fs.*`), not imports, reading its own config, files shipped with the code (prompts, templates, package data), secrets or the kernel's `/proc`, `/sys`, `/dev` | kamieniołom: a quarry |
| `cache` | cache or key-value store | redis, memcached and similar clients | lodownia: an ice house |
| `queue` | message queue or broker | celery, rq, kafka, rabbit, SQS clients | poczta: a post station |
| `mail` | outgoing mail or messages to people | smtplib, mail SDKs, chat bots (Telegram, Slack) | gołębnik: a dovecote |
| `external` | an outside system, one resource per system | HTTP clients with a recognisable host or base URL, SDKs (payment, tax, cloud, model APIs), CLI tools run as a subprocess (`git`, `gh`, a model CLI) | przystań: a harbour with a ship, named after the system |
| `storage` | browser-side persistence in a frontend | `localStorage`, `sessionStorage`, IndexedDB | spiżarnia: a pantry |

One resource per (island, kind, system): the backend's database is one mine however many files use it; every outside
system is its own harbour. A frontend calling its own backend is a bridge, never a resource. A resource stands on the
island that uses it, on the side away from the river, in a clearing outside the estates (harbours too, in the same row
near that far coast), with
the usual minimum distances; its position is persisted like a building's. It is a node of the road network (`resource`)
joined to the avenues, and it has one **link** per top-level area that uses it, routed on the network like a flow, so
the map shows who digs in the mine. A link is flagged `bypass` when a building of the API or UI layer (`controller`,
`page`, `component`, `layout`) uses the resource directly instead of going through logic or a repository.

### Areas and spacing

Areas are nested, axis-aligned rectangles following the directory tree: an area lies inside its parent's rectangle. A
directory forms an area when its subtree holds at least two buildings; chains of single-child directories collapse
into one area named by the joined path; a lone file sits in its parent's area. Each island has a **central quarter**:
top-level areas whose buildings are mostly shared stand in the middle, the others around them.

The city must read as planned, not packed. Minimum clear distances (constants in `layout.py`, tune by eye, never
below these): between neighbouring buildings 2.5; from a building to its area's border 3; between sibling sub-areas 7
(a lane with verges); between top-level areas 14 (an avenue with green on both sides); from any area to the coast 12;
river width at least 30. Top-level areas are **not** laid out on a grid or in shelves: their positions come from a
graph layout of the areas weighted by the flows between them (areas that exchange a lot stand close, the central
quarter in the middle), followed by overlap removal that keeps the minimum distances, so gaps and offsets vary like in
a grown town. The layout is deterministic for the same input.

**Lots in an estate.** Inside an area, the lots of its own files are placed by their imports, as
a facility layout (the quadratic assignment problem: least sum over pairs of imports x distance along the roads):
the lots stand in rows that face each other across their street, two rows per street, and every row is split at the
same point by one **spine** across the streets, so the estate is a fishbone. The most connected file (the most
imports with files of the same estate) stands at the spine on the middle street, files that import each other stand
side by side or face each other across the street, files tied to nothing and the spare lots stand at the outer ends
of the rows. Construction as in CORELAP (most connected first, each next to its placed partners), then pairwise
exchanges as in CRAFT while the weighted road distance (plus a small cost per square metre of block) decreases; once
the estate stands, imports to files outside it pull its lots towards their side (inside the same rectangle). A new file
tied to files of its area takes the free lot nearest to their import-weighted centre (else new free room nearest to
it); existing lots never move.

**Sub-areas of an estate.** Inside an area that has sub-areas, those and the block of its own lots (one more item,
never a rim) are placed like a graph, so the map shows where the most connected cluster is: the item with the most ties
to the others (the **hub**) stands in the middle, those that exchange much stand next to each other, loosely tied ones
farther out and those tied to nothing at the edge. The tie of two items is the number of imports between their files,
both ways. The first places come from the same graph layout as those of the top-level areas, without the pull to the
river bank; then every item moves to the free slot beside another one where its ties are shortest, the hub stays
nearest the middle and the ground stays small, while that gets better. Where these pull apart the short ways win: three
large sub-areas that all exchange much stand in a triangle, and none of them in the exact middle. Everything stays a
rectangle along the axes: the sub-areas, and the estate around them, which keeps 4.5 to them. Gaps between them are at
least 7, and up to 3 more between two that exchange much, so the road between them has room to bend. Once the estate
stands, its picture is mirrored (left to right, top to bottom) to bring the sub-areas with traffic to other estates
nearest to those. The same holds at every depth. Like all geography the places are persisted: a later change of the
ties moves nothing.

**Moving an estate by hand.** The player may move any area to another place of its island
(`POST .../areas/{areaId}/move`). The area keeps its size; its sub-areas and buildings move with it. A top-level area
may stand anywhere that keeps the minimum distance to the other top-level areas of its island and stays on the bank
side of its island (the coast then follows it); a nested area may stand anywhere inside its parent that keeps the
distances to its siblings and to the parent's own buildings. After a move the roads, routes, flows and coast of that
island are planned again; nothing else moves. Manual positions are persisted and survive rescans. `DELETE .../areas/{areaId}/move`
gives the area back to the planner: the manual position is forgotten, the area returns to its planned place and
`Area.moved` is false again (a move by hand onto exactly that planned place does the same). Undoing a move of an area
that was not moved before uses this, so an undone move leaves no trace.

**Annexes and expanding an estate.** The map never rearranges itself, so files that no longer fit into their estate
stand in an annex: an area of the same directory (or of a new subdirectory) whose name ends in " (aneks)", beside the
estate or at the edge of the island. An annex belongs to the area of its directory, else to the area of the nearest
directory above it. On the owner's wish an estate takes its annexes in: `GET .../areas/{areaId}/expansion` (the estate
or one of its annexes) lays it out on a copy and returns the proposal with the whole town after it, and `POST` with the
proposal's `stamp` carries out exactly that. Nothing inside the estate moves: it grows along one side and the strip
gained holds the files of its annexes, spare lots for about a quarter of the estate (at most 12) and, as sub-estates,
the new subdirectories. It grows where nothing else stands when it can (`mode: free`, or `inside` when it need not
grow), its parents growing with it; otherwise the estates on one side make room (`push`), as few districts as possible,
keeping every gap between them. Flow rules of an annex pass to the area that took it in. An accepted expansion is
persisted and has no undo.

`Expansion`: `{areaId, path, name, stamp, mode: inside | free | push, files, spareLots, grow: {w, d}, annexes: [{id,
path, name, files}], subEstates: [{id, path, name}], grown: [{id, path, name}], shifted: [{id, path, name, dx, dz}],
shiftedResources, movedBuildings}` (`movedBuildings` counts the files of the annexes too).

In the client, "Zaproponuj rozbudowę" stands on the card of an estate with annexes and of an annex; the view has
"Przed | Po" and the map changes only on "Przyjmij rozbudowę".

### Road network

Purpose: the roads exist so that flows can be read at a glance and bad architecture stands out. They form one planned
network, like the streets of a town that grew along its traffic, not one line per call and not a grid.

- **Levels.** `bridge`: over the river (and piers). `ferry`: over water, for imports between islands and calls no bridge serves. `avenue`: on an
  island, in the green between top-level areas, from the bridgeheads through the island. `lane`: inside an area,
  between its sub-areas and rows of buildings. `drive`: the short stub from a lane to one building's door.
- **Planning.** Roads are planned by an algorithm on the free ground, not drawn by rule, with one objective at every
  level: **every dependency travels nearly its shortest way, on as little road as that allows**. Ways in the same
  direction share one trunk and fork from it (a Y) instead of running side by side, and no road stands that carries
  nothing. So all the roads of an estate together show everything it touches, and the densest web of short roads
  shows the most interconnected cluster.
  - *Entrances.* An area opens on every side that faces a partner (an area, building, gate, bridgehead, landing or
    resource it exchanges imports, calls or uses with), and twice on a side where its partners stand in two groups
    clearly apart along it (about 24); at most 6 entrances. Each stands where its partners pull it, at the end of the
    spine or of a street when that is close, else at the nearest point that fits. An entrance nothing passes is taken
    away; an area without traffic keeps one.
  - *Avenues.* Every demand (a flow between areas, routes to a bridge, a resource link) is routed between the two
    entrances with the least way between them over a mesh of the free space, at most about 1.1 times its shortest way
    over that ground; within this bound it uses the roads that are already there, however many others do.
  - *Lanes between sub-areas.* In an area with sub-areas the roads between them, its own lots and its entrances are
    planned the same way as avenues, over the free ground inside its rectangle, at most about 1.2 times the shortest way;
    they bend round what stands between two of them. The block of the area's own lots is passed round like a sub-area.
  - *Lanes along rows of lots* are planned like the streets of a town quarter: the fewest
    **streets** along the rows that every lot fronts, two rows facing each other sharing the street between them (doors
    on the north or south side, a short straight drive; a west or east door only where a lot fronts no street), one
    **spine** across the streets where the rows are split (the vertical line crossing most streets with the least way
    from their doors); no two streets closer than 8 where the rows allow. Of the lane grid a tree along these streets
    reaching every door and all the entrances is kept, and a shortcut wherever a trip between a door and an entrance
    would detour too far on it. These lanes run along the axes, so a diagonal trip along them is longer than its
    straight line by nature. An area so full that the roads between its sub-areas cannot reach all of them (lots that came
    later stand in the gaps) gets such lanes throughout, between its sub-areas too: everything stays joined.
  A road that carries nothing stands only where it joins a building, an area or a resource nobody uses to the rest; dead
  ends that serve nothing are removed. Paths are pulled taut (no needless bends) before they are smoothed into
  arcs. `World.stats.roads` reports the result: `lengthByLevel`, `entrances` (of all areas together), `meanDetour` =
  traffic-weighted network distance / straight-line distance of the routes and the flows between areas, `maxDetour` =
  the largest such ratio of one flow between areas.
- **Rules.** Segments are polylines (`Segment.points`, already smoothed; a straight segment has two points). Avenues,
  bridges and ferries are curved where they turn: no corner sharper than a 6 m radius; lanes between sub-areas none
  sharper than 2.5 m. Segments cross or join only at
  nodes. They never pass through a building footprint and keep at least 1 from it. They never cut across an area: a
  segment lies in the free ground between areas, and enters an area only through one of that area's entrances (nodes on
  its border). `Segment.areaId` names the area whose lanes a segment belongs to. Avenues keep at least 2 from area
  borders and 4 from the coast; lanes between sub-areas at least 0.8 from the borders of those and 0.5 from the border of
  their own area. Parallel roads do not run closer than 5 to each other: they merge instead. Bridges
  cross only water and meet land only at their two bridgeheads.
- **Routes ride the network.** `Route.points` follows network segments exactly, from the caller's door over its
  island's avenues, the bridge and the gate to the handler's door; `Route.segments` lists the segment ids in order.
  Each segment carries its load (`routes`, `imports`) so the client can draw busy roads wider.
- **No through traffic.** A path takes the entrances that make its whole way shortest, the same way in both directions,
  but never drives through an area that holds neither of its ends: an area is left only by a path that began in it and
  entered only by one that ends in it. This holds for routes, flows, streets, resource links and planned dependencies,
  and for every path the client finds on the network itself.
- **Streets on demand.** Imports (`Road`) carry no geometry in the world. `GET .../streets` returns them routed on the
  same network and bundled (imports between the same pair of estates share one street). A bundle ends at the entrance
  of the far estate that is nearest by road; for a selected building the client continues it from that entrance over the
  estate's lanes (never out of the estate again) and the drive to the door of every file it stands for, and draws the
  selection's chevrons once more without the depth test, fainter, so a house in front never hides them.
- **Streets of a new file.** A new file of a PR has no building, so the
  server has no streets for it: when its ghost is selected the client gives every ghost a door and a drive to the nearest lane of its estate (never through a building) and
  routes `ChangeDetail.imports` ("Zależy od") and `usedBy` ("Używają go") from there, door to door
  (`web/src/logic/ghostStreets.ts`). The lines of a PR's plan changes go on the same way inside both estates, to the
  doors of their `examples`, and step back under the streets of a selection. Lanes and drives have a thin kerb and, like
  avenues, stay visible at every zoom.
- **The web of a selection.** A selected estate shows every road between it and the estates it touches, in both
  directions and across islands, one bundle per partner estate; a sub-estate shows its own web, not its parent's, and a
  building only its own roads. "Zależy od" and "Używają go" (both on by default) filter the two directions. The partner
  estates carry a thin outline in the colour of their road (the signal colour when the dependency is mutual; an estate
  the selection stands in has none). The calls of a selected estate are context there: their roads take a pale tint, and
  none where the web runs. The estate card says how embedded the estate is in one line, counting those partners:
  "Zależy od 4 osiedli · używa go 11 · w obie strony 2".
- **Mutual dependencies.** One direction between two estates is the calm normal case, both directions are a signal. A
  selection and a partner are mutual when streets run both ways between them (inside one estate: between two files); a
  flow is mutual when it has a `reverse`. Imports made by `entry` buildings are wiring and never make a pair mutual, as
  in the flags and in `boundary`; the card's line does not count them either, though their road is drawn.
- **Flows.** `World.flows` aggregates all imports and calls between areas (between sibling top-level areas of an
  island and between islands), routed on avenues, bridges and ferries, with flags that mark suspicious architecture.
  The island-to-island flow of calls has no line of its own: its `segments` are the bridge segments that carry it.

### Two maps of one town: plan and traffic

The same town is read in two ways, and the client shows them as two modes of one map on the same roads.

- **Plan (dependencies), the default.** Who cannot work without whom. `World.flows` and `Resource.links` are
  dependencies: an import, a call to a contract, the use of a resource. Their direction is from the dependent to what
  it depends on. Flags, tangles, flow rules and refactor orders belong here. They are drawn as connections laid along
  the roads (conduits), not as moving traffic.
- **Traffic (data in motion).** Where data actually travels, and only where the code shows its direction:
  `World.traffic`. A request goes from the calling estate over the bridge to the handler's estate and the response
  comes back; a write goes from an estate to a resource and a read comes from the resource to the estate. Imports are
  not traffic: code does not say which way data moves along an import. Following one entity (a `Shape` of kind
  `entity`) through the traffic that carries it gives its lineage: producers, the database, consumers; the two
  estates both depend on the database while the data moves from one to the other.
- **Derived, not measured.** Everything in `traffic` today is read from the code: `count` is the number of places in
  the code (calls, reads, writes), not volume. `Traffic.measured` is reserved for live numbers and is `null` until a
  telemetry source is connected (planned: OTLP traces and metrics, matched by HTTP method + route to endpoints and by
  database / peer attributes to resources). Nothing may present derived counts as load, congestion or failures.
- **Drawing.** In both modes the client sums what a network segment carries (`Flow.segments`, `Traffic.segments`,
  `Resource.links`) and draws one band per segment and kind (plan: one per direction; traffic: request, response,
  write, read), never one line per pair. The bands of a segment together are never wider than the road they lie on,
  so lanes, doors and buildings stay visible; a selected flow, traffic line or entity is told apart by colour and
  brightness, not by width. A dependency (a flow; a street of a selection, "Zależy od" or "Używają go") is a road of
  chevrons: a static, continuous run of V-shaped arrows along the whole road, through its curves, pointing from the
  dependent to what it depends on, over a faint band of the same hue. One direction alone lies across the whole road, two
  directions each on their own half. Their size and pitch follow the band's width and the zoom. The two directions of a
  selection differ in colour and in where the chevrons point (away from it, towards it). A mutual pair is drawn in the
  theme's signal colour (`mutual`) both ways, unless the owner allowed one of its two flows; a flow in a cycle or a
  forbidden direction keeps its red. Where signalled and calm dependencies share a road, the signalled share of the
  chevrons, at least every third, carries the signal colour. Flows are not drawn under the roads of a selection's own
  web, and a resource use beside them keeps its own part of the road. Inside a selected estate the lanes carry only a
  thin line. Resource uses, traffic and the streets of a shape or a flow are bands with sparse direction marks. A traffic line without cargo is legitimate (a request without a body, a response without
  a schema) and is shown as such, not as missing data.

## HTTP API (JSON, camelCase, UTF-8)

| Method and path | Result |
|---|---|
| `GET /api/health` | `{ok, version}` |
| `GET /api/projects` | `[{key, name, ref, sha, hasFriday, prCount, revision}]`; `prCount`: open pull requests and scenarios |
| `GET /api/projects/{key}/world` | `World` |
| `GET /api/projects/{key}/revision[?after=&wait=]` | `Revision` (see "Freshness"); with `after` and `wait` a long poll |
| `GET /api/projects/{key}/building?id=` | `BuildingDetail` |
| `GET /api/projects/{key}/streets?buildingId=` or `?areaId=` or `?shapeId=` or `?prId=` | `[Street]`: the imports of that building or estate (both directions), every import carrying that shape, or the imports of every building the PR changes (each its own end), routed and bundled |
| `GET /api/projects/{key}/source?path=&line=&context=&assessmentId=` | `{path, start, lines: [string]}` (tracked, non-sensitive files only); with `assessmentId` the file at the commit that assessment read (404 when it is gone) |
| `GET /api/projects/{key}/prs?limit=&withFindings=1&state=open` | `[PrSummary]`, newest first; `state=open`: only open ones (the picker), default all |
| `GET /api/projects/{key}/prs/{prId}/turn` | `Turn` |
| `POST /api/projects/{key}/prs/{prId}/decisions` body `{eventId, action}` | `Turn` (`action`: `fix`, `defer`, `accept` or `null` to clear) |
| `POST /api/projects/{key}/prs/{prId}/phase` body `{phase}` | `Turn` |
| `POST /api/projects/{key}/prs/{prId}/reset` | `Turn` |
| `GET /api/projects/{key}/prs/{prId}/world` | `World` after the PR (`project.hypothetical` true); 404 `no_after_world` when `Turn.after` is false |
| `GET /api/projects/{key}/prs/{prId}/change?path=` | `ChangeDetail` of one changed file of the turn (see "What a change does"); 404 `not_found` when the path is not a change of the turn, 403 `sensitive` for a sensitive path |
| `GET /api/projects/{key}/symbols` | `Symbols`: classes, interfaces, functions and methods of the map for the search (see "Symbols"); ETag per (sha, world, version) |
| `GET /api/projects/{key}/usecases` | `[UseCase]` without `points` and `segments` in the steps (see "Use cases"), sorted by kind and name; ETag per (sha, world, analyser) |
| `GET /api/projects/{key}/usecases/{id}` | `UseCase` with the roads of every step; 404 `unknown_usecase` when the id is not in the current map |
| `GET /api/projects/{key}/changes?since=<sha>` or `?days=1..365` | `WhatChanged` (see "What changed since the last visit"); exactly one of the two, else 400 `bad_query`; 409 `unknown_commit` when `since` is no longer in the history of the ref, 409 `no_commit` when there is no commit to compare with |
| `POST /api/projects/{key}/rescan` | `{sha, changed}` |
| `POST /api/projects/{key}/areas/{areaId}/move` body `{x, z}` (new minimum corner of the area) | `{area: Area, previous: {x, z}}`; the world must be fetched again. Errors: 404 `not_found`, 409 `overlap` (too close to another area or building), 409 `outside` (outside its parent or off its bank), 400 `bad_request` |
| `GET /api/projects/{key}/areas/{areaId}/expansion` | `{expansion: Expansion, world: World}` (`project.hypothetical` true), nothing is persisted (see "Annexes and expanding an estate"). Errors: 404 `not_found`, 409 `nothing_to_expand` (no annexes), 409 `no_room` |
| `POST /api/projects/{key}/areas/{areaId}/expansion` body `{stamp}` | `{area: Area}`; the world must be fetched again. Errors: as above, 409 `stale` (the map is no longer the one the proposal was made on), 400 `bad_request` |
| `GET /api/projects/{key}/friday/actions` | `ProdStatus` (prod mode: availability, costs, the action history) |
| `POST /api/projects/{key}/friday/actions` body `ProdAction`, header `X-Codecity-Token` | `ProdResult`; see "Prod mode" |
| `POST /api/projects/{key}/friday/token`, header `X-Codecity-Token` | `{ok, reason}`: the token is right (403 `prod_token` when not); nothing reaches Friday |
| `GET /api/projects/{key}/prs/{prId}/friday` | `FridayTargets`: what Friday waits for on the PR now |
| `GET /api/projects/{key}/work` | `{items: [WorkItem]}`: the work ordered here on buildings and how far Friday got (see "Work on a building") |
| `GET /api/projects/{key}/orders` | `{available, reason, items: [Order]}`: everything ordered here from Friday, finished orders too (see "Orders") |
| `PUT /api/projects/{key}/orders/seen` body `{items: [{id, state}]}` | `{seen}`: the owner has looked at these outcomes |
| `DELETE /api/projects/{key}/areas/{areaId}/move` | `{area: Area, previous: {x, z}}`: forgets the manual position (idempotent: an area that was not moved is returned unchanged); the world must be fetched again. Errors: 404 `not_found`, 409 `overlap` (another estate has since been moved onto its planned place; nothing changes) |

Errors: `{error: {code, message}}` with a 4xx/5xx status. Everything else (`/`, assets) serves the built web client from
`web/dist`.

### Freshness: where the map comes from and how it refreshes

**Sources of truth.** The code on the map is the configured `ref` of the local clone at the moment of the scan
(`World.project.sha`, `scannedAt`); Code City never fetches into that clone, so it is as fresh as whoever fetches it
(Friday fetches its own checkout every few minutes; other clones only when someone does). With `mirror = true` the
project is read instead from Code City's own bare mirror `local/mirrors/<key>.git` (created once with
`git clone --mirror` from the clone's `remote.origin.url`, or from `mirror_url` when the project sets it (the
repository where the PRs live may differ from the checkout's origin, e.g. a fork), then only `git fetch --prune` of branches, tags and
`refs/pull/*/head`; `origin/<b>` in `ref` means the mirror's `refs/heads/<b>`); the clone is then only the source of
the URL. PRs, reviews, checks, code maps and decisions come from Friday's database, read when asked. Friday's
`sync_state` (`main_ref`, `main_sha`) says where the default branch stands on GitHub: that is how far the map can be
behind.

**The watcher** (a server thread, every `[server] watch_seconds`, default 30; 0 turns it off) per project: reads a cheap
fingerprint of Friday's data for its `friday_repo` (newest timestamps and counts of PR items, reviews, finding checks,
code maps, decisions, implement work, queue items and issues, plus `sync_state.main_sha`); for a mirror, fetches it when GitHub's head (`sync_state`) or the
head of an open PR is not in it, or without Friday data every `fetch_minutes` (default 10), never more than once a
minute per project, the same unmet reason again only after `fetch_minutes`, one fetch at a time, 120 s timeout, on
failure the old data stays; then re-resolves the ref (`rev-parse`) and, when it moved and the world is in memory,
rebuilds it in the background (one project at a time, never next to another rebuild; requests get the old world
until the swap, after which nothing keeps it). Every new world (also a rescan or a manual move) bumps the project's
**revision**; so does a changed Friday fingerprint (the cached insights are dropped), a fetch that brought missing PR
heads (the cached diffs are dropped), and a fetch that started or stopped failing. Revisions live in memory and start
again at 0 when the server restarts.

```
Revision {revision: int, worldRevision: int|null,       // worldRevision = World.project.revision of the world served now
          sha: string|null, scannedAt: string|null,     // of the world served now (null before the first scan)
          friday: {fingerprint, changedAt: string|null} | null,        // null without Friday; changedAt = last change seen
          upstream: {sha, ref, syncedAt, behind: bool} | null,         // Friday's sync_state; null without Friday or a row
          mirror: bool, fetch: {at, ok, error: string|null} | null,    // the last fetch of the mirror (null without one)
          rebuilding: bool}
```

`behind`: the ref follows `upstream.ref` (`origin/<b>`, `<b>` or `refs/heads/<b>`), `upstream.sha` differs from the
scanned commit and is not an ancestor of it in the clone (or mirror) (`merge-base --is-ancestor`): the clone has not got
it. `?after=n&wait=s` holds the answer up to `s` seconds (at most 30) until the revision differs from `n` (also lower:
a restarted server), else answers the unchanged one.

**The client** long-polls the open project's revision (`wait=25`; after an error every 30 s; nothing while the tab is
hidden, an immediate check when it shows again; an older server without the endpoint: no polling). The first answer
is the baseline. A new `worldRevision` fetches the world and swaps it in without a reload, keeping the camera, the mode,
the lens, the open card and the selection when it still exists (else the notice "Obiekt zniknął po odświeżeniu"), notice
"Mapa odświeżona: <short sha> (<n> zmienionych plików)" (n = buildings added, removed or resized). Any new revision
fetches the open turn, the open PR list, the insights, the work on buildings and the orders again ("Nowe dane z Friday" when the fingerprint changed). A
new world waits while the town after a PR is shown or an estate is being moved. While `rebuilding`: "Przeliczam
miasto…" by the project picker; with `upstream.behind` a badge "Mapa za GitHubem: klon nie pobrał <short sha>" (a
mirror: "kopia nie pobrała jeszcze"), its tooltip saying that Code City does not fetch the clone and who does; a failed
mirror fetch: "Nie udało się pobrać: <error>".

### World

```
World {
  project: {key, name, ref, sha, scannedAt,
            preview: {sha: string|null, builtAt: string|null, stale: bool} | null,   // the Storybook build, see Previews
            hypothetical: bool,                                                      // true for the world after a PR
            revision: int,                                                           // the revision it was built at, see Freshness
            warnings: [string]},                                                     // what the planner of a hypothetical world could not do as asked (Polish; [] otherwise)
  bounds: {minX, minZ, maxX, maxZ},
  cities:    [City], areas: [Area], buildings: [Building], gates: [Gate],
  shapes:    [Shape], roads: [Road], routes: [Route], smells: [Smell],
  network:   {nodes: [Node], segments: [Segment]}, flows: [Flow],
  terrain:   {islands: [Island], river: River, bridges: [Bridge]},
  resources: [Resource], traffic: [Traffic],
  abstractions: [Abstraction],                 // interfaces, strategies, ports; see "Abstractions"
  stats: {files, nloc, functions, endpoints, shapes, entities, routes, overCc,
         roads: {lengthByLevel: {avenue, lane, drive, bridge, ferry},                 // metres; see Planning
                 entrances: int, meanDetour: number|null, maxDetour: number|null}}
}
City      {id, name, role: "backend"|"frontend"|"infra"|"other", stack, rect, stats: {buildings, nloc}}   // rect = bounding box of the built-up ground
Resource  {id, cityId, kind: "database"|"files"|"cache"|"queue"|"mail"|"external"|"storage",
           name, tech: string|null,          // name shown on the map ("Baza danych", "GitHub"); tech = library or host
           x, z, w, d,                       // footprint, minimum corner
           readers: [buildingId], writers: [buildingId], users: [buildingId],   // users = everyone, also when the direction is unknown
           shapes: [shapeId],                // database: the entities kept in it
           evidence: [{buildingId, line: int|null, what}],   // at most 40, e.g. "session.commit()", "httpx → api.github.com"
           links: [{areaId, buildings: int, reads: int, writes: int,     // one per top-level area using it
                    points: [[x, z], ...], segments: [segmentId], flags: ["bypass"]}]}
Island    {id, cityId, outline: [[x, z], ...]}   // closed, smooth, counter-clockwise seen from above (negative shoelace sum in x, z), at most 240 points
River     {points: [[x, z], ...], width}         // smooth centreline through the whole land, upstream first
Bridge    {id, name, gateIds: [gateId], fromCityId, toCityId: id|null,   // from = the backend island; toCityId null = pier
           points: [[x, z], ...], width, routes: int,                   // from the backend bridgehead to the far end
           segmentId}                                                   // its network segment
Area      {id, cityId, parentId: id|null, name, path, depth,      // depth 0 = district (top-level area of a city)
           rect, buildings,                                       // buildings = count in the whole subtree
           central: bool,                                         // part of the island's central quarter
           moved: bool,                                           // placed by hand (move)
           boundary: Boundary}                                    // how the estate meets the rest, see Boundaries
Boundary  {buildings: int, gates: int, endpoints: int,            // of the whole subtree
           entrances: [buildingId],                               // its buildings imported from outside the estate
           wired: [buildingId],                                   // its buildings imported by `entry` buildings (wiring)
           inbound: {imports: int, areas: int},                   // imports from outside into it (wiring of `entry` buildings not counted)
           outbound: {imports: int, areas: int},                  // imports from it to the outside
           internal: int,                                         // imports inside it
           sealed: bool}                                          // a bounded context, see Boundaries
Building  {id, cityId, areaId, path, name,                        // areaId = the deepest area containing it
           kind: BuildingKind,               // role of the file, see the table below
           size: 1|2|3|4,                    // size class from nloc; the house's w,d follows it
           x, z, w, d,                       // footprint of the whole homestead (house and annexes), minimum corner;
                                             // every spacing and road rule applies to it. (`h` may still be sent; clients ignore it)
           house: {x, z, w, d},              // where the main building's model stands (equal to the footprint without annexes); the door is on it
           annexes: [Annex],                 // satellite files, see Homesteads; [] when none
           preview: {stories: [{id, name}]} | null,   // stories of this component in the project's Storybook, see Previews
           nloc, functions, maxCc, churn,    // churn = commits touching the file in the last 60 days before ref
           hasTests: bool|null, flags: ["overCc"|"big"|"cycle"|"layer"],
           shared: bool, usedBy: [areaId]}   // usedBy = other areas (deepest) whose buildings import it; shared = 2+
Annex     {kind: "stories"|"tests"|"styles"|"fixtures"|"docs"|"index", path, nloc,
           paths: [path],                    // one annex per kind: all its files, `path` (the primary one) first;
                                             // nloc and count are summed over them
           count: int|null,                  // stories: number of stories, tests: number of test cases, when known
           x, z, w, d}                       // its plot inside the homestead's footprint, never on the door side
Gate      {id, cityId, name, x, z, angle, width, bridgeId: id|null, buildingId,  // buildingId = file with the handlers
           endpoints: [{id, method, path, function, line, request: shapeId|null, response: shapeId|null,
                       callers: [buildingId]}]}   // buildings (frontend files) calling this endpoint; count = length
Shape     {id, name, kind: "entity"|"schema"|"type", file, line,   // a data shape; it has no building
           fields: [{name, type, optional, pk, fk: string|null}],  // fk = "table.column" target or null
           writers: [buildingId], readers: [buildingId],           // entity only: who writes / reads it
           users: [buildingId]}                                    // every building that references the shape
Road      {id, from: buildingId, to: buildingId, scope: "area"|"city"|"cross-city",   // an import
           cargo: [shapeId]}                                       // shapes referenced by both ends (may be empty)
Node      {id, x, z, kind: "junction"|"gate"|"bridgehead"|"entrance"|"door"|"resource", cityId: id|null,
           refId: id|null}                   // gateId (gate: the first gate of its bridge), bridgeId (bridgehead: the far end of a bridge), areaId (entrance), buildingId (door) or resourceId
Segment   {id, a: nodeId, b: nodeId, level: "bridge"|"ferry"|"avenue"|"lane"|"drive", cityId: id|null,
           areaId: id|null,                  // the area whose lanes and drives it belongs to; null outside the areas
           points: [[x, z], ...],            // from node a to node b, smoothed; two points when straight
           routes: int, imports: int}        // load: endpoint calls and imports routed over this segment
Flow      {id, fromAreaId: id|null, toAreaId: id|null, fromCityId, toCityId,   // area ids null for a city-to-city flow
           imports: int, wiring: int, calls: int, cargo: [shapeId],   // wiring: imports of the flow made by `entry` buildings                 // most frequent shapes first, at most 12
           points: [[x, z], ...], segments: [segmentId],
           flags: ["mutual"|"cycle"|"cross-city"|"upward"],
           reverse: {flowId, imports} | null}   // the opposite-direction flow between the same pair, if it exists
Traffic   {id, kind: "request"|"response"|"write"|"read",
           fromAreaId: id|null, toAreaId: id|null,          // top-level areas; null on the resource side
           resourceId: id|null, bridgeId: id|null,           // write/read: the resource; request/response: the bridge
           fromCityId, toCityId,
           count: int,                                       // places in the code, not volume
           cargo: [shapeId],                                 // request/response schemas, or the entities written / read
           points: [[x, z], ...], segments: [segmentId],     // in the direction the data travels
           measured: null}                                   // reserved: {perMinute, p95Ms, errorRate} from telemetry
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
string or template-literal paths matched to backend endpoints (`{id}` vs `${id}`), RTK Query endpoints, exported
interfaces/types as schemas; Java (light parsing): imports and same-package references within the component, Spring
mappings, controllers implementing interfaces generated from the module's OpenAPI documents, calls of generated and Feign
clients to endpoints of other components, JPA entities, records and Lombok data classes as schemas.
Metrics come from `lizard` when installed (functions, nloc, cyclomatic complexity), with a simple line-count fallback.
Smell limits: function CC above 10, file above 400 lines, import cycles, a `controller` writing an entity directly
(`layer`), a new or existing import crossing cities (`coupling`), two estates that import each other or a cycle of
estates (`tangle`, located on the areas through `areaIds`).

Composition root: an import whose importing building has kind `entry` (the startup file that wires routers, schedulers and services together) is wiring. It counts in the flow's `imports`, its cargo and on the map, and in `Flow.wiring` (0 when none; the client can say "w tym 4 importy pliku startowego (okablowanie)"), but it does not count for the `mutual`, `cycle` and `upward` flags, for `tangle` smells, or among the offending imports of a refactor order. A direction left with no other import is absent for those purposes.

Flow flags: `mutual` = imports run in both directions between the two areas; when the directions are lopsided (weaker / stronger below 0.5) only the weaker direction is `mutual` (those are the imports to cut) and the stronger one stays unflagged, when balanced both are; `cycle` = the flow closes a cycle of three or more areas (it runs against the dominant direction of that cycle; the
imports to cut are these); `cross-city` = an import (not an endpoint call) between cities; `upward` = a lower layer importing a
higher one (for example logic importing an API handler, or a shared/central area importing a feature area).

### Homesteads: a file and its satellites

A file `X.<ext>` and the files of the same directory that only accompany it form one **homestead**: one building (the
main file `X`) with annexes. Satellites are not buildings and never get a lot of their own:

| Annex kind | Files (same directory as `X`, or its `__tests__/`, `__stories__/`, `__mocks__/`) | In the world |
|---|---|---|
| `stories` | `X.stories.*`, `X.story.*` | ogródek: a fenced garden, one bed per story (at most 8 drawn) |
| `tests` | `X.test.*`, `X.spec.*`, `X_test.*`, `test_X.*`, and the tests the `hasTests` matcher pairs with `X` | strażnica: a small watchtower with a flag |
| `styles` | `X.css`, `X.scss`, `X.module.css`, `X.styles.*` | farbiarnia: dye vats |
| `fixtures` | `X.fixtures.*`, `X.fixture.*`, `X.mock.*`, `X.mocks.*` | skrzynie: stacked crates |
| `docs` | `X.mdx`, `X.md`, `X-rules.mdx`, `X.docs.*` (X in any case, `-`/`_` ignored: `button-rules.mdx` is of `Button.tsx`) | tablica: a notice board |
| `index` | an `index.*` that only re-exports, in a directory with exactly one homestead (and no building in its sub-directories) | szyld: a signpost at the door |

- A satellite without its main file in the directory stays what it is today (a stories file is a `component`
  building; tests are no building).
- **A directory that holds exactly one homestead and nothing else** (optionally a re-exporting `index.*`) is not an
  area: the homestead stands in the parent area, its `path` is the main file's path. Two or more main files keep the
  directory an estate.
- The building's `nloc`, `functions`, `maxCc`, `kind`, `size` are those of the main file. `churn` counts commits to the
  main file or any annex. `hasTests` is true when it has a `tests` annex.
- Imports made by a satellite are not roads and count in no flow (as for tests). An import of an `index` annex is an
  import of its building.
- A change of a satellite in a turn is a change of its building: `Step.changes[]` carries `buildingId` and
  `annex: kind` (null for the main file), and the client colours only that annex.
- The search finds a building by the path of any of its annexes.
- A test the matcher pairs with several main files is listed in the `tests` annex of each of them; its primary owner
  (named after it, else the nearest by path) is the building a change of it lands on.
- Plots. The footprint is a rectangle `w x d` (persisted like any lot): the house (edge = the size class) at the end
  with the door, the annex plots in rows behind it, small and of a fixed size per kind (a garden grows a little with
  its stories, up to 8). A homestead that no longer fits its lot (a new annex) takes a new lot as a new file would.

### Boundaries: which estates are bounded contexts

Every area carries `boundary`, counted over its whole subtree from the imports and gates of the world. An estate is
**sealed** when all of this holds: it holds at least two buildings; the outside reaches into it through at most one
building (`entrances` has 0 or 1 element: its facade, for example a package `__init__`, an `index` or a routes
file); it has at most one gate; it IS reached: it has an entrance, or a gate, or an `entry` building imports one of
its buildings (`wired`); and everything coming in lands on one building: `entrances` and `wired` together hold at
most one building, unless the estate has a gate (registering a gate's handler in the startup file is how the gate
is mounted, it never opens the estate). An estate nobody reaches is not sealed, it is merely unused from outside,
and gets no wall. Wiring imports made by `entry` buildings are no entrance and do not count in `inbound`; they are
listed in `wired`. Calls over a bridge come in through the gate, not through an import. The client draws a sealed
estate with a wall and a gatehouse at each of its road entrances (nodes of kind `entrance`, not to be confused with `boundary.entrances`), and
says in its card in one line how it meets the rest ("1 brama, 1 wejście, wychodzi do 4 osiedli").

Imports are resolved the way the project's own tooling resolves them: besides relative paths and the common `@/`
prefix, the path aliases of the component's `tsconfig*.json` (`compilerOptions.paths`, `baseUrl`) and of its
`vite.config.*` (`resolve.alias`, when written as literals), read with git plumbing. An alias that cannot be resolved
is not an import of the world (never a guess). The configs are those of the component's project directory (the
component path or its nearest ancestor holding a `tsconfig.json` or a Vite config); `extends` is followed when
relative, `references` inside that directory. A literal alias target is a string literal or a call holding exactly
one relative string literal (`path.resolve(__dirname, "./src")`, `fileURLToPath(new URL("./src", import.meta.url))`,
a local helper of them), relative to the config file. With `baseUrl`, a bare specifier that names a file under it is
that file.

### Abstractions: interfaces, strategies, ports

`World.abstractions` lists the places where the code depends on an abstraction instead of a concrete file, found
deterministically from the analysed files (no model, no configuration):

```
Abstraction {id, name, kind: "interface"|"abstract"|"protocol"|"family"|"facade", role: "port"|"strategy"|"base",
             buildingId: id|null, path, line: int|null,      // where it is declared; null building: a file that is no building
             methods: [string],                              // its contract (at most 30)
             implementations: [{buildingId: id|null, name, path, structural: bool}],   // at most 60
             users: [buildingId],                            // at most 80, never an implementation or itself
             registryBuildingId: id|null}                    // the file that picks an implementation at runtime
```

Kinds, in this order of detection:
- `abstract`: a Python class with `@abstractmethod` methods, a direct `ABC`/`ABCMeta` class with methods, or a class
  with subclasses whose methods only `raise NotImplementedError`; a TS or Java `abstract class`. Implementations: every
  descendant class that declares no abstract method itself and is not a private (`_X`) step with subclasses of its own.
- `protocol`: a Python `typing.Protocol` subclass with methods. Implementations: explicit subclasses, values declared as
  it (`ENGINE: Proto = Impl()`) and, marked `structural`, the classes of the same component that define all its
  methods (not for a protocol whose one or two methods all have generic names such as `run`, `get`, `close`).
- `interface`: a TS or Java `interface` with method members (`m(): T` or `m: (...) => T`) that is implemented: by a class
  (`implements`), or, when at least half its members are methods, by an object literal declared as it
  (`const x: Foo = {...}`, `{...} satisfies Foo`) or a function returning it (`function f(): Foo`, `Promise<Foo>`), one
  per file, a literal before a factory. An interface implemented only in its own file and used by no other file is
  none (a hook's return type).
- `family`: a strategy family without an interface, dispatched through a registry. A registry is a module-level
  collection (tuple, list, set, dict values, also inside a comprehension; a TS object or array literal) of two or
  more names of classes, instances (`A()`, `new A()`) or modules, or a Python `importlib.import_module(f"pkg.{x}")`
  (also `f"{__name__}.{x}"` in a package's `__init__`, which loads its sub-modules). A registry naming two or more
  implementations of an abstraction above is that abstraction's `registryBuildingId`. Otherwise, classes of a
  registry with a common base class that has a public method its subclasses override make the base a `family` (its
  descendants the implementations); classes without a common base sharing two or more public methods make the
  registry file the family; two or more sibling modules of a registry (the same directory; a package counts with its
  `__init__`) sharing two or more public names (functions, classes, constants: names in 60% of them, a member has 60%
  of those) make a family at the registry file, its `methods` the names all members share.
- `facade`: the single entrance of a sealed estate (see Boundaries; the outermost when nested), or the `__init__.py` /
  `index.*` of an open estate's own directory that imports two or more of its buildings and carries at least 60% of
  the imports from outside into the estate; in both cases imported by two or more buildings outside the estate (one
  importer is wiring, not a port). Implementations: the estate's buildings it imports; users: the outside importers;
  `methods`: the names they import from it.

Users of an abstraction are the buildings importing its name (from its file or through re-exports, type-only imports
included; for `family` and the class-less registry, the buildings importing the registry file), without its
implementations. A Python file that declares an abstraction (abstract or `NotImplementedError` methods, a Protocol
with methods) is a building even when everything else in it is data shapes. Ids: `ab-` + a hash of kind, path (the
path before a refactor move) and name (estate path for a facade), stable across scans.

Role, first match: a `facade` is a `port`; two or more implementations and a registry (or kind `family`) is a
`strategy`; two or more users of which at least half stand outside the estate of the abstraction's building (its
deepest area, or the deepest area of its directory) while at least half of its implementations stand inside is a
`port`; two or more implementations is a `strategy`; anything else is a `base`.

On the map, a dependency is drawn the way the code reads: A uses B is the arrow A → B ("Zależy od" / "Używają go"); C
implements B is the arrow C → B ("implementuje", a hollow, UML-like arrowhead, its own toggle "Implementacje"
in the top bar; drawn only while a single building is selected, along the roads from C's door to B's door,
an arc only where the network does not connect the two); C never gets an arrow to A, although A reaches C at runtime (the card of A may name C
folded as "w praktyce trafia do"). The import of B by C (usually needed to subclass it) is the implementation arrow,
not a "Używają go" street; the web of a selected estate, which has no such arrows, shows it like any other import. The client draws the abstraction's building in one of three styles, chosen in "Sterowanie"
("Abstrakcje: Automatycznie / Brama / Krzyż targowy / Szkic"; automatically by role): `port` a gatehouse in a short
wall at its estate's border, on the side of its users ("Brama"); `strategy` a small square with a market cross where it
stands in the family's colour and its implementations as stall plots framed by a quiet neutral kerb (orange and red
stay for signals; "Krzyż targowy"); `base` a translucent blueprint of the
building ("Szkic"). In every style the implementations are linked to it by the "implementuje" arrows of a selection. An abstraction without a
building is listed on the cards of its implementations and users only.

### Previews: what a component looks like

`[[project]] preview = "dir"` names a static Storybook build (the directory with `index.json` and `iframe.html`, built
offline by the owner's tooling, never by the server; an optional `codecity-preview.json {sha, ref, builtAt}` says what
it was built from). At world build the server reads `index.json` and gives every building whose main file is a
story's `componentPath`, or whose `stories` annex is its `importPath` (paths compared as suffixes of the repository
path; a stories file without its component, being a building itself, gets the stories it imports), `preview.stories`
= its entries of type `story` in index order (at most 24). `World.project.preview.stale` is
true when the build's sha is not the world's. `GET /preview/{key}/<path>` serves the files of that directory (never a
path outside it, never a sensitive name; hashed assets cached as the client's own). The client shows the preview in
the building's card, open by default, in a sandboxed `iframe` on `/preview/{key}/iframe.html?id=<storyId>&viewMode=story`,
loaded only while the card is visible, with the stories as chips. No build configured, or no story for the file: no
preview section at all.

### Pull requests: the review

```
PrSummary {id, number: int|null, title, state, author, updatedAt, additions, deletions, files, findings,
           verdict: string|null, source: "friday"|"scenario"}
Turn {
  pr: PrSummary + {headSha, baseRef},
  review: {id, createdAt, verdict, summary, headSha} | null,     // the review the events come from
  steps:  [Step],                                               // construction replay, foundations first
  events: [Event],
  budget: {crews: int, avgFixupUsd: number|null},                // avgFixupUsd = real average from Friday's model_runs
  plan: PlanChanges,                                             // what the PR changes in the plan of the town
  after: bool,                                                   // the town after the PR can be fetched (`.../prs/{prId}/world`)
  contexts: [Context],                                           // estates whose boundary the PR changes, see below
  decisions: {eventId: "fix"|"defer"|"accept"},
  phase: "build"|"inspect"|"result"|"accepted",
  summary: {fixed, deferred, accepted, open, crewsUsed}
}
Step  {index, title, layer: "data"|"logic"|"api"|"ui"|"tests"|"other",
       changes: [{path, buildingId: id|null, status: "added"|"modified"|"deleted"|"renamed"|"unknown",
                  from: path|null,                                 // renamed: the old path
                  annex: string|null,                              // the change is in this annex of the building (Homesteads)
                  site: Site|null,                                 // where a file with no building stands, see below
                  additions: int|null, deletions: int|null,
                  shapeIds: [shapeId]}]}                           // shapes defined in the changed file (cargo changes)
Site  {x, z, w, d, areaId, cityId, kind: BuildingKind, size: 1|2|3|4}   // a provisional lot, never persisted
Event {id, source: "review"|"codemap"|"smell"|"scenario",
       kind: "bug"|"smell"|"architecture"|"tests"|"security"|"docs"|"other",
       severity: "bad"|"warn"|"info", title, detail, fix, file, line: int|null,
       buildingId: id|null, cityId: id|null, shapeIds: [shapeId],     // shapes defined in `file`, if any
       verdict: "confirmed"|"refuted"|"unclear"|null, evidence: string|null,
       codeMap?: {id, finding, headSha, sent: "fix"|"ignore"|"issue"|null, draft: ...|null}}   // `codemap` events only
```

Changes on the map. Every change of a turn is shown in one colour, with a shape so that colour is not the only cue:
`modified` blue, `added` green, `deleted` red, `renamed` yellow (also a file moved to another directory). A changed
file that has a building at the scanned ref is coloured there (`buildingId`). A file with no building at the ref (a
file a not yet merged PR adds, or one a merged PR deleted) gets a `site`: a provisional free lot in its directory's
area (the nearest existing ancestor area when the directory is new or has no area; when that area and its ancestors
are full, the green next to its district), with the kind and size class estimated from its
path and line counts; the client draws a ghost building there. Sites of one turn keep off the roads and do not overlap each other or existing
buildings and are stable for the same turn; they are never persisted and never move anything. A `renamed` change
points at the building that exists (old or new path) and, when the other path lies in a different area, carries a
`site` for that other end so the client can draw the move. Data-only files and tests have neither building nor site.

Sources. `friday`: PRs from `items` (kind `pr`, repo = `friday_repo`); changed files from `items.files` and, when the
commits exist in the clone, from `git diff`/`git show --name-status --numstat`; events from the latest row of `reviews`
for that PR that has findings, joined with `finding_checks` verdicts (ids `r<reviewId>-<index>`); `codemap` events are
the findings of the PR's newest finished code map (`code_maps`, one built for the PR's head preferred; ids
`cm<mapId>-<findingId>`, `codeMap` names the map, the finding and the reaction Friday already has: `sent`, or `draft`
while it waits for the map's review); `smell` events are the world's smells located in
buildings the PR changes (code quality, not findings of Friday's review: the client shows them only with the layer
"Jakość kodu"). `scenario`: JSON files `local/scenarios/<project key>/*.json` holding `{pr, steps?, events}`
in the shapes above (ids prefixed `s-`), for hypothetical pull requests; steps are derived when omitted. A scenario has exactly its authored events (no `smell` events are added).

A pull request is a change of the plan, not only of buildings. `Turn.plan` says what it changes in dependencies,
contracts and resources, so the map can draw it in the same four colours (green = new, red = removed, blue = changed):

```
PlanChanges {
  basis: "diff"|"scenario"|"refactor"|"unavailable",   // diff = both commits were readable in the clone; refactor = from the
                                                       // town after the PR; unavailable = they were not
  note: string|null,                         // Polish, shown when unavailable or partial
  dependencies: [{status: "added"|"removed"|"modified", fromAreaId, toAreaId, fromCityId, toCityId,
                  importsBefore: int, importsAfter: int,
                  flowId: id|null,                       // the existing flow between the pair, if any
                  flags: ["mutual"|"cycle"|"upward"|"cross-city"|"forbidden"],   // what the change causes; forbidden = breaks a flow rule
                  examples: [{from: path, to: path}],    // at most 5 imports behind the change
                  points: [[x, z], ...], segments: [segmentId]}],
  endpoints:    [{status: "added"|"removed"|"modified", method, path, gateId: id|null, bridgeId: id|null,
                  buildingId: id|null, request: bool, response: bool}],   // request/response: that schema changes
  resources:    [{status: "added"|"removed", resourceId: id|null, kind, name, areaId, buildingId: id|null,
                  flags: ["bypass"], points: [[x, z], ...], segments: [segmentId]}]
}
```

Dependencies are compared between areas (the deepest pair of sibling areas, as flows are), from the imports of the
changed files before and after the PR. For `friday` PRs both sides are read with read-only git plumbing when the base
and head commits exist in the clone (never fetched); otherwise `basis` is `unavailable` with a note. A scenario may
author `plan` inputs (`imports: [{from, to, status}]`, `endpoints: [{status, method, path, file, request?, response?}]`,
`resources: [{status, kind | name, file}]`, paths at the head), which the server resolves and routes.
A dependency the PR adds is flagged when it creates a mutual import, closes a cycle, runs upward, crosses islands, or
breaks a flow rule of the land-use plan (`forbidden`); the flags are those of its flow after the PR, only on
dependencies that gain imports (one that loses imports has none). An added endpoint whose router already has a gate
joins it (`gateId`, `bridgeId`; a scenario endpoint joins the handler file's gate sharing at least two leading path
segments); on a new router it forms a new gate: `gateId` and `bridgeId` are null and the client draws it at
`buildingId` (null for a new file). A file the world does not know counts in the area of its directory. The lists
`dependencies`, `endpoints` and `resources` are complete (never cut; only `examples` is capped). Every dependency and
resource use rides segments of the current `World.network` (`segments` are ids that exist there, `points` follow
them exactly, as for flows): the flow's own path when the pair has a flow, else the shortest path over the shown
segments between the two areas' entrances (or an entrance of the area and the resource). The agent's `flagged-flow`
observation of a turn whose plan was computed names exactly the flagged dependencies that gain imports, one observation
each and all of them, worst first (`forbidden`, then `cycle`, `mutual`, `upward`, `cross-city`, then the most added
imports); the client shows the first three and folds the rest.

Rules of the turn (enforced by the server). At most `budget.crews` events may be set to `fix` (default 3, configurable).
`phase` moves `build → inspect → result → accepted`; moving to `result` requires a decision for every event whose
verdict is not `refuted`, except `smell` events (they may be decided, never need it, and nothing about them is sent to
Friday) and the agent's observations. `reset` clears decisions and returns to `build`. Decisions can change only in `build` and `inspect`. Errors of the turn
(409): `crew_limit`, `undecided`, `phase_locked`, `phase_order`; the client shows its own Polish text per code.

The review in the client (`web/src/logic/review.ts`, `web/src/ui/cards/prCard.ts`). The turn API stays the server's;
the owner never sees its phases, the client drives them. Opening a PR (a row of "Pull requesty", its marker on the map,
a card's „Otwórz przegląd PR-a”) is a view with the context bar ("Navigation: one way back"): "PR #n: title", „Przed |
Po” for a refactor proposal, the counts in the four change colours. The camera stays. Every changed building stands at once in its change
colour, the findings stand as bubbles from the start. The card („Przegląd PR-a”): the status line (CI, the review's
verdict, a conflict, Friday waiting, draft; only what the data says), a verdict (how many findings wait), "Zakres" (below), at most three
plan warnings or boundary reasons, then one table „Uwagi” with a decision per row as three buttons „Popraw” (`fix`),
„Odłóż” (`defer`), „Przyjmij” (`accept`); clicking the chosen one again clears it. The table, the verdict and the
bubbles hold what Friday raised (`review`, `codemap`) and scenario events; `smell` events (code smells of the changed
buildings) show only with the layer "Jakość kodu", as a separate folded group under the table („Zapachy kodu w
zmienionych plikach (12)”), are never counted as waiting and never block the button. A review with no finding says so
calmly („Recenzja bez uwag. Nic do zdecydowania.”); the status chips (a red CI) carry what to act on. The limit is said as a plain
constraint: „Najwyżej 3 uwagi do poprawy w jednym przeglądzie (jedna runda poprawek agenta).” („Popraw” of the other
rows is disabled with it as the tooltip). One primary button says what happens: „Zapisz decyzje”, in prod mode „Wyślij
decyzje do Friday” when Friday waits for them; it is disabled with the reason under it („Zdecyduj jeszcze o N uwagach.”,
„Nie ma uwag do decyzji: nic do zapisania.”). It moves the server's phases `build → inspect → result` in order. After
it the same card shows the outcome in one line („Decyzje zapisane tylko w Code City: 2 do poprawy, 1 odłożona, 0
przyjętych.”, or „wysłane do Friday”) and „Zmień decyzje” (`reset`, then the same decisions set again). In prod mode a
PR with a code map then offers „Zatwierdź mapę kodu w Friday” (or „Wyślij recenzję mapy kodu do Friday” with drafts
waiting), which moves to `accepted`. There are no separate result or acceptance screens and no turn, crew or phase
words in the GUI. Everything else (the changes, how the agent worked, the rest of the plan) is
folded under "Więcej". Keys: N/P next/previous finding, 1/2/3 the decision of the selected finding, 0 clears it, P „Przed | Po” of a proposal.

### What a change does (the change card)

During a review the owner clicks a changed building, or the change icon floating above it, to judge whether the
change of that file is justified. The answer is one card about the change, not about the building:

```
ChangeDetail {
  path, from: path|null, status, buildingId: id|null, annex: string|null,     // as in Step.changes
  basis: "diff"|"scenario"|"refactor"|"unavailable",   // diff = both blobs read from the clone (never fetched)
  note: string|null,                                    // Polish, when the basis is not "diff" or the diff is partial
  additions: int|null, deletions: int|null,
  nature: "new"|"deleted"|"moved"|"cosmetic"|"code"|"unknown",
          // moved = renamed or moved with identical content; cosmetic = only comments, whitespace or formatting differ
          //   (token streams without comments are equal); code = anything else
  verdict: {text, tone: "ok"|"warn"|"bad"},             // Polish, one line: what kind of change this is
  reasons: [{kind, tone, text, ref: Ref|null}],         // every signal found, worst first; the client shows three
  role: string|null,                                    // the file's role in this PR from Friday's code map, if any
  functions: [{name, status: "added"|"removed"|"changed", line: int|null, ccBefore: int|null, ccAfter: int|null,
               nlocBefore: int|null, nlocAfter: int|null}],
  imports:   [{status: "added"|"removed", path, buildingId: id|null, areaId: id|null}],
  usedBy:    [{path, buildingId: id|null, areaId: id|null}],   // the files that import it after the PR, tests left out ([] when unknown)
  endpoints: [{status: "added"|"removed"|"modified", method, path, endpointId: id|null, callers: int}],
  shapes:    [{status: "added"|"removed"|"modified", name, shapeId: id|null, fields: {added: [string], removed: [string]}}],
  tests:     {changed: [path], hasTests: bool|null},   // test files of this building changed in the same PR
  diff: {hunks: [{header, oldStart, newStart, lines: [string]}], truncated: bool} | null   // unified diff of the file
}
Ref = {t: "ev"|"b"|"a"|"ep"|"sh"|"dep", id}            // what a reason points at (event, building, area, endpoint, shape,
                                                        // plan dependency by its index in Turn.plan.dependencies)
```

Everything is computed without a model, from read-only git plumbing, the analysis of both blobs (cached per blob sha
as the scan is) and the turn. `functions` compares the functions of both sides by name: `changed` when the name exists
on both sides and a changed line of the diff falls inside it; `imports`, `endpoints` and `shapes` compare the analysis
of both blobs (`callers` = routes of the world that call the endpoint today). `tests.changed`: files of the PR that are
tests of this building (its tests annex, a test named after it or a test that imports it). `diff` is
`git diff <base> <head> -- <path>` (with the rename's old path), capped at 600 lines (`truncated`); null for scenario
changes and when the commits are not in the clone. For a `scenario` PR only what the scenario says is known (status,
counts, events, plan); a `refactor` move has `nature: "moved"`. Sensitive paths are refused as for `/source`.

Reasons (`kind`, in this order of weight; tone in brackets):
- `finding`: a review event of the turn in this file (its severity; `ref` the event), each one its own reason;
- `dependency`: a plan dependency that gains imports from this file and is flagged (`forbidden`/`cycle` bad,
  `mutual`/`upward`/`cross-city` warn; `ref` the dependency);
- `endpoint`: an endpoint removed or its contract changed while frontend routes call it (bad when removed, warn when
  changed; text names the number of callers); an added endpoint is info (`ok`);
- `resource`: a new resource use from this file, `bypass` warn;
- `complexity`: a function whose cyclomatic complexity crosses the limit 10 in this PR or grows by 5 or more above
  it (warn), or the file crossing 400 lines of code (warn);
- `tests`: a logic file (not `component`, `page`, `layout`, `config`, `other`) with 20 or more added lines and no test
  of it changed in the PR (warn: "Zmiana logiki bez zmiany testów");
- `outlier`: the only changed file of the PR in its top-level district while the PR changes 4 or more files elsewhere
  (warn: "Jedyny plik PR-a w tej dzielnicy: sprawdź, czy należy do tej zmiany");
- `shape`: fields added to or removed from a shape that other buildings use (warn when removed, ok when added);
- `cosmetic`: only comments or formatting (ok: "Tylko komentarze i formatowanie").
The verdict tone is the worst reason's tone (ok without reasons). The verdict text says what the change does
(Polish, short): for example "Nowy plik: 6 funkcji", "Zmienia 2 funkcje, dodaje 1", "Przeniesiony bez zmian treści",
"Tylko komentarze i formatowanie", "Usunięty plik (3 budynki go importowały)".

`role` comes from the newest finished code map of this PR in Friday's database (`code_maps`, read-only) whose node
names this file; without a code map it is null. Code City never calls a model for this card.

Details the server pins down:
- Functions are those of the scan's metrics (lizard, else the fallback) with their last line; Python methods and
  nested functions are qualified (`Class.method`, `outer.inner`); two functions of one name in a file are paired by
  their order; anonymous functions (callbacks) are left out, a change in one counts for the named function around
  it. `line` is the head line (the base line for `removed`); the list is changed, then added, then removed.
- `cosmetic`: Python: equal syntax trees once docstrings are dropped (a docstring-only change is cosmetic; the token
  stream without comments and layout when a side does not parse); TS/JS: equal token streams without comments, `;`
  and trailing commas; any other file: equal words. A `modified` file with an unchanged blob is cosmetic.
- `finding`: events with source `review`, `scenario` or `codemap` whose `file` is the path (or the old path);
  `refuted` ones are no reason; tone from the severity (`info` is `ok`). Smell events and the agent's observations
  are not reasons of the card (`complexity` covers what the change does to the metrics).
- `endpoint`: several added endpoints of the file make one reason ("5 nowych endpointów: ..."). `resource`: a new use
  without `bypass` is `ok`. `shape` also names a new shape other buildings use (`ok`) and a removed one (`warn`).
- `complexity` and `tests` never apply to test files; `tests` applies to the main file only (`annex` null), with
  `nature` `code` or `new`, and also not to `infra`; `additions` is the numstat of the file.
- `outlier`: the district of a change is that of its building or its site; changes with neither (tests, data-only
  files, documents) count for no district. No outlier for a moved file or a refactor proposal.
- `tests.changed`: changed files of the PR in the building's `tests` annex, named after its main file (the stem rule
  of the `hasTests` matcher) or paired with it by the matcher at either end of the PR (imports). `hasTests` is the
  building's; for a new file true when a test at the head pairs with it, else null.
- `scenario`: imports, endpoints and resource uses are the scenario's `plan` inputs naming this file; `nature` is
  `new`/`deleted` from the status, else `unknown`. `refactor`: moves are `moved`, an add carries its `imports`, a rewire
  its dropped and added import (`nature: code`). `unavailable`: `additions`/`deletions` as the turn knows them
  (usually null), no functions, no diff.
- Verdict texts: "Nowy plik: 6 funkcji" (or its lines when it has no function), "Usunięty plik (3 budynki go
  importowały)", "Przeniesiony bez zmian treści", "Tylko komentarze i formatowanie", "Zmienia 2 funkcje, dodaje 1,
  usuwa 1" (then the shapes, "zmienia importy" or "zmienia kod poza funkcjami (+a/-d)" when no function changes),
  followed by the endpoints ("5 nowych endpointów", "usuwa 1 endpoint"); a renamed file with changes starts with
  "Przeniesiony i zmieniony: "; `unknown`: "Zmiana pliku: szczegóły niedostępne".
- Errors: 400 `bad_path` (no path), 403 `sensitive` (the path or the old path of the change), 404 `not_found`, 502
  `git_error`. When a code map names a file with several nodes, the module node's role wins.

Client. The change icon above a changed building, a ghost building on a provisional site and the tinted annex of a
satellite change are clickable and select the change (`sel=ch:<path>`, URL-encoded); the building card in a turn
starts with the change line, which opens the same card. The change card shows the verdict, three reasons (links to
their `ref`), the code map role when known, and the actions "Pokaż zmiany" (the diff, coloured additions and deletions,
hunk by hunk), "Budynek" (the building card) and "‹ Poprzednia · n z N · Następna ›" walking the changes of the turn in
step order. Functions, imports, endpoints, shapes, tests and the line counts wait in "Więcej". The
card works in the "Przed" view of a refactor proposal; in "Po" the change line of a building opens it too.

### Pull requests: the network

A PR is drawn as a web: every edited file in blue (new green, deleted red, moved yellow) with the dependency arrows of all of them at
once (`streets?prId=`): what they import, who imports them, and the imports between them (always drawn; the other two follow "Zależy od" and
"Używają go"). New files have no building yet: the client routes theirs from the change details, for at most 12 of them. The files at
the other ends stay in colour, the rest is dimmed. The web stays while a building, an estate, a finding, a change or one of its arrows is
selected; a data shape or a flow shows its own. An arrow opens the card of its imports.

"Zakres" on the card (`web/src/logic/prScope.ts`): changed files and estates, files around them that use them and that they use, estates
those add. `duży`: over twice the estates a PR of the project usually touches (the median of the agents' statistics; without one 3), never at
3 or fewer, or over 40 files; `mały`: at most the usual number and 10 files; else `zwykły`.

### The town after a pull request (refactor proposals)

A scenario may describe a reorganisation of files instead of authoring changes by hand:

```
refactor: {
  moves:   [{from: path, to: path}],                 // a file moves; everything that imports it follows
  adds:    [{path, nloc: int, kind: BuildingKind|null, imports: [path]}],   // new files (paths after the moves)
  deletes: [path],
  rewires: [{file: path, drop: path|null, add: path|null}],                 // a file stops importing one file and/or starts importing another (paths after the moves)
  note: string|null
}
```

From it the server derives the scenario's `pr.changes` (`renamed` for moves, `added`, `deleted`, `modified` for rewired
files; authored `changes` win when present) and builds **the town after the PR**: the analysed files of the scanned ref
with the refactor applied (moved files keep their content, endpoints, shapes and metrics under the new path; imports
are remapped), run through the same world builder. Everything that exists keeps its place (the persisted geography is
used and never written); a new directory becomes a new estate placed by the usual rules for a new area; a moved
building gets a lot in its new area and leaves its old lot empty. One exception, **a split**: a new directory (no file of
the scanned ref lies in it) under an estate, into which only that estate's own buildings move (not those of its
sub-estates: a move between sub-estates is no split; never an estate of a component root), is a new sub-estate of that
estate, and the estate's interior is laid out again (see "Estate split", "Po"). The after-world starts from a copy of
the current world's coast fields and avenue plans, so islands whose districts did not change are not computed again. `Turn.after` is true and
`GET .../prs/{prId}/world` returns that world (404 `no_after_world` for a PR without a refactor). A moved file keeps
the ids derived from its old path (its gate, shapes and endpoints), so its gate keeps its bridge. A refactor that does
not fit the scan fails the turn and the world with a Polish message: 400 `bad_refactor` (malformed, or a path that
does not exist), 409 `refactor_conflict` (a move or an add onto an existing file). For such a turn `Turn.plan` has `basis: "refactor"` and is the difference between the two worlds' dependencies,
endpoints and resource uses, told in terms of the town AFTER: its area ids, flow ids, flags, `points` and `segments`
are those of the after-world (a dependency is compared between the deepest sibling areas of the after-world; an end
that exists only before, a removed estate, is its nearest ancestor there). Nothing is attributed to an ancestor of an
estate that the refactor creates. The client draws the plan changes and warnings of a refactor only on the "Po" map;
on "Przed" it shows the changed buildings and where they move. `plan.note` carries the refactor's `note`. A new
district of the after-world is placed, among the free places the usual rules allow, nearest to the bridgehead of its
own gate when it has one, else nearest to the districts it exchanges most imports with.

```
Context {path, name, status: "added"|"removed"|"changed",
         areaIdBefore: id|null, areaIdAfter: id|null,      // ids in the current world and in the world after
         before: Boundary|null, after: Boundary|null}
```

`Turn.contexts` lists the estates whose `boundary` differs between the two worlds (new estates first, then by the size
of the change), at most 8. The client shows the PR on either map with one switch **Przed | Po**: "Przed" is the
current town with the change colours as for any turn; "Po" is the town after, with the same colours on the moved,
new and rewired buildings, new estates outlined in green, and a sealed new estate behind its wall. The PR card says
per context in one line what changed at the boundary ("superadmin: nowe osiedle za murem, 1 brama, 1 wejście,
wychodzi do 4 osiedli").

## Navigation: one way back

Everything that takes over the map is a *view*: a process (`uc`), a pull request's review (`pr`), the chronicle (`chronicle`), the plan of an estate split (`split`, see "Estate split"). Client only (`web/src/logic/nav.ts` pure,
`web/src/app/nav.ts`, `web/src/ui/contextBar.ts`, `web/src/ui/sideList.ts`).

- **The context bar.** While a view is on, one bar stands at the top of the map, centred (phones: full width under the
  top bar), and it is the only thing that floats over the map besides the selection bar. First a touch-sized „← Mapa”,
  then the back step when there is one („‹ Procesy”, „‹ Pull requesty”, „‹ Kronika”), then what is shown
  in plain words („Proces: …”, „PR #987: …”, „Kronika: …”), then a few controls of the
  view (a process's play and stop counter; a PR's „Przed | Po” and change counts) and „Pokaż na mapie”. The chronicle's own card has no × of its own.
- **„← Mapa”** leaves every view and gives back what the map showed before the first view: selection, street context, layers, lens and Plan | Ruch. A list of the left column closes with it. The camera stays where it is.
- **Esc** does the same in one press when nothing is on top: a dialog, the source view, a diff, the inside of a
  building, a card picked over the view (a finding, a building) close first, one press each. No second press is ever needed to leave.
- **The browser's Back** does the same: entering the first view pushes one history entry (the URL with `pr=` or `uc=`),
  leaving it by „← Mapa” or Esc steps back over that entry, and Back while a view is on leaves it (`popstate`). Forward
  onto a view's URL opens it again. A deep link (`?pr=…`, `?uc=…`) reloads into the same view; the plain map is put
  under it in the history, so Back goes to the map and not out of the app.
- **Views over views.** A PR opened from the chronicle waits on it: the bar's back step returns to the
  chronicle, „← Mapa” leaves both. Any other view opened while one is on takes its place.
- **The camera is the owner's.** Selecting anything and opening a view never moves it. It flies only when asked to: a search result, a double
  click, the keys 1-9, "+N" markers, a deep link, the stops of a process, "Pokaż" of a notice, and the button „Pokaż na mapie” on the card and on the context bar.
- **Lists in the left column.** „Procesy” and „Pull requesty” are two plain buttons in the top bar (on phones rows of
  „⋯”); each opens a list in the left column in place of „Gdzie patrzeć” („‹ Gdzie patrzeć” gives the column back; on
  phones it is a bottom sheet). „Procesy” is the searchable list of processes in their groups; „Pull requesty” lists
  the open PRs with the same status icon as their markers on the map (from the insights' `sites`: problems first, then
  work in progress, then the rest), searchable by number, title and author. Picking a row opens the view; the list stays
  with its search and scroll, and the bar's back step („‹ Procesy”) returns to it (on phones the sheet comes back).
  Clicking a PR's marker on the map, or its row in „Gdzie patrzeć”, opens the same review.

## Use cases: business processes traced from code

A use case is one business process followed from where it starts (a screen, a button, an HTTP endpoint, a scheduled
job, a background thread, a command) through the functions it calls to the data and the outside world it touches. It is
computed from the code alone, deterministically (no model, no runtime data), and drawn on the map as one journey with
numbered stops.

```
UseCase {id, name, kind: "screen"|"action"|"endpoint"|"job"|"worker"|"cli"|"webhook",
         actor: {kind: "person"|"admin"|"guest"|"system"|"webhook"|"clock"|"queue"|"cli", label, reason, guess: true},
         entry: {path, line, label, function, screens?: [name], declared?: path,
                 trigger?: {event, element, label|null, handler, verb}},
         steps: [Step], buildings: [buildingId], areas: [areaId], resources: [resourceId],
         crosses: {bridges: [bridgeId], gates: [gateId]}, length: int, truncated: bool,
         confidence: "exact"|"partial"}
Step {index, buildingId|null, path, function, line, call: string,
      kind: "call"|"http"|"read"|"write"|"external"|"enqueue", cond: "alt"|"loop"|null, depth,
      routeId|null, endpointId|null, gateId|null, resourceId|null, shapes: [shapeId],
      points: [[x, z], ...], segments: [segmentId]}
```

- `id` is `"uc-" + hash(kind, path, function, label, line)`: stable while the entry point stays where it is.
- `name` reads as a process: who does what, where („Osoba na froncie klika „Zapisz kryterium” na ekranie Limits”,
  „Superadministrator wywołuje POST /api/admin/limits”, „Zegar uruchamia zadanie nightly”, „Operator uruchamia polecenie
  sync”). An action without visible text: `{who} {verb} {element} na ekranie X ({handler or request})`.
- `actor` is a guess from the code (always `guess: true`, `reason` in short Polish, shown as „zgadnięty”). Screens and
  actions: a person on the front end (`person`, „Osoba na froncie”); `admin` („Administrator”, „Superadministrator”)
  when a guard of an endpoint the trace reaches (`Depends(api_superadmin)`, a router's `dependencies=`, a decorator),
  the screen's route, its file or the routes file says admin / superadmin (the strongest wins, the endpoint's guard
  first); `guest` („Gość (bez logowania)”) on login, sign-up, landing, contact and demo routes. Endpoints: the person
  of the front end when a frontend file calls it (the world's routes; role from its guards and path); else `webhook`
  on hook paths (the system named by the path, the handler or the file's imports: GitHub, Telegram, Stripe…, else
  „System zewnętrzny”), `system` „Monitoring” on health / metrics paths, `admin` „… (przez API)” when guarded,
  otherwise `system` „System zewnętrzny”. Message handlers: `webhook` with the system of their imports. Jobs, systemd
  timers and stages of a plugin registry: `clock` („Zegar (harmonogram)”; a stage names the timer or job that runs the
  loop, „Pętla programu” when the project has none). Queue tasks and threads: `queue` („Kolejka”, „Wątek w tle”).
  Commands: `cli` („Operator (CLI)”).
- `entry.trigger` (actions): the event (`onSubmit`), the element's tag (`form`, `Button`), the visible label (null when
  the name had to come from the handler or the request), the handler named in the attribute (`submit`; „funkcja w
  miejscu” for an inline arrow) and the Polish verb („klika”, „zmienia”, „wybiera”, „przełącza”…). The entry step's
  `call` is `{event} na <{element}> „{label}” → {handler}`.
- Entry points. Front end: every screen of the router (`path` + `element`/`Component`, lazy imports, registries of
  pages) is "Otwarcie ekranu X" (what the screen loads); every user action inside a screen or the components it renders
  (`onClick`, `onSubmit`, `onChange`..., `useMutation`, handlers that end in a request) is „label” na ekranie X, the
  label taken from the control's text, `aria-label`, `title` or the form's submit button, else the handler's name, else
  the request. Back end: HTTP endpoints of the world (`webhook` when the path says hook/callback), scheduled jobs
  (APScheduler `add_job`/`scheduled_job`, `schedule.every`, cron-like decorators, stage registries with `plan`/`run`),
  background threads and workers (`Thread(target=)`, executors, Celery tasks), commands (argparse subcommands,
  `click` commands, `if __name__ == "__main__"`), message handlers, and systemd `.timer` units whose service runs a
  command of the project.
- Tracing. Python by `ast` (import aliases, `module.func`, `self`/`cls` methods along the class chain, attributes and
  locals typed by annotation or constructor, a factory's return annotation, nested functions); TypeScript by imported
  identifiers, API client wrappers and the request matched to a world route; handlers wrapped by a call
  (`form.handleSubmit(async (v) => …)`, `debounce(…)`), the project's own mutation hooks (`use…Mutation((base, v) =>
  api.post(…))`, followed like `useMutation`) and the function a mutation names (`mutationFn: save`) are followed. A call into another building is a stop, a
  call inside the same building is followed without a stop; an HTTP request is a stop at the endpoint's building and
  continues in its handler; database reads and writes, files and external systems are stops at a resource. Calls in a
  branch or an `except` are `alt`, in a loop `loop` (a `try` body is not conditional). Order is the source order.
  Plumbing (connections, sessions, migrations, logging setup) and leaves that reach nothing are dropped; a function is
  visited once per use case (cycles end there).
- Limits: a chain of 12 calls and 60 stops per use case; past them `truncated` is true. `confidence` is `partial` when
  the trace is truncated or a project call could not be resolved (dynamic dispatch, an unannotated parameter, a missing
  handler).
- Roads: the road of a step leads from the stop that made the call (not always the previous stop) to its building or
  resource, the shortest path over the shown network (the same drawing rules as flows and routes); an HTTP step uses
  the route of the world. The entry step of an endpoint or webhook comes from outside to the handler's building: a
  person of the front end from the far end of its gate's bridge (else from the gate), an outside system from the gate;
  without segment ids when the world shows no road there. `crosses` lists the bridges and gates on these roads.
- Use cases with a single stop are kept for the back end (an endpoint that only answers) and dropped for screens and
  actions; actions that neither send a request nor touch a resource are dropped.
- Per-file facts are cached by blob (analysis kind `flow`, own version), use cases per (sha, world, analyser version).
  Python facts keep the guards of a function (`g`: dependencies of its parameters and decorators whose names speak of
  roles, auth, users, tokens) and of a module's routers (`rguards`).
  The world JSON does not change.

The client opens them from **Procesy** (a button in the top bar, the list in the left column, see "Navigation: one way
back"): a list grouped as Ekrany i akcje, API, Zadania w tle i harmonogram, Polecenia (CLI),
searchable, each row with the number of stops, estates crossed and resources touched. Choosing one draws the journey
(the actor as a marker at the start: beside the first building for a person, the clock, the queue and the operator, at
the start of the road over the bridge or at the gate for an outside system; roads in order with a moving cart, numbered
stops on buildings, resources at the end with „zapis” / „odczyt”, the rest dimmed) and lists the steps as a story
(who does what, the request through the gate, the handler, the services, the data). The card's verdict starts with the
actor marked „zgadnięty”, the first reason says why; previous/next fly the camera stop by stop, play walks them. URL `uc=<id>`; the context bar reads „Proces: <name>”, its back step returns to the list, „← Mapa”, Esc and Back return to the map.

## Symbols: the search over classes and functions

```
Symbols {sha, files: [[path, buildingId]], symbols: [[name, kind, fileIndex, line]], truncated: bool}
kind: "class"|"interface"|"function"|"method"
```

- Compact on purpose (rows, not objects; served gzipped): `fileIndex` points into `files`; `buildingId` is the building
  the file is (or the building whose annex it is, see "Homesteads"). Files are sorted by path, symbols by line.
- Built from the per-file analysis of the same scan as the world (cached by blob): no file is read again, the world JSON
  does not change. Kept in memory per (sha, world stamp, version) and dropped when a new world is served.
- Python: top-level classes (`class`), their methods with the class name (`StackPack.detect`, `method`), functions and
  nested functions qualified by what encloses them (`detect.inner` in a class: `StackPack.detect.inner`, `function`).
  TypeScript/JavaScript: interfaces, classes, the public methods of a class (`Store.load`), named functions and arrow
  functions; anonymous callbacks are left out. Java: types (`class`, `interface`) and their methods (`Store.load`). Other languages and test files have no symbols. Sensitive paths never.
- Limits: 400 symbols per file, 80 000 per project; past that `truncated` is true.

The client fetches them on the first focus of the search field (not with the world). The search lists them with
the buildings, estates, gates, endpoints, data shapes, resources, abstractions and use cases (Polish type labels:
klasa, interfejs, funkcja, metoda, abstrakcja, proces), exact and prefix name matches first; picking any result
selects it and flies the camera to it. A class or a function selects its building, and the card offers to open the
building's code at that line.

## Owner's view: attention, decisions, agents

Purpose. The owner supervises agents that write and review the code. He has little time and thinks visually. The map
must lead him to the few places that need a human, show why, and let him decide in one click. Everything that a rule can
decide stays with the agents and is shown only as ambient colour in a layer he switches on ("The clean map" below). These rules are binding for every feature below:

- **Attention budget.** At most 5% of the estates are `critical`, at most 20% are `critical` or `bad` and at most 40%
  are `critical`, `bad` or `watch`. Every signal comes with a reason in one sentence and an action.
- **Reasons, not a number.** A score is always shown with its parts (what raised it) and the raw values.
- **Change history over static metrics.** Churn is relative (changed lines / lines of the estate), complexity is a
  density (functions over the limit per 1000 lines), never a raw count that only measures size.
- **Every decision is the last of its kind.** A decision the owner takes on the map is stored as a rule and stops the
  same question from coming back (flow rules below).
- **Colour is the one attention channel**, with a redundant shape or icon per level (colour-vision deficiency).
- **Read-only on the framework.** All framework data (PRs, reviews, work, cost, decisions, risks) is read through
  `friday.py` only, read-only. Nothing is sent to the framework: an order for a refactor is a draft the owner copies.
  The one exception is prod mode (below), and only through Friday's HTTP API.

Estates. An *estate* in this section is an area with at least 3 buildings in its subtree whose parent is the city or a
top-level area (depth 0 or 1); a top-level area with estates below it is not ranked itself when its children cover at
least 80% of its buildings. Every building belongs to at most one ranked estate.

### The clean map: the default view and the layers

Every point on the default map that invites a click is a step in Friday the owner must take, or shows where work is
going on now. Everything else is a layer he switches on himself (client only, `web/src/logic/mapLayers.ts`).

- **Default** (no layer, no PR review, no process): only three families of markers stand over the map. *Decision*: the gold
  marker of an open `OwnerDecision`. *Problem on a PR*: a site with status `waiting-owner`, `ci-failing` or `conflict`
  (a status badge with the PR number). *Work in progress*: a site with status `fixing`, `in-review`, `ready` ("gotowy")
  or `open`, as a smaller calm badge in one neutral blue, no pulse; declutter priority decision > critical > site > assess > bad
  > work > watch. The scaffolding of open PRs (and the cranes of work ordered here) stays in the scene. No estate level
  markers, no smell bubbles at any zoom, no flows, seals or barriers, no plinths and banners of shared buildings, no
  criticality tint; the lens is the neutral `kind`, and insights arriving do not change it.
- **Assessed buildings** carry a bubble with the number of recommended options and cleanups that still wait (`assessment-marks`); it falls with every one
  ordered or ignored and goes at 0. Muted when the file changed after the assessment. A click opens the assessment.
- **Layers**, all off by default, remembered in the browser for all projects (`localStorage`, `codecity:layers`,
  `{quality, deps, agents, foreign}`), switched in the lens bar and in the phone's "⋯":
  - "Jakość kodu": estate level markers (critical, bad, watch) and the ranking with keys 1-9, smell bubbles (close up or
    with their estate selected), a PR review's `smell` events, the lens "Krytyczność". Switching it on applies "Krytyczność" when the lens is `kind`;
    switching it off returns from "Krytyczność" to `kind` (another lens the owner picked stays). Picking
    "Krytyczność" itself switches the layer on.
  - "Zależności": the flows between estates with their seals and barriers, the plinths and banners of shared buildings
    (also under the lens "Wspólne"), and inside the layer the switches "Między osiedlami" (the flows) and "W osiedlu".
  - "Praca agentów": in a PR's review the agents' observations and refuted review findings; the chronicle's marks (trouble,
    repeat work; the chronicle's ground tint stays without it).
  - "Cudze": other people's open PRs with their numbers and the questions about them, above all Friday's "Przejąć gałąź X
    autora Y?" (kind `takeover`). Off: no marker, scaffolding, row or count of theirs anywhere on the map or in "Gdzie
    patrzeć". On: pink badges, and a section "Cudze" apart from the owner's own lists; the header never counts them. "Pull requesty" lists every open PR, other people's last.
- The lenses ("Kolory budynków") are always visible in the lens bar, see "Frame of the window".
- **A subject keeps its own things.** A selected smell shows its bubble, a selected flow its
  flow and seal, a selected finding of a PR's review its bubble, whatever the layers.
- **In a PR's review** the review findings always stand with their decision (undecided ones are the owner's steps). The code smells of the changed buildings (`smell` events) belong to "Jakość kodu": with the layer off they have no row, bubble or count.
- **"Gdzie patrzeć"** lists by default only "Czeka na Ciebie" (decisions), "Problem na PR" and a compact "W toku"; with
  nothing to do one calm line ("Nic nie czeka. Mapa jest czysta."). "Najgorsze osiedla", the watch hint and the window's numbers need "Jakość kodu"; the plan (flows to decide) needs "Jakość kodu" or
  "Zależności". The header counts decisions and PRs with a problem (critical and bad estates with the layer).
- **Picking a row** of "Gdzie patrzeć" keeps the list as it is and marks the row; the camera stays.

`Site.foreign`, `OwnerDecision.foreign` (server, the rule of Friday's "Decyzje → Cudze"): the item's author is none of
Friday's accounts (`settings.gh_login`, `forge_login:*`; unknown login: nobody is foreign), except questions of the
owner's own agent at somebody else's issue; a `takeover` question and the PR it is about are always foreign. Friday's
`authors.extra` of a project file is not read.

### Insights

`GET /api/projects/{key}/insights?days=30` → `Insights`. Not part of the world: it changes with framework data, not
with the commit. Cache at most 60 s. Without a framework database: `hasFriday: false`, framework parts empty or zero,
scores from code only.

```
Insights {
  generatedAt: iso, days: int, hasFriday: bool, sha,
  areas:     [AreaInsight],            // one per ranked estate
  ranking:   [areaId],                 // most critical first, levels critical and bad only, at most 12
  sites:     [Site],                   // open PRs: construction sites that stand right now
  decisions: [OwnerDecision],          // open questions waiting for the owner
  tour:      [Stop],                   // no longer used by the client (the walk was removed), kept for older ones: at most 5 stops + 1 spot check, most important first
  totals:    {costUsd, prs, fixups, failedWork, ownerDecisions, autoDecisions, medianDecisionHours: number|null},
  tourStats: {rated: int, useful: int} // feedback so far (all time), for the hit rate
}
AreaInsight {
  areaId, score: 0..100, level: "critical"|"bad"|"watch"|"ok",
  parts: {churn, complexity, tangle, findings, rework, attention},   // each 0..1: percentile among ranked estates
  raw: {nloc, buildings, changedLines, relChurn, overCc, bigFiles, tangles, flaggedFlows,
        findingsConfirmed, findingsOpen, prs, fixups, failedWork, revertedFiles, riskEvents, costUsd,
        ownerDecisions, autoDecisions,
        reworkPerPr, questionsPerPr, findingsPerKloc},   // the rates behind the rework, attention and findings parts
  reasons: [string],                   // at most 3 plain Polish sentences, strongest part first, with the numbers
  smellIds: [id], flowIds: [id], prIds: [prId]     // prIds: PRs of the window that touched the estate, newest first, at most 20
}
Site {prId, number, title, status: "waiting-owner"|"ci-failing"|"conflict"|"fixing"|"in-review"|"ready"|"open",
      ciState: string|null, ciUrl: string|null, draft: bool, updatedAt, areaIds: [id], buildingIds: [id],   // at most 40 buildings
      newFiles: int, files: int, costUsd, fixups: int, decisionIds: [id],
      foreign: bool}        // somebody else's PR (layer "Cudze"); OwnerDecision has the same field
                                       // ciUrl: link to the failed CI job, only while CI is red (see "CI link")
OwnerDecision {id, kind, question, summary, options: [{key, label}], recommendation: string|null,
      createdAt, ageHours, prNumber: int|null, prId: prId|null, areaIds: [id], buildingIds: [id],
      cityIds: [id]}   // cities of its PR's areas and buildings; for an issue without a PR the cities of the components
                       // the framework classified it into (newest `classifications` row), so it still has a place
Stop {id, kind: "decision"|"site"|"critical-area"|"flow"|"agent-trouble"|"spot-check",
      title, reason,                   // one sentence each, Polish; reason says why now and what it costs
      areaId: id|null, buildingId: id|null, flowId: id|null, prId: prId|null, decisionId: id|null,
      actions: ["open-decision"|"open-turn"|"order-refactor"|"allow-flow"|"forbid-flow"|"look"],
      rating: "useful"|"noise"|null}
```

Score. `score = 100 × (0.25 churn + 0.20 complexity + 0.15 tangle + 0.15 findings + 0.15 rework + 0.10 attention)`
with each part a percentile among the ranked estates of the project (an estate with a raw value of zero gets 0 for that
part). Raw values: `churn` = `relChurn` over `days`; `complexity` = `overCc` per 1000 lines plus `bigFiles` per 10
buildings; `tangle` = tangle smells and flagged flows that touch the estate. The framework parts are rates, so they do
not just measure how many PRs passed through: `findings` = `findingsPerKloc`, confirmed review findings (`bad` weighs 3,
`warn` 1) located in the estate in the window, refuted ones excluded, per 1000 changed lines of the estate in the
window (0 below 200 changed lines); `rework` = `reworkPerPr`, (fixups done + 2 × failed work + 2 × files the agent
changed and had to give back + risk events about agent behaviour) of the PRs that touched the estate, per such PR;
`attention` = `questionsPerPr`, questions the owner had to answer himself about those PRs, per such PR (both 0 below 3
PRs in the window). The absolute numbers stay in `raw` and the reasons give both (average per PR and the total). A PR's
cost and counts are split over the estates it touched in proportion to its files there. Levels by rank, capped by the
attention budget: `critical` = top 5% of estates and score ≥ 60; `bad` = next, up to 20% in total, and score ≥ 45;
`watch` = next, up to 40% in total, and score ≥ 40; else `ok`. With fewer than 20 ranked estates at most one is
`critical`.

Site status, first match: an open owner question on the PR → `waiting-owner`; CI failed → `ci-failing`; not mergeable →
`conflict`; fix or conflict work queued or running → `fixing`; last review missing or older than the head → `in-review`;
last review verdict `take` and CI green → `ready`; else `open`.

CI link (`Site.ciUrl`). Set only for a PR whose `ciState` is `FAILURE` or `ERROR`, else null. From the Friday row of
the head commit in `ci_runs` (`checks`: `[{name, result, url?}]`): the failed checks are those with `result` in
`FAILURE`, `TIMED_OUT`, `STARTUP_FAILURE`, `ACTION_REQUIRED`, `ERROR` (`CANCELLED` is not); a check other than the
summary check `ci-ok` is preferred, `ci-ok` counts only when it is the only failed one; the link is the `url` (GitHub
`detailsUrl`, the job) of the first of them that has one. Without such a url (older rows, a database without
`ci_runs`) the link is the PR's checks page `https://github.com/<repo>/pull/<number>/checks`, but only when the PR's
Friday `url` is a GitHub pull request; for other forges, or no url, `ciUrl` is null. Only `http(s)` links are passed on.
The client shows "Otwórz nieudany job" (new tab, `rel=noreferrer`) on the site card, on the tour stop of the site and
next to the PR in an estate's PR list.

Tour. Order: open owner decisions (oldest first, at most 2), sites that are `ci-failing` or `conflict` for more than a
day or have 3 or more fixups (`agent-trouble`, at most 1), flagged flows with no rule yet (`flow`, strongest first, at
most 1), `critical` estates (at most 2), filled up with `bad` estates to 5 stops. Then one `spot-check`: an estate of
level `ok` that changed in the window, chosen by a hash of the date so it is stable for a day; it guards against
trusting green. A stop rated `noise` does not come back for 14 days. `Stop.id` is stable for the same subject.

`POST /api/projects/{key}/tour/{stopId}/rating` body `{rating: "useful"|"noise"|null}` → `Insights`.

### Flow rules (the land-use plan)

A rule is the owner's standing decision about a flow between two areas. Stored in the app's own database.

```
FlowRule {id, fromAreaId, toAreaId, verdict: "allow"|"forbid", note: string, createdAt}
```

`GET /api/projects/{key}/plan` → `{rules: [FlowRule], forbidden: [flowId], undecided: [flowId]}` (`undecided` = flagged
flows without a rule; `forbidden` = existing flows the owner forbade: these are the violations).
`PUT /api/projects/{key}/plan/rules` body `{fromAreaId, toAreaId, verdict, note}` → the plan (one rule per ordered
pair; the same pair again replaces it). `DELETE /api/projects/{key}/plan/rules/{id}` → the plan.
An allowed flow no longer counts as flagged in scores, the ranking and the tour. A forbidden flow that exists counts
double and yields a stop until it is gone.

### Refactor order

`GET /api/projects/{key}/areas/{areaId}/refactor-draft` → `IssueDraft`: one order for the whole estate instead of one
issue per bubble. Built from a fixed template, no model. Nothing is sent anywhere (in prod mode the owner may send it
to Friday as a new item, see "Prod mode").

```
IssueDraft {title, body: markdown, type: "improvement", components: [componentName], areaId, files: [path]}
```

Body, in Polish: goal in one sentence; why now (the estate's reasons with numbers); the list of problems, worst first,
one clean line each, without repeating title and detail (`` `path:314` — funkcja `f`: złożoność cyklomatyczna 17 (limit 10) ``,
`` `path` — plik ma 435 linii kodu (limit 400) ``, layer and tangle problems one sentence) (at most 15, the rest as a count);
flagged or forbidden flows with the offending imports, never wiring from `entry` buildings (at most 5 per flow); scope limits ("bez zmiany zachowania", "bez zmian poza
osiedlem, chyba że wymaga tego usunięcie zależności"); acceptance criteria the agents can check, only what the listed problems justify (limits met, cycles gone, the listed
imports gone, tests green). The fields match what the framework accepts for a new issue (`title`, `body`, `type`, `components`).

### Chronicle

`GET /api/projects/{key}/chronicle?weeks=12` → `Chronicle`: where the agents built, week by week.

```
Chronicle {weeks: [{start: date, prs: int, costUsd, fixups, failedWork,
                    outcomes: {clean: int, rework: int, trouble: int},          // PRs of the week by outcome, sums to prs
                    areas: [{areaId, files: int, prs: int, outcome: "clean"|"rework"|"trouble",
                             outcomes: {clean, rework, trouble}}],              // same, for the PRs touching the area
                    buildingIds: [id],                       // touched that week, at most 150
                    top: [{prId, number, title, costUsd, fixups, outcome}]}]}   // at most 5 per week, costliest first
```

`outcome` of a PR: `trouble` = the last review before the merge said hold, 2 or more failed work items, or a file had to
be given back; `rework` = 2 or more fixups or exactly 1 failed work item; else `clean`. The `outcome` of an area is
proportional to its PRs that week (`outcomes` of the area): `trouble` when trouble PRs >= 2, or trouble >= 1 and the area had
at most 2 PRs; `rework` when not trouble and rework + trouble >= 1; else `clean`. A PR counts as `trouble` for an area only
when a given-back file lies in that area, or the PR is trouble for a PR-wide reason (hold, 2 or more failed work items) and
the area is the PR's main area (most of the PR's files; ties: all tied areas); for its other areas such a PR counts as
`rework`. Week `outcomes` stay per PR.

### What changed since the last visit

`GET /api/projects/{key}/changes?since=<sha>` (or `?days=n`) → `WhatChanged`: the difference between an older commit of
the ref and the commit of the map served now. Git and static analysis only: no model, nothing written, Friday not called.

```
WhatChanged {from: sha, to: sha, note: string|null, commits: int, filesChanged: int,
             prs: [{number: int|null, title, sha, at}],        // first-parent commits, newest first, at most 100
             moves: [{kind: "class"|"function", name, from: Place, to: Place, prs: [int]}],
             classesAdded, classesRemoved, filesAdded, filesRemoved: [Place],
             filesMoved: [Place & {from: path}],
             areasAdded, areasRemoved: [{path, areaId: string|null}],
             totals: {moves, classesAdded, classesRemoved, filesAdded, filesRemoved, filesMoved, areasAdded, areasRemoved},
             plan: PlanChanges}                                // basis "diff"; see "Pull requests: the review"
Place {path, symbol: string|null, buildingId: string|null, prs: [int]}
```

Lists hold at most 60 entries; `totals` has the real numbers. **A move**: a class, function or method left one place and
one of the same name and sort appeared in another with at least 60% of the same lines (each side used once, the most
similar pair first). A moved class speaks for its methods; a file git calls renamed is in `filesMoved` and its
definitions are not repeated. Functions under 3 lines and functions nested in functions are left out. `prs` are the
merged changes that touched the files, so they are candidates, not proof. Above 1500 changed code files definitions
are not compared and `note` says so. The comparison with an assessment or an order (planned against done) is not made.

**The client** keeps the commit seen last per project in the browser (`localStorage`, `codecity:seen:<key>`). The first
visit only stores it. When a later visit finds another commit, a notice in the bell offers "Co się zmieniło"; so does the notice of a
live refresh, and the "⋯" menu always has it. The window compares with the last visit, or the last 1, 7 or 30 days;
showing the answer since the last visit marks its commit as seen. A row closes the window and shows its place.

### How the agent worked (observations in a turn)

A turn also carries what the framework's records say about how the change was made. These are events with
`source: "agent"`. They are observations: they need no decision and never block acceptance. Kinds:

| kind | when | severity |
|---|---|---|
| `given-back` | the agent changed files it was not allowed to and had to give them back | `bad` |
| `tests-touched` | a risk record says the agent deleted or weakened tests | `bad` (deleted) / `warn` |
| `rework` | 3 or more fixups, or 2 or more failed work items | `warn`, `bad` from 5 fixups or 3 failures |
| `scattered` | the change touched more ranked estates than 90% of the project's PRs of the last 90 days, and at least 4 | `warn` |
| `lookalike` | the change added a file whose name stem equals that of an existing building of the same kind in another area | `warn` |
| `costly` | cost per changed line above the project's 90th percentile, and at least 5 USD | `info` |
| `flagged-flow` | files of the change take part today in a flagged or forbidden flow | `warn`, `bad` if forbidden |

Each has a `title` and a `detail` in Polish with the numbers (and the other file for `lookalike`, the flow for
`flagged-flow`), is located on a building when one applies (`buildingId`), and `evidence` lists the files or records.
`Turn.agent` summarises: `{outcome: "clean"|"rework"|"trouble", costUsd, fixups, failedWork, givenBack: int,
estates: int, medianEstates: number, observations: int}`. `PrSummary` gains `outcome`, `costUsd`, `fixups` and
`observations: int`, and `GET .../prs` accepts `sort=trouble` (trouble first, then rework, each newest first).
Scenario turns have no agent observations, and `Turn.agent` is `null` there and for every turn without a framework
database (their `PrSummary` has `outcome`, `costUsd` and `fixups` null and `observations` 0).

## Prod mode: actions executed by Friday

Purpose. On the machine where Friday runs, the owner may switch on **prod mode** and have some of his clicks on the map
carried out by Friday, instead of only being stored in Code City. Off (the default, and always without the
configuration), everything is as described above: decisions stay in Code City.

Configuration. `[friday] api = "http://127.0.0.1:8766"` (the base URL of Friday's GUI API) and
`prod_token_file = "<path>"` (a file holding a secret token); `gui_url` (optional) is the base URL of Friday's GUI for
links. Prod mode is available for a project only when `api` (http or https) and `prod_token_file` are set, the token
file is readable and not empty, Friday's database is configured and the project has `friday_repo` and not `prod = false`; otherwise the
switch is disabled with the reason as its tooltip ("Tryb prod wyłączony w konfiguracji" without the keys). Friday's
project (app) name, needed for new items and links, is the project's `friday_app` or the newest `app` of the
repository's rows in Friday's `decisions`, `code_maps` or `new_items`.

Hard rule. Code City writes to Friday only through Friday's HTTP API, only in prod mode and only with the token (the one
exceptions: ordering a refactor assessment, and turning a finding into work, each behind its own switch); it never writes Friday's database (still opened `mode=ro`). Every request: `X-FRIDAY: 1` (Friday's CSRF guard), no
`Origin`, `X-Forwarded-User: codecity` (Friday keeps it as a label in `answered_by`, `approved_by`, reaction marks and
its audit; Friday's logic only tells `auto` apart from a person, so `codecity` acts as the owner and is not trusted
for anything else), JSON body, 15 s timeout, no proxies, no redirects. GET endpoints never call Friday.

Token. The owner types the token once when switching on (kept in the browser's `localStorage`; the switch's state is
per tab in `sessionStorage`). Every `POST .../friday/actions` and `.../friday/token` must carry `X-Codecity-Token` equal
to the token file's content (stripped; compared in constant time; the file is read on each request); a missing or
wrong token is 403 `prod_token` (the client forgets the token and switches off). The token is never logged, stored by
the server or sent to Friday.

```
ProdStatus    {available, reason: string|null, guiUrl: string|null,         // guiUrl: Friday's decisions screen
               costs: {stage: avgUsd},                                     // real average per model run from model_runs (this repo)
               history: [ProdLogEntry],                                    // newest first, at most 20
               app: string|null,                                           // Friday's project name (friday_app or its database)
               ask: {enabled, reason: string|null, blocked}}               // "Zgłoś do Friday" (below); blocked: ask_friday = false
ProdLogEntry  {id, at, kind, target, fridayStatus: int|null, ok: bool, summary}   // target e.g. "decision:11#7", "codemap:3#f1", "area:a-x", "file:app/x.py#f:12"
FridayTargets {available, reason, prId, costs, guiUrl,                     // guiUrl: the PR in Friday's GUI
               review: {decisionId, question, options: [{key, label}], headSha, reviewId, matches: bool, reason, guiUrl} | null,
               reviewReason: string|null,                                  // why a review answer is not possible now
               codeMap: {id, state, headSha, current: bool, open: bool, approved: bool, drafts: int, guiUrl} | null}
ProdAction    {kind: "review-answer"|"decision-answer"|"codemap-reaction"|"codemap-approve"|"new-item",
               // also "assess-order" {assessmentId, options: [id], note?, implement?} (see "Refactor assessments")
               prId?, eventIds?, decisionId?, option?, codeMapId?, finding?, action?, areaId?}
ProdResult    {ok: true, fridayStatus, summary, action: ProdLogEntry, guiUrl}
```

`review.matches`: Friday's open `review` decision asks about the commit (`context.head_sha`) of the review the turn's
`review` events come from; otherwise its `reason` says to refresh the turn or answer in Friday.

Mapping. Each kind is validated against Friday's current data (read-only database) before Friday is called:

| Code City action | kind | Friday request | Checked first (error) |
|---|---|---|---|
| "Wyślij decyzje do Friday" with review findings set to "Popraw" | `review-answer` `{prId, eventIds}` | `POST /api/decisions/{id}/answers` `{option: "fix", findings: [indices]}` | an open `review` decision of the PR (409 `not_waiting`: "Friday nie czeka teraz na decyzje o uwagach z recenzji tego PR."), of the same commit as the turn's review (409 `stale_review`), every id a finding of that review (400 `bad_event`), at most 20 |
| "Wyślij decyzje do Friday" with no review finding set to "Popraw" (only "Odłóż", "Przyjmij") | `review-answer` `{prId, eventIds: []}` | same, `{option: "ignore"}` | as above |
| "Wyślij decyzje do Friday" with decided `codemap` findings | `codemap-reaction` `{codeMapId, finding, action}` (fix → `fix`, defer → `issue`, accept → `ignore`) | `POST /api/code-maps/{id}/reactions` `{finding, action, note: "", remember: "none"}`: a draft in Friday | the map is the project's, finished, of the PR's current head, the PR open (409 `stale_map`, `map_not_ready`, `pr_closed`), the finding exists (404) and has no sent reaction (409 `already_sent`) |
| "Zatwierdź mapę kodu w Friday" (with drafts waiting: "Wyślij recenzję mapy kodu do Friday") on a PR with a code map, after the decisions | `codemap-approve` `{prId}` | no drafts: `PUT /api/code-maps/{id}/approval`; drafts waiting: `POST /api/code-maps/{id}/reviews` (sends them: fixes as one fixup, issues queued; approves when there is no fix) | the newest map of the PR as above (409 `no_code_map`, `nothing_to_do` when already approved without drafts) |
| "Czeka na Ciebie", or "Friday czeka na Twoją decyzję" on the PR card (every open decision of that PR except `review`, e.g. the merge): an option of an open decision | `decision-answer` `{decisionId, option}` | `POST /api/decisions/{id}/answers` `{option}` | the decision is the project's (404), open (409 `not_waiting`), the option one of its keys (400 `bad_option`) |
| "Zleć refaktor": "Wyślij do Friday" | `new-item` `{areaId}` | `POST /api/new-items` `{app, repo, title, body, type, components}` | the draft is built on the server from the same template as `refactor-draft` (never taken from the browser); Friday's app name known (409 `no_app`) |

No `note` is sent with an answer: Friday passes an answer's note to the fixer as the owner's instructions.
Friday's errors (`{error: "..."}`) come back as 502 `friday_rejected` with `fridayStatus` and a Polish sentence
around Friday's own text; no answer in 15 s is 504 `friday_timeout` ("sprawdź w Friday, czy akcja się wykonała");
no connection is 502 `friday_unreachable`. One action runs at a time. Every call that reached or tried to reach Friday
is recorded in Code City's own table `prod_actions` (time, kind, target, method, path, body, Friday's status, ok,
summary, `friday_ref`: the id of the item Friday queued, `new_items.id`, for the kinds that make one: `{id}` of
`POST /api/new-items`, `{issue}` of an assessment's order; NULL otherwise and in rows from before the column), shown as
"Historia akcji".

Stays local, also in prod mode ("tylko w Code City" on their buttons): flow rules (allow / forbid), moving estates,
ratings of the walk's stops, and the per-finding decision buttons themselves (they are sent by "Wyślij decyzje do Friday").
Hypothetical (scenario) PRs never reach Friday.

Client. A checkbox "Tryb prod" next to "Sterowanie" and "Legenda" in the camera corner (on phones a row of the "⋯"
menu), disabled with the reason as its tooltip when not available. Switching on asks for the token and checks it
(`.../friday/token`). While on: a thin red frame around the viewport and a small red label "PROD: akcje idą do Friday"
at its top edge, which opens "Historia akcji" (the last actions, a link to Friday, "Wyłącz tryb prod"); buttons that
go to Friday carry a red marker, buttons with no Friday counterpart say "tylko w Code City", and the note under the review's primary button
says whether the decisions will reach Friday or why not (the button itself reads "Zapisz decyzje" when they will not). Every action first shows a confirmation dialog listing each
request: what Friday will do, the consequence (commits on the PR branch, an issue on GitHub, the merge gate released),
the model cost with the real average from `model_runs` for that stage when known, and a link to the item in Friday's
GUI when `gui_url` is set; "Wykonaj w Friday" sends the steps one by one, the first failure stops the rest and the
decisions stay open. Turning prod mode off returns to the behaviour without it.

### Zgłoś do Friday: a written or dictated request

Purpose. The owner looks at a building (say, in the wrong package), writes or dictates what he wants done and sends
it; Friday turns it into an issue draft and processes it like any dictation from its own GUI.

Window. Opened by "Zgłoś do Friday" on the selection bar (every kind of selection), on the building and estate cards,
in the inside view of a building, and by the key `Z` (also with nothing selected). It holds: the context as removable
chips, a text field, a mic button (the browser's Web Speech API, `SpeechRecognition` / `webkitSpeechRecognition`,
`pl-PL`, continuous with the interim text shown live; hidden when the browser has none), the checkbox "Przygotuj jako
szkic" (tooltip: "Szybka wstępna implementacja: zobaczysz zmiany w kodzie i testy. Bez recenzji i poprawek, może być
niepełna. Po zatwierdzeniu Friday dokończy ją normalnie."), what Friday will do with it, the preview of the exact request
("Podgląd żądania do Friday") and "Wyślij do Friday" (red marker in prod mode). Esc closes it (the Escape stack),
Ctrl+Enter sends, a click beside it closes it only while the text is empty. The window is its own confirmation: it
shows the request, the consequence and the real average cost of Friday's `issuedraft` stage when known.

Context. Gathered from the app state and written as one Polish preamble in front of the text, `Kontekst z Code City:
<chip>; <chip>.` + an empty line + the text (no preamble when every chip was removed). Chips: the project (name, ref,
short sha); the PR of an open turn (not for scenarios); then the selected object: a building (`plik <path> (osiedle
<path>, wyspa <name>)`) with the class or function picked in the search (`klasa lub funkcja <name> w linii <n>`), or the
file of the inside view with its lit lines (`linie <a>-<b>`); an estate (`osiedle <path> (<n> budynków, wyspa <name>)`);
a gate; an endpoint (`endpoint GET /api/x (funkcja f w pliku <path>)`), for a road also its caller; a data shape; a
flow between estates; a finding of the turn; the file of a change card.

Sending. Only in prod mode (the switch on, the token in this browser); otherwise the window still opens with the
preview and the button disabled: "Tryb prod wyłączony: nic nie zostanie wysłane" (plus the configuration's reason, or
"Włącz „Tryb prod” w rogu ekranu, żeby wysłać."). A project with `ask_friday = false` (discreet projects) never sends:
the button says so in any mode, the server refuses it (`ProjectSummary.askFriday`, `ProdStatus.ask.blocked`).

```
POST /api/projects/{key}/friday/dictation    X-Codecity-Token
     {transcript, source: "speech"|"text" (default text), draft: bool (default false), target?: string}
  -> {ok: true, fridayStatus, summary, action: ProdLogEntry, item: {id, state}, guiUrl}     // guiUrl: Friday's items screen
```

Checks in order: the token (403 `prod_token`, or 403 `prod_off` without the token configuration), `ask_friday`
(403 `ask_blocked`), prod mode available for the project (409 `prod_off` with the reason), the body (400 `bad_request`;
transcript non-empty, at most 16000 characters, Friday's dictation limit: 400 `too_long`), Friday's app name (409
`no_app`). Then Friday's `POST /api/dictations` gets exactly `{app, transcript, source, draft}` (`transcript` as the
browser sent and previewed it; `target` only names the log entry, kind `dictation`), with the headers and error mapping
of every prod action. `source` is `speech` when the mic added text, else `text`: Friday orders the implementation of a
dictated request at once, a typed one only becomes an issue (Friday's `pa_stages.dictation`). After sending: a toast
"Friday analizuje zgłoszenie #<id>. Issue na GitHubie założy runner." with "Otwórz w Friday" when `gui_url` is set.

## Questions about the code

"Zapytaj" (key Q) on every card, the selection bar and inside a building opens a conversation about the selected place: a file (with the line of
a class or the marked lines), an estate's directory, a dependency, a data shape, an endpoint, a finding, or the open PR as a whole.
Friday's model reads the files and answers (`server/codecity/questions.py`, `web/src/app/questions.ts`). The same switch as the assessments
(`[friday] assess`, header `X-Codecity-Assess: 1`, never with `ask_friday = false`), no prod mode: nothing is written to GitHub.

```
GET  /api/projects/{key}/questions?path=&prId=  -> {enabled, reason, thread: int|null, pending: bool,
                                                    messages: [{id, role: "user"|"assistant", text, about: string|null, pending, createdAt}]}   // the last 30
POST /api/projects/{key}/questions              X-Codecity-Assess: 1
     {question, path?, line?, label?, prId?, thread?} -> {thread}
```

Without a PR a question goes to Friday's `POST /api/code-questions` (a thread per place, the newest one of the path is shown, `thread` goes on
with it; an older Friday: 502 `friday_old`). With `prId` it goes to the PR's own conversation (`POST /api/items/{owner}/{repo}/{n}/messages`), its first line
quoting the place, and the model reads the PR's commit. Answers are read from Friday's `messages` table; the client polls every 2.5 s while
one is pending, and an answer that comes with the window closed is a notice in the bell. Sensitive paths are refused (403).

## Refactor assessments: ordered here, made by Friday

Purpose. The owner points at a class, function, data entity or whole file and asks how to refactor it. Friday calls the
model, keeps the assessment (its table `refactor_assessments`, shared with its code maps) and later carries out the options
the owner chose. Code City only orders and shows; it never calls a model.

Switch. `[friday] assess = true` with `[friday] api`, Friday's database and the project's `friday_repo`. It is separate
from prod mode and needs no token. A project with `ask_friday = false` can never order one. `ProjectSummary.assess` says
whether the button is shown.

```
GET  /api/projects/{key}/assessments?path=   -> {enabled, reason: string|null, avgUsd: number|null, items: [AssessRow]}
GET  /api/projects/{key}/assessment-marks    -> {items: [{id, path, buildingId, options, cleanups, open, atHead}]}   // newest whole-file assessment per building's file
GET  /api/projects/{key}/assessments/{id}    -> AssessRow + {data: {verdict, summary, reasons, responsibilities, matrix, options} | null}
POST /api/projects/{key}/assessments         X-Codecity-Assess: 1
     {kind: "class"|"function"|"entity"|"module", path, symbol?, line?, focus?, refresh?, prId?}  -> {id}
AssessRow {id, repo, number: int|null, kind, path, symbol, line, focus, state: "queued"|"running"|"done"|"failed", requestedAt,
           finishedAt, sha, error, atHead: bool|null, verdict: "keep"|"change"|null, summary,
           orders: [{id, options, destination: "issue"|"review", draft, work, issue}]}
```

The GETs read Friday's database (read-only) and never call Friday; `items` holds the newest assessment of every question
(PR, element, focus) of the file. `atHead`: the file is the same now as at the assessed commit (other commits do not make an
assessment old). `data` has the shape of Friday's API (its `docs/api.md`). `focus` is the kind of option asked
about directly (`split_entity`, `split_function`, `move_domain`, ...), empty = a full assessment. `prId`: the code of that
PR instead of the default branch. The header `X-Codecity-Assess` keeps other origins from ordering (it forces a CORS
preflight, which is never granted). The POST becomes Friday's `POST /api/refactor-assessments` and is recorded in "Historia
akcji" (kind `assessment`). Errors: 403 `assess_header`, 403 / 409 `assess_off`, 403 `sensitive`, 400 `bad_request`, then
Friday's as in prod mode. Friday's own limits hold (cost per assessment, model calls per day).

`data` besides what older assessments have: `responsibilities[]` with `fit` (`stay` | `extract` | `move`), `reason`, `parts`,
`nloc`; `options[].lines` (what calls for a design pattern); `cleanups: [{id, kind, title, fix, lines}]`, ordered like options.

Client. First the assessment, then the actions. The building card's section "Przebudowa" has one button, "Oceń refaktor"
(`kind: "module"`, no `focus`); it shows "AI ocenia…" (polled every 2.5 s) and then the verdict with a row per responsibility: size
and "zostaw" / "warto wydzielić" / "przenieś do innej domeny". "Szczegóły i akcje" opens the window: under each responsibility
stand only the options Friday found for it, with a button that says what happens ("Wydziel", "Przenieś", "Podziel", "Zastosuj"
for a pattern), "Issue" and "Ignoruj" (the endpoints and keys of "Findings of a file"); options that are not recommended
are folded, the functions of a responsibility unfold from its size. "Porządki" are ticked and sent together as one order
(one PR), or ignored one by one. An assessment without `cleanups` is an older one: it says so and offers "Oceń od nowa".
"Oceń refaktor" on a data shape's card opens the same window for that shape. A question answered for the current commit opens that
answer instead of a new model call. In a turn of an open Friday PR that changes the file, the PR's code is assessed. Where
assessments are off the button is disabled and the reason stands under it. Recommended options are also rows of "Do poprawy".
The action `assess-order` of prod mode (several options in one order, with a note) stays in the API.

## Estate split: a package plan from Friday

Purpose. An estate (a directory of 8 to 400 code files) grew too many roles. Friday's assessment of `kind: "package"`
proposes smaller estates (sub-packages), the files of each, what stays in the package, the steps in a safe order and the
imports to rewrite; the owner decides per proposed estate, asks for a new version, and approves the plan, which Friday
turns into one issue per estate, in step order. Code City orders and shows; it never calls a model.

Switches. Ordering a plan or a new version: those of "Refactor assessments" (`[friday] assess`, never with
`ask_friday = false`, header `X-Codecity-Assess: 1`). The final order: those of "Findings of a file" (`[friday] orders`).
Both are checked by the server before anything is sent and recorded in "Historia akcji" (kinds `assessment`, target
`package:<path>[#v<id>]`, and `split-order`, target `assessment:<id>`).

```
GET  /api/projects/{key}/assessments?path=<dir>  -> {enabled, reason, ordersEnabled, ordersReason, avgUsd, items: [AssessRow]}
GET  /api/projects/{key}/assessments/{id}        -> AssessRow + {data: PackagePlan|null, revision, revisions: [id], newest,
                                                    request: {note, estateNotes}, issues: {estateId: SplitIssue}, example}
POST /api/projects/{key}/assessments             X-Codecity-Assess: 1
     {kind: "package", path, refresh?, revise?: id, note?, estateNotes?: [{estate, verdict: "keep"|"change"|"drop", note?}]} -> {id}
POST /api/projects/{key}/assessments/{id}/orders X-Codecity-Assess: 1
     {options?: [estateId], implement: bool, note?}  -> {ok, summary, issues: [newItemId], sequence}
GET  /api/projects/{key}/assessments/{id}/world  -> World (the town after the plan, `project.hypothetical: true`)
PackagePlan {verdict: "keep"|"change", summary, reasons, estates: [{id, name, dir, responsibility, files, gate, why, origin,
             fileCount, nloc, importsToRewrite, dependsOn}], core: {files, reason, fileCount, nloc},
             steps: [{step, estate, risk: "low"|"medium"|"high", why, after}], moves: [{from, to, estate}], cycles: [[id]],
             warnings, unassigned, dropped, facts: {path, files, nloc, edges, cochangePairs, commits, langs, module, ...}}
SplitIssue {id, state, number: int|null, title, url: string|null}
```

Rules. `path` is an estate of the map (404 `not_found`), with 8 to 400 code files (400 `too_small` / `too_big`), not
sensitive (403). `note` at most 2000 characters, an estate's note at most 1000 (400 `too_long`); control characters are
removed; nothing else typed in the browser reaches Friday. `revise` (sent to Friday as `parent`) names the version the new one is made from: done (409
`not_ready`), the newest of its chain (409 `stale_version`), the same path; it needs a note or a decision; `estateNotes`
only with `revise`, estates of that version (400 `bad_estate`), "Zmień" with a note, "Zmień" or "Usuń" not for an estate
already ordered (409 `already_sent`). The final order takes the newest version only; `options` default to the estates not
ordered yet; they are sent in step order with `destination: "issue"`. The plan's data is Friday's result in camelCase; the
versions are Friday's chain (`parent_id`: up to the first, down the newest child that did not fail); `request` and
`parent` are read only when Friday's table has those columns. `issues`: the queue items the orders made, with the GitHub
issue's number and state once the runner filed it.

"Po". The plan's `moves` (in step order, plus an `__init__.py` for each new Python package) are a refactor proposal laid
out by the same pipeline as "The town after a pull request", in memory, cached per plan content and map commit. A plan
of another commit whose files moved since: 409 `plan_stale` ("Plan oceniono na commicie abc1234, a mapa pokazuje
def5678: … Zleć nową ocenę osiedla."); a plan that keeps the estate: 404 `no_after_world`.

Layout of "Po" (a split, see "The town after a pull request"). The estate being split keeps its corner and its outer
size when its plates fit, and then nothing outside it moves; its interior is laid out again: one plate per new sub-estate, in the order of the
plan's steps, then the sub-estates it already had (moved whole, their insides as they were), then the files that stay
(its own lots, one group), in rows read left to right, top to bottom, SIBLING_GAP between the plates and BORDER_GAP
inside its border. A plate is sized by its buildings (no spare lots in the after-world) and comes in several shapes
(wide to deep, the lot placement's construction for each); the row breaks and the shapes are those with the least total
depth (line breaking by dynamic programming). Each new sub-estate is an area of the after-world like any other: its own
id, its name relative to the estate, `parentId` the estate, its boundary and wall by the usual rules. When the plates do
not fit (separate estates need lanes between them, so a split estate usually needs more room than one plate of lots), the
estate grows as little as possible (least added area, then the least shift of its corner) where nothing stands: its
ancestors grow with it just enough to keep BORDER_GAP, SIBLING_GAP from siblings and the parent's lots, TOP_GAP from
other districts and resources and off the river; `project.warnings` says so ("Osiedle <dir> po podziale jest większe (41
m wszerz): …"). Every new sub-estate always stands inside the estate being split. When there is no free land to grow
into (the estate boxed in by its siblings and its district's edge), room is made in the after-world only: the estate
grows east and away from the river, and at each level up to the island whatever stands wholly east of the grown area's
old east edge moves east and whatever stands wholly beyond its old edge away from the river moves that way, by the same
amounts (siblings whole with their sub-areas and lots, the parent's own lots, on the island the districts and
resources), while the parent grows by them too. Inserting a strip along a line keeps every gap that was there, so no
two areas come closer than before; the coast and the roads are planned again for the changed island as in any build.
Of the sizes tried, the one moving the fewest districts outside the estate's district, then the smallest, that keeps
ISLAND_GAP from the other islands and stays off the river (else the one growing away from the river only);
`project.warnings` says it in one line ("Po podziale osiedle <dir> potrzebuje więcej miejsca: w tym widoku sąsiednie
osiedla są przesunięte."). The persisted geography is never written.

Older Friday. A Friday without package assessments answers 400 with its list of kinds: Code City says 502
`friday_no_package` ("Friday nie ma jeszcze oceny osiedli: zna tylko oceny class, function, entity, module. …"), derived
from that answer; a Friday waiting for its database migration: 502 `friday_migration`. Never a stack trace.

Examples. A file `local/scenarios/<key>/*.json` with a top-level `assessment` ({kind: "package", path, sha, at, data}) is
an example plan of that project: listed for its path with `example: true` and id `x-<file name>`, shown as "przykład (bez
Friday)", also where assessments are off or Friday is absent. It is read-only: "Popraw propozycję" and "Zatwierdź plan"
are disabled and the server answers 409 `example`. "Po" works as for Friday's plans.

Client (`web/src/logic/split.ts` pure, `web/src/app/split.ts`, `web/src/ui/cards/split.ts`). The estate card has
"Podziel osiedle" from 4 files: enabled from 8 code files where assessments are on, otherwise disabled with the reason; while
Friday works it says "AI ocenia…" (polled every 2.5 s); a plan there is (being made, or done for the current files) opens
instead of a new model call; a cost confirmation comes first. The plan is a view of the navigation (`split`): the context
bar "Podział osiedla: <dir>" with "Przed | Po"; "← Mapa", Esc and Back return the map as it was. Its card: "Wersja 1 · 2 ·
3" (older ones read-only), the verdict line, at most three reasons, ONE table in step order (name and responsibility, a size
bar with the files, imports to rewrite, risk as colour and shape, the decision "Zostaw / Zmień / Usuń", a note field under
"Zmień"), "Zostaje w <package>" folded, the warnings one line each, a note to the whole plan, "Popraw propozycję" (any
decision or note) and "Zatwierdź plan" (no pending change, at least one estate not removed and not ordered; a confirmation
lists the issues in order; "Od razu implementuj" with its cost). A plan that keeps the estate shows "Zostaw jak jest" and
its reasons, no table. A row under the pointer (a tap on phones) keeps only its buildings in colour: "Przed" paints the
files in the colour of the estate they go to, "Po" the new estates (outlined). An estate already ordered shows its issue in
place of the decision. Under 520 px the rows become stacked cells. Opening the plan and entering "Po" frame the estate
being split (in "Po" with its new sub-estates inside). While the after-world loads, the context bar and the card say
"Buduję widok po podziale…" and the switch waits; `project.warnings` of the after-world come as one calm note. In "Po"
each new sub-estate has its outline in the colour of its row and a light wash of it on its plate, readable from the
whole island; a hovered row keeps only its own.

## Findings of a file: fix, issue, ignore

The table "Do poprawy" of a building card: the smells of its file and the recommended options of the file's finished
assessments, one row each, with the owner's decision. Switch for sending: `[friday] orders = true` with `[friday] api`,
Friday's database and the project's `friday_repo`; separate from prod mode and without a token, because it does one thing and
every use is confirmed in the browser. A project with `ask_friday = false` can never order. Ignoring works without it.

```
GET  /api/projects/{key}/findings?path=        -> {canOrder, reason: string|null, ignored: [key], issues: [Issue]}
PUT  /api/projects/{key}/findings/ignored      {key, ignored: bool} -> {ignored: [key]}
POST /api/projects/{key}/findings/orders       X-Codecity-Assess: 1
     {smellId, implement} or {assessmentId, options, implement} -> {ok, summary}   // several options: one issue, one PR
Issue: {number: int|null, title, state: "open"|"closed"|"queued", url: string|null, implement: bool}
```

- `issues` come from Friday's database (read-only): issues whose text names the file, and items of Friday's queue not filed
  yet (`queued`, no number).
- `key` is `smell|<kind>|<file>|<function>` or `option|<file>|<option kind>|<title>`: stable across commits (a line moves, a
  name does not). Ignored keys are kept in Code City's own database and sent nowhere.
- An order becomes one item of Friday's queue (`POST /api/new-items` for a smell, the assessment's order for an option);
  Friday's runner files the issue, and with `implement: true` Friday also starts the change (its own PR and review). The
  text is built on the server from the map; nothing from the browser gets into it. It is recorded in "Historia akcji".
- Errors: 403 `assess_header`, 403 / 409 `orders_off`, 404 `not_found` (the smell is gone from the map), 409 `already_sent`
  (an open issue or a queued item has the same title), 409 `no_app`, 400 `bad_request` / `bad_path`, then Friday's.

Client. "Popraw" (for a proposal the name of its change, as "Wydziel") sends `implement: true`, "Issue" `implement: false`, both after a confirmation; "Ignoruj" moves the row to the
folded "Ignorowane", with "Przywróć". Undecided rows come first, the worst on top; a row already sent shows its issue number.

## Work on a building: what the owner ordered here

Purpose. A building the owner ordered work on from Code City ("Popraw" or "Issue" in "Do poprawy", also of an option of an
assessment) carries a mark on the map until the work is finished, and its card says how far Friday got. Only orders
made here count, not Friday's other work.

```
GET /api/projects/{key}/work  -> {items: [WorkItem]}            // [] without Friday's database or friday_repo
WorkItem {number: int|null, title, url: string|null,            // the issue (null while the item waits in Friday's queue)
          phase: "running"|"failed"|"pr"|"queued"|"reported",
          pr: {number, url} | null,                             // phase pr: the pull request waiting for review
          implement: bool, kind: "finding"|"assess-order", orderedAt, updatedAt: string|null,
          files: [path], buildingIds: [buildingId]}             // sorted: phase in this order, then newest order first
```

- Orders: rows of `prod_actions` with `ok = 1` and kind `finding` (target `smell:<path>`) or `assess-order` (target
  `assessment:<id>`, the file is the assessment's `path`); an assessment itself (kind `assessment`) is no work. The item
  of Friday's queue is `friday_ref`; for older rows the newest `new_items` row of the repository with the order's title
  (Code City's own, `created_by = 'codecity'`, first), for an assessment's order the `issue` of its order with the same
  options, and last the number in the summary ("Zgłoszenie #81 …"). One row per queue item (the newest order).
- Phase, from Friday's database (read-only): the item waits in the queue: `queued` (with `implement`) or `reported`
  (an issue only); filing it failed: `failed`. Filed (`new_items.number`): a closed issue is finished (no row); the
  newest `work` of kind `implement` for the issue decides: `queued`/`held` → `queued`, `running`, `failed`, `done` with
  `result.pr_url` whose PR is still open (or not synced yet) → `pr`; done with the PR merged or closed, done without a
  PR, or `skipped` → finished. Without work: `queued` with `implement`, else `reported` while the issue is open.
- Files: the order's file plus, for `pr`, the files the implementation changed (`result.files`); only files on the map
  (a satellite counts as its building), never sensitive ones.
- Freshness: Friday's fingerprint (see "Freshness") includes the implement work, the queue and the issues, so every
  change of a phase bumps the revision and the client fetches `work` again; it does so also right after an order.

Client. The mark stands on the building (part of the scene, not a panel), in the map's signal colours: `queued`
(pale blue), `running` (blue), `pr` (dark blue, "PR gotowy") and `failed` (red) are a construction site: a fence in that colour around the lot and a
tower crane at its north-east corner with an unlit lamp on top (the crane of an open PR's scaffolding stands at the
south-west one); while `running` the jib turns slowly and the lamp pulses (not with reduced motion). `reported` is a
grey notice board on two posts, no crane, only with the layer "Praca agentów". Where the scaffolding of an open PR
stands already, `pr` draws no second crane. Far away the cranes and boards grow up to six times so the crane stays
about 20 px tall on screen, and the lamp never gets smaller than about 6 px (at most 30 m), the mast never thinner than 1.5 px. A building with several orders shows the most pressing phase (the order above). Not drawn on
the town after a PR nor in a PR's review. "Legenda" has the section "Praca zlecona z Code City". The building card shows one line at the top
of "Do poprawy": "Zleciłeś: #980 – w kolejce, Friday zaraz zacznie" / "– Friday poprawia" / "– PR #974 gotowy"
(a link to the PR; otherwise to the issue) / "– nie udało się" / "– zgłoszone, czeka (bez poprawki)".

## Orders: what the owner ordered, and what waits for his look

Purpose. The owner orders assessments and fixes in several buildings and goes on; "Zlecenia" says which of them are
done and leads back there. Unlike the marks of "Work on a building" it also holds assessments and finished orders.

```
GET /api/projects/{key}/orders      -> {available, reason: string|null, items: [Order]}   // newest first, at most 200
Order {id, kind: "assessment"|"issue", title, path: string|null, phase, status: "active"|"attention"|"finished", detail,
       issue, pr: {number, url, state} | null, decision: {id, kind, question} | null, implement, requestedAt, updatedAt,
       areaId: string|null, buildingIds: [buildingId], state, unseen: bool}
PUT /api/projects/{key}/orders/seen {items: [{id, state}]} -> {seen: n}                    // 400 bad_request
```

- Status: Friday's own `GET /api/orders?requestedBy=codecity&repo=` (its `docs/api.md`), read over HTTP with a 5 s limit;
  the phases are defined there. No token: it is a read. `available: false` with a Polish `reason` when Friday does not
  answer, is too old for the endpoint (404), or the project has no `friday_repo`.
- Place: `path` is the assessed file or directory, for a finding the file from `prod_actions` (by `friday_ref`);
  `buildingIds` its building first, then those of the files the implementation changed; `areaId` when `path` is an estate.
  Sensitive files are left out.
- Seen: `state` = phase and time of the last change. `unseen` = not `active`, not `filed` or `discarded`, and `state`
  differs from the one kept in `seen_orders`: every later phase calls again.
- Freshness: Friday's fingerprint includes the assessments, so a finished one bumps the revision.

Client. The button "Zlecenia" in the top bar (phones: a row of "⋯", with a dot on it) carries the number of unseen orders
and opens the list in the left column, wider than the other lists (`body.orders-open`), in three tabs: "Do sprawdzenia" (it always opens on this one),
"W toku" and "Historia" (20 at a time, "Pokaż starsze"). A row flies to its building (an estate split: its estate) and opens the card. An order leaves
"Do sprawdzenia" only with "Widziałem" on its row or "Oznacz wszystkie jako widziane"; there is nothing else to accept here, a PR is merged by Friday's rules or on GitHub. An order that becomes unseen while the map is open is a notice in the bell with "Pokaż"; several at once, also
those waiting when the project opens, one notice with "Pokaż listę". Only the open project's orders are followed.

## Frame of the window (wide screens)

The frame is rigid: the top bar spans the window, the left column holds "Gdzie patrzeć" and the map tools, the card takes the
right column while it is open, and the map shows in what is left (`--map-l`, `--map-r` in `style.css`). The scene keeps its size and
runs on under the card: opening, closing or widening the card never moves the map, and a deliberate fly-to frames its subject
into the visible part (`visibleMapWidth`). No other panel lies over the map except the selection bar and the context bar of a view (a process, a PR, the chronicle; see
"Navigation: one way back"), centred in it, the lens bar and, when opened, the window of a question. The left column shows "Procesy" or "Pull requesty" in place of "Gdzie patrzeć" while one is open. The map tools, bottom left:
views with the compass, "Sterowanie",
"Legenda", help and prod mode. **The lens bar** (`web/src/ui/lensBar.ts`) always stands at the bottom of the map: the lenses as tiles (one at a time), then the layers ("Jakość kodu",
"Praca agentów", "Zależności", "Cudze", each on or off), and above them one line with the key of the active lens and the switches inside "Zależności". Hidden
inside a building; in a PR the lenses are disabled, because the colours are its changes. Everything docked at the bottom stands above it.
**The bell** (`web/src/ui/bell.ts`) in the top bar keeps the last 30 notices of the open project, newest first, with a count of the new ones: the map refreshed,
new data, an order that needs a look. Toasts are only the answer to a click; an error or a toast with a button is also kept in the bell. In memory only.
The top bar has one toggle per kind of dependency ("Zależy od", "Używają go", "Implementacje"), on
or off as a whole and remembered in the browser. Phones keep the bar over the map and sheets; the same switches are in "⋯".
The building card has no "Więcej": gauges (complexity and lines against their limits, churn, tests), "Przebudowa", "Do
poprawy", issues, connections as bars per estate, API, data. The head of a dependency's arrow is as wide as its street.
