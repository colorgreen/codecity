"""Facts of one Python file from `ast`: imports, routes (decorators and route tables), routers, classes, SQL.

Everything returned is plain JSON (cached by blob sha); cross-file linking happens in `world.py`.
"""
from __future__ import annotations

import ast
import re

HTTP_METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")
_DECORATOR_METHODS = {m.lower(): m for m in HTTP_METHODS}
_ROUTER_CTORS = {"APIRouter": "prefix", "FastAPI": None, "Blueprint": "url_prefix", "Flask": None, "Router": "prefix"}
_INCLUDE = {"include_router": "prefix", "register_blueprint": "url_prefix"}
_WRITE_ATTRS = {"add", "add_all", "delete", "merge", "bulk_save_objects", "bulk_insert_mappings",
                "bulk_update_mappings"}
_SKIP_PARAM_CALLS = {"Depends", "Query", "Path", "Header", "Cookie", "Security", "File", "Form", "BackgroundTasks"}

_SQL_WRITE = re.compile(r"\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+[\"`]?([A-Za-z_]\w*)")
_SQL_READ = re.compile(r"\b(?:FROM|JOIN)\s+[\"`]?([A-Za-z_]\w*)")
_SQL_CREATE = re.compile(r"\bCREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\"`]?([A-Za-z_]\w*)[\"`]?\s*\(", re.I)
_SQL_ALTER = re.compile(r"\bALTER\s+TABLE\s+[\"`]?([A-Za-z_]\w*)[\"`]?\s+ADD\s+(?:COLUMN\s+)?[\"`]?([A-Za-z_]\w*)[\"`]?\s*([A-Za-z]*)", re.I)
_SQL_HINT = re.compile(r"\b(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|REPLACE)\b")
_SQL_KEYWORDS = {"select", "where", "set", "values", "the", "a", "an", "json_each", "pragma_table_info"}


def _name(node) -> str | None:
    """Dotted name of a Name/Attribute/Call(func) node."""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = _name(node.value)
        return f"{base}.{node.attr}" if base else node.attr
    if isinstance(node, ast.Call):
        return _name(node.func)
    return None


def _last(name: str | None) -> str | None:
    return name.rsplit(".", 1)[-1] if name else None


def _const_str(node) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _kw(call: ast.Call, key: str):
    for k in call.keywords:
        if k.arg == key:
            return k.value
    return None


def _short(node, limit: int = 60) -> str:
    try:
        s = ast.unparse(node)
    except Exception:  # noqa: BLE001 - unparse of odd nodes
        return "?"
    return s if len(s) <= limit else s[:limit - 1] + "…"


def _type_names(node) -> list[str]:
    """Class names mentioned in an annotation (Optional[X], list[X], X | None ...)."""
    out = []
    for n in ast.walk(node) if node is not None else ():
        if isinstance(n, ast.Name) and n.id[:1].isupper():
            out.append(n.id)
        elif isinstance(n, ast.Attribute) and n.attr[:1].isupper():
            out.append(n.attr)
        elif isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value[:1].isupper() and n.value.isidentifier():
            out.append(n.value)
    skip = {"Optional", "List", "Dict", "Union", "Any", "Annotated", "Literal", "Sequence", "Iterable", "Set", "Tuple",
            "Mapped", "None", "Response", "JSONResponse", "StreamingResponse", "FileResponse", "HTMLResponse",
            "RedirectResponse", "PlainTextResponse", "Request", "Session", "AsyncSession", "UploadFile"}
    return [n for n in out if n not in skip]


