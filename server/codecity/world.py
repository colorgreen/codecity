"""Scan of a project at its ref and assembly of the `World` (docs/contract.md)."""
from __future__ import annotations

import copy
import gzip
import hashlib
import json
import math
import posixpath
import re
import sys
import threading
import time
import traceback
from collections import Counter
from dataclasses import dataclass, field
from types import SimpleNamespace

from . import abstractions as abstractions_mod
from . import aliases as aliases_mod
from . import analysis, analyze_java
from . import flowfacts
from . import homestead
from . import previews
from . import resources as resources_mod
from . import kinds as kinds_mod
from .config import Project
from .gitrepo import GitRepo, TreeEntry
from .multirepo import open_repo
from .flows import AreaIndex, build_flows, sccs as _sccs, street_groups
from .layout import (BRIDGE_STEP, Layout, LayoutResult, PlacedBuilding, Rect, building_id, gate_prefix,
                     ideal_assignment, short_hash)
from .network import FerryIn, Network, Path, BridgeIn
from .roads import fillet
from .terrain import bridge_geo, make_field, outline, strip_rect
from .store import Store

WORLD_VERSION = 15         # format of the served world (part of its ETag); bump when the world changes for one sha
RIVER_RUN_OUT = 120.0      # the published river reaches at least this far beyond the land on both sides
CC_LIMIT = 10
SIZE_LIMIT = 400
_STDLIB = set(getattr(sys, "stdlib_module_names", ()))
# footprint (persisted at first placement from the file's lines of code) -> size class of the contract
SIZE_OF_FOOTPRINT = {2.5: 1, 3.5: 2, 4.5: 3, 5.5: 4}
_SCHEMA_ROOTS = {"BaseModel", "TypedDict", "NamedTuple", "Schema", "Struct"}


def is_test_path(path: str) -> bool:
    parts = path.split("/")
    name = parts[-1]
    dirs = set(parts[:-1])
    if analysis.lang_of(path) == "py":
        return name.startswith("test_") or name.endswith("_test.py") or name == "conftest.py" or \
            bool(dirs & {"tests", "test"})
    if analysis.lang_of(path) == "ts":
        return bool(re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", name)) or bool(dirs & {"__tests__", "e2e"}) or \
            bool(dirs & {"tests", "test"})
    if analysis.ext_of(path) in (".java", ".kt"):
        return "/src/test/" in f"/{path}"            # the standard layout of Maven and Gradle
    return False


def _component_of(path: str, project: Project):
    best = None
    for c in project.components:
        if c.path == "" or path == c.path or path.startswith(c.path + "/"):
            if best is None or len(c.path) > len(best.path):
                best = c
    return best


def _is_building_file(path: str, stack: str, role: str) -> bool:
    e = analysis.ext_of(path)
    if e in analysis.BINARY_EXT:
        return False
    name = path.rsplit("/", 1)[-1]
    if name.endswith(".min.js") or name.endswith(".map"):
        return False
    if not stack or role == "infra":
        return True
    return e in analysis.CODE_EXT


# ---------------------------------------------------------------------------------------------------------------------
@dataclass
class Scan:
    project: Project
    sha: str
    scanned_at: float
    files: dict[str, dict]              # building path -> facts (analysis + component + blob + size)
    tests: dict[str, dict]              # test path -> facts
    churn: dict[str, int]
    timings: dict[str, float] = field(default_factory=dict)
    tracked: dict[str, str] = field(default_factory=dict)      # every non-sensitive path at sha -> blob
    cached: int = 0
    analyzed: int = 0
    sats: dict[str, dict] = field(default_factory=dict)          # documents accompanying a file (homestead docs)
    churn_sets: dict[str, set[int]] = field(default_factory=dict)  # path -> commits of the churn window
    aliases: list = field(default_factory=list)                  # path aliases of the TS/JS components (aliases.py)
    specs: dict[str, list[dict]] = field(default_factory=dict)   # OpenAPI document -> its operations (Java projects)


def read_specs(git: GitRepo, entries: list[TreeEntry], files: dict[str, dict]) -> dict[str, list[dict]]:
    """Operations of the OpenAPI documents of a project with Java code (analyze_java.py)."""
    if not any("java" in f for f in files.values()):
        return {}
    at = {e.path: e.blob for e in entries if analyze_java.is_spec(e.path) and not is_test_path(e.path)}
    data = git.cat_blobs(list(at.values())) if at else {}
    return {p: analyze_java.spec_operations(data.get(b, b"").decode("utf-8", "replace")) for p, b in at.items()}


def scan(project: Project, store: Store, git: GitRepo | None = None, sha: str | None = None) -> Scan:
    t0 = time.time()
    git = git or open_repo(project)
    sha = sha or git.resolve(project.ref)
    entries: list[TreeEntry] = git.ls_tree(sha)
    t_tree = time.time()
    buildings: dict[str, tuple[TreeEntry, object]] = {}
    tests: dict[str, TreeEntry] = {}
    docs: list[TreeEntry] = []
    for e in entries:
        comp = _component_of(e.path, project)
        if is_test_path(e.path):
            tests[e.path] = e
            continue
        if comp is None:
            continue
        if _is_building_file(e.path, comp.stack, comp.role):
            buildings[e.path] = (e, comp)
        elif analysis.ext_of(e.path) in analysis.DOC_EXT:
            docs.append(e)
    keys = {(k[0], homestead.loose(k[1])) for k in (homestead.main_key(p) for p in buildings) if k is not None}
    sats: dict[str, TreeEntry] = {}
    for e in docs:                       # documents named after a file of their directory: annexes, never buildings
        sat = homestead.satellite(e.path)
        if sat is not None and sat[0] == "docs" and (sat[1], homestead.loose(sat[2])) in keys:
            sats[e.path] = e
    blobs_b = [e.blob for e, _ in buildings.values()]
    blobs_t = [e.blob for e in tests.values()] + [e.blob for e in sats.values()]
    ver = analysis.ANALYZER_VERSION
    cache_b = store.cache_get_many(list(set(blobs_b)), ver, "file")
    cache_t = store.cache_get_many(list(set(blobs_t)), ver, "test")
    need_b = {e.blob: e.path for e, _ in buildings.values() if e.blob not in cache_b}
    need_t = {e.blob: e.path for e in list(tests.values()) + list(sats.values()) if e.blob not in cache_t}
    t_cache = time.time()
    if need_b or need_t:
        data = git.cat_blobs(list(need_b) + list(need_t))
        jobs = [(p, data.get(b, b""), True) for b, p in need_b.items()] + \
               [(p, data.get(b, b""), False) for b, p in need_t.items()]
        results = analysis.analyze_many(jobs)
        nb = len(need_b)
        new_b = [(b, r) for b, r in zip(need_b, results[:nb])]
        new_t = [(b, r) for b, r in zip(need_t, results[nb:])]
        store.cache_put_many(new_b, ver, "file")
        store.cache_put_many(new_t, ver, "test")
        cache_b.update(new_b)
        cache_t.update(new_t)
    t_an = time.time()
    files = {}
    for path, (e, comp) in buildings.items():
        facts = dict(cache_b.get(e.blob) or {})
        facts.update(component=comp.name, blob=e.blob, size=e.size)
        files[path] = facts
    test_facts = {p: dict(cache_t.get(e.blob) or {}, blob=e.blob) for p, e in tests.items()}
    sat_facts = {p: dict(cache_t.get(e.blob) or {}, blob=e.blob) for p, e in sats.items()}
    paths = [c.path for c in project.components if c.path]
    try:
        churn_sets = git.churn_sets(sha, 60, paths or None)
    except Exception:  # noqa: BLE001 - churn is optional
        churn_sets = {}
    churn = {p: len(c) for p, c in churn_sets.items()}
    tracked = {e.path: e.blob for e in entries}

    def read(path):
        try:
            return git.cat_blobs([tracked[path]]).get(tracked[path], b"").decode("utf-8", "replace")
        except Exception:  # noqa: BLE001 - an unreadable config gives no aliases
            return None
    try:
        rules = aliases_mod.load(project.components, tracked, read)
    except Exception:  # noqa: BLE001 - aliases are optional
        rules = []
    t_end = time.time()
    return Scan(project, sha, time.time(), files, test_facts, churn,
                {"tree": t_tree - t0, "cache": t_cache - t_tree, "analyze": t_an - t_cache, "churn": t_end - t_an,
                 "total": t_end - t0}, tracked=tracked,
                cached=len(buildings) + len(tests) + len(sats) - len(need_b) - len(need_t),
                analyzed=len(need_b) + len(need_t), sats=sat_facts, churn_sets=churn_sets, aliases=rules,
                specs=read_specs(git, entries, files))


# --------------------------------------------------------------------------------------------------- import resolution
class PyIndex:
    def __init__(self, paths: list[str]):
        self.by_name: dict[str, list[str]] = {}
        self.paths = set(paths)
        for p in paths:
            mod = p[:-3]
            if mod.endswith("/__init__"):
                mod = mod[:-9]
            parts = [x for x in mod.split("/") if x]
            for i in range(len(parts)):
                self.by_name.setdefault(".".join(parts[i:]), []).append(p)

    def _pick(self, name: str, importer: str) -> str | None:
        cands = self.by_name.get(name)
        if not cands:
            return None
        if "." not in name:
            same_dir = [c for c in cands if posixpath.dirname(c) == posixpath.dirname(importer) or
                        posixpath.dirname(posixpath.dirname(c)) == posixpath.dirname(importer) and
                        c.endswith("/__init__.py")]
            if same_dir:
                return same_dir[0]
            if name in _STDLIB or len(cands) > 1:
                return None
            return cands[0]
        if len(cands) == 1:
            return cands[0]
        return max(cands, key=lambda c: (len(posixpath.commonprefix([c, importer])), -len(c)))

    def _rel(self, importer: str, level: int, module: str) -> str:
        base = posixpath.dirname(importer)
        for _ in range(level - 1):
            base = posixpath.dirname(base)
        return posixpath.join(base, *module.split(".")) if module else base

    def _file(self, base: str) -> str | None:
        for cand in (base + ".py", base + "/__init__.py"):
            if cand in self.paths:
                return cand
        return None

    def resolve(self, importer: str, imp: dict) -> list[tuple[str, list[str]]]:
        """[(target file, imported names)] for one import statement."""
        out = []
        names = imp.get("names") or []
        if imp.get("level"):
            base = self._rel(importer, imp["level"], imp.get("module") or "")
            rest = []
            for n, _alias in names:
                f = self._file(posixpath.join(base, n))
                if f:
                    out.append((f, []))
                else:
                    rest.append(n)
            if rest or not names:
                f = self._file(base)
                if f:
                    out.append((f, rest))
            return out
        module = imp.get("module") or ""
        if not names:
            f = self._pick(module, importer)
            return [(f, [])] if f else []
        rest = []
        for n, _alias in names:
            f = self._pick(f"{module}.{n}", importer) if n != "*" else None
            if f:
                out.append((f, []))
            else:
                rest.append(n)
        if rest:
            f = self._pick(module, importer)
            if f:
                out.append((f, rest))
        return out


class JavaIndex:
    """Resolution of Java names to files of the same component (another repository or module set may have the same
    packages): imports, wildcards and the types of the own package, which need no import."""

    def __init__(self, files: dict[str, dict], project):
        self.by_name: dict[tuple, str] = {}               # (component, qualified name) -> file
        self.packages: dict[tuple, dict[str, str]] = {}   # (component, package) -> type name -> file
        self.comp: dict[str, str] = {}
        for path in sorted(files, key=lambda p: (is_test_path(p), p)):
            java = files[path].get("java")
            if java is None:
                continue
            c = _component_of(path, project)
            self.comp[path] = comp = c.name if c else ""
            for t in java["classes"]:
                if not t["nested"]:
                    self.by_name.setdefault((comp, f"{java['package']}.{t['name']}"), path)
                    self.packages.setdefault((comp, java["package"]), {}).setdefault(t["name"], path)

    def imported(self, importer: str, imp: dict, java: dict) -> dict[str, set[str]]:
        """Files one import statement names -> the type names it brings."""
        comp = self.comp.get(importer)
        if imp["star"] and not imp["static"]:
            types = self.packages.get((comp, imp["name"]))
            if types is not None:
                out: dict[str, set[str]] = {}
                for n in java["names"]:
                    if n in types:
                        out.setdefault(types[n], set()).add(n)
                return out
        parts = imp["name"].split(".")
        for n in range(len(parts), 0, -1):                # a nested type or a static member: its outer type's file
            f = self.by_name.get((comp, ".".join(parts[:n])))
            if f:
                return {f: {x for x in parts[n - 1:] if x[:1].isupper()}}
        return {}

    def resolve(self, importer: str, java: dict) -> dict[str, set[str]]:
        out: dict[str, set[str]] = {}
        known = {t["name"] for t in java["classes"]}
        for imp in java["imports"]:
            if not imp["star"]:
                known.add(imp["name"].rsplit(".", 1)[-1])
            for f, names in self.imported(importer, imp, java).items():
                out.setdefault(f, set()).update(names)
        own = self.packages.get((self.comp.get(importer), java["package"]), {})
        for n in java["names"]:
            if n in own and n not in known:
                out.setdefault(own[n], set()).add(n)
        return out


_TS_TRY = ("", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", "/index.ts", "/index.tsx", "/index.js", "/index.jsx")


class TsIndex:
    """Resolution of TS/JS import specifiers: relative paths, the project's path aliases (aliases.py: tsconfig
    `paths`/`baseUrl`, Vite `resolve.alias`), then the common prefixes `@/`, `~/`, `#/` and `src/` against the
    component roots. An aliased specifier that reaches no file is dropped and recorded in `missed`."""

    def __init__(self, paths: list[str], roots: list[str], rules: list | None = None):
        self.paths = set(paths)
        self.roots = roots          # alias roots for "@/", "~/", "src/"
        self.rules = sorted(rules or [], key=lambda r: -len(r.scope))
        self.aliased: set[tuple[str, str]] = set()      # (importer, spec) resolved through an alias
        self.missed: set[tuple[str, str]] = set()       # (importer, spec) matching an alias but no file

    def _rules_for(self, importer: str):
        for r in self.rules:
            if not r.scope or importer.startswith(r.scope + "/"):
                return r
        return None

    def _try(self, base: str) -> str | None:
        base = posixpath.normpath(base)
        for suf in _TS_TRY:
            if base + suf in self.paths:
                return base + suf
        if base.endswith(".js"):     # TS ESM style: "./x.js" means x.ts
            return self._try(base[:-3]) if not base[:-3].endswith(".js") else None
        return None

    def resolve(self, importer: str, spec: str) -> str | None:
        if spec.startswith("."):
            return self._try(posixpath.join(posixpath.dirname(importer), spec))
        rules = self._rules_for(importer)
        if rules is not None:
            cands = rules.match(spec)
            if cands is not None:
                for c in cands:
                    f = self._try(c)
                    if f:
                        self.aliased.add((importer, spec))
                        return f
                self.missed.add((importer, spec))        # never a guess
                return None
            if rules.base_url is not None and not spec.startswith("@"):
                f = self._try(posixpath.join(rules.base_url, spec))
                if f:
                    self.aliased.add((importer, spec))
                    return f
        for pre in ("@/", "~/", "#/"):
            if spec.startswith(pre):
                for r in self.roots:
                    f = self._try(posixpath.join(r, spec[len(pre):]))
                    if f:
                        return f
                return None
        for r in self.roots:
            parent = posixpath.dirname(r)
            if spec.startswith("src/") and parent is not None:
                f = self._try(posixpath.join(parent, spec))
                if f:
                    return f
        return None


# ------------------------------------------------------------------------------------------------------ path matching
_PARAM = re.compile(r"^\{[^}]*\}$|^<[^>]*>$|^:\w+$")


def endpoint_segments(path: str) -> list[str]:
    segs = []
    for s in path.split("?")[0].strip("/").split("/"):
        if not s:
            continue
        if s.startswith("{*") or re.match(r"^\{\w+:path\}$", s) or s.startswith("<path:"):
            segs.append("**")
        elif _PARAM.match(s):
            segs.append("{}")
        else:
            segs.append(s)
    return segs


def _match(F: list[str], E: list[str]) -> int | None:
    """Alignment score of frontend segments F against endpoint segments E (None = no match)."""
    memo: dict[tuple[int, int], int | None] = {}

    def m(i, j):
        key = (i, j)
        if key in memo:
            return memo[key]
        res = None
        if j < len(E) and E[j] == "**":
            res = 0 if i < len(F) or i == len(F) else None
        elif i == len(F) and j == len(E):
            res = 0
        elif i < len(F) and j < len(E):
            f, e = F[i], E[j]
            best = None
            if f == e and f != "{}":
                r = m(i + 1, j + 1)
                if r is not None:
                    best = 3 + r
            elif f == "{}" and e == "{}":
                r = m(i + 1, j + 1)
                if r is not None:
                    best = 2 + r
            elif f == "{}" and i > 0:
                r = m(i + 1, j + 1)            # dynamic value for a static segment
                if r is not None:
                    best = r
            elif e == "{}" and f != "{}":
                r = m(i + 1, j + 1)            # literal value for a parameter
                if r is not None:
                    best = 1 + r
            if f == "{}" and e == "{}" and j + 1 < len(E) and E[j + 1] == "{}":
                r = m(i + 1, j + 2)            # one dynamic value spanning two params ("owner/repo")
                if r is not None and (best is None or 1 + r > best):
                    best = 1 + r
            res = best
        memo[key] = res
        return res

    return m(0, 0)


def frontend_segments(path: str) -> list[str]:
    path = re.split(r"[?#]", path, maxsplit=1)[0]
    segs = []
    for s in path.strip("/").split("/"):
        if not s:
            continue
        segs.append("{}" if "\0" in s else s)
    return segs


# ------------------------------------------------------------------------------------------------------- world build
@dataclass
class BuiltWorld:
    world: dict
    details: dict[str, dict]
    raw: bytes
    gz: bytes
    paths: dict[str, str]          # building id -> path
    by_path: dict[str, str]        # path -> building id
    smells: list[dict]
    gates: list[dict]
    shapes_by_file: dict[str, list[str]] = field(default_factory=dict)   # path -> ids of the shapes it defines
    data_only: set[str] = field(default_factory=set)                     # analysed files that are not buildings
    city_of_file: dict[str, str] = field(default_factory=dict)           # analysed path -> city id
    rebuilt: bool = False                                                # the layout was rebuilt by this build
    net: Network | None = None                                           # road graph (streets are routed on it)
    seg_of: dict[int, str] = field(default_factory=dict)                 # graph segment -> world segment id
    index: AreaIndex | None = None
    roads: list[dict] = field(default_factory=list)
    layout: LayoutResult | None = None                                   # persisted geography (turn sites use it)
    comp_paths: dict[str, str] = field(default_factory=dict)             # city id -> component path
    kinds: dict[str, str] = field(default_factory=dict)                  # building path -> kind
    stamp: str = ""                                                      # content hash of `raw` (ETag)
    annex_of: dict[str, tuple[str, str]] = field(default_factory=dict)   # satellite path -> (building id, annex kind)
    sem: SimpleNamespace | None = None                                   # the semantic pass it was built from
    geo: dict | None = None              # coast fields and avenue plans it was built with (an after-world starts from a copy)

    def locate(self, path: str) -> tuple[str | None, str | None]:
        """(building id, annex kind) of a path: its own building (annex None), the building whose annex it is, or,
        for a file the world does not know, the building it would be an annex of by its name (Homesteads)."""
        if not path:
            return None, None
        b = self.by_path.get(path)
        if b is not None:
            return b, None
        got = self.annex_of.get(path)
        if got is not None:
            return got
        sat = homestead.satellite(path)
        if sat is not None:
            for cand in self._mains.get((sat[1], sat[2]), ()):
                return self.by_path[cand], sat[0]
            if sat[0] == "docs":                  # docs name their file loosely (`button-rules.mdx` ~ Button.tsx)
                for (d, x), cands in sorted(self._mains.items()):
                    if d == sat[1] and homestead.loose(x) == homestead.loose(sat[2]):
                        return self.by_path[cands[0]], "docs"
            if sat[0] == "tests":                 # a new test in a tests tree: the one building named after it
                named = self._stems.get(_stem(path), [])
                if len(named) == 1:
                    return self.by_path[named[0]], "tests"
        return None, None

    @property
    def _mains(self) -> dict[tuple[str, str], list[str]]:
        got = self.__dict__.get("_mains_c")
        if got is None:
            got = {}
            for p in sorted(self.by_path):
                k = homestead.main_key(p)
                if k is not None:
                    got.setdefault(k, []).append(p)
            self.__dict__["_mains_c"] = got
        return got

    @property
    def _stems(self) -> dict[str, list[str]]:
        got = self.__dict__.get("_stems_c")
        if got is None:
            got = {}
            for p in sorted(self.by_path):
                got.setdefault(_stem(p), []).append(p)
            self.__dict__["_stems_c"] = got
        return got

    def streets(self, building_id: str | None = None, area_id: str | None = None,
                shape_id: str | None = None, building_ids: set[str] | None = None) -> list[dict]:
        """`[Street]` of a building, several buildings (a PR), an estate or a shape, routed on the network and bundled."""
        out = []
        for st in street_groups(self.index, self.roads, building_id, area_id, shape_id, building_ids):
            p = self.net.path(st.pop("_from"), st.pop("_to"))
            if p is not None:
                st["points"] = self.net.points(p, self.seg_of)
                st["segments"] = Network.seg_ids(p, self.seg_of)
            out.append(st)
        return out


def _ways(idx: AreaIndex, roads: list[dict], routes: list[dict], bridge_of_gate: dict, district: dict,
          links: list[tuple[str, str]]) -> list[tuple]:
    """Everything the map ever draws on the network, as `Network.settle` wants it: the routes, the traffic between their
    districts, the resource links, and the streets of every import as asked for by the plain view, either building
    or any estate holding one end only (`street_groups`)."""
    out: dict[tuple, None] = {}
    for r in roads:
        u, v = r["from"], r["to"]
        su, sv = idx.sides(u, v)
        for a in [su, ("building", u)] + [("area", x) for x in idx.bchain(u) if not idx.inside(v, x)]:
            out[(a, sv, None)] = None
        for b in [("building", v)] + [("area", x) for x in idx.bchain(v) if not idx.inside(u, x)]:
            out[(su, b, None)] = None
    for r in routes:
        u, v, br = r["fromBuildingId"], r["toBuildingId"], bridge_of_gate.get(r["gateId"])
        out[(("building", u), ("building", v), br)] = None
        du, dv = district.get(u), district.get(v)
        if du is not None and dv is not None and du != dv:
            out[(("area", du), ("area", dv), br)] = None
    for d, rid in links:
        out[(("area", d), ("resource", rid), None)] = None
    return list(out)


def _plen(pts) -> float:
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))


