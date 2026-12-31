"""Abstractions of a world (docs/contract.md, "Abstractions: interfaces, strategies, ports"): explicit interfaces,
abstract classes and protocols with their implementations, strategy families without an interface (sibling modules or
classes dispatched through a registry) and the facades of estates; each with its users and one role (`port`,
`strategy`, `base`). Deterministic, no model, from the analysed facts of the scan (analyze_py.py, analyze_ts.py)."""
from __future__ import annotations

import math
import posixpath
from types import SimpleNamespace

from .layout import short_hash

ROLE_ORDER = ("port", "strategy", "base")
KIND_ORDER = ("interface", "abstract", "protocol", "family", "facade")
# method names too common to match a protocol structurally on their own
GENERIC_METHODS = {"run", "__call__", "call", "get", "set", "close", "open", "read", "write", "send", "start", "stop",
                   "update", "handle", "execute", "apply", "process", "render", "build", "load", "save", "main",
                   "reset", "clear", "next", "init", "setup", "dispose", "emit", "on", "off"}
_ABC_BASES = {"ABC"}
_PROTOCOL_BASES = {"Protocol"}
_NOT_FAMILY_BASES = {"Exception", "BaseException", "RuntimeError", "ValueError", "KeyError", "Enum", "IntEnum",
                     "StrEnum", "BaseModel", "TypedDict", "NamedTuple", "object", "Error", "TypeError", "OSError"}
MAX_IMPLS = 60
MAX_USERS = 80


def declares_contract(classes: list[dict]) -> bool:
    """A Python class list holds an interface: abstract methods, methods that only raise NotImplementedError, or a
    Protocol with methods (such a file stays a building even when the rest of it is data shapes)."""
    for c in classes:
        if c.get("abstract") or c.get("notimpl") or (set(c.get("bases") or []) & _PROTOCOL_BASES and c.get("methods")):
            return True
    return False


def _module_name(path: str) -> str:
    """`pkg/mod.py` -> `mod`, `pkg/sub/__init__.py` -> `sub`, `x/index.ts` -> `x`."""
    base = path.rsplit("/", 1)[-1]
    stem = base.split(".", 1)[0]
    if stem in ("__init__", "index"):
        return posixpath.basename(posixpath.dirname(path)) or stem
    return stem


def _module_parent(path: str) -> str:
    """The directory a module is a member of: its own directory, or the parent of a package's `__init__`/`index`."""
    d = posixpath.dirname(path)
    stem = path.rsplit("/", 1)[-1].split(".", 1)[0]
    return posixpath.dirname(d) if stem in ("__init__", "index") else d


