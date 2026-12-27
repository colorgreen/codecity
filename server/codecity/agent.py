"""How the agent worked (docs/contract.md, "How the agent worked (observations in a turn)").

Observations are events with `source: "agent"` built from facts the framework already recorded (work, risks, costs) and
from the map (estates, flows, buildings). No model call. Everything is derived from the owner's-view context in
`insights.py` (`Ctx`, `_pr_info`, `_outcome`), so estates, outcomes and flow flags are the very same as there.

Interpretations of the contract (kept in one place):
- Baseline: the project's PRs with activity in the last 90 days (the `inWindow` rule of insights, days = 90). `scattered`
  needs 20 or more of them that touched at least one estate, `costly` 20 or more with a cost and changed lines; with
  fewer the kind is not emitted. The 90th percentile is the nearest rank (sorted[ceil(0.9 n) - 1]); a PR fires when its
  value is strictly above it.
- Estates of a PR: distinct ranked estates of its files (the framework's file list plus the files its work touched),
  the same figure as the baseline's. Cost per changed line = cost / (additions + deletions) of the PR.
- `lookalike`: files the PR ADDED (status `added` from git; a PR whose diff is unknown has none). A name stem is the
  file name without extension, split into words (separators and camelCase), lower-cased, with trailing noise words
  (`service`, `test`, ...) dropped, joined; `index` files and names made of noise only are skipped, as are stems shorter
  than 5 characters and generic names. A match is an existing building of the same kind (not `other`/`infra`), same city,
  same file extension, a different area, not added by this PR and not touched by a PR created after this one (it may
  not have existed yet when the PR was written).
- `flagged-flow`: a file of the change is the IMPORTING end of an import of a flow that is flagged (no rule) or
  forbidden today. For a flagged flow only files the PR ADDED count (new code wired into a bad dependency; counting every
  touched file flagged 40-60% of all PRs and drowned the rest); for a forbidden flow (the owner's own rule) any changed
  file does. Every such flow is named, one observation each (the evidence stays complete; the client shows the first
  FLOWS_SHOWN and folds the rest), worst first: forbidden, then by the worst flag (FLAG_RANK: cycle, mutual, upward,
  cross-city), then the most imports the change adds (the strongest flow without a plan).
- Order in `Turn.events`: after the review and smell events: bad before warn before info, then by kind order below.
"""
from __future__ import annotations

import math
import posixpath
import re
import statistics

from .insights import FLAG_PL, Ctx, _cap, _outcome, _ts, num, plural, usd
from .layout import short_hash
from .planchanges import flagged_pairs

BASELINE_DAYS = 90
MIN_BASELINE = 20
MIN_ESTATES = 4
MIN_COST_USD = 5.0
REWORK_FIXUPS, REWORK_FIXUPS_BAD = 3, 5
REWORK_FAILED, REWORK_FAILED_BAD = 2, 3
LOOKALIKE_MIN_STEM = 5
EVIDENCE_MAX = 12
FLOWS_SHOWN = 3            # the client shows this many flagged-flow observations and folds the rest (not a cap here)
FLAG_RANK = ("forbidden", "cycle", "mutual", "upward", "cross-city")   # worst first
LOOKALIKES_MAX = 5
KIND_ORDER = ("given-back", "tests-touched", "rework", "scattered", "lookalike", "costly", "flagged-flow")
SEV_ORDER = {"bad": 0, "warn": 1, "info": 2}

NOISE_WORDS = frozenset(("service", "services", "controller", "repository", "repo", "handler", "manager", "client",
                         "api", "router", "helper", "helpers", "util", "utils", "impl", "test", "tests", "spec", "base"))
GENERIC_STEMS = frozenset((
    "utils", "types", "index", "constants", "helpers", "config", "models", "schemas",
    "service", "services", "controller", "controllers", "router", "routers", "routes", "views", "handlers", "client",
    "api", "store", "stores", "base", "common", "shared", "errors", "exceptions", "logger", "logging", "database",
    "session", "dependencies", "settings", "security", "auth", "middleware", "tasks", "main", "layout", "layouts",
    "page", "pages", "hooks", "context", "provider", "providers", "setup", "conftest", "version", "enums",
    "interfaces", "exports", "global", "styles", "theme", "entities", "migrations", "serializers",
    "fixtures", "fixture", "mocks", "mock", "stories", "strings", "labels", "messages", "data"))
