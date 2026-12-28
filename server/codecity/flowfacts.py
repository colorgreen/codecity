"""Function-level facts of one file for the use cases (docs/contract.md, "Use cases"): which functions it defines,
what each one calls in source order (with the branch it sits in), the entry points it declares (scheduled jobs,
workers, CLI commands, plugin registries, message handlers; frontend screens and user actions) and the local types
that let a call on an object be resolved. Plain JSON, cached per blob sha (kind `flow`, version `FLOW_VERSION`);
cross-file resolution happens in `usecases.py`.
"""
from __future__ import annotations

import ast
import re

from . import analyze_py as apy
from . import analyze_ts as ats
from .resources import DB_READ, DB_WRITE, _db_handle

FLOW_NUMBER = "9"
FLOW_VERSION = "uc" + FLOW_NUMBER
MAX_FUNCS = 500
MAX_CALLS = 160            # calls kept per function

# calls that start a function elsewhere (a background thread, a queue, a scheduler): `enqueue` steps
_SPAWN_TARGET = {"Thread": "target", "Process": "target", "Timer": None}
_SPAWN_ARG0 = {"submit", "add_task", "run_in_executor", "to_thread", "start_new_thread", "call_soon",
               "call_later", "apply_async", "enqueue", "spawn"}
_TASK_DECOS = {"task", "shared_task", "actor", "job"}             # Celery, Dramatiq, RQ
_CLI_DECOS = {"command", "group"}                                  # click, typer
_SCHED_DECOS = {"scheduled_job", "cron", "periodic_task", "interval"}
_MSG_DECOS = {"message_handler", "callback_query_handler", "message", "callback_query", "on_message", "subscribe",
              "consumer", "listener", "handler"}
_MSG_CTORS = {"CommandHandler", "MessageHandler", "CallbackQueryHandler", "ConversationHandler", "InlineQueryHandler"}
_REGISTER = re.compile(r"(?i)^(register\w*|add_stage|add_step|add_plugin|add_worker|plugin)$")
_RUN_METHODS = ("plan", "run", "execute", "handle", "process", "perform", "__call__")
_DEFAULTS_KEYS = {"func", "fn", "handler", "cmd", "command", "run", "callback", "action", "target"}
_HTTP_VERBS = {"get", "post", "put", "patch", "delete", "request", "send", "stream", "head", "options"}
_HTTP_HOLDERS = re.compile(r"(?i)client|session|http|api$")
_HTTP_LIBS = {"requests", "httpx", "aiohttp", "urllib", "urllib3", "http", "zeep"}
# names of guards that tell who may call (route dependencies, decorators): kept for the use case's actor
_GUARD = re.compile(r"(?i)admin|super|role|perm|auth|login|staff|owner|user|token|api_?key|signature|secret|webhook")
_GUARD_WRAP = {"Depends", "Security"}


# ------------------------------------------------------------------------------------------------------------ python
def _dotted(node) -> str | None:
    return apy._name(node)


def _ref(node) -> str | None:
    """A reference to a callable passed as a value: `fn`, `mod.fn`, `self.method`, or the function a lambda calls."""
    if isinstance(node, (ast.Name, ast.Attribute)):
        return _dotted(node)
    if isinstance(node, ast.Lambda):
        for n in ast.walk(node.body):
            if isinstance(n, ast.Call):
                return _dotted(n.func)
    if isinstance(node, ast.Call):           # create_task(worker()) / ensure_future(loop.run())
        return _dotted(node.func)
    return None


def _type_of(node) -> str | None:
    """The class a value is built from: `Foo(...)`, `mod.Foo(...)`, `Foo.create(...)` (a constructor-like call)."""
    if isinstance(node, ast.Call):
        name = _dotted(node.func)
        if not name:
            return None
        parts = name.split(".")
        if parts[-1][:1].isupper():
            return name
        if len(parts) >= 2 and parts[-2][:1].isupper() and parts[-1] in ("create", "from_config", "build", "default",
                                                                          "instance", "get"):
            return ".".join(parts[:-1])
    return None


def _ann_type(node) -> str | None:
    if node is None:
        return None
    for n in ast.walk(node):
        if isinstance(n, (ast.Name, ast.Attribute)):
            name = _dotted(n)
            if name and name.split(".")[-1][:1].isupper() and name.split(".")[-1] not in (
                    "Optional", "List", "Dict", "Any", "Union", "Annotated", "Callable", "Iterable", "Iterator",
                    "Sequence", "Mapping", "Type", "ClassVar", "Literal", "Awaitable", "Coroutine", "Generator"):
                return name
        if isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value[:1].isupper() and \
                n.value.replace(".", "").isidentifier():
            return n.value
    return None


def _sql_of(node) -> tuple[list[str], list[str]]:
    w, r = set(), set()
    for n in ast.walk(node):
        if isinstance(n, ast.Constant) and isinstance(n.value, str):
            s = n.value
        elif isinstance(n, ast.JoinedStr):
            s = "".join(v.value if isinstance(v, ast.Constant) and isinstance(v.value, str) else " x " for v in n.values)
        else:
            continue
        if len(s) < 10 or not apy._SQL_HINT.search(s):
            continue
        w.update(m.group(1) for m in apy._SQL_WRITE.finditer(s))
        r.update(m.group(1) for m in apy._SQL_READ.finditer(s))
    r -= apy._SQL_KEYWORDS
    w -= apy._SQL_KEYWORDS
    return sorted(w)[:12], sorted(r - w)[:12]


def _route_refs(node) -> list[str]:
    """What a route table's handler calls: the handler itself, or the calls of a lambda in source order."""
    if isinstance(node, (ast.Name, ast.Attribute)):
        r = _dotted(node)
        return [r] if r else []
    if isinstance(node, ast.Lambda):
        calls = sorted((n for n in ast.walk(node.body) if isinstance(n, ast.Call)),
                       key=lambda n: (n.lineno, n.col_offset))
        out = []
        for c in calls:
            nm = _dotted(c.func)
            if nm and nm not in out:
                out.append(nm)
        return out[:8]
    return []


