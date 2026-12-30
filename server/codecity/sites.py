"""Provisional construction sites of a turn (docs/contract.md, "Pull requests: the review").

A changed file with no building at the scanned ref (a file an open PR adds, one a merged PR removed, the far end of a
rename into another area) gets a `Site`: a free lot of the persisted layout where the client draws a ghost building.

Rules:
- The area is the file's directory area, else the nearest existing ancestor area of its component (an annex counts
  after the main area of the same directory). Files outside the components, tests, data-only files and files that
  would not be buildings (binary, docs in a code component) get no site.
- The lot, first match: the file's own kept lot (a removed file whose lot is still empty), a free lot of that area
  big enough for the footprint, a free spot inside the area (the lot grid's gaps kept from lots and sub-areas), the
  same in the ancestor areas, and last a free spot in the green next to the district (2 m from every area).
- No site stands on a road: lanes, drives and avenues of the drawn network are kept clear like the lots.
- Kind from `kinds.classify` on the path alone; size class from the changed line count (additions of a new file,
  deletions of a removed one), as `layout.size_class` does for nloc.
- Sites of one turn never overlap each other nor a lot in use; they are computed from the turn's changes in order
  (deterministic, so stable for the same turn) and never persisted: the layout is read, never written.
"""
from __future__ import annotations

import math

from . import analysis
from . import kinds as kinds_mod
from .layout import BUILDING_GAP, EPS, FOOTPRINTS, LOT_CLEAR, Area, LayoutResult, Rect, _free_spot, size_class

GREEN_GAP = 2.0       # a fallback site in the green keeps this from every area
GREEN_REACH = 40.0    # and stands at most this far from its district
ROAD_CLEAR = 0.6      # from the middle of a road to a site's lot (the lot has its own margin round the footprint)
ROAD_PIECE = 4.0      # slanting road lines are kept clear in pieces of this length, each by its bounding box


def _road_rects(network: dict | None) -> dict[str | None, list[Rect]]:
    """The land roads as thin rectangles, by the area they run in (None: between the estates)."""
    out: dict[str | None, list[Rect]] = {}
    for s in (network or {}).get("segments", ()):
        if s["level"] not in ("lane", "drive", "avenue"):
            continue
        rects = out.setdefault(s.get("areaId"), [])
        for (ax, az), (bx, bz) in zip(s["points"], s["points"][1:]):
            straight = abs(ax - bx) < EPS or abs(az - bz) < EPS
            n = 1 if straight else max(1, math.ceil(math.hypot(bx - ax, bz - az) / ROAD_PIECE))
            for i in range(n):
                x0, x1 = sorted((ax + (bx - ax) * i / n, ax + (bx - ax) * (i + 1) / n))
                z0, z1 = sorted((az + (bz - az) * i / n, az + (bz - az) * (i + 1) / n))
                rects.append(Rect(x0, z0, x1 - x0, z1 - z0))
    return out


