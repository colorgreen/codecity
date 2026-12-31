"""Use cases: business processes traced from code (docs/contract.md, "Use cases").

A use case starts at an entry point the code declares (a frontend screen or a user action, an HTTP endpoint, a
scheduled job, a background worker, a CLI command, a message handler, a stage of a plugin registry, a systemd timer)
and follows function-level calls (`flowfacts.py` facts, resolved across files here) down to the data and the outside
world. Deterministic: the same commit gives the same use cases, the same ids and the same steps. No model.

Tracing rules: calls in source order; a call into the same building is followed but makes no stop of its own (its
stops are inlined); a call into another building is a stop, dropped again when nothing follows it there and the
building is a utility (`KEEP_LEAF`); a function is visited once per use case (cycles, repeated calls); at most
`MAX_DEPTH` nested calls and `MAX_STEPS` stops (`truncated`). A frontend call matched to an endpoint is an `http`
stop at the handler (the world's route is the road) and the trace goes on in the handler. Reads and writes of the
database, files, browser storage and calls of outside systems are stops of the function doing them, routed to the
resource. Roads between stops are shortest paths over the shown network (`Network.shown_path`).
"""
from __future__ import annotations

import gzip
import json
import os
import re
import threading
import time
from concurrent.futures import ProcessPoolExecutor

from . import actors, analysis, flowfacts
from . import resources as res_mod
from .gitrepo import GitRepo
from .multirepo import open_repo
from .layout import short_hash
from .network import Network

USECASE_VERSION = 2           # format of the served use cases (part of their ETag)
MAX_DEPTH = 12
MAX_STEPS = 60
MAX_RENDER = 4                # levels of rendered child components a screen's opening follows
KEEP_LEAF = {"service", "integration", "job", "controller", "security", "client"}
# plumbing a trace does not follow: opening connections and sessions, migrations, logging and settings set-up
PLUMBING = re.compile(r"^(connect|get_db|get_conn(?:ection)?|get_session|session_scope|open_db|db_session|"
                      r"migrate\w*|init_db|ensure_schema|setup_logging|configure_logging|get_logger|getLogger)$")
KIND_ORDER = {"screen": 0, "action": 1, "endpoint": 2, "webhook": 3, "job": 4, "worker": 5, "cli": 6}
_COMMON_METHODS = {"get", "set", "run", "add", "update", "append", "items", "keys", "values", "pop", "close", "open",
                   "read", "write", "join", "split", "format", "strip", "copy", "start", "stop", "send", "load",
                   "dump", "dumps", "loads", "query", "execute", "commit", "filter", "all", "first", "one", "count",
                   "sort", "lower", "upper", "replace", "encode", "decode", "info", "warning", "error", "debug",
                   "exception", "extend", "insert", "remove", "clear", "setdefault", "render", "parse", "call", "match",
                   "end", "group", "groups", "exists", "find", "wait", "show", "search", "fetch", "fetchall",
                   "fetchone", "result", "done", "cancel", "is_set", "mark", "check", "apply", "name", "path"}


def _flow_job(args):
    path, data = args
    if len(data) > analysis.MAX_ANALYZE_BYTES or b"\0" in data[:4096]:
        return {}
    src = data.decode("utf-8", "replace")
    lang = analysis.lang_of(path)
    try:
        return flowfacts.py_facts(src) if lang == "py" else flowfacts.ts_facts(src) if lang == "ts" else {}
    except (RecursionError, ValueError):
        return {}


def load_facts(store, git: GitRepo, files: dict[str, dict]) -> dict[str, dict]:
    """Flow facts of every analysed Python / TS file (tests are not in `files`), cached per blob."""
    paths = [p for p, f in files.items() if analysis.lang_of(p) in ("py", "ts") and f.get("blob")]
    blobs = sorted({files[p]["blob"] for p in paths})
    cached = store.cache_get_many(blobs, flowfacts.FLOW_VERSION, "flow")
    need = {}
    for p in paths:
        b = files[p]["blob"]
        if b not in cached and b not in need:
            need[b] = p
    if need:
        data = git.cat_blobs(list(need))
        jobs = [(p, data.get(b, b"")) for b, p in need.items()]
        if len(jobs) >= 40 and not os.environ.get("CODECITY_NO_PROCESSES"):
            try:
                with ProcessPoolExecutor(max_workers=max(1, min(3, os.cpu_count() or 1))) as ex:
                    results = list(ex.map(_flow_job, jobs, chunksize=8))
            except (OSError, RuntimeError):
                results = [_flow_job(j) for j in jobs]
        else:
            results = [_flow_job(j) for j in jobs]
        rows = list(zip(need, results))
        store.cache_put_many(rows, flowfacts.FLOW_VERSION, "flow")
        cached.update(rows)
    return {p: cached.get(files[p]["blob"]) or {} for p in paths}


def _human(comp: str) -> str:
    base = re.sub(r"(Page|Screen|View|Route)$", "", comp) or comp
    return base


