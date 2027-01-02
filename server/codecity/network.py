"""The planned road network (docs/contract.md, "Road network"), built once per world from the layout geometry.

Boxes. Every island and every area is a *box*: its own ground with obstacles. The own lots of an area that also has
sub-areas are boxes of their own among those (`_cores`: one block, more where a sub-area stands between them), so their
streets serve their rows and the roads between the sub-areas go round them. Boxes connect only through ports, so
a path between two ports climbs the box tree to their lowest common box and descends again; each leg is a shortest
path inside one box.

- Among the lots of an area without sub-areas, or of such a block (lanes on a grid): the obstacles are its building
  footprints. The candidate lanes
  are the centre lines of the free ground: a ring at half the border gap inside the border and, for every obstacle
  side, the centre line of the gap to the nearest obstacle facing it; lines closer than LANE_MERGE are merged (ring
  lines win; else the middle, moved into the range that keeps CLEAR in every merged gap), every line is cut where it
  would come closer than CLEAR to an obstacle, nodes stand at every crossing, only the connected part holding most
  nodes is kept. On this grid the estate is planned like a town quarter (`_plan_streets`, `_streets`): the lots
  stand in rows facing each other (`placement`), so the fewest horizontal lines that every lot fronts become the
  streets (two facing rows share one, doors on the north or south side, a short straight drive), and the vertical
  line crossing most of them with the least way from their doors is the spine (in the middle, where the rows are
  split). Of the grid only what reaches the area's terminals (its entrances, its child areas' entrances, its doors) is
  kept: first a tree, Takahashi-Matsuyama from the busiest entrance with turn costs where streets and spines cost their
  length, the ring LANE_RING and every other line LANE_OFF times it; then a shortcut for every trip between a child
  area, an entrance or a door that the tree would lead too far round (`_shortcuts`: LANE_DIRECT, DOOR_DIRECT), sharing
  the kept lanes where the bound allows. A homestead's house is then set against its door's side
  (`homestead.arrange`).
- On an island (avenues): the stubs of the districts' entrances reach the free ground; the avenues between entrances,
  gate nodes, bridgeheads, ferry landings and resources (a node on the footprint's border facing its users) are planned
  by `roads.plan`: every demand nearly its shortest way, on shared trunks where that allows.
- Between the sub-areas of an area (curved lanes): the same planner on the ground inside the area's rectangle
  (`roads.Ground`), with the area's own entrances, those of its sub-areas and those of its blocks of own lots as ports.
  Where lots or sub-areas that came later fill that ground so that some of them cannot be joined (`_cut_off`), the whole
  area is laid on the lane grid instead, its sub-areas being obstacles there too (`on_grid`): a child area's entrance is
  then a node on its border with a stub out to the parent's nearest line and a stub in to a line of its own.
- On the water: bridges (gate node to bridgehead, or a pier into the river) and ferries (landing to landing).

Entrances (`_entrances`), from the islands down. In every box the trips between its children, its own entrances and its
ports are its demands. A child area opens on every side that faces a partner (`_gates_of`; a partner off a corner takes
a side already open), twice when the partners of one side pull to two groups clearly apart (SPLIT_APART, SPLIT_GAP), at
most MAX_ENTRANCES times. An entrance stands at the weighted median of the pulls along its side, moved to the end of the
spine, of a street or of another lane line when that is close, else to the nearest point that fits. Each demand is then
given the pair of entrances with the least way, and a trip goes on inside a child from the entrance it was given. An
area without traffic gets one entrance, facing `targets` (a district) or its parent's entrance. Once the world has asked
for all its ways, `settle` takes away the entrances no way passes and the roads that carry nothing.

Routing. Legs are Dijkstra searches over directed states (node, arriving segment) with a turn cost
TURN * (1 - cos of the turn angle), HAIRPIN more above 120 degrees and no reversal on the same segment; ties are
broken by node index; results are cached per (box, source). A path climbs from its first end to the lowest common box
and descends to the other through the entrances that make the whole way cheapest (`_within`, a shortest path over the
layers of entrances), the same way in both directions. It changes boxes only there, so nothing drives through an area
that holds neither end. A route crosses its gate's bridge, an import between islands its ferry.

Output. The world gets the avenues, bridges and ferries and the planned lanes and drives of every estate (so every
building is reachable). Chains of segments through plain junctions
of degree two with equal level and load are joined into one segment; their joints are rounded where cheap (lanes:
fillets up to LANE_FILLET keeping CLEAR from buildings; planned roads: as `roads.fillet`). `Route.points` and the other
polylines are the concatenated points of the segments they ride, so they lie on the network exactly.
"""
from __future__ import annotations

import bisect
import heapq
import math
import threading
from dataclasses import dataclass, field

from . import homestead
from . import roads as roads_mod
from .layout import BORDER_GAP, Rect, short_hash
from .terrain import BridgeGeo, Field, rect_gap

CLEAR = 1.0          # contract: a road keeps at least 1 from a building footprint
LANE_MERGE = 3.0     # parallel lane lines of an area closer than this become one
LANE_FILLET = 1.5
TURN = 2.0           # cost of a right-angle turn, in metres of road
BRIDGE_STUB = 11.0   # straight approach of a bridge (and its gate) before it joins the avenues
LANE_RING = 1.4     # cost factor of a ring line (along the area's border) in the lane tree; streets and spine: 1
FRONT_SLACK = 2.0   # a street counts as a lot's frontage when its drive is at most this longer than the shortest
STREET_GAP = 8.0    # two parallel streets closer than this read as a doubled street: avoided where the plan can
LANE_OFF = 3.0      # cost factor of any other lane line (a gap between two lots that is no street)
MAX_ENTRANCES = 6    # of one area
SPLIT_APART = 24.0   # a side gets a second entrance when its partners form two groups this far apart along the side
SPLIT_GAP = 12.0     # and nobody pulls to a stretch this long between them
SIDE_MARGIN = 6.0    # an entrance keeps this far from the corners (at most a fifth of the side)
HINT_REACH = 8.0     # an entrance moves to the end of the spine or of a street when that is at most this far away
LINE_REACH = 4.0     # else to the end of any lane line this near, so the way in runs straight on
ENTRANCE_GAP = 10.0  # two entrances of one side stand at least this far apart
LANE_DIRECT = 1.2    # inside an area a trip goes at most this many times its shortest way over the lane grid
LANE_SLACK = 3.0     # plus this (metres)
DOOR_DIRECT = 1.5    # the same for a trip from a door to an entrance or a child area
DOOR_SLACK = 12.0
BESIDE = 3.0         # cost factor of a shortcut lane closer than STREET_GAP to a lane it runs beside
SETTLE_ROUNDS = 3
CORE_PAD = 2.75      # the block of an estate's own lots reaches this far beyond its buildings (its ring lane runs inside),
CORE_RING = 0.9      # the ring this far inside its edge
CORE_JOIN = 6.0      # own buildings closer than this stand in one block, where no sub-estate is between them
PLANS_KEPT = 200     # plans and grounds of a project kept for the next build
HAIRPIN = 40.0       # extra cost of a turn sharper than 120 degrees (allowed: a dead end may need it)
EPS = 1e-6
WATER = "water"      # box of bridges and ferries
_SIDES = {"N": (0.0, -1.0), "S": (0.0, 1.0), "W": (-1.0, 0.0), "E": (1.0, 0.0)}
_INV = {"N": "S", "S": "N", "W": "E", "E": "W"}


class _UF:
    def __init__(self):
        self.p: list[int] = []

    def add(self) -> int:
        self.p.append(len(self.p))
        return len(self.p) - 1

    def find(self, i: int) -> int:
        while self.p[i] != i:
            self.p[i] = self.p[self.p[i]]
            i = self.p[i]
        return i

    def union(self, a: int, b: int):
        a, b = self.find(a), self.find(b)
        if a != b:
            self.p[max(a, b)] = min(a, b)


class _Line:
    __slots__ = ("c", "horiz", "iv", "pos", "uf")

    def __init__(self, c: float, horiz: bool, iv: list[tuple[float, float]], uf: _UF):
        self.c, self.horiz, self.iv = c, horiz, iv
        self.pos: list[list[float]] = [[] for _ in iv]
        self.uf = [uf.add() for _ in iv]

    def find(self, v: float) -> int | None:
        i = bisect.bisect_right([a for a, _ in self.iv], v + EPS) - 1
        if i >= 0 and self.iv[i][0] - EPS <= v <= self.iv[i][1] + EPS:
            return i
        return None


@dataclass
class _Box:
    id: str
    city: str
    rect: Rect
    level: str                                  # level of its own lines: lane (area); avenue (city)
    inset: float
    parent: str | None
    graph: bool = False                         # its roads are planned over free ground (`roads.plan`): an island, an area
    #                                             with sub-areas; else on the lane grid of its lots
    obstacles: list[tuple[Rect, str]] = field(default_factory=list)
    hl: list[_Line] = field(default_factory=list)
    vl: list[_Line] = field(default_factory=list)
    uf: _UF = field(default_factory=_UF)
    main: int = -1
    stubs: list[tuple[float, float, float, float]] = field(default_factory=list)
    pref: dict[tuple[bool, float, int], float] = field(default_factory=dict)   # line key -> cost factor of the tree
    plan: dict = field(default_factory=dict)    # the street plan of its own lots (`_plan_streets`)
    trips: list[tuple[tuple, tuple, float]] = field(default_factory=list)    # its demands: ends are ("node", entrance) or
    #                                                                          ("building", id)


@dataclass
class _Gate:
    """An entrance being planned: the side of its area, the partners it faces ((other end, weight)) and its place."""
    area: str
    side: str
    pulls: list[tuple[tuple, float]]
    at: float = 0.0                             # position along the side (x on N and S, z on W and E)
    node: int = -1

    @property
    def weight(self) -> float:
        return sum(w for _e, w in self.pulls)


@dataclass
class _Door:
    side: str
    x: float
    z: float
    key: tuple[bool, float, int]      # (horizontal, coordinate, interval) of the line the drive meets
    drive: float


@dataclass
class Path:
    nodes: list[int]
    segs: list[int]


@dataclass
class BridgeIn:
    id: str
    city: str                  # backend island (city id)
    to_city: str | None        # far island or None (pier)
    gate: str                  # first gate (refId of the gate node)
    geo: BridgeGeo


@dataclass
class FerryIn:
    key: str
    a: str                     # city ids
    b: str
    pa: tuple[float, float]    # landing on a
    pb: tuple[float, float]
    via: tuple = ()            # points between the landings (a way round an island)


def _free(lo: float, hi: float, blocked: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out, cur = [], lo
    for a, b in sorted(blocked):
        if a > cur + EPS:
            out.append((cur, min(a, hi)))
        cur = max(cur, b)
        if cur >= hi - EPS:
            break
    if cur < hi - EPS:
        out.append((cur, hi))
    return [(a, b) for a, b in out if b - a > EPS]


def _cluster(vals: list[tuple[float, bool, float, float]], lo: float, hi: float, merge: float,
             every: bool = False) -> list[float]:
    """Merge values closer than `merge`: a fixed (ring) value wins, else the middle of the group moved into the
    range every member allows (value, fixed, lowest, highest), when there is one, so the merged line still passes
    through every gap it stands for. With `every` the gaps the merged line does not pass get lines of their own, as few
    as they need (the ground is crowded, and a gap without a line may leave a house without a way)."""
    vals = sorted(vals)
    out, grp = [], []

    def flush():
        if not grp:
            return
        fixed = [v for v, f, _l, _h in grp if f]
        mid = (grp[0][0] + grp[-1][0]) / 2
        a, b = max(g[2] for g in grp), min(g[3] for g in grp)
        if fixed:
            out.append(fixed[0])
        elif a <= b + EPS:
            out.append(min(max(mid, a), b))
        elif not every:
            out.append(mid)
        if every and (fixed or a > b + EPS):
            left = sorted((g for g in grp if not g[1] and not (fixed and g[2] - EPS <= fixed[0] <= g[3] + EPS)),
                          key=lambda g: g[3])
            while left:                                    # stab the ranges, the one ending first first
                b = left[0][3]
                on = [g for g in left if g[2] <= b + EPS]
                a = max(g[2] for g in on)
                out.append((a + b) / 2)
                left = [g for g in left if g[2] > b + EPS]

    for v in vals:
        if grp and v[0] - grp[0][0] > merge:
            flush()
            grp = []
        grp.append(v)
    flush()
    return sorted({round(v, 4) for v in out if lo - EPS <= v <= hi + EPS})


def _within_box(p, o) -> bool:
    """Box o lies inside box p."""
    return p[0] - EPS <= o[0] and p[1] - EPS <= o[1] and o[2] <= p[2] + EPS and o[3] <= p[3] + EPS


def _plen(pts) -> float:
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))


