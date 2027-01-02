"""Geometry checker of a world (docs/contract.md, "Coordinates", "Areas and spacing", "Road network"): counts every
rule violation of a world (and of streets fetched for it). Used by the unit tests and runnable against a server:

    python3 server/tests/netcheck.py http://127.0.0.1:8792 ksef friday

Rules (key: what is counted):
- missingNodes: segments whose ends are no nodes, or whose points do not start / end at them.
- nearBuilding: segments passing closer than 1 to a building footprint (a drive touches its own building's door).
- crossingArea: segments that are partly inside and partly outside an area (they enter only at its entrance node).
- avenueArea / avenueCoast: avenue points closer than 2 to a top-level area or 4 to the coast (except near the
  entrance, gate, bridgehead or landing they serve).
- laneArea: roads between the sub-areas of an area ("inner roads": lanes of an area with children, outside the block of
  its own lots; not in one whose lanes are all along the axes, a grid) closer than 0.8 to a sub-area, except near the entrance they serve.
- areaGaps: spacing of buildings (2.5), building to its area border (3), child area to its parent's border (3),
  siblings (7), districts of one island (14).
- areaCoast: areas not inside their island or closer than 12 to its coast.
- banks: backend and frontend districts not on opposite banks of the river, or closer than the river half-width to
  its centreline.
- bridgeLand: bridge points over land away from their two ends; bridgeEnds: ends not on their islands;
  bridgeCrossings: bridges crossing each other.
- joinOffNode: pieces of two segments crossing or touching away from a shared node.
- sharpCorners: corners (turns of 6 degrees or more) of avenues, bridges and ferries with a radius below 6 and of inner
  roads below 2.5, the radius estimated from the shorter leg and the turn as for a sampled arc.
- parallelClose: pairs of avenue segments, and of inner roads of one area, running closer than 5 to each other away from
  their nodes.
- offNetwork / unknownSegmentIds: route, flow and street polylines whose consecutive points are not consecutive
  points of a network segment, and segment ids that do not exist; the same for the dependencies and resource uses
  of the given plans of PRs (`Turn.plan`, "plans").
- plansWithoutPath: plan dependencies and resource uses between two areas (or an area and a resource) without points.
- routesMissingGate: routes that do not cross the bridge of their gate.
- unreachable: buildings whose door is not connected to every entrance of their district.
- idleEntrances: entrances no route, flow, link, traffic line or street passes, unless they are the only one of their
  area (counted only when `streets` are all streets of the world: `complete`).
- throughTraffic: routes, flows, links, traffic lines and streets driving inside an area that holds neither end.
- flowDetours: flows between sibling areas longer than DETOUR x the shortest way between their two ends over the free
  ground (+ DETOUR_SLACK for the straight stubs): round the areas, and round the block of own lots of the area they
  drive in. A way an obstacle forces is long on the free ground too, so it does not count.
- flowsWithoutPath: flows with no points.
- resourcesUnlinked: resources without their network node, and links without segments.
- annexPlots: homesteads (docs/contract.md, "Homesteads") whose house or annex plots are not inside the footprint, or
  whose plots overlap each other or the house; annexDoorSide: annex plots touching the side of the footprint that
  holds the door, and doors not on the border of their house.
With `--after`, the worlds after the PRs whose turn says `after` (`GET .../prs/{id}/world`) are checked the same way,
with the turn's plan (told on the town after) checked against that world's network.
Resource footprints count as top-level areas for crossingArea, avenueArea, areaGaps and areaCoast; their links are
checked like routes (offNetwork / unknownSegmentIds "links").
"""
from __future__ import annotations

import heapq
import json
import math
import sys
import urllib.parse
import urllib.request
from collections import defaultdict

EPS = 1e-6
TOL = 0.05          # rounding of published coordinates (2 decimals) and smoothing
CELL = 8.0
EXEMPT = 10.0       # radius around a port node where its own clearances do not apply
INNER_EXEMPT = 5.0  # the same for the roads between sub-areas
CORE = 2.8          # the streets of an area's own lots reach this far beyond its buildings
DETOUR = 1.25
DETOUR_SLACK = 12.0


def _seg_dist(px, pz, ax, az, bx, bz) -> float:
    dx, dz = bx - ax, bz - az
    ln = dx * dx + dz * dz
    t = 0.0 if ln < 1e-12 else max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / ln))
    return math.hypot(px - ax - t * dx, pz - az - t * dz)


