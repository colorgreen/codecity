"""Facts of one TypeScript/JavaScript file by light parsing: imports, HTTP calls with path literals, path base helpers,
exported interfaces/types. Plain JSON output; path templates are resolved across files in `world.py`."""
from __future__ import annotations

import re

_IDENT = r"[A-Za-z_$][\w$]*"
_CALL = re.compile(rf"({_IDENT}(?:\s*\??\.\s*{_IDENT})*)\s*(<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>)?\s*\(")
_IMPORT_FROM = re.compile(r"""\b(import|export)\s+(type\s+)?([^;'"`]*?)\s*from\s*['"]([^'"]+)['"]""")
_IMPORT_BARE = re.compile(r"""\bimport\s+['"]([^'"]+)['"]""")
_IMPORT_DYN = re.compile(r"""\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)""")
_BASE_ARROW = re.compile(rf"\b(export\s+)?(?:const|let|var)\s+({_IDENT})\s*(?::[^=]{{1,80}})?=\s*(?:async\s+)?"
                         rf"(?:\([^()]*\)|{_IDENT})\s*(?::\s*[\w<>\[\]| ]+)?\s*=>\s*")
_BASE_CONST = re.compile(rf"\b(export\s+)?(?:const|let|var)\s+({_IDENT})\s*(?::\s*string\s*)?=\s*(?=['\"`])")
_BASE_FUNC = re.compile(rf"\b(export\s+)?function\s+({_IDENT})\s*\([^()]*\)\s*(?::\s*string\s*)?\{{\s*return\s+")
_BASE_PROP = re.compile(rf"[{{,]\s*({_IDENT})\s*:\s*(?=['\"`]/)")
_REF_ARG = re.compile(rf"\s*({_IDENT})\s*(\([^()]*\))?\s*[,)]")
_TYPE_DECL = re.compile(rf"\bexport\s+(?:declare\s+)?(?:interface\s+({_IDENT})\s*(?:<[^{{]*?>)?\s*(?:extends\s+[^{{]+)?\{{"
                        rf"|type\s+({_IDENT})\s*(?:<[^=]*?>)?\s*=\s*\{{)")
_TYPE_OTHER = re.compile(rf"\bexport\s+(?:declare\s+)?(?:const\s+)?(type|enum)\s+({_IDENT})\b")
_METHOD_KW = re.compile(r"""\bmethod\s*:\s*['"`](\w+)['"`]""")
_METHOD_LIT = re.compile(r"""['"`](GET|POST|PUT|PATCH|DELETE)['"`]""")
_FN_FALLBACK = re.compile(r"\bfunction\b|=>")
_BRANCH = re.compile(r"\b(if|for|while|case|catch)\b|&&|\|\||\?(?![.?])")

_HTTP_VERBS = {"get": "GET", "post": "POST", "put": "PUT", "patch": "PATCH", "delete": "DELETE", "del": "DELETE",
               "head": "HEAD", "upload": "POST"}
_HTTPISH = re.compile(r"(?i)^(fetch|request|download|upload|get|post|put|patch|delete|del|head)$|api|fetch|request|"
                      r"http|query|mutat|action|^use[A-Z]|download|upload|load|send|call")
_NOT_HTTP = re.compile(r"(?i)^(navigate|push|replace|redirect|link|href|to|route|path|matchPath|useNavigate|"
                       r"startsWith|endsWith|includes|split|join|test|match|log|warn|error|t|describe|it)$")


def strip_comments(src: str) -> str:
    """Blank out // and /* */ comments, keeping strings, template literals and line numbers."""
    out = []
    i, n = 0, len(src)
    stack: list[str] = []          # inside template literal: "`"; inside ${...}: "{"
    while i < n:
        c = src[i]
        if stack and stack[-1] == "`":
            if c == "\\":
                out.append(src[i:i + 2]); i += 2; continue
            if c == "`":
                stack.pop(); out.append(c); i += 1; continue
            if src.startswith("${", i):
                stack.append("{"); out.append("${"); i += 2; continue
            out.append(c); i += 1; continue
        if c == "/" and i + 1 < n and src[i + 1] == "/":
            j = src.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i)); i = j; continue
        if c == "/" and i + 1 < n and src[i + 1] == "*":
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append("".join(ch if ch == "\n" else " " for ch in src[i:j])); i = j; continue
        if c in "'\"":
            j = i + 1
            while j < n and src[j] != c and src[j] != "\n":
                j += 2 if src[j] == "\\" else 1
            out.append(src[i:j + 1]); i = j + 1; continue
        if c == "`":
            stack.append("`"); out.append(c); i += 1; continue
        if stack and stack[-1] == "{":
            if c == "{":
                stack.append("{")
            elif c == "}":
                stack.pop()
        out.append(c); i += 1
    return "".join(out)


