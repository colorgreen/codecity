"""Facts of one Java file by light parsing (no grammar, standard library only): package, imports, types with their
members, Spring routes, HTTP clients; and the operations of an OpenAPI document, from which build plugins generate the
interfaces that controllers implement. Everything is plain JSON; cross-file linking happens in `world.py`.
"""
from __future__ import annotations

import bisect
import re

_MODIFIERS = {"public", "protected", "private", "static", "final", "abstract", "default", "sealed", "synchronized",
              "native", "transient", "volatile", "strictfp", "non-sealed"}
_MASK = re.compile(r'"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|//[^\n]*|/\*[\s\S]*?\*/')
_TYPE = re.compile(r"(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)")
_ANNO = re.compile(r"@(?!interface\b)([A-Za-z_$][\w$.]*)")
_WORD = re.compile(r"non-sealed\b|[A-Za-z_$][\w$]*")
_IMPORT = re.compile(r"\bimport\s+(static\s+)?([\w$.]+?)(\.\*)?\s*;")
_PACKAGE = re.compile(r"\bpackage\s+([\w$.]+)\s*;")
_NAME = re.compile(r"(?<![\w$.])[A-Z][\w$]*")
_STRING = re.compile(r'"((?:\\.|[^"\\])*)"')
_MAPPINGS = {"GetMapping": "GET", "PostMapping": "POST", "PutMapping": "PUT", "PatchMapping": "PATCH",
             "DeleteMapping": "DELETE"}
CONTROLLERS = {"RestController", "Controller"}
# Spring beans carry behaviour whatever Lombok generates for them: never cargo
_BEANS = CONTROLLERS | {"Service", "Component", "Repository", "Configuration", "ConfigurationProperties",
                        "SpringBootApplication", "ControllerAdvice", "RestControllerAdvice", "FeignClient", "Mapper"}
_WRITE = re.compile(r"\b\w*(?:repository|repo|dao|entitymanager|session|em)\s*\.\s*"
                    r"(?:save\w*|delete\w*|persist|merge|remove)\s*\(", re.I)
_CALL = re.compile(r"(?<![\w$])(?:this\s*\.\s*)?([a-z_$][\w$]*)\s*\.\s*([a-z_$][\w$]*)\s*\(")
_CLIENT = re.compile(r"\w+(?:Api|Client)$")
_COLLECTION = re.compile(r"^(?:\w+\.)*(?:List|Set|Collection|Map|Optional|Iterable)\b")


def _mask(source: str) -> tuple[str, str]:
    """(code without comments and contents of strings, code without comments), both with the offsets of `source`."""
    def blank(s):
        return re.sub(r"[^\n]", " ", s)

    def bare(m):
        s = m.group(0)
        return blank(s) if s[0] == "/" else s[0] + blank(s[1:-1]) + s[-1]
    return _MASK.sub(bare, source), _MASK.sub(lambda m: blank(m.group(0)) if m.group(0)[0] == "/" else m.group(0), source)


def _close(code: str, i: int, end: int) -> int:
    """Offset of the bracket matching the one at `i` (`end` when there is none)."""
    opening = code[i]
    closing = {"(": ")", "{": "}", "<": ">"}[opening]
    depth = 0
    for j in range(i, end):
        if code[j] == opening:
            depth += 1
        elif code[j] == closing:
            depth -= 1
            if depth == 0:
                return j
    return end


def _split(s: str) -> list[str]:
    """Split at commas outside any brackets."""
    out, depth, cur = [], 0, ""
    for ch in s:
        if ch in "(<{[":
            depth += 1
        elif ch in ")>}]":
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    return [x.strip() for x in [*out, cur] if x.strip()]


def _simple(t: str) -> str:
    """`a.b.Foo<Bar>` -> `Foo`."""
    return re.sub(r"<.*", "", t, flags=re.S).strip().rsplit(".", 1)[-1]


def _text(s: str, limit: int = 60) -> str:
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= limit else s[:limit - 1] + "…"