class Index:
    """What a trace needs to know about the project: facts per file, buildings, endpoints, routes, resources."""

    def __init__(self, built, sc, facts: dict[str, dict]):
        self.built, self.sc, self.facts = built, sc, facts
        self.w = built.world
        sem = built.sem
        self.sem = sem
        self.py_symbols = sem.py_symbols
        self.tsidx = sem.tsidx
        self.call_eps = getattr(sem, "call_eps", {}) or {}
        self.bmap = {b["id"]: b for b in self.w["buildings"]}
        self.ep = {e["id"]: e for e in sem.endpoints}
        self.gate_of_ep = {}
        self.gates = {g["id"]: g for g in self.w["gates"]}
        for g in self.w["gates"]:
            for e in g["endpoints"]:
                self.gate_of_ep[e["id"]] = g
        self.routes = {(r["fromBuildingId"], r["endpointId"]): r for r in self.w["routes"]}
        self.ep_callers: dict[str, list[str]] = {}       # endpoint id -> files of the front end that call it
        for r in self.w["routes"]:
            b = self.bmap.get(r["fromBuildingId"])
            if b and b["path"] not in self.ep_callers.setdefault(r["endpointId"], []):
                self.ep_callers[r["endpointId"]].append(b["path"])
        rank = {"page": 0, "component": 1}
        kind_of = {b["path"]: b["kind"] for b in self.w["buildings"]}
        for v in self.ep_callers.values():         # screens and components first, request helpers last
            v.sort(key=lambda p: (rank.get(kind_of.get(p), 2), p))
        self.res_ids = {r["id"] for r in self.w["resources"]}
        self.res = {r["id"]: r for r in self.w["resources"]}
        ents = [s for s in sem.shapes if s["kind"] == "entity"]
        self.entity_by_name = {}
        for s in sorted(ents, key=lambda s: s["id"]):
            self.entity_by_name.setdefault(s["name"], s["id"])
        self.entity_by_table = {}
        for s in sorted(ents, key=lambda s: s["id"]):
            if s.get("_table") and s["_table"] != "?":
                self.entity_by_table.setdefault(s["_table"], s["id"])
        self.city_urls: dict[str, dict[str, list[str]]] = {}
        for path, f in sc.files.items():
            for name, hosts in ((f.get("res") or {}).get("urls") or {}).items():
                self.city_urls.setdefault(f["component"], {}).setdefault(name, []).extend(hosts)
        self.methods = set()
        for f in facts.values():
            for c in (f.get("classes") or {}).values():
                self.methods.update(c.get("methods") or [])
        self._events: dict = {}
        self._fn_of_line: dict[str, list] = {}

    # -- buildings
    def bid(self, path: str) -> str | None:
        b = self.built.by_path.get(path)
        if b is None:
            got = self.built.annex_of.get(path)
            b = got[0] if got else None
        return b if b in self.bmap else None

    def kind(self, path: str) -> str:
        b = self.bid(path)
        return self.bmap[b]["kind"] if b else "other"

    def city(self, path: str) -> str | None:
        f = self.sc.files.get(path)
        return f["component"] if f else None

    def fn(self, node):
        path, q = node
        return ((self.facts.get(path) or {}).get("fns") or {}).get(q)

    # -- python resolution
    def py_sym(self, path: str, name: str, depth: int = 0):
        """("fn"|"cls", path, qual) or ("mod", path) of a name in a file's scope, following imports and re-exports."""
        f = self.facts.get(path) or {}
        if name in (f.get("fns") or {}):
            return ("fn", path, name)
        if name in (f.get("classes") or {}):
            return ("cls", path, name)
        if depth > 4:
            return None
        imp = (f.get("imports") or {}).get(name)
        target = (self.py_symbols.get(path) or {}).get(name)
        if not imp or not target or target not in self.facts:
            return None
        module, orig, _level = imp
        if orig is None:
            return ("mod", target)
        tf = self.facts.get(target) or {}
        if orig in (tf.get("fns") or {}) or orig in (tf.get("classes") or {}):
            return self.py_sym(target, orig, depth + 1)
        stem = target[:-3].rsplit("/", 1)[-1] if not target.endswith("/__init__.py") else \
            target[:-12].rsplit("/", 1)[-1]
        if stem == orig:
            return ("mod", target)
        return self.py_sym(target, orig, depth + 1)

    def py_type(self, path: str, tname: str):
        parts = tname.split(".")
        s = self.py_sym(path, parts[0])
        if s is None:
            return None
        if len(parts) == 1:
            return s if s[0] == "cls" else None
        if s[0] == "mod":
            s2 = self.py_sym(s[1], parts[1])
            return s2 if s2 and s2[0] == "cls" else None
        return None

    def py_method(self, path: str, cls: str, m: str, depth: int = 0):
        c = ((self.facts.get(path) or {}).get("classes") or {}).get(cls)
        if c is None:
            return None
        if m in (c.get("methods") or []):
            return (path, f"{cls}.{m}")
        if depth > 5:
            return None
        for b in c.get("bases") or []:
            t = self.py_type(path, b)
            if t:
                got = self.py_method(t[1], t[2], m, depth + 1)
                if got:
                    return got
        return None

    def _py_scopes(self, path, ctx):
        out, cur = [], ctx
        while cur:
            out.append(cur)
            cur = cur.rsplit(".", 1)[0] if "." in cur else ""
        return out

    def py_resolve(self, path: str, ctx: str | None, callee: str):
        """The function a call reaches: (path, qual) or None (outside the project or not resolvable)."""
        f = self.facts.get(path) or {}
        fns = f.get("fns") or {}
        parts = callee.split(".")
        head = parts[0]
        fn = fns.get(ctx) if ctx else None
        cls = fn.get("cls") if fn else None
        if head in ("self", "cls") and cls:
            if len(parts) == 2:
                return self.py_method(path, cls, parts[1])
            if len(parts) == 3:
                c = (f.get("classes") or {}).get(cls) or {}
                t = (c.get("attrs") or {}).get(parts[1])
                if not t:
                    for qc in self._class_chain(path, cls):
                        t = ((self.facts.get(qc[0]) or {}).get("classes") or {}).get(qc[1], {}).get("attrs", {}).get(
                            parts[1])
                        if t:
                            break
                tr = self._type_ref(path, t) if t else None
                return self.py_method(tr[1], tr[2], parts[2]) if tr else None
            return None
        scopes = self._py_scopes(path, ctx) if ctx else []
        for sc_ in scopes:
            vt = ((fns.get(sc_) or {}).get("vars") or {}).get(head)
            if vt:
                if len(parts) == 2:
                    tr = self._type_ref(path, vt)
                    if tr:
                        return self.py_method(tr[1], tr[2], parts[1])
                return None
        if len(parts) == 1:
            for sc_ in scopes:
                q = f"{sc_}.{head}"
                if q in fns:
                    return (path, q)
            s = self.py_sym(path, head)
            if s is None:
                return None
            if s[0] == "fn":
                return (s[1], s[2])
            if s[0] == "cls":
                return self.py_method(s[1], s[2], "__init__")
            return None
        s = self.py_sym(path, head)
        if s is None:
            return None
        if s[0] == "mod":
            s2 = self.py_sym(s[1], parts[1])
            if s2 is None:
                return None
            if s2[0] == "fn" and len(parts) == 2:
                return (s2[1], s2[2])
            if s2[0] == "cls":
                return self.py_method(s2[1], s2[2], parts[2] if len(parts) >= 3 else "__init__")
            if s2[0] == "mod" and len(parts) >= 3:
                s3 = self.py_sym(s2[1], parts[2])
                return (s3[1], s3[2]) if s3 and s3[0] == "fn" else None
            return None
        if s[0] == "cls":
            return self.py_method(s[1], s[2], parts[1])
        return None

    def _type_ref(self, path, t):
        """A class from a type name or a factory (`()get_service`: the return annotation of that function)."""
        if t.startswith("()"):
            tgt = self.py_resolve(path, None, t[2:])
            if tgt is None:
                return None
            ret = (self.fn(tgt) or {}).get("ret")
            return self.py_type(tgt[0], ret) if ret else None
        return self.py_type(path, t)

    def _class_chain(self, path, cls, depth=0):
        c = ((self.facts.get(path) or {}).get("classes") or {}).get(cls) or {}
        out = []
        if depth > 5:
            return out
        for b in c.get("bases") or []:
            t = self.py_type(path, b)
            if t:
                out.append((t[1], t[2]))
                out += self._class_chain(t[1], t[2], depth + 1)
        return out

    # -- typescript resolution
    def ts_sym(self, path: str, name: str, depth: int = 0):
        """("fn", path, qual), ("obj", path, name) (an object of functions) or ("mod", path) of a name."""
        f = self.facts.get(path) or {}
        fns = f.get("fns") or {}
        if name in fns and not fns[name].get("p"):
            return ("fn", path, name)
        if any(q.startswith(name + ".") and not fns[q].get("p") for q in fns):
            return ("obj", path, name)
        if depth > 4:
            return None
        imp = (f.get("imports") or {}).get(name)
        if imp:
            target = self.tsidx.resolve(path, imp[0]) if self.tsidx else None
            if target and target in self.facts:
                orig = imp[1]
                if orig == "*":
                    return ("mod", target)
                if orig == "default":
                    d = (self.facts[target] or {}).get("default")
                    if d:
                        return self.ts_sym(target, d, depth + 1)
                    tf = (self.facts[target] or {}).get("fns") or {}
                    tops = [q for q in tf if not tf[q].get("p") and q[:1].isupper()]
                    return ("fn", target, tops[0]) if tops else None
                return self.ts_sym(target, orig, depth + 1)
        for spec in f.get("stars") or []:
            target = self.tsidx.resolve(path, spec) if self.tsidx else None
            if target and target in self.facts and target != path:
                got = self.ts_sym(target, name, depth + 1)
                if got:
                    return got
        return None

    def _ts_scopes(self, path, ctx):
        fns = (self.facts.get(path) or {}).get("fns") or {}
        out, cur, n = [], ctx, 0
        while cur and n < 12:
            out.append(cur)
            cur = (fns.get(cur) or {}).get("p")
            n += 1
        return out

    def ts_resolve(self, path: str, ctx: str | None, callee: str, depth: int = 0):
        f = self.facts.get(path) or {}
        fns = f.get("fns") or {}
        parts = callee.split(".")
        head = parts[0]
        if head == "this" and len(parts) >= 2 and ctx:
            q = f"{ctx.split('.')[0]}.{parts[1]}"
            return (path, q) if q in fns else None
        scopes = self._ts_scopes(path, ctx) if ctx else []
        for sc_ in scopes:
            q = f"{sc_}.{head}"
            if q in fns:
                if len(parts) == 1 or parts[1] in flowfacts._TRIGGERS:
                    return (path, q)
                q2 = f"{q}.{parts[1]}"
                return (path, q2) if q2 in fns else None
            v = ((fns.get(sc_) or {}).get("vars") or {}).get(head)
            if v and depth < 3:
                if len(parts) == 1:
                    return None                         # calls the value a function returned: unknown
                return self.ts_resolve(path, sc_, v[0], depth + 1)
        mv = (f.get("mvars") or {}).get(head)
        if mv and len(parts) >= 2 and depth < 3:
            return self.ts_resolve(path, None, mv[0], depth + 1)
        s = self.ts_sym(path, head)
        if s is None:
            return None
        if len(parts) == 1:
            return (s[1], s[2]) if s[0] == "fn" else None
        if s[0] == "obj":
            q = f"{s[2]}.{parts[1]}"
            return (s[1], q) if q in ((self.facts.get(s[1]) or {}).get("fns") or {}) else None
        if s[0] == "mod":
            s2 = self.ts_sym(s[1], parts[1])
            if s2 and s2[0] == "fn":
                return (s2[1], s2[2])
            if s2 and s2[0] == "obj" and len(parts) >= 3:
                q = f"{s2[2]}.{parts[2]}"
                return (s2[1], q) if q in ((self.facts.get(s2[1]) or {}).get("fns") or {}) else None
            return None
        if s[0] == "fn" and parts[1] in flowfacts._TRIGGERS:
            return (s[1], s[2])
        return None

    def bound_endpoint(self, path: str, ctx: str | None, callee: str) -> str | None:
        """`answer.mutate(...)` where `const answer = useAction("/api/x", ...)`: the endpoint of the binding."""
        parts = callee.split(".")
        if len(parts) < 2 or parts[-1] not in flowfacts._TRIGGERS:
            return None
        f = self.facts.get(path) or {}
        fns = f.get("fns") or {}
        for sc_ in self._ts_scopes(path, ctx) if ctx else []:
            v = ((fns.get(sc_) or {}).get("vars") or {}).get(parts[0])
            if v:
                ep = self.call_eps.get((path, v[1], v[0]))
                return ep if ep in self.ep else None
        v = (f.get("mvars") or {}).get(parts[0])
        if v:
            ep = self.call_eps.get((path, v[1], v[0]))
            return ep if ep in self.ep else None
        return None

    def resolve(self, path, ctx, callee):
        return self.py_resolve(path, ctx, callee) if path.endswith(".py") else self.ts_resolve(path, ctx, callee)

    def component(self, path: str, name: str):
        """The function of a JSX component `<Name>` used in a file."""
        if "." in name:
            return self.ts_resolve(path, None, name)
        s = self.ts_sym(path, name)
        return (s[1], s[2]) if s and s[0] == "fn" else None

    # -- resources
    def _owner_fn(self, path: str, line: int) -> str | None:
        spans = self._fn_of_line.get(path)
        if spans is None:
            fns = (self.facts.get(path) or {}).get("fns") or {}
            spans = sorted(((v["l"], v["e"], q) for q, v in fns.items()), key=lambda x: (x[0], -x[1]))
            self._fn_of_line[path] = spans
        best = None
        for a, b, q in spans:
            if a <= line <= b and (best is None or b - a < best[1] - best[0]):
                best = (a, b, q)
        return best[2] if best else None

    def res_id(self, path: str, kind: str, key: str) -> str | None:
        city = self.city(path)
        if city is None:
            return None
        rid = "res-" + short_hash(f"{city}:{kind}:{key}")
        if rid in self.res_ids:
            return rid
        if kind == "external":
            rid = "res-" + short_hash(f"{city}:external:{res_mod.OTHER}")
            return rid if rid in self.res_ids else None
        return None

    def http_resources(self, path: str) -> list[str]:
        f = self.sc.files.get(path) or {}
        rs = f.get("res") or {}
        hosts = list(rs.get("hosts") or [])
        if not hosts:
            for ref in rs.get("refs") or []:
                hosts += self.city_urls.get(f.get("component"), {}).get(ref, [])
        keys = sorted({res_mod.system_of_host(h) for h in hosts})
        if not keys:
            toks = set(re.findall(r"[a-z0-9]+", path.lower()))
            keys = sorted({res_mod.HINTS[t] for t in toks if t in res_mod.HINTS}) or [res_mod.OTHER]
        out = []
        for key in keys:
            kind = res_mod.system_info(key)[0] if key != res_mod.OTHER else "external"
            rid = self.res_id(path, kind, key)
            if rid and rid not in out:
                out.append(rid)
        return out

    def signal_resource(self, path: str, s: dict) -> str | None:
        if s["k"] in ("database", "files", "storage"):
            return self.res_id(path, s["k"], s["k"])
        key = s.get("sys") or res_mod.OTHER
        kind = res_mod.system_info(key)[0] if key in res_mod.SYSTEMS else s["k"]
        return self.res_id(path, kind, key)

    # -- events of a function, in source order
    def events(self, node, mode: str) -> list[dict]:
        key = (node, mode)
        got = self._events.get(key)
        if got is None:
            got = self._events[key] = self._compute_events(node, mode)
        return got

    def _compute_events(self, node, mode):
        path, q = node
        fn = self.fn(node)
        if fn is None:
            return []
        out = []
        is_py = path.endswith(".py")
        for c in fn.get("calls") or []:
            if is_py:
                callee, line, cond, spawn = c["f"], c["l"], c.get("c"), c.get("spawn")
            else:
                callee, line, cond, spawn = c[0], c[1], (c[2] if len(c) > 2 else None), None
                ep = self.call_eps.get((path, line, callee)) or (self.bound_endpoint(path, q, callee)
                                                                 if mode != "load" else None)
                if ep is not None and ep in self.ep:
                    if mode == "load" and re.search(r"(?i)action|mutat", callee.split(".")[-1]):
                        continue                 # declares an action of the screen, runs on a click
                    out.append({"k": "http", "ep": ep, "line": line, "cond": cond, "call": callee})
                    continue
            if spawn:
                tgt = self.resolve(path, q, spawn)
                if tgt is not None:
                    out.append({"k": "enqueue", "tgt": tgt, "line": line, "cond": cond, "call": f"{callee} → {spawn}"})
                    continue
            tgt = self.resolve(path, q, callee)
            if tgt is None:
                parts = callee.split(".")
                head = parts[0]
                if is_py and len(parts) >= 2 and parts[-1] in self.methods and parts[-1] not in _COMMON_METHODS and \
                        not parts[-1].startswith("_") and head[:1].islower() and \
                        head not in ((self.facts.get(path) or {}).get("imports") or {}):
                    out.append({"k": "unresolved", "line": line, "call": callee})
                continue
            if tgt == node or PLUMBING.match(tgt[1].rsplit(".", 1)[-1]) or self.path_helper(tgt):
                continue
            tfn = self.fn(tgt)
            if mode == "load" and tfn is not None and tfn.get("mut"):
                continue                         # a mutation hook only prepares an action
            out.append({"k": "call", "tgt": tgt, "line": line, "cond": cond, "call": callee})
        out += self._resource_events(path, q, fn)
        if mode == "load":
            for comp in fn.get("jsx") or []:
                tgt = self.component(path, comp)
                if tgt is not None and tgt != node:
                    out.append({"k": "call", "tgt": tgt, "line": fn["e"], "cond": None, "call": f"<{comp}>",
                                "render": True})
        out.sort(key=lambda e: e["line"])
        return out

    def _resource_events(self, path, q, fn):
        out = []
        f = self.sc.files.get(path) or {}
        city = self.city(path)
        names = set(fn.get("names") or [])
        ents_named = sorted({self.entity_by_name[n] for n in names if n in self.entity_by_name})
        ents_w = sorted({self.entity_by_table[t] for t in fn.get("sqlw") or [] if t in self.entity_by_table})
        ents_r = sorted({self.entity_by_table[t] for t in fn.get("sqlr") or [] if t in self.entity_by_table})
        db = {"r": [], "w": []}
        for line, d, what in fn.get("db") or []:
            db[d].append((line, what))
        for s in (f.get("res") or {}).get("signals") or []:
            if not (fn["l"] <= s["line"] <= fn["e"]) or self._owner_fn(path, s["line"]) != q:
                continue
            if s["k"] == "database":
                if s["dir"] in ("r", "w"):
                    db[s["dir"]].append((s["line"], s["what"]))
                continue
            rid = self.signal_resource(path, s)
            if rid is None:
                continue
            kind = {"r": "read", "w": "write"}.get(s["dir"], "external") if s["k"] in ("files", "storage") \
                else "external"
            out.append({"k": kind, "rid": rid, "line": s["line"], "call": s["what"], "shapes": []})
        if fn.get("sqlw") and not db["w"]:
            db["w"].append((fn["l"], "SQL: " + ", ".join(fn["sqlw"][:3])))
        if fn.get("sqlr") and not db["r"]:
            db["r"].append((fn["l"], "SQL: " + ", ".join(fn["sqlr"][:3])))
        dbr = self.res_id(path, "database", "database") if city else None
        if dbr:
            for d, kind in (("r", "read"), ("w", "write")):
                if db[d]:
                    line, what = min(db[d])
                    shapes = (ents_w if d == "w" else ents_r) or ents_named
                    out.append({"k": kind, "rid": dbr, "line": line, "call": what, "shapes": shapes[:6]})
        if fn.get("http"):
            for rid in self.http_resources(path):
                out.append({"k": "external", "rid": rid, "line": fn["http"][0], "call": "HTTP", "shapes": []})
        return out

    def table_events(self, ep: dict) -> list[dict] | None:
        """A route table's handler (`add("GET", "/x", lambda r: q.x(r))`): the calls it makes, resolved."""
        for m, pth, line, refs, ctx in (self.facts.get(ep["_path"]) or {}).get("routes") or []:
            if m == ep["method"] and pth == ep["path"]:
                out = []
                for r in refs:
                    tgt = self.py_resolve(ep["_path"], ctx, r) or self.py_resolve(ep["_path"], None, r)
                    if tgt is not None and all(e["tgt"] != tgt for e in out):
                        out.append({"k": "call", "tgt": tgt, "line": line, "cond": None, "call": r})
                return out
        return None

    def path_helper(self, node) -> bool:
        """A front-end function that only builds a request path (`adminBase = (id) => `/x/${id}``): not a stop."""
        if node[0].endswith(".py") or "." in node[1]:
            return False
        ts = (self.sc.files.get(node[0]) or {}).get("ts") or {}
        return node[1] in (ts.get("bases") or {})

    def guards(self, ep: dict) -> list[str]:
        """The guards of an endpoint: the dependencies of its router and of its handler (`Depends(api_admin)`)."""
        f = self.facts.get(ep["_path"]) or {}
        h = self.handler_node(ep)
        return list(f.get("rguards") or []) + list(((self.fn(h) or {}).get("g") or []) if h else [])

    def handler_node(self, ep: dict):
        path, name = ep["_path"], ep.get("function")
        fns = (self.facts.get(path) or {}).get("fns") or {}
        if not name:
            return None
        if name in fns:
            return (path, name)
        cands = sorted(q for q in fns if q.rsplit(".", 1)[-1] == name)
        return (path, cands[0]) if cands else None


