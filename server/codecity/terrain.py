"""The terrain (docs/contract.md, "The land"): the river, the coasts of the islands, the geometry of
bridges, piers and ferries. Pure functions of the persisted layout (area rectangles, bridge positions) and the
project key; nothing here is persisted.

River. The centreline is the graph z = r(x) of a sum of two sines whose amplitudes, wavelengths and phases come from
a hash of the project key (a deterministic meander, RIVER_AMP / RIVER_WAVE). Width RIVER_WIDTH. Islands of bank -1
(backends) lie north of it (z < r(x)), bank +1 (frontends) south. The curve is x-monotone with slope below 0.6 and
curvature radius above 80 m, so the nearest point of the centreline to p lies within |z - r(x)| of x; the signed
distance is found by Newton steps on the squared distance from t = x.

Coast. An island is the set {f <= 0} of a scalar field (a signed-distance construction with the quadratic
polynomial smooth minimum of I. Quilez, "smooth minimum", iquilezles.org/articles/smin, web article without a date):

    f(p) = smax(u(p) - M, W/2 - s(p), K_BANK),   u = smin over {top-level area rectangles, the capsules of their
                                                  minimum spanning tree, the riverside strip} of the distance to it

with the polynomial smooth minimum/maximum (blend K_BLEND / K_BANK), M = COAST_MARGIN + COAST_EXTRA and s the signed
distance to the river (positive on the island's bank). On the grid, the land of u - M is then closed (morphological
closing by a disc of radius CLOSE_R, `_closing`) before the river term is applied, so no bay and no neck between the
districts of one island is narrower than about 2 CLOSE_R. Every term is 1-Lipschitz and so is f, hence f(p) <= -c
implies that p is at least c from the coast; the router uses this. The capsules make the island one piece whatever
the gaps between its districts, the strip (from the island's ground down to the river, over the bank span of its
bridges) makes the riverside coast follow the river bank. The outline is the zero contour of f found by marching
squares (the 2-D analogue of marching cubes, W. E. Lorensen and H. E. Cline, SIGGRAPH 1987, Computer Graphics
21(4):163-169; linear interpolation along the cell edges) on a grid aligned to world multiples of FIELD_CELL, then decimated to the points where
it crosses the lattice lines x = kL, z = kL. Both steps are local: ground that did not change keeps its contour
points, so a move or growth only changes the coast near the change (the lattice L is persisted per island and grows
only when an island would get more than MAX_OUTLINE points). Outlines are counter-clockwise seen from above (+Y), i.e.
with a negative shoelace sum in (x, z).

Bridges. A bridge at river position x = pos crosses perpendicular to the centreline: its backend end (the gate node,
where the toll houses stand) and its far end (the bridgehead) lie BRIDGEHEAD_INLAND inland of each bank on the normal
through (pos, r(pos)). A pier starts at the gate node and ends PIER_REACH into the water.
"""
from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass, field

RIVER_WIDTH = 34.0          # contract: at least 30
RIVER_AMP = (16.0, 26.0)    # main meander amplitude range
RIVER_WAVE = (380.0, 460.0)
RIVER_AMP2 = (2.0, 4.0)     # secondary wiggle
RIVER_WAVE2 = (160.0, 210.0)
RIVER_STEP = 8.0            # sampling of the published centreline
COAST_MARGIN = 12.0         # contract: from any area to the coast at least 12
COAST_EXTRA = 3.5           # field margin above COAST_MARGIN (smoothing, decimation and the bank blend eat into it)
K_BLEND = 18.0              # smooth union of the ground pieces (fillets in concave corners of the coast)
K_BANK = 8.0                # smooth intersection with the river bank
FIELD_CELL = 2.0            # marching-squares / routing grid
MAX_OUTLINE = 240
LATTICES = (8.0, 10.0, 12.0, 14.0, 16.0, 20.0, 24.0, 32.0, 40.0)
BRIDGEHEAD_INLAND = 3.0     # bridge ends stand this far inland of the bank
PIER_REACH = 0.4            # a pier reaches this share of the river width into the water
CLOSE_R = 26.0              # closing radius of the coast: no bay or neck narrower than about 2 x this
STRIP_DEPTH = 60.0          # the riverside strip reaches this far inland from the river (it blends into the ground)
EPS = 1e-9