def read_literal(src: str, i: int) -> tuple[str | None, int]:
    """String or template literal starting at src[i]; returns (raw content, index after it)."""
    if i >= len(src) or src[i] not in "'\"`":
        return None, i
    q = src[i]
    j = i + 1
    depth = 0
    while j < len(src):
        c = src[j]
        if c == "\\":
            j += 2
            continue
        if q == "`" and src.startswith("${", j):
            depth += 1
            j += 2
            continue
        if depth and c == "}":
            depth -= 1
        elif depth and c == "`":
            # nested template inside ${...}: skip it
            _, j = read_literal(src, j)
            continue
        elif not depth and c == q:
            return src[i + 1:j], j + 1
        elif q != "`" and c == "\n":
            return None, j
        j += 1
    return None, j


def _matching_paren(src: str, i: int, limit: int = 1500) -> int:
    depth = 0
    end = min(len(src), i + limit)
    j = i
    while j < end:
        c = src[j]
        if c in "'\"`":
            _, j = read_literal(src, j)
            continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return end


def _skip_ws(src: str, i: int) -> int:
    while i < len(src) and src[i] in " \t\r\n":
        i += 1
    return i


def _first_arg_literal(src: str, i: int) -> tuple[str | None, int]:
    """First argument of a call opened at src[i-1] == '(' if it is a literal or an arrow returning one."""
    i = _skip_ws(src, i)
    m = re.compile(rf"(?:async\s+)?(?:\([^()]*\)|{_IDENT})\s*(?::\s*[^=]{{1,60}})?=>\s*").match(src, i)
    if m:
        i = _skip_ws(src, m.end())
        if src.startswith("{", i):
            r = re.compile(r"\{\s*return\s+").match(src, i)
            if not r:
                return None, i
            i = r.end()
    return read_literal(src, i)


def _line_of(offsets: list[int], pos: int) -> int:
    lo, hi = 0, len(offsets)
    while lo < hi:
        mid = (lo + hi) // 2
        if offsets[mid] <= pos:
            lo = mid + 1
        else:
            hi = mid
    return lo


def _fields(body: str) -> list[dict]:
    fields, depth, cur, prev = [], 0, "", ""
    for ch in body:
        if ch in "{[(<":
            depth += 1
        elif ch in "}])" or (ch == ">" and prev != "="):
            depth = max(0, depth - 1)
        prev = ch
        if depth == 0 and ch in ";,\n":
            fields.append(cur)
            cur = ""
        else:
            cur += ch
    fields.append(cur)
    out = []
    rx = re.compile(r"^\s*(?:readonly\s+)?(['\"]?[\w$-]+['\"]?)\s*(\?)?\s*:\s*(.+?)\s*$", re.S)
    for f in fields:
        m = rx.match(f)
        if m:
            t = " ".join(m.group(3).split())
            out.append({"name": m.group(1).strip("'\""), "type": t if len(t) <= 60 else t[:59] + "…",
                        "optional": bool(m.group(2)) or "| null" in t or "| undefined" in t})
    return out[:80]


_EXPORT_DECL = re.compile(r"\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+(\w+)")
_EXPORT_LIST = re.compile(r"\bexport\s*\{([^}]*)\}")
_JSX = re.compile(r"</[A-Za-z][\w.]*\s*>|/>|(?:\breturn|=>|\()\s*\(?\s*<[A-Za-z>]")
_TYPE_ONLY_DECL = re.compile(r"^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+\w+", re.M)
_RUNTIME = re.compile(r"\b(?:function|class|const|let|var)\b|\bexport\s+default\b")
_STATE = re.compile(r"\b(?:createContext|createSlice|createStore|configureStore|defineStore|useReducer|createReducer|"
                    r"atom|makeAutoObservable)\s*[(<]|from\s+['\"](?:zustand|redux|@reduxjs/toolkit|pinia|jotai|recoil|"
                    r"mobx|vuex)")


_RTK = re.compile(rf"({_IDENT})\s*:\s*{_IDENT}\s*\.\s*(query|mutation)\s*(?:<\s*({_IDENT})[^()]*?>)?\s*\(\s*(?=\{{)")
_RTK_URL = re.compile(r"\burl\s*:|\bquery\s*:\s*(?:\([^()]*\)|[\w$]+)\s*=>\s*(?=['\"`])")


