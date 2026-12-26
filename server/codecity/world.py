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
from .config import Project
from .gitrepo import GitRepo, TreeEntry
from .layout import (CITY_GAP, LOT, MARGIN, Layout, LayoutResult, building_id, height_for, short_hash)
from .store import Store

CC_LIMIT = 10
SIZE_LIMIT = 400
_STDLIB = set(getattr(sys, "stdlib_module_names", ()))
_TOWER = re.compile(r"^(config|settings|security|auth|database|db|deps|dependencies|middleware|limiter|logging|"
                    r"telemetry|env|constants|roles|permissions|session|errors|exceptions|routing|router|routes|"
                    r"store|http|client)\b", re.I)
_HALL_PY = ("main.py", "app.py", "server.py", "__main__.py", "asgi.py", "wsgi.py", "manage.py")
_HALL_TS = ("main.tsx", "main.ts", "index.tsx", "index.ts", "App.tsx", "app.tsx", "main.js", "index.js")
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


class WorldBuilder:
    def __init__(self, scan: Scan, store: Store):
        self.scan = scan
        self.store = store
        self.p = scan.project

    def build(self) -> BuiltWorld:
        sc, p = self.scan, self.p
        files = sc.files
        comps = {c.name: c for c in p.components}
        # ---- layout
        cities_files = [(c.name, c.path, [(path, f.get("lines", 0)) for path, f in files.items()
                                          if f["component"] == c.name]) for c in p.components]
        layout = Layout(self.store, p.key)
        lay: LayoutResult = layout.place(cities_files, [(d.city, d.name, d.match) for d in p.districts])
        bid = {path: building_id(path) for path in files}
        city_of = {path: f["component"] for path, f in files.items()}

        # ---- imports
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
        imports_out: dict[str, set[str]] = {x: set() for x in files}
        strong_out: dict[str, set[str]] = {x: set() for x in files}
        py_symbols: dict[str, dict[str, str]] = {}     # file -> local alias -> target file (for router includes)

        def file_imports(path, facts):
            out = []
            if "py" in facts:
                aliases = {}
                for imp in facts["py"]["imports"]:
                    targets = pyidx.resolve(path, imp)
                    for t, _names in targets:
                        out.append((t, imp.get("typing", False)))
                    if imp.get("names"):
                        for n, alias in imp["names"]:
                            f = pyidx.resolve(path, {**imp, "names": [[n, alias]]})
                            if f:
                                aliases[alias] = f[0][0] if not f[0][1] else f[0][0]
                    else:
                        if targets:
                            aliases[imp.get("alias") or imp["module"]] = targets[0][0]
                py_symbols[path] = aliases
            elif "ts" in facts:
                for imp in facts["ts"]["imports"]:
                    t = tsidx.resolve(path, imp["spec"])
                    if t:
                        out.append((t, bool(imp.get("type"))))
            return out

        for path, facts in files.items():
            for t, type_only in file_imports(path, facts):
                if t in files and t != path:
                    imports_out[path].add(t)
                    if not type_only:
                        strong_out[path].add(t)
        imports_in: dict[str, set[str]] = {x: set() for x in files}
        for a, outs in imports_out.items():
            for b in outs:
                imports_in[b].add(a)

        # ---- tests -> hasTests
        tested: set[str] = set()
        stems: dict[str, list[str]] = {}
        for path in files:
            stems.setdefault(_stem(path), []).append(path)
        for tpath, facts in sc.tests.items():
            for t, _lazy in file_imports(tpath, facts):
                if t in files:
                    tested.add(t)
            st = _stem(tpath)
            for cand in stems.get(st, []):
                tested.add(cand)
        city_has_tests = {city_of[t] for t in tested}

        # ---- python classes: entities and schemas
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
        entities, schemas = [], []
        ent_by_name: dict[str, dict] = {}
        ent_by_table: dict[str, dict] = {}
        for path, cls in classes:
            is_entity = bool(cls.get("table")) or cls.get("kwargs", {}).get("table") == "True"
            if is_entity:
                e = {"id": "n-" + short_hash(path + ":" + cls["name"]), "name": cls["name"], "buildingId": bid[path],
                     "fields": [{"name": x["name"], "type": x.get("type") or "?", "pk": bool(x.get("pk")),
                                 "fk": x.get("fk")} for x in cls["fields"]],
                     "writers": set(), "readers": set(), "_path": path, "_table": cls.get("table")}
                entities.append(e)
                ent_by_name.setdefault(cls["name"], e)
                if cls.get("table") and cls["table"] != "?":
                    ent_by_table.setdefault(cls["table"], e)
            elif cls["name"] in schema_names and cls["name"] not in _SCHEMA_ROOTS:
                schemas.append({"id": "sc-" + short_hash(path + ":" + cls["name"]), "name": cls["name"],
                                "buildingId": bid[path], "_path": path,
                                "fields": [{"name": x["name"], "type": x.get("type") or "?",
                                            "optional": bool(x.get("optional"))} for x in cls["fields"]]})
        # SQL tables (CREATE TABLE in string literals) when no ORM class maps the table
        sql_tables: dict[str, dict] = {}
        for path in sorted(files):
            for t in (files[path].get("py") or {}).get("sql_tables", []):
                if t["name"] in ent_by_table:
                    continue
                cur = sql_tables.get(t["name"])
                if cur is None:
                    if t.get("altered"):
                        sql_tables[t["name"]] = {"path": None, "fields": list(t["fields"])}
                    else:
                        sql_tables[t["name"]] = {"path": path, "fields": list(t["fields"])}
                else:
                    if cur["path"] is None and not t.get("altered"):
                        cur["path"] = path
                        cur["fields"] = list(t["fields"]) + cur["fields"]
                    else:
                        names = {x["name"] for x in cur["fields"]}
                        cur["fields"] += [x for x in t["fields"] if x["name"] not in names]
        for name, t in sorted(sql_tables.items()):
            if t["path"] is None:
                continue
            e = {"id": "n-" + short_hash(t["path"] + ":" + name), "name": name, "buildingId": bid[t["path"]],
                 "fields": [{"name": x["name"], "type": x.get("type") or "?", "pk": bool(x.get("pk")),
                             "fk": x.get("fk")} for x in t["fields"]],
                 "writers": set(), "readers": set(), "_path": t["path"], "_table": name}
            entities.append(e)
            ent_by_table.setdefault(name, e)
        # writers / readers
        for path, f in files.items():
            py = f.get("py")
            if not py:
                continue
            refs = [ent_by_name[n] for n in py.get("names", []) if n in ent_by_name]
            for e in refs:
                if e["_path"] == path:
                    continue
                (e["writers"] if py.get("writes_orm") else e["readers"]).add(bid[path])
            for t in py.get("sql_writes", []):
                if t in ent_by_table:
                    ent_by_table[t]["writers"].add(bid[path])
            for t in py.get("sql_reads", []):
                if t in ent_by_table and bid[path] not in ent_by_table[t]["writers"]:
                    ent_by_table[t]["readers"].add(bid[path])
        for e in entities:
            e["readers"] -= e["writers"]
        # TS schemas (exported interfaces / object types)
        ts_schema_by_name: dict[str, list[dict]] = {}
        for path, f in files.items():
            for t in (f.get("ts") or {}).get("types", []):
                s = {"id": "sc-" + short_hash(path + ":" + t["name"]), "name": t["name"], "buildingId": bid[path],
                     "_path": path, "fields": t["fields"]}
                schemas.append(s)
                ts_schema_by_name.setdefault(t["name"], []).append(s)
        py_schema_by_name: dict[str, list[dict]] = {}
        for s in schemas:
            if s["_path"].endswith(".py"):
                py_schema_by_name.setdefault(s["name"], []).append(s)

        # ---- endpoints
        endpoints = self._endpoints(files, py_symbols, py_schema_by_name)
        # ---- frontend calls -> endpoints
        api_prefix = _common_prefix([e["_segs"] for e in endpoints])
        routes_raw = self._match_calls(files, endpoints, api_prefix, ts_schema_by_name, imports_out)

        # ---- kinds
        ent_files = {e["_path"] for e in entities}
        route_files = {e["_path"] for e in endpoints}
        kinds = {}
        for path, f in files.items():
            comp = comps[f["component"]]
            name = path.rsplit("/", 1)[-1]
            if path in ent_files:
                k = "granary"
            elif path in route_files:
                k = "gatehouse"
            elif _TOWER.match(name) or (f.get("py") or {}).get("main"):
                k = "tower"
            elif comp.role == "backend":
                k = "workshop"
            elif comp.role == "frontend":
                k = "stall"
            else:
                k = "house"
            kinds[path] = k
        for c in p.components:
            cands = [x for x in files if city_of[x] == c.name and kinds[x] not in ("granary", "gatehouse") and
                     (x.rsplit("/", 1)[-1] in _HALL_PY + _HALL_TS or (files[x].get("ts") or {}).get("main"))]
            if cands:
                order = _HALL_PY + _HALL_TS

                def rank(x):
                    nm = x.rsplit("/", 1)[-1]
                    return (x.count("/"), order.index(nm) if nm in order else 99, x)
                kinds[min(cands, key=rank)] = "hall"

        # ---- smells
        smells, flags = self._smells(files, bid, city_of, strong_out, imports_out, kinds, entities)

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
            g = gate_groups[r["gateId"]]
            g["_callers"].add(r["_from_city"])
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
        buildings = []
        details = {}
        path_by_id = {}
        for path in sorted(files):
            f = files[path]
            pb = lay.buildings.get(path)
            if pb is None:
                continue
            funcs = f.get("functions") or []
            b = {"id": pb.id, "cityId": pb.city_id, "districtId": pb.district_id, "path": path,
                 "name": path.rsplit("/", 1)[-1], "kind": kinds[path], "x": pb.x, "z": pb.z, "w": pb.w, "d": pb.d,
                 "h": height_for(len(funcs)), "nloc": f.get("nloc", 0), "functions": len(funcs),
                 "maxCc": max((x["cc"] for x in funcs), default=0), "churn": sc.churn.get(path, 0),
                 "hasTests": (path in tested) if f["component"] in city_has_tests else None,
                 "flags": sorted(flags.get(path, set()))}
            buildings.append(b)
            path_by_id[pb.id] = path
            details[pb.id] = dict(b, functions=funcs,
                                  importsOut=sorted(bid[x] for x in imports_out[path]),
                                  importsIn=sorted(bid[x] for x in imports_in[path]),
                                  entities=[e["id"] for e in entities if e["_path"] == path],
                                  schemas=[s["id"] for s in schemas if s["_path"] == path],
                                  endpoints=[e["id"] for e in endpoints if e["_path"] == path],
                                  lines=f.get("lines", 0))
        placed_ids = set(path_by_id)
        lots = {path: pb for path, pb in lay.buildings.items()}

        # ---- roads (imports)
        roads = []
        for a in sorted(imports_out):
            for b2 in sorted(imports_out[a]):
                if bid[a] not in placed_ids or bid[b2] not in placed_ids:
                    continue
                pa, pb2 = lots[a], lots[b2]
                scope = "district" if pa.district_id == pb2.district_id else (
                    "city" if pa.city_id == pb2.city_id else "cross-city")
                roads.append({"id": "rd-" + short_hash(a + ">" + b2), "from": bid[a], "to": bid[b2], "scope": scope})

        # ---- routes with polylines
        routes = []
        for r in routes_raw:
            g = gate_by_id.get(r["gateId"])
            src_path, dst_path = path_by_id.get(r["fromBuildingId"]), path_by_id.get(r["toBuildingId"])
            if g is None or src_path is None or dst_path is None:
                continue
            pts = _route_points(lots[src_path], lots[dst_path], g, city_rects, city_of[src_path], city_of[dst_path])
            routes.append({"id": r["id"], "fromBuildingId": r["fromBuildingId"], "gateId": r["gateId"],
                           "endpointId": r["endpointId"], "toBuildingId": r["toBuildingId"], "points": pts,
                           "cargo": r["cargo"]})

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
        live_cities = {c.name for c in p.components}
        districts_out = [{"id": d.id, "cityId": "c-" + d.city, "name": d.name, "rect": d.rect.as_dict()}
                         for d in lay.districts.values() if d.city in live_cities]
        xs = [c["rect"]["x"] for c in cities_out] + [c["rect"]["x"] + c["rect"]["w"] for c in cities_out]
        zs = [c["rect"]["z"] for c in cities_out] + [c["rect"]["z"] + c["rect"]["d"] for c in cities_out]
        for g in gates_out:
            xs.append(g["x"])
            zs.append(g["z"])
        pad = 30.0
        bounds = {"minX": min(xs, default=0) - pad, "minZ": min(zs, default=0) - pad,
                  "maxX": max(xs, default=0) + pad, "maxZ": max(zs, default=0) + pad}
        ent_out = [{"id": e["id"], "name": e["name"], "buildingId": e["buildingId"], "fields": e["fields"],
                    "writers": sorted(e["writers"]), "readers": sorted(e["readers"])} for e in entities]
        schemas_out = [{"id": s["id"], "name": s["name"], "buildingId": s["buildingId"], "fields": s["fields"]}
                       for s in schemas]
        all_funcs = [x for f in files.values() for x in (f.get("functions") or [])]
        world = {
            "project": {"key": p.key, "name": p.name, "ref": p.ref, "sha": sc.sha,
                        "scannedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(sc.scanned_at))},
            "bounds": bounds, "cities": cities_out, "districts": districts_out, "buildings": buildings,
            "gates": gates_out, "entities": ent_out, "schemas": schemas_out, "roads": roads, "routes": routes,
            "smells": smells,
            "stats": {"files": len(buildings), "nloc": sum(b["nloc"] for b in buildings), "functions": len(all_funcs),
                      "endpoints": sum(len(g["endpoints"]) for g in gates_out), "entities": len(ent_out),
                      "routes": len(routes), "overCc": sum(1 for x in all_funcs if x["cc"] > CC_LIMIT)},
        }
        raw = json.dumps(world, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        return BuiltWorld(world, details, raw, gzip.compress(raw, 6), path_by_id, {v: k for k, v in path_by_id.items()},
                          smells, gates_out)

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
            same = [c for c in cands if c["_path"] == path]
            if same:
                return same[0]["id"]
            target = aliases.get(n)
            imp = [c for c in cands if c["_path"] == target]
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
                               "_from_city": f["component"], "_line": call["line"]})
        return routes

    # ---------------------------------------------------------------------------------------------------- smells
    def _smells(self, files, bid, city_of, strong_out, imports_out, kinds, entities):
        smells, flags = [], {}

        def flag(path, f):
            flags.setdefault(path, set()).add(f)

        for path in sorted(files):
            f = files[path]
            for fn in f.get("functions") or []:
                if fn["cc"] > CC_LIMIT:
                    flag(path, "overCc")
                    smells.append({"id": "m-" + short_hash(f"cc:{path}:{fn['name']}:{fn['line']}"),
                                   "kind": "complexity", "severity": "bad" if fn["cc"] > 2 * CC_LIMIT else "warn",
                                   "title": f"Złożona funkcja {fn['name']}",
                                   "detail": f"Złożoność cyklomatyczna {fn['cc']} (limit {CC_LIMIT}).",
                                   "buildingIds": [bid[path]], "file": path, "line": fn["line"],
                                   "function": fn["name"], "value": fn["cc"], "limit": CC_LIMIT})
            lines = f.get("nloc", 0)
            if lines >= SIZE_LIMIT and f.get("lang") in ("py", "ts"):
                flag(path, "big")
                smells.append({"id": "m-" + short_hash(f"size:{path}"), "kind": "size",
                               "severity": "bad" if lines > 2 * SIZE_LIMIT else "warn",
                               "title": f"Duży plik {path.rsplit('/', 1)[-1]}",
                               "detail": f"{lines} linii kodu bez pustych i komentarzy (limit {SIZE_LIMIT}).", "buildingIds": [bid[path]],
                               "file": path, "line": None, "function": None, "value": lines, "limit": SIZE_LIMIT})
        for comp in _sccs(strong_out):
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
                           "buildingIds": [bid[x] for x in comp], "file": comp[0], "line": None, "function": None,
                           "value": len(comp), "limit": 1})
        path_of = {bid[p]: p for p in files}
        written: dict[str, list[str]] = {}
        for e in entities:
            for w in e["writers"]:
                wp = path_of.get(w)
                if wp and kinds.get(wp) == "gatehouse":
                    written.setdefault(wp, []).append(e["name"])
        for wp, names in sorted(written.items()):
            flag(wp, "layer")
            names = sorted(set(names))
            smells.append({"id": "m-" + short_hash(f"layer:{wp}"), "kind": "layer", "severity": "warn",
                           "title": "Brama zapisuje encje bezpośrednio",
                           "detail": "Plik z endpointami zapisuje do bazy z pominięciem warstwy usług: " +
                                     ", ".join(names[:10]),
                           "buildingIds": [bid[wp]], "file": wp, "line": None, "function": None,
                           "value": len(names), "limit": 0})
        for a in sorted(imports_out):
            for b in sorted(imports_out[a]):
                if city_of.get(a) != city_of.get(b):
                    smells.append({"id": "m-" + short_hash(f"coupling:{a}>{b}"), "kind": "coupling",
                                   "severity": "warn", "title": "Import między miastami",
                                   "detail": f"{a} importuje {b} z miasta {city_of.get(b)}.",
                                   "buildingIds": [bid[a], bid[b]], "file": a, "line": None, "function": None,
                                   "value": 1, "limit": 0})
        return smells, flags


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


