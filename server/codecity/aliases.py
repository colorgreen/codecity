"""Path aliases of the TS/JS components (docs/contract.md, "Boundaries", imports): what `@ui/Button` means.

Sources, read from the scanned commit (blobs of the tree, never the working copy):

- `tsconfig*.json` of the component's project directory (the component path or its nearest ancestor holding a
  `tsconfig.json`): `compilerOptions.paths` and `baseUrl`, following `extends` (relative paths only; a package base
  config is skipped) and `references`. The files are JSON with comments and trailing commas. A config's `paths` are
  relative to its `baseUrl`, else to its own directory; an extending config inherits `paths`/`baseUrl` it does not set.
- `vite.config.{ts,mts,js,mjs,cjs}` of that directory: `resolve.alias` when written as literals, as an object
  (`"@ui": <target>`) or a list (`{find: "@ui", replacement: <target>}`). A target is a string literal, or a call
  holding exactly one relative string literal (`path.resolve(__dirname, "./src")`, `fileURLToPath(new URL("./src",
  import.meta.url))`, a local helper `r("./src")`), taken relative to the config file. Anything else is ignored.

Rules are kept per project directory (the scope: importers under it use them). TypeScript semantics: an exact pattern
or one `*`; the longest prefix wins; the targets are tried in order. A Vite alias `find` matches `find` itself and
`find/...`. An import that matches an alias but no file is dropped (never a guess) and counted.
"""
from __future__ import annotations

import json
import posixpath
import re
from dataclasses import dataclass, field

VITE_NAMES = ("vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs")
MAX_CONFIGS = 24


@dataclass
class Rules:
    scope: str                                                  # project directory ("" = repo root)
    paths: list[tuple[str, list[str]]] = field(default_factory=list)   # pattern -> repo-path targets (with `*`)
    base_url: str | None = None                                 # repo path of `baseUrl`
    sources: list[str] = field(default_factory=list)            # files the rules come from

    def match(self, spec: str) -> list[str] | None:
        """Repo-path candidates of an aliased import, in order; None when no pattern matches."""
        best, best_len = None, -1
        for pat, targets in self.paths:
            if "*" in pat:
                pre, suf = pat.split("*", 1)
                if spec.startswith(pre) and spec.endswith(suf) and len(spec) >= len(pre) + len(suf):
                    if len(pre) > best_len:
                        star = spec[len(pre):len(spec) - len(suf)]
                        best, best_len = [t.replace("*", star, 1) for t in targets], len(pre)
            elif spec == pat:
                return list(targets)                        # an exact pattern beats every wildcard
        return best


def strip_jsonc(text: str) -> str:
    """JSON with `//` and `/* */` comments and trailing commas -> JSON."""
    out, i, n = [], 0, len(text)
    while i < n:
        c = text[i]
        if c == '"':
            j = i + 1
            while j < n and text[j] != '"':
                j += 2 if text[j] == "\\" else 1
            out.append(text[i:j + 1])
            i = j + 1
        elif text.startswith("//", i):
            j = text.find("\n", i)
            i = n if j < 0 else j
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 2
        else:
            out.append(c)
            i += 1
    return re.sub(r",(\s*[}\]])", r"\1", "".join(out))


def _norm(p: str) -> str:
    p = posixpath.normpath(p)
    return "" if p == "." else p


def _rel(base_dir: str, target: str) -> str | None:
    """Repo path of `target` relative to `base_dir` (None when it leaves the repository or is absolute)."""
    if target.startswith("/"):
        return None
    p = _norm(posixpath.join(base_dir, target))
    return None if p.startswith("..") else p


def project_dir(comp_path: str, tracked: dict[str, str]) -> str:
    """The component's project directory: the component path or its nearest ancestor with a `tsconfig.json` or a
    Vite config; the component path itself when there is none."""
    d = comp_path
    while True:
        if any(posixpath.join(d, n) in tracked for n in ("tsconfig.json",) + VITE_NAMES):
            return d
        if not d:
            return comp_path
        d = posixpath.dirname(d)


