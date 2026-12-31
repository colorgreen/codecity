"""What changed on the map between an older commit of the ref and the one served now (docs/contract.md, "What changed
since the last visit"): the merged PRs, files, classes and functions that moved, new and gone classes and estates, and
what it did to the plan (`planchanges`). Git and static analysis only: no model, nothing written.

A definition moved when one of the same name and sort left one place and appeared in another with a similar body
(SIMILAR of the lines); a pair is used once, the most similar first. A class that moved speaks for its methods. A file
that git calls renamed keeps its definitions: they are not listed again.
"""
from __future__ import annotations

import difflib
import threading
import time

from . import analysis, planchanges
from .gitrepo import GitRepo
from .multirepo import open_repo
from .symbols import symbols_of
from .turn import TurnError
from .world import _component_of, _is_building_file, is_test_path

SIMILAR = 0.6
MIN_LINES = 3             # shorter functions are too alike to say that one moved
MAX_FILES = 1500          # more changed code files: definitions are not compared
MAX_PRS = 100             # newest commits listed; all of them are counted
MAX_LIST = 60
KEEP = 8
NOTE_FILES = "Zmian jest za dużo, żeby porównać klasy i funkcje: są tylko pliki i zależności."


def names(facts: dict) -> dict[tuple[str, str], int]:
    """(sort, qualified name) -> line of the classes, functions and methods in one file's analysis; functions nested in
    functions are left out (they move with the function around them)."""
    out: dict[tuple[str, str], int] = {}
    for name, kind, line in symbols_of(facts):
        cls = kind in ("class", "interface")
        if cls or kind == "method" or "." not in name:
            out.setdefault(("class" if cls else "function", name), line)
    return out


def bodies(path: str, data: bytes, facts: dict) -> dict[tuple[str, str], list[str]]:
    """The lines of every definition of `names` in this version of the file."""
    lines = data.decode("utf-8", "replace").splitlines()
    ends = {int(c["line"]): int(c["end"]) for c in (facts.get("py") or {}).get("classes") or [] if c.get("end")}
    spans = {f["line"]: f["end"] for f in analysis.function_spans(path, data)["functions"]}
    found = names(facts)
    tops = sorted(line for (_s, name), line in found.items() if "." not in name) + [len(lines) + 1]
    out = {}
    for (sort, name), line in found.items():
        end = (ends.get(line) or next(t for t in tops if t > line) - 1) if sort == "class" else spans.get(line, line)
        out[(sort, name)] = [s.strip() for s in lines[line - 1:end] if s.strip()]
    return out


def _owner(name: str) -> str:
    return name.rpartition(".")[0]


def _tail(key: tuple) -> tuple:
    return key[1], key[2].rpartition(".")[2]


def _similar(sort: str, a: list[str], b: list[str]) -> float:
    # the first line is the declaration: `def x(self)` becomes `def x()` when a method leaves its class
    if min(len(a), len(b)) < (2 if sort == "class" else MIN_LINES):
        return 0.0
    return difflib.SequenceMatcher(None, a[1:], b[1:], autojunk=False).ratio()


def compare(before, after, body) -> dict:
    """`before` / `after`: the (path, sort, name) of both versions, renamed files already under their new path.
    `body(side, key)` -> its lines, asked only for names found on both sides."""
    gone, new = set(before) - set(after), set(after) - set(before)
    by_name: dict[tuple, list] = {}
    for k in new:
        by_name.setdefault(_tail(k), []).append(k)
    scored = [(_similar(a[1], body("before", a), body("after", b)), a, b) for a in gone for b in by_name.get(_tail(a), ())]
    moves, used = [], set()
    for score, a, b in sorted(scored, key=lambda s: (-s[0], s[1], s[2])):
        if score >= SIMILAR and a not in used and b not in used:
            used |= {a, b}
            moves.append((a, b))
    moved_classes = {(a[0], a[2], b[0], b[2]) for a, b in moves if a[1] == "class"}
    moves = [(a, b) for a, b in moves if not (a[1] == "function" and (a[0], _owner(a[2]), b[0], _owner(b[2])) in moved_classes)]
    return {"moves": sorted(moves, key=lambda m: (m[0][1], m[1])),
            "added": sorted((k[0], k[2]) for k in new if k[1] == "class" and k not in used),
            "removed": sorted((k[0], k[2]) for k in gone if k[1] == "class" and k not in used)}


def _dirs(paths) -> set[str]:
    out = set()
    for p in paths:
        while "/" in p:
            p = p.rpartition("/")[0]
            out.add(p)
    return out


def _tops(dirs: set[str]) -> list[str]:
    """Only the highest of nested directories."""
    return sorted(d for d in dirs if d.rpartition("/")[0] not in dirs)


