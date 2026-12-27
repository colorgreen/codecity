"""The planned road network (docs/contract.md, "Road network"), built once per world from the layout geometry.

Construction. Every city and every area is a *box*: its rectangle, the obstacles standing in it (for a city its
top-level areas, for an area its child areas and its own building footprints) and the free ground between them. In
each box the road lines are the centre lines of the free ground: a ring at half the border gap inside the border (the
avenue along the inside of the wall, the ring lane inside an estate's padding) and, for every obstacle side, the
centre line of the gap between that side and the nearest obstacle facing it. Lines closer than MERGE are merged (ring
lines win), every line is cut where it would come closer than CLEAR to an obstacle, and nodes stand at
every crossing of two lines, so segments of one box meet only at nodes. Only the connected part holding most nodes
is kept. Boxes are joined only through ports:

- an area's entrance is a node on its border with a stub out to the parent box's nearest line and a stub in to its
  own ring lane (the side facing the parent's entrance, or the N wall for districts);
- a building's door is a node on its footprint border with a drive to the nearest lane (the side facing its area's
  entrance);
- a gate is a node on the N wall with a stub to the ring avenue and a spur to the highway trunk; a city's postern
  (its one exit) is a node on its N wall at the end facing its partner cities, also with a stub and a spur.

The highway is a comb: one trunk parallel to the N walls, north of all cities, and one spur per gate and postern.

Routing. Because boxes connect only at entrances, the shortest path between two ports climbs the box tree to their
lowest common box and descends again; each leg is a shortest path inside one box (Dijkstra with a TURN penalty
against staircases and no U-turns, ties broken by node index), cached per (box, source). The full graph stays in
memory; the world gets the segments used by routes, flows, import bundles and the path from every door with imports
up to its district (so any street served later uses only segments of the world), plus the skeleton: the avenues of
each city without dead ends, gate stubs, district entrance stubs and the whole highway. Chains of segments through
plain junctions of degree two with equal load are joined into one segment.
"""
from __future__ import annotations

import bisect
import heapq
import threading
from dataclasses import dataclass, field

from .layout import HIGHWAY_GAP, MARGIN, PAD, POSTERN_ROOM, Rect, short_hash

CLEAR = 0.3          # minimal distance between a road centre line and an obstacle
MERGE = {"avenue": 3.5, "lane": 1.5}   # parallel lines of a box closer than this become one
TURN = 2.0           # cost of a turn, in metres of road
EPS = 1e-6
HWY = "hwy"          # box id of the highway
_OPP = {0: 1, 1: 0, 2: 3, 3: 2}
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
    level: str                                  # level of its own lines: avenue (city) or lane (area)
    inset: float
    parent: str | None
    obstacles: list[tuple[Rect, str]] = field(default_factory=list)
    hl: list[_Line] = field(default_factory=list)
    vl: list[_Line] = field(default_factory=list)
    uf: _UF = field(default_factory=_UF)
    main: int = -1
    stubs: list[tuple[float, float, float, float]] = field(default_factory=list)
    ring: tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)


@dataclass
class Path:
    nodes: list[int]
    segs: list[int]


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


def _cluster(vals: list[tuple[float, bool]], lo: float, hi: float, merge: float) -> list[float]:
    """Merge values closer than `merge`: a fixed (ring) value wins, else the middle of the group."""
    vals = sorted(vals)
    out, grp = [], []

    def flush():
        if not grp:
            return
        fixed = [v for v, f in grp if f]
        out.append(fixed[0] if fixed else (grp[0][0] + grp[-1][0]) / 2)

    for v, f in vals:
        if grp and v - grp[0][0] > merge:
            flush()
            grp = []
        grp.append((v, f))
    flush()
    return sorted({round(v, 4) for v in out if lo - EPS <= v <= hi + EPS})