class Tracer:
    def __init__(self, ix: Index):
        self.ix = ix

    def run(self, entry_step: dict, root, mode: str, extra: list[dict] | None = None) -> dict:
        """Steps of one use case: the entry stop, then the walk from `root` (a node) or over `extra` events."""
        self.steps = [entry_step]
        self.visited = {root} if root else set()
        self.truncated = False
        self.partial = False
        at = entry_step["buildingId"]
        if extra is not None:
            self._walk_events(extra, root, 1, 0, at, None, mode, 0)
        elif root is not None:
            self._walk(root, 1, 0, at, None, mode, 0)
        return {"steps": self.steps, "truncated": self.truncated, "partial": self.partial}

    def _walk(self, node, chain, depth, at, cond, mode, rd):
        if chain > MAX_DEPTH:
            self.truncated = True
            return
        self._walk_events(self.ix.events(node, mode), node, chain, depth, at, cond, mode, rd)

    def _walk_events(self, events, node, chain, depth, at, cond, mode, rd):
        ix = self.ix
        for ev in events:
            if len(self.steps) >= MAX_STEPS:
                self.truncated = True
                return
            c = ev.get("cond") or cond
            k = ev["k"]
            if k == "unresolved":
                self.partial = True
                continue
            if k in ("call", "enqueue"):
                tgt = ev["tgt"]
                if tgt in self.visited:
                    continue
                if ev.get("render") and rd >= MAX_RENDER:
                    continue
                self.visited.add(tgt)
                tb = ix.bid(tgt[0])
                nrd = rd + 1 if ev.get("render") else rd
                if k == "call" and (tb == at or tb is None):
                    self._walk(tgt, chain + 1, depth, at, c, mode, nrd)
                    continue
                i = len(self.steps)
                tfn = ix.fn(tgt) or {}
                self.steps.append({"kind": k, "buildingId": tb, "path": tgt[0], "function": tgt[1],
                                   "line": tfn.get("l"), "call": ev["call"], "cond": c, "depth": depth + 1,
                                   "_from": at})
                self._walk(tgt, chain + 1, depth + 1, tb or at, c, mode, nrd)
                if len(self.steps) == i + 1 and k == "call" and \
                        (ev.get("render") or mode == "load" or ix.kind(tgt[0]) not in KEEP_LEAF or
                         tgt[1].endswith("__init__")):
                    self.steps.pop()
            elif k == "http":
                ep = ix.ep[ev["ep"]]
                h = ix.handler_node(ep)
                hb = ix.bid(ep["_path"])
                g = ix.gate_of_ep.get(ep["id"])
                route = ix.routes.get((at, ep["id"])) if at else None
                self.steps.append({"kind": "http", "buildingId": hb, "path": ep["_path"],
                                   "function": h[1] if h else ep.get("function"), "line": ep.get("line"),
                                   "call": f"{ep['method']} {ep['path']}", "cond": c, "depth": depth + 1,
                                   "endpointId": ep["id"], "routeId": route["id"] if route else None,
                                   "gateId": g["id"] if g else None, "_from": at})
                tev = ix.table_events(ep) if h is None else None
                if h is None and tev is None:
                    self.partial = True
                elif h is None:
                    self._walk_events(tev, None, chain + 1, depth + 1, hb or at, c, "back", 0)
                elif h not in self.visited:
                    self.visited.add(h)
                    self._walk(h, chain + 1, depth + 1, hb or at, c, "back", 0)
            else:
                self.steps.append({"kind": k, "buildingId": at, "path": node[0] if node else None,
                                   "function": node[1] if node else None, "line": ev["line"],
                                   "call": ev["call"], "cond": c, "depth": depth + 1, "resourceId": ev["rid"],
                                   "shapes": ev.get("shapes") or [], "_from": at})


