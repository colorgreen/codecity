"""Scan of a project at its ref and assembly of the `World` (docs/contract.md)."""
from __future__ import annotations

import gzip
import json
import posixpath
import re
import sys
import threading
import time
from dataclasses import dataclass, field

from . import analysis
from . import kinds as kinds_mod
from .config import Project
from .gitrepo import GitRepo, TreeEntry
from .flows import AreaIndex, build_flows, sccs as _sccs, street_groups
from .layout import Layout, LayoutResult, Rect, building_id, ideal_assignment, short_hash
from .network import Network
from .store import Store

WORLD_VERSION = 4          # format of the served world (part of its ETag); bump when the world changes for one sha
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


def scan(project: Project, store: Store, git: GitRepo | None = None, sha: str | None = None) -> Scan:
    t0 = time.time()
    git = git or GitRepo(project.repo)
    sha = sha or git.resolve(project.ref)
    entries: list[TreeEntry] = git.ls_tree(sha)
    t_tree = time.time()
    buildings: dict[str, tuple[TreeEntry, object]] = {}
    tests: dict[str, TreeEntry] = {}
    for e in entries:
        comp = _component_of(e.path, project)
        if is_test_path(e.path):
            tests[e.path] = e
            continue
        if comp is None or not _is_building_file(e.path, comp.stack, comp.role):
            continue
        buildings[e.path] = (e, comp)
    blobs_b = [e.blob for e, _ in buildings.values()]
    blobs_t = [e.blob for e in tests.values()]
    ver = analysis.ANALYZER_VERSION
    cache_b = store.cache_get_many(list(set(blobs_b)), ver, "file")
    cache_t = store.cache_get_many(list(set(blobs_t)), ver, "test")
    need_b = {e.blob: e.path for e, _ in buildings.values() if e.blob not in cache_b}
    need_t = {e.blob: e.path for e in tests.values() if e.blob not in cache_t}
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
    paths = [c.path for c in project.components if c.path]
    try:
        churn = git.churn(sha, 60, paths or None)
    except Exception:  # noqa: BLE001 - churn is optional
        churn = {}
    t_end = time.time()
    return Scan(project, sha, time.time(), files, test_facts, churn,
                {"tree": t_tree - t0, "cache": t_cache - t_tree, "analyze": t_an - t_cache, "churn": t_end - t_an,
                 "total": t_end - t0}, tracked={e.path: e.blob for e in entries}, cached=len(buildings) + len(tests) - len(need_b) - len(need_t),
                analyzed=len(need_b) + len(need_t))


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