def _rtk_calls(src: str, offsets) -> list[dict]:
    """Endpoints of an RTK Query API (`createApi`): `name: builder.query({ query: (id) => ({ url: 'x/' + id, method }) })`.
    Their paths are relative to the base URL; a variable in front of one is another base URL."""
    out = []
    if "createApi" not in src and "injectEndpoints" not in src:
        return out
    for m in _RTK.finditer(src):
        body = src[m.end():_matching_paren(src, m.end(), limit=20000)]
        u = _RTK_URL.search(body)
        if not u:
            continue
        path, i = "", u.end()
        while True:                                       # literals and expressions joined with +
            while i < len(body) and body[i].isspace():
                i += 1
            lit, after = read_literal(body, i) if body[i:i + 1] in ("'", '"', "`") else (None, i)
            if lit is None:
                e = re.compile(r"[\w$.]+(?:\([^()]*\))?").match(body, i)
                if not e:
                    break
                path, i = path + "${ " + e.group(0) + " }", e.end()
            else:
                path, i = path + lit, after
            plus = re.compile(r"\s*\+").match(body, i)
            if not plus:
                break
            i = plus.end()
        if not re.search(r"[a-zA-Z]", _PLAIN.sub("", path)):
            continue
        mk = _METHOD_KW.search(body)
        out.append({"callee": m.group(1), "method": mk.group(1).upper() if mk else "GET",
                    "path": path if path.startswith(("/", "${")) else "/" + path, "line": _line_of(offsets, m.start()) + 1,
                    "generic": m.group(3) if m.group(3) != "void" else None})
    return out


_PLAIN = re.compile(r"\$\{[^{}]*\}")


def analyze(source: str, name: str = "") -> dict:
    """Facts of one file; `name` is the file name (used to pick the main export)."""
    src = strip_comments(source)
    offsets = [m.start() for m in re.finditer("\n", src)]
    imports = []
    for m in _IMPORT_FROM.finditer(src):
        clause = m.group(3).strip()
        names = [n for n in re.findall(_IDENT, re.sub(r"\bas\s+[\w$]+", "", clause)) if n not in ("type", "typeof")]
        imports.append({"spec": m.group(4), "line": _line_of(offsets, m.start()) + 1,
                        "type": bool(m.group(2)), "names": names[:60], "lazy": False,
                        "reexport": m.group(1) == "export", "star": clause.startswith("*")})
    for m in _IMPORT_BARE.finditer(src):
        imports.append({"spec": m.group(1), "line": _line_of(offsets, m.start()) + 1, "type": False, "names": [],
                        "lazy": False})
    for m in _IMPORT_DYN.finditer(src):
        imports.append({"spec": m.group(1), "line": _line_of(offsets, m.start()) + 1, "type": False, "names": [],
                        "lazy": True})

    bases: dict[str, str] = {}
    exported: list[str] = []
    for rx in (_BASE_ARROW, _BASE_CONST, _BASE_FUNC):
        for m in rx.finditer(src):
            lit, _ = read_literal(src, m.end())
            if lit is not None and lit.startswith("/") and m.group(2) not in bases:
                bases[m.group(2)] = lit
                if m.group(1):
                    exported.append(m.group(2))

    prop_bases: list[str] = []
    for m in _BASE_PROP.finditer(src):      # object property holding a path: { base: `/x/${id}` }
        lit, _ = read_literal(src, m.end())
        if lit is not None and lit.startswith("/") and m.group(1) not in bases:
            bases[m.group(1)] = lit
            prop_bases.append(m.group(1))

    calls = []
    for m in _CALL.finditer(src):
        callee = re.sub(r"\s|\?", "", m.group(1))
        last = callee.rsplit(".", 1)[-1]
        if last in ("if", "for", "while", "switch", "return", "function", "catch", "typeof"):
            continue
        lit, after = _first_arg_literal(src, m.end())
        if lit is None:
            ref = _REF_ARG.match(src, m.end())
            if not ref or ref.group(1) not in bases:
                continue
            lit, after = "${" + ref.group(1) + (ref.group(2) or "") + "}", ref.end() - 1
        resolved_head = lit.startswith("/") or lit.startswith("${")
        if not resolved_head:
            continue
        strong = lit.startswith("/api/") or lit.startswith("/api?") or lit == "/api"
        if not strong:
            if _NOT_HTTP.match(last) or not _HTTPISH.search(last):
                continue
        close = _matching_paren(src, m.end() - 1)
        args = src[after:close]
        method = _HTTP_VERBS.get(last.lower())
        if method is None:
            mk = _METHOD_KW.search(args) or _METHOD_LIT.search(args)
            if mk:
                method = mk.group(1).upper()
            elif re.search(r"(?i)action|mutat|post|submit|send", last):
                method = "POST"
            elif re.search(r"(?i)^use|fetch|get|load|download|query|request|stream|source", last):
                method = "GET" if not re.search(r"(?i)request", last) else None
        generic = None
        if m.group(2):
            g = re.match(rf"<\s*({_IDENT})\s*(?:\[\])?\s*[,>]", m.group(2))
            generic = g.group(1) if g else None
        calls.append({"callee": callee, "method": method, "path": lit, "line": _line_of(offsets, m.start()) + 1,
                      "generic": generic})

    calls += _rtk_calls(src, offsets)

    types = []
    seen_types = set()
    for m in _TYPE_DECL.finditer(src):
        name = m.group(1) or m.group(2)
        start = m.end() - 1
        end = _matching_paren(src, start, limit=20000)
        seen_types.add(name)
        types.append({"name": name, "line": _line_of(offsets, m.start()) + 1, "fields": _fields(src[start + 1:end]),
                      "decl": "interface" if m.group(1) else "type"})
    for m in _TYPE_OTHER.finditer(src):          # other exported type aliases and enums (no object body)
        name = m.group(2)
        if name in seen_types:
            continue
        seen_types.add(name)
        fields = []
        if m.group(1) == "enum":
            b = src.find("{", m.end())
            if b >= 0:
                e = _matching_paren(src, b, limit=20000)
                for part in src[b + 1:e].split(","):
                    nm = re.match(r"\s*['\"]?([\w$-]+)", part)
                    if nm:
                        fields.append({"name": nm.group(1), "type": "enum", "optional": False})
        types.append({"name": name, "line": _line_of(offsets, m.start()) + 1, "fields": fields[:80],
                      "decl": m.group(1)})

    main = bool(re.search(r"\b(createRoot|ReactDOM\.render|hydrateRoot|createApp)\s*\(", src))
    exports = []
    for m in _EXPORT_DECL.finditer(src):
        exports.append(m.group(1))
    for m in _EXPORT_LIST.finditer(src):
        exports += [x for x in re.findall(_IDENT, re.sub(r"\bas\s+\w+", "", m.group(1)))]
    default_export = bool(re.search(r"\bexport\s+default\b", src))
    jsx = bool(_JSX.search(src))
    runtime = bool(_RUNTIME.search(src))
    only_types = bool((types or _TYPE_ONLY_DECL.search(src)) and not runtime)
    barrel = bool(any(i.get("reexport") for i in imports) and not runtime and not types)
    state = bool(_STATE.search(src))
    items, props, props_type, props_of = _exports_and_props(src, offsets, name, jsx)
    for m in _STAR_ALIAS.finditer(src):              # `import * as fx from "./x"`: the alias names the module
        for im in imports:
            if im.get("star") and im["spec"] == m.group(2) and not im.get("alias"):
                im["alias"] = m.group(1)
    abstr = abstraction_facts(src, offsets)
    return {"abstr": abstr, "imports": imports, "bases": bases, "exported_bases": exported, "prop_bases": prop_bases, "calls": calls,
            "types": types, "main": main, "exports": exports[:40], "default_export": default_export, "jsx": jsx,
            "only_types": only_types, "barrel": barrel, "state": state, "export_items": items[:60],
            "props": props, "props_type": props_type, "props_of": props_of}