def _unit(ax, az, bx, bz):
    ln = math.hypot(bx - ax, bz - az)
    if ln < EPS:
        return (0.0, 0.0)
    return ((bx - ax) / ln, (bz - az) / ln)


class Network:
    """Road graph of one world. `areas`: {area id: (city id, parent id, rect)}; `buildings`: {building id: (city id,
    area id, footprint rect)}; `fields`: {city id: coast field}; `targets`: {district id: (x, z)} the point the
    entrance of a district without traffic faces; `bridges`, `ferries`; `trips`: [(port, port, weight)], both ports
    (kind, ref) as in `port` and on the same island: what travels, from door to door or to the edge of the island."""

    def __init__(self, cities: list[str], areas: dict[str, tuple[str, str | None, Rect]],
                 buildings: dict[str, tuple[str, str, Rect]], fields: dict[str, Field],
                 targets: dict[str, tuple[float, float]], bridges: list[BridgeIn], ferries: list[FerryIn],
                 trips: list[tuple[tuple, tuple, float]], plan_cache: dict | None = None,
                 resources: list[tuple[str, str, Rect, tuple[float, float]]] | None = None,
                 houses: dict[str, float] | None = None):
        self.lock = threading.RLock()
        self.cities, self.fields = cities, fields
        self.resources = resources or []
        self.houses = houses or {}                 # building id -> house edge of a homestead with annexes
        self.plan_cache = plan_cache if plan_cache is not None else {}
        sig = ("grid", hash((tuple((k, p, r.box()) for k, (_c, p, r) in sorted(areas.items())),
                             tuple((a, r.box()) for _b, (_c, a, r) in sorted(buildings.items())))))
        self.on_grid: set[str] = set(self._recall(sig) or ())     # areas with sub-areas whose roads are lanes of a grid
        while True:
            self.areas, self.buildings = areas, buildings
            self._reset()
            self._build(targets, bridges, ferries, trips)
            cut = self._cut_off() - self.on_grid
            if not cut:
                break
            self.on_grid |= cut
        self._remember(sig, frozenset(self.on_grid))

    def _reset(self):
        self.xy: list[tuple[float, float]] = []
        self.kind: list[str] = []
        self.ncity: list[str | None] = []
        self.ref: list[str | None] = []
        self._index: dict[tuple[float, float], int] = {}
        self.sa: list[int] = []
        self.sb: list[int] = []
        self.slevel: list[str] = []
        self.scity: list[str | None] = []
        self.sbox: list[str] = []
        self.spts: list[list[tuple[float, float]]] = []
        self.slen: list[float] = []
        self.sdir: list[tuple[tuple[float, float], tuple[float, float]]] = []    # direction leaving a, leaving b
        self._seg_index: dict[tuple, int] = {}
        self.adj: dict[str, dict[int, list[tuple[int, int]]]] = {}
        self.boxes: dict[str, _Box] = {}
        self.entrances: dict[str, list[int]] = {}  # area id -> its entrance nodes, the busiest first
        self.unplanned: list[tuple[str, str]] = []  # (area id, side) where no entrance fits
        self.door: dict[str, int] = {}
        self.door_side: dict[str, str] = {}        # building id -> side of its footprint with the door (N, S, W, E)
        self.gate_node: dict[str, int] = {}        # bridge id -> gate node (backend end)
        self.head_node: dict[str, int] = {}        # bridge id -> far end
        self.bridge_seg: dict[str, int] = {}
        self.landing: dict[tuple[str, str], int] = {}   # (ferry key, city) -> node
        self.ferry_seg: dict[str, int] = {}
        self.ferry_of: dict[frozenset, str] = {}
        self.resource: dict[str, int] = {}        # resource id -> its node (on its footprint's border)
        self._side_of: dict[int, str] = {}         # entrance node -> side of its area
        self.core_of: dict[str, str] = {}          # block of own lots of an area with sub-areas -> that area
        self.ground: dict[str, Field | roads_mod.Ground] = dict(self.fields)      # of every box with `graph`
        self._gate_at: dict[str, int] = {}         # port key of an entrance ("a:<area id>:<n>") -> node
        self._plans: dict[str, tuple] = {}         # box id -> its ground, ports, road plan, segment -> road of the plan
        self.unattached: list[str] = []
        self.sharp = 0
        self._sp: dict[tuple[str, int], tuple[dict, dict, dict]] = {}
        self._paths: dict[tuple, Path | None] = {}
        self._climbs: dict[tuple, list] = {}
        self.sfac: dict[int, float] = {}          # lane segment -> cost factor of its line in the lane tree
        self.sline: dict[int, tuple] = {}          # lane segment -> (line key, from, to along the line)
        self.spine_x: dict[str, float] = {}       # area id -> x of the lane line its spine will most likely take
        self.street_z: dict[str, float] = {}      # area id -> z of its street nearest the middle (`_plan_streets`)

    # ------------------------------------------------------------------------------------------------- graph
    def _node(self, x: float, z: float, kind: str = "junction", city: str | None = None, ref: str | None = None) -> int:
        key = (round(x, 3), round(z, 3))
        i = self._index.get(key)
        if i is None:
            i = len(self.xy)
            self._index[key] = i
            self.xy.append((key[0], key[1]))
            self.kind.append(kind)
            self.ncity.append(city)
            self.ref.append(ref)
        elif kind != "junction" and self.kind[i] == "junction":
            self.kind[i], self.ref[i] = kind, ref
        return i

    def _seg(self, a: int, b: int, level: str, city: str | None, box: str, pts=None) -> int:
        if a == b:
            return -1
        if pts is None:
            key = (min(a, b), max(a, b))
            pts = [self.xy[a], self.xy[b]]
        else:
            m = pts[len(pts) // 2]
            key = (min(a, b), max(a, b), round(m[0], 2), round(m[1], 2), len(pts))
            pts = [self.xy[a]] + [tuple(p) for p in pts[1:-1]] + [self.xy[b]]
        s = self._seg_index.get(key)
        if s is not None:
            return s
        s = len(self.sa)
        self._seg_index[key] = s
        self.sa.append(a)
        self.sb.append(b)
        self.slevel.append(level)
        self.scity.append(city)
        self.sbox.append(box)
        self.spts.append(pts)
        self.slen.append(_plen(pts))
        self.sdir.append((_unit(*pts[0], *pts[1]), _unit(*pts[-1], *pts[-2])))
        adj = self.adj.setdefault(box, {})
        adj.setdefault(a, []).append((b, s))
        adj.setdefault(b, []).append((a, s))
        return s

    # ------------------------------------------------------------------------------------------------- build
    def _build(self, targets, bridges, ferries, trips):
        self._cores()
        kids, own = self._families()
        for cid in self.cities:
            self.boxes[cid] = _Box(cid, cid, Rect(0, 0, 0, 0), "avenue", 0.0, None, True)
        for aid, (cid, parent, r) in self.areas.items():
            b = _Box(aid, cid, r, "lane", CORE_RING if aid in self.core_of else BORDER_GAP / 2,
                     parent if parent in self.areas else cid, aid in kids and aid not in self.on_grid)
            self.boxes[aid] = b
            if b.graph:
                self.ground[aid] = self._area_ground(r, [self.areas[k][2] for k in sorted(kids[aid])])
                continue
            b.obstacles = [(self.areas[k][2], k) for k in sorted(kids.get(aid, []))] + \
                [(self.buildings[x][2], x) for x in own.get(aid, [])]
            self._lines(b)
            self._plan_streets(b, own.get(aid, []))
        ports: dict[str, list[roads_mod.Port]] = {bid: [] for bid, b in self.boxes.items() if b.graph}
        demands = self._entrances(kids, ports, targets, bridges, ferries, trips)
        for b in self.boxes.values():
            if not b.graph:
                self._streets(b, own.get(b.id, []))
        self.unattached += [bid for bid in sorted(self.buildings) if bid not in self.door]
        for b in self.boxes.values():
            if not b.graph:
                self._finalize(b)
        for b in self.boxes.values():
            if not b.graph:
                self._plan_lanes(b, kids.get(b.id, []), own.get(b.id, []))
        # bridges and piers
        for br in sorted(bridges, key=lambda b: b.id):
            g = br.geo
            gn = self._node(*g.gate, "gate", br.city, br.gate)
            self.gate_node[br.id] = gn
            ports.setdefault(br.city, []).append(roads_mod.Port("g:" + br.id, *g.gate, *g.inland_gate, exempt=BRIDGE_STUB + 3.0,
                                                                stub=BRIDGE_STUB))
            if br.to_city is None:
                fn = self._node(*g.far, "bridgehead", None, br.id)
            else:
                fn = self._node(*g.far, "bridgehead", br.to_city, br.id)
                ports.setdefault(br.to_city, []).append(roads_mod.Port("h:" + br.id, *g.far, *g.inland_far,
                                                                       exempt=BRIDGE_STUB + 3.0, stub=BRIDGE_STUB))
            self.head_node[br.id] = fn
            self.bridge_seg[br.id] = self._seg(gn, fn, "bridge", None, WATER)
        for fe in sorted(ferries, key=lambda f: f.key):
            na = self._node(*fe.pa, "junction", fe.a)
            nb = self._node(*fe.pb, "junction", fe.b)
            self.landing[(fe.key, fe.a)] = na
            self.landing[(fe.key, fe.b)] = nb
            self.ferry_seg[fe.key] = self._seg(na, nb, "ferry", None, WATER, [fe.pa, *fe.via, fe.pb] if fe.via else None)
            self.ferry_of[frozenset((fe.a, fe.b))] = fe.key
            ux, uz = _unit(*(fe.via[0] if fe.via else fe.pb), *fe.pa)
            vx, vz = _unit(*(fe.via[-1] if fe.via else fe.pa), *fe.pb)
            ports.setdefault(fe.a, []).append(roads_mod.Port(f"f:{fe.key}", *fe.pa, ux, uz, exempt=9.0))
            ports.setdefault(fe.b, []).append(roads_mod.Port(f"f:{fe.key}", *fe.pb, vx, vz, exempt=9.0))
        # resources: a port on the footprint's border facing its users
        for rid, cid, rect, tgt in sorted(self.resources, key=lambda r: r[0]):
            for side, x, z in self._side_order(rect, *tgt, ts=(0.5, 0.3, 0.7)):
                nx, nz = _SIDES[side]
                stub = self._stub_len(cid, x, z, side)
                if cid in self.ground and roads_mod.snap(self.ground[cid], x, z, nx, nz, stub) is None:
                    continue
                self.resource[rid] = self._node(x, z, "resource", cid, rid)
                ports.setdefault(cid, []).append(roads_mod.Port("r:" + rid, x, z, nx, nz,
                                                                exempt=roads_mod.AVENUE.stub + 2.0, stub=stub))
                break
            else:
                self.unattached.append(rid)
        # avenues, and the roads between the sub-areas of an area
        for bid, box in self.boxes.items():
            if box.graph and bid in self.ground and ports.get(bid):
                self._avenues(bid, self.ground[bid], ports[bid], demands.get(bid, []))

    def _cut_off(self) -> set[str]:
        """Areas whose own lots or sub-areas the roads between them do not join to all the area's entrances: lots that
        came later may fill the ground between the sub-areas so that no road gets past their blocks."""
        up = _UF()
        for _ in self.xy:
            up.add()
        for a, b in zip(self.sa, self.sb):
            up.union(a, b)
        out = set()
        for bid, (_c, aid, _r) in self.buildings.items():
            d = self.door.get(bid)
            for box in self._chain(aid)[:-1]:
                ends = self.entrances.get(box, [])
                if d is None or not ends or any(up.find(d) != up.find(n) for n in ends):
                    box = box if self.boxes[box].graph else self.boxes[box].parent
                    if box in self.areas and self.boxes[box].graph:
                        out.add(box)
                    break
        return out

    def _families(self) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
        """The areas in every box (blocks of own lots included) and the buildings of every area."""
        kids: dict[str, list[str]] = {}
        for aid, (cid, parent, _r) in self.areas.items():
            kids.setdefault(parent if parent in self.areas else cid, []).append(aid)
        own: dict[str, list[str]] = {}
        for bid, (_cid, aid, _r) in sorted(self.buildings.items()):
            own.setdefault(aid, []).append(bid)
        return kids, own

    def _cores(self):
        """The own lots of an area with sub-areas become boxes among those, so its streets serve its rows and the roads
        between the sub-areas go round them: usually one block, the rectangle around the buildings; more where a
        sub-area stands between them (a house that came later, an estate moved by hand). Their ground: `_padded`."""
        kids, own = self._families()
        self.areas, self.buildings = dict(self.areas), dict(self.buildings)
        for aid in sorted(own):
            if aid not in kids or aid not in self.areas or aid in self.on_grid:
                continue
            cid = self.areas[aid][0]
            subs = [self.areas[k][2].box() for k in kids[aid]]
            blocks = [(self.buildings[b][2].box(), [b]) for b in own[aid]]
            joined = True
            while joined:
                joined = False
                for i, (p, _bs) in enumerate(blocks):
                    for q, _bq in blocks[i + 1:]:
                        if rect_gap(p, q) >= CORE_JOIN:
                            continue
                        got = self._grown(p, q, blocks)
                        if any(rect_gap(got, k) < BORDER_GAP - 0.01 for k in subs):
                            continue
                        blocks = [(o, b) for o, b in blocks if not _within_box(got, o)] + \
                            [(got, [x for o, b in blocks if _within_box(got, o) for x in b])]
                        joined = True
                        break
                    if joined:
                        break
            pr = self.areas[aid][2].box()
            for n, (p, bs) in enumerate(sorted(blocks, key=lambda t: t[0])):
                x0, z0, x1, z1 = self._padded(p, pr, subs, [o for o, _b in blocks if o != p])
                core = f"{aid}/{n}"
                self.core_of[core] = aid
                self.areas[core] = (cid, aid, Rect(x0, z0, x1 - x0, z1 - z0))
                for b in bs:
                    c, _a, r = self.buildings[b]
                    self.buildings[b] = (c, core, r)

    @staticmethod
    def _padded(p, parent, subs, blocks) -> tuple[float, float, float, float]:
        """The ground of a block of own lots: CORE_PAD beyond its buildings on every side, less where something is near on
        that side, but wide enough for a street in front of the lots wherever the ground has room for one."""
        out = []
        for side in range(4):                                  # west, north, east, south
            k, sign = side % 2, -1 if side < 2 else 1
            pad = min(CORE_PAD, max(sign * (parent[side] - p[side]) - 0.5, 0.0))
            for o, other in [(o, False) for o in subs] + [(o, True) for o in blocks]:
                ahead = p[side] - o[side + 2] if side < 2 else o[side - 2] - p[side]
                aside = max(o[1 - k] - p[3 - k], p[1 - k] - o[3 - k])
                if ahead > EPS and aside < ahead:
                    pad = min(pad, ahead / 2 if other else max(ahead / 2, ahead - 1.0))
            out.append(p[side] + sign * pad)
        return tuple(out)

    @staticmethod
    def _grown(p, q, blocks) -> tuple[float, float, float, float]:
        """The rectangle around two blocks and every other one it comes too close to for a road between them."""
        u, grew = (min(p[0], q[0]), min(p[1], q[1]), max(p[2], q[2]), max(p[3], q[3])), True
        while grew:
            grew = False
            for o, _b in blocks:
                if rect_gap(u, o) <= 2.0 * CLEAR and not _within_box(u, o):
                    u = (min(u[0], o[0]), min(u[1], o[1]), max(u[2], o[2]), max(u[3], o[3]))
                    grew = True
        return u

    def _area_ground(self, r: Rect, rects: list[Rect]) -> "roads_mod.Ground":
        sig = ("ground", r.box(), tuple(q.box() for q in rects))
        got = self._recall(sig)
        if got is None:
            got = roads_mod.Ground(r.box(), list(sig[2]))
            self._remember(sig, got)
        return got

    def _port_node(self, cid: str, key: str) -> int | None:
        kind, _, ref = key.partition(":")
        if kind in "ae":
            return self._gate_at[key]
        if kind == "g":
            return self.gate_node.get(ref)
        if kind == "h":
            return self.head_node.get(ref)
        if kind == "f":
            return self.landing.get((ref, cid))
        if kind == "r":
            return self.resource.get(ref)
        return None

    def _avenues(self, cid: str, fl: "Field | roads_mod.Ground", ports: list[roads_mod.Port], demands):
        """The planned roads of an island, or of an area between its sub-areas."""
        sig = (fl.x0, fl.z0, fl.nx, fl.nz, tuple(fl.rects), tuple(fl.pieces),
               tuple((p.key, round(p.x, 3), round(p.z, 3), round(p.nx, 4), round(p.nz, 4)) for p in ports),
               tuple(sorted((a, b, round(w, 3)) for a, b, w in demands)))
        key = (cid, hash(sig))
        got = self._recall(key)
        if got is None or got[0] != sig:
            pl = roads_mod.plan(fl, ports, demands)
            self._remember(key, (sig, pl, [p.cell for p in ports]))
        else:
            pl = got[1]
            for p, c in zip(ports, got[2]):
                p.cell = c
        self.unattached += [f"port:{k}" for k in pl.unreached]
        self._lay(cid, fl, ports, pl)

    def _lay(self, cid: str, fl: Field, ports: list[roads_mod.Port], pl: roads_mod.Plan):
        """Segments of a road plan of a box."""
        box = self.boxes[cid]
        level, city = box.level, box.city
        self.sharp += pl.sharp
        road_of: dict[int, int] = {}
        cell_node = {}
        for c, (x, z) in sorted(pl.nodes.items()):
            cell_node[c] = self._node(x, z, "junction", city)
        for key, c, pts in pl.stubs:
            n = self._port_node(cid, key)
            if n is None or c not in cell_node:
                continue
            self._seg(n, cell_node[c], level, city, cid, [self.xy[n], pts[-1]])

        def end(k):
            return self._port_node(cid, k[2:]) if isinstance(k, str) else cell_node.get(k)

        for i, (a, b, pts) in enumerate(pl.roads):
            na, nb = end(a), end(b)
            if na is not None and nb is not None:
                road_of[self._seg(na, nb, level, city, cid, pts)] = i
        self._plans[cid] = (fl, ports, pl, road_of)

    def _thin(self, cid: str, keep: set[int]):
        """Planned roads of a box laid again with only the segments `keep` (`roads.thin`)."""
        fl, ports, pl, road_of = self._plans[cid]
        held = {n for s in keep for n in (self.sa[s], self.sb[s])}
        ports = [p for p in ports if self._port_node(cid, p.key) in held]
        roads = {road_of[s] for s in keep if s in road_of}
        key = ("thin", cid, id(pl), tuple(sorted(roads)), tuple(p.key for p in ports))
        got = self._recall(key)
        if got is None or got[0] is not pl:
            got = (pl, roads_mod.thin(fl, ports, pl, roads))
            self._remember(key, got)
        self.sharp -= pl.sharp
        self.adj[cid] = {}
        self._seg_index = {k: s for k, s in self._seg_index.items() if self.sbox[s] != cid}
        self._lay(cid, fl, ports, got[1])

    def _remember(self, key, value):
        if len(self.plan_cache) > PLANS_KEPT:
            self.plan_cache.pop(next(iter(self.plan_cache)))
        self.plan_cache[key] = value

    def _recall(self, key):
        """A plan of an earlier build, now the latest used one."""
        got = self.plan_cache.pop(key, None)
        if got is not None:
            self.plan_cache[key] = got
        return got

    # ------------------------------------------------------------------------------------------------- lanes
    def _lines(self, box: _Box):
        r, ins = box.rect, box.inset
        x_lo, x_hi, z_lo, z_hi = r.x + ins, r.x2 - ins, r.z + ins, r.z2 - ins
        obs = [o for o, _ in box.obstacles]
        xs = [(x_lo, True, x_lo, x_lo), (x_hi, True, x_hi, x_hi)]
        zs = [(z_lo, True, z_lo, z_lo), (z_hi, True, z_hi, z_hi)]
        g = CLEAR + 0.01                # a line keeps CLEAR from both sides of its gap (with room for rounding)
        for o in obs:                 # centre line of the gap to the nearest facing obstacle (the ring faces the border)
            ov_z = [p for p in obs if p.z < o.z2 - EPS and o.z < p.z2 - EPS]
            ov_x = [p for p in obs if p.x < o.x2 - EPS and o.x < p.x2 - EPS]
            e = min((p.x for p in ov_z if p.x >= o.x2 - EPS), default=None)
            if e is not None and e - o.x2 > 2 * CLEAR:
                xs.append(((o.x2 + e) / 2, False, o.x2 + g, e - g))
            w = max((p.x2 for p in ov_z if p.x2 <= o.x + EPS), default=None)
            if w is not None and o.x - w > 2 * CLEAR:
                xs.append(((o.x + w) / 2, False, w + g, o.x - g))
            s = min((p.z for p in ov_x if p.z >= o.z2 - EPS), default=None)
            if s is not None and s - o.z2 > 2 * CLEAR:
                zs.append(((o.z2 + s) / 2, False, o.z2 + g, s - g))
            n = max((p.z2 for p in ov_x if p.z2 <= o.z + EPS), default=None)
            if n is not None and o.z - n > 2 * CLEAR:
                zs.append(((o.z + n) / 2, False, n + g, o.z - g))
        crowded = box.id in self.on_grid
        xv, zv = _cluster(xs, x_lo, x_hi, LANE_MERGE, crowded), _cluster(zs, z_lo, z_hi, LANE_MERGE, crowded)
        uf = box.uf
        box.hl = [_Line(z, True, _free(x_lo, x_hi, [(o.x - CLEAR, o.x2 + CLEAR) for o in obs
                                                     if o.z - CLEAR < z < o.z2 + CLEAR]), uf) for z in zv]
        box.vl = [_Line(x, False, _free(z_lo, z_hi, [(o.z - CLEAR, o.z2 + CLEAR) for o in obs
                                                     if o.x - CLEAR < x < o.x2 + CLEAR]), uf) for x in xv]
        size: dict[int, int] = {}
        for h in box.hl:
            for v in box.vl:
                i, j = h.find(v.c), v.find(h.c)
                if i is None or j is None:
                    continue
                h.pos[i].append(v.c)
                v.pos[j].append(h.c)
                uf.union(h.uf[i], v.uf[j])
        for line in box.hl + box.vl:
            for k, p in enumerate(line.pos):
                p.sort()
                root = uf.find(line.uf[k])
                size[root] = size.get(root, 0) + len(p)
        box.main = min(size, key=lambda k: (-size[k], k)) if size else -1

    def _blocked(self, box: _Box, x1, z1, x2, z2, src: str | None) -> bool:
        lx, hx, lz, hz = min(x1, x2), max(x1, x2), min(z1, z2), max(z1, z2)
        for o, ref in box.obstacles:          # the ray must keep CLEAR from every obstacle but its own
            if ref != src and lx < o.x2 + CLEAR - EPS and hx > o.x - CLEAR + EPS and \
                    lz < o.z2 + CLEAR - EPS and hz > o.z - CLEAR + EPS:
                return True
        for ax, az, bx, bz in box.stubs:
            alx, ahx, alz, ahz = min(ax, bx), max(ax, bx), min(az, bz), max(az, bz)
            if alx <= hx + EPS and lx <= ahx + EPS and alz <= hz + EPS and lz <= ahz + EPS:
                pts = {(round(ax, 3), round(az, 3)), (round(bx, 3), round(bz, 3))}
                mine = {(round(x1, 3), round(z1, 3)), (round(x2, 3), round(z2, 3))}
                ix = (max(lx, alx), min(hx, ahx))
                iz = (max(lz, alz), min(hz, ahz))
                if ix[1] - ix[0] < EPS and iz[1] - iz[0] < EPS:
                    p = (round(ix[0], 3), round(iz[0], 3))
                    if p in pts and p in mine:
                        continue
                return True
        return False

    def _ray(self, box: _Box, px: float, pz: float, side: str, src: str | None):
        """Ray from (px, pz) towards `side` to the first line of the box's main network that it meets:
        (line, interval, x, z) or None when an obstacle (or a drive or stub already built) is in the way."""
        dx, dz = _SIDES[side]
        horiz = dz != 0
        lines = box.hl if horiz else box.vl
        start = pz if horiz else px
        along = px if horiz else pz
        sign = dz if horiz else dx
        cands = sorted((ln for ln in lines if (ln.c - start) * sign > EPS), key=lambda ln: abs(ln.c - start))
        for ln in cands:
            ex, ez = (px, ln.c) if horiz else (ln.c, pz)
            if self._blocked(box, px, pz, ex, ez, src):
                return None
            i = ln.find(along)
            if i is None or not ln.pos[i] or box.uf.find(ln.uf[i]) != box.main:
                continue
            return ln, i, ex, ez
        return None

    def _attach(self, box: _Box, px: float, pz: float, side: str, src: str | None, commit: bool):
        """Ray from (px, pz) towards `side` to the first line of the box's main network that it meets (`_ray`); with
        `commit` a node is put on the line there and the ray is kept as a stub (later rays may not cross it)."""
        hit = self._ray(box, px, pz, side, src)
        if hit is None:
            return None
        ln, i, ex, ez = hit
        if commit:
            along = px if ln.horiz else pz
            p = ln.pos[i]
            k = bisect.bisect_left(p, along - EPS)
            if not (k < len(p) and abs(p[k] - along) < EPS):
                p.insert(k, along)
            box.stubs.append((px, pz, ex, ez))
        return ex, ez

    @staticmethod
    def _side_order(r: Rect, ax: float, az: float, ts=(0.5, 0.25, 0.75)) -> list[tuple[str, float, float]]:
        """Points on the sides of `r` (middles first) ordered by distance to the anchor."""
        out = []
        for k, side in enumerate("NWES"):
            for t in ts:
                if side == "N":
                    p = (r.x + t * r.w, r.z)
                elif side == "S":
                    p = (r.x + t * r.w, r.z2)
                elif side == "W":
                    p = (r.x, r.z + t * r.d)
                else:
                    p = (r.x2, r.z + t * r.d)
                dist = math.hypot(p[0] - ax, p[1] - az)
                out.append((round(dist, 3), t != 0.5, k, side, p[0], p[1]))
        out.sort()
        return [(s, x, z) for *_k, s, x, z in out]

    # --------------------------------------------------------------------------------------------- entrances
    def _stub_len(self, bid: str, x: float, z: float, side: str) -> float:
        """Length of the stub from a port of a box: half the way to the area (inside an area: or to its border)
        straight ahead, so that two entrances facing each other meet in the middle, at most the level's `stub`."""
        fl = self.ground.get(bid)
        most = roads_mod.RULES[self.boxes[bid].level].stub
        ahead = math.inf
        if bid in self.areas:
            r = self.areas[bid][2]
            ahead = {"N": z - r.z, "S": r.z2 - z, "W": x - r.x, "E": r.x2 - x}[side]
        for x0, z0, x1, z1 in fl.rects if fl is not None else ():
            if side in "NS" and x0 <= x <= x1:
                gap = z - z1 if side == "N" else z0 - z
            elif side in "WE" and z0 <= z <= z1:
                gap = x - x1 if side == "W" else x0 - x
            else:
                continue
            if gap > EPS:
                ahead = min(ahead, gap)
        return min(most, ahead / 2)

    def _extent(self, end: tuple) -> Rect:
        """Ground of a partner: an area, a building, or the point of a port or of the box's own entrance."""
        kind, ref = end
        if kind == "area":
            return self.areas[ref][2]
        if kind == "building":
            return self.buildings[ref][2]
        x, z = self.xy[ref] if kind == "node" else self._fixed[end]
        return Rect(x, z, 0.0, 0.0)

    def _entrances(self, kids, ports, targets, bridges, ferries, trips) -> dict[str, list]:
        """The entrances of every area, from the islands down: in each box the trips crossing it become demands between
        its children (areas, buildings) and its own entrances or ports (`_box_entrances`); a trip then goes on inside a
        child from the entrance it was given. Returns the road demands per box with `graph` (port keys)."""
        self._fixed: dict[tuple, tuple[float, float]] = {}
        for br in bridges:
            self._fixed[("gate", br.id)] = br.geo.gate
            self._fixed[("head", br.id)] = br.geo.far
        for fe in ferries:
            self._fixed[("landing", (fe.key, fe.a))] = fe.pa
            self._fixed[("landing", (fe.key, fe.b))] = fe.pb
        for rid, _cid, r, _t in self.resources:
            self._fixed[("resource", rid)] = (r.x + r.w / 2, r.z + r.d / 2)
        up = {aid: self._chain(aid)[-2::-1] for aid in self.areas}          # district first
        items: dict[str, list] = {}
        for a, b, w in trips:
            c = self.buildings[a[1]][0] if a[0] == "building" else self.buildings[b[1]][0] if b[0] == "building" \
                else self._island_of(a, bridges)
            items.setdefault(c, []).append((a, b, w))
        demands: dict[str, list] = {}
        todo = [(cid, 0) for cid in self.cities]
        while todo:
            bid, level = todo.pop(0)
            todo += [(k, level + 1) for k in sorted(kids.get(bid, []))]
            box = self.boxes[bid]

            def end_in(x):
                if x[0] != "building":
                    return x
                ch = up[self.buildings[x[1]][1]]
                return ("area", ch[level]) if level < len(ch) else x

            pairs: dict[tuple, float] = {}
            crossing = []
            for a, b, w in items.pop(bid, []):
                ea, eb = end_in(a), end_in(b)
                if ea == eb:
                    if ea[0] == "area":
                        items.setdefault(ea[1], []).append((a, b, w))
                    continue
                k = (ea, eb) if ea <= eb else (eb, ea)
                pairs[k] = pairs.get(k, 0.0) + w
                crossing.append((a, b, ea, eb, w))
            given = self._box_entrances(box, sorted(kids.get(bid, [])), pairs, targets)
            for a, b, ea, eb, w in crossing:
                for x, ex, ey in ((a, ea, eb), (b, eb, ea)):
                    n = given.get((ex, ey))
                    if n is not None and x != ex:
                        items.setdefault(ex[1], []).append((x, ("node", n), w))
            for k in items:                       # the same end over the same entrance: one item
                if k in kids.get(bid, ()):
                    acc: dict[tuple, float] = {}
                    for a, b, w in items[k]:
                        acc[(a, b)] = acc.get((a, b), 0.0) + w
                    items[k] = [(a, b, w) for (a, b), w in acc.items()]
            out = []
            for (ea, eb), w in sorted(pairs.items(), key=lambda kv: repr(kv[0])):
                na, nb = given.get((ea, eb)), given.get((eb, ea))
                if ea[0] == "area" and na is None or eb[0] == "area" and nb is None:
                    continue
                out.append((("node", na) if na is not None else ea, ("node", nb) if nb is not None else eb, w))
            if not box.graph:
                box.trips = out
                continue
            key_of = {}
            exempt = roads_mod.RULES[box.level].stub + 2.0
            for aid in sorted(kids.get(bid, [])) + ([bid] if bid in self.areas else []):
                for i, n in enumerate(self.entrances.get(aid, [])):     # its own entrances lead inwards
                    side = self._side_of[n] if aid != bid else _INV[self._side_of[n]]
                    key_of[n] = f"{'a' if aid != bid else 'e'}:{aid}:{i}"
                    self._gate_at[key_of[n]] = n
                    ports[bid].append(roads_mod.Port(key_of[n], *self.xy[n], *_SIDES[side], exempt=exempt,
                                                     stub=self._stub_len(bid, *self.xy[n], side)))
            name = {"gate": "g:", "head": "h:", "resource": "r:"}

            def key(e):
                if e[0] == "node":
                    return key_of[e[1]]
                return "f:" + e[1][0] if e[0] == "landing" else name[e[0]] + e[1]
            demands[bid] = [(key(a), key(b), w) for a, b, w in out]
        return demands

    def _island_of(self, end, bridges) -> str:
        if end[0] == "landing":
            return end[1][1]
        if end[0] == "resource":
            return next(cid for rid, cid, _r, _t in self.resources if rid == end[1])
        br = next(b for b in bridges if b.id == end[1])
        return br.city if end[0] == "gate" else br.to_city

    @staticmethod
    def _facing(r: Rect, q: Rect) -> list[tuple[float, str]]:
        """Sides of `r` that face `q` with the gap between them, the wider gap first (two when q lies off a corner)."""
        gaps = [(r.z - q.z2, "N"), (r.x - q.x2, "W"), (q.x - r.x2, "E"), (q.z - r.z2, "S")]
        got = sorted(((g, s) for g, s in gaps if g > -EPS), key=lambda t: (-t[0], "NWES".index(t[1])))
        return got or [max(gaps)]

    @staticmethod
    def _along(r: Rect, side: str, q: Rect) -> float:
        """Where along a side of `r` the partner `q` pulls: the middle of the stretch facing it, else the end of the
        side near it; kept off the corners."""
        a0, a1, b0, b1 = (r.x, r.x2, q.x, q.x2) if side in "NS" else (r.z, r.z2, q.z, q.z2)
        lo, hi = max(a0, b0), min(a1, b1)
        v = (lo + hi) / 2 if lo <= hi else (a0 if b1 < a0 else a1)
        m = min(SIDE_MARGIN, 0.2 * (a1 - a0))
        return min(max(v, a0 + m), a1 - m)

    def _lone(self, aid: str) -> bool:
        """A block of own lots with a single house."""
        return aid in self.core_of and len(self.boxes[aid].obstacles) == 1

    def _gates_of(self, aid: str, partners: dict[tuple, float]) -> list[_Gate]:
        """The entrances an area wants: one per side facing a partner; a partner off a corner takes the side another one
        already needs, else the side of the wider gap. A side whose partners pull to two groups clearly apart
        (SPLIT_APART, SPLIT_GAP) gets two. At most MAX_ENTRANCES: the lightest second entrances go first."""
        r = self.areas[aid][2]
        sides: dict[str, list] = {}
        corner = []
        for e, w in sorted(partners.items(), key=lambda kv: (-kv[1], repr(kv[0]))):
            got = self._facing(r, self._extent(e))
            if len(got) == 1 or got[0][0] > 3.0 * got[1][0]:
                sides.setdefault(got[0][1], []).append((e, w))
            else:
                corner.append((e, w, got))
        for e, w, got in corner:
            side = next((s for _g, s in got if s in sides), got[0][1])
            sides.setdefault(side, []).append((e, w))
        if self._lone(aid) and sides:                  # one house: one way out, at its door
            side = max("NSWE", key=lambda s: sum(w for _e, w in sides.get(s, ())))
            return [_Gate(aid, side, [p for s in "NWES" for p in sides.get(s, ())])]
        out, split = [], []
        for side in "NWES":
            if side not in sides:
                continue
            pulls = sorted(((self._along(r, side, self._extent(e)), e, w) for e, w in sides[side]),
                           key=lambda t: (t[0], repr(t[1])))
            best = None
            for k in range(1, len(pulls)):
                gap = pulls[k][0] - pulls[k - 1][0]
                if gap < SPLIT_GAP:
                    continue
                ca, cb = (sum(p * w for p, _e, w in g) / sum(w for _p, _e, w in g) for g in (pulls[:k], pulls[k:]))
                if cb - ca >= SPLIT_APART and (best is None or gap > best[0]):
                    best = (gap, k)
            groups = [pulls] if best is None else [pulls[:best[1]], pulls[best[1]:]]
            gates = [_Gate(aid, side, [(e, w) for _p, e, w in g]) for g in groups]
            out += gates
            if len(gates) == 2:
                split.append(gates)
        split.sort(key=lambda g: (min(g[0].weight, g[1].weight), g[0].side))
        while len(out) > MAX_ENTRANCES and split:
            a, b = split.pop(0)
            a.pulls += b.pulls
            out.remove(b)
        return out

    def _box_entrances(self, box: _Box, kids: list[str], pairs: dict[tuple, float], targets) -> dict:
        """Entrances of the child areas of a box for its demands: {(area end, other end): entrance node}. Every
        entrance stands where the entrances and ports it faces pull it (the weighted median, which makes the sum of
        the ways along the side least), the busiest placed first, the others then against it."""
        partners: dict[str, dict] = {}
        for (a, b), w in pairs.items():
            for x, y in ((a, b), (b, a)):
                if x[0] == "area":
                    partners.setdefault(x[1], {})[y] = w
        gate: dict[tuple, _Gate] = {}
        gates: list[_Gate] = []
        for aid in kids:
            for g in self._gates_of(aid, partners.get(aid, {})):
                gates.append(g)
                for e, _w in g.pulls:
                    gate[(("area", aid), e)] = g

        def place(g: _Gate) -> float:
            r = self.areas[g.area][2]
            pts = []
            for e, w in g.pulls:
                o = gate.get((e, ("area", g.area)))
                q = self._extent(e)
                if o is not None and o.at:
                    q = self._point(o)
                pts.append((self._along(r, g.side, q), w))
            pts.sort()
            half, acc = sum(w for _p, w in pts) / 2, 0.0
            for p, w in pts:
                acc += w
                if acc >= half - EPS:
                    return p
            return pts[-1][0]

        order = sorted(gates, key=lambda g: (-g.weight, g.area, g.side, repr(g.pulls[0][0])))
        for _ in range(3):
            for g in order:
                g.at = place(g)
        given: dict[tuple, int] = {}
        for g in order:
            n = self._build_entrance(box, g.area, g.side, place(g))
            if n is None:
                self.unplanned.append((g.area, g.side))
                continue
            g.node = n
            g.at = self.xy[n][0 if g.side in "NS" else 1]
        for aid in kids:
            mine = [g for g in order if g.area == aid]
            if not any(g.node >= 0 for g in mine):         # nothing travels, or nothing fits where it wants to go
                self._any_entrance(box, aid, mine, targets)
        for a, b in pairs:                             # each demand by the pair of entrances with the least way
            ends = [self.entrances.get(e[1], []) if e[0] == "area" else [None] for e in (a, b)]
            if not ends[0] or not ends[1]:
                continue
            na, nb = min(((x, y) for x in ends[0] for y in ends[1]), key=lambda t: (
                round(self._way(box, a, t[0], b, t[1]), 3), [n if n is not None else -1 for n in t]))
            if a[0] == "area":
                given[(a, b)] = na
            if b[0] == "area":
                given[(b, a)] = nb
        return given

    def _way(self, box: _Box, a: tuple, na: int | None, b: tuple, nb: int | None) -> float:
        """Estimated way between two ends in a box, left and entered straight through the given entrances (None: the end
        has none): the distance, and once round an area it would cut across."""
        stub = roads_mod.RULES[box.level].stub
        pts, rects = [], []
        for e, n in ((a, na), (b, nb)):
            r = self._extent(e)
            if n is None:
                pts.append((r.x + r.w / 2, r.z + r.d / 2))
                continue
            dx, dz = _SIDES[self._side_of[n]]
            x, z = self.xy[n]
            pts.append((x + dx * stub, z + dz * stub))
            rects.append(r)
        (ax, az), (bx, bz) = pts
        d = math.hypot(ax - bx, az - bz)
        for r in rects:
            t0, t1 = 0.0, 1.0                          # the stretch of the straight line inside the area
            for p, q in ((ax - bx, ax - r.x), (bx - ax, r.x2 - ax), (az - bz, az - r.z), (bz - az, r.z2 - az)):
                if abs(p) < EPS:
                    t1 = t1 if q > 0 else -1.0
                elif p < 0:
                    t0 = max(t0, q / p)
                else:
                    t1 = min(t1, q / p)
            if t1 - t0 > EPS:
                d += min(r.w, r.d)
        return d

    def _point(self, g: _Gate) -> Rect:
        r = self.areas[g.area][2]
        if g.side in "NS":
            return Rect(g.at, r.z if g.side == "N" else r.z2, 0.0, 0.0)
        return Rect(r.x if g.side == "W" else r.x2, g.at, 0.0, 0.0)

    def _entrance_ok(self, box: _Box, aid: str, side: str, x: float, z: float) -> bool:
        """An entrance fits at a point of an area's border: its way out reaches the free ground of the box, its way in a
        lane of the area or the ground between its sub-areas, and no other entrance of the side stands beside it."""
        for n in self.entrances.get(aid, []):
            if self._side_of[n] == side and math.dist(self.xy[n], (x, z)) < ENTRANCE_GAP - EPS:
                return False
        ways = [(box.id, side)] + ([(aid, _INV[side])] if self.boxes[aid].graph else [])
        for bid, s in ways:
            fl = self.ground.get(bid)
            if not self.boxes[bid].graph:                                 # a lane of the parent's grid
                if not self._attach(box, x, z, side, aid, False):
                    return False
            elif fl is not None and roads_mod.snap(fl, x, z, *_SIDES[s], self._stub_len(bid, x, z, s)) is None:
                return False
        return self.boxes[aid].graph or bool(self._attach(self.boxes[aid], x, z, _INV[side], None, False))

    def _open(self, box: _Box, aid: str, side: str, x: float, z: float) -> int:
        """Build an entrance: its node (a plain junction for a block of own lots) and its stub to a lane inside
        (and outside, where the parent's lanes are a grid)."""
        child = self.boxes[aid]
        out = None if box.graph else self._attach(box, x, z, side, aid, True)
        inn = None if child.graph else self._attach(child, x, z, _INV[side], None, True)
        n = self._node(x, z, "junction", box.city) if aid in self.core_of else self._node(x, z, "entrance", box.city, aid)
        for hit, bid in ((out, box.id), (inn, aid)):
            if hit is not None:
                self._seg(n, self._node(*hit, city=box.city), "lane", box.city, bid)
        self.entrances.setdefault(aid, []).append(n)
        self._side_of[n] = side
        return n

    def _build_entrance(self, box: _Box, aid: str, side: str, at: float) -> int | None:
        """The entrance nearest to `at` on a side: at the end of the spine or of a street (HINT_REACH), else of another
        lane line (LINE_REACH), when that is close."""
        r = self.areas[aid][2]
        a0, a1 = (r.x, r.x2) if side in "NS" else (r.z, r.z2)
        m = min(SIDE_MARGIN, 0.2 * (a1 - a0))
        child = self.boxes[aid]
        m_h = min(BORDER_GAP, m)
        near = [[h for h in hs if abs(h - at) <= reach and a0 + m_h <= h <= a1 - m_h] for hs, reach in
                ((self._ends(child, side), HINT_REACH), ([ln.c for ln in (child.vl if side in "NS" else child.hl)], LINE_REACH))]
        cands = [min(hs, key=lambda h: (abs(h - at), h)) for hs in near if hs]
        for v in cands + [at] + [at + s * k for k in (1.0, 2.0, 4.0, 6.0, 9.0, 13.0, 18.0, 25.0, 35.0) for s in (-1, 1)]:
            if not (a0 + m - EPS <= v <= a1 - m + EPS or v in cands):
                continue
            x, z = (v, r.z if side == "N" else r.z2) if side in "NS" else (r.x if side == "W" else r.x2, v)
            if self._entrance_ok(box, aid, side, x, z):
                return self._open(box, aid, side, x, z)
        return None

    def _any_entrance(self, box: _Box, aid: str, gates: list[_Gate], targets):
        """The one entrance of an area without traffic (or whose sides have no room): the border point nearest to the
        target of a district, to the parent's entrance inside an area."""
        r = self.areas[aid][2]
        if gates:
            q = self._extent(gates[0].pulls[0][0])
            tgt = (q.x + q.w / 2, q.z + q.d / 2)
        elif box.level == "lane":
            n = self.entrances.get(box.id)
            tgt = self.xy[n[0]] if n else (box.rect.x + box.rect.w / 2, box.rect.z + box.rect.d / 2)
        else:
            tgt = targets.get(aid) or (r.x + r.w / 2, r.z - 1000.0)
        got = self._pick(self.boxes[aid], self._side_order(r, *tgt, ts=(0.5, 0.35, 0.65, 0.2, 0.8)),
                         lambda side, x, z: self._entrance_ok(box, aid, side, x, z))
        if got is None:
            self.unattached.append(aid)
        else:
            self._open(box, aid, *got)

    def _ends(self, box: _Box, side: str) -> list[float]:
        """Preferred places on a side: the end of the spine (N, S), the ends of the streets (W, E); before a lone house
        its middle."""
        if self._lone(box.id):
            r = box.obstacles[0][0]
            return [r.x + r.w / 2 if side in "NS" else r.z + r.d / 2]
        if side in "NS":
            c = self.spine_x.get(box.id)
            return [c] if c is not None else []
        return sorted(k[1] for k in box.plan.get("streets", ()))

    def _hint(self, box: _Box, side: str) -> tuple[str, float, float] | None:
        """The preferred entrance point on a side: the end of the spine on the north or south side, the end of the
        middle street on the west or east side (`_plan_streets`), within the middle 60% of the side."""
        r = box.rect
        if side in "NS":
            c = self.spine_x.get(box.id)
            if c is not None and r.x + 0.2 * r.w <= c <= r.x2 - 0.2 * r.w:
                return side, c, (r.z if side == "N" else r.z2)
        else:
            z = self.street_z.get(box.id)
            if z is not None and r.z + 0.2 * r.d <= z <= r.z2 - 0.2 * r.d:
                return side, (r.x if side == "W" else r.x2), z
        return None

    def _pick(self, box: _Box, order: list[tuple[str, float, float]], ok) -> tuple[str, float, float] | None:
        """The first candidate that `ok` accepts, moved to the preferred point of its side (`_hint`) when that is
        accepted too."""
        for cand in order:
            if ok(*cand):
                hint = self._hint(box, cand[0])
                return hint if hint is not None and hint != cand and ok(*hint) else cand
        return None

    def _door_options(self, box: _Box, bid: str) -> list[_Door]:
        """Where the building's door can be: per side of its footprint the first of the middle, a quarter and three
        quarters whose drive reaches a lane line (a homestead's door only on its house: `homestead.door_ok`)."""
        _cid, _aid, r = self.buildings[bid]
        h = self.houses.get(bid)
        out = []
        for side in "NSWE":
            for t in (0.5, 0.25, 0.75):
                if side in "NS":
                    x, z = r.x + t * r.w, (r.z if side == "N" else r.z2)
                else:
                    x, z = (r.x if side == "W" else r.x2), r.z + t * r.d
                if h is not None and not homestead.door_ok((r.x, r.z, r.w, r.d), h, side, x, z):
                    continue
                hit = self._ray(box, x, z, side, bid)
                if hit is None:
                    continue
                ln, i, ex, ez = hit
                out.append(_Door(side, x, z, (ln.horiz, ln.c, i), abs(ex - x) + abs(ez - z)))
                break
        return out

    def _plan_streets(self, box: _Box, own: list[str]):
        """The streets of an area's own lots (they stand in rows facing each other, `placement`), planned before the
        entrances so that an entrance can face the spine or a street: the fewest horizontal lane lines that every lot
        fronts (a drive at most FRONT_SLACK longer than its shortest) with a door on its north or south side, so that
        two rows facing each other share the street between them. Chosen by a sweep over the rows: the uncovered lot
        whose last street option comes first takes that street (the greedy that is optimal for covering intervals by
        points), run from both ends; the plan with fewer streets, then fewer pairs closer than STREET_GAP, then
        shorter drives wins. The likely spine (`spine_x`: the vertical line crossing most streets with the least way
        from their doors) and the street nearest the middle of the lots (`street_z`) are noted for the entrances."""
        opts = {bid: self._door_options(box, bid) for bid in own}
        ns = {}
        for bid in own:                      # a street option only where the lot fronts it (not a long drive)
            got = [o for o in opts[bid] if o.side in "NS"]
            near = min((o.drive for o in got), default=0.0) + FRONT_SLACK
            ns[bid] = [o for o in got if o.drive <= near]
        todo = sorted(b for b in own if ns[b])

        def sweep(down: bool) -> list[tuple[bool, float, int]]:
            chosen, left = [], set(todo)
            while left:
                if down:
                    b = min(left, key=lambda b: (max(o.key[1] for o in ns[b]), b))
                    o = max(ns[b], key=lambda o: o.key[1])
                else:
                    b = min(left, key=lambda b: (-min(o.key[1] for o in ns[b]), b))
                    o = min(ns[b], key=lambda o: o.key[1])
                chosen.append(o.key)
                left = {x for x in left if all(p.key != o.key for p in ns[x])}
            return chosen

        hiv = {(True, ln.c, i): iv for ln in box.hl for i, iv in enumerate(ln.iv)}

        def cost(chosen):                    # fewest streets, then fewest pairs closer than STREET_GAP, then drives
            ks = sorted(set(chosen))
            close = sum(1 for i, a in enumerate(ks) for b in ks[i + 1:] if abs(a[1] - b[1]) < STREET_GAP and
                        min(hiv[a][1], hiv[b][1]) > max(hiv[a][0], hiv[b][0]))
            return (len(ks), close, round(sum(min(o.drive for o in ns[b] if o.key in ks) for b in todo), 3))

        plans = [sweep(True), sweep(False)]
        streets = set(min(plans, key=cost))
        span: dict[tuple, list[float]] = {}  # street -> x of the doors on it
        for b in todo:
            o = min((o for o in ns[b] if o.key in streets), key=lambda o: o.drive)
            span.setdefault(o.key, []).append(o.x)
        box.plan = {"opts": opts, "streets": streets, "span": span, "hiv": hiv}
        best = self._spine(box, None)
        if best is not None:
            self.spine_x[box.id] = best[2]
        if span:
            zs = [z for b in own for z in (self.buildings[b][2].z, self.buildings[b][2].z2)]
            mid = (min(zs) + max(zs)) / 2
            self.street_z[box.id] = min((abs(k[1] - mid), k[1]) for k in span)[1]

    def _spine(self, box: _Box, entrances: list[tuple[float, float]] | None):
        """The vertical line crossing most streets with the least way from their doors to it (and from the
        entrances): (-streets, cost, x, line key) or None."""
        streets, span, hiv = box.plan["streets"], box.plan["span"], box.plan["hiv"]
        best = None
        for ln in box.vl:
            for i, (lo, hi) in enumerate(ln.iv):
                if not ln.pos[i] or box.uf.find(ln.uf[i]) != box.main:
                    continue
                zs = [k[1] for k in streets if lo - EPS <= k[1] <= hi + EPS and
                      hiv[k][0] - EPS <= ln.c <= hiv[k][1] + EPS]
                if not zs:
                    continue
                travel = 0.0                 # way along the streets from every door to the spine
                for k in streets:
                    if k[1] in zs and k in span:
                        travel += sum(abs(x - ln.c) for x in span[k])
                for ex, ez in entrances or ():
                    travel += math.hypot(ln.c - ex, max(min(zs) - ez, 0.0, ez - max(zs)))
                cand = (-len(zs), round(travel, 3), ln.c, (False, ln.c, i))
                best = cand if best is None or cand < best else best
        return best

    def _streets(self, box: _Box, own: list[str]):
        """The street plan of an area's own lots (`_plan_streets`) built: the spine is the vertical line crossing
        most streets with the least way from their doors and from the area's entrance (`_spine`). Lots that front no
        horizontal line get a door on a west or east side. The doors are built (a drive to the street) and the line
        costs of the lane tree are set: streets and spine 1, ring LANE_RING, other lines LANE_OFF."""
        r, ins = box.rect, box.inset
        ring = {(True, round(r.z + ins, 4)), (True, round(r.z2 - ins, 4)),
                (False, round(r.x + ins, 4)), (False, round(r.x2 - ins, 4))}
        if not box.plan:
            self._plan_streets(box, own)
        opts, streets = box.plan["opts"], box.plan["streets"]
        at = [self.xy[n] for n in self.entrances.get(box.id, [])] or [(r.x + r.w / 2, r.z + r.d / 2)]
        best = self._spine(box, at)
        main = set(streets) | ({best[3]} if best else set())
        for ln in box.hl + box.vl:
            for i in range(len(ln.iv)):
                k = (ln.horiz, ln.c, i)
                box.pref[k] = 1.0 if k in main else LANE_RING if (ln.horiz, round(ln.c, 4)) in ring else LANE_OFF
        # build the doors: a door on a street (or the spine) first, the shortest drive; else the shortest drive
        for bid in sorted(own):
            order = sorted(opts[bid], key=lambda o: (o.key not in main, o.side not in "NS", o.drive, "NSWE".index(o.side)))
            if self._lone(box.id):
                order.sort(key=lambda o: round(math.dist((o.x, o.z), at[0]), 3))
            for o in order:
                hit = self._ray(box, o.x, o.z, o.side, bid)
                if hit is None or (hit[0].horiz, hit[0].c, hit[1]) != o.key:
                    continue
                hx, hz = self._attach(box, o.x, o.z, o.side, bid, True)
                cid = self.buildings[bid][0]
                d = self._node(o.x, o.z, "door", cid, bid)
                self._seg(d, self._node(hx, hz, city=cid), "drive", cid, box.id)
                self.door[bid] = d
                self.door_side[bid] = o.side
                break

    def _finalize(self, box: _Box):
        for ln in box.hl + box.vl:
            for k, p in enumerate(ln.pos):
                if len(p) < 2 or box.uf.find(ln.uf[k]) != box.main:
                    continue
                prev = None
                fac = box.pref.get((ln.horiz, ln.c, k), LANE_OFF)
                pv = None
                for v in p:
                    n = self._node(v, ln.c, city=box.city) if ln.horiz else self._node(ln.c, v, city=box.city)
                    if prev is not None:
                        sg = self._seg(prev, n, box.level, box.city, box.id)
                        self.sfac[sg] = min(self.sfac.get(sg, fac), fac)
                        self.sline[sg] = ((ln.horiz, ln.c, k), pv, v)
                    prev, pv = n, v
        box.hl = box.vl = []
        box.stubs = []

    def _terminals(self, box: _Box, kids: list[str], own: list[str]) -> list[int]:
        """Nodes every plan of an area's lanes reaches: its own entrances, its child areas' entrances, its doors."""
        adj = self.adj.get(box.id, {})
        ts = [n for a in [box.id, *kids] for n in self.entrances.get(a, [])] + [self.door.get(b) for b in own]
        return sorted({t for t in ts if t is not None and t in adj})

    def _plan_lanes(self, box: _Box, kids: list[str], own: list[str]):
        """Keep of the box's lane grid a tree reaching its terminals (`_terminals`): Takahashi-Matsuyama on the grid
        from the busiest entrance, each lane costing its length x the factor of its line (`_streets`: streets and spine
        1, ring LANE_RING, other lines LANE_OFF) plus TURN per right-angle turn, so the tree runs along the planned
        streets, straight. Then the shortcuts its trips need (`_shortcuts`)."""
        adj = self.adj.get(box.id)
        terms = self._terminals(box, kids, own)
        if not adj or not terms:
            return
        mine = [n for n in self.entrances.get(box.id, []) if n in adj]
        keep = self._join_up(adj, set(), mine[:1] or terms[:1], terms)
        self._shortcuts(box, adj, keep)
        self._restrict(box.id, keep)

    def _join_up(self, adj, keep: set[int], start: list[int], terms: list[int]) -> set[int]:
        """`keep` grown to one connected network over all the terminals, each time by the cheapest link."""
        net: dict[int, list[int]] = {}
        for s in keep:
            net.setdefault(self.sa[s], []).append(self.sb[s])
            net.setdefault(self.sb[s], []).append(self.sa[s])
        tree: set[int] = set()

        def grow(nodes):
            stack = [n for n in nodes if n not in tree]
            tree.update(stack)
            while stack:
                for m in net.get(stack.pop(), ()):
                    if m not in tree:
                        tree.add(m)
                        stack.append(m)

        grow(start)
        left = (set(terms) | set(net)) - tree
        while left:
            hit = self._tree_link(adj, tree, left)
            if hit is None:
                break
            keep.update(hit[1])
            grow(hit[0])
            left -= tree
        return keep

    def _restrict(self, box: str, keep: set[int]):
        adj = {n: [(m, x) for m, x in nb if x in keep] for n, nb in self.adj[box].items()}
        self.adj[box] = {n: nb for n, nb in adj.items() if nb}

    def _shortcuts(self, box: _Box, adj, keep: set[int]):
        """Lanes added to the tree for the trips between child areas and entrances, the busiest first: a trip longer
        than LANE_DIRECT x its shortest way over the grid (+ LANE_SLACK) gets the path that shares most with the lanes
        already kept and is within that bound. A lane beside another one closer than STREET_GAP costs BESIDE times."""
        def node(e):
            return e[1] if e[0] == "node" else self.door.get(e[1])

        todo = [(a[0] != b[0], w, node(a), node(b)) for a, b, w in box.trips if "node" in (a[0], b[0])]
        todo = sorted((d, -w, min(a, b), max(a, b)) for d, w, a, b in todo if a in adj and b in adj and a != b)
        grid: dict[int, tuple] = {}              # node -> its shortest ways over the whole grid, over the kept lanes
        kept: dict[int, tuple] = {}
        for door, _w, a, b in todo:
            if self.kind[a] == "door":
                a, b = b, a
            if a not in grid:
                grid[a] = self._reach(adj, a, None)
            best = grid[a][0].get(b)
            if best is None:
                continue
            limit = DOOR_DIRECT * best + DOOR_SLACK if door else LANE_DIRECT * best + LANE_SLACK
            if a not in kept:
                kept[a] = self._reach(adj, a, keep)
            now = kept[a][0].get(b, math.inf)
            if now <= limit + EPS:
                continue
            got = None
            for reuse in roads_mod.REUSE_STEPS:
                hit = self._tree_link(adj, {a}, {b}, keep, reuse)
                if hit is None:
                    break
                ln = sum(self.slen[s] for s in hit[1])
                if got is None or ln < got[0] - EPS:
                    got = (ln, hit[1])
                if ln <= limit + EPS:
                    break
            if got is None or got[0] > limit + EPS:
                segs, n = [], b
                while n != a:
                    n, s = grid[a][1][n]
                    segs.append(s)
                got = (best, segs)
            if got[0] < now - EPS:
                keep.update(got[1])
                kept.clear()

    def _reach(self, adj, src: int, over: set[int] | None) -> tuple[dict[int, float], dict[int, tuple[int, int]]]:
        """Shortest ways from a node over the given segments (None: all of `adj`): lengths and predecessors."""
        dist, prev = {src: 0.0}, {}
        heap = [(0.0, src)]
        while heap:
            d, n = heapq.heappop(heap)
            if d > dist[n] + EPS:
                continue
            for m, s in adj.get(n, ()):
                if over is not None and s not in over:
                    continue
                nd = d + self.slen[s]
                if nd < dist.get(m, math.inf) - EPS:
                    dist[m] = nd
                    prev[m] = (n, s)
                    heapq.heappush(heap, (nd, m))
        return dist, prev

    def _beside(self, s: int, keep: set[int]) -> bool:
        """A lane runs beside another kept lane, on another line closer than STREET_GAP."""
        (key, lo, hi) = self.sline[s]
        for t in keep:
            got = self.sline.get(t)
            if got is not None and got[0][0] == key[0] and 0.0 < abs(got[0][1] - key[1]) < STREET_GAP and \
                    min(hi, got[2]) - max(lo, got[1]) > 1.0:
                return True
        return False

    def _tree_link(self, adj, tree: set[int], goal: set[int], keep: set[int] | None = None, reuse: float = 1.0):
        """Cheapest path (length x the factor of the line + turn costs) from any tree node to any goal node: (nodes,
        segments). With `keep` a kept lane costs `reuse` times its length, a lane beside a kept one BESIDE times."""
        beside: dict[int, bool] = {}
        dist = {n: 0.0 for n in tree}
        prev: dict[int, tuple[int, int]] = {}
        heap = [(0.0, n) for n in sorted(tree)]
        heapq.heapify(heap)
        done = set()
        while heap:
            d, n = heapq.heappop(heap)
            if n in done:
                continue
            done.add(n)
            if n in goal:
                nodes, segs = [n], []
                while n in prev:
                    n, sg = prev[n]
                    nodes.append(n)
                    segs.append(sg)
                return nodes, segs
            din = self._dir_in(prev[n][1], n) if n in prev else None
            for m, sg in adj.get(n, ()):
                if m in done:
                    continue
                turn = 0.0
                if din is not None:
                    dout = self._dir_out(sg, n)
                    turn = TURN * (1.0 - (din[0] * dout[0] + din[1] * dout[1]))
                fac = self.sfac.get(sg, 1.0)
                if keep is not None:
                    if sg in keep:
                        fac = reuse
                    elif sg in self.sline:
                        if sg not in beside:
                            beside[sg] = self._beside(sg, keep)
                        if beside[sg]:
                            fac = max(fac, BESIDE)
                nd = d + self.slen[sg] * fac + turn
                if nd < dist.get(m, math.inf) - EPS:
                    dist[m] = nd
                    prev[m] = (n, sg)
                    heapq.heappush(heap, (nd, m))
        return None

    # ----------------------------------------------------------------------------------------------- routing
    def _dir_out(self, s: int, n: int) -> tuple[float, float]:
        """Travel direction leaving node n along segment s."""
        return self.sdir[s][n != self.sa[s]]

    def _dir_in(self, s: int, n: int) -> tuple[float, float]:
        """Travel direction arriving at node n along segment s."""
        x, z = self.sdir[s][n == self.sb[s]]
        return -x, -z

    def _sssp(self, box: str, src: int):
        key = (box, src)
        got = self._sp.get(key)
        if got is not None:
            return got
        adj = self.adj.get(box, {})
        dist = {(src, -1): 0.0}
        prev: dict[tuple[int, int], tuple[int, int, int]] = {}
        first: dict[int, tuple[int, int]] = {}
        cost: dict[int, float] = {}
        heap = [(0.0, src, -1)]
        sa, sdir, slen, inf = self.sa, self.sdir, self.slen, math.inf
        while heap:
            d, n, sin = heapq.heappop(heap)
            if d > dist.get((n, sin), inf) + EPS:
                continue
            if n not in first:
                first[n] = (n, sin)
                cost[n] = d
            back = sdir[sin][n != sa[sin]] if sin >= 0 else None      # where it came from
            for nb, s in adj.get(n, ()):
                if s == sin:
                    continue
                nd = d + slen[s]
                if back is not None:
                    out = sdir[s][n != sa[s]]
                    c = -back[0] * out[0] - back[1] * out[1]
                    nd += TURN * (1.0 - c) + (HAIRPIN if c < -0.5 else 0.0)
                nd = round(nd, 4)
                st = (nb, s)
                if nd < dist.get(st, inf) - EPS:
                    dist[st] = nd
                    prev[st] = (n, sin, s)
                    heapq.heappush(heap, (nd, nb, s))
        got = (first, prev, cost)
        self._sp[key] = got
        return got

    def _leg(self, box: str, a: int, b: int) -> Path | None:
        """Shortest path inside one box; the same path both ways (`_order`)."""
        if a == b:
            return Path([a], [])
        if self._order(a) > self._order(b):
            p = self._leg(box, b, a)
            return Path(p.nodes[::-1], p.segs[::-1]) if p is not None else None
        first, prev, _cost = self._sssp(box, a)
        st = first.get(b)
        if st is None:
            return None
        nodes, segs = [b], []
        while st[0] != a or st[1] != -1:
            n, sin, s = prev[st]
            nodes.append(n)
            segs.append(s)
            st = (n, sin)
        nodes.reverse()
        segs.reverse()
        return Path(nodes, segs)

    def _cost(self, box: str, a: int, b: int) -> float:
        """Cost of `_leg` (length and turns); inf without a path."""
        if a == b:
            return 0.0
        if self._order(a) > self._order(b):
            a, b = b, a
        return self._sssp(box, a)[2].get(b, math.inf)

    def _order(self, n: int) -> tuple[bool, int]:
        """The end a leg is computed from comes first: an entrance rather than a door (one search serves every door),
        then the lower node index."""
        return self.kind[n] == "door", n

    def _chain(self, box: str) -> list[str]:
        out = [box]
        while self.boxes[out[-1]].parent is not None:
            out.append(self.boxes[out[-1]].parent)
        return out

    def port(self, kind: str, ref) -> tuple[list[int], str, str] | None:
        """(nodes, home box, city) of a door ('building'), an area seen from its parent ('area': its entrances), the gate
        node of a bridge ('gate': bridge id), the far end of a bridge ('head': bridge id), a ferry landing ('landing':
        (ferry key, city id)) or a resource ('resource': resource id)."""
        if kind == "building":
            n = self.door.get(ref)
            return ([n], self.buildings[ref][1], self.buildings[ref][0]) if n is not None else None
        if kind == "area":
            ns = self.entrances.get(ref)
            return (ns, self.boxes[ref].parent, self.boxes[ref].city) if ns else None
        if kind == "gate":
            n = self.gate_node.get(ref)
        elif kind == "head":
            n = self.head_node.get(ref)
        elif kind == "landing":
            n = self.landing.get(ref)
        elif kind == "resource":
            n = self.resource.get(ref)
        else:
            n = None
        c = self.ncity[n] if n is not None else None
        return ([n], c, c) if c is not None else None

    def _within(self, a, b) -> Path | None:
        """Path between two ports of the same island: from the first one's box up to the lowest common box and down to
        the second, through the entrances that make the whole way cheapest (a shortest path over the layers of
        entrances). A leg never leaves its box, so nothing drives through an area that holds neither end. The same
        path both ways."""
        if (b[0], b[1]) < (a[0], a[1]):
            p = self._within(b, a)
            return Path(p.nodes[::-1], p.segs[::-1]) if p is not None else None
        (na, ha, _), (nb, hb, _) = a, b
        cb = set(self._chain(hb))
        lca = next(c for c in self._chain(ha) if c in cb)
        up, down = self._climb(tuple(na), ha, lca), self._climb(tuple(nb), hb, lca)
        best = min(((round(du + self._cost(lca, m, n) + dn, 4), m, n) for m, (du, _p) in up[-1][1].items()
                    for n, (dn, _q) in down[-1][1].items()), default=None)
        if best is None or best[0] == math.inf:
            return None
        _c, m, n = best
        legs = []
        cur = m
        for (box, _l), (_b, lay) in zip(reversed(up[:-1]), reversed(up[1:])):
            legs.append((box, lay[cur][1], cur))
            cur = lay[cur][1]
        legs = legs[::-1] + [(lca, m, n)]
        cur = n
        for (box, _l), (_b, lay) in zip(reversed(down[:-1]), reversed(down[1:])):
            legs.append((box, cur, lay[cur][1]))
            cur = lay[cur][1]
        return self._join([self._leg(*x) for x in legs])

    def _climb(self, nodes: tuple[int, ...], home: str, top: str) -> list[tuple[str, dict]]:
        """From the nodes of a port up to the box `top`: per box passed (box, {node it is entered at: (cost of the way so
        far, node before)}), the last one being `top`. Kept: every way of a port in this direction starts so."""
        key = (nodes, home, top)
        got = self._climbs.get(key)
        if got is None:
            got = [(home, {n: (0.0, None) for n in nodes})]
            box = home
            while box != top:
                lay = got[-1][1]
                nxt = {}
                for n in self.entrances.get(box, ()):
                    c, m = min(((round(d + self._cost(box, m, n), 4), m) for m, (d, _p) in lay.items()), default=(math.inf, -1))
                    if c < math.inf:
                        nxt[n] = (c, m)
                box = self.boxes[box].parent
                got.append((box, nxt))
            self._climbs[key] = got
        return got

    @staticmethod
    def _join(parts: list[Path | None]) -> Path | None:
        if any(p is None for p in parts):
            return None
        nodes, segs = [], []
        for p in parts:
            nodes += p.nodes[1:] if nodes and nodes[-1] == p.nodes[0] else p.nodes
            segs += p.segs
        return Path(nodes, segs)

    def _water(self, s: int, frm: int) -> Path:
        return Path([frm, self.sb[s] if self.sa[s] == frm else self.sa[s]], [s])

    def path(self, a: tuple[str, str], b: tuple[str, str], via: str | None = None) -> Path | None:
        """Shortest network path between two ports, (kind, ref) as in `port`; `via` = a bridge id the path crosses
        (a route: caller's door -> bridgehead -> bridge -> gate node -> handler's door)."""
        key = (a, b, via)
        with self.lock:
            if key in self._paths:
                return self._paths[key]
            res = self._path(a, b, via)
            self._paths[key] = res
            return res

    def _path(self, a, b, via):
        pa, pb = self.port(*a), self.port(*b)
        if pa is None or pb is None:
            return None
        if via is not None:
            pg = self.port("gate", via)
            if pg is None:
                return None
            if pa[2] == pg[2]:
                return self._join([self._within(pa, pg), self._within(pg, pb) if pb[2] == pg[2] else None])
            ph = self.port("head", via)
            if ph is not None and ph[2] == pa[2] and pb[2] == pg[2]:
                return self._join([self._within(pa, ph), self._water(self.bridge_seg[via], ph[0][0]),
                                   self._within(pg, pb)])
            fk = self.ferry_of.get(frozenset((pa[2], pg[2])))
            if fk is None:
                return None
            la, lb = self.port("landing", (fk, pa[2])), self.port("landing", (fk, pg[2]))
            return self._join([self._within(pa, la), self._water(self.ferry_seg[fk], la[0][0]), self._within(lb, pg),
                               self._within(pg, pb)])
        if pa[2] == pb[2]:
            return self._within(pa, pb)
        fk = self.ferry_of.get(frozenset((pa[2], pb[2])))
        if fk is None:
            return None
        la, lb = self.port("landing", (fk, pa[2])), self.port("landing", (fk, pb[2]))
        if la is None or lb is None:
            return None
        return self._join([self._within(pa, la), self._water(self.ferry_seg[fk], la[0][0]), self._within(lb, pb)])

    def shown_path(self, a: tuple[str, str], b: tuple[str, str], seg_of: dict[int, str]) -> Path | None:
        """Path between two ports over the segments the world shows (`seg_of` of `emit`): the planned path when the
        world already shows all of it, else the shortest path over the shown segments only (for a plan of a PR whose
        dependency has no flow yet). None when the shown network does not join the two ports."""
        p = self.path(a, b)
        if p is not None and all(s in seg_of for s in p.segs):
            return p
        pa, pb = self.port(*a), self.port(*b)
        if pa is None or pb is None:
            return None
        with self.lock:
            adj = getattr(self, "_shown_adj", None)
            if adj is None or self._shown_for is not seg_of:
                adj = {}
                for s in sorted(seg_of):
                    adj.setdefault(self.sa[s], []).append((self.sb[s], s))
                    adj.setdefault(self.sb[s], []).append((self.sa[s], s))
                self._shown_adj, self._shown_for = adj, seg_of
        mine = set(self._chain(pa[1])) | set(self._chain(pb[1]))         # no way through an area holding neither end
        goal = set(pb[0])
        dist, prev = {n: 0.0 for n in pa[0]}, {}
        heap = [(0.0, n) for n in sorted(pa[0])]
        dst = None
        while heap:
            d, n = heapq.heappop(heap)
            if n in goal:
                dst = n
                break
            if d > dist[n] + EPS:
                continue
            for m, s in adj.get(n, ()):
                nd = d + self.slen[s]
                if self.sbox[s] in self.areas and self.sbox[s] not in mine:
                    continue
                if nd < dist.get(m, math.inf) - EPS:
                    dist[m] = nd
                    prev[m] = (n, s)
                    heapq.heappush(heap, (nd, m))
        if dst is None:
            return None
        nodes, segs, n = [dst], [], dst
        while n in prev:
            n, s = prev[n]
            nodes.append(n)
            segs.append(s)
        return Path(nodes[::-1], segs[::-1])

    def ferry_path(self, ca: str, cb: str) -> Path | None:
        fk = self.ferry_of.get(frozenset((ca, cb)))
        if fk is None:
            return None
        return self._water(self.ferry_seg[fk], self.landing[(fk, ca)])

    def bridge_path(self, bid: str) -> Path | None:
        s = self.bridge_seg.get(bid)
        if s is None:
            return None
        return Path([self.sa[s], self.sb[s]], [s])

    # ------------------------------------------------------------------------------------------------ output
    def settle(self, requests: list[tuple]):
        """Take away what nobody uses once the ways of `requests` ([(port, port, bridge id or None)]) are known: an
        entrance no way passes (an area without any keeps its busiest one) with its stubs, and every avenue and lane
        that carries nothing, except what joins the terminals (doors, entrances, gates, landings, resources) of a box
        to the rest. Avenues are laid again without the lost branches (`_thin`), which may shift a way a little, so the
        ways are checked once more."""
        kids, own = self._families()
        for _ in range(SETTLE_ROUNDS):
            load, busy = set(), set()
            for r in requests:
                p = self.path(*r)
                if p is not None:
                    load.update(p.segs)
                    busy.update(p.nodes)
            gone = set()
            for aid, ns in self.entrances.items():
                left = [n for n in ns if n in busy] or ns[:1]
                gone.update(set(ns) - set(left))
                self.entrances[aid] = left
            for n in gone:
                self.kind[n], self.ref[n] = "junction", None
            cut, moved = set(), set()          # boxes that lost roads, islands laid again
            for bid, box in self.boxes.items():
                adj = self.adj.get(bid)
                if not adj:
                    continue
                every = {s for nb in adj.values() for _m, s in nb}
                terms = set(self._terminals(box, kids.get(bid, []), own.get(bid, [])))
                if not box.graph:
                    start = [self.sa[min(every & load)]] if every & load else sorted(terms)[:1]
                    keep = self._join_up(adj, every & load, start, sorted(terms))
                    if keep != every:
                        self._restrict(bid, keep)
                        cut.add(bid)
                    continue
                terms |= {n for d in (self.gate_node, self.head_node, self.landing, self.resource) for n in d.values()
                          if n in adj and self.ncity[n] == bid}
                apart = self._apart(bid, adj, every & load)
                main = (every & load) - apart
                start = [self.sa[min(main)]] if main else sorted(terms)[:1]
                keep = self._join_up(adj, main, start, sorted(terms - self._ends_of(apart))) | apart
                if keep != every:
                    self._thin(bid, keep)
                    moved.add(bid)
            # a way stays the best one when only roads it does not use go; the ways over an avenue laid again may not
            with self.lock:
                self._sp = {k: v for k, v in self._sp.items() if k[0] not in cut and k[0] not in moved}
                self._climbs = {}
                if moved:
                    self._paths = {k: p for k, p in self._paths.items()
                                   if p is None or not any(self.sbox[s] in moved for s in p.segs)}
            if not (gone or moved):
                break

    def _ends_of(self, segs: set[int]) -> set[int]:
        return {n for s in segs for n in (self.sa[s], self.sb[s])}

    def _apart(self, cid: str, adj, keep: set[int]) -> set[int]:
        """Planned roads of a box that may stay apart from the rest: a group of roads in use that reaches no resource and
        only areas which another entrance joins to the main group (the one with most areas); a group with an entrance
        of the box itself only when the main group has one too."""
        area_at = {n: aid for aid, ns in self.entrances.items() for n in ns if self.boxes[aid].parent == cid}
        fixed, mine = set(self.resource.values()), set(self.entrances.get(cid, []))
        groups, seen = [], set()
        nb: dict[int, list[tuple[int, int]]] = {n: [(m, s) for m, s in v if s in keep] for n, v in adj.items()}
        for n0 in sorted(nb):
            if n0 in seen or not nb[n0]:
                continue
            seen.add(n0)
            stack, nodes, segs = [n0], [], set()
            while stack:
                n = stack.pop()
                nodes.append(n)
                for m, s in nb[n]:
                    segs.add(s)
                    if m not in seen:
                        seen.add(m)
                        stack.append(m)
            groups.append(({area_at[n] for n in nodes if n in area_at}, bool(fixed & set(nodes)), segs,
                           bool(mine & set(nodes))))
        groups.sort(key=lambda g: (-len(g[0]), min(g[2])))
        return {s for areas, res, segs, out in groups[1:] if areas and not res and areas <= groups[0][0] and
                (not out or groups[0][3]) for s in segs}

    def skeleton(self) -> set[int]:
        """Segments shown even where nothing drives: the whole planned network (every road, bridge, pier and ferry,
        every lane and drive an estate needs so that all its buildings can be reached)."""
        return {s for adj in self.adj.values() for nb in adj.values() for _m, s in nb}

    def emit(self, used: set[int], load_routes: dict[int, int], load_imports: dict[int, int],
             keep_nodes: set[int]) -> tuple[dict, dict[int, str], dict[int, str]]:
        """World `network` for the given fine segments; returns (network, fine segment -> segment id,
        node -> node id). Chains through plain degree-two junctions with equal load and level become one segment."""
        used = {s for s in used if s >= 0}
        inc: dict[int, list[int]] = {}
        for s in sorted(used):
            inc.setdefault(self.sa[s], []).append(s)
            inc.setdefault(self.sb[s], []).append(s)

        def sig(s):
            return (self.slevel[s], self.scity[s], load_routes.get(s, 0), load_imports.get(s, 0), self.sbox[s])

        def through(n):
            ss = inc.get(n, [])
            return (len(ss) == 2 and self.kind[n] == "junction" and n not in keep_nodes and
                    sig(ss[0]) == sig(ss[1]) and self.slevel[ss[0]] not in ("bridge", "ferry"))

        node_id: dict[int, str] = {}

        def nid(n):
            if n not in node_id:
                x, z = self.xy[n]
                node_id[n] = "n-" + short_hash(f"{x:.3f},{z:.3f}", 10)
            return node_id[n]

        seg_of: dict[int, str] = {}
        self.wseg: dict[str, tuple[int, int, list[list[float]]]] = {}
        segments, seen = [], set()
        for s in sorted(used, key=lambda s: (self.xy[self.sa[s]], self.xy[self.sb[s]], s)):
            if s in seen:
                continue
            seen.add(s)
            # walk both ways through pass-through junctions
            left, right = [], []
            for end, acc in ((self.sa[s], left), (self.sb[s], right)):
                cur_n, cur_s = end, s
                while through(cur_n):
                    nxt = next(t for t in inc[cur_n] if t != cur_s)
                    if nxt in seen:
                        break
                    seen.add(nxt)
                    acc.append((nxt, cur_n))
                    cur_s = nxt
                    cur_n = self.sb[nxt] if self.sa[nxt] == cur_n else self.sa[nxt]
            # oriented chain from the far end of `left` through s to the far end of `right`
            chain: list[tuple[int, int]] = []         # (segment, start node)
            for t, joint in reversed(left):
                start = self.sb[t] if self.sa[t] == joint else self.sa[t]
                chain.append((t, start))
            chain.append((s, self.sa[s]))
            for t, joint in right:
                chain.append((t, joint))
            pts: list[tuple[float, float]] = []
            joints = []
            for t, start in chain:
                sp = self.spts[t] if self.sa[t] == start else self.spts[t][::-1]
                if pts:
                    joints.append(len(pts) - 1)
                    pts += sp[1:]
                else:
                    pts = list(sp)
            a_f = chain[0][1]
            last_t, last_start = chain[-1]
            b_f = self.sb[last_t] if self.sa[last_t] == last_start else self.sa[last_t]
            if joints:
                pts = self._round_joints(pts, joints, self.slevel[s], self.sbox[s],
                                         [self.xy[n] for n in (a_f, b_f) if self.kind[n] != "junction"])
            if self.xy[a_f] > self.xy[b_f]:
                a_f, b_f = b_f, a_f
                pts = pts[::-1]
            mid = pts[len(pts) // 2]
            (ax, az), (bx, bz) = self.xy[a_f], self.xy[b_f]
            sid = "s-" + short_hash(f"{ax:.3f},{az:.3f},{bx:.3f},{bz:.3f},{mid[0]:.2f},{mid[1]:.2f}", 10)
            for t, _st in chain:
                seg_of[t] = sid
            lv, city, lr, li, box = sig(s)
            out_pts = [[round(x, 2), round(z, 2)] for x, z in pts]
            out_pts[0] = [round(ax, 2), round(az, 2)]
            out_pts[-1] = [round(bx, 2), round(bz, 2)]
            dedup = [out_pts[0]]                      # drop points closer than 0.3 to the previous (not the end)
            for p in out_pts[1:-1]:
                if math.hypot(p[0] - dedup[-1][0], p[1] - dedup[-1][1]) >= 0.3:
                    dedup.append(p)
            if len(dedup) > 1 and math.hypot(out_pts[-1][0] - dedup[-1][0], out_pts[-1][1] - dedup[-1][1]) < 0.3:
                dedup.pop()
            dedup.append(out_pts[-1])
            k = 1                                     # and nearly straight joints next to a short leg (< 1 m)
            while k < len(dedup) - 1:
                (px, pz), (qx, qz), (rx, rz) = dedup[k - 1], dedup[k], dedup[k + 1]
                l1, l2 = math.hypot(qx - px, qz - pz), math.hypot(rx - qx, rz - qz)
                cos = ((qx - px) * (rx - qx) + (qz - pz) * (rz - qz)) / max(l1 * l2, 1e-9)
                if min(l1, l2) < 1.0 and cos > math.cos(math.radians(12)):
                    trial = dedup[:k] + dedup[k + 1:]
                    tight = [roads_mod._kink_radius(trial, m) for m in (k - 1, k) if 0 < m < len(trial) - 1]
                    if all(r >= roads_mod.RULES[lv].fillet_min for r in tight) if box in self.ground else \
                            box not in self.boxes or all(self._off(o, px, pz, rx, rz) for o, _r in self.boxes[box].obstacles):
                        dedup = trial
                        continue
                k += 1
            if len(dedup) < 2:
                dedup = [out_pts[0], out_pts[-1]]
            self.wseg[sid] = (a_f, b_f, dedup)
            segments.append({"id": sid, "a": nid(a_f), "b": nid(b_f), "level": lv, "cityId": city,
                             "areaId": self.core_of.get(box, box) if box in self.areas else None, "points": dedup, "routes": lr, "imports": li})
        nodes_used = set(node_id)
        for n in keep_nodes:
            nid(n)
            nodes_used.add(n)
        nodes = []
        for n in sorted(nodes_used, key=lambda n: self.xy[n]):
            x, z = self.xy[n]
            nodes.append({"id": node_id[n], "x": round(x, 2), "z": round(z, 2), "kind": self.kind[n],
                          "cityId": self.ncity[n], "refId": self.ref[n]})
        return {"nodes": nodes, "segments": segments}, seg_of, node_id

    @staticmethod
    def _off(o: Rect, ax: float, az: float, bx: float, bz: float) -> bool:
        """A short piece keeps CLEAR from an obstacle, or comes no closer than its nearer end does (a stub, a drive)."""
        def dist(t):
            x, z = ax + (bx - ax) * t, az + (bz - az) * t
            return math.hypot(max(o.x - x, 0.0, x - o.x2), max(o.z - z, 0.0, z - o.z2))
        return all(dist(t) >= min(CLEAR, dist(0.0), dist(1.0)) - 0.011 for t in (0.25, 0.5, 0.75))

    def _round_joints(self, pts, joints, level, box, ports=()):
        """Fillet the corners where joined segments meet; near a port the road ends at (`ports`) it may come as close to
        the port's area as its stub does."""
        planned = box in self.ground
        if not planned:
            obs = [o for o, _r in self.boxes[box].obstacles] if box in self.boxes else []

            def ok(ax, az, bx, bz):
                for t in (0.0, 0.5, 1.0):
                    x, z = ax + (bx - ax) * t, az + (bz - az) * t
                    for o in obs:
                        if o.x - CLEAR + 1e-3 < x < o.x2 + CLEAR - 1e-3 and o.z - CLEAR + 1e-3 < z < o.z2 + CLEAR - 1e-3:
                            return False
                return True
            rmax, rmin = LANE_FILLET, 0.0
        else:
            fl, rl = self.ground[box], roads_mod.RULES[level]

            def ok(ax, az, bx, bz):
                for t in (0.0, 0.25, 0.5, 0.75, 1.0):
                    x, z = ax + (bx - ax) * t, az + (bz - az) * t
                    near = min((math.dist((x, z), p) for p in ports), default=math.inf)
                    need = min(rl.area_clear, 0.5 * near) if near < rl.stub + 2.0 else rl.area_clear
                    if fl.area_dist(x, z) < need:
                        return False
                return True
            rmax, rmin = rl.fillet_max, rl.fillet_min
        chord = rl.arc_chord if planned else roads_mod.AVENUE.arc_chord
        out = list(pts)
        for j in sorted(joints, reverse=True):
            if j <= 0 or j >= len(out) - 1:
                continue
            sub = out[j - 1:j + 2]
            (ax, az), (vx, vz), (bx, bz) = sub
            l1 = math.hypot(vx - ax, vz - az)
            l2 = math.hypot(bx - vx, bz - vz)
            # the neighbours may be arc points: use at most half of a short leg
            first = j - 1 == 0
            last = j + 1 == len(out) - 1
            th = roads_mod._turn(ax, az, vx, vz, bx, bz)
            if th < math.radians(2):
                continue
            t_avail = min(l1 * (1.0 if first else 0.5), l2 * (1.0 if last else 0.5))
            r = min(rmax, t_avail / math.tan(th / 2))
            arc = None
            while r > 0.3:
                arc = roads_mod._arc(ax, az, vx, vz, bx, bz, r, chord)
                if arc is None or all(ok(*p, *q) for p, q in zip(arc, arc[1:])):
                    break
                r *= 0.7
                arc = None
            if arc is None:
                if planned and th > math.radians(16):
                    self.sharp += 1
                continue
            if planned and r < rmin - 1e-6:
                self.sharp += 1
            out[j:j + 1] = arc
        if planned:
            out = roads_mod._relax(out, ok, rmin)
        return out

    def points(self, p: Path, seg_of: dict[int, str]) -> list[list[float]]:
        """Polyline of a path: the points of the world segments it rides, in travel order."""
        out: list[list[float]] = []
        cur_node = p.nodes[0] if p.nodes else None
        last = None
        for s in p.segs:
            sid = seg_of.get(s)
            nxt = self.sb[s] if self.sa[s] == cur_node else self.sa[s]
            if sid is None:                   # a piece the world does not show (use shown_path to avoid): the fine piece
                seq = [[round(x, 2), round(z, 2)] for x, z in (self.spts[s] if self.sa[s] == cur_node
                                                              else self.spts[s][::-1])]
                out += seq[1:] if out and out[-1] == seq[0] else seq
                last = None
            elif sid != last:
                a_f, b_f, pts = self.wseg[sid]
                seq = pts if cur_node == a_f else pts[::-1] if cur_node == b_f else None
                if seq is None:               # entered in the middle (should not happen): fall back to the fine piece
                    seq = [[round(x, 2), round(z, 2)] for x, z in (self.spts[s] if self.sa[s] == cur_node
                                                                  else self.spts[s][::-1])]
                out += seq[1:] if out and out[-1] == seq[0] else seq
                last = sid
            cur_node = nxt
        if not out and p.nodes:
            x, z = self.xy[p.nodes[0]]
            out = [[round(x, 2), round(z, 2)]]
        return out

    polyline = points

    @staticmethod
    def seg_ids(p: Path, seg_of: dict[int, str]) -> list[str]:
        out: list[str] = []
        for s in p.segs:
            sid = seg_of.get(s)
            if sid is not None and (not out or out[-1] != sid):
                out.append(sid)
        return out