def _route_points(src, dst, gate, cities, src_city, dst_city) -> list[list[float]]:
    """Ground polyline: caller -> street -> own wall -> road -> gate -> street -> handler."""
    def r2(p):
        return [round(p[0], 2), round(p[1], 2)]

    bc = (src.x + src.w / 2, src.z + src.d / 2)
    hc = (dst.x + dst.w / 2, dst.z + dst.d / 2)
    s_street = src.lot.z + LOT
    h_street = dst.lot.z + LOT
    A, B = cities[src_city].rect, cities[dst_city].rect
    gx, gz, side = gate["x"], gate["z"], gate["side"]
    if side == "E":
        g_out, g_in = (gx + 4, gz), (gx - MARGIN / 2, gz)
    elif side == "W":
        g_out, g_in = (gx - 4, gz), (gx + MARGIN / 2, gz)
    else:
        g_out, g_in = (gx, gz - 4), (gx, gz + MARGIN / 2)
    tail = [g_out, (gx, gz), g_in, (g_in[0], h_street), (hc[0], h_street), hc]
    if src_city == dst_city:
        pts = [bc, (bc[0], s_street), (g_in[0], s_street)] + tail[2:]
        return [r2(p) for p in _dedupe(pts)]
    east = (B.x + B.w / 2) > (A.x + A.w / 2)
    wall_x = A.x + A.w if east else A.x
    out_x = wall_x + 4 if east else wall_x - 4
    head = [bc, (bc[0], s_street), (wall_x, s_street), (out_x, s_street)]
    lo, hi = sorted((A.x + A.w, B.x)) if east else sorted((B.x + B.w, A.x))
    between = any(c.rect.x < hi and c.rect.x + c.rect.w > lo and c.name not in (src_city, dst_city)
                  for c in cities.values())
    facing = (side == "W" and east) or (side == "E" and not east)
    north = min(c.rect.z for c in cities.values()) - CITY_GAP / 4
    mid_x = (lo + hi) / 2
    if facing and not between:
        corridor = [(mid_x, s_street), (mid_x, g_out[1])]
    else:
        cx = mid_x if not between else out_x
        corridor = [(cx, s_street), (cx, north), (g_out[0], north)]
    return [r2(p) for p in _dedupe(head + corridor + tail)]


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