# ----------------------------------------------------------------------------------------------- abstractions
_STAR_ALIAS = re.compile(r"""\bimport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]""")
_IFACE_HEAD = re.compile(rf"(?<![\w$.])(export\s+)?(?:declare\s+)?interface\s+({_IDENT})\s*(?:<[^{{]*?>)?\s*"
                         rf"(?:extends\s+([^{{]+?))?\s*\{{")
_CLASS_HEAD = re.compile(rf"(?<![\w$.])(export\s+)?(?:default\s+)?(abstract\s+)?class\s+({_IDENT})\s*(?:<[^{{]*?>)?"
                         rf"(?:\s+extends\s+([\w$.]+)(?:\s*<[^{{]*?>)?)?(?:\s+implements\s+([^{{]+?))?\s*\{{")
_TYPED_LIT = re.compile(rf"(?<![\w$.])(?:export\s+)?(?:const|let|var)\s+({_IDENT})\s*:\s*({_IDENT})\s*=\s*(?=\{{)")
_LIT_HEAD = re.compile(rf"(?<![\w$.])(?:export\s+)?(?:const|let|var)\s+({_IDENT})\s*(?::[^=]{{1,120}}?)?=\s*(?=[{{\[])")
_SATISFIES = re.compile(rf"\s*(?:as\s+const\s+)?satisfies\s+({_IDENT})\b")
_MEMBER_METHOD = re.compile(rf"^\s*(?:readonly\s+)?(['\"]?{_IDENT}['\"]?)\s*\??\s*(?:<[^>]*>\s*)?\(")
_MEMBER_FNPROP = re.compile(rf"^\s*(?:readonly\s+)?(['\"]?{_IDENT}['\"]?)\s*\??\s*:\s*(?:<[^>]*>\s*)?\([^)]*\)\s*=>")
_MEMBER_FIELD = re.compile(rf"^\s*(?:readonly\s+)?(['\"]?{_IDENT}['\"]?)\s*\??\s*:")
_CLASS_METHOD = re.compile(rf"^\s*(?:(?:public|private|protected|static|async|override|readonly|abstract|get|set)\s+)*"
                           rf"(\#?{_IDENT})\s*(?:<[^>]*>\s*)?\(")
_CLASS_ARROW = re.compile(rf"^\s*(?:(?:public|private|protected|readonly|override)\s+)*({_IDENT})\s*=\s*(?:async\s+)?"
                          rf"(?:\([^)]*\)|{_IDENT})\s*(?::[^=]+)?=>")