class _PyFns(ast.NodeVisitor):
    """Functions with their calls in source order; the branch (alt / loop) every call sits in."""

    def __init__(self, roots: dict[str, str]):
        self.fns: dict[str, dict] = {}
        self.classes: dict[str, dict] = {}
        self.entries: list[dict] = []
        self.routes: list[list] = []
        self.roots = roots           # local name -> import root (for HTTP clients)
        self.stack: list[str] = []   # qualified name parts
        self.cls: list[str | None] = []
        self.fn: list[dict] = []     # open functions
        self.cond: list[str] = []
        self.module = {"calls": [], "vars": {}}
        self.rguards: list[str] = []  # dependencies of a router made at module level (`APIRouter(dependencies=)`)

    # -- scopes
    def _cur(self) -> dict:
        return self.fn[-1] if self.fn else self.module

    def visit_ClassDef(self, node):
        q = ".".join(self.stack + [node.name])
        attrs: dict[str, str] = {}
        consts: dict[str, str] = {}
        for st in node.body:
            if isinstance(st, ast.AnnAssign) and isinstance(st.target, ast.Name):
                t = _ann_type(st.annotation)
                if t:
                    attrs[st.target.id] = t
            tgts = st.targets if isinstance(st, ast.Assign) else [st.target] if isinstance(st, ast.AnnAssign) else []
            val = getattr(st, "value", None)
            for t in tgts:
                if isinstance(t, ast.Name) and isinstance(val, ast.Constant) and isinstance(val.value, str):
                    consts.setdefault(t.id, val.value)
        title = consts.get("title") or consts.get("label") or consts.get("name")
        if len(self.classes) < 200:
            self.classes[q] = {"l": node.lineno, "bases": [b for b in (_dotted(x) for x in node.bases) if b][:6],
                               "attrs": attrs, "methods": [], "title": title,
                               "decos": [d for d in (_dotted(x.func if isinstance(x, ast.Call) else x)
                                                     for x in node.decorator_list) if d][:6]}
        for d in node.decorator_list:
            dn = _dotted(d.func if isinstance(d, ast.Call) else d) or ""
            if _REGISTER.match(dn.split(".")[-1]):
                self.entries.append({"k": "registry", "cls": q, "line": node.lineno, "label": title})
        self.stack.append(node.name)
        self.cls.append(q)
        for st in node.body:
            self.visit(st)
        self.cls.pop()
        self.stack.pop()

    def _visit_fn(self, node):
        q = ".".join(self.stack + [node.name])
        cls = self.cls[-1] if self.cls and self.stack and self.cls[-1] == ".".join(self.stack) else None
        if cls and cls in self.classes:
            self.classes[cls]["methods"].append(node.name)
        f = {"l": node.lineno, "e": getattr(node, "end_lineno", node.lineno) or node.lineno, "cls": cls,
             "calls": [], "vars": {}, "names": set(), "db": [], "http": []}
        a = node.args
        for arg in a.posonlyargs + a.args + a.kwonlyargs:
            t = _ann_type(arg.annotation)
            if t and arg.arg not in ("self", "cls"):
                f["vars"][arg.arg] = t
        ret = _ann_type(node.returns)
        if ret:
            f["ret"] = ret
        g = _guards(node)
        if g:
            f["g"] = g
        sw, sr = _sql_of(node)
        if sw:
            f["sqlw"] = sw
        if sr:
            f["sqlr"] = sr
        if len(self.fns) < MAX_FUNCS:
            self.fns[q] = f
        self._decorators(node, q)
        self.stack.append(node.name)
        self.fn.append(f)
        saved = self.cond
        self.cond = []
        for st in node.body:
            self.visit(st)
        self.cond = saved
        self.fn.pop()
        self.stack.pop()
        f["names"] = sorted(f["names"])[:40]

    visit_FunctionDef = _visit_fn
    visit_AsyncFunctionDef = _visit_fn

    def _decorators(self, node, q):
        for d in node.decorator_list:
            call = d if isinstance(d, ast.Call) else None
            dn = _dotted(call.func if call else d) or ""
            last = dn.split(".")[-1]
            arg0 = apy._const_str(call.args[0]) if call and call.args else None
            if last in _SCHED_DECOS:
                self.entries.append({"k": "job", "fn": q, "line": node.lineno, "label": apy._const_str(apy._kw(call, "id"))
                                     if call else None, "trigger": arg0})
            elif last in _TASK_DECOS and (dn in _TASK_DECOS or "." in dn):
                self.entries.append({"k": "worker", "fn": q, "line": node.lineno, "via": "task",
                                     "label": apy._const_str(apy._kw(call, "name")) if call else None})
            elif last == "command" and dn != last:              # click, typer: `@cli.command("name")`
                self.entries.append({"k": "cli", "fn": q, "line": node.lineno,
                                     "label": arg0 or node.name.replace("_", "-")})
            elif last in _MSG_DECOS and "." in dn:
                self.entries.append({"k": "webhook", "fn": q, "line": node.lineno,
                                     "label": arg0 or _short_kw(call)})
            elif _REGISTER.match(last) and not call:
                self.entries.append({"k": "registry-fn", "fn": q, "line": node.lineno, "label": None})

    # -- branches
    def _branch(self, kind, body_lists):
        for body in body_lists:
            self.cond.append(kind)
            for st in body:
                self.visit(st)
            self.cond.pop()

    def visit_If(self, node):
        test = apy._short(node.test, 200)
        if "__name__" in test and "__main__" in test and not self.fn:
            first = next((n for st in node.body for n in ast.walk(st) if isinstance(n, ast.Call) and _dotted(n.func)
                          and not _dotted(n.func).startswith(("sys.", "print", "logging.", "log."))), None)
            if first is not None:
                self.entries.append({"k": "main", "fn": _dotted(first.func), "line": first.lineno, "label": None})
        self.visit(node.test)
        self._branch("alt", [node.body, node.orelse])

    def visit_Try(self, node):
        for st in node.body:
            self.visit(st)
        self._branch("alt", [h.body for h in node.handlers] + [node.orelse])
        for st in node.finalbody:
            self.visit(st)

    visit_TryStar = visit_Try

    def visit_Match(self, node):
        self.visit(node.subject)
        self._branch("alt", [c.body for c in node.cases])

    def visit_For(self, node):
        self.visit(node.iter)
        self._branch("loop", [node.body])
        self._branch("alt", [node.orelse])

    visit_AsyncFor = visit_For

    def visit_While(self, node):
        self.cond.append("loop")
        self.visit(node.test)
        for st in node.body:
            self.visit(st)
        self.cond.pop()
        self._branch("alt", [node.orelse])

    def visit_IfExp(self, node):
        self.visit(node.test)
        self._branch("alt", [[node.body], [node.orelse]])

    def _comp(self, node):
        self.cond.append("loop")
        self.generic_visit(node)
        self.cond.pop()

    visit_ListComp = visit_SetComp = visit_DictComp = visit_GeneratorExp = _comp

    def visit_Lambda(self, node):
        self.visit(node.body)

    # -- values
    def visit_Assign(self, node):
        t = _type_of(node.value)
        cur = self._cur()
        for tg in node.targets:
            if isinstance(tg, ast.Name):
                if t:
                    cur["vars"][tg.id] = t
                elif isinstance(node.value, ast.Call):
                    nm = _dotted(node.value.func)
                    if nm:
                        cur["vars"].setdefault(tg.id, "()" + nm)       # the result of a call (a factory)
                self._parser_var(tg.id, node.value)
            elif isinstance(tg, ast.Attribute) and isinstance(tg.value, ast.Name) and tg.value.id == "self" and \
                    self.cls and self.cls[-1] in self.classes:
                attrs = self.classes[self.cls[-1]]["attrs"]
                if t:
                    attrs.setdefault(tg.attr, t)
                elif isinstance(node.value, ast.Name) and node.value.id in cur["vars"]:
                    attrs.setdefault(tg.attr, cur["vars"][node.value.id])
        if not self.fn and isinstance(node.value, ast.Call):
            self._module_register(node.value, node.lineno)
            fnm = (_dotted(node.value.func) or "").split(".")[-1]
            deps = apy._kw(node.value, "dependencies")
            if deps is not None and fnm:
                self.rguards += [g for g in _dep_names(deps) if _GUARD.search(g) and g not in self.rguards]
        if not self.fn:
            for tg in node.targets:          # REGISTRY["x"] = Stage()
                if isinstance(tg, ast.Subscript) and _type_of(node.value):
                    self.entries.append({"k": "registry", "cls": _type_of(node.value), "line": node.lineno,
                                         "label": None})
        self.visit(node.value)

    def visit_AnnAssign(self, node):
        if isinstance(node.target, ast.Name):
            t = _ann_type(node.annotation) or (_type_of(node.value) if node.value is not None else None)
            if t:
                self._cur()["vars"][node.target.id] = t
        elif isinstance(node.target, ast.Attribute) and isinstance(node.target.value, ast.Name) and \
                node.target.value.id == "self" and self.cls and self.cls[-1] in self.classes:
            t = _ann_type(node.annotation)
            if t:
                self.classes[self.cls[-1]]["attrs"].setdefault(node.target.attr, t)
        if node.value is not None:
            self.visit(node.value)

    def visit_With(self, node):
        for it in node.items:
            if isinstance(it.optional_vars, ast.Name):
                t = _type_of(it.context_expr)
                if t:
                    self._cur()["vars"][it.optional_vars.id] = t
            self.visit(it.context_expr)
        for st in node.body:
            self.visit(st)

    visit_AsyncWith = visit_With

    def visit_Name(self, node):
        if self.fn and node.id[:1].isupper():
            self.fn[-1]["names"].add(node.id)

    def visit_Attribute(self, node):
        if self.fn and node.attr[:1].isupper():
            self.fn[-1]["names"].add(node.attr)
        self.generic_visit(node)

    # -- parsers (argparse): `p = sub.add_parser("name")` ... `p.set_defaults(fn=handler)`
    _parsers: dict

    def _parser_var(self, var, value):
        if isinstance(value, ast.Call) and isinstance(value.func, ast.Attribute) and value.func.attr == "add_parser":
            name = apy._const_str(value.args[0]) if value.args else None
            if name:
                self.__dict__.setdefault("_parsers", {})[var] = name

    def _module_register(self, call, line):
        name = _dotted(call.func) or ""
        if _REGISTER.match(name.split(".")[-1]):
            for a in call.args:
                t = _type_of(a)
                if t:
                    self.entries.append({"k": "registry", "cls": t, "line": line, "label": None})

    def visit_Expr(self, node):
        if not self.fn and isinstance(node.value, ast.Call):
            self._module_register(node.value, node.lineno)
        self.generic_visit(node)

    # -- calls
    def visit_Call(self, node):
        name = _dotted(node.func)
        cur = self._cur()
        cond = self.cond[-1] if self.cond else None
        if name:
            parts = name.split(".")
            last = parts[-1]
            rec = {"f": name, "l": node.lineno}
            if cond:
                rec["c"] = cond
            spawn = None
            if last in _SPAWN_TARGET:
                key = _SPAWN_TARGET[last]
                tgt = apy._kw(node, key) if key else (node.args[1] if len(node.args) > 1 else None)
                spawn = _ref(tgt) if tgt is not None else None
                if spawn:
                    label = apy._const_str(apy._kw(node, "name"))
                    self.entries.append({"k": "worker", "fn": spawn, "line": node.lineno, "label": label, "via": "thread",
                                         "ctx": ".".join(self.stack), "cls": self.cls[-1] if self.cls else None})
            elif last in _SPAWN_ARG0 and node.args:
                spawn = _ref(node.args[0])
            elif last in ("create_task", "ensure_future", "gather") and node.args:
                spawn = _ref(node.args[0])
            elif last in ("delay", "apply_async", "send") and len(parts) >= 2 and parts[-2][:1].islower() and \
                    parts[0] not in self.roots:
                spawn = ".".join(parts[:-1])              # a Celery task started: `send_mail.delay(...)`
                spawn = spawn if spawn not in ("self", "cls") else None
            if last == "add_job":
                fn_node = node.args[0] if node.args else apy._kw(node, "func")
                tgt = _ref(fn_node) if fn_node is not None else None
                if isinstance(fn_node, ast.Constant) and isinstance(fn_node.value, str) and ":" in fn_node.value:
                    tgt = fn_node.value.replace(":", ".")          # "module:function"
                if tgt:
                    trig = apy._const_str(node.args[1]) if len(node.args) > 1 else apy._const_str(apy._kw(node, "trigger"))
                    tr = apy._kw(node, "trigger")
                    if trig is None and isinstance(tr, ast.Call):
                        trig = (_dotted(tr.func) or "").split(".")[-1].replace("Trigger", "").lower() or None
                    self.entries.append({"k": "job", "fn": tgt, "line": node.lineno,
                                         "label": apy._const_str(apy._kw(node, "id")), "trigger": trig,
                                         "ctx": ".".join(self.stack), "cls": self.cls[-1] if self.cls else None})
                    spawn = tgt
            elif last == "do" and "every" in name and node.args:              # schedule.every(5).minutes.do(job)
                tgt = _ref(node.args[0])
                if tgt:
                    self.entries.append({"k": "job", "fn": tgt, "line": node.lineno, "label": None,
                                         "trigger": "schedule", "ctx": ".".join(self.stack)})
            elif last in _MSG_CTORS:
                args = list(node.args)
                tgt = next((_ref(a) for a in reversed(args) if isinstance(a, (ast.Name, ast.Attribute))), None)
                cmd = apy._const_str(args[0]) if args else None
                if tgt:
                    self.entries.append({"k": "webhook", "fn": tgt, "line": node.lineno, "label": cmd,
                                         "ctx": ".".join(self.stack)})
            elif last == "set_defaults":
                parsers = self.__dict__.get("_parsers", {})
                base = _dotted(node.func.value) if isinstance(node.func, ast.Attribute) else None
                for k in node.keywords:
                    if k.arg in _DEFAULTS_KEYS:
                        tgt = _ref(k.value)
                        if tgt and base in parsers:
                            self.entries.append({"k": "cli", "fn": tgt, "line": node.lineno, "label": parsers[base],
                                                 "ctx": ".".join(self.stack)})
            if len(node.args) >= 3:          # route tables: add("GET", "/path", handler)
                m, pth = apy._const_str(node.args[0]), apy._const_str(node.args[1])
                if m and pth and m.isupper() and m in apy.HTTP_METHODS and pth.startswith("/"):
                    refs = _route_refs(node.args[2])
                    if refs:
                        self.routes.append([m, pth, node.lineno, refs, ".".join(self.stack) or None])
            if spawn:
                rec["spawn"] = spawn
            libs = set(self.roots.values())
            direct = self.roots.get(parts[0]) in _HTTP_LIBS and last in _HTTP_VERBS | {"urlopen", "Request"}
            held = len(parts) >= 2 and last in _HTTP_VERBS and bool(_HTTP_HOLDERS.search(parts[-2])) and \
                bool(libs & _HTTP_LIBS)
            if direct or held:
                cur.setdefault("http", []).append(node.lineno)
            if isinstance(node.func, ast.Attribute):
                base = _dotted(node.func.value) or ""
                if _db_handle(base) and (last in DB_READ or last in DB_WRITE or last == "execute") and \
                        (last != "get" or len(node.args) >= 2):
                    d = "w" if last in DB_WRITE else "r"
                    if last == "execute" and node.args and isinstance(node.args[0], ast.Constant) and \
                            isinstance(node.args[0].value, str) and \
                            re.match(r"\s*(INSERT|UPDATE|DELETE|REPLACE)", node.args[0].value, re.I):
                        d = "w"
                    cur.setdefault("db", []).append([node.lineno, d, f"{name}()"[:40]])
            if len(cur["calls"]) < MAX_CALLS:
                cur["calls"].append(rec)
        self.generic_visit(node)