class WhatsNew:
    def __init__(self, store, worlds, friday=None, has_friday=None, clock=time.time):
        self.store, self.worlds, self.friday, self.clock = store, worlds, friday, clock
        self.has_friday = has_friday or (lambda _p: False)
        self._cache: dict[tuple, dict] = {}
        self._lock = threading.Lock()

    def get(self, project, since: str | None, days: int | None) -> dict:
        """`GET .../changes?since=<sha>` or `?days=n`."""
        built, sc, _ = self.worlds.get(project)
        git = open_repo(project)
        if days is not None:
            base = git.commit_before(sc.sha, int(self.clock() - days * 86400))
            if base is None:
                raise TurnError(409, "no_commit", "Historia repozytorium jest krótsza niż ten okres.")
        else:
            base = since or ""
            if not git.is_ancestor(base, sc.sha):
                raise TurnError(409, "unknown_commit", "Tego commita nie ma już w historii gałęzi: wybierz okres.")
        base = git.resolve(base)
        key = (project.key, base, sc.sha, built.stamp)
        with self._lock:
            got = self._cache.get(key)
        if got is None:
            got = self._compute(project, git, built, sc, base)
            with self._lock:
                self._cache[key] = got
                while len(self._cache) > KEEP:
                    self._cache.pop(next(iter(self._cache)))
        # flow rules may change without a new world
        return {**{k: v for k, v in got.items() if k != "inputs"},
                "plan": planchanges.plan(built, project, got["inputs"], self.store.flow_rules(project.key), "diff")}

    def _compute(self, project, git: GitRepo, built, sc, base: str) -> dict:
        changes = git.diff(base, sc.sha) if base != sc.sha else []

        def code(path):
            comp = _component_of(path, project) if path and not is_test_path(path) else None
            return comp is not None and _is_building_file(path, comp.stack, comp.role)
        mine = [c for c in changes if code(c.path) or code(c.old_path)]
        inputs = planchanges.diff_inputs(project, self.store, git, base, sc.sha, mine, sc) if mine else {}
        commits, by_path = self._commits(project, git, base, sc.sha)

        def prs(*paths):
            return sorted({n for p in paths if p for n in by_path.get(p, ())})

        def place(path, name=None):
            return {"path": path, "symbol": name, "buildingId": built.locate(path)[0]}
        note, cmp = None, {"moves": [], "added": [], "removed": []}
        if len(mine) > MAX_FILES:
            note = NOTE_FILES
        elif mine:
            cmp = self._definitions(git, base, sc.sha, mine)
        old_of = {c.path: c.old_path for c in mine if c.status == "renamed" and c.old_path}
        lost = {c.old_path if c.status == "renamed" else c.path for c in mine if c.status in ("deleted", "renamed")}
        fresh = {c.path for c in mine if c.status in ("added", "renamed")}
        now = {p for p in sc.tracked if code(p)}
        then = (now - fresh) | {p for p in lost if p}
        dn, dt = _dirs(now), _dirs(then)
        area_of = {a["path"]: a["id"] for a in built.world["areas"]}
        files = {s: [{**place(c.path), "from": c.old_path if s == "renamed" else None, "prs": prs(c.path, c.old_path)}
                     for c in mine if c.status == s] for s in ("added", "deleted", "renamed")}
        lists = {
            "moves": [{"kind": a[1], "name": a[2].rpartition(".")[2], "from": place(old_of.get(a[0], a[0]), a[2]),
                       "to": place(b[0], b[2]), "prs": prs(a[0], b[0], old_of.get(a[0]))} for a, b in cmp["moves"]],
            "classesAdded": [{**place(p, n), "prs": prs(p)} for p, n in cmp["added"]],
            "classesRemoved": [{**place(old_of.get(p, p), n), "prs": prs(p, old_of.get(p))} for p, n in cmp["removed"]],
            "filesAdded": files["added"], "filesRemoved": files["deleted"], "filesMoved": files["renamed"],
            "areasAdded": [{"path": d, "areaId": area_of.get(d)} for d in _tops(dn - dt)],
            "areasRemoved": [{"path": d, "areaId": None} for d in _tops(dt - dn)]}
        return {"from": base, "to": sc.sha, "note": note, "commits": commits["total"], "prs": commits["prs"],
                "filesChanged": len(mine), "totals": {k: len(v) for k, v in lists.items()},
                **{k: v[:MAX_LIST] for k, v in lists.items()}, "inputs": inputs}

    def _definitions(self, git: GitRepo, base: str, head: str, mine) -> dict:
        """`compare` over the changed files; their facts come from the analysis cache (`diff_inputs` filled it)."""
        olds = {c.path: (base, c.old_path or c.path) for c in mine if c.status != "added"}
        news = {c.path: (head, c.path) for c in mine if c.status != "deleted"}
        blobs = git.read_at([*olds.values(), *news.values()])
        cache = self.store.cache_get_many(list({b for b, _d in blobs.values()}), analysis.ANALYZER_VERSION, "file")
        sides = {"before": olds, "after": news}

        def facts(at):
            return cache.get(blobs[at][0]) if at in blobs else None
        keys = {s: [(p, *k) for p, at in ats.items() if facts(at) for k in names(facts(at))] for s, ats in sides.items()}
        read: dict[tuple, dict] = {}

        def body(side, key):
            at = sides[side][key[0]]
            if at not in read:
                read[at] = bodies(at[1], blobs[at][1], facts(at))
            return read[at][key[1:]]
        return compare(keys["before"], keys["after"], body)

    def _commits(self, project, git: GitRepo, base: str, head: str) -> tuple[dict, dict[str, set[int]]]:
        """The first-parent commits after `base` as PRs (a commit without a number stands for itself), newest first, and
        path -> numbers of the PRs that touched it."""
        rows = git.first_parent_log(base, head) if base != head else []
        paths = git.first_parent_paths(base, head) if rows else {}
        by_path: dict[str, set[int]] = {}
        for sha, _at, number, _title in rows:
            for p in paths.get(sha, ()) if number is not None else ():
                by_path.setdefault(p, set()).add(number)
        friday = self.friday if self.friday and project.friday_repo and self.has_friday(project) else None
        prs = []
        for sha, at, number, title in rows[:MAX_PRS]:
            raw = friday.pr(project.friday_repo, number) if friday and number is not None else None
            prs.append({"number": number, "title": (raw or {}).get("title") or title, "sha": sha,
                        "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))})
        return {"total": len(rows), "prs": prs}, by_path


__all__ = ["WhatsNew", "bodies", "compare", "names"]
