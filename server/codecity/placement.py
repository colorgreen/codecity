"""Lots of an estate placed by their dependencies (layout version 8, docs/contract.md "Lots in an estate").

The task is the facility layout problem (the quadratic assignment problem of T. C. Koopmans and M. Beckmann,
"Assignment Problems and the Location of Economic Activities", Econometrica 25(1):53-76, 1957): put n buildings on
the lots of an estate so that the sum over pairs of (imports between them) x (their distance) is least. It is solved
the way facility planners and VLSI placers do it, constructively and then by local improvement, directly on the
street plan of the estate, so the distance that is minimised is the distance along its roads.

Street plan (a fishbone). Lots stand in rows; rows 2k and 2k+1 face each other across street k (fronts aligned to
it, so every lot has a short straight drive); one spine crosses every street in the middle: every row is split at the
same x into a west half, filled westwards from the spine, and an east half, filled eastwards, so the lot boundary at
the spine is shared by all rows and a lane runs there. The road distance of two lots is then

    |u_i - u_j|                          on the same street,
    |u_i| + |u_j| + |z_i - z_j|          otherwise (along the street to the spine, along it, along the other street),

with u the signed distance of the lot's centre from the spine and z the position of its street (rows of mean depth).

1. Construction, as in CORELAP (R. C. Lee and J. M. Moore, "CORELAP - Computerized Relationship Layout Planning",
   Journal of Industrial Engineering 18:195-200, 1967): the building with the highest total closeness rating (its
   weighted number of imports inside the estate) is placed first, at the spine of the middle street; then the
   unplaced building most strongly tied to the placed ones goes to the outer end of the half-row where its weighted
   distance to them (plus a weak pull to the middle of the estate and the pull of its pins) is least; half-rows have a
   capacity so the block stays near-square. Buildings tied to nothing and the spare lots come last, at the edges.
2. Improvement, as in CRAFT (G. C. Armour and E. S. Buffa, "A Heuristic Algorithm and Simulation Approach to Relative
   Location of Facilities", Management Science 9(2):294-309, 1963): pairwise exchanges of two lots and moves of one
   lot to the outer end of another half-row are applied while they lower the cost (weighted road distance + pins +
   AREA_COST x the block's area), first improvement, in a fixed order, at most MAX_PASSES passes and MAX_EVALS trial
   moves. A lot of another width shifts the lots behind it in its half-row (the legalisation of a row is the prefix sum
   of its widths, as in Tetris-style row legalisation of standard cells).
3. Pins (as the I/O pads of a VLSI placement): imports to buildings outside the lot group pull a lot towards the point
   where they leave it (the other estate's position, a sub-estate inside it), PIN_WEIGHT per import. They are known
   only once the estate stands somewhere, so the placement is refined then (`refine`): the four mirror images of the
   plan (which keep its rectangle) are tried, then the improvement runs again inside the same rectangle.

Deterministic: no randomness, ties by index (items come sorted by path).
"""
from __future__ import annotations

import math

AREA_COST = 0.1       # cost of one square metre of block (in import-metres): keeps the rows full and of one depth
CENTRE_PULL = 0.05    # pull of every building towards the middle of the estate (orders the unconnected ones)
PIN_WEIGHT = 0.25     # pull per import to a building outside the lot group, towards where it is
MAX_PASSES = 6
REFINE_PASSES = 3
MAX_EVALS = 60000
ASPECT = 1.15         # wanted width / depth of the block of lots
EPS = 1e-9


