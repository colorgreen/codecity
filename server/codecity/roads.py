"""Roads planned over free ground (docs/contract.md, "Road network", "Planning"): traffic is routed over the ground and the
roads are what the traffic uses. Two levels use it, each with its own measures (`Rules`): the avenues of an island
(AVENUE) and the lanes between the sub-areas of an estate (LANE, narrower and with tighter bends).

Mesh. The routing mesh is an 8-connected grid: of an island the grid of its coast field (`terrain.Field`), of an estate
the ground inside its rectangle (`Ground`, LANE_CELL apart), whose border takes the part of the coast. A cell is free
when it keeps `area_clear` from every area rectangle on the ground (districts; sub-areas and the blocks of own lots) and
`coast_clear` from the edge. Its cost per metre prefers the middle of the gaps: 1 + mid_w (1 - c/mid_d)^2 with c the
clearance above the minimum, plus the same term for the edge (`coast_w`).

Planning (contract "Planning"): every demand (port, port, weight = imports and calls) goes nearly its shortest way,
and as much of it as that allows on roads others use too.
1. Reference. The shortest mesh path of a demand over the free ground, whatever is built (A* with an admissible
   straight-line heuristic: P. E. Hart, N. J. Nilsson, B. Raphael, "A Formal Basis for the Heuristic Determination of
   Minimum Cost Paths", IEEE Trans. Systems Science and Cybernetics 4(2):100-107, 1968). Its road may be at most
   `direct` times that long, plus `direct_slack`.
2. Bundling. The demands are routed heaviest first on the mesh cost above, where an edge that is a road already costs
   only REUSE of its length and a cell within `near` of a road (not on it) NEAR_W times, so ways in one direction share a
   trunk and fork from it instead of running side by side. When the way found breaks the bound of 1. the discount is
   given up step by step (REUSE_STEPS) until it holds. This is edge bundling by routing with an explicit bound on the
   detour of each edge (the idea of A. Lambert, R. Bourqui, D. Auber, "Winding Roads: Routing edges into bundles",
   Computer Graphics Forum 29(3):853-862, 2010; the bound and its steps are ours).
3. Again. Every demand is taken off and routed once more knowing the roads of all the others (ROUNDS), so the early ones
   join the trunks that formed after them.
4. Rest. A port no demand reaches, and groups of roads apart from each other, are joined by their cheapest connection.
Two roads never cross diagonally between grid cells (the opposite diagonal of a used diagonal edge is closed), so
roads cross or join only in shared cells. Nothing else is built: a road exists because a demand uses it (or 4.).

`thin` lays a plan again with some of its roads only (`network.Network.settle` drops those no way uses in the end).

Roads (`_draw`). The union of the used grid edges is a graph; its nodes are the ports and the cells of degree other than
two (junctions closer than `merge_junctions` are merged); the chains between nodes are the roads. A loop that stays by its
junction and the longer of two short chains between the same junctions go (`_single`); two chains that run beside each
other into one junction join where they come together (`_zip`: all lanes; of the avenues those that a first drawing left
too close).

Each chain becomes a line and is smoothed with circular fillets (radius up to `fillet_max`, at least `fillet_min` where
the legs allow it; vertices whose fillet would be smaller are dropped when the chord is clear) and re-checked: a fillet
that would break a clearance is made smaller. `_pull` tries these lines in turn and keeps the first without a corner
tighter than `fillet_min` and without a stretch beside another road, else the best by those two:
- taut (string pulling, `_taut`: the farthest later vertex whose chord keeps the clearances and stays clear of the other
  roads), on lanes first with the `roomy` clearance, so they keep off the borders where there is room;
- simplified by Douglas-Peucker (`_simplify`; D. H. Douglas, T. K. Peucker, "Algorithms for the reduction of the number
  of points required to represent a digitized line or its caricature", The Canadian Cartographer 10(2):112-122, 1973;
  tolerance `dp_tol`), which keeps more room at a tight leg next to a junction;
- the shortest line with few corners over points on and beside the chain (`_direct`);
- the chain with its steps ironed out (`_ironed`).
Last, two roads that leave a node on top of each other share their first leg and fork at its end (`_fork`).
"""
from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field

from .terrain import Field, seg_dist

REUSE = 0.35              # cost factor of a grid edge already used by a road
REUSE_STEPS = (REUSE, 0.6, 0.8, 1.0)   # a demand shares roads as eagerly as its `direct` bound allows
ROUNDS = 2                # every demand is routed this many times, each time knowing the roads of all the others
NEAR_W = 1.8
BESIDE_SLACK = 0.5        # plus this (a cell stands for a road that is pulled taut later)
ARC_STEP = math.radians(11.0)
SHARP_TOL = 0.05          # a corner this much tighter than the least fillet is still counted as round (rounding)
IRON_ROUNDS = 12          # `_ironed`
DIRECT_POINTS = 16         # `_direct`: points of the chain it looks at,
CORNER_COST = 2.0         # and what a corner costs it, in metres of road
FORK_KEY = 1_000_000       # node keys of `_fork` start here (below those of split loops)
FORK_TOL = 0.1            # roads closer than this on their first legs lie on each other
RELAX_MARGIN = 0.2        # `_relax` widens joints up to the least fillet + this (room for the 2-decimal rounding)
EPS = 1e-9


@dataclass(frozen=True)
class Rules:
    """The measures of one level of planned roads (contract, "Road network", "Rules")."""
    area_clear: float         # a road keeps at least this from the borders of the areas it passes
    coast_clear: float        # and this from the edge of its ground (the coast; inside an area the area's own border)
    grid_slack: float         # extra clearance demanded of mesh cells (a straight piece between cells passes closer)
    area_slack: float         # extra clearance demanded of a taut piece from areas
    coast_slack: float        # and from the edge (the published coast is a decimated contour)
    roomy: float              # a chain is first pulled taut keeping this from areas, closer only where that fails
    mid_d: float              # a cell this far beyond the least clearance costs no more than open ground
    mid_w: float              # the middle of a gap is preferred by up to 1 + this
    coast_w: float
    direct: float             # a demand's road is at most this many times its shortest free-ground path (on the mesh)
    direct_slack: float       # plus this (metres)
    near: float               # parallel roads do not run closer than this: they merge instead
    parallel_free: float      # a taut piece farther than this from its chain's ends keeps `near` from other roads' cells
    dp_tol: float
    fillet_max: float
    fillet_min: float         # no corner sharper than this radius
    arc_chord: float          # arcs are sampled with chords at least this long (2-decimal rounding keeps their radius)
    merge_junctions: float    # junctions closer than this become one
    stub: float               # length of the straight stub from a port out to the mesh
    reach: tuple[float, ...]  # and what is added to it, in this order, where it ends on no free cell


