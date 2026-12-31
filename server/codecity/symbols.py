"""Symbols of a project for the search (docs/contract.md "Symbols"): classes, interfaces, functions and methods of
every building file, with their qualified name, kind, file and line. Built from the per-file analysis the world was
built from (`Scan.files`, cached by blob): no file is read again. Kept per (sha, world stamp)."""
from __future__ import annotations

import bisect
import gzip
import json
import threading

from . import analysis
from .sensitive import is_sensitive

SYMBOL_VERSION = "1"
PER_FILE = 400            # symbols of one file at most (a generated file can hold thousands)
TOTAL = 80_000            # symbols of a project at most
KINDS = ("class", "interface", "function", "method")


def _named(name) -> bool:
    """A real name: not lizard's `(anonymous)` nor the fallback's `fn@12`."""
    return isinstance(name, str) and bool(name) and not name.startswith("(") and not name.startswith("fn@") \
        and name not in ("constructor", "default")


def _py(facts: dict) -> list[tuple[str, str, int]]:
    py = facts.get("py") or {}
    classes = sorted((c for c in py.get("classes") or [] if c.get("name")), key=lambda c: c["line"])
    out = [(c["name"], "class", int(c["line"])) for c in classes]
    funcs = {int(f["line"]): f["name"] for f in facts.get("functions") or [] if _named(f.get("name"))}
    for name, line in (py.get("topfuncs") or {}).items():       # lizard misses a one-line def now and then
        funcs.setdefault(int(line), name)
    starts = [c["line"] for c in classes]
    for line, name in sorted(funcs.items()):
        i = bisect.bisect_left(starts, line) - 1
        cls = classes[i] if i >= 0 and classes[i]["line"] < line <= classes[i].get("end", classes[i]["line"]) else None
        if cls is None:
            out.append((name, "function", line))
        else:                                                    # `outer.inner` (lizard) inside a class: a function
            out.append((f"{cls['name']}.{name}", "function" if "." in name else "method", line))
    return out


def _ts(facts: dict) -> list[tuple[str, str, int]]:
    ts = facts.get("ts") or {}
    ab = ts.get("abstr") or {}
    out: list[tuple[str, str, int]] = []
    seen: set[tuple[str, int]] = set()
    for it in ab.get("interfaces") or []:
        out.append((it["name"], "interface", int(it["line"])))
        seen.add((it["name"], int(it["line"])))
    for t in ts.get("types") or []:                              # exported interfaces past the cap of `abstr`
        if t.get("decl") == "interface" and (t["name"], int(t["line"])) not in seen:
            out.append((t["name"], "interface", int(t["line"])))
    classes = sorted((c for c in ab.get("classes") or [] if c.get("name")), key=lambda c: c["line"])
    for c in classes:
        out.append((c["name"], "class", int(c["line"])))
    # a class ends before the next top-level declaration (the analysis keeps no class end for TS)
    tops = sorted({int(x["line"]) for x in (ts.get("export_items") or [])} | {int(c["line"]) for c in classes} |
                  {int(i["line"]) for i in ab.get("interfaces") or []})
    spans = []
    for c in classes:
        j = bisect.bisect_right(tops, int(c["line"]))
        spans.append((int(c["line"]), tops[j] if j < len(tops) else 10 ** 9, c))
    for f in facts.get("functions") or []:
        name, line = f.get("name"), int(f.get("line") or 0)
        if not _named(name) or not line:
            continue
        owner = next((c for a, b, c in spans if a <= line < b and name in (c.get("methods") or [])), None)
        out.append((f"{owner['name']}.{name}", "method", line) if owner else (name, "function", line))
    return out


def _java(facts: dict) -> list[tuple[str, str, int]]:
    out = []
    for c in (facts.get("java") or {}).get("classes") or []:
        name = f"{c['nested']}.{c['name']}" if c.get("nested") else c["name"]
        out.append((name, "interface" if c["decl"] == "interface" else "class", int(c["line"])))
        out += [(f"{name}.{m}", "method", int(line)) for m, line in c["lines"].items()]
    return out


def symbols_of(facts: dict) -> list[tuple[str, str, int]]:
    """(qualified name, kind, line) of one file's analysis, sorted by line, without duplicates."""
    lang = facts.get("lang")
    got = _py(facts) if lang == "py" else _ts(facts) if lang == "ts" else _java(facts) if lang == "java" else []
    seen, out = set(), []
    for s in sorted(got, key=lambda s: (s[2], KINDS.index(s[1]), s[0])):
        if (s[0], s[2]) in seen:
            continue
        seen.add((s[0], s[2]))
        out.append(s)
    return out[:PER_FILE]


def build(built, sc) -> dict:
    """`Symbols` of a built world and its scan (docs/contract.md "Symbols")."""
    files: list[list[str]] = []
    rows: list[list] = []
    truncated = False
    for path in sorted(sc.files):
        if is_sensitive(path) or analysis.lang_of(path) == "other":
            continue
        bid, _annex = built.locate(path)
        if bid is None:
            continue
        syms = symbols_of(sc.files[path])
        if not syms:
            continue
        if len(rows) + len(syms) > TOTAL:
            truncated = True
            break
        fi = len(files)
        files.append([path, bid])
        rows.extend([name, kind, fi, line] for name, kind, line in syms)
    return {"sha": sc.sha, "files": files, "symbols": rows, "truncated": truncated}


class SymbolService:
    """Symbols per project, computed on demand and kept for (sha, world stamp): a new world drops them."""

    def __init__(self, worlds):
        self.worlds = worlds
        self._cache: dict[str, tuple] = {}
        self._lock = threading.Lock()
        self.stats: dict[str, dict] = {}

    def get(self, project) -> dict:
        built, sc, _ = self.worlds.get(project)
        stamp = (sc.sha, built.stamp, SYMBOL_VERSION)
        with self._lock:
            cur = self._cache.get(project.key)
            if cur and cur[0] == stamp:
                return cur[1]
        data = build(built, sc)
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        out = {"raw": raw, "gz": gzip.compress(raw, 6), "count": len(data["symbols"]),
               "etag": f'"sym-{project.key}-{sc.sha[:12]}-{built.stamp}-v{SYMBOL_VERSION}"'}
        self.stats[project.key] = {"count": out["count"], "files": len(data["files"]), "bytes": len(raw),
                                   "gz": len(out["gz"])}
        with self._lock:
            self._cache[project.key] = (stamp, out)
        return out

    def forget(self, key: str) -> None:
        with self._lock:
            self._cache.pop(key, None)