def _seed(key: str) -> list[float]:
    h = hashlib.sha1(("river:" + key).encode()).digest()
    return [b / 255.0 for b in h]


# ------------------------------------------------------------------------------------------------------------- river
@dataclass(frozen=True)
class River:
    a1: float
    l1: float
    p1: float
    a2: float
    l2: float
    p2: float
    width: float = RIVER_WIDTH

    @classmethod
    def for_project(cls, key: str) -> "River":
        s = _seed(key)
        lerp = lambda r, t: r[0] + (r[1] - r[0]) * t          # noqa: E731
        return cls(lerp(RIVER_AMP, s[0]), lerp(RIVER_WAVE, s[1]), 2 * math.pi * s[2],
                   lerp(RIVER_AMP2, s[3]), lerp(RIVER_WAVE2, s[4]), 2 * math.pi * s[5])

    def z(self, x: float) -> float:
        return (self.a1 * math.sin(2 * math.pi * x / self.l1 + self.p1) +
                self.a2 * math.sin(2 * math.pi * x / self.l2 + self.p2))

    def dz(self, x: float) -> float:
        k1, k2 = 2 * math.pi / self.l1, 2 * math.pi / self.l2
        return self.a1 * k1 * math.cos(k1 * x + self.p1) + self.a2 * k2 * math.cos(k2 * x + self.p2)

    def ddz(self, x: float) -> float:
        k1, k2 = 2 * math.pi / self.l1, 2 * math.pi / self.l2
        return -self.a1 * k1 * k1 * math.sin(k1 * x + self.p1) - self.a2 * k2 * k2 * math.sin(k2 * x + self.p2)

    def nearest(self, x: float, z: float) -> tuple[float, float]:
        """(t, distance) of the nearest centreline point (t, r(t)) to (x, z)."""
        d0 = abs(z - self.z(x))
        t = x
        for _ in range(6):
            rz = self.z(t) - z
            r1 = self.dz(t)
            g1 = (t - x) + rz * r1
            g2 = 1.0 + r1 * r1 + rz * self.ddz(t)
            if g2 <= 0.2:
                g2 = 0.2
            step = g1 / g2
            t -= step
            if t < x - d0:
                t = x - d0
            elif t > x + d0:
                t = x + d0
            if abs(step) < 1e-4:
                break
        return t, math.hypot(t - x, self.z(t) - z)

    def side(self, x: float, z: float) -> int:
        return -1 if z < self.z(x) else 1

    def signed(self, x: float, z: float, bank: int) -> float:
        """Distance to the centreline, positive on `bank` (-1 north, +1 south)."""
        _t, d = self.nearest(x, z)
        return d if self.side(x, z) == bank else -d

    def tangent(self, x: float) -> tuple[float, float]:
        d = self.dz(x)
        n = math.hypot(1.0, d)
        return 1.0 / n, d / n

    def normal(self, x: float) -> tuple[float, float]:
        """Unit normal pointing south (+z side)."""
        tx, tz = self.tangent(x)
        return -tz, tx

    def points(self, x0: float, x1: float) -> list[list[float]]:
        n = max(2, int(math.ceil((x1 - x0) / RIVER_STEP)) + 1)
        pts = [(x0 + (x1 - x0) * i / (n - 1), 0.0) for i in range(n)]
        pts = [(x, self.z(x)) for x, _ in pts]
        keep = douglas_peucker(pts, 0.15)
        return [[round(x, 2), round(z, 2)] for x, z in keep]

    def rect_clearance(self, x: float, z: float, w: float, d: float, bank: int) -> float:
        """Smallest signed distance (positive on `bank`) of the rectangle to the centreline."""
        best = math.inf
        n = max(2, int(math.ceil(w / 4.0)) + 1)
        edge_z = z + d if bank < 0 else z            # the edge facing the river
        for i in range(n):
            px = x + w * i / (n - 1)
            best = min(best, self.signed(px, edge_z, bank))
        # the curve may bulge towards a side edge: check the side edges too
        m = max(2, int(math.ceil(d / 4.0)) + 1)
        for px in (x, x + w):
            for j in range(m):
                best = min(best, self.signed(px, z + d * j / (m - 1), bank))
        return best