def _tsconfig(path: str, read, seen: set[str], out: Rules, refs: list[str]) -> tuple[list | None, str | None,
                                                                                   str | None]:
    """(paths entries, baseUrl repo path, the directory `paths` are relative to) of one config, inherited values
    filled from what it extends; the configs it references are appended to `refs` (read after it)."""
    if path in seen or len(seen) >= MAX_CONFIGS:
        return None, None, None
    seen.add(path)
    raw = read(path)
    if raw is None:
        return None, None, None
    try:
        data = json.loads(strip_jsonc(raw))
    except ValueError:
        return None, None, None
    if not isinstance(data, dict):
        return None, None, None
    out.sources.append(path)
    here = posixpath.dirname(path)
    paths, base, rel_to = None, None, None
    ext = data.get("extends")
    for e in ([ext] if isinstance(ext, str) else ext if isinstance(ext, list) else []):
        if isinstance(e, str) and e.startswith("."):
            target = _rel(here, e if e.endswith(".json") else e + ".json")
            if target:
                p2, b2, r2 = _tsconfig(target, read, seen, out, refs)
                paths, base, rel_to = (p2, b2, r2) if p2 is not None else (paths, b2 or base, rel_to)
    co = data.get("compilerOptions") if isinstance(data.get("compilerOptions"), dict) else {}
    if isinstance(co.get("baseUrl"), str):
        base = _rel(here, co["baseUrl"])
        rel_to = base
    if isinstance(co.get("paths"), dict):
        paths = [(k, [t for t in v if isinstance(t, str)]) for k, v in co["paths"].items()
                 if isinstance(k, str) and isinstance(v, list)]
        rel_to = base if base is not None else here
    for r in data.get("references") or []:
        if isinstance(r, dict) and isinstance(r.get("path"), str):
            target = _rel(here, r["path"])
            if target is not None and not target.endswith(".json"):
                target = posixpath.join(target, "tsconfig.json")
            if target:
                refs.append(target)
    return paths, base, rel_to


def _add(out: Rules, paths: list | None, rel_to: str | None) -> None:
    if not paths or rel_to is None:
        return
    have = {p for p, _ in out.paths}
    for pat, targets in paths:
        if pat in have:
            continue
        repo = [t2 for t2 in (_rel(rel_to, t) for t in targets) if t2 is not None]
        if repo:
            out.paths.append((pat, repo))


_STR = r"""(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')"""
_KEY = re.compile(r"""(?:^|[{,\s])(?:"([^"]+)"|'([^']+)'|([A-Za-z_$@][\w$@-]*))\s*:\s*""")


def _balanced(src: str, i: int, open_c: str, close_c: str) -> int:
    """Index just past the bracket closing the one at `i` (strings skipped), -1 when unbalanced."""
    depth, j, n = 0, i, len(src)
    while j < n:
        c = src[j]
        if c in "\"'`":
            k = j + 1
            while k < n and src[k] != c:
                k += 2 if src[k] == "\\" else 1
            j = k + 1
            continue
        if c == open_c:
            depth += 1
        elif c == close_c:
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    return -1


def _target(expr: str, here: str) -> str | None:
    """Repo path of a Vite alias target written as a literal (see the module docstring), else None."""
    expr = expr.strip()
    m = re.fullmatch(_STR, expr)
    if m:
        lit = m.group(1) if m.group(1) is not None else m.group(2)
        return _rel(here, lit) if lit.startswith(".") else None
    if not re.match(r"^[A-Za-z_$][\w$.]*\s*\(", expr) or not expr.endswith(")"):
        return None
    lits = [a if a is not None else b for a, b in re.findall(_STR, expr)]
    if len(lits) != 1 or not lits[0].startswith("."):
        return None
    rest = re.sub(_STR, "", expr)
    if not re.fullmatch(r"[\w$.\s(),]*", rest.replace("new URL", "URL")):
        return None
    return _rel(here, lits[0])


