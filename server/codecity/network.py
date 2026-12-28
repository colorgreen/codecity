"""The planned road network (docs/contract.md, "Road network"), built once per world from the layout geometry.

Boxes. Every island and every area is a *box*: its own ground with obstacles. Boxes connect only through ports, so
a path between two ports climbs the box tree to their lowest common box and descends again; each leg is a shortest
path inside one box.

- Inside an area (lanes): the obstacles are its child areas and its own building footprints. The candidate lanes
  are the centre lines of the free ground: a ring at half the border gap inside the border and, for every obstacle
  side, the centre line of the gap to the nearest obstacle facing it; lines closer than LANE_MERGE are merged (ring
  lines win; else the middle, moved into the range that keeps CLEAR in every merged gap), every line is cut where it
  would come closer than CLEAR to an obstacle, nodes stand at every crossing, only the connected part holding most
  nodes is kept. On this grid the estate is planned like a town quarter (`_plan_streets`, `_streets`): the lots
  stand in rows facing each other (`placement`), so the fewest horizontal lines that every lot fronts become the
  streets (two facing rows share one, doors on the north or south side, a short straight drive), and the vertical
  line crossing most of them with the least way from their doors is the spine (in the middle, where the rows are
  split). An entrance stands at an end of the spine (or of the middle street) when that side faces its traffic. Of
  the grid only a tree reaching the area's terminals (its entrance, its child areas' entrances, its doors) is kept,
  Takahashi-Matsuyama from the entrance with turn costs where streets and spines cost their length, the ring
  LANE_RING and every other line LANE_OFF times it. A child area's entrance is a node on its border with a stub out
  to the parent's nearest line and a stub in to its own ring lane; a homestead's house is then set against its door's
  side (`homestead.arrange`).
- On an island (avenues): the districts' entrances face the traffic of the district (the weighted centre of its
  partners and bridges) and their stubs reach the free ground; the avenues between entrances, gate nodes,
  bridgeheads, ferry landings and resources (a node on the footprint's border facing its users) are planned by
  `roads.plan` (a Steiner tree on a clearance mesh plus the shortcuts the traffic pays for).
- On the water: bridges (gate node to bridgehead, or a pier into the river) and ferries (landing to landing).

Routing. Legs are Dijkstra searches over directed states (node, arriving segment) with a turn cost
TURN * (1 - cos of the turn angle), HAIRPIN more above 120 degrees and no reversal on the same segment; ties are
broken by node index; results are cached per (box, source). A route climbs from the caller's door to its island,
crosses its gate's bridge and descends from the gate node to the handler's door; an import between islands crosses
on its ferry.

Output. The world gets the avenues, bridges and ferries and the planned lanes and drives of every estate (so every
building is reachable). Chains of segments through plain junctions
of degree two with equal level and load are joined into one segment; their joints are rounded where cheap (lanes:
fillets up to LANE_FILLET keeping CLEAR from buildings; avenues: as `roads.fillet`). `Route.points` and the other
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
from .terrain import BridgeGeo, Field

CLEAR = 1.0          # contract: a road keeps at least 1 from a building footprint
LANE_MERGE = 3.0     # parallel lane lines of an area closer than this become one
LANE_FILLET = 1.5
TURN = 2.0           # cost of a right-angle turn, in metres of road
BRIDGE_STUB = 11.0   # straight approach of a bridge (and its gate) before it joins the avenues
LANE_RING = 1.4     # cost factor of a ring line (along the area's border) in the lane tree; streets and spine: 1
FRONT_SLACK = 2.0   # a street counts as a lot's frontage when its drive is at most this longer than the shortest
STREET_GAP = 8.0    # two parallel streets closer than this read as a doubled street: avoided where the plan can
LANE_OFF = 3.0      # cost factor of any other lane line (a gap between two lots that is no street)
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
    obstacles: list[tuple[Rect, str]] = field(default_factory=list)
    hl: list[_Line] = field(default_factory=list)
    vl: list[_Line] = field(default_factory=list)
    uf: _UF = field(default_factory=_UF)
    main: int = -1
    stubs: list[tuple[float, float, float, float]] = field(default_factory=list)
    pref: dict[tuple[bool, float, int], float] = field(default_factory=dict)   # line key -> cost factor of the tree
    plan: dict = field(default_factory=dict)    # the street plan of its own lots (`_plan_streets`)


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


def _cluster(vals: list[tuple[float, bool, float, float]], lo: float, hi: float, merge: float) -> list[float]:
    """Merge values closer than `merge`: a fixed (ring) value wins, else the middle of the group moved into the
    range every member allows (value, fixed, lowest, highest), when there is one, so the merged line still passes
    through every gap it stands for."""
    vals = sorted(vals)
    out, grp = [], []

    def flush():
        if not grp:
            return
        fixed = [v for v, f, _l, _h in grp if f]
        if fixed:
            out.append(fixed[0])
            return
        mid = (grp[0][0] + grp[-1][0]) / 2
        a, b = max(g[2] for g in grp), min(g[3] for g in grp)
        out.append(min(max(mid, a), b) if a <= b + EPS else mid)

    for v in vals:
        if grp and v[0] - grp[0][0] > merge:
            flush()
            grp = []
        grp.append(v)
    flush()
    return sorted({round(v, 4) for v in out if lo - EPS <= v <= hi + EPS})


def _plen(pts) -> float:
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))


def _unit(ax, az, bx, bz):
    ln = math.hypot(bx - ax, bz - az)
    if ln < EPS:
        return (0.0, 0.0)
    return ((bx - ax) / ln, (bz - az) / ln)


class Network:
    """Road graph of one world. `areas`: {area id: (city id, parent id, rect)}; `buildings`: {building id: (city id,
    area id, footprint rect)}; `fields`: {city id: coast field}; `targets`: {district id: (x, z)} the point its
    entrance should face; `bridges`, `ferries`; `demands`: {city id: [(port key, port key, weight)]} with port keys
    'a:<area id>', 'g:<bridge id>' (gate node), 'h:<bridge id>' (bridgehead), 'f:<ferry key>' (landing)."""

    def __init__(self, cities: list[str], areas: dict[str, tuple[str, str | None, Rect]],
                 buildings: dict[str, tuple[str, str, Rect]], fields: dict[str, Field],
                 targets: dict[str, tuple[float, float]], bridges: list[BridgeIn], ferries: list[FerryIn],
                 demands: dict[str, list[tuple[str, str, float]]], plan_cache: dict | None = None,
                 resources: list[tuple[str, str, Rect, tuple[float, float]]] | None = None,
                 houses: dict[str, float] | None = None):
        self.lock = threading.RLock()
        self.cities, self.areas, self.buildings, self.fields = cities, areas, buildings, fields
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
        self._seg_index: dict[tuple, int] = {}
        self.adj: dict[str, dict[int, list[tuple[int, int]]]] = {}
        self.boxes: dict[str, _Box] = {}
        self.entrance: dict[str, int] = {}
        self.door: dict[str, int] = {}
        self.door_side: dict[str, str] = {}        # building id -> side of its footprint with the door (N, S, W, E)
        self.gate_node: dict[str, int] = {}        # bridge id -> gate node (backend end)
        self.head_node: dict[str, int] = {}        # bridge id -> far end
        self.bridge_seg: dict[str, int] = {}
        self.landing: dict[tuple[str, str], int] = {}   # (ferry key, city) -> node
        self.ferry_seg: dict[str, int] = {}
        self.ferry_of: dict[frozenset, str] = {}
        self.resource: dict[str, int] = {}        # resource id -> its node (on its footprint's border)
        self.resources = resources or []
        self.unattached: list[str] = []
        self.sharp = 0
        self._sp: dict[tuple[str, int], tuple[dict, dict]] = {}
        self._paths: dict[tuple, Path | None] = {}
        self.plan_cache = plan_cache if plan_cache is not None else {}
        self.sfac: dict[int, float] = {}          # lane segment -> cost factor of its line in the lane tree
        self.sline: dict[int, tuple] = {}          # lane segment -> (line key, from, to along the line)
        self.houses = houses or {}                 # building id -> house edge of a homestead with annexes
        self.spine_x: dict[str, float] = {}       # area id -> x of the lane line its spine will most likely take
        self.street_z: dict[str, float] = {}      # area id -> z of its street nearest the middle (`_spine_hint`)
        self._build(targets, bridges, ferries, demands)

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
        adj = self.adj.setdefault(box, {})
        adj.setdefault(a, []).append((b, s))
        adj.setdefault(b, []).append((a, s))
        return s

    # ------------------------------------------------------------------------------------------------- build
    def _build(self, targets, bridges, ferries, demands):
        kids: dict[str, list[str]] = {}
        for aid, (cid, parent, _r) in self.areas.items():
            kids.setdefault(parent if parent in self.areas else cid, []).append(aid)
        own: dict[str, list[str]] = {}
        for bid, (_cid, aid, _r) in sorted(self.buildings.items()):
            own.setdefault(aid, []).append(bid)
        for cid in self.cities:
            self.boxes[cid] = _Box(cid, cid, Rect(0, 0, 0, 0), "avenue", 0.0, None)
        for aid, (cid, parent, r) in self.areas.items():
            b = _Box(aid, cid, r, "lane", BORDER_GAP / 2, parent if parent in self.areas else cid)
            b.obstacles = [(self.areas[a][2], a) for a in sorted(kids.get(aid, []))] + \
                [(self.buildings[x][2], x) for x in own.get(aid, [])]
            self.boxes[aid] = b
        for b in self.boxes.values():
            if b.level == "lane":
                self._lines(b)
                self._plan_streets(b, own.get(b.id, []))
        routers = {cid: roads_mod.Router(f) for cid, f in self.fields.items()}
        depth = {}
        for aid in self.areas:
            d, cur = 0, aid
            while self.boxes[cur].parent in self.areas:
                d += 1
                cur = self.boxes[cur].parent
            depth[aid] = d
        ports: dict[str, list[roads_mod.Port]] = {cid: [] for cid in self.cities}
        for aid in sorted(self.areas, key=lambda a: (depth[a], a)):
            if depth[aid] == 0:
                cid = self.areas[aid][0]
                p = self._district_entrance(aid, targets.get(aid), routers.get(cid))
                if p is not None:
                    ports[cid].append(p)
            else:
                self._entrance(aid)
        for b in self.boxes.values():
            if b.level == "lane":
                self._streets(b, own.get(b.id, []))
        self.unattached += [bid for bid in sorted(self.buildings) if bid not in self.door]
        for b in self.boxes.values():
            if b.level == "lane":
                self._finalize(b)
        for b in self.boxes.values():
            if b.level == "lane":
                self._prune(b, kids.get(b.id, []), own.get(b.id, []))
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
            self.ferry_seg[fe.key] = self._seg(na, nb, "ferry", None, WATER)
            self.ferry_of[frozenset((fe.a, fe.b))] = fe.key
            ux, uz = _unit(*fe.pb, *fe.pa)
            ports.setdefault(fe.a, []).append(roads_mod.Port(f"f:{fe.key}", *fe.pa, ux, uz, exempt=9.0))
            ports.setdefault(fe.b, []).append(roads_mod.Port(f"f:{fe.key}", *fe.pb, -ux, -uz, exempt=9.0))
        # resources: a port on the footprint's border facing its users
        for rid, cid, rect, tgt in sorted(self.resources, key=lambda r: r[0]):
            router = routers.get(cid)
            for side, x, z in self._side_order(rect, *tgt, ts=(0.5, 0.3, 0.7)):
                nx, nz = _SIDES[side]
                if router is not None and router.snap(x, z, nx, nz) is None:
                    continue
                self.resource[rid] = self._node(x, z, "resource", cid, rid)
                ports.setdefault(cid, []).append(roads_mod.Port("r:" + rid, x, z, nx, nz,
                                                                exempt=roads_mod.STUB + 2.0))
                break
            else:
                self.unattached.append(rid)
        # avenues
        for cid in self.cities:
            fl = self.fields.get(cid)
            if fl is None or not ports.get(cid):
                continue
            self._avenues(cid, fl, ports[cid], demands.get(cid, []))

    def _port_node(self, cid: str, key: str) -> int | None:
        kind, _, ref = key.partition(":")
        if kind == "a":
            return self.entrance.get(ref)
        if kind == "g":
            return self.gate_node.get(ref)
        if kind == "h":
            return self.head_node.get(ref)
        if kind == "f":
            return self.landing.get((ref, cid))
        if kind == "r":
            return self.resource.get(ref)
        return None

    def _avenues(self, cid: str, fl: Field, ports: list[roads_mod.Port], demands):
        sig = (fl.x0, fl.z0, fl.nx, fl.nz, tuple(fl.rects), tuple(fl.pieces),
               tuple((p.key, round(p.x, 3), round(p.z, 3), round(p.nx, 4), round(p.nz, 4)) for p in ports),
               tuple(sorted((a, b, round(w, 3)) for a, b, w in demands)))
        key = (cid, hash(sig))
        got = self.plan_cache.get(key)
        if got is None or got[0] != sig:
            pl = roads_mod.plan(fl, ports, demands)
            if len(self.plan_cache) > 16:
                self.plan_cache.pop(next(iter(self.plan_cache)))
            self.plan_cache[key] = (sig, pl)
        else:
            pl = got[1]
        self.sharp += pl.sharp
        self.unattached += [f"port:{k}" for k in pl.unreached]
        cell_node = {}
        for c, (x, z) in sorted(pl.nodes.items()):
            cell_node[c] = self._node(x, z, "junction", cid)
        for key, c, pts in pl.stubs:
            n = self._port_node(cid, key)
            if n is None or c not in cell_node:
                continue
            self._seg(n, cell_node[c], "avenue", cid, cid, [self.xy[n], pts[-1]])
        def end(k):
            return self._port_node(cid, k[2:]) if isinstance(k, str) else cell_node.get(k)

        for a, b, pts in pl.roads:
            na, nb = end(a), end(b)
            if na is not None and nb is not None:
                self._seg(na, nb, "avenue", cid, cid, pts)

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
        xv, zv = _cluster(xs, x_lo, x_hi, LANE_MERGE), _cluster(zs, z_lo, z_hi, LANE_MERGE)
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

    def _anchor(self, box_id: str) -> tuple[float, float] | None:
        n = self.entrance.get(box_id)
        if n is not None:
            return self.xy[n]
        if box_id in self.areas:
            r = self.boxes[box_id].rect
            return (r.x + r.w / 2, r.z + r.d / 2)
        return None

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

    def _district_entrance(self, aid: str, target, router) -> roads_mod.Port | None:
        """Entrance of a district: the border point facing its traffic whose stub reaches the free ground (on that
        side, the end of the spine or of the middle street)."""
        box = self.boxes[aid]
        r = box.rect
        tgt = target or (r.x + r.w / 2, r.z - 1000.0)

        def ok(side, x, z):
            nx, nz = _SIDES[side]
            if router is not None and router.snap(x, z, nx, nz) is None:
                return False
            return bool(self._attach(box, x, z, _INV[side], None, False))

        got = self._pick(box, self._side_order(r, *tgt, ts=(0.5, 0.35, 0.65, 0.2, 0.8)), ok)
        if got is None:
            self.unattached.append(aid)
            return None
        side, x, z = got
        nx, nz = _SIDES[side]
        inn = self._attach(box, x, z, _INV[side], None, True)
        n = self._node(x, z, "entrance", box.city, aid)
        self._seg(n, self._node(*inn, city=box.city), "lane", box.city, aid)
        self.entrance[aid] = n
        return roads_mod.Port("a:" + aid, x, z, nx, nz, exempt=roads_mod.STUB + 2.0)

    def _entrance(self, aid: str):
        box = self.boxes[aid]
        parent = self.boxes[box.parent]
        r = box.rect
        anchor = self._anchor(parent.id) or (r.x + r.w / 2, r.z - 1000.0)

        def ok(side, x, z):
            return bool(self._attach(parent, x, z, side, aid, False)) and \
                bool(self._attach(box, x, z, _INV[side], None, False))

        got = self._pick(box, self._side_order(r, *anchor), ok)
        if got is None:
            self.unattached.append(aid)
            return
        side, x, z = got
        out = self._attach(parent, x, z, side, aid, True)
        inn = self._attach(box, x, z, _INV[side], None, True)
        n = self._node(x, z, "entrance", box.city, aid)
        self._seg(n, self._node(*out, city=box.city), parent.level, box.city, parent.id)
        self._seg(n, self._node(*inn, city=box.city), "lane", box.city, aid)
        self.entrance[aid] = n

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

    def _spine(self, box: _Box, entrance: tuple[float, float] | None):
        """The vertical line crossing most streets with the least way from their doors to it (and from the
        entrance): (-streets, cost, x, line key) or None."""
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
                if entrance is not None:
                    ex, ez = entrance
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
        n = self.entrance.get(box.id)
        best = self._spine(box, self.xy[n] if n is not None else (r.x + r.w / 2, r.z + r.d / 2))
        main = set(streets) | ({best[3]} if best else set())
        for ln in box.hl + box.vl:
            for i in range(len(ln.iv)):
                k = (ln.horiz, ln.c, i)
                box.pref[k] = 1.0 if k in main else LANE_RING if (ln.horiz, round(ln.c, 4)) in ring else LANE_OFF
        # build the doors: a door on a street (or the spine) first, the shortest drive; else the shortest drive
        for bid in sorted(own):
            order = sorted(opts[bid], key=lambda o: (o.key not in main, o.side not in "NS", o.drive, "NSWE".index(o.side)))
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

    def _prune(self, box: _Box, kids: list[str], own: list[str]):
        """Keep of the box's lane grid only a tree reaching its terminals (own entrance, child entrances, doors):
        Takahashi-Matsuyama on the grid from the entrance, each lane costing its length x the factor of its line
        (`_streets`: streets and spine 1, ring LANE_RING, other lines LANE_OFF) plus TURN per right-angle turn, so the
        tree runs along the planned streets, straight. No loops are closed: inside an estate every trip is short."""
        adj = self.adj.get(box.id)
        if not adj:
            return
        terms = [self.entrance.get(a) for a in kids] + [self.door.get(b) for b in own]
        terms = sorted({t for t in terms if t is not None and t in adj})
        root = self.entrance.get(box.id)
        if root not in adj:
            if not terms:
                return
            root = terms[0]
        keep: set[int] = set()
        tree = {root}
        left = set(terms) - tree
        while left:
            hit = self._tree_link(adj, tree, left)
            if hit is None:
                break
            nodes, segs = hit
            keep.update(segs)
            tree.update(nodes)
            left -= tree
        self.adj[box.id] = {n: [(m, x) for m, x in nb if x in keep] for n, nb in adj.items()}
        self.adj[box.id] = {n: nb for n, nb in self.adj[box.id].items() if nb}

    def _tree_link(self, adj, tree: set[int], goal: set[int]):
        """Cheapest path (length + turn costs) from any tree node to any goal node: (nodes, segments)."""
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
                nd = d + self.slen[sg] * self.sfac.get(sg, 1.0) + turn
                if nd < dist.get(m, math.inf) - EPS:
                    dist[m] = nd
                    prev[m] = (n, sg)
                    heapq.heappush(heap, (nd, m))
        return None

    # ----------------------------------------------------------------------------------------------- routing
    def _dir_out(self, s: int, n: int) -> tuple[float, float]:
        """Travel direction leaving node n along segment s."""
        pts = self.spts[s]
        if n == self.sa[s]:
            return _unit(*pts[0], *pts[1])
        return _unit(*pts[-1], *pts[-2])

    def _dir_in(self, s: int, n: int) -> tuple[float, float]:
        """Travel direction arriving at node n along segment s."""
        pts = self.spts[s]
        if n == self.sb[s]:
            return _unit(*pts[-2], *pts[-1])
        return _unit(*pts[1], *pts[0])

    def _sssp(self, box: str, src: int):
        key = (box, src)
        got = self._sp.get(key)
        if got is not None:
            return got
        adj = self.adj.get(box, {})
        dist = {(src, -1): 0.0}
        prev: dict[tuple[int, int], tuple[int, int, int]] = {}
        first: dict[int, tuple[int, int]] = {}
        heap = [(0.0, src, -1)]
        while heap:
            d, n, sin = heapq.heappop(heap)
            if d > dist.get((n, sin), math.inf) + EPS:
                continue
            if n not in first:
                first[n] = (n, sin)
            din = self._dir_in(sin, n) if sin >= 0 else None
            for nb, s in adj.get(n, ()):
                if s == sin:
                    continue
                turn = 0.0
                if din is not None:
                    dout = self._dir_out(s, n)
                    c = din[0] * dout[0] + din[1] * dout[1]
                    turn = TURN * (1.0 - c) + (HAIRPIN if c < -0.5 else 0.0)
                nd = round(d + self.slen[s] + turn, 4)
                st = (nb, s)
                if nd < dist.get(st, math.inf) - EPS:
                    dist[st] = nd
                    prev[st] = (n, sin, s)
                    heapq.heappush(heap, (nd, nb, s))
        got = (first, prev)
        self._sp[key] = got
        return got

    def _leg(self, box: str, a: int, b: int) -> Path | None:
        """Shortest path inside one box; the same path both ways (computed from the lower node index)."""
        if a == b:
            return Path([a], [])
        if a > b:
            p = self._leg(box, b, a)
            return Path(p.nodes[::-1], p.segs[::-1]) if p is not None else None
        first, prev = self._sssp(box, a)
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

    def _chain(self, box: str) -> list[str]:
        out = [box]
        while self.boxes[out[-1]].parent is not None:
            out.append(self.boxes[out[-1]].parent)
        return out

    def port(self, kind: str, ref) -> tuple[int, str, str] | None:
        """(node, home box, city) of a door ('building'), an area seen from its parent ('area'), the gate node of a
        bridge ('gate': bridge id), the far end of a bridge ('head': bridge id), a ferry landing ('landing':
        (ferry key, city id)) or a resource ('resource': resource id)."""
        if kind == "building":
            n = self.door.get(ref)
            return (n, self.buildings[ref][1], self.buildings[ref][0]) if n is not None else None
        if kind == "area":
            n = self.entrance.get(ref)
            return (n, self.boxes[ref].parent, self.boxes[ref].city) if n is not None else None
        if kind == "gate":
            n = self.gate_node.get(ref)
            return (n, self.ncity[n], self.ncity[n]) if n is not None else None
        if kind == "head":
            n = self.head_node.get(ref)
            c = self.ncity[n] if n is not None else None
            return (n, c, c) if c is not None else None
        if kind == "landing":
            n = self.landing.get(ref)
            return (n, ref[1], ref[1]) if n is not None else None
        if kind == "resource":
            n = self.resource.get(ref)
            return (n, self.ncity[n], self.ncity[n]) if n is not None else None
        return None

    def _within(self, a, b) -> Path | None:
        """Path between two ports of the same island."""
        (na, ha, _), (nb, hb, _) = a, b
        ca, cb = self._chain(ha), self._chain(hb)
        sb = set(cb)
        lca = next(c for c in ca if c in sb)
        legs, cur = [], na
        for c in ca[:ca.index(lca)]:
            t = self.entrance.get(c)
            if t is None:
                return None
            legs.append((c, cur, t))
            cur = t
        down = cb[:cb.index(lca)]
        for i in range(len(down), -1, -1):
            c = lca if i == len(down) else down[i]
            if i == len(down):
                t = self.entrance.get(down[-1]) if down else nb
            else:
                t = self.entrance.get(down[i - 1]) if i > 0 else nb
            if t is None:
                return None
            legs.append((c, cur, t))
            cur = t
        return self._join([self._leg(*l) for l in legs])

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
                return self._join([self._within(pa, ph), self._water(self.bridge_seg[via], ph[0]),
                                   self._within(pg, pb)])
            fk = self.ferry_of.get(frozenset((pa[2], pg[2])))
            if fk is None:
                return None
            la, lb = self.port("landing", (fk, pa[2])), self.port("landing", (fk, pg[2]))
            return self._join([self._within(pa, la), self._water(self.ferry_seg[fk], la[0]), self._within(lb, pg),
                               self._within(pg, pb)])
        if pa[2] == pb[2]:
            return self._within(pa, pb)
        fk = self.ferry_of.get(frozenset((pa[2], pb[2])))
        if fk is None:
            return None
        la, lb = self.port("landing", (fk, pa[2])), self.port("landing", (fk, pb[2]))
        if la is None or lb is None:
            return None
        return self._join([self._within(pa, la), self._water(self.ferry_seg[fk], la[0]), self._within(lb, pb)])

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
        src, dst = pa[0], pb[0]
        dist, prev = {src: 0.0}, {}
        heap = [(0.0, src)]
        while heap:
            d, n = heapq.heappop(heap)
            if n == dst:
                break
            if d > dist[n] + EPS:
                continue
            for m, s in adj.get(n, ()):
                nd = d + self.slen[s]
                if nd < dist.get(m, math.inf) - EPS:
                    dist[m] = nd
                    prev[m] = (n, s)
                    heapq.heappush(heap, (nd, m))
        if dst not in dist:
            return None
        nodes, segs, n = [dst], [], dst
        while n != src:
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
    def skeleton(self) -> set[int]:
        """Segments shown even where nothing drives: avenues (with the stubs of resources), bridges, piers, ferries,
        and the planned lanes and drives of every estate."""
        out = {s for s in range(len(self.sa)) if self.slevel[s] in ("avenue", "bridge", "ferry")}
        for bid, adj in self.adj.items():
            if bid in self.areas:
                out.update(sg for nb in adj.values() for _m, sg in nb)
        return out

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
                pts = self._round_joints(pts, joints, self.slevel[s], self.sbox[s])
            if self.xy[a_f] > self.xy[b_f]:
                a_f, b_f = b_f, a_f
                pts = pts[::-1]
            mid = pts[len(pts) // 2]
            (ax, az), (bx, bz) = self.xy[a_f], self.xy[b_f]
            sid = "s-" + short_hash(f"{ax:.3f},{az:.3f},{bx:.3f},{bz:.3f},{mid[0]:.2f},{mid[1]:.2f}", 10)
            for t, _st in chain:
                seg_of[t] = sid
            lv, city, lr, li, _box = sig(s)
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
                    if lv in ("lane", "drive") or all(r >= roads_mod.FILLET_MIN for r in tight):
                        dedup = trial
                        continue
                k += 1
            if len(dedup) < 2:
                dedup = [out_pts[0], out_pts[-1]]
            self.wseg[sid] = (a_f, b_f, dedup)
            segments.append({"id": sid, "a": nid(a_f), "b": nid(b_f), "level": lv, "cityId": city,
                             "points": dedup, "routes": lr, "imports": li})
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

    def _round_joints(self, pts, joints, level, box):
        """Fillet the corners where joined segments meet."""
        if level == "lane" or level == "drive":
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
            fl = self.fields.get(box)

            def ok(ax, az, bx, bz):
                if fl is None:
                    return True
                for t in (0.0, 0.25, 0.5, 0.75, 1.0):
                    x, z = ax + (bx - ax) * t, az + (bz - az) * t
                    if fl.area_dist(x, z) < roads_mod.AREA_CLEAR:
                        return False
                return True
            rmax, rmin = roads_mod.FILLET_MAX, roads_mod.FILLET_MIN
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
                arc = roads_mod._arc(ax, az, vx, vz, bx, bz, r)
                if arc is None or all(ok(*p, *q) for p, q in zip(arc, arc[1:])):
                    break
                r *= 0.7
                arc = None
            if arc is None:
                if level in ("avenue",) and th > math.radians(16):
                    self.sharp += 1
                continue
            if level == "avenue" and r < rmin - 1e-6:
                self.sharp += 1
            out[j:j + 1] = arc
        if level not in ("lane", "drive"):
            out = roads_mod._relax(out, ok)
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