class _Defs:
    """Where a name a file uses is defined: its own classes and interfaces, its imports (followed through
    re-exports), else the only definition of that name in the component."""

    def __init__(self, files: dict, resolved: dict, py_symbols: dict):
        self.files, self.resolved, self.py_symbols = files, resolved, py_symbols
        self.classes: dict[str, dict[str, dict]] = {}      # path -> name -> class facts (py classes, ts classes)
        self.ifaces: dict[str, dict[str, dict]] = {}       # path -> name -> ts interface facts
        by_name: dict[tuple[str, str], list[str]] = {}
        for path, f in files.items():
            py, ts = f.get("py") or {}, (f.get("ts") or {}).get("abstr") or {}
            cl = {c["name"]: c for c in py.get("classes") or []}
            cl.update({c["name"]: c for c in ts.get("classes") or []})
            ifs = {i["name"]: i for i in ts.get("interfaces") or []}
            for c in (f.get("java") or {}).get("classes") or []:       # in the shape of the ts facts
                if c["decl"] == "interface":
                    ifs[c["name"]] = {"name": c["name"], "line": c["line"], "methods": c["methods"], "members": len(c["methods"])}
                elif c["decl"] in ("class", "enum", "record"):
                    cl[c["name"]] = {"name": c["name"], "line": c["line"], "abstract": c["abstract"], "methods": c["methods"],
                                     "extends": next((x for x in c["bases"][:len(c["extends"])]), None),
                                     "implements": c["bases"][len(c["extends"]):]}
            self.classes[path] = cl
            self.ifaces[path] = ifs
            for n in list(cl) + list(self.ifaces[path]):
                by_name.setdefault((f["component"], n), []).append(path)
        self.unique = {k: v[0] for k, v in by_name.items() if len(set(v)) == 1}

    def defines(self, path: str, name: str) -> bool:
        return name in self.classes.get(path, {}) or name in self.ifaces.get(path, {})

    def follow(self, path: str, name: str, depth: int = 0) -> str | None:
        """The file defining `name` as seen from `path` (through `from x import name` and re-exports)."""
        if self.defines(path, name):
            return path
        if depth >= 4:
            return None
        t = (self.py_symbols.get(path) or {}).get(name)
        if t is not None:
            got = self.follow(t, name, depth + 1)
            if got:
                return got
        for t2, _type_only, names in self.resolved.get(path, ()):
            if t2 == path or t2 not in self.files:
                continue
            if names is None and "py" in self.files.get(path, {}):
                continue                            # `import pkg`: names come through `pkg.X` (handled by callers)
            if names is None or name in names:
                got = self.follow(t2, name, depth + 1)
                if got:
                    return got
        return None

    def resolve(self, path: str, name: str) -> str | None:
        """`follow`, falling back to the only definition of the name in the file's component."""
        got = self.follow(path, name)
        if got:
            return got
        comp = self.files.get(path, {}).get("component")
        return self.unique.get((comp, name))

    def module_of(self, path: str, alias: str) -> str | None:
        """The module file an alias names in `path` (`from pkg import mod`, `import * as mod`)."""
        t = (self.py_symbols.get(path) or {}).get(alias)
        if t is not None and not self.defines(t, alias):
            return t
        f = self.files.get(path, {})
        for im in (f.get("ts") or {}).get("imports") or []:
            if im.get("alias") == alias:
                for t2, _ty, _names in self.resolved.get(path, ()):
                    if t2 in self.files and _module_name(t2) and self._spec_hits(path, im["spec"], t2):
                        return t2
        return None

    def _spec_hits(self, path: str, spec: str, target: str) -> bool:
        tail = spec.rstrip("/").rsplit("/", 1)[-1].split(".", 1)[0]
        return _module_name(target) == tail or target.rsplit("/", 1)[-1].split(".", 1)[0] == tail