# ------------------------------------------------------------------------------------------------------ entries
def _py_entries(ix: Index) -> list[dict]:
    """Entry points of the Python files: endpoints, then the facts' jobs, workers, CLI commands, handlers, registries."""
    out = []
    for e in sorted(ix.sem.endpoints, key=lambda e: (e["_path"], e["path"], e["method"])):
        h = ix.handler_node(e)
        tev = ix.table_events(e) if h is None else None
        hook = actors.is_hook_path(e["path"])
        out.append({"kind": "webhook" if hook else "endpoint", "path": e["_path"], "node": h, "ep": e,
                    "function": h[1] if h else e.get("function"), "line": e.get("line"),
                    "label": f"{e['method']} {e['path']}", "name": f"{'Webhook ' if hook else ''}{e['method']} {e['path']}",
                    "events": tev,
                    "first": {"kind": "http", "call": f"{e['method']} {e['path']}", "endpointId": e["id"],
                              "gateId": (ix.gate_of_ep.get(e["id"]) or {}).get("id")}})
    for path in sorted(ix.facts):
        if not path.endswith(".py"):
            continue
        f = ix.facts[path]
        for en in f.get("entries") or []:
            k = en["k"]
            ctx = en.get("ctx") or None
            if k in ("registry", "registry-fn"):
                if k == "registry-fn":
                    continue
                t = ix.py_type(path, en["cls"]) if en.get("cls") else None
                if t is None:
                    continue
                cls = ((ix.facts.get(t[1]) or {}).get("classes") or {}).get(t[2]) or {}
                steps = []
                for m in flowfacts._RUN_METHODS:
                    got = ix.py_method(t[1], t[2], m)
                    if got and got not in [s["tgt"] for s in steps]:
                        steps.append({"k": "call", "tgt": got, "line": len(steps), "cond": None, "call": f"{t[2]}.{m}"})
                if not steps:
                    continue
                title = cls.get("title") or t[2]
                out.append({"kind": "job", "path": t[1], "node": None, "events": steps, "function": t[2],
                            "line": cls.get("l"), "label": title, "name": f"Etap {title}", "stage": True,
                            "first": {"kind": "call", "call": "etap uruchamiany przez pętlę"}})
                continue
            tgt = ix.py_resolve(path, ctx, en["fn"]) if en.get("fn") else None
            if tgt is None and en.get("fn") and ":" not in en["fn"] and "." in en["fn"]:
                tgt = ix.py_resolve(path, None, en["fn"])
            if tgt is None:
                continue
            fnname = tgt[1].rsplit(".", 1)[-1]
            label = en.get("label") or fnname
            if k == "job":
                trig = en.get("trigger")
                name, first = f"Zadanie {label}", f"harmonogram{': ' + trig if trig else ''}"
            elif k == "worker":
                name, first = f"Wątek {label}", "start w tle"
                k = "worker"
            elif k == "cli":
                name, first = f"Polecenie {label}", f"polecenie {label}"
            elif k == "webhook":
                name, first = f"Wiadomość {label}", f"obsługa wiadomości {label}"
            elif k == "main":
                stem = "/".join(path.rsplit("/", 2)[-2:])
                name, first, label = f"Uruchomienie {stem}", f"python {stem.rsplit('/', 1)[-1]}", stem
                k = "cli"
                en = {**en, "main": True}
            else:
                continue
            out.append({"kind": k, "path": tgt[0], "node": tgt, "function": tgt[1],
                        "line": (ix.fn(tgt) or {}).get("l"), "label": label, "name": name, "declared": path,
                        "first": {"kind": "call", "call": first}, "main": bool(en.get("main")),
                        "trigger": en.get("trigger"), "spawn": en.get("via")})
    return out


