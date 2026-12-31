"""Friday's data of a project of several repositories (docs/contract.md, "Projects of several repositories"): the
queries of `FridayDB` asked per repository and put together, file paths as they are on the map (`<mount>/<path>`).
Given a plain repository name it is `FridayDB`. PR numbers must be unique across the project's repositories, as they
are in an Azure DevOps organization; of two equal ones the first repository's PR is meant.
"""
from __future__ import annotations

import hashlib

from .config import FridayRepos
from .friday import FridayDB


def _at(mount: str, path):
    return f"{mount}/{path}" if isinstance(path, str) and path else path


class FridayMulti(FridayDB):
    def _of_pr(self, repos: FridayRepos, number: int) -> tuple[str, str] | None:
        return next(((r, m) for r, m in repos.parts if FridayDB.pr_head(self, r, number) is not None), None)

    # -- pull requests ----------------------------------------------------------------------------------------------
    def pr_count(self, repo) -> int:
        if not isinstance(repo, FridayRepos):
            return super().pr_count(repo)
        return sum(FridayDB.pr_count(self, r) for r, _m in repo.parts)

    def prs(self, repo) -> list[dict]:
        if not isinstance(repo, FridayRepos):
            return super().prs(repo)
        out, seen = [], set()
        for r, m in repo.parts:
            for pr in FridayDB.prs(self, r):
                if pr["number"] not in seen:
                    seen.add(pr["number"])
                    out.append({**pr, "fileList": [_at(m, f) for f in pr["fileList"]]})
        return out

    def pr(self, repo, number: int) -> dict | None:
        if not isinstance(repo, FridayRepos):
            return super().pr(repo, number)
        of = self._of_pr(repo, number)
        pr = FridayDB.pr(self, of[0], number) if of else None
        if pr is None:
            return None
        pr["fileList"] = [_at(of[1], f) for f in pr["fileList"]]
        if pr["review"]:
            pr["review"]["findings"] = [{**f, "file": _at(of[1], f.get("file"))} for f in pr["review"]["findings"]]
        return pr

    def pr_head(self, repo, number: int) -> dict | None:
        if not isinstance(repo, FridayRepos):
            return super().pr_head(repo, number)
        of = self._of_pr(repo, number)
        return FridayDB.pr_head(self, of[0], number) if of else None

    def open_pr_heads(self, repo) -> list[str]:
        if not isinstance(repo, FridayRepos):
            return super().open_pr_heads(repo)
        return [h for r, _m in repo.parts for h in FridayDB.open_pr_heads(self, r)]

    def freshness(self, repo) -> tuple[str, dict | None]:
        """`upstream` is the newest synced head, with the heads of all the repositories in `all`."""
        if not isinstance(repo, FridayRepos):
            return super().freshness(repo)
        got = [FridayDB.freshness(self, r) for r, _m in repo.parts]
        ups = [u for _fp, u in got if u]
        newest = max(ups, key=lambda u: u.get("syncedAt") or "", default=None)
        return (hashlib.sha1("|".join(fp for fp, _u in got).encode()).hexdigest()[:16],
                dict(newest, all=ups) if newest else None)

    # -- code maps --------------------------------------------------------------------------------------------------
    def code_map_roles(self, repo, number: int, head_sha: str | None = None) -> dict[str, str]:
        if not isinstance(repo, FridayRepos):
            return super().code_map_roles(repo, number, head_sha)
        of = self._of_pr(repo, number)
        return {_at(of[1], f): role for f, role in FridayDB.code_map_roles(self, of[0], number, head_sha).items()} if of else {}

    def code_map_findings(self, repo, number: int, head_sha: str | None = None) -> dict | None:
        if not isinstance(repo, FridayRepos):
            return super().code_map_findings(repo, number, head_sha)
        of = self._of_pr(repo, number)
        cm = FridayDB.code_map_findings(self, of[0], number, head_sha) if of else None
        return dict(cm, findings=[{**f, "file": _at(of[1], f.get("file"))} for f in cm["findings"]]) if cm else None

    # -- files and orders -------------------------------------------------------------------------------------------
    def issues_naming(self, repo, path: str, limit: int = 30) -> list[dict]:
        if not isinstance(repo, FridayRepos):
            return super().issues_naming(repo, path, limit)
        mount, _, rest = path.partition("/")
        r = next((r for r, m in repo.parts if m == mount), None)
        return FridayDB.issues_naming(self, r, rest, limit) if r and rest else []

    # Nothing is ordered from such a project (config.py: prod and ask_friday are off), so there is nothing to follow.
    def assessments(self, repo, path: str, limit: int = 100) -> list[dict]:
        return [] if isinstance(repo, FridayRepos) else super().assessments(repo, path, limit)

    def file_assessments(self, repo, limit: int = 2000) -> list[dict]:
        return [] if isinstance(repo, FridayRepos) else super().file_assessments(repo, limit)

    def order_progress(self, repo, item_ids: list[int]) -> dict[int, dict]:
        return {} if isinstance(repo, FridayRepos) else super().order_progress(repo, item_ids)

    def app_of(self, repo) -> str | None:
        if not isinstance(repo, FridayRepos):
            return super().app_of(repo)
        return next((a for a in (FridayDB.app_of(self, r) for r, _m in repo.parts) if a), None)

    # -- costs and the owner's view -----------------------------------------------------------------------------------
    def stage_costs(self, repo) -> dict[str, float]:
        return super().stage_costs(*repo.names) if isinstance(repo, FridayRepos) else super().stage_costs(repo)

    def avg_fixup_cost(self, repo) -> float | None:
        return super().avg_fixup_cost(*repo.names) if isinstance(repo, FridayRepos) else super().avg_fixup_cost(repo)

    def owner_data(self, repo, since: str) -> dict:
        if not isinstance(repo, FridayRepos):
            return super().owner_data(repo, since)
        out: dict | None = None
        for r, m in repo.parts:
            d = FridayDB.owner_data(self, r, since)
            for rows, keys in ((d["prs"], ("files",)), (d["work"], ("files", "reverted")), (d["risks"], ("files",))):
                for row in rows:
                    row.update({k: [_at(m, f) for f in row[k]] for k in keys})
            for rv in d["reviews"]:
                for f in rv["findings"]:
                    f["file"] = _at(m, f["file"])
            if out is None:
                out = d
                continue
            for k in ("prs", "work", "reviews", "decisions", "risks"):
                out[k] += d[k]
            for k in ("unattributedCost", "runCostWindow"):
                out[k] += d[k]
            for n, usd in d["costByPr"].items():
                out["costByPr"][n] = out["costByPr"].get(n, 0.0) + usd
        for k, at in (("work", "createdAt"), ("reviews", "createdAt"), ("decisions", "createdAt"), ("risks", "ts")):
            out[k].sort(key=lambda x: x[at] or "")       # one repository's rows come in this order too
        return out
