"""Owner's view (docs/contract.md, "Owner's view: attention, decisions, agents"): insights with ranked estates, sites,
open owner decisions and the tour; the flow plan; refactor drafts; the chronicle.

Framework data comes only from `friday.FridayDB.owner_data` (read-only). Own state (flow rules, tour ratings) lives in
`store.Store`.

Interpretations of the contract (kept in one place):
- Estates: for every district (depth 0) its sub-areas with 3+ buildings are ranked instead of it when they hold at
  least 80% of its buildings; otherwise the district itself is ranked (with 3+ buildings) and its sub-areas are not,
  so every building belongs to at most one ranked estate.
- A file of a PR maps to the estate of its building, or else to the estate of the deepest area whose path contains it.
- PRs of the window: created, closed or (open and) updated since the window start. Counts and cost of such a PR are
  its whole history (all its work, runs, risks and questions), split over the estates it touched in proportion to
  its files mapped to estates. Reverted files and risk events naming files of an estate go to that estate directly.
- Findings: reviews created in the window; one finding per (PR, file, title); confirmed when any check confirmed it,
  dropped when refuted and never confirmed; `findingsConfirmed` counts them, the part weighs bad 3, warn 1, info 0.
- Flows: only flows between areas take part (rules are per area pair); a city-to-city flow is never flagged here.
  Counted per estate: flagged without rule 1, forbidden (existing, flagged or not) 2, allowed 0. A tangle smell no
  longer counts once every flagged flow between its areas is allowed.
- Attention budget: critical at most floor(5% n), but one when n < 20; critical + bad at most max(that, floor(20% n));
  critical + bad + watch at most max(that, floor(40% n)).
- Rates: reworkPerPr and questionsPerPr divide the split sums by the number of PRs touching the estate (`raw.prs`).
"""
from __future__ import annotations

import hashlib
import posixpath
import statistics
import threading
import time
from datetime import datetime, timedelta, timezone

from . import analysis
from .flows import _level_key
from .friday import TAKEOVER
from .gitrepo import GitError
from .multirepo import open_repo
from .layout import short_hash
from .world import CC_LIMIT, SIZE_LIMIT, JavaIndex, PyIndex, TsIndex, is_test_path

WEIGHTS = {"churn": 0.25, "complexity": 0.20, "tangle": 0.15, "findings": 0.15, "rework": 0.15, "attention": 0.10}
PARTS = tuple(WEIGHTS)
CACHE_SECS = 60
NOISE_DAYS = 14
TOUR_MAIN = 5
RANKING_MAX = 12
PR_IDS_MAX = 20
SITE_BUILDINGS_MAX = 40
DRAFT_PROBLEMS = 15
DRAFT_IMPORTS = 5
CHRONICLE_BUILDINGS = 150
CHRONICLE_TOP = 5
SEV_POINTS = {"bad": 3, "warn": 1, "info": 0}
FLAG_PL = {"mutual": "wzajemny", "cycle": "cykl", "cross-city": "między miastami", "upward": "pod prąd warstw"}
FIX_KINDS = ("fixup", "conflict", "cifix")
MIN_PRS = 3                 # rework and attention count from this many PRs of the window touching the estate
MIN_CHANGED_LINES = 200     # findings count from this many changed lines of the estate in the window
WATCH_SHARE = 0.40          # critical + bad + watch at most this share of the ranked estates
LEVEL_PL = {"critical": "krytyczny", "bad": "zły", "watch": "do obserwacji", "ok": "w porządku"}


class OwnerError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


# ------------------------------------------------------------------------------------------------------- formatting
def plural(n: float, one: str, few: str, many: str) -> str:
    if n != int(n):
        return few                     # fractions take the genitive singular, which equals `few` for our words
    n = abs(int(n))
    if n == 1:
        return one
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return few
    return many


def num(x: float, digits: int = 1) -> str:
    if x == int(x):
        return str(int(x))
    return f"{x:.{digits}f}".replace(".", ",")


def usd(x: float) -> str:
    return f"{x:.2f}".replace(".", ",") + " USD"


def _ts(s) -> float | None:
    if not s:
        return None
    try:
        d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()