def build(s: SimpleNamespace, buildings: list[dict], areas: list[dict], ident=lambda p: p) -> list[dict]:
    """`World.abstractions` from the semantic pass `s` (world.py) and the placed buildings and areas."""
    files = s.files
    by_path = {b["path"]: b for b in buildings}
    owner = {x: m for x, (m, _k) in s.hs.owner.items()}

    def bid_of(path: str | None) -> str | None:
        if path is None:
            return None
        b = by_path.get(path) or by_path.get(owner.get(path, ""))
        return b["id"] if b else None

    area_by_id = {a["id"]: a for a in areas}

    def chain(area_id: str | None) -> list[str]:
        out = []
        while area_id and area_id in area_by_id:
            out.append(area_id)
            area_id = area_by_id[area_id]["parentId"]
        return out

    b_area = {b["id"]: b["areaId"] for b in buildings}
    city_paths = {}
    for a in areas:
        city_paths.setdefault(a["cityId"], []).append(a)

    def area_of_path(path: str) -> str | None:
        b = bid_of(path)
        if b:
            return b_area.get(b)
        d = posixpath.dirname(path)
        best = None
        for a in areas:
            if d == a["path"] or d.startswith(a["path"] + "/"):
                if best is None or len(a["path"]) > len(best["path"]):
                    best = a
        return best["id"] if best else None

    defs = _Defs(files, s.resolved, s.py_symbols)
    abstractions: dict[str, dict] = {}           # id -> record (private keys start with _)

    def add(kind: str, name: str, path: str, line, methods: list[str], key: str | None = None) -> dict:
        aid = "ab-" + short_hash(f"{kind}:{ident(path)}:{key or name}")
        rec = abstractions.get(aid)
        if rec is None:
            rec = {"id": aid, "name": name, "kind": kind, "role": "base", "buildingId": bid_of(path), "path": path,
                   "line": line, "methods": list(methods)[:30], "implementations": [], "users": [],
                   "registryBuildingId": None, "_impl": {}, "_users": set(), "_cls": (path, name)}
            abstractions[aid] = rec
        return rec

    def add_impl(rec: dict, path: str, name: str, structural: bool) -> None:
        if (path, name) == rec["_cls"]:
            return
        cur = rec["_impl"].get((path, name))
        if cur is None or (cur and not structural):
            rec["_impl"][(path, name)] = structural

    # ---- subclass graph over every analysed class (python bases, ts extends / implements)
    children: dict[tuple[str, str], list[tuple[str, str]]] = {}
    implementers: dict[tuple[str, str], list[tuple[str, str]]] = {}
    for path in sorted(files):
        for name, c in sorted(defs.classes[path].items()):
            bases = c.get("bases")
            if bases is None:                                   # ts class
                bases = [c["extends"]] if c.get("extends") else []
                for iface in c.get("implements") or []:
                    t = defs.resolve(path, iface)
                    if t is not None:
                        implementers.setdefault((t, iface), []).append((path, name))
            for bname in bases:
                t = defs.resolve(path, bname) if bname else None
                if t is None and bname and "." not in bname:
                    continue
                if t is not None and (t, bname) != (path, name):
                    children.setdefault((t, bname), []).append((path, name))

    def descendants(key: tuple[str, str]) -> list[tuple[str, str]]:
        out, todo, seen = [], list(children.get(key, [])), {key}
        while todo:
            k = todo.pop(0)
            if k in seen:
                continue
            seen.add(k)
            c = defs.classes.get(k[0], {}).get(k[1], {})
            own_abstract = bool(c.get("abstract") is True or (isinstance(c.get("abstract"), list) and c["abstract"]))
            intermediate = k[1].startswith("_") and bool(children.get(k))    # a private step between base and leaves
            if not own_abstract and not intermediate:
                out.append(k)
            todo.extend(children.get(k, []))
        return out

    def is_py(path: str) -> bool:
        return "py" in files.get(path, {})

    # ---- explicit: python ABC / abstract methods / NotImplementedError bases, Protocols; ts interfaces, abstract classes
    protocols = []
    for path in sorted(files):
        for name, c in sorted(defs.classes[path].items()):
            if is_py(path):
                bases = set(c.get("bases") or [])
                meta = (c.get("kwargs") or {}).get("metaclass", "")
                abstract = list(c.get("abstract") or [])
                notimpl = list(c.get("notimpl") or [])
                if bases & _PROTOCOL_BASES:
                    rec = add("protocol", name, path, c.get("line"), c.get("methods") or [])
                    protocols.append((rec, path, c))
                elif abstract or ((bases & _ABC_BASES or "ABCMeta" in meta) and c.get("methods")) or \
                        (notimpl and children.get((path, name))):
                    add("abstract", name, path, c.get("line"), abstract + [m for m in notimpl if m not in abstract]
                        or c.get("methods") or [])
            elif c.get("abstract") is True:
                add("abstract", name, path, c.get("line"), c.get("abstractMethods") or c.get("methods") or [])
        for name, i in sorted(defs.ifaces[path].items()):
            # an interface with methods, implemented by a class, or mostly methods and given as values (a record of
            # data with one callback is no interface)
            if i.get("methods") and (implementers.get((path, name)) or
                                     (len(i["methods"]) * 2 >= i.get("members", 0) and
                                      _typed_users(files, defs, path, name))):
                add("interface", name, path, i.get("line"), i["methods"])

    # explicit implementations: subclasses (all non-abstract descendants), `implements`, typed values
    for rec in list(abstractions.values()):
        key = rec["_cls"]
        for k in descendants(key):
            add_impl(rec, k[0], k[1], False)
        for k in implementers.get(key, []):
            add_impl(rec, k[0], k[1], False)
            for d in descendants(k):
                add_impl(rec, d[0], d[1], False)
    for path in sorted(files):
        py = files[path].get("py") or {}
        for t in py.get("typed") or []:
            tf = defs.resolve(path, t["type"])
            cf = defs.resolve(path, t["cls"]) if t.get("cls") else None
            for rec in abstractions.values():
                if rec["_cls"] == (tf, t["type"]) and cf:
                    add_impl(rec, cf, t["cls"], rec["kind"] == "protocol" and (cf, t["cls"]) not in
                             {(k[0], k[1]) for k in descendants(rec["_cls"])})
        # a value declared as the interface: one implementation per file (a literal before a factory of it)
        chosen: dict[tuple, dict] = {}
        for t in ((files[path].get("ts") or {}).get("abstr") or {}).get("typed") or []:
            key = (defs.resolve(path, t["type"]), t["type"])
            if key not in chosen or (chosen[key].get("factory") and not t.get("factory")):
                chosen[key] = t
        for key, t in chosen.items():
            for rec in abstractions.values():
                if rec["_cls"] == key and not any(p == path for p, _n in rec["_impl"]):
                    add_impl(rec, path, t["var"], False)
    # structural implementations of protocols: classes of the component defining all the protocol's methods
    comp_classes: dict[str, list[tuple[str, str, dict]]] = {}
    for path in sorted(files):
        if is_py(path):
            for name, c in defs.classes[path].items():
                comp_classes.setdefault(files[path]["component"], []).append((path, name, c))
    for rec, path, c in protocols:
        need = set(c.get("methods") or [])
        if not need or (len(need) <= 2 and need <= GENERIC_METHODS):
            continue
        for p2, n2, c2 in comp_classes.get(files[path]["component"], []):
            if (p2, n2) == (path, c["name"]) or set(c2.get("bases") or []) & _PROTOCOL_BASES:
                continue
            if need <= set(c2.get("methods") or []):
                add_impl(rec, p2, n2, True)
    # TS interfaces without implementations dropped above; python ABCs and Protocols stay even without any

    # ---- registries: what each registry names (classes or modules)
    registries = []                            # (path, var, line, [(kind, file, name)])
    for path in sorted(files):
        f = files[path]
        regs = (f.get("py") or {}).get("registries") or ((f.get("ts") or {}).get("abstr") or {}).get("registries") or []
        for r in regs:
            entries = []
            for nm in r["names"]:
                head, _, tail = nm.rpartition(".")
                if head:                                  # mod.Cls or pkg.mod
                    mf = defs.module_of(path, head.rsplit(".", 1)[-1])
                    if mf and defs.defines(mf, tail):
                        entries.append(("class", mf, tail))
                        continue
                    mf2 = defs.module_of(path, tail)
                    if mf2:
                        entries.append(("module", mf2, tail))
                    continue
                cf = defs.resolve(path, nm)
                if cf is not None:
                    entries.append(("class", cf, nm))
                    continue
                mf = defs.module_of(path, nm)
                if mf is not None:
                    entries.append(("module", mf, nm))
            if len(entries) >= 2:
                registries.append((path, r.get("var"), r.get("line"), entries))
        for d in (f.get("py") or {}).get("dyn_imports") or []:
            pkg_dir = _dyn_dir(path, d["prefix"], files)
            if pkg_dir is None:
                continue
            mods = sorted(p for p in files if p != path and _module_parent(p) == pkg_dir
                          and not _module_name(p).startswith("_"))
            if len(mods) >= 2:
                registries.append((path, None, d.get("line"), [("module", m, _module_name(m)) for m in mods]))

    for path, var, line, entries in registries:
        classes = [(e[1], e[2]) for e in entries if e[0] == "class"]
        modules = sorted({e[1] for e in entries if e[0] == "module"})
        hit = False
        for aid, rec in sorted(abstractions.items()):
            n = sum(1 for k in classes if k in rec["_impl"])
            if n >= 2 and (rec["registryBuildingId"] is None or n > rec.get("_regn", 0)):
                rec["registryBuildingId"], rec["_regn"] = bid_of(path), n
                hit = True
        if hit:
            continue
        if len(set(classes)) >= 2:
            _class_family(classes, path, var, line, defs, children, descendants, add, add_impl, abstractions, bid_of)
        if len(modules) >= 2:
            _module_family(modules, path, var, line, files, add, add_impl, bid_of)

    # ---- facades: the single entrance of a sealed estate, or a package file most outside imports go through
    in_sub: dict[str, set[str]] = {}
    for b in buildings:
        for a in chain(b["areaId"]):
            in_sub.setdefault(a, set()).add(b["path"])
    facade_at: set[str] = set()
    for a in sorted(areas, key=lambda a: (not a["boundary"]["sealed"], a["depth"] if a["boundary"]["sealed"] else -a["depth"],
                                          a["id"])):
        ent = a["boundary"]["entrances"]
        paths = in_sub.get(a["id"], set())
        e_path = None
        if a["boundary"]["sealed"] and len(ent) == 1:
            e_path = next((b["path"] for b in buildings if b["id"] == ent[0]), None)
        else:
            e_path = _package_facade(a, paths, buildings, s)
        if e_path is None or e_path in facade_at:
            continue
        outside_users = sorted(x for x in s.imports_in.get(e_path, ()) if x not in paths)
        inside = sorted(x for x in s.imports_out.get(e_path, ()) if x in paths)
        if len(outside_users) < 2 or not inside:            # one importer is wiring, not a port
            continue
        names = set()
        for u in outside_users:
            for t, _ty, nm in s.resolved.get(u, ()):
                if (t == e_path or owner.get(t) == e_path) and nm:
                    names |= set(nm)
        rec = add("facade", a["name"], e_path, 1, sorted(names), key="facade:" + a["path"])
        rec["_area"] = a["id"]
        facade_at.add(e_path)
        for x in inside:
            add_impl(rec, x, _module_name(x), False)
        rec["_users"].update(outside_users)

    # ---- users: buildings importing the abstraction's name (directly or through re-exports)
    by_cls = {rec["_cls"]: rec for rec in abstractions.values() if rec["kind"] not in ("facade",)
              and not rec.get("_family_mod")}
    for path in sorted(s.bfiles):
        f = files[path]
        py_names = set((f.get("py") or {}).get("names") or [])
        for t, _ty, names in s.resolved.get(path, ()):
            if t not in files:
                continue
            cand = names if names is not None else (py_names if "py" in f else set())
            for n in cand:
                tf = defs.follow(t, n)
                rec = by_cls.get((tf, n)) if tf else None
                if rec is not None:
                    rec["_users"].add(path)
    for rec in abstractions.values():
        if rec.get("_family_mod") and rec["buildingId"]:
            rpath = rec["path"]
            rec["_users"].update(x for x in s.imports_in.get(rpath, ()))

    # ---- finish: ids, roles
    out = []
    for rec in abstractions.values():
        impl_paths = {p for p, _n in rec["_impl"]}
        if rec["kind"] == "interface" and not rec["_impl"]:
            continue
        users0 = {u for u in rec["_users"] if u not in impl_paths and u != rec["path"]}
        if rec["kind"] == "interface" and impl_paths <= {rec["path"]} and not users0:
            continue                       # a type of its own file only (a hook's return type): no abstraction
        impls = []
        for (p, n), structural in sorted(rec["_impl"].items(), key=lambda kv: (kv[0][0], kv[0][1])):
            impls.append({"buildingId": bid_of(p), "name": n, "path": p, "structural": bool(structural)})
        users = sorted({bid_of(u) for u in rec["_users"] if u not in impl_paths and u != rec["path"]} - {None})
        rec["implementations"] = impls[:MAX_IMPLS]
        rec["users"] = users[:MAX_USERS]
        rec["role"], rec["_why"] = _role(rec, impls, users, area_of_path, chain, b_area, rec.get("_area"))
        out.append({k: v for k, v in rec.items() if not k.startswith("_")})
    out.sort(key=lambda r: (KIND_ORDER.index(r["kind"]), r["path"], r["line"] or 0, r["name"]))
    return out


