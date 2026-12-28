"""Previews of components from a static Storybook build (docs/contract.md, "Previews: what a component looks like").

`[[project]] preview = "dir"` names the build: `index.json` (Storybook index, v4/v5: `entries` by id with `type`,
`importPath`, `componentPath`, `name`, `title`) and `iframe.html`, built offline by the owner's tooling, never by the
server; an optional `codecity-preview.json {sha, ref, builtAt}` says what it was built from. Paths in the index are
relative to the Storybook project (`./src/ui/Button.tsx`); they are compared as suffixes of the repository paths on
whole path segments. A building gets the stories whose `componentPath` is its main file, whose `importPath` is a file
of its `stories` annex, or whose `importPath` is the building itself (a stories file with no main file), entries of
type `story` in index order, at most MAX_STORIES. The parsed index is cached per directory and file times.
"""
from __future__ import annotations

import json
import threading
from pathlib import Path

MAX_STORIES = 24
_CACHE: dict[str, tuple[tuple, "Preview | None"]] = {}
_LOCK = threading.Lock()


def _norm(p: str) -> str:
    p = (p or "").replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p.lstrip("/")


class Preview:
    def __init__(self, stories: list[dict], meta: dict):
        self.stories = stories              # [{id, name, importPath, componentPath}] of type story, index order
        self.info = meta
        self.by_base: dict[str, list[tuple[str, int]]] = {}       # basename -> [(normalised path, entry index)]
        for i, st in enumerate(stories):
            for p in {st["importPath"], st["componentPath"]} - {""}:
                self.by_base.setdefault(p.rsplit("/", 1)[-1], []).append((p, i))

    def meta(self, world_sha: str) -> dict:
        sha = self.info.get("sha") if isinstance(self.info.get("sha"), str) else None
        built = self.info.get("builtAt") if isinstance(self.info.get("builtAt"), str) else None
        return {"sha": sha, "builtAt": built, "stale": sha != world_sha}

    def _hits(self, path: str, field: str) -> set[int]:
        out = set()
        for p, i in self.by_base.get(path.rsplit("/", 1)[-1], ()):
            if self.stories[i][field] == p and (path == p or path.endswith("/" + p)):
                out.add(i)
        return out

    def match(self, main: str, stories_files: list[str]) -> list[dict]:
        """Stories of a building (main file and the files of its `stories` annex), index order."""
        hit = self._hits(main, "componentPath") | self._hits(main, "importPath")
        for f in stories_files:
            hit |= self._hits(f, "importPath")
        return [{"id": self.stories[i]["id"], "name": self.stories[i]["name"]} for i in sorted(hit)][:MAX_STORIES]

    def attach(self, buildings: list[dict]) -> None:
        """Set `preview` of every building with stories (else it stays null)."""
        for b in buildings:
            files = [y for a in b.get("annexes") or [] if a["kind"] == "stories" for y in a.get("paths", [a["path"]])]
            got = self.match(b["path"], files)
            b["preview"] = {"stories": got} if got else None

    def unmatched(self, paths: list[str]) -> list[str]:
        """Story files (importPath) none of whose stories a path of `paths` would take (a report helper)."""
        taken = set()
        for p in paths:
            taken |= self._hits(p, "componentPath") | self._hits(p, "importPath")
        return sorted({self.stories[i]["importPath"] for i in range(len(self.stories))} -
                      {self.stories[i]["importPath"] for i in taken})


def _stamp(d: Path) -> tuple:
    out = []
    for name in ("index.json", "codecity-preview.json"):
        try:
            st = (d / name).stat()
            out.append((st.st_mtime_ns, st.st_size))
        except OSError:
            out.append(None)
    return tuple(out)


def stamp(directory) -> tuple | None:
    """What identifies the build in `directory` now (for the world cache), None without one."""
    if not directory:
        return None
    d = Path(directory)
    return (str(d),) + _stamp(d)


def load(directory) -> Preview | None:
    """The parsed build in `directory`, None when there is none (no directory or no readable `index.json`)."""
    if not directory:
        return None
    d = Path(directory)
    key = str(d)
    st = _stamp(d)
    with _LOCK:
        got = _CACHE.get(key)
        if got is not None and got[0] == st:
            return got[1]
    out = None
    if st[0] is not None:
        try:
            data = json.loads((d / "index.json").read_text(encoding="utf-8"))
            entries = data.get("entries") if isinstance(data, dict) else None
            if not isinstance(entries, dict):           # Storybook 6 index: `stories`
                entries = data.get("stories") if isinstance(data, dict) else None
            stories = []
            for sid, e in (entries or {}).items():
                if not isinstance(e, dict) or e.get("type", "story") != "story":
                    continue
                stories.append({"id": str(e.get("id") or sid), "name": str(e.get("name") or e.get("id") or sid),
                                "importPath": _norm(e.get("importPath") or ""),
                                "componentPath": _norm(e.get("componentPath") or "")})
            meta = {}
            if st[1] is not None:
                try:
                    m = json.loads((d / "codecity-preview.json").read_text(encoding="utf-8"))
                    meta = m if isinstance(m, dict) else {}
                except (OSError, ValueError):
                    meta = {}
            out = Preview(stories, meta)
        except (OSError, ValueError):
            out = None
    with _LOCK:
        _CACHE[key] = (st, out)
    return out
