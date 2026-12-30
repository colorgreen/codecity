"""The town after a refactor proposal (docs/contract.md, "The town after a pull request (refactor proposals)").

A scenario's `refactor: {moves, adds, deletes, rewires, note}` is validated against the scan (`validate`), turned into
the PR's changes (`changes`) and into the world after the PR (`AfterWorlds.get`):

- Files. The analysed files of the scanned ref with the refactor applied: a moved file keeps its facts (content,
  metrics, shapes, endpoints, resource uses) under the new path; an added file has only its line count, its kind (or
  the one its path gives) and its imports; a deleted file is gone.
- Imports. Not parsed again: the imports the current world resolved are remapped (a target that moved follows it, a
  deleted one is dropped), then the rewires drop and add single imports and the added files bring theirs. The
  `py_symbols` of the router includes are remapped the same way.
- Identity. Ids of what a file defines (shapes, endpoints, gates) are made from its old path (`RefactorInput.alias`),
  so a moved router keeps its gate, the gate its bridge and the bridge its place; a moved router keeps the full
  prefix it had (`prefixes`), whoever includes it now. A moved file keeps its kind.
- Geography. The project's persisted geography is copied into an in-memory store and the same world builder runs on
  it, so everything that exists keeps its place (and nothing is written): a new directory becomes a new estate
  placed by the usual rules for a new area, a moved building gets a lot in its new area, its old lot stays empty.
  A split (`splits`: new sub-directories of an estate fed only by its own buildings) is laid out inside that estate
  (`Layout._split_area`); what the planner could not do as asked comes in `project.warnings`.
- Cache. Per project: the current world's content stamp and the refactor's content (a few kept). The build starts from
  a copy of the current world's coast fields and avenue plans (`BuiltWorld.geo`), so unchanged islands are reused.

The plan of such a turn (`plan`) is told in terms of the town after: the imports of both worlds are aggregated over
the after-world's areas (a building of the current world that is not there any more counts in the deepest
after-world area holding its old directory), endpoints are compared by method and full path, resource uses by
resource and file (`plan_inputs`), and everything is drawn on the after-world's network. `contexts` lists the
estates whose boundary differs.
"""
from __future__ import annotations

import hashlib
import json
import posixpath
import threading
from dataclasses import dataclass, field, replace

from . import analysis
from .config import BUILDING_KINDS
from .gitrepo import Change
from .store import Store
from .world import BuiltWorld, Scan, WorldBuilder, _component_of, is_test_path

GEO_TABLES = ("islands", "areas", "lots", "placements", "bridges", "bridge_gates", "resources", "parked_lots",
              "layout_meta")
MAX_CONTEXTS = 8
KEEP = 6                     # after-worlds kept in memory


class RefactorError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


@dataclass
class Refactor:
    moves: list[tuple[str, str]]
    adds: list[dict]
    deletes: list[str]
    rewires: list[dict]
    note: str | None
    key: str                                     # content hash (cache key)


@dataclass
class RefactorInput:
    """What the world builder needs to build the town after (see WorldBuilder.refactor)."""
    imports: dict[str, list[tuple[str, bool, set | None]]]
    py_symbols: dict[str, dict[str, str]]
    prefixes: dict[tuple[str, str], str]         # (new file, router variable) -> full prefix it had
    alias: dict[str, str]                        # new path -> old path (ids of shapes, endpoints, gates)
    kinds: dict[str, str] = field(default_factory=dict)
    anchors: dict[str, tuple[float, float]] = field(default_factory=dict)   # new directory -> its gate's bridgehead
    splits: dict[str, list[str]] = field(default_factory=dict)   # estate directory -> its new sub-directories (`splits`)


def _bad(msg: str) -> RefactorError:
    return RefactorError(400, "bad_refactor", msg)