class _Visitor(ast.NodeVisitor):
    def __init__(self):
        self.imports: list[dict] = []
        self.routers: list[dict] = []
        self.includes: list[dict] = []
        self.routes: list[dict] = []
        self.classes: list[dict] = []
        self.functions: dict[str, int] = {}
        self.params: dict[str, list[dict]] = {}      # top-level function / class -> parameters (constructor)
        self.consts: list[tuple[str, int]] = []
        self.names: set[str] = set()
        self.writes_orm = False
        self.main = False
        self._depth = 0          # function nesting depth (imports inside functions are lazy)
        self._type_checking = 0
        self.registries: list[dict] = []     # collections of 2+ classes / modules / instances (abstractions.py)
        self.typed: list[dict] = []          # `x: Proto = Cls()`: a value declared as an abstraction
        self.dyn_imports: list[dict] = []    # importlib.import_module(f"pkg.{x}") prefixes
        self.getattrs: set[str] = set()      # getattr(obj, "NAME") constant names

    # imports
    def visit_Import(self, node):
        for a in node.names:
            self.imports.append({"module": a.name, "names": [], "alias": a.asname or a.name.split(".")[0],
                                 "level": 0, "line": node.lineno, "lazy": bool(self._depth),
                                 "typing": bool(self._type_checking)})

    def visit_ImportFrom(self, node):
        if node.module == "__future__":
            return
        self.imports.append({"module": node.module or "", "level": node.level or 0, "line": node.lineno,
                             "names": [[a.name, a.asname or a.name] for a in node.names],
                             "lazy": bool(self._depth), "typing": bool(self._type_checking)})

    def visit_If(self, node):
        test = _short(node.test, 200)
        if "TYPE_CHECKING" in test:
            self._type_checking += 1
            for n in node.body:
                self.visit(n)
            self._type_checking -= 1
            for n in node.orelse:
                self.visit(n)
            return
        if "__name__" in test and "__main__" in test:
            self.main = True
        self.generic_visit(node)

    # functions and route decorators
    def _visit_func(self, node):
        if self._depth == 0:
            self.functions.setdefault(node.name, node.lineno)
            self.params.setdefault(node.name, _params(node))
        for dec in node.decorator_list:
            self._route_decorator(dec, node)
        self._depth += 1
        self.generic_visit(node)
        self._depth -= 1

    visit_FunctionDef = _visit_func
    visit_AsyncFunctionDef = _visit_func

    def _route_decorator(self, dec, fn):
        if not isinstance(dec, ast.Call) or not isinstance(dec.func, ast.Attribute):
            return
        attr = dec.func.attr
        owner = _name(dec.func.value)
        if attr in _DECORATOR_METHODS:
            methods = [_DECORATOR_METHODS[attr]]
        elif attr in ("route", "api_route"):
            m = _kw(dec, "methods")
            methods = [s.upper() for s in (_const_str(e) for e in getattr(m, "elts", []) or []) if s] or ["GET"]
        else:
            return
        path = _const_str(dec.args[0]) if dec.args else _const_str(_kw(dec, "path"))
        if path is None:
            return
        # request body candidates: annotated params that are not Depends(...)/Query(...)/...
        req_candidates = []
        all_args = fn.args.args + fn.args.kwonlyargs
        defaults = [None] * (len(fn.args.args) - len(fn.args.defaults)) + list(fn.args.defaults) + list(fn.args.kw_defaults)
        for arg, default in zip(all_args, defaults):
            if arg.annotation is None:
                continue
            if isinstance(default, ast.Call) and _last(_name(default.func)) in _SKIP_PARAM_CALLS:
                continue
            ann = _short(arg.annotation, 200)
            if "Depends" in ann:
                continue
            req_candidates += _type_names(arg.annotation)
        rm = _kw(dec, "response_model")
        resp = _type_names(rm) if rm is not None else _type_names(fn.returns)
        for method in methods:
            self.routes.append({"method": method, "path": path, "router": owner, "function": fn.name,
                                "line": fn.lineno, "request": req_candidates[:3], "response": resp[:3],
                                "style": "decorator"})

    # classes
    def visit_ClassDef(self, node):
        if self._depth == 0:
            self.classes.append(_class_facts(node))
            init = next((n for n in node.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and
                         n.name == "__init__"), None)
            if init is not None:
                self.params.setdefault(node.name, _params(init))
        self._depth += 1
        self.generic_visit(node)
        self._depth -= 1

    # assignments: routers
    def visit_Assign(self, node):
        if self._depth == 0:
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id.isupper() and not t.id.startswith("_"):
                    self.consts.append((t.id, node.lineno))
            var = node.targets[0].id if isinstance(node.targets[0], ast.Name) else None
            self._registry(var, node.value, node.lineno)
        if isinstance(node.value, ast.Call):
            ctor = _last(_name(node.value.func))
            if ctor in _ROUTER_CTORS:
                key = _ROUTER_CTORS[ctor]
                prefix = _const_str(_kw(node.value, key)) if key else None
                if ctor == "APIRouter" or ctor == "Blueprint" or ctor in ("FastAPI", "Flask"):
                    for t in node.targets:
                        if isinstance(t, ast.Name):
                            self.routers.append({"var": t.id, "prefix": prefix or "", "line": node.lineno})
        self.generic_visit(node)

    def visit_AnnAssign(self, node):
        if self._depth == 0 and isinstance(node.target, ast.Name) and node.value is not None:
            self._registry(node.target.id, node.value, node.lineno)
            ann = _last(_name(node.annotation)) if isinstance(node.annotation, (ast.Name, ast.Attribute)) else None
            if ann and isinstance(node.value, ast.Call) and isinstance(node.value.func, (ast.Name, ast.Attribute)):
                self.typed.append({"var": node.target.id, "type": ann, "cls": _last(_name(node.value.func)),
                                   "line": node.lineno})
        self.generic_visit(node)

    def _registry(self, var, value, line):
        """Collections (tuple, list, set, dict values; also inside a comprehension) of two or more names of classes,
        modules or instances (`A()`) at module level: a registry the code dispatches through."""
        for n in ast.walk(value):
            elts = n.values if isinstance(n, ast.Dict) else n.elts if isinstance(n, (ast.Tuple, ast.List, ast.Set)) \
                else None
            if not elts or len(elts) < 2:
                continue
            names = []
            for e in elts:
                if isinstance(e, ast.Call) and isinstance(e.func, (ast.Name, ast.Attribute)):
                    names.append(_name(e.func))
                elif isinstance(e, (ast.Name, ast.Attribute)):
                    names.append(_name(e))
                else:
                    names = []
                    break
            names = [x for x in names if x]
            if len(names) >= 2 and len(set(names)) >= 2:
                self.registries.append({"var": var, "line": line, "names": names[:40]})

    def visit_Call(self, node):
        fn = node.func
        callee = _name(fn) or ""
        if callee.endswith("import_module") and node.args:
            a = node.args[0]
            if isinstance(a, ast.JoinedStr):
                head = ""
                for v in a.values:
                    if isinstance(v, ast.Constant):
                        head += str(v.value)
                    elif isinstance(v, ast.FormattedValue) and not head and _name(v.value) == "__name__":
                        head = "{__name__}"
                    else:
                        break
                if head and head != "{__name__}":
                    self.dyn_imports.append({"prefix": head, "line": node.lineno})
            elif isinstance(a, ast.BinOp) and isinstance(a.op, ast.Add):
                left = _const_str(a.left) or ("{__name__}." if _name(a.left) == "__name__" else None)
                if left:
                    self.dyn_imports.append({"prefix": left, "line": node.lineno})
        if callee == "getattr" and len(node.args) >= 2:
            nm = _const_str(node.args[1])
            if nm:
                self.getattrs.add(nm)
        if isinstance(fn, ast.Attribute):
            if fn.attr in _INCLUDE and node.args:
                pre = _const_str(_kw(node, _INCLUDE[fn.attr])) or _const_str(_kw(node, "prefix")) or ""
                self.includes.append({"parent": _name(fn.value), "child": _name(node.args[0]), "prefix": pre,
                                      "line": node.lineno})
            if fn.attr in _WRITE_ATTRS:
                recv = (_last(_name(fn.value)) or "").lower()
                if recv in ("db", "s", "sess") or recv.endswith("session") or recv.endswith("_db"):
                    self.writes_orm = True
        # route tables: add("GET", "/path", handler) / router.add_route("GET", "/path", handler)
        if len(node.args) >= 2:
            m, p = _const_str(node.args[0]), _const_str(node.args[1])
            if m and p and m.upper() in HTTP_METHODS and m.isupper() and p.startswith("/"):
                handler = node.args[2] if len(node.args) > 2 else None
                self.routes.append({"method": m, "path": p, "router": None, "function": _handler_name(handler),
                                    "line": node.lineno, "request": [], "response": [], "style": "table"})
        self.generic_visit(node)

    def visit_Name(self, node):
        if node.id[:1].isupper():
            self.names.add(node.id)

    def visit_Attribute(self, node):
        if node.attr[:1].isupper():
            self.names.add(node.attr)
        self.generic_visit(node)