def _iso(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


# ------------------------------------------------------------------------------------------------------ scoring core
def percentiles(values: list[float]) -> list[float]:
    """Percentile of each value among all values (share of values <= it); a zero (or negative) value gets 0."""
    s = sorted(values)
    n = len(s)
    out = []
    for v in values:
        if v <= 0 or n == 0:
            out.append(0.0)
            continue
        lo, hi = 0, n                  # bisect_right
        while lo < hi:
            mid = (lo + hi) // 2
            if s[mid] <= v:
                lo = mid + 1
            else:
                hi = mid
        out.append(round(lo / n, 3))
    return out


def budget(n: int) -> tuple[int, int, int]:
    """(max critical, max critical + bad, max critical + bad + watch) for n ranked estates."""
    crit = n * 5 // 100 if n >= 20 else min(1, n)
    cb = max(crit, n * 20 // 100)
    return crit, cb, max(cb, int(n * WATCH_SHARE))


def assign_levels(ranked: list[tuple[str, int]]) -> dict[str, str]:
    """Levels for (areaId, score) sorted most critical first, capped by the attention budget."""
    cap_c, cap_cb, cap_w = budget(len(ranked))
    out, nc, nb, nw = {}, 0, 0, 0
    for aid, score in ranked:
        if nc < cap_c and score >= 60:
            out[aid] = "critical"
            nc += 1
        elif nc + nb < cap_cb and score >= 45:
            out[aid] = "bad"
            nb += 1
        elif nc + nb + nw < cap_w and score >= 40:
            out[aid] = "watch"
            nw += 1
        else:
            out[aid] = "ok"
    return out


def select_estates(areas: list[dict]) -> list[dict]:
    kids: dict[str, list[dict]] = {}
    for a in areas:
        if a["parentId"]:
            kids.setdefault(a["parentId"], []).append(a)
    out = []
    for d in sorted((a for a in areas if a["depth"] == 0), key=lambda a: a["path"]):
        sub = [k for k in kids.get(d["id"], []) if k["buildings"] >= 3]
        if sub and sum(k["buildings"] for k in sub) >= 0.8 * d["buildings"]:
            out += sorted(sub, key=lambda a: a["path"])
        elif d["buildings"] >= 3:
            out.append(d)
    return out


# --------------------------------------------------------------------------------------------------------- context
class Ctx:
    """One world plus the estate map, framework data and rules, shared by every owner's-view computation."""

    def __init__(self, built, sc, project, friday_data, rules, changed, now, days):
        self.built, self.sc, self.project, self.fd, self.now, self.days = built, sc, project, friday_data, now, days
        self.since = now - days * 86400
        w = built.world
        self.w = w
        self.area = {a["id"]: a for a in w["areas"]}
        self.area_by_path = {a["path"]: a["id"] for a in w["areas"]}
        self.idx = built.index
        self.estates = select_estates(w["areas"])
        self.estate_ids = [a["id"] for a in self.estates]
        est = set(self.estate_ids)
        self.estate_of_area: dict[str, str | None] = {}
        for a in w["areas"]:
            self.estate_of_area[a["id"]] = next((x for x in self.idx.chain.get(a["id"], []) if x in est), None)
        self.subtree: dict[str, set[str]] = {e: set() for e in self.estate_ids}
        for aid, e in self.estate_of_area.items():
            if e:
                self.subtree[e].add(aid)
        self.bld = {b["id"]: b for b in w["buildings"]}
        self.city_of_component = {c["name"]: c["id"] for c in w["cities"]}
        self.rules = {(r["fromAreaId"], r["toAreaId"]): r for r in rules}
        self.changed = changed
        self._file_cache: dict[str, str | None] = {}
        self._flow_index()

    # -- files -> estates -----------------------------------------------------------------------------------------
    def area_of_file(self, path: str) -> str | None:
        bid = self.built.by_path.get(path)
        if bid:
            return self.bld[bid]["areaId"]
        d = posixpath.dirname(path)
        while d:
            if d in self.area_by_path:
                return self.area_by_path[d]
            d = posixpath.dirname(d)
        return None

    def estate_of_file(self, path: str) -> str | None:
        if path not in self._file_cache:
            a = self.area_of_file(path)
            self._file_cache[path] = self.estate_of_area.get(a) if a else None
        return self._file_cache[path]

    def estate_of_building(self, bid: str) -> str | None:
        b = self.bld.get(bid)
        return self.estate_of_area.get(b["areaId"]) if b else None

    # -- flows ----------------------------------------------------------------------------------------------------
    def _flow_index(self):
        """Flow id -> import pairs (from, to building ids; wiring from `entry` buildings is not offending, so left
        out) and every building at its ends."""
        self.flow = {f["id"]: f for f in self.w["flows"]}
        self.flow_pairs: dict[str, list[tuple[str, str]]] = {}
        self.flow_ends: dict[str, set[str]] = {}
        for r in self.built.roads:
            fid = self._fid(r["from"], r["to"])
            if fid:
                if self.idx.b_kind.get(r["from"]) != "entry":
                    self.flow_pairs.setdefault(fid, []).append((r["from"], r["to"]))
                self.flow_ends.setdefault(fid, set()).update((r["from"], r["to"]))
        for r in self.w["routes"]:
            fid = self._fid(r["fromBuildingId"], r["toBuildingId"])
            if fid:
                self.flow_ends.setdefault(fid, set()).update((r["fromBuildingId"], r["toBuildingId"]))

    def _fid(self, u, v):
        key = _level_key(self.idx, u, v)
        if key is None:
            return None
        return "f-" + short_hash(f"{key[1]}>{key[2]}")

    def flow_status(self, f: dict) -> str | None:
        """'forbidden' (exists, owner forbade it), 'flagged' (flagged, no rule), 'allowed', or None."""
        if not f["fromAreaId"]:
            return None
        rule = self.rules.get((f["fromAreaId"], f["toAreaId"]))
        if rule:
            return "forbidden" if rule["verdict"] == "forbid" else "allowed"
        return "flagged" if f["flags"] else None

    def flow_estates(self, f: dict) -> set[str]:
        out = set()
        for bid in self.flow_ends.get(f["id"], ()):
            e = self.estate_of_building(bid)
            if e:
                out.add(e)
        for aid in (f["fromAreaId"], f["toAreaId"]):
            if aid and self.estate_of_area.get(aid):
                out.add(self.estate_of_area[aid])
        return out

    def flow_strength(self, f: dict) -> tuple:
        heavy = sum(1 for x in f["flags"] if x in ("cycle", "mutual"))
        return (heavy, f["imports"] * (1 + len(f["flags"])), f["imports"], f["id"])

    def area_label(self, aid: str | None) -> str:
        if not aid:
            return "?"
        a = self.area.get(aid)
        return (a["path"] or a["name"]) if a else aid


# --------------------------------------------------------------------------------------------------------- service
class InsightsService:
    def __init__(self, store, worlds, friday=None, has_friday=None):
        self.store = store
        self.worlds = worlds
        self.friday = friday
        self._has_friday = has_friday or (lambda p: bool(friday and p.friday_repo and friday.available()))
        self._cache: dict[tuple, tuple[float, dict]] = {}
        self._churn: dict[tuple, tuple[float, dict]] = {}
        self._version: dict[str, int] = {}
        self._lock = threading.Lock()
        self.clock = time.time                       # tests move time

    # -- plumbing -------------------------------------------------------------------------------------------------
    def invalidate(self, project_key: str):
        with self._lock:
            self._version[project_key] = self._version.get(project_key, 0) + 1
            for k in [k for k in self._cache if k[0] == project_key]:
                del self._cache[k]

    def _changed_lines(self, project, sha, days, now):
        key = (project.key, sha, days)
        hit = self._churn.get(key)
        if hit and now - hit[0] < 600:
            return hit[1]
        paths = [c.path for c in project.components if c.path]
        try:
            data = open_repo(project).changed_lines(sha, now - days * 86400, paths or None)
        except GitError:
            data = {}
        self._churn[key] = (now, data)
        return data

    def _ctx(self, project, days, churn: bool = True) -> Ctx:
        built, sc, _ = self.worlds.get(project)
        now = self.clock()
        since_iso = _iso(now - days * 86400)
        fd = self.friday.owner_data(project.friday_repo, since_iso) if self._has_friday(project) else None
        rules = self.store.flow_rules(project.key)
        changed = self._changed_lines(project, sc.sha, days, now) if churn else {}
        return Ctx(built, sc, project, fd, rules, changed, now, days)

    # -- how the agent worked ---------------------------------------------------------------------------------------
    def agent_view(self, project):
        """Baselines and observation rules of the project's PRs (agent.py), cached like the insights; None without a
        framework database."""
        if not self._has_friday(project):
            return None
        from .agent import BASELINE_DAYS, AgentView
        built, sc, _ = self.worlds.get(project)
        key = (project.key, "agent", sc.sha, self._version.get(project.key, 0))
        now = self.clock()
        hit = self._cache.get(key)
        if hit and now - hit[0] < CACHE_SECS:
            return hit[1]
        cx = self._ctx(project, BASELINE_DAYS, churn=False)
        view = AgentView(cx, _pr_info(cx)) if cx.fd else None
        with self._lock:
            if self._version.get(project.key, 0) == key[3]:
                self._cache[key] = (now, view)
        return view

    # -- insights -------------------------------------------------------------------------------------------------
    def insights(self, project, days: int = 30) -> dict:
        built, sc, _ = self.worlds.get(project)
        key = (project.key, days, sc.sha, self._version.get(project.key, 0))
        now = self.clock()
        hit = self._cache.get(key)
        if hit and now - hit[0] < CACHE_SECS:
            return hit[1]
        data = self._compute(self._ctx(project, days))
        with self._lock:
            if self._version.get(project.key, 0) == key[3]:
                self._cache[key] = (now, data)
        return data

    def _compute(self, cx: Ctx) -> dict:
        pr_info = _pr_info(cx) if cx.fd else {}
        areas = _area_insights(cx, pr_info)
        sites = _sites(cx, pr_info) if cx.fd else []
        decisions = _owner_decisions(cx, pr_info) if cx.fd else []
        ratings = self.store.tour_ratings(cx.project.key)
        # the walk leads through the owner's own work only
        tour = _tour(cx, areas, [s for s in sites if not s["foreign"]], [d for d in decisions if not d["foreign"]],
                     pr_info, ratings)
        for d in decisions:
            d.pop("_snoozed", None)
        rated = sum(1 for r, _t in ratings.values())
        useful = sum(1 for r, _t in ratings.values() if r == "useful")
        ranked = sorted(areas, key=lambda a: (-a["score"], cx.area_label(a["areaId"])))
        return {"generatedAt": _iso(cx.now), "days": cx.days, "hasFriday": cx.fd is not None, "sha": cx.sc.sha,
                "areas": ranked,
                "ranking": [a["areaId"] for a in ranked if a["level"] in ("critical", "bad")][:RANKING_MAX],
                "sites": sites, "decisions": decisions, "tour": tour, "totals": _totals(cx, pr_info),
                "tourStats": {"rated": rated, "useful": useful}}

    def rate(self, project, stop_id: str, rating, days: int = 30) -> dict:
        if rating not in ("useful", "noise", None):
            raise OwnerError(400, "bad_query", "rating musi być jednym z: useful, noise albo null.")
        current = {s["id"] for s in self.insights(project, days)["tour"]}
        known = set(self.store.tour_ratings(project.key))
        if stop_id not in current and stop_id not in known:
            raise OwnerError(404, "unknown_stop", "Nie ma takiego przystanku na trasie.")
        self.store.set_tour_rating(project.key, stop_id, rating, self.clock())
        self.invalidate(project.key)
        return self.insights(project, days)

    # -- plan -----------------------------------------------------------------------------------------------------
    def plan(self, project) -> dict:
        built, _sc, _ = self.worlds.get(project)
        rules = self.store.flow_rules(project.key)
        by_pair = {(r["fromAreaId"], r["toAreaId"]): r for r in rules}
        forbidden, undecided = [], []
        for f in built.world["flows"]:
            if not f["fromAreaId"]:
                continue
            r = by_pair.get((f["fromAreaId"], f["toAreaId"]))
            if r and r["verdict"] == "forbid":
                forbidden.append(f["id"])
            elif r is None and f["flags"]:
                undecided.append(f["id"])
        return {"rules": rules, "forbidden": forbidden, "undecided": undecided}

    def put_rule(self, project, body: dict) -> dict:
        built, _sc, _ = self.worlds.get(project)
        fa, ta, verdict, note = body.get("fromAreaId"), body.get("toAreaId"), body.get("verdict"), body.get("note")
        if not isinstance(fa, str) or not isinstance(ta, str) or verdict not in ("allow", "forbid") or \
                not (note is None or isinstance(note, str)):
            raise OwnerError(400, "bad_query", "Podaj fromAreaId, toAreaId, verdict (allow albo forbid) i note.")
        known = {a["id"] for a in built.world["areas"]}
        if fa not in known or ta not in known:
            raise OwnerError(400, "unknown_area", "Nie ma takiego osiedla.")
        if fa == ta:
            raise OwnerError(400, "bad_query", "Reguła dotyczy dwóch różnych osiedli.")
        self.store.put_flow_rule(project.key, "rule-" + short_hash(f"{fa}>{ta}"), fa, ta, verdict,
                                 (note or "").strip()[:2000])
        self.invalidate(project.key)
        return self.plan(project)

    def delete_rule(self, project, rule_id: str) -> dict:
        if not self.store.delete_flow_rule(project.key, rule_id):
            raise OwnerError(404, "unknown_rule", "Nie ma takiej reguły.")
        self.invalidate(project.key)
        return self.plan(project)

    # -- refactor draft -------------------------------------------------------------------------------------------
    def refactor_draft(self, project, area_id: str, days: int = 30) -> dict:
        built, _sc, _ = self.worlds.get(project)
        if area_id not in {a["id"] for a in built.world["areas"]}:
            raise OwnerError(400, "unknown_area", "Nie ma takiego osiedla.")
        ins = self.insights(project, days)
        return _draft(self._ctx(project, days), area_id, {a["areaId"]: a for a in ins["areas"]})

    # -- chronicle ------------------------------------------------------------------------------------------------
    def chronicle(self, project, weeks: int = 12) -> dict:
        cx = self._ctx(project, weeks * 7 + 7, churn=False)
        if cx.fd is None:
            return {"weeks": []}
        return _chronicle(cx, weeks)


# ------------------------------------------------------------------------------------------------------ per PR data
def _pr_info(cx: Ctx) -> dict[int, dict]:
    fd = cx.fd
    info: dict[int, dict] = {}
    for p in fd["prs"]:
        info[p["number"]] = dict(p, fileSet=set(p["files"]), fixups=0, failedWork=0, reverted=set(), risks=[],
                                 cost=round(fd["costByPr"].get(p["number"], 0.0), 4), ownerQ=0, autoQ=0, openQ=[],
                                 activeFix=False, reviews=[])
    for w in fd["work"]:
        i = info.get(w["pr"])
        if i is None:
            continue
        i["fileSet"].update(w["files"])
        i["reverted"].update(w["reverted"])
        if w["kind"] == "fixup" and w["state"] == "done":
            i["fixups"] += 1
        if w["state"] == "failed":
            i["failedWork"] += 1
        if w["kind"] in FIX_KINDS and w["state"] in ("queued", "running"):
            i["activeFix"] = True
    for r in fd["risks"]:
        if r["pr"] in info:
            info[r["pr"]]["risks"].append(r)
    for d in fd["decisions"]:
        i = info.get(d["pr"])
        if i is None:
            continue
        if d["answeredBy"] == "owner" and d["state"] in ("answered", "done", "failed"):
            i["ownerQ"] += 1
        elif d["answeredBy"] == "auto":
            i["autoQ"] += 1
        if d["state"] == "open":
            i["openQ"].append(d)
    for rv in fd["reviews"]:
        if rv["pr"] in info:
            info[rv["pr"]]["reviews"].append(rv)
    for n, i in info.items():
        times = [t for t in (_ts(i["createdAt"]), _ts(i["closedAt"])) if t]
        if i["state"] == "OPEN" and _ts(i["updatedAt"]):
            times.append(_ts(i["updatedAt"]))
        i["inWindow"] = bool(times) and max(times) >= cx.since
        i["sortTime"] = _ts(i["closedAt"]) or _ts(i["updatedAt"]) or _ts(i["createdAt"]) or 0
        per: dict[str, int] = {}
        for f in i["fileSet"]:
            e = cx.estate_of_file(f)
            if e:
                per[e] = per.get(e, 0) + 1
        i["estateFiles"] = per
        tot = sum(per.values())
        i["share"] = {e: c / tot for e, c in per.items()} if tot else {}
        rv = i["reviews"][-1] if i["reviews"] else None
        i["lastReview"] = rv
        merged = _ts(i["closedAt"]) if i["state"] == "MERGED" else None
        before = [r for r in i["reviews"] if merged is None or (_ts(r["createdAt"]) or 0) <= merged]
        i["hold"] = bool(before) and before[-1]["verdict"] == "hold"      # the last review before the merge
    return info


def _outcome(i: dict, given_back: bool | None = None) -> str:
    """Outcome of a PR; `given_back` overrides whether a file was given back (per area: only files in that area)."""
    back = bool(i["reverted"]) if given_back is None else given_back
    if i["hold"] or i["failedWork"] >= 2 or back:
        return "trouble"
    if i["fixups"] >= 2 or i["failedWork"] == 1:
        return "rework"
    return "clean"


# --------------------------------------------------------------------------------------------------- area insights
def _area_insights(cx: Ctx, pr_info: dict[int, dict]) -> list[dict]:
    raw: dict[str, dict] = {}
    for e in cx.estate_ids:
        raw[e] = {"nloc": 0, "buildings": 0, "changedLines": 0, "relChurn": 0.0, "overCc": 0, "bigFiles": 0,
                  "tangles": 0, "flaggedFlows": 0, "findingsConfirmed": 0, "findingsOpen": 0, "prs": 0,
                  "fixups": 0.0, "failedWork": 0.0, "revertedFiles": 0.0, "riskEvents": 0.0, "costUsd": 0.0,
                  "ownerDecisions": 0.0, "autoDecisions": 0.0}
    smell_ids: dict[str, list[tuple]] = {e: [] for e in cx.estate_ids}
    flow_ids: dict[str, list[str]] = {e: [] for e in cx.estate_ids}
    pr_ids: dict[str, list[tuple]] = {e: [] for e in cx.estate_ids}
    finding_pts: dict[str, float] = {e: 0.0 for e in cx.estate_ids}
    tangle_pts: dict[str, float] = {e: 0.0 for e in cx.estate_ids}

    # code
    for b in cx.w["buildings"]:
        e = cx.estate_of_building(b["id"])
        if not e:
            continue
        r = raw[e]
        r["nloc"] += b["nloc"]
        r["buildings"] += 1
        r["overCc"] += sum(1 for f in cx.built.details[b["id"]]["functions"] if f["cc"] > CC_LIMIT)
        if "big" in b["flags"]:
            r["bigFiles"] += 1
    for path, n in cx.changed.items():
        if is_test_path(path):
            continue
        e = cx.estate_of_file(path)
        if e and (path in cx.sc.tracked or path in cx.built.by_path):
            raw[e]["changedLines"] += n

    # smells and flows
    flagged_between: dict[frozenset, list[str]] = {}
    for f in cx.w["flows"]:
        if f["fromAreaId"] and f["flags"]:
            flagged_between.setdefault(frozenset((f["fromAreaId"], f["toAreaId"])), []).append(cx.flow_status(f))
    for s in cx.w["smells"]:
        hit = {cx.estate_of_building(b) for b in s["buildingIds"]} | \
              {cx.estate_of_area.get(a) for a in s["areaIds"]}
        hit.discard(None)
        if s["kind"] == "tangle":
            members = set(s["areaIds"])
            sts = [st for pair, lst in flagged_between.items() if pair <= members for st in lst]
            if sts and all(st == "allowed" for st in sts):
                continue
        for e in hit:
            smell_ids[e].append((s["severity"] != "bad", s["kind"], s["id"]))
            if s["kind"] == "tangle":
                raw[e]["tangles"] += 1
                tangle_pts[e] += 1
    for f in cx.w["flows"]:
        st = cx.flow_status(f)
        if st not in ("flagged", "forbidden"):
            continue
        w = 2 if st == "forbidden" else 1
        for e in cx.flow_estates(f):
            raw[e]["flaggedFlows"] += w
            tangle_pts[e] += w
            flow_ids[e].append(f["id"])

    # framework
    for n, i in pr_info.items():
        if not i["inWindow"] or not i["share"]:
            continue
        for e, sh in i["share"].items():
            r = raw[e]
            r["prs"] += 1
            r["fixups"] += sh * i["fixups"]
            r["failedWork"] += sh * i["failedWork"]
            r["costUsd"] += sh * i["cost"]
            r["ownerDecisions"] += sh * i["ownerQ"]
            r["autoDecisions"] += sh * i["autoQ"]
            pr_ids[e].append((-i["sortTime"], -n))
        for path in i["reverted"]:
            _direct_or_split(raw, cx, [path], i["share"], "revertedFiles")
        for rk in i["risks"]:
            _direct_or_split(raw, cx, rk["files"], i["share"], "riskEvents")
        seen: dict[tuple, dict] = {}
        for rv in i["reviews"]:
            if not rv["inWindow"]:
                continue
            for k, f in enumerate(rv["findings"]):
                key = (f["file"], f["title"].strip().lower())
                cur = seen.setdefault(key, {"file": f["file"], "sev": f["severity"], "verdicts": set()})
                if SEV_POINTS[f["severity"]] > SEV_POINTS[cur["sev"]]:
                    cur["sev"] = f["severity"]
                v = rv["checks"].get(k)
                if v:
                    cur["verdicts"].add(v)
        for f in seen.values():
            e = cx.estate_of_file(f["file"]) if f["file"] else None
            if not e or f["sev"] == "info":
                continue
            if "confirmed" in f["verdicts"]:
                raw[e]["findingsConfirmed"] += 1
                finding_pts[e] += SEV_POINTS[f["sev"]]
            elif "refuted" not in f["verdicts"]:
                raw[e]["findingsOpen"] += 1

    # parts and scores
    values: dict[str, list[float]] = {p: [] for p in PARTS}
    for e in cx.estate_ids:
        r = raw[e]
        r["relChurn"] = round(r["changedLines"] / r["nloc"], 3) if r["nloc"] else 0.0
        values["churn"].append(r["relChurn"])
        values["complexity"].append((r["overCc"] * 1000 / r["nloc"] if r["nloc"] else 0) +
                                    (r["bigFiles"] * 10 / r["buildings"] if r["buildings"] else 0))
        values["tangle"].append(tangle_pts[e])
        rework = r["fixups"] + 2 * r["failedWork"] + 2 * r["revertedFiles"] + r["riskEvents"]
        r["reworkPerPr"] = round(rework / r["prs"], 3) if r["prs"] else 0.0
        r["questionsPerPr"] = round(r["ownerDecisions"] / r["prs"], 3) if r["prs"] else 0.0
        r["findingsPerKloc"] = round(finding_pts[e] * 1000 / r["changedLines"], 3) if r["changedLines"] else 0.0
        enough_prs = r["prs"] >= MIN_PRS
        values["findings"].append(r["findingsPerKloc"] if r["changedLines"] >= MIN_CHANGED_LINES else 0.0)
        values["rework"].append(r["reworkPerPr"] if enough_prs else 0.0)
        values["attention"].append(r["questionsPerPr"] if enough_prs else 0.0)
        for k in ("fixups", "failedWork", "revertedFiles", "riskEvents", "ownerDecisions", "autoDecisions"):
            r[k] = round(r[k], 2)
        r["costUsd"] = round(r["costUsd"], 2)
        r["_findingPts"] = finding_pts[e]
    pct = {p: percentiles(values[p]) for p in PARTS}
    out = []
    for k, e in enumerate(cx.estate_ids):
        parts = {p: pct[p][k] for p in PARTS}
        score = int(round(100 * sum(WEIGHTS[p] * parts[p] for p in PARTS)))
        out.append({"areaId": e, "score": score, "level": "ok", "parts": parts, "raw": raw[e],
                    "reasons": _reasons(cx, parts, raw[e]),
                    "smellIds": [x[2] for x in sorted(smell_ids[e])],
                    "flowIds": sorted(set(flow_ids[e]), key=lambda f: cx.flow_strength(cx.flow[f]), reverse=True),
                    "prIds": [str(-n) for _t, n in sorted(pr_ids[e])][:PR_IDS_MAX]})
    order = sorted(out, key=lambda a: (-a["score"], cx.area_label(a["areaId"])))
    levels = assign_levels([(a["areaId"], a["score"]) for a in order])
    for a in out:
        a["level"] = levels[a["areaId"]]
    return out


def _direct_or_split(raw, cx, files, share, key):
    direct = [e for e in (cx.estate_of_file(f) for f in files) if e]
    if direct:
        for e in direct:
            raw[e][key] += 1 / len(direct)
    else:
        for e, sh in share.items():
            raw[e][key] += sh


def _reasons(cx: Ctx, parts: dict, r: dict) -> list[str]:
    days = cx.days
    texts = {}
    if parts["churn"]:
        texts["churn"] = (f"W {days} dni zmieniono {r['changedLines']} {plural(r['changedLines'], 'linię', 'linie', 'linii')}"
                          f", czyli {num(r['relChurn'] * 100, 0)}% kodu osiedla ({r['nloc']} "
                          f"{plural(r['nloc'], 'linia', 'linie', 'linii')}).")
    if parts["complexity"]:
        bits = []
        if r["overCc"]:
            dens = r["overCc"] * 1000 / r["nloc"] if r["nloc"] else 0
            bits.append(f"{r['overCc']} {plural(r['overCc'], 'funkcja', 'funkcje', 'funkcji')} ponad limit "
                        f"złożoności {CC_LIMIT} ({num(round(dens, 1))} na 1000 linii)")
        if r["bigFiles"]:
            bits.append(f"{r['bigFiles']} {plural(r['bigFiles'], 'plik', 'pliki', 'plików')} ponad {SIZE_LIMIT} linii")
        texts["complexity"] = _cap(" i ".join(bits) + ".") if bits else ""
    if parts["tangle"]:
        bits = []
        if r["tangles"]:
            bits.append(f"{r['tangles']} {plural(r['tangles'], 'splątanie', 'splątania', 'splątań')} z innymi osiedlami")
        if r["flaggedFlows"]:
            bits.append(f"{r['flaggedFlows']} {plural(r['flaggedFlows'], 'podejrzany przepływ', 'podejrzane przepływy', 'podejrzanych przepływów')} importów")
        texts["tangle"] = ("Architektura: " + " i ".join(bits) + ".") if bits else ""
    if parts["findings"]:
        n = r["findingsConfirmed"]
        texts["findings"] = (f"Recenzje w {days} dni potwierdziły tu {n} "
                             f"{plural(n, 'uwagę', 'uwagi', 'uwag')} ({num(r.pop('_findingPts'))} pkt), "
                             f"czyli {num(round(r['findingsPerKloc'], 2), 2)} pkt na 1000 zmienionych linii "
                             f"(zmieniono {r['changedLines']}).")
    if parts["rework"]:
        bits = []
        if r["fixups"]:
            bits.append(f"{num(r['fixups'])} {plural(r['fixups'], 'poprawka', 'poprawki', 'poprawek')}")
        if r["failedWork"]:
            bits.append(f"{num(r['failedWork'])} {plural(r['failedWork'], 'nieudane zadanie', 'nieudane zadania', 'nieudanych zadań')}")
        if r["revertedFiles"]:
            bits.append(f"{num(r['revertedFiles'])} {plural(r['revertedFiles'], 'oddany plik', 'oddane pliki', 'oddanych plików')}")
        if r["riskEvents"]:
            bits.append(f"{num(r['riskEvents'])} {plural(r['riskEvents'], 'zdarzenie', 'zdarzenia', 'zdarzeń')} ryzyka")
        texts["rework"] = (f"W {_prs(r['prs'])} agenci mieli średnio {num(round(r['reworkPerPr'], 1))} pkt "
                           f"poprawek na PR, łącznie " + ", ".join(bits) +
                           (f"; koszt {usd(r['costUsd'])}." if r["costUsd"] else "."))
    if parts["attention"]:
        n = r["ownerDecisions"]
        texts["attention"] = (f"W {_prs(r['prs'])} musiałeś sam odpowiadać średnio na "
                              f"{num(round(r['questionsPerPr'], 1))} pytania na PR, łącznie na {num(n)} "
                              f"{plural(n, 'pytanie', 'pytania', 'pytań')}.")
    r.pop("_findingPts", None)
    order = sorted((p for p in PARTS if parts[p] and texts.get(p)), key=lambda p: (-WEIGHTS[p] * parts[p], PARTS.index(p)))
    return [texts[p] for p in order[:3]]


# ----------------------------------------------------------------------------------------------- sites, decisions
def _pr_buildings(cx: Ctx, files) -> tuple[list[str], list[str], int]:
    bids, estates, new = [], [], 0
    for f in sorted(files):
        if f not in cx.sc.tracked:
            new += 1
        b = cx.built.by_path.get(f)
        if b:
            bids.append(b)
        e = cx.estate_of_file(f)
        if e and e not in estates:
            estates.append(e)
    return bids, estates, new


def site_status(i: dict) -> str:
    if i["openQ"]:
        return "waiting-owner"
    if (i["ciState"] or "").upper() in ("FAILURE", "ERROR"):
        return "ci-failing"
    if (i["mergeable"] or "").upper() == "CONFLICTING":
        return "conflict"
    if i["activeFix"]:
        return "fixing"
    rv = i["lastReview"]
    if rv is None or (i["headSha"] and rv["headSha"] != i["headSha"]):
        return "in-review"
    if rv["verdict"] == "take" and (i["ciState"] or "").upper() == "SUCCESS":
        return "ready"
    return "open"


def _sites(cx: Ctx, pr_info: dict) -> list[dict]:
    out = []
    for n, i in sorted(pr_info.items(), key=lambda kv: -kv[1]["sortTime"]):
        if i["state"] != "OPEN":
            continue
        bids, estates, new = _pr_buildings(cx, i["fileSet"])
        out.append({"prId": str(n), "number": n, "title": i["title"], "status": site_status(i),
                    "ciState": i["ciState"], "ciUrl": i.get("ciUrl"), "draft": i["draft"], "updatedAt": i["updatedAt"], "areaIds": estates,
                    "buildingIds": bids[:SITE_BUILDINGS_MAX], "newFiles": new, "files": len(i["fileSet"]),
                    "costUsd": round(i["cost"], 2), "fixups": i["fixups"],
                    "decisionIds": [str(d["id"]) for d in i["openQ"]],
                    # somebody else's PR, or one whose branch Friday asks to take over
                    "foreign": i["foreign"] or any(d["kind"] == TAKEOVER for d in i["openQ"])})
    return out


def _owner_decisions(cx: Ctx, pr_info: dict) -> list[dict]:
    out = []
    for d in cx.fd["decisions"]:
        if d["state"] != "open":
            continue
        i = pr_info.get(d["pr"])
        bids, estates, _new = _pr_buildings(cx, i["fileSet"]) if i else ([], [], 0)
        created = _ts(d["createdAt"])
        cities = list(dict.fromkeys([cx.area[e]["cityId"] for e in estates] + [cx.bld[x]["cityId"] for x in bids]))
        if not cities:                    # an issue without a PR: the components the framework classified it into
            cities = list(dict.fromkeys(cx.city_of_component[c] for c in d.get("components") or []
                                        if c in cx.city_of_component))
        out.append({"id": str(d["id"]), "kind": d["kind"], "question": d["question"], "summary": d["summary"],
                    "options": d["options"], "recommendation": d["recommendation"], "createdAt": d["createdAt"],
                    "ageHours": round((cx.now - created) / 3600, 1) if created else None,
                    "prNumber": d["pr"], "prId": str(d["pr"]) if d["pr"] is not None else None,
                    "areaIds": estates, "buildingIds": bids[:SITE_BUILDINGS_MAX], "cityIds": cities,
                    "foreign": d["foreign"], "_snoozed": bool(d["snoozedAt"])})
    out.sort(key=lambda d: (d["createdAt"] or "", d["id"]))
    return out


# ------------------------------------------------------------------------------------------------------------- tour
def _tour(cx: Ctx, areas, sites, decisions, pr_info, ratings) -> list[dict]:
    muted = {sid for sid, (r, t) in ratings.items() if r == "noise" and cx.now - t < NOISE_DAYS * 86400}
    stops: list[dict] = []

    def add(stop) -> bool:
        if stop["id"] in muted or len(stops) >= TOUR_MAIN:
            return False
        r = ratings.get(stop["id"])
        stop["rating"] = r[0] if r else None
        for k in ("areaId", "buildingId", "flowId", "prId", "decisionId"):
            stop.setdefault(k, None)
        stops.append(stop)
        return True

    taken = 0
    for d in decisions:
        if taken >= 2:
            break
        if d["_snoozed"]:
            continue
        q = (d["question"] or d["summary"] or d["kind"]).strip().splitlines()[0] if (d["question"] or d["summary"]) \
            else d["kind"]
        i = pr_info.get(d["prNumber"])
        cost = f" PR kosztował już {usd(i['cost'])}." if i and i["cost"] else ""
        where = f"PR #{d['prNumber']} stoi" if d["prNumber"] else "agenci czekają"
        age = d["ageHours"] or 0
        if add({"id": f"decision:{d['id']}", "kind": "decision", "title": _cut(q, 140),
                "reason": f"Pytanie czeka od {num(round(age, 1))} h i bez Twojej odpowiedzi {where}.{cost}",
                "areaId": d["areaIds"][0] if d["areaIds"] else None,
                "buildingId": d["buildingIds"][0] if d["buildingIds"] else None,
                "prId": d["prId"], "decisionId": d["id"], "actions": ["open-decision", "look"]}):
            taken += 1

    trouble = []
    for s in sites:
        i = pr_info[s["number"]]
        age_h = (cx.now - (_ts(i["updatedAt"]) or cx.now)) / 3600
        stuck = s["status"] in ("ci-failing", "conflict") and age_h > 24
        if stuck or s["fixups"] >= 3:
            trouble.append((s["fixups"], age_h, s, stuck))
    for fx, age_h, s, stuck in sorted(trouble, key=lambda t: (-t[0], -t[1], t[2]["number"])):
        what = {"ci-failing": "CI nie przechodzi", "conflict": "PR ma konflikt"}.get(s["status"]) if stuck else None
        bits = [f"{what} od {num(round(age_h))} h"] if what else []
        if fx:
            bits.append(f"{fx} {plural(fx, 'poprawka', 'poprawki', 'poprawek')} za nami")
        if add({"id": f"site:{s['number']}", "kind": "agent-trouble", "title": f"PR #{s['number']}: agenci utknęli",
                "reason": _cap("; ".join(bits)) + f", koszt dotąd {usd(s['costUsd'])}.",
                "areaId": s["areaIds"][0] if s["areaIds"] else None,
                "buildingId": s["buildingIds"][0] if s["buildingIds"] else None, "prId": s["prId"],
                "actions": ["open-turn", "look"]}):
            break

    flows = [f for f in cx.w["flows"] if cx.flow_status(f) in ("flagged", "forbidden")]
    for f in sorted((f for f in flows if cx.flow_status(f) == "forbidden"), key=cx.flow_strength, reverse=True):
        if add({"id": f"flow:{f['id']}", "kind": "flow",
                "title": f"Zakazany przepływ {cx.area_label(f['fromAreaId'])} → {cx.area_label(f['toAreaId'])} nadal istnieje",
                "reason": f"{f['imports']} {plural(f['imports'], 'import łamie', 'importy łamią', 'importów łamie')} "
                          f"Twoją regułę; zleć refaktor osiedla, które importuje.",
                "areaId": f["fromAreaId"], "flowId": f["id"], "actions": ["order-refactor", "look"]}):
            break
    for f in sorted((f for f in flows if cx.flow_status(f) == "flagged"), key=cx.flow_strength, reverse=True):
        flags = ", ".join(FLAG_PL.get(x, x) for x in f["flags"])
        rev = f.get("reverse")
        back = f" (w drugą stronę {rev['imports']})" if rev and rev.get("imports") else ""
        if add({"id": f"flow:{f['id']}", "kind": "flow",
                "title": f"Przepływ {cx.area_label(f['fromAreaId'])} → {cx.area_label(f['toAreaId'])}: {flags}",
                "reason": f"{f['imports']} {plural(f['imports'], 'import', 'importy', 'importów')}{back}; zdecyduj raz, "
                          f"czy ten kierunek jest dozwolony, a pytanie nie wróci.",
                "areaId": f["fromAreaId"], "flowId": f["id"], "actions": ["allow-flow", "forbid-flow", "look"]}):
            break

    ranked = sorted(areas, key=lambda a: (-a["score"], cx.area_label(a["areaId"])))
    n = 0
    for a in ranked:
        if a["level"] == "critical" and n < 2 and add(_area_stop(cx, a, "critical-area")):
            n += 1
    for a in ranked:
        if a["level"] == "bad":
            add(_area_stop(cx, a, "critical-area"))

    changed_ok = sorted((a for a in areas if a["level"] == "ok" and (a["raw"]["changedLines"] or a["raw"]["prs"])),
                        key=lambda a: a["areaId"])
    changed_ok = [a for a in changed_ok if f"spot:{a['areaId']}" not in muted]
    if changed_ok:
        day = time.strftime("%Y-%m-%d", time.gmtime(cx.now))
        h = int(hashlib.sha1(f"{cx.project.key}:{day}".encode()).hexdigest(), 16)
        a = changed_ok[h % len(changed_ok)]
        r = a["raw"]
        stop = {"id": f"spot:{a['areaId']}", "kind": "spot-check", "title": f"Kontrola wyrywkowa: {cx.area_label(a['areaId'])}",
                "reason": f"Osiedle wygląda zdrowo (wynik {a['score']}), ale zmieniło się w ostatnich {cx.days} dniach "
                          f"({r['changedLines']} {plural(r['changedLines'], 'linia', 'linie', 'linii')}, {r['prs']} PR); "
                          f"sprawdź, czy zielone nie kłamie.",
                "areaId": a["areaId"], "buildingId": None, "flowId": None, "prId": a["prIds"][0] if a["prIds"] else None,
                "decisionId": None, "actions": ["look"]}
        rr = ratings.get(stop["id"])
        stop["rating"] = rr[0] if rr else None
        stops.append(stop)
    return stops


def _area_stop(cx: Ctx, a: dict, kind: str) -> dict:
    label = cx.area_label(a["areaId"])
    reason = a["reasons"][0] if a["reasons"] else f"Wynik {a['score']} na 100."
    if a["raw"]["costUsd"] and "koszt" not in reason:
        reason = reason.rstrip(".") + f"; agenci wydali tu {usd(a['raw']['costUsd'])}."
    lvl = "krytyczne" if a["level"] == "critical" else "złe"
    return {"id": f"area:{a['areaId']}", "kind": kind, "title": f"Osiedle {label}: {lvl} (wynik {a['score']})",
            "reason": reason, "areaId": a["areaId"], "actions": ["order-refactor", "look"]}


def _prs(n: int) -> str:
    return "1 PR" if n == 1 else f"{n} PR-ach"


def _cap(s: str) -> str:
    return s[:1].upper() + s[1:]


def _cut(s: str, n: int) -> str:
    return s if len(s) <= n else s[:n - 1].rstrip() + "…"


# ----------------------------------------------------------------------------------------------------------- totals
def _totals(cx: Ctx, pr_info) -> dict:
    if cx.fd is None:
        return {"costUsd": 0.0, "prs": 0, "fixups": 0, "failedWork": 0, "ownerDecisions": 0, "autoDecisions": 0,
                "medianDecisionHours": None}
    fd = cx.fd

    def inside(s):
        t = _ts(s)
        return t is not None and t >= cx.since

    fix = sum(1 for w in fd["work"] if w["kind"] == "fixup" and w["state"] == "done" and inside(w["updatedAt"]))
    failed = sum(1 for w in fd["work"] if w["state"] == "failed" and inside(w["updatedAt"]))
    owner = [d for d in fd["decisions"] if d["answeredBy"] == "owner" and inside(d["answeredAt"])]
    auto = sum(1 for d in fd["decisions"] if d["answeredBy"] == "auto" and inside(d["answeredAt"]))
    hours = [(_ts(d["answeredAt"]) - _ts(d["createdAt"])) / 3600 for d in owner if _ts(d["createdAt"])]
    return {"costUsd": round(fd["runCostWindow"], 2), "prs": sum(1 for i in pr_info.values() if i["inWindow"]),
            "fixups": fix, "failedWork": failed, "ownerDecisions": len(owner), "autoDecisions": auto,
            "medianDecisionHours": round(statistics.median(hours), 1) if hours else None}


# ----------------------------------------------------------------------------------------------------------- draft
def _import_lines(cx: Ctx, pairs: list[tuple[str, str]]) -> dict[tuple[str, str], int | None]:
    """Line of the import statement for each (importer path, imported path), when the analysis can tell."""
    files = cx.sc.files
    py = PyIndex([x for x in list(files) + list(cx.sc.tests) if x.endswith(".py")])
    roots = []
    for c in cx.project.components:
        if c.path:
            roots.append(c.path)
            if not c.path.endswith("/src"):
                roots.append(c.path + "/src")
    ts = TsIndex([x for x in list(files) + list(cx.sc.tests) if analysis.lang_of(x) == "ts"], roots, cx.sc.aliases)
    java = JavaIndex({**cx.sc.tests, **files}, cx.project)
    out = {}
    for a, b in pairs:
        facts = files.get(a) or {}
        line = None
        if "py" in facts:
            for imp in facts["py"].get("imports") or []:
                if any(t == b for t, _n in py.resolve(a, imp)):
                    line = imp.get("line")
                    break
        elif "ts" in facts:
            for imp in facts["ts"].get("imports") or []:
                if ts.resolve(a, imp["spec"]) == b:
                    line = imp.get("line")
                    break
        elif "java" in facts:
            line = next((imp["line"] for imp in facts["java"]["imports"] if b in java.imported(a, imp, facts["java"])), None)
        out[(a, b)] = line
    return out


def _problem_line(s: dict) -> str:
    """One clean line for a smell of the refactor draft (no title + detail repetition)."""
    kind, f = s["kind"], s.get("file")
    where = f"`{f}:{s['line']}`" if f and s.get("line") else f"`{f}`" if f else ""
    detail = (s.get("detail") or "").strip().rstrip(".")
    if kind == "complexity":
        fn = f" — funkcja `{s['function']}`" if s.get("function") else ""
        return f"{where}{fn}: złożoność cyklomatyczna {s['value']} (limit {s['limit']})"
    if kind == "size":
        return f"{where} — plik ma {s['value']} linii kodu (limit {s['limit']})"
    if kind == "tangle":
        if s["title"].startswith("Cykl"):
            names, _sep, closing = detail.partition(". Cykl zamykają importy pod prąd: ")
            line = s["title"] + ": " + names.split(": ", 1)[-1]
            return line + (f"; zamykają go importy pod prąd: {closing}" if closing else "")
        return f"{s['title']} (słabszy kierunek: {s['value']}×)"
    if kind == "cycle":
        return f"{where} — {s['title'][0].lower()}{s['title'][1:]}: {detail.split(': ', 1)[-1]}"
    if kind == "layer":
        return f"{where} — {detail[0].lower()}{detail[1:]}"
    return f"{where} — {detail or s['title']}"


def _draft(cx: Ctx, area_id: str, insights_by_area: dict) -> dict:
    area = cx.area[area_id]
    label = cx.area_label(area_id)
    sub = {x for x, ch in cx.idx.chain.items() if area_id in ch}
    in_area = {b["id"] for b in cx.w["buildings"] if b["areaId"] in sub}
    city = next((c for c in cx.w["cities"] if c["id"] == area["cityId"]), None)

    est = insights_by_area.get(area_id) or insights_by_area.get(cx.estate_of_area.get(area_id) or "")
    reasons = est["reasons"] if est else []

    problems = []
    for s in cx.w["smells"]:
        if not (in_area & set(s["buildingIds"]) or sub & set(s["areaIds"])):
            continue
        ratio = (s["value"] or 0) / s["limit"] if s.get("limit") else (s["value"] or 0)
        problems.append((s["severity"] != "bad", -ratio, s["file"] or "", s["line"] or 0, s))
    problems.sort(key=lambda p: p[:4])

    flows = []
    for f in cx.w["flows"]:
        st = cx.flow_status(f)
        if st not in ("flagged", "forbidden"):
            continue
        ends = cx.flow_ends.get(f["id"], set())
        if f["fromAreaId"] in sub or f["toAreaId"] in sub or ends & in_area:
            flows.append((st != "forbidden", -cx.flow_strength(f)[1], f["id"], f, st))
    flows.sort(key=lambda x: x[:3])
    pairs = []
    for *_k, f, _st in flows:
        prs = sorted(cx.flow_pairs.get(f["id"], []), key=lambda p: (p[0] not in in_area, cx.built.paths[p[0]],
                                                                     cx.built.paths[p[1]]))
        pairs += [(cx.built.paths[a], cx.built.paths[b]) for a, b in prs[:DRAFT_IMPORTS]]
    lines = _import_lines(cx, pairs)

    files: set[str] = set()
    md = [f"**Cel:** uporządkować osiedle `{label}`: rozbić to, co przekracza limity, i usunąć zależności, "
          f"które psują architekturę, bez zmiany zachowania.", "", "## Dlaczego teraz"]
    if est:
        md.append(f"Wynik osiedla {est['score']}/100 (poziom: {LEVEL_PL[est['level']]}).")
    md += [f"- {r}" for r in reasons] or ["- Osiedle nie ma jeszcze sygnałów z historii zmian; zlecenie dotyczy "
                                         "problemów widocznych w kodzie."]
    md += ["", "## Problemy (od najpoważniejszych)"]
    if problems:
        for k, (*_x, s) in enumerate(problems[:DRAFT_PROBLEMS], 1):
            md.append(f"{k}. {_problem_line(s)}")
            if s.get("file"):
                files.add(s["file"])
        if len(problems) > DRAFT_PROBLEMS:
            md.append(f"\noraz {len(problems) - DRAFT_PROBLEMS} {plural(len(problems) - DRAFT_PROBLEMS, 'inny problem', 'inne problemy', 'innych problemów')}.")
    else:
        md.append("Brak problemów wykrytych w kodzie.")
    if flows:
        md += ["", "## Przepływy do naprawy"]
        for *_k, f, st in flows:
            kind = "zakazany przez właściciela" if st == "forbidden" else ", ".join(FLAG_PL.get(x, x) for x in f["flags"])
            n = len(cx.flow_pairs.get(f["id"], []))
            md.append(f"### {cx.area_label(f['fromAreaId'])} → {cx.area_label(f['toAreaId'])} ({kind}, "
                      f"{n} {plural(n, 'import', 'importy', 'importów')})")
            prs = sorted(cx.flow_pairs.get(f["id"], []), key=lambda p: (p[0] not in in_area, cx.built.paths[p[0]],
                                                                         cx.built.paths[p[1]]))
            for a, b in prs[:DRAFT_IMPORTS]:
                pa, pb = cx.built.paths[a], cx.built.paths[b]
                ln = lines.get((pa, pb))
                md.append(f"- `{pa}{':' + str(ln) if ln else ''}` importuje `{pb}`")
                files.update((pa, pb))
            if len(prs) > DRAFT_IMPORTS:
                rest = len(prs) - DRAFT_IMPORTS
                md.append(f"- oraz {rest} {plural(rest, 'inny import', 'inne importy', 'innych importów')}")
    md += ["", "## Zakres", "- Bez zmiany zachowania.",
           "- Bez zmian poza osiedlem, chyba że wymaga tego usunięcie zależności.", "",
           "## Kryteria akceptacji"]
    kinds = {p[-1]["kind"] for p in problems}
    if "complexity" in kinds:
        md.append(f"- [ ] Żadna funkcja w osiedlu nie ma złożoności cyklomatycznej powyżej {CC_LIMIT}.")
    if "size" in kinds:
        md.append(f"- [ ] Żaden plik osiedla nie ma więcej niż {SIZE_LIMIT} linii kodu.")
    if "cycle" in kinds:
        md.append("- [ ] Cykle importów między plikami wymienione wyżej zniknęły.")
    if "tangle" in kinds:
        md.append("- [ ] Wzajemne zależności i cykle osiedli wymienione wyżej zniknęły.")
    if "layer" in kinds:
        md.append("- [ ] Pliki z endpointami nie zapisują encji bezpośrednio (zapis przez warstwę usług).")
    for *_k, f, st in flows:
        md.append(f"- [ ] Brak importów wymienionych wyżej z `{cx.area_label(f['fromAreaId'])}` do "
                  f"`{cx.area_label(f['toAreaId'])}`" + (" (reguła właściciela)." if st == "forbidden" else "."))
    md.append("- [ ] Wszystkie testy przechodzą.")
    return {"title": f"Refaktor osiedla {label}", "body": "\n".join(md) + "\n", "type": "improvement",
            "components": [city["name"]] if city else [], "areaId": area_id, "files": sorted(files)}


# ------------------------------------------------------------------------------------------------------- chronicle
def _area_outcome(o: dict) -> str:
    """Proportional: trouble from 2 trouble PRs, or 1 trouble PR among at most 2; rework when any rework/trouble."""
    prs = o["clean"] + o["rework"] + o["trouble"]
    if o["trouble"] >= 2 or (o["trouble"] >= 1 and prs <= 2):
        return "trouble"
    return "rework" if o["rework"] + o["trouble"] >= 1 else "clean"


def _pr_area_outcome(i: dict, given_back_here: bool, main_area: bool) -> str:
    """A PR's outcome as one of its areas sees it: PR-wide trouble is trouble only in the main area(s), else rework."""
    if given_back_here:
        return "trouble"
    oc = _outcome(i, False)
    return "rework" if oc == "trouble" and not main_area else oc


def _chronicle(cx: Ctx, weeks: int) -> dict:
    pr_info = _pr_info(cx)
    now = datetime.fromtimestamp(cx.now, timezone.utc)
    monday = (now - timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    starts = [monday - timedelta(weeks=weeks - 1 - k) for k in range(weeks)]
    first = starts[0].timestamp()
    out = [{"start": s.date().isoformat(), "prs": 0, "costUsd": 0.0, "fixups": 0, "failedWork": 0,
            "outcomes": {"clean": 0, "rework": 0, "trouble": 0}, "_areas": {}, "_b": [], "_top": []} for s in starts]
    for n, i in pr_info.items():
        t = _ts(i["closedAt"])
        if i["state"] != "MERGED" or t is None or t < first:
            continue
        wk = out[min(weeks - 1, int((t - first) // (7 * 86400)))]
        oc = _outcome(i)
        wk["prs"] += 1
        wk["outcomes"][oc] += 1
        wk["costUsd"] += i["cost"]
        wk["fixups"] += i["fixups"]
        wk["failedWork"] += i["failedWork"]
        back_in = {cx.estate_of_file(f) for f in i["reverted"]}
        top_files = max(i["estateFiles"].values(), default=0)
        for e, c in i["estateFiles"].items():
            a = wk["_areas"].setdefault(e, {"areaId": e, "files": 0, "prs": 0, "outcome": "clean",
                                                  "outcomes": {"clean": 0, "rework": 0, "trouble": 0}})
            a["files"] += c
            a["prs"] += 1
            a["outcomes"][_pr_area_outcome(i, e in back_in, c >= top_files)] += 1
        for f in sorted(i["fileSet"]):
            b = cx.built.by_path.get(f)
            if b and b not in wk["_b"]:
                wk["_b"].append(b)
        wk["_top"].append({"prId": str(n), "number": n, "title": i["title"], "costUsd": round(i["cost"], 2),
                           "fixups": i["fixups"], "outcome": oc})
    for wk in out:
        wk["costUsd"] = round(wk["costUsd"], 2)
        for a in wk["_areas"].values():
            a["outcome"] = _area_outcome(a["outcomes"])
        wk["areas"] = sorted(wk.pop("_areas").values(), key=lambda a: (-a["files"], a["areaId"]))
        wk["buildingIds"] = wk.pop("_b")[:CHRONICLE_BUILDINGS]
        wk["top"] = sorted(wk.pop("_top"), key=lambda p: (-p["costUsd"], p["number"]))[:CHRONICLE_TOP]
    return {"weeks": out}


__all__ = ["InsightsService", "OwnerError", "assign_levels", "budget", "percentiles", "select_estates", "site_status",
           ]