def _rect_dist(px, pz, r) -> float:
    dx = max(r["x"] - px, 0.0, px - r["x"] - r["w"])
    dz = max(r["z"] - pz, 0.0, pz - r["z"] - r["d"])
    return math.hypot(dx, dz)


def _piece_rect_dist(ax, az, bx, bz, r) -> float:
    """Distance from a straight piece to a rectangle (0 when they meet)."""
    if _piece_hits_rect(ax, az, bx, bz, r, 0.0):
        return 0.0
    x0, z0, x1, z1 = r["x"], r["z"], r["x"] + r["w"], r["z"] + r["d"]
    d = min(_rect_dist(ax, az, r), _rect_dist(bx, bz, r))
    for cx, cz in ((x0, z0), (x1, z0), (x1, z1), (x0, z1)):
        d = min(d, _seg_dist(cx, cz, ax, az, bx, bz))
    return d


def _piece_hits_rect(ax, az, bx, bz, r, shrink: float) -> bool:
    """The piece meets the rectangle shrunk by `shrink` (Liang-Barsky clipping: Y.-D. Liang, B. A. Barsky, "A New
    Concept and Method for Line Clipping", ACM Transactions on Graphics 3(1):1-22, 1984)."""
    x0, z0 = r["x"] + shrink, r["z"] + shrink
    x1, z1 = r["x"] + r["w"] - shrink, r["z"] + r["d"] - shrink
    if x1 <= x0 or z1 <= z0:
        return False
    t0, t1 = 0.0, 1.0
    dx, dz = bx - ax, bz - az
    for p, q in ((-dx, ax - x0), (dx, x1 - ax), (-dz, az - z0), (dz, z1 - az)):
        if abs(p) < 1e-12:
            if q < 0:
                return False
            continue
        t = q / p
        if p < 0:
            t0 = max(t0, t)
        else:
            t1 = min(t1, t)
        if t0 > t1:
            return False
    return True


def _inside_rect(x, z, r, tol=TOL) -> bool:
    return r["x"] - tol <= x <= r["x"] + r["w"] + tol and r["z"] - tol <= z <= r["z"] + r["d"] + tol


def _gap(a, b) -> float:
    dx = max(a["x"] - b["x"] - b["w"], b["x"] - a["x"] - a["w"], 0.0)
    dz = max(a["z"] - b["z"] - b["d"], b["z"] - a["z"] - a["d"], 0.0)
    return math.hypot(dx, dz)


def _in_poly(x, z, poly) -> bool:
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, zi = poly[i]
        xj, zj = poly[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi + 1e-300) + xi:
            inside = not inside
        j = i
    return inside


def _poly_dist(x, z, poly) -> float:
    n = len(poly)
    return min(_seg_dist(x, z, *poly[i], *poly[(i + 1) % n]) for i in range(n))


def _cross(ax, az, bx, bz, cx, cz, dx, dz) -> tuple[float, float] | None:
    """Intersection point of two straight pieces (touching included), else None."""
    rx, rz = bx - ax, bz - az
    sx, sz = dx - cx, dz - cz
    den = rx * sz - rz * sx
    if abs(den) < 1e-12:
        if abs((cx - ax) * rz - (cz - az) * rx) > 1e-9:
            return None
        ln = rx * rx + rz * rz
        if ln < 1e-12:
            return None
        t0 = ((cx - ax) * rx + (cz - az) * rz) / ln
        t1 = ((dx - ax) * rx + (dz - az) * rz) / ln
        lo, hi = max(0.0, min(t0, t1)), min(1.0, max(t0, t1))
        if lo > hi + 1e-9:
            return None
        t = (lo + hi) / 2
        return (ax + rx * t, az + rz * t)
    t = ((cx - ax) * sz - (cz - az) * sx) / den
    u = ((cx - ax) * rz - (cz - az) * rx) / den
    if -1e-9 <= t <= 1 + 1e-9 and -1e-9 <= u <= 1 + 1e-9:
        return (ax + rx * t, az + rz * t)
    return None


def _pieces(points):
    return [(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]) for i in range(len(points) - 1)]