AVENUE = Rules(area_clear=2.0, coast_clear=4.0, grid_slack=0.9, area_slack=0.15, coast_slack=1.6, roomy=0.0, mid_d=6.0,
               mid_w=2.5, coast_w=0.4, direct=1.1, direct_slack=2.0, near=5.0, parallel_free=12.0, dp_tol=1.2, fillet_max=14.0,
               fillet_min=6.0, arc_chord=1.6, merge_junctions=4.5, stub=5.0, reach=(0.0, 1.5, 3.0, -1.5, 5.0, 8.0))
LANE = Rules(area_clear=0.8, coast_clear=0.5, grid_slack=0.3, area_slack=0.1, coast_slack=0.1, roomy=2.0, mid_d=2.4,
             mid_w=2.5, coast_w=2.5, direct=1.2, direct_slack=3.0, near=5.0, parallel_free=9.0, dp_tol=0.8, fillet_max=8.0,
             fillet_min=2.5, arc_chord=0.9, merge_junctions=3.5, stub=3.0, reach=(0.0, 0.7, 1.4, -0.7, 2.2))
RULES = {"avenue": AVENUE, "lane": LANE}     # by `level` of the ground (`terrain.Field`, `Ground`)
LANE_CELL = (1.0, 1.5)     # mesh of the ground between the sub-areas of an estate: a small one, one larger than
LANE_LARGE = 14000.0      # this (square metres)

_DIRS = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)]


@dataclass
class Port:
    key: str
    x: float                 # the node (entrance on an area border, bridgehead, ferry landing)
    z: float
    nx: float                # outward / inland unit vector: the stub runs this way
    nz: float
    cell: int = -1           # mesh cell where the stub ends
    exempt: float = 0.0      # radius around the node where its own clearances do not apply
    stub: float = 0.0        # length of its straight stub (0: the level's)


@dataclass
class Plan:
    nodes: dict[int, tuple[float, float]] = field(default_factory=dict)        # cell -> position
    roads: list[tuple[int | str, int | str, list[tuple[float, float]]]] = field(default_factory=list)  # (a, b, pts)
    # a road end is a cell, a loop's middle (-k) or a port it starts at ("p:<port key>")
    stubs: list[tuple[str, int, list[tuple[float, float]]]] = field(default_factory=list)   # (port key, cell, pts)
    unreached: list[str] = field(default_factory=list)
    sharp: int = 0                                                             # corners left tighter than `fillet_min`
    cells: list[list[int]] = field(default_factory=list)                       # mesh cells of each road of `roads`
    short: list[list[int]] = field(default_factory=list)                       # chains lost where junctions merged
    beside: set[tuple[int, ...]] = field(default_factory=set)                  # chains drawn beside another road


class Ground(Field):
    """The ground inside an area (`box` x0, z0, x1, z1) between its sub-areas (`rects`, the blocks of its own lots among
    them), as a mesh of LANE_CELL from the area's corner; the area's border takes the part of the coast."""

    def __init__(self, box: tuple[float, float, float, float], rects: list[tuple[float, float, float, float]]):
        w, d = box[2] - box[0], box[3] - box[1]
        h = LANE_CELL[w * d > LANE_LARGE]
        nx, nz = int(w / h + EPS) + 1, int(d / h + EPS) + 1
        ex = [min(i * h, w - i * h) for i in range(nx)]
        f = [-min(e, min(j * h, d - j * h)) for j in range(nz) for e in ex]
        reach = LANE.area_clear + LANE.grid_slack + LANE.mid_d + h        # distances to areas are told up to this
        da = [reach] * (nx * nz)
        for x0, z0, x1, z1 in rects:
            ax, az, bx, bz = x0 - box[0], z0 - box[1], x1 - box[0], z1 - box[1]
            i0, i1 = max(0, math.ceil((ax - reach) / h)), min(nx - 1, math.floor((bx + reach) / h))
            dxs = [max(ax - i * h, 0.0, i * h - bx) for i in range(i0, i1 + 1)]
            for j in range(max(0, math.ceil((az - reach) / h)), min(nz - 1, math.floor((bz + reach) / h)) + 1):
                dz = max(az - j * h, 0.0, j * h - bz)
                k = j * nx + i0
                for dx in dxs:
                    v = dx if dz == 0.0 else dz if dx == 0.0 else math.hypot(dx, dz)
                    if v < da[k]:
                        da[k] = v
                    k += 1
        super().__init__(box[0], box[1], nx, nz, h, f, da, list(rects), [], 0, None, "lane")
        self.box = box
        self.main = self._main()

    def coast(self, x: float, z: float) -> float:
        return -min(x - self.box[0], z - self.box[1], self.box[2] - x, self.box[3] - z)

    def _main(self) -> set[int]:
        """The free cells joined to each other that are most: a road from anywhere else would lead nowhere."""
        nx, left, best = self.nx, {k for k in range(len(self.f)) if is_free(self, k)}, set()
        while len(left) > len(best):
            s = min(left)
            left.discard(s)
            comp, stack = {s}, [s]
            while stack:
                k = stack.pop()
                for m in (k - 1, k + 1, k - nx, k + nx):   # never across the edge: cells there are not free
                    if m in left:
                        left.discard(m)
                        comp.add(m)
                        stack.append(m)
            if len(comp) > len(best):
                best = comp
        return best


def is_free(fl, k: int) -> bool:
    """A mesh cell a road may pass: it keeps the clearances of its level."""
    rl = RULES[fl.level]
    return fl.da[k] >= rl.area_clear + rl.grid_slack and -fl.f[k] >= rl.coast_clear + rl.coast_slack + rl.grid_slack


def snap(fl, x: float, z: float, nx: float, nz: float, stub: float = 0.0) -> int | None:
    """Free cell for the end of a stub from (x, z) along (nx, nz)."""
    rl = RULES[fl.level]
    main = getattr(fl, "main", None)
    best, best_d = None, math.inf
    s = stub or rl.stub
    for more in rl.reach:
        reach = s + more
        px, pz = x + nx * reach, z + nz * reach
        c = fl.cell(px, pz)
        if c is None or reach <= 0.0:
            continue
        ci, cj = c % fl.nx, c // fl.nx
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                a, b = ci + di, cj + dj
                if not (0 <= a < fl.nx and 0 <= b < fl.nz):
                    continue
                m = b * fl.nx + a
                if m not in main if main is not None else not is_free(fl, m):
                    continue
                qx, qz = fl.xy(m)
                d = math.hypot(qx - px, qz - pz)
                if d < best_d - EPS and (main is None or _stub_clear(fl, x, z, qx, qz)):
                    best, best_d = m, d
        if best is not None:
            return best
    return None