def _typed_users(files, defs, path, name) -> bool:
    for p, f in files.items():
        for t in ((f.get("ts") or {}).get("abstr") or {}).get("typed") or []:
            if t["type"] == name and defs.resolve(p, name) == path:
                return True
    return False


def _dyn_dir(path: str, prefix: str, files: dict) -> str | None:
    """The package directory an `import_module(f"<prefix>{x}")` loads from."""
    if prefix.startswith("{__name__}"):
        if path.rsplit("/", 1)[-1].split(".", 1)[0] != "__init__":
            return None
        return posixpath.dirname(path)
    dotted = prefix.rstrip(".").replace(".", "/")
    if not dotted:
        return None
    dirs = sorted({posixpath.dirname(p) for p in files if posixpath.dirname(p).endswith("/" + dotted)
                   or posixpath.dirname(p) == dotted})
    return dirs[0] if len(dirs) == 1 else None


def _module_names(f: dict) -> set[str]:
    """Public top-level names a module offers: functions, classes and constants (python) or exports (ts)."""
    py = f.get("py")
    if py:
        out = {n for n in (py.get("topfuncs") or {}) if not n.startswith("_")}
        out |= {c["name"] for c in py.get("classes") or [] if not c["name"].startswith("_")}
        out |= {n for n in py.get("consts") or [] if not n.startswith("_")}
        return out
    ts = f.get("ts") or {}
    return {x for x in ts.get("exports") or [] if x != "default"}


