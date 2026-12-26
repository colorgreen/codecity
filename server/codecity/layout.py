"""Stable geography: cities, districts, building lots and gates persisted per project in the state DB.

Rules: a city and its districts get fixed rectangles when first created (each district has about 50% spare lots);
a new file takes a never-used lot in its district, then a lot left by a deleted file, then an annex at the city's
+Z edge; nothing that exists ever moves. Cities stand side by side along X with a road gap between them and only
grow towards +Z, so the N, E and W walls never move and gates sit on those walls.
"""
from __future__ import annotations

import fnmatch
import hashlib
import json
import math
import time
from dataclasses import dataclass, field

from .store import Store

LOT = 8.0            # lot edge; buildings are at most 5.5 wide, so lots leave a street of 2.5
PAD = 2.0            # inner padding of a district
STREET = 6.0         # gap between districts
MARGIN = 10.0        # between the city wall and its districts (inner ring road, gate approaches)
CITY_GAP = 60.0      # between cities (roads)
GATE_WIDTH = 6.0
GATE_STEP = 10.0
RESERVE = 1.5        # lots per file at district creation
MIN_DISTRICTS, MAX_DISTRICTS = 4, 14
ROOT_NAME = "(katalog główny)"
OTHER_NAME = "inne"


def short_hash(s: str, n: int = 10) -> str:
    return hashlib.sha1(s.encode("utf-8")).hexdigest()[:n]


def building_id(path: str) -> str:
    return "b-" + short_hash(path)


def size_class(lines: int) -> float:
    if lines < 80:
        return 2.5
    if lines < 200:
        return 3.5
    if lines < 400:
        return 4.5
    return 5.5


def height_for(functions: int) -> float:
    return round(min(60.0, 3.0 + 1.2 * (max(0, functions) ** 0.75)), 2)


@dataclass
class Rect:
    x: float
    z: float
    w: float
    d: float

    def as_dict(self):
        return {"x": round(self.x, 2), "z": round(self.z, 2), "w": round(self.w, 2), "d": round(self.d, 2)}


@dataclass
class City:
    name: str
    rect: Rect
    d0: float                 # depth at creation: E/W wall segment that holds gate slots
    annex_x: float
    annex_z: float
    annex_row: float

    @property
    def id(self):
        return "c-" + self.name


@dataclass
class District:
    id: str
    city: str
    name: str
    rules: dict
    rect: Rect
    cols: int
    rows: int
    created_at: float = 0.0

    @property
    def capacity(self):
        return self.cols * self.rows


@dataclass
class Placement:
    path: str
    district: str
    lot: int
    size: float
    present: bool


@dataclass
class PlacedBuilding:
    id: str
    path: str
    city_id: str
    district_id: str
    x: float
    z: float
    w: float
    d: float
    lot: Rect


@dataclass
class LayoutResult:
    cities: dict[str, City] = field(default_factory=dict)
    districts: dict[str, District] = field(default_factory=dict)
    buildings: dict[str, PlacedBuilding] = field(default_factory=dict)     # by path


def _grid(n_lots: int) -> tuple[int, int]:
    cols = max(2, math.ceil(math.sqrt(n_lots)))
    rows = max(2, math.ceil(n_lots / cols))
    return cols, rows


def _district_size(cols: int, rows: int) -> tuple[float, float]:
    return cols * LOT + 2 * PAD, rows * LOT + 2 * PAD


def _rule_match(rules: dict, rel: str) -> int:
    """Specificity of a district rule set for a component-relative path (-1 = no match)."""
    best = -1
    d = rel.rsplit("/", 1)[0] if "/" in rel else ""
    for g in rules.get("globs", []):
        if fnmatch.fnmatch(rel, g):
            best = max(best, 10_000)
    for p in rules.get("dirs", []):
        if rel.startswith(p + "/"):
            best = max(best, len(p) + 1)
    for p in rules.get("files", []):
        if d == p:
            best = max(best, len(p) + 1)
    return best