def _timers(ix: Index, cli: list[dict], read) -> list[dict]:
    """systemd timers named in the repository: `X.timer` -> `X.service` ExecStart -> a CLI command of the project."""
    out = []
    tracked = ix.sc.tracked
    for p in sorted(tracked):
        if not p.endswith(".timer"):
            continue
        txt = read(p) or ""
        unit = re.search(r"(?m)^\s*Unit\s*=\s*(\S+)", txt)
        svc = (p.rsplit("/", 1)[0] + "/" + unit.group(1)) if unit and "/" in p else (unit.group(1) if unit else
                                                                                      p[:-6] + ".service")
        if svc not in tracked:
            continue
        stxt = read(svc) or ""
        m = re.search(r"(?m)^\s*ExecStart\s*=\s*(.+)$", stxt)
        if not m:
            continue
        toks = [t for t in re.split(r"\s+", m.group(1).strip()) if t and not t.startswith("-")]
        when = re.search(r"(?m)^\s*(OnCalendar|OnUnitActiveSec|OnBootSec)\s*=\s*(.+)$", txt)
        hit = None
        for tok in toks[1:]:
            hit = next((c for c in cli if c["label"] == tok), None)
            if hit:
                break
        if hit is None:
            continue
        name = p.rsplit("/", 1)[-1]
        out.append({"kind": "job", "path": p, "node": hit["node"], "function": hit["function"], "line": 1,
                    "label": name, "name": f"Harmonogram {name}: {hit['label']}", "timer": True,
                    "when": f"{when.group(1)}={when.group(2).strip()}" if when else None,
                    "first": {"kind": "call", "call": f"systemd {when.group(1)}={when.group(2).strip()}" if when
                              else "systemd timer"}, "via": hit, "command": hit["label"]})
    return out