def _stub_clear(fl, x: float, z: float, qx: float, qz: float) -> bool:
    """A stub inside an area crosses no other area on its way (its own one it leaves at once)."""
    ln = math.hypot(qx - x, qz - z)
    return all(fl.area_dist(x + (qx - x) * t / 4, z + (qz - z) * t / 4) >= min(LANE.area_clear, 0.4 * ln * t / 4) for t in (1, 2, 3, 4))


class Router:
    def __init__(self, fl: Field):
        self.fl = fl
        rl = self.rules = RULES[fl.level]
        n = fl.nx * fl.nz
        self.n = n
        need_a = rl.area_clear + rl.grid_slack
        need_c = rl.coast_clear + rl.coast_slack + rl.grid_slack
        mid_d, mid_w, coast_w = rl.mid_d, rl.mid_w, rl.coast_w
        self.free = [False] * n
        self.cost = [1.0] * n
        f, da = fl.f, fl.da
        for k in range(n):
            ca = da[k] - need_a
            cc = -f[k] - need_c
            if ca < 0 or cc < 0:
                continue
            self.free[k] = True
            m = 1.0
            if ca < mid_d:
                t = 1.0 - ca / mid_d
                m += mid_w * t * t
            if cc < mid_d:
                t = 1.0 - cc / mid_d
                m += coast_w * t * t
            self.cost[k] = m
        self.used: dict[tuple[int, int], int] = {}         # grid edge -> number of demands on it
        self.road: dict[int, int] = {}                     # cell -> number of demands through it
        self.near: dict[int, int] = {}                     # cell -> number of road cells within NEAR
        self.closed: dict[tuple[int, int], int] = {}       # diagonals crossing a used diagonal
        self._nb: dict[int, list] = {}
        r = int(math.ceil(rl.near / fl.h))
        self._disc = [(di, dj) for dj in range(-r, r + 1) for di in range(-r, r + 1) if di * di + dj * dj <= r * r]

    # -- mesh ---------------------------------------------------------------------------------------------------
    def neighbours(self, k: int) -> list[tuple[int, float, float, tuple[int, int], bool]]:
        """Free neighbours of a cell: (cell, length, cost, edge, diagonal)."""
        got = self._nb.get(k)
        if got is None:
            got = []
            nx, nz, free, h, cost = self.fl.nx, self.fl.nz, self.free, self.fl.h, self.cost
            i, j = k % nx, k // nx
            for di, dj in _DIRS:
                a, b = i + di, j + dj
                if 0 <= a < nx and 0 <= b < nz:
                    m = b * nx + a
                    if not free[m]:
                        continue
                    diag = bool(di and dj)
                    if diag and not (free[j * nx + a] and free[b * nx + i]):
                        continue
                    ln = h * (1.4142135623730951 if diag else 1.0)
                    got.append((m, ln, ln * (cost[k] + cost[m]) * 0.5, (k, m) if k < m else (m, k), diag))
            self._nb[k] = got
        return got

    def search(self, src, dst: set[int], reuse: float | None = REUSE, limit: float = math.inf) -> list[int] | None:
        """Cheapest mesh path from any cell of `src` to any cell of `dst`: edges of roads cost `reuse` times, cells beside a
        road NEAR_W times; with `reuse` None the shortest path over the free ground, whatever is built. A single goal
        is searched with the straight-line heuristic (A*), several without. Between two cells a `limit` keeps the search
        to those a path of at most that length can pass."""
        fl = self.fl
        x0, z0, nx, h = fl.x0, fl.z0, fl.nx, fl.h
        used, near, road, closed = self.used, self.near, self.road, self.closed
        plain = reuse is None
        hw = 0.0
        tx = tz = 0.0
        if len(dst) == 1:
            tx, tz = fl.xy(next(iter(dst)))
            hw = 1.0 if plain else max(reuse, 0.5)
        g: dict[int, float] = {}
        prev: dict[int, int] = {}
        heap = []
        bounded = limit < math.inf and bool(hw)
        sx, sz = fl.xy(next(iter(src))) if bounded else (0.0, 0.0)
        for k in sorted(src):
            g[k] = 0.0
            x, z = fl.xy(k)
            heap.append((hw * math.hypot(x - tx, z - tz) if hw else 0.0, k))
        heapq.heapify(heap)
        done = set()
        hypot, inf, push, pop = math.hypot, math.inf, heapq.heappush, heapq.heappop
        while heap:
            _f, k = pop(heap)
            if k in done:
                continue
            done.add(k)
            if k in dst:
                path = [k]
                while path[-1] in prev:
                    path.append(prev[path[-1]])
                return path[::-1]
            gk = g[k]
            for m, ln, c, e, diag in self.neighbours(k):
                if m in done:
                    continue
                if plain:
                    c = ln
                else:
                    if diag and e in closed:
                        continue
                    if e in used:
                        c *= reuse
                    elif m in near and m not in road:
                        c *= NEAR_W
                ng = gk + c
                if ng < g.get(m, inf) - 1e-9:
                    if hw:
                        x, z = x0 + (m % nx) * h, z0 + (m // nx) * h
                        left = hypot(x - tx, z - tz)
                        if bounded and left + hypot(x - sx, z - sz) > limit:
                            continue
                        push(heap, (ng + hw * left, m))
                    else:
                        push(heap, (ng, m))
                    g[m] = ng
                    prev[m] = k
        return None

    def length(self, path: list[int]) -> float:
        nx, h = self.fl.nx, self.fl.h
        return sum(h * (1.4142135623730951 if a % nx != b % nx and a // nx != b // nx else 1.0)
                   for a, b in zip(path, path[1:]))

    def commit(self, path: list[int], by: int = 1):
        """Build a path (`by` = 1) or take it back (-1); what other demands still use stays."""
        nx, nz = self.fl.nx, self.fl.nz

        def add(d, k):
            n = d.get(k, 0) + by
            if n > 0:
                d[k] = n
            else:
                d.pop(k, None)
            return n

        for a, b in zip(path, path[1:]):
            add(self.used, (a, b) if a < b else (b, a))
            ai, aj, bi, bj = a % nx, a // nx, b % nx, b // nx
            if ai != bi and aj != bj:                      # close the crossing diagonal
                c1, c2 = aj * nx + bi, bj * nx + ai
                add(self.closed, (min(c1, c2), max(c1, c2)))
        for k in path:
            n = add(self.road, k)
            if not (by > 0 and n == 1 or by < 0 and n == 0):
                continue
            i, j = k % nx, k // nx
            for di, dj in self._disc:
                a, b = i + di, j + dj
                if 0 <= a < nx and 0 <= b < nz:
                    add(self.near, b * nx + a)


def _roads_graph(used: dict[tuple[int, int], int]) -> dict[int, list[int]]:
    adj: dict[int, list[int]] = {}
    for a, b in used:
        adj.setdefault(a, []).append(b)
        adj.setdefault(b, []).append(a)
    for v in adj.values():
        v.sort()
    return adj


def plan(fl: Field, ports: list[Port], demands: list[tuple[str, str, float]]) -> Plan:
    """Avenues of one island for the given ports and traffic demands."""
    rt = Router(fl)
    out = Plan()
    by_key = {p.key: p for p in ports}
    for p in ports:
        c = snap(fl, p.x, p.z, p.nx, p.nz, p.stub)
        if c is None:
            out.unreached.append(p.key)
            continue
        p.cell = c
    live = [p for p in ports if p.cell >= 0]
    if not live:
        return out
    want: dict[tuple[int, int], float] = {}                # cells of the two ports -> traffic
    for a, b, w in demands:
        if a in by_key and b in by_key and by_key[a].cell >= 0 and by_key[b].cell >= 0:
            ca, cb = sorted((by_key[a].cell, by_key[b].cell))
            if ca != cb:
                want[(ca, cb)] = want.get((ca, cb), 0.0) + w
    order = sorted(want, key=lambda d: (-want[d], d))
    # 1. every demand on the most shared road that is still direct; again, knowing the roads of all the others
    limit: dict[tuple[int, int], float] = {}
    built: dict[tuple[int, int], list[int]] = {}
    step: dict[tuple[int, int], int] = {}                  # the most eager step of REUSE_STEPS that kept its bound
    for rnd in range(ROUNDS):
        for d in order:
            ca, cb = d
            if rnd == 0:
                best = rt.search((ca,), {cb}, None)
                if best is None:
                    continue
                limit[d] = rt.rules.direct * rt.length(best) + rt.rules.direct_slack
            elif d in built:
                rt.commit(built.pop(d), -1)
            if d not in limit:
                continue
            got = None
            for k in range(step.get(d, 0), len(REUSE_STEPS)):
                reuse = REUSE_STEPS[k]
                path = rt.search((ca,), {cb}, reuse, limit[d])
                if path is None:                           # none so short beside the other roads
                    path = rt.search((ca,), {cb}, reuse)
                if path is None:
                    break
                ln = rt.length(path)
                if got is None or ln < got[0] - EPS:
                    got = (ln, path)
                if ln <= limit[d] + EPS:
                    step[d] = k
                    break
            if got is not None:
                built[d] = got[1]
                rt.commit(got[1])
    # 2. ports without traffic, and road networks apart from each other, by the cheapest connection
    for p in live:
        if p.cell not in rt.road:
            rt.road[p.cell] = 1
    while True:
        comps = _components(_roads_graph(rt.used), set(rt.road))
        if len(comps) <= 1:
            break
        comps.sort(key=lambda c: (-len(c), min(c)))
        joined = False
        for comp in comps[1:]:
            path = rt.search(comp, comps[0])
            if path:
                rt.commit(path)
                joined = True
                break
        if not joined:
            lost = set().union(*comps[1:])
            out.unreached += sorted(p.key for p in live if p.cell in lost)
            break
    _draw(fl, rt.used, live, out)
    return out


def thin(fl: Field, ports: list[Port], old: Plan, keep: set[int]) -> Plan:
    """The avenues again with only the roads `keep` (indices of `old.roads`) and the given ports: where a branch is
    gone the rest is pulled taut anew."""
    port_cells = {p.cell for p in ports if p.cell >= 0}
    used: dict[tuple[int, int], int] = {}
    for cells in [old.cells[i] for i in sorted(keep)] + old.short:
        for a, b in zip(cells, cells[1:]):
            used[(a, b) if a < b else (b, a)] = 1
    adj = {k: set(v) for k, v in _roads_graph(used).items()}
    ends = [k for k, v in adj.items() if len(v) == 1 and k not in port_cells]
    while ends:                                            # a merged junction's stump that leads nowhere now
        k = ends.pop()
        for m in adj.pop(k, ()):
            used.pop((k, m) if k < m else (m, k), None)
            adj[m].discard(k)
            if len(adj[m]) == 1 and m not in port_cells:
                ends.append(m)
    out = Plan()
    _draw(fl, used, [p for p in ports if p.cell >= 0], out)
    return out


def _draw(fl: Field, used: dict[tuple[int, int], int], live: list[Port], out: Plan):
    """Roads, nodes and port stubs of the used grid edges."""
    port_cells = {p.cell for p in live}
    count: dict[int, int] = {}
    for p in live:
        count[p.cell] = count.get(p.cell, 0) + 1
    port_end = {p.cell: p for p in live if count[p.cell] == 1}
    if fl.level == "avenue":                               # only the avenues that could not be drawn apart are joined
        first = Plan()
        _extract(fl, used, port_cells, first, port_end, set())
        if first.beside:
            _extract(fl, used, port_cells, out, port_end, first.beside)
        else:
            out.nodes, out.roads, out.cells, out.short, out.sharp = first.nodes, first.roads, first.cells, first.short, first.sharp
    else:
        _extract(fl, used, port_cells, out, port_end)
    _fork(out)
    joined = {k[2:] for a, b, _p in out.roads for k in (a, b) if isinstance(k, str)}
    for p in live:
        if p.key in joined:
            continue
        qx, qz = fl.xy(p.cell)
        out.stubs.append((p.key, p.cell, [(p.x, p.z), (qx, qz)]))
        out.nodes.setdefault(p.cell, (qx, qz))


def _fork(out: Plan):
    """Two roads that leave a node on top of each other become one up to where the shorter first leg ends, and fork there
    (a new node, key -FORK_KEY - n)."""
    done = False
    while not done and len(out.nodes) < 10000:
        done = True
        ways: dict[int | str, list[tuple[int, bool]]] = {}
        for i, (a, b, _p) in enumerate(out.roads):
            ways.setdefault(a, []).append((i, False))
            if b != a:
                ways.setdefault(b, []).append((i, True))
        for n in sorted(ways, key=str):
            legs = []
            for i, back in ways[n]:
                p = out.roads[i][2][::-1] if back else out.roads[i][2]
                legs.append((math.dist(p[0], p[1]), i, back, p))
            pair = next(((x, y) for k, x in enumerate(sorted(legs)) for y in sorted(legs)[k + 1:] if x[1] != y[1] and
                         len(x[3]) > 2 and x[0] > 0.5 and seg_dist(*x[3][1], *y[3][0], *y[3][1]) < FORK_TOL), None)
            if pair is None:
                continue
            (_l, i, _b, p), (_m, j, _c, q) = pair          # road i turns off road j at the end of its first leg
            key = -FORK_KEY - len(out.nodes)
            out.nodes[key] = p[1]
            far_i, far_j = (next(e for e, back in ((b, False), (a, True)) if back == w) for (a, b, _p), w in
                            ((out.roads[i], _b), (out.roads[j], _c)))
            out.roads[i] = (key, far_i, p[1:])
            out.roads[j] = (key, far_j, [p[1]] + list(q[1:]))
            out.roads.append((n, key, [p[0], p[1]]))
            out.cells.append(out.cells[i][:0])
            done = False
            break


def _components(adj: dict[int, list[int]], cells: set[int]) -> list[set[int]]:
    seen: set[int] = set()
    out = []
    for s in sorted(cells):
        if s in seen:
            continue
        comp = {s}
        stack = [s]
        seen.add(s)
        while stack:
            k = stack.pop()
            for m in adj.get(k, ()):
                if m not in seen:
                    seen.add(m)
                    comp.add(m)
                    stack.append(m)
        out.append(comp)
    return out


# ----------------------------------------------------------------------------------------------- chains to roads
def _extract(fl: Field, used: dict[tuple[int, int], int], port_cells: set[int], out: Plan, port_end: dict[int, Port] | None = None,
             close: set[tuple[int, ...]] | None = None):
    """Roads from the used grid edges. A port whose cell ends a single road (`port_end`) becomes that road's end:
    its stub is the road's first leg (node key "p:<port key>"), so the turn onto the mesh is filleted too. `close`: the chains
    `_zip` looks at (None: all)."""
    port_end = port_end or {}
    merge = RULES[fl.level].merge_junctions
    adj = _roads_graph(used)
    if not adj:
        for c in port_cells:
            out.nodes[c] = fl.xy(c)
        return
    nodes = {k for k, v in adj.items() if len(v) != 2} | (port_cells & set(adj))
    # merge junctions closer than `merge_junctions` (short chains between them disappear)
    chains = _chains(adj, nodes)
    parent = {k: k for k in nodes}

    def find(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    for a, b, cells in chains:
        if a != b and (len(cells) - 1) * fl.h <= merge:
            ra, rb = find(a), find(b)
            if ra != rb and not (ra in port_cells and rb in port_cells):     # two ports never merge
                # keep a port, else the cell of higher degree, else the smaller index
                key = lambda c: (c not in port_cells, -len(adj[c]), c)  # noqa: E731
                keep, drop = (ra, rb) if key(ra) <= key(rb) else (rb, ra)
                parent[drop] = keep
    owner = _Owner()
    kept = []
    for a, b, cells in chains:
        ra, rb = find(a), find(b)
        if ra == rb and (len(cells) - 1) * fl.h <= merge and a != b:
            out.short.append(cells)
            continue
        pts = [fl.xy(c) for c in cells]
        pts[0], pts[-1] = fl.xy(ra), fl.xy(rb)
        if ra != a:                                        # the end moved to the junction kept: no step back to it
            while len(pts) > 2 and math.dist(pts[0], pts[1]) <= merge:
                del pts[1]
        if rb != b:
            while len(pts) > 2 and math.dist(pts[-1], pts[-2]) <= merge:
                del pts[-2]
        kept.append((ra, rb, cells, pts))
    kept = _zip(fl, _single(fl, kept, out), port_cells, close)
    for idx, (_a, _b, cells, _p) in enumerate(kept):
        for c in cells[1:-1]:
            owner[c] = idx
    ends_of: dict[int, int] = {}
    for ra, rb, _c, _p in kept:
        for c in (ra, rb):
            ends_of[c] = ends_of.get(c, 0) + 1
    port_end = {c: p for c, p in port_end.items() if ends_of.get(c) == 1}
    for ra, rb, _c, _p in kept:
        for c in (ra, rb):
            if c not in port_end:
                out.nodes[c] = fl.xy(c)
    used_end: set[int] = set()
    for idx, (ra, rb, cells, pts) in enumerate(kept):
        if ra == rb:                                       # a loop: split it in the middle (node key -(idx + 1))
            mid = len(pts) // 2
            out.nodes[-(idx + 1)] = pts[mid]
            for part_a, part_b, sub in ((ra, -(idx + 1), pts[:mid + 1]), (-(idx + 1), rb, pts[mid:])):
                poly = _pull(fl, sub, idx, owner, out)
                out.roads.append((part_a, part_b, poly))
                out.cells.append(cells)
            continue
        ka, kb, ex = ra, rb, []
        for end, cell in ((0, ra), (1, rb)):
            p = port_end.get(cell)
            if p is None or cell in used_end:
                continue
            used_end.add(cell)
            if end == 0:
                pts, ka = [(p.x, p.z)] + pts, "p:" + p.key
            else:
                pts, kb = pts + [(p.x, p.z)], "p:" + p.key
            ex.append((p.x, p.z, p.exempt))
        poly = _pull(fl, pts, idx, owner, out, ex, cells)
        out.roads.append((ka, kb, poly))
        out.cells.append(cells)


def _single(fl: Field, kept: list[tuple], out: Plan) -> list[tuple]:
    """The chains without the needless ones: a loop from a junction back to it, and the longer of two chains between the
    same junctions, that stay within `near` of where they start and end: the way over the other one is as good."""
    near = RULES[fl.level].near
    first: dict[tuple[int, int], int] = {}
    for i, (ra, rb, cells, _p) in enumerate(kept):
        k = (min(ra, rb), max(ra, rb))
        if k not in first or len(cells) < len(kept[first[k]][2]):
            first[k] = i
    left = []
    for i, c in enumerate(kept):
        ra, rb, cells, _p = c
        a, b = fl.xy(ra), fl.xy(rb)
        if (ra == rb or first[(min(ra, rb), max(ra, rb))] != i) and \
                all(seg_dist(*fl.xy(m), *a, *b) <= near for m in cells):
            out.short.append(cells)
        else:
            left.append(c)
    return left


def _zip(fl: Field, kept: list[tuple], port_cells: set[int], close: set[tuple[int, ...]] | None = None) -> list[tuple]:
    """Two chains that run beside each other (within `near`) into the same junction for longer than `parallel_free` are
    one road up to there: the second ends on the first where they come together, a new junction. `close`: only these chains."""
    rl = RULES[fl.level]
    n = 0
    while n < len(kept):                                   # every chain against the others; cut ones are looked at again
        cut = None
        ra, rb, cells, _p = kept[n]
        for at, line in ((ra, cells), (rb, cells[::-1])) if ra != rb and (close is None or tuple(cells) in close) else ():
            for m, (oa, ob, other, _q) in enumerate(kept):
                if m == n or at not in (oa, ob) or oa == ob or len(other) < 3:
                    continue
                k = _together(fl, line, other if at == oa else other[::-1])
                if k is None or math.dist(fl.xy(at), fl.xy(line[k[0]])) <= rl.parallel_free - fl.h:
                    continue
                i, c = k
                need = rl.area_clear + rl.area_slack
                if min(fl.area_dist(*((u + v) / 2 for u, v in zip(fl.xy(c), fl.xy(line[i])))), fl.area_dist(*fl.xy(c))) < need:
                    continue
                if i >= len(line) - 1 or c in (oa, ob, ra, rb) or c in port_cells:
                    continue
                cut = (m, i, c, line, rb if at == ra else ra)
                break
            if cut:
                break
        if cut is None:
            n += 1
            continue
        m, i, c, line, far = cut
        oa, ob, other, q = kept[m]
        j = other.index(c)
        rest = [c] + line[i:]
        parts = [(oa, c, other[:j + 1], q[:1] + [fl.xy(x) for x in other[1:j + 1]]),
                 (c, ob, other[j:], [fl.xy(x) for x in other[j:-1]] + q[-1:]),
                 (c, far, rest, [fl.xy(x) for x in rest[:-1]] + [fl.xy(far)])]
        kept = [x for y, x in enumerate(kept) if y not in (m, n)] + parts
        n = 0
    return kept


def _together(fl: Field, line: list[int], other: list[int]) -> tuple[int, int] | None:
    """How far `line` stays within `near` of `other`, both from the same junction: its last such cell (index) and the
    nearest cell of `other`."""
    near, got = RULES[fl.level].near, None
    w = math.ceil(near / fl.h) + 2
    cells = [(*fl.xy(o), o) for o in other]
    mid = 1                                                # where the other one is by now
    for i in range(1, len(line)):
        x, z = fl.xy(line[i])
        d, mid = min((math.hypot(x - ox, z - oz), k) for k, (ox, oz, _o) in
                     enumerate(cells[max(1, mid - w):mid + w + 1], max(1, mid - w)))
        if d > near:
            break
        got = (i, cells[mid][2])
    return got


class _Owner(dict):
    """Mesh cell -> index of the chain it belongs to; `around(fl, c)`: the chain cells near a cell, kept once found."""

    def around(self, fl, c: int) -> list[tuple[int, float, float]]:
        got = self.__dict__.setdefault("_near", {}).get(c)
        if got is None:
            k = int(math.ceil(RULES[fl.level].near / fl.h))
            ci, cj, nx = c % fl.nx, c // fl.nx, fl.nx
            got = self._near[c] = [(self[m], *fl.xy(m)) for j in range(max(0, cj - k), min(fl.nz, cj + k + 1))
                                   for m in range(j * nx + max(0, ci - k), j * nx + min(nx, ci + k + 1)) if m in self]
        return got


def _chains(adj, nodes) -> list[tuple[int, int, list[int]]]:
    out = []
    seen_edges = set()
    for s in sorted(nodes):
        for m in adj[s]:
            e = (min(s, m), max(s, m))
            if e in seen_edges:
                continue
            cells = [s, m]
            seen_edges.add(e)
            prev, cur = s, m
            while cur not in nodes:
                nb = adj[cur]
                nxt = nb[0] if nb[0] != prev else nb[1]
                e = (min(cur, nxt), max(cur, nxt))
                if e in seen_edges:
                    break
                seen_edges.add(e)
                cells.append(nxt)
                prev, cur = cur, nxt
            out.append((s, cur, cells))
    return out


def _clear(fl: Field, ax, az, bx, bz, me: int, owner: dict[int, int], ends, ex=(), clear: float = 0.0) -> bool:
    """The straight piece keeps the clearances of its level (at least `clear` from areas) and stays off other roads' cells."""
    rl = RULES[fl.level]
    ln = math.hypot(bx - ax, bz - az)
    n = max(1, math.ceil(ln / 0.8))
    need_a = max(clear, rl.area_clear + rl.area_slack)
    need_c = rl.coast_clear + rl.coast_slack
    for i in range(n + 1):
        t = i / n
        x, z = ax + (bx - ax) * t, az + (bz - az) * t
        near = min((math.hypot(x - ex_x, z - ex_z) for ex_x, ex_z, ex_r in ex if
                    math.hypot(x - ex_x, z - ex_z) < ex_r), default=None)
        if near is not None:                               # near a port the road leaves: it may come closer to
            if fl.area_dist(x, z) < min(need_a, 0.5 * near) - EPS:   # the port's area, but not across its border
                return False
            continue
        if fl.area_dist(x, z) < need_a:
            return False
        if -fl.coast(x, z) < need_c:
            return False
        c = fl.cell(x, z)
        far = min(math.hypot(x - e[0], z - e[1]) for e in ends)
        if c is not None and far > rl.near + 1.0:
            o = owner.get(c)
            if o is not None and o != me:
                return False
        if c is not None and far > rl.parallel_free and _beside(fl, owner, me, c, x, z):
            return False
    return True


def _beside(fl, owner: _Owner, me: int, c: int, x: float, z: float) -> bool:
    """A cell of another road within `near` of (x, z): the piece would run beside it."""
    reach = RULES[fl.level].near + BESIDE_SLACK
    return any(o != me and math.hypot(ox - x, oz - z) < reach for o, ox, oz in owner.around(fl, c))


def _pull(fl: Field, pts, me, owner, out: Plan, ex=(), cells=()):
    """The chain pulled taut and smoothed. Where the taut line leaves a corner tighter than the least radius (a tight leg
    next to a junction), the Douglas-Peucker line (which keeps more room) is tried, then the shortest line near the chain
    (`_direct`), then the chain with its steps ironed out (`_ironed`); the one with the fewest such corners, then the
    least way beside another road is taken. On a level with a `roomy` clearance the lines are tried with that first, so a
    road keeps off the borders where there is room."""
    rl = RULES[fl.level]
    best = None
    lines = (_taut, _simplify)
    tries = [(line, clear) for clear in ((rl.roomy, 0.0) if rl.roomy else (0.0,)) for line in lines] + \
        [(_direct, 0.0), (_ironed, 0.0)]
    for line, clear in tries:
        poly = _smooth(fl, line(fl, pts, me, owner, ex, clear), me, owner, ex)
        sharp = sum(1 for k in range(1, len(poly) - 1) if _kink_radius(poly, k) < rl.fillet_min - SHARP_TOL)
        score = (sharp, _beside_len(fl, poly, me, owner))
        if best is None or score < best[0]:
            best = (score, poly)
        if score == (0, 0):
            break
    out.sharp += best[0][0]
    if best[0][1]:
        out.beside.add(tuple(cells))
    return best[1]


def _beside_len(fl: Field, poly, me: int, owner: "_Owner") -> int:
    """Half metres (about) of a finished road beside another one, away from its own ends."""
    n, far = 0, RULES[fl.level].parallel_free
    for (ax, az), (bx, bz) in zip(poly, poly[1:]):
        k = max(1, int(2 * math.hypot(bx - ax, bz - az)))
        for i in range(k):
            x, z = ax + (bx - ax) * i / k, az + (bz - az) * i / k
            if min(math.dist((x, z), poly[0]), math.dist((x, z), poly[-1])) > far - 0.5:
                c = fl.cell(x, z)
                n += c is not None and _beside(fl, owner, me, c, x, z)
    return n


def _direct(fl: Field, pts, me, owner, ex=(), clear: float = 0.0):
    """The shortest line with few corners over points on the chain and one cell beside it: slower than `_taut`, but it
    also finds the corner that sees both ways past a tight spot."""
    ends = (pts[0], pts[-1])
    first = 1 if ex and math.dist(pts[0], ex[0][:2]) < EPS else 0       # the stubs of ports stay
    last = 1 if ex and math.dist(pts[-1], ex[-1][:2]) < EPS else 0
    inner = pts[1:-1]
    step = max(1, math.ceil(len(inner) / DIRECT_POINTS))
    layers = [[pts[0]]] + [[q for q in ((x, z), (x - fl.h, z), (x + fl.h, z), (x, z - fl.h), (x, z + fl.h))
                            if fl.cell(*q) is not None] if first <= k < len(inner) - last else [(x, z)]
                           for k, (x, z) in enumerate(inner) if not k % step or k < first or k >= len(inner) - last]
    layers.append([pts[-1]])
    best: dict[tuple[int, int], tuple[float, tuple | None]] = {(0, 0): (0.0, None)}
    for j in range(1, len(layers)):
        for m, q in enumerate(layers[j]):
            far = sorted((got[0] + math.dist(layers[i][k], q) + CORNER_COST, i, k) for (i, k), got in best.items() if i < j)
            for d, i, k in far:
                if first <= i or j == 1:
                    if (j == len(layers) - 1 and last and i < j - 1) or \
                            not _clear(fl, *layers[i][k], *q, me, owner, ends, ex, clear):
                        continue
                    best[(j, m)] = (d, (i, k))
                    break
    at = (len(layers) - 1, 0)
    if at not in best:
        return pts
    out = []
    while at is not None:
        out.append(layers[at[0]][at[1]])
        at = best[at][1]
    return out[::-1]


def _ironed(fl: Field, pts, me, owner, ex=(), clear: float = 0.0):
    """Every few cells of the chain, each point drawn to the middle of its neighbours as long as that stays clear."""
    rl = RULES[fl.level]
    ends = (pts[0], pts[-1])
    step = max(1, round(1.5 * rl.arc_chord / fl.h))
    first = 1 if ex and math.dist(pts[0], ex[0][:2]) < EPS else 0       # the stub of a port stays straight
    p = pts[:first] + pts[first:-1:step] + [pts[-1]]
    for _ in range(IRON_ROUNDS):
        for k in range(1, len(p) - 1):
            q = ((p[k - 1][0] + p[k + 1][0]) / 2, (p[k - 1][1] + p[k + 1][1]) / 2)
            if _clear(fl, *p[k - 1], *q, me, owner, ends, ex, clear) and _clear(fl, *q, *p[k + 1], me, owner, ends, ex, clear):
                p[k] = q
    return p


def _taut(fl: Field, pts, me, owner, ex=(), clear: float = 0.0):
    """Pull a chain taut (string pulling): from each kept vertex jump to the farthest later vertex whose chord keeps
    the clearances (`_clear`), probed in growing steps and then halved back; the kept vertices are where the string
    touches an obstacle."""
    ends = (pts[0], pts[-1])
    n = len(pts)

    def vis(i, k):
        return _clear(fl, *pts[i], *pts[k], me, owner, ends, ex, clear)

    out = [pts[0]]
    i = 0
    while i < n - 1:
        if vis(i, n - 1):
            out.append(pts[-1])
            break
        good, step, k = i + 1, 1, i + 2
        bad = n - 1
        while k < n - 1:
            if vis(i, k):
                good = k
                step *= 2
                k = good + step
            else:
                bad = k
                break
        while bad - good > 1:
            m = (good + bad) // 2
            if vis(i, m):
                good = m
            else:
                bad = m
        out.append(pts[good])
        i = good
    return out


def _simplify(fl: Field, pts, me, owner, ex=(), clear: float = 0.0):
    tol = RULES[fl.level].dp_tol
    ends = (pts[0], pts[-1])
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        ax, az = pts[a]
        bx, bz = pts[b]
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            d = seg_dist(pts[i][0], pts[i][1], ax, az, bx, bz)
            if d > best:
                best, bi = d, i
        if best <= tol and _clear(fl, ax, az, bx, bz, me, owner, ends, ex, clear):
            continue
        if best <= tol:
            bi = (a + b) // 2
        keep[bi] = True
        stack.append((a, bi))
        stack.append((bi, b))
    return [p for p, k in zip(pts, keep) if k]


def fillet(pts: list[tuple[float, float]], rmax: float, rmin: float, ok=None,
           ends_free: bool = True, chord: float = AVENUE.arc_chord) -> tuple[list[tuple[float, float]], int]:
    """Round the corners of a polyline with circular arcs. `ok(ax, az, bx, bz)` checks a straight piece; a corner whose
    arc fails it gets a smaller radius. Returns the points and the number of corners left below `rmin`."""
    if len(pts) < 3:
        return list(pts), 0
    pts = list(pts)
    # drop vertices whose fillet could not reach rmin when the chord is clear
    changed = True
    while changed and len(pts) > 2:
        changed = False
        radii = _radii(pts, rmax, ends_free)
        for k in range(1, len(pts) - 1):
            if radii[k] < rmin and (ok is None or ok(*pts[k - 1], *pts[k + 1])):
                del pts[k]
                changed = True
                break
    out = [pts[0]]
    sharp = 0
    radii = _radii(pts, rmax, ends_free)
    for k in range(1, len(pts) - 1):
        (ax, az), (vx, vz), (bx, bz) = pts[k - 1], pts[k], pts[k + 1]
        r = min(rmax, radii[k])
        arc = None
        while r > 0.3:
            arc = _arc(ax, az, vx, vz, bx, bz, r, chord)
            if arc is None:
                break
            if ok is None or all(ok(*p, *q) for p, q in zip(arc, arc[1:])):
                break
            r = rmin if r > rmin + 1e-6 and r * 0.9 < rmin else r * 0.9    # try exactly rmin before going below
            arc = None
        if arc is None:
            out.append((vx, vz))
            if _turn(ax, az, vx, vz, bx, bz) > math.radians(3):
                sharp += 1
            continue
        if r < rmin - 1e-6:
            sharp += 1
        out.extend(arc)
    out.append(pts[-1])
    return out, sharp


def _turn(ax, az, vx, vz, bx, bz) -> float:
    d1 = (vx - ax, vz - az)
    d2 = (bx - vx, bz - vz)
    l1, l2 = math.hypot(*d1), math.hypot(*d2)
    if l1 < EPS or l2 < EPS:
        return 0.0
    c = (d1[0] * d2[0] + d1[1] * d2[1]) / (l1 * l2)
    return math.acos(max(-1.0, min(1.0, c)))


def _radii(pts, rmax: float, ends_free: bool) -> list[float]:
    """Largest fillet radius per vertex (up to rmax): each leg is shared by the fillets at its two ends in proportion
    to the tangent lengths they want (a free polyline end claims nothing)."""
    n = len(pts)
    th = [0.0] * n
    want = [0.0] * n
    for k in range(1, n - 1):
        th[k] = _turn(*pts[k - 1], *pts[k], *pts[k + 1])
        want[k] = rmax * math.tan(min(th[k], math.pi - 1e-3) / 2) if th[k] > 1e-3 else 0.0
    if not ends_free and n > 2:
        want[0], want[-1] = want[1], want[-2]
    t = [math.inf] * n
    for i in range(n - 1):
        ln = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
        a, b = want[i], want[i + 1]
        sa, sb = (a, b) if a + b <= ln or a + b <= 0 else (ln * a / (a + b), ln * b / (a + b))
        t[i] = min(t[i], sa if a > 0 else ln)
        t[i + 1] = min(t[i + 1], sb if b > 0 else ln)
    out = [math.inf] * n
    for k in range(1, n - 1):
        if th[k] > 1e-3:
            out[k] = t[k] / math.tan(min(th[k], math.pi - 1e-3) / 2)
    return out


def _arc(ax, az, vx, vz, bx, bz, r, chord: float = AVENUE.arc_chord):
    th = _turn(ax, az, vx, vz, bx, bz)
    if th < 1e-3 or th > math.pi - 1e-3:
        return None
    t = r * math.tan(th / 2)
    l1, l2 = math.hypot(vx - ax, vz - az), math.hypot(bx - vx, bz - vz)
    if t > l1 + 1e-6 or t > l2 + 1e-6:
        return None
    u1 = ((vx - ax) / l1, (vz - az) / l1)
    u2 = ((bx - vx) / l2, (bz - vz) / l2)
    p1 = (vx - u1[0] * t, vz - u1[1] * t)
    p2 = (vx + u2[0] * t, vz + u2[1] * t)
    cross = u1[0] * u2[1] - u1[1] * u2[0]
    sgn = 1.0 if cross > 0 else -1.0
    # centre: from p1 perpendicular to u1 towards the turn
    cx, cz = p1[0] - sgn * u1[1] * r, p1[1] + sgn * u1[0] * r
    a1 = math.atan2(p1[1] - cz, p1[0] - cx)
    step = max(ARC_STEP, 2 * math.asin(min(1.0, chord / (2 * r))))    # chords of at least `chord`
    steps = max(1, int(math.ceil(th / step)))
    pts = []
    for i in range(steps + 1):
        a = a1 + sgn * th * i / steps
        pts.append((cx + r * math.cos(a), cz + r * math.sin(a)))
    pts[0], pts[-1] = p1, p2
    return pts


def _smooth(fl: Field, pts, me, owner, ex=()):
    ends = (pts[0], pts[-1])
    rl = RULES[fl.level]

    def ok(ax, az, bx, bz):
        return _clear(fl, ax, az, bx, bz, me, owner, ends, ex)

    poly, _sharp = fillet(pts, rl.fillet_max, rl.fillet_min, ok, chord=rl.arc_chord)
    return _tidy(_relax(_tidy(poly), ok, rl.fillet_min))


def _tidy(poly):
    """A line without its doubled points and the ones on a straight way, which would hide a corner from `_relax`."""
    p = [poly[0]] + [q for a, q in zip(poly, poly[1:-1]) if math.dist(a, q) > 0.05] + [poly[-1]]
    if len(p) > 2 and math.dist(p[-2], p[-1]) <= 0.05:
        del p[-2]
    out = [p[0]]
    for k in range(1, len(p) - 1):
        if _turn(*out[-1], *p[k], *p[k + 1]) > 1e-3:
            out.append(p[k])
    return out + [p[-1]]


def _kink_radius(p, k) -> float:
    """Radius of the circle a joint stands for: shorter leg / (2 sin(turn / 2)); inf when nearly straight."""
    th = _turn(*p[k - 1], *p[k], *p[k + 1])
    if th < math.radians(6):
        return math.inf
    ln = min(math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]),
             math.hypot(p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]))
    return ln / (2 * math.sin(th / 2))