def _guard_name(node) -> str | None:
    """`require_admin`, `deps.api_user`, `require_role("admin")` -> "require_role:admin"."""
    if isinstance(node, ast.Call):
        nm = _dotted(node.func)
        arg = next((apy._const_str(a) for a in node.args if apy._const_str(a)), None)
        return f"{nm}:{arg}" if nm and arg else nm
    return _dotted(node)


def _dep_names(node) -> list[str]:
    """Guards in `Depends(x)` / `Security(x)` / `dependencies=[Depends(x), ...]` anywhere under a node."""
    out = []
    for n in ast.walk(node):
        if isinstance(n, ast.Call) and (_dotted(n.func) or "").split(".")[-1] in _GUARD_WRAP and n.args:
            nm = _guard_name(n.args[0])
            if nm and nm not in out:
                out.append(nm)
    return out


def _guards(node) -> list[str]:
    """Who may call a function, as the code says: its decorators and the dependencies of its parameters."""
    out = []
    a = node.args
    for d in list(a.defaults) + [x for x in a.kw_defaults if x is not None]:
        out += _dep_names(d)
    for arg in a.posonlyargs + a.args + a.kwonlyargs:        # Annotated[User, Depends(x)]
        if arg.annotation is not None:
            out += _dep_names(arg.annotation)
    for d in node.decorator_list:
        out += _dep_names(d)
        nm = _dotted(d.func if isinstance(d, ast.Call) else d)
        if nm and _GUARD.search(nm.split(".")[-1]) and nm not in out:
            out.append(nm)
        if isinstance(d, ast.Call):                           # @requires_role("admin")
            for x in d.args:
                v = apy._const_str(x)
                if v and _GUARD.search(nm or "") and len(v) < 40:
                    out.append(f"{nm}:{v}")
    seen, uniq = set(), []
    for x in out:
        if x not in seen and _GUARD.search(x):
            seen.add(x)
            uniq.append(x)
    return uniq[:8]