def default_groups(rels: list[str]) -> list[dict]:
    """Directory groups so a city has roughly 4 to 14 districts. Returns [{name, rules, files}]."""
    def top(rel, base):
        rest = rel[len(base) + 1:] if base else rel
        return rest.split("/", 1)[0] if "/" in rest else None

    def split(base, files):
        subs: dict[str, list[str]] = {}
        direct = []
        for f in files:
            t = top(f, base)
            if t is None:
                direct.append(f)
            else:
                subs.setdefault(f"{base}/{t}" if base else t, []).append(f)
        out = [{"name": k, "rules": {"dirs": [k]}, "files": v} for k, v in sorted(subs.items())]
        if direct:
            out.append({"name": base or ROOT_NAME, "rules": {"files": [base]}, "files": direct})
        return out

    total = max(1, len(rels))
    groups = split("", rels)
    for _ in range(40):
        if len(groups) >= MAX_DISTRICTS:
            break
        splittable = [g for g in groups if "dirs" in g["rules"] and len(g["rules"]["dirs"]) == 1 and
                      any("/" in f[len(g["rules"]["dirs"][0]) + 1:] for f in g["files"])]
        if not splittable:
            break
        big = max(splittable, key=lambda g: len(g["files"]))
        if not (len(groups) < MIN_DISTRICTS or len(big["files"]) / total > 0.35):
            break
        parts = split(big["rules"]["dirs"][0], big["files"])
        if len(parts) <= 1 and "files" in parts[0]["rules"]:
            break
        if len(groups) - 1 + len(parts) > 2 * MAX_DISTRICTS and len(groups) >= MIN_DISTRICTS:
            break               # too fragmented: keep the big group (overflow is merged into "inne" below)
        groups.remove(big)
        groups.extend(parts)
    if len(groups) > MAX_DISTRICTS:
        groups.sort(key=lambda g: -len(g["files"]))
        keep, rest = groups[:MAX_DISTRICTS - 1], groups[MAX_DISTRICTS - 1:]
        merged = {"name": OTHER_NAME, "rules": {"dirs": [], "files": []}, "files": []}
        for g in rest:
            merged["rules"]["dirs"] += g["rules"].get("dirs", [])
            merged["rules"]["files"] += g["rules"].get("files", [])
            merged["files"] += g["files"]
        groups = keep + [merged]
    return groups


