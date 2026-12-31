"""What a pull request changes in the plan of the town: `Turn.plan` (docs/contract.md, `PlanChanges`).

Model. The plan is the dependency map of the world: imports between sibling areas (`World.flows`), endpoints on the
gates and resource uses (`Resource.links`). A PR changes it through the files it touches, so only those files are
compared, each at both ends of the PR:

- `diff` (friday PRs): when the base and head commits exist in the clone (read-only plumbing, never fetched), each
  side is analysed like a scan of that commit: the tree comes from `git ls-tree` (so imports resolve against the
  files of that commit), facts come from the analysis cache by blob, the changed files are analysed when missing
  (the same analyzers as the scan) and the remaining paths fall back to the scanned ref's facts for the same path.
  The world's semantic pass (`WorldBuilder.semantic`) then gives both sides' imports, endpoints and resource uses;
  a renamed file is compared under its new path. Otherwise `basis` is `unavailable` with a Polish note.
- `scenario`: the authored inputs `plan: {imports: [{from, to, status}], endpoints: [{status, method, path, file,
  request?, response?}], resources: [{status, kind | name, file}]}` resolved against the world.

Dependencies. The import changes A (added) and R (removed) between files are applied to the world's imports W (at the
scanned ref, which may already hold a merged PR): before = (W - A) + R, after = (W - R) + A. A file the world does
not know (a new file) counts in the area of its directory (the deepest area holding it) with its estimated kind.
Both sides are aggregated by `flows.build_flows` (sibling areas, as flows are); every pair whose imports differ is a
dependency: `added` (none before), `removed` (none after) or `modified`. A dependency that gains imports carries the
after-side flags of its flow (`mutual`, `cycle`, `upward`, `cross-city`) and `forbidden` when a flow rule of the
land-use plan forbids that direction; a dependency that loses imports carries none. Its points ride the network
between the two areas (district entrances for districts, sub-area entrances inside a district), only over segments
the world shows: the flow's own path when it has one, else the shortest path over the shown segments
(`Network.shown_path`), so `segments` are ids of `World.network` and `points` follow them exactly.

Endpoints are compared by (method, full path) among the changed handler files: `modified` when the request or
response schema changes. An added endpoint whose router already has a gate joins that gate and its bridge (`gateId`,
`bridgeId`; a scenario names no router: it joins the handler file's gate sharing at least JOIN_SEGMENTS leading path
segments); one on a new router forms a new gate: both ids are null and the client draws it at the handler
(`buildingId`, null for a new file). Resource uses are compared per (resource, file): a use that appears or vanishes
in a changed file; `bypass` when the file is of the API or UI layer (controller, page, component, layout), as for
links; points ride the link route from the file's district to the resource (again over shown segments only).
"""
from __future__ import annotations

import posixpath
from dataclasses import replace
from types import SimpleNamespace

from . import analysis
from .flows import AreaIndex, _level_key, build_flows
from .gitrepo import GitError, GitRepo
from .layout import short_hash
from .world import BuiltWorld, Scan, WorldBuilder, _component_of, _is_building_file, is_test_path, read_specs

LAYER_KINDS = {"controller", "page", "component", "layout"}
EXAMPLES = 5
JOIN_SEGMENTS = 2         # scenario: an added endpoint joins a gate sharing this many leading path segments
NOTE_NO_COMMITS = "Plan zmian niedostępny: commitów bazowego i końcowego PR-a nie ma w lokalnym klonie."
NOTE_NO_FILES = "Plan zmian niedostępny: nie wiadomo, które pliki zmienia ten PR."
NOTE_PARTIAL = "Część plików nie dała się przeczytać; plan może być niepełny."


def empty(basis: str, note: str | None) -> dict:
    return {"basis": basis, "note": note, "dependencies": [], "endpoints": [], "resources": []}