def _params(fn) -> list[dict]:
    a = fn.args
    pos = a.posonlyargs + a.args
    defaults = [None] * (len(pos) - len(a.defaults)) + list(a.defaults)
    out = []
    for arg, dft in zip(pos, defaults):
        if arg.arg in ("self", "cls"):
            continue
        out.append({"name": arg.arg, "type": _short(arg.annotation) if arg.annotation is not None else "?",
                    "optional": dft is not None})
    if a.vararg:
        out.append({"name": "*" + a.vararg.arg, "type": "?", "optional": True})
    for arg, dft in zip(a.kwonlyargs, a.kw_defaults):
        out.append({"name": arg.arg, "type": _short(arg.annotation) if arg.annotation is not None else "?",
                    "optional": dft is not None})
    if a.kwarg:
        out.append({"name": "**" + a.kwarg.arg, "type": "?", "optional": True})
    return out[:30]


def _handler_name(node) -> str | None:
    if node is None:
        return None
    if isinstance(node, (ast.Name, ast.Attribute)):
        return _last(_name(node))
    if isinstance(node, ast.Lambda):
        for n in ast.walk(node.body):
            if isinstance(n, ast.Call):
                nm = _last(_name(n.func))
                if nm and not nm.startswith("_"):
                    return nm
        for n in ast.walk(node.body):
            if isinstance(n, ast.Call):
                return _last(_name(n.func))
    return None