class Layout:
    def __init__(self, store: Store, project: str):
        self.store = store
        self.project = project

    # -- persistence ------------------------------------------------------------------------------------------------
    def _load(self) -> tuple[dict[str, City], dict[str, District], dict[str, Placement]]:
        cities = {}
        for name, x, z, w, d, d0, ax, az, ar in self.store.q(
                "SELECT name, x, z, w, d, d0, annex_x, annex_z, annex_row FROM cities WHERE project=?", (self.project,)):
            cities[name] = City(name, Rect(x, z, w, d), d0, ax, az, ar)
        districts = {}
        for did, city, name, rules, x, z, w, d, cols, rows, created in self.store.q(
                "SELECT id, city, name, rules, x, z, w, d, cols, rows, created_at FROM districts WHERE project=? "
                "ORDER BY created_at, id", (self.project,)):
            districts[did] = District(did, city, name, json.loads(rules), Rect(x, z, w, d), cols, rows, created)
        placements = {}
        for path, district, lot, size, present in self.store.q(
                "SELECT path, district, lot, size, present FROM placements WHERE project=?", (self.project,)):
            placements[path] = Placement(path, district, lot, size, bool(present))
        return cities, districts, placements

    def _save_city(self, conn, c: City):
        conn.execute("INSERT OR REPLACE INTO cities VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                     (self.project, c.name, c.rect.x, c.rect.z, c.rect.w, c.rect.d, c.d0, c.annex_x, c.annex_z,
                      c.annex_row, time.time()))

    def _save_district(self, conn, d: District):
        conn.execute("INSERT OR REPLACE INTO districts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                     (self.project, d.id, d.city, d.name, json.dumps(d.rules), d.rect.x, d.rect.z, d.rect.w,
                      d.rect.d, d.cols, d.rows, d.created_at))

    # -- placement --------------------------------------------------------------------------------------------------
    def place(self, cities_files: list[tuple[str, str, list[tuple[str, int]]]],
              config_rules: list[tuple[str, str, list[str]]] | None = None) -> LayoutResult:
        """`cities_files`: [(city name, component path, [(repo path, lines)])] in config order.
        `config_rules`: [(city, district name, globs)] from the config (first match wins)."""
        config_rules = config_rules or []
        with self.store.tx() as conn:
            cities, districts, placements = self._load()
            now = time.time()
            seen: set[str] = set()
            for city_name, comp_path, files in cities_files:
                rel = {p: (p[len(comp_path) + 1:] if comp_path else p) for p, _ in files}
                lines = dict(files)
                seen.update(rel)
                if city_name not in cities:
                    self._create_city(conn, cities, districts, city_name, rel,
                                      [r for r in config_rules if r[0] == city_name], now)
                    # everything gets placed below like any new file (lots in creation order)
                city = cities[city_name]
                city_districts = [d for d in districts.values() if d.city == city_name]
                used: dict[str, set[int]] = {}
                freed: dict[str, list[str]] = {}
                for p in placements.values():
                    used.setdefault(p.district, set()).add(p.lot)
                    if not p.present and p.path not in rel:
                        freed.setdefault(p.district, []).append(p.path)
                for path in sorted(rel, key=lambda p: (p.count("/"), p)):
                    pl = placements.get(path)
                    if pl is not None and pl.district in districts:
                        if not pl.present:
                            pl.present = True
                            conn.execute("UPDATE placements SET present=1, removed_at=NULL WHERE project=? AND path=?",
                                         (self.project, path))
                        continue
                    home = self._district_for(rel[path], city_name, city_districts, config_rules)
                    if home is None:
                        home = self._new_district(conn, city, districts, self._group_for(rel[path], city_districts), now)
                        city_districts.append(home)
                    lot_owner = self._free_lot(conn, city, home, districts, city_districts, used, freed, placements,
                                               now)
                    target, lot = lot_owner
                    used.setdefault(target.id, set()).add(lot)
                    pl = Placement(path, target.id, lot, size_class(lines.get(path, 0)), True)
                    placements[path] = pl
                    conn.execute("INSERT OR REPLACE INTO placements VALUES (?,?,?,?,?,?,?,?)",
                                 (self.project, path, target.id, lot, pl.size, 1, now, None))
            for p in placements.values():
                if p.present and p.path not in seen:
                    p.present = False
                    conn.execute("UPDATE placements SET present=0, removed_at=? WHERE project=? AND path=?",
                                 (now, self.project, p.path))
            for c in cities.values():
                self._save_city(conn, c)
        return self._result(cities, districts, placements)

    def _result(self, cities, districts, placements) -> LayoutResult:
        res = LayoutResult(cities=cities, districts=districts)
        for p in placements.values():
            if not p.present or p.district not in districts:
                continue
            d = districts[p.district]
            col, row = p.lot % d.cols, p.lot // d.cols
            lx, lz = d.rect.x + PAD + col * LOT, d.rect.z + PAD + row * LOT
            off = (LOT - p.size) / 2
            res.buildings[p.path] = PlacedBuilding(building_id(p.path), p.path, "c-" + d.city, d.id,
                                                   round(lx + off, 2), round(lz + off, 2), p.size, p.size,
                                                   Rect(lx, lz, LOT, LOT))
        return res

    @staticmethod
    def _group_for(rel: str, city_districts: list[District]) -> dict:
        """District for a file no existing district covers: one directory level below the deepest directory that
        the city already splits (e.g. `app/newpkg` when `app` is split into subdirectories)."""
        if "/" not in rel:
            return {"name": ROOT_NAME, "rules": {"files": [""]}, "files": [rel]}
        parts = rel.split("/")[:-1]
        known = {p for d in city_districts for p in d.rules.get("files", []) + d.rules.get("dirs", [])}
        depth = 1
        for i in range(len(parts), 0, -1):
            if "/".join(parts[:i]) in known:
                depth = min(i + 1, len(parts))
                break
        name = "/".join(parts[:depth])
        return {"name": name, "rules": {"dirs": [name]}, "files": [rel]}

    @staticmethod
    def _district_for(rel: str, city: str, city_districts: list[District], config_rules) -> District | None:
        for c, name, globs in config_rules:
            if c == city and any(fnmatch.fnmatch(rel, g) for g in globs):
                for d in city_districts:
                    if d.rules.get("config") == name and not d.rules.get("parent"):
                        return d
        best, score = None, -1
        for d in city_districts:
            if d.rules.get("parent") or d.rules.get("config"):
                continue
            s = _rule_match(d.rules, rel)
            if s > score:
                best, score = d, s
        return best if score >= 0 else None

    def _free_lot(self, conn, city, home, districts, city_districts, used, freed, placements, now):
        chain = [home] + [d for d in city_districts if d.rules.get("parent") == home.id]
        for d in chain:
            taken = used.get(d.id, set())
            if len(taken) < d.capacity:
                lot = next(i for i in range(d.capacity) if i not in taken)
                return d, lot
        for d in chain:
            gone = freed.get(d.id) or []
            if gone:
                old = gone.pop(0)
                lot = placements[old].lot
                del placements[old]
                conn.execute("DELETE FROM placements WHERE project=? AND path=?", (self.project, old))
                used.get(d.id, set()).discard(lot)
                return d, lot
        annex = self._new_district(conn, city, districts, {
            "name": f"{home.name} (aneks {len(chain)})", "rules": {"parent": home.id},
            "files": [None] * max(8, home.capacity)}, now)
        city_districts.append(annex)
        return annex, 0

    def _new_district(self, conn, city: City, districts, group, now) -> District:
        """A district created after the city: placed in the annex band at the +Z edge, the city grows towards +Z."""
        cols, rows = _grid(max(8, math.ceil(len(group["files"]) * RESERVE)))
        w, d = _district_size(cols, rows)
        inner_left, inner_right = city.rect.x + MARGIN, city.rect.x + city.rect.w - MARGIN
        w = min(w, inner_right - inner_left)
        cols = max(2, int((w - 2 * PAD) // LOT))
        w, d = _district_size(cols, rows)
        if city.annex_x + w > inner_right + 0.01:
            city.annex_x = inner_left
            city.annex_z += city.annex_row + STREET
            city.annex_row = 0.0
        rect = Rect(city.annex_x, city.annex_z, w, d)
        city.annex_x += w + STREET
        city.annex_row = max(city.annex_row, d)
        need = rect.z + rect.d + MARGIN - city.rect.z
        if need > city.rect.d:
            city.rect.d = need
        did = "d-" + short_hash(f"{city.name}/{group['name']}/{now}/{len(districts)}")
        dist = District(did, city.name, group["name"], group["rules"], rect, cols, rows, now + len(districts) * 1e-6)
        districts[did] = dist
        self._save_district(conn, dist)
        self._save_city(conn, city)
        return dist

    def _create_city(self, conn, cities, districts, name, rel: dict[str, str], rules, now):
        rels = sorted(rel.values())
        groups = []
        rest = []
        for r in rels:
            for _c, dname, globs in rules:
                if any(fnmatch.fnmatch(r, g) for g in globs):
                    g = next((x for x in groups if x["name"] == dname), None)
                    if g is None:
                        g = {"name": dname, "rules": {"globs": globs, "config": dname}, "files": []}
                        groups.append(g)
                    g["files"].append(r)
                    break
            else:
                rest.append(r)
        groups += default_groups(rest)
        if not groups:
            groups = [{"name": ROOT_NAME, "rules": {"files": [""]}, "files": []}]
        sized = []
        for g in groups:
            cols, rows = _grid(max(4, math.ceil(len(g["files"]) * RESERVE)))
            w, d = _district_size(cols, rows)
            sized.append((g, cols, rows, w, d))
        area = sum((w + STREET) * (d + STREET) for _, _, _, w, d in sized)
        target_w = max(max(w for *_, w, _ in sized), math.sqrt(area) * 1.25)
        x0 = max((c.rect.x + c.rect.w for c in cities.values()), default=-CITY_GAP) + CITY_GAP
        z0 = 0.0
        cx, cz, row_h, max_w = 0.0, 0.0, 0.0, 0.0
        placed = []
        for g, cols, rows, w, d in sorted(sized, key=lambda s: (-s[4], -s[3], s[0]["name"])):
            if cx > 0 and cx + w > target_w:
                cx, cz, row_h = 0.0, cz + row_h + STREET, 0.0
            placed.append((g, cols, rows, Rect(cx, cz, w, d)))
            cx += w + STREET
            row_h = max(row_h, d)
            max_w = max(max_w, cx - STREET)
        packed_d = cz + row_h
        city_w = max_w + 2 * MARGIN
        d0 = packed_d + 2 * MARGIN
        band = max(LOT * 3 + 2 * PAD, 0.3 * packed_d)
        city = City(name, Rect(x0, z0, city_w, d0 + band), d0, x0 + MARGIN, z0 + MARGIN + packed_d + STREET, 0.0)
        cities[name] = city
        for i, (g, cols, rows, r) in enumerate(placed):
            did = "d-" + short_hash(f"{name}/{g['name']}")
            rect = Rect(x0 + MARGIN + r.x, z0 + MARGIN + r.z, r.w, r.d)
            dist = District(did, name, g["name"], g["rules"], rect, cols, rows, now + i * 1e-6)
            districts[did] = dist
            self._save_district(conn, dist)
        self._save_city(conn, city)

    # -- gates ------------------------------------------------------------------------------------------------------
    def gates(self, wanted: list[tuple[str, str, str]], cities: dict[str, City]) -> dict[str, dict]:
        """`wanted`: [(gate id, city name, preferred side N|E|W)]. Existing gates keep their place."""
        out: dict[str, dict] = {}
        rows = self.store.q("SELECT id, city, side, slot, x, z, width FROM gates WHERE project=?", (self.project,))
        taken: dict[tuple[str, str], set[int]] = {}
        for gid, city, side, slot, x, z, width in rows:
            out[gid] = {"side": side, "x": x, "z": z, "width": width, "city": city}
            taken.setdefault((city, side), set()).add(slot)
        new = [w for w in wanted if w[0] not in out and w[1] in cities]
        if not new:
            return out
        with self.store.tx() as conn:
            for gid, city_name, pref in new:
                city = cities[city_name]
                sides = [pref] + [s for s in ("N", "E", "W") if s != pref]
                chosen = None
                for side in sides:
                    slots = self._slots(city, side)
                    free = [i for i in range(len(slots)) if i not in taken.get((city_name, side), set())]
                    if free:
                        chosen = (side, free[0], slots[free[0]])
                        break
                if chosen is None:   # every slot used: continue the preferred side past its first segment
                    side = pref
                    n = len(taken.get((city_name, side), set()))
                    slots = self._slots(city, side, extra=n + 1)
                    chosen = (side, n, slots[min(n, len(slots) - 1)])
                side, slot, (x, z) = chosen
                taken.setdefault((city_name, side), set()).add(slot)
                out[gid] = {"side": side, "x": x, "z": z, "width": GATE_WIDTH, "city": city_name}
                conn.execute("INSERT OR REPLACE INTO gates VALUES (?,?,?,?,?,?,?,?,?)",
                             (self.project, gid, city_name, side, slot, x, z, GATE_WIDTH, time.time()))
        return out

    @staticmethod
    def _slots(city: City, side: str, extra: int = 0) -> list[tuple[float, float]]:
        r = city.rect
        if side in ("E", "W"):
            x = r.x + r.w if side == "E" else r.x
            lo, hi = r.z + MARGIN, r.z + city.d0 - MARGIN
            n = max(1, int((hi - lo) // GATE_STEP) + 1)
            mid = (lo + hi) / 2
            pos = sorted((lo + i * GATE_STEP for i in range(n)), key=lambda v: (abs(v - mid), v))
            pos += [hi + GATE_STEP * (i + 1) for i in range(extra)]
            return [(round(x, 2), round(p, 2)) for p in pos]
        lo, hi = r.x + MARGIN, r.x + r.w - MARGIN
        n = max(1, int((hi - lo) // GATE_STEP) + 1)
        mid = (lo + hi) / 2
        pos = sorted((lo + i * GATE_STEP for i in range(n)), key=lambda v: (abs(v - mid), v))
        return [(round(p, 2), round(r.z, 2)) for p in pos]