class SitePlanner:
    def __init__(self, layout: LayoutResult, project, data_only=(), is_test=None, is_building_file=None,
                 network: dict | None = None):
        self.lay = layout
        self.project = project
        self.roads = _road_rects(network)
        self.data_only = set(data_only)
        self.is_test = is_test or (lambda p: False)
        self.is_building_file = is_building_file or (lambda p, stack, role: True)
        self.used: dict[str, list[Rect]] = {}            # area id -> lots taken (buildings and earlier sites)
        for b in layout.buildings.values():
            self.used.setdefault(b.area_id, []).append(b.lot)
        self.taken: list[Rect] = []                       # lots of this turn's sites
        self.by_city_path: dict[tuple[str, str], list[Area]] = {}
        for a in sorted(layout.areas.values(), key=lambda a: (a.annex, a.created_at, a.id)):
            self.by_city_path.setdefault((a.city, a.path), []).append(a)
        self.memo: dict[str, dict | None] = {}

    def _component(self, path: str):
        best = None
        for c in self.project.components:
            if c.path == "" or path.startswith(c.path + "/"):
                if best is None or len(c.path) > len(best.path):
                    best = c
        return best

    def area_of(self, path: str) -> tuple[Area | None, object]:
        """Deepest existing area for a repo path: its directory's area or the nearest ancestor's."""
        comp = self._component(path)
        if comp is None or comp.name not in self.lay.cities:
            return None, comp
        rel = path[len(comp.path) + 1:] if comp.path else path
        d = rel.rsplit("/", 1)[0] if "/" in rel else ""
        while True:
            got = self.by_city_path.get((comp.name, d))
            if got:
                return got[0], comp
            if d == "":
                return None, comp
            d = d.rsplit("/", 1)[0] if "/" in d else ""

    def site(self, path: str, lines: int | None) -> dict | None:
        if path in self.memo:
            return self.memo[path]
        out = None
        if path and path not in self.data_only and not self.is_test(path):
            area, comp = self.area_of(path)
            if area is not None and self.is_building_file(path, comp.stack, comp.role):
                edge = size_class(int((lines or 0) * 0.85))
                got = self._lot(path, area, edge)
                if got is not None:
                    lot, lot_area = got
                    self.taken.append(lot)
                    self.used.setdefault(lot_area, []).append(lot)
                    jsx = analysis.ext_of(path) in (".tsx", ".jsx")    # no source yet: a .tsx file is JSX
                    kind = kinds_mod.classify(path, {"ts": {"jsx": jsx}}, comp,
                                              rules=getattr(self.project, "roles", ()))
                    out = {"x": round(lot.x + (lot.w - edge) / 2, 2), "z": round(lot.z + (lot.d - edge) / 2, 2),
                           "w": edge, "d": edge, "areaId": lot_area, "cityId": "c-" + area.city, "kind": kind,
                           "size": FOOTPRINTS.index(edge) + 1}
        self.memo[path] = out
        return out

    def _free(self, r: Rect) -> bool:
        return not any(r.near(o, 0.0) for o in self.taken)

    def _lot(self, path: str, area: Area, edge: float) -> tuple[Rect, str] | None:
        """The site's lot (footprint + BUILDING_GAP) and the id of the area it stands in (the district in the green)."""
        e = edge + BUILDING_GAP
        gone = self.lay.gone.get(path)
        if gone and gone[0] == area.id and min(gone[1].w, gone[1].d) >= e - EPS and \
                not any(gone[1].near(u, -EPS * 10) for u in self.used.get(area.id, [])) and self._free(gone[1]):
            return gone[1], area.id
        host: Area | None = area
        while host is not None:
            used = self.used.get(host.id, [])
            for lot in sorted(self.lay.lots.get(host.id, {}).values(), key=lambda l: l.idx):
                r = lot.rect
                if min(r.w, r.d) >= e - EPS and self._free(r) and not any(r.near(u, -EPS * 10) for u in used):
                    return Rect(r.x + (r.w - e) / 2, r.z + (r.d - e) / 2, e, e), host.id
            obstacles = [(l.rect, 0.0) for l in self.lay.lots.get(host.id, {}).values()]
            obstacles += [(u, 0.0) for u in used] + [(t, 0.0) for t in self.taken]
            obstacles += [(a.rect, LOT_CLEAR) for a in self.lay.areas.values() if a.parent == host.id]
            r = host.rect
            obstacles += [(q, ROAD_CLEAR) for key in (host.id, None) for q in self.roads.get(key, []) if q.near(r, 0.0)]
            spot = _free_spot(Rect(r.x + LOT_CLEAR, r.z + LOT_CLEAR, r.w - 2 * LOT_CLEAR, r.d - 2 * LOT_CLEAR),
                              obstacles, e, e)
            if spot is not None:
                return Rect(spot[0], spot[1], e, e), host.id
            if host.parent is None:
                break
            host = self.lay.areas.get(host.parent)
        # the district is full: the green next to it
        top = host or area
        g = GREEN_REACH
        region = Rect(top.rect.x - g, top.rect.z - g, top.rect.w + 2 * g, top.rect.d + 2 * g)
        obstacles = [(a.rect, GREEN_GAP) for a in self.lay.areas.values() if a.city == top.city and a.parent is None]
        obstacles += [(rr, GREEN_GAP) for c, rr in self.lay.resources.values() if c == top.city]
        obstacles += [(t, 0.0) for t in self.taken]
        obstacles += [(q, ROAD_CLEAR) for q in self.roads.get(None, []) if q.near(region, 0.0)]
        best = None
        cx, cz = top.rect.x + top.rect.w / 2, top.rect.z + top.rect.d / 2
        step = 2.0
        n = int(region.w // step)
        m = int(region.d // step)
        for j in range(m):
            for i in range(n):
                cand = Rect(region.x + i * step, region.z + j * step, e, e)
                if any(cand.near(o, gap) for o, gap in obstacles):
                    continue
                dist = abs(cand.x + e / 2 - cx) - top.rect.w / 2 + abs(cand.z + e / 2 - cz) - top.rect.d / 2
                key = (dist, j, i)
                if best is None or key < best[0]:
                    best = (key, cand)
        return (best[1], top.id) if best else None


def plan_sites(steps: list[dict], built, project) -> None:
    """Fill `from` and `site` of every change of the steps in place (see the module docstring)."""
    lay = getattr(built, "layout", None)
    for st in steps:
        for c in st["changes"]:
            c.setdefault("from", None)
            c["site"] = None
    if lay is None:
        return
    from .world import _is_building_file, is_test_path
    sp = SitePlanner(lay, project, built.data_only, is_test_path, _is_building_file, built.world.get("network"))
    by_path = built.by_path
    for st in steps:
        for c in st["changes"]:
            path, old, status = c["path"], c.get("from"), c["status"]
            if status == "renamed" and old:
                if by_path.get(path):
                    c["buildingId"] = by_path[path]
                    other, here = old, path
                elif by_path.get(old):
                    c["buildingId"] = by_path[old]
                    other, here = path, old
                else:
                    c["site"] = sp.site(path, c.get("additions"))
                    continue
                a_other, _ = sp.area_of(other)
                b = lay.buildings.get(here)
                if a_other is not None and b is not None and a_other.id != b.area_id:
                    c["site"] = sp.site(other, c.get("additions") or c.get("deletions"))
                continue
            if c.get("buildingId"):
                continue
            lines = c.get("deletions") if status == "deleted" else c.get("additions")
            c["site"] = sp.site(path, lines)