def _ts_entries(ix: Index) -> tuple[list[dict], list[dict]]:
    """Screens (router config, else page buildings) and the user actions reachable from each screen."""
    screens: dict[tuple, dict] = {}
    for path in sorted(ix.facts):
        if path.endswith(".py"):
            continue
        f = ix.facts[path]
        for s in f.get("screens") or []:
            if s.get("comp"):
                lz = (f.get("lazies") or {}).get(s["comp"])
                tgt = None
                if lz:
                    t = ix.tsidx.resolve(path, lz) if ix.tsidx else None
                    if t:
                        tf = (ix.facts.get(t) or {})
                        d = tf.get("default")
                        tgt = (t, d) if d and d in (tf.get("fns") or {}) else None
                tgt = tgt or ix.component(path, s["comp"])
            else:
                t = ix.tsidx.resolve(path, s["spec"]) if ix.tsidx else None
                tf = ix.facts.get(t) or {} if t else {}
                d = tf.get("default")
                tops = [q for q, v in (tf.get("fns") or {}).items() if not v.get("p") and q[:1].isupper()]
                tgt = (t, d if d in (tf.get("fns") or {}) else tops[0]) if t and (d or tops) else None
            if tgt is None:
                continue
            sc_ = screens.setdefault(tgt, {"node": tgt, "paths": [], "line": s["l"], "declared": path})
            p = "/" + s["path"].lstrip("/") if s["path"] else "/"
            if p not in sc_["paths"]:
                sc_["paths"].append(p)
    cities_with_routes = {ix.city(n[0]) for n in screens}
    for b in ix.w["buildings"]:
        path = b["path"]
        named = bool(re.search(r"(?i)(page|screen|view)[^/]*$", path.rsplit("/", 1)[-1]))
        if b["kind"] != "page" and not (named and b["kind"] in ("client", "component")):
            continue
        if path.endswith(".py") or ix.city(path) in cities_with_routes:
            continue
        f = ix.facts.get(path) or {}
        d = f.get("default")
        tops = [q for q, v in (f.get("fns") or {}).items() if not v.get("p") and q[:1].isupper()]
        q = d if d in (f.get("fns") or {}) else (tops[0] if tops else None)
        if q:
            screens.setdefault((path, q), {"node": (path, q), "paths": [], "line": f["fns"][q]["l"],
                                           "declared": path})
    out_s, out_a = [], []
    seen_actions: dict[tuple, dict] = {}
    for key in sorted(screens):
        sc_ = screens[key]
        node = sc_["node"]
        title = _human(node[1].split(".")[-1])
        label = ", ".join(sc_["paths"]) or title
        out_s.append({"kind": "screen", "path": node[0], "node": node, "function": node[1],
                      "line": (ix.fn(node) or {}).get("l"), "label": label, "name": f"Otwarcie ekranu {title}",
                      "screen": title, "routes": list(sc_["paths"]), "declared": sc_["declared"],
                      "first": {"kind": "call", "call": f"otwarcie ekranu {label}"}})
        scr_rec = out_s[-1]
        # components rendered by the screen (a few levels): their actions are the screen's actions
        comps, frontier = {node}, [node]
        for _ in range(MAX_RENDER):
            nxt = []
            for n in frontier:
                fns = (ix.facts.get(n[0]) or {}).get("fns") or {}
                for q, v in fns.items():
                    if q == n[1] or q.startswith(n[1] + "."):
                        for comp in v.get("jsx") or []:
                            t = ix.component(n[0], comp)
                            if t and t not in comps:
                                comps.add(t)
                                nxt.append(t)
            frontier = nxt
        for n in sorted(comps):
            f = ix.facts.get(n[0]) or {}
            for i, a in enumerate(f.get("actions") or []):
                if not a.get("fn") or not (a["fn"] == n[1] or a["fn"].startswith(n[1] + ".")):
                    continue
                akey = (n[0], i)
                if akey in seen_actions:
                    seen_actions[akey]["screens"].append(title)
                    seen_actions[akey]["screen_recs"].append(scr_rec)
                    continue
                lab = a.get("label") or _prop_label(ix, n[0], a)
                handler = a.get("h") or "funkcja w miejscu"
                rec = {"kind": "action", "path": n[0], "node": ("@action", n[0], i), "function": a["fn"],
                       "line": a["l"], "label": lab, "screen": title, "screens": [title], "action": a,
                       "screen_recs": [scr_rec],
                       "trigger": {"event": a["ev"], "element": a["tag"], "label": lab, "handler": handler,
                                   "verb": actors.verb_of(a["ev"])},
                       "first": {"kind": "call", "call": f"{a['ev']} na <{a['tag']}>" + (f" „{lab}”" if lab else "") +
                                 f" → {handler}"}}
                seen_actions[akey] = rec
                out_a.append(rec)
    return out_s, out_a


def _prop_label(ix: Index, path: str, a: dict) -> str | None:
    """`<Child onSave={save} />`: the label of the control in Child that calls its `onSave` prop."""
    if not a["tag"][:1].isupper():
        return None
    t = ix.component(path, a["tag"])
    if t is None:
        return None
    for b in (ix.facts.get(t[0]) or {}).get("actions") or []:
        heads = [r.split(".")[-1] for r in b.get("refs") or []] + [c[0].split(".")[-1] for c in b.get("calls") or []]
        if a["ev"] in heads and b.get("label"):
            return b["label"]
    return None


_RELOADS = {"refetch", "refresh", "reload", "invalidateQueries", "invalidate", "retry", "resetQueries"}


def _action_events(ix: Index, rec: dict) -> list[dict]:
    a, path = rec["action"], rec["path"]
    out = []
    for callee, line in a.get("calls") or []:
        if callee.split(".")[-1] in _RELOADS:
            continue                      # "Spróbuj ponownie": the screen's opening again, not an action
        ep = ix.call_eps.get((path, line, callee)) or ix.bound_endpoint(path, a["fn"], callee)
        if ep is not None and ep in ix.ep:
            out.append({"k": "http", "ep": ep, "line": line, "cond": None, "call": callee})
            continue
        tgt = ix.ts_resolve(path, a["fn"], callee)
        if tgt is not None:
            out.append({"k": "call", "tgt": tgt, "line": line, "cond": None, "call": callee})
    for r in a.get("refs") or []:
        if r.split(".")[-1] in _RELOADS:
            continue
        ep = ix.bound_endpoint(path, a["fn"], r + ".mutate")
        if ep is not None and all(e.get("ep") != ep for e in out):
            out.append({"k": "http", "ep": ep, "line": a["l"], "cond": None, "call": r})
            continue
        tgt = ix.ts_resolve(path, a["fn"], r)
        if tgt is not None and all(e.get("tgt") != tgt for e in out):
            out.append({"k": "call", "tgt": tgt, "line": a["l"], "cond": None, "call": r})
    return out


def _action_label(ix: Index, evs: list[dict], steps: list[dict]) -> str:
    """A name for an action without visible text: a named handler, else the first request it sends."""
    e0 = evs[0]
    if e0.get("tgt"):
        name = e0["tgt"][1].rsplit(".", 1)[-1]
        fn = ix.fn(e0["tgt"]) or {}
        if len(name) > 2 and not fn.get("mut"):
            return name
    for s in steps:
        ep = ix.ep.get(s.get("endpointId") or "")
        if s["kind"] == "http" and ep:
            return f"{ep['method']} {ep['path']}"
    return e0["tgt"][1].rsplit(".", 1)[-1] if e0.get("tgt") else e0["call"]