def _relax(poly, ok, rmin: float = AVENUE.fillet_min, rounds: int = 200):
    """Joints left tighter than rmin (where two arcs meet, or an arc meets a short straight) are dropped when the chord
    over them is clear, else pulled halfway to their neighbours' midpoint when that stays clear, the tightest first;
    the turn spreads to the longer neighbouring legs."""
    p = list(poly)
    for _ in range(rounds):
        bad = sorted((r, k) for k in range(1, len(p) - 1) if (r := _kink_radius(p, k)) < rmin + RELAX_MARGIN)
        done = True
        for r0, k in bad:
            def local(pp, lo, hi):
                return min((_kink_radius(pp, m) for m in range(max(1, lo), min(len(pp) - 1, hi))), default=math.inf)
            trial = p[:k] + p[k + 1:]                      # (`ok` last, here and below: it costs most)
            if local(trial, k - 2, k + 2) > r0 + 1e-6 and (ok is None or ok(*p[k - 1], *p[k + 1])):
                p = trial
                done = False
                break
            # pull the joint (or a neighbour) part of the way towards its own neighbours' midpoint (Laplacian
            # smoothing) when that stays clear and widens the tightest joint around
            moved = False
            for m in (k, k - 1, k + 1):
                if not 0 < m < len(p) - 1:
                    continue
                mx, mz = (p[m - 1][0] + p[m + 1][0]) / 2, (p[m - 1][1] + p[m + 1][1]) / 2
                cands = [(p[m][0] + (mx - p[m][0]) * t, p[m][1] + (mz - p[m][1]) * t) for t in (0.5, 0.25, 0.8)]
                cands += [(p[m][0] + e * math.cos(a * math.pi / 4), p[m][1] + e * math.sin(a * math.pi / 4))
                          for e in (0.15, 0.3, 0.6) for a in range(8)]     # else a small local search
                base = min(r0, local(p, k - 2, k + 3))
                best = None
                for q in cands:
                    trial = p[:m] + [q] + p[m + 1:]
                    v = local(trial, k - 2, k + 3)
                    if v > base + 1e-6 and (best is None or v > best[0]) and \
                            (ok is None or (ok(*p[m - 1], *q) and ok(*q, *p[m + 1]))):
                        best = (v, trial)
                        if v >= rmin + RELAX_MARGIN:
                            break
                if best is not None:
                    p = best[1]
                    moved = True
                    break
            if moved:
                done = False
                break
        if done:
            break
    return p