def parse(raw) -> Refactor:
    """The scenario's `refactor` object checked for shape (paths are checked against the scan by `validate`)."""
    if not isinstance(raw, dict):
        raise _bad("Pole refactor scenariusza musi być obiektem {moves, adds, deletes, rewires, note}.")

    def path(v, what):
        if not isinstance(v, str) or not v.strip() or v.startswith("/") or ".." in v.split("/"):
            raise _bad(f"{what}: oczekiwano ścieżki pliku w repozytorium, jest {json.dumps(v, ensure_ascii=False)}.")
        return v.strip()

    def lst(name):
        v = raw.get(name) or []
        if not isinstance(v, list):
            raise _bad(f"Pole refactor.{name} musi być listą.")
        return v

    moves = []
    for m in lst("moves"):
        if not isinstance(m, dict):
            raise _bad("Każde przeniesienie (refactor.moves) to obiekt {from, to}.")
        moves.append((path(m.get("from"), "refactor.moves.from"), path(m.get("to"), "refactor.moves.to")))
    adds = []
    for a in lst("adds"):
        if not isinstance(a, dict):
            raise _bad("Każdy nowy plik (refactor.adds) to obiekt {path, nloc, kind, imports}.")
        p = path(a.get("path"), "refactor.adds.path")
        n = a.get("nloc", 0)
        if not isinstance(n, int) or isinstance(n, bool) or n < 0:
            raise _bad(f"Nowy plik {p}: nloc musi być nieujemną liczbą całkowitą.")
        kind = a.get("kind")
        if kind is not None and kind not in BUILDING_KINDS:
            raise _bad(f"Nowy plik {p}: nieznany rodzaj budynku {json.dumps(kind, ensure_ascii=False)}.")
        imps = a.get("imports") or []
        if not isinstance(imps, list):
            raise _bad(f"Nowy plik {p}: imports musi być listą ścieżek.")
        adds.append({"path": p, "nloc": n, "kind": kind,
                     "imports": [path(x, f"refactor.adds[{p}].imports") for x in imps]})
    deletes = [path(d, "refactor.deletes") for d in lst("deletes")]
    rewires = []
    for r in lst("rewires"):
        if not isinstance(r, dict):
            raise _bad("Każda zmiana importu (refactor.rewires) to obiekt {file, drop, add}.")
        f = path(r.get("file"), "refactor.rewires.file")
        drop = path(r["drop"], f"refactor.rewires[{f}].drop") if r.get("drop") is not None else None
        add = path(r["add"], f"refactor.rewires[{f}].add") if r.get("add") is not None else None
        if drop is None and add is None:
            raise _bad(f"Zmiana importów pliku {f} nie ma ani drop, ani add.")
        rewires.append({"file": f, "drop": drop, "add": add})
    note = raw.get("note") if isinstance(raw.get("note"), str) else None
    key = hashlib.sha1(json.dumps([moves, adds, deletes, rewires], sort_keys=True).encode()).hexdigest()[:12]
    return Refactor(moves, adds, deletes, rewires, note, key)


