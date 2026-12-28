"""Read-only access to a git repository through plumbing commands against a ref.

Only the subcommands in `_ALLOWED` can be run; none of them touches the working tree, the index or refs.
"""
from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

from .sensitive import is_sensitive

_ALLOWED = frozenset({"rev-parse", "ls-tree", "cat-file", "log", "diff", "show", "merge-base"})
_SHA = re.compile(r"^[0-9a-f]{7,64}$")


class GitError(RuntimeError):
    pass


@dataclass(frozen=True)
class TreeEntry:
    path: str
    blob: str
    size: int


@dataclass
class Change:
    path: str
    status: str            # added | modified | deleted | renamed | unknown
    additions: int | None
    deletions: int | None
    old_path: str | None = None


_STATUS = {"A": "added", "M": "modified", "D": "deleted", "R": "renamed", "C": "added", "T": "modified"}


class GitRepo:
    def __init__(self, path: str | Path):
        self.path = str(path)

    # -- low level -------------------------------------------------------------------------------------------------
    def _run(self, args: list[str], input: bytes | None = None, check: bool = True) -> bytes:
        if not args or args[0] not in _ALLOWED:
            raise GitError(f"git subcommand not allowed: {args[:1]}")
        env = dict(os.environ, GIT_OPTIONAL_LOCKS="0", GIT_TERMINAL_PROMPT="0", GIT_PAGER="cat", LC_ALL="C")
        env.pop("GIT_DIR", None)
        env.pop("GIT_WORK_TREE", None)
        cmd = ["git", "-C", self.path, "-c", "core.fsmonitor=false", "-c", "core.quotepath=off", *args]
        proc = subprocess.run(cmd, input=input, capture_output=True, env=env, timeout=120)
        if check and proc.returncode != 0:
            raise GitError(f"git {args[0]} failed: {proc.stderr.decode('utf-8', 'replace').strip()[:300]}")
        return proc.stdout

    def _text(self, args: list[str], check: bool = True) -> str:
        return self._run(args, check=check).decode("utf-8", "replace")

    # -- refs and commits ------------------------------------------------------------------------------------------
    def resolve(self, ref: str) -> str:
        if ref.startswith("-"):
            raise GitError("invalid ref")
        return self._text(["rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"]).strip()

    def has_commit(self, sha: str) -> bool:
        if not sha or not _SHA.match(sha):
            return False
        out = self._run(["cat-file", "-t", sha], check=False).decode().strip()
        return out == "commit"

    def commit_time(self, sha: str) -> int:
        return int(self._text(["log", "-1", "--format=%ct", sha]).strip() or 0)

    def merge_base(self, a: str, b: str) -> str | None:
        out = self._text(["merge-base", a, b], check=False).strip()
        return out or None

    # -- trees and blobs ------------------------------------------------------------------------------------------
    def ls_tree(self, sha: str) -> list[TreeEntry]:
        """All blobs at `sha` (sensitive paths dropped, never read)."""
        out = self._run(["ls-tree", "-r", "-l", "-z", "--full-tree", sha])
        entries = []
        for rec in out.split(b"\0"):
            if not rec:
                continue
            meta, _, path = rec.partition(b"\t")
            parts = meta.split()
            if len(parts) < 4 or parts[1] != b"blob":
                continue
            p = path.decode("utf-8", "replace")
            if is_sensitive(p):
                continue
            size = int(parts[3]) if parts[3].isdigit() else 0
            entries.append(TreeEntry(p, parts[2].decode(), size))
        return entries

    def cat_blobs(self, shas: list[str]) -> dict[str, bytes]:
        """Contents of many blobs with one `git cat-file --batch`."""
        result: dict[str, bytes] = {}
        uniq = [s for s in dict.fromkeys(shas) if _SHA.match(s)]
        for i in range(0, len(uniq), 2000):
            chunk = uniq[i:i + 2000]
            out = self._run(["cat-file", "--batch"], input=("\n".join(chunk) + "\n").encode())
            pos = 0
            for _ in chunk:
                nl = out.index(b"\n", pos)
                header = out[pos:nl].split()
                pos = nl + 1
                if len(header) < 3 or header[1] == b"missing":
                    continue
                size = int(header[2])
                result[header[0].decode()] = out[pos:pos + size]
                pos += size + 1
        return result

    def read_at(self, specs: list[tuple[str, str]]) -> dict[tuple[str, str], tuple[str, bytes]]:
        """(commit, path) -> (blob sha, contents) with one `git cat-file --batch` of `<commit>:<path>` names; missing
        paths and sensitive ones (never read) are left out."""
        ok = [(c, p) for c, p in dict.fromkeys(specs)
              if _SHA.match(c or "") and p and "\n" not in p and not is_sensitive(p)]
        if not ok:
            return {}
        out = self._run(["cat-file", "--batch"], input=("\n".join(f"{c}:{p}" for c, p in ok) + "\n").encode())
        result: dict[tuple[str, str], tuple[str, bytes]] = {}
        pos = 0
        for spec in ok:
            nl = out.index(b"\n", pos)
            header = out[pos:nl].split()
            pos = nl + 1
            if len(header) < 3 or header[-1] == b"missing" or header[1] != b"blob":
                if len(header) >= 3 and header[-1] != b"missing":
                    pos += int(header[2]) + 1            # not a blob (a tree): skip its contents
                continue
            size = int(header[2])
            result[spec] = (header[0].decode(), out[pos:pos + size])
            pos += size + 1
        return result

    def diff_text(self, a: str, b: str, paths: list[str]) -> str:
        """Unified diff of some paths between two commits (renames detected among them); sensitive paths never."""
        paths = [p for p in dict.fromkeys(paths) if p and not is_sensitive(p)]
        if not paths or not _SHA.match(a or "") or not _SHA.match(b or ""):
            return ""
        return self._text(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "-U3", a, b, "--", *paths])

    def show_file(self, sha: str, path: str) -> bytes:
        if is_sensitive(path):
            raise GitError("sensitive path")
        return self._run(["show", f"{sha}:{path}"])

    # -- history --------------------------------------------------------------------------------------------------
    def churn(self, sha: str, days: int = 60, paths: list[str] | None = None) -> dict[str, int]:
        """Number of commits touching each file in the `days` before the commit time of `sha`."""
        return {p: len(c) for p, c in self.churn_sets(sha, days, paths).items()}

    def churn_sets(self, sha: str, days: int = 60, paths: list[str] | None = None) -> dict[str, set[int]]:
        """The commits (numbered in log order) touching each file in the `days` before the commit time of `sha`, so
        that the commits of several files can be counted once (a homestead's churn)."""
        end = self.commit_time(sha)
        start = end - days * 86400
        args = ["log", "--no-renames", f"--since=@{start}", "--format=%x00", "--name-only", sha]
        if paths:
            args += ["--", *paths]
        out: dict[str, set[int]] = {}
        k = -1
        for line in self._text(args).splitlines():
            if line.startswith("\0"):
                k += 1
            line = line.strip("\0").strip()
            if line:
                out.setdefault(line, set()).add(k)
        return out

    def changed_lines(self, sha: str, since: int, paths: list[str] | None = None) -> dict[str, int]:
        """Changed lines (added + deleted, `git log --numstat`) per file in the commits reachable from `sha` with a
        commit date after the unix time `since`. Binary files count 0."""
        args = ["log", "--no-renames", f"--since=@{int(since)}", "--format=%x00", "--numstat", sha]
        if paths:
            args += ["--", *paths]
        out: dict[str, int] = {}
        for line in self._text(args).splitlines():
            parts = line.strip("\0").split("\t")
            if len(parts) != 3:
                continue
            add, dele, path = parts
            n = (int(add) if add.isdigit() else 0) + (int(dele) if dele.isdigit() else 0)
            if path and not is_sensitive(path):
                out[path] = out.get(path, 0) + n
        return out

    def pr_commits(self, sha: str, limit: int = 5000) -> dict[int, str]:
        """PR number -> commit on the ref whose subject ends with `(#<number>)` (squash merge) or starts with
        `Merge pull request #<number>` (merge commit; diff against its first parent)."""
        out = self._text(["log", "--first-parent", f"-{limit}", "--format=%H%x09%s", sha])
        found: dict[int, str] = {}
        rx = re.compile(r"\(#(\d+)\)\s*$")
        rx_merge = re.compile(r"^Merge pull request #(\d+)\b")
        for line in out.splitlines():
            h, _, subject = line.partition("\t")
            m = rx.search(subject) or rx_merge.search(subject)
            if m:
                found.setdefault(int(m.group(1)), h)
        return found

    def diff(self, a: str, b: str) -> list[Change]:
        """Changed files between two commits (`git diff --raw --numstat -M`)."""
        out = self._text(["diff", "--raw", "--numstat", "-M", "-z", a, b])
        return _parse_raw_numstat(out)

    def first_parent(self, sha: str) -> str | None:
        out = self._text(["rev-parse", "--verify", "--quiet", f"{sha}^1"], check=False).strip()
        return out or None