def _short_kw(call) -> str | None:
    if call is None:
        return None
    for k in call.keywords:
        if k.arg in ("commands", "command", "text", "regexp", "pattern"):
            v = k.value
            if isinstance(v, (ast.List, ast.Tuple)) and v.elts:
                v = v.elts[0]
            s = apy._const_str(v)
            if s:
                return s
    return None


def py_facts(source: str) -> dict:
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return {"fns": {}, "classes": {}, "entries": [], "imports": {}}
    roots: dict[str, str] = {}
    names: dict[str, list] = {}        # local alias -> [module, original name or None, level]
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                roots[(a.asname or a.name).split(".")[0]] = a.name.split(".")[0]
                names[a.asname or a.name.split(".")[0]] = [a.name if a.asname else a.name.split(".")[0], None, 0]
        elif isinstance(n, ast.ImportFrom):
            for a in n.names:
                if n.module and not n.level:
                    roots[a.asname or a.name] = n.module.split(".")[0]
                names[a.asname or a.name] = [n.module or "", a.name, n.level or 0]
    v = _PyFns(roots)
    for st in tree.body:
        v.visit(st)
    mod = v.module
    out = {"fns": v.fns, "classes": v.classes, "entries": v.entries[:120], "imports": names}
    if v.routes:
        out["routes"] = v.routes[:400]
    if v.rguards:
        out["rguards"] = v.rguards[:8]
    if mod["calls"]:
        out["module"] = {"calls": mod["calls"][:MAX_CALLS]}
    for f in v.fns.values():
        for k in ("db", "http"):
            if not f.get(k):
                f.pop(k, None)
        if not f["vars"]:
            del f["vars"]
        if not f["names"]:
            del f["names"]
    return out