_FACTORY = re.compile(rf"(?<![\w$.])(?:export\s+)?(?:async\s+)?function\s+({_IDENT})\s*(?:<[^(]*?>)?\s*\(")
_RETURNS = re.compile(rf"\s*:\s*(?:Promise\s*<\s*)?({_IDENT})\s*>?\s*\{{")
_NOT_METHOD = {"if", "for", "while", "switch", "return", "catch", "function", "constructor", "super", "new"}


def _top_parts(body: str) -> list[tuple[int, str]]:
    """Top-level statements of a brace body (offset in the body, text), split at `;`, `,` and newlines outside
    brackets."""
    out, depth, start, i = [], 0, 0, 0
    while i < len(body):
        c = body[i]
        if c in "'\"`":
            _, i = read_literal(body, i)
            continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif depth == 0 and c in ";,\n":
            out.append((start, body[start:i]))
            start = i + 1
        i += 1
    out.append((start, body[start:]))
    return [(o, t) for o, t in out if t.strip()]


def _class_members(body: str) -> tuple[list[str], list[str]]:
    """Public method names of a class body and those declared `abstract`."""
    methods, abstract, depth, line_start = [], [], 0, True
    i = 0
    while i < len(body):
        c = body[i]
        if c in "'\"`":
            _, i = read_literal(body, i)
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        elif depth == 0 and (i == 0 or body[i - 1] in "\n;}"):
            seg = body[i:i + 300]
            m = _CLASS_METHOD.match(seg) or _CLASS_ARROW.match(seg)
            if m and m.group(1) not in _NOT_METHOD and not m.group(1).startswith(("#", "_")) and \
                    not re.match(r"\s*(?:private|protected)\b", seg):
                if m.group(1) not in methods:
                    methods.append(m.group(1))
                if re.match(r"\s*(?:(?:public|protected)\s+)?abstract\b", seg) and m.group(1) not in abstract:
                    abstract.append(m.group(1))
        i += 1
    return methods[:60], abstract[:60]


def abstraction_facts(src: str, offsets) -> dict:
    """Interfaces (with their method members), classes (extends, implements, methods, abstract), object literals
    declared as an interface (`const x: Foo = {...}`, `{...} satisfies Foo`) and registries (object or array literals of
    two or more identifiers or `new X()`), for abstractions.py."""
    line = lambda pos: _line_of(offsets, pos) + 1          # noqa: E731
    ifaces, classes, typed, regs = [], [], [], []
    for m in _IFACE_HEAD.finditer(src):
        start = m.end() - 1
        end = _matching_paren(src, start, limit=20000)
        methods, members = [], 0
        for _o, part in _top_parts(src[start + 1:end]):
            members += 1
            mm = _MEMBER_METHOD.match(part) or _MEMBER_FNPROP.match(part)
            if mm:
                methods.append(mm.group(1).strip("'\""))
            elif not _MEMBER_FIELD.match(part):
                members -= 1
        ext = [x.strip().split("<")[0] for x in _split_top(m.group(3) or "", ",") if x.strip()]
        ifaces.append({"name": m.group(2), "line": line(m.start()), "methods": methods[:60], "members": members,
                       "extends": [x for x in ext if re.fullmatch(_IDENT, x)], "exported": bool(m.group(1))})
    for m in _CLASS_HEAD.finditer(src):
        start = m.end() - 1
        end = _matching_paren(src, start, limit=60000)
        methods, abstract = _class_members(src[start + 1:end])
        impl = [x.strip().split("<")[0] for x in _split_top(m.group(5) or "", ",") if x.strip()]
        classes.append({"name": m.group(3), "line": line(m.start()), "abstract": bool(m.group(2)),
                        "extends": (m.group(4) or "").rsplit(".", 1)[-1] or None,
                        "implements": [x.rsplit(".", 1)[-1] for x in impl if re.fullmatch(rf"{_IDENT}(?:\.{_IDENT})*", x)],
                        "methods": methods, "abstractMethods": abstract})
    for m in _TYPED_LIT.finditer(src):
        typed.append({"var": m.group(1), "type": m.group(2), "line": line(m.start())})
    for m in _FACTORY.finditer(src):                  # function make(): Foo { ... }: a factory of Foo values
        close = _matching_paren(src, m.end() - 1, limit=4000)
        r = _RETURNS.match(src, close + 1)
        if r:
            typed.append({"var": m.group(1), "type": r.group(1), "line": line(m.start()), "factory": True})
    for m in _LIT_HEAD.finditer(src):
        start = m.end()
        end = _matching_paren(src, start, limit=20000)
        sat = _SATISFIES.match(src, end + 1)
        if sat:
            typed.append({"var": m.group(1), "type": sat.group(1), "line": line(m.start())})
        names = []
        for _o, part in _top_parts(src[start + 1:end]):
            p = part.strip()
            if src[start] == "{":
                kv = re.fullmatch(rf"(?:['\"]?[\w$-]+['\"]?|\[[^\]]+\])\s*:\s*(?:new\s+)?({_IDENT}(?:\.{_IDENT})*)\s*(?:\(\s*\))?", p)
                short = re.fullmatch(_IDENT, p)
                nm = kv.group(1) if kv else (p if short else None)
            else:
                el = re.fullmatch(rf"(?:new\s+)?({_IDENT}(?:\.{_IDENT})*)\s*(?:\(\s*\))?", p)
                nm = el.group(1) if el else None
            if nm is None or nm in ("true", "false", "null", "undefined"):
                names = []
                break
            names.append(nm)
        if len(names) >= 2 and len(set(names)) >= 2:
            regs.append({"var": m.group(1), "line": line(m.start()), "names": names[:40]})
    return {"interfaces": ifaces[:40], "classes": classes[:40], "typed": typed[:40], "registries": regs[:20]}


