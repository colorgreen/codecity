"""Stable geography: cities, nested areas following the directory tree, building lots and gates, persisted per
project in the state DB (docs/contract.md, "Coordinates", "Areas" and "Road network").

Areas. A directory forms an area when its subtree holds at least two buildings; chains of single-child directories
collapse into one area named by the joined path; a lone file sits in its parent's area; files directly in the
component root form the root area. An area's rectangle contains its own lots and its child areas, separated by lanes.

Packing. Lots are close to the footprint (footprint + LOT_GAP), each area keeps about 25% spare lots (at least one),
own lots and child areas are packed greedily around the largest item, so the city grows outwards from its middle;
top-level areas that are mostly shared (the central quarter) are packed first and end up in the middle. The free
ground left by the packing (LOT_GAP between buildings, PAD inside an area's border, LANE between sibling areas,
TOP_LANE between districts, MARGIN inside the wall) is where the road network runs (`network.py`).

Cities and gates (layout version 4). Cities stand side by side along X, in an order chosen for their traffic, with
their N walls (z = 0) on one line; the highway corridor runs north of all of them (z = -HIGHWAY_GAP), so every gate
and every city exit (postern) is in an N wall facing the corridor. The district holding most endpoint handlers of a
city stands in the row nearest the N wall; gates are spread along the N wall in the order of their handler buildings
(x), keeping POSTERN_ROOM free at both ends of the wall for the city's exit. A city is made wide enough for its gates.

Stability. Everything is persisted when first created and never moves: a new file takes a never-used lot in its
directory's area, then a lot left by a deleted file, then a new lot in free room of that area, then an annex; a new
subdirectory (two or more new files) gets a block in free room of its nearest existing ancestor area, or an annex at
the city's +Z edge. Cities only grow towards +Z, so the N, E and W walls never move and N-wall gates never move; a
new gate takes the middle of the free stretch between its neighbours in handler order. A new LAYOUT_VERSION discards
the persisted geography of a project once and rebuilds it.
"""
from __future__ import annotations

import hashlib
import math
import time
from dataclasses import dataclass, field

from .store import Store

LAYOUT_VERSION = 4
LOT_GAP = 1.0        # lot edge = footprint + LOT_GAP (drive / lane between neighbouring buildings)
PAD = 1.0            # inner padding of an area (its ring lane)
LANE = 2.0           # between sibling areas inside an area (lanes)
TOP_LANE = 4.0       # between top-level areas (districts): avenues
MARGIN = 6.0         # between the city wall and its areas (ring avenue along the inside of the wall)
CITY_GAP = 24.0      # between neighbouring cities (nothing runs there: the corridor is north of all cities)
HIGHWAY_GAP = 10.0   # from the N walls to the highway trunk (gate spurs)
SPARE = 0.25         # spare lots per area at creation (at least one)
GATE_WIDTH = 6.0
GATE_STEP = 7.5      # preferred distance between neighbouring gates
GATE_MIN_STEP = 2.5  # the city is made wider when its gates would stand closer than this
POSTERN_ROOM = 6.0   # free stretch at each end of the N wall for the city's exit
CORE_PULL = 2.0      # weight that keeps the central quarter in the middle of its city while packing
GREEDY_LIMIT = 40    # more items than this are shelf-packed (the greedy packer is cubic)
ROOT_NAME = "(katalog główny)"
ANNEX_SUFFIX = " (aneks)"
EPS = 1e-6
FOOTPRINTS = (2.5, 3.5, 4.5, 5.5)   # footprint edge per size class 1..4


def short_hash(s: str, n: int = 10) -> str:
    return hashlib.sha1(s.encode("utf-8")).hexdigest()[:n]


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

    def near(self, o: "Rect", gap: float) -> bool:
        """True when the two rectangles overlap or are closer than `gap`."""
        return (self.x < o.x2 + gap - EPS and o.x < self.x2 + gap - EPS and
                self.z < o.z2 + gap - EPS and o.z < self.z2 + gap - EPS)

    def contains(self, o: "Rect") -> bool:
        return (o.x >= self.x - EPS and o.z >= self.z - EPS and o.x2 <= self.x2 + EPS and o.z2 <= self.z2 + EPS)