class _Parser:
    def __init__(self, source: str):
        self.code, self.raw = _mask(source)
        self.starts = [0] + [m.end() for m in re.finditer("\n", source)]
        self.types: list[dict] = []

    def line(self, off: int) -> int:
        return bisect.bisect_right(self.starts, off)

    def head(self, a: int, b: int) -> tuple[dict[str, str], set[str], int]:
        """Annotations (simple name -> its arguments as written) and modifiers at `a`; the offset after them."""
        annos, mods = {}, set()
        while True:
            while a < b and self.code[a].isspace():
                a += 1
            m = _ANNO.match(self.code, a, b)
            if m:
                a = m.end()
                args = re.compile(r"\s*\(").match(self.code, a, b)
                text = ""
                if args:
                    end = _close(self.code, args.end() - 1, b)
                    text = self.raw[args.end():end]
                    a = end + 1
                annos.setdefault(m.group(1).rsplit(".", 1)[-1], text)
                continue
            m = _WORD.match(self.code, a, b)
            if m and m.group(0) in _MODIFIERS:
                mods.add(m.group(0))
                a = m.end()
                continue
            return annos, mods, a

    def members(self, a: int, b: int, owner: dict | None) -> None:
        """The declarations between two offsets: types (also nested ones), and the owner's methods and fields."""
        code, i, start, assigned = self.code, a, a, False
        if owner is not None and owner["decl"] == "enum":         # its constants come first
            while i < b and code[i] != ";":
                i = _close(code, i, b) if code[i] in "({" else i
                i += 1
            i = start = min(i + 1, b)
        while i < b:
            ch = code[i]
            if ch == "(":
                i = _close(code, i, b)
            elif ch == "=":
                assigned = True
            elif ch == ";":
                self.member(start, i, None, owner)
                start, assigned = i + 1, False
            elif ch == "{":
                end = _close(code, i, b)
                if not assigned:                                  # else an initializer: goes on to its semicolon
                    self.member(start, i, end, owner)
                    start = end + 1
                i = end
            i += 1

    def member(self, a: int, brace: int, end: int | None, owner: dict | None) -> None:
        annos, mods, p = self.head(a, brace)
        text = self.code[p:brace]
        m = _TYPE.match(text)
        if m:
            if end is not None:
                self.type(m, text, p, brace, end, annos, mods, owner)
            return
        if owner is None or not text.strip():
            return
        eq = text.find("=")
        par = text.find("(")
        if par >= 0 and (eq < 0 or par < eq):
            m = re.search(r"([A-Za-z_$][\w$]*)\s*$", text[:par])
            if not m:
                return
            stop = _close(self.code, p + par, brace)
            params = []
            for x in _split(self.code[p + par + 1:stop]):
                x = re.sub(r"@[\w.]+\s*(\([^()]*\))?|\bfinal\b", " ", x)
                pm = re.match(r"\s*(.+?)\s*([A-Za-z_$][\w$]*)\s*$", x, re.S)
                if pm:
                    params.append({"name": pm.group(2), "type": _text(pm.group(1)), "optional": False})
            abstract = end is None and (owner["decl"] == "interface" or "abstract" in mods)
            body = 0 if end is None else self.line(end) - self.line(brace)
            owner["_methods"].append({"name": m.group(1), "line": self.line(p + m.start()), "returns": text[:m.start()].strip(),
                                      "params": params[:30], "annos": annos, "abstract": abstract, "body": body,
                                      "public": "private" not in mods, "static": "static" in mods})
            return
        m = re.match(r"\s*([\w$.]+(?:\s*<.*>)?(?:\s*\[\s*\])*)\s+([A-Za-z_$][\w$]*)", text[:eq] if eq >= 0 else text, re.S)
        if m:
            value = _STRING.search(self.raw, p + eq, brace) if eq >= 0 else None
            owner["_fields"].append({"name": m.group(2), "type": _text(m.group(1)), "annos": annos, "static": "static" in mods,
                                     "const": value.group(1) if value and "final" in mods else None, "init": eq >= 0})

    def type(self, m, text, p, brace, end, annos, mods, owner) -> None:
        rest = text[m.end():]
        t = {"name": m.group(2), "decl": m.group(1), "line": self.line(p + m.start()), "end": self.line(end), "annos": annos,
             "abstract_type": "abstract" in mods, "nested": owner["name"] if owner else None, "_methods": [], "_fields": [],
             "extends": [], "implements": []}
        rest = rest.lstrip()
        if rest.startswith("<"):
            rest = rest[_close(rest, 0, len(rest)) + 1:]
        if t["decl"] == "record" and rest.lstrip().startswith("("):
            rest = rest.lstrip()
            stop = _close(rest, 0, len(rest))
            for x in _split(re.sub(r"@[\w.]+\s*(\([^()]*\))?", " ", rest[1:stop])):
                f = re.match(r"(.+?)\s*([A-Za-z_$][\w$]*)\s*$", x, re.S)
                if f:
                    t["_fields"].append({"name": f.group(2), "type": _text(f.group(1)), "annos": {}, "static": False,
                                         "const": None, "init": False})
            rest = rest[stop + 1:]
        for kw, key in (("extends", "extends"), ("implements", "implements")):
            k = re.search(rf"\b{kw}\b(.*?)(?=\b(?:extends|implements|permits)\b(?![^<]*>)|$)", rest, re.S)
            if k:
                t[key] = [_text(x, 200) for x in _split(k.group(1))]
        self.types.append(t)
        self.members(brace + 1, end, t)