def _class_facts(node: ast.ClassDef) -> dict:
    bases = [_last(_name(b)) or _short(b) for b in node.bases]
    decorators = [_last(_name(d)) for d in node.decorator_list]
    kwargs = {k.arg: _short(k.value) for k in node.keywords if k.arg}
    table = None
    fields = []
    for st in node.body:
        if isinstance(st, ast.Assign):
            for t in st.targets:
                if isinstance(t, ast.Name) and t.id == "__tablename__":
                    table = _const_str(st.value) or "?"
                elif isinstance(t, ast.Name) and isinstance(st.value, ast.Call):
                    f = _column_field(t.id, None, st.value)
                    if f:
                        fields.append(f)
        elif isinstance(st, ast.AnnAssign) and isinstance(st.target, ast.Name):
            name = st.target.id
            if name.startswith("__"):
                continue
            ann = st.annotation
            if isinstance(st.value, ast.Call):
                f = _column_field(name, ann, st.value)
                if f is None:
                    continue
                if f.get("type") is None:
                    f["type"] = _mapped_type(ann)
                fields.append(f)
                continue
            text = _short(ann)
            if text.startswith("ClassVar"):
                continue
            fields.append({"name": name, "type": _mapped_type(ann), "optional":
                           st.value is not None or "Optional" in text or "None" in text,
                           "pk": False, "fk": None})
    methods, abstract, notimpl = [], [], []
    for st in node.body:
        if not isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if st.name.startswith("_") and st.name != "__call__":
            continue
        methods.append(st.name)
        decs = {_last(_name(d)) for d in st.decorator_list}
        if decs & {"abstractmethod", "abstractproperty"}:
            abstract.append(st.name)
        body = [b for b in st.body if not (isinstance(b, ast.Expr) and isinstance(b.value, ast.Constant))]
        if len(body) == 1 and isinstance(body[0], ast.Raise) and \
                _last(_name(body[0].exc)) == "NotImplementedError":
            notimpl.append(st.name)
    return {"name": node.name, "line": node.lineno, "end": node.end_lineno or node.lineno, "bases": bases,
            "decorators": decorators, "kwargs": kwargs, "table": table, "fields": fields,
            "methods": methods[:60], "abstract": abstract, "notimpl": notimpl}