# -------------------------------------------------------------------------------------------------------- typescript
_IDENT = ats._IDENT
_FN_DECL = re.compile(rf"(?<![\w$.])(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s*({_IDENT})?\s*(?:<[^(]*?>)?\s*\(")
_VAR_DECL = re.compile(rf"(?<![\w$.])(?:const|let|var)\s+({_IDENT})\s*(?::\s*[^=]{{1,160}}?)?=(?![=>])\s*")
_DESTRUCT = re.compile(rf"(?<![\w$.])(?:const|let|var)\s+\{{([^{{}}=]{{1,300}})\}}\s*(?::\s*[^=]{{1,120}}?)?=(?![=>])\s*"
                       rf"(?:await\s+)?({_IDENT}(?:\.{_IDENT})*)\s*(?:<[^()]*?>)?\s*\(")
_DEFERRED = {"useCallback", "useMutation", "useSWRMutation", "useEvent", "useEffectEvent", "useDebouncedCallback",
             "debounce", "throttle"}
_MUT = {"useMutation", "useSWRMutation"}
# a project's own mutation hook: `const remove = useAdminMutation((base, id) => api.delete(...))`
_MUT_HOOK = re.compile(r"^use\w*Mutation$")
# calls that wrap a handler given inline and return it: `const submit = form.handleSubmit(async (v) => {...})`
_WRAPS = re.compile(r"^(handleSubmit|debounce|throttle|once|memoize|useDebounced\w*|useThrottled\w*|useLatest\w*|"
                    r"useStable\w*|useMemoizedFn|useEvent\w*|useCallbackRef|withLoading|withToast|withConfirm)$")
_CLASS = re.compile(rf"(?<![\w$.])class\s+({_IDENT})[^{{]*\{{")
_METHOD = re.compile(rf"(?m)^[ \t]*(?:(?:public|private|protected|static|async|override|readonly)\s+)*({_IDENT})\s*"
                     rf"(?:<[^>()]*>)?\s*\(")
_OBJ_ARROW = re.compile(rf"(?:^|[,{{]\s*)({_IDENT})\s*:\s*(?:async\s+)?(?:<[^>()]*>\s*)?(?:\([^()]*\)|{_IDENT})\s*"
                        rf"(?::\s*[^=,]{{1,80}}?)?=>\s*")
_HANDLER = re.compile(r"(?<![\w$.-])(on[A-Z]\w*)\s*=\s*\{")
_TAG = re.compile(rf"<([A-Za-z][\w$]*(?:\.[\w$]+)*)")
_JSX_COMP = re.compile(rf"<([A-Z][\w$]*)(?:\.([\w$]+))?(?=[\s/>])")
_LABEL_ATTR = re.compile(r"""\b(aria-label|title|label|tooltip|alt)\s*=\s*(?:\{\s*)?(["'`])([^"'`{}]{1,80})\2""")
_ROUTE_EL = re.compile(rf"\b(element|Component|component)\s*[:=]\s*\{{?\s*(?:<\s*({_IDENT})|({_IDENT})\b)")
_ROUTE_PATH = re.compile(r"""\bpath\s*[:=]\s*\{?\s*(["'`])([^"'`]*)\1""")
_ROUTE_INDEX = re.compile(r"\bindex\s*(?::\s*true|(?=[\s/>]))")
_LAZY_ROUTE = re.compile(r"""\b(?:lazy|page|component|Component|element|screen|view)\s*:\s*(?:async\s*)?\(\s*\)\s*=>\s*import\(\s*["']([^"']+)["']\s*\)""")
_LAZY_CONST = re.compile(rf"""(?<![\w$.])(?:const|let)\s+({_IDENT})\s*=\s*(?:React\.)?lazy\(\s*(?:async\s*)?\(\s*\)\s*=>\s*"""
                         rf"""import\(\s*["']([^"']+)["']\s*\)""")
_IMPORT_CLAUSE = re.compile(r"""\bimport\s+(?:type\s+)?([^;'"`]*?)\s*from\s*['"]([^'"]+)['"]""")
_KEYWORDS = {"if", "for", "while", "switch", "return", "function", "catch", "typeof", "await", "new", "super", "async",
             "import", "export", "delete", "void", "yield", "in", "of", "case", "throw", "do", "else", "with"}
_TRIGGERS = {"mutate", "mutateAsync", "trigger", "call", "apply", "execute", "run"}


def _expr_end(src: str, i: int) -> int:
    """End of an expression starting at `i` (an arrow's body without braces): the first `;`, or a `,`/closing
    bracket at depth 0, or a line break followed by a new statement."""
    depth, j, n = 0, i, len(src)
    while j < n:
        c = src[j]
        if c in "'\"`":
            _, j = ats.read_literal(src, j)
            continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            if depth == 0:
                return j
            depth -= 1
        elif depth == 0 and c in ";,":
            return j
        elif depth == 0 and c == "\n":
            k = ats._skip_ws(src, j)
            prev = src[i:j].rstrip()[-1:]
            nxt = src[k:k + 2]
            if not (prev and prev in ",([{=+-*/%&|?:<>!" or nxt[:1] in ".?:&|+-*/%)]}>" or nxt == "=>"):
                return j
        j += 1
    return n


_MUTATION_FN = re.compile(rf"\b(?:mutationFn|fetcher|fn)\s*:\s*({_IDENT}(?:\.{_IDENT})*)\s*(?=[,}}\n])")
_ARROW_HEAD = re.compile(rf"(?:async\s+)?(?:<[^>()]*>\s*)?(?=\(|{_IDENT}\s*=>)")
_RET_TYPE = re.compile(r":\s*[^;]{1,200}?(?==>)")