def _module_family(modules, rpath, var, line, files, add, add_impl, bid_of) -> None:
    """Sibling modules named by one registry offering the same set of two or more public names."""
    by_dir: dict[str, list[str]] = {}
    for m in modules:
        by_dir.setdefault(_module_parent(m), []).append(m)
    for d, mods in sorted(by_dir.items()):
        if len(mods) < 2:
            continue
        sets = {m: _module_names(files[m]) for m in mods}
        freq: dict[str, int] = {}
        for ns in sets.values():
            for n in ns:
                freq[n] = freq.get(n, 0) + 1
        need = max(2, math.ceil(0.6 * len(mods)))
        core = {n for n, c in freq.items() if c >= need}
        members = [m for m in mods if len(core & sets[m]) >= max(2, math.ceil(0.6 * len(core)))]
        common = sorted(set.intersection(*(sets[m] for m in members))) if members else []
        if len(common) < 2:
            common = sorted(core)
        if len(common) < 2 or len(members) < 2:
            continue
        name = var or posixpath.basename(d) or d
        rec = add("family", name, rpath, line, common, key=f"modules:{d}")
        rec["_family_mod"] = True
        rec["registryBuildingId"] = bid_of(rpath)
        for m in members:
            add_impl(rec, m, _module_name(m), False)