def _strings(args: str, consts: dict[str, str], *keys: str) -> list[str]:
    """String values of an annotation's attribute (the first of `keys` present, else the unnamed value)."""
    named = {}
    unnamed = None
    for part in _split_raw(args):
        m = re.match(r"\s*(\w+)\s*=(?!=)\s*(.*)$", part, re.S)
        if m:
            named[m.group(1)] = m.group(2)
        elif unnamed is None:
            unnamed = part
    text = next((named[k] for k in keys if k in named), None)
    if text is None:
        text = unnamed
    if text is None:
        return []
    out = []
    for item in _split_raw(text.strip().removeprefix("{").removesuffix("}") if text.strip().startswith("{") else text):
        s, known = "", False
        for piece in re.findall(r'"(?:\\.|[^"\\])*"|[A-Za-z_$][\w$.]*', item):
            if piece[0] == '"':
                s, known = s + piece[1:-1], True
            elif piece.rsplit(".", 1)[-1] in consts:
                s, known = s + consts[piece.rsplit(".", 1)[-1]], True
        if known:
            out.append(s)
    return out


def _split_raw(s: str) -> list[str]:
    """`_split` for text with strings in it: brackets and commas inside them do not count (`"/a/{id}"`)."""
    held: list[str] = []

    def hold(m):
        held.append(m.group(0))
        return f"\0{len(held) - 1}\0"
    return [re.sub("\0(\\d+)\0", lambda m: held[int(m.group(1))], x)
            for x in _split(re.sub(r'"(?:\\.|[^"\\])*"', hold, s))]


def _routes(annos: dict[str, str], consts: dict[str, str]) -> list[tuple[str, str]]:
    out = []
    for a, args in annos.items():
        if a in _MAPPINGS:
            methods = [_MAPPINGS[a]]
        elif a == "RequestMapping":
            methods = re.findall(r"\b(?:RequestMethod\s*\.\s*)?(GET|POST|PUT|PATCH|DELETE)\b", _STRING.sub("", args)) or ["GET"]
        else:
            continue
        out += [(m, p) for m in methods for p in _strings(args, consts, "value", "path") or [""]]
    return out


def _types_in(text: str) -> list[str]:
    skip = {"ResponseEntity", "List", "Set", "Map", "Optional", "Collection", "String", "Long", "Integer", "Void", "Mono", "Flux",
            "Object", "Boolean", "Page"}
    return [n for n in _NAME.findall(text) if n not in skip][:3]