class Plan:
    """Lots (w, d) in rows split at the spine: `rows[r] = [west half, east half]`, each listing items from the spine
    outwards."""

    def __init__(self, sizes: list[tuple[float, float]], edges: dict[tuple[int, int], float],
                 keyed: list[bool] | None = None, aspect: float = ASPECT):
        self.n = len(sizes)
        self.aspect = aspect
        self.w = [s[0] for s in sizes]
        self.d = [s[1] for s in sizes]
        self.keyed = keyed if keyed is not None else [True] * self.n
        self.adj: list[list[tuple[int, float]]] = [[] for _ in range(self.n)]
        for (i, j), wt in sorted(edges.items()):
            if i != j and wt > 0:
                self.adj[i].append((j, wt))
                self.adj[j].append((i, wt))
        self.deg = [sum(wt for _j, wt in a) for a in self.adj]
        self.pins: list[list[tuple[float, float, float]]] = [[] for _ in range(self.n)]   # (u, z, weight)
        self.hbar = sum(self.d) / self.n if self.n else 1.0
        self.rows: list[list[list[int]]] = []
        self.cap_w: float | None = None          # the block may not grow past these (`refine`)
        self.cap_d: float | None = None
        self.hcap = (math.inf, math.inf)         # capacity of a west and an east half-row (`build`)

    # -- geometry of the cost model -----------------------------------------------------------------------------
    def _streets(self):
        """Street z per row (rows of mean depth, two rows per street) and the middle of the estate."""
        k = len(self.rows)
        self.zr = [(2 * (r // 2) + 1) * self.hbar if k > 1 else 0.0 for r in range(k)]
        self.zmid = (self.zr[0] + self.zr[-1]) / 2 if k > 1 else 0.0

    def _positions(self, h: int, lst: list[int]) -> dict[int, tuple[float, int]]:
        r, side = divmod(h, 2)
        out, acc = {}, 0.0
        w = self.w
        for i in lst:
            u = acc + w[i] / 2
            acc += w[i]
            out[i] = (-u if side == 0 else u, r)
        return out

    def _sync(self):
        self._streets()
        self.u = [0.0] * self.n
        self.row = [0] * self.n
        self.where: dict[int, int] = {}
        for r, halves in enumerate(self.rows):
            for side, lst in enumerate(halves):
                for i, (u, rr) in self._positions(2 * r + side, lst).items():
                    self.u[i], self.row[i] = u, rr
                    self.where[i] = 2 * r + side
        self.hw = [sum(self.w[i] for i in lst) for halves in self.rows for lst in halves]
        self.rh = [max((self.d[i] for lst in halves for i in lst), default=0.0) for halves in self.rows]
        self.area = self._area(self.hw, self.rh)

    def _dist(self, ui, ri, uj, rj) -> float:
        if ri >> 1 == rj >> 1:
            return abs(ui - uj)
        return abs(ui) + abs(uj) + abs(self.zr[ri] - self.zr[rj])

    def _own(self, i, u, r) -> float:
        """Cost of item i at (u, r) not shared with another item: centre pull and pins."""
        z = self.zr[r]
        c = CENTRE_PULL * (abs(u) + abs(z - self.zmid)) if self.keyed[i] else 0.0
        for pu, pz, wt in self.pins[i]:
            c += wt * (abs(u - pu) + abs(z - pz))
        return c

    @staticmethod
    def _area(hw, rh) -> float:
        west = max(hw[0::2], default=0.0)
        east = max(hw[1::2], default=0.0)
        return (west + east) * sum(rh)

    def size(self) -> tuple[float, float]:
        return max(self.hw[0::2], default=0.0) + max(self.hw[1::2], default=0.0), sum(self.rh)

    def cost(self) -> float:
        c = 0.0
        for i in range(self.n):
            c += self._own(i, self.u[i], self.row[i])
            for j, wt in self.adj[i]:
                if j > i:
                    c += wt * self._dist(self.u[i], self.row[i], self.u[j], self.row[j])
        return c + AREA_COST * self._area(self.hw, self.rh)

    # -- construction ---------------------------------------------------------------------------------------------
    def _options(self, aspect: float) -> list[int]:
        r0 = max(1, round(math.sqrt(sum(self.w) / max(self.hbar, EPS) / aspect)))
        return sorted({k for k in (r0 - 2, r0 - 1, r0, r0 + 1, r0 + 2) if 1 <= k <= self.n and (k == 1 or k % 2 == 0)})

    def _caps(self, rows: int) -> list[float]:
        base = max(max(self.w), sum(self.w) / (2 * rows))
        mw = min(self.w)
        return sorted({round(max(max(self.w), base + k * 0.5 * mw), 4) for k in range(-1, 5)})

    def _tries(self, aspects: list[float]) -> dict[float, tuple | None]:
        """Per wanted aspect, the construction that gives the smallest near-square block of that aspect (see `build`):
        (score, rows, half-row capacities, size), None when no construction fitted. Constructions are shared."""
        done: dict[tuple, tuple | None] = {}
        best: dict[float, tuple | None] = {}
        for asp in aspects:
            got = None
            for rows in self._options(asp):
                for cw in self._caps(rows):
                    for ce in self._caps(rows):
                        k = (rows, cw, ce)
                        if k not in done:
                            done[k] = ([[list(h[0]), list(h[1])] for h in self.rows], self.hcap, self.size()) \
                                if self._construct(rows, (cw, ce)) else None
                        if done[k] is None:
                            continue
                        lay, hcap, (w, d) = done[k]
                        score = w * d * (1.0 + 0.5 * abs(math.log(max(w, EPS) / max(d, EPS) / asp)))
                        if got is None or score < got[0] - EPS:
                            got = (score, lay, hcap, (w, d))
            best[asp] = got
        return best

    def build(self):
        """Construction for the row count and half-row capacity that give the smallest near-square block: even row
        counts around sqrt(total width / mean depth), the tightest capacity (from the mean half-row width up) at
        which every lot fits."""
        if self.n == 0:
            return
        best = self._tries([self.aspect])[self.aspect]
        if best is None:                          # nothing fitted: the loosest try as it came out
            self._construct(self._options(self.aspect)[-1], (math.inf, math.inf))
            best = (0.0, [[list(h[0]), list(h[1])] for h in self.rows], self.hcap, None)
        _score, self.rows, self.hcap, _size = best
        self._drop_empty()

    def shapes(self, aspects: list[float]) -> dict[float, tuple[float, float]]:
        """The size (w, d) `build` gives for each wanted aspect (an improvement inside it never grows it)."""
        out = {}
        for asp, got in self._tries(list(aspects)).items():
            if got is None:
                self._construct(self._options(asp)[-1], (math.inf, math.inf))
                self._drop_empty()
                self._sync()
                out[asp] = self.size()
            else:
                self.rows = [[list(h[0]), list(h[1])] for h in got[1]]
                self._drop_empty()
                self._sync()
                out[asp] = self.size()
        return out

    def _construct(self, rows: int, caps: tuple[float, float]) -> bool:
        """CORELAP-like construction into `rows` rows whose west and east halves are at most `caps` wide; False when
        a lot did not fit."""
        n = self.n
        self.rows = [[[], []] for _ in range(rows)]
        self.hcap = caps
        kw = [self.w[i] for i in range(n) if self.keyed[i]] or self.w
        share = sum(kw) / sum(self.w)
        kcap = [min(c, max(max(kw), c * share + 0.5 * max(kw))) for c in caps]   # buildings spread evenly
        self._sync()
        placed = [False] * n
        tie = [0.0] * n                       # weight to the placed items
        fits = True
        nxt = max(range(n), key=lambda i: (self.keyed[i], self.deg[i], self.w[i] * self.d[i], -i))
        for _k in range(n):
            i = nxt
            best = None
            lim = kcap if self.keyed[i] else caps
            room = [h for h in range(2 * rows) if self.hw[h] + self.w[i] <= lim[h & 1] + EPS]
            if not room:
                room = [h for h in range(2 * rows) if self.hw[h] + self.w[i] <= caps[h & 1] + EPS]
            if not room:
                fits = False
                room = list(range(2 * rows))
            for h in room:
                r, side = divmod(h, 2)
                u = self.hw[h] + self.w[i] / 2
                u = -u if side == 0 else u
                c = self._own(i, u, r)
                for j, wt in self.adj[i]:
                    if placed[j]:
                        c += wt * self._dist(u, r, self.u[j], self.row[j])
                c += AREA_COST * (caps[0] + caps[1]) * max(0.0, self.d[i] - self.rh[r])   # a deeper row
                c += 1e-6 * self.hw[h]                       # ties (spare lots always): the emptiest half-row
                key = (round(c, 9), h)
                if best is None or key < best[0]:
                    best = (key, h, u, r)
            _k2, h, u, r = best
            self.rows[r][h % 2].append(i)
            self.u[i], self.row[i], self.where[i] = u, r, h
            self.hw[h] += self.w[i]
            self.rh[r] = max(self.rh[r], self.d[i])
            placed[i] = True
            for j, wt in self.adj[i]:
                tie[j] += wt
            left = [j for j in range(n) if not placed[j]]
            if not left:
                break
            nxt = max(left, key=lambda j: (self.keyed[j], tie[j], self.deg[j], self.w[j] * self.d[j], -j))
        self.hcap = (max(caps[0], max(self.hw[0::2])), max(caps[1], max(self.hw[1::2])))
        return fits and all(h[0] or h[1] for h in self.rows)       # an empty row would break the street pairs

    def _drop_empty(self):
        self.rows = [halves for halves in self.rows if halves[0] or halves[1]]
        self._sync()

    # -- improvement ----------------------------------------------------------------------------------------------
    def _delta(self, change: dict[int, list[int]]) -> tuple[float, dict] | None:
        """Cost change if the half-rows in `change` held those lists (None if the block would outgrow its caps)."""
        w, d, U, ROW = self.w, self.d, self.u, self.row
        hw = list(self.hw)
        rh = list(self.rh)
        moved: dict[int, tuple[float, int]] = {}
        for h, lst in change.items():
            r, side = h >> 1, h & 1
            acc = 0.0
            for i in lst:
                u = acc + w[i] / 2
                acc += w[i]
                if side == 0:
                    u = -u
                if u != U[i] or r != ROW[i]:
                    moved[i] = (u, r)
            if acc > self.hcap[h & 1] + 1e-6 and acc > self.hw[h] + 1e-6:
                return None                      # a half-row may not outgrow its capacity
            hw[h] = acc
        for r in {h >> 1 for h in change}:
            west = change.get(2 * r, self.rows[r][0])
            east = change.get(2 * r + 1, self.rows[r][1])
            rh[r] = max(max((d[i] for i in west), default=0.0), max((d[i] for i in east), default=0.0))
        west, east = max(hw[0::2], default=0.0), max(hw[1::2], default=0.0)
        if self.cap_w is not None and (west + east > self.cap_w + 1e-6 or sum(rh) > self.cap_d + 1e-6):
            return None
        da = AREA_COST * ((west + east) * sum(rh) - self.area)
        if not moved:
            return da, moved
        zr = self.zr
        old = new = 0.0
        own = self._own
        for i, (u, r) in moved.items():
            ui, ri = U[i], ROW[i]
            old += own(i, ui, ri)
            new += own(i, u, r)
            si, s2 = ri >> 1, r >> 1
            zi, z2 = zr[ri], zr[r]
            for j, wt in self.adj[i]:
                m = moved.get(j)
                if m is not None:
                    if j < i:
                        continue
                    uj2, rj2 = m
                else:
                    uj2, rj2 = U[j], ROW[j]
                uj, rj = U[j], ROW[j]
                old += wt * (abs(ui - uj) if si == rj >> 1 else abs(ui) + abs(uj) + abs(zi - zr[rj]))
                new += wt * (abs(u - uj2) if s2 == rj2 >> 1 else abs(u) + abs(uj2) + abs(z2 - zr[rj2]))
        return new - old + da, moved

    def _apply(self, change: dict[int, list[int]]):
        for h, lst in change.items():
            self.rows[h // 2][h % 2] = list(lst)
        self._sync()

    def _lst(self, h: int) -> list[int]:
        return self.rows[h // 2][h % 2]

    def improve(self, passes: int = MAX_PASSES, evals: int = MAX_EVALS):
        n = self.n
        if n < 2:
            return
        budget = evals
        for _p in range(passes):
            better = False
            for a in range(n):
                for b in range(a + 1, n):
                    if budget <= 0:
                        return
                    if not self.keyed[a] and not self.keyed[b]:
                        continue
                    same = (self.w[a], self.d[a]) == (self.w[b], self.d[b])
                    if same and not self.adj[a] and not self.adj[b] and not self.pins[a] and not self.pins[b]:
                        continue
                    if not same and abs((self.row[a] >> 1) - (self.row[b] >> 1)) > 1:
                        continue                 # lots of other sizes: exchanged within neighbouring streets
                    ha, hb = self.where[a], self.where[b]
                    if ha == hb:
                        lst = list(self._lst(ha))
                        ia, ib = lst.index(a), lst.index(b)
                        lst[ia], lst[ib] = b, a
                        change = {ha: lst}
                    else:
                        la, lb = list(self._lst(ha)), list(self._lst(hb))
                        la[la.index(a)] = b
                        lb[lb.index(b)] = a
                        change = {ha: la, hb: lb}
                    budget -= 1
                    got = self._delta(change)
                    if got is not None and got[0] < -1e-7:
                        self._apply(change)
                        better = True
                for h in range(2 * len(self.rows)):            # move a to the outer end of another half-row
                    if budget <= 0:
                        return
                    ha = self.where[a]
                    if h == ha:
                        continue
                    la = [x for x in self._lst(ha) if x != a]
                    lb = list(self._lst(h)) + [a]
                    budget -= 1
                    got = self._delta({ha: la, h: lb})
                    if got is not None and got[0] < -1e-7:
                        self._apply({ha: la, h: lb})
                        better = True
            if not better:
                break
        self._spares_out()
        self._drop_empty()

    def _spares_out(self):
        """Spare lots to the outer ends of their half-rows (the buildings stay in their order, closer to the spine),
        so the estate has no gaps between its houses."""
        for halves in self.rows:
            for side in (0, 1):
                lst = halves[side]
                halves[side] = [i for i in lst if self.keyed[i]] + [i for i in lst if not self.keyed[i]]
        self._sync()

    # -- mirror images --------------------------------------------------------------------------------------------
    def flipped(self, fx: bool, fz: bool) -> list[list[list[int]]]:
        rows = [[list(h[1]), list(h[0])] if fx else [list(h[0]), list(h[1])] for h in self.rows]
        if fx:
            self.hcap = (self.hcap[1], self.hcap[0])
        return rows[::-1] if fz else rows

    # -- geometry -------------------------------------------------------------------------------------------------
    def rects(self) -> tuple[float, float, float, list[tuple[float, float, float, float]]]:
        """(width, depth, spine x, rect (x, z, w, d) per item) of the block, minimum corner at (0, 0). Rows 2k and
        2k+1 face each other across their street: the lots of row 2k stand at the south edge of their row, those of
        row 2k+1 at its north edge (a lone row: north)."""
        out: list[tuple[float, float, float, float] | None] = [None] * self.n
        west = max(self.hw[0::2], default=0.0)
        width, depth = self.size()
        z = 0.0
        k = len(self.rows)
        for r, (wl, el) in enumerate(self.rows):
            h = self.rh[r]
            south = r % 2 == 0 and r + 1 < k
            acc = 0.0
            for i in wl:
                acc += self.w[i]
                out[i] = (west - acc, z + (h - self.d[i] if south else 0.0), self.w[i], self.d[i])
            acc = 0.0
            for i in el:
                out[i] = (west + acc, z + (h - self.d[i] if south else 0.0), self.w[i], self.d[i])
                acc += self.w[i]
            z += h
        return width, depth, west, out

    def set_pins(self, pins: dict[int, list[tuple[float, float, float]]]):
        """Pins in block coordinates (x, z, weight); converted to (u, street z) of the current plan."""
        _w, _d, spine, _r = self.rects()
        self.pins = [[] for _ in range(self.n)]
        for i, lst in pins.items():
            self.pins[i] = [(x - spine, z, wt) for x, z, wt in lst]


def arrange(sizes: list[tuple[float, float]], edges: dict[tuple[int, int], float],
            keyed: list[bool] | None = None, aspect: float = ASPECT, improve: bool = True,
            capped: bool = False) -> Plan:
    """A new plan for lots of the given sizes (w, d) and import weights between them (index pairs). `aspect`: the
    wanted width / depth of the block; `improve=False`: the construction alone; `capped`: the improvement stays inside
    the constructed rectangle (the plates of a split estate try several shapes by their construction, then the chosen
    one is improved without growing)."""
    p = Plan(sizes, edges, keyed, aspect)
    p.build()
    if improve:
        if capped:
            p._sync()
            p.cap_w, p.cap_d = p.size()
        p.improve()
        p.cap_w = p.cap_d = None
    return p


def shapes(sizes: list[tuple[float, float]], edges: dict[tuple[int, int], float], keyed: list[bool] | None,
           aspects: list[float]) -> dict[float, tuple[float, float]]:
    """The size of the block `arrange(..., aspect, capped=True)` makes at most, for each wanted aspect."""
    if not sizes:
        return {a: (0.0, 0.0) for a in aspects}
    return Plan(sizes, edges, keyed).shapes(aspects)


def refine(p: Plan, pins: dict[int, list[tuple[float, float, float]]]) -> bool:
    """Refine a plan for its pins (block coordinates) inside its current rectangle: the best of its four mirror
    images, then the improvement. True when the plan changed."""
    if p.n == 0 or not any(pins.values()):
        return False
    w0, d0 = p.size()
    p.set_pins(pins)
    base = [[list(h[0]), list(h[1])] for h in p.rows]
    best = None
    for fx in (False, True):
        for fz in (False, True):
            p.rows = p.flipped(fx, fz) if (fx or fz) else [[list(h[0]), list(h[1])] for h in base]
            p._sync()
            p.set_pins(pins)
            c = p.cost()
            if best is None or c < best[0] - 1e-7:
                best = (c, fx, fz)
            p.rows = [[list(h[0]), list(h[1])] for h in base]
            p._sync()
    _c, fx, fz = best
    if fx or fz:
        p.rows = p.flipped(fx, fz)
        p._sync()
    p.set_pins(pins)
    p.cap_w, p.cap_d = w0, d0
    p.improve(passes=REFINE_PASSES)
    p.cap_w = p.cap_d = None
    changed = [[h[0], h[1]] for h in p.rows] != base
    return changed