# ----------------------------------------------------------------------------------------------- exports and props
_EXP_FUNC = re.compile(rf"\bexport\s+(default\s+)?(?:async\s+)?function\*?\s*({_IDENT})?\s*(?:<[^(]*?>)?\s*\(")
_EXP_CLASS = re.compile(rf"\bexport\s+(default\s+)?(?:abstract\s+)?class\s+({_IDENT})?(?:\s*<[^{{]*?>)?"
                        rf"(?:\s+extends\s+([\w$.]+))?")
_EXP_VAR = re.compile(rf"\bexport\s+(?:const|let|var)\s+({_IDENT})\s*(?::\s*([^=]{{1,160}}?))?\s*=(?![=>])\s*")
_EXP_TYPE = re.compile(rf"\bexport\s+(?:declare\s+)?(?:const\s+)?(?:interface|type|enum)\s+({_IDENT})")
_EXP_DEFAULT = re.compile(rf"\bexport\s+default\s+(?:(?:React\.)?(?:memo|observer)\s*\(\s*)?({_IDENT})\s*\)?\s*;?[ \t]*$",
                          re.M)
_EXP_LIST = re.compile(r"\bexport\s*(type\s*)?\{([^}]*)\}(\s*from\b)?")
_LOC_FUNC = re.compile(rf"(?<![\w$.])function\s+({_IDENT})\s*(?:<[^(]*?>)?\s*\(")
_LOC_VAR = re.compile(rf"(?<![\w$.])(?:const|let|var)\s+({_IDENT})\s*(?::\s*([^=]{{1,160}}?))?\s*=(?![=>])\s*")
_LOC_CLASS = re.compile(rf"(?<![\w$.])class\s+({_IDENT})(?:\s*<[^{{]*?>)?(?:\s+extends\s+([\w$.]+))?")
_LOC_IFACE = re.compile(rf"(?<![\w$.])interface\s+({_IDENT})\s*(?:<[^{{]*?>)?\s*(?:extends\s+[^{{]+)?\{{")
_LOC_TYPE = re.compile(rf"(?<![\w$.])type\s+({_IDENT})\s*(?:<[^=]*?>)?\s*=\s*")
_ARROW_HEAD = re.compile(rf"(?:async\s+)?(?:<[^>]*>\s*)?(\(|{_IDENT}\s*=>)")
_WRAPPER = re.compile(rf"(?:React\.)?(memo|forwardRef|observer)\s*(<(?:[^<>]|<[^<>]*>)*>)?\s*\(\s*")
_TYPE_WRAPPERS = {"Readonly", "Partial", "Required", "PropsWithChildren", "React", "PropsWithRef", "Omit", "Pick",
                  "NonNullable", "ComponentProps", "ComponentPropsWithoutRef", "ComponentPropsWithRef", "Record",
                  "Array", "Promise", "string", "number", "boolean", "any", "unknown", "void", "null", "undefined",
                  "keyof", "typeof", "HTMLAttributes", "ReactNode", "JSX"}


def _split_top(text: str, sep: str) -> list[str]:
    """Split at `sep` outside brackets, braces, parentheses, generics and strings."""
    out, depth, cur, i = [], 0, [], 0
    while i < len(text):
        c = text[i]
        if c in "'\"`":
            lit, j = read_literal(text, i)
            cur.append(text[i:j])
            i = j
            continue
        if c in "([{<":
            depth += 1
        elif c in ")]}" or (c == ">" and (i == 0 or text[i - 1] != "=")):
            depth = max(0, depth - 1)
        if c == sep and depth == 0:
            out.append("".join(cur))
            cur = []
        else:
            cur.append(c)
        i += 1
    out.append("".join(cur))
    return out


