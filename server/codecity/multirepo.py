"""A project of several repositories read as one tree (docs/contract.md, "Projects of several repositories").

Every repository is mounted at a directory (its component's name): `engine:src/A.java` is `engine/src/A.java` on the
map. `MultiRepo` answers the questions of `GitRepo` over all of them, read-only like it. A *snapshot* (one commit of
every repository) stands for a commit; its id is the hash of those commits, so it looks and behaves like a commit sha.
The ids handed out are kept in a small file of Code City's own state, because clients come back with them later
("what changed since"). Real commits (a PR's head, a merge) belong to the repository that has them.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
from dataclasses import replace
from pathlib import Path

from .gitrepo import Change, GitError, GitRepo, TreeEntry

EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"      # git knows it in every repository
KEEP_SNAPSHOTS = 2000

_open: dict[tuple, "MultiRepo"] = {}
_open_lock = threading.Lock()


def open_repo(project) -> GitRepo:
    """The project's repository: one clone, or the several of its components as one (one shared object per project,
    it knows its snapshots)."""
    mounts = getattr(project, "mounts", None)
    if not mounts:
        return GitRepo(project.repo)
    key = (str(project.snapshots), project.ref, tuple((m, str(p)) for m, p in mounts.items()))
    with _open_lock:
        if key not in _open:
            _open[key] = MultiRepo(mounts, project.ref, project.snapshots)
        return _open[key]


class MultiRepo(GitRepo):
    def __init__(self, mounts: dict[str, Path], ref: str, snapshots: Path | None = None):
        super().__init__(next(iter(mounts.values())))
        self.repos = {m: GitRepo(p) for m, p in mounts.items()}
        self.ref = ref
        self.file = snapshots
        self._lock = threading.Lock()
        self._owner: dict[str, str] = {}
        self._snaps: dict[str, dict[str, str]] = self._load()
        self._last: str | None = None

    def _proc(self, args, input=None):
        raise GitError(f"git {args[0] if args else ''}: not available for a project of several repositories")

    # -- snapshots --------------------------------------------------------------------------------------------------
    def _load(self) -> dict[str, dict[str, str]]:
        try:
            data = json.loads(self.file.read_text(encoding="utf-8")) if self.file else {}
        except (OSError, ValueError):
            return {}
        return {k: v for k, v in data.items() if isinstance(v, dict)} if isinstance(data, dict) else {}

    def _snapshot(self, commits: dict[str, str]) -> str:
        sid = hashlib.sha1("\n".join(f"{m} {commits[m]}" for m in sorted(commits)).encode()).hexdigest()
        with self._lock:
            if sid not in self._snaps:
                self._snaps[sid] = dict(commits)
                while len(self._snaps) > KEEP_SNAPSHOTS:
                    self._snaps.pop(next(iter(self._snaps)))
                self._save()
        return sid

    def _save(self) -> None:
        if not self.file:
            return
        try:
            self.file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.file.with_name(self.file.name + ".tmp")
            tmp.write_text(json.dumps(self._snaps), encoding="utf-8")
            os.replace(tmp, self.file)
        except OSError:                          # only "since" of a later run is lost
            pass

    def _owner_of(self, sha: str) -> str | None:
        """The mount whose repository has this real commit."""
        if sha not in self._owner:
            m = next((m for m, g in self.repos.items() if g.has_commit(sha)), None)
            if m is None:
                return None
            self._owner[sha] = m
        return self._owner[sha]

    def _commits(self, sha: str) -> dict[str, str]:
        """mount -> commit: of a snapshot all of them, of a real commit its own repository's."""
        got = self._snaps.get(sha)
        if got is not None:
            return got
        m = self._owner_of(sha)
        if m is None:
            raise GitError(f"unknown commit {sha[:12]}")
        return {m: sha}

    def _split(self, path: str) -> tuple[str | None, str]:
        m, _, rest = path.partition("/")
        return (m, rest) if m in self.repos and rest else (None, path)

    def _paths(self, mount: str, paths: list[str] | None) -> list[str] | None:
        """The given map paths inside one repository; None = all of it, [] = nothing."""
        if not paths or mount in paths:
            return None
        return [rest for m, rest in map(self._split, paths) if m == mount]

    # -- refs and commits -------------------------------------------------------------------------------------------
    def resolve(self, ref: str) -> str:
        if ref in self._snaps:
            return ref
        if ref != self.ref:
            if self._owner_of(ref) is None:
                raise GitError(f"unknown commit {ref[:12]}")
            return ref
        commits = {}
        for m, g in self.repos.items():
            try:
                commits[m] = g.resolve(ref)
            except GitError as e:
                raise GitError(f"{m}: {e}") from None
        self._last = self._snapshot(commits)
        return self._last

    def has_commit(self, sha: str) -> bool:
        return bool(sha) and (sha in self._snaps or self._owner_of(sha) is not None)

    def missing_commits(self, shas: list[str]) -> list[str]:
        return [s for s in dict.fromkeys(shas) if s and not self.has_commit(s)]

    def commit_time(self, sha: str) -> int:
        return max(self.repos[m].commit_time(c) for m, c in self._commits(sha).items())

    def is_ancestor(self, a: str, b: str) -> bool:
        try:
            ca, cb = self._commits(a), self._commits(b)
        except GitError:
            return False
        return all(m in cb and self.repos[m].is_ancestor(c, cb[m]) for m, c in ca.items())

    def merge_base(self, a: str, b: str) -> str | None:
        """Of a real commit (a PR's head) and a snapshot: in the real commit's repository."""
        ca, cb = self._commits(a), self._commits(b)
        common = [m for m in ca if m in cb]
        return self.repos[common[0]].merge_base(ca[common[0]], cb[common[0]]) if len(common) == 1 else None

    def first_parent(self, sha: str) -> str | None:
        m = self._owner_of(sha)
        return self.repos[m].first_parent(sha) if m else None

    # -- trees and blobs --------------------------------------------------------------------------------------------
    def ls_tree(self, sha: str) -> list[TreeEntry]:
        """The whole tree; at a real commit its repository at that commit and the others as they are now."""
        commits = self._commits(sha)
        if sha not in self._snaps:
            commits = {**self._snaps[self._last or self.resolve(self.ref)], **commits}
        return [replace(e, path=f"{m}/{e.path}") for m, c in commits.items() for e in self.repos[m].ls_tree(c)]

    def cat_blobs(self, shas: list[str]) -> dict[str, bytes]:
        out: dict[str, bytes] = {}
        for g in self.repos.values():
            left = [s for s in shas if s not in out]
            if not left:
                break
            out.update(g.cat_blobs(left))
        return out

    def read_at(self, specs: list[tuple[str, str]]) -> dict[tuple[str, str], tuple[str, bytes]]:
        asks: dict[str, dict[tuple[str, str], list]] = {}
        for sha, path in specs:
            m, rest = self._split(path)
            try:
                commit = self._commits(sha).get(m) if m else None
            except GitError:
                commit = None
            if commit:
                asks.setdefault(m, {}).setdefault((commit, rest), []).append((sha, path))
        out = {}
        for m, ask in asks.items():
            for k, v in self.repos[m].read_at(list(ask)).items():
                out.update({spec: v for spec in ask[k]})
        return out

    def _pairs(self, a: str, b: str) -> list[tuple[str, str, str]]:
        """(mount, commit before, commit after) of the repositories that differ; a repository `a` does not have yet
        begins with the empty tree."""
        ca, cb = self._commits(a), self._commits(b)
        if (a in self._snaps) != (b in self._snaps):         # a snapshot against a commit of one repository
            both = [m for m in ca if m in cb]
            return [(m, ca[m], cb[m]) for m in both if ca[m] != cb[m]]
        return [(m, ca.get(m, EMPTY_TREE), c) for m, c in cb.items() if ca.get(m) != c]

    def diff(self, a: str, b: str) -> list[Change]:
        return [replace(c, path=f"{m}/{c.path}", old_path=f"{m}/{c.old_path}" if c.old_path else None)
                for m, x, y in self._pairs(a, b) for c in self.repos[m].diff(x, y)]

    def diff_text(self, a: str, b: str, paths: list[str]) -> str:
        out = []
        for m, x, y in self._pairs(a, b):
            mine = self._paths(m, paths) if paths else []
            if mine:
                out.append(self.repos[m].diff_text(x, y, mine))
        return "".join(out)

    def show_file(self, sha: str, path: str) -> bytes:
        got = self.read_at([(sha, path)]).get((sha, path))
        if got is None:
            raise GitError(f"no such file: {path}")
        return got[1]

    # -- history ----------------------------------------------------------------------------------------------------
    def churn_sets(self, sha: str, days: int = 60, paths: list[str] | None = None, end: int | None = None) -> dict[str, set[int]]:
        """One window for all repositories: a repository that has been quiet for years has no churn."""
        end = end if end is not None else self.commit_time(sha)
        out: dict[str, set[int]] = {}
        base = 0
        for m, c in self._commits(sha).items():
            mine = self._paths(m, paths)
            if mine == []:
                continue
            got = self.repos[m].churn_sets(c, days, mine, end)
            out.update({f"{m}/{p}": {base + k for k in ks} for p, ks in got.items()})
            base += 1 + max((k for ks in got.values() for k in ks), default=0)
        return out

    def changed_lines(self, sha: str, since: int, paths: list[str] | None = None) -> dict[str, int]:
        out: dict[str, int] = {}
        for m, c in self._commits(sha).items():
            mine = self._paths(m, paths)
            if mine != []:
                out.update({f"{m}/{p}": n for p, n in self.repos[m].changed_lines(c, since, mine).items()})
        return out

    def commit_before(self, sha: str, at: int) -> str | None:
        got = {m: self.repos[m].commit_before(c, at) for m, c in self._commits(sha).items()}
        got = {m: c for m, c in got.items() if c}
        return self._snapshot(got) if got else None

    def _ranges(self, base: str, head: str) -> list[tuple[str, str, str]]:
        return [(m, x, y) for m, x, y in self._pairs(base, head) if x != EMPTY_TREE]

    def first_parent_log(self, base: str, head: str, limit: int = 1000) -> list[tuple]:
        rows = [r for m, x, y in self._ranges(base, head) for r in self.repos[m].first_parent_log(x, y, limit)]
        return sorted(rows, key=lambda r: -r[1])[:limit]

    def first_parent_paths(self, base: str, head: str, limit: int = 1000) -> dict[str, set[str]]:
        return {sha: {f"{m}/{p}" for p in ps} for m, x, y in self._ranges(base, head)
                for sha, ps in self.repos[m].first_parent_paths(x, y, limit).items()}

    def pr_commits(self, sha: str, limit: int = 5000) -> dict[int, str]:
        out: dict[int, str] = {}
        for m, c in self._commits(sha).items():
            for n, commit in self.repos[m].pr_commits(c, limit).items():
                out.setdefault(n, commit)
        return out
