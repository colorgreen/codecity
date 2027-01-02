"""Stable geography (layout version 9): islands, nested areas following the directory tree, building lots, bridges
and manual moves, persisted per project in the state DB (docs/contract.md, "Coordinates", "Areas and spacing").

Areas. A directory forms an area when its subtree holds at least two buildings; chains of single-child directories
collapse into one area named by the joined path; a lone file sits in its parent's area; files directly in the
component root form the root area.

Inside an area (a planned estate). Lots are footprint + BUILDING_GAP rectangles, about 25% of them spare (at least
one), placed by the imports between their files (`placement`: rows facing each other across their streets, split by
one spine in the middle, the most connected files in the middle, files that import each other side by side or across
the street). The block of own lots and the child areas are the nodes of a graph weighted by the imports between them and
are placed like one (`graph_place`), at every depth: the most tied item (the hub) in the middle, strong ties side by
side, untied items at the edge, SIBLING_GAP (more between strongly tied ones, ROAD_ROOM) between them and GRAPH_PAD
inside the area's border. The items tied to the hub, directly or through others, start from the graph layout described
below for districts, without its pull to the river; then each item in turn moves to the free slot beside another one
that costs least (`_Ground.cost`: the ways to its partners, the size of the ground, the hub off the middle), until none
gets better. Once the districts stand (`_create_city`), or a new block has its place, every block is refined for the
imports that leave it (`refine_block`): its items are mirrored towards the other ends (`_lean`), then its own lots are
exchanged with pins at the other ends, the block's rectangle kept, so files with traffic to another estate stand on its
side. `network.py` runs the lanes in the free ground.

An island's districts (top-level areas). Their centres come from a graph layout of the districts weighted by the
imports and calls between them: stress majorization (E. R. Gansner, Y. Koren, S. C. North, "Graph Drawing by Stress
Majorization", Graph Drawing 2004, LNCS 3383, pp. 239-250; the per-node update of their Sect. 2.3 "Localized
optimization", eq. 12, with their recommended weights w_ij = d_ij^-2) on graph-theoretic ideal distances, edge length
size + gap + STRESS_EXTRA / (1 + ln(1 + traffic)), plus two anchors added to that update (not in the paper): the
central quarter is pulled to the middle and districts with endpoint handlers (backend) or endpoint callers (frontend)
towards the river bank. Overlaps are then removed by pairwise projection along the axis of least penetration, split by
area (much simpler than PRISM, E. R. Gansner and Y. Hu, "Efficient, Proximity-Preserving Node Overlap Removal", JGAA
14(1):53-74, 2010, which minimises a stress on a Delaunay proximity graph; here only overlapping pairs are pushed
apart), keeping TOP_GAP plus a deterministic per-pair spread of up to TOP_SPREAD, so gaps and offsets vary like in a
grown town. A compaction pass (`compact`) follows:
COMPACT_ITER rounds of a pull towards the river line (stronger for districts with endpoint traffic) and a weaker pull
towards the middle along the river, each followed by the overlap removal, which prefers pushing along the river while
the island is deeper than COMPACT_ASPECT allows; so an island is one compact body whose long side lies along the river.
Deterministic: fixed initial spiral, fixed iteration order, ties by path.

Islands on the river (`terrain.py`). Backends lie north of the river (bank -1), frontends south (+1), each row
centred on x = 0 and growing eastwards; an island whose callers or callees already stand on the other bank is placed
opposite them (their call-weighted middle), or as near as the row allows; islands of other roles stand downstream (east of everything), alternating
banks. An island is shifted towards the river until its nearest area keeps BANK_CLEAR from the centreline's bank.

Stability. Everything is persisted when first created and never moves by itself: a new file tied by imports to files
of its directory's area takes the free lot (never used, or left by a deleted file) nearest to their import-weighted
centre, else a new lot in the free room nearest to it; a file tied to nothing there takes a never-used lot, then a
lot left by a deleted file, then a new lot in free room of that area; the rest becomes an annex;
a new subdirectory gets a block in free room of its nearest existing ancestor area, else it becomes a new district
(an annex for overflow) placed at the free spot nearest to the districts it exchanges traffic with (a search along a
Vogel spiral around that point: radius ~ sqrt(k), angle k x the golden angle; H. Vogel, "A better way to construct the
sunflower head", Mathematical Biosciences 44:179-189, 1979), so the island grows there. Resources (`resources`) stand in a row, RESOURCE_STEP apart,
along the side of the island away from the river, each at the free spot nearest to its place in the row (just behind
the districts at that x), and keep it.
Bridges keep their river position; a new gate joins a new bridge in the middle of the free stretch between its
neighbours in handler order, or, when MAX_BRIDGES are standing, the bridge with the longest common path prefix. A
manual move (`move`) translates an area with its sub-areas and lots and marks it `moved`, keeping the corner the
planner gave it (`Area.plan`, translated with its ancestors when they move); empty lots of the parent that the moved
area now covers are parked (with the placements of deleted files on them) and come back as soon as no sibling covers
them. Expanding an estate (`expand`, only when the
owner asks) is the one thing that grows an area and may move its neighbours. Giving the area back (`unmove`) moves it to that corner the same way and clears the mark, so a move followed by
its undo leaves the persisted geography as it was. A new LAYOUT_VERSION discards the persisted geography of a project
once and rebuilds it.

The town after a split (`place(splits=...)`, only on an in-memory copy of the geography, refactor.py): the interior of
the estate being split is laid out again, one plate per new sub-estate in reading order (`_split_area`, `_split_rows`),
inside its rectangle, else grown as little as possible where nothing stands (`_split_room`), else grown with room
made around it: what stands beyond its east edge and its edge away from the river moves that way (`_split_push`).
"""
from __future__ import annotations

import hashlib
import json
import math
import time
from dataclasses import dataclass, field

from . import homestead, placement
from .store import Store
from .terrain import COAST_EXTRA, COAST_MARGIN, River, rect_gap

LAYOUT_VERSION = 9
BUILDING_GAP = 2.5   # contract: between neighbouring buildings at least 2.5 (lot edge = footprint + BUILDING_GAP)
BORDER_GAP = 3.0     # contract: from a building to its area's border at least 3 (also a child area to its parent's)
SIBLING_GAP = 7.0    # contract: between sibling sub-areas at least 7 (a lane with verges)
TOP_GAP = 14.0       # contract: between top-level areas at least 14 (an avenue with green on both sides)
TOP_SPREAD = 8.0     # extra gap between two districts in the layout, deterministic per pair (0 .. TOP_SPREAD)
BANK_CLEAR = COAST_MARGIN + COAST_EXTRA   # from the river bank to the nearest area (the coast follows the bank)
ISLAND_GAP = 2 * (COAST_MARGIN + COAST_EXTRA) + 24.0      # between areas of two islands (sea between their coasts)
LOT_CLEAR = BORDER_GAP - BUILDING_GAP / 2                 # from a lot (footprint + half the gap) to an area border
STRESS_EXTRA = 34.0
STRESS_ITER = 260
CENTRAL_PULL = 2.0
OUTER_PULL = 0.06
BANK_PULL = 1.2
COMPACT_ITER = 40     # compaction rounds after the stress layout (`compact`)
COMPACT_PULL_Z = 0.35  # pull towards the river line per round (x2 for the district with most endpoint traffic)
COMPACT_PULL_X = 0.12  # pull towards the middle along the river per round
COMPACT_ASPECT = 1.3   # the island counts as wide when along-river extent >= this x its depth
COMPACT_ALONG = 3.0    # while it is not, overlaps resolve along the river unless that is 3x the push across
SPARE = 0.25         # spare lots per area at creation (at least one)
GREEDY_LIMIT = 40    # more sub-areas than this keep the places of the graph layout (trying every slot is cubic)
GRAPH_PAD = 4.5      # the planner keeps sub-areas this far from their parent's border (at least BORDER_GAP): room for a road
TIE_EXTRA = 12.0     # as STRESS_EXTRA, between the sub-areas of one estate
ROAD_ROOM = 3.0      # two sub-areas that exchange much stand up to this much farther apart than SIBLING_GAP
SETTLE_PASSES = 6    # rounds of moving every sub-area to its best free slot
TIE_POWER = 0.7      # share of a tie in the cost of a place: (imports / all imports of the estate) ** this
MIDDLE = 0.3         # and the way it counts: the gap between two sub-areas + this x the distance of their middles
GROUND_COST = 0.5   # metres of way worth a metre of width or depth of the estate
HUB_COST = 0.5       # the same per metre the hub stands off the middle
EDGE_PULL = 0.05     # and per metre an untied sub-area stands away from the hub
MAX_BRIDGES = 14     # contract: at most about 14 bridges per pair of islands
MAX_PIERS = 4
BRIDGE_STEP = 14.0   # river distance between neighbouring bridges (centre lines)
RESOURCE_STEP = 26.0  # resources of an island stand in a row this far apart (centres) on the side away from the river
ROOT_NAME = "(katalog główny)"
ANNEX_SUFFIX = " (aneks)"
EPS = 1e-6
FOOTPRINTS = (2.5, 3.5, 4.5, 5.5)   # footprint edge per size class 1..4
GOLDEN = math.pi * (3 - math.sqrt(5))


def short_hash(s: str, n: int = 10) -> str:
    return hashlib.sha1(s.encode("utf-8")).hexdigest()[:n]


def _h01(s: str) -> float:
    return int(hashlib.sha1(s.encode("utf-8")).hexdigest()[:8], 16) / 0xFFFFFFFF


def building_id(path: str) -> str:
    return "b-" + short_hash(path)


def size_class(nloc: int) -> float:
    """Footprint edge from the file's lines of code (size classes 1..4 of the contract)."""
    if nloc < 80:
        return 2.5
    if nloc < 200:
        return 3.5
    if nloc < 400:
        return 4.5
    return 5.5


def bank_of(role: str) -> int:
    return -1 if role == "backend" else 1 if role == "frontend" else 0


# ---------------------------------------------------------------------------------------------------------- geometry
@dataclass
class Rect:
    x: float
    z: float
    w: float
    d: float

    @property
    def x2(self):
        return self.x + self.w

    @property
    def z2(self):
        return self.z + self.d

    def as_dict(self):
        return {"x": round(self.x, 2), "z": round(self.z, 2), "w": round(self.w, 2), "d": round(self.d, 2)}

    def box(self) -> tuple[float, float, float, float]:
        return (self.x, self.z, self.x2, self.z2)

    def near(self, o: "Rect", gap: float) -> bool:
        """True when the two rectangles overlap or are closer than `gap` along both axes."""
        return (self.x < o.x2 + gap - EPS and o.x < self.x2 + gap - EPS and
                self.z < o.z2 + gap - EPS and o.z < self.z2 + gap - EPS)

    def contains(self, o: "Rect") -> bool:
        return (o.x >= self.x - EPS and o.z >= self.z - EPS and o.x2 <= self.x2 + EPS and o.z2 <= self.z2 + EPS)

    def moved(self, dx: float, dz: float) -> "Rect":
        return Rect(round(self.x + dx, 4), round(self.z + dz, 4), self.w, self.d)


# ------------------------------------------------------------------------------------------------------ persisted model
@dataclass
class City:
    name: str
    role: str
    side: int                  # -1 north of the river, +1 south
    lattice: float             # coast decimation lattice (terrain.outline)
    rect: Rect = field(default_factory=lambda: Rect(0, 0, 0, 0))   # bounding box of the built-up ground

    @property
    def id(self):
        return "c-" + self.name

    @property
    def on_river(self) -> bool:
        return self.role in ("backend", "frontend")


@dataclass
class Area:
    id: str
    city: str
    path: str                 # component-relative directory ("" = component root)
    name: str
    parent: str | None
    rect: Rect
    central: bool
    annex: bool
    created_at: float
    moved: bool = False
    plan: tuple[float, float] | None = None     # the planner's corner of a moved area (None: not moved)


@dataclass
class Lot:
    area: str
    idx: int
    rect: Rect


@dataclass
class Placement:
    path: str
    area: str
    lot: int
    size: float               # width of the footprint (the homestead: house and annexes)
    present: bool
    house: float | None = None   # edge of the house (None: the footprint)
    depth: float | None = None   # depth of the footprint along z (None: = size)


@dataclass
class PlacedBuilding:
    id: str
    path: str
    city_id: str
    area_id: str
    x: float
    z: float
    w: float
    d: float
    lot: Rect
    house: float = 0.0        # edge of the house (the main file's model); w = d = the homestead's footprint


@dataclass
class BridgeRec:
    id: str
    city: str                  # backend island (name)
    to_city: str | None        # far island, None = pier
    pos: float                 # river x of the crossing
    gates: list[str] = field(default_factory=list)   # in slot order
    name: str = ""


@dataclass
class LayoutResult:
    cities: dict[str, City] = field(default_factory=dict)
    areas: dict[str, Area] = field(default_factory=dict)
    buildings: dict[str, PlacedBuilding] = field(default_factory=dict)     # by repo path
    lots: dict[str, dict[int, Lot]] = field(default_factory=dict)
    resources: dict[str, tuple[str, Rect]] = field(default_factory=dict)  # resource id -> (city name, footprint)
    gone: dict[str, tuple[str, Rect]] = field(default_factory=dict)       # removed file -> (area id, its kept lot)
    rebuilt: bool = False                                                  # layout version changed this time
    warnings: list[str] = field(default_factory=list)                     # what the planner could not do (Polish)


class MoveError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


# --------------------------------------------------------------------------------------------------------- area tree
@dataclass
class Node:
    path: str                 # component-relative directory of the area ("" = root files)
    name: str                 # relative to the parent area (joined path for collapsed chains)
    files: list[str]          # component-relative paths standing directly in this area (own and lone files)
    children: list["Node"] = field(default_factory=list)

    def count(self) -> int:
        return len(self.files) + sum(c.count() for c in self.children)

    def all_files(self) -> list[str]:
        out = list(self.files)
        for c in self.children:
            out += c.all_files()
        return out

    def walk(self):
        yield self
        for c in self.children:
            yield from c.walk()


def _dirs(rels: list[str]) -> tuple[dict[str, list[str]], dict[str, set[str]], dict[str, int]]:
    files: dict[str, list[str]] = {}
    subs: dict[str, set[str]] = {}
    count: dict[str, int] = {}
    for r in rels:
        d = r.rsplit("/", 1)[0] if "/" in r else ""
        files.setdefault(d, []).append(r)
        parts = d.split("/") if d else []
        for i in range(len(parts) + 1):
            cur = "/".join(parts[:i])
            count[cur] = count.get(cur, 0) + 1
            if i < len(parts):
                subs.setdefault(cur, set()).add("/".join(parts[:i + 1]))
    return files, subs, count


def _base(d: str) -> str:
    return d.rsplit("/", 1)[-1]


def _build(d: str, files, subs, count, top: bool = False) -> tuple[Node | None, list[str]]:
    """Area node for directory `d` (None when its subtree has fewer than two buildings) and loose files."""
    direct = sorted(files.get(d, []))
    kids = []
    for sd in sorted(subs.get(d, ())):
        n, loose = _build(sd, files, subs, count)
        if n is not None:
            kids.append(n)
        else:
            direct += loose
    if count.get(d, 0) < 2 and not top:
        return None, direct
    if not direct and len(kids) == 1 and not top:
        c = kids[0]                       # single-child chain: collapse, the name joins the path
        c.name = _base(d) + "/" + c.name
        return c, []
    return Node(d, _base(d), sorted(direct), kids), []


def area_tree(rels: list[str]) -> list[Node]:
    """Top-level area nodes of a city (component-relative paths). Files in the root form the root area."""
    files, subs, count = _dirs(rels)
    root, _ = _build("", files, subs, count, top=True)
    tops = list(root.children)
    if root.files:
        tops.insert(0, Node("", ROOT_NAME, root.files, []))
    return tops


def subtree_node(d: str, name: str, rels: list[str]) -> Node:
    """Area node for directory `d` built from `rels` (all inside `d`), never collapsed at the top."""
    files, subs, count = _dirs(rels)
    node, loose = _build(d, files, subs, count, top=True)
    node.name = name
    return node


