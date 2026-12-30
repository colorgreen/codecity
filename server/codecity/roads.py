"""Avenue planning on an island (docs/contract.md, "Road network", "Planning"): traffic is routed over the free
ground and the roads are what the traffic uses.

Mesh. The routing mesh is the 8-connected grid of the island's coast field (`terrain.Field`, FIELD_CELL apart). A
cell is free when it keeps AREA_CLEAR from every top-level area rectangle and COAST_CLEAR from the coast (read from
the 1-Lipschitz coast field). Its cost per metre prefers the middle of the gaps: 1 + MID_W (1 - c/MID_D)^2 with c the
clearance above the minimum, plus the same term for the coast.

Planning (contract "Planning"): every demand (port, port, weight = imports and calls) goes nearly its shortest way,
and as much of it as that allows on roads others use too.
1. Reference. The shortest mesh path of a demand over the free ground, whatever is built (A* with an admissible
   straight-line heuristic: P. E. Hart, N. J. Nilsson, B. Raphael, "A Formal Basis for the Heuristic Determination of
   Minimum Cost Paths", IEEE Trans. Systems Science and Cybernetics 4(2):100-107, 1968). Its road may be at most
   DIRECT times that long, plus DIRECT_SLACK.
2. Bundling. The demands are routed heaviest first on the mesh cost above, where an edge that is a road already costs
   only REUSE of its length and a cell within NEAR of a road (not on it) NEAR_W times, so ways in one direction share a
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

Roads. The union of the used grid edges is a graph; its nodes are the ports and the cells of degree other than two
(junctions closer than MERGE_JUNCTIONS are merged); the chains between nodes are the roads. Unused edges are simply
never part of it. Each chain is pulled taut (string pulling: the farthest later vertex whose chord keeps the
clearances and stays clear of the other roads), then smoothed with circular fillets
(radius up to FILLET_MAX, at least FILLET_MIN where the legs allow it; vertices whose fillet would be smaller are
dropped when the chord is clear) and re-checked: a fillet that would break a clearance is made smaller. Where the
taut line leaves a corner that cannot be rounded to FILLET_MIN (a tight leg next to a junction), the chain is
simplified by Douglas-Peucker instead (D. H. Douglas, T. K. Peucker, "Algorithms for the reduction of the number of
points required to represent a digitized line or its caricature", The Canadian Cartographer 10(2):112-122, 1973;
tolerance DP_TOL), which keeps more room.
"""
from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field

from .terrain import Field, seg_dist

AREA_CLEAR = 2.0          # contract: avenues keep at least 2 from area borders
COAST_CLEAR = 4.0         # contract: and 4 from the coast
GRID_SLACK = 0.9          # extra clearance demanded of grid cells (a straight piece between cells passes closer)
COAST_SLACK = 1.6         # the published outline is a decimated contour: keep this much more from the field's zero
MID_D = 6.0
MID_W = 2.5
COAST_W = 0.4
DIRECT = 1.1              # a demand's road is at most this many times its shortest free-ground path (on the mesh)
DIRECT_SLACK = 2.0        # plus this (metres: a mesh cell)
REUSE = 0.35              # cost factor of a grid edge already used by a road
REUSE_STEPS = (REUSE, 0.6, 0.8, 1.0)   # a demand shares roads as eagerly as its DIRECT bound allows
ROUNDS = 2                # every demand is routed this many times, each time knowing the roads of all the others
NEAR = 5.0                # contract: parallel roads do not run closer than 5: they merge instead
NEAR_W = 1.8
PARALLEL_FREE = 12.0      # a taut piece farther than this from its chain's ends keeps NEAR from other roads' cells
BESIDE_SLACK = 0.5        # plus this (a cell stands for a road that is pulled taut later)
DP_TOL = 1.2
FILLET_MAX = 14.0
FILLET_MIN = 6.0          # contract: no corner sharper than a 6 m radius
ARC_STEP = math.radians(11.0)
RELAX_MARGIN = 0.2        # `_relax` widens joints up to FILLET_MIN + this (room for the 2-decimal rounding)
ARC_CHORD = 1.6           # arcs are sampled with chords at least this long (2-decimal rounding keeps their radius)
MERGE_JUNCTIONS = 4.5
STUB = 5.0                # length of the straight stub from a port out to the mesh
EPS = 1e-9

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
    stub: float = 0.0        # length of its straight stub (0: STUB)