def _cells(ax, az, bx, bz, pad=0.0):
    for i in range(int((min(ax, bx) - pad) // CELL), int((max(ax, bx) + pad) // CELL) + 1):
        for j in range(int((min(az, bz) - pad) // CELL), int((max(az, bz) + pad) // CELL) + 1):
            yield (i, j)


def _river_z(river, x) -> float:
    pts = river["points"]
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        if ax <= x <= bx:
            t = 0.0 if bx == ax else (x - ax) / (bx - ax)
            return az + (bz - az) * t
    return pts[0][1] if x < pts[0][0] else pts[-1][1]


def _turn(ax, az, vx, vz, bx, bz) -> float:
    d1, d2 = (vx - ax, vz - az), (bx - vx, bz - vz)
    l1, l2 = math.hypot(*d1), math.hypot(*d2)
    if l1 < EPS or l2 < EPS:
        return 0.0
    c = (d1[0] * d2[0] + d1[1] * d2[1]) / (l1 * l2)
    return math.acos(max(-1.0, min(1.0, c)))


def _free_way(p, q, rects, gap: float) -> float:
    """Length of the shortest way from p to q keeping `gap` from the rectangles (p and q may stand on their borders):
    straight pieces between the corners."""
    grown = [{"x": r["x"] - gap, "z": r["z"] - gap, "w": r["w"] + 2 * gap, "d": r["d"] + 2 * gap} for r in rects]

    def free(a, b):
        for r, g in zip(rects, grown):
            own = any(_inside_rect(*e, g, -EPS) for e in (a, b) if e in (p, q))     # leaving its own border
            if _piece_hits_rect(*a, *b, r if own else g, 1e-6):
                return False
        return True

    pts = [p, q] + [(x, z) for g in grown for x in (g["x"], g["x"] + g["w"]) for z in (g["z"], g["z"] + g["d"])]
    dist, done = {p: 0.0}, set()
    heap = [(math.dist(p, q), p)]
    while heap:
        _f, a = heapq.heappop(heap)
        if a == q:
            return dist[a]
        if a in done:
            continue
        done.add(a)
        for b in pts:
            d = dist[a] + math.dist(a, b)
            if b not in done and d < dist.get(b, math.inf) - 1e-9 and free(a, b):
                dist[b] = d
                heapq.heappush(heap, (d + math.dist(b, q), b))
    return math.inf


def check(world: dict, streets: list[dict] | None = None, plans: list[dict] | None = None, complete: bool = False) -> dict:
    net = world["network"]
    nodes = {n["id"]: n for n in net["nodes"]}
    segs = net["segments"]
    areas = world["areas"]
    area_by = {a["id"]: a for a in areas}
    blds = world["buildings"]
    terrain = world.get("terrain") or {}
    islands = {i["cityId"]: i["outline"] for i in terrain.get("islands", [])}
    role = {c["id"]: c["role"] for c in world["cities"]}
    res = {"nodes": len(nodes), "segments": len(segs)}
    rsites = [{"id": r["id"], "cityId": r["cityId"], "parentId": None, "depth": 0,
               "rect": {"x": r["x"], "z": r["z"], "w": r["w"], "d": r["d"]}} for r in world.get("resources", [])]

    def npos(nid):
        n = nodes[nid]
        return (n["x"], n["z"])

    # ---- nodes and segment ends
    res["missingNodes"] = sum(1 for s in segs if s["a"] not in nodes or s["b"] not in nodes or len(s["points"]) < 2 or
                              math.dist(s["points"][0], npos(s["a"])) > TOL or
                              math.dist(s["points"][-1], npos(s["b"])) > TOL)
    segs = [s for s in segs if s["a"] in nodes and s["b"] in nodes]
    pieces = {s["id"]: _pieces(s["points"]) for s in segs}
    grid = defaultdict(list)
    for s in segs:
        for k, (ax, az, bx, bz) in enumerate(pieces[s["id"]]):
            for c in _cells(ax, az, bx, bz):
                grid[c].append((s["id"], k))

    # ---- buildings
    bgrid = defaultdict(list)
    for b in blds:
        r = {"x": b["x"], "z": b["z"], "w": b["w"], "d": b["d"]}
        for c in _cells(b["x"], b["z"], b["x"] + b["w"], b["z"] + b["d"], 1.0):
            bgrid[c].append((b["id"], r))
    near_b = 0
    for s in segs:
        own = {nodes[s["a"]]["refId"], nodes[s["b"]]["refId"]} if s["level"] == "drive" else set()
        bad = False
        for ax, az, bx, bz in pieces[s["id"]]:
            for c in _cells(ax, az, bx, bz):
                for bid, r in bgrid.get(c, ()):
                    if bid in own:
                        continue
                    if _piece_rect_dist(ax, az, bx, bz, r) < 1.0 - TOL:
                        bad = True
                        break
                if bad:
                    break
            if bad:
                break
        near_b += bad
    res["nearBuilding"] = near_b

    # ---- areas: a segment is inside an area or outside it, passing its border only at the area's entrance
    agrid = defaultdict(list)
    for a in areas + rsites:
        r = a["rect"]
        for c in _cells(r["x"], r["z"], r["x"] + r["w"], r["z"] + r["d"]):
            agrid[c].append(a)
    cross = 0
    for s in segs:
        cand = {}
        for ax, az, bx, bz in pieces[s["id"]]:
            for c in _cells(ax, az, bx, bz):
                for a in agrid.get(c, ()):
                    cand[a["id"]] = a
        for a in cand.values():
            r = a["rect"]
            inside = all(_inside_rect(x, z, r) for x, z in s["points"])
            if inside:
                continue
            if any(_piece_hits_rect(*p, r, TOL) for p in pieces[s["id"]]):
                cross += 1
    res["crossingArea"] = cross

    # ---- avenue clearances
    tops = [a for a in areas if a["depth"] == 0] + rsites
    landings = {x for s in segs if s["level"] == "ferry" for x in (s["a"], s["b"])}
    av_a = av_c = 0
    for s in segs:
        if s["level"] != "avenue":
            continue
        ports = [npos(x) for x in (s["a"], s["b"]) if nodes[x]["kind"] != "junction" or x in landings]
        poly = islands.get(s["cityId"])
        bad_a = bad_c = False
        for ax, az, bx, bz in pieces[s["id"]]:
            ln = math.hypot(bx - ax, bz - az)
            n = max(1, int(ln / 1.0))
            for i in range(n + 1):
                x, z = ax + (bx - ax) * i / n, az + (bz - az) * i / n
                if min((math.hypot(x - p[0], z - p[1]) for p in ports), default=math.inf) < EXEMPT:
                    continue
                if not bad_a and any(_rect_dist(x, z, a["rect"]) < 2.0 - TOL for a in tops):
                    bad_a = True
                if not bad_c and poly and (not _in_poly(x, z, poly) or _poly_dist(x, z, poly) < 4.0 - TOL):
                    bad_c = True
        av_a += bad_a
        av_c += bad_c
    res["avenueArea"], res["avenueCoast"] = av_a, av_c

    # ---- roads between the sub-areas of an area
    inside = defaultdict(list)
    for a in areas:
        if a["parentId"]:
            inside[a["parentId"]].append(a["rect"])
    core = {}
    for b in blds:
        if b["areaId"] in inside:
            c = core.get(b["areaId"], (math.inf, math.inf, -math.inf, -math.inf))
            core[b["areaId"]] = (min(c[0], b["x"]), min(c[1], b["z"]), max(c[2], b["x"] + b["w"]), max(c[3], b["z"] + b["d"]))
    core = {k: {"x": x0 - CORE, "z": z0 - CORE, "w": x1 - x0 + 2 * CORE, "d": z1 - z0 + 2 * CORE}
            for k, (x0, z0, x1, z1) in core.items()}
    curved = {s.get("areaId") for s in segs if s["level"] == "lane" and any(      # else its lanes are a grid all over
        min(abs(bx - ax), abs(bz - az)) > 0.5 and math.hypot(bx - ax, bz - az) > 1.3 for ax, az, bx, bz in pieces[s["id"]])}
    inner_roads = [s for s in segs if s["level"] == "lane" and s.get("areaId") in inside and s["areaId"] in curved and not (
        s["areaId"] in core and all(_inside_rect(x, z, core[s["areaId"]]) for x, z in s["points"]))]
    lane_a = 0
    for s in inner_roads:
        ports = [npos(x) for x in (s["a"], s["b"]) if nodes[x]["kind"] == "entrance"]
        lane_a += any(_rect_dist(ax + (bx - ax) * i / 4, az + (bz - az) * i / 4, r) < 0.8 - TOL
                      for ax, az, bx, bz in pieces[s["id"]] for i in range(5) for r in inside[s["areaId"]]
                      if min((math.dist((ax + (bx - ax) * i / 4, az + (bz - az) * i / 4), p) for p in ports),
                             default=math.inf) > INNER_EXEMPT)
    res["laneArea"] = lane_a

    # ---- spacing of areas and buildings
    gaps = 0
    by_area = defaultdict(list)
    for b in blds:
        by_area[b["areaId"]].append(b)
    kids = defaultdict(list)
    for a in areas + rsites:
        kids[a["parentId"] or ("city", a["cityId"])].append(a)
    for aid, bs in by_area.items():
        r = area_by[aid]["rect"]
        for i, b in enumerate(bs):
            if min(b["x"] - r["x"], b["z"] - r["z"], r["x"] + r["w"] - b["x"] - b["w"],
                   r["z"] + r["d"] - b["z"] - b["d"]) < 3.0 - TOL:
                gaps += 1
            for o in bs[i + 1:]:
                if _gap(b, o) < 2.5 - TOL:
                    gaps += 1
            for k in kids.get(aid, ()):
                if _gap(b, k["rect"]) < 3.0 - TOL:
                    gaps += 1
    for parent, ks in kids.items():
        need = 14.0 if isinstance(parent, tuple) else 7.0
        for i, a in enumerate(ks):
            if not isinstance(parent, tuple):
                pr, r = area_by[parent]["rect"], a["rect"]
                if min(r["x"] - pr["x"], r["z"] - pr["z"], pr["x"] + pr["w"] - r["x"] - r["w"],
                       pr["z"] + pr["d"] - r["z"] - r["d"]) < 3.0 - TOL:
                    gaps += 1
            for o in ks[i + 1:]:
                if _gap(a["rect"], o["rect"]) < need - TOL:
                    gaps += 1
    res["areaGaps"] = gaps

    # ---- areas inside their island, 12 from its coast
    ac = 0
    for a in tops:
        poly = islands.get(a["cityId"])
        if not poly:
            ac += 1
            continue
        r = a["rect"]
        pts = []
        for t in (0.0, 0.25, 0.5, 0.75, 1.0):
            pts += [(r["x"] + t * r["w"], r["z"]), (r["x"] + t * r["w"], r["z"] + r["d"]),
                    (r["x"], r["z"] + t * r["d"]), (r["x"] + r["w"], r["z"] + t * r["d"])]
        if any(not _in_poly(x, z, poly) for x, z in pts) or \
                any(_rect_dist(x, z, r) < 12.0 - TOL for x, z in poly) or \
                any(_poly_dist(x, z, poly) < 12.0 - TOL for x, z in pts):
            ac += 1
    res["areaCoast"] = ac

    # ---- banks of the river
    river = terrain.get("river")
    banks = 0
    if river:
        half = river["width"] / 2
        sides = defaultdict(set)
        for a in tops:
            r = a["rect"]
            rl = role.get(a["cityId"])
            if rl not in ("backend", "frontend"):
                continue
            vals = []
            for t in (0.0, 0.25, 0.5, 0.75, 1.0):
                x = r["x"] + t * r["w"]
                rz = _river_z(river, x)
                vals += [r["z"] - rz, r["z"] + r["d"] - rz]
            if min(vals) > half:
                sides[rl].add(1)
            elif max(vals) < -half:
                sides[rl].add(-1)
            else:
                banks += 1
        if any(len(v) > 1 for v in sides.values()) or (sides["backend"] and sides["frontend"] and
                                                       sides["backend"] == sides["frontend"]):
            banks += 1
    res["banks"] = banks

    # ---- bridges
    bl = be = bc = 0
    brs = terrain.get("bridges", [])
    for br in brs:
        (gx, gz), (fx, fz) = br["points"][0], br["points"][-1]
        home = islands.get(br["fromCityId"])
        if not home or not _in_poly(gx, gz, home):
            be += 1
        far = islands.get(br["toCityId"]) if br["toCityId"] else None
        if br["toCityId"] and (not far or not _in_poly(fx, fz, far)):
            be += 1
        if not br["toCityId"] and any(_in_poly(fx, fz, p) for p in islands.values()):
            be += 1
        for ax, az, bx, bz in _pieces(br["points"]):
            ln = math.hypot(bx - ax, bz - az)
            n = max(1, int(ln / 1.0))
            for i in range(n + 1):
                x, z = ax + (bx - ax) * i / n, az + (bz - az) * i / n
                if math.hypot(x - gx, z - gz) < 4.0 or math.hypot(x - fx, z - fz) < 4.0:
                    continue
                if any(_in_poly(x, z, p) for p in islands.values()):
                    bl += 1
                    break
    for i, a in enumerate(brs):
        for b in brs[i + 1:]:
            if any(_cross(*p, *q) for p in _pieces(a["points"]) for q in _pieces(b["points"])):
                bc += 1
    res["bridgeLand"], res["bridgeEnds"], res["bridgeCrossings"] = bl, be, bc

    # ---- segments meet only at shared nodes
    ends = {s["id"]: (npos(s["a"]), npos(s["b"])) for s in segs}
    bad_pairs = set()
    for c, items in grid.items():
        for i in range(len(items)):
            sa, ka = items[i]
            pa = pieces[sa][ka]
            for j in range(i + 1, len(items)):
                sb, kb = items[j]
                if sa == sb:
                    continue
                key = (min(sa, sb), max(sa, sb))
                if key in bad_pairs:
                    continue
                pt = _cross(*pa, *pieces[sb][kb])
                if pt is None:
                    continue
                shared = [e for e in ends[sa] if any(math.dist(e, f) < TOL for f in ends[sb])]
                if not any(math.dist(pt, e) < 0.2 for e in shared):
                    bad_pairs.add(key)
    res["joinOffNode"] = len(bad_pairs)

    # ---- corner radius of avenues, bridges and ferries, and of inner roads
    sharp = 0
    for s in [x for x in segs if x["level"] in ("avenue", "bridge", "ferry")] + inner_roads:
        least = 2.5 - 0.2 if s["level"] == "lane" else 6.0 - 0.3
        p = s["points"]
        for k in range(1, len(p) - 1):
            th = _turn(*p[k - 1], *p[k], *p[k + 1])
            if th < math.radians(6):          # a kink below 6 degrees (an arc's tangent point) is no corner
                continue
            ln = min(math.dist(p[k - 1], p[k]), math.dist(p[k], p[k + 1]))
            if ln / (2 * math.sin(th / 2)) < least:
                sharp += 1
    res["sharpCorners"] = sharp

    # ---- parallel avenues, and inner roads of one area, closer than 5
    close = set()
    groups = defaultdict(list)
    for s in segs:
        if s["level"] == "avenue":
            groups[""].append(s)
    for s in inner_roads:
        groups[s["areaId"]].append(s)
    for g, group in groups.items():
        free = 9.0 if g else 12.0
        agrid2 = defaultdict(list)
        for s in group:
            for k, (ax, az, bx, bz) in enumerate(pieces[s["id"]]):
                for c in _cells(ax, az, bx, bz, 5.0):
                    agrid2[c].append((s["id"], k))
        for s in group:
            e0 = ends[s["id"]]
            for ax, az, bx, bz in pieces[s["id"]]:
                ln = math.hypot(bx - ax, bz - az)
                n = max(1, int(ln / 2.0))
                for i in range(n + 1):
                    x, z = ax + (bx - ax) * i / n, az + (bz - az) * i / n
                    for o, k in agrid2.get((int(x // CELL), int(z // CELL)), ()):
                        if o == s["id"] or (min(o, s["id"]), max(o, s["id"])) in close:
                            continue
                        if min(math.hypot(x - e[0], z - e[1]) for e in e0 + ends[o]) < free:
                            continue
                        if _seg_dist(x, z, *pieces[o][k]) < 5.0 - TOL:
                            close.add((min(o, s["id"]), max(o, s["id"])))
    res["parallelClose"] = len(close)

    # ---- polylines on the network
    pairs = set()
    for s in segs:
        p = [tuple(q) for q in s["points"]]
        for a, b in zip(p, p[1:]):
            pairs.add((a, b))
            pairs.add((b, a))
    seg_ids = {s["id"] for s in segs}
    off = {"routes": 0, "flows": 0, "streets": 0}
    unknown = {"routes": 0, "flows": 0, "streets": 0}
    links = [ln for r in world.get("resources", []) for ln in r["links"]]
    off["links"] = unknown["links"] = 0
    plan_items = [x for pl in plans or [] for x in pl.get("dependencies", []) + pl.get("resources", [])]
    res["plansWithoutPath"] = sum(1 for x in plan_items if not x["points"] and
                                  (x.get("fromAreaId") and x.get("toAreaId") or x.get("resourceId") and x.get("areaId")))
    off["plans"] = unknown["plans"] = 0
    for name, items in (("routes", world["routes"]), ("flows", world["flows"]), ("streets", streets or []),
                        ("links", links), ("plans", [x for x in plan_items if x["points"]])):
        for it in items:
            p = [tuple(q) for q in it["points"]]
            if len(p) < 2 or any((a, b) not in pairs for a, b in zip(p, p[1:])):
                off[name] += 1
            unknown[name] += sum(1 for x in it["segments"] if x not in seg_ids)
    res["offNetwork"], res["unknownSegmentIds"] = off, unknown

    # ---- routes cross their gate's bridge
    gates = {g["id"]: g for g in world["gates"]}
    br_seg = {b["id"]: b["segmentId"] for b in brs}
    # (a call from an island the bridge does not reach comes by ferry: only its gate is on the way)
    city_of = {b["id"]: b["cityId"] for b in world["buildings"]}
    joins = {b["id"]: {b["fromCityId"], b["toCityId"]} for b in brs}
    res["routesMissingGate"] = sum(1 for r in world["routes"]
                                   if gates.get(r["gateId"], {}).get("bridgeId") and
                                   city_of[r["fromBuildingId"]] in joins[gates[r["gateId"]]["bridgeId"]] and
                                   br_seg.get(gates[r["gateId"]]["bridgeId"]) not in r["segments"])

    # ---- every building reachable from its district's entrance
    parent = {n: n for n in nodes}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for s in segs:
        ra, rb = find(s["a"]), find(s["b"])
        if ra != rb:
            parent[ra] = rb
    door = {n["refId"]: nid for nid, n in nodes.items() if n["kind"] == "door"}
    entrance = defaultdict(list)
    for nid, n in nodes.items():
        if n["kind"] == "entrance":
            entrance[n["refId"]].append(nid)
    unreach = 0
    for b in blds:
        a = area_by.get(b["areaId"])
        while a is not None and a["parentId"]:
            a = area_by.get(a["parentId"])
        d, es = door.get(b["id"]), entrance.get(a["id"], []) if a else []
        if d is None or not es or any(find(d) != find(e) for e in es):
            unreach += 1
    res["unreachable"] = unreach

    # ---- entrances in use, no way through an area that holds neither end, no long detours
    def chain(aid):
        out = set()
        while aid:
            out.add(aid)
            aid = area_by[aid]["parentId"]
        return out

    b_area = {b["id"]: b["areaId"] for b in blds}

    def around(area=None, building=None):          # the areas a way with this end may drive in
        if building:
            return chain(b_area[building])
        return chain(area_by[area]["parentId"]) if area else set()

    ways = [(r, around(building=r["fromBuildingId"]) | around(building=r["toBuildingId"])) for r in world["routes"]] + \
        [(x, around(x["fromAreaId"]) | around(x["toAreaId"])) for x in world["flows"] + (world.get("traffic") or [])] + \
        [(ln, around(ln["areaId"])) for ln in links] + \
        [(s, around(s["fromAreaId"], s["fromBuildingId"]) | around(s["toAreaId"], s["toBuildingId"])) for s in streets or []]
    seg_area = {s["id"]: s.get("areaId") for s in segs}
    res["throughTraffic"] = sum(1 for w, ok in ways if any(seg_area.get(x) and seg_area[x] not in ok for x in w["segments"]))
    if complete:
        seen = {tuple(p) for w, _ok in ways for p in w["points"]}
        res["idleEntrances"] = sum(1 for es in entrance.values() if len(es) > 1 for e in es if npos(e) not in seen)
    else:
        res["idleEntrances"] = 0
    detours = []
    for f in world["flows"]:
        if not f["fromAreaId"] or len(f["points"]) < 2:
            continue
        a, b = area_by[f["fromAreaId"]], area_by[f["toAreaId"]]
        inner = a["depth"] > 0
        rects = [x["rect"] for x in areas if x["parentId"] == a["parentId"] and x["cityId"] == a["cityId"]] + (
            [core[a["parentId"]]] if inner and a["parentId"] in core else [] if inner else
            [x["rect"] for x in rsites if x["cityId"] == a["cityId"]])
        got = sum(math.dist(p, q) for p, q in zip(f["points"], f["points"][1:]))
        p, q = tuple(f["points"][0]), tuple(f["points"][-1])
        if got <= DETOUR * math.dist(p, q) + DETOUR_SLACK:
            continue
        way = _free_way(p, q, rects, 0.8 if inner else 2.0)
        if got > DETOUR * way + DETOUR_SLACK:
            detours.append({"from": a["path"], "to": b["path"], "network": round(got, 1), "free": round(way, 1)})
    res["flowDetours"], res["detours"] = len(detours), detours
    res["flowsWithoutPath"] = sum(1 for f in world["flows"] if not f["points"])
    rnodes = {n["refId"] for n in nodes.values() if n["kind"] == "resource"}
    res["resourcesUnlinked"] = sum(1 for r in world.get("resources", []) if r["id"] not in rnodes) + \
        sum(1 for r in world.get("resources", []) for ln in r["links"] if not ln["segments"])

    # ---- homesteads: house and annex plots inside the footprint, apart, the door on the house, no annex at the door
    plots_bad = side_bad = 0
    door_node = {n["refId"]: n for n in nodes.values() if n["kind"] == "door"}
    for b in blds:
        foot = {"x": b["x"], "z": b["z"], "w": b["w"], "d": b["d"]}
        house = b.get("house") or foot
        ann = b.get("annexes") or []
        rects = [house] + [{k: a[k] for k in ("x", "z", "w", "d")} for a in ann]
        bad = any(not (_inside_rect(r["x"], r["z"], foot, 0.011) and
                       _inside_rect(r["x"] + r["w"], r["z"] + r["d"], foot, 0.011)) for r in rects)
        for i, r in enumerate(rects):
            for o in rects[i + 1:]:
                if min(r["x"] + r["w"], o["x"] + o["w"]) - max(r["x"], o["x"]) > 0.011 and \
                        min(r["z"] + r["d"], o["z"] + o["d"]) - max(r["z"], o["z"]) > 0.011:
                    bad = True
        plots_bad += bad
        dn = door_node.get(b["id"])
        if dn is None:
            continue
        x, z = dn["x"], dn["z"]
        on_house = (_inside_rect(x, z, house, 0.011) and
                    min(abs(x - house["x"]), abs(x - house["x"] - house["w"]),
                        abs(z - house["z"]), abs(z - house["z"] - house["d"])) <= 0.011)
        sides = [k for k, v in (("N", abs(z - b["z"])), ("S", abs(z - b["z"] - b["d"])),
                                ("W", abs(x - b["x"])), ("E", abs(x - b["x"] - b["w"]))) if v <= 0.011]
        touch = 0
        for a in ann:
            for k in sides:
                if (k == "N" and a["z"] - b["z"] <= 0.011) or (k == "S" and b["z"] + b["d"] - a["z"] - a["d"] <= 0.011) or \
                        (k == "W" and a["x"] - b["x"] <= 0.011) or (k == "E" and b["x"] + b["w"] - a["x"] - a["w"] <= 0.011):
                    touch += 1
        side_bad += (not on_house) + touch
    res["annexPlots"], res["annexDoorSide"] = plots_bad, side_bad
    return res


KEYS = ("missingNodes", "nearBuilding", "crossingArea", "avenueArea", "avenueCoast", "laneArea", "areaGaps", "areaCoast", "banks",
        "bridgeLand", "bridgeEnds", "bridgeCrossings", "joinOffNode", "sharpCorners", "parallelClose",
        "routesMissingGate", "unreachable", "flowsWithoutPath", "resourcesUnlinked", "plansWithoutPath", "idleEntrances", "throughTraffic",
        "flowDetours", "annexPlots",
        "annexDoorSide")


def violations(res: dict) -> int:
    return sum(res[k] for k in KEYS) + sum(res["offNetwork"].values()) + sum(res["unknownSegmentIds"].values())


def _get(url):
    with urllib.request.urlopen(url) as r:
        return json.loads(r.read())


if __name__ == "__main__":
    after = "--after" in sys.argv
    argv = [a for a in sys.argv[1:] if a != "--after"]
    base = argv[0]
    for key in argv[1:]:
        w = _get(f"{base}/api/projects/{key}/world")
        streets = []
        for b in w["buildings"][:: max(1, len(w["buildings"]) // 12)]:
            streets += _get(f"{base}/api/projects/{key}/streets?buildingId={b['id']}")
        for a in w["areas"][:: max(1, len(w["areas"]) // 8)]:
            streets += _get(f"{base}/api/projects/{key}/streets?areaId={a['id']}")
        for s in [s for s in w["shapes"] if s["users"]][:6]:
            streets += _get(f"{base}/api/projects/{key}/streets?shapeId={s['id']}")
        plans, afters = [], []
        prs = _get(f"{base}/api/projects/{key}/prs?limit=12")
        if after:                                   # every turn with a town after it, also beyond the first 12
            prs += [p for p in _get(f"{base}/api/projects/{key}/prs?limit=1000") if p["source"] == "scenario"
                    and p["id"] not in {q["id"] for q in prs}]
        for i, pr in enumerate(prs):
            pid = urllib.parse.quote(pr["id"], safe="")
            t = _get(f"{base}/api/projects/{key}/prs/{pid}/turn")
            if i < 12 and not t.get("after"):
                plans.append(t["plan"])
            if after and t.get("after"):            # a refactor's plan is told on the town after (its network)
                afters.append((pr["id"], _get(f"{base}/api/projects/{key}/prs/{pid}/world"), t["plan"]))
        res = check(w, streets, plans)
        print(key, violations(res), json.dumps(res, ensure_ascii=False))
        for pid, aw, pl in afters:
            res = check(aw, None, [pl])
            print(f"{key} after {pid}", violations(res), json.dumps(res, ensure_ascii=False))