def ideal_assignment(rels: list[str]) -> dict[str, tuple[str, str]]:
    """rel path -> (deepest ideal area path, top-level ideal area path)."""
    out = {}
    for top in area_tree(rels):
        for n in top.walk():
            for f in n.files:
                out[f] = (n.path, top.path)
    return out


# ----------------------------------------------------------------------------------------------------------- packing
@dataclass
class Block:
    w: float
    d: float
    lots: list[tuple[Rect, str | None]]                        # relative rect, file (rel path) or None (spare)
    kids: list[tuple[Node, "Block", float, float]]             # child node, its block, relative x, z
    plan: placement.Plan | None = None                         # the plan of the own lots (`placement`)
    origin: tuple[float, float] = (0.0, 0.0)                   # relative corner of the own lots' block
    keys: list[str | None] = field(default_factory=list)       # file (or None: spare) per item of the plan


def _shelf_rects(items: list[tuple[float, float]], gap: float) -> tuple[list[tuple[float, float]], float, float]:
    total = sum((w + gap) * (d + gap) for w, d in items)
    target = max(max(w for w, _ in items), math.sqrt(total))
    order = sorted(range(len(items)), key=lambda i: (-items[i][1], -items[i][0], i))
    pos: list[tuple[float, float]] = [(0.0, 0.0)] * len(items)
    x = z = row_h = width = 0.0
    for i in order:
        w, d = items[i]
        if x > 0 and x + w > target + EPS:
            x, z, row_h = 0.0, z + row_h + gap, 0.0
        pos[i] = (x, z)
        x += w + gap
        row_h = max(row_h, d)
        width = max(width, x - gap)
    return pos, width, z + row_h


@dataclass
class _Ground:
    """Sub-areas being placed inside their parent (centres in the parent's plane, any origin)."""
    sizes: list[tuple[float, float]]
    ties: dict[tuple[int, int], float]                         # (i, j), i < j -> imports between them
    keys: list[str]
    at: list[Rect | None] = field(default_factory=list)        # where each stands (None: not yet)

    def __post_init__(self):
        n = len(self.sizes)
        self.at = self.at or [None] * n
        self.nb: list[list[tuple[int, float]]] = [[] for _ in range(n)]
        for (i, j), w in sorted(self.ties.items()):
            self.nb[i].append((j, w))
            self.nb[j].append((i, w))
        self.degree = [sum(w for _j, w in nb) for nb in self.nb]
        self.total = sum(self.ties.values()) or 1.0
        self.hub = max(range(n), key=lambda i: (self.degree[i], len(self.nb[i]), sizes_area(self.sizes[i]), -i))

    def gap(self, i: int, j: int) -> float:
        """Least gap between two sub-areas: SIBLING_GAP, and room for the bends of the road between two that exchange
        much (up to ROAD_ROOM more)."""
        w = self.ties.get((i, j) if i < j else (j, i), 0.0)
        return SIBLING_GAP + min(ROAD_ROOM, 0.5 * math.log1p(w)) if w > 0 else SIBLING_GAP

    def slots(self, i: int) -> list[Rect]:
        """Free places for item i touching (at the least gap) one that stands: flush with either end of the side or
        centred on it, and as far along the side as the others let it."""
        w, d = self.sizes[i]
        # item i's corner may not lie inside any of these: what stands, grown by the gap and by the size of i
        rows = [(r.x - g - w, r.z - g - d, r.x2 + g, r.z2 + g, r) for r, g in
                ((r, self.gap(i, j)) for j, r in enumerate(self.at) if r is not None and j != i)]
        cands: dict[tuple[float, float], tuple[float, float]] = {}
        for x0, z0, x1, z1, r in rows:
            for x in (x0, x1):
                own = (r.z, r.z2 - d, r.z + (r.d - d) / 2)
                for a, b in _stretches(z0, z1, [(q[1], q[3]) for q in rows if q[0] + EPS < x < q[2] - EPS]):
                    cands.update({(round(x, 3), round(z, 3)): (x, z) for z in (a, b, *own) if a <= z <= b})
            for z in (z0, z1):
                own = (r.x, r.x2 - w, r.x + (r.w - w) / 2)
                for a, b in _stretches(x0, x1, [(q[0], q[2]) for q in rows if q[1] + EPS < z < q[3] - EPS]):
                    cands.update({(round(x, 3), round(z, 3)): (x, z) for x in (a, b, *own) if a <= x <= b})
        return [Rect(x, z, w, d) for x, z in sorted(cands.values())]

    def cost(self, i: int, r: Rect, rest: tuple[float, float, float, float], hub: Rect | None) -> float:
        """What item i costs at r, in metres: the way to those it is tied to (each tie by its share of all ties, damped so
        that weak ties still count), the size of the ground, and how far the hub is off its middle."""
        c = 0.0
        for j, w in self.nb[i]:
            o = self.at[j]
            if o is not None:
                c += self.pull(w) * self.way(r, o)
        x0, z0, x1, z1 = min(rest[0], r.x), min(rest[1], r.z), max(rest[2], r.x2), max(rest[3], r.z2)
        c += GROUND_COST * (x1 - x0 + z1 - z0)
        h = r if i == self.hub else hub
        if h is not None and self.degree[self.hub] > 0:
            c += HUB_COST * self.off((x0 + x1) / 2, (z0 + z1) / 2, h)
            if self.degree[i] <= 0:                       # nothing ties it to the others: out at the edge
                c -= EDGE_PULL * math.hypot(r.x + r.w / 2 - h.x - h.w / 2, r.z + r.d / 2 - h.z - h.d / 2)
        return c

    @staticmethod
    def way(r: Rect, o: Rect) -> float:
        gx, gz = max(o.x - r.x2, r.x - o.x2, 0.0), max(o.z - r.z2, r.z - o.z2, 0.0)
        mid = math.hypot(o.x + o.w / 2 - r.x - r.w / 2, o.z + o.d / 2 - r.z - r.d / 2)
        return math.hypot(gx, gz) + MIDDLE * mid

    @staticmethod
    def off(x: float, z: float, hub: Rect) -> float:
        """How far the middle of the ground (x, z) lies outside the inner half of the hub."""
        return math.hypot(max(abs(x - hub.x - hub.w / 2) - hub.w / 4, 0.0), max(abs(z - hub.z - hub.d / 2) - hub.d / 4, 0.0))

    def pull(self, w: float) -> float:
        return (w / self.total) ** TIE_POWER

    def settle(self, i: int) -> bool:
        """Move item i to its cheapest free slot (or place it there); True when it moved."""
        others = [r for j, r in enumerate(self.at) if r is not None and j != i]
        old = self.at[i]
        if not others:
            self.at[i] = old or Rect(0.0, 0.0, *self.sizes[i])
            return old is None
        rest = (min(r.x for r in others), min(r.z for r in others), max(r.x2 for r in others), max(r.z2 for r in others))
        hub = self.at[self.hub] if i != self.hub else None
        best = (self.cost(i, old, rest, hub) - 1e-3, old) if old is not None else (math.inf, None)
        for r in self.slots(i):
            c = self.cost(i, r, rest, hub)
            if c < best[0] - EPS:
                best = (c, r)
        self.at[i] = best[1]
        return best[1] is not old

    def place(self, items: list[int]):
        """Place items one after another, each time the one most tied to those that stand (then the most tied, the
        largest) into its cheapest slot."""
        left = set(items)
        tied = {i: sum(w for j, w in self.nb[i] if self.at[j] is not None) for i in left}
        while left:
            i = max(left, key=lambda i: (tied[i], self.degree[i], sizes_area(self.sizes[i]), -i))
            self.settle(i)
            left.discard(i)
            for j, w in self.nb[i]:
                if j in left:
                    tied[j] += w

    def total_cost(self) -> float:
        """The cost of the whole ground, as `cost` counts it, every tie once."""
        at = self.at
        x0, z0, x1, z1 = min(r.x for r in at), min(r.z for r in at), max(r.x2 for r in at), max(r.z2 for r in at)
        c = GROUND_COST * (x1 - x0 + z1 - z0)
        for (i, j), w in self.ties.items():
            c += self.pull(w) * self.way(at[i], at[j])
        if self.ties:
            h = at[self.hub]
            hx, hz = h.x + h.w / 2, h.z + h.d / 2
            c += HUB_COST * self.off((x0 + x1) / 2, (z0 + z1) / 2, h)
            c -= EDGE_PULL * sum(math.hypot(r.x + r.w / 2 - hx, r.z + r.d / 2 - hz)
                                 for r, k in zip(at, self.degree) if k <= 0)
        return c

    def improve(self):
        """Take a few neighbouring sub-areas off and place them again (`place`), kept when the whole gets cheaper: around
        each of them in turn, first the most tied, until a round changes nothing."""
        n = len(self.sizes)
        best = self.total_cost()
        order = sorted(range(n), key=lambda i: (-self.degree[i], i))
        for _ in range(SETTLE_PASSES):
            better = False
            for i in order:
                r = self.at[i]
                near = sorted((j for j in range(n) if j != i), key=lambda j: (round(self.way(r, self.at[j]), 3), j))
                strong = sorted(self.nb[i], key=lambda t: (-t[1], t[0]))
                for off in ([i], [i] + near[:2], [i] + near[:4], [i] + [j for j, _w in strong[:3]]):
                    if len(off) >= n:
                        continue
                    keep = list(self.at)
                    for j in off:
                        self.at[j] = None
                    self.place(off)
                    c = self.total_cost()
                    if c < best - 1e-3:
                        best, better = c, True
                    else:
                        self.at = keep
            if not better:
                break