def douglas_peucker(pts: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    if len(pts) <= 2:
        return list(pts)
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, az = pts[a]
        bx, bz = pts[b]
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            dd = seg_dist(pts[i][0], pts[i][1], ax, az, bx, bz)
            if dd > best:
                best, bi = dd, i
        if best > tol and bi > 0:
            keep[bi] = True
            stack.append((a, bi))
            stack.append((bi, b))
    return [p for p, k in zip(pts, keep) if k]


# ----------------------------------------------------------------------------------------------------------- helpers
def seg_dist(px, pz, ax, az, bx, bz) -> float:
    dx, dz = bx - ax, bz - az
    ll = dx * dx + dz * dz
    if ll < EPS:
        return math.hypot(px - ax, pz - az)
    t = ((px - ax) * dx + (pz - az) * dz) / ll
    t = 0.0 if t < 0 else 1.0 if t > 1 else t
    return math.hypot(px - ax - t * dx, pz - az - t * dz)


def rect_dist(px, pz, x0, z0, x1, z1) -> float:
    dx = x0 - px if px < x0 else (px - x1 if px > x1 else 0.0)
    dz = z0 - pz if pz < z0 else (pz - z1 if pz > z1 else 0.0)
    return math.hypot(dx, dz)


def rect_gap(a, b) -> float:
    """Clear distance between two rectangles (x0, z0, x1, z1); 0 when they touch or overlap."""
    dx = max(b[0] - a[2], a[0] - b[2], 0.0)
    dz = max(b[1] - a[3], a[1] - b[3], 0.0)
    return math.hypot(dx, dz)


def smin(a: float, b: float, k: float) -> float:
    h = k - abs(a - b)
    if h <= 0:
        return a if a < b else b
    h /= k
    return (a if a < b else b) - h * h * k * 0.25


def smax(a: float, b: float, k: float) -> float:
    h = k - abs(a - b)
    if h <= 0:
        return a if a > b else b
    h /= k
    return (a if a > b else b) + h * h * k * 0.25


def mst(points: list[tuple[float, float]], dist) -> list[tuple[int, int]]:
    """Prim's minimum spanning tree over `points` with the given pair distance (ties by index)."""
    n = len(points)
    if n < 2:
        return []
    inside = [False] * n
    best = [math.inf] * n
    frm = [-1] * n
    best[0] = 0.0
    out = []
    for _ in range(n):
        i = min((j for j in range(n) if not inside[j]), key=lambda j: (best[j], j))
        inside[i] = True
        if frm[i] >= 0:
            out.append((frm[i], i))
        for j in range(n):
            if not inside[j]:
                d = dist(i, j)
                if d < best[j] - EPS:
                    best[j], frm[j] = d, i
    return out


def closest_points(a, b) -> tuple[tuple[float, float], tuple[float, float]]:
    """Closest points of two axis-aligned rectangles (x0, z0, x1, z1)."""
    if a[2] < b[0]:
        ax, bx = a[2], b[0]
    elif b[2] < a[0]:
        ax, bx = a[0], b[2]
    else:
        ax = bx = (max(a[0], b[0]) + min(a[2], b[2])) / 2
    if a[3] < b[1]:
        az, bz = a[3], b[1]
    elif b[3] < a[1]:
        az, bz = a[1], b[3]
    else:
        az = bz = (max(a[1], b[1]) + min(a[3], b[3])) / 2
    return (ax, az), (bx, bz)


# ------------------------------------------------------------------------------------------------------------- field
@dataclass
class Field:
    """Coast field of one island sampled on a grid aligned to world multiples of FIELD_CELL."""
    x0: float
    z0: float
    nx: int
    nz: int
    h: float
    f: list[float]                       # coast field (<= 0 on land)
    da: list[float]                      # distance to the nearest top-level area rectangle
    rects: list[tuple[float, float, float, float]]    # (x0, z0, x1, z1)
    pieces: list                         # field pieces, for exact evaluation off the grid
    bank: int
    river: River | None
    level: str = "avenue"                # its roads (`roads.RULES`)
    _close: dict[int, list] = field(default_factory=dict, repr=False)    # cell -> the rectangles nearest to it

    def idx(self, i: int, j: int) -> int:
        return j * self.nx + i

    def xy(self, k: int) -> tuple[float, float]:
        return self.x0 + (k % self.nx) * self.h, self.z0 + (k // self.nx) * self.h

    def cell(self, x: float, z: float) -> int | None:
        i = int(round((x - self.x0) / self.h))
        j = int(round((z - self.z0) / self.h))
        if 0 <= i < self.nx and 0 <= j < self.nz:
            return j * self.nx + i
        return None

    def area_dist(self, x: float, z: float) -> float:
        c = self.cell(x, z)
        rects = self.rects if c is None else self._close.get(c)
        if rects is None:                    # which of them can be the nearest one anywhere in this cell
            at = [(rect_dist(*self.xy(c), *r), r) for r in self.rects]
            most = min((d for d, _r in at), default=0.0) + 1.5 * self.h
            rects = self._close[c] = [r for d, r in at if d <= most]
        best = math.inf
        for x0, z0, x1, z1 in rects:
            dx = x0 - x if x < x0 else x - x1 if x > x1 else 0.0
            dz = z0 - z if z < z0 else z - z1 if z > z1 else 0.0
            d = math.hypot(dx, dz)
            if d < best:
                best = d
        return best

    def coast(self, x: float, z: float) -> float:
        """Field value at (x, z): bilinear on the grid (the closed field), the analytic field off the grid."""
        u = (x - self.x0) / self.h
        v = (z - self.z0) / self.h
        i, j = int(math.floor(u)), int(math.floor(v))
        if 0 <= i < self.nx - 1 and 0 <= j < self.nz - 1:
            tu, tv = u - i, v - j
            k = j * self.nx + i
            f = self.f
            return ((f[k] * (1 - tu) + f[k + 1] * tu) * (1 - tv) +
                    (f[k + self.nx] * (1 - tu) + f[k + self.nx + 1] * tu) * tv)
        return _field_at(x, z, self.pieces, self.river, self.bank)


def _pieces(rects, strip, links):
    out = [("r", r) for r in rects] + [("c", c) for c in links]
    if strip is not None:
        out.append(("r", strip))
    return out


def _field_at(x, z, pieces, river: River | None, bank: int) -> float:
    m = COAST_MARGIN + COAST_EXTRA
    u = math.inf
    for kind, g in pieces:
        if kind == "r":
            d = rect_dist(x, z, *g)
        else:
            d = seg_dist(x, z, *g)
        u = smin(u, d, K_BLEND) if u < math.inf else d
    val = u - m
    if river is not None and bank:
        rz = river.z(x)
        vert = (z - rz) if bank > 0 else (rz - z)          # positive on the island's bank
        if vert < river.width / 2 + 2 * K_BANK + 30:
            s = river.signed(x, z, bank)
            val = smax(val, river.width / 2 - s, K_BANK)
    return val


def island_pieces(rects: list[tuple[float, float, float, float]], strip):
    centres = [((r[0] + r[2]) / 2, (r[1] + r[3]) / 2) for r in rects]
    links = []
    for i, j in mst(centres, lambda i, j: rect_gap(rects[i], rects[j])):
        if rect_gap(rects[i], rects[j]) > 2 * (COAST_MARGIN + COAST_EXTRA) - 6:
            a, b = closest_points(rects[i], rects[j])
            links.append((a[0], a[1], b[0], b[1]))
    return _pieces(rects, strip, links)


def strip_rect(rects, span: tuple[float, float] | None, river: River, bank: int):
    """The riverside strip of a bank island: over its ground's x-range and its bridge span, from STRIP_DEPTH inland
    of the river to beyond the centreline (the bank term of the field cuts it at the bank)."""
    if not rects or not bank:
        return None
    x0 = min(r[0] for r in rects)
    x1 = max(r[2] for r in rects)
    if span is not None:
        x0, x1 = min(x0, span[0]), max(x1, span[1])
    zs = [river.z(x0 + (x1 - x0) * i / 40) for i in range(41)]
    if bank < 0:
        return (x0, min(zs) - river.width / 2 - STRIP_DEPTH, x1, max(zs) + 1.0)
    return (x0, min(zs) - 1.0, x1, max(zs) + river.width / 2 + STRIP_DEPTH)


def make_field(rects, strip, river: River | None, bank: int, pad: float = 6.0) -> Field:
    pieces = island_pieces(rects, strip)
    m = COAST_MARGIN + COAST_EXTRA + pad + CLOSE_R
    xs = [r[0] for r in rects] + [r[2] for r in rects]
    zs = [r[1] for r in rects] + [r[3] for r in rects]
    if strip is not None:
        xs += [strip[0], strip[2]]
        zs += [strip[1], strip[3]]
    h = FIELD_CELL
    x0 = math.floor((min(xs) - m) / h) * h
    z0 = math.floor((min(zs) - m) / h) * h
    nx = int(math.ceil((max(xs) + m - x0) / h)) + 1
    nz = int(math.ceil((max(zs) + m - z0) / h)) + 1
    f = [0.0] * (nx * nz)
    da = [0.0] * (nx * nz)
    bt = [-math.inf] * (nx * nz)          # the river bank term per cell
    big = COAST_MARGIN + COAST_EXTRA + K_BLEND + 2.0
    # bounding boxes of the pieces (to skip far pieces cheaply)
    boxes = []
    for kind, g in pieces:
        if kind == "r":
            boxes.append((g[0] - big, g[1] - big, g[2] + big, g[3] + big))
        else:
            boxes.append((min(g[0], g[2]) - big, min(g[1], g[3]) - big, max(g[0], g[2]) + big, max(g[1], g[3]) + big))
    mm = COAST_MARGIN + COAST_EXTRA
    rz_cache = [river.z(x0 + i * h) for i in range(nx)] if river is not None else None
    for j in range(nz):
        z = z0 + j * h
        near = [k for k, b in enumerate(boxes) if b[1] <= z <= b[3]]
        far = [(max(r[1] - z, z - r[3], 0.0) ** 2, r[0], r[2]) for r in rects]
        for i in range(nx):
            x = x0 + i * h
            u = math.inf
            for k in near:
                b = boxes[k]
                if x < b[0] or x > b[2]:
                    continue
                kind, g = pieces[k]
                d = rect_dist(x, z, *g) if kind == "r" else seg_dist(x, z, *g)
                u = smin(u, d, K_BLEND) if u < math.inf else d
            if u == math.inf:
                u = big + 10.0
            val = u - mm
            if river is not None and bank:
                rz = rz_cache[i]
                vert = (z - rz) if bank > 0 else (rz - z)
                if vert < river.width / 2 + 2 * K_BANK + 30:
                    s = river.signed(x, z, bank)
                    bt[j * nx + i] = river.width / 2 - s
            k = j * nx + i
            f[k] = val
            least = math.inf
            for dz2, a, b in far:
                dx = a - x if x < a else x - b if x > b else 0.0
                d2 = dx * dx + dz2
                if d2 < least:
                    least = d2
            da[k] = math.sqrt(least)
    f = _closing(f, nx, nz, h, CLOSE_R)
    for k in range(nx * nz):
        if bt[k] > -math.inf:
            f[k] = smax(f[k], bt[k], K_BANK)
    return Field(x0, z0, nx, nz, h, f, da, list(rects), pieces, bank, river)


def _closing(f: list[float], nx: int, nz: int, h: float, r: float) -> list[float]:
    """Morphological closing of the land {f <= 0} by a disc of radius r on the field itself: dilate ({f <= r}), then
    erode by the distance to the outside of the dilated land (two-pass chamfer distance transform: G. Borgefors,
    "Distance transformations in digital images", Computer Vision, Graphics, and Image Processing 34(3):344-371,
    1986; seeded with r - f in the cells next to that outside). Fills bays and widens necks narrower than
    about 2r; land never shrinks; local (a change moves the result at most about 2r away)."""
    inf = math.inf
    d = [0.0 if v > r else inf for v in f]
    for j in range(nz):                    # seed: cells of the dilated land next to its outside
        for i in range(nx):
            k = j * nx + i
            if d[k] == 0.0:
                continue
            for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                ii, jj = i + di, j + dj
                if 0 <= ii < nx and 0 <= jj < nz and d[jj * nx + ii] == 0.0 and f[jj * nx + ii] > r:
                    d[k] = min(d[k], max(0.0, r - f[k]))
    a, b = h, h * math.sqrt(2)
    for j in range(nz):                    # forward pass
        row = j * nx
        for i in range(nx):
            k = row + i
            v = d[k]
            if v == 0.0:
                continue
            if i > 0:
                v = min(v, d[k - 1] + a)
            if j > 0:
                v = min(v, d[k - nx] + a)
                if i > 0:
                    v = min(v, d[k - nx - 1] + b)
                if i < nx - 1:
                    v = min(v, d[k - nx + 1] + b)
            d[k] = v
    for j in range(nz - 1, -1, -1):        # backward pass
        row = j * nx
        for i in range(nx - 1, -1, -1):
            k = row + i
            v = d[k]
            if v == 0.0:
                continue
            if i < nx - 1:
                v = min(v, d[k + 1] + a)
            if j < nz - 1:
                v = min(v, d[k + nx] + a)
                if i < nx - 1:
                    v = min(v, d[k + nx + 1] + b)
                if i > 0:
                    v = min(v, d[k + nx - 1] + b)
            d[k] = v
    # closed field: r - (distance to the outside of the dilated land) inside it, f outside; never above f
    return [min(fv, r - dv) if dv > 0.0 else fv for fv, dv in zip(f, d)]


# --------------------------------------------------------------------------------------------------- marching squares
def contour(fl: Field) -> list[tuple[float, float]]:
    """Largest closed zero contour of the field (dense points, counter-clockwise seen from above)."""
    nx, nz, f, h = fl.nx, fl.nz, fl.f, fl.h
    pos: dict[tuple, tuple[float, float]] = {}

    def edge_pt(key):
        p = pos.get(key)
        if p is not None:
            return p
        kind, i, j = key
        if kind == "h":                       # between (i, j) and (i + 1, j)
            a, b = f[j * nx + i], f[j * nx + i + 1]
            t = a / (a - b) if a != b else 0.5
            p = (fl.x0 + (i + t) * h, fl.z0 + j * h)
        else:                                 # between (i, j) and (i, j + 1)
            a, b = f[j * nx + i], f[(j + 1) * nx + i]
            t = a / (a - b) if a != b else 0.5
            p = (fl.x0 + i * h, fl.z0 + (j + t) * h)
        pos[key] = p
        return p

    nxt: dict[tuple, tuple] = {}
    for j in range(nz - 1):
        for i in range(nx - 1):
            a = f[j * nx + i] <= 0          # (i, j)
            b = f[j * nx + i + 1] <= 0      # (i+1, j)
            c = f[(j + 1) * nx + i + 1] <= 0  # (i+1, j+1)
            d = f[(j + 1) * nx + i] <= 0    # (i, j+1)
            code = (a << 0) | (b << 1) | (c << 2) | (d << 3)
            if code in (0, 15):
                continue
            top, right, bottom, left = ("h", i, j), ("v", i + 1, j), ("h", i, j + 1), ("v", i, j)
            # segments oriented with land on the left when walking (x right, z down)
            segs = _MS.get(code)
            if segs is None:              # saddles: decide by the centre value
                centre = (f[j * nx + i] + f[j * nx + i + 1] + f[(j + 1) * nx + i + 1] + f[(j + 1) * nx + i]) / 4
                segs = _SADDLE[(code, centre <= 0)]
            e = {"t": top, "r": right, "b": bottom, "l": left}
            for s0, s1 in segs:
                nxt[e[s0]] = e[s1]
    loops = []
    seen = set()
    for start in sorted(nxt):
        if start in seen:
            continue
        loop = []
        cur = start
        while cur not in seen and cur in nxt:
            seen.add(cur)
            loop.append(edge_pt(cur))
            cur = nxt[cur]
        if len(loop) >= 3:
            loops.append(loop)
    if not loops:
        return []
    best = max(loops, key=lambda lp: abs(_area(lp)))
    if _area(best) > 0:
        best.reverse()
    return best


# marching squares: corners a=(i,j) b=(i+1,j) c=(i+1,j+1) d=(i,j+1); edges t(a-b) r(b-c) b(c-d) l(d-a).
# Every segment is oriented with land on its left in screen coordinates (x right, z down), so the segments of one
# contour link head to tail; the loop's orientation is normalised afterwards.
_MS = {
    1: [("l", "t")], 2: [("t", "r")], 3: [("l", "r")], 4: [("r", "b")], 6: [("t", "b")], 7: [("l", "b")],
    8: [("b", "l")], 9: [("b", "t")], 11: [("b", "r")], 12: [("r", "l")], 13: [("r", "t")], 14: [("t", "l")],
}
_SADDLE = {
    (5, True): [("l", "b"), ("r", "t")], (5, False): [("l", "t"), ("r", "b")],
    (10, True): [("t", "l"), ("b", "r")], (10, False): [("t", "r"), ("b", "l")],
}


def _area(pts) -> float:
    s = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        s += x1 * z2 - x2 * z1
    return s / 2


def decimate(loop: list[tuple[float, float]], lattice: float) -> list[tuple[float, float]]:
    """Points where the closed polyline crosses the lines x = k*lattice or z = k*lattice (local, hence stable)."""
    out: list[tuple[float, float]] = []
    n = len(loop)
    for i in range(n):
        (ax, az), (bx, bz) = loop[i], loop[(i + 1) % n]
        hits = []
        for (a, b, other_a, other_b, is_x) in ((ax, bx, az, bz, True), (az, bz, ax, bx, False)):
            if a == b:
                continue
            lo, hi = min(a, b), max(a, b)
            k = math.ceil(lo / lattice - EPS)
            while k * lattice <= hi + EPS:
                v = k * lattice
                if lo - EPS <= v <= hi + EPS and not (abs(v - b) < EPS):     # each crossing once (half-open)
                    t = (v - a) / (b - a)
                    if 0 <= t < 1:
                        o = other_a + t * (other_b - other_a)
                        hits.append((t, (v, o) if is_x else (o, v)))
                k += 1
        hits.sort()
        for _t, p in hits:
            if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > 0.8:
                out.append(p)
    if len(out) > 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) <= 0.8:
        out.pop()
    return out


def outline(fl: Field, lattice: float) -> tuple[list[list[float]], float]:
    """Island outline (at most MAX_OUTLINE points) and the lattice actually used."""
    loop = contour(fl)
    if not loop:
        return [], lattice
    lat = lattice
    while True:
        pts = decimate(loop, lat)
        if len(pts) <= MAX_OUTLINE or lat >= LATTICES[-1]:
            break
        lat = next((x for x in LATTICES if x > lat), LATTICES[-1])
    if len(pts) < 8:
        pts = loop[:: max(1, len(loop) // 32)]
    if _area(pts) > 0:
        pts.reverse()
    return [[round(x, 2), round(z, 2)] for x, z in pts], lat


def lattice_for(perimeter: float) -> float:
    for lat in LATTICES:
        if 1.35 * perimeter / lat <= MAX_OUTLINE * 0.85:
            return lat
    return LATTICES[-1]


# ----------------------------------------------------------------------------------------------------------- polygon
def point_in_poly(x: float, z: float, poly) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, zi = poly[i]
        xj, zj = poly[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi + 1e-300) + xi:
            inside = not inside
        j = i
    return inside


def poly_dist(x: float, z: float, poly) -> float:
    n = len(poly)
    return min(seg_dist(x, z, poly[i][0], poly[i][1], poly[(i + 1) % n][0], poly[(i + 1) % n][1]) for i in range(n))


# ----------------------------------------------------------------------------------------------------------- bridges
@dataclass
class BridgeGeo:
    gate: tuple[float, float]        # backend end (gate node, toll houses)
    far: tuple[float, float]         # far end (bridgehead node on the other bank, or the pier's end in the water)
    inland_gate: tuple[float, float]  # unit vector from the gate node inland
    inland_far: tuple[float, float]
    tangent: tuple[float, float]


def bridge_geo(river: River, pos: float, bank: int, pier: bool) -> BridgeGeo:
    """Geometry of a bridge (or pier) at river position `pos` from an island on `bank`."""
    cz = river.z(pos)
    nx, nz = river.normal(pos)                     # south
    sx, sz = (nx * bank, nz * bank)                # towards the backend's bank
    half = river.width / 2
    gate = (pos + sx * (half + BRIDGEHEAD_INLAND), cz + sz * (half + BRIDGEHEAD_INLAND))
    if pier:
        far = (pos + sx * (half - PIER_REACH * river.width), cz + sz * (half - PIER_REACH * river.width))
    else:
        far = (pos - sx * (half + BRIDGEHEAD_INLAND), cz - sz * (half + BRIDGEHEAD_INLAND))
    return BridgeGeo(gate, far, (sx, sz), (-sx, -sz), river.tangent(pos))


@dataclass
class Terrain:
    river: River
    fields: dict[str, Field] = field(default_factory=dict)        # city id -> field
    outlines: dict[str, list[list[float]]] = field(default_factory=dict)
    lattices: dict[str, float] = field(default_factory=dict)
