"""Adapter for Friday's SQLite database: the only module that knows its schema.

The database is opened read-only (`file:<path>?mode=ro`, plus `PRAGMA query_only`); nothing is ever written.
Tables read: items, reviews, finding_checks, model_runs, work, decisions, risks, classifications, code_maps, sync_state,
ci_runs (the checks of a failing head, for the link to the failed job), refactor_assessments, new_items (its `app`
column for prod mode, the state of queued items, waiting and filed items for the issues and the work on files), settings
(the logins of Friday's own accounts, to tell the PRs of others).
"""
from __future__ import annotations

import hashlib
import json
import re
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
        """Open pull requests: the ones there is something to review in."""
        with closing(self.connect()) as c:
            return c.execute("SELECT COUNT(*) FROM items WHERE repo=? AND kind='pr' AND upper(state)='OPEN'", (repo,)).fetchone()[0]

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

    # -- freshness --------------------------------------------------------------------------------------------------
    def freshness(self, repo: str) -> tuple[str, dict | None]:
        """A cheap fingerprint of everything the turns, PR lists and insights of `repo` read (newest timestamps and
        row counts of items, reviews, finding_checks, code_maps and decisions, implement work, the queue, issues, assessments,
        plus the GitHub head of the default branch in `sync_state`), and that head: `{ref, sha, syncedAt}`, None
        without a row. A table missing in an older database counts as empty."""
        queries = (
            "SELECT MAX(updated_at), COUNT(*), MAX(head_sha || state) FROM items WHERE repo=? AND kind='pr'",
            "SELECT MAX(created_at), COUNT(*), MAX(id) FROM reviews WHERE repo=?",
            "SELECT MAX(f.created_at), COUNT(*), MAX(f.id) FROM finding_checks f JOIN reviews r ON r.id = f.review_id "
            "WHERE r.repo=?",
            "SELECT MAX(finished_at), COUNT(*), SUM(state='done') FROM code_maps WHERE repo=?",
            "SELECT MAX(created_at), MAX(answered_at), MAX(snoozed_at), COUNT(*), SUM(state='open') FROM decisions "
            "WHERE repo=?",
            # the work on files: implementations, the queue and the issues they come from
            "SELECT MAX(updated_at), COUNT(*), MAX(id || state) FROM work WHERE repo=? AND kind='implement'",
            "SELECT MAX(id), SUM(state='queued'), COUNT(number) FROM new_items WHERE repo=?",
            "SELECT MAX(updated_at), COUNT(*), SUM(upper(state)='OPEN') FROM items WHERE repo=? AND kind='issue'",
            # the assessments ordered here ("Zlecenia")
            "SELECT MAX(id), MAX(finished_at), SUM(state='running'), SUM(state='done'), SUM(state='failed') "
            "FROM refactor_assessments WHERE repo=?",
        )
        parts: list[str] = []
        upstream = None
        with closing(self.connect()) as c:
            for q in queries:
                try:
                    parts.append(repr(tuple(c.execute(q, (repo,)).fetchone())))
                except sqlite3.OperationalError:
                    parts.append("-")
            try:
                r = c.execute("SELECT main_ref, main_sha, COALESCE(main_checked_at, synced_at) AS at FROM sync_state "
                              "WHERE repo=?", (repo,)).fetchone()
            except sqlite3.OperationalError:
                r = None
            if r is not None and r["main_sha"]:
                upstream = {"ref": r["main_ref"], "sha": r["main_sha"], "syncedAt": r["at"]}
        parts.append(upstream["sha"] if upstream else "-")
        return hashlib.sha1("|".join(parts).encode()).hexdigest()[:16], upstream

    def open_pr_heads(self, repo: str) -> list[str]:
        """Head commits of the repo's open PRs (a mirror fetches when one of them is missing)."""
        with closing(self.connect()) as c:
            return [r[0] for r in c.execute("SELECT head_sha FROM items WHERE repo=? AND kind='pr' AND state='OPEN' "
                                            "AND head_sha IS NOT NULL", (repo,))]

    # -- code maps --------------------------------------------------------------------------------------------------
    def code_map_roles(self, repo: str, number: int, head_sha: str | None = None) -> dict[str, str]:
        """File path -> its role in the PR from the newest finished code map of the PR (`code_maps`, state `done`;
        one built for `head_sha` is preferred). For a file named by several nodes the module node wins, else the
        first node. {} without a code map (or an older database without the table)."""
        try:
            with closing(self.connect()) as c:
                rows = c.execute("SELECT head_sha, map FROM code_maps WHERE repo=? AND number=? AND state='done' "
                                 "AND map IS NOT NULL ORDER BY finished_at DESC, id DESC", (repo, number)).fetchall()
        except sqlite3.OperationalError:
            return {}
        if not rows:
            return {}
        row = next((r for r in rows if head_sha and r["head_sha"] == head_sha), rows[0])
        try:
            data = json.loads(row["map"])
        except (TypeError, ValueError):
            return {}
        nodes = data.get("nodes") if isinstance(data, dict) else None
        out: dict[str, tuple[bool, str]] = {}
        for n in nodes if isinstance(nodes, list) else []:
            if not isinstance(n, dict) or not isinstance(n.get("file"), str) or not isinstance(n.get("role"), str):
                continue
            role = n["role"].strip()
            if not role:
                continue
            module = n.get("kind") in ("module", "file")
            cur = out.get(n["file"])
            if cur is None or (module and not cur[0]):
                out[n["file"]] = (module, role)
        return {f: r for f, (_m, r) in out.items()}

    def code_map_findings(self, repo: str, number: int, head_sha: str | None = None) -> dict | None:
        """The findings of the newest finished code map of the PR (one built for `head_sha` preferred), for the turn's
        `codemap` events: `{id, headSha, findings: [dict], marks: {findingId: mark}}`; None without one."""
        try:
            with closing(self.connect()) as c:
                rows = c.execute("SELECT id, head_sha, map, marks FROM code_maps WHERE repo=? AND number=? AND "
                                 "state='done' AND map IS NOT NULL ORDER BY finished_at DESC, id DESC",
                                 (repo, number)).fetchall()
        except sqlite3.OperationalError:
            return None
        if not rows:
            return None
        row = next((r for r in rows if head_sha and r["head_sha"] == head_sha), rows[0])
        data = _json_obj(row["map"])
        found = [f for f in data.get("findings") or [] if isinstance(f, dict) and isinstance(f.get("id"), str)]
        return {"id": row["id"], "headSha": row["head_sha"], "findings": found, "marks": _json_obj(row["marks"])}

    # -- prod mode: the current state of what an action targets (docs/contract.md "Prod mode") ----------------------
    def pr_head(self, repo: str, number: int) -> dict | None:
        """`{state, headSha}` of a PR, None when Friday does not know it."""
        with closing(self.connect()) as c:
            r = c.execute("SELECT state, head_sha FROM items WHERE repo=? AND number=? AND kind='pr'",
                          (repo, number)).fetchone()
        return {"state": (r["state"] or "").upper(), "headSha": r["head_sha"]} if r else None

    def decision(self, did: int) -> dict | None:
        """One decision with its options and the commit it asks about (`context.head_sha`)."""
        with closing(self.connect()) as c:
            r = c.execute("SELECT id, app, repo, number, kind, question, options, recommendation, context, state, "
                          "snoozed_at FROM decisions WHERE id=?", (did,)).fetchone()
        return _decision_row(r) if r else None

    def open_review_decision(self, repo: str, number: int) -> dict | None:
        """The newest open decision of kind `review` on the PR (Friday asks which findings to fix), None without."""
        with closing(self.connect()) as c:
            r = c.execute("SELECT id, app, repo, number, kind, question, options, recommendation, context, state, "
                          "snoozed_at FROM decisions WHERE repo=? AND number=? AND kind='review' AND state='open' "
                          "ORDER BY id DESC LIMIT 1", (repo, number)).fetchone()
        return _decision_row(r) if r else None

    def review_of(self, review_id: int) -> dict | None:
        with closing(self.connect()) as c:
            r = c.execute("SELECT id, repo, number, head_sha, findings FROM reviews WHERE id=?", (review_id,)).fetchone()
        if r is None:
            return None
        return {"id": r["id"], "repo": r["repo"], "number": r["number"], "headSha": r["head_sha"],
                "findings": len(_findings(r["findings"]))}

    def code_map(self, mid: int | None = None, repo: str | None = None, number: int | None = None) -> dict | None:
        """A code map by id, or the newest one of a PR (`repo`, `number`), with its findings and reactions (`marks`);
        None without one (or an older database without the table)."""
        q = ("SELECT id, app, repo, number, head_sha, state, approved_at, map, marks FROM code_maps " +
             ("WHERE id=?" if mid is not None else "WHERE repo=? AND number=? ORDER BY id DESC LIMIT 1"))
        try:
            with closing(self.connect()) as c:
                r = c.execute(q, (mid,) if mid is not None else (repo, number)).fetchone()
        except sqlite3.OperationalError:
            return None
        if r is None:
            return None
        data = _json_obj(r["map"])
        return {"id": r["id"], "app": r["app"], "repo": r["repo"], "number": r["number"], "headSha": r["head_sha"],
                "state": r["state"], "approvedAt": r["approved_at"], "marks": _json_obj(r["marks"]),
                "findings": [f for f in data.get("findings") or [] if isinstance(f, dict) and isinstance(f.get("id"), str)]}

    # -- conversations with Friday's model (`pa_db.messages`) ----------------------------------------------------------
    def messages(self, repo: str, number: int) -> list[dict]:
        """The conversation of an issue or a PR, or of a thread about the code (a negative number), oldest first."""
        return self._messages("SELECT id, role, text, state, created_at FROM messages WHERE repo=? AND number=? ORDER BY id", (repo, number))

    def code_threads(self, repo: str) -> list[tuple[int, str]]:
        """The threads about the code, newest first: (negative number, first message)."""
        rows = self._messages("SELECT number, text, MIN(id) FROM messages WHERE repo=? AND number<0 GROUP BY number ORDER BY number", (repo,))
        return [(r["number"], r["text"]) for r in rows]

    def _messages(self, query: str, args: tuple) -> list[dict]:
        try:
            with closing(self.connect()) as c:
                return [dict(r) for r in c.execute(query, args)]
        except sqlite3.OperationalError:
            return []

    # -- refactor assessments (Friday's `pa_stages.assess`) ------------------------------------------------------------
    def assessments(self, repo: str, path: str, limit: int = 100) -> list[dict]:
        """Assessments of a file's elements without their content, newest first; [] from an older database."""
        return self._assessments("repo=? AND path=? ORDER BY id DESC LIMIT ?", (repo, path, limit), full=False)

    def file_assessments(self, repo: str, limit: int = 2000) -> list[dict]:
        """The newest finished assessment of every whole file (default branch, no narrow question), with its content."""
        rows = self._assessments("repo=? AND kind='module' AND number IS NULL AND focus='' AND state='done' "
                                 "ORDER BY id DESC LIMIT ?", (repo, limit), full=True)
        newest: dict[str, dict] = {}
        for r in rows:
            newest.setdefault(r["path"], r)
        return list(newest.values())

    def assessment(self, aid: int) -> dict | None:
        got = self._assessments("id=?", (aid,), full=True)
        return got[0] if got else None

    def _assessments(self, where: str, args: tuple, full: bool) -> list[dict]:
        try:
            with closing(self.connect()) as c:
                # `parent_id` and `request` (versions of a package plan) only in a newer Friday: read when they exist
                cols = {r[1] for r in c.execute("PRAGMA table_info(refactor_assessments)")}
                extra = "".join(f", {x}" for x in ("parent_id", "request") if x in cols)
                rows = c.execute("SELECT id, repo, number, kind, path, symbol, line, focus, state, requested_at, finished_at, "
                                 "sha, error, orders, result" + extra + " FROM refactor_assessments WHERE " + where,
                                 args).fetchall()
        except sqlite3.OperationalError:
            return []
        return [_assessment_row(r, full) for r in rows]

    def assessment_chain(self, aid: int) -> list[dict]:
        """The versions of a package plan through `aid`, first to newest (Friday's `pa_db.refactor_assessments.chain`):
        its parents, itself, and then down the newest child that did not fail. [`aid` alone] from an older Friday."""
        me = self.assessment(aid)
        if me is None:
            return []
        if "parent" not in me:
            return [me]
        up, seen = [me], {aid}
        while up[0]["parent"] is not None and up[0]["parent"] not in seen:
            p = self.assessment(up[0]["parent"])
            if p is None:
                break
            seen.add(p["id"])
            up.insert(0, p)
        while True:
            kids = [k for k in self._assessments("parent_id=? ORDER BY id", (up[-1]["id"],), full=True)
                    if k["state"] != "failed" and k["id"] not in seen]
            if not kids:
                return up
            seen.add(kids[-1]["id"])
            up.append(kids[-1])

    def queued_items(self, ids: list[int]) -> dict[int, dict]:
        """Items of Friday's queue by id (`new_items`): `{id: {state, number, title}}`, with the GitHub issue's state
        and URL once the runner filed it; {} from an older database."""
        ids = [i for i in ids if isinstance(i, int) and not isinstance(i, bool)][:200]
        if not ids:
            return {}
        out: dict[int, dict] = {}
        try:
            with closing(self.connect()) as c:
                for r in c.execute(f"SELECT id, repo, state, number, title FROM new_items WHERE id IN ({','.join('?' * len(ids))})", ids):
                    out[r["id"]] = {"state": str(r["state"] or "").lower(), "number": r["number"], "title": r["title"] or "",
                                    "url": None, "repo": r["repo"]}
                for v in out.values():
                    if v["number"] is not None:
                        i = c.execute("SELECT state, url FROM items WHERE repo=? AND number=? AND kind='issue'",
                                      (v["repo"], v["number"])).fetchone()
                        if i is not None:
                            v["state"], v["url"] = str(i["state"] or "").lower(), i["url"]
        except sqlite3.OperationalError:
            return out
        for v in out.values():
            v.pop("repo", None)
        return out

    def issues_naming(self, repo: str, path: str, limit: int = 30) -> list[dict]:
        """GitHub issues whose text names the file (open first, then the newest closed ones) and items still waiting in
        Friday's queue. The issue's text itself is not returned."""
        out = []
        for q in ("SELECT number, title, state, url, 0 FROM items WHERE repo=? AND kind='issue' AND "
                  "(instr(body, ?) OR instr(title, ?)) ORDER BY state='OPEN' DESC, updated_at DESC LIMIT ?",
                  "SELECT NULL, title, 'QUEUED', NULL, implement FROM new_items WHERE repo=? AND state='queued' AND number IS NULL AND "
                  "(instr(body, ?) OR instr(title, ?)) ORDER BY id DESC LIMIT ?"):
            try:
                with closing(self.connect()) as c:
                    rows = c.execute(q, (repo, path, path, limit)).fetchall()
            except sqlite3.OperationalError:
                continue
            out += [{"number": r[0], "title": r[1], "state": str(r[2]).lower(), "url": r[3], "implement": bool(r[4])} for r in rows]
        return out

    def order_progress(self, repo: str, item_ids: list[int]) -> dict[int, dict]:
        """How far Friday got with items of its queue that Code City ordered (docs/contract.md, "Work on a building"):
        per `new_items.id` `{phase, number, title, url, pr, implement, changed, updatedAt}`, phase `queued` (waiting in
        the queue, or the implementation not started / queued), `reported` (an issue without an implementation, still
        open), `running`, `pr` (implemented, its PR still open) or `failed` (filing the issue or the newest
        implementation failed, the issue still open). Finished or dropped items are left out: a closed issue, a merged
        or closed PR, a skipped attempt, a discarded item."""
        if not item_ids:
            return {}
        try:
            with closing(self.connect()) as c:
                return _order_progress(c, repo, item_ids)
        except sqlite3.OperationalError:                  # an older database without one of the tables
            return {}

    def queue_id_by_title(self, repo: str, title: str) -> int | None:
        """The newest item of the queue with this title, Code City's own first (orders recorded before their id was)."""
        for q in ("SELECT id FROM new_items WHERE repo=? AND title=? AND created_by='codecity' ORDER BY id DESC LIMIT 1",
                  "SELECT id FROM new_items WHERE repo=? AND title=? ORDER BY id DESC LIMIT 1"):
            try:
                with closing(self.connect()) as c:
                    r = c.execute(q, (repo, title)).fetchone()
            except sqlite3.OperationalError:
                continue
            if r is not None:
                return int(r[0])
        return None

    def open_title(self, repo: str, title: str) -> bool:
        """An open issue or a waiting item with this title exists."""
        for q in ("SELECT 1 FROM items WHERE repo=? AND kind='issue' AND state='OPEN' AND title=? LIMIT 1",
                  "SELECT 1 FROM new_items WHERE repo=? AND state='queued' AND title=? LIMIT 1"):
            try:
                with closing(self.connect()) as c:
                    if c.execute(q, (repo, title)).fetchone():
                        return True
            except sqlite3.OperationalError:
                continue
        return False

    def app_of(self, repo: str) -> str | None:
        """Friday's project (app) name of a repository, from the newest row that names it."""
        for q in ("SELECT app FROM decisions WHERE repo=? ORDER BY id DESC LIMIT 1",
                  "SELECT app FROM code_maps WHERE repo=? ORDER BY id DESC LIMIT 1",
                  "SELECT app FROM new_items WHERE repo=? ORDER BY id DESC LIMIT 1"):
            try:
                with closing(self.connect()) as c:
                    r = c.execute(q, (repo,)).fetchone()
            except sqlite3.OperationalError:
                continue
            if r is not None and r[0]:
                return str(r[0])
        return None

    def stage_costs(self, *repos: str) -> dict[str, float]:
        """Real average cost of one model run per stage for the repositories (`model_runs`), rounded to cents/100."""
        with closing(self.connect()) as c:
            rows = c.execute(f"SELECT stage, AVG(cost) FROM model_runs WHERE repo IN ({','.join('?' * len(repos))}) AND cost IS NOT NULL "
                             "AND cost > 0 GROUP BY stage", repos).fetchall()
        return {r[0]: round(float(r[1]), 4) for r in rows if r[0] and r[1] is not None}

    # -- costs ------------------------------------------------------------------------------------------------------
    def avg_fixup_cost(self, *repos: str) -> float | None:
        with closing(self.connect()) as c:
            v = c.execute("SELECT AVG(cost) FROM model_runs WHERE stage='fixup' AND cost IS NOT NULL "
                          f"AND repo IN ({','.join('?' * len(repos))})", repos).fetchone()[0]
        return round(float(v), 4) if v is not None else None

    # -- owner's view (insights, chronicle) -------------------------------------------------------------------------
    def owner_data(self, repo: str, since: str) -> dict:
        """Everything the owner's view needs about one repository, as plain dicts. Item numbers of issues are mapped
        to the PR their `implement` work opened (`result.pr_url`), so cost, risks and questions keyed by an issue
        land on its PR (`pr` key; None when the issue never got a PR).

        `since` (ISO time) bounds the window-only figures: `runCostWindow`, the reviews read."""
        with closing(self.connect()) as c:
            kinds, foreign = {}, set()
            mine = _own_logins(c)
            for r in c.execute("SELECT number, kind, author FROM items WHERE repo=?", (repo,)):
                kinds[r["number"]] = r["kind"]
                if mine and r["author"] and r["author"].lower() not in mine:
                    foreign.add(r["number"])
            issue_pr: dict[int, int] = {}
            work = []
            for r in c.execute(
                    "SELECT id, kind, number, head_sha, state, created_at, updated_at, "
                    "CASE WHEN json_valid(result) THEN json_extract(result, '$.files') END AS files, "
                    "CASE WHEN json_valid(result) THEN json_extract(result, '$.reverted') END AS reverted, "
                    "CASE WHEN json_valid(result) THEN json_extract(result, '$.pr_url') END AS pr_url "
                    "FROM work WHERE repo=? ORDER BY id", (repo,)):
                pr_no = None
                if r["kind"] == "implement" and isinstance(r["pr_url"], str):
                    m = _PULL.search(r["pr_url"])
                    if m and kinds.get(int(m.group(1))) == "pr":
                        pr_no = int(m.group(1))
                        issue_pr[r["number"]] = pr_no          # the latest implement of the issue wins
                work.append({"id": r["id"], "kind": r["kind"], "number": r["number"], "headSha": r["head_sha"],
                             "state": r["state"], "createdAt": r["created_at"], "updatedAt": r["updated_at"],
                             "files": _str_list(r["files"]), "reverted": _str_list(r["reverted"]), "prFromUrl": pr_no})

            def to_pr(number):
                if number is None:
                    return None
                if kinds.get(number) == "pr":
                    return number
                return issue_pr.get(number)

            for w in work:
                w["pr"] = w.pop("prFromUrl") or to_pr(w["number"])
            prs = []
            for r in c.execute("SELECT number, title, state, draft, head_sha, ci_state, mergeable, additions, deletions, "
                               "files, created_at, updated_at, closed_at, url FROM items WHERE repo=? AND kind='pr'",
                               (repo,)):
                prs.append({"number": r["number"], "foreign": r["number"] in foreign, "title": r["title"] or "", "state": (r["state"] or "").upper(),
                            "draft": bool(r["draft"]), "headSha": r["head_sha"], "ciState": r["ci_state"],
                            "mergeable": r["mergeable"], "additions": r["additions"], "deletions": r["deletions"],
                            "files": _str_list(r["files"]), "createdAt": r["created_at"], "updatedAt": r["updated_at"],
                            "closedAt": r["closed_at"], "url": r["url"], "ciUrl": None})
            _ci_urls(c, repo, prs)
            cost: dict[int, float] = {}
            unattributed = 0.0
            for r in c.execute("SELECT number, SUM(cost) AS s FROM model_runs WHERE repo=? AND cost IS NOT NULL "
                               "GROUP BY number", (repo,)):
                pr_no = to_pr(r["number"])
                if pr_no is None:
                    unattributed += r["s"] or 0.0
                else:
                    cost[pr_no] = cost.get(pr_no, 0.0) + (r["s"] or 0.0)
            window_cost = c.execute("SELECT COALESCE(SUM(cost), 0) FROM model_runs WHERE repo=? AND cost IS NOT NULL "
                                    "AND started_at >= ?", (repo, since)).fetchone()[0]
            reviews = []
            rows = c.execute("SELECT id, number, head_sha, verdict, findings, created_at FROM reviews WHERE repo=? "
                             "ORDER BY created_at, id", (repo,)).fetchall()
            ids = [r["id"] for r in rows if (r["created_at"] or "") >= since]
            checks: dict[int, dict[int, str]] = {}
            for i in range(0, len(ids), 500):
                chunk = ids[i:i + 500]
                for ch in c.execute(f"SELECT review_id, finding_index, verdict FROM finding_checks WHERE review_id IN "
                                    f"({','.join('?' * len(chunk))}) ORDER BY created_at, id", chunk):
                    if ch["verdict"] in VERDICTS:
                        checks.setdefault(ch["review_id"], {})[ch["finding_index"]] = ch["verdict"]
            for r in rows:
                inside = (r["created_at"] or "") >= since
                reviews.append({"id": r["id"], "number": r["number"], "pr": to_pr(r["number"]),
                                "headSha": r["head_sha"], "verdict": r["verdict"], "createdAt": r["created_at"],
                                "inWindow": inside,
                                "findings": [{"severity": SEVERITY.get(str(f.get("severity") or "").lower(), "warn"),
                                              "file": f.get("file") if isinstance(f.get("file"), str) else None,
                                              "title": str(f.get("title") or "")}
                                             for f in _findings(r["findings"])] if inside else [],
                                "checks": checks.get(r["id"], {})})
            components: dict[int, list[str]] = {}         # newest classification per item wins
            try:
                for r in c.execute("SELECT number, components FROM classifications WHERE repo=? "
                                   "ORDER BY created_at, rowid", (repo,)):
                    components[r["number"]] = _str_list(r["components"])
            except sqlite3.OperationalError:              # an older database without the table
                components = {}
            decisions = []
            for r in c.execute("SELECT id, number, kind, question, summary, options, recommendation, state, "
                               "answered_by, answered_at, created_at, snoozed_at, created_by FROM decisions WHERE repo=? "
                               "ORDER BY created_at, id", (repo,)):
                decisions.append({"id": r["id"], "number": r["number"], "pr": to_pr(r["number"]),
                                  "foreign": foreign_decision(r["kind"], r["created_by"], r["number"] in foreign,
                                                              kinds.get(r["number"])),
                                  "kind": r["kind"] or "", "question": r["question"] or "", "summary": r["summary"] or "",
                                  "options": _options(r["options"]), "recommendation": r["recommendation"] or None,
                                  "state": r["state"], "answeredBy": r["answered_by"], "answeredAt": r["answered_at"],
                                  "createdAt": r["created_at"], "snoozedAt": r["snoozed_at"],
                                  "components": components.get(r["number"], []) if r["number"] is not None else []})
            risks = []
            marks = ",".join("?" * len(AGENT_RISKS))
            for r in c.execute(f"SELECT number, kind, severity, ts, detail FROM risks WHERE repo=? AND "
                               f"(actor_type='agent' OR kind IN ({marks})) ORDER BY ts", (repo, *AGENT_RISKS)):
                files = []
                try:
                    d = json.loads(r["detail"]) if r["detail"] else {}
                except (TypeError, ValueError):
                    d = {}
                if isinstance(d, dict):
                    if isinstance(d.get("file"), str):
                        files.append(d["file"])
                    files += [f for f in d.get("files") or [] if isinstance(f, str)] \
                        if isinstance(d.get("files"), list) else []
                risks.append({"number": r["number"], "pr": to_pr(r["number"]), "kind": r["kind"],
                              "severity": r["severity"], "ts": r["ts"], "files": files})
        return {"prs": prs, "work": work, "costByPr": cost, "unattributedCost": unattributed,
                "runCostWindow": float(window_cost or 0.0), "reviews": reviews, "decisions": decisions,
                "risks": risks}