def _stretches(lo: float, hi: float, taken: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """What is left of [lo, hi] without the open intervals `taken`."""
    out = []
    for a, b in sorted(taken):
        if a >= lo:
            out.append((lo, min(a, hi)))
        lo = max(lo, b)
        if lo > hi:
            break
    if lo <= hi:
        out.append((lo, hi))
    return out


def sizes_area(s: tuple[float, float]) -> float:
    return s[0] * s[1]


def graph_place(sizes: list[tuple[float, float]], ties: dict[tuple[int, int], float],
                keys: list[str]) -> tuple[list[tuple[float, float]], float, float]:
    """Positions (minimum corner at (0, 0)) of the sub-areas of an estate and the ground they take, placed like a graph:
    the most tied one (the hub) in the middle, strongly tied ones next to each other, those tied to nothing at the
    edge. The tied ones by `stress_layout`, `separate` and `compact` around the hub, then each in turn moves to the free
    slot beside another one where its ties are shortest (`_Ground.settle`) while that gets better; groups tied only among
    themselves and single ones follow, the largest first, each to the slot that takes least new ground."""
    n = len(sizes)
    if n == 0:
        return [], 0.0, 0.0
    both: dict[tuple[int, int], float] = {}
    for (i, j), w in sorted(ties.items()):
        if i != j and w > 0:
            k = (min(i, j), max(i, j))
            both[k] = both.get(k, 0.0) + w
    gr = _Ground(sizes, dict(sorted(both.items())), keys)
    seen, groups = set(), []
    for s in [gr.hub] + list(range(n)):                        # connected groups, the hub's first
        if s in seen:
            continue
        seen.add(s)
        group = [s]
        for i in group:
            for j, _w in gr.nb[i]:
                if j not in seen:
                    seen.add(j)
                    group.append(j)
        groups.append(sorted(group))
    main = groups[0]
    if len(main) > 1:
        pos = {i: k for k, i in enumerate(main)}
        sub = {(pos[i], pos[j]): w for (i, j), w in gr.ties.items() if i in pos and j in pos}
        sz, ks, hub = [sizes[i] for i in main], [keys[i] for i in main], pos[gr.hub]
        room = {(a, b): gr.gap(main[a], main[b]) for a in range(len(main)) for b in range(a + 1, len(main))}
        c = stress_layout(sz, sub, [k == hub for k in range(len(main))], [0.0] * len(main), ks, SIBLING_GAP, TIE_EXTRA)
        c = compact(separate(c, sz, ks, gap=room), sz, ks, [0.0] * len(main), gap=room, hub=hub)
        for k, i in enumerate(main):
            gr.at[i] = Rect(c[k][0] - sz[k][0] / 2, c[k][1] - sz[k][1] / 2, *sz[k])
    else:
        gr.settle(main[0])
    late = [i for g in groups[1:] for i in g]
    if n > GREEDY_LIMIT:                                       # very many: the others in rows below the hub's group
        if late:
            got, w, _d = _shelf_rects([sizes[i] for i in late], SIBLING_GAP)
            on = [r for r in gr.at if r is not None]
            x = (min(r.x for r in on) + max(r.x2 for r in on) - w) / 2
            z = max(r.z2 for r in on) + SIBLING_GAP
            for i, (rx, rz) in zip(late, got):
                gr.at[i] = Rect(x + rx, z + rz, *sizes[i])
    else:
        gr.place(late)
        gr.improve()
    x0, z0 = min(r.x for r in gr.at), min(r.z for r in gr.at)
    return ([(round(r.x - x0, 4), round(r.z - z0, 4)) for r in gr.at],
            round(max(r.x2 for r in gr.at) - x0, 4), round(max(r.z2 for r in gr.at) - z0, 4))


MAX_EXPAND_SPARES = 12   # spare lots an expanded estate gets at most (`Layout.expand`)
SPLIT_ASPECTS = (0.5, 0.8, 1.15, 1.7, 2.6, 4.0)   # shapes tried for a plate of a split estate (width / depth)


def _split_rows(items: list[list[tuple[float, float]]], width: float,
                gap: float) -> tuple[list[tuple[float, float]], list[int], float, float]:
    """Rectangles kept in the given order, in rows left to right, top to bottom, `gap` apart (the plates of a split
    estate, read like a page). Each item comes in one or more shapes (w, d); a row of items i..j-1 is as deep as the
    shallowest depth at which each of them has a shape no deeper, narrow enough together for `width`; the row breaks
    are the ones with the least total depth (line breaking by dynamic programming, as for a paragraph). Returns the
    positions, the shape chosen per item, and the width and depth they take."""
    n = len(items)
    if n == 0:
        return [], [], 0.0, 0.0

    def row(i: int, j: int) -> tuple[float, list[int]] | None:
        """The least depth of a row of items i..j-1 within `width` and the shape of each, None when none fits."""
        need = max(min(d for _w, d in items[k]) for k in range(i, j))
        for h in sorted({d for k in range(i, j) for _w, d in items[k] if d >= need - EPS}):
            pick, total = [], -gap
            for k in range(i, j):
                c = min((w, d, m) for m, (w, d) in enumerate(items[k]) if d <= h + EPS)
                pick.append(c[2])
                total += c[0] + gap
            if total <= width + EPS or j - i == 1:
                return (max(items[k][m][1] for k, m in zip(range(i, j), pick)), pick)
        return None

    best: list[tuple[float, int, list[int]] | None] = [(0.0, 0, [])] + [None] * n
    for j in range(1, n + 1):
        for i in range(j - 1, -1, -1):
            if best[i] is None:
                continue
            got = row(i, j)
            if got is None:
                break
            cand = best[i][0] + got[0] + (gap if i > 0 else 0.0)
            if best[j] is None or cand < best[j][0] - EPS:
                best[j] = (cand, i, got[1])
    rows = []
    j = n
    while j > 0:
        _c, i, pick = best[j]
        rows.append((i, j, pick))
        j = i
    rows.reverse()
    pos: list[tuple[float, float]] = []
    shape: list[int] = []
    z = W = 0.0
    for i, j, pick in rows:
        x = 0.0
        for k, m in zip(range(i, j), pick):
            pos.append((round(x, 4), round(z, 4)))
            shape.append(m)
            x += items[k][m][0] + gap
        W = max(W, x - gap)
        z += max(items[k][m][1] for k, m in zip(range(i, j), pick)) + gap
    return pos, shape, W, z - gap


def _fp(v) -> tuple[float, float]:
    """A footprint as (w, d) (a plain edge is a square)."""
    return (float(v), float(v)) if isinstance(v, (int, float)) else (float(v[0]), float(v[1]))


def _rank(v) -> tuple[float, float]:
    w, d = _fp(v)
    return (-max(w, d), -w * d)


def _spares(sizes: list) -> list[tuple[float, float]]:
    """Spare lots of a new area: about SPARE of its files (at least one), the first one fits its largest house, the
    others are the median house (homesteads with annexes need bigger lots: they take free room when they come)."""
    if not sizes:
        return [(FOOTPRINTS[0], FOOTPRINTS[0])]
    k = max(1, round(SPARE * len(sizes)))
    edges = sorted(min(_fp(v)) for v in sizes)
    big = max(edges)
    median = edges[len(edges) // 2]
    return [(big, big)] + [(median, median)] * (k - 1)


def _plan_lots(plan: placement.Plan, keys: list[str | None], ox: float, oz: float) -> list[tuple[Rect, str | None]]:
    _w, _d, _spine, rects = plan.rects()
    return [(Rect(round(ox + x, 4), round(oz + z, 4), w, d), f) for (x, z, w, d), f in zip(rects, keys)]


def _own_lots(node: Node, fp: dict, deps: dict[str, dict[str, float]], spare: bool,
              extra: list[tuple[float, float]] | None = None):
    """Keys (file or None: spare), lot sizes and import weights (index pairs) of an area's own lots; `extra`: these
    spare lots instead of the usual ones."""
    own = sorted(node.files)
    sizes = [_fp(fp[f]) for f in own]
    spares = extra if extra is not None else _spares(sizes) if spare or not own else []
    keys: list[str | None] = list(own) + [None] * len(spares)
    lots = [(s[0] + BUILDING_GAP, s[1] + BUILDING_GAP) for s in sizes + spares]
    index = {f: i for i, f in enumerate(own)}
    edges: dict[tuple[int, int], float] = {}
    for f in own:
        for g, wt in deps.get(f, {}).items():
            j = index.get(g)
            if j is not None and j > index[f]:
                edges[(index[f], j)] = wt
    return keys, lots, edges


def plate_shapes(node: Node, fp: dict, deps: dict[str, dict[str, float]] | None,
                 aspects: tuple[float, ...]) -> dict[float, tuple[float, float]]:
    """The outer size of `pack_node(node, spare=False, aspect=a)` at most, per aspect a (the plates of a split estate;
    a node with sub-areas keeps the usual aspect, one shape)."""
    deps = deps or {}
    if node.children:
        b = pack_node(node, fp, deps, spare=False)
        return {placement.ASPECT: (b.w, b.d)}
    keys, lots, edges = _own_lots(node, fp, deps, False)
    got = placement.shapes(lots, edges, [k is not None for k in keys], list(aspects))
    return {a: (round(w + 2 * BORDER_GAP, 4), round(d + 2 * BORDER_GAP, 4)) for a, (w, d) in got.items()}


def pack_node(node: Node, fp: dict, deps: dict[str, dict[str, float]] | None = None, spare: bool = True,
              aspect: float = placement.ASPECT, extra: list[tuple[float, float]] | None = None) -> Block:
    """Block of an area: own lots (with spares) placed by their imports (`placement`) and child areas, SIBLING_GAP
    apart, BORDER_GAP inside the border (lots carry half the building gap on each side, so buildings stand at least
    BORDER_GAP + 1.25 from it). `fp`: footprint (w, d) or edge per file; `deps`: file -> {file: imports both ways}
    (component-relative paths); `spare=False` (the town after a split, never persisted): no spare lots, and the
    improvement of the lots never grows the block of the construction; `aspect`: the wanted width / depth of the own
    lots' block (`plate_shapes` tells the sizes); `extra`: the spare lots of the node itself (`_own_lots`)."""
    deps = deps or {}
    own = sorted(node.files)
    keys, lots, edges = _own_lots(node, fp, deps, spare, extra)
    plan = placement.arrange(lots, edges, [k is not None for k in keys], aspect, capped=not spare)
    lw, ld, _spine, _rects = plan.rects()
    kids = [(c, pack_node(c, fp, deps, spare)) for c in node.children]
    items = [(lw, ld)] + [(b.w, b.d) for _, b in kids]
    group = {f: 0 for f in own}
    for k, (c, _b) in enumerate(kids, start=1):
        for f in c.all_files():
            group[f] = k
    link: dict[tuple[int, int], float] = {}
    for f, gi in group.items():
        for g, wt in deps.get(f, {}).items():
            gj = group.get(g)
            if gj is not None and gj > gi:
                link[(gi, gj)] = link.get((gi, gj), 0.0) + wt
    pos, W, D = graph_place(items, link, [""] + [c.path for c, _b in kids])
    ox, oz = pos[0]
    pad = GRAPH_PAD if kids else BORDER_GAP
    placed_kids = [(c, b, pad + pos[i + 1][0], pad + pos[i + 1][1]) for i, (c, b) in enumerate(kids)]
    return Block(W + 2 * pad, D + 2 * pad, _plan_lots(plan, keys, pad + ox, pad + oz), placed_kids, plan,
                 (pad + ox, pad + oz), keys)


def _block_centres(block: Block, ox: float, oz: float, out: dict[str, tuple[float, float]]):
    """Centre of every file's lot in a block placed at (ox, oz)."""
    for r, f in block.lots:
        if f is not None:
            out[f] = (ox + r.x + r.w / 2, oz + r.z + r.d / 2)
    for _c, b, cx, cz in block.kids:
        _block_centres(b, ox + cx, oz + cz, out)


def _lean(block: Block, ox: float, oz: float, pos: dict[str, tuple[float, float]],
          deps: dict[str, dict[str, float]]):
    """The sub-blocks and own lots of a block mirrored left to right, top to bottom or both, whichever brings the ones with
    traffic to other areas nearest to it: the places among themselves stay as good as they were."""
    if not block.kids or block.plan is None:
        return
    lw, ld, _spine, _rects = block.plan.rects()
    items = [(*block.origin, lw, ld, [f for f in block.keys if f is not None])] + \
        [(cx, cz, b.w, b.d, c.all_files()) for c, b, cx, cz in block.kids]
    mine = {f for it in items for f in it[4]}
    out: list[tuple[int, float, float, float]] = []            # item, the other end, imports
    for i, it in enumerate(items):
        for f in it[4]:
            out += [(i, *pos[g], wt) for g, wt in sorted(deps.get(f, {}).items()) if g not in mine and g in pos]
    best = None
    for flip in ((False, False), (True, False), (False, True), (True, True)):
        at = [(block.w - x - w if flip[0] else x, block.d - z - d if flip[1] else z) for x, z, w, d, _f in items]
        mid = [(ox + x + it[2] / 2, oz + z + it[3] / 2) for (x, z), it in zip(at, items)]
        cost = round(sum(wt * math.hypot(mid[i][0] - x, mid[i][1] - z) for i, x, z, wt in out), 3)
        if best is None or cost < best[0]:
            best = (cost, flip, at)
    if best[1] == (False, False):
        return
    at = [(round(x, 4), round(z, 4)) for x, z in best[2]]
    block.origin = at[0]
    block.lots = _plan_lots(block.plan, block.keys, *at[0])
    block.kids = [(c, b, *at[i]) for i, (c, b, _x, _z) in enumerate(block.kids, start=1)]
    _block_centres(block, ox, oz, pos)


def refine_block(block: Block, ox: float, oz: float, pos: dict[str, tuple[float, float]],
                 deps: dict[str, dict[str, float]]):
    """Refine the own lots of a block placed at (ox, oz) and of its sub-blocks for the imports that leave them
    (`placement.refine`, pins at the lots of the other ends in `pos`, which is updated), never growing a block; before
    that a block with sub-blocks takes the mirror image in which their ways outside are shortest (`_lean`)."""
    _lean(block, ox, oz, pos, deps)
    plan = block.plan
    if plan is not None:
        keys = block.keys
        gx, gz = ox + block.origin[0], oz + block.origin[1]
        mine = {f for f in keys if f is not None}
        pins: dict[int, list[tuple[float, float, float]]] = {}
        for i, f in enumerate(keys):
            if f is None:
                continue
            lst = []
            for g, wt in sorted(deps.get(f, {}).items()):
                if g not in mine and g in pos:
                    lst.append((pos[g][0] - gx, pos[g][1] - gz, placement.PIN_WEIGHT * wt))
            if lst:
                pins[i] = lst
        if placement.refine(plan, pins):
            block.lots = _plan_lots(plan, keys, block.origin[0], block.origin[1])
            for r, f in block.lots:
                if f is not None:
                    pos[f] = (ox + r.x + r.w / 2, oz + r.z + r.d / 2)
    for _c, b, cx, cz in block.kids:
        refine_block(b, ox + cx, oz + cz, pos, deps)


def _free_spot(region: Rect, obstacles: list[tuple[Rect, float]], w: float, d: float,
               near: tuple[float, float] | None = None) -> tuple[float, float] | None:
    """Top-left-most position for a w x d rectangle inside `region` keeping each obstacle's gap (with `near`: the
    position whose centre is nearest to that point, Manhattan, ties top-left)."""
    xs = {region.x} | {o.x2 + g for o, g in obstacles}
    zs = {region.z} | {o.z2 + g for o, g in obstacles}
    if near is not None:
        xs |= {region.x2 - w} | {o.x - g - w for o, g in obstacles}
        zs |= {region.z2 - d} | {o.z - g - d for o, g in obstacles}
    xs = [x for x in xs if region.x - EPS <= x and x + w <= region.x2 + EPS]
    zs = [z for z in zs if region.z - EPS <= z and z + d <= region.z2 + EPS]
    if near is None:
        order = [(0, z, x) for z in sorted(zs) for x in sorted(xs)]
    else:
        order = sorted((round(abs(x + w / 2 - near[0]) + abs(z + d / 2 - near[1]), 4), z, x) for z in zs for x in xs)
    for _k, z, x in order:
        cand = Rect(x, z, w, d)
        if not any(cand.near(o, g) for o, g in obstacles):
            return x, z
    return None


# ---------------------------------------------------------------------------------------------------- island layout
def stress_layout(sizes: list[tuple[float, float]], weight: dict[tuple[int, int], float], central: list[bool],
                  bank: list[float], keys: list[str], gap: float = TOP_GAP, extra: float = STRESS_EXTRA) -> list[tuple[float, float]]:
    """Centres of districts by stress majorization with anchors (see the module docstring); +z is the bank side. For the
    sub-areas of an estate: `central` marks the hub, no banks, their own `gap` and `extra` length of a weak tie."""
    n = len(sizes)
    if n == 0:
        return []
    if n == 1:
        return [(0.0, 0.0)]
    rad = [0.5 * math.hypot(w, d) for w, d in sizes]
    inf = math.inf
    D = [[inf] * n for _ in range(n)]
    for i in range(n):
        D[i][i] = 0.0
    for (i, j), w in weight.items():
        if i == j or w <= 0:
            continue
        ln = rad[i] + rad[j] + gap + extra / (1.0 + math.log1p(w))
        if ln < D[i][j]:
            D[i][j] = D[j][i] = ln
    for k in range(n):                                  # Floyd-Warshall: graph-theoretic distances
        Dk = D[k]
        for i in range(n):
            dik = D[i][k]
            if dik == inf:
                continue
            Di = D[i]
            for j in range(n):
                v = dik + Dk[j]
                if v < Di[j]:
                    Di[j] = v
    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            floor = 0.8 * (rad[i] + rad[j]) + gap
            far = rad[i] + rad[j] + gap + 0.6 * extra
            v = D[i][j] if D[i][j] < inf else far
            v = max(v, floor) * (0.94 + 0.12 * _h01(f"{keys[min(i, j)]}|{keys[max(i, j)]}"))
            D[i][j] = v
    for i in range(n):
        for j in range(i + 1, n):
            D[i][j] = D[j][i] = (D[i][j] + D[j][i]) / 2
    W = [[(D[i][j] ** -2 if i != j else 0.0) for j in range(n)] for i in range(n)]
    mean_w = sum(sum(r) for r in W) / (n * (n - 1))
    area = sum(w * d for w, d in sizes)
    z_bank = 0.75 * math.sqrt(area) + max(rad)
    bmax = max(bank) if bank and max(bank) > 0 else 1.0
    anchor = [(CENTRAL_PULL if central[i] else OUTER_PULL) * mean_w for i in range(n)]
    bank_w = [BANK_PULL * mean_w * (bank[i] / bmax) for i in range(n)]
    # initial positions: a Vogel spiral, central quarter first, then by size
    order = sorted(range(n), key=lambda i: (not central[i], -(sizes[i][0] * sizes[i][1]), keys[i]))
    step = math.sqrt(area / n)
    pos = [(0.0, 0.0)] * n
    for k, i in enumerate(order):
        r = step * math.sqrt(k) * 0.9
        a = k * GOLDEN
        pos[i] = (r * math.cos(a), r * math.sin(a))
    pos = [list(p) for p in pos]
    for _ in range(STRESS_ITER):
        for i in order:
            xi, zi = pos[i]
            sx = sz = sw = 0.0
            for j in range(n):
                if j == i:
                    continue
                w = W[i][j]
                xj, zj = pos[j]
                dx, dz = xi - xj, zi - zj
                dist = math.hypot(dx, dz)
                if dist < 1e-6:
                    a = _h01(f"{keys[i]}#{keys[j]}") * 2 * math.pi
                    dx, dz, dist = math.cos(a) * 1e-3, math.sin(a) * 1e-3, 1e-3
                sx += w * (xj + D[i][j] * dx / dist)
                sz += w * (zj + D[i][j] * dz / dist)
                sw += w
            nx = sx / (sw + anchor[i])
            nz = (sz + bank_w[i] * z_bank) / (sw + anchor[i] + bank_w[i])
            pos[i] = [nx, nz]
    return [(p[0], p[1]) for p in pos]


def compact(centres: list[tuple[float, float]], sizes: list[tuple[float, float]], keys: list[str],
            bank: list[float], gap: "float | dict" = TOP_GAP, hub: int | None = None) -> list[tuple[float, float]]:
    """Compaction after the stress layout (+z is the bank side): districts are pulled towards the river line (the
    bank-most edge, strongest pull for districts with endpoint traffic) and, weaker, towards the middle along the river,
    alternating with the overlap removal, which resolves along the river axis while the island is deeper than wide.
    Result: one compact body whose long side lies along the river. With `hub` (the sub-areas of an estate) everything is
    pulled towards that one from all sides instead, keeping `gap`."""
    n = len(centres)
    if n < 2:
        return list(centres)
    pos = [list(c) for c in centres]
    bmax = max(bank) if bank and max(bank) > 0 else 1.0
    area = [w * d for w, d in sizes]
    if hub is not None:
        for _ in range(COMPACT_ITER):
            hx, hz = pos[hub]
            pos = [[x + COMPACT_PULL_X * (hx - x), z + COMPACT_PULL_X * (hz - z)] for x, z in pos]
            pos = [list(p) for p in separate(pos, sizes, keys, gap=gap)]
        return [(p[0], p[1]) for p in pos]
    for it in range(COMPACT_ITER):
        zb = max(p[1] + d / 2 for p, (_, d) in zip(pos, sizes))
        cx = sum(p[0] * a for p, a in zip(pos, area)) / sum(area)
        x0 = min(p[0] - w / 2 for p, (w, _) in zip(pos, sizes))
        x1 = max(p[0] + w / 2 for p, (w, _) in zip(pos, sizes))
        z0 = min(p[1] - d / 2 for p, (_, d) in zip(pos, sizes))
        wide = x1 - x0 >= COMPACT_ASPECT * (zb - z0)
        kx = COMPACT_PULL_X * (1.0 if wide else 0.3)
        for i, (w, d) in enumerate(sizes):
            kz = COMPACT_PULL_Z * (1.0 + bank[i] / bmax)
            pos[i][1] += min(1.0, kz) * (zb - d / 2 - pos[i][1])
            pos[i][0] += kx * (cx - pos[i][0])
        pos = [list(p) for p in separate(pos, sizes, keys, along=1.0 if wide else COMPACT_ALONG)]
    return [(p[0], p[1]) for p in pos]


def separate(centres: list[tuple[float, float]], sizes: list[tuple[float, float]], keys: list[str],
             gap: "float | dict[tuple[int, int], float]" = TOP_GAP, along: float = 1.0) -> list[tuple[float, float]]:
    """Remove overlaps keeping `gap` + a per-pair spread up to TOP_SPREAD, or the gap given per index pair: pairwise
    projection along the axis of least penetration (the x penetration counts `1 / along` times, so along > 1 prefers
    pushing along the river)."""
    n = len(centres)
    pos = [list(c) for c in centres]
    g = {}
    for i in range(n):
        for j in range(i + 1, n):
            g[(i, j)] = gap[(i, j)] if isinstance(gap, dict) else gap + TOP_SPREAD * _h01(f"gap:{keys[i]}|{keys[j]}")
    mass = [max(1.0, w * d) for w, d in sizes]
    for _round in range(4000):
        moved = False
        for i in range(n):
            for j in range(i + 1, n):
                gg = g[(i, j)]
                dx = pos[j][0] - pos[i][0]
                dz = pos[j][1] - pos[i][1]
                ox = (sizes[i][0] + sizes[j][0]) / 2 + gg - abs(dx)
                oz = (sizes[i][1] + sizes[j][1]) / 2 + gg - abs(dz)
                if ox <= 1e-7 or oz <= 1e-7:
                    continue
                si = mass[j] / (mass[i] + mass[j])
                sj = 1.0 - si
                if ox <= oz * along:
                    sgn = 1.0 if dx > 0 or (dx == 0 and keys[i] < keys[j]) else -1.0
                    pos[i][0] -= sgn * (ox + 1e-6) * si
                    pos[j][0] += sgn * (ox + 1e-6) * sj
                else:
                    sgn = 1.0 if dz > 0 or (dz == 0 and keys[i] < keys[j]) else -1.0
                    pos[i][1] -= sgn * (oz + 1e-6) * si
                    pos[j][1] += sgn * (oz + 1e-6) * sj
                moved = True
        if not moved:
            break
    return [(p[0], p[1]) for p in pos]


# ------------------------------------------------------------------------------------------------------------ layout
class Layout:
    def __init__(self, store: Store, project: str):
        self.store = store
        self.project = project
        self.river = River.for_project(project)

    # -- persistence ------------------------------------------------------------------------------------------------
    def _ensure_version(self, conn) -> bool:
        """Discard the project's geography of another layout version; True when it was rebuilt."""
        row = conn.execute("SELECT version FROM layout_meta WHERE project=?", (self.project,)).fetchone()
        if row and row[0] == LAYOUT_VERSION:
            return False
        for table in ("cities", "districts", "placements", "gates", "areas", "lots", "islands", "bridges",
                      "bridge_gates", "resources", "parked_lots"):
            conn.execute(f"DELETE FROM {table} WHERE project=?", (self.project,))
        conn.execute("INSERT OR REPLACE INTO layout_meta VALUES (?,?,?)", (self.project, LAYOUT_VERSION, time.time()))
        return True

    def _load(self, conn):
        cities = {}
        for name, role, side, lattice in conn.execute(
                "SELECT name, role, side, lattice FROM islands WHERE project=? ORDER BY created_at, name",
                (self.project,)):
            cities[name] = City(name, role, side, lattice)
        areas = {}
        for aid, city, path, name, parent, x, z, w, d, central, annex, created, moved, px, pz in conn.execute(
                "SELECT id, city, path, name, parent, x, z, w, d, central, annex, created_at, moved, plan_x, plan_z "
                "FROM areas WHERE project=? ORDER BY created_at, id", (self.project,)):
            areas[aid] = Area(aid, city, path, name, parent, Rect(x, z, w, d), bool(central), bool(annex), created,
                              bool(moved), (px, pz) if moved and px is not None and pz is not None else None)
        lots: dict[str, dict[int, Lot]] = {}
        for area, idx, x, z, w, d in conn.execute("SELECT area, idx, x, z, w, d FROM lots WHERE project=?",
                                                  (self.project,)):
            lots.setdefault(area, {})[idx] = Lot(area, idx, Rect(x, z, w, d))
        placements = {}
        for path, area, lot, size, present, house, depth in conn.execute(
                "SELECT path, district, lot, size, present, house, depth FROM placements WHERE project=?",
                (self.project,)):
            placements[path] = Placement(path, area, lot, size, bool(present), house, depth)
        st = _State(cities, areas, lots, placements)
        for rid, city, x, z, w, d in conn.execute("SELECT id, city, x, z, w, d FROM resources WHERE project=?",
                                                  (self.project,)):
            st.resources[rid] = (city, Rect(x, z, w, d))
        st.update_rects()
        return st

    def _save_city(self, conn, c: City):
        conn.execute("INSERT OR REPLACE INTO islands VALUES (?,?,?,?,?,?)",
                     (self.project, c.name, c.role, c.side, c.lattice, time.time()))

    def _save_area(self, conn, a: Area):
        conn.execute("INSERT OR REPLACE INTO areas (project, id, city, path, name, parent, x, z, w, d, central, annex, "
                     "created_at, moved, plan_x, plan_z) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                     (self.project, a.id, a.city, a.path, a.name, a.parent, a.rect.x, a.rect.z, a.rect.w, a.rect.d,
                      int(a.central), int(a.annex), a.created_at, int(a.moved),
                      a.plan[0] if a.plan else None, a.plan[1] if a.plan else None))

    def _save_lot(self, conn, lot: Lot):
        conn.execute("INSERT OR REPLACE INTO lots VALUES (?,?,?,?,?,?,?)",
                     (self.project, lot.area, lot.idx, lot.rect.x, lot.rect.z, lot.rect.w, lot.rect.d))

    def _save_placement(self, conn, p: Placement, now: float):
        conn.execute("INSERT OR REPLACE INTO placements (project, path, district, lot, size, present, created_at, "
                     "removed_at, house, depth) VALUES (?,?,?,?,?,?,?,?,?,?)",
                     (self.project, p.path, p.area, p.lot, p.size, int(p.present), now, None, p.house, p.depth))

    def load(self) -> LayoutResult:
        with self.store.lock:
            st = self._load(self.store.conn)
        return self._result(st)

    # -- placement --------------------------------------------------------------------------------------------------
    def place(self, cities_files: list[tuple[str, str, str, list[tuple[str, int]]]],
              central_tops: dict[str, set[str]] | None = None,
              traffic: dict[str, dict[tuple[str, str], float]] | None = None,
              bank_weight: dict[str, dict[str, float]] | None = None,
              anchors: dict[str, tuple[float, float]] | None = None,
              deps: dict[str, dict[str, dict[str, float]]] | None = None,
              splits: dict[str, list[str]] | None = None,
              calls: dict[tuple[str, str], int] | None = None) -> LayoutResult:
        """`cities_files`: [(city name, role, component path, [(repo path, nloc, annex plots [(w, d)])])]: the house
        edge comes from the nloc, the footprint from the house and the annexes (`homestead.footprint`); a placed
        homestead whose annexes no longer fit its footprint takes a new lot like a new file. `central_tops`: per city, the
        component-relative paths of the top-level areas that form its central quarter; `traffic`: per city, imports and
        calls between pairs of top-level area paths; `bank_weight`: per city, how strongly a top-level area belongs
        at the river (endpoint handlers or callers). All three are used only when an area is created. `anchors`
        (the town after a refactor): repo directory -> the bridgehead of the gate of a file moving there; a new
        district holding such a directory is placed nearest to it. `deps`: per city, repo path -> {repo path: imports
        between the two, both ways}: lots of an estate are placed by them (`placement`), and a new file takes the free
        lot nearest to the files it imports or is imported by. `splits` (the town after a split, only ever on an
        in-memory copy of the geography): repo directory of an estate -> its new sub-directories in reading order; the
        estate's interior is laid out again with one plate per new sub-estate (`_split_area`). `calls`: (calling city,
        called city) -> calls: a new island stands opposite the ones it exchanges calls with."""
        central_tops = central_tops or {}
        self._warnings: list[str] = []
        self._calls = calls or {}
        traffic = traffic or {}
        bank_weight = bank_weight or {}
        self._house: dict[str, float] = {}               # repo path -> house edge of a file being placed
        self._fp: dict[str, tuple[float, float]] = {}    # repo path -> its footprint (w, d)
        self._anchors: dict[str, tuple[float, float]] = {}  # component-relative directory -> point (this city)
        self._deps: dict[str, dict[str, float]] = {}       # component-relative file -> {file: imports} (this city)
        with self.store.tx() as conn:
            rebuilt = self._ensure_version(conn)
            st = self._load(conn)
            now = time.time()
            seen: set[str] = set()
            todo = sorted(cities_files, key=lambda c: (0 if c[1] in ("backend", "frontend") else 1))
            for city_name, role, comp_path, files in todo:
                files = [(f[0], f[1], list(f[2]) if len(f) > 2 else []) for f in files]
                rel_of = {p: (p[len(comp_path) + 1:] if comp_path else p) for p, _n, _a in files}
                repo_of = {r: p for p, r in rel_of.items()}
                dims = {p: a for p, _n, a in files}
                house = {p: size_class(n) for p, n, _a in files}
                self._house.update(house)
                fp = {rel_of[p]: homestead.footprint(house[p], dims[p]) for p, _n, _a in files}
                self._fp.update({repo_of[r]: v for r, v in fp.items()})
                seen.update(rel_of)
                self._deps = {}                               # component-relative file -> {file: imports}
                for a, nb in (deps or {}).get(city_name, {}).items():
                    if a in rel_of:
                        self._deps[rel_of[a]] = {rel_of[b]: w for b, w in nb.items() if b in rel_of}
                pre = comp_path + "/" if comp_path else ""
                self._anchors = {(d[len(pre):] if d != comp_path else ""): pt for d, pt in (anchors or {}).items()
                                 if not comp_path or d == comp_path or d.startswith(pre)}
                if city_name not in st.cities:
                    if not files:
                        continue
                    self._create_city(conn, st, city_name, role, list(fp), fp, repo_of,
                                      central_tops.get(city_name, set()), now, traffic.get(city_name, {}),
                                      bank_weight.get(city_name, {}))
                    continue
                city = st.cities[city_name]
                for d, kids in sorted((splits or {}).items()):
                    if d != comp_path and d.startswith(pre) and kids and all(k.startswith(d + "/") for k in kids):
                        self._split_area(conn, st, city, d[len(pre):], [k[len(pre):] for k in kids], list(fp), fp,
                                         repo_of, now, d)
                unplaced = []
                for path in sorted(rel_of):
                    pl = st.placements.get(path)
                    if pl is not None and pl.area in st.areas and pl.lot in st.lots.get(pl.area, {}) and \
                            homestead.fits(pl.size, pl.depth or pl.size, pl.house or pl.size, dims[path]):
                        if not pl.present:
                            pl.present = True
                            conn.execute("UPDATE placements SET present=1, removed_at=NULL WHERE project=? AND path=?",
                                         (self.project, path))
                        continue
                    unplaced.append(rel_of[path])
                if unplaced:
                    self._place_new(conn, st, city, list(fp), set(unplaced), fp, repo_of, set(rel_of), now,
                                    traffic.get(city_name, {}))
            for p in st.placements.values():
                if p.present and p.path not in seen:
                    p.present = False
                    conn.execute("UPDATE placements SET present=0, removed_at=? WHERE project=? AND path=?",
                                 (now, self.project, p.path))
        st.update_rects()
        res = self._result(st)
        res.rebuilt = rebuilt
        res.warnings = list(self._warnings)
        return res

    def _result(self, st: "_State") -> LayoutResult:
        res = LayoutResult(cities=st.cities, areas=st.areas, lots=st.lots, resources=dict(st.resources))
        for p in st.placements.values():
            lot = st.lots.get(p.area, {}).get(p.lot)
            if p.area not in st.areas or lot is None:
                continue
            if not p.present:
                res.gone[p.path] = (p.area, lot.rect)
                continue
            a = st.areas[p.area]
            r = lot.rect
            d = p.depth or p.size
            res.buildings[p.path] = PlacedBuilding(building_id(p.path), p.path, "c-" + a.city, a.id,
                                                   round(r.x + (r.w - p.size) / 2, 2),
                                                   round(r.z + (r.d - d) / 2, 2), p.size, d, r,
                                                   p.house or min(p.size, d))
        return res

    def _area_id(self, st: "_State", city: str, path: str) -> str:
        n = sum(1 for a in st.areas.values() if a.city == city and a.path == path)
        while (aid := "a-" + short_hash(f"{city}:{path}:{n}")) in st.areas:      # an expansion freed an earlier number
            n += 1
        return aid

    def _materialize(self, conn, st, city: str, node: Node, block: Block, ox: float, oz: float,
                     parent: str | None, name: str, central: bool, annex: bool, repo_of, now) -> Area:
        a = Area(self._area_id(st, city, node.path), city, node.path, name, parent,
                 Rect(round(ox, 4), round(oz, 4), round(block.w, 4), round(block.d, 4)), central, annex,
                 now + len(st.areas) * 1e-6)
        st.areas[a.id] = a
        self._save_area(conn, a)
        for i, (lr, f) in enumerate(block.lots):
            lot = Lot(a.id, i, Rect(round(ox + lr.x, 4), round(oz + lr.z, 4), lr.w, lr.d))
            st.lots.setdefault(a.id, {})[i] = lot
            self._save_lot(conn, lot)
            if f is not None:
                path = repo_of[f]
                old = st.placements.get(path)
                if old is not None:
                    conn.execute("DELETE FROM placements WHERE project=? AND path=?", (self.project, path))
                w, d = self._fp.get(path, (lr.w - BUILDING_GAP, lr.w - BUILDING_GAP))
                pl = Placement(path, a.id, i, w, True, self._house.get(path), d)
                st.placements[path] = pl
                self._save_placement(conn, pl, now)
        for cn, cb, cx, cz in block.kids:
            self._materialize(conn, st, city, cn, cb, ox + cx, oz + cz, a.id, cn.name, False, False, repo_of, now)
        return a

    def _create_city(self, conn, st, name, role, rels, fp, repo_of, central_paths, now, traffic, bank_w):
        tops = area_tree(rels)
        if not tops:
            return
        blocks = [(n, pack_node(n, fp, self._deps)) for n in tops]
        keys = [n.path or ROOT_NAME for n, _ in blocks]
        index = {n.path: i for i, (n, _) in enumerate(blocks)}
        sizes = [(b.w, b.d) for _, b in blocks]
        weight: dict[tuple[int, int], float] = {}
        for (pa, pb), w in traffic.items():
            if pa in index and pb in index and pa != pb:
                k = (min(index[pa], index[pb]), max(index[pa], index[pb]))
                weight[k] = weight.get(k, 0.0) + w
        central = [n.path in central_paths for n, _ in blocks]
        bank = [float(bank_w.get(n.path, 0.0)) for n, _ in blocks]
        centres = stress_layout(sizes, weight, central, bank, keys)
        centres = separate(centres, sizes, keys)
        centres = compact(centres, sizes, keys, bank)
        side = bank_of(role)
        if side == 0:
            others = sum(1 for c in st.cities.values() if not c.on_river)
            side = -1 if others % 2 == 0 else 1
        if side > 0:
            centres = [(x, -z) for x, z in centres]
        local = [Rect(cx - w / 2, cz - d / 2, w, d) for (cx, cz), (w, d) in zip(centres, sizes)]
        lx0 = min(r.x for r in local)
        lx1 = max(r.x2 for r in local)
        on_river = role in ("backend", "frontend")
        same = [c for c in st.cities.values() if c.side == side]
        if on_river:
            row = [c for c in same if c.on_river]
            facing = self._facing(st, name, side)
            if not row and not any(not c.on_river for c in same):
                dx = facing - (lx0 + lx1) / 2
            else:
                dx = max(max(c.rect.x2 for c in same) + ISLAND_GAP - lx0, facing - (lx0 + lx1) / 2)
        else:
            ends = [c.rect.x2 for c in st.cities.values()]
            dx = (max(ends) + ISLAND_GAP - lx0) if ends else -(lx0 + lx1) / 2
        rects = [r.moved(dx, 0.0) for r in local]
        dz = self._river_shift(rects, side)
        rects = [r.moved(0.0, dz) for r in rects]
        pos: dict[str, tuple[float, float]] = {}
        for (n, b), r in zip(blocks, rects):
            _block_centres(b, r.x, r.z, pos)
        for (n, b), r in zip(blocks, rects):              # imports leaving an estate pull its lots towards them
            refine_block(b, r.x, r.z, pos, self._deps)
        city = City(name, role, side, 12.0)
        st.cities[name] = city
        for (n, b), r in zip(blocks, rects):
            self._materialize(conn, st, name, n, b, r.x, r.z, None, n.name, n.path in central_paths, False,
                              repo_of, now)
        st.update_rects()
        self._save_city(conn, city)

    def _facing(self, st, name: str, side: int) -> float:
        """River position opposite the islands of the other bank that `name` exchanges calls with (0 without any)."""
        sw = sx = 0.0
        for (a, b), n in sorted(self._calls.items()):
            c = st.cities.get(b if a == name else a if b == name else "")
            if c is not None and c.on_river and c.side == -side and c.rect is not None:
                sw += n
                sx += n * (c.rect.x + c.rect.w / 2)
        x = sx / sw if sw else 0.0
        return x if abs(x) >= 1.0 else 0.0

    def _river_shift(self, rects: list[Rect], side: int) -> float:
        """z shift that brings the group of rectangles as close to the river as BANK_CLEAR allows."""
        rv = self.river
        need = rv.width / 2 + BANK_CLEAR
        x0 = min(r.x for r in rects)
        x1 = max(r.x2 for r in rects)
        zs = [rv.z(x0 + (x1 - x0) * i / 50) for i in range(51)]
        if side < 0:
            edge = max(r.z2 for r in rects)
            dz = min(zs) - need - 4.0 - edge - 2 * rv.a1
        else:
            edge = min(r.z for r in rects)
            dz = max(zs) + need + 4.0 - edge + 2 * rv.a1
        for _ in range(60):
            m = min(rv.rect_clearance(r.x, r.z + dz, r.w, r.d, side) for r in rects) - need
            if m < 0.05:
                break
            dz += m if side < 0 else -m
        return round(dz, 4)

    # -- validity of district positions ------------------------------------------------------------------------------
    def _top_error(self, st, city: City, r: Rect, exclude: str | None = None) -> str | None:
        tops = [(a.id, a.city, a.rect) for a in st.areas.values() if a.parent is None]
        tops += [(rid, c, rr) for rid, (c, rr) in st.resources.items()]
        for aid, acity, arect in tops:
            if aid == exclude:
                continue
            g = rect_gap(r.box(), arect.box())
            if acity == city.name:
                if g < TOP_GAP - EPS:
                    return "overlap"
            elif g < ISLAND_GAP - EPS:
                return "overlap"
        if self.river.rect_clearance(r.x, r.z, r.w, r.d, city.side) < self.river.width / 2 + BANK_CLEAR - 1e-3:
            return "outside"
        return None

    def _place_top(self, st, city: City, w: float, d: float, target: tuple[float, float]) -> tuple[float, float]:
        """Free minimum corner for a new w x d district nearest to `target` (Vogel spiral search)."""
        tx, tz = target
        for k in range(20000):
            rr = 3.0 * math.sqrt(k)
            a = k * GOLDEN
            cx, cz = tx + rr * math.cos(a), tz + rr * math.sin(a)
            cand = Rect(round(cx - w / 2, 4), round(cz - d / 2, 4), w, d)
            if self._top_error(st, city, cand) is None:
                return cand.x, cand.z
        raise RuntimeError("no room for a new district")

    def _target(self, st, city: City, partners: dict[str, float]) -> tuple[float, float]:
        """Traffic-weighted centre of the districts a new district exchanges traffic with (else the island's)."""
        sx = sz = sw = 0.0
        tops = [a for a in st.areas.values() if a.city == city.name and a.parent is None]
        for a in tops:
            w = partners.get(a.path, 0.0)
            if w > 0:
                sx += w * (a.rect.x + a.rect.w / 2)
                sz += w * (a.rect.z + a.rect.d / 2)
                sw += w
        if sw > 0:
            return sx / sw, sz / sw
        r = city.rect
        return r.x + r.w / 2, r.z + r.d / 2

    # -- growth -------------------------------------------------------------------------------------------------------
    def _main_area(self, st, city: str, path: str) -> Area | None:
        for a in st.areas.values():               # ordered by creation: the first one is the directory's area
            if a.city == city and a.path == path and not a.annex:
                return a
        return None

    def _place_new(self, conn, st, city: City, rels, unplaced: set[str], fp, repo_of, present_paths, now, traffic):
        tops = area_tree(rels)
        batches: dict[str | None, list[str]] = {}
        root_area = self._main_area(st, city.name, "")

        def visit(node: Node, host: Area | None):
            pa = self._main_area(st, city.name, node.path)
            if pa is None:
                new = [f for f in node.all_files() if f in unplaced]
                if len(new) >= 2:                                  # a new (sub)directory: its own block
                    sub = subtree_node(node.path, node.name, new)
                    self._new_block(conn, st, city, host, sub, self._name_under(node.path, host, node.name),
                                    False, fp, repo_of, now, traffic)
                    return
            else:
                host = pa
            for f in node.files:
                if f in unplaced:
                    batches.setdefault(host.id if host else None, []).append(f)
            for c in node.children:
                visit(c, host)

        for top in tops:
            visit(top, root_area)
        for host_id in sorted(batches, key=lambda h: (h is None, h or "")):
            files = batches[host_id]
            if host_id is None:
                node = Node("", ROOT_NAME, sorted(files), [])
                self._new_block(conn, st, city, None, node, ROOT_NAME, False, fp, repo_of, now, traffic)
            else:
                self._fill(conn, st, city, st.areas[host_id], files, fp, repo_of, present_paths, now, traffic)

    @staticmethod
    def _name_under(path: str, host: Area | None, fallback: str) -> str:
        if host is not None and host.path and path.startswith(host.path + "/"):
            return path[len(host.path) + 1:]
        if host is not None and not host.path:
            return path or ROOT_NAME
        return path or fallback

    def _obstacles(self, st, area: Area, lot_gap: float, kid_gap: float) -> list[tuple[Rect, float]]:
        obs = [(lot.rect, lot_gap) for lot in st.lots.get(area.id, {}).values()]
        obs += [(a.rect, kid_gap) for a in st.areas.values() if a.parent == area.id]
        return obs

    @staticmethod
    def _inner(area: Area, pad: float) -> Rect:
        r = area.rect
        return Rect(r.x + pad, r.z + pad, r.w - 2 * pad, r.d - 2 * pad)

    def _district_of(self, st, area: Area | None) -> Area | None:
        while area is not None and area.parent is not None:
            area = st.areas.get(area.parent)
        return area

    def _new_block(self, conn, st, city: City, host: Area | None, node: Node, name: str, annex: bool, fp, repo_of,
                   now, traffic):
        """Place a new area (with its sub-areas) in free room of `host`, else as a new district nearest to the
        bridgehead of its own gate (`anchors`, the town after a refactor), else next to the districts it exchanges
        traffic with (an annex when it belongs to an existing area)."""
        block = pack_node(node, fp, self._deps)
        if host is not None:
            spot = _free_spot(self._inner(host, BORDER_GAP), self._obstacles(st, host, LOT_CLEAR, SIBLING_GAP),
                              block.w, block.d)
            if spot is not None:
                self._refine_new(st, city, block, spot[0], spot[1], repo_of)
                return self._materialize(conn, st, city.name, node, block, spot[0], spot[1], host.id, name,
                                         False, annex, repo_of, now)
        top_path = node.path.split("/", 1)[0] if node.path else ""
        partners: dict[str, float] = {}
        home = self._district_of(st, host)
        if home is not None:
            partners[home.path] = 10.0
        for (pa, pb), w in traffic.items():
            if pa == top_path and pb != top_path:
                partners[pb] = partners.get(pb, 0.0) + w
            elif pb == top_path and pa != top_path:
                partners[pa] = partners.get(pa, 0.0) + w
        anchor = next((pt for d, pt in sorted(self._anchors.items())
                       if node.path and (d == node.path or d.startswith(node.path + "/"))), None)
        target = anchor if anchor is not None else self._target(st, city, partners)
        x, z = self._place_top(st, city, block.w, block.d, target)
        self._refine_new(st, city, block, x, z, repo_of)
        full = node.path or ROOT_NAME
        # a new directory of the component root is a district of its own, not an annex of the root's files
        own = not annex and (host is None or (host.parent is None and host.path == "" and node.path != ""))
        a = self._materialize(conn, st, city.name, node, block, x, z, None, full if own else full + ANNEX_SUFFIX,
                              False, not own, repo_of, now)
        st.update_rects()
        return a

    def _centres(self, st, city: str, repo_of) -> dict[str, tuple[float, float]]:
        """Lot centre of every present file of a city (component-relative path)."""
        rel = {p: r for r, p in repo_of.items()}
        out = {}
        for p in st.placements.values():
            a = st.areas.get(p.area)
            lot = st.lots.get(p.area, {}).get(p.lot)
            if p.present and a is not None and a.city == city and lot is not None and p.path in rel:
                out[rel[p.path]] = (lot.rect.x + lot.rect.w / 2, lot.rect.z + lot.rect.d / 2)
        return out

    def _refine_new(self, st, city: City, block: Block, x: float, z: float, repo_of):
        pos = self._centres(st, city.name, repo_of)
        _block_centres(block, x, z, pos)
        refine_block(block, x, z, pos, self._deps)

    def _fill(self, conn, st, city, host: Area, files: list[str], fp, repo_of, present_paths, now, traffic):
        """New files of an existing area. A file importing (or imported by) files of the estate takes the free lot
        (never used, or left by a deleted file) nearest to their import-weighted centre, else a new lot in the free
        room nearest to it; a file tied to nothing there takes a never-used lot, then a lot left by a deleted file,
        then a new lot in free room of the area. The rest makes one annex block."""
        lots = st.lots.setdefault(host.id, {})
        used = {p.lot for p in st.placements.values() if p.area == host.id}
        freed = {p.lot: p for p in sorted(st.placements.values(), key=lambda p: (p.lot, p.path))
                 if p.area == host.id and not p.present and p.path not in present_paths}
        inside = {host.id}
        grew = True
        while grew:
            grew = False
            for a in st.areas.values():
                if a.parent in inside and a.id not in inside:
                    inside.add(a.id)
                    grew = True
        pos = self._centres(st, city.name, repo_of)
        rel = {pth: r for r, pth in repo_of.items()}
        here = {rel[p.path] for p in st.placements.values() if p.present and p.area in inside and p.path in rel}

        def target(f):
            sx = sz = sw = 0.0
            for g, wt in sorted(self._deps.get(f, {}).items()):
                if g in here and g in pos:
                    sx += wt * pos[g][0]
                    sz += wt * pos[g][1]
                    sw += wt
            return (sx / sw, sz / sw) if sw > 0 else None

        def tie(f):
            return sum(wt for g, wt in self._deps.get(f, {}).items() if g in here)

        rest = []
        for f in sorted(files, key=lambda f: (-tie(f), _rank(fp[f]), f)):
            fw, fd = _fp(fp[f])
            tgt = target(f)

            def fits(r: Rect) -> bool:
                return r.w >= fw + BUILDING_GAP - EPS and r.d >= fd + BUILDING_GAP - EPS

            def far(r: Rect) -> float:
                return round(abs(r.x + r.w / 2 - tgt[0]) + abs(r.z + r.d / 2 - tgt[1]), 4)

            spare = [lot for i, lot in sorted(lots.items()) if i not in used and fits(lot.rect)]
            left = [lots[i] for i in sorted(freed) if i in lots and fits(lots[i].rect)]
            if tgt is not None:
                cands = [(far(l.rect), l.rect.w * l.rect.d, l.idx, l) for l in spare + left]
            else:
                cands = [(0, l.rect.w * l.rect.d, l.idx, l) for l in spare] or \
                    [(0, 0, k, l) for k, l in enumerate(left)]
            lot = min(cands, key=lambda c: c[:3])[3] if cands else None
            if lot is not None and lot.idx in freed:
                p = freed.pop(lot.idx)
                del st.placements[p.path]
                conn.execute("DELETE FROM placements WHERE project=? AND path=?", (self.project, p.path))
            if lot is None:
                ew, ed = fw + BUILDING_GAP, fd + BUILDING_GAP
                spot = _free_spot(self._inner(host, LOT_CLEAR), self._obstacles(st, host, 0.0, LOT_CLEAR), ew, ed,
                                  near=tgt)
                if spot is not None:
                    lot = Lot(host.id, max(lots, default=-1) + 1, Rect(spot[0], spot[1], ew, ed))
                    lots[lot.idx] = lot
                    self._save_lot(conn, lot)
            if lot is None:
                rest.append(f)
                continue
            used.add(lot.idx)
            pl = Placement(repo_of[f], host.id, lot.idx, fw, True, self._house.get(repo_of[f]), fd)
            st.placements[pl.path] = pl
            self._save_placement(conn, pl, now)
            pos[f] = (lot.rect.x + lot.rect.w / 2, lot.rect.z + lot.rect.d / 2)
            here.add(f)
        if rest:
            parent = st.areas.get(host.parent) if host.parent else None
            node = Node(host.path, host.name + ANNEX_SUFFIX, sorted(rest), [])
            self._new_block(conn, st, city, parent, node, host.name + ANNEX_SUFFIX, True, fp, repo_of, now, traffic)

    # -- the town after a split ----------------------------------------------------------------------------------------
    def _split_area(self, conn, st, city: City, path: str, kids: list[str], rels: list[str], fp, repo_of, now,
                    label: str):
        """The interior of the estate `path` laid out again for a split (only ever on an in-memory copy): one plate per
        new sub-estate of `kids` (component-relative directories, reading order), the sub-estates it already has moved
        whole, the files that stay directly in it as one group of its own lots last; in rows left to right, top to
        bottom, SIBLING_GAP apart, BORDER_GAP inside its border (`_split_rows`). The estate keeps its corner and size and
        nothing outside it moves when the plates fit. When the plates do not fit, the estate grows as little as possible where its parent
        has free room (`_split_room`); when that is not possible either, room is made around it (`_split_push`), so
        every new sub-estate always stands inside it. Both are said in `LayoutResult.warnings`."""
        P = self._main_area(st, city.name, path)
        if P is None:
            return
        node = subtree_node(path, P.name, sorted(r for r in rels if r.startswith(path + "/")))
        rank = {k: i for i, k in enumerate(kids)}
        old_kids = {a.path: a for a in st.areas.values() if a.parent == P.id}

        def shapes(n: Node, pad: float) -> list[tuple[float, float, tuple[Node, float]]]:
            """A plate in each shape of SPLIT_ASPECTS (w, d without `pad` around the lots; the block made for the
            chosen one is never bigger)."""
            out = {}
            for asp, (w, d) in plate_shapes(n, fp, self._deps, SPLIT_ASPECTS).items():
                out.setdefault((round(w - 2 * pad, 4), round(d - 2 * pad, 4)), (n, asp))
            return [(w, d, b) for (w, d), b in sorted(out.items())]

        new_items, old_items = [], []
        for c in node.children:
            k = next((k for k in kids if c.path == k or c.path.startswith(k + "/")), None)
            if k is not None and self._main_area(st, city.name, c.path) is None:
                new_items.append(((rank[k], c.path), "new", c, shapes(c, 0.0)))
            elif c.path in old_kids:
                a = old_kids[c.path]
                old_items.append(((0, c.path), "old", a, [(a.rect.w, a.rect.d, None)]))
            # anything else (another new directory, an area that is not there): its files stay unplaced, usual rules
        new_items.sort(key=lambda it: it[0])
        old_items.sort(key=lambda it: it[0])
        core_item = [((0, ""), "core", None, shapes(Node(path, P.name, sorted(node.files), []), BORDER_GAP))] \
            if node.files else []
        items = new_items + old_items + core_item

        def rows(lst, width):
            return _split_rows([[(w, d) for w, d, _b in it[3]] for it in lst], width, SIBLING_GAP)

        inner = self._inner(P, BORDER_GAP)
        pos, pick, W, D = rows(items, inner.w)
        rect = P.rect
        if W > inner.w + EPS or D > inner.d + EPS:
            chain = self._split_room(st, city, P, [[(w, d) for w, d, _b in it[3]] for it in items])
            if chain is not None:
                rect = chain[0][1]
                pos, pick, W, D = rows(items, rect.w - 2 * BORDER_GAP)
                for a, r in chain[1:]:
                    a.rect = r
                    self._save_area(conn, a)
                more = [f"{round(rect.w - P.rect.w)} m wszerz"] if rect.w > P.rect.w + EPS else []
                more += [f"{round(rect.d - P.rect.d)} m w głąb"] if rect.d > P.rect.d + EPS else []
                self._warnings.append(f"Osiedle {label} po podziale jest większe ({', '.join(more)}): osobne osiedla "
                                      "potrzebują ulic między sobą. Budynki poza nim stoją, gdzie stały.")
            else:
                # no free land around it: make room in this view (the estate grows, what stands beyond it moves)
                rect = self._split_push(conn, st, city, P, [[(w, d) for w, d, _b in it[3]] for it in items])
                pos, pick, W, D = rows(items, rect.w - 2 * BORDER_GAP)
                self._warnings.append(f"Po podziale osiedle {label} potrzebuje więcej miejsca: w tym widoku sąsiednie "
                                      "osiedla są przesunięte.")
        # the old interior goes: its lots, the placements on them, sub-estates whose directory is not one any more
        conn.execute("DELETE FROM lots WHERE project=? AND area=?", (self.project, P.id))
        conn.execute("DELETE FROM placements WHERE project=? AND district=?", (self.project, P.id))
        st.lots[P.id] = {}
        for p in [p for p in st.placements.values() if p.area == P.id]:
            del st.placements[p.path]
        keep = {it[2].id for it in items if it[1] == "old"}
        for a in list(old_kids.values()):
            if a.id not in keep:
                self._drop_area(conn, st, a)
        if (rect.x, rect.z, rect.w, rect.d) != (P.rect.x, P.rect.z, P.rect.w, P.rect.d):
            P.rect = Rect(round(rect.x, 4), round(rect.z, 4), round(rect.w, 4), round(rect.d, 4))
            self._save_area(conn, P)
        ix, iz = P.rect.x + BORDER_GAP, P.rect.z + BORDER_GAP
        later = []
        for (_k, kind, obj, opts), (px, pz), m in zip(items, pos, pick):
            x, z = round(ix + px, 4), round(iz + pz, 4)
            block = pack_node(opts[m][2][0], fp, self._deps, spare=False, aspect=opts[m][2][1]) if opts[m][2] else None
            if kind == "core":
                lots = st.lots.setdefault(P.id, {})
                for i, (lr, f) in enumerate(block.lots):
                    lot = Lot(P.id, i, Rect(round(x + lr.x - BORDER_GAP, 4), round(z + lr.z - BORDER_GAP, 4), lr.w, lr.d))
                    lots[i] = lot
                    self._save_lot(conn, lot)
                    if f is not None:
                        pth = repo_of[f]
                        w, d = self._fp.get(pth, (lr.w - BUILDING_GAP, lr.d - BUILDING_GAP))
                        pl = Placement(pth, P.id, i, w, True, self._house.get(pth), d)
                        st.placements[pth] = pl
                        self._save_placement(conn, pl, now)
            elif kind == "old":
                self._shift(conn, st, obj, round(x - obj.rect.x, 4), round(z - obj.rect.z, 4))
            else:
                later.append((obj, block, x, z))
        for c, block, x, z in later:             # the new plates last: their lots lean towards where the others stand
            self._refine_new(st, city, block, x, z, repo_of)
            self._materialize(conn, st, city.name, c, block, x, z, P.id, self._name_under(c.path, P, c.name), False,
                              False, repo_of, now)
        st.update_rects()

    def _split_room(self, st, city: City, P: Area,
                    items: list[list[tuple[float, float]]]) -> list[tuple[Area, Rect]] | None:
        """The smallest rectangle grown from P's (keeping the corner on the sides it does not grow) in which the plates
        fit in rows and that stands where nothing else does, with the ancestors it pushes past grown just as much
        (`_grown`); None when there is no such place."""
        cands = []
        base = P.rect.w - 2 * BORDER_GAP
        widest = max(min(w for w, _d in it) for it in items)
        for k in range(0, 41):
            iw = max(base, widest) + k * max(1.0, base * 0.02)
            _pos, _pick, W, D = _split_rows(items, iw, SIBLING_GAP)
            w = round(max(P.rect.w, W + 2 * BORDER_GAP), 4)
            d = round(max(P.rect.d, D + 2 * BORDER_GAP), 4)
            dw, dd = w - P.rect.w, d - P.rect.d
            for sx in ((0.0, -dw) if dw > EPS else (0.0,)):
                for sz in ((0.0, -dd) if dd > EPS else (0.0,)):
                    cands.append((round(w * d, 2), abs(sx) + abs(sz), k, sx, sz,
                                  Rect(round(P.rect.x + sx, 4), round(P.rect.z + sz, 4), w, d)))
        for c in sorted(cands, key=lambda c: c[:5]):
            got = self._grown(st, city, P, c[5])
            if got is not None:
                return got
        return None

    def _grown(self, st, city: City, A: Area, r: Rect) -> list[tuple[Area, Rect]] | None:
        """A at rectangle r (it only grows), and every ancestor grown to keep BORDER_GAP around it, when nothing else
        stands there: SIBLING_GAP from the siblings, LOT_CLEAR from the parent's lots, a district TOP_GAP from the
        other districts and resources and off the river (`_top_error`); else None."""
        if A.parent is None:
            return [(A, r)] if self._top_error(st, city, r, exclude=A.id) is None else None
        parent = st.areas[A.parent]
        if any(s.parent == A.parent and s.id != A.id and rect_gap(r.box(), s.rect.box()) < SIBLING_GAP - EPS
               for s in st.areas.values()):
            return None
        if any(self._covers(r, lot.rect) for lot in st.lots.get(parent.id, {}).values()):
            return None
        if self._inner(parent, BORDER_GAP).contains(r):
            return [(A, r)]
        pr = parent.rect
        x0, z0 = min(pr.x, r.x - BORDER_GAP), min(pr.z, r.z - BORDER_GAP)
        x1, z1 = max(pr.x2, r.x2 + BORDER_GAP), max(pr.z2, r.z2 + BORDER_GAP)
        up = self._grown(st, city, parent, Rect(round(x0, 4), round(z0, 4), round(x1 - x0, 4), round(z1 - z0, 4)))
        return None if up is None else [(A, r)] + up

    def _split_push(self, conn, st, city: City, P: Area, items: list[list[tuple[float, float]]]) -> Rect:
        """Room for the plates of a split estate where no free land is next to it (only ever on an in-memory copy):
        P grows by (dw, dd), east and away from the river, keeping its other corner; at each level up to the island,
        whatever stands wholly east of the grown area's old east edge moves east by dw and whatever stands wholly beyond
        its old edge away from the river moves that way by dd (siblings with their sub-areas and lots, the parent's own
        lots, on the island its districts and resources), and the parent grows by the same (dw, dd). Inserting a strip
        along a line keeps every gap that was there, so no two areas come closer than before. Of the sizes tried (as in
        `_split_room`), the one moving the fewest districts outside P's district, then the smallest, that keeps clear
        of the other islands and of the river; when none does, the one growing away from the river only. Returns P's
        new rectangle (P itself is not changed here)."""
        up = city.side <= 0                         # north of the river (and islands off it): grow north
        base = P.rect.w - 2 * BORDER_GAP
        widest = max(min(w for w, _d in it) for it in items)
        best = fallback = None
        for k in range(0, 41):
            iw = max(base, widest) + k * max(1.0, base * 0.02)
            _pos, _pick, W, D = _split_rows(items, iw, SIBLING_GAP)
            dw = round(max(0.0, W + 2 * BORDER_GAP - P.rect.w), 4)
            dd = round(max(0.0, D + 2 * BORDER_GAP - P.rect.d), 4)
            plan = self._push_plan(st, city, P, dw, dd, up)
            if fallback is None and dw <= EPS:
                fallback = plan
            if plan["ok"] and (best is None or plan["cost"] < best["cost"]):
                best = plan
        plan = best or fallback or plan
        self._apply_push(conn, st, plan)
        return plan["rect"]

    def _apply_push(self, conn, st, plan: dict):
        """Carry out a `_push_plan` (everything but P's own rectangle). Parked lots of the grown ancestors go: the
        ground they stood on is no longer where it was."""
        for aid, r in plan["grow"].items():
            self._regrow(conn, st.areas[aid], r)
            conn.execute("DELETE FROM parked_lots WHERE project=? AND area=?", (self.project, aid))
        for aid, (dx, dz) in plan["shift"].items():
            self._shift(conn, st, st.areas[aid], dx, dz)
        for (aid, i), (dx, dz) in plan["lots"].items():
            lot = st.lots[aid][i]
            lot.rect = lot.rect.moved(dx, dz)
            self._save_lot(conn, lot)
        for rid, (dx, dz) in plan["res"].items():
            cname, r = st.resources[rid]
            r = r.moved(dx, dz)
            st.resources[rid] = (cname, r)
            conn.execute("UPDATE resources SET x=?, z=? WHERE project=? AND id=?", (r.x, r.z, self.project, rid))
        st.update_rects()

    def _regrow(self, conn, a: Area, r: Rect):
        """Give an area a larger rectangle; the planned corner of a moved area follows its corner."""
        if a.plan is not None:
            a.plan = (round(a.plan[0] + r.x - a.rect.x, 4), round(a.plan[1] + r.z - a.rect.z, 4))
        a.rect = Rect(round(r.x, 4), round(r.z, 4), round(r.w, 4), round(r.d, 4))
        self._save_area(conn, a)

    def _push_plan(self, st, city: City, P: Area, dw: float, dd: float, up: bool, west: bool = False) -> dict:
        """What `_split_push` moves for P grown by (dw, dd): grown areas, shifted areas (whole), shifted lots and
        resources, whether it keeps clear of the other islands and the river, and its cost; `west`: it grows west
        instead of east, and what stands wholly west of it moves that way."""
        grow, shift, lots, res = {}, {}, {}, {}
        sx = dw if west else 0.0
        A, r = P, Rect(round(P.rect.x - sx, 4), round(P.rect.z - dd, 4) if up else P.rect.z, round(P.rect.w + dw, 4),
                       round(P.rect.d + dd, 4))
        rect = r
        while True:
            lx = A.rect.x if west else A.rect.x2
            lz = A.rect.z if up else A.rect.z2

            def by(b: Rect) -> tuple[float, float]:
                if west:
                    dx = -dw if b.x2 <= lx + EPS else 0.0
                else:
                    dx = dw if b.x >= lx - EPS else 0.0
                if up:
                    dz = -dd if b.z2 <= lz + EPS else 0.0
                else:
                    dz = dd if b.z >= lz - EPS else 0.0
                return dx, dz

            if A is not P:
                grow[A.id] = r
            for s in st.areas.values():
                if s.id != A.id and s.parent == A.parent and (A.parent is not None or s.city == city.name):
                    m = by(s.rect)
                    if m != (0.0, 0.0):
                        shift[s.id] = m
            if A.parent is None:
                for rid, (cname, rr) in st.resources.items():
                    m = by(rr)
                    if cname == city.name and m != (0.0, 0.0):
                        res[rid] = m
                break
            parent = st.areas[A.parent]
            for i, lot in st.lots.get(parent.id, {}).items():
                m = by(lot.rect)
                if m != (0.0, 0.0):
                    lots[(parent.id, i)] = m
            pr = parent.rect
            A = parent
            r = Rect(round(pr.x - sx, 4), round(pr.z - dd, 4) if up else pr.z, round(pr.w + dw, 4), round(pr.d + dd, 4))
        top = A                                     # P's district: what moves beyond it moves outside it
        tops = {s.id: s.rect.moved(*shift[s.id]) for s in st.areas.values() if s.id in shift and s.parent is None}
        tops[top.id] = grow.get(top.id, rect)
        moved_out = sum(1 for aid in tops if aid != top.id)
        ok = True
        for aid, b in tops.items():
            others = [a.rect for a in st.areas.values() if a.parent is None and a.city != city.name]
            others += [rr for cname, rr in st.resources.values() if cname != city.name]
            if any(rect_gap(b.box(), o.box()) < ISLAND_GAP - EPS for o in others) or \
                    self.river.rect_clearance(b.x, b.z, b.w, b.d, city.side) < \
                    self.river.width / 2 + BANK_CLEAR - 1e-3:
                ok = False
                break
        return {"rect": rect, "grow": grow, "shift": shift, "lots": lots, "res": res, "ok": ok,
                "cost": (moved_out, round(rect.w * rect.d, 2), dw)}

    def _subtree(self, st, a: Area) -> list[str]:
        out = [a.id]
        grew = True
        while grew:
            grew = False
            for s in st.areas.values():
                if s.parent in out and s.id not in out:
                    out.append(s.id)
                    grew = True
        return out

    def _shift(self, conn, st, a: Area, dx: float, dz: float):
        """Translate an area with its sub-areas and lots (the town after a split: an old sub-estate moved whole)."""
        if dx == 0 and dz == 0:
            return
        for sid in self._subtree(st, a):
            s = st.areas[sid]
            s.rect = s.rect.moved(dx, dz)
            if s.plan is not None:
                s.plan = (round(s.plan[0] + dx, 4), round(s.plan[1] + dz, 4))
            self._save_area(conn, s)
            for lot in st.lots.get(sid, {}).values():
                lot.rect = lot.rect.moved(dx, dz)
                self._save_lot(conn, lot)
            conn.execute("UPDATE parked_lots SET x=round(x+?, 4), z=round(z+?, 4) WHERE project=? AND area=?",
                         (dx, dz, self.project, sid))

    def _drop_area(self, conn, st, a: Area):
        """Remove an area with its sub-areas, lots and placements (its files are placed again by the usual rules)."""
        for sid in self._subtree(st, a):
            for p in [p for p in st.placements.values() if p.area == sid]:
                del st.placements[p.path]
            st.lots.pop(sid, None)
            del st.areas[sid]
            for t, col in (("areas", "id"), ("lots", "area"), ("placements", "district"), ("parked_lots", "area")):
                conn.execute(f"DELETE FROM {t} WHERE project=? AND {col}=?", (self.project, sid))

    # -- expansion ----------------------------------------------------------------------------------------------------
    def _annex_owner(self, st, a: Area) -> Area | None:
        """The estate an annex belongs to: its directory's own area, else (an overflowed new subdirectory) the area of
        the nearest directory above it."""
        best = None
        for m in st.areas.values():
            if m.city == a.city and not m.annex and (m.path == a.path or not m.path or a.path.startswith(m.path + "/")):
                if best is None or len(m.path) > len(best.path):
                    best = m
        return best

    def expand(self, area_id: str, comps: dict[str, str], deps: dict[str, dict[str, dict[str, float]]] | None = None) \
            -> tuple[Area, dict]:
        """Make an estate big enough for its annexes and take them in (docs/contract.md, "Expanding an estate").
        `area_id`: the estate or one of its annexes; `comps`: component path per city; `deps` as in `place`.

        Nothing inside the estate moves: it grows along one side, and the strip gained holds the files of its annexes
        (with spare lots for about SPARE of the whole estate) and, as sub-estates, the new subdirectories that had
        found no room. Of all sides and shapes the one adding the least ground where nothing else stands wins
        (`_grown`: the parents grow with it where they must); only when there is none do the neighbours make room
        (`_push_plan`), as few districts as possible. Deterministic, so a preview on a copy and the real thing agree.
        Returns the estate and a report {annexes, files, subEstates, spare, mode, grow, grown, shifted, resources}. Raises
        MoveError: 404 `not_found`, 409 `nothing_to_expand`, 409 `no_room`."""
        with self.store.tx() as conn:
            st = self._load(conn)
            a = self._area(st, area_id)
            P = self._annex_owner(st, a) if a.annex else a
            annexes = [x for x in st.areas.values() if x.annex and P is not None and x.city == P.city and
                       self._annex_owner(st, x) is P]
            if P is None or not annexes:
                raise MoveError(409, "nothing_to_expand", "To osiedle nie ma aneksów: wszystko się w nim mieści.")
            city = st.cities[P.city]
            comp = comps.get(city.name, "")
            pre = comp + "/" if comp else ""
            rel = {p.path: p.path[len(pre):] for p in st.placements.values() if p.path.startswith(pre)}
            repo_of = {r: p for p, r in rel.items()}
            self._deps = {rel[f]: {rel[g]: w for g, w in nb.items() if g in rel}
                          for f, nb in (deps or {}).get(city.name, {}).items() if f in rel}
            # what comes in: files of the estate's own directory, and whole subdirectories
            own: list[str] = []
            subs: dict[str, list[str]] = {}
            report = {"annexes": [], "files": 0, "subEstates": [], "spare": 0}
            for x in annexes:
                inside = set(self._subtree(st, x))
                files = sorted(rel[p.path] for p in st.placements.values() if p.present and p.area in inside and p.path in rel)
                report["annexes"].append({"id": x.id, "path": x.path, "name": x.name, "files": len(files)})
                report["files"] += len(files)
                if x.path == P.path:
                    own += files
                elif files:
                    subs.setdefault(x.path, []).extend(files)
            moving = own + [f for fs in subs.values() for f in fs]
            pls = {f: st.placements[repo_of[f]] for f in moving}
            fp = {f: (p.size, p.depth or p.size) for f, p in pls.items()}
            self._fp = {p.path: fp[f] for f, p in pls.items()}
            self._house = {p.path: p.house for p in pls.values()}
            here = [(p.size, p.depth or p.size) for p in st.placements.values() if p.present and p.area == P.id]
            for x in annexes:
                self._drop_area(conn, st, x)
            # the annexes in each shape tried: (width, depth, block, sub-estate or None for the estate's own lots)
            items: list[list[tuple[float, float, Block, Node | None]]] = []

            def shapes(node: Node, pad: float, extra, sub: Node | None):
                got = {}
                for asp in (SPLIT_ASPECTS if not node.children else (placement.ASPECT,)):
                    b = pack_node(node, fp, self._deps, aspect=asp, extra=extra)
                    got.setdefault((round(b.w - 2 * pad, 4), round(b.d - 2 * pad, 4)), b)
                items.append([(w, d, b, sub) for (w, d), b in sorted(got.items(), key=lambda kv: kv[0])])

            if own:
                extra = _spares(here + [fp[f] for f in own])[:MAX_EXPAND_SPARES]
                report["spare"] = len(extra)
                shapes(Node(P.path, P.name, sorted(own), []), BORDER_GAP, extra, None)
            for path, files in sorted(subs.items()):
                node = subtree_node(path, _base(path), sorted(files))
                shapes(node, 0.0, None, node)
            old = P.rect
            report.update(mode="inside", grown=[], shifted=[], resources=0)
            if items:
                best = self._expand_place(st, city, P, items)
                if best is None:
                    raise MoveError(409, "no_room", "Nie ma jak powiększyć tego osiedla: z każdej strony stoi inna wyspa "
                                                    "albo rzeka. Odsuń je ręcznie i spróbuj jeszcze raz.")
                report["mode"] = best["mode"]
                if best["mode"] == "push":
                    plan = best["plan"]
                    self._apply_push(conn, st, plan)
                    report["grown"] = list(plan["grow"])
                    report["resources"] = len(plan["res"])
                    report["shifted"] = [{"id": i, "dx": dx, "dz": dz} for i, (dx, dz) in plan["shift"].items()]
                for g, r in best["chain"]:
                    if g is not P:
                        report["grown"].append(g.id)
                    self._regrow(conn, g, r)
                later = []
                for opts, (px, pz), m in zip(items, best["pos"], best["pick"]):
                    _w, _d, block, sub = opts[m]
                    x, z = round(best["x"] + px, 4), round(best["z"] + pz, 4)
                    if sub is not None:
                        later.append((sub, block, x, z))
                        continue
                    ox, oz = x - BORDER_GAP, z - BORDER_GAP
                    self._refine_new(st, city, block, ox, oz, repo_of)
                    lots = st.lots.setdefault(P.id, {})
                    parked = conn.execute("SELECT MAX(idx) FROM parked_lots WHERE project=? AND area=?",
                                          (self.project, P.id)).fetchone()[0]
                    first = max(max(lots, default=-1), -1 if parked is None else parked) + 1
                    for i, (lr, f) in enumerate(block.lots, start=first):
                        lot = Lot(P.id, i, Rect(round(ox + lr.x, 4), round(oz + lr.z, 4), lr.w, lr.d))
                        lots[i] = lot
                        self._save_lot(conn, lot)
                        if f is not None:
                            pth = repo_of[f]
                            pl = Placement(pth, P.id, i, fp[f][0], True, self._house.get(pth), fp[f][1])
                            st.placements[pth] = pl
                            self._save_placement(conn, pl, time.time())
                for node, block, x, z in later:
                    self._refine_new(st, city, block, x, z, repo_of)
                    k = self._materialize(conn, st, city.name, node, block, x, z, P.id,
                                          self._name_under(node.path, P, node.name), False, False, repo_of, time.time())
                    report["subEstates"].append({"id": k.id, "path": k.path, "name": k.name})
            report["grow"] = {"w": round(P.rect.w - old.w, 2), "d": round(P.rect.d - old.d, 2)}
            into = {s["path"]: s["id"] for s in report["subEstates"]}
            self._move_rules(conn, {x["id"]: into.get(x["path"], P.id) for x in report["annexes"]})
            st.update_rects()
            return P, report

    def _expand_place(self, st, city: City, P: Area, items) -> dict | None:
        """Where the plates of an expansion go: {mode: inside | free | push, x, z (corner of the plates), pos, pick,
        chain: [(area, new rectangle)], plan}; None when no side works."""
        sizes = [[(w, d) for w, d, _b, _s in it] for it in items]
        inner = self._inner(P, BORDER_GAP)
        widest = max(min(w for w, _d in it) for it in sizes)
        total = max(sum(max(w for w, _d in it) + SIBLING_GAP for it in sizes), widest)
        widths = sorted({round(max(widest, inner.w), 4), *(round(widest + (total - widest) * k / 12, 4) for k in range(13))})
        up = city.side <= 0
        R = P.rect
        gap = SIBLING_GAP - BORDER_GAP                        # from the old border (content keeps BORDER_GAP to it)
        obstacles = self._obstacles(st, P, SIBLING_GAP, SIBLING_GAP)
        free, push = [], []
        n = 0
        for iw in widths:
            # only shapes that fit this width (`_split_rows` lets an item alone in its row be wider)
            fits = [[m for m, (w, _d) in enumerate(it) if w <= iw + EPS] for it in sizes]
            pos, pick, W, D = _split_rows([[it[m] for m in ms] for it, ms in zip(sizes, fits)], iw, SIBLING_GAP)
            pick = [ms[m] for ms, m in zip(fits, pick)]
            base = {"pos": pos, "pick": pick}
            spot = _free_spot(inner, obstacles, W, D)
            if spot is not None:
                return {"mode": "inside", "x": spot[0], "z": spot[1], "chain": [], **base}
            for side in "NSEW":
                dw = round(W + SIBLING_GAP if side in "EW" else max(0.0, W - inner.w), 4)
                dd = round(D + SIBLING_GAP if side in "NS" else max(0.0, D - inner.d), 4)

                def corner(r: Rect) -> dict:
                    return {"x": R.x2 + gap if side == "E" else r.x + BORDER_GAP,
                            "z": R.z2 + gap if side == "S" else r.z + BORDER_GAP}

                xs = {"E": (0.0,), "W": (-dw,)}.get(side, (0.0, -dw) if dw > EPS else (0.0,))
                zs = {"S": (0.0,), "N": (-dd,)}.get(side, (0.0, -dd) if dd > EPS else (0.0,))
                for sx in xs:
                    for sz in zs:
                        r = Rect(round(R.x + sx, 4), round(R.z + sz, 4), round(R.w + dw, 4), round(R.d + dd, 4))
                        chain = self._grown(st, city, P, r)
                        if chain is None:
                            continue
                        n += 1
                        long = max(r.w / r.d, r.d / r.w)
                        added = sum(q.w * q.d - g.rect.w * g.rect.d for g, q in chain)
                        free.append((round(added * (1 + 0.15 * (long - 1)), 2), n,
                                     {"mode": "free", "chain": chain, **corner(r), **base}))
                if side == ("S" if up else "N"):
                    continue                                   # towards the river nothing makes room
                for west in ((False, True) if side in "NS" and dw > EPS else (side == "W",)):
                    plan = self._push_plan(st, city, P, dw, dd, up, west)
                    if plan["ok"]:
                        n += 1
                        out, area, _dw = plan["cost"]
                        push.append(((out, len(plan["shift"]), area), n,
                                     {"mode": "push", "plan": plan, "chain": [(P, plan["rect"])],
                                      **corner(plan["rect"]), **base}))
        got = free or push
        return min(got, key=lambda c: c[:2])[2] if got else None

    def _move_rules(self, conn, into: dict[str, str]):
        """Flow rules of annexes that are gone hold for the estate that took them in (one already there wins)."""
        rows = conn.execute("SELECT id, from_area, to_area, verdict, note, created_at FROM flow_rules WHERE project=? "
                            "ORDER BY created_at, id", (self.project,)).fetchall()
        for rid, fa, ta, verdict, note, at in rows:
            a, b = into.get(fa, fa), into.get(ta, ta)
            if (a, b) == (fa, ta):
                continue
            conn.execute("DELETE FROM flow_rules WHERE project=? AND id=?", (self.project, rid))
            if a != b:
                conn.execute("INSERT OR IGNORE INTO flow_rules VALUES (?,?,?,?,?,?,?)",
                             (self.project, "rule-" + short_hash(f"{a}>{b}"), a, b, verdict, note, at))

    # -- moves --------------------------------------------------------------------------------------------------------
    def _area(self, st, area_id: str) -> Area:
        a = st.areas.get(area_id)
        if a is None or a.city not in st.cities:
            raise MoveError(404, "not_found", f"Nie ma osiedla {area_id}.")
        return a

    def move(self, area_id: str, x: float, z: float) -> tuple[Area, tuple[float, float]]:
        """Move an area (with its sub-areas and lots) so that its minimum corner is (x, z). Raises MoveError. A move to
        the planner's own corner of a moved area gives it back (as `unmove`)."""
        with self.store.tx() as conn:
            st = self._load(conn)
            a = self._area(st, area_id)
            prev = (a.rect.x, a.rect.z)
            # the world sends 2 decimals: a corner sent back as read means the stored one
            x = a.rect.x if abs(x - a.rect.x) <= 0.0051 else x
            z = a.rect.z if abs(z - a.rect.z) <= 0.0051 else z
            if round(x - a.rect.x, 4) == 0 and round(z - a.rect.z, 4) == 0:
                return a, prev                                  # its own place: nothing moves, not marked
            if a.plan is not None and abs(x - a.plan[0]) <= 0.0051 and abs(z - a.plan[1]) <= 0.0051:
                x, z = a.plan
            new = Rect(round(x, 4), round(z, 4), a.rect.w, a.rect.d)
            doomed = self._check_place(st, a, new)
            back = a.plan is not None and (new.x, new.z) == (round(a.plan[0], 4), round(a.plan[1], 4))
            self._relocate(conn, st, a, new, doomed, manual=not back)
            return a, prev

    def unmove(self, area_id: str) -> tuple[Area, tuple[float, float]]:
        """Give a moved area back to the planner: it returns to the corner it had before its first manual move and is
        no longer marked `moved`; an area that was not moved is returned unchanged. Raises MoveError (404, or 409
        `overlap` when another estate now stands on that ground)."""
        with self.store.tx() as conn:
            st = self._load(conn)
            a = self._area(st, area_id)
            prev = (a.rect.x, a.rect.z)
            if not a.moved:
                return a, prev
            if a.plan is None:                                  # moved before the planned corner was kept
                a.moved = False
                self._save_area(conn, a)
                return a, prev
            new = Rect(round(a.plan[0], 4), round(a.plan[1], 4), a.rect.w, a.rect.d)
            try:
                doomed = self._check_place(st, a, new)
            except MoveError as e:
                raise MoveError(e.status, "overlap" if e.status == 409 else e.code,
                                "Pierwotne miejsce osiedla jest teraz zajęte: najpierw odsuń to, co tam stoi.") from None
            self._relocate(conn, st, a, new, doomed, manual=False)
            return a, prev

    def _check_place(self, st, a: Area, new: Rect) -> list[Lot]:
        """Validate a new rectangle of area `a`; returns the parent's empty lots it covers. Raises MoveError."""
        city = st.cities[a.city]
        doomed: list[Lot] = []
        if a.parent is None:
            err = self._top_error(st, city, new, exclude=a.id)
            if err == "overlap":
                raise MoveError(409, "overlap", "Za blisko innego osiedla albo innej wyspy (odstęp co najmniej "
                                                f"{TOP_GAP:g} m między dzielnicami).")
            if err == "outside":
                raise MoveError(409, "outside", "Osiedle musi zostać na swoim brzegu rzeki, co najmniej "
                                                f"{BANK_CLEAR:g} m od brzegu.")
            return doomed
        parent = st.areas[a.parent]
        if not self._inner(parent, BORDER_GAP).contains(new):
            raise MoveError(409, "outside", "Osiedle musi zostać wewnątrz swojego osiedla nadrzędnego.")
        for s in st.areas.values():
            if s.parent == a.parent and s.id != a.id and rect_gap(new.box(), s.rect.box()) < SIBLING_GAP - EPS:
                raise MoveError(409, "overlap", f"Za blisko sąsiedniego osiedla (odstęp co najmniej {SIBLING_GAP:g} m).")
        occupied = {p.lot for p in st.placements.values() if p.area == parent.id and p.present}
        for lot in st.lots.get(parent.id, {}).values():
            if self._covers(new, lot.rect):
                if lot.idx in occupied:
                    raise MoveError(409, "overlap", "Za blisko budynku osiedla nadrzędnego.")
                doomed.append(lot)
        return doomed

    @staticmethod
    def _covers(area: Rect, lot: Rect) -> bool:
        return rect_gap(area.box(), lot.box()) < LOT_CLEAR - EPS or area.near(lot, 0.0)

    def _relocate(self, conn, st, a: Area, new: Rect, doomed: list[Lot], manual: bool):
        """Translate `a` with its subtree (lots, parked lots, planned corners of moved descendants) to `new`; park the
        doomed lots of the parent, then bring back every parked lot of the parent that nothing covers any more."""
        for lot in doomed:                                  # empty lots under the moved estate are parked
            rows = conn.execute("SELECT path, size, created_at, removed_at, house, depth FROM placements WHERE project=? AND "
                                "district=? AND lot=?", (self.project, lot.area, lot.idx)).fetchall()
            conn.execute("INSERT OR REPLACE INTO parked_lots VALUES (?,?,?,?,?,?,?,?)",
                         (self.project, lot.area, lot.idx, lot.rect.x, lot.rect.z, lot.rect.w, lot.rect.d,
                          json.dumps([list(r) for r in rows])))
            conn.execute("DELETE FROM lots WHERE project=? AND area=? AND idx=?", (self.project, lot.area, lot.idx))
            conn.execute("DELETE FROM placements WHERE project=? AND district=? AND lot=?",
                         (self.project, lot.area, lot.idx))
            for path, *_rest in rows:
                st.placements.pop(path, None)
            del st.lots[lot.area][lot.idx]
        dx, dz = round(new.x - a.rect.x, 4), round(new.z - a.rect.z, 4)
        prev = (a.rect.x, a.rect.z)
        subtree = [a.id]
        changed = True
        while changed:
            changed = False
            for s in st.areas.values():
                if s.parent in subtree and s.id not in subtree:
                    subtree.append(s.id)
                    changed = True
        for sid in subtree:
            s = st.areas[sid]
            s.rect = s.rect.moved(dx, dz)
            if sid == a.id:
                if manual:
                    if not s.moved:                         # first move: keep the planner's corner
                        s.plan = prev
                    s.moved = True
                else:
                    s.plan, s.moved = None, False
                s.rect = Rect(new.x, new.z, s.rect.w, s.rect.d)
            elif s.plan is not None:
                s.plan = (round(s.plan[0] + dx, 4), round(s.plan[1] + dz, 4))
            self._save_area(conn, s)
            for lot in st.lots.get(sid, {}).values():
                lot.rect = lot.rect.moved(dx, dz)
                self._save_lot(conn, lot)
            conn.execute("UPDATE parked_lots SET x=round(x+?, 4), z=round(z+?, 4) WHERE project=? AND area=?",
                         (dx, dz, self.project, sid))
        if a.parent is not None:
            self._unpark(conn, st, a.parent)

    def _unpark(self, conn, st, area_id: str):
        """Parked lots of an area come back where no child area covers them and no lot overlaps them."""
        rows = conn.execute("SELECT idx, x, z, w, d, placements FROM parked_lots WHERE project=? AND area=? "
                            "ORDER BY idx", (self.project, area_id)).fetchall()
        kids = [s.rect for s in st.areas.values() if s.parent == area_id]
        lots = st.lots.setdefault(area_id, {})
        for idx, x, z, w, d, pls in rows:
            r = Rect(x, z, w, d)
            if any(self._covers(k, r) for k in kids) or any(r.near(o.rect, 0.0) for o in lots.values()):
                continue
            conn.execute("DELETE FROM parked_lots WHERE project=? AND area=? AND idx=?", (self.project, area_id, idx))
            new_idx = idx if idx not in lots else max(lots) + 1
            lot = Lot(area_id, new_idx, r)
            lots[new_idx] = lot
            self._save_lot(conn, lot)
            for path, size, created, removed, *more in json.loads(pls or "[]"):
                if path in st.placements:                       # the file came back and stands elsewhere
                    continue
                house = more[0] if more else None
                depth = more[1] if len(more) > 1 else None
                st.placements[path] = Placement(path, area_id, new_idx, size, False, house, depth)
                conn.execute("INSERT OR REPLACE INTO placements (project, path, district, lot, size, present, "
                             "created_at, removed_at, house, depth) VALUES (?,?,?,?,?,?,?,?,?,?)",
                             (self.project, path, area_id, new_idx, size, 0, created, removed, house, depth))

    # -- resources ----------------------------------------------------------------------------------------------------
    def resources(self, wanted: list[tuple[str, str, float, float]], res: LayoutResult) -> dict[str, Rect]:
        """Footprints of resources [(id, city name, w, d)]: persisted ones stay; a new one takes the free spot nearest
        to the island's side away from the river (TOP_GAP from districts and other resources)."""
        with self.store.tx() as conn:
            st = self._load(conn)
            out = {}
            for rid, cname, w, d in wanted:
                got = st.resources.get(rid)
                if got is not None:
                    out[rid] = got[1]
                    continue
                city = st.cities.get(cname)
                if city is None:
                    continue
                tops = [a.rect for a in st.areas.values() if a.city == cname and a.parent is None]
                if not tops:
                    continue
                x0, z0 = min(r.x for r in tops), min(r.z for r in tops)
                cr = Rect(x0, z0, max(r.x2 for r in tops) - x0, max(r.z2 for r in tops) - z0)
                k = sum(1 for c, _r in st.resources.values() if c == cname)
                off = (k + 1) // 2 * (1 if k % 2 else -1) * (RESOURCE_STEP)
                tx = cr.x + cr.w / 2 + off
                # behind the districts standing at its place in the row (not behind the island's farthest one)
                near = [r for r in tops if r.x - TOP_GAP < tx + w / 2 and tx - w / 2 < r.x2 + TOP_GAP] or tops
                tz = (min(r.z for r in near) - TOP_GAP - d / 2 - 2.0 if city.side < 0 else
                      max(r.z2 for r in near) + TOP_GAP + d / 2 + 2.0)
                x, z = self._place_top(st, city, w, d, (tx, tz))
                rect = Rect(x, z, w, d)
                st.resources[rid] = (cname, rect)
                conn.execute("INSERT OR REPLACE INTO resources VALUES (?,?,?,?,?,?,?,?)",
                             (self.project, rid, cname, x, z, w, d, time.time()))
                st.update_rects()
                out[rid] = rect
            res.cities = st.cities
            res.resources = {rid: v for rid, v in st.resources.items()}
            return out

    # -- bridges ------------------------------------------------------------------------------------------------------
    def bridges(self, gates: list[dict], res: LayoutResult) -> dict[str, BridgeRec]:
        """Bridges and piers of every backend island. `gates`: [{id, city, name, x (handler position), prefix
        (path segments), callers: {city name: calls}}]. Returns bridge id -> BridgeRec with the gates it carries."""
        cities = res.cities
        rows = self.store.q("SELECT id, city, to_city, pos FROM bridges WHERE project=?", (self.project,))
        recs = {bid: BridgeRec(bid, c, t or None, pos) for bid, c, t, pos in rows}
        assign = {g: (b, s) for g, b, s in self.store.q("SELECT gate, bridge, slot FROM bridge_gates WHERE project=?",
                                                         (self.project,))}
        info = {g["id"]: g for g in gates}
        new_rows, new_assign = [], []
        by_city: dict[str, list[dict]] = {}
        for g in gates:
            if g["city"] in cities:
                by_city.setdefault(g["city"], []).append(g)
        for cname in sorted(by_city):
            city = cities[cname]
            glist = sorted(by_city[cname], key=lambda g: (g["x"], g["name"], g["id"]))

            def target(g):
                calls = {c: n for c, n in g["callers"].items() if c in cities and c != cname and
                         cities[c].on_river and cities[c].side != city.side}
                if not calls:
                    return None
                return max(calls, key=lambda c: (calls[c], c))

            want = {g["id"]: target(g) for g in glist}
            mine = {bid: r for bid, r in recs.items() if r.city == cname}
            fresh = []
            for g in glist:
                cur = assign.get(g["id"])
                if cur is not None and cur[0] in mine and mine[cur[0]].to_city == want[g["id"]]:
                    continue
                fresh.append(g)
            if not fresh:
                continue
            if not mine:                                         # first time: merge and lay out along the bank
                groups: list[tuple[str | None, list[dict]]] = []
                for tgt in sorted({want[g["id"]] for g in fresh}, key=lambda t: (t is None, t or "")):
                    members = [g for g in fresh if want[g["id"]] == tgt]
                    for grp in _merge_groups(members, MAX_BRIDGES if tgt else MAX_PIERS):
                        groups.append((tgt, grp))
                desired = [sum(g["x"] for g in grp) / len(grp) for _t, grp in groups]
                order = sorted(range(len(groups)), key=lambda i: (desired[i], groups[i][1][0]["name"]))
                lo, hi = self._bank_span(res, cname, [t for t, _ in groups], len(groups))
                pos = _spread([desired[i] for i in order], lo, hi, BRIDGE_STEP)
                for k, i in enumerate(order):
                    tgt, grp = groups[i]
                    bid = "br-" + short_hash(f"{cname}>{tgt or '-'}:{grp[0]['id']}")
                    recs[bid] = BridgeRec(bid, cname, tgt, round(pos[k], 3))
                    new_rows.append(recs[bid])
                    for s, g in enumerate(grp):
                        assign[g["id"]] = (bid, s)
                        new_assign.append((g["id"], bid, s))
                continue
            for g in fresh:                                      # later: one gate at a time
                tgt = want[g["id"]]
                same = [r for r in recs.values() if r.city == cname and r.to_city == tgt]
                same_ids = {r.id for r in same}
                live_n = len({assign[x][0] for x in info if x in assign and assign[x][0] in same_ids})
                cap = MAX_BRIDGES if tgt else MAX_PIERS
                if live_n < cap or not same:
                    taken = sorted(r.pos for r in recs.values() if r.city == cname)
                    lo, hi = self._bank_span(res, cname, [tgt], 1)
                    pos = _free_pos(g["x"], taken, lo, hi, BRIDGE_STEP)
                    bid = "br-" + short_hash(f"{cname}>{tgt or '-'}:{g['id']}")
                    recs[bid] = BridgeRec(bid, cname, tgt, round(pos, 3))
                    new_rows.append(recs[bid])
                    slot = 0
                else:
                    def score(r):
                        members = [info[x] for x in info if assign.get(x, (None,))[0] == r.id]
                        best = max((_lcp(g["prefix"], m["prefix"]) for m in members), default=0)
                        return (-best, abs(r.pos - g["x"]), r.id)
                    best = min(same, key=score)
                    bid = best.id
                    slot = 1 + max((s for x, (b, s) in assign.items() if b == bid), default=-1)
                assign[g["id"]] = (bid, slot)
                new_assign.append((g["id"], bid, slot))
        if new_rows or new_assign:
            now = time.time()
            with self.store.tx() as conn:
                for r in new_rows:
                    conn.execute("INSERT OR REPLACE INTO bridges VALUES (?,?,?,?,?,?,?)",
                                 (self.project, r.id, r.city, r.to_city or "", r.pos, int(r.to_city is None), now))
                for gid, bid, slot in new_assign:
                    conn.execute("INSERT OR REPLACE INTO bridge_gates VALUES (?,?,?,?)", (self.project, gid, bid, slot))
        out: dict[str, BridgeRec] = {}
        for gid, (bid, slot) in sorted(assign.items(), key=lambda kv: (kv[1][0], kv[1][1], kv[0])):
            if gid in info and bid in recs:
                out.setdefault(bid, recs[bid]).gates.append(gid)
        for r in out.values():
            r.name = _bridge_name([info[g] for g in r.gates])
        return out

    def _bank_span(self, res: LayoutResult, cname: str, targets: list, n: int) -> tuple[float, float]:
        """River x-range for the bridges of a backend island: where it faces its (main) partner island, widened so
        that n bridges fit BRIDGE_STEP apart."""
        def xr(c):
            rs = [a.rect for a in res.areas.values() if a.city == c and a.parent is None]
            return (min(r.x for r in rs), max(r.x2 for r in rs)) if rs else (0.0, 0.0)
        lo, hi = xr(cname)
        partners = [t for t in targets if t]
        if partners:
            plo, phi = xr(sorted(partners)[0])
            if min(hi, phi) > max(lo, plo):
                lo, hi = max(lo, plo), min(hi, phi)
            else:
                mid = (max(lo, plo) + min(hi, phi)) / 2
                lo = hi = mid
        need = (n - 1) * BRIDGE_STEP + 2 * BRIDGE_STEP
        if hi - lo < need:
            mid = (lo + hi) / 2
            lo, hi = mid - need / 2, mid + need / 2
        lo, hi = lo + BRIDGE_STEP / 2, hi - BRIDGE_STEP / 2
        # the coast follows the bridges: they stay on the island's own side of the middle of the water to its
        # neighbours in the row, on both banks where that is possible, so that no two islands grow together
        width = (n - 1) * BRIDGE_STEP
        own = self._walls(res, cname, xr)
        both = [own] + [self._walls(res, t, xr) for t in sorted(partners)[:1]]
        wlo, whi = max(w[0] for w in both), min(w[1] for w in both)
        if whi - wlo < width:
            wlo, whi = own
        if whi - wlo >= width and (lo < wlo or hi > whi):
            lo, hi = min(max(lo, wlo), whi - width), max(min(hi, whi), wlo + width)
            hi = max(hi, lo + width)
        return lo, hi

    @staticmethod
    def _walls(res: LayoutResult, cname: str, xr) -> tuple[float, float]:
        """Range of bridge positions that keeps the riverside strip of an island clear of its neighbours' strips."""
        me = res.cities[cname]
        x0, x1 = xr(cname)
        room = BRIDGE_STEP + BANK_CLEAR + 2.0
        lo, hi = -math.inf, math.inf
        for c in res.cities.values():
            if c.name == cname or c.side != me.side or not c.on_river:
                continue
            a, b = xr(c.name)
            if a == b:
                continue
            if b <= x0:
                lo = max(lo, (b + x0) / 2 + room)
            elif a >= x1:
                hi = min(hi, (a + x1) / 2 - room)
        return lo, hi


def _segs_norm(path: str) -> list[str]:
    out = []
    for s in path.split("?")[0].strip("/").split("/"):
        if s:
            out.append("{}" if (s.startswith("{") or s.startswith("<") or s.startswith(":")) else s)
    return out


def gate_prefix(paths: list[str]) -> tuple[str, ...]:
    """Common path prefix (segments, parameters normalised) of a gate's endpoints."""
    segs = [_segs_norm(p) for p in paths] or [[]]
    out = []
    for parts in zip(*segs):
        if all(p == parts[0] for p in parts):
            out.append(parts[0])
        else:
            break
    return tuple(out)


def _lcp(a, b) -> int:
    n = 0
    for x, y in zip(a, b):
        if x != y:
            break
        n += 1
    return n


def _merge_groups(gates: list[dict], cap: int) -> list[list[dict]]:
    """Agglomerative merge of gates into at most `cap` groups: the pair with the longest common path prefix first,
    then the smaller pair, then the nearer handlers."""
    groups = [[g] for g in gates]

    def prefix(grp):
        p = grp[0]["prefix"]
        for g in grp[1:]:
            p = p[:_lcp(p, g["prefix"])]
        return p

    def hx(grp):
        return sum(g["x"] for g in grp) / len(grp)

    while len(groups) > cap:
        best, best_key = None, None
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                k = (-_lcp(prefix(groups[i]), prefix(groups[j])), len(groups[i]) + len(groups[j]),
                     abs(hx(groups[i]) - hx(groups[j])), i, j)
                if best_key is None or k < best_key:
                    best, best_key = (i, j), k
        i, j = best
        groups[i] = sorted(groups[i] + groups[j], key=lambda g: (g["x"], g["name"], g["id"]))
        del groups[j]
    return groups


def _bridge_name(gates: list[dict]) -> str:
    if len(gates) == 1:
        return gates[0]["name"]
    p = gates[0]["prefix"]
    for g in gates[1:]:
        p = p[:_lcp(p, g["prefix"])]
    raw = [s for s in (gates[0].get("path") or "").split("?")[0].strip("/").split("/") if s][:len(p)]
    head = "/" + "/".join(raw) if raw else "/"
    return f"{head} ({len(gates)} bram)"


def _spread(desired: list[float], lo: float, hi: float, step: float) -> list[float]:
    """Positions in the given order, at least `step` apart, as near the desired ones as possible (isotonic regression
    by pool-adjacent-violators on desired - k * step), then shifted into [lo, hi]."""
    n = len(desired)
    if n == 0:
        return []
    y = [min(max(d, lo), hi) - k * step for k, d in enumerate(desired)]
    blocks: list[list[float]] = []          # [sum, count]
    for v in y:
        blocks.append([v, 1])
        while len(blocks) > 1 and blocks[-2][0] / blocks[-2][1] > blocks[-1][0] / blocks[-1][1]:
            s, c = blocks.pop()
            blocks[-1][0] += s
            blocks[-1][1] += c
    fit = []
    for s, c in blocks:
        fit += [s / c] * c
    pos = [v + k * step for k, v in enumerate(fit)]
    if pos[0] < lo:
        pos = [p + lo - pos[0] for p in pos]
    if pos[-1] > hi:
        pos = [p - (pos[-1] - hi) for p in pos]
    if pos[0] < lo - EPS:                    # does not fit: centre it
        mid = (lo + hi) / 2
        span = (n - 1) * step
        pos = [mid - span / 2 + k * step for k in range(n)]
    return pos


def _free_pos(want: float, taken: list[float], lo: float, hi: float, step: float) -> float:
    """River position for a new bridge: the middle of the free stretch between its neighbours in handler order when
    it is at least two steps long, else the nearest such middle or a step beyond either end."""
    if not taken:
        return min(max(want, lo), hi)
    pts = sorted(taken)
    left = [p for p in pts if p <= want]
    right = [p for p in pts if p > want]
    if left and right and min(right) - max(left) >= 2 * step - EPS:
        return (max(left) + min(right)) / 2
    cands = [(a + b) / 2 for a, b in zip(pts, pts[1:]) if b - a >= 2 * step - EPS] + [pts[0] - step, pts[-1] + step]
    return min(cands, key=lambda c: (abs(c - want), c))


@dataclass
class _State:
    cities: dict[str, City]
    areas: dict[str, Area]
    lots: dict[str, dict[int, Lot]]
    placements: dict[str, Placement]
    resources: dict[str, tuple[str, Rect]] = field(default_factory=dict)   # id -> (city name, footprint)

    def update_rects(self):
        for c in self.cities.values():
            rs = [a.rect for a in self.areas.values() if a.city == c.name and a.parent is None]
            rs += [r for cn, r in self.resources.values() if cn == c.name]
            if rs:
                x0, z0 = min(r.x for r in rs), min(r.z for r in rs)
                c.rect = Rect(x0, z0, max(r.x2 for r in rs) - x0, max(r.z2 for r in rs) - z0)