def _class_family(classes, rpath, var, line, defs, children, descendants, add, add_impl, abstractions, bid_of) -> None:
    """Classes named by one registry: their common base (with a method the subclasses override) becomes a family;
    without a common base, the registry itself when the classes share two or more public methods."""
    parents: dict[tuple[str, str], list[tuple[str, str]]] = {}
    for par, kids in children.items():
        for k in kids:
            parents.setdefault(k, []).append(par)
    common = None
    for k in classes:
        ps = set(parents.get(k, []))
        common = ps if common is None else common & ps
    for base in sorted(common or ()):
        if base[1] in _NOT_FAMILY_BASES:
            continue
        bc = defs.classes.get(base[0], {}).get(base[1], {})
        bm = set(bc.get("methods") or [])
        kids = descendants(base)
        over = sorted({m for k in kids for m in (defs.classes.get(k[0], {}).get(k[1], {}).get("methods") or [])} & bm)
        if not over:
            continue
        if any(r["_cls"] == base for r in abstractions.values()):
            continue
        rec = add("family", base[1], base[0], bc.get("line"), over)
        rec["registryBuildingId"] = bid_of(rpath)
        for k in kids:
            add_impl(rec, k[0], k[1], False)
        return
    meth = None
    for k in classes:
        ms = set(defs.classes.get(k[0], {}).get(k[1], {}).get("methods") or [])
        meth = ms if meth is None else meth & ms
    if meth and len(meth) >= 2 and len({k[0] for k in classes}) >= 2:
        rec = add("family", var or "registry", rpath, line, sorted(meth), key=f"classes:{var}")
        rec["registryBuildingId"] = bid_of(rpath)
        rec["_cls"] = (rpath, "__registry__:" + str(var))
        rec["_family_mod"] = True
        for k in classes:
            add_impl(rec, k[0], k[1], False)


def _package_facade(a: dict, paths: set[str], buildings: list[dict], s) -> str | None:
    """The package file (`__init__.py`, `index.*`) of an open estate when it re-exports the estate (imports two or
    more of its buildings) and most imports from outside into the estate go through it (at least two importers)."""
    cands = [p for p in paths if posixpath.dirname(p) == a["path"] and
             p.rsplit("/", 1)[-1].split(".", 1)[0] in ("__init__", "index")]
    if len(cands) != 1:
        return None
    e = cands[0]
    inside = [x for x in s.imports_out.get(e, ()) if x in paths]
    if len(inside) < 2:
        return None
    through, total = 0, 0
    importers = set()
    for p in paths:
        outs = [x for x in s.imports_in.get(p, ()) if x not in paths]
        total += len(outs)
        if p == e:
            through += len(outs)
            importers.update(outs)
    if len(importers) < 2 or total == 0 or through * 10 < total * 6:
        return None
    return e


def _role(rec, impls, users, area_of_path, chain, b_area, facade_area) -> tuple[str, list[str]]:
    """port / strategy / base, in this order (docs/contract.md)."""
    if rec["kind"] == "facade":
        return "port", ["facade"]
    n = len(impls)
    if n >= 2 and (rec["registryBuildingId"] or rec["kind"] == "family"):
        return "strategy", ["registry"]
    home = area_of_path(rec["path"])

    def inside(i) -> bool:
        a = b_area.get(i["buildingId"]) if i["buildingId"] else area_of_path(i["path"])
        return home in chain(a)

    if home and len(users) >= 2 and n:
        out_u = sum(1 for u in users if home not in chain(b_area.get(u)))
        in_i = sum(1 for i in impls if inside(i))
        if out_u * 2 >= len(users) and in_i * 2 >= n:
            return "port", ["users-outside"]
    if n >= 2:
        return "strategy", ["implementations"]
    return "base", []