def road_stats(network: dict, routes: list[dict], flows: list[dict]) -> dict:
    """`World.stats.roads`: total length per level, the number of entrances of the areas, meanDetour = traffic-weighted
    network distance over straight-line distance (routes weigh 1 each, flows between areas their imports + calls) and
    maxDetour = the largest such ratio of one flow between areas."""
    length = {k: 0.0 for k in ("avenue", "lane", "drive", "bridge", "ferry")}
    for sg in network["segments"]:
        length[sg["level"]] = length.get(sg["level"], 0.0) + _plen(sg["points"])
    num = den = 0.0
    worst = None
    for w, pts, flow in [(1.0, r["points"], False) for r in routes] + \
            [(float(f["imports"] + f["calls"]), f["points"], True) for f in flows if f["fromAreaId"] is not None]:
        if len(pts) < 2:
            continue
        d = math.hypot(pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1])
        if d > 1.0 and w > 0:
            ln = _plen(pts)
            num += w * ln
            den += w * d
            if flow and (worst is None or ln / d > worst):
                worst = ln / d
    return {"lengthByLevel": {k: round(v, 1) for k, v in length.items()},
            "entrances": sum(1 for n in network["nodes"] if n["kind"] == "entrance"),
            "meanDetour": round(num / den, 3) if den else None,
            "maxDetour": round(worst, 3) if worst is not None else None}


# A file of shape definitions is data-only while the code outside its shape classes (module-level statements, functions
# and other classes, imports and the docstring excluded; methods inside shapes never count) is at most this many lines
# or under a quarter of the file.
DATA_OUTSIDE_LINES = 5
_DATA_BASES = {"Enum", "IntEnum", "StrEnum", "Flag", "IntFlag", "DeclarativeBase", "DeclarativeBaseNoMeta",
               "DeclarativeMeta"}


def _field(x: dict) -> dict:
    return {"name": x["name"], "type": x.get("type") or "?", "optional": bool(x.get("optional")),
            "pk": bool(x.get("pk")), "fk": x.get("fk")}