def _class(t: dict, nloc) -> dict:
    fields = [f for f in t["_fields"] if not f["static"]]
    methods = [m for m in t["_methods"] if m["name"] != t["name"]]
    lines = nloc(t["line"], t["end"])
    annos = set(t["annos"])
    entity = bool(annos & {"Entity", "MappedSuperclass", "Embeddable"})
    # cargo: a record or a Lombok data class that is no Spring bean and has little logic of its own
    logic = sum(m["body"] for m in methods if m["name"] not in ("equals", "hashCode", "toString", "builder"))
    data = t["decl"] == "record" or (t["decl"] == "class" and bool(annos & {"Data", "Value"}))
    schema = not entity and data and bool(fields) and not annos & _BEANS and (logic <= 5 or logic * 2 < lines)
    table = None
    if "Entity" in annos:
        table = next(iter(_strings(t["annos"].get("Table", ""), {}, "name")), None) or \
            re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", t["name"]).lower()
    return {"name": t["name"], "decl": t["decl"], "line": t["line"], "end": t["end"], "nloc": lines, "nested": t["nested"],
            "decorators": sorted(annos), "extends": t["extends"], "implements": t["implements"],
            "abstract": t["abstract_type"] or t["decl"] == "interface",
            "bases": list(dict.fromkeys(_simple(x) for x in t["extends"] + t["implements"])),
            "shape": "entity" if entity else "schema" if schema else None, "table": table,
            "fields": [{"name": f["name"], "type": f["type"], "pk": bool({"Id", "EmbeddedId"} & set(f["annos"])),
                        "optional": f["type"].startswith("Optional") or "Nullable" in f["annos"],
                        "fk": _simple(f["type"]) if {"ManyToOne", "OneToOne"} & set(f["annos"]) and not _COLLECTION.match(f["type"])
                        else None} for f in fields][:80],
            "methods": list(dict.fromkeys(m["name"] for m in methods if m["public"]))[:60],
            "lines": {m["name"]: m["line"] for m in reversed(methods)},
            "returns": {m["name"]: _types_in(m["returns"]) for m in reversed(methods) if _types_in(m["returns"])}
            if annos & CONTROLLERS else {},
            "takes": {m["name"]: [n for x in m["params"] for n in _types_in(x["type"])][:3] for m in reversed(methods)}
            if annos & CONTROLLERS else {}}


def analyze(source: str, name: str = "") -> dict:
    p = _Parser(source)
    code = p.code
    has_code = [bool(x.strip()) for x in code.split("\n")]

    def nloc(a: int, b: int) -> int:
        return sum(has_code[a - 1:b])
    pk = _PACKAGE.search(code)
    imports = [{"name": m.group(2), "static": bool(m.group(1)), "star": bool(m.group(3)), "line": p.line(m.start())}
               for m in _IMPORT.finditer(code)]
    body = max([m.end() for m in _IMPORT.finditer(code)] + [pk.end() if pk else 0])
    p.members(body, len(code), None)
    classes = [_class(t, nloc) for t in p.types]
    routes, clients, calls = [], {}, []
    for t in p.types:
        consts = {f["name"]: f["const"] for f in t["_fields"] if f["const"] is not None}
        feign = "FeignClient" in t["annos"]
        if feign or set(t["annos"]) & CONTROLLERS:
            prefix = (_strings(t["annos"].get("RequestMapping", ""), consts, "value", "path") or
                      _strings(t["annos"].get("FeignClient", ""), consts, "path") if "RequestMapping" in t["annos"] or
                      re.search(r"\bpath\s*=", t["annos"].get("FeignClient", "")) else []) or [""]
            for m in t["_methods"]:
                for pre in prefix:
                    for method, path in _routes(m["annos"], consts):
                        full = "/" + "/".join(x.strip("/") for x in (pre, path) if x.strip("/"))
                        if feign:
                            calls.append({"callee": f"{t['name']}.{m['name']}", "method": method, "path": full, "line": m["line"]})
                        else:
                            routes.append({"cls": t["name"], "method": method, "path": full, "function": m["name"], "line": m["line"],
                                           "request": [n for x in m["params"] for n in _types_in(x["type"])][:3],
                                           "response": _types_in(m["returns"])})
            if not feign:
                next(c for c in classes if c["name"] == t["name"])["prefix"] = prefix[0]
        for f in t["_fields"] + [x for m in t["_methods"] for x in m["params"]]:
            if _CLIENT.fullmatch(_simple(f["type"])):
                clients[f["name"]] = _simple(f["type"])
    # calls of generated API clients: `client.operation(...)`, resolved with the OpenAPI document (world.py)
    uses = {(clients[m.group(1)], m.group(2)): p.line(m.start()) for m in reversed(list(_CALL.finditer(code)))
            if m.group(1) in clients}
    tops = [t for t in p.types if t["nested"] is None]
    stem = name.rsplit(".", 1)[0]
    main = next((t for t in tops if t["name"] == stem), tops[0] if tops else None)
    ctor = next((m["params"] for m in main["_methods"] if m["name"] == main["name"]), None) if main else None
    if ctor is None and main and set(main["annos"]) & {"RequiredArgsConstructor", "AllArgsConstructor"}:
        ctor = [{"name": f["name"], "type": f["type"], "optional": False} for f in main["_fields"]
                if not f["static"] and not f["init"]]
    return {"package": pk.group(1) if pk else "", "imports": imports, "classes": classes, "routes": routes, "calls": calls,
            "client_calls": [{"api": a, "function": f, "line": ln} for (a, f), ln in sorted(uses.items())],
            "names": sorted(set(_NAME.findall(code[body:]))), "writes_orm": bool(_WRITE.search(code)),
            "topnloc": sum(c["nloc"] for c in classes if not c["nested"] and not c["shape"]),
            "exports": [{"name": t["name"], "kind": "type" if t["decl"] in ("interface", "enum") else "class", "line": t["line"]}
                        for t in tops],
            "params": (ctor or [])[:30]}