def _arrow_body(src: str, i: int) -> int | None:
    """Start of the body of an arrow function at `i` (`(a: () => void) => {`, `async x => x`), else None. The
    parameters are matched by brackets, so a parameter typed as a function does not end them."""
    m = _ARROW_HEAD.match(src, i)
    if not m:
        return None
    k = m.end()
    if src[k:k + 1] == "(":
        close = ats._matching_paren(src, k, limit=4000)
        if close <= k:
            return None
        j = ats._skip_ws(src, close + 1)
        rt = _RET_TYPE.match(src, j)
        if rt:
            j = rt.end()
    else:
        im = re.compile(_IDENT).match(src, k)
        j = ats._skip_ws(src, im.end()) if im else k
    if not src.startswith("=>", j):
        return None
    return ats._skip_ws(src, j + 2)


def _text_of(children: str) -> str:
    """Visible text of JSX children: string literals in `{"..."}` kept, other expressions and tags removed."""
    s = re.sub(r"\{\s*(['\"`])([^'\"`{}]*)\1\s*\}", r" \2 ", children)
    out, depth = [], 0
    for c in s:
        if c == "{":
            depth += 1
        elif c == "}":
            depth = max(0, depth - 1)
        elif depth == 0:
            out.append(c)
    s = re.sub(r"<[^<>]*>", " ", "".join(out))
    s = " ".join(s.replace("&nbsp;", " ").split())
    return s if len(s) <= 48 else s[:47].rstrip() + "…"