def _param(text: str) -> dict | None:
    text = " ".join(text.split())
    text = re.sub(r"^(?:public|private|protected|readonly|override)\s+(?:readonly\s+)?", "", text)
    if not text:
        return None
    head = _split_top(text, "=")
    optional = len(head) > 1
    left = head[0].strip()
    parts = _split_top(left, ":")
    name = parts[0].strip()
    typ = ":".join(parts[1:]).strip() if len(parts) > 1 else "?"
    if name.endswith("?"):
        name, optional = name[:-1], True
    if name.startswith("{") or name.startswith("["):
        name = name[0] + "…" + ("}" if name[0] == "{" else "]")
    if name.startswith("..."):
        optional = True
    typ = typ if len(typ) <= 60 else typ[:59] + "…"
    return {"name": name[:40], "type": typ or "?", "optional": optional}


def _params(text: str | None) -> list[dict]:
    if not text or not text.strip():
        return []
    return [p for p in (_param(x) for x in _split_top(text, ",")) if p][:30]


def _paren_text(src: str, open_idx: int) -> str | None:
    if open_idx >= len(src) or src[open_idx] != "(":
        return None
    close = _matching_paren(src, open_idx, limit=4000)
    return src[open_idx + 1:close]


def _decl_from_rhs(src: str, i: int) -> dict:
    """Shape of the value assigned at src[i]: arrow/function (with params), wrapper call, or plain const."""
    i = _skip_ws(src, i)
    w = _WRAPPER.match(src, i)
    generic = None
    if w:
        generic = w.group(2)
        i = _skip_ws(src, w.end())
    f = re.compile(rf"(?:async\s+)?function\*?\s*({_IDENT})?\s*(?:<[^(]*?>)?\s*\(").match(src, i)
    if f:
        return {"fn": True, "params": _paren_text(src, f.end() - 1), "generic": generic, "wrapped": bool(w)}
    a = _ARROW_HEAD.match(src, i)
    if a:
        if a.group(1) == "(":
            open_idx = a.end() - 1
            close = _matching_paren(src, open_idx, limit=4000)
            rest = src[close + 1:close + 200]
            if re.match(r"\s*(?::\s*[^=]{1,120}?)?\s*=>", rest):
                return {"fn": True, "params": src[open_idx + 1:close], "generic": generic, "wrapped": bool(w)}
        else:
            return {"fn": True, "params": a.group(1).split("=")[0].strip(), "generic": generic, "wrapped": bool(w)}
    return {"fn": bool(w), "params": None, "generic": generic, "wrapped": bool(w)}