# ------------------------------------------------------------------------------------------------------ persisted model
@dataclass
class City:
    name: str
    rect: Rect
    d0: float                 # depth at creation: E/W wall segment that holds gate slots
    annex_x: float
    annex_z: float
    annex_row: float

    @property
    def id(self):
        return "c-" + self.name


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
    size: float
    present: bool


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


@dataclass
class LayoutResult:
    cities: dict[str, City] = field(default_factory=dict)
    areas: dict[str, Area] = field(default_factory=dict)
    buildings: dict[str, PlacedBuilding] = field(default_factory=dict)     # by repo path
    rebuilt: bool = False                                                  # layout version changed this time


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


def _shelf(edges: list[float]) -> tuple[float, float, list[Rect]]:
    """Lots (squares of the given edges, sorted descending) in rows of a near-square block."""
    if not edges:
        return 0.0, 0.0, []
    target = math.sqrt(sum(e * e for e in edges))
    rows, cur, cur_w = [], [], 0.0
    for e in edges:
        if cur and cur_w + e > target + EPS:
            rows.append(cur)
            cur, cur_w = [], 0.0
        cur.append(e)
        cur_w += e
    rows.append(cur)
    out, z, width = [], 0.0, 0.0
    for row in rows:
        h = max(row)
        x = 0.0
        for e in row:
            out.append(Rect(x, z, e, h))
            x += e
        width = max(width, x)
        z += h
    return width, z, out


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


def _pack(items: list[tuple[float, float]], gap: float) -> tuple[list[tuple[float, float]], float, float]:
    """Positions (normalised to a (0, 0) minimum corner) for rectangles in the given order: each one goes where the
    bounding box stays smallest and most square, so later items wrap around the first ones."""
    if not items:
        return [], 0.0, 0.0
    if len(items) > GREEDY_LIMIT:
        return _shelf_rects(items, gap)
    placed: list[Rect] = [Rect(0.0, 0.0, items[0][0], items[0][1])]
    bx0, bz0, bx1, bz1 = 0.0, 0.0, items[0][0], items[0][1]
    for w, d in items[1:]:
        cands = set()
        for r in placed:
            for cx, cz in ((r.x2 + gap, r.z), (r.x, r.z2 + gap), (r.x - gap - w, r.z), (r.x, r.z - gap - d),
                           (r.x2 + gap, r.z2 - d), (r.x2 - w, r.z2 + gap), (r.x - gap - w, r.z2 - d),
                           (r.x2 - w, r.z - gap - d)):
                cands.add((round(cx, 6), round(cz, 6)))
        best, best_key = None, None
        for cx, cz in sorted(cands, key=lambda c: (c[1], c[0])):
            cand = Rect(cx, cz, w, d)
            if any(cand.near(r, gap) for r in placed):
                continue
            nw = max(bx1, cx + w) - min(bx0, cx)
            nd = max(bz1, cz + d) - min(bz0, cz)
            key = nw * nd + 0.5 * (nw - nd) ** 2
            if best_key is None or key < best_key - EPS:
                best, best_key = cand, key
        placed.append(best)
        bx0, bz0 = min(bx0, best.x), min(bz0, best.z)
        bx1, bz1 = max(bx1, best.x2), max(bz1, best.z2)
    return [(r.x - bx0, r.z - bz0) for r in placed], bx1 - bx0, bz1 - bz0