def _split_top(body: str) -> list[str]:
    """Top-level comma-separated parts of an object or array body."""
    parts, depth, cur, i, n = [], 0, [], 0, len(body)
    while i < n:
        c = body[i]
        if c in "\"'`":
            k = i + 1
            while k < n and body[k] != c:
                k += 2 if body[k] == "\\" else 1
            cur.append(body[i:k + 1])
            i = k + 1
            continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        if c == "," and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(c)
        i += 1
    if "".join(cur).strip():
        parts.append("".join(cur))
    return parts


def vite_aliases(src: str, here: str) -> list[tuple[str, str]]:
    """(find, repo path) of the literal `resolve.alias` entries of a Vite config."""
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    src = re.sub(r"(?m)(^|[^:\"'])//.*$", r"\1", src)
    out = []
    for m in re.finditer(r"\balias\s*:\s*([\[{])", src):
        start = m.start(1)
        end = _balanced(src, start, m.group(1), "]" if m.group(1) == "[" else "}")
        if end < 0:
            continue
        body = src[start + 1:end - 1]
        for part in _split_top(body):
            part = part.strip()
            if not part:
                continue
            if m.group(1) == "{":
                k = re.match(r"""^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z_$@][\w$@-]*))\s*:\s*(.+)$""", part, re.S)
                if k:
                    find = k.group(1) or k.group(2) or k.group(3)
                    t = _target(k.group(4), here)
                    if t is not None:
                        out.append((find, t))
            elif part.startswith("{") and part.endswith("}"):
                f = re.search(r"\bfind\s*:\s*" + _STR, part)
                r = re.search(r"\breplacement\s*:\s*(.+?)\s*(?:,\s*\w+\s*:|$)", part[1:-1].strip(), re.S)
                if f and r:
                    t = _target(r.group(1), here)
                    if t is not None:
                        out.append((f.group(1) if f.group(1) is not None else f.group(2), t))
    return out


def load(components: list, tracked: dict[str, str], read) -> list[Rules]:
    """Alias rules of the TS/JS components. `tracked`: repo path -> blob of the scanned tree; `read(path)` -> text of
    a tracked file (None when it cannot be read)."""
    out: list[Rules] = []
    done: set[str] = set()
    for c in components:
        if c.stack == "python" or c.role == "infra":
            continue
        d = project_dir(c.path or "", tracked)
        if d in done:
            continue
        done.add(d)
        rules = Rules(scope=d)
        seen: set[str] = set()
        queue = [posixpath.join(d, "tsconfig.json")]            # the root config, its references, then the others
        queue += sorted(p for p in tracked if posixpath.dirname(p) == d and
                        re.fullmatch(r"tsconfig[\w.-]*\.json", posixpath.basename(p)))
        while queue:
            cfg = queue.pop(0)
            if cfg in seen or cfg not in tracked or (d and not cfg.startswith(d + "/")):
                continue                                      # references are followed inside the project only
            refs: list[str] = []
            paths, base, rel_to = _tsconfig(cfg, read, seen, rules, refs)
            _add(rules, paths, rel_to)
            if base is not None and rules.base_url is None:
                rules.base_url = base
            queue[0:0] = refs
        for name in VITE_NAMES:
            vp = posixpath.join(d, name)
            if vp in tracked:
                src = read(vp)
                if src is None:
                    continue
                found = vite_aliases(src, d)
                if found:
                    rules.sources.append(vp)
                have = {p for p, _ in rules.paths}
                for find, t in found:
                    for pat, tgt in ((find, t), (find.rstrip("/") + "/*", t + "/*")):
                        if pat not in have:
                            rules.paths.append((pat, [tgt]))
                            have.add(pat)
        if rules.paths or rules.base_url is not None:
            out.append(rules)
    return out


def to_json(rules: list[Rules]) -> list[dict]:
    return [{"scope": r.scope, "paths": [[p, t] for p, t in r.paths], "baseUrl": r.base_url, "sources": r.sources}
            for r in rules]


def from_json(data) -> list[Rules]:
    out = []
    for r in data or []:
        out.append(Rules(r["scope"], [(p, list(t)) for p, t in r["paths"]], r.get("baseUrl"), list(r["sources"])))
    return out