def ts_facts(source: str) -> dict:
    src = ats.strip_comments(source)
    offsets = [m.start() for m in re.finditer("\n", src)]
    line = lambda pos: ats._line_of(offsets, pos) + 1        # noqa: E731
    n = len(src)
    defs: list[dict] = []           # {name, s, b0, b1, kind}
    name_pos: set[int] = set()

    def add(name, s, b0, b1, kind="fn", mut=False):
        if b1 <= b0 or len(defs) >= MAX_FUNCS:
            return
        defs.append({"name": name, "s": s, "b0": b0, "b1": b1, "kind": kind, "mut": mut})

    def body_after_params(open_idx):
        close = ats._matching_paren(src, open_idx, limit=6000)
        k = ats._skip_ws(src, close + 1)
        m = re.compile(r":\s*[^{;=]{0,200}?(?=\{|=>)").match(src, k)
        if m:
            k = ats._skip_ws(src, m.end())
        if src.startswith("=>", k):
            k = ats._skip_ws(src, k + 2)
        if k < n and src[k] == "{":
            return k, ats._matching_paren(src, k, limit=200000)
        return k, _expr_end(src, k)

    for m in _FN_DECL.finditer(src):
        name = m.group(1) or "default"
        b0, b1 = body_after_params(m.end() - 1)
        name_pos.add(m.start(1) if m.group(1) else m.start())
        add(name, m.start(), b0, b1)
    for m in _VAR_DECL.finditer(src):
        name, i = m.group(1), m.end()
        w = re.compile(rf"(?:React\.)?({_IDENT})\s*(?:<(?:[^<>]|<[^<>]*>)*>)?\s*\(").match(src, i)
        dw = re.compile(rf"(?:await\s+)?{_IDENT}(?:\.{_IDENT})*\.({_IDENT})\s*(?:<(?:[^<>]|<[^<>]*>)*>)?\s*\(").match(src, i)
        wrap = (w and _WRAPS.match(w.group(1))) or (dw and _WRAPS.match(dw.group(1)))
        if wrap:
            open_idx = (w or dw).end() - 1
            close = ats._matching_paren(src, open_idx, limit=200000)
            add(name, m.start(), open_idx + 1, close)
            name_pos.add(m.start(1))
            continue
        if w and (w.group(1) in _DEFERRED | {"memo", "forwardRef", "observer"} or _MUT_HOOK.match(w.group(1))):
            open_idx = w.end() - 1
            close = ats._matching_paren(src, open_idx, limit=200000)
            add(name, m.start(), open_idx + 1, close, "fn", w.group(1) in _MUT or bool(_MUT_HOOK.match(w.group(1))))
            name_pos.add(m.start(1))
            continue
        f = re.compile(rf"(?:async\s+)?function\*?\s*(?:{_IDENT})?\s*(?:<[^(]*?>)?\s*\(").match(src, i)
        if f:
            b0, b1 = body_after_params(f.end() - 1)
            add(name, m.start(), b0, b1)
            continue
        k = _arrow_body(src, i)
        if k is not None:
            if k < n and src[k] == "{":
                add(name, m.start(), k, ats._matching_paren(src, k, limit=200000))
            else:
                add(name, m.start(), k, _expr_end(src, k))
            continue
        if i < n and src[i] == "{":                          # an object of functions: `export const api = {...}`
            end = ats._matching_paren(src, i, limit=60000)
            body = src[i:end]
            for om in _OBJ_ARROW.finditer(body):
                k = i + om.end()
                if src[k:k + 1] == "{":
                    add(f"{name}.{om.group(1)}", i + om.start(1), k, ats._matching_paren(src, k, limit=60000))
                else:
                    add(f"{name}.{om.group(1)}", i + om.start(1), k, _expr_end(src, k))
    for m in _CLASS.finditer(src):
        cb0 = m.end() - 1
        cb1 = ats._matching_paren(src, cb0, limit=400000)
        body = src[cb0 + 1:cb1]
        depth_at = []
        d = 0
        for c in body:
            depth_at.append(d)
            if c == "{":
                d += 1
            elif c == "}":
                d -= 1
        for mm in _METHOD.finditer(body):
            nm = mm.group(1)
            if nm in _KEYWORDS or depth_at[mm.start(1)] != 0:
                continue
            b0, b1 = body_after_params(cb0 + 1 + mm.end() - 1)
            if src[b0:b0 + 1] != "{":
                continue
            name_pos.add(cb0 + 1 + mm.start(1))
            add(f"{m.group(1)}.{nm}", cb0 + 1 + mm.start(), b0, b1)
    defs.sort(key=lambda x: (x["b0"], -x["b1"]))

    def inner(pos, exclude=None):
        best = None
        for dd in defs:
            if dd["b0"] <= pos < dd["b1"] and dd is not exclude:
                if best is None or dd["b1"] - dd["b0"] < best["b1"] - best["b0"]:
                    best = dd
        return best

    quals: dict[int, str] = {}
    for dd in defs:          # qualified names: enclosing functions joined with dots
        chain, cur = [dd["name"]], dd
        for _ in range(8):
            par = inner(cur["s"], exclude=cur)
            if par is None or par is cur:
                break
            chain.append(par["name"].rsplit(".", 1)[-1] if "." in par["name"] and par["name"].count(".") == 1
                         and par["kind"] == "fn" and False else par["name"])
            cur = par
        q = ".".join(reversed(chain))
        base, k = q, 2
        while q in quals.values():
            q = f"{base}#{k}"
            k += 1
        quals[id(dd)] = q
        dd["q"] = q
        par = inner(dd["s"], exclude=dd)
        dd["p"] = par["q"] if par is not None and "q" in par else None

    fns: dict[str, dict] = {}
    for dd in defs:
        fns[dd["q"]] = {"l": line(dd["s"]), "e": line(dd["b1"]), "p": dd["p"], "calls": [], "jsx": [],
                        **({"mut": True} if dd["mut"] else {})}

    # handlers in JSX: `onClick={...}` (their calls belong to the action, not to the render)
    actions, ranges = [], []
    for m in _HANDLER.finditer(src):
        e0 = m.end() - 1
        e1 = ats._matching_paren(src, e0, limit=8000)
        expr = src[e0 + 1:e1].strip()
        tag, tstart = None, None
        k = m.start()
        for _ in range(12):
            lt = src.rfind("<", 0, k)
            if lt < 0:
                break
            seg = src[lt:m.start()]
            tm = _TAG.match(src, lt)
            if tm and seg.count("{") == seg.count("}") and not re.search(r"(?<!=)>", re.sub(r"\{[^{}]*\}", "", seg)):
                tag, tstart = tm.group(1), lt
                break
            k = lt
        if tag is None:
            continue
        # end of the opening tag, its attributes and children
        j, depth = e1 + 1, 0
        while j < n and j - e1 < 3000:
            c = src[j]
            if c in "'\"`":
                _, j = ats.read_literal(src, j)
                continue
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
            elif c == ">" and depth == 0 and src[j - 1] != "=":
                break
            j += 1
        attrs = src[tstart:j]
        label = None
        lm = _LABEL_ATTR.search(re.sub(r"\bon[A-Z]\w*\s*=\s*\{", "{", attrs))
        if lm:
            label = lm.group(3).strip()
        if not label and src[j - 1:j] != "/":
            close = src.find(f"</{tag}", j)
            if 0 < close - j < 6000:
                inner_src = src[j + 1:close]
                sub = re.search(r"""<(button|Button)\b[^>]*type\s*=\s*["']submit["'][^>]*>(.*?)</\1""", inner_src, re.S) \
                    if tag.lower() == "form" else None
                label = _text_of(sub.group(2) if sub else inner_src) or None
        owner = inner(m.start())
        rec = {"l": line(m.start()), "ev": m.group(1), "tag": tag, "label": label,
               "fn": owner["q"] if owner else None, "calls": [], "refs": []}
        if re.fullmatch(rf"{_IDENT}(?:\.{_IDENT})*", expr):
            rec["refs"].append(expr)
            rec["h"] = expr                                  # the handler named in the attribute: `onClick={save}`
        else:
            for am in re.finditer(rf"\(\s*({_IDENT}(?:\.{_IDENT})*)\s*[,)]", expr):
                rec["refs"].append(am.group(1))
        for im in re.finditer(rf"(?<![\w$.])({_IDENT}(?:\.{_IDENT})*)(?![\w$]|\s*\()", expr):
            r = im.group(1)
            if r.split(".")[0] not in _KEYWORDS and r not in rec["refs"] and r not in ("true", "false", "null",
                                                                                        "undefined", "e", "event"):
                rec["refs"].append(r)
        rec["refs"] = rec["refs"][:8]
        actions.append(rec)
        ranges.append((e0, e1, rec))

    def in_handler(pos):
        for a0, a1, rec in ranges:
            if a0 < pos < a1:
                return rec
        return None

    # branches: if / else / catch / switch blocks (alt), loops and iteration callbacks (loop)
    spans = []
    for m in re.finditer(r"\b(if|for|while|switch|catch)\s*\(", src):
        close = ats._matching_paren(src, m.end() - 1, limit=3000)
        k = ats._skip_ws(src, close + 1)
        if src[k:k + 1] == "{":
            spans.append((k, ats._matching_paren(src, k, limit=200000), "loop" if m.group(1) in ("for", "while") else "alt"))
        else:
            spans.append((k, _expr_end(src, k), "loop" if m.group(1) in ("for", "while") else "alt"))
    for m in re.finditer(r"\belse\b\s*\{", src):
        k = m.end() - 1
        spans.append((k, ats._matching_paren(src, k, limit=200000), "alt"))
    for m in re.finditer(r"\.\s*(map|forEach|flatMap|filter|reduce|some|every)\s*\(", src):
        k = m.end() - 1
        spans.append((k, ats._matching_paren(src, k, limit=20000), "loop"))
    for m in re.finditer(r"(?<![?.])\?(?![?.:])\s*", src):     # ternaries: the rest of the expression
        spans.append((m.end(), _expr_end(src, m.end()), "alt"))
    for m in re.finditer(r"&&", src):
        spans.append((m.end(), _expr_end(src, m.end()), "alt"))

    def cond_at(pos, lo):
        best = None
        for s0, s1, kind in spans:
            if lo <= s0 < pos < s1 and (best is None or s0 > best[0]):
                best = (s0, kind)
        return best[1] if best else None

    vars_: dict[str, dict] = {}
    for m in _VAR_DECL.finditer(src):
        w = re.compile(rf"(?:await\s+)?({_IDENT}(?:\.{_IDENT})*)\s*(?:<(?:[^<>]|<[^<>]*>)*>)?\s*\(").match(src, m.end())
        if w and w.group(1).split(".")[-1] not in _DEFERRED | {"memo", "forwardRef", "observer", "lazy"} and \
                not _MUT_HOOK.match(w.group(1)) and \
                not _WRAPS.match(w.group(1).split(".")[-1]):
            owner = inner(m.start())
            vars_.setdefault(owner["q"] if owner else "", {})[m.group(1)] = [w.group(1), line(m.end())]
    for m in _DESTRUCT.finditer(src):
        owner = inner(m.start())
        for part in m.group(1).split(","):
            bits = [x.strip() for x in part.split(":")]
            local = bits[-1].split("=")[0].strip()
            if re.fullmatch(_IDENT, local or ""):
                vars_.setdefault(owner["q"] if owner else "", {})[local] = [m.group(2), line(m.start(2))]
    for q, vs in vars_.items():
        if q in fns:
            fns[q]["vars"] = dict(list(vs.items())[:40])

    module_calls = []
    for m in ats._CALL.finditer(src):
        callee = re.sub(r"\s|\?", "", m.group(1))
        head = callee.split(".")[0]
        if head in _KEYWORDS or callee.split(".")[-1] in ("if", "for", "while", "switch", "catch") or \
                m.start(1) in name_pos:
            continue
        before = src[max(0, m.start() - 12):m.start()].rstrip()
        if before.endswith(".") or re.search(r"\bfunction\s*$", before):
            continue
        rec = [callee, line(m.start())]
        h = in_handler(m.start())
        owner = inner(m.start())
        lo = owner["b0"] if owner else 0
        c = cond_at(m.start(), lo)
        if c:
            rec.append(c)
        if h is not None and (owner is None or owner["b0"] < [r for r in ranges if r[2] is h][0][0]):
            if len(h["calls"]) < 30:
                h["calls"].append(rec[:2])
            continue
        if owner is None:
            if len(module_calls) < MAX_CALLS:
                module_calls.append(rec)
            continue
        f = fns[owner["q"]]
        if len(f["calls"]) < MAX_CALLS:
            f["calls"].append(rec)
        if callee.split(".")[-1] in _MUT and not owner["mut"]:
            f["mut"] = True
    for dd in defs:          # `useMutation({ mutationFn: downloadArchive })`: the function it runs is a call of it
        if not dd["mut"]:
            continue
        for mm in _MUTATION_FN.finditer(src, dd["b0"], dd["b1"]):
            if inner(mm.start()) is dd and len(fns[dd["q"]]["calls"]) < MAX_CALLS:
                fns[dd["q"]]["calls"].append([mm.group(1), line(mm.start())])
    for m in _JSX_COMP.finditer(src):
        prev = src[:m.start()].rstrip()[-1:] if m.start() else ""
        if prev and (prev.isalnum() or prev in "_$)]."):
            continue
        owner = inner(m.start())
        if owner is not None:
            js = fns[owner["q"]]["jsx"]
            nm = m.group(1) + ("." + m.group(2) if m.group(2) else "")
            if nm not in js and len(js) < 40:
                js.append(nm)
    for f in fns.values():
        if not f["jsx"]:
            del f["jsx"]

    # routes: `{ path: "x", element: <Page /> }`, `<Route path="x" element={<Page />} />`, `Component: Page`, lazy
    screens = []
    for m in _ROUTE_EL.finditer(src):
        comp = m.group(2) or m.group(3)
        if not comp or not comp[:1].isupper():
            continue
        back = src[max(0, m.start() - 400):m.start()]
        cut = max(back.rfind("{ "), back.rfind("{\n"), back.rfind("<Route"), back.rfind("{"))
        seg = back[cut:] if cut >= 0 else back
        pm = None
        for pm in _ROUTE_PATH.finditer(seg):
            pass
        fwd = src[m.end():m.end() + 300]
        if pm is None:
            stop = min([x for x in (fwd.find("}"), fwd.find("/>")) if x >= 0] or [len(fwd)])
            pm = _ROUTE_PATH.search(fwd[:stop])
        path = pm.group(2) if pm else ("" if _ROUTE_INDEX.search(seg) else None)
        if path is None:
            continue
        screens.append({"path": path, "comp": comp, "l": line(m.start())})
    for m in _LAZY_ROUTE.finditer(src):
        back = src[max(0, m.start() - 300):m.start()]
        pm = None
        for pm in _ROUTE_PATH.finditer(back):
            pass
        if pm:
            screens.append({"path": pm.group(2), "comp": None, "spec": m.group(1), "l": line(m.start())})
    lazies = {m.group(1): m.group(2) for m in _LAZY_CONST.finditer(src)}

    imports: dict[str, list] = {}
    for m in _IMPORT_CLAUSE.finditer(src):
        clause, spec = m.group(1).strip(), m.group(2)
        named = re.search(r"\{([^}]*)\}", clause)
        default = clause.split("{")[0].strip().rstrip(",").strip()
        if default.startswith("* as "):
            imports[default[5:].strip()] = [spec, "*"]
        elif default and re.fullmatch(_IDENT, default):
            imports[default] = [spec, "default"]
        if named:
            for part in named.group(1).split(","):
                bits = part.replace("type ", " ").split()
                if not bits:
                    continue
                orig = bits[0]
                local = bits[2] if len(bits) >= 3 and bits[1] == "as" else orig
                if re.fullmatch(_IDENT, local):
                    imports[local] = [spec, orig]
    stars = []
    for m in re.finditer(r"""\bexport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]""", src):
        for part in m.group(1).split(","):
            bits = part.replace("type ", " ").split()
            if bits:
                local = bits[2] if len(bits) >= 3 and bits[1] == "as" else bits[0]
                if re.fullmatch(_IDENT, local):
                    imports.setdefault(local, [m.group(2), bits[0]])
    for m in re.finditer(r"""\bexport\s+\*\s+from\s*['"]([^'"]+)['"]""", src):
        stars.append(m.group(1))
    mvars = vars_.get("", {})
    dm = re.search(rf"\bexport\s+default\s+(?:async\s+)?(?:function\*?\s+|class\s+)?({_IDENT})", src)
    default_name = dm.group(1) if dm and dm.group(1) not in ("function", "class", "async") else None
    out = {"fns": fns, "actions": actions[:200], "screens": screens[:200], "imports": imports, "lazies": lazies,
           "default": default_name}
    if stars:
        out["stars"] = stars[:20]
    if mvars:
        out["mvars"] = dict(list(mvars.items())[:40])
    if module_calls:
        out["module"] = {"calls": module_calls}
    return out