# ------------------------------------------------------------------------------------------------------- one side
def side(project, store, git: GitRepo, sha: str, changed: set[str], ref: Scan) -> SimpleNamespace:
    """The semantic pass of the world at commit `sha` (see the module docstring)."""
    entries = git.ls_tree(sha)
    builds, tests = {}, {}
    for e in entries:
        if is_test_path(e.path):
            tests[e.path] = e
            continue
        comp = _component_of(e.path, project)
        if comp is not None and _is_building_file(e.path, comp.stack, comp.role):
            builds[e.path] = (e, comp)
    ver = analysis.ANALYZER_VERSION
    cache = store.cache_get_many(list({e.blob for e, _c in builds.values()}), ver, "file")
    need = {e.blob: e.path for e, _c in builds.values() if e.blob not in cache and e.path in changed}
    if need:
        data = git.cat_blobs(list(need))
        res = [analysis.analyze_blob(p, data.get(b, b"")) for b, p in need.items()]   # in the request thread
        rows = list(zip(need, res))
        store.cache_put_many(rows, ver, "file")
        cache.update(rows)
    files = {}
    for path, (e, comp) in builds.items():
        facts = cache.get(e.blob)
        if facts is None:
            facts = {k: v for k, v in (ref.files.get(path) or {}).items() if k not in ("component", "blob", "size")} \
                or {"lines": 0, "nloc": 0, "functions": [], "metrics": "none", "lang": analysis.lang_of(path)}
        files[path] = dict(facts, component=comp.name, blob=e.blob, size=e.size)
    test_facts = {p: dict(ref.tests.get(p) or {}, blob=e.blob) for p, e in tests.items() if p in ref.tests}
    sc = replace(ref, sha=sha, files=files, tests=test_facts, tracked={e.path: e.blob for e in entries},
                 specs=read_specs(git, entries, files))
    return WorldBuilder(sc, store).semantic()


def side_paths(changes) -> tuple[set[str], set[str]]:
    """(paths at base, paths at head) of the changed files: a renamed file under its old and its new path."""
    at_base = {c.old_path if c.status == "renamed" and c.old_path else c.path for c in changes if c.status != "added"}
    return at_base, {c.path for c in changes if c.status != "deleted"}


def sides(project, store, git: GitRepo, base: str, head: str, changes, ref: Scan) -> tuple:
    """The semantic passes of both ends of a PR (`side` at base and at head)."""
    at_base, at_head = side_paths(changes)
    return side(project, store, git, base, at_base, ref), side(project, store, git, head, at_head, ref)


def diff_inputs(project, store, git: GitRepo, base: str, head: str, changes, ref: Scan,
                both: tuple | None = None) -> dict:
    """Import, endpoint and resource changes of the changed files between two commits (paths at head). `both`: the
    two sides when the caller already has them (`sides`)."""
    renamed = {c.old_path: c.path for c in changes if c.status == "renamed" and c.old_path}
    at_base, at_head = side_paths(changes)
    sb, sh = both or sides(project, store, git, base, head, changes, ref)

    def new(p):
        return renamed.get(p, p)

    pairs_b = {(new(a), new(t)) for a in at_base if a in sb.imports_out for t in sb.imports_out[a]}
    pairs_h = {(a, t) for a in at_head if a in sh.imports_out for t in sh.imports_out[a]}
    imports = [{"from": a, "to": t, "status": "added"} for a, t in sorted(pairs_h - pairs_b)] + \
              [{"from": a, "to": t, "status": "removed"} for a, t in sorted(pairs_b - pairs_h)]
    eb = {(e["method"], e["path"]): e for e in sb.endpoints if e["_path"] in at_base}
    eh = {(e["method"], e["path"]): e for e in sh.endpoints if e["_path"] in at_head}
    endpoints = []
    for k in sorted(set(eb) | set(eh)):
        b, h = eb.get(k), eh.get(k)
        if b and h:
            rq, rs = b["request"] != h["request"], b["response"] != h["response"]
            if rq or rs:
                endpoints.append({"status": "modified", "method": k[0], "path": k[1], "file": h["_path"],
                                  "gate": h["_gate"], "request": rq, "response": rs})
        else:
            e = h or b
            endpoints.append({"status": "added" if h else "removed", "method": k[0], "path": k[1],
                              "file": new(e["_path"]), "gate": e["_gate"], "request": bool(e["request"]),
                              "response": bool(e["response"])})
    ub = {(r["id"], new(p)): r for r in sb.res_raw for p in r["users"] if p in at_base}
    uh = {(r["id"], p): r for r in sh.res_raw for p in r["users"] if p in at_head}
    resources = [{"status": "added", "resourceId": rid, "kind": r["kind"], "name": r["name"], "file": p}
                 for (rid, p), r in sorted(uh.items()) if (rid, p) not in ub] + \
                [{"status": "removed", "resourceId": rid, "kind": r["kind"], "name": r["name"], "file": p}
                 for (rid, p), r in sorted(ub.items()) if (rid, p) not in uh]
    return {"imports": imports, "endpoints": endpoints, "resources": resources,
            "kinds": {p: sh.kinds[p] for p in at_head if p in sh.kinds}}