_TS_TRY = ("", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", "/index.ts", "/index.tsx", "/index.js", "/index.jsx")


class TsIndex:
    def __init__(self, paths: list[str], roots: list[str]):
        self.paths = set(paths)
        self.roots = roots          # alias roots for "@/", "~/", "src/"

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

    def streets(self, building_id: str | None = None, area_id: str | None = None,
                shape_id: str | None = None) -> list[dict]:
        """`[Street]` of a building, an estate or a shape, routed on the network and bundled."""
        out = []
        for st in street_groups(self.index, self.roads, building_id, area_id, shape_id):
            p = self.net.path(st.pop("_from"), st.pop("_to"))
            if p is not None:
                st["points"] = self.net.polyline(p)
                st["segments"] = Network.seg_ids(p, self.seg_of)
            out.append(st)
        return out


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
    def __init__(self, scan: Scan, store: Store):
        self.scan = scan
        self.store = store
        self.p = scan.project

    def build(self) -> BuiltWorld:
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
        tsidx = TsIndex(ts_paths, roots)
        py_symbols: dict[str, dict[str, str]] = {}     # file -> local alias -> target file (for router includes)

        def file_imports(path, facts) -> list[tuple[str, bool, set | None]]:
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
        bfiles = [x for x in files if x not in data_only]
        is_b = set(bfiles)
        bid = {path: building_id(path) for path in files}
        imports_out: dict[str, set[str]] = {x: set() for x in bfiles}
        strong_out: dict[str, set[str]] = {x: set() for x in bfiles}
        for a in bfiles:
            for t in imports_all[a]:
                if t in is_b:
                    imports_out[a].add(t)
                    if t in strong_all[a]:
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
                (s["_w"] if (files[u].get("py") or {}).get("writes_orm") else s["_r"]).add(u)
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
        tested: set[str] = set()
        stems: dict[str, list[str]] = {}
        for path in bfiles:
            stems.setdefault(_stem(path), []).append(path)
        for tpath, facts in sc.tests.items():
            for t, _lazy, _names in file_imports(tpath, facts):
                if t in is_b:
                    tested.add(t)
            for cand in stems.get(_stem(tpath), []):
                tested.add(cand)
        city_has_tests = {city_of[t] for t in tested}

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

        # ---- smells (over every analysed file; buildingIds keep only buildings)
        entities = [s for s in shapes if s["kind"] == "entity"]
        smells, flags = self._smells(files, bid, is_b, city_of, strong_all, imports_all, kinds, entities)

        # ---- layout: the central quarter, the district of the endpoint handlers (at the N wall) and the order of
        # the cities along the corridor are decided from the ideal areas when a city is first created
        cities_files, central, gate_tops, gate_counts = [], {}, {}, {}
        handlers = {e["_path"] for e in endpoints}
        for c in p.components:
            cfiles = [(path, _size_lines(files[path])) for path in bfiles if files[path]["component"] == c.name]
            cities_files.append((c.name, c.path, cfiles))
            central[c.name] = self._central_tops(c.path, [x for x, _ in cfiles], imports_in)
            rel = {x: (x[len(c.path) + 1:] if c.path else x) for x, _ in cfiles}
            ideal = ideal_assignment(list(rel.values()))
            tops: dict[str, int] = {}
            for x in rel:
                if x in handlers:
                    tops[ideal[rel[x]][1]] = tops.get(ideal[rel[x]][1], 0) + 1
            if tops:
                gate_tops[c.name] = min(tops, key=lambda t: (-tops[t], t))
            gate_counts[c.name] = len({e["_gate"] for e in endpoints if city_of[e["_path"]] == c.name})
        weight: dict[frozenset, int] = {}
        for r in routes_raw:
            hc = city_of.get(path_of_bid.get(r["toBuildingId"], ""))
            if hc and hc != r["_from_city"]:
                k = frozenset((hc, r["_from_city"]))
                weight[k] = weight.get(k, 0) + 1
        for a, outs in imports_out.items():
            for b2 in outs:
                if city_of[a] != city_of[b2]:
                    k = frozenset((city_of[a], city_of[b2]))
                    weight[k] = weight.get(k, 0) + 1
        cities_files = _city_order(cities_files, weight)
        layout = Layout(self.store, p.key)
        lay: LayoutResult = layout.place(cities_files, central, gate_tops, gate_counts)
        lots = lay.buildings
        area_of = {path: pb.area_id for path, pb in lots.items()}

        # ---- gates (after callers are known: the wall side faces the calling cities)
        city_rects = lay.cities
        gate_groups: dict[str, dict] = {}
        for e in endpoints:
            g = gate_groups.setdefault(e["_gate"], {"id": e["_gate"], "name": e["_gate_name"],
                                                    "cityId": "c-" + city_of[e["_path"]], "_city": city_of[e["_path"]],
                                                    "buildingId": bid[e["_path"]], "endpoints": [], "_callers": set()})
            g["endpoints"].append(e)
        callers_by_ep: dict[str, set[str]] = {}
        for r in routes_raw:
            callers_by_ep.setdefault(r["endpointId"], set()).add(r["fromBuildingId"])
            gate_groups[r["gateId"]]["_callers"].add(r["_from_city"])
        wanted = []                    # gates stand in the N wall in the order of their handler buildings (x)
        for gid, g in sorted(gate_groups.items()):
            hp = path_of_bid.get(g["buildingId"])
            pb = lots.get(hp) if hp else None
            if g["_city"] not in city_rects or pb is None:
                continue
            wanted.append((gid, g["_city"], (round(pb.x + pb.w / 2, 2), g["name"], gid)))
        gate_pos = layout.gates(wanted, city_rects)
        gates_out = []
        for gid, g in sorted(gate_groups.items(), key=lambda kv: (kv[1]["_city"], kv[1]["name"])):
            pos = gate_pos.get(gid)
            if pos is None:
                continue
            g_eps = []
            for e in sorted(g["endpoints"], key=lambda e: (e["path"], e["method"])):
                g_eps.append({"id": e["id"], "method": e["method"], "path": e["path"], "function": e["function"],
                              "line": e["line"], "request": e["request"], "response": e["response"],
                              "callers": sorted(callers_by_ep.get(e["id"], set()))})
            gates_out.append({"id": gid, "cityId": g["cityId"], "name": g["name"], "side": pos["side"],
                              "x": pos["x"], "z": pos["z"], "width": pos["width"], "buildingId": g["buildingId"],
                              "endpoints": g_eps})
        gate_by_id = {g["id"]: g for g in gates_out}

        # ---- buildings
        buildings, details, path_by_id = [], {}, {}
        for path in sorted(bfiles):
            f = files[path]
            pb = lots.get(path)
            if pb is None:
                continue
            funcs = f.get("functions") or []
            used_by = sorted({area_of[x] for x in imports_in[path] if x in area_of} - {pb.area_id})
            b = {"id": pb.id, "cityId": pb.city_id, "areaId": pb.area_id, "path": path,
                 "name": path.rsplit("/", 1)[-1], "kind": kinds[path], "size": SIZE_OF_FOOTPRINT.get(pb.w, 1),
                 "x": pb.x, "z": pb.z, "w": pb.w, "d": pb.d, "nloc": f.get("nloc", 0), "functions": len(funcs),
                 "maxCc": max((x["cc"] for x in funcs), default=0), "churn": sc.churn.get(path, 0),
                 "hasTests": (path in tested) if f["component"] in city_has_tests else None,
                 "flags": sorted(flags.get(path, set())), "shared": len(used_by) >= 2, "usedBy": used_by}
            buildings.append(b)
            path_by_id[pb.id] = path
            exports, props = self._prefab(f, of_file.get(path, {}), refs.get(path, set()), shape_by_id)
            details[pb.id] = dict(b, functions=funcs,
                                  importsOut=sorted(bid[x] for x in imports_out[path] if x in lots),
                                  importsIn=sorted(bid[x] for x in imports_in[path] if x in lots),
                                  exports=exports, props=props,
                                  shapes=sorted(refs.get(path, set())),
                                  endpoints=[e["id"] for e in endpoints if e["_path"] == path],
                                  lines=f.get("lines", 0))
        placed = set(lots)
        for s in smells:
            s["buildingIds"] = [x for x in s["buildingIds"] if x in path_by_id]

        # ---- roads (imports between buildings) with the shapes both ends use
        roads = []
        for a in sorted(imports_out):
            for b2 in sorted(imports_out[a]):
                if a not in placed or b2 not in placed:
                    continue
                pa, pb2 = lots[a], lots[b2]
                scope = "area" if pa.area_id == pb2.area_id else (
                    "city" if pa.city_id == pb2.city_id else "cross-city")
                roads.append({"id": "rd-" + short_hash(a + ">" + b2), "from": bid[a], "to": bid[b2], "scope": scope,
                              "cargo": sorted(refs.get(a, set()) & refs.get(b2, set()))})

        # ---- areas
        live = {c.name: c for c in p.components}
        count: dict[str, int] = {}
        for pb in lots.values():
            a = lay.areas.get(pb.area_id)
            while a is not None:
                count[a.id] = count.get(a.id, 0) + 1
                a = lay.areas.get(a.parent) if a.parent else None
        areas_out = []
        for a in sorted(lay.areas.values(), key=lambda a: (a.city, a.created_at, a.id)):
            if a.city not in live:
                continue
            depth, cur = 0, a
            while cur.parent and cur.parent in lay.areas:
                depth += 1
                cur = lay.areas[cur.parent]
            cp = live[a.city].path
            full = "/".join(x for x in (cp, a.path) if x)
            areas_out.append({"id": a.id, "cityId": "c-" + a.city, "parentId": a.parent, "name": a.name,
                              "path": full, "depth": depth, "rect": a.rect.as_dict(), "buildings": count.get(a.id, 0),
                              "central": a.central})

        # ---- road network, routes riding it, flows, tangles, import load (docs/contract.md, "Road network")
        live_cities = {cr.id: cr.rect for c in p.components if (cr := city_rects.get(c.name)) is not None}
        net = Network(live_cities,
                      {a["id"]: (a["cityId"], a["parentId"], lay.areas[a["id"]].rect) for a in areas_out},
                      {b["id"]: (b["cityId"], b["areaId"], Rect(b["x"], b["z"], b["w"], b["d"])) for b in buildings},
                      [(g["id"], g["cityId"], g["x"], g["z"]) for g in gates_out],
                      _partners(routes_raw, roads, path_by_id, buildings))
        idx = AreaIndex(areas_out, buildings)
        load_r: dict[int, int] = {}
        load_i: dict[int, int] = {}
        used: set[int] = set()
        routes, route_paths = [], []
        for r in routes_raw:
            if r["gateId"] not in gate_by_id or r["fromBuildingId"] not in path_by_id or \
                    r["toBuildingId"] not in path_by_id:
                continue
            rp = net.path(("building", r["fromBuildingId"]), ("building", r["toBuildingId"]), via=r["gateId"])
            if rp is None:
                continue
            for sgm in set(rp.segs):
                load_r[sgm] = load_r.get(sgm, 0) + 1
            used.update(rp.segs)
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
        with_traffic = {r["from"] for r in roads} | {r["to"] for r in roads} | \
            {r["fromBuildingId"] for r in routes} | {r["toBuildingId"] for r in routes}
        for b in buildings:                               # any street of a building starts on this path
            if b["id"] in with_traffic:
                top = idx.bchain(b["id"])[0]
                up = net.path(("building", b["id"]), ("area", top))
                if up is not None:
                    used.update(up.segs)
        flows, tangles = build_flows(idx, roads, routes, {cr.id: c.role for c in p.components
                                                          if (cr := city_rects.get(c.name)) is not None})
        flow_paths = []
        for f in flows:
            fp_ = net.path(f.pop("_from"), f.pop("_to"))
            flow_paths.append(fp_)
            if fp_ is not None:
                used.update(fp_.segs)
        used |= net.skeleton()
        keep = set(net.entrance.values()) | set(net.gate.values()) | set(net.postern.values())
        network, seg_of, _node_ids = net.emit(used, load_r, load_i, keep)
        for r, rp in zip(routes, route_paths):
            r["points"] = net.polyline(rp)
            r["segments"] = Network.seg_ids(rp, seg_of)
        for f, fp_ in zip(flows, flow_paths):
            if fp_ is not None:
                f["points"] = net.polyline(fp_)
                f["segments"] = Network.seg_ids(fp_, seg_of)
        smells += tangles

        # ---- assemble
        cities_out = []
        for c in p.components:
            cr = city_rects.get(c.name)
            if cr is None:
                continue
            cb = [b for b in buildings if b["cityId"] == cr.id]
            cities_out.append({"id": cr.id, "name": c.name, "role": c.role, "stack": c.stack,
                               "rect": cr.rect.as_dict(), "stats": {"buildings": len(cb),
                                                                   "nloc": sum(b["nloc"] for b in cb)}})
        xs = [c["rect"]["x"] for c in cities_out] + [c["rect"]["x"] + c["rect"]["w"] for c in cities_out]
        zs = [c["rect"]["z"] for c in cities_out] + [c["rect"]["z"] + c["rect"]["d"] for c in cities_out]
        for g in gates_out:
            xs.append(g["x"])
            zs.append(g["z"])
        for n in network["nodes"]:
            xs.append(n["x"])
            zs.append(n["z"])
        pad = 30.0
        bounds = {"minX": min(xs, default=0) - pad, "minZ": min(zs, default=0) - pad,
                  "maxX": max(xs, default=0) + pad, "maxZ": max(zs, default=0) + pad}
        shapes_out = []
        for s in shapes:
            ent = s["kind"] == "entity"
            shapes_out.append({"id": s["id"], "name": s["name"], "kind": s["kind"], "file": s["file"],
                               "line": s["line"], "fields": s["fields"],
                               "writers": sorted(bid[x] for x in s["_w"] if x in placed) if ent else [],
                               "readers": sorted(bid[x] for x in s["_r"] if x in placed) if ent else [],
                               "users": sorted(bid[x] for x in users[s["id"]] if x in placed)})
        all_funcs = [x for path in bfiles for x in (files[path].get("functions") or [])]
        world = {
            "project": {"key": p.key, "name": p.name, "ref": p.ref, "sha": sc.sha,
                        "scannedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sc.scanned_at))},
            "bounds": bounds, "cities": cities_out, "areas": areas_out, "buildings": buildings,
            "gates": gates_out, "shapes": shapes_out, "roads": roads, "routes": routes, "smells": smells,
            "network": network, "flows": flows,
            "stats": {"files": len(buildings), "nloc": sum(b["nloc"] for b in buildings), "functions": len(all_funcs),
                      "endpoints": sum(len(g["endpoints"]) for g in gates_out), "shapes": len(shapes_out),
                      "entities": sum(1 for s in shapes_out if s["kind"] == "entity"),
                      "routes": len(routes), "overCc": sum(1 for x in all_funcs if x["cc"] > CC_LIMIT)},
        }
        raw = json.dumps(world, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        by_file: dict[str, list[str]] = {}
        for s in shapes:
            by_file.setdefault(s["file"], []).append(s["id"])
        return BuiltWorld(world, details, raw, gzip.compress(raw, 6), path_by_id, {v: k for k, v in path_by_id.items()},
                          smells, gates_out, shapes_by_file={k: sorted(v) for k, v in by_file.items()},
                          data_only=set(data_only), city_of_file={x: "c-" + c for x, c in city_of.items()},
                          rebuilt=lay.rebuilt, net=net, seg_of=seg_of, index=idx, roads=roads)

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
            s = {"id": "sh-" + short_hash(f"{path}:{name}"), "name": name, "kind": kind, "file": path, "line": line,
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
                        if outside <= DATA_OUTSIDE_LINES or outside * 4 < f.get("nloc", 0):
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

        def full(key, depth=0) -> str:
            if key in memo:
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
                    gkey = f"{key[0]}:{key[1]}"
                    gname = _stem(path) if not prefix else f"{_stem(path)} {prefix}"
                else:
                    fullpath = r["path"]
                    segs = endpoint_segments(fullpath)
                    head = segs[1] if len(segs) > 1 and segs[0] == "api" else (segs[0] if segs else "")
                    gkey = f"{path}:/{head}"
                    gname = ("/api/" if segs[:1] == ["api"] else "/") + head
                req = self._schema(path, r.get("request") or [], aliases, py_schema_by_name)
                resp = self._schema(path, r.get("response") or [], aliases, py_schema_by_name)
                endpoints.append({"id": "e-" + short_hash(f"{r['method']} {fullpath} {path}"), "method": r["method"],
                                  "path": fullpath, "function": r.get("function"), "line": r.get("line"),
                                  "request": req, "response": resp, "_path": path,
                                  "_segs": endpoint_segments(fullpath),
                                  "_gate": "g-" + short_hash(gkey), "_gate_name": gname})
                table_groups[gkey] = table_groups.get(gkey, 0) + 1
        # de-duplicate (same method + path in the same file)
        seen, out = set(), []
        for e in endpoints:
            if e["id"] in seen:
                continue
            seen.add(e["id"])
            out.append(e)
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
        return routes

    # ---------------------------------------------------------------------------------------------------- smells
    def _smells(self, files, bid, is_b, city_of, strong_all, imports_all, kinds, entities):
        """Smells over every analysed file; `buildingIds` keep only buildings (empty for data-only files)."""
        smells, flags = [], {}

        def flag(path, f):
            if path in is_b:
                flags.setdefault(path, set()).add(f)

        def ids(*paths):
            return [bid[x] for x in paths if x in is_b]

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
            if lines >= SIZE_LIMIT and f.get("lang") in ("py", "ts"):
                flag(path, "big")
                smells.append({"id": "m-" + short_hash(f"size:{path}"), "kind": "size",
                               "severity": "bad" if lines > 2 * SIZE_LIMIT else "warn",
                               "title": f"Duży plik {path.rsplit('/', 1)[-1]}",
                               "detail": f"{lines} linii kodu bez pustych i komentarzy (limit {SIZE_LIMIT}).",
                               "buildingIds": ids(path), "areaIds": [], "file": path, "line": None, "function": None,
                               "value": lines, "limit": SIZE_LIMIT})
        for comp in _sccs(strong_all):
            if len(comp) < 2:
                continue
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


def _city_order(cities_files: list, weight: dict[frozenset, int]) -> list:
    """Order in which new cities are placed along the corridor: the busiest city first, then each time the city
    with most traffic (calls and imports) to the last placed one; cities without traffic keep config order."""
    names = [c[0] for c in cities_files]
    total = {n: sum(w for k, w in weight.items() if n in k) for n in names}
    order = []
    rest = [n for n in names if total[n] > 0]
    if rest:
        order.append(max(rest, key=lambda n: (total[n], -names.index(n))))
        rest.remove(order[0])
        while rest:
            last = order[-1]
            nxt = max(rest, key=lambda n: (weight.get(frozenset((n, last)), 0), total[n], -names.index(n)))
            order.append(nxt)
            rest.remove(nxt)
    order += [n for n in names if n not in order]
    by = {c[0]: c for c in cities_files}
    return [by[n] for n in order]


def _partners(routes_raw, roads, path_by_id, buildings) -> dict[str, set[str]]:
    """City id -> the cities it exchanges endpoint calls or imports with."""
    city = {b["id"]: b["cityId"] for b in buildings}
    out: dict[str, set[str]] = {}
    pairs = [(r["fromBuildingId"], r["toBuildingId"]) for r in routes_raw] + [(r["from"], r["to"]) for r in roads]
    for u, v in pairs:
        cu, cv = city.get(u), city.get(v)
        if cu and cv and cu != cv:
            out.setdefault(cu, set()).add(cv)
            out.setdefault(cv, set()).add(cu)
    return out


# ---------------------------------------------------------------------------------------------------------- service
class WorldService:
    """Scans and worlds cached in memory per (project, sha)."""

    def __init__(self, store: Store):
        self.store = store
        self.store.cache_prune(analysis.ANALYZER_VERSIONS)
        self._cache: dict[str, tuple[str, BuiltWorld, Scan]] = {}
        self._locks: dict[str, threading.Lock] = {}
        self._glock = threading.Lock()

    def _lock(self, key):
        with self._glock:
            return self._locks.setdefault(key, threading.Lock())

    def get(self, project: Project, force: bool = False) -> tuple[BuiltWorld, Scan, bool]:
        git = GitRepo(project.repo)
        sha = git.resolve(project.ref)
        with self._lock(project.key):
            cur = self._cache.get(project.key)
            if cur and cur[0] == sha and not force:
                return cur[1], cur[2], False
            sc = scan(project, self.store, git, sha)
            built = WorldBuilder(sc, self.store).build()
            changed = cur is None or cur[0] != sha
            self._cache[project.key] = (sha, built, sc)
            return built, sc, changed