# -- whose work: mine or somebody else's (the rule of Friday's "Decyzje -> Cudze", pa_stages.authors) ----------------------
TAKEOVER = "takeover"                             # "Przejąć gałąź X autora Y?"
# questions of the owner's own agent, which stay his at somebody else's issue
OWN_WORK_KINDS = ("implement", "fix", "files", "dependency", "patchcheck", "stalled")
ISSUE_QUESTION_BY = "autoimpl"                    # but the empty queue's question is about the issue itself


def _own_logins(c: sqlite3.Connection) -> set[str]:
    """Lower-case logins of Friday's accounts; empty (nobody is foreign) when unknown or in an older database."""
    try:
        rows = c.execute("SELECT value FROM settings WHERE key='gh_login' OR key LIKE 'forge_login:%'").fetchall()
    except sqlite3.OperationalError:
        return set()
    return {r[0].strip().lower() for r in rows if isinstance(r[0], str) and r[0].strip()}


def foreign_decision(kind: str | None, created_by: str | None, item_foreign: bool, item_kind: str | None) -> bool:
    if kind == TAKEOVER:
        return True
    own_work = kind in OWN_WORK_KINDS and created_by != ISSUE_QUESTION_BY
    return item_foreign and not (item_kind == "issue" and own_work)


# Check results that count as a failed job (CANCELLED does not); `ci-ok` is the summary check of the watched repos.
CI_FAILED = ("FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "ERROR")
CI_SUMMARY = "ci-ok"
CI_RED = ("FAILURE", "ERROR")                     # `items.ci_state` of a PR whose CI is red
_GITHUB_PR = re.compile(r"^https://github\.com/[^/\s]+/[^/\s]+/pull/\d+/?$")


def _ci_urls(c: sqlite3.Connection, repo: str, prs: list[dict]) -> None:
    """Fill `ciUrl` of the open PRs whose CI is red: the failed job from `ci_runs` of the head, else the PR's checks
    page (only for a PR on GitHub, known from `items.url`). An older database without `ci_runs` gets the fallback."""
    red = [p for p in prs if p["state"] == "OPEN" and (p["ciState"] or "").upper() in CI_RED]
    heads = [p["headSha"] for p in red if p["headSha"]]
    checks: dict[str, str] = {}
    try:
        for i in range(0, len(heads), 500):
            chunk = heads[i:i + 500]
            for r in c.execute(f"SELECT sha, checks FROM ci_runs WHERE repo=? AND sha IN ({','.join('?' * len(chunk))})",
                               (repo, *chunk)):
                checks[r["sha"]] = r["checks"]
    except sqlite3.OperationalError:              # an older database without the table
        checks = {}
    for p in red:
        p["ciUrl"] = failed_job_url(checks.get(p["headSha"])) or checks_page_url(p["url"])


def failed_job_url(raw) -> str | None:
    """Link of the failed job among the checks of one run (`ci_runs.checks`, a JSON list of `{name, result, url?}`):
    the first failed check other than `ci-ok` with a url; `ci-ok` only when it is the only failed check."""
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return None
    if not isinstance(data, list):
        return None
    failed = [ch for ch in data if isinstance(ch, dict) and str(ch.get("result") or "").upper() in CI_FAILED]
    jobs = [ch for ch in failed if ch.get("name") != CI_SUMMARY] or failed
    for ch in jobs:
        url = ch.get("url")
        if isinstance(url, str) and url.startswith(("https://", "http://")):
            return url
    return None


def checks_page_url(pr_url) -> str | None:
    """`https://github.com/<repo>/pull/<number>/checks` for a PR on GitHub; None for other forges or no url."""
    if not isinstance(pr_url, str) or not _GITHUB_PR.match(pr_url.strip()):
        return None
    return pr_url.strip().rstrip("/") + "/checks"


# Risk kinds about agent behaviour (counted whatever the actor); any other kind counts when the actor is an agent.
AGENT_RISKS = ("forbidden_edit", "test_deleted", "test_change", "dependency_failed", "no_tests")
_PULL = re.compile(r"/pull/(\d+)\b")


def _str_list(raw) -> list[str]:
    if not raw:
        return []
    try:
        data = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return []
    return [x for x in data if isinstance(x, str)] if isinstance(data, list) else []


def _options(raw) -> list[dict]:
    try:
        data = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        return []
    if isinstance(data, dict):
        return [{"key": str(k), "label": str(v)} for k, v in data.items()]
    if isinstance(data, list):
        return [{"key": str(x), "label": str(x)} for x in data if isinstance(x, (str, int))]
    return []


def _json_obj(raw) -> dict:
    try:
        data = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _assessment_row(r, full: bool) -> dict:
    data = _json_obj(r["result"])
    try:
        orders = [o for o in json.loads(r["orders"] or "[]") if isinstance(o, dict)]
    except ValueError:
        orders = []
    out = {"id": r["id"], "repo": r["repo"], "number": r["number"], "kind": r["kind"], "path": r["path"],
           "symbol": r["symbol"], "line": r["line"], "focus": r["focus"], "state": r["state"],
           "requestedAt": r["requested_at"], "finishedAt": r["finished_at"], "sha": r["sha"], "error": r["error"],
           "verdict": data.get("verdict"), "summary": data.get("summary"),
           "orders": [{k: o.get(k) for k in ("id", "options", "destination", "draft", "work", "issue", "issues")} for o in orders]}
    keys = r.keys()
    if "parent_id" in keys:     # a newer Friday: versions of a package plan and the owner's instructions of this one
        out["parent"] = r["parent_id"]
        out["request"] = camel(_json_obj(r["request"])) if "request" in keys else {}
    if not full:
        return out
    # the shape of `data` is Friday's (its docs/api.md); keys in camelCase like its API (the database keeps snake_case)
    if r["kind"] == "package":
        out["data"] = camel(data) if data else None
    else:
        out["data"] = {k: data.get(k) for k in ("verdict", "summary", "reasons", "responsibilities", "matrix", "options")} \
            if data else None
        if data and isinstance(data.get("cleanups"), list):       # not in assessments made before Friday judged each responsibility
            out["data"]["cleanups"] = data["cleanups"]
    return out


def to_camel(key: str) -> str:
    """Friday's convention at its HTTP boundary (`routing.to_camel`): snake_case keys become camelCase."""
    if "_" not in key or key.startswith("_") or "/" in key:
        return key
    head, *rest = key.split("_")
    return head + "".join(p[:1].upper() + p[1:] for p in rest)


def camel(v):
    """A JSON value with every dict key in camelCase (Friday's database keeps the result in snake_case)."""
    if isinstance(v, dict):
        return {to_camel(k) if isinstance(k, str) else k: camel(x) for k, x in v.items()}
    if isinstance(v, list):
        return [camel(x) for x in v]
    return v


def _decision_row(r) -> dict:
    return {"id": r["id"], "app": r["app"], "repo": r["repo"], "number": r["number"], "kind": r["kind"] or "",
            "question": r["question"] or "", "options": _options(r["options"]),
            "recommendation": r["recommendation"] or None, "state": r["state"],
            "headSha": _json_obj(r["context"]).get("head_sha"), "snoozed": bool(r["snoozed_at"])}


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


# -- work on files (docs/contract.md, "Work on a building") --------------------------------------------------------------
# Order of the phases when several orders stand on one file: the one shown first.
WORK_PHASES = ("running", "failed", "pr", "queued", "reported")


def _order_progress(c: sqlite3.Connection, repo: str, item_ids: list[int]) -> dict[int, dict]:
    out: dict[int, dict] = {}
    marks = ",".join("?" * len(item_ids))
    items = c.execute(f"SELECT id, title, state, number, implement FROM new_items WHERE repo=? AND id IN ({marks})",
                      (repo, *item_ids)).fetchall()
    for it in items:
        base = {"number": it["number"], "title": it["title"] or "", "url": None, "pr": None,
                "implement": bool(it["implement"]), "changed": [], "updatedAt": None}
        if it["number"] is None:
            if it["state"] in ("queued", "analyzing"):
                out[it["id"]] = {**base, "phase": "queued" if it["implement"] else "reported"}
            elif it["state"] == "failed":                 # the runner could not file the issue
                out[it["id"]] = {**base, "phase": "failed"}
            continue
        issue = c.execute("SELECT title, state, url FROM items WHERE repo=? AND kind='issue' AND number=?",
                          (repo, it["number"])).fetchone()
        if issue is not None and str(issue["state"]).upper() != "OPEN":
            continue                                      # closed: done (or dropped)
        w = c.execute("SELECT id, state, updated_at FROM work WHERE repo=? AND kind='implement' AND number=? "
                      "ORDER BY id DESC LIMIT 1", (repo, it["number"])).fetchone()
        if w is None:
            row = {"phase": "queued" if it["implement"] else "reported", "pr": None, "changed": []}
        else:
            row = _work_phase(c, repo, w)
            if row is None:
                continue
        out[it["id"]] = {**base, **row, "title": (issue["title"] if issue is not None else None) or base["title"],
                         "url": issue["url"] if issue is not None else None,
                         "updatedAt": w["updated_at"] if w is not None else None}
    return out


def _work_phase(c, repo, w) -> dict | None:
    """`{phase, pr, changed}` of the newest implementation of an issue, None when it is finished."""
    state = w["state"]
    if state in ("queued", "held"):
        return {"phase": "queued", "pr": None, "changed": []}
    if state in ("running", "failed"):
        return {"phase": state, "pr": None, "changed": []}
    if state != "done":                                   # skipped
        return None
    res = _json_obj(c.execute("SELECT result FROM work WHERE id=?", (w["id"],)).fetchone()[0])
    url = res.get("pr_url") if isinstance(res.get("pr_url"), str) else ""
    m = _PULL.search(url)
    if not m:                                             # done without a pull request: nothing waits
        return None
    number = int(m.group(1))
    pr = c.execute("SELECT state, url FROM items WHERE repo=? AND kind='pr' AND number=?", (repo, number)).fetchone()
    if pr is not None and str(pr["state"]).upper() != "OPEN":
        return None                                       # merged or closed: finished
    return {"phase": "pr", "pr": {"number": number, "url": (pr["url"] if pr is not None and pr["url"] else url)},
            "changed": _str_list(res.get("files"))}