def _parse_raw_numstat(out: str) -> list[Change]:
    # With -z: raw records are ":meta\0path\0[path2\0]"; numstat records are "add\tdel\tpath\0" or "add\tdel\t\0old\0new\0".
    toks = out.split("\0")
    changes: dict[str, Change] = {}
    order: list[str] = []
    i = 0
    while i < len(toks):
        t = toks[i]
        if not t:
            i += 1
            continue
        if t.startswith(":"):
            meta = t.split()
            code = meta[-1][:1] if meta else "M"
            if code in ("R", "C"):
                old, new = toks[i + 1], toks[i + 2]
                i += 3
            else:
                old, new = None, toks[i + 1]
                i += 2
            changes[new] = Change(new, _STATUS.get(code, "unknown"), None, None, old)
            order.append(new)
            continue
        parts = t.split("\t")
        if len(parts) == 3:
            add, dele, path = parts
            if path == "":
                path = toks[i + 2]
                i += 3
            else:
                i += 1
            ch = changes.get(path)
            if ch is None:
                ch = changes[path] = Change(path, "unknown", None, None)
                order.append(path)
            ch.additions = int(add) if add.isdigit() else None
            ch.deletions = int(dele) if dele.isdigit() else None
            continue
        i += 1
    return [changes[p] for p in order if not is_sensitive(p)]
