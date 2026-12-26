"""Scan of a project at its ref and assembly of the `World` (docs/contract.md)."""
from __future__ import annotations

import gzip
import heapq
import json
import math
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
from .layout import (CITY_GAP, MARGIN, Layout, LayoutResult, Rect, building_id, ideal_assignment, short_hash)
from .store import Store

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

        # ---- layout: the central quarter is decided from the ideal areas when a city is first created
        cities_files, central = [], {}
        for c in p.components:
            cfiles = [(path, _size_lines(files[path])) for path in bfiles if files[path]["component"] == c.name]
            cities_files.append((c.name, c.path, cfiles))
            central[c.name] = self._central_tops(c.path, [x for x, _ in cfiles], imports_in)
        layout = Layout(self.store, p.key)
        lay: LayoutResult = layout.place(cities_files, central)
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
        wanted = []
        busy = {gid: sum(len(callers_by_ep.get(e["id"], ())) for e in g["endpoints"]) for gid, g in gate_groups.items()}
        for gid, g in sorted(gate_groups.items(), key=lambda kv: (-busy[kv[0]], -len(kv[1]["endpoints"]), kv[0])):
            city = city_rects.get(g["_city"])
            if city is None:
                continue
            others = [city_rects[c] for c in g["_callers"] if c != g["_city"] and c in city_rects]
            if others:
                cx = sum(o.rect.x + o.rect.w / 2 for o in others) / len(others)
                side = "W" if cx < city.rect.x + city.rect.w / 2 else "E"
            else:
                side = "N"
            wanted.append((gid, g["_city"], side))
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

        # ---- routes with polylines (through gate points and wall crossing points, around buildings)
        router = _Router({n: c.rect for n, c in city_rects.items()},
                         {n: [lots[x] for x in placed if city_of[x] == n] for n in city_rects})
        routes = []
        for r in routes_raw:
            g = gate_by_id.get(r["gateId"])
            src_path, dst_path = path_by_id.get(r["fromBuildingId"]), path_by_id.get(r["toBuildingId"])
            if g is None or src_path is None or dst_path is None:
                continue
            pts = router.route(lots[src_path], lots[dst_path], g, city_of[src_path], city_of[dst_path])
            routes.append({"id": r["id"], "fromBuildingId": r["fromBuildingId"], "gateId": r["gateId"],
                           "endpointId": r["endpointId"], "toBuildingId": r["toBuildingId"], "points": pts,
                           "cargo": r["cargo"]})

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
                          rebuilt=lay.rebuilt)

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
                                   "buildingIds": ids(path), "file": path, "line": fn["line"],
                                   "function": fn["name"], "value": fn["cc"], "limit": CC_LIMIT})
            lines = f.get("nloc", 0)
            if lines >= SIZE_LIMIT and f.get("lang") in ("py", "ts"):
                flag(path, "big")
                smells.append({"id": "m-" + short_hash(f"size:{path}"), "kind": "size",
                               "severity": "bad" if lines > 2 * SIZE_LIMIT else "warn",
                               "title": f"Duży plik {path.rsplit('/', 1)[-1]}",
                               "detail": f"{lines} linii kodu bez pustych i komentarzy (limit {SIZE_LIMIT}).",
                               "buildingIds": ids(path), "file": path, "line": None, "function": None,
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
                           "buildingIds": ids(*comp), "file": comp[0], "line": None, "function": None,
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
                           "buildingIds": ids(wp), "file": wp, "line": None, "function": None,
                           "value": len(names), "limit": 0})
        for a in sorted(imports_all):
            for b in sorted(imports_all[a]):
                if city_of.get(a) != city_of.get(b):
                    smells.append({"id": "m-" + short_hash(f"coupling:{a}>{b}"), "kind": "coupling",
                                   "severity": "warn", "title": "Import między miastami",
                                   "detail": f"{a} importuje {b} z miasta {city_of.get(b)}.",
                                   "buildingIds": ids(a, b), "file": a, "line": None, "function": None,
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


def _sccs(graph: dict[str, set[str]]) -> list[list[str]]:
    """Tarjan's strongly connected components (iterative)."""
    index, low, on, stack, out = {}, {}, set(), [], []
    counter = [0]
    for root in sorted(graph):
        if root in index:
            continue
        work = [(root, iter(sorted(graph.get(root, ()))))]
        index[root] = low[root] = counter[0]
        counter[0] += 1
        stack.append(root)
        on.add(root)
        while work:
            v, it = work[-1]
            nxt = next(it, None)
            if nxt is not None:
                if nxt not in graph:
                    continue
                if nxt not in index:
                    index[nxt] = low[nxt] = counter[0]
                    counter[0] += 1
                    stack.append(nxt)
                    on.add(nxt)
                    work.append((nxt, iter(sorted(graph.get(nxt, ())))))
                elif nxt in on:
                    low[v] = min(low[v], index[nxt])
                continue
            work.pop()
            if work:
                low[work[-1][0]] = min(low[work[-1][0]], low[v])
            if low[v] == index[v]:
                comp = []
                while True:
                    w = stack.pop()
                    on.discard(w)
                    comp.append(w)
                    if w == v:
                        break
                out.append(comp)
    return out


class _Router:
    """Route polylines. Inside a city a route walks a grid around building footprints to the ring road between the
    wall and the areas (lanes between areas cost less than streets between buildings), then follows the ring road; between cities it leaves through a point
    exactly on its own wall line, runs in the gap between cities (or along a corridor north of all cities when a
    third city stands between) and enters through the gate point exactly."""
    CELL = 0.5
    CLEAR = 0.2          # free margin around a footprint

    def __init__(self, cities: dict[str, "Rect"], footprints: dict[str, list]):
        self.cities = cities
        self.footprints = footprints
        self._grids: dict[str, tuple] = {}
        self._legs: dict[tuple, list] = {}

    # -- grid -------------------------------------------------------------------------------------------------------
    STREET_COST = 3      # a step on a lot (street between buildings) costs more than a step on a lane

    def _cells(self, r, rect, clear):
        c = self.CELL
        nx, nz = self._dims(r)
        i0 = max(0, int((rect.x - clear - r.x) / c))
        i1 = min(nx - 1, int((rect.x + rect.w + clear - r.x) / c))
        j0 = max(0, int((rect.z - clear - r.z) / c))
        j1 = min(nz - 1, int((rect.z + rect.d + clear - r.z) / c))
        for j in range(j0, j1 + 1):
            cz = r.z + (j + 0.5) * c
            if not (rect.z - clear < cz < rect.z + rect.d + clear):
                continue
            for i in range(i0, i1 + 1):
                cx = r.x + (i + 0.5) * c
                if rect.x - clear < cx < rect.x + rect.w + clear:
                    yield j * nx + i

    def _dims(self, r):
        return max(1, int(math.ceil(r.w / self.CELL))), max(1, int(math.ceil(r.d / self.CELL)))

    def _grid(self, city: str):
        g = self._grids.get(city)
        if g is not None:
            return g
        r = self.cities[city]
        c = self.CELL
        nx, nz = self._dims(r)
        cost = bytearray([1]) * (nx * nz)          # 0 = blocked
        for b in self.footprints.get(city, ()):
            for k in self._cells(r, b.lot, -0.01):
                cost[k] = self.STREET_COST
        for b in self.footprints.get(city, ()):
            for k in self._cells(r, Rect(b.x, b.z, b.w, b.d), self.CLEAR):
                cost[k] = 0
        dist = [-1] * (nx * nz)
        band = MARGIN * 0.75
        heap = []
        for j in range(nz):
            cz = r.z + (j + 0.5) * c
            edge_z = cz - r.z < band or r.z + r.d - cz < band
            for i in range(nx):
                k = j * nx + i
                if not cost[k]:
                    continue
                cx = r.x + (i + 0.5) * c
                if edge_z or cx - r.x < band or r.x + r.w - cx < band:
                    dist[k] = 0
                    heap.append((0, k))
        done = bytearray(nx * nz)
        while heap:
            d0, k = heapq.heappop(heap)
            if done[k]:
                continue
            done[k] = 1
            j, i = divmod(k, nx)
            for di, dj in _DIRS:
                ii, jj = i + di, j + dj
                if not (0 <= ii < nx and 0 <= jj < nz):
                    continue
                kk = jj * nx + ii
                if done[kk] or not cost[kk]:
                    continue
                nd = d0 + cost[k]                   # leaving cell k towards the ring costs k's price
                if dist[kk] < 0 or nd < dist[kk]:
                    dist[kk] = nd
                    heapq.heappush(heap, (nd, kk))
        g = (r, nx, nz, cost, dist)
        self._grids[city] = g
        return g

    def _leg(self, city: str, pb) -> list[tuple[float, float]]:
        """Building centre -> ring road centre line, around footprints, along lanes where it can."""
        key = (city, pb.path)
        if key in self._legs:
            return self._legs[key]
        r, nx, nz, cost, dist = self._grid(city)
        c = self.CELL
        center = (pb.x + pb.w / 2, pb.z + pb.d / 2)
        best = None                       # cheapest reachable cell just outside the footprint
        foot = Rect(pb.x, pb.z, pb.w, pb.d)
        for k in self._cells(r, foot, self.CLEAR + c):
            if dist[k] < 0 or not cost[k]:
                continue
            j, i = divmod(k, nx)
            key2 = (dist[k], abs(r.z + (j + 0.5) * c - center[1]) + abs(r.x + (i + 0.5) * c - center[0]), k)
            if best is None or key2 < best:
                best = key2
        pts = [center]
        if best is not None:
            j, i = divmod(best[2], nx)
            cells = [(i, j)]
            prev = None
            for _ in range(nx * nz):
                k = j * nx + i
                if dist[k] <= 0:
                    break
                opts = []
                for di, dj in _DIRS:
                    ii, jj = i + di, j + dj
                    if not (0 <= ii < nx and 0 <= jj < nz):
                        continue
                    kk = jj * nx + ii
                    if cost[kk] and dist[kk] >= 0 and dist[kk] + cost[kk] == dist[k]:
                        opts.append((0 if (di, dj) == prev else 1, di, dj))
                if not opts:
                    break
                _, di, dj = min(opts)
                prev = (di, dj)
                i, j = i + di, j + dj
                cells.append((i, j))
            # first cell: leave the footprint straight from the centre along one axis
            fi, fj = cells[0]
            fx, fz = r.x + (fi + 0.5) * c, r.z + (fj + 0.5) * c
            if abs(fx - center[0]) < abs(fz - center[1]):
                pts.append((center[0], fz))
            else:
                pts.append((fx, center[1]))
            pts += [(r.x + (i + 0.5) * c, r.z + (j + 0.5) * c) for i, j in cells]
            pts.append(self._on_ring(city, pts[-1]))
        else:
            pts.append(self._on_ring(city, center))
        pts = _simplify(pts)
        self._legs[key] = pts
        return pts

    # -- ring road ----------------------------------------------------------------------------------------------------
    def _ring(self, city: str):
        r = self.cities[city]
        h = MARGIN / 2
        return r.x + h, r.z + h, r.x + r.w - h, r.z + r.d - h

    def _on_ring(self, city: str, p):
        x0, z0, x1, z1 = self._ring(city)
        x = min(max(p[0], x0), x1)
        z = min(max(p[1], z0), z1)
        cands = [(abs(p[0] - x0), (x0, z)), (abs(p[0] - x1), (x1, z)), (abs(p[1] - z0), (x, z0)),
                 (abs(p[1] - z1), (x, z1))]
        return min(cands)[1]

    def _ring_path(self, city: str, a, b) -> list[tuple[float, float]]:
        x0, z0, x1, z1 = self._ring(city)
        W, D = x1 - x0, z1 - z0
        P = 2 * (W + D)

        def t(p):
            x, z = p
            if abs(z - z0) < 1e-6:
                return x - x0
            if abs(x - x1) < 1e-6:
                return W + (z - z0)
            if abs(z - z1) < 1e-6:
                return W + D + (x1 - x)
            return 2 * W + D + (z1 - z)

        corners = [(0.0, (x0, z0)), (W, (x1, z0)), (W + D, (x1, z1)), (2 * W + D, (x0, z1))]
        ta, tb = t(a), t(b)
        fwd = (tb - ta) % P
        if fwd <= P - fwd:
            mids = sorted(((ct - ta) % P, cp) for ct, cp in corners if 0 < (ct - ta) % P < fwd)
        else:
            back = P - fwd
            mids = sorted(((ta - ct) % P, cp) for ct, cp in corners if 0 < (ta - ct) % P < back)
        return [a] + [cp for _, cp in mids] + [b]

    # -- full route -----------------------------------------------------------------------------------------------------
    def route(self, src, dst, gate, src_city, dst_city) -> list[list[float]]:
        A, B = self.cities[src_city], self.cities[dst_city]
        gx, gz, side = gate["x"], gate["z"], gate["side"]
        h = MARGIN / 2
        g_out, g_in = {"E": ((gx + 4, gz), (gx - h, gz)), "W": ((gx - 4, gz), (gx + h, gz)),
                       "S": ((gx, gz + 4), (gx, gz - h))}.get(side, ((gx, gz - 4), (gx, gz + h)))
        head = self._leg(src_city, src)
        tail = list(reversed(self._leg(dst_city, dst)))
        if src_city == dst_city:
            pts = head + self._ring_path(src_city, head[-1], g_in)[1:] + [(gx, gz)] + \
                self._ring_path(dst_city, g_in, tail[0])
            return [_r2(p) for p in _dedupe(pts + tail[1:])]
        east = (B.x + B.w / 2) > (A.x + A.w / 2)
        wall_x = A.x + A.w if east else A.x
        out_x = wall_x + 4 if east else wall_x - 4
        lo, hi = sorted((A.x + A.w, B.x)) if east else sorted((B.x + B.w, A.x))
        between = any(c.x < hi and c.x + c.w > lo for n, c in self.cities.items() if n not in (src_city, dst_city))
        facing = (side == "W" and east) or (side == "E" and not east)
        north = min(c.z for c in self.cities.values()) - CITY_GAP / 4
        x0, z0, x1, z1 = self._ring(src_city)
        zq = min(max(g_out[1] if (facing and not between) else z0, z0), z1)
        ring_exit = (x1 if east else x0, zq)
        out = self._ring_path(src_city, head[-1], ring_exit)[1:] + [(wall_x, zq), (out_x, zq)]
        mid_x = (lo + hi) / 2
        if facing and not between:
            corridor = [(mid_x, zq), (mid_x, g_out[1])]
        else:
            cx = mid_x if not between else out_x
            corridor = [(cx, zq), (cx, north), (g_out[0], north)]
        inside = [g_out, (gx, gz)] + self._ring_path(dst_city, g_in, tail[0])
        return [_r2(p) for p in _dedupe(head + out + corridor + inside + tail[1:])]


_DIRS = ((1, 0), (-1, 0), (0, 1), (0, -1))


def _r2(p):
    return [round(p[0], 2), round(p[1], 2)]


def _simplify(pts):
    """Drop repeated points and middle points of straight runs."""
    out = []
    for p in _dedupe(pts):
        while len(out) >= 2:
            (ax, az), (bx, bz) = out[-2], out[-1]
            if abs((bx - ax) * (p[1] - az) - (bz - az) * (p[0] - ax)) < 1e-6 and \
                    (bx - ax) * (p[0] - bx) + (bz - az) * (p[1] - bz) >= 0:
                out.pop()
            else:
                break
        out.append(p)
    return out


def _dedupe(pts):
    out = []
    for p in pts:
        if not out or abs(out[-1][0] - p[0]) > 1e-6 or abs(out[-1][1] - p[1]) > 1e-6:
            out.append(p)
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