def validate(rf: Refactor, sc: Scan) -> None:
    """Paths of the refactor against the scanned ref; raises RefactorError with a Polish message."""
    known = set(sc.files) | set(sc.tests) | set(sc.sats)
    tracked = set(sc.tracked)
    project = sc.project
    seen_from, seen_to = set(), set()
    for a, b in rf.moves:
        if a not in known:
            if a in tracked:
                raise _bad(f"Nie można przenieść {a}: to nie jest plik kodu, który miasto zna (budynek albo test).")
            raise _bad(f"Nie można przenieść {a}: nie ma takiego pliku w repozytorium na tej wersji.")
        if a in seen_from:
            raise _bad(f"Plik {a} jest przenoszony dwa razy.")
        if b in seen_to:
            raise _bad(f"Dwa pliki są przenoszone do {b}.")
        if a == b:
            raise _bad(f"Przeniesienie {a} na to samo miejsce.")
        if _component_of(b, project) is None:
            raise _bad(f"Nie można przenieść {a} do {b}: ta ścieżka leży poza komponentami projektu.")
        seen_from.add(a)
        seen_to.add(b)
    gone = seen_from | set(rf.deletes)
    for a, b in rf.moves:
        if b in tracked and b not in gone:
            raise RefactorError(409, "refactor_conflict", f"Nie można przenieść {a} do {b}: ten plik już istnieje.")
    for d in rf.deletes:
        if d not in tracked:
            raise _bad(f"Nie można usunąć {d}: nie ma takiego pliku w repozytorium na tej wersji.")
        if d in seen_from:
            raise _bad(f"Plik {d} jest jednocześnie przenoszony i usuwany.")
    after = (known - gone) | seen_to
    added = set()
    for x in rf.adds:
        p = x["path"]
        if p in tracked and p not in gone or p in seen_to or p in added:
            raise RefactorError(409, "refactor_conflict", f"Nie można dodać {p}: ten plik już istnieje.")
        if _component_of(p, project) is None:
            raise _bad(f"Nie można dodać {p}: ta ścieżka leży poza komponentami projektu.")
        added.add(p)
    after |= added
    for x in rf.adds:
        for t in x["imports"]:
            if t not in after:
                raise _bad(f"Nowy plik {x['path']} importuje {t}, którego po zmianie nie ma.")
    for r in rf.rewires:
        if r["file"] not in after:
            raise _bad(f"Nie można zmienić importów pliku {r['file']}: po zmianie nie ma takiego pliku "
                       "(ścieżki w rewires podaje się po przeniesieniach).")
        for k in ("drop", "add"):
            if r[k] is not None and r[k] not in after:
                raise _bad(f"Zmiana importów pliku {r['file']}: {k} {r[k]} nie istnieje po zmianie.")


def changes(rf: Refactor) -> list[Change]:
    """The PR's changes derived from the refactor: renamed for moves, added, deleted, modified for rewired files."""
    out: list[Change] = []
    seen = set()
    for a, b in rf.moves:
        out.append(Change(b, "renamed", None, None, a))
        seen.add(b)
    for x in rf.adds:
        out.append(Change(x["path"], "added", x["nloc"], 0))
        seen.add(x["path"])
    for d in rf.deletes:
        out.append(Change(d, "deleted", None, None))
        seen.add(d)
    for r in rf.rewires:
        if r["file"] not in seen:
            out.append(Change(r["file"], "modified", 1 if r["add"] else 0, 1 if r["drop"] else 0))
            seen.add(r["file"])
    return out


# ------------------------------------------------------------------------------------------------- the town after
def after_input(rf: Refactor, sc: Scan, sem) -> tuple[Scan, RefactorInput]:
    """The scan after the refactor and the remapped imports, symbols, prefixes and identities."""
    mv = dict(rf.moves)
    gone = set(rf.deletes)

    def new(p):
        return mv.get(p, p)

    project = sc.project

    def remap(d: dict) -> dict:
        return {new(p): v for p, v in d.items() if p not in gone}

    files = {}
    for p, f in sc.files.items():
        if p in gone:
            continue
        comp = _component_of(new(p), project)
        files[new(p)] = dict(f, component=comp.name if comp else f["component"])
    tests, sats = remap(sc.tests), remap(sc.sats)
    for x in rf.adds:
        p = x["path"]
        comp = _component_of(p, project)
        facts = {"lines": x["nloc"], "nloc": x["nloc"], "functions": [], "metrics": "none",
                 "lang": analysis.lang_of(p), "blob": "", "size": 0}
        if is_test_path(p):
            tests[p] = facts
        else:
            files[p] = dict(facts, component=comp.name)
    imports: dict[str, list] = {}
    for p, lst in sem.resolved.items():
        if p in gone:
            continue
        imports[new(p)] = [(new(t), to, nm) for t, to, nm in lst if t not in gone]
    py_symbols = {new(p): {a: new(t) for a, t in al.items() if t not in gone}
                  for p, al in sem.py_symbols.items() if p not in gone}
    for x in rf.adds:
        imports[x["path"]] = [(t, False, None) for t in x["imports"]]
    for r in rf.rewires:
        cur = imports.setdefault(r["file"], [])
        if r["drop"]:
            cur[:] = [e for e in cur if e[0] != r["drop"]]
            al = py_symbols.get(r["file"])
            if al:
                py_symbols[r["file"]] = {a: t for a, t in al.items() if t != r["drop"]}
        if r["add"] and not any(e[0] == r["add"] for e in cur):
            cur.append((r["add"], False, None))
    prefixes = {(new(f), var): pre for (f, var), pre in sem.router_full.items() if f in mv}
    alias = {b: a for a, b in rf.moves}
    kinds = {new(p): k for p, k in sem.kinds.items() if p in mv}
    kinds.update({x["path"]: x["kind"] for x in rf.adds if x["kind"]})
    churn_sets = remap(sc.churn_sets)
    out = replace(sc, files=files, tests=tests, sats=sats, churn=remap(sc.churn), churn_sets=churn_sets,
                  tracked={**{new(p): b for p, b in sc.tracked.items() if p not in gone},
                           **{x["path"]: "" for x in rf.adds}})
    return out, RefactorInput(imports, py_symbols, prefixes, alias, kinds)