# -------------------------------------------------------------------------------------------------------- build
def build(built, sc, facts: dict[str, dict], read=None) -> list[dict]:
    """Every use case of the project, with steps and their roads (deterministic, sorted by kind and name)."""
    ix = Index(built, sc, facts)
    tr = Tracer(ix)
    entries = _py_entries(ix)
    clis = [e for e in entries if e["kind"] == "cli" and e.get("node")]
    if read is not None:
        entries += _timers(ix, clis, read)
    scr, acts = _ts_entries(ix)
    clocks = [e for e in entries if e.get("timer") or (e["kind"] == "job" and not e.get("stage"))]
    stage_clock = next((e["label"] for e in clocks if e.get("timer")), None) or (clocks[0]["label"] if clocks else None)
    out = []
    for en in scr + acts + entries:
        bid = ix.bid(en["path"])
        first = {"kind": en["first"]["kind"], "buildingId": bid, "path": en["path"], "function": en["function"],
                 "line": en["line"], "call": en["first"]["call"], "cond": None, "depth": 0, "_from": None}
        for k in ("endpointId", "gateId"):
            if en["first"].get(k):
                first[k] = en["first"][k]
        if en["kind"] == "action":
            evs = _action_events(ix, en)
            if not evs:
                continue
            got = tr.run(first, None, "action", evs)
            if not en["label"]:                # no visible label: the handler it runs, else the request it sends
                en["label"] = _action_label(ix, evs, got["steps"])
                en["trigger"]["label"] = None
        elif en.get("events") is not None:
            got = tr.run(first, None, "back", en["events"])
        elif en["kind"] == "screen":
            got = tr.run(first, en["node"], "load")
        else:
            if en.get("via") and en["via"].get("path") and ix.bid(en["via"]["path"]) != bid:
                # a timer: the stop at the unit file, then the command it starts
                got = tr.run(first, None, "back", [{"k": "call", "tgt": en["node"], "line": 0, "cond": None,
                                                    "call": en["via"]["label"]}])
            else:
                got = tr.run(first, en.get("node"), "back")
        steps = got["steps"]
        if en.get("node") is None and en.get("events") is None and en["kind"] in ("endpoint", "webhook"):
            got["partial"] = True
        if en["kind"] in ("screen", "action") and len(steps) <= 1:
            continue
        if en.get("main") and len(steps) <= 1 and any(c["declared"] == en["declared"] and not c.get("main")
                                                        for c in clis):
            continue                      # `main()` that only dispatches to the subcommands listed on their own
        if en["kind"] == "action" and not any(s["kind"] in ("http", "read", "write", "external") for s in steps):
            continue
        uid = "uc-" + short_hash(f"{en['kind']}:{en['path']}:{en['function']}:{en['label']}:{en.get('line')}")
        who = _actor(ix, en, steps, stage_clock)
        out.append({"id": uid, "name": _process_name(en, who), "kind": en["kind"], "actor": who,
                    "entry": {"path": en["path"], "line": en["line"], "label": en["label"], "function": en["function"],
                              **({"screens": en["screens"]} if en.get("screens") else {}),
                              **({"trigger": en["trigger"]} if en["kind"] == "action" else {}),
                              **({"declared": en["declared"]} if en.get("declared") and en["declared"] != en["path"]
                                 else {})},
                    "steps": steps, "truncated": got["truncated"],
                    "confidence": "partial" if got["truncated"] or got["partial"] else "exact"})
    # the same name twice (two "Zapisz" on one screen): the file tells them apart, then the line
    by_name: dict[str, list[dict]] = {}
    for u in out:
        by_name.setdefault(u["name"], []).append(u)
    for name, group in by_name.items():
        if len(group) < 2:
            continue
        stems = [u["entry"]["path"].rsplit("/", 1)[-1] for u in group]
        for u, st in zip(group, stems):
            u["name"] = f"{name} · {st}" if stems.count(st) == 1 else f"{name} · {st}:{u['entry']['line']}"
    # stable order, unique ids (two entries with the same identity keep the first)
    seen, uniq = set(), []
    for u in sorted(out, key=lambda u: (KIND_ORDER.get(u["kind"], 9), u["name"].lower(), u["id"])):
        if u["id"] in seen:
            continue
        seen.add(u["id"])
        uniq.append(u)
    _geometry(built, ix, uniq)
    return uniq


def _screen_signals(rec: dict) -> list[tuple[str, str]]:
    out = [(r, f"ścieżka ekranu {r}") for r in rec.get("routes") or []]
    out.append((rec["path"], f"plik ekranu {rec['path'].rsplit('/', 1)[-1]}"))
    if rec.get("declared") and rec["declared"] != rec["path"]:
        out.append((rec["declared"], f"trasa w {rec['declared'].rsplit('/', 1)[-1]}"))
    out.append((rec.get("screen") or "", f"ekran {rec.get('screen')}"))
    return out


def _http_signals(ix: Index, steps: list[dict]) -> list[tuple[str, str]]:
    """Guards of the endpoints a front-end trace reaches: the strongest evidence of who may do it."""
    out = []
    for s in steps:
        ep = ix.ep.get(s.get("endpointId") or "") if s["kind"] == "http" else None
        if ep:
            out += [(g, f"woła endpoint {ep['method']} {ep['path']}, który wymaga {g.split(':')[0].split('.')[-1]}")
                    for g in ix.guards(ep)]
    return out


def _actor(ix: Index, en: dict, steps: list[dict], stage_clock: str | None) -> dict:
    """The guessed actor of an entry point (see `actors.py`)."""
    k = en["kind"]
    if k in ("screen", "action"):
        recs = (en.get("screen_recs") or [en])[:1]      # the screen the name tells (a shared control: the first)
        sig = _http_signals(ix, steps)
        for r in recs:
            sig += _screen_signals(r)
        routes = [p for r in recs for p in r.get("routes") or []]
        where = f"ekran {routes[0]}" if routes else f"ekran {en.get('screen')}"
        why = f"akcja na ekranie {routes[0] if routes else en.get('screen')}" if k == "action" else \
            f"{where} w kodzie frontendu"
        return actors.person(sig, routes, why)
    if k in ("endpoint", "webhook") and en.get("ep"):
        ep = en["ep"]
        imports = [v[0] for v in ((ix.facts.get(ep["_path"]) or {}).get("imports") or {}).values() if v and v[0]]
        return actors.endpoint_actor(ep, ix.guards(ep), ix.ep_callers.get(ep["id"], []), k == "webhook", imports)
    if k == "webhook":                                   # a message handler (a bot, a consumer)
        f = ix.facts.get(en.get("declared") or en["path"]) or {}
        imports = [v[0] for v in (f.get("imports") or {}).values() if v and v[0]]
        name = actors.sender_of(en["label"] or "", en["function"], en.get("declared") or en["path"], imports=imports)
        return actors.actor("webhook", name or "System zewnętrzny",
                            f"obsługa wiadomości {en['label']}" + (f" z {name}" if name else ""))
    if k == "job":
        if en.get("timer"):
            return actors.actor("clock", "Zegar (harmonogram)", f"systemd {en.get('when') or 'timer'}")
        if en.get("stage"):
            if stage_clock:
                return actors.actor("clock", "Zegar (harmonogram)", f"etap pętli, pętlę uruchamia {stage_clock}")
            return actors.actor("clock", "Pętla programu", "etap z rejestru, uruchamia go pętla programu")
        trig = en.get("trigger")
        return actors.actor("clock", "Zegar (harmonogram)", f"harmonogram{': ' + trig if trig else ''}")
    if k == "worker":
        if en.get("spawn") == "task":
            return actors.actor("queue", "Kolejka", f"zadanie kolejki {en['label']}")
        where = (en.get("declared") or en["path"]).rsplit("/", 1)[-1]
        return actors.actor("queue", "Wątek w tle", f"wątek startowany w {where}")
    if en.get("main"):
        return actors.actor("cli", "Operator (CLI)", f"uruchomienie pliku {en['label']}")
    return actors.actor("cli", "Operator (CLI)", f"polecenie {en['label']}")