SKIP_NAMES = frozenset(("index", "__init__", "__main__", "mod"))
_WORD = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+")
LOOKALIKE_SKIP_KINDS = frozenset(("other", "infra"))


# -------------------------------------------------------------------------------------------------- pure helpers
def p90(values: list[float]) -> float | None:
    """90th percentile by nearest rank; None for an empty list."""
    if not values:
        return None
    s = sorted(values)
    return s[max(0, math.ceil(0.9 * len(s)) - 1)]


def name_stem(path: str) -> str | None:
    """Comparable stem of a file name for `lookalike`, or None when the file must not be compared at all."""
    base = posixpath.basename(path)
    name = base.rsplit(".", 1)[0] if "." in base else base
    if name.lower() in SKIP_NAMES or not name:
        return None
    words = [w.lower() for w in _WORD.findall(name)]
    while len(words) > 1 and words[-1] in NOISE_WORDS:
        words.pop()
    if not words or (len(words) == 1 and words[0] in NOISE_WORDS):
        return None                                   # nothing but noise: `service.py`, `utils.ts`
    stem = "".join(words)
    if len(stem) < LOOKALIKE_MIN_STEM or stem in GENERIC_STEMS:
        return None
    return stem


def rework_severity(fixups: int, failed: int) -> str | None:
    if fixups >= REWORK_FIXUPS_BAD or failed >= REWORK_FAILED_BAD:
        return "bad"
    if fixups >= REWORK_FIXUPS or failed >= REWORK_FAILED:
        return "warn"
    return None


def is_scattered(estates: int, baseline_estates: list[int]) -> bool:
    if estates < MIN_ESTATES or len(baseline_estates) < MIN_BASELINE:
        return False
    return estates > p90(baseline_estates)


def is_costly(cost: float, cost_per_line: float | None, baseline_cpl: list[float]) -> bool:
    if cost < MIN_COST_USD or cost_per_line is None or len(baseline_cpl) < MIN_BASELINE:
        return False
    return cost_per_line > p90(baseline_cpl)


def _count(n: int, one: str, few: str, many: str) -> str:
    return f"{n} {plural(n, one, few, many)}"


def flag_rank(flags) -> int:
    """Rank of the worst flag of a flow or dependency (FLAG_RANK; unknown flags after the known ones)."""
    return min((FLAG_RANK.index(x) if x in FLAG_RANK else len(FLAG_RANK) for x in flags), default=len(FLAG_RANK) + 1)


def _more(files: list[str], cap: int = 3) -> str:
    shown = ", ".join(f"`{f}`" for f in files[:cap])
    return shown + (f" i {len(files) - cap} więcej" if len(files) > cap else "")