class Network:
    """Road graph of one world. `cities`: {city id: rect}; `areas`: {area id: (city id, parent id, rect)};
    `buildings`: {building id: (city id, area id, footprint rect)}; `gates`: [(gate id, city id, x, z)];
    `partners`: {city id: set of city ids it exchanges calls or imports with}."""

    def __init__(self, cities: dict[str, Rect], areas: dict[str, tuple[str, str | None, Rect]],
                 buildings: dict[str, tuple[str, str, Rect]], gates: list[tuple[str, str, float, float]],
                 partners: dict[str, set[str]]):
        self.lock = threading.RLock()
        self.cities, self.areas, self.buildings = cities, areas, buildings
        # graph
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
        self._seg_index: dict[tuple[int, int], int] = {}
        self.adj: dict[str, dict[int, list[tuple[int, int, int, float]]]] = {}
        # ports
        self.boxes: dict[str, _Box] = {}
        self.entrance: dict[str, int] = {}
        self.door: dict[str, int] = {}
        self.gate: dict[str, int] = {}
        self.postern: dict[str, int] = {}
        self.unattached: list[str] = []
        self._sp: dict[tuple[str, int], tuple[dict, dict]] = {}
        self._paths: dict[tuple, Path | None] = {}
        self._build(gates, partners)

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

    def _seg(self, a: int, b: int, level: str, city: str | None, box: str) -> int:
        if a == b:
            return -1
        key = (min(a, b), max(a, b))
        s = self._seg_index.get(key)
        if s is not None:
            return s
        s = len(self.sa)
        self._seg_index[key] = s
        self.sa.append(key[0])
        self.sb.append(key[1])
        self.slevel.append(level)
        self.scity.append(city)
        self.sbox.append(box)
        (ax, az), (bx, bz) = self.xy[a], self.xy[b]
        length = abs(ax - bx) + abs(az - bz)
        d_ab = (0 if bx > ax else 1) if abs(az - bz) < EPS else (2 if bz > az else 3)
        adj = self.adj.setdefault(box, {})
        adj.setdefault(a, []).append((b, s, d_ab, length))
        adj.setdefault(b, []).append((a, s, _OPP[d_ab], length))
        return s

    # ------------------------------------------------------------------------------------------------- build
    def _build(self, gates, partners):
        kids: dict[str | None, list[str]] = {}
        for aid, (cid, parent, _r) in self.areas.items():
            kids.setdefault(parent if parent in self.areas else cid, []).append(aid)
        own: dict[str, list[str]] = {}
        for bid, (_cid, aid, _r) in sorted(self.buildings.items()):
            own.setdefault(aid, []).append(bid)
        for cid, r in self.cities.items():
            b = _Box(cid, cid, r, "avenue", MARGIN / 2, None)
            b.obstacles = [(self.areas[a][2], a) for a in sorted(kids.get(cid, []))]
            self.boxes[cid] = b
        for aid, (cid, parent, r) in self.areas.items():
            b = _Box(aid, cid, r, "lane", PAD / 2, parent if parent in self.areas else cid)
            b.obstacles = [(self.areas[a][2], a) for a in sorted(kids.get(aid, []))] + \
                [(self.buildings[x][2], x) for x in own.get(aid, [])]
            self.boxes[aid] = b
        for b in self.boxes.values():
            self._lines(b)
        # entrances top-down (a parent's entrance is the anchor of its children's)
        depth = {}
        for aid in self.areas:
            d, cur = 0, aid
            while self.boxes[cur].parent in self.areas:
                d += 1
                cur = self.boxes[cur].parent
            depth[aid] = d
        for aid in sorted(self.areas, key=lambda a: (depth[a], a)):
            self._entrance(aid)
        for bid in sorted(self.buildings):
            self._door(bid)
        # gates, posterns, highway
        trunk_z = min((r.z for r in self.cities.values()), default=0.0) - HIGHWAY_GAP
        spurs: list[tuple[float, int]] = []
        for gid, cid, x, z in sorted(gates, key=lambda g: (g[2], g[0])):
            if cid not in self.boxes:
                continue
            n = self._wall_port(cid, x, z, "gate", gid)
            if n is None:
                self.unattached.append(gid)
                continue
            self.gate[gid] = n
            spurs.append((x, n))
        for cid in sorted(partners):
            if cid not in self.cities or not partners[cid]:
                continue
            r = self.cities[cid]
            others = [self.cities[o] for o in partners[cid] if o in self.cities and o != cid]
            if not others:
                continue
            east = sum(o.x + o.w / 2 for o in others) / len(others) > r.x + r.w / 2
            x = (r.x2 - MARGIN - POSTERN_ROOM / 2) if east else (r.x + MARGIN + POSTERN_ROOM / 2)
            n = self._wall_port(cid, x, r.z, "exit", cid)
            if n is None:
                self.unattached.append("postern:" + cid)
                continue
            self.postern[cid] = n
            spurs.append((x, n))
        for b in self.boxes.values():
            self._finalize(b)
        spurs.sort()
        prev = None
        for x, n in spurs:
            t = self._node(x, trunk_z)
            self._seg(n, t, "highway", None, HWY)
            if prev is not None:
                self._seg(prev, t, "highway", None, HWY)
            prev = t
        self.trunk_z = trunk_z

    def _lines(self, box: _Box):
        r, ins = box.rect, box.inset
        x_lo, x_hi, z_lo, z_hi = r.x + ins, r.x2 - ins, r.z + ins, r.z2 - ins
        obs = [o for o, _ in box.obstacles]
        xs = [(x_lo, True), (x_hi, True)]
        zs = [(z_lo, True), (z_hi, True)]
        for o in obs:                 # centre line of the gap to the nearest facing obstacle (the ring faces the border)
            ov_z = [p for p in obs if p.z < o.z2 - EPS and o.z < p.z2 - EPS]
            ov_x = [p for p in obs if p.x < o.x2 - EPS and o.x < p.x2 - EPS]
            e = min((p.x for p in ov_z if p.x >= o.x2 - EPS), default=None)
            if e is not None and e - o.x2 > 2 * CLEAR:
                xs.append(((o.x2 + e) / 2, False))
            w = max((p.x2 for p in ov_z if p.x2 <= o.x + EPS), default=None)
            if w is not None and o.x - w > 2 * CLEAR:
                xs.append(((o.x + w) / 2, False))
            s = min((p.z for p in ov_x if p.z >= o.z2 - EPS), default=None)
            if s is not None and s - o.z2 > 2 * CLEAR:
                zs.append(((o.z2 + s) / 2, False))
            n = max((p.z2 for p in ov_x if p.z2 <= o.z + EPS), default=None)
            if n is not None and o.z - n > 2 * CLEAR:
                zs.append(((o.z + n) / 2, False))
        xv, zv = _cluster(xs, x_lo, x_hi, MERGE[box.level]), _cluster(zs, z_lo, z_hi, MERGE[box.level])
        box.ring = (x_lo, x_hi, z_lo, z_hi)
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
                # touching only at a shared end point is fine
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

    def _attach(self, box: _Box, px: float, pz: float, side: str, src: str | None, commit: bool):
        """Ray from (px, pz) towards `side` to the first line of the box's main network that it meets."""
        dx, dz = _SIDES[side]
        horiz = dz != 0          # moving along z: meets horizontal lines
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
            if commit:
                p = ln.pos[i]
                k = bisect.bisect_left(p, along - EPS)
                if not (k < len(p) and abs(p[k] - along) < EPS):
                    p.insert(k, along)
                box.stubs.append((px, pz, ex, ez))
            return ex, ez
        return None

    @staticmethod
    def _side_order(r: Rect, ax: float, az: float) -> list[tuple[str, float, float]]:
        """Points on the sides of `r` (middles first) ordered by distance to the anchor."""
        out = []
        for k, side in enumerate("NWES"):
            for t in (0.5, 0.25, 0.75):
                if side == "N":
                    p = (r.x + t * r.w, r.z)
                elif side == "S":
                    p = (r.x + t * r.w, r.z2)
                elif side == "W":
                    p = (r.x, r.z + t * r.d)
                else:
                    p = (r.x2, r.z + t * r.d)
                dist = abs(p[0] - ax) + abs(p[1] - az)
                out.append((round(dist, 3), t != 0.5, k, side, p[0], p[1]))
        out.sort()
        return [(s, x, z) for *_k, s, x, z in out]

    def _anchor(self, box_id: str) -> tuple[float, float]:
        if box_id in self.cities:
            return None
        n = self.entrance.get(box_id)
        if n is not None:
            return self.xy[n]
        r = self.boxes[box_id].rect
        return (r.x + r.w / 2, r.z + r.d / 2)

    def _entrance(self, aid: str):
        box = self.boxes[aid]
        parent = self.boxes[box.parent]
        r = box.rect
        anchor = self._anchor(parent.id)
        if anchor is None:                       # a district: towards the N wall (corridor)
            anchor = (r.x + r.w / 2, parent.rect.z)
        for side, x, z in self._side_order(r, *anchor):
            out = self._attach(parent, x, z, side, aid, False)
            inn = self._attach(box, x, z, _INV[side], None, False) if out else None
            if out and inn:
                self._attach(parent, x, z, side, aid, True)
                self._attach(box, x, z, _INV[side], None, True)
                n = self._node(x, z, "entrance", box.city, aid)
                self._seg(n, self._node(*out, city=box.city), parent.level, box.city, parent.id)
                self._seg(n, self._node(*inn, city=box.city), "lane", box.city, aid)
                self.entrance[aid] = n
                return
        self.unattached.append(aid)

    def _door(self, bid: str):
        cid, aid, r = self.buildings[bid]
        box = self.boxes.get(aid)
        if box is None:
            self.unattached.append(bid)
            return
        for side, x, z in self._side_order(r, *self._anchor(aid)):
            hit = self._attach(box, x, z, side, bid, True)
            if hit:
                n = self._node(x, z, "door", cid, bid)
                self._seg(n, self._node(*hit, city=cid), "drive", cid, aid)
                self.door[bid] = n
                return
        self.unattached.append(bid)

    def _wall_port(self, cid: str, x: float, z: float, kind: str, ref: str) -> int | None:
        box = self.boxes[cid]
        hit = self._attach(box, x, z, "S", None, True)
        if not hit:
            return None
        n = self._node(x, z, kind, cid, ref)
        self._seg(n, self._node(*hit, city=cid), "avenue", cid, cid)
        return n

    def _finalize(self, box: _Box):
        for ln in box.hl + box.vl:
            for k, p in enumerate(ln.pos):
                if len(p) < 2 or box.uf.find(ln.uf[k]) != box.main:
                    continue
                prev = None
                for v in p:
                    n = self._node(v, ln.c, city=box.city) if ln.horiz else self._node(ln.c, v, city=box.city)
                    if prev is not None:
                        self._seg(prev, n, box.level, box.city, box.id)
                    prev = n
        box.hl = box.vl = []                   # the lines are not needed any more
        box.stubs = []

    # ----------------------------------------------------------------------------------------------- routing
    def _sssp(self, box: str, src: int):
        key = (box, src)
        got = self._sp.get(key)
        if got is not None:
            return got
        adj = self.adj.get(box, {})
        dist = {(src, 4): 0.0}
        prev: dict[tuple[int, int], tuple[int, int, int]] = {}
        first: dict[int, tuple[int, int]] = {}
        heap = [(0.0, src, 4)]
        while heap:
            d, n, din = heapq.heappop(heap)
            if d > dist.get((n, din), float("inf")) + EPS:
                continue
            if n not in first:
                first[n] = (n, din)
            for nb, s, dd, ln in adj.get(n, ()):
                if din != 4 and dd == _OPP[din]:
                    continue
                nd = round(d + ln + (TURN if din != 4 and dd != din else 0.0), 4)
                st = (nb, dd)
                if nd < dist.get(st, float("inf")) - EPS:
                    dist[st] = nd
                    prev[st] = (n, din, s)
                    heapq.heappush(heap, (nd, nb, dd))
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
        while st[0] != a or st[1] != 4:
            n, din, s = prev[st]
            nodes.append(n)
            segs.append(s)
            st = (n, din)
        nodes.reverse()
        segs.reverse()
        return Path(nodes, segs)

    def _chain(self, box: str) -> list[str]:
        out = [box]
        while self.boxes[out[-1]].parent is not None:
            out.append(self.boxes[out[-1]].parent)
        return out

    def port(self, kind: str, ref: str) -> tuple[int, str, str] | None:
        """(node, home box, city) of a door ('building'), an area seen from its parent ('area'), a gate or a
        postern ('city')."""
        if kind == "building":
            n = self.door.get(ref)
            return (n, self.buildings[ref][1], self.buildings[ref][0]) if n is not None else None
        if kind == "area":
            n = self.entrance.get(ref)
            return (n, self.boxes[ref].parent, self.boxes[ref].city) if n is not None else None
        if kind == "gate":
            n = self.gate.get(ref)
            return (n, self.ncity[n], self.ncity[n]) if n is not None else None
        if kind == "city":
            n = self.postern.get(ref)
            return (n, ref, ref) if n is not None else None
        return None

    def _within(self, a, b) -> Path | None:
        """Path between two ports of the same city."""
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

    def path(self, a: tuple[str, str], b: tuple[str, str], via: str | None = None) -> Path | None:
        """Shortest network path between two ports, (kind, ref) as in `port`; `via` = a gate id the path must pass
        (a route: caller's door -> postern -> highway -> gate -> handler's door)."""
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
            return self._join([self._path(a, ("gate", via), None), self._path(("gate", via), b, None)])
        if pa[2] == pb[2]:
            return self._within(pa, pb)
        ea, eb = self.port("city", pa[2]), (pb if b[0] == "gate" else self.port("city", pb[2]))
        if ea is None or eb is None:
            return None
        parts = [self._within(pa, ea), self._leg(HWY, ea[0], eb[0])]
        if b[0] != "gate":
            parts.append(self._within(eb, pb))
        return self._join(parts)

    # ------------------------------------------------------------------------------------------------ output
    def skeleton(self) -> set[int]:
        """Main streets of every city even where nothing drives: the ring avenue along the inside of the wall, the
        stubs of gates, posterns and district entrances, and the shortest avenues between every two district
        entrances and from every district to the posterns; plus the whole highway."""
        out: set[int] = set()
        for cid in self.cities:
            box = self.boxes[cid]
            x_lo, x_hi, z_lo, z_hi = box.ring
            adj = self.adj.get(cid, {})
            for n, lst in adj.items():
                for nb, sg, _d, _l in lst:
                    (ax, az), (bx, bz) = self.xy[n], self.xy[nb]
                    on_ring = (abs(az - bz) < EPS and (abs(az - z_lo) < EPS or abs(az - z_hi) < EPS)) or \
                        (abs(ax - bx) < EPS and (abs(ax - x_lo) < EPS or abs(ax - x_hi) < EPS))
                    if on_ring or self.kind[n] in ("gate", "exit", "entrance"):
                        out.add(sg)
            ports = [self.entrance[a] for a in sorted(self.areas) if self.boxes[a].parent == cid and a in self.entrance]
            ends = ports + ([self.postern[cid]] if cid in self.postern else [])
            for i, a in enumerate(ports):
                for b in ends[i + 1:]:
                    p = self._leg(cid, a, b)
                    if p is not None:
                        out.update(p.segs)
        out |= {s for v in self.adj.get(HWY, {}).values() for _n, s, _d, _l in v}
        return out

    def emit(self, used: set[int], load_routes: dict[int, int], load_imports: dict[int, int],
             keep_nodes: set[int]) -> tuple[dict, dict[int, str], dict[int, str]]:
        """World `network` for the given fine segments; returns (network, fine segment -> segment id,
        node -> node id). Chains through plain degree-two junctions with equal load and level become one segment."""
        used = {s for s in used if s >= 0}
        inc: dict[int, list[int]] = {}
        for s in used:
            inc.setdefault(self.sa[s], []).append(s)
            inc.setdefault(self.sb[s], []).append(s)

        def sig(s):
            return (self.slevel[s], self.scity[s], load_routes.get(s, 0), load_imports.get(s, 0))

        def collinear(s1, s2, n):
            o1 = self.sb[s1] if self.sa[s1] == n else self.sa[s1]
            o2 = self.sb[s2] if self.sa[s2] == n else self.sa[s2]
            (x1, z1), (x, z), (x2, z2) = self.xy[o1], self.xy[n], self.xy[o2]
            return (abs(x1 - x) < EPS and abs(x2 - x) < EPS) or (abs(z1 - z) < EPS and abs(z2 - z) < EPS)

        def through(n):
            ss = inc.get(n, [])
            return (len(ss) == 2 and self.kind[n] == "junction" and n not in keep_nodes and
                    sig(ss[0]) == sig(ss[1]) and collinear(ss[0], ss[1], n))

        node_id: dict[int, str] = {}

        def nid(n):
            if n not in node_id:
                x, z = self.xy[n]
                node_id[n] = "n-" + short_hash(f"{x:.3f},{z:.3f}", 10)
            return node_id[n]

        seg_of: dict[int, str] = {}
        segments, seen = [], set()
        for s in sorted(used, key=lambda s: (self.xy[self.sa[s]], self.xy[self.sb[s]])):
            if s in seen:
                continue
            chain = [s]
            seen.add(s)
            ends = []
            for end in (self.sa[s], self.sb[s]):
                cur_n, cur_s = end, s
                while through(cur_n):
                    nxt = next(t for t in inc[cur_n] if t != cur_s)
                    if nxt in seen:
                        break
                    seen.add(nxt)
                    chain.append(nxt)
                    cur_s = nxt
                    cur_n = self.sb[nxt] if self.sa[nxt] == cur_n else self.sa[nxt]
                ends.append(cur_n)
            a, b = sorted(ends, key=lambda n: self.xy[n])
            (ax, az), (bx, bz) = self.xy[a], self.xy[b]
            sid = "s-" + short_hash(f"{ax:.3f},{az:.3f},{bx:.3f},{bz:.3f}", 10)
            for c in chain:
                seg_of[c] = sid
            lv, city, lr, li = sig(s)
            segments.append({"id": sid, "a": nid(a), "b": nid(b), "level": lv, "cityId": city,
                             "routes": lr, "imports": li})
        nodes_used = {n for n in node_id}
        for n in keep_nodes:
            nid(n)
            nodes_used.add(n)
        nodes = []
        for n in sorted(nodes_used, key=lambda n: self.xy[n]):
            x, z = self.xy[n]
            nodes.append({"id": node_id[n], "x": x, "z": z, "kind": self.kind[n], "cityId": self.ncity[n],
                          "refId": self.ref[n]})
        return {"nodes": nodes, "segments": segments}, seg_of, node_id

    def polyline(self, p: Path) -> list[list[float]]:
        """Corner points of a path (collinear middle points dropped)."""
        pts: list[tuple[float, float]] = []
        keep: set[tuple[float, float]] = set()
        for n in p.nodes:
            q = self.xy[n]
            if pts and pts[-1] == q:
                continue
            while len(pts) >= 2 and pts[-1] not in keep:
                (ax, az), (bx, bz) = pts[-2], pts[-1]
                if (abs(ax - bx) < EPS and abs(bx - q[0]) < EPS and (bz - az) * (q[1] - bz) >= 0) or \
                        (abs(az - bz) < EPS and abs(bz - q[1]) < EPS and (bx - ax) * (q[0] - bx) >= 0):
                    pts.pop()
                else:
                    break
            pts.append(q)
            if self.kind[n] in ("gate", "exit", "entrance"):
                keep.add(q)                     # gates, posterns and estate entrances stay in the polyline
        return [[x, z] for x, z in pts]

    @staticmethod
    def seg_ids(p: Path, seg_of: dict[int, str]) -> list[str]:
        out: list[str] = []
        for s in p.segs:
            sid = seg_of.get(s)
            if sid is not None and (not out or out[-1] != sid):
                out.append(sid)
        return out