# ------------------------------------------------------------------------------------------------------- assembly
def plan(built: BuiltWorld, project, inputs: dict, rules: list[dict], basis: str, note: str | None = None,
         kinds: dict[str, str] | None = None) -> dict:
    """`PlanChanges` from import / endpoint / resource changes (diff_inputs or authored scenario inputs)."""
    w = built.world
    kinds = dict(kinds or {})
    kinds.update(inputs.get("kinds") or {})
    areas = w["areas"]
    by_city: dict[str, list[dict]] = {}
    for a in areas:
        by_city.setdefault(a["cityId"], []).append(a)
    city_of_comp = {c.name: "c-" + c.name for c in project.components}
    pseudo: dict[str, dict] = {}

    def bid_of(path: str) -> str | None:
        """Building id of a path: the world's, or a pseudo building in the deepest area holding its directory."""
        b = built.by_path.get(path)
        if b is not None:
            return b
        if path in pseudo:
            return pseudo[path]["id"]
        if path in built.data_only or is_test_path(path):
            return None
        comp = _component_of(path, project)
        if comp is None:
            return None
        cid = city_of_comp[comp.name]
        d = posixpath.dirname(path)
        cands = [a for a in by_city.get(cid, []) if d == a["path"] or d.startswith(a["path"] + "/") or a["path"] == ""]
        if not cands:
            return None
        area = max(cands, key=lambda a: len(a["path"]))
        b = {"id": "new-" + short_hash(path), "areaId": area["id"], "cityId": cid, "kind": kinds.get(path, "other"),
             "path": path}
        pseudo[path] = b
        return b["id"]

    # dependencies
    add, rem, ex = set(), set(), {}
    for imp in inputs.get("imports") or []:
        u, v = bid_of(imp.get("from") or ""), bid_of(imp.get("to") or "")
        if u is None or v is None or u == v:
            continue
        (add if imp.get("status", "added") == "added" else rem).add((u, v))
        ex.setdefault((u, v), (imp["from"], imp["to"]))
    deps = []
    if add or rem:
        idx = AreaIndex(areas, w["buildings"] + list(pseudo.values()))
        roads = {(r["from"], r["to"]): r for r in built.roads}
        before = [r for k, r in roads.items() if k not in add] + \
                 [{"from": u, "to": v, "cargo": []} for u, v in rem if (u, v) not in roads]
        after = [r for k, r in roads.items() if k not in rem] + \
                [{"from": u, "to": v, "cargo": []} for u, v in add if (u, v) not in roads]
        roles = {"c-" + c.name: c.role for c in project.components}
        fb = {(f["fromAreaId"] or f["fromCityId"], f["toAreaId"] or f["toCityId"]): f
              for f in build_flows(idx, before, w["routes"], roles)[0]}
        fa = {(f["fromAreaId"] or f["fromCityId"], f["toAreaId"] or f["toCityId"]): f
              for f in build_flows(idx, after, w["routes"], roles)[0]}
        forbid = {(r["fromAreaId"], r["toAreaId"]) for r in rules if r.get("verdict") == "forbid"}
        world_flow = {(f["fromAreaId"] or f["fromCityId"], f["toAreaId"] or f["toCityId"]): f["id"] for f in w["flows"]}
        for k in sorted(set(fb) | set(fa)):
            b, a = fb.get(k), fa.get(k)
            nb, na = (b["imports"] if b else 0), (a["imports"] if a else 0)
            if nb == na:
                continue
            f = a or b
            status = "added" if nb == 0 else "removed" if na == 0 else "modified"
            flags = []
            if na > nb:
                flags = list(a["flags"])
                if f["fromAreaId"] and (f["fromAreaId"], f["toAreaId"]) in forbid:
                    flags.append("forbidden")
            mine = sorted(ex[p] for p in (add if na > nb else rem) if _level_key(idx, *p) == _key_of(f))
            pts, segs = _route(built, f)
            deps.append({"status": status, "fromAreaId": f["fromAreaId"], "toAreaId": f["toAreaId"],
                         "fromCityId": f["fromCityId"], "toCityId": f["toCityId"],
                         "importsBefore": nb, "importsAfter": na, "flowId": world_flow.get(k),
                         "flags": flags, "examples": [{"from": x, "to": y} for x, y in mine[:EXAMPLES]],
                         "points": pts, "segments": segs})

    # endpoints
    gates = {g["id"]: g for g in w["gates"]}
    by_route = {(e["method"], e["path"]): (g, e) for g in w["gates"] for e in g["endpoints"]}
    eps = []
    for e in inputs.get("endpoints") or []:
        st = e.get("status") if e.get("status") in ("added", "removed", "modified") else "added"
        method, path = (e.get("method") or "GET").upper(), e.get("path") or ""
        b = bid_of(e["file"]) if e.get("file") else None
        g = gates.get(e.get("gate") or "")
        if g is None and (method, path) in by_route:
            g = by_route[(method, path)][0]
        if g is None and "gate" not in e and b is not None:
            g = _nearest_gate(path, [x for x in w["gates"] if x["buildingId"] == b])
        if b is None and g is not None:
            b = g["buildingId"]
        eps.append({"status": st, "method": method, "path": path, "gateId": g["id"] if g else None,
                    "bridgeId": g["bridgeId"] if g else None, "buildingId": b if b in built.paths else None,
                    "request": bool(e.get("request")), "response": bool(e.get("response"))})

    # resource uses
    res_by_id = {r["id"]: r for r in w["resources"]}
    out_res = []
    for r in inputs.get("resources") or []:
        path = r.get("file") or ""
        b = bid_of(path)
        bd = pseudo.get(path) or (built.details.get(b) if b else None)
        city = bd["cityId"] if bd else None
        res = res_by_id.get(r.get("resourceId") or "")
        if res is None and city:
            want = (r.get("name") or "").lower()
            res = next((x for x in w["resources"] if x["cityId"] == city and
                        (want and x["name"].lower() == want or not want and x["kind"] == r.get("kind"))), None)
        top = None
        if bd:
            top = (built.index.chain.get(bd["areaId"]) or [None])[0]
        kind = (built.details[b]["kind"] if b in built.details else (pseudo.get(path) or {}).get("kind"))
        pts, segs = [], []
        if res is not None and top is not None:
            p = built.net.shown_path(("area", top), ("resource", res["id"]), built.seg_of)
            if p is not None:
                pts, segs = built.net.points(p, built.seg_of), built.net.seg_ids(p, built.seg_of)
        out_res.append({"status": "removed" if r.get("status") == "removed" else "added",
                        "resourceId": res["id"] if res else None, "kind": res["kind"] if res else r.get("kind"),
                        "name": res["name"] if res else (r.get("name") or r.get("kind")), "areaId": top,
                        "buildingId": b if b in built.paths else None,
                        "flags": ["bypass"] if kind in LAYER_KINDS else [], "points": pts, "segments": segs})
    return {"basis": basis, "note": note, "dependencies": deps, "endpoints": eps, "resources": out_res}