# ------------------------------------------------------------------------------------------------------------- OpenAPI
_SPEC = re.compile(r"(?:^|/)(?:openapi|swagger)[^/]*(?:/.*)?\.ya?ml$|\bopenapi\b[^/]*\.ya?ml$", re.I)
_VERBS = ("get", "post", "put", "patch", "delete")


def is_spec(path: str) -> bool:
    """An OpenAPI document by its place: under `openapi/` or `swagger/`, or named so."""
    return bool(_SPEC.search(path))


def _camel(s: str) -> str:
    return "".join(w[:1].upper() + w[1:] for w in re.split(r"[^A-Za-z0-9]+", s) if w)


def _lower(s: str) -> str:
    return s[:1].lower() + s[1:]


def spec_operations(source: str) -> list[dict]:
    """`[{api, function, method, path}]` of an OpenAPI YAML document: the interface (`<Tag>Api`) and method names
    openapi-generator derives with `useTags`. Block style only (inline `tags: [a]` too); anything else gives []."""
    out: list[dict] = []
    path = op = None
    indents: list[int] = []            # of the path and of the verb
    inside = tags = False
    for line in source.splitlines():
        text = line.split(" #", 1)[0].rstrip()
        if not text.strip() or text.lstrip().startswith("#"):
            continue
        ind = len(text) - len(text.lstrip())
        s = text.strip()
        if ind == 0:
            inside, path, op = s == "paths:", None, None
            continue
        if not inside:
            continue
        m = re.match(r"""["']?(/[^"']*?)["']?\s*:""", s)
        if m and (path is None or ind <= indents[0]):
            path, op, indents = m.group(1), None, [ind]
            continue
        if path is None:
            continue
        m = re.fullmatch(r"(\w+):", s)
        if m and m.group(1) in _VERBS and (len(indents) == 1 or ind == indents[1]):
            indents = [indents[0], ind]
            op = {"method": m.group(1).upper(), "path": path, "tag": None, "id": None}
            out.append(op)
            tags = False
            continue
        if op is None or ind <= indents[1]:
            op = None
            continue
        if tags and op["tag"] is None and s.startswith("- "):
            op["tag"] = s[2:].strip(" \"'")
        tags = False
        m = re.match(r"tags:\s*(?:\[\s*([^,\]]+))?", s)
        if m:
            op["tag"], tags = (m.group(1).strip(" \"'") if m.group(1) else None), not m.group(1)
        m = re.match(r"operationId:\s*[\"']?([\w-]+)", s)
        if m:
            op["id"] = m.group(1)
    return [{"api": (_camel(o["tag"]) if o["tag"] else "Default") + "Api",
             "function": _lower(_camel(o["id"])) if o["id"] else _lower(_camel(o["path"])) + o["method"].capitalize(),
             "method": o["method"], "path": o["path"]} for o in out]