@dataclass
class Plan:
    nodes: dict[int, tuple[float, float]] = field(default_factory=dict)        # cell -> position
    roads: list[tuple[int | str, int | str, list[tuple[float, float]]]] = field(default_factory=list)  # (a, b, pts)
    # a road end is a cell, a loop's middle (-k) or a port it starts at ("p:<port key>")
    stubs: list[tuple[str, int, list[tuple[float, float]]]] = field(default_factory=list)   # (port key, cell, pts)
    unreached: list[str] = field(default_factory=list)
    sharp: int = 0                                                             # corners left below FILLET_MIN
    cells: list[list[int]] = field(default_factory=list)                       # mesh cells of each road of `roads`
    short: list[list[int]] = field(default_factory=list)                       # chains lost where junctions merged


class Router:
    def __init__(self, fl: Field):
        self.fl = fl
        n = fl.nx * fl.nz
        self.n = n
        need_a = AREA_CLEAR + GRID_SLACK
        need_c = COAST_CLEAR + COAST_SLACK + GRID_SLACK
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
            if ca < MID_D:
                t = 1.0 - ca / MID_D
                m += MID_W * t * t
            if cc < MID_D:
                t = 1.0 - cc / MID_D
                m += COAST_W * t * t
            self.cost[k] = m
        self.used: dict[tuple[int, int], int] = {}         # grid edge -> number of demands on it
        self.road: dict[int, int] = {}                     # cell -> number of demands through it
        self.near: dict[int, int] = {}                     # cell -> number of road cells within NEAR
        self.closed: dict[tuple[int, int], int] = {}       # diagonals crossing a used diagonal
        self._nb: dict[int, list] = {}
        r = int(math.ceil(NEAR / fl.h))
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

    def snap(self, x: float, z: float, nx: float, nz: float, stub: float = 0.0) -> int | None:
        """Free cell for the end of a stub from (x, z) along (nx, nz)."""
        fl = self.fl
        best, best_d = None, math.inf
        s = stub or STUB
        for reach in (s, s + 1.5, s + 3.0, s - 1.5, s + 5.0, s + 8.0):
            px, pz = x + nx * reach, z + nz * reach
            c = fl.cell(px, pz)
            if c is None:
                continue
            ci, cj = c % fl.nx, c // fl.nx
            for dj in (-1, 0, 1):
                for di in (-1, 0, 1):
                    a, b = ci + di, cj + dj
                    if not (0 <= a < fl.nx and 0 <= b < fl.nz):
                        continue
                    m = b * fl.nx + a
                    if not self.free[m]:
                        continue
                    qx, qz = fl.xy(m)
                    d = math.hypot(qx - px, qz - pz)
                    if d < best_d - EPS:
                        best, best_d = m, d
            if best is not None:
                return best
        return None

    def search(self, src, dst: set[int], reuse: float | None = REUSE) -> list[int] | None:
        """Cheapest mesh path from any cell of `src` to any cell of `dst`: edges of roads cost `reuse` times, cells beside a
        road NEAR_W times; with `reuse` None the shortest path over the free ground, whatever is built. A single goal
        is searched with the straight-line heuristic (A*), several without."""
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
                    g[m] = ng
                    prev[m] = k
                    push(heap, (ng + hw * hypot(x0 + (m % nx) * h - tx, z0 + (m // nx) * h - tz) if hw else ng, m))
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
        c = rt.snap(p.x, p.z, p.nx, p.nz, p.stub)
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
    for rnd in range(ROUNDS):
        for d in order:
            ca, cb = d
            if rnd == 0:
                best = rt.search((ca,), {cb}, None)
                if best is None:
                    continue
                limit[d] = DIRECT * rt.length(best) + DIRECT_SLACK
            elif d in built:
                rt.commit(built.pop(d), -1)
            if d not in limit:
                continue
            got = None
            for reuse in REUSE_STEPS:
                path = rt.search((ca,), {cb}, reuse)
                if path is None:
                    break
                ln = rt.length(path)
                if got is None or ln < got[0] - EPS:
                    got = (ln, path)
                if ln <= limit[d] + EPS:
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
    _extract(fl, used, port_cells, out, port_end)
    joined = {k[2:] for a, b, _p in out.roads for k in (a, b) if isinstance(k, str)}
    for p in live:
        if p.key in joined:
            continue
        qx, qz = fl.xy(p.cell)
        out.stubs.append((p.key, p.cell, [(p.x, p.z), (qx, qz)]))
        out.nodes.setdefault(p.cell, (qx, qz))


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
def _extract(fl: Field, used: dict[tuple[int, int], int], port_cells: set[int], out: Plan, port_end: dict[int, Port] | None = None):
    """Roads from the used grid edges. A port whose cell ends a single road (`port_end`) becomes that road's end:
    its stub is the road's first leg (node key "p:<port key>"), so the turn onto the mesh is filleted too."""
    port_end = port_end or {}
    adj = _roads_graph(used)
    if not adj:
        for c in port_cells:
            out.nodes[c] = fl.xy(c)
        return
    nodes = {k for k, v in adj.items() if len(v) != 2} | (port_cells & set(adj))
    # merge junctions closer than MERGE_JUNCTIONS (short chains between them disappear)
    chains = _chains(adj, nodes)
    parent = {k: k for k in nodes}

    def find(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    for a, b, cells in chains:
        if a != b and (len(cells) - 1) * fl.h <= MERGE_JUNCTIONS:
            ra, rb = find(a), find(b)
            if ra != rb and not (ra in port_cells and rb in port_cells):     # two ports never merge
                # keep a port, else the cell of higher degree, else the smaller index
                key = lambda c: (c not in port_cells, -len(adj[c]), c)  # noqa: E731
                keep, drop = (ra, rb) if key(ra) <= key(rb) else (rb, ra)
                parent[drop] = keep
    owner: dict[int, int] = {}
    kept = []
    for a, b, cells in chains:
        ra, rb = find(a), find(b)
        if ra == rb and (len(cells) - 1) * fl.h <= MERGE_JUNCTIONS and a != b:
            out.short.append(cells)
            continue
        pts = [fl.xy(c) for c in cells]
        pts[0], pts[-1] = fl.xy(ra), fl.xy(rb)
        if ra != a:                                        # the end moved to the junction kept: no step back to it
            while len(pts) > 2 and math.dist(pts[0], pts[1]) <= MERGE_JUNCTIONS:
                del pts[1]
        if rb != b:
            while len(pts) > 2 and math.dist(pts[-1], pts[-2]) <= MERGE_JUNCTIONS:
                del pts[-2]
        kept.append((ra, rb, cells, pts))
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
        poly = _pull(fl, pts, idx, owner, out, ex)
        out.roads.append((ka, kb, poly))
        out.cells.append(cells)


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


def _clear(fl: Field, ax, az, bx, bz, me: int, owner: dict[int, int], ends, ex=()) -> bool:
    """The straight piece keeps the avenue clearances and stays off other roads' cells."""
    ln = math.hypot(bx - ax, bz - az)
    n = max(1, int(ln / 0.8))
    need_a = AREA_CLEAR + 0.15
    need_c = COAST_CLEAR + COAST_SLACK
    for i in range(n + 1):
        t = i / n
        x, z = ax + (bx - ax) * t, az + (bz - az) * t
        near = min((math.hypot(x - ex_x, z - ex_z) for ex_x, ex_z, ex_r in ex if
                    math.hypot(x - ex_x, z - ex_z) < ex_r), default=None)
        if near is not None:                               # near a port the road leaves: it may come closer to
            if fl.area_dist(x, z) < min(need_a, 0.5 * near):   # the port's area, but not across its border
                return False
            continue
        if fl.area_dist(x, z) < need_a:
            return False
        if -fl.coast(x, z) < need_c:
            return False
        c = fl.cell(x, z)
        far = min(math.hypot(x - e[0], z - e[1]) for e in ends)
        if c is not None and far > NEAR + 1.0:
            o = owner.get(c)
            if o is not None and o != me:
                return False
        if c is not None and far > PARALLEL_FREE and _beside(fl, owner, me, c, x, z):
            return False
    return True


def _beside(fl, owner: dict[int, int], me: int, c: int, x: float, z: float) -> bool:
    """A cell of another road within NEAR of (x, z): the piece would run beside it (contract: parallel roads keep 5)."""
    k = int(math.ceil(NEAR / fl.h))
    ci, cj = c % fl.nx, c // fl.nx
    for dj in range(-k, k + 1):
        for di in range(-k, k + 1):
            i, j = ci + di, cj + dj
            if not (0 <= i < fl.nx and 0 <= j < fl.nz):
                continue
            o = owner.get(j * fl.nx + i)
            if o is not None and o != me:
                ox, oz = fl.xy(j * fl.nx + i)
                if math.hypot(ox - x, oz - z) < NEAR + BESIDE_SLACK:
                    return True
    return False


def _pull(fl: Field, pts, me, owner, out: Plan, ex=()):
    """The chain pulled taut and smoothed; where the taut line leaves a corner its fillet cannot round to FILLET_MIN
    (a tight leg next to a junction), the Douglas-Peucker line (which keeps more room) is used instead."""
    probe = Plan()
    poly = _smooth(fl, _taut(fl, pts, me, owner, ex), me, owner, probe, ex)
    if probe.sharp:
        alt = Plan()
        poly2 = _smooth(fl, _simplify(fl, pts, me, owner, ex), me, owner, alt, ex)
        if alt.sharp < probe.sharp:
            poly, probe = poly2, alt
    out.sharp += probe.sharp
    return poly


def _taut(fl: Field, pts, me, owner, ex=()):
    """Pull a chain taut (string pulling): from each kept vertex jump to the farthest later vertex whose chord keeps
    the clearances (`_clear`), probed in growing steps and then halved back; the kept vertices are where the string
    touches an obstacle."""
    ends = (pts[0], pts[-1])
    n = len(pts)

    def vis(i, k):
        return _clear(fl, *pts[i], *pts[k], me, owner, ends, ex)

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


def _simplify(fl: Field, pts, me, owner, ex=()):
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
        if best <= DP_TOL and _clear(fl, ax, az, bx, bz, me, owner, ends, ex):
            continue
        if best <= DP_TOL:
            bi = (a + b) // 2
        keep[bi] = True
        stack.append((a, bi))
        stack.append((bi, b))
    return [p for p, k in zip(pts, keep) if k]


def fillet(pts: list[tuple[float, float]], rmax: float, rmin: float, ok=None,
           ends_free: bool = True) -> tuple[list[tuple[float, float]], int]:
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
            arc = _arc(ax, az, vx, vz, bx, bz, r)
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


def _arc(ax, az, vx, vz, bx, bz, r):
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
    step = max(ARC_STEP, 2 * math.asin(min(1.0, ARC_CHORD / (2 * r))))    # chords of at least ARC_CHORD
    steps = max(1, int(math.ceil(th / step)))
    pts = []
    for i in range(steps + 1):
        a = a1 + sgn * th * i / steps
        pts.append((cx + r * math.cos(a), cz + r * math.sin(a)))
    pts[0], pts[-1] = p1, p2
    return pts


def _smooth(fl: Field, pts, me, owner, out: Plan, ex=()):
    ends = (pts[0], pts[-1])

    def ok(ax, az, bx, bz):
        return _clear(fl, ax, az, bx, bz, me, owner, ends, ex)

    poly, sharp = fillet(pts, FILLET_MAX, FILLET_MIN, ok)
    poly = _relax(poly, ok)
    out.sharp += sharp
    return poly


def _kink_radius(p, k) -> float:
    """Radius of the circle a joint stands for: shorter leg / (2 sin(turn / 2)); inf when nearly straight."""
    th = _turn(*p[k - 1], *p[k], *p[k + 1])
    if th < math.radians(6):
        return math.inf
    ln = min(math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]),
             math.hypot(p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]))
    return ln / (2 * math.sin(th / 2))


def _relax(poly, ok, rmin: float = FILLET_MIN, rounds: int = 200):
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
            if ok is None or ok(*p[k - 1], *p[k + 1]):
                trial = p[:k] + p[k + 1:]
                if local(trial, k - 2, k + 2) > r0 + 1e-6:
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
                    if ok is not None and not (ok(*p[m - 1], *q) and ok(*q, *p[m + 1])):
                        continue
                    trial = p[:m] + [q] + p[m + 1:]
                    v = local(trial, k - 2, k + 3)
                    if v > base + 1e-6 and (best is None or v > best[0]):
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
