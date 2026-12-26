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
    fields, depth, cur = [], 0, ""
    for ch in body:
        if ch in "{[(<":
            depth += 1
        elif ch in "}])>":
            depth -= 1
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


def analyze(source: str) -> dict:
    src = strip_comments(source)
    offsets = [m.start() for m in re.finditer("\n", src)]
    imports = []
    for m in _IMPORT_FROM.finditer(src):
        names = re.findall(_IDENT, m.group(3).replace(" as ", " "))
        imports.append({"spec": m.group(4), "line": _line_of(offsets, m.start()) + 1,
                        "type": bool(m.group(2)) or (m.group(3).strip().startswith("{ type") and False),
                        "names": names[:30], "lazy": False})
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

    props: list[str] = []
    for m in _BASE_PROP.finditer(src):      # object property holding a path: { base: `/x/${id}` }
        lit, _ = read_literal(src, m.end())
        if lit is not None and lit.startswith("/") and m.group(1) not in bases:
            bases[m.group(1)] = lit
            props.append(m.group(1))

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

    types = []
    for m in _TYPE_DECL.finditer(src):
        name = m.group(1) or m.group(2)
        start = m.end() - 1
        end = _matching_paren(src, start, limit=20000)
        types.append({"name": name, "line": _line_of(offsets, m.start()) + 1, "fields": _fields(src[start + 1:end])})

    main = bool(re.search(r"\b(createRoot|ReactDOM\.render|hydrateRoot|createApp)\s*\(", src))
    exports = []
    for m in _EXPORT_DECL.finditer(src):
        exports.append(m.group(1))
    for m in _EXPORT_LIST.finditer(src):
        exports += [x for x in re.findall(_IDENT, re.sub(r"\bas\s+\w+", "", m.group(1)))]
    default_export = bool(re.search(r"\bexport\s+default\b", src))
    jsx = bool(_JSX.search(src))
    only_types = bool((types or _TYPE_ONLY_DECL.search(src)) and not _RUNTIME.search(src))
    state = bool(_STATE.search(src))
    return {"imports": imports, "bases": bases, "exported_bases": exported, "prop_bases": props, "calls": calls,
            "types": types, "main": main, "exports": exports[:40], "default_export": default_export, "jsx": jsx,
            "only_types": only_types, "state": state}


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