# ----------------------------------------------------------------------------------------------------------- view
class AgentView:
    """Baselines of one project plus the observation rules; built from an insights context with a 90-day window."""

    def __init__(self, cx: Ctx, pr_info: dict[int, dict]):
        self.cx, self.info = cx, pr_info
        self.est_base: list[int] = []
        self.cpl_base: list[float] = []
        self.window_prs = 0
        for i in pr_info.values():
            if not i["inWindow"]:
                continue
            self.window_prs += 1
            if i["estateFiles"]:
                self.est_base.append(len(i["estateFiles"]))
            cpl = _cost_per_line(i)
            if cpl is not None and i["cost"] > 0:
                self.cpl_base.append(cpl)
        self.median_estates = float(statistics.median(self.est_base)) if self.est_base else 0.0
        self._p90_est = p90(self.est_base)
        self._p90_cpl = p90(self.cpl_base)
        self._stems: dict[tuple, list[dict]] | None = None
        self._last_touch: dict[str, float] | None = None

    # -- per PR figures --------------------------------------------------------------------------------------------
    def summary(self, number: int) -> dict | None:
        i = self.info.get(number)
        if i is None:
            return None
        return {"outcome": _outcome(i), "costUsd": round(i["cost"], 2), "fixups": i["fixups"],
                "failedWork": i["failedWork"], "givenBack": len(i["reverted"]), "estates": len(i["estateFiles"])}

    def agent(self, number: int, observations: list[dict]) -> dict | None:
        s = self.summary(number)
        if s is None:
            return None
        s.update(medianEstates=round(self.median_estates, 1), baselinePrs=self.window_prs,
                 observations=len(observations))
        return s

    def pr_fields(self, number: int, observations: int) -> dict:
        s = self.summary(number)
        if s is None:
            return {"outcome": None, "costUsd": None, "fixups": None, "observations": observations}
        return {"outcome": s["outcome"], "costUsd": s["costUsd"], "fixups": s["fixups"], "observations": observations}

    # -- observations ----------------------------------------------------------------------------------------------
    def observations(self, number: int, changes, plan: dict | None = None) -> list[dict]:
        """`changes`: the PR's gitrepo.Change list (or anything with .path and .status); `plan`: the turn's
        `PlanChanges`, when computed (`flagged-flow` then follows its flagged dependencies)."""
        i = self.info.get(number)
        if i is None:
            return []
        out: list[dict] = []
        out += self._given_back(number, i)
        out += self._tests_touched(number, i)
        out += self._rework(number, i)
        out += self._scattered(number, i)
        out += self._lookalike(number, i, changes)
        out += self._costly(number, i)
        out += self._flagged_flow(number, changes, plan)
        out.sort(key=lambda e: (SEV_ORDER[e["severity"]], KIND_ORDER.index(e["kind"])))
        return out

    def _event(self, number, kind, severity, title, detail, files, evidence, key="") -> dict:
        built = self.cx.built
        path = files[0] if files else None
        bid = built.by_path.get(path) if path else None
        city = built.details[bid]["cityId"] if bid else built.city_of_file.get(path) if path else None
        return {"id": f"ag-{number}-{kind}" + (f"-{key}" if key else ""), "source": "agent", "kind": kind,
                "severity": severity, "title": title, "detail": detail, "fix": "", "file": path, "line": None,
                "buildingId": bid, "cityId": city,
                "shapeIds": list(built.shapes_by_file.get(path, [])) if path else [], "verdict": None,
                "evidence": "\n".join(evidence[:EVIDENCE_MAX]) if evidence else None}

    def _given_back(self, number, i) -> list[dict]:
        files = sorted(i["reverted"])
        if not files:
            return []
        n = len(files)
        return [self._event(
            number, "given-back", "bad",
            f"Agent oddał {_count(n, 'plik', 'pliki', 'plików')}, {'którego' if n == 1 else 'których'} nie wolno było zmieniać",
            f"Agent zmienił {_count(n, 'plik', 'pliki', 'plików')} spoza swojego zakresu i musiał je oddać: "
            f"{_more(files)}.", files, files)]

    def _tests_touched(self, number, i) -> list[dict]:
        rs = [r for r in i["risks"] if r["kind"] in ("test_deleted", "test_change")]
        if not rs:
            return []
        deleted = [r for r in rs if r["kind"] == "test_deleted"]
        files = sorted({f for r in rs for f in r["files"]})
        what = "usunął" if deleted else "osłabił"
        evidence = [f"{r['kind']} {r['ts'] or ''}".rstrip() + (": " + ", ".join(r["files"]) if r["files"] else "")
                    for r in rs]
        return [self._event(
            number, "tests-touched", "bad" if deleted else "warn",
            f"Agent {what} testy",
            f"Rejestr ryzyka zapisał {_count(len(rs), 'zdarzenie', 'zdarzenia', 'zdarzeń')} o testach "
            f"({len(deleted)} usunięć, {len(rs) - len(deleted)} zmian)" + (f": {_more(files)}." if files else "."),
            files, evidence)]

    def _rework(self, number, i) -> list[dict]:
        sev = rework_severity(i["fixups"], i["failedWork"])
        if not sev:
            return []
        return [self._event(
            number, "rework", sev, "Agenci poprawiali ten PR wielokrotnie",
            f"{_count(i['fixups'], 'poprawka', 'poprawki', 'poprawek')} i "
            f"{_count(i['failedWork'], 'nieudane zadanie', 'nieudane zadania', 'nieudanych zadań')} "
            f"(próg: {REWORK_FIXUPS} poprawki albo {REWORK_FAILED} nieudane zadania).", [],
            [f"fixups: {i['fixups']}", f"failed work: {i['failedWork']}"])]

    def _scattered(self, number, i) -> list[dict]:
        n = len(i["estateFiles"])
        if not is_scattered(n, self.est_base):
            return []
        cx = self.cx
        names = sorted((cx.area_label(e) for e in i["estateFiles"]))
        return [self._event(
            number, "scattered", "warn", f"Zmiana rozrzucona po {n} osiedlach",
            f"PR dotknął {n} osiedli; mediana projektu to {num(self.median_estates)}, a więcej niż "
            f"{num(self._p90_est)} (90. percentyl z {len(self.est_base)} PR z {BASELINE_DAYS} dni) dotyka tylko "
            f"co dziesiąty PR: {_more(names, 5)}.", [], names)]

    def _costly(self, number, i) -> list[dict]:
        cpl = _cost_per_line(i)
        if not is_costly(i["cost"], cpl, self.cpl_base):
            return []
        lines = (i["additions"] or 0) + (i["deletions"] or 0)
        return [self._event(
            number, "costly", "info", "Drogi PR jak na rozmiar zmiany",
            f"Koszt {usd(i['cost'])} na {lines} zmienionych linii ({usd(cpl)} na linię); 90. percentyl projektu to "
            f"{usd(self._p90_cpl)} na linię (z {len(self.cpl_base)} PR z {BASELINE_DAYS} dni).", [],
            [f"cost: {usd(i['cost'])}", f"changed lines: {lines}"])]

    # -- map based -------------------------------------------------------------------------------------------------
    def _lookalike(self, number, i, changes) -> list[dict]:
        cx = self.cx
        added = {c.path for c in changes if c.status == "added"}
        if not added:
            return []
        stems = self._stem_index()
        last = self._touched_after()
        created = _ts(i["createdAt"]) or 0
        out = []
        for path in sorted(added):
            bid = cx.built.by_path.get(path)
            stem = name_stem(path)
            if not bid or not stem:
                continue
            b = cx.bld[bid]
            if b["kind"] in LOOKALIKE_SKIP_KINDS:
                continue
            ext = posixpath.splitext(path)[1].lower()
            twins = [o for o in stems.get((stem, b["kind"], b["cityId"], ext), [])
                     if o["areaId"] != b["areaId"] and o["path"] not in added
                     and last.get(o["path"], 0) <= created]
            if not twins:
                continue
            twins.sort(key=lambda o: o["path"])
            other = twins[0]
            evidence = [path] + [o["path"] for o in twins[:3]]
            out.append(self._event(
                number, "lookalike", "warn", f"Nowy plik `{posixpath.basename(path)}` ma bliźniaka w innym osiedlu",
                f"PR dodał `{path}` (osiedle {cx.area_label(b['areaId'])}), a w osiedlu "
                f"{cx.area_label(other['areaId'])} już stoi `{other['path']}` o tej samej nazwie i roli "
                f"({b['kind']})" + (f"; podobnych plików jest {len(twins)}." if len(twins) > 1 else "."),
                [path], evidence, key=short_hash(path)))
            if len(out) >= LOOKALIKES_MAX:
                break
        return out

    def _flagged_flow(self, number, changes, plan=None) -> list[dict]:
        cx = self.cx
        deps = flagged_pairs(plan)
        if deps is not None:
            return self._flagged_plan(number, deps)
        status = {c.path: c.status for c in changes if c.status != "deleted"}
        bids = {cx.built.by_path[p]: p for p in sorted(status) if p in cx.built.by_path}
        if not bids:
            return []
        hits = []
        for f in cx.w["flows"]:
            st = cx.flow_status(f)
            if st not in ("flagged", "forbidden"):
                continue
            importers = {a for a, _b in cx.flow_pairs.get(f["id"], ())}
            mine = sorted(bids[b] for b in importers if b in bids and
                          (st == "forbidden" or status[bids[b]] == "added"))
            if mine:
                hits.append((st != "forbidden", f, st, mine))
        hits.sort(key=lambda h: (h[0], flag_rank(h[1]["flags"]), _neg(cx.flow_strength(h[1]))))
        out = []
        for _first, f, st, mine in hits:
            flags = ", ".join(FLAG_PL.get(x, x) for x in f["flags"])
            arrow = f"{cx.area_label(f['fromAreaId'])} → {cx.area_label(f['toAreaId'])}"
            what = "zakazanym przez Ciebie" if st == "forbidden" else f"podejrzanym ({flags})"
            is_ = "zakazany przez Ciebie" if st == "forbidden" else f"podejrzany ({flags})"
            out.append(self._event(
                number, "flagged-flow", "bad" if st == "forbidden" else "warn", f"Zmiana w {what} przepływie",
                f"{'Nowe pliki' if st == 'flagged' else 'Pliki'} zmiany importują w przepływie {arrow}, który dziś jest "
                f"{is_} ({_count(f['imports'], 'import', 'importy', 'importów')}): {_more(mine)}.",
                mine, [f"flow {arrow}" + (f" ({flags})" if flags else "")] + mine, key=f["id"]))
        return out

    def _flagged_plan(self, number, deps) -> list[dict]:
        """`flagged-flow` from the turn's plan: the flagged dependencies the PR adds imports to (the same pairs)."""
        cx = self.cx

        def label(aid, cid):
            return cx.area_label(aid) if aid else (cid or "?").removeprefix("c-")

        deps = sorted(deps, key=lambda d: (flag_rank(d["flags"]), -(d["importsAfter"] - d["importsBefore"]),
                                           d["fromAreaId"] or d["fromCityId"] or "", d["toAreaId"] or d["toCityId"] or ""))
        out = []
        for d in deps:
            forbidden = "forbidden" in d["flags"]
            flags = ", ".join(FLAG_PL.get(x, x) for x in d["flags"] if x != "forbidden")
            arrow = f"{label(d['fromAreaId'], d['fromCityId'])} → {label(d['toAreaId'], d['toCityId'])}"
            what = "zakazanym przez Ciebie" if forbidden else f"podejrzanym ({flags})"
            is_ = "zakazany przez Ciebie" if forbidden else f"podejrzany ({flags})"
            if forbidden and flags:
                is_ += f" i podejrzany ({flags})"
            mine = list(dict.fromkeys(x["from"] for x in d["examples"]))
            n = d["importsAfter"] - d["importsBefore"]
            new = "nowym " if d["status"] == "added" else ""
            out.append(self._event(
                number, "flagged-flow", "bad" if forbidden else "warn", f"Zmiana w {what} przepływie",
                f"Zmiana dodaje {_count(n, 'import', 'importy', 'importów')} w {new}przepływie {arrow}, który po niej "
                f"jest {is_} ({_count(d['importsAfter'], 'import', 'importy', 'importów')}): {_more(mine)}.",
                mine, [f"flow {arrow}" + (f" ({flags})" if flags else "")] + mine,
                key=d["flowId"] or short_hash(f"{d['fromAreaId'] or d['fromCityId']}>{d['toAreaId'] or d['toCityId']}")))
        return out

    # -- indexes ---------------------------------------------------------------------------------------------------
    def _stem_index(self) -> dict[tuple, list[dict]]:
        if self._stems is None:
            idx: dict[tuple, list[dict]] = {}
            for b in self.cx.w["buildings"]:
                stem = name_stem(b["path"])
                if stem and b["kind"] not in LOOKALIKE_SKIP_KINDS:
                    idx.setdefault((stem, b["kind"], b["cityId"], posixpath.splitext(b["path"])[1].lower()),
                                   []).append(b)
            self._stems = idx
        return self._stems

    def _touched_after(self) -> dict[str, float]:
        """Path -> creation time of the newest PR that touched it (a file touched by a later PR may be that PR's own)."""
        if self._last_touch is None:
            last: dict[str, float] = {}
            for i in self.info.values():
                t = _ts(i["createdAt"]) or 0
                for f in i["fileSet"]:
                    if t > last.get(f, 0):
                        last[f] = t
            self._last_touch = last
        return self._last_touch


def _neg(t: tuple) -> tuple:
    return tuple(-x if isinstance(x, (int, float)) else x for x in t[:3]) + t[3:]


def _cost_per_line(i: dict) -> float | None:
    lines = (i.get("additions") or 0) + (i.get("deletions") or 0)
    if lines <= 0 or not i["cost"]:
        return None
    return i["cost"] / lines