def anchors(rf: Refactor, built: BuiltWorld) -> dict[str, tuple[float, float]]:
    """Directory a gate's handler moves to -> where that gate stands in the current world (its bridgehead)."""
    mv = dict(rf.moves)
    out: dict[str, tuple[float, float]] = {}
    for g in sorted(built.world["gates"], key=lambda g: (g["bridgeId"] is None, g["id"])):
        path = built.paths.get(g["buildingId"])
        if path in mv:
            out.setdefault(posixpath.dirname(mv[path]), (g["x"], g["z"]))
    return out


def splits(rf: Refactor, sc: Scan, built: BuiltWorld) -> dict[str, list[str]]:
    """Estates the refactor splits: estate directory -> its new sub-directories, in the order the moves name them.
    A new directory (no file of the scan lies in it) is a new sub-estate of the deepest estate of the current world
    above it when every building moving into it stands directly in that estate today (its own files, not those of its
    sub-estates: a move between sub-estates is no split); an estate of a component root is never split this way. The world builder lays the new sub-estates out
    inside the estate (`Layout._split_area`)."""
    old_dirs = {posixpath.dirname(p) for p in sc.tracked}
    for d in list(old_dirs):
        while d:
            d = posixpath.dirname(d)
            old_dirs.add(d)
    roots = {c.path for c in sc.project.components}
    areas = [a for a in built.world["areas"] if a["path"] not in roots]
    area_of = {b["path"]: b["areaId"] for b in built.world["buildings"]}
    path_of_area = {a["id"]: a["path"] for a in built.world["areas"]}
    out: dict[str, list[str]] = {}
    bad: set[str] = set()
    for a, b in rf.moves:
        d = posixpath.dirname(b)
        top = None
        while d and d not in old_dirs:                    # the shallowest new directory above the target
            top, d = d, posixpath.dirname(d)
        if top is None or top in bad:
            continue
        hosts = [x for x in areas if top.startswith(x["path"] + "/")]
        if not hosts:
            bad.add(top)
            continue
        host = max(hosts, key=lambda x: len(x["path"]))["path"]
        src = path_of_area.get(area_of.get(a, ""), None)
        if src is None:
            continue                                       # a test or a satellite: not a building, no say
        if src != host:
            bad.add(top)
            continue
        lst = out.setdefault(host, [])
        if top not in lst:
            lst.append(top)
    return {h: [d for d in ds if d not in bad] for h, ds in sorted(out.items()) if any(d not in bad for d in ds)}