def _mapped_type(ann) -> str:
    if ann is None:
        return "?"
    if isinstance(ann, ast.Subscript) and _last(_name(ann.value)) == "Mapped":
        return _short(ann.slice, 40)
    return _short(ann, 40)


def _column_field(name: str, ann, call: ast.Call) -> dict | None:
    fn = _last(_name(call.func))
    if fn in ("relationship", "relation", "backref", "synonym", "column_property", "association_proxy"):
        return None
    if fn not in ("mapped_column", "Column", "Field", "field", "column"):
        return {"name": name, "type": _mapped_type(ann) if ann is not None else None, "optional": True,
                "pk": False, "fk": None} if ann is not None else None
    pk = False
    pk_kw = _kw(call, "primary_key")
    if isinstance(pk_kw, ast.Constant) and pk_kw.value is True:
        pk = True
    fk = None
    typ = None
    for a in call.args:
        if isinstance(a, ast.Call) and _last(_name(a.func)) == "ForeignKey" and a.args:
            fk = _const_str(a.args[0]) or _short(a.args[0])
        elif typ is None and isinstance(a, (ast.Name, ast.Attribute, ast.Call)):
            typ = _last(_name(a))
    nullable = _kw(call, "nullable")
    optional = not (isinstance(nullable, ast.Constant) and nullable.value is False)
    if fn in ("Field", "field"):
        return {"name": name, "type": _mapped_type(ann) if ann is not None else typ, "optional": call.args == [] and
                _kw(call, "default") is not None, "pk": False, "fk": None}
    return {"name": name, "type": typ if ann is None else _mapped_type(ann), "optional": optional, "pk": pk, "fk": fk}