def _ring_pack(core: list[tuple[float, float]], others: list[tuple[float, float]], gap: float):
    """Central quarter in the middle, the other items in a row above, a row below and a column on each side, each
    item on the side that keeps the whole compact, square and centred on the core. Returns (core positions, other
    positions, W, D); items are taken in the given order (largest first works best)."""
    cpos, cw, cd = _pack(core, gap)
    sides: dict[str, list[int]] = {"N": [], "S": [], "W": [], "E": []}

    def dims(sd):
        def row(ix):
            return (sum(others[i][0] for i in ix) + gap * max(0, len(ix) - 1), max((others[i][1] for i in ix), default=0))

        def col(ix):
            return (max((others[i][0] for i in ix), default=0), sum(others[i][1] for i in ix) + gap * max(0, len(ix) - 1))
        n, s_, w_, e_ = row(sd["N"]), row(sd["S"]), col(sd["W"]), col(sd["E"])
        mid_w = cw + (w_[0] + gap if sd["W"] else 0) + (e_[0] + gap if sd["E"] else 0)
        mid_h = max(cd, w_[1], e_[1])
        OW = max(mid_w, n[0], s_[0])
        OH = mid_h + (n[1] + gap if sd["N"] else 0) + (s_[1] + gap if sd["S"] else 0)
        return n, s_, w_, e_, mid_w, mid_h, OW, OH

    def core_offset(sd):
        n, s_, w_, e_, mid_w, mid_h, OW, OH = dims(sd)
        cx = (OW - mid_w) / 2 + (w_[0] + gap if sd["W"] else 0) + cw / 2
        cz = (n[1] + gap if sd["N"] else 0) + mid_h / 2
        return cx - OW / 2, cz - OH / 2

    for i in range(len(others)):
        best, best_key = None, None
        for side in ("N", "E", "S", "W"):
            sides[side].append(i)
            *_, OW, OH = dims(sides)
            dx, dz = core_offset(sides)
            key = OW * OH + 0.5 * (OW - OH) ** 2 + CORE_PULL * (dx * dx + dz * dz)
            sides[side].pop()
            if best_key is None or key < best_key - EPS:
                best, best_key = side, key
        sides[best].append(i)
    n, s_, w_, e_, mid_w, mid_h, OW, OH = dims(sides)
    opos: list[tuple[float, float]] = [(0.0, 0.0)] * len(others)
    top = n[1] + gap if sides["N"] else 0.0
    x = (OW - n[0]) / 2
    for i in sides["N"]:
        opos[i] = (x, (n[1] - others[i][1]) / 2)
        x += others[i][0] + gap
    x = (OW - s_[0]) / 2
    for i in sides["S"]:
        opos[i] = (x, top + mid_h + gap + (s_[1] - others[i][1]) / 2)
        x += others[i][0] + gap
    left = (OW - mid_w) / 2
    z = top + (mid_h - w_[1]) / 2
    for i in sides["W"]:
        opos[i] = (left + (w_[0] - others[i][0]) / 2, z)
        z += others[i][1] + gap
    core_x = left + (w_[0] + gap if sides["W"] else 0.0)
    z = top + (mid_h - e_[1]) / 2
    ex = core_x + cw + gap
    for i in sides["E"]:
        opos[i] = (ex + (e_[0] - others[i][0]) / 2, z)
        z += others[i][1] + gap
    core_z = top + (mid_h - cd) / 2
    return [(core_x + px, core_z + pz) for px, pz in cpos], opos, OW, OH