class WorldBuilder:
    def __init__(self, scan: Scan, store: Store, refactor: "RefactorInput | None" = None):
        self.scan = scan
        self.store = store
        self.p = scan.project
        self.refactor = refactor             # the world after a refactor proposal (refactor.py), else None
        self.hypothetical = refactor is not None
        self.revision = 0                    # `World.project.revision` (the WorldService sets it before geography)
        self.router_full: dict[tuple[str, str], str] = {}     # (file, router variable) -> full path prefix
        self.call_eps: dict[tuple[str, int, str], str] = {}    # (file, line, callee) of a frontend call -> endpoint id

    def _ident(self, path: str) -> str:
        """The identity of a file for the ids of what it defines (shapes, endpoints, gates): its path, or the path
        it had before a refactor moved it, so a moved router keeps its gate and bridge."""
        return self.refactor.alias.get(path, path) if self.refactor is not None else path

    def build(self, cache: dict | None = None) -> BuiltWorld:
        return self.geography(self.semantic(), cache)

    def semantic(self) -> SimpleNamespace:
        """Everything that does not depend on positions: imports, shapes, kinds, endpoints, calls, smells."""
        sc, p = self.scan, self.p
        files = sc.files
        comps = {c.name: c for c in p.components}
        city_of = {path: f["component"] for path, f in files.items()}

        # ---- imports between all analysed files: importer -> target -> imported names (None = not known: all)
        py_paths = [x for x in list(files) + list(sc.tests) if x.endswith(".py")]
        pyidx = PyIndex(py_paths)
        ts_paths = [x for x in list(files) + list(sc.tests) if analysis.lang_of(x) == "ts"]
        roots = []
        for c in p.components:
            if c.path:
                roots.append(c.path)
                if not c.path.endswith("/src"):
                    roots.append(c.path + "/src")
        tsidx = TsIndex(ts_paths, roots, sc.aliases)
        self.tsidx = tsidx
        javaidx = JavaIndex({**sc.tests, **files}, p)
        py_symbols: dict[str, dict[str, str]] = {}     # file -> local alias -> target file (for router includes)
        resolved: dict[str, list[tuple[str, bool, set | None]]] = {}   # file -> its resolved imports
        rf = self.refactor

        def file_imports(path, facts) -> list[tuple[str, bool, set | None]]:
            if rf is not None:                     # the town after a refactor: imports remapped (refactor.py)
                py_symbols[path] = dict(rf.py_symbols.get(path, {}))
                out = list(rf.imports.get(path, []))
                resolved[path] = out
                return out
            out = []
            if "py" in facts:
                aliases = {}
                for imp in facts["py"]["imports"]:
                    targets = pyidx.resolve(path, imp)
                    for t, names in targets:
                        nm = None if (not names or "*" in names) else set(names)
                        out.append((t, imp.get("typing", False), nm))
                    if imp.get("names"):
                        for n, alias in imp["names"]:
                            f = pyidx.resolve(path, {**imp, "names": [[n, alias]]})
                            if f:
                                aliases[alias] = f[0][0]
                    elif targets:
                        aliases[imp.get("alias") or imp["module"]] = targets[0][0]
                py_symbols[path] = aliases
            elif "ts" in facts:
                for imp in facts["ts"]["imports"]:
                    t = tsidx.resolve(path, imp["spec"])
                    if t:
                        nm = None if (imp.get("star") or not imp.get("names")) else set(imp["names"])
                        out.append((t, bool(imp.get("type")), nm))
            elif "java" in facts:
                got = javaidx.resolve(path, facts["java"])
                out = [(t, False, names) for t, names in got.items()]
                py_symbols[path] = {n: t for t, names in got.items() for n in names}
            resolved[path] = out
            return out

        imports_all: dict[str, dict[str, set | None]] = {x: {} for x in files}
        strong_all: dict[str, set[str]] = {x: set() for x in files}
        for path, facts in files.items():
            for t, type_only, names in file_imports(path, facts):
                if t not in files or t == path:
                    continue
                cur = imports_all[path].get(t, set())
                imports_all[path][t] = None if (cur is None or names is None) else (cur | names)
                if not type_only:
                    strong_all[path].add(t)

        # ---- shapes: python entities and schemas, SQL tables, TS type declarations
        shapes, of_file = self._shapes(files)
        shape_by_id = {s["id"]: s for s in shapes}

        # ---- data-only files: shapes and nothing else, they are not buildings
        data_only = self._data_only(files, of_file, imports_all)
        bfiles0 = [x for x in files if x not in data_only]

        # ---- homesteads (homestead.py): tests paired by the hasTests matcher (imports and stems), satellites by name
        is_b0 = set(bfiles0)
        stems: dict[str, list[str]] = {}
        for path in bfiles0:
            stems.setdefault(_stem(path), []).append(path)
        test_pairs: dict[str, set[str]] = {}
        for tpath, facts in sc.tests.items():
            pair = {t for t, _lazy, _names in file_imports(tpath, facts) if t in is_b0}
            pair.update(stems.get(_stem(tpath), []))
            test_pairs[tpath] = pair
        barrels = {x for x in bfiles0 if (files[x].get("ts") or {}).get("barrel")}
        hs = homestead.group(bfiles0, sorted(set(data_only) | set(sc.sats)), list(sc.tests), test_pairs, barrels)
        bfiles = [x for x in bfiles0 if x not in hs.owner]
        is_b = set(bfiles)
        bid = {path: building_id(path) for path in files}
        for x, (m, _k) in hs.owner.items():             # a satellite is located on its building
            bid.setdefault(x, building_id(m))
        imports_out: dict[str, set[str]] = {x: set() for x in bfiles}
        strong_out: dict[str, set[str]] = {x: set() for x in bfiles}
        for a in bfiles:
            for t0 in imports_all[a]:
                t = hs.redirect.get(t0, t0)          # an import of an `index` annex is an import of its building
                if t in is_b and t != a:
                    imports_out[a].add(t)
                    if t0 in strong_all[a]:
                        strong_out[a].add(t)
        imports_in: dict[str, set[str]] = {x: set() for x in bfiles}
        for a, outs in imports_out.items():
            for b in outs:
                imports_in[b].add(a)

        # ---- shape users (buildings): own shapes, imported names (through re-exports), else all shapes of the file
        def resolve_name(t, n, depth=0):
            s = of_file.get(t, {}).get(n)
            if s is not None:
                return [s]
            if depth >= 4:
                return []
            for t2, names2 in imports_all.get(t, {}).items():
                if names2 is None or n in names2:
                    got = resolve_name(t2, n, depth + 1)
                    if got:
                        return got
            return []

        def reachable(t, depth=0):
            own = list(of_file.get(t, {}).values())
            if own or depth >= 3 or t in is_b:
                return own
            out = []
            for t2 in imports_all.get(t, {}):
                out += reachable(t2, depth + 1)
            return out

        refs: dict[str, set[str]] = {}
        for a in bfiles:
            r = {s["id"] for s in of_file.get(a, {}).values()}
            pynames = set((files[a].get("py") or {}).get("names") or [])
            for t, names in imports_all[a].items():
                if names is None:
                    cands = reachable(t)
                    if pynames:
                        hit = [s for s in cands if s["name"] in pynames]
                        cands = hit or ([] if t in is_b else list(of_file.get(t, {}).values()))
                    elif t in is_b:
                        cands = []           # a building imported as a whole: only names it really uses count
                else:
                    cands = [s for n in sorted(names) for s in resolve_name(t, n)]
                r.update(s["id"] for s in cands)
            refs[a] = r
        users: dict[str, set[str]] = {s["id"]: set() for s in shapes}
        for a, r in refs.items():
            for sid in r:
                users[sid].add(a)
        # entity writers / readers: users that write through the ORM, files whose SQL writes / reads the table
        by_table = {}
        for s in shapes:
            if s["kind"] == "entity" and s.get("_table") and s["_table"] != "?":
                by_table.setdefault(s["_table"], s)
        for s in shapes:
            if s["kind"] != "entity":
                continue
            for u in users[s["id"]]:
                if u == s["file"]:
                    continue
                (s["_w"] if (files[u].get("py") or files[u].get("java") or {}).get("writes_orm") else s["_r"]).add(u)
        for path in bfiles:
            py = files[path].get("py") or {}
            for t in py.get("sql_writes", []):
                if t in by_table:
                    by_table[t]["_w"].add(path)
            for t in py.get("sql_reads", []):
                if t in by_table:
                    by_table[t]["_r"].add(path)
        for s in shapes:
            if s["kind"] == "entity":
                s["_r"] -= s["_w"]
                for u in s["_w"] | s["_r"]:
                    users[s["id"]].add(u)
                    refs.setdefault(u, set()).add(s["id"])

        # ---- tests -> hasTests
        tested = {t for pair in test_pairs.values() for t in pair if t in is_b}
        tested |= {m for m, by_kind in hs.annexes.items() if by_kind.get("tests")}
        city_has_tests = {city_of[t] for t in tested}
        annexes = {m: self._annexes(m, by_kind) for m, by_kind in hs.annexes.items() if m in is_b}

        # ---- endpoints and frontend calls
        py_schema_by_name: dict[str, list[dict]] = {}
        ts_type_by_name: dict[str, list[dict]] = {}
        for s in shapes:
            if s["kind"] == "schema":
                py_schema_by_name.setdefault(s["name"], []).append(s)
            elif s["kind"] == "type":
                ts_type_by_name.setdefault(s["name"], []).append(s)
        endpoints = [e for e in self._endpoints(files, py_symbols, py_schema_by_name) if e["_path"] in is_b]
        api_prefix = _common_prefix([e["_segs"] for e in endpoints])
        all_targets = {a: set(t) for a, t in imports_all.items()}
        routes_raw = [r for r in self._match_calls(files, endpoints, api_prefix, ts_type_by_name, all_targets)
                      if r["_from_path"] in is_b]
        path_of_bid = {bid[x]: x for x in bfiles}

        # ---- kinds (role of each building, see kinds.py)
        ent_files = {s["file"] for s in shapes if s["kind"] == "entity"}
        route_files = {e["_path"] for e in endpoints}
        caller_files = {r["_from_path"] for r in routes_raw}
        kinds = {path: kinds_mod.classify(path, files[path], comps[files[path]["component"]], rules=p.roles,
                                          is_entity=path in ent_files, is_route=path in route_files,
                                          calls_endpoints=path in caller_files) for path in bfiles}
        if rf is not None:                         # a moved file keeps its role; an added one may name it
            kinds.update({x: k for x, k in rf.kinds.items() if x in kinds})

        # ---- smells (over every analysed file; buildingIds keep only buildings)
        entities = [s for s in shapes if s["kind"] == "entity"]
        smells, flags = self._smells(files, bid, is_b, city_of, strong_all, imports_all, kinds, entities, hs.owner)

        # ---- layout inputs, used when an island or area is first created: the central quarter, the traffic between
        # top-level areas (imports) and how strongly each belongs at the river (endpoint handlers or callers)
        ep_count: dict[str, int] = {}
        for e in endpoints:
            ep_count[e["_path"]] = ep_count.get(e["_path"], 0) + 1
        call_count: dict[str, int] = {}
        for r in routes_raw:
            call_count[r["_from_path"]] = call_count.get(r["_from_path"], 0) + 1
        cities_files, central, traffic, bank_w = [], {}, {}, {}
        top_of: dict[str, str] = {}
        for c in p.components:
            cfiles = [(path, _size_lines(files[path]),
                       [homestead.plot_size(x["kind"], x["count"]) for x in annexes.get(path, [])])
                      for path in bfiles if files[path]["component"] == c.name]
            cities_files.append((c.name, c.role, c.path, cfiles))
            central[c.name] = self._central_tops(c.path, [x for x, _n, _a in cfiles], imports_in)
            rel = {x: (x[len(c.path) + 1:] if c.path else x) for x, _n, _a in cfiles}
            ideal = ideal_assignment(list(rel.values()))
            bw: dict[str, float] = {}
            for x in rel:
                top_of[x] = ideal[rel[x]][1]
                w = ep_count.get(x, 0) + call_count.get(x, 0)
                if w:
                    bw[top_of[x]] = bw.get(top_of[x], 0.0) + w
            bank_w[c.name] = bw
            traffic[c.name] = {}
        deps: dict[str, dict[str, dict[str, float]]] = {}   # per city: file -> {file: imports both ways} (placement)
        for a in sorted(bfiles):
            for t in sorted(imports_out[a]):
                if city_of[a] == city_of[t]:
                    dd = deps.setdefault(city_of[a], {})
                    dd.setdefault(a, {})[t] = dd.get(a, {}).get(t, 0.0) + 1.0
                    dd.setdefault(t, {})[a] = dd.get(t, {}).get(a, 0.0) + 1.0
        for a in bfiles:
            for t in imports_out[a]:
                if city_of[a] == city_of[t] and top_of.get(a) != top_of.get(t):
                    k = (top_of[a], top_of[t])
                    tr = traffic[city_of[a]]
                    tr[k] = tr.get(k, 0.0) + 1.0
        res_raw = resources_mod.aggregate(files, bfiles, city_of, entities, short_hash)
        return SimpleNamespace(tsidx=tsidx,
                               res_raw=res_raw, files=files, bfiles=bfiles, data_only=data_only, bid=bid, city_of=city_of,
                               imports_in=imports_in, imports_out=imports_out, refs=refs, users=users, shapes=shapes,
                               of_file=of_file, shape_by_id=shape_by_id, tested=tested, city_has_tests=city_has_tests,
                               endpoints=endpoints, routes_raw=routes_raw, path_of_bid=path_of_bid, kinds=kinds,
                               smells=smells, flags=flags, cities_files=cities_files, central=central,
                               traffic=traffic, bank_w=bank_w, deps=deps, hs=hs, annexes=annexes, strong_out=strong_out,
                               test_pairs=test_pairs, resolved=resolved, py_symbols=py_symbols,
                               router_full=dict(self.router_full), call_eps=dict(self.call_eps))

    def geography(self, s: SimpleNamespace, cache: dict | None = None) -> BuiltWorld:
        """Everything placed: layout, bridges, terrain, the road network and what rides it. `cache` (kept by the
        service per project) holds coast fields and avenue plans of islands whose input did not change."""
        sc, p = self.scan, self.p
        cache = cache if cache is not None else {}
        files, bid, city_of = s.files, s.bid, s.city_of
        endpoints, routes_raw, path_of_bid = s.endpoints, s.routes_raw, s.path_of_bid
        layout = Layout(self.store, p.key)
        anchors = self.refactor.anchors if self.refactor is not None else None
        splits = self.refactor.splits if self.refactor is not None else None
        lay: LayoutResult = layout.place(s.cities_files, s.central, s.traffic, s.bank_w, anchors,
                                         getattr(s, "deps", None), splits,
                                         Counter((r["_from_city"], city_of[path_of_bid[r["toBuildingId"]]])
                                                 for r in routes_raw if r["toBuildingId"] in path_of_bid))
        lots = lay.buildings
        area_of = {path: pb.area_id for path, pb in lots.items()}
        live = {c.name: c for c in p.components}
        res_rect = layout.resources([(r["id"], r["city"], *resources_mod.FOOTPRINT[r["kind"]]) for r in s.res_raw
                                     if r["city"] in lay.cities], lay)
        cities = {n: c for n, c in lay.cities.items() if n in live}

        # ---- gates, grouped onto bridges (the gate order along the bank follows the handler buildings)
        gate_groups: dict[str, dict] = {}
        for e in endpoints:
            g = gate_groups.setdefault(e["_gate"], {"id": e["_gate"], "name": e["_gate_name"],
                                                    "cityId": "c-" + city_of[e["_path"]], "_city": city_of[e["_path"]],
                                                    "buildingId": bid[e["_path"]], "endpoints": [], "_calls": {}})
            g["endpoints"].append(e)
        callers_by_ep: dict[str, set[str]] = {}
        for r in routes_raw:
            callers_by_ep.setdefault(r["endpointId"], set()).add(r["fromBuildingId"])
            cl = gate_groups[r["gateId"]]["_calls"]
            cl[r["_from_city"]] = cl.get(r["_from_city"], 0) + 1
        handler_at: dict[str, PlacedBuilding] = {}
        bridge_in = []
        for gid, g in sorted(gate_groups.items()):
            hp = path_of_bid.get(g["buildingId"])
            pb = lots.get(hp) if hp else None
            if g["_city"] not in cities or pb is None:
                continue
            handler_at[gid] = pb
            if cities[g["_city"]].on_river:
                eps = sorted(e["path"] for e in g["endpoints"])
                bridge_in.append({"id": gid, "city": g["_city"], "name": g["name"], "x": round(pb.x + pb.w / 2, 2),
                                  "prefix": gate_prefix(eps), "callers": dict(g["_calls"]), "path": eps[0]})
        recs = layout.bridges(bridge_in, lay)
        bridge_of_gate = {gid: r.id for r in recs.values() for gid in r.gates}
        river = layout.river
        geo = {r.id: bridge_geo(river, r.pos, cities[r.city].side, r.to_city is None) for r in recs.values()}

        # ---- buildings
        buildings, details, path_by_id = [], {}, {}
        for path in sorted(s.bfiles):
            f = files[path]
            pb = lots.get(path)
            if pb is None:
                continue
            funcs = f.get("functions") or []
            used_by = sorted({area_of[x] for x in s.imports_in[path] if x in area_of} - {pb.area_id})
            ann = [dict(a) for a in s.annexes.get(path, [])]
            if ann:
                x, z, w, d = pb.x, pb.z, pb.w, pb.d
            else:                                     # no annexes: the footprint is the house, centred on its lot
                w = d = pb.house
                x, z = round(pb.lot.x + (pb.lot.w - w) / 2, 2), round(pb.lot.z + (pb.lot.d - d) / 2, 2)
            paths_all = [path] + [y for a in ann for y in a["paths"]]
            if sc.churn_sets:
                churn = len(set().union(*(sc.churn_sets.get(y, ()) for y in paths_all)))
            else:
                churn = sc.churn.get(path, 0)
            b = {"id": pb.id, "cityId": pb.city_id, "areaId": pb.area_id, "path": path,
                 "name": path.rsplit("/", 1)[-1], "kind": s.kinds[path], "size": SIZE_OF_FOOTPRINT.get(pb.house, 1),
                 "x": x, "z": z, "w": w, "d": d, "house": {"x": x, "z": z, "w": w, "d": d}, "annexes": ann,
                 "preview": None, "nloc": f.get("nloc", 0), "functions": len(funcs),
                 "maxCc": max((x["cc"] for x in funcs), default=0), "churn": churn,
                 "hasTests": (path in s.tested) if f["component"] in s.city_has_tests else None,
                 "flags": sorted(s.flags.get(path, set())), "shared": len(used_by) >= 2, "usedBy": used_by}
            buildings.append(b)
            path_by_id[pb.id] = path
            exports, props = self._prefab(f, s.of_file.get(path, {}), s.refs.get(path, set()), s.shape_by_id)
            details[pb.id] = dict(b, functions=funcs,
                                  importsOut=sorted(bid[x] for x in s.imports_out[path] if x in lots),
                                  importsIn=sorted(bid[x] for x in s.imports_in[path] if x in lots),
                                  exports=exports, props=props,
                                  shapes=sorted(s.refs.get(path, set())),
                                  endpoints=[e["id"] for e in endpoints if e["_path"] == path],
                                  lines=f.get("lines", 0))
        placed = set(lots)
        smells = [dict(x, buildingIds=[y for y in x["buildingIds"] if y in path_by_id]) for x in s.smells]

        # ---- roads (imports between buildings) with the shapes both ends use
        roads = []
        for a in sorted(s.imports_out):
            for b2 in sorted(s.imports_out[a]):
                if a not in placed or b2 not in placed:
                    continue
                pa, pb2 = lots[a], lots[b2]
                scope = "area" if pa.area_id == pb2.area_id else (
                    "city" if pa.city_id == pb2.city_id else "cross-city")
                roads.append({"id": "rd-" + short_hash(a + ">" + b2), "from": bid[a], "to": bid[b2], "scope": scope,
                              "cargo": sorted(s.refs.get(a, set()) & s.refs.get(b2, set()))})

        # ---- areas
        count: dict[str, int] = {}
        for pb in lots.values():
            a = lay.areas.get(pb.area_id)
            while a is not None:
                count[a.id] = count.get(a.id, 0) + 1
                a = lay.areas.get(a.parent) if a.parent else None
        areas_out = []
        for a in sorted(lay.areas.values(), key=lambda a: (a.city, a.created_at, a.id)):
            if a.city not in cities:
                continue
            depth, cur = 0, a
            while cur.parent and cur.parent in lay.areas:
                depth += 1
                cur = lay.areas[cur.parent]
            cp = live[a.city].path
            full = "/".join(x for x in (cp, a.path) if x)
            areas_out.append({"id": a.id, "cityId": "c-" + a.city, "parentId": a.parent, "name": a.name,
                              "path": full, "depth": depth, "rect": a.rect.as_dict(), "buildings": count.get(a.id, 0),
                              "central": a.central, "moved": a.moved})
        idx = AreaIndex(areas_out, buildings)
        district = {b["id"]: (idx.bchain(b["id"]) or [None])[0] for b in buildings}
        bcity = {b["id"]: b["cityId"] for b in buildings}

        # ---- terrain: one coast field per island (the riverside strip covers its bridges), outlines
        span: dict[str, tuple[float, float]] = {}
        for r in recs.values():
            for cn in (r.city, r.to_city):
                if cn:
                    lo, hi = span.get(cn, (math.inf, -math.inf))
                    span[cn] = (min(lo, r.pos - BRIDGE_STEP), max(hi, r.pos + BRIDGE_STEP))
        fcache = cache.setdefault("fields", {})
        fields: dict[str, object] = {}
        outlines: dict[str, list] = {}
        for n, c in cities.items():
            rects = sorted([a.rect.box() for a in lay.areas.values() if a.city == n and a.parent is None] +
                           [res_rect[r["id"]].box() for r in s.res_raw if r["city"] == n and r["id"] in res_rect])
            if not rects:
                continue
            strip = strip_rect(rects, span.get(n), river, c.side) if c.on_river else None
            key = (n, tuple(rects), strip, c.side if c.on_river else 0, c.lattice)
            got = fcache.get(n)
            if got is None or got[0] != key:
                fl = make_field(rects, strip, river if c.on_river else None, c.side if c.on_river else 0)
                got = (key, fl, outline(fl, c.lattice)[0])
                fcache[n] = got
            fields[c.id], outlines[c.id] = got[1], got[2]

        # ---- ferries: imports between islands, and calls from an island without a bridge to the gate's island
        need: set[frozenset] = set()
        for r in roads:
            if r["scope"] == "cross-city":
                need.add(frozenset((bcity[r["from"]], bcity[r["to"]])))
        for r in routes_raw:
            br = recs.get(bridge_of_gate.get(r["gateId"], ""))
            hp = path_of_bid.get(r["toBuildingId"])
            if hp is None:
                continue
            cc, gc = "c-" + r["_from_city"], "c-" + city_of[hp]
            if cc != gc and (br is None or "c-" + (br.to_city or "") != cc):
                need.add(frozenset((cc, gc)))
        ferries = []
        for pair in sorted(need, key=sorted):
            ca, cb = sorted(pair)
            if ca in outlines and cb in outlines:
                land = _ferry_way(outlines, fields, ca, cb)
                if land is not None:
                    ferries.append(FerryIn("fe-" + short_hash(f"{ca}|{cb}"), ca, cb, *land))
        ferry_of = {frozenset((fe.a, fe.b)): fe for fe in ferries}

        # ---- trips on the islands, from door to door or to the edge of the island: what the roads are planned for
        centre = {a["id"]: (a["rect"]["x"] + a["rect"]["w"] / 2, a["rect"]["z"] + a["rect"]["d"] / 2)
                  for a in areas_out if a["depth"] == 0}
        trips: dict[tuple, float] = {}

        def trip(a, b, w=1.0):
            k = (a, b) if a <= b else (b, a)
            trips[k] = trips.get(k, 0.0) + w

        for r in roads:
            u, v, ca, cb = r["from"], r["to"], bcity[r["from"]], bcity[r["to"]]
            if ca == cb:
                trip(("building", u), ("building", v))
                continue
            fe = ferry_of.get(frozenset((ca, cb)))
            if fe is not None:
                trip(("building", u), ("landing", (fe.key, ca)))
                trip(("building", v), ("landing", (fe.key, cb)))
        for r in routes_raw:
            hp = path_of_bid.get(r["toBuildingId"])
            if r["fromBuildingId"] not in path_by_id or hp is None or hp not in lots:
                continue
            u, v = ("building", r["fromBuildingId"]), ("building", r["toBuildingId"])
            cc, hc = bcity[r["fromBuildingId"]], bcity[r["toBuildingId"]]
            brid = bridge_of_gate.get(r["gateId"])
            if brid is not None:
                trip(("gate", brid), v)
                if cc == hc:
                    trip(u, ("gate", brid))
                    continue
                if "c-" + (recs[brid].to_city or "") == cc:
                    trip(u, ("head", brid))
                    continue
            fe = ferry_of.get(frozenset((cc, hc)))
            if cc == hc:
                trip(u, v)
            elif fe is not None:
                trip(u, ("landing", (fe.key, cc)))
                trip(("landing", (fe.key, hc)), ("gate", brid) if brid is not None else v)
        res_live = [r for r in s.res_raw if r["id"] in res_rect and r["city"] in cities]
        res_users: dict[str, dict[str, list[str]]] = {}          # resource id -> district -> user building ids
        for r in res_live:
            for path in r["users"]:
                b_id = bid[path]
                d = district.get(b_id)
                if path in lots and d is not None and bcity.get(b_id) == "c-" + r["city"]:
                    res_users.setdefault(r["id"], {}).setdefault(d, []).append(b_id)
        res_target = {}
        for r in res_live:
            ux = [(centre[d], len(v)) for d, v in res_users.get(r["id"], {}).items() if d in centre]
            rr = res_rect[r["id"]]
            if ux:
                sw = sum(w for _p, w in ux)
                res_target[r["id"]] = (sum(p[0] * w for p, w in ux) / sw, sum(p[1] * w for p, w in ux) / sw)
            else:
                cr = cities[r["city"]].rect
                res_target[r["id"]] = (cr.x + cr.w / 2, cr.z + cr.d / 2)
            for v in res_users.get(r["id"], {}).values():
                for b_id in v:
                    trip(("building", b_id), ("resource", r["id"]))
        targets = {}
        for a in areas_out:                       # the entrance of a district without traffic: face the middle of the island
            if a["depth"] == 0:
                cr = cities[a["cityId"][2:]].rect
                cx, cz = cr.x + cr.w / 2, cr.z + cr.d / 2
                ax, az = centre[a["id"]]
                targets[a["id"]] = (cx, cz) if math.hypot(cx - ax, cz - az) > 1.0 else (ax, az - 1000.0)

        # ---- road network, routes riding it, flows, import load (docs/contract.md, "Road network")
        net = Network([c.id for c in cities.values()],
                      {a["id"]: (a["cityId"], a["parentId"], lay.areas[a["id"]].rect) for a in areas_out},
                      {b["id"]: (b["cityId"], b["areaId"], Rect(b["x"], b["z"], b["w"], b["d"])) for b in buildings},
                      fields, targets,
                      [BridgeIn(r.id, "c-" + r.city, ("c-" + r.to_city) if r.to_city else None, r.gates[0], geo[r.id])
                       for r in recs.values() if r.gates],
                      ferries,
                      [(a, b2, w) for (a, b2), w in sorted(trips.items())],
                      plan_cache=cache.setdefault("plans", {}),
                      resources=[(r["id"], "c-" + r["city"], res_rect[r["id"]], res_target[r["id"]]) for r in res_live],
                      houses={b["id"]: lots[path_by_id[b["id"]]].house for b in buildings if b["annexes"]})
        for b in buildings:                               # the house on the door side, the annexes behind it
            if not b["annexes"]:
                continue
            side, door = net.door_side.get(b["id"], "N"), net.door.get(b["id"])
            dx, dz = net.xy[door] if door is not None else (b["x"] + b["w"] / 2, b["z"])
            hr, plots = homestead.arrange(b["x"], b["z"], b["w"], b["d"], lots[path_by_id[b["id"]]].house,
                                          [homestead.plot_size(a["kind"], a["count"]) for a in b["annexes"]],
                                          side, (dx, dz))
            b["house"].update(zip(("x", "z", "w", "d"), (round(v, 2) for v in hr)))
            for a, pr in zip(b["annexes"], plots):
                a.update(zip(("x", "z", "w", "d"), (round(v, 2) for v in pr)))
        net.settle(_ways(idx, roads, routes_raw, bridge_of_gate, district,
                         [(d, r["id"]) for r in res_live for d in sorted(res_users.get(r["id"], {}))]))
        load_r: dict[int, int] = {}
        load_i: dict[int, int] = {}
        used: set[int] = set()
        routes, route_paths = [], []
        bridge_routes: dict[str, int] = {}
        calls_over: dict[tuple[str, str], dict[str, int]] = {}
        for r in routes_raw:
            if r["gateId"] not in handler_at or r["fromBuildingId"] not in path_by_id or \
                    r["toBuildingId"] not in path_by_id:
                continue
            brid = bridge_of_gate.get(r["gateId"])
            rp = net.path(("building", r["fromBuildingId"]), ("building", r["toBuildingId"]), via=brid)
            if rp is None:
                continue
            for sgm in set(rp.segs):
                load_r[sgm] = load_r.get(sgm, 0) + 1
            used.update(rp.segs)
            if brid is not None and net.bridge_seg.get(brid) in rp.segs:
                bridge_routes[brid] = bridge_routes.get(brid, 0) + 1
                co = calls_over.setdefault((bcity[r["fromBuildingId"]], bcity[r["toBuildingId"]]), {})
                co[brid] = co.get(brid, 0) + 1
            route_paths.append(rp)
            routes.append({"id": r["id"], "fromBuildingId": r["fromBuildingId"], "gateId": r["gateId"],
                           "endpointId": r["endpointId"], "toBuildingId": r["toBuildingId"], "points": [],
                           "segments": [], "cargo": r["cargo"]})
        for st in street_groups(idx, roads):              # import load: the plain bundles of all imports
            sp = net.path(st["_from"], st["_to"])
            if sp is None:
                continue
            for sgm in set(sp.segs):
                load_i[sgm] = load_i.get(sgm, 0) + st["count"]
            used.update(sp.segs)
        flows, tangles = build_flows(idx, roads, routes, {"c-" + n: c.role for n, c in cities.items()})
        flow_paths = []
        for f in flows:
            src, dst = f.pop("_from"), f.pop("_to")
            if src[0] == "city":
                segs, best = [], None
                over = calls_over.get((src[1], dst[1]), {})
                for brid in sorted(over, key=lambda x: (-over[x], x)):
                    segs.append(net.bridge_seg[brid])
                    best = best or brid
                fp_ = net.ferry_path(src[1], dst[1]) if f["imports"] or best is None else None
                if fp_ is not None:
                    segs += fp_.segs
                if best is not None:
                    shown = Path([net.head_node[best], net.gate_node[best]], [net.bridge_seg[best]])
                else:
                    shown = fp_
                flow_paths.append((shown, segs))
                used.update(segs)
                continue
            fp_ = net.path(src, dst)
            flow_paths.append((fp_, fp_.segs if fp_ is not None else []))
            if fp_ is not None:
                used.update(fp_.segs)
        link_paths: dict[tuple[str, str], Path | None] = {}
        for r in res_live:
            for d in sorted(res_users.get(r["id"], {})):
                lp = net.path(("area", d), ("resource", r["id"]))
                link_paths[(r["id"], d)] = lp
                if lp is not None:
                    used.update(lp.segs)
        # traffic (docs/contract.md, "Two maps of one town"): requests and responses over the bridges, writes to and
        # reads from resources, only in a direction the code shows; counts are places in the code
        shape_kind = {sh["id"]: sh["kind"] for sh in s.shapes}
        tgroups: dict[tuple, dict] = {}
        for r in routes:
            dc, dh = district.get(r["fromBuildingId"]), district.get(r["toBuildingId"])
            if dc is None or dh is None or dc == dh:
                continue
            brid = bridge_of_gate.get(r["gateId"])
            g = tgroups.setdefault((dc, dh, brid), {"n": 0, "req": set(), "resp": set(),
                                                    "cc": bcity[r["fromBuildingId"]], "hc": bcity[r["toBuildingId"]]})
            g["n"] += 1
            if r["cargo"].get("request"):
                g["req"].add(r["cargo"]["request"])
            if r["cargo"].get("response"):
                g["resp"].add(r["cargo"]["response"])
        traffic_raw = []        # (kind, from area, to area, resource, bridge, from city, to city, count, cargo, path)
        for (dc, dh, brid), g in sorted(tgroups.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2] or "")):
            tp = net.path(("area", dc), ("area", dh), via=brid)
            if tp is None:
                continue
            used.update(tp.segs)
            back = Path(tp.nodes[::-1], tp.segs[::-1])
            traffic_raw.append(("request", dc, dh, None, brid, g["cc"], g["hc"], g["n"], sorted(g["req"]), tp))
            traffic_raw.append(("response", dh, dc, None, brid, g["hc"], g["cc"], g["n"], sorted(g["resp"]), back))
        ents = [sh for sh in s.shapes if sh["kind"] == "entity"]
        for r in res_live:
            places = r.get("places") or {"r": {}, "w": {}}
            for d in sorted(res_users.get(r["id"], {})):
                lp = link_paths.get((r["id"], d))
                if lp is None:
                    continue
                paths_d = {path_by_id[b_id] for b_id in res_users[r["id"]][d]}
                cid = "c-" + r["city"]
                for kind, dk, ek in (("write", "w", "_w"), ("read", "r", "_r")):
                    n = sum(places[dk].get(x, 0) for x in paths_d)
                    if n <= 0:
                        continue
                    cargo = sorted(e["id"] for e in ents if e[ek] & paths_d) if r["kind"] == "database" else []
                    tp = lp if kind == "write" else Path(lp.nodes[::-1], lp.segs[::-1])
                    traffic_raw.append((kind, d if kind == "write" else None, None if kind == "write" else d,
                                        r["id"], None, cid, cid, n, cargo, tp))
        used |= net.skeleton()
        keep = {n for ns in net.entrances.values() for n in ns} | set(net.gate_node.values()) | set(net.head_node.values()) | \
            set(net.landing.values()) | set(net.resource.values())
        network, seg_of, _node_ids = net.emit(used, load_r, load_i, keep)
        for r, rp in zip(routes, route_paths):
            r["points"] = net.points(rp, seg_of)
            r["segments"] = Network.seg_ids(rp, seg_of)
        for f, (shown, segs) in zip(flows, flow_paths):
            if shown is not None:
                f["points"] = net.points(shown, seg_of)
                f["segments"] = Network.seg_ids(Path([], segs), seg_of)
        smells += tangles
        traffic = []
        for kind, fa, ta, rid, brid, fc, tc, n, cargo, tp in traffic_raw:
            traffic.append({"id": "t-" + short_hash(f"{kind}:{fa}:{ta}:{rid}:{brid}"), "kind": kind,
                            "fromAreaId": fa, "toAreaId": ta, "resourceId": rid, "bridgeId": brid,
                            "fromCityId": fc, "toCityId": tc, "count": n,
                            "cargo": [c for c in cargo if c in shape_kind], "points": net.points(tp, seg_of),
                            "segments": Network.seg_ids(tp, seg_of), "measured": None})

        # ---- gates and bridges
        gates_out, bridges_out = [], []
        for gid, g in sorted(gate_groups.items(), key=lambda kv: (kv[1]["_city"], kv[1]["name"])):
            pb = handler_at.get(gid)
            if pb is None:
                continue
            brid = bridge_of_gate.get(gid)
            if brid is not None:
                rec, bg = recs[brid], geo[brid]
                n = len(rec.gates)
                k = rec.gates.index(gid)
                bw = _bridge_width(bridge_routes.get(brid, 0))
                gw = round(min(3.0, max(1.6, bw / n)), 2)
                (ix, iz), (tx, tz) = bg.inland_gate, bg.tangent
                off = (k - (n - 1) / 2) * gw
                x, z = bg.gate[0] + ix * 2.0 + tx * off, bg.gate[1] + iz * 2.0 + tz * off
                angle = math.atan2(-iz, -ix)
            else:
                x, z, angle, gw = pb.x + pb.w / 2, pb.z + pb.d / 2, 0.0, 2.0
            g_eps = []
            for e in sorted(g["endpoints"], key=lambda e: (e["path"], e["method"])):
                g_eps.append({"id": e["id"], "method": e["method"], "path": e["path"], "function": e["function"],
                              "line": e["line"], "request": e["request"], "response": e["response"],
                              "callers": sorted(callers_by_ep.get(e["id"], set()))})
            gates_out.append({"id": gid, "cityId": g["cityId"], "name": g["name"], "x": round(x, 2),
                              "z": round(z, 2), "angle": round(angle, 4), "width": gw, "bridgeId": brid,
                              "buildingId": g["buildingId"], "endpoints": g_eps})
        for brid in sorted(recs, key=lambda b: (recs[b].city, recs[b].pos, b)):
            rec, bg = recs[brid], geo[brid]
            sid = seg_of.get(net.bridge_seg.get(brid, -1))
            if not rec.gates or sid is None:
                continue
            bridges_out.append({"id": brid, "name": rec.name, "gateIds": list(rec.gates),
                                "fromCityId": "c-" + rec.city, "toCityId": ("c-" + rec.to_city) if rec.to_city else None,
                                "points": [[round(v, 2) for v in net.xy[net.gate_node[brid]]],   # as its segment's
                                           [round(v, 2) for v in net.xy[net.head_node[brid]]]],
                                "width": _bridge_width(bridge_routes.get(brid, 0)),
                                "routes": bridge_routes.get(brid, 0), "segmentId": sid})

        # ---- resources
        resources_out = []
        layer_kinds = {"controller", "page", "component", "layout"}
        for r in res_live:
            rr = res_rect[r["id"]]
            ids = lambda paths: sorted(bid[x] for x in paths if x in lots)   # noqa: E731
            readers, writers = set(r["readers"]), set(r["writers"])
            links = []
            for d in sorted(res_users.get(r["id"], {})):
                users_d = res_users[r["id"]][d]
                lp = link_paths.get((r["id"], d))
                links.append({"areaId": d, "buildings": len(users_d),
                              "reads": sum(1 for b_id in users_d if path_by_id[b_id] in readers),
                              "writes": sum(1 for b_id in users_d if path_by_id[b_id] in writers),
                              "points": net.points(lp, seg_of) if lp is not None else [],
                              "segments": Network.seg_ids(lp, seg_of) if lp is not None else [],
                              "flags": ["bypass"] if any(s.kinds.get(path_by_id[b_id]) in layer_kinds
                                                         for b_id in users_d) else []})
            resources_out.append({"id": r["id"], "cityId": "c-" + r["city"], "kind": r["kind"], "name": r["name"],
                                  "tech": r["tech"], "x": round(rr.x, 2), "z": round(rr.z, 2), "w": rr.w, "d": rr.d,
                                  "readers": ids(r["readers"]), "writers": ids(r["writers"]),
                                  "users": ids(r["users"]), "shapes": r["shapes"],
                                  "evidence": [{"buildingId": bid[p_], "line": ln, "what": what}
                                               for p_, ln, what in r["evidence"] if p_ in lots],
                                  "links": links})

        # ---- boundaries of the estates (docs/contract.md, "Boundaries") and previews of the components
        _boundaries(areas_out, buildings, roads, gates_out, idx)
        abstractions = abstractions_mod.build(s, buildings, areas_out, self._ident)
        pv = previews.load(p.preview) if getattr(p, "preview", None) else None
        if pv is not None:
            pv.attach(buildings)

        # ---- assemble
        cities_out = []
        for c in p.components:
            cr = cities.get(c.name)
            if cr is None:
                continue
            cb = [b for b in buildings if b["cityId"] == cr.id]
            cities_out.append({"id": cr.id, "name": c.name, "role": c.role, "stack": c.stack,
                               "rect": cr.rect.as_dict(), "stats": {"buildings": len(cb),
                                                                   "nloc": sum(b["nloc"] for b in cb)}})
        islands = [{"id": "i-" + cid[2:], "cityId": cid, "outline": outlines[cid]}
                   for cid in (c["id"] for c in cities_out) if cid in outlines]
        xs = [pt[0] for i in islands for pt in i["outline"]] + [n["x"] for n in network["nodes"]]
        zs = [pt[1] for i in islands for pt in i["outline"]] + [n["z"] for n in network["nodes"]]
        pad = 30.0
        bounds = {"minX": round(min(xs, default=0) - pad, 2), "minZ": round(min(zs, default=0) - pad, 2),
                  "maxX": round(max(xs, default=0) + pad, 2), "maxZ": round(max(zs, default=0) + pad, 2)}
        run_out = max(RIVER_RUN_OUT, 0.25 * (bounds["maxX"] - bounds["minX"]))   # the river runs on past the land
        terrain = {"islands": islands,
                   "river": {"points": river.points(bounds["minX"] - run_out, bounds["maxX"] + run_out),
                             "width": river.width},
                   "bridges": bridges_out}
        shapes_out = []
        for sh in s.shapes:
            ent = sh["kind"] == "entity"
            shapes_out.append({"id": sh["id"], "name": sh["name"], "kind": sh["kind"], "file": sh["file"],
                               "line": sh["line"], "fields": sh["fields"],
                               "writers": sorted(bid[x] for x in sh["_w"] if x in placed) if ent else [],
                               "readers": sorted(bid[x] for x in sh["_r"] if x in placed) if ent else [],
                               "users": sorted(bid[x] for x in s.users[sh["id"]] if x in placed)})
        all_funcs = [x for path in s.bfiles for x in (files[path].get("functions") or [])]
        world = {
            "project": {"key": p.key, "name": p.name, "ref": p.ref, "sha": sc.sha,
                        "scannedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sc.scanned_at)),
                        "preview": pv.meta(sc.sha) if pv is not None else None, "hypothetical": self.hypothetical,
                        "revision": self.revision, "warnings": list(lay.warnings)},
            "bounds": bounds, "cities": cities_out, "areas": areas_out, "buildings": buildings,
            "gates": gates_out, "shapes": shapes_out, "roads": roads, "routes": routes, "smells": smells,
            "network": network, "flows": flows, "terrain": terrain, "resources": resources_out, "traffic": traffic,
            "abstractions": abstractions,
            "stats": {"files": len(buildings), "nloc": sum(b["nloc"] for b in buildings), "functions": len(all_funcs),
                      "endpoints": sum(len(g["endpoints"]) for g in gates_out), "shapes": len(shapes_out),
                      "entities": sum(1 for x in shapes_out if x["kind"] == "entity"),
                      "routes": len(routes), "overCc": sum(1 for x in all_funcs if x["cc"] > CC_LIMIT),
                      "roads": road_stats(network, routes, flows)},
        }
        raw = json.dumps(world, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        by_file: dict[str, list[str]] = {}
        for sh in s.shapes:
            by_file.setdefault(sh["file"], []).append(sh["id"])
        return BuiltWorld(world, details, raw, gzip.compress(raw, 6), path_by_id, {v: k for k, v in path_by_id.items()},
                          smells, gates_out, shapes_by_file={k: sorted(v) for k, v in by_file.items()},
                          data_only=set(s.data_only), city_of_file={x: "c-" + c for x, c in city_of.items()},
                          rebuilt=lay.rebuilt, net=net, seg_of=seg_of, index=idx, roads=roads, layout=lay,
                          comp_paths={"c-" + c.name: c.path for c in p.components}, kinds=dict(s.kinds),
                          stamp=hashlib.sha1(raw).hexdigest()[:12],
                          annex_of={x: (bid[m], k) for x, (m, k) in s.hs.owner.items() if m in placed},
                          sem=s, geo=cache)

    def _annexes(self, main: str, by_kind: dict[str, list[str]]) -> list[dict]:
        """`Annex` facts of a homestead (one per kind, without plots): its files (primary first), lines of code and
        the number of stories or test cases."""
        sc = self.scan
        out = []
        for kind in homestead.KINDS:
            paths = by_kind.get(kind)
            if not paths:
                continue
            facts = [sc.files.get(x) or sc.tests.get(x) or sc.sats.get(x) or {} for x in paths]
            count = None
            if kind == "stories":
                got = [f.get("stories") for f in facts if f.get("stories") is not None]
                count = sum(got) if got else None
            elif kind == "tests":
                got = [f.get("cases") for f in facts if f.get("cases") is not None]
                count = sum(got) if got else None
            out.append({"kind": kind, "path": paths[0], "paths": list(paths),
                        "nloc": sum(int(f.get("nloc") or 0) for f in facts), "count": count})
        return out

    # ---------------------------------------------------------------------------------------------------- shapes
    def _shapes(self, files) -> tuple[list[dict], dict[str, dict[str, dict]]]:
        """[shape] with private `_table`, `_w`, `_r`; and path -> name -> shape."""
        classes = []   # (path, cls)
        for path, f in files.items():
            for cls in (f.get("py") or {}).get("classes", []):
                classes.append((path, cls))
        schema_names = set(_SCHEMA_ROOTS)
        changed = True
        while changed:
            changed = False
            for path, cls in classes:
                if cls["name"] in schema_names or cls.get("table"):
                    continue
                if any(b in schema_names for b in cls["bases"]) or "dataclass" in cls["decorators"]:
                    schema_names.add(cls["name"])
                    changed = True
        shapes: list[dict] = []

        def add(path, name, kind, line, fields, table=None):
            s = {"id": "sh-" + short_hash(f"{self._ident(path)}:{name}"), "name": name, "kind": kind, "file": path,
                 "line": line,
                 "fields": [_field(x) for x in fields][:80], "_table": table, "_w": set(), "_r": set()}
            shapes.append(s)
            return s

        mapped = set()
        for path, cls in classes:
            if bool(cls.get("table")) or cls.get("kwargs", {}).get("table") == "True":
                add(path, cls["name"], "entity", cls.get("line"), cls["fields"], cls.get("table"))
                if cls.get("table"):
                    mapped.add(cls["table"])
            elif cls["name"] in schema_names and cls["name"] not in _SCHEMA_ROOTS:
                add(path, cls["name"], "schema", cls.get("line"), cls["fields"])
        for path, f in files.items():
            for cls in (f.get("java") or {}).get("classes", []):
                if cls["shape"]:
                    add(path, cls["name"], "entity" if cls["table"] else "schema", cls["line"], cls["fields"], cls["table"])
                    mapped.add(cls["table"])
        # SQL tables (CREATE TABLE in string literals) when no ORM class maps the table
        sql_tables: dict[str, dict] = {}
        for path in sorted(files):
            for t in (files[path].get("py") or {}).get("sql_tables", []):
                if t["name"] in mapped:
                    continue
                cur = sql_tables.get(t["name"])
                if cur is None:
                    sql_tables[t["name"]] = {"path": None if t.get("altered") else path, "fields": list(t["fields"])}
                elif cur["path"] is None and not t.get("altered"):
                    cur["path"] = path
                    cur["fields"] = list(t["fields"]) + cur["fields"]
                else:
                    names = {x["name"] for x in cur["fields"]}
                    cur["fields"] += [x for x in t["fields"] if x["name"] not in names]
        for name, t in sorted(sql_tables.items()):
            if t["path"] is not None:
                add(t["path"], name, "entity", None, t["fields"], name)
        for path, f in files.items():
            for t in (f.get("ts") or {}).get("types", []):
                add(path, t["name"], "type", t.get("line"), t["fields"])
        of_file: dict[str, dict[str, dict]] = {}
        for s in shapes:
            of_file.setdefault(s["file"], {}).setdefault(s["name"], s)
        return shapes, of_file

    def _data_only(self, files, of_file, imports_all) -> set[str]:
        """Files that only define shapes (or only pass them on): not buildings, whatever the `roles` rules say."""
        comps = {c.name: c for c in self.p.components}
        shape_classes = {s["name"] for v in of_file.values() for s in v.values() if s["kind"] != "type"}
        bases_of_shapes = set()
        for f in files.values():
            for cls in (f.get("py") or {}).get("classes", []):
                if cls["name"] in shape_classes:
                    bases_of_shapes.update(cls["bases"])
        out = set()
        for path, f in files.items():
            if comps[f["component"]].role == "infra":
                continue
            py, ts = f.get("py"), f.get("ts")
            if py and py.get("parsed"):
                cls = py.get("classes") or []
                if cls and not py.get("routes") and not py.get("main") and not py.get("routers") and \
                        not py.get("includes"):
                    own = of_file.get(path, {})
                    data_cls = [c for c in cls if c["name"] in own or c["name"] in bases_of_shapes or
                                set(c["bases"]) & _DATA_BASES]
                    if data_cls and (own or any(c["name"] in bases_of_shapes for c in cls)):
                        outside = (py.get("topnloc") or 0) + sum(c.get("nloc", 0) for c in cls if c not in data_cls)
                        # a file declaring an interface (abstract methods, a Protocol) is a contract, not data
                        if (outside <= DATA_OUTSIDE_LINES or outside * 4 < f.get("nloc", 0)) and \
                                not abstractions_mod.declares_contract(cls):
                            out.add(path)
            elif f.get("java"):
                java = f["java"]
                if path in of_file and not java["routes"] and \
                        (java["topnloc"] <= DATA_OUTSIDE_LINES or java["topnloc"] * 4 < f.get("nloc", 0)):
                    out.add(path)
            elif ts and ts.get("only_types") and analysis.ext_of(path) not in (".vue", ".svelte"):
                out.add(path)
        changed = True                       # pass-through files: re-export only data-only files
        while changed:
            changed = False
            for path, f in files.items():
                if path in out or comps[f["component"]].role == "infra":
                    continue
                targets = list(imports_all.get(path, {}))
                if not targets or any(t not in out for t in targets):
                    continue
                py, ts = f.get("py"), f.get("ts")
                if py and py.get("parsed"):
                    if py.get("classes") or py.get("topfuncs") or py.get("routes") or py.get("main") or \
                            py.get("sql_tables") or py.get("routers"):
                        continue
                elif not (ts and ts.get("barrel")):
                    continue
                out.add(path)
                changed = True
        return out

    def _central_tops(self, comp_path: str, paths: list[str], imports_in) -> set[str]:
        """Top-level ideal areas whose buildings are mostly shared (imported from two or more other areas)."""
        rel = {x: (x[len(comp_path) + 1:] if comp_path else x) for x in paths}
        ideal = ideal_assignment(list(rel.values()))
        deep = {x: ideal[r][0] for x, r in rel.items()}
        total: dict[str, int] = {}
        shared: dict[str, int] = {}
        for x, r in rel.items():
            top = ideal[r][1]
            total[top] = total.get(top, 0) + 1
            users = {deep[i] for i in imports_in.get(x, ()) if i in deep} - {deep[x]}
            if len(users) >= 2:
                shared[top] = shared.get(top, 0) + 1
        return {t for t, n in total.items() if shared.get(t, 0) * 2 > n}

    @staticmethod
    def _prefab(f: dict, own: dict[str, dict], refs: set[str], shape_by_id) -> tuple[list[dict], list[dict]]:
        """`exports` and `props` of BuildingDetail."""
        ts, py = f.get("ts"), f.get("py")
        if ts:
            exports = [dict(e) for e in ts.get("export_items") or []]
            props = [dict(x) for x in ts.get("props") or []]
            ptype = ts.get("props_type")
            if not props and ptype:
                cands = [s for s in own.values() if s["name"] == ptype] or \
                        [shape_by_id[i] for i in sorted(refs) if shape_by_id[i]["name"] == ptype]
                if cands:
                    props = [{"name": x["name"], "type": x["type"], "optional": x["optional"]}
                             for x in cands[0]["fields"]]
            return exports, props
        if py and py.get("parsed"):
            exports = []
            for e in py.get("exports") or []:
                e = dict(e)
                if e["kind"] == "class" and e["name"] in own:
                    e["kind"] = "type"
                exports.append(e)
            return exports, [dict(x) for x in py.get("params") or []]
        if f.get("java"):
            return ([dict(e, kind="type") if e["name"] in own else dict(e) for e in f["java"]["exports"]],
                    [dict(x) for x in f["java"]["params"]])
        return [], []

    # ------------------------------------------------------------------------------------------------- endpoints
    def _endpoints(self, files, py_symbols, py_schema_by_name) -> list[dict]:
        routers: dict[tuple[str, str], str] = {}        # (file, var) -> own prefix
        includes: dict[tuple[str, str], tuple[str, str, str]] = {}  # child -> (parent file, parent var, prefix)
        for path, f in files.items():
            py = f.get("py") or {}
            for r in py.get("routers", []):
                routers[(path, r["var"])] = r["prefix"]
        for path, f in files.items():
            py = f.get("py") or {}
            aliases = py_symbols.get(path, {})
            for inc in py.get("includes", []):
                child = inc.get("child") or ""
                parent = inc.get("parent") or ""
                ckey = self._sym(path, child, aliases, routers)
                pkey = self._sym(path, parent, aliases, routers)
                if ckey and pkey and ckey not in includes and ckey != pkey:
                    includes[ckey] = (pkey[0], pkey[1], inc.get("prefix") or "")

        memo: dict[tuple[str, str], str] = {}
        frozen = self.refactor.prefixes if self.refactor is not None else {}

        def full(key, depth=0) -> str:
            if key in memo:
                return memo[key]
            if key in frozen:                      # a moved router keeps its full prefix
                memo[key] = frozen[key]
                return memo[key]
            own = routers.get(key, "")
            pre = ""
            if key in includes and depth < 10:
                pf, pv, ip = includes[key]
                pre = full((pf, pv), depth + 1) + ip
            memo[key] = (pre + own)
            return memo[key]

        endpoints = []
        table_groups: dict[str, int] = {}
        for path in sorted(files):
            py = files[path].get("py") or {}
            aliases = py_symbols.get(path, {})
            for r in py.get("routes", []):
                if r["style"] == "decorator":
                    var = (r.get("router") or "").split(".")[-1]
                    key = self._sym(path, r.get("router") or "", aliases, routers) or (path, var)
                    prefix = full(key)
                    fullpath = "/" + (prefix + "/" + r["path"]).replace("//", "/").strip("/")
                    fullpath = re.sub(r"/+", "/", fullpath)
                    if r["path"].endswith("/") and len(fullpath) > 1:
                        fullpath = fullpath.rstrip("/")
                    gkey = f"{self._ident(key[0])}:{key[1]}"
                    gname = _stem(self._ident(path)) if not prefix else f"{_stem(self._ident(path))} {prefix}"
                else:
                    fullpath = r["path"]
                    segs = endpoint_segments(fullpath)
                    head = segs[1] if len(segs) > 1 and segs[0] == "api" else (segs[0] if segs else "")
                    gkey = f"{self._ident(path)}:/{head}"
                    gname = ("/api/" if segs[:1] == ["api"] else "/") + head
                req = self._schema(path, r.get("request") or [], aliases, py_schema_by_name)
                resp = self._schema(path, r.get("response") or [], aliases, py_schema_by_name)
                endpoints.append({"id": "e-" + short_hash(f"{r['method']} {fullpath} {self._ident(path)}"),
                                  "method": r["method"],
                                  "path": fullpath, "function": r.get("function"), "line": r.get("line"),
                                  "request": req, "response": resp, "_path": path,
                                  "_segs": endpoint_segments(fullpath),
                                  "_gate": "g-" + short_hash(gkey), "_gate_name": gname})
                table_groups[gkey] = table_groups.get(gkey, 0) + 1
            java = files[path].get("java")
            for r in self._java_routes(path, java) if java else ():
                gkey = f"{self._ident(path)}:{r['cls']}"
                names = py_symbols.get(path, {})
                endpoints.append({"id": "e-" + short_hash(f"{r['method']} {r['path']} {self._ident(path)}"), "method": r["method"],
                                  "path": r["path"], "function": r["function"], "line": r["line"],
                                  "request": self._schema(path, r["request"], names, py_schema_by_name),
                                  "response": self._schema(path, r["response"], names, py_schema_by_name), "_path": path,
                                  "_segs": endpoint_segments(r["path"]), "_gate": "g-" + short_hash(gkey), "_gate_name": r["cls"]})
        self.router_full = {k: full(k) for k in routers}
        # de-duplicate (same method + path in the same file)
        seen, out = set(), []
        for e in endpoints:
            if e["id"] in seen:
                continue
            seen.add(e["id"])
            out.append(e)
        return out

    @staticmethod
    def _cargo_only(facts: dict) -> bool:
        return all(c["shape"] or c["decl"] == "enum" or c["nested"] for c in facts["java"]["classes"])

    def _operations(self, path: str, api: str) -> list[dict]:
        """Operations of the generated interface or client `api` used in `path`: from the OpenAPI documents of its
        module, else of the only module of the component that has such an interface."""
        comp = _component_of(path, self.p)
        here, there = [], {}
        for spec, ops in sorted(self.scan.specs.items()):
            mine = [o for o in ops if o["api"] == api]
            if not mine or _component_of(spec, self.p) is not comp:
                continue
            module = spec.split("/src/", 1)[0]
            if path.startswith(module + "/src/"):
                here += mine
            there.setdefault(module, []).extend(mine)
        return here or (next(iter(there.values())) if len(there) == 1 else [])

    def _java_routes(self, path: str, java: dict) -> list[dict]:
        """Mapped methods of the file's controllers and the methods that implement an interface generated from OpenAPI
        (its mappings are in the document, not in the code)."""
        out = list(java["routes"])
        for c in java["classes"]:
            if not analyze_java.CONTROLLERS & set(c["decorators"]):
                continue
            for api in c["bases"]:
                if not api.endswith("Api"):
                    continue
                for o in self._operations(path, api):
                    if o["function"] in c["lines"]:
                        full = "/" + "/".join(x.strip("/") for x in (c.get("prefix") or "", o["path"]) if x.strip("/"))
                        out.append({"cls": c["name"], "method": o["method"], "path": full, "function": o["function"],
                                    "line": c["lines"][o["function"]], "request": c["takes"].get(o["function"], []),
                                    "response": c["returns"].get(o["function"], [])})
        return out

    @staticmethod
    def _sym(path, expr, aliases, routers) -> tuple[str, str] | None:
        """Resolve `router`, `mod.router` or an imported router name to (file, var)."""
        if not expr:
            return None
        parts = expr.split(".")
        if len(parts) == 1:
            if (path, parts[0]) in routers:
                return (path, parts[0])
            target = aliases.get(parts[0])
            if target:
                if (target, parts[0]) in routers:
                    return (target, parts[0])
                cands = [k for k in routers if k[0] == target]
                if len(cands) == 1:
                    return cands[0]
            return None
        head, var = ".".join(parts[:-1]), parts[-1]
        target = aliases.get(head) or aliases.get(parts[0])
        if target and (target, var) in routers:
            return (target, var)
        return None

    @staticmethod
    def _schema(path, names, aliases, by_name) -> str | None:
        for n in names:
            cands = by_name.get(n) or []
            if not cands:
                continue
            same = [c for c in cands if c["file"] == path]
            if same:
                return same[0]["id"]
            target = aliases.get(n)
            imp = [c for c in cands if c["file"] == target]
            if imp:
                return imp[0]["id"]
            if len(cands) == 1:
                return cands[0]["id"]
        return None

    # --------------------------------------------------------------------------------------------- call matching
    def _match_calls(self, files, endpoints, api_prefix, ts_schemas, imports_out) -> list[dict]:
        exported: dict[str, dict[str, str]] = {}
        for path, f in files.items():
            ts = f.get("ts")
            if ts:
                exported[path] = {n: ts["bases"][n] for n in ts.get("exported_bases", []) if n in ts["bases"]}
        global_bases: dict[str, list[str]] = {}
        for path, ex in exported.items():
            for n, v in ex.items():
                global_bases.setdefault(n, []).append(v)
        # last resort: path held in an object property returned by a hook ({ base: `/x/${id}` }), unique by name
        for path, f in files.items():
            ts = f.get("ts") or {}
            for n in ts.get("prop_bases", []):
                if n not in exported.get(path, {}):
                    global_bases.setdefault(n, []).append(ts["bases"][n])
        ep_by_file = {}
        for e in endpoints:
            ep_by_file.setdefault(e["_path"], []).append(e)
        routes, seen = [], set()
        for path in sorted(files):
            f = files[path]
            ts = f.get("ts")
            if not ts or not ts.get("calls"):
                continue
            local = ts.get("bases", {})
            imported = {}
            for t in imports_out.get(path, ()):     # paths in objects returned by imported hooks, then exports
                tts = files[t].get("ts") or {}
                imported.update({n: tts["bases"][n] for n in tts.get("prop_bases", [])})
            for t in imports_out.get(path, ()):
                imported.update(exported.get(t, {}))
            for call in ts["calls"]:
                tpl = _resolve_template(call["path"], local, imported, global_bases)
                segs = frontend_segments(tpl)
                if not segs:
                    continue
                ep = _best_endpoint(segs, call.get("method"), endpoints, api_prefix)
                if ep is None:
                    continue
                self.call_eps.setdefault((path, call["line"], call["callee"]), ep["id"])
                src = building_id(path)
                key = (src, ep["id"])
                if key in seen:
                    continue
                seen.add(key)
                resp = ep["response"]
                if resp is None and call.get("generic"):
                    cands = ts_schemas.get(call["generic"]) or []
                    if cands:
                        resp = cands[0]["id"]
                routes.append({"id": "r-" + short_hash(f"{path}>{ep['id']}"), "fromBuildingId": src,
                               "gateId": ep["_gate"], "endpointId": ep["id"], "toBuildingId": building_id(ep["_path"]),
                               "cargo": {"request": ep["request"], "response": resp},
                               "_from_city": f["component"], "_from_path": path, "_line": call["line"]})
        for path in sorted(files):                 # a backend calling another one through a generated or Feign client
            java = files[path].get("java")
            if not java:
                continue
            others = [e for e in endpoints if files[e["_path"]]["component"] != files[path]["component"]]
            calls = [(c["method"], c["path"], c["line"]) for c in java["calls"]]
            calls += [(o["method"], o["path"], c["line"]) for c in java["client_calls"]
                      for o in self._operations(path, c["api"]) if o["function"] == c["function"]]
            for method, url, line in calls if others else ():
                segs = endpoint_segments(url)
                ep = _best_endpoint(segs, method, [e for e in others if e["method"] == method], api_prefix) if segs else None
                key = (building_id(path), ep["id"]) if ep else None
                if ep is None or key in seen:
                    continue
                seen.add(key)
                routes.append({"id": "r-" + short_hash(f"{path}>{ep['id']}"), "fromBuildingId": key[0], "gateId": ep["_gate"],
                               "endpointId": ep["id"], "toBuildingId": building_id(ep["_path"]),
                               "cargo": {"request": ep["request"], "response": ep["response"]},
                               "_from_city": files[path]["component"], "_from_path": path, "_line": line})
        return routes

    # ---------------------------------------------------------------------------------------------------- smells
    def _smells(self, files, bid, is_b, city_of, strong_all, imports_all, kinds, entities, owner=None):
        """Smells over every analysed file; `buildingIds` keep only buildings (empty for data-only files; a satellite's
        smell stands on its homestead's building, which it does not flag)."""
        smells, flags = [], {}
        owner = owner or {}

        def flag(path, f):
            if path in is_b:
                flags.setdefault(path, set()).add(f)

        def ids(*paths):
            out = []
            for x in paths:
                m = x if x in is_b else owner.get(x, (None,))[0]
                if m in is_b and bid[m] not in out:
                    out.append(bid[m])
            return out

        for path in sorted(files):
            f = files[path]
            for fn in f.get("functions") or []:
                if fn["cc"] > CC_LIMIT:
                    flag(path, "overCc")
                    smells.append({"id": "m-" + short_hash(f"cc:{path}:{fn['name']}:{fn['line']}"),
                                   "kind": "complexity", "severity": "bad" if fn["cc"] > 2 * CC_LIMIT else "warn",
                                   "title": f"Złożona funkcja {fn['name']}",
                                   "detail": f"Złożoność cyklomatyczna {fn['cc']} (limit {CC_LIMIT}).",
                                   "buildingIds": ids(path), "areaIds": [], "file": path, "line": fn["line"],
                                   "function": fn["name"], "value": fn["cc"], "limit": CC_LIMIT})
            lines = f.get("nloc", 0)
            if lines >= SIZE_LIMIT and f.get("lang") in ("py", "ts", "java"):
                flag(path, "big")
                smells.append({"id": "m-" + short_hash(f"size:{path}"), "kind": "size",
                               "severity": "bad" if lines > 2 * SIZE_LIMIT else "warn",
                               "title": f"Duży plik {path.rsplit('/', 1)[-1]}",
                               "detail": f"{lines} linii kodu bez pustych i komentarzy (limit {SIZE_LIMIT}).",
                               "buildingIds": ids(path), "areaIds": [], "file": path, "line": None, "function": None,
                               "value": lines, "limit": SIZE_LIMIT})
        for comp in _sccs(strong_all):
            if len(comp) < 2 or all("java" in files[x] and self._cargo_only(files[x]) for x in comp):
                continue                  # (JPA entities refer to each other both ways: data, no architecture)
            comp = sorted(comp)
            for x in comp:
                flag(x, "cycle")
            smells.append({"id": "m-" + short_hash("cycle:" + "|".join(comp)), "kind": "cycle",
                           "severity": "bad" if len(comp) > 3 else "warn",
                           "title": f"Cykl importów ({len(comp)} plików)",
                           "detail": "Pliki importują się nawzajem: " + ", ".join(comp[:8]) +
                                     ("…" if len(comp) > 8 else ""),
                           "buildingIds": ids(*comp), "areaIds": [], "file": comp[0], "line": None, "function": None,
                           "value": len(comp), "limit": 1})
        written: dict[str, list[str]] = {}
        for e in entities:
            for wp in e["_w"]:
                if kinds.get(wp) == "controller":
                    written.setdefault(wp, []).append(e["name"])
        for wp, names in sorted(written.items()):
            flag(wp, "layer")
            names = sorted(set(names))
            smells.append({"id": "m-" + short_hash(f"layer:{wp}"), "kind": "layer", "severity": "warn",
                           "title": "Brama zapisuje encje bezpośrednio",
                           "detail": "Plik z endpointami zapisuje do bazy z pominięciem warstwy usług: " +
                                     ", ".join(names[:10]),
                           "buildingIds": ids(wp), "areaIds": [], "file": wp, "line": None, "function": None,
                           "value": len(names), "limit": 0})
        for a in sorted(imports_all):
            for b in sorted(imports_all[a]):
                if city_of.get(a) != city_of.get(b):
                    smells.append({"id": "m-" + short_hash(f"coupling:{a}>{b}"), "kind": "coupling",
                                   "severity": "warn", "title": "Import między miastami",
                                   "detail": f"{a} importuje {b} z miasta {city_of.get(b)}.",
                                   "buildingIds": ids(a, b), "areaIds": [], "file": a, "line": None, "function": None,
                                   "value": 1, "limit": 0})
        return smells, flags


def _boundaries(areas: list[dict], buildings: list[dict], roads: list[dict], gates: list[dict], idx: AreaIndex):
    """`Area.boundary` of every area, in place (docs/contract.md, "Boundaries"): counts over its whole subtree; imports
    made by `entry` buildings (wiring) are no entrance and no inbound import, but they reach the estate (`wired`);
    calls over a bridge come in through the gate, not as imports."""
    anc = {b["id"]: set(idx.bchain(b["id"])) for b in buildings}
    area_of = {b["id"]: b["areaId"] for b in buildings}
    entry = {b["id"] for b in buildings if b["kind"] == "entry"}
    acc = {a["id"]: {"gates": 0, "endpoints": 0, "entrances": set(), "in": 0, "in_areas": set(), "out": 0,
                     "out_areas": set(), "internal": 0, "wired": set()} for a in areas}
    for r in roads:
        u, v = r["from"], r["to"]
        if u not in anc or v not in anc:
            continue
        if u in entry:                                    # wiring: reaches the estate, opens nothing
            for a in anc[v] - anc[u]:
                if a in acc:
                    acc[a]["wired"].add(v)
            continue
        au, av = anc[u], anc[v]
        for a in au & av:
            if a in acc:
                acc[a]["internal"] += 1
        for a in av - au:
            if a in acc:
                acc[a]["in"] += 1
                acc[a]["in_areas"].add(area_of[u])
                acc[a]["entrances"].add(v)
        for a in au - av:
            if a in acc:
                acc[a]["out"] += 1
                acc[a]["out_areas"].add(area_of[v])
    for g in gates:
        for a in anc.get(g["buildingId"], ()):
            if a in acc:
                acc[a]["gates"] += 1
                acc[a]["endpoints"] += len(g["endpoints"])
    for a in areas:
        c = acc[a["id"]]
        ent = sorted(c["entrances"])
        wired = sorted(c["wired"])
        reached = bool(ent or wired or c["gates"])
        one_door = c["gates"] >= 1 or len(set(ent) | set(wired)) <= 1   # a gate is mounted by wiring its handler
        a["boundary"] = {"buildings": a["buildings"], "gates": c["gates"], "endpoints": c["endpoints"],
                         "entrances": ent, "wired": wired,
                         "inbound": {"imports": c["in"], "areas": len(c["in_areas"])},
                         "outbound": {"imports": c["out"], "areas": len(c["out_areas"])},
                         "internal": c["internal"],
                         "sealed": len(ent) <= 1 and c["gates"] <= 1 and a["buildings"] >= 2 and reached and
                                   one_door}


def _size_lines(f: dict) -> int:
    """Lines that decide the size class: lines of code, or all lines when the file was too big to analyse."""
    if f.get("metrics") == "skipped":
        return f.get("lines", 0)
    return f.get("nloc", 0)

def _stem(path: str) -> str:
    name = path.rsplit("/", 1)[-1]
    name = re.sub(r"\.(test|spec|stories)(?=\.)", "", name)
    name = name.split(".", 1)[0]
    if name.startswith("test_"):
        name = name[5:]
    if name.endswith("_test"):
        name = name[:-5]
    if name == "__init__":
        name = path.rsplit("/", 2)[-2] if path.count("/") else name
    return name


def _common_prefix(seg_lists: list[list[str]]) -> str | None:
    if not seg_lists:
        return None
    counts: dict[str, int] = {}
    for s in seg_lists:
        if s and s[0] not in ("{}", "**"):
            counts[s[0]] = counts.get(s[0], 0) + 1
    if not counts:
        return None
    top, n = max(counts.items(), key=lambda kv: kv[1])
    return top if n * 2 >= len(seg_lists) else None


_PLACEHOLDER = re.compile(r"\$\{((?:[^{}]|\{[^{}]*\})*)\}")


def _resolve_template(tpl: str, local: dict, imported: dict, global_bases: dict, depth: int = 0) -> str:
    def sub(m):
        expr = m.group(1).strip()
        nm = re.match(r"^([A-Za-z_$][\w$]*)\s*(\(.*\))?$", expr, re.S)
        if nm and depth < 4:
            name = nm.group(1)
            val = local.get(name) or imported.get(name)
            if val is None and len(global_bases.get(name, [])) == 1:
                val = global_bases[name][0]
            if val is not None:
                return _resolve_template(val, local, imported, global_bases, depth + 1)
        return "\0"
    out = _PLACEHOLDER.sub(sub, tpl)
    if out.startswith("\0"):
        out = out[1:]                   # unknown base URL in front: drop it
    return out


def _best_endpoint(segs, method, endpoints, api_prefix):
    tries = [segs]
    if api_prefix and segs[0] != api_prefix:
        tries.append([api_prefix] + segs)
    best, best_key = None, None
    statics = sum(1 for s in segs if s != "{}")
    if statics == 0:
        return None
    for F in tries:
        for e in endpoints:
            sc = _match(F, e["_segs"])
            if sc is None:
                continue
            exact_method = method is not None and e["method"] == method
            key = (sc, exact_method, method is None and e["method"] == "GET", -len(e["_segs"]))
            if best_key is None or key > best_key:
                best, best_key = e, key
    return best


def _bridge_width(routes: int) -> float:
    """Bridge width from its traffic: 3 for an unused one, growing with the log of the calls, at most 8."""
    return round(min(8.0, 3.0 + math.log1p(routes)), 2)


def _landings(oa, ob, fa, fb, inland: float = 5.0):
    """Ferry landings of two islands: the nearest pair of coast points, each moved `inland` onto its island."""
    best = None
    for i, (ax, az) in enumerate(oa):
        for (bx, bz) in ob:
            d = (ax - bx) ** 2 + (az - bz) ** 2
            if best is None or d < best[0]:
                best = (d, (ax, az), (bx, bz))
    if best is None:
        return None
    (ax, az), (bx, bz) = best[1], best[2]
    dx, dz = bx - ax, bz - az
    if math.hypot(dx, dz) < 0.01:             # the coasts touch: from the middle of one island to the middle of the other
        dx = sum(p[0] for p in ob) / len(ob) - sum(p[0] for p in oa) / len(oa)
        dz = sum(p[1] for p in ob) / len(ob) - sum(p[1] for p in oa) / len(oa)
    ln = math.hypot(dx, dz) or 1.0
    ux, uz = dx / ln, dz / ln
    out = []
    for (px, pz), (dx, dz), fl in (((ax, az), (-ux, -uz), fa), ((bx, bz), (ux, uz), fb)):
        if fl is None:                        # a point of the way, no island
            out.append((px, pz))
            continue
        step = inland
        while step < 4 * inland and fl.coast(px + dx * step, pz + dz * step) > -inland:
            step += 1.0
        out.append((round(px + dx * step, 3), round(pz + dz * step, 3)))
    return out[0], out[1]


def _ferry_way(outlines: dict, fields: dict, ca: str, cb: str):
    """(landing on `ca`, landing on `cb`, points between them) of a ferry: straight over the water, or, where another
    island lies in between, the shortest way round it on either side."""
    land = _landings(outlines[ca], outlines[cb], fields[ca], fields[cb])
    if land is None:
        return None
    others = [c for c in sorted(outlines) if c not in (ca, cb)]

    def hits(pts, own=False):
        """Islands on the way (`own`: also an end's own island beyond the landing's run to the coast)."""
        out, total = set(), sum(math.dist(p, q) for p, q in zip(pts, pts[1:]))
        run = 0.0
        for p, q in zip(pts, pts[1:]):
            ln = math.dist(p, q)
            n = max(1, int(ln / 2.0))
            for i in range(n + 1):
                x, z = p[0] + (q[0] - p[0]) * i / n, p[1] + (q[1] - p[1]) * i / n
                out |= {c for c in others if fields[c].coast(x, z) < 4.0}
                if own and min(run + ln * i / n, total - run - ln * i / n) > 25.0:
                    out |= {c for c in (ca, cb) if fields[c].coast(x, z) < 0.0}
            run += ln
        return out
    straight = [land[0], land[1]]
    block = hits(straight)
    if not block:
        return land[0], land[1], ()
    best = None
    for _round in range(len(others)):             # going round one island may lead over the next one: round both
        pts = [p for c in block for p in outlines[c]]
        x0, x1 = min(p[0] for p in pts) - 12.0, max(p[0] for p in pts) + 12.0
        z0, z1 = min(p[1] for p in pts) - 12.0, max(p[1] for p in pts) + 12.0
        found = set()
        for corners in (((x0, z0), (x1, z0)), ((x0, z1), (x1, z1)), ((x0, z0), (x0, z1)), ((x1, z0), (x1, z1)),
                        ((x0, z0),), ((x1, z0),), ((x0, z1),), ((x1, z1),)):
            for way in (corners, corners[::-1]) if len(corners) > 1 else (corners,):
                la = _landings(outlines[ca], [way[0]], fields[ca], None)
                lb = _landings(outlines[cb], [way[-1]], fields[cb], None)
                raw = [la[0], *way, lb[0]]
                got = hits(raw, own=True)
                if got:
                    found |= got - {ca, cb}
                    continue
                line = fillet(raw, 24.0, 7.0)[0]
                ln = sum(math.dist(p, q) for p, q in zip(line, line[1:]))
                if best is None or ln < best[0] - 0.01:
                    best = (ln, line)
        if best is not None or found <= block:
            break
        block |= found
    if best is None:
        return land[0], land[1], ()
    line = [(round(x, 3), round(z, 3)) for x, z in best[1]]
    return line[0], line[-1], tuple(line[1:-1])


# ---------------------------------------------------------------------------------------------------------- service
class Revisions:
    """Per-project revision counters (docs/contract.md "Freshness"): bumped on every world swap and on every change of
    Friday's data; waiters (the long poll) sleep on one Condition until the revision differs from the one they know."""

    def __init__(self):
        self._cond = threading.Condition()
        self._rev: dict[str, int] = {}
        self._world: dict[str, int] = {}               # project -> `World.project.revision` of the world served

    def peek(self, key: str) -> int:
        with self._cond:
            return self._rev.get(key, 0)

    def world(self, key: str) -> int | None:
        with self._cond:
            return self._world.get(key)

    def bump(self, key: str) -> int:
        with self._cond:
            n = self._rev[key] = self._rev.get(key, 0) + 1
            self._cond.notify_all()
            return n

    def world_swapped(self, key: str, world_rev: int) -> int:
        with self._cond:
            n = self._rev[key] = max(self._rev.get(key, 0) + 1, world_rev)
            self._world[key] = world_rev
            self._cond.notify_all()
            return n

    def wait(self, key: str, after: int, timeout: float) -> int:
        """The project's revision once it differs from `after` (a restarted server starts lower), or after `timeout`
        seconds the unchanged one."""
        with self._cond:
            self._cond.wait_for(lambda: self._rev.get(key, 0) != after, timeout=max(0.0, timeout))
            return self._rev.get(key, 0)


class WorldService:
    """Scans and worlds cached in memory per (project, sha); a manual move re-plans the geography from the cached
    semantic part (coast fields and avenue plans of untouched islands come from the per-project cache).

    A rebuild (a moved ref, a new preview build, a rescan) runs one project at a time (`_build_lock`) and keeps
    serving the old world to other requests until the new one is swapped in; every swap bumps the project's revision
    (`revisions`, docs/contract.md "Freshness") and calls `on_swap(project_key)` so the caches built on the old world
    let go of it."""

    def __init__(self, store: Store, revisions: "Revisions | None" = None):
        self.store = store
        self.store.cache_prune(analysis.ANALYZER_VERSIONS + [flowfacts.FLOW_VERSION])
        self.revisions = revisions or Revisions()
        self.on_swap: list = []
        self._cache: dict[str, tuple[str, BuiltWorld, Scan]] = {}
        self._sem: dict[str, tuple[str, WorldBuilder, SimpleNamespace]] = {}
        self._geo: dict[str, dict] = {}
        self._pstamp: dict[str, tuple | None] = {}       # the preview build a cached world was made with
        self._locks: dict[str, threading.Lock] = {}
        self._glock = threading.Lock()
        self._build_lock = threading.Lock()              # never two scans at once (memory)
        self._building: set[str] = set()                 # projects being rebuilt while their old world is served
        self.last_build: dict[str, float] = {}           # project -> seconds the last build took

    def _lock(self, key):
        with self._glock:
            return self._locks.setdefault(key, threading.Lock())

    def cached(self, key: str) -> tuple[str, BuiltWorld, Scan] | None:
        """(sha, world, scan) in memory for the project, without touching git; None before the first build."""
        return self._cache.get(key)

    def rebuilding(self, key: str) -> bool:
        return key in self._building

    def stale(self, project: Project, sha: str | None = None) -> bool:
        """Whether the cached world no longer matches the ref (or the preview build); False without a cached world."""
        cur = self._cache.get(project.key)
        if cur is None:
            return False
        sha = sha if sha is not None else open_repo(project).resolve(project.ref)
        return cur[0] != sha or self._pstamp.get(project.key) != previews.stamp(getattr(project, "preview", None))

    def get(self, project: Project, force: bool = False) -> tuple[BuiltWorld, Scan, bool]:
        git = open_repo(project)
        sha = git.resolve(project.ref)
        pst = previews.stamp(getattr(project, "preview", None))
        key = project.key
        cur = self._cache.get(key)
        if cur and not force and (key in self._building or (cur[0] == sha and self._pstamp.get(key) == pst)):
            return cur[1], cur[2], False                 # current, or the old world while the new one is built
        with self._lock(key):
            cur = self._cache.get(key)
            if cur and cur[0] == sha and not force and self._pstamp.get(key) == pst:
                return cur[1], cur[2], False
            self._building.add(key)
            try:
                with self._build_lock:
                    t0 = time.time()
                    rev = self.revisions.peek(key) + 1
                    sc = scan(project, self.store, git, sha)
                    wb = WorldBuilder(sc, self.store)
                    wb.revision = rev
                    sem = wb.semantic()
                    built = wb.geography(sem, self._geo.setdefault(key, {}))
                    self.last_build[key] = time.time() - t0
                changed = cur is None or cur[0] != sha
                cur = None
                self._pstamp[key] = pst
                self._cache[key] = (sha, built, sc)
                self._sem[key] = (sha, wb, sem)
            finally:
                self._building.discard(key)
        self._swapped(key, rev)
        return built, sc, changed

    def _swapped(self, key: str, rev: int) -> None:
        self.revisions.world_swapped(key, rev)
        for fn in self.on_swap:
            try:
                fn(key)
            except Exception:  # noqa: BLE001 - a cache that fails to let go must not break the world
                traceback.print_exc()

    def move(self, project: Project, area_id: str, x: float, z: float) -> dict:
        """Move an area by hand (Layout.move) and re-plan the world; `{area, previous}`. Raises layout.MoveError."""
        return self.replan(project, lambda lay: lay.move(area_id, x, z))

    def unmove(self, project: Project, area_id: str) -> dict:
        """Give a moved area back to the planner (Layout.unmove) and re-plan the world; `{area, previous}`. Raises
        layout.MoveError."""
        return self.replan(project, lambda lay: lay.unmove(area_id))

    def try_out(self, project: Project, change) -> tuple[object, BuiltWorld, BuiltWorld]:
        """`change(Layout)` on an in-memory copy of the geography: (its result, the world after it, marked
        hypothetical, the world of today). Nothing is persisted. Raises layout.MoveError."""
        from .refactor import copy_geography               # refactor.py builds on this module
        self.get(project)
        with self._lock(project.key):
            _sha, wb, sem = self._sem[project.key]
            now = self._cache[project.key][1]
            mem = copy_geography(self.store, project.key)
            try:
                got = change(Layout(mem, project.key))
                trial = copy.copy(wb)
                trial.store, trial.hypothetical = mem, True
                geo = {k: dict(v) for k, v in self._geo.get(project.key, {}).items() if isinstance(v, dict)}
                return got, trial.geography(sem, geo), now
            finally:
                mem.close()

    def layout_inputs(self, project: Project) -> tuple[dict[str, str], dict]:
        """(component path per city, imports per city) of the cached world: what `Layout.expand` needs."""
        sem = self._sem[project.key][2]
        return {c[0]: c[2] for c in sem.cities_files}, sem.deps

    def stamp(self, project: Project) -> str:
        return self._cache[project.key][1].stamp

    def replan(self, project: Project, change) -> dict:
        self.get(project)
        with self._lock(project.key):
            sha, wb, sem = self._sem[project.key]
            area, prev = change(Layout(self.store, project.key))
            rev = wb.revision = self.revisions.peek(project.key) + 1
            built = wb.geography(sem, self._geo.setdefault(project.key, {}))
            self._cache[project.key] = (sha, built, wb.scan)
        self._swapped(project.key, rev)
        out = next(a for a in built.world["areas"] if a["id"] == area.id)
        return {"area": out, "previous": {"x": round(prev[0], 2), "z": round(prev[1], 2)}}