def _local_types(src: str) -> dict[str, list[dict]]:
    out = {}
    for m in _LOC_IFACE.finditer(src):
        start = m.end() - 1
        out.setdefault(m.group(1), _fields(src[start + 1:_matching_paren(src, start, limit=20000)]))
    for m in _LOC_TYPE.finditer(src):
        j = m.end()
        stop = j
        depth = 0
        while stop < len(src) and stop - j < 400:
            ch = src[stop]
            if ch == "{" and depth == 0:
                end = _matching_paren(src, stop, limit=20000)
                out.setdefault(m.group(1), _fields(src[stop + 1:end]))
                break
            if ch in "(<[":
                depth += 1
            elif ch in ")>]":
                depth -= 1
            elif ch in ";\n" and depth <= 0 and stop > j:
                break
            stop += 1
    return out


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def _exports_and_props(src: str, offsets, file_name: str, jsx: bool):
    """Exports [{name, kind, line}] and the props of the main exported component (or the parameters of the main
    exported function / class constructor). Props whose type is declared elsewhere return only `props_type`."""
    line = lambda pos: _line_of(offsets, pos) + 1          # noqa: E731
    decls: dict[str, dict] = {}
    for m in _LOC_FUNC.finditer(src):
        decls.setdefault(m.group(1), {"kind": "function", "line": line(m.start()), "fn": True,
                                      "params": _paren_text(src, m.end() - 1), "annot": None, "generic": None})
    for m in _LOC_CLASS.finditer(src):
        decls.setdefault(m.group(1), {"kind": "class", "line": line(m.start()), "fn": False, "params": None,
                                      "annot": None, "generic": None, "extends": m.group(2), "pos": m.end()})
    for m in _LOC_VAR.finditer(src):
        d = _decl_from_rhs(src, m.end())
        decls.setdefault(m.group(1), {"kind": "function" if d["fn"] else "const", "line": line(m.start()),
                                      "fn": d["fn"], "params": d["params"], "annot": m.group(2),
                                      "generic": d["generic"]})
    items: list[dict] = []
    default_name = None
    seen = set()

    def add(name, kind, pos):
        if name and name not in seen:
            seen.add(name)
            items.append({"name": name, "kind": kind, "line": line(pos)})

    for m in _EXP_FUNC.finditer(src):
        name = m.group(2) or "default"
        if m.group(2) is None:
            decls.setdefault("default", {"kind": "function", "line": line(m.start()), "fn": True,
                                         "params": _paren_text(src, m.end() - 1), "annot": None, "generic": None})
        add(name, "function", m.start())
        if m.group(1):
            default_name = name
    for m in _EXP_CLASS.finditer(src):
        name = m.group(2) or "default"
        add(name, "class", m.start())
        if m.group(1):
            default_name = name
    for m in _EXP_VAR.finditer(src):
        d = decls.get(m.group(1)) or {}
        add(m.group(1), "function" if d.get("fn") else "const", m.start())
    for m in _EXP_TYPE.finditer(src):
        add(m.group(1), "type", m.start())
    for m in _EXP_LIST.finditer(src):
        if m.group(3):
            continue                                  # `export { x } from`: a re-export, not declared here
        for part in m.group(2).split(","):
            bits = part.split()
            if not bits or bits[0] == "type" and len(bits) == 1:
                continue
            if bits[0] == "type":
                bits = bits[1:]
            local = bits[0]
            public = bits[2] if len(bits) >= 3 and bits[1] == "as" else local
            d = decls.get(local)
            kind = "type" if m.group(1) or part.strip().startswith("type ") else \
                (d["kind"] if d else "const")
            if public == "default":
                default_name = local
                public = local
            add(public, kind, m.start())
    for m in _EXP_DEFAULT.finditer(src):
        if m.group(1) in decls:
            default_name = m.group(1)
            d = decls[m.group(1)]
            add(m.group(1), d["kind"], m.start())

    def is_component(name):
        d = decls.get(name)
        if not d or not name[:1].isupper():
            return False
        if d["kind"] == "class":
            return bool(d.get("extends") and re.search(r"Component$", d["extends"]))
        return bool(jsx and d.get("fn"))

    for it in items:
        if it["kind"] in ("function", "class", "const") and is_component(it["name"]):
            it["kind"] = "component"
    stem = _norm(file_name.split(".", 1)[0]) if file_name else ""
    comps = [it["name"] for it in items if it["kind"] == "component"]
    main = None
    if comps:
        if default_name in comps:
            main = default_name
        else:
            main = next((c for c in comps if _norm(c) == stem), comps[0])
    if main is None:
        fns = [it["name"] for it in items if it["kind"] in ("function", "class") and it["name"] in decls]
        if fns:
            if default_name in fns:
                main = default_name
            else:
                main = next((f for f in fns if _norm(f) == stem), None) or \
                    next((f for f in fns if decls[f]["kind"] == "function"), fns[0])
    if main is None:
        return items, [], None, None
    d = decls[main]
    if main in comps:
        props, ptype = _component_props(d, _local_types(src))
        return items, props, ptype, main
    if d["kind"] == "class":
        m = re.compile(r"\bconstructor\s*\(").search(src, d.get("pos", 0))
        if m and (m.start() - d.get("pos", 0)) < 20000:
            return items, _params(_paren_text(src, m.end() - 1)), None, main
        return items, [], None, main
    return items, _params(d.get("params")), None, main


def _component_props(d: dict, local: dict[str, list[dict]]) -> tuple[list[dict], str | None]:
    type_text = None
    destruct = None
    params = _split_top(d.get("params") or "", ",")
    first = params[0].strip() if params else ""
    if first:
        parts = _split_top(first, ":")
        if len(parts) > 1:
            type_text = ":".join(parts[1:]).strip()
            type_text = _split_top(type_text, "=")[0].strip()
        else:
            destruct = parts[0].strip()
    if not type_text and d.get("annot"):
        m = re.search(r"(?:React\.)?(?:FC|FunctionComponent|VFC|ComponentType|NamedExoticComponent)\s*<(.+)>\s*$",
                      d["annot"].strip(), re.S)
        if m:
            type_text = m.group(1).strip()
    if not type_text and d.get("generic"):
        g = _split_top(d["generic"].strip()[1:-1], ",")
        if len(g) >= 2:
            type_text = g[1].strip()
    if type_text:
        if type_text.startswith("{"):
            return _fields(type_text[1:type_text.rfind("}")]), None
        for name in re.findall(_IDENT, type_text):
            if name in _TYPE_WRAPPERS or not name[:1].isupper():
                continue
            if name in local:
                return local[name], name
            return [], name
    if destruct and destruct.startswith("{"):
        out = []
        for part in _split_top(destruct.strip()[1:-1], ","):
            p = part.strip()
            if not p or p.startswith("..."):
                continue
            nm = re.match(rf"({_IDENT})", p)
            if nm:
                out.append({"name": nm.group(1), "type": "?", "optional": "=" in p})
        return out[:60], None
    return [], None


def fallback_functions(source: str) -> list[dict]:
    """Very rough function list when lizard is missing: one entry per `function` / arrow, CC from branch keywords."""
    src = strip_comments(source)
    offsets = [m.start() for m in re.finditer("\n", src)]
    out = []
    for m in _FN_FALLBACK.finditer(src):
        line = _line_of(offsets, m.start()) + 1
        out.append({"name": f"fn@{line}", "line": line, "nloc": 1, "cc": 1})
    if out:
        out[0]["cc"] += len(_BRANCH.findall(src)) // max(1, len(out))
    return out
