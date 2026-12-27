"""Geometry checker of the road network (docs/contract.md, "Road network"): counts every rule violation of a world
(and of streets fetched for it). Used by the unit tests and runnable against a live server:

    python3 server/tests/netcheck.py http://127.0.0.1:8792 ksef friday
"""
from __future__ import annotations

import json
import sys
import urllib.request
from collections import defaultdict

EPS = 1e-6


def _open_hit(seg, r) -> bool:
    """Axis-aligned segment intersects the open interior of rect r."""
    (ax, az), (bx, bz) = seg
    lx, hx, lz, hz = min(ax, bx), max(ax, bx), min(az, bz), max(az, bz)
    return lx < r["x"] + r["w"] - EPS and hx > r["x"] + EPS and lz < r["z"] + r["d"] - EPS and hz > r["z"] + EPS


def _inside(seg, r) -> bool:
    (ax, az), (bx, bz) = seg
    return all(r["x"] - EPS <= x <= r["x"] + r["w"] + EPS and r["z"] - EPS <= z <= r["z"] + r["d"] + EPS
               for x, z in ((ax, az), (bx, bz)))


def _on_border(p, r) -> bool:
    x, z = p
    inx = r["x"] - EPS <= x <= r["x"] + r["w"] + EPS
    inz = r["z"] - EPS <= z <= r["z"] + r["d"] + EPS
    return inx and inz and (abs(x - r["x"]) < EPS or abs(x - r["x"] - r["w"]) < EPS or abs(z - r["z"]) < EPS or
                            abs(z - r["z"] - r["d"]) < EPS)


def _cover(pieces: list[tuple[float, float, float, float]], index) -> bool:
    """Every axis-aligned piece of a polyline lies on network segments."""
    for ax, az, bx, bz in pieces:
        if abs(ax - bx) > EPS and abs(az - bz) > EPS:
            return False
        if abs(az - bz) < EPS:
            ivs = index[("h", round(az, 3))]
            lo, hi = min(ax, bx), max(ax, bx)
        else:
            ivs = index[("v", round(ax, 3))]
            lo, hi = min(az, bz), max(az, bz)
        cur = lo
        for a, b in sorted(ivs):
            if a <= cur + EPS and b > cur:
                cur = b
            if cur >= hi - EPS:
                break
        if cur < hi - EPS:
            return False
    return True


def _pieces(points):
    return [(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]) for i in range(len(points) - 1)]


def _crossings_at_nodes(paths: list[list[list[float]]]) -> int:
    """Transversal crossings of polylines at shared points (two paths passing straight through each other) plus
    proper crossings of their pieces."""
    def dirs_at(pts):
        out = {}
        for i in range(1, len(pts) - 1):
            p = (round(pts[i][0], 3), round(pts[i][1], 3))
            out[p] = (_dir(pts[i], pts[i - 1]), _dir(pts[i], pts[i + 1]))
        return out

    def straight(pts):
        """Interior points of pieces (for straight pass-through crossings at a point on another's corner)."""
        return pts

    order = {"E": 0, "S": 1, "W": 2, "N": 3}
    n = 0
    info = [dirs_at(p) for p in paths]
    pieces = [_pieces(p) for p in paths]
    for i in range(len(paths)):
        for j in range(i + 1, len(paths)):
            for p, (a1, a2) in info[i].items():
                b = info[j].get(p)
                if b is None:
                    b = _through(pieces[j], p)
                if b is None:
                    continue
                b1, b2 = b
                if len({a1, a2, b1, b2}) < 4:
                    continue
                oa = sorted((order[a1], order[a2]))
                inside = oa[0] < order[b1] < oa[1]
                if inside != (oa[0] < order[b2] < oa[1]):
                    n += 1
            for p, (b1, b2) in info[j].items():           # straight pieces of i through corners of j handled above;
                if p in info[i]:                           # straight piece of i through a corner of j:
                    continue
                a = _through(pieces[i], p)
                if a is None:
                    continue
                a1, a2 = a
                if len({a1, a2, b1, b2}) < 4:
                    continue
                oa = sorted((order[a1], order[a2]))
                if (oa[0] < order[b1] < oa[1]) != (oa[0] < order[b2] < oa[1]):
                    n += 1
            for ax, az, bx, bz in pieces[i]:              # straight pieces crossing straight pieces
                for cx, cz, dx, dz in pieces[j]:
                    if _proper(ax, az, bx, bz, cx, cz, dx, dz):
                        n += 1
    return n


def _dir(p, q):
    if abs(p[0] - q[0]) > abs(p[1] - q[1]):
        return "E" if q[0] > p[0] else "W"
    return "S" if q[1] > p[1] else "N"


def _through(pieces, p):
    x, z = p
    for ax, az, bx, bz in pieces:
        if abs(az - bz) < EPS and abs(az - z) < EPS and min(ax, bx) + EPS < x < max(ax, bx) - EPS:
            return ("E", "W")
        if abs(ax - bx) < EPS and abs(ax - x) < EPS and min(az, bz) + EPS < z < max(az, bz) - EPS:
            return ("N", "S")
    return None