def copy_geography(store: Store, project: str) -> Store:
    """An in-memory store holding a copy of the project's persisted geography (the original is never written)."""
    mem = Store(":memory:")
    with store.lock:
        for t in GEO_TABLES:
            cols = [r[1] for r in store.conn.execute(f"PRAGMA table_info({t})")]
            mine = {r[1] for r in mem.conn.execute(f"PRAGMA table_info({t})")}
            cols = [c for c in cols if c in mine]
            rows = store.conn.execute(f"SELECT {', '.join(cols)} FROM {t} WHERE project=?", (project,)).fetchall()
            if rows:
                mem.conn.executemany(f"INSERT INTO {t} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                                     rows)
    return mem


class AfterWorlds:
    """Worlds after refactor proposals, built in memory and cached per (project, current world, refactor)."""

    def __init__(self, store: Store):
        self.store = store
        self._cache: dict[tuple, BuiltWorld] = {}
        self._lock = threading.Lock()
        self.timings: dict[tuple, float] = {}

    def forget(self, project_key: str) -> None:
        """Let go of the project's after-worlds (its world was swapped: they were built on the old one)."""
        with self._lock:
            for k in [k for k in self._cache if k[0] == project_key]:
                del self._cache[k]

    def get(self, project, built: BuiltWorld, sc: Scan, rf: Refactor) -> BuiltWorld:
        import time
        key = (project.key, sc.sha, built.stamp, rf.key)
        with self._lock:
            got = self._cache.get(key)
            if got is not None:
                return got
            t0 = time.time()
            validate(rf, sc)
            sc2, inp = after_input(rf, sc, built.sem)
            inp.anchors = anchors(rf, built)
            inp.splits = splits(rf, sc, built)
            # the islands the refactor leaves as they are keep their coast fields and avenue plans (a copy: the
            # current world's cache is not touched)
            geo = {k: dict(v) for k, v in (built.geo or {}).items() if isinstance(v, dict)}
            mem = copy_geography(self.store, project.key)
            try:
                after = WorldBuilder(sc2, mem, refactor=inp).build(geo)
            finally:
                mem.close()
            if len(self._cache) >= KEEP:
                self._cache.pop(next(iter(self._cache)))
            self._cache[key] = after
            self.timings[key] = time.time() - t0
            return after


# ----------------------------------------------------------------------------------------------------- the plan
def plan_inputs(before, after) -> dict:
    """Plan inputs (`planchanges.plan`) from the semantic passes of the current world and of the world after."""
    pb = {(a, t) for a, ts in before.imports_out.items() for t in ts}
    pa = {(a, t) for a, ts in after.imports_out.items() for t in ts}
    imports = [{"from": a, "to": t, "status": "added"} for a, t in sorted(pa - pb)] + \
              [{"from": a, "to": t, "status": "removed"} for a, t in sorted(pb - pa)]
    eb = {(e["method"], e["path"]): e for e in before.endpoints}
    ea = {(e["method"], e["path"]): e for e in after.endpoints}
    endpoints = []
    for k in sorted(set(eb) | set(ea)):
        b, a = eb.get(k), ea.get(k)
        if b and a:
            rq, rs = b["request"] != a["request"], b["response"] != a["response"]
            if rq or rs:
                endpoints.append({"status": "modified", "method": k[0], "path": k[1], "file": a["_path"],
                                  "gate": a["_gate"], "request": rq, "response": rs})
        else:
            e = a or b
            endpoints.append({"status": "added" if a else "removed", "method": k[0], "path": k[1],
                              "file": e["_path"], "gate": e["_gate"], "request": bool(e["request"]),
                              "response": bool(e["response"])})
    ub = {(r["id"], p): r for r in before.res_raw for p in r["users"]}
    ua = {(r["id"], p): r for r in after.res_raw for p in r["users"]}
    resources = [{"status": "added", "resourceId": rid, "kind": r["kind"], "name": r["name"], "file": p}
                 for (rid, p), r in sorted(ua.items()) if (rid, p) not in ub] + \
                [{"status": "removed", "resourceId": rid, "kind": r["kind"], "name": r["name"], "file": p}
                 for (rid, p), r in sorted(ub.items()) if (rid, p) not in ua]
    kinds = {p: k for p, k in after.kinds.items() if p not in before.kinds}
    return {"imports": imports, "endpoints": endpoints, "resources": resources, "kinds": kinds}


def plan(before: BuiltWorld, after: BuiltWorld, project, rf: Refactor, rules: list[dict],
         kinds: dict[str, str] | None = None) -> dict:
    """`Turn.plan` of a refactor, told in terms of the town after (docs/contract.md): both sides' imports are
    aggregated over the after-world's areas (`flows.build_flows`, deepest sibling areas); a building of the current
    world stands there under its path when it still exists, else (moved away, deleted) in the deepest after-world area
    holding its old directory, so a moved file counts where it was before and where it is after, and nothing lands
    on an ancestor of a new estate. Ids, flags, points and segments are the after-world's; endpoints and resource
    uses are compared as in `plan_inputs` and placed on the after-world; `note` is the refactor's note."""
    from . import planchanges
    from .flows import AreaIndex, _level_key, build_flows
    from .layout import short_hash
    inputs = plan_inputs(before.sem, after.sem)
    old_kinds = {p: k for p, k in before.kinds.items() if p in {a for a, _b in rf.moves} | set(rf.deletes)}
    out = planchanges.plan(after, project, {"endpoints": inputs["endpoints"], "resources": inputs["resources"],
                                            "kinds": {**old_kinds, **inputs["kinds"]}}, rules, "refactor", rf.note,
                           kinds)
    w = after.world
    moved_away = {a for a, _b in rf.moves} | set(rf.deletes)
    by_city: dict[str, list[dict]] = {}
    for a in w["areas"]:
        by_city.setdefault(a["cityId"], []).append(a)
    pseudo: dict[str, dict] = {}

    def where(path: str, kind: str) -> str | None:
        """Id in the after-world of a building of the current world (a pseudo building when it is not there)."""
        if path not in moved_away and path in after.by_path:
            return after.by_path[path]
        if path in pseudo:
            return pseudo[path]["id"]
        comp = _component_of(path, project)
        if comp is None:
            return None
        cid = "c-" + comp.name
        d = posixpath.dirname(path)
        cands = [a for a in by_city.get(cid, []) if d == a["path"] or d.startswith(a["path"] + "/")]
        if not cands:
            return None
        area = max(cands, key=lambda a: len(a["path"]))
        pseudo[path] = {"id": "was-" + short_hash(path), "areaId": area["id"], "cityId": cid, "kind": kind,
                        "path": path}
        return pseudo[path]["id"]

    before_roads = []
    for r in before.roads:
        pu, pv = before.paths.get(r["from"]), before.paths.get(r["to"])
        if pu is None or pv is None:
            continue
        u = where(pu, before.details.get(r["from"], {}).get("kind", "other"))
        v = where(pv, before.details.get(r["to"], {}).get("kind", "other"))
        if u is not None and v is not None and u != v:
            before_roads.append({"from": u, "to": v, "cargo": r.get("cargo") or []})
    idx = AreaIndex(w["areas"], w["buildings"] + list(pseudo.values()))
    roles = {"c-" + c.name: c.role for c in project.components}

    def key(f):
        return (f["fromAreaId"] or f["fromCityId"], f["toAreaId"] or f["toCityId"])
    fb = {key(f): f for f in build_flows(idx, before_roads, [], roles)[0]}
    fa = {key(f): f for f in build_flows(idx, after.roads, [], roles)[0]}
    world_flow = {key(f): f for f in w["flows"]}
    forbid = {(r["fromAreaId"], r["toAreaId"]) for r in rules if r.get("verdict") == "forbid"}
    path_of = {**after.paths, **{b["id"]: b["path"] for b in pseudo.values()}}
    pairs_b = {(r["from"], r["to"]) for r in before_roads}
    pairs_a = {(r["from"], r["to"]) for r in after.roads}
    deps = []
    for k in sorted(set(fb) | set(fa)):
        b, a = fb.get(k), fa.get(k)
        nb, na = (b["imports"] if b else 0), (a["imports"] if a else 0)
        if nb == na:
            continue
        f = a or b
        status = "added" if nb == 0 else "removed" if na == 0 else "modified"
        flags = []
        if na > nb:
            flags = list((world_flow.get(k) or a)["flags"])
            if f["fromAreaId"] and (f["fromAreaId"], f["toAreaId"]) in forbid:
                flags.append("forbidden")
        diff = (pairs_a - pairs_b) if na > nb else (pairs_b - pairs_a)
        mine = sorted((path_of[u], path_of[v]) for u, v in diff if _level_key(idx, u, v) == planchanges._key_of(f))
        pts, segs = planchanges._route(after, f)
        deps.append({"status": status, "fromAreaId": f["fromAreaId"], "toAreaId": f["toAreaId"],
                     "fromCityId": f["fromCityId"], "toCityId": f["toCityId"],
                     "importsBefore": nb, "importsAfter": na,
                     "flowId": world_flow[k]["id"] if k in world_flow else None,
                     "flags": flags, "examples": [{"from": x, "to": y} for x, y in mine[:planchanges.EXAMPLES]],
                     "points": pts, "segments": segs})
    out["dependencies"] = deps
    return out


def _bkey(b: dict | None):
    if b is None:
        return None
    return (b["buildings"], b["gates"], b["endpoints"], tuple(b["entrances"]), b["inbound"]["imports"],
            b["inbound"]["areas"], b["outbound"]["imports"], b["outbound"]["areas"], b["internal"], b["sealed"])


def _size(b: dict | None, a: dict | None, ids_b: dict, ids_a: dict) -> float:
    """How much a boundary changed: the counts, the entrances (by path) and a change of `sealed` weighs 5."""
    if b is None or a is None:
        x = b or a
        return 1000.0 + x["buildings"]
    n = abs(b["buildings"] - a["buildings"]) + abs(b["gates"] - a["gates"]) + abs(b["endpoints"] - a["endpoints"])
    n += abs(b["inbound"]["imports"] - a["inbound"]["imports"]) + abs(b["outbound"]["imports"] - a["outbound"]["imports"])
    n += abs(b["inbound"]["areas"] - a["inbound"]["areas"]) + abs(b["outbound"]["areas"] - a["outbound"]["areas"])
    n += abs(b["internal"] - a["internal"])
    n += len({ids_b.get(x, x) for x in b["entrances"]} ^ {ids_a.get(x, x) for x in a["entrances"]})
    return n + (5 if b["sealed"] != a["sealed"] else 0)


def contexts(before: dict, after: dict) -> list[dict]:
    """`Turn.contexts`: estates whose boundary differs between the two worlds (matched by path), new estates first,
    then by the size of the change, at most MAX_CONTEXTS."""
    ab = {a["path"]: a for a in before["areas"]}
    aa = {a["path"]: a for a in after["areas"]}
    pb = {b["id"]: b["path"] for b in before["buildings"]}
    pa = {b["id"]: b["path"] for b in after["buildings"]}
    out = []
    for path in sorted(set(ab) | set(aa)):
        b, a = ab.get(path), aa.get(path)
        bb, ba = (b or {}).get("boundary"), (a or {}).get("boundary")
        if b is not None and a is not None:
            same = _bkey(bb)[:3] + _bkey(bb)[4:] == _bkey(ba)[:3] + _bkey(ba)[4:] and \
                {pb.get(x, x) for x in bb["entrances"]} == {pa.get(x, x) for x in ba["entrances"]}
            if same:
                continue
            status = "changed"
        else:
            status = "added" if b is None else "removed"
        x = a or b
        out.append({"path": path, "name": x["name"], "status": status,
                    "areaIdBefore": b["id"] if b else None, "areaIdAfter": a["id"] if a else None,
                    "before": bb, "after": ba, "_size": _size(bb, ba, pb, pa)})
    out.sort(key=lambda c: ({"added": 0, "removed": 1, "changed": 2}[c["status"]], -c.pop("_size"), c["path"]))
    return out[:MAX_CONTEXTS]