def _nearest_gate(path: str, gates: list[dict]) -> dict | None:
    """Scenario: the handler's gate whose endpoints share the longest leading run of path segments with `path`
    (parameters match any parameter), when that run is at least JOIN_SEGMENTS long; else None (a new gate)."""
    def segs(x):
        return ["{}" if (t.startswith("{") or t.startswith(":") or t.startswith("<")) else t
                for t in x.strip("/").split("/") if t]
    mine, best, best_n = segs(path), None, 0
    for g in gates:
        for e in g["endpoints"]:
            n = 0
            for a, b in zip(mine, segs(e["path"])):
                if a != b:
                    break
                n += 1
            if n > best_n:
                best, best_n = g, n
    return best if best_n >= JOIN_SEGMENTS else None


def _key_of(f: dict):
    return ("area", f["fromAreaId"], f["toAreaId"]) if f["fromAreaId"] else ("city", f["fromCityId"], f["toCityId"])


def _route(built: BuiltWorld, f: dict) -> tuple[list, list]:
    net = built.net
    if f["fromAreaId"]:
        p = net.shown_path(("area", f["fromAreaId"]), ("area", f["toAreaId"]), built.seg_of)
    else:
        p = net.ferry_path(f["fromCityId"], f["toCityId"])
        if p is None:                                 # islands joined only by bridges: the first of them
            br = next((b for b in built.world["terrain"]["bridges"] if {b["fromCityId"], b["toCityId"]} ==
                       {f["fromCityId"], f["toCityId"]}), None)
            p = net.bridge_path(br["id"]) if br else None
    if p is None:
        return [], []
    return net.points(p, built.seg_of), net.seg_ids(p, built.seg_of)


def flagged_pairs(pl: dict | None) -> list[dict] | None:
    """Dependencies of a computed plan that gain imports and carry a flag (the agent's `flagged-flow`); None when the
    plan was not computed."""
    if not pl or pl.get("basis") not in ("diff", "scenario"):
        return None
    return [d for d in pl["dependencies"] if d["flags"] and d["importsAfter"] > d["importsBefore"]]


def commits(git: GitRepo, ref_sha: str, pr: dict, pr_commits) -> tuple[str, str] | None:
    """(base, head) of a friday PR readable in the clone: the merge base with the ref and the head for an open PR,
    the merge commit's first parent and the merge commit for a merged one."""
    try:
        head = pr.get("headSha")
        if head and git.has_commit(head):
            base = git.merge_base(ref_sha, head)
            if base and base != head:
                return base, head
        commit = pr_commits().get(pr["number"])
        parent = git.first_parent(commit) if commit else None
        if commit and parent:
            return parent, commit
    except GitError:
        return None
    return None