def _process_name(en: dict, who: dict) -> str:
    """The use case's name as a process: who does what, where."""
    k, w, lab = en["kind"], who["label"], en["label"]
    if k == "screen":
        return f"{w} otwiera ekran {en['screen']}"
    if k == "action":
        t = en["trigger"]
        if t.get("label"):
            return f"{w} {t['verb']} „{lab}” na ekranie {en['screen']}"
        el = actors.element_of(t["element"]) or "element"
        verb = "wysyła" if t["event"] == "onSubmit" else t["verb"]
        return f"{w} {verb} {el} na ekranie {en['screen']} ({lab})"
    if k == "endpoint":
        return f"{w} wywołuje {lab}"
    if k == "webhook":
        return f"{w} wysyła webhook {lab}" if en.get("ep") else f"{w} przysyła wiadomość {lab}"
    if k == "job":
        if en.get("timer"):
            return f"Zegar uruchamia {lab}: {en.get('command')}"
        if en.get("stage"):
            return f"{'Zegar' if w.startswith('Zegar') else w} uruchamia etap {lab}"
        return f"Zegar uruchamia zadanie {lab}"
    if k == "worker":
        return f"Kolejka uruchamia zadanie {lab}" if en.get("spawn") == "task" else f"Wątek w tle wykonuje {lab}"
    if en.get("main"):
        return f"Operator uruchamia {lab}"
    return f"Operator uruchamia polecenie {lab}"


def _geometry(built, ix: Index, ucs: list[dict]) -> None:
    """Number the stops, route each from the stop that reaches it, and sum up what the use case touches."""
    net, seg_of = built.net, built.seg_of
    cache: dict = {}

    def path_between(a, b):
        key = (a, b)
        if key not in cache:
            p = net.shown_path(a, b, seg_of) if net is not None else None
            cache[key] = (net.points(p, seg_of), Network.seg_ids(p, seg_of)) if p is not None else ([], [])
        return cache[key]

    area_of = {b["id"]: b["areaId"] for b in ix.w["buildings"]}
    for u in ucs:
        bids, areas, rids, bridges, gates = [], [], [], [], []
        for i, s in enumerate(u["steps"]):
            s["index"] = i
            src = s.pop("_from", None)
            pts, segs = [], []
            if s["kind"] == "http":
                r = next((x for x in ix.w["routes"] if x["id"] == s.get("routeId")), None) if s.get("routeId") else None
                g = ix.gates.get(s.get("gateId")) if s.get("gateId") else None
                if r is not None:
                    pts, segs = r["points"], r["segments"]
                elif i == 0 and g is not None and g.get("bridgeId") and s.get("buildingId"):
                    # the caller comes in: a person of the front end over the bridge, an outside system at the gate
                    outside = (u.get("actor") or {}).get("kind") in ("system", "webhook")
                    starts = [("gate", g["bridgeId"])] if outside else [("head", g["bridgeId"]), ("gate", g["bridgeId"])]
                    pts, segs = path_between(starts[0], ("building", s["buildingId"]))
                    for start in starts:
                        if pts or net is None:
                            break
                        # no shown road there: the planned one (from the bridge, else from its gate), drawn as a line
                        p = net.path(start, ("building", s["buildingId"]))
                        pts, segs = (net.points(p, seg_of), []) if p is not None else ([], [])
                if g is not None:
                    if g["id"] not in gates:
                        gates.append(g["id"])
                    came_over = r is not None or (bool(pts) and (u.get("actor") or {}).get("kind") not in ("system", "webhook"))
                    if g.get("bridgeId") and g["bridgeId"] not in bridges and came_over:
                        bridges.append(g["bridgeId"])
            elif s.get("resourceId"):
                if src:
                    pts, segs = path_between(("building", src), ("resource", s["resourceId"]))
                if s["resourceId"] not in rids:
                    rids.append(s["resourceId"])
            elif src and s.get("buildingId") and src != s["buildingId"]:
                pts, segs = path_between(("building", src), ("building", s["buildingId"]))
            s["points"], s["segments"] = pts, segs
            for k in ("routeId", "endpointId", "resourceId", "gateId"):
                s.setdefault(k, None)
            s.setdefault("shapes", [])
            b = s.get("buildingId")
            if b and b not in bids:
                bids.append(b)
                a = area_of.get(b)
                if a and a not in areas:
                    areas.append(a)
        u["buildings"], u["areas"], u["resources"] = bids, areas, rids
        u["crosses"] = {"bridges": bridges, "gates": gates}
        u["length"] = len(u["steps"])


def summary(u: dict) -> dict:
    """A use case for the list: steps without their roads."""
    out = dict(u)
    out["steps"] = [{k: v for k, v in s.items() if k not in ("points", "segments")} for s in u["steps"]]
    return out


# ------------------------------------------------------------------------------------------------------ service
class UseCaseService:
    """Use cases per project, computed on demand and kept for (sha, world stamp)."""

    def __init__(self, store, worlds):
        self.store, self.worlds = store, worlds
        self._cache: dict[str, tuple] = {}
        self._locks: dict[str, threading.Lock] = {}
        self._glock = threading.Lock()
        self.timings: dict[str, dict] = {}

    def _lock(self, key):
        with self._glock:
            return self._locks.setdefault(key, threading.Lock())

    def get(self, project) -> dict:
        built, sc, _ = self.worlds.get(project)
        stamp = (sc.sha, built.stamp, USECASE_VERSION, flowfacts.FLOW_VERSION)
        with self._lock(project.key):
            cur = self._cache.get(project.key)
            if cur and cur[0] == stamp:
                return cur[1]
            t0 = time.time()
            git = open_repo(project)
            facts = load_facts(self.store, git, sc.files)
            t1 = time.time()

            def read(path):
                blob = sc.tracked.get(path)
                if not blob:
                    return None
                try:
                    return git.cat_blobs([blob]).get(blob, b"").decode("utf-8", "replace")
                except Exception:  # noqa: BLE001 - an unreadable unit file names no timer
                    return None
            ucs = build(built, sc, facts, read)
            t2 = time.time()
            lst = [summary(u) for u in ucs]
            raw = json.dumps(lst, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            full = {u["id"]: u for u in ucs}
            data = {"list": raw, "gz": gzip.compress(raw, 6), "full": full,
                    "etag": f'"uc-{project.key}-{sc.sha[:12]}-{built.stamp}-v{USECASE_VERSION}{flowfacts.FLOW_VERSION}"'}
            self.timings[project.key] = {"facts": round(t1 - t0, 3), "trace": round(t2 - t1, 3),
                                         "total": round(time.time() - t0, 3), "count": len(ucs),
                                         "listBytes": len(raw), "listGz": len(data["gz"])}
            self._cache[project.key] = (stamp, data)
            return data