def _spares(sizes: list[float]) -> list[float]:
    """Spare lots of a new area: about SPARE of its files (at least one), the first one fits its largest file."""
    if not sizes:
        return [FOOTPRINTS[0]]
    k = max(1, round(SPARE * len(sizes)))
    srt = sorted(sizes)
    median = srt[len(srt) // 2]
    return [max(sizes)] + [median] * (k - 1)



def pack_node(node: Node, fp: dict[str, float]) -> Block:
    """Block of an area: own lots (with spares) and child areas, separated by lanes, inside the area padding."""
    own = sorted(node.files, key=lambda f: (-fp[f], f))
    sizes = [fp[f] for f in own]
    entries: list[tuple[float, str | None]] = [(s, f) for s, f in zip(sizes, own)] + \
        [(s, None) for s in _spares(sizes)]
    entries.sort(key=lambda e: (-e[0], e[1] is None, e[1] or ""))
    lw, ld, lot_rects = _shelf([s + LOT_GAP for s, _ in entries])
    kids = [(c, pack_node(c, fp)) for c in node.children]
    items = [(lw, ld)] + [(b.w, b.d) for _, b in kids]
    order = sorted(range(len(items)), key=lambda i: (-(items[i][0] * items[i][1]), i))
    pos_sorted, W, D = _pack([items[i] for i in order], LANE)
    pos = [None] * len(items)
    for k, i in enumerate(order):
        pos[i] = pos_sorted[k]
    ox, oz = pos[0]
    lots = [(Rect(PAD + ox + r.x, PAD + oz + r.z, r.w, r.d), f) for r, (_, f) in zip(lot_rects, entries)]
    placed_kids = [(c, b, PAD + pos[i + 1][0], PAD + pos[i + 1][1]) for i, (c, b) in enumerate(kids)]
    return Block(W + 2 * PAD, D + 2 * PAD, lots, placed_kids)


def _free_spot(region: Rect, obstacles: list[tuple[Rect, float]], w: float, d: float) -> tuple[float, float] | None:
    """Top-left-most position for a w x d rectangle inside `region` keeping each obstacle's gap."""
    xs = {region.x} | {o.x2 + g for o, g in obstacles}
    zs = {region.z} | {o.z2 + g for o, g in obstacles}
    for z in sorted(zs):
        if z + d > region.z2 + EPS:
            continue
        for x in sorted(xs):
            if x + w > region.x2 + EPS:
                continue
            cand = Rect(x, z, w, d)
            if not any(cand.near(o, g) for o, g in obstacles):
                return x, z
    return None


# ------------------------------------------------------------------------------------------------------------ layout
class Layout:
    def __init__(self, store: Store, project: str):
        self.store = store
        self.project = project

    # -- persistence ------------------------------------------------------------------------------------------------
    def _ensure_version(self, conn) -> bool:
        """Discard the project's geography of another layout version (gates too); True when it was rebuilt."""
        row = conn.execute("SELECT version FROM layout_meta WHERE project=?", (self.project,)).fetchone()
        if row and row[0] == LAYOUT_VERSION:
            return False
        for table in ("cities", "districts", "placements", "gates", "areas", "lots"):
            conn.execute(f"DELETE FROM {table} WHERE project=?", (self.project,))
        conn.execute("INSERT OR REPLACE INTO layout_meta VALUES (?,?,?)", (self.project, LAYOUT_VERSION, time.time()))
        return True

    def _load(self, conn):
        cities = {}
        for name, x, z, w, d, d0, ax, az, ar in conn.execute(
                "SELECT name, x, z, w, d, d0, annex_x, annex_z, annex_row FROM cities WHERE project=?",
                (self.project,)):
            cities[name] = City(name, Rect(x, z, w, d), d0, ax, az, ar)
        areas = {}
        for aid, city, path, name, parent, x, z, w, d, central, annex, created in conn.execute(
                "SELECT id, city, path, name, parent, x, z, w, d, central, annex, created_at FROM areas "
                "WHERE project=? ORDER BY created_at, id", (self.project,)):
            areas[aid] = Area(aid, city, path, name, parent, Rect(x, z, w, d), bool(central), bool(annex), created)
        lots: dict[str, dict[int, Lot]] = {}
        for area, idx, x, z, w, d in conn.execute("SELECT area, idx, x, z, w, d FROM lots WHERE project=?",
                                                  (self.project,)):
            lots.setdefault(area, {})[idx] = Lot(area, idx, Rect(x, z, w, d))
        placements = {}
        for path, area, lot, size, present in conn.execute(
                "SELECT path, district, lot, size, present FROM placements WHERE project=?", (self.project,)):
            placements[path] = Placement(path, area, lot, size, bool(present))
        return cities, areas, lots, placements

    def _save_city(self, conn, c: City):
        conn.execute("INSERT OR REPLACE INTO cities VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                     (self.project, c.name, c.rect.x, c.rect.z, c.rect.w, c.rect.d, c.d0, c.annex_x, c.annex_z,
                      c.annex_row, time.time()))

    def _save_area(self, conn, a: Area):
        conn.execute("INSERT OR REPLACE INTO areas VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                     (self.project, a.id, a.city, a.path, a.name, a.parent, a.rect.x, a.rect.z, a.rect.w, a.rect.d,
                      int(a.central), int(a.annex), a.created_at))

    def _save_lot(self, conn, lot: Lot):
        conn.execute("INSERT OR REPLACE INTO lots VALUES (?,?,?,?,?,?,?)",
                     (self.project, lot.area, lot.idx, lot.rect.x, lot.rect.z, lot.rect.w, lot.rect.d))

    def _save_placement(self, conn, p: Placement, now: float):
        conn.execute("INSERT OR REPLACE INTO placements VALUES (?,?,?,?,?,?,?,?)",
                     (self.project, p.path, p.area, p.lot, p.size, int(p.present), now, None))

    # -- placement --------------------------------------------------------------------------------------------------
    def place(self, cities_files: list[tuple[str, str, list[tuple[str, int]]]],
              central_tops: dict[str, set[str]] | None = None, gate_tops: dict[str, str] | None = None,
              gate_counts: dict[str, int] | None = None) -> LayoutResult:
        """`cities_files`: [(city name, component path, [(repo path, nloc)])] in the order new cities are placed
        along X. `central_tops`: per city, component-relative paths of the top-level areas that form its central
        quarter; `gate_tops`: per city, the component-relative path of the top-level area holding most endpoint
        handlers (placed nearest the N wall); `gate_counts`: per city, its number of gates (the N wall is made long
        enough). All three are used only when the city is created."""
        central_tops = central_tops or {}
        gate_tops = gate_tops or {}
        gate_counts = gate_counts or {}
        with self.store.tx() as conn:
            rebuilt = self._ensure_version(conn)
            st = _State(*self._load(conn))
            now = time.time()
            seen: set[str] = set()
            for city_name, comp_path, files in cities_files:
                rel_of = {p: (p[len(comp_path) + 1:] if comp_path else p) for p, _ in files}
                repo_of = {r: p for p, r in rel_of.items()}
                fp = {rel_of[p]: size_class(n) for p, n in files}
                seen.update(rel_of)
                if city_name not in st.cities:
                    self._create_city(conn, st, city_name, list(fp), fp, repo_of,
                                      central_tops.get(city_name, set()), now, gate_tops.get(city_name),
                                      gate_counts.get(city_name, 0))
                    continue
                city = st.cities[city_name]
                unplaced = []
                for path in sorted(rel_of):
                    pl = st.placements.get(path)
                    if pl is not None and pl.area in st.areas and pl.lot in st.lots.get(pl.area, {}):
                        if not pl.present:
                            pl.present = True
                            conn.execute("UPDATE placements SET present=1, removed_at=NULL WHERE project=? AND path=?",
                                         (self.project, path))
                        continue
                    unplaced.append(rel_of[path])
                if unplaced:
                    self._place_new(conn, st, city, list(fp), set(unplaced), fp, repo_of, set(rel_of), now)
            for p in st.placements.values():
                if p.present and p.path not in seen:
                    p.present = False
                    conn.execute("UPDATE placements SET present=0, removed_at=? WHERE project=? AND path=?",
                                 (now, self.project, p.path))
            for c in st.cities.values():
                self._save_city(conn, c)
        res = self._result(st)
        res.rebuilt = rebuilt
        return res

    def _result(self, st: "_State") -> LayoutResult:
        res = LayoutResult(cities=st.cities, areas=st.areas)
        for p in st.placements.values():
            if not p.present or p.area not in st.areas:
                continue
            lot = st.lots.get(p.area, {}).get(p.lot)
            if lot is None:
                continue
            a = st.areas[p.area]
            r = lot.rect
            res.buildings[p.path] = PlacedBuilding(building_id(p.path), p.path, "c-" + a.city, a.id,
                                                   round(r.x + (r.w - p.size) / 2, 2),
                                                   round(r.z + (r.d - p.size) / 2, 2), p.size, p.size, r)
        return res

    def _area_id(self, st: "_State", city: str, path: str) -> str:
        n = sum(1 for a in st.areas.values() if a.city == city and a.path == path)
        return "a-" + short_hash(f"{city}:{path}:{n}")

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
                pl = Placement(path, a.id, i, lr.w - LOT_GAP, True)
                st.placements[path] = pl
                self._save_placement(conn, pl, now)
        for cn, cb, cx, cz in block.kids:
            self._materialize(conn, st, city, cn, cb, ox + cx, oz + cz, a.id, cn.name, False, False, repo_of, now)
        return a

    def _create_city(self, conn, st, name, rels, fp, repo_of, central_paths, now, gate_path=None, n_gates=0):
        tops = area_tree(rels)
        blocks = [(n, pack_node(n, fp)) for n in tops]
        gate_i = next((i for i, (n, _) in enumerate(blocks) if n.path == gate_path), None) if len(blocks) > 1 else None
        rest = [i for i in range(len(blocks)) if i != gate_i]
        order = sorted(rest, key=lambda i: (blocks[i][0].path not in central_paths, -(blocks[i][1].w * blocks[i][1].d), i))
        n_core = sum(1 for i in rest if blocks[i][0].path in central_paths)
        sizes = [(blocks[i][1].w, blocks[i][1].d) for i in order]
        if 0 < n_core < len(order):
            cpos, opos, W, D = _ring_pack(sizes[:n_core], sizes[n_core:], TOP_LANE)
            pos_sorted = cpos + opos
        else:
            pos_sorted, W, D = _pack(sizes, TOP_LANE)
        if gate_i is not None:          # the district with the endpoint handlers: a row of its own at the N wall
            gw, gd = blocks[gate_i][1].w, blocks[gate_i][1].d
            full_w = max(W, gw)
            pos_sorted = [((full_w - gw) / 2, 0.0)] + [((full_w - W) / 2 + px, gd + TOP_LANE + pz)
                                                        for px, pz in pos_sorted]
            order = [gate_i] + order
            W, D = full_w, gd + TOP_LANE + D
        inner_w = max(W, 2 * GATE_WIDTH, n_gates * GATE_MIN_STEP + 2 * POSTERN_ROOM)
        shift = (inner_w - W) / 2
        x0 = max((c.rect.x2 for c in st.cities.values()), default=-CITY_GAP) + CITY_GAP
        z0 = 0.0
        d0 = D + 2 * MARGIN
        city = City(name, Rect(x0, z0, inner_w + 2 * MARGIN, max(d0, 2 * MARGIN + GATE_WIDTH)),
                    max(d0, 2 * MARGIN + GATE_WIDTH), x0 + MARGIN, z0 + MARGIN + D + TOP_LANE, 0.0)
        st.cities[name] = city
        for k, i in enumerate(order):
            n, b = blocks[i]
            px, pz = pos_sorted[k]
            self._materialize(conn, st, name, n, b, x0 + MARGIN + shift + px, z0 + MARGIN + pz, None, n.name,
                              n.path in central_paths, False, repo_of, now)
        self._save_city(conn, city)

    # -- growth -------------------------------------------------------------------------------------------------------
    def _main_area(self, st, city: str, path: str) -> Area | None:
        for a in st.areas.values():               # ordered by creation: the first one is the directory's area
            if a.city == city and a.path == path and not a.annex:
                return a
        return None

    def _place_new(self, conn, st, city: City, rels, unplaced: set[str], fp, repo_of, present_paths, now):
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
                                    False, fp, repo_of, now)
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
                self._new_block(conn, st, city, None, node, ROOT_NAME, False, fp, repo_of, now)
            else:
                self._fill(conn, st, city, st.areas[host_id], files, fp, repo_of, present_paths, now)

    @staticmethod
    def _name_under(path: str, host: Area | None, fallback: str) -> str:
        if host is not None and host.path and path.startswith(host.path + "/"):
            return path[len(host.path) + 1:]
        if host is not None and not host.path:
            return path or ROOT_NAME
        return path or fallback

    def _obstacles(self, st, area: Area, lot_gap: float) -> list[tuple[Rect, float]]:
        obs = [(lot.rect, lot_gap) for lot in st.lots.get(area.id, {}).values()]
        obs += [(a.rect, LANE) for a in st.areas.values() if a.parent == area.id]
        return obs

    @staticmethod
    def _inner(area: Area) -> Rect:
        r = area.rect
        return Rect(r.x + PAD, r.z + PAD, r.w - 2 * PAD, r.d - 2 * PAD)

    def _new_block(self, conn, st, city: City, host: Area | None, node: Node, name: str, annex: bool, fp, repo_of,
                   now):
        """Place a new area (with its sub-areas) in free room of `host`, else as an annex at the city's +Z edge."""
        block = pack_node(node, fp)
        if host is not None:
            spot = _free_spot(self._inner(host), self._obstacles(st, host, LANE), block.w, block.d)
            if spot is not None:
                return self._materialize(conn, st, city.name, node, block, spot[0], spot[1], host.id, name,
                                         False, annex, repo_of, now)
        inner_left, inner_right = city.rect.x + MARGIN, city.rect.x2 - MARGIN
        if city.annex_x > inner_left + EPS and city.annex_x + block.w > inner_right + EPS:
            city.annex_x = inner_left
            city.annex_z += city.annex_row + TOP_LANE
            city.annex_row = 0.0
        x, z = city.annex_x, city.annex_z
        city.annex_x += block.w + TOP_LANE
        city.annex_row = max(city.annex_row, block.d)
        city.rect.d = max(city.rect.d, z + block.d + MARGIN - city.rect.z)
        self._save_city(conn, city)
        full = node.path or ROOT_NAME
        return self._materialize(conn, st, city.name, node, block, x, z, None,
                                 (full + ANNEX_SUFFIX) if (annex or host is not None) else full,
                                 False, True, repo_of, now)

    def _fill(self, conn, st, city, host: Area, files: list[str], fp, repo_of, present_paths, now):
        """New files of an existing area: never-used lots, then lots left by deleted files, then new lots in free
        room of the area, then one annex block for the rest."""
        lots = st.lots.setdefault(host.id, {})
        used = {p.lot for p in st.placements.values() if p.area == host.id}
        freed = sorted((p for p in st.placements.values()
                        if p.area == host.id and not p.present and p.path not in present_paths),
                       key=lambda p: (p.lot, p.path))
        rest = []
        for f in sorted(files, key=lambda f: (-fp[f], f)):
            s = fp[f]
            fits = [lot for i, lot in sorted(lots.items()) if i not in used and
                    min(lot.rect.w, lot.rect.d) >= s + LOT_GAP - EPS]
            lot = min(fits, key=lambda l: (l.rect.w * l.rect.d, l.idx)) if fits else None
            if lot is None:
                for p in freed:
                    r = lots[p.lot].rect if p.lot in lots else None
                    if r is not None and min(r.w, r.d) >= s + LOT_GAP - EPS:
                        freed.remove(p)
                        del st.placements[p.path]
                        conn.execute("DELETE FROM placements WHERE project=? AND path=?", (self.project, p.path))
                        lot = lots[p.lot]
                        break
            if lot is None:
                e = s + LOT_GAP
                spot = _free_spot(self._inner(host), self._obstacles(st, host, 0.0), e, e)
                if spot is not None:
                    lot = Lot(host.id, max(lots, default=-1) + 1, Rect(spot[0], spot[1], e, e))
                    lots[lot.idx] = lot
                    self._save_lot(conn, lot)
            if lot is None:
                rest.append(f)
                continue
            used.add(lot.idx)
            pl = Placement(repo_of[f], host.id, lot.idx, s, True)
            st.placements[pl.path] = pl
            self._save_placement(conn, pl, now)
        if rest:
            parent = st.areas.get(host.parent) if host.parent else None
            node = Node(host.path, host.name + ANNEX_SUFFIX, sorted(rest), [])
            self._new_block(conn, st, city, parent, node, host.name + ANNEX_SUFFIX, True, fp, repo_of, now)

    # -- gates ------------------------------------------------------------------------------------------------------
    def gates(self, wanted: list[tuple[str, str, tuple]], cities: dict[str, City]) -> dict[str, dict]:
        """`wanted`: [(gate id, city name, order key)] with the order key (handler building x, gate name). Every gate
        stands in the N wall (facing the highway corridor). A city's first gates are spread over its N wall (between
        the postern rooms at both ends) in key order, GATE_STEP apart when they fit (centred on their handlers),
        closer otherwise; a gate added later takes the middle of the stretch between its neighbours in key order.
        Existing gates keep their place."""
        out: dict[str, dict] = {}
        rows = self.store.q("SELECT id, city, side, slot, x, z, width FROM gates WHERE project=?", (self.project,))
        for gid, city, side, slot, x, z, width in rows:
            out[gid] = {"side": side, "x": x, "z": z, "width": width, "city": city}
        key_of = {gid: key for gid, _c, key in wanted}
        new: dict[str, list] = {}
        for gid, city_name, key in wanted:
            if gid not in out and city_name in cities:
                new.setdefault(city_name, []).append((key, gid))
        if not new:
            return out
        now = time.time()
        with self.store.tx() as conn:
            for city_name in sorted(new):
                items = sorted(new[city_name])
                r = cities[city_name].rect
                lo, hi = r.x + MARGIN + POSTERN_ROOM, r.x2 - MARGIN - POSTERN_ROOM
                if hi < lo:
                    lo = hi = (lo + hi) / 2
                old = sorted((key_of.get(gid, (g["x"], gid)), g["x"], gid) for gid, g in out.items()
                             if g["city"] == city_name)
                placed: list[tuple[str, float, float]] = []
                if not old:
                    n = len(items)
                    step = GATE_STEP if n == 1 else min(GATE_STEP, (hi - lo) / (n - 1))
                    span = step * (n - 1)
                    mid = sum(k[0][0] for k in items) / n
                    start = min(max(mid - span / 2, lo), max(lo, hi - span))
                    width = min(GATE_WIDTH, 0.8 * step) if n > 1 else GATE_WIDTH
                    placed = [(gid, start + i * step, width) for i, (_k, gid) in enumerate(items)]
                else:
                    cur = [(k, x) for k, x, _g in old]
                    for key, gid in items:
                        left = [x for k, x in cur if k < key]
                        right = [x for k, x in cur if k > key]
                        xl = max(left) if left else lo
                        xr = min(right) if right else hi
                        if xr < xl:
                            xl, xr = xr, xl
                        x = (xl + xr) / 2
                        gap = min(x - xl if left else 2 * (x - xl), xr - x if right else 2 * (xr - x))
                        placed.append((gid, x, max(1.0, min(GATE_WIDTH, 0.8 * gap if gap > 0 else 1.0))))
                        cur.append((key, x))
                for gid, x, width in placed:
                    x = round(x, 2)
                    out[gid] = {"side": "N", "x": x, "z": round(r.z, 2), "width": round(width, 2), "city": city_name}
                    conn.execute("INSERT OR REPLACE INTO gates VALUES (?,?,?,?,?,?,?,?,?)",
                                 (self.project, gid, city_name, "N", 0, x, round(r.z, 2), round(width, 2), now))
        return out


@dataclass
class _State:
    cities: dict[str, City]
    areas: dict[str, Area]
    lots: dict[str, dict[int, Lot]]
    placements: dict[str, Placement]

