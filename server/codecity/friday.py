"""Adapter for Friday's SQLite database: the only module that knows its schema.

The database is opened read-only (`file:<path>?mode=ro`, plus `PRAGMA query_only`); nothing is ever written.
Tables read: items, reviews, finding_checks, model_runs.
"""
from __future__ import annotations

import json
import sqlite3
import urllib.parse
from contextlib import closing
from pathlib import Path

SEVERITY = {"blocker": "bad", "critical": "bad", "high": "bad", "bad": "bad", "error": "bad",
            "major": "warn", "medium": "warn", "warn": "warn", "warning": "warn",
            "minor": "info", "low": "info", "info": "info", "nit": "info", "note": "info"}
VERDICTS = ("confirmed", "refuted", "unclear")


def ro_uri(path: str | Path) -> str:
    return "file:" + urllib.parse.quote(str(path)) + "?mode=ro"


class FridayDB:
    def __init__(self, path: str | Path):
        self.path = Path(path)

    def available(self) -> bool:
        return self.path.is_file()

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(ro_uri(self.path), uri=True, timeout=5)
        conn.execute("PRAGMA query_only = ON")
        conn.row_factory = sqlite3.Row
        return conn

    # -- pull requests ----------------------------------------------------------------------------------------------
    def pr_count(self, repo: str) -> int:
        with closing(self.connect()) as c:
            return c.execute("SELECT COUNT(*) FROM items WHERE repo=? AND kind='pr'", (repo,)).fetchone()[0]

    def prs(self, repo: str) -> list[dict]:
        """All PRs of the repo, newest first, with the review the turn would use."""
        with closing(self.connect()) as c:
            rows = c.execute("SELECT number, title, state, author, updated_at, created_at, additions, deletions, "
                             "files, head_sha, base_ref, draft FROM items WHERE repo=? AND kind='pr' "
                             "ORDER BY COALESCE(updated_at, created_at) DESC, number DESC", (repo,)).fetchall()
            reviews = self._reviews_summary(c, repo)
        out = []
        for r in rows:
            pr = _pr_row(r)
            rv = reviews.get(r["number"])
            pr["findings"] = rv["count"] if rv else 0
            pr["verdict"] = rv["verdict"] if rv else None
            out.append(pr)
        return out

    def pr(self, repo: str, number: int) -> dict | None:
        with closing(self.connect()) as c:
            r = c.execute("SELECT number, title, state, author, updated_at, created_at, additions, deletions, files, "
                          "head_sha, base_ref, draft FROM items WHERE repo=? AND kind='pr' AND number=?",
                          (repo, number)).fetchone()
            if r is None:
                return None
            pr = _pr_row(r)
            review = self._review(c, repo, number)
        pr["findings"] = len(review["findings"]) if review else 0
        pr["verdict"] = review["verdict"] if review else None
        pr["review"] = review
        return pr

    @staticmethod
    def _reviews_summary(c, repo) -> dict[int, dict]:
        """Per PR: the latest review with findings (or the latest review when none has findings)."""
        out: dict[int, dict] = {}
        for r in c.execute("SELECT number, verdict, findings FROM reviews WHERE repo=? ORDER BY created_at DESC, id DESC",
                           (repo,)):
            n = len(_findings(r["findings"]))
            cur = out.get(r["number"])
            if cur is None or (cur["count"] == 0 and n):     # newest review, replaced by the newest one with findings
                out[r["number"]] = {"verdict": r["verdict"], "count": n}
        return out

    @staticmethod
    def _review(c, repo, number) -> dict | None:
        rows = c.execute("SELECT id, head_sha, verdict, summary, findings, created_at FROM reviews "
                         "WHERE repo=? AND number=? ORDER BY created_at DESC, id DESC", (repo, number)).fetchall()
        chosen = next((r for r in rows if _findings(r["findings"])), rows[0] if rows else None)
        if chosen is None:
            return None
        checks: dict[int, dict] = {}
        for ch in c.execute("SELECT finding_index, verdict, evidence FROM finding_checks WHERE review_id=? "
                            "ORDER BY created_at, id", (chosen["id"],)):
            checks[ch["finding_index"]] = {"verdict": ch["verdict"] if ch["verdict"] in VERDICTS else None,
                                           "evidence": ch["evidence"]}
        return {"id": chosen["id"], "createdAt": chosen["created_at"], "verdict": chosen["verdict"],
                "summary": chosen["summary"], "headSha": chosen["head_sha"], "findings": _findings(chosen["findings"]),
                "checks": checks}

    # -- costs ------------------------------------------------------------------------------------------------------
    def avg_fixup_cost(self, repo: str) -> float | None:
        with closing(self.connect()) as c:
            v = c.execute("SELECT AVG(cost) FROM model_runs WHERE stage='fixup' AND repo=? AND cost IS NOT NULL",
                          (repo,)).fetchone()[0]
        return round(float(v), 4) if v is not None else None


def _findings(raw) -> list[dict]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return []
    return [f for f in data if isinstance(f, dict)] if isinstance(data, list) else []


def _pr_row(r) -> dict:
    try:
        files = json.loads(r["files"]) if r["files"] else []
    except (TypeError, ValueError):
        files = []
    files = [f for f in files if isinstance(f, str)]
    return {"number": r["number"], "title": r["title"] or "", "state": r["state"] or "", "author": r["author"] or "",
            "updatedAt": r["updated_at"] or r["created_at"], "additions": r["additions"], "deletions": r["deletions"],
            "fileList": files, "files": len(files), "headSha": r["head_sha"], "baseRef": r["base_ref"]}