def _sql_facts(tree: ast.AST) -> tuple[list[str], list[str], list[dict]]:
    writes, reads, tables = set(), set(), {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            s = node.value
        elif isinstance(node, ast.JoinedStr):
            s = "".join(v.value if isinstance(v, ast.Constant) else " x " for v in node.values)
        else:
            continue
        if len(s) < 10 or not _SQL_HINT.search(s):
            continue
        for m in _SQL_CREATE.finditer(s):
            body = _paren_body(s, m.end() - 1)
            tables.setdefault(m.group(1), {"name": m.group(1), "fields": _sql_columns(body)})
        for m in _SQL_ALTER.finditer(s):
            t = tables.setdefault(m.group(1), {"name": m.group(1), "fields": [], "altered": True})
            t["fields"].append({"name": m.group(2), "type": m.group(3) or "?", "pk": False, "fk": None,
                                "optional": True})
        for m in _SQL_WRITE.finditer(s):
            writes.add(m.group(1))
        for m in _SQL_READ.finditer(s):
            reads.add(m.group(1))
    reads -= _SQL_KEYWORDS
    writes -= _SQL_KEYWORDS
    return sorted(writes), sorted(reads), list(tables.values())


def _paren_body(s: str, start: int) -> str:
    depth = 0
    for i in range(start, len(s)):
        if s[i] == "(":
            depth += 1
        elif s[i] == ")":
            depth -= 1
            if depth == 0:
                return s[start + 1:i]
    return s[start + 1:]


def _sql_columns(body: str) -> list[dict]:
    cols, depth, cur = [], 0, ""
    for ch in body:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            cols.append(cur)
            cur = ""
        else:
            cur += ch
    cols.append(cur)
    out = []
    for c in cols:
        words = c.strip().split()
        if not words:
            continue
        head = words[0].strip('"`').upper()
        if head in ("PRIMARY", "UNIQUE", "FOREIGN", "CHECK", "CONSTRAINT"):
            if head == "PRIMARY":
                inner = c[c.find("(") + 1:c.find(")")] if "(" in c else ""
                for name in (x.strip().strip('"`') for x in inner.split(",")):
                    for f in out:
                        if f["name"] == name:
                            f["pk"] = True
                            f["optional"] = False
            continue
        up = c.upper()
        fk = None
        if "REFERENCES" in up:
            fk = c[up.index("REFERENCES") + 10:].strip().split("(")[0].strip().strip('"`') or None
        pk = "PRIMARY KEY" in up
        out.append({"name": words[0].strip('"`'), "type": words[1] if len(words) > 1 else "?",
                    "pk": pk, "fk": fk, "optional": not (pk or "NOT NULL" in up)})
    return out[:80]


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def analyze(source: str, name: str = "") -> dict:
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return {"parsed": False, "imports": [], "routers": [], "includes": [], "routes": [], "classes": [],
                "names": [], "writes_orm": False, "main": False, "sql_writes": [], "sql_reads": [], "sql_tables": [],
                "topfuncs": {}, "topnloc": 0, "exports": [], "params": [], "params_of": None,
                "registries": [], "typed": [], "dyn_imports": [], "getattrs": [], "consts": []}
    v = _Visitor()
    v.visit(tree)
    code = [bool(x.strip()) and not x.strip().startswith("#") for x in source.splitlines()]

    def span_nloc(a: int, b: int) -> int:
        return sum(code[a - 1:b])

    for c in v.classes:
        c["nloc"] = span_nloc(c["line"], c["end"])
    topnloc = 0          # module-level code that is not an import, the module docstring or a class
    for i, st in enumerate(tree.body):
        if isinstance(st, (ast.ClassDef, ast.Import, ast.ImportFrom)) or \
                (i == 0 and isinstance(st, ast.Expr) and isinstance(getattr(st, "value", None), ast.Constant)
                 and isinstance(st.value.value, str)):
            continue
        topnloc += span_nloc(st.lineno, st.end_lineno or st.lineno)
    writes, reads, tables = _sql_facts(tree)
    exports = [{"name": n, "kind": "function", "line": ln} for n, ln in v.functions.items() if not n.startswith("_")]
    exports += [{"name": c["name"], "kind": "class", "line": c["line"]} for c in v.classes
                if not c["name"].startswith("_")]
    exports += [{"name": n, "kind": "const", "line": ln} for n, ln in v.consts]
    exports.sort(key=lambda e: e["line"])
    # main export: named after the file, else the only public class, else the first public function / class
    stem = _norm(name.rsplit(".", 1)[0]) if name else ""
    callables = [e for e in exports if e["kind"] in ("function", "class")]
    classes = [e for e in callables if e["kind"] == "class"]
    main = next((e for e in callables if _norm(e["name"]) == stem), None) or \
        (classes[0] if len(classes) == 1 else None) or (callables[0] if callables else None)
    return {"parsed": True, "imports": v.imports, "routers": v.routers, "includes": v.includes, "routes": v.routes,
            "classes": v.classes, "names": sorted(v.names), "writes_orm": v.writes_orm, "main": v.main,
            "sql_writes": writes, "sql_reads": reads, "sql_tables": tables, "topfuncs": v.functions,
            "topnloc": topnloc, "exports": exports[:60], "params": v.params.get(main["name"], []) if main else [],
            "params_of": main["name"] if main else None, "registries": v.registries[:20], "typed": v.typed[:20],
            "dyn_imports": v.dyn_imports[:10], "getattrs": sorted(v.getattrs)[:20],
            "consts": [n for n, _ln in v.consts][:60]}