def _proper(ax, az, bx, bz, cx, cz, dx, dz) -> bool:
    h1 = abs(az - bz) < EPS
    h2 = abs(cz - dz) < EPS
    if h1 == h2:
        return False
    if not h1:
        ax, az, bx, bz, cx, cz, dx, dz = cx, cz, dx, dz, ax, az, bx, bz
    # (ax..bx, az) horizontal, (cx, cz..dz) vertical
    return min(ax, bx) + EPS < cx < max(ax, bx) - EPS and min(cz, dz) + EPS < az < max(cz, dz) - EPS


def check(world: dict, streets: list[dict] | None = None) -> dict:
    net = world["network"]
    nodes = {n["id"]: n for n in net["nodes"]}
    segs = net["segments"]
    geo = {s["id"]: ((nodes[s["a"]]["x"], nodes[s["a"]]["z"]), (nodes[s["b"]]["x"], nodes[s["b"]]["z"])) for s in segs}
    areas = world["areas"]
    cities = world["cities"]
    res = {"nodes": len(nodes), "segments": len(segs)}
    res["notAxisAligned"] = sum(1 for g in geo.values() if abs(g[0][0] - g[1][0]) > EPS and abs(g[0][1] - g[1][1]) > EPS)
    res["missingNodes"] = sum(1 for s in segs if s["a"] not in nodes or s["b"] not in nodes)
    # buildings
    cell = 8.0
    bgrid = defaultdict(list)
    for b in world["buildings"]:
        for i in range(int(b["x"] // cell), int((b["x"] + b["w"]) // cell) + 1):
            for j in range(int(b["z"] // cell), int((b["z"] + b["d"]) // cell) + 1):
                bgrid[(i, j)].append(b)

    def cells(g):
        (ax, az), (bx, bz) = g
        for i in range(int(min(ax, bx) // cell), int(max(ax, bx) // cell) + 1):
            for j in range(int(min(az, bz) // cell), int(max(az, bz) // cell) + 1):
                yield (i, j)

    hit_b = 0
    for sid, g in geo.items():
        seen = set()
        for c in cells(g):
            for b in bgrid.get(c, ()):
                if b["id"] in seen:
                    continue
                seen.add(b["id"])
                if _open_hit(g, b):
                    hit_b += 1
    res["throughBuilding"] = hit_b
    # areas: a segment touching an area's interior must lie inside it; border passages only at its entrance
    cross_a = 0
    for g in geo.values():
        for a in areas:
            if _open_hit(g, a["rect"]) and not _inside(g, a["rect"]):
                cross_a += 1
    res["crossingArea"] = cross_a
    inc = defaultdict(list)
    for s in segs:
        inc[s["a"]].append(s["id"])
        inc[s["b"]].append(s["id"])
    bad_pass = 0
    for nid, sids in inc.items():
        n = nodes[nid]
        p = (n["x"], n["z"])
        for a in areas:
            if not _on_border(p, a["rect"]):
                continue
            ins = any(_open_hit(geo[s], a["rect"]) for s in sids)
            outs = any(not _inside(geo[s], a["rect"]) for s in sids)
            if ins and outs and not (n["kind"] == "entrance" and n["refId"] == a["id"]):
                bad_pass += 1
        for c in cities:
            if not _on_border(p, c["rect"]):
                continue
            ins = any(_open_hit(geo[s], c["rect"]) for s in sids)
            outs = any(not _inside(geo[s], c["rect"]) for s in sids)
            if ins and outs and n["kind"] not in ("gate", "exit"):
                bad_pass += 1
    res["borderPassNotEntrance"] = bad_pass
    along = 0
    for g in geo.values():
        for a in areas + [{"rect": c["rect"]} for c in cities]:
            r = a["rect"]
            (ax, az), (bx, bz) = g
            if abs(az - bz) < EPS and (abs(az - r["z"]) < EPS or abs(az - r["z"] - r["d"]) < EPS) and \
                    min(ax, bx) < r["x"] + r["w"] - EPS and max(ax, bx) > r["x"] + EPS:
                along += 1
            if abs(ax - bx) < EPS and (abs(ax - r["x"]) < EPS or abs(ax - r["x"] - r["w"]) < EPS) and \
                    min(az, bz) < r["z"] + r["d"] - EPS and max(az, bz) > r["z"] + EPS:
                along += 1
    res["alongBorder"] = along
    res["highwayInCity"] = sum(1 for s in segs if s["level"] == "highway"
                               for c in cities if _open_hit(geo[s["id"]], c["rect"]))
    # pairs of segments: crossing or overlapping away from a shared node
    hs = [(min(g[0][0], g[1][0]), max(g[0][0], g[1][0]), g[0][1], s["id"]) for s in segs
          for g in [geo[s["id"]]] if abs(g[0][1] - g[1][1]) < EPS]
    vs = [(min(g[0][1], g[1][1]), max(g[0][1], g[1][1]), g[0][0], s["id"]) for s in segs
          for g in [geo[s["id"]]] if abs(g[0][0] - g[1][0]) < EPS and abs(g[0][1] - g[1][1]) > EPS]
    bad_pairs = 0
    for group in (hs, vs):
        by = defaultdict(list)
        for lo, hi, c, sid in group:
            by[round(c, 3)].append((lo, hi, sid))
        for items in by.values():
            items.sort()
            for k in range(1, len(items)):
                if items[k][0] < max(x[1] for x in items[:k]) - EPS:
                    bad_pairs += 1
    ends = {s["id"]: {s["a"], s["b"]} for s in segs}
    pos_node = {(round(n["x"], 3), round(n["z"], 3)): n["id"] for n in nodes.values()}
    vcol = defaultdict(list)
    for lo, hi, x, sid in vs:
        vcol[int(x // cell)].append((lo, hi, x, sid))
    for lo, hi, z, sid in hs:
        for ci in range(int(lo // cell), int(hi // cell) + 1):
            for vlo, vhi, x, vid in vcol.get(ci, ()):
                if lo - EPS <= x <= hi + EPS and vlo - EPS <= z <= vhi + EPS:
                    n = pos_node.get((round(x, 3), round(z, 3)))
                    if n is None or n not in ends[sid] or n not in ends[vid]:
                        bad_pairs += 1
    res["badSegmentPairs"] = bad_pairs
    # polylines on the network
    index = defaultdict(list)
    for (ax, az), (bx, bz) in geo.values():
        if abs(az - bz) < EPS:
            index[("h", round(az, 3))].append((min(ax, bx), max(ax, bx)))
        if abs(ax - bx) < EPS:
            index[("v", round(ax, 3))].append((min(az, bz), max(az, bz)))
    seg_ids = set(geo)
    off = {"routes": 0, "flows": 0, "streets": 0}
    unknown_ids = {"routes": 0, "flows": 0, "streets": 0}
    for name, items in (("routes", world["routes"]), ("flows", world["flows"]), ("streets", streets or [])):
        for it in items:
            if len(it["points"]) < 2 or not _cover(_pieces(it["points"]), index):
                off[name] += 1
            unknown_ids[name] += sum(1 for s in it["segments"] if s not in seg_ids)
    res["offNetwork"] = off
    res["unknownSegmentIds"] = unknown_ids
    gates = {g["id"]: g for g in world["gates"]}
    gate_nodes = {n["refId"]: n for n in nodes.values() if n["kind"] == "gate"}
    miss = 0
    for r in world["routes"]:
        g = gates[r["gateId"]]
        gn = gate_nodes.get(r["gateId"])
        if [g["x"], g["z"]] not in r["points"] or gn is None or \
                not any(gn["id"] in ends.get(s, ()) for s in r["segments"]):
            miss += 1
    res["routesMissingGate"] = miss
    # crossings
    hw = [s for s in segs if s["level"] == "highway"]
    res["highwayCrossings"] = sum(1 for i, s in enumerate(hw) for t in hw[i + 1:]
                                  if _proper(*geo[s["id"]][0], *geo[s["id"]][1], *geo[t["id"]][0], *geo[t["id"]][1]))
    cross = [f["points"] for f in world["flows"] if f["fromAreaId"] is None and f["points"]]
    inner = defaultdict(list)
    for f in world["flows"]:
        if f["fromAreaId"] is not None and f["points"]:
            inner[f["fromCityId"]].append(f["points"])
    res["flowCrossingsCrossCity"] = _crossings_at_nodes(cross)
    res["flowCrossingsInCity"] = {c: _crossings_at_nodes(v) for c, v in sorted(inner.items())}
    res["flowsWithoutPath"] = sum(1 for f in world["flows"] if not f["points"])
    return res


def violations(res: dict) -> int:
    keys = ("notAxisAligned", "missingNodes", "throughBuilding", "crossingArea", "borderPassNotEntrance",
            "alongBorder", "highwayInCity", "badSegmentPairs", "routesMissingGate", "flowsWithoutPath")
    return sum(res[k] for k in keys) + sum(res["offNetwork"].values()) + sum(res["unknownSegmentIds"].values())


def _get(url):
    with urllib.request.urlopen(url) as r:
        return json.loads(r.read())


if __name__ == "__main__":
    base = sys.argv[1]
    for key in sys.argv[2:]:
        w = _get(f"{base}/api/projects/{key}/world")
        streets = []
        for b in w["buildings"][:: max(1, len(w["buildings"]) // 12)]:
            streets += _get(f"{base}/api/projects/{key}/streets?buildingId={b['id']}")
        for a in w["areas"][:: max(1, len(w["areas"]) // 8)]:
            streets += _get(f"{base}/api/projects/{key}/streets?areaId={a['id']}")
        for s in [s for s in w["shapes"] if s["users"]][:6]:
            streets += _get(f"{base}/api/projects/{key}/streets?shapeId={s['id']}")
        print(key, json.dumps(check(w, streets), ensure_ascii=False))
