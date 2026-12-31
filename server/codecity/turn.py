"""The turn: construction steps, events, budget, decisions and phase of one pull request (rules in docs/contract.md)."""
from __future__ import annotations

import re
import threading

from . import planchanges, refactor, scenarios
from .insights import InsightsService
from .sites import plan_sites
from .gitrepo import Change, GitError, GitRepo
from .multirepo import open_repo
from .world import BuiltWorld, is_test_path

SIDES_KEPT = 2             # PRs whose two semantic passes (base and head) stay in memory
PHASES = ("build", "inspect", "result", "accepted")
ACTIONS = ("fix", "defer", "accept")
TROUBLE_RANK = {"trouble": 0, "rework": 1, "clean": 2}
LAYERS = ("data", "logic", "api", "ui", "tests", "other")
STEP_TITLES = {"data": "Fundamenty: dane i modele", "logic": "Mury: logika", "api": "Bramy: API",
               "ui": "Kramy: interfejs", "tests": "Inspekcja: testy", "other": "Reszta: konfiguracja i dokumenty"}
_KIND_RULES = (
    ("security", r"secur|bezpiecz|xss|csrf|inject|wstrzyk|token|secret|sekret|auth|uprawnie|permission|leak|wyciek"),
    ("tests", r"\btest|pokryci|coverage"),
    ("docs", r"\bdoc|readme|komentarz|comment|opis"),
    ("architecture", r"architekt|warstw|layer|coupling|zależn|depend|cykl|cycle|moduł|module"),
    ("smell", r"złożon|complex|duplik|duplicat|refaktor|refactor|nazw|naming|czytel|readab"),
)
_LAYER_OF_KIND = {
    "repository": "data",
    **dict.fromkeys(("service", "job", "integration", "security", "util", "config", "entry"), "logic"),
    "controller": "api",
    **dict.fromkeys(("page", "component", "layout", "hook", "store", "client"), "ui"),
}
_DATA_PATH = re.compile(r"(^|/)(models?|entities|migrations?|alembic|schema|schemas|db|database)(/|\.py$|$)|"
                        r"\.sql$", re.I)
_API_PATH = re.compile(r"(^|/)(api|routes|routers|endpoints|views|controllers)(/|$)|_api\.py$", re.I)


class TurnError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def classify_kind(text: str) -> str:
    t = (text or "").lower()
    for kind, rx in _KIND_RULES:
        if re.search(rx, t):
            return kind
    return "bug"


def map_severity(value) -> str:
    from .friday import SEVERITY
    return SEVERITY.get(str(value or "").lower(), "warn")


class TurnService:
    def __init__(self, conf, store, worlds, friday_db=None):
        self.conf = conf
        self.store = store
        self.worlds = worlds
        self.friday = friday_db
        self.owner = InsightsService(store, worlds, friday_db, self.has_friday)   # the app shares its own (cache)
        self._changes: dict[tuple, list[Change]] = {}
        self._pr_commits: dict[tuple, dict[int, str]] = {}
        self._plans: dict[tuple, dict | str] = {}         # diff inputs of a friday PR, or the note why there are none
        self._sides: dict[tuple, tuple] = {}              # semantic passes of both ends of the latest PRs (SIDES_KEPT)
        self._lock = threading.Lock()
        self._lock_sides = threading.Lock()
        self.afters = refactor.AfterWorlds(store)          # towns after refactor proposals (in memory)

    def forget(self, project_key: str, keep_sha: str | None = None) -> None:
        """Drop the cached diffs, plans, PR commits, semantic passes and after-worlds of a project that were made on
        another scanned commit than `keep_sha` (None: all of them): a new world or newly fetched commits."""
        def keep(k):
            return k[0] != project_key or (keep_sha is not None and k[-1] == keep_sha)
        self._changes = {k: v for k, v in list(self._changes.items()) if keep(k)}
        self._plans = {k: v for k, v in list(self._plans.items()) if keep(k)}
        self._pr_commits = {k: v for k, v in list(self._pr_commits.items()) if keep(k)}
        with self._lock_sides:
            self._sides = {k: v for k, v in self._sides.items() if keep(k)}
        self.afters.forget(project_key)

    # -- pr list ----------------------------------------------------------------------------------------------------
    def has_friday(self, project) -> bool:
        return bool(self.friday and project.friday_repo and self.friday.available())

    def pr_summaries(self, project, limit: int = 50, with_findings: bool = False, sort: str | None = None,
                     only_open: bool = False) -> list[dict]:
        out = []
        raws: dict[str, dict] = {}
        if self.has_friday(project):
            view = self.owner.agent_view(project)
            for pr in self.friday.prs(project.friday_repo):
                s = _summary_friday(pr)
                if view:
                    s.update(view.pr_fields(pr["number"], 0))
                raws[s["id"]] = pr
                out.append(s)
        for s in scenarios.load(self.conf.scenarios_dir, project.key):
            out.append(_summary_scenario(s))
        if only_open:
            out = [p for p in out if (p.get("state") or "").upper() == "OPEN"]
        if with_findings:
            out = [p for p in out if p["findings"]]
        out.sort(key=lambda p: (p.get("updatedAt") or ""), reverse=True)
        if sort == "trouble":       # stable: newest first inside each outcome
            out.sort(key=lambda p: TROUBLE_RANK.get(p.get("outcome"), len(TROUBLE_RANK)))
        out = out[:limit]
        if raws:                    # observations only for the PRs that are returned (they need the diff)
            view = self.owner.agent_view(project)
            git = open_repo(project)
            built, sc, _ = self.worlds.get(project)
            sha = sc.sha
            for p in out:
                raw = raws.get(p["id"])
                if view and raw:      # the plan only when a turn already computed it (else the file heuristic)
                    ch = self._friday_changes(project, git, sha, raw)
                    pl = self.plan_of(project, git, sc, built, raw, ch, cached_only=True)
                    p["observations"] = len(view.observations(raw["number"], ch, pl))
        return out

    def pr_count(self, project) -> int:
        n = len(scenarios.load(self.conf.scenarios_dir, project.key))
        if self.has_friday(project):
            n += self.friday.pr_count(project.friday_repo)
        return n

    # -- turn -------------------------------------------------------------------------------------------------------
    def turn(self, project, pr_id: str) -> dict:
        built, sc, _ = self.worlds.get(project)
        git = open_repo(project)
        if pr_id.startswith("s-"):
            s = scenarios.find(self.conf.scenarios_dir, project.key, pr_id)
            if s is None:
                raise TurnError(404, "not_found", f"Nie ma scenariusza {pr_id}.")
            rf = self._refactor(s, sc)
            pr = _summary_scenario(s)
            pr.update(headSha=s["pr"].get("headSha"), baseRef=s["pr"].get("baseRef"))
            review = None
            steps = self._scenario_steps(s, built, project, rf)
            plan_sites(steps, built, project)
            events = [self._scenario_event(e, built) for e in s["events"]]
            # a hypothetical PR has exactly the events its author wrote: no smell events are mixed in
            agent = None
            if rf is not None:                    # the town after a refactor proposal: the plan is the difference
                after = self._after(project, built, sc, rf)
                plan = refactor.plan(built, after, project, rf, self.store.flow_rules(project.key),
                                     _site_kinds(steps))
                extra = {"after": True, "contexts": refactor.contexts(built.world, after.world)}
            else:
                plan = planchanges.plan(built, project, s.get("plan") or {}, self.store.flow_rules(project.key),
                                        "scenario", None, _site_kinds(steps))
                extra = {"after": False, "contexts": []}
        else:
            agent = None
            extra = {"after": False, "contexts": []}
            if not pr_id.isdigit() or not self.has_friday(project):
                raise TurnError(404, "not_found", f"Nie ma PR-a {pr_id}.")
            raw = self.friday.pr(project.friday_repo, int(pr_id))
            if raw is None:
                raise TurnError(404, "not_found", f"Nie ma PR-a #{pr_id} w bazie Friday.")
            pr = _summary_friday(raw)
            pr.update(headSha=raw.get("headSha"), baseRef=raw.get("baseRef"))
            rv = raw.get("review")
            review = {k: rv[k] for k in ("id", "createdAt", "verdict", "summary", "headSha")} if rv else None
            changes = self._friday_changes(project, git, sc.sha, raw)
            steps = build_steps(changes, built, project)
            plan_sites(steps, built, project)
            plan = self.plan_of(project, git, sc, built, raw, changes, _site_kinds(steps))
            events = []
            if rv:
                for i, f in enumerate(rv["findings"]):
                    events.append(self._review_event(rv, i, f, built))
            events += self._codemap_events(project, raw, built)
            changed_ids = {c["buildingId"] for st in steps for c in st["changes"]
                           if c["buildingId"] and c["status"] != "deleted"}
            changed_paths = {c["path"] for st in steps for c in st["changes"] if c["status"] != "deleted"}
            events += self._smell_events(built, changed_ids, set(), changed_paths=changed_paths)
            view = self.owner.agent_view(project)
            if view:
                obs = view.observations(raw["number"], changes, plan)
                events += obs
                agent = view.agent(raw["number"], obs)
                pr.update(view.pr_fields(raw["number"], len(obs)))
        avg = self.friday.avg_fixup_cost(project.friday_repo) if self.has_friday(project) else None
        return self._with_state(project, pr_id, {"pr": pr, "review": review, "steps": steps, "events": events,
                                                 "budget": {"crews": self.conf.crews, "avgFixupUsd": avg},
                                                 "agent": agent, "plan": plan, **extra})

    # -- the town after a pull request ----------------------------------------------------------------------------
    @staticmethod
    def _refactor(s: dict, sc) -> "refactor.Refactor | None":
        """The scenario's refactor proposal, checked against the scan (TurnError 4xx with a Polish message)."""
        if s.get("refactor") is None:
            return None
        try:
            rf = refactor.parse(s["refactor"])
            refactor.validate(rf, sc)
        except refactor.RefactorError as e:
            raise TurnError(e.status, e.code, f"Scenariusz {s['pr']['id']}: {e.message}") from None
        return rf

    def _after(self, project, built: BuiltWorld, sc, rf) -> BuiltWorld:
        try:
            return self.afters.get(project, built, sc, rf)
        except refactor.RefactorError as e:
            raise TurnError(e.status, e.code, e.message) from None

    def after_world(self, project, pr_id: str) -> BuiltWorld:
        """`GET .../prs/{prId}/world`: the town after the PR (404 `no_after_world` when the turn has none)."""
        built, sc, _ = self.worlds.get(project)
        s = scenarios.find(self.conf.scenarios_dir, project.key, pr_id) if pr_id.startswith("s-") else None
        if s is None or s.get("refactor") is None:
            if s is None and pr_id.startswith("s-"):
                raise TurnError(404, "not_found", f"Nie ma scenariusza {pr_id}.")
            raise TurnError(404, "no_after_world", "Ten PR nie ma miasta po zmianie (to nie jest propozycja "
                                                   "refaktoru).")
        return self._after(project, built, sc, self._refactor(s, sc))

    def _with_state(self, project, pr_id, t: dict) -> dict:
        ids = {e["id"] for e in t["events"] if not _observation(e)}
        decisions = {k: v for k, v in self.store.decisions(project.key, pr_id).items() if k in ids}
        t["decisions"] = decisions
        t["phase"] = self.store.phase(project.key, pr_id)
        vals = list(decisions.values())
        open_n = sum(1 for e in t["events"] if _needs_decision(e) and e["id"] not in decisions)
        t["summary"] = {"fixed": vals.count("fix"), "deferred": vals.count("defer"), "accepted": vals.count("accept"),
                        "open": open_n, "crewsUsed": vals.count("fix")}
        return t

    def decide(self, project, pr_id: str, event_id, action) -> dict:
        if not isinstance(event_id, str) or not event_id:
            raise TurnError(400, "bad_request", "Brak eventId.")
        if action is not None and action not in ACTIONS:
            raise TurnError(400, "bad_action", "action musi być jednym z: fix, defer, accept albo null.")
        with self._lock:
            t = self.turn(project, pr_id)
            found = next((e for e in t["events"] if e["id"] == event_id), None)
            if found is None:
                raise TurnError(404, "unknown_event", f"Nie ma zdarzenia {event_id} w tej turze.")
            if _observation(found):
                raise TurnError(400, "not_decidable", "Obserwacje o pracy agenta nie wymagają decyzji.")
            if t["phase"] not in ("build", "inspect"):
                raise TurnError(409, "phase_locked", "Decyzje można zmieniać tylko w fazie budowy i inspekcji.")
            if action == "fix":
                used = sum(1 for k, v in t["decisions"].items() if v == "fix" and k != event_id)
                if used >= t["budget"]["crews"]:
                    raise TurnError(409, "crew_limit",
                                    f"Wszystkie ekipy ({t['budget']['crews']}) są już zajęte.")
            self.store.set_decision(project.key, pr_id, event_id, action)
            return self.turn(project, pr_id)

    def set_phase(self, project, pr_id: str, phase) -> dict:
        if phase not in PHASES:
            raise TurnError(400, "bad_phase", "phase musi być jednym z: " + ", ".join(PHASES) + ".")
        with self._lock:
            t = self.turn(project, pr_id)
            cur = PHASES.index(t["phase"])
            new = PHASES.index(phase)
            if new == cur:
                return t
            if new != cur + 1:
                raise TurnError(409, "phase_order",
                                f"Z fazy {t['phase']} można przejść tylko do {PHASES[cur + 1] if cur + 1 < len(PHASES) else '-'}"
                                " (cofnięcie: reset).")
            if phase == "result":
                missing = [e["id"] for e in t["events"] if _needs_decision(e) and e["id"] not in t["decisions"]]
                if missing:
                    raise TurnError(409, "undecided", f"Brak decyzji dla {len(missing)} zdarzeń.")
            self.store.set_phase(project.key, pr_id, phase)
            return self.turn(project, pr_id)

    def reset(self, project, pr_id: str) -> dict:
        with self._lock:
            self.turn(project, pr_id)        # 404 for unknown PRs
            self.store.reset_turn(project.key, pr_id)
            return self.turn(project, pr_id)

    # -- changes ----------------------------------------------------------------------------------------------------
    def _commits(self, project, git: GitRepo, ref_sha: str, pr: dict) -> tuple[str, str] | None:
        def pr_commits():
            ck = (project.key, ref_sha)
            if ck not in self._pr_commits:
                self._pr_commits[ck] = git.pr_commits(ref_sha)
            return self._pr_commits[ck]
        return planchanges.commits(git, ref_sha, pr, pr_commits)

    def plan_of(self, project, git: GitRepo, sc, built: BuiltWorld, pr: dict, changes: list[Change],
                kinds: dict[str, str] | None = None, cached_only: bool = False) -> dict | None:
        """`Turn.plan` of a friday PR. The diff of the two commits is cached per (PR, head sha, scanned ref); the plan
        is assembled from it each time (flow rules may change). None when `cached_only` and nothing is cached."""
        key = (project.key, pr["number"], pr.get("headSha"), sc.sha)
        if key not in self._plans:
            if cached_only:
                return None
            bh = self._commits(project, git, sc.sha, pr)
            if bh is None or not changes or any(c.status == "unknown" for c in changes):
                got = planchanges.NOTE_NO_COMMITS if bh is None else planchanges.NOTE_NO_FILES
            else:
                try:
                    got = planchanges.diff_inputs(project, self.store, git, bh[0], bh[1], changes, sc,
                                                  self.sides_of(project, git, sc, bh, changes))
                except GitError:
                    got = planchanges.NOTE_NO_COMMITS
            self._plans[key] = got
        got = self._plans[key]
        if isinstance(got, str):
            return planchanges.empty("unavailable", got)
        return planchanges.plan(built, project, got, self.store.flow_rules(project.key), "diff", None, kinds)

    def sides_of(self, project, git: GitRepo, sc, bh: tuple[str, str], changes: list[Change]) -> tuple:
        """Both ends of a friday PR (`planchanges.sides`), kept in memory for the SIDES_KEPT latest PRs: the plan and
        the change cards of one turn share them. GitError passes through."""
        key = (project.key, bh[0], bh[1], sc.sha)
        with self._lock_sides:
            got = self._sides.pop(key, None)
            if got is not None:
                self._sides[key] = got                    # most recently used last
                return got
        got = planchanges.sides(project, self.store, git, bh[0], bh[1], changes, sc)
        with self._lock_sides:
            self._sides[key] = got
            while len(self._sides) > SIDES_KEPT:
                self._sides.pop(next(iter(self._sides)))
        return got

    def _friday_changes(self, project, git: GitRepo, ref_sha: str, pr: dict) -> list[Change]:
        key = (project.key, pr["number"], pr.get("headSha"), ref_sha)
        if key in self._changes:
            return self._changes[key]
        changes = None
        try:
            bh = self._commits(project, git, ref_sha, pr)
            if bh is not None:
                changes = git.diff(*bh)
        except GitError:
            changes = None
        if changes is None:
            changes = [Change(p, "unknown", None, None) for p in pr.get("fileList") or []]
        self._changes[key] = changes
        return changes

    def _scenario_steps(self, s: dict, built: BuiltWorld, project, rf=None) -> list[dict]:
        if isinstance(s.get("steps"), list):
            steps = []
            for i, st in enumerate(s["steps"]):
                changes = []
                for c in st.get("changes") or []:
                    path = c.get("path") or ""
                    loc, annex = built.locate(path)
                    if c.get("buildingId"):
                        loc, annex = c["buildingId"], c.get("annex") if isinstance(c.get("annex"), str) else None
                    changes.append({"path": path, "buildingId": loc, "annex": annex,
                                    "status": c.get("status") or "modified",
                                    "from": c.get("from") if isinstance(c.get("from"), str) else None,
                                    "additions": c.get("additions"),
                                    "deletions": c.get("deletions"),
                                    "shapeIds": list(built.shapes_by_file.get(path, []))})
                steps.append({"index": i, "title": st.get("title") or f"Etap {i + 1}",
                              "layer": st.get("layer") if st.get("layer") in LAYERS else "other", "changes": changes})
            return steps
        raw = s["pr"].get("changes")
        if isinstance(raw, list) and raw:
            changes = [Change(c.get("path", ""), c.get("status") or "modified", c.get("additions"), c.get("deletions"),
                              c.get("from") if isinstance(c.get("from"), str) else None)
                       for c in raw if isinstance(c, dict) and c.get("path")]
        elif rf is not None:                        # derived from the refactor proposal
            changes = refactor.changes(rf)
        else:
            paths = list(dict.fromkeys(e.get("file") for e in s["events"] if e.get("file")))
            changes = [Change(p, "modified" if (p in built.by_path or p in built.annex_of) else "added", None, None)
                       for p in paths]
        return build_steps(changes, built, project)

    # -- events -----------------------------------------------------------------------------------------------------
    def _locate(self, built: BuiltWorld, path):
        bid = built.by_path.get(path) if path else None
        city = built.details[bid]["cityId"] if bid else built.city_of_file.get(path) if path else None
        return bid, city

    def _review_event(self, rv, i, f, built) -> dict:
        path = f.get("file") or None
        bid, city = self._locate(built, path)
        check = rv["checks"].get(i) or {}
        line = f.get("line")
        try:
            line = int(line) if line is not None else None
        except (TypeError, ValueError):
            line = None
        title = str(f.get("title") or "")
        return {"id": f"r{rv['id']}-{i}", "source": "review",
                "kind": classify_kind(f"{title} {f.get('detail') or ''}"),
                "severity": map_severity(f.get("severity")), "title": title, "detail": f.get("detail") or "",
                "fix": f.get("fix") or "", "file": path, "line": line, "buildingId": bid, "cityId": city,
                "shapeIds": list(built.shapes_by_file.get(path, [])) if path else [],
                "verdict": check.get("verdict"), "evidence": check.get("evidence")}

    def _codemap_events(self, project, raw: dict, built) -> list[dict]:
        """Findings of the PR's newest finished code map (one of its head preferred) as `codemap` events; `codeMap`
        names the map and the finding (for prod mode's reactions) and the reaction Friday already has (`sent`, or
        `draft` while it waits for "Zatwierdź")."""
        cm = self.friday.code_map_findings(project.friday_repo, raw["number"], raw.get("headSha"))
        out = []
        for f in (cm or {}).get("findings", []):
            path = f.get("file") if isinstance(f.get("file"), str) else None
            bid, city = self._locate(built, path)
            try:
                line = int(f["line"]) if f.get("line") is not None else None
            except (TypeError, ValueError):
                line = None
            mark = cm["marks"].get(f["id"]) if isinstance(cm["marks"].get(f["id"]), dict) else None
            sev = str(f.get("severity") or "").lower()
            title = str(f.get("title") or "")
            out.append({"id": f"cm{cm['id']}-{f['id']}", "source": "codemap",
                        "kind": classify_kind(f"{title} {f.get('category') or ''}"),
                        "severity": "bad" if sev == "bad" else "warn" if sev == "warn" else "info",
                        "title": title, "detail": "", "fix": str(f.get("suggestion") or ""), "file": path, "line": line,
                        "buildingId": bid, "cityId": city,
                        "shapeIds": list(built.shapes_by_file.get(path, [])) if path else [],
                        "verdict": None, "evidence": None,
                        "codeMap": {"id": cm["id"], "finding": f["id"], "headSha": cm["headSha"],
                                    "sent": (mark or {}).get("action") if mark and not mark.get("draft") else None,
                                    "draft": (mark or {}).get("action") if mark and mark.get("draft") else None}})
        return out

    def _scenario_event(self, e, built) -> dict:
        path = e.get("file") or None
        bid, city = self._locate(built, path)
        kind = e.get("kind") if e.get("kind") in ("bug", "smell", "architecture", "tests", "security", "docs", "other") \
            else classify_kind(e.get("title") or "")
        sev = e.get("severity") if e.get("severity") in ("bad", "warn", "info") else map_severity(e.get("severity"))
        return {"id": e["id"], "source": "scenario", "kind": kind, "severity": sev, "title": e.get("title") or "",
                "detail": e.get("detail") or "", "fix": e.get("fix") or "", "file": path, "line": e.get("line"),
                "buildingId": e.get("buildingId") or bid, "cityId": e.get("cityId") or city,
                "shapeIds": list(built.shapes_by_file.get(path, [])) if path else [],
                "verdict": e.get("verdict") if e.get("verdict") in ("confirmed", "refuted", "unclear") else None,
                "evidence": e.get("evidence")}

    @staticmethod
    def _smell_events(built: BuiltWorld, changed: set[str], taken: set[str], cap: int = 12,
                      changed_paths: set[str] | None = None) -> list[dict]:
        changed_paths = changed_paths or set()
        hits = [s for s in built.smells if (changed.intersection(s["buildingIds"]) or s["file"] in changed_paths)
                and s["id"] not in taken]
        hits.sort(key=lambda s: (s["severity"] != "bad", -(s.get("value") or 0), s["id"]))
        fixes = {"complexity": "Podziel funkcję na mniejsze kroki.", "size": "Wydziel część pliku do osobnego modułu.",
                 "cycle": "Przenieś wspólny kod do modułu, z którego korzystają oba pliki.",
                 "layer": "Przenieś zapis do warstwy usług.", "coupling": "Komunikuj się przez API zamiast importu."}
        out = []
        for s in hits[:cap]:
            bid = next((b for b in s["buildingIds"] if b in changed), None)
            path = built.paths.get(bid) if bid else s["file"]
            out.append({"id": s["id"], "source": "smell",
                        "kind": "smell" if s["kind"] in ("complexity", "size") else "architecture",
                        "severity": s["severity"], "title": s["title"], "detail": s["detail"],
                        "fix": fixes.get(s["kind"], ""), "file": path, "line": s.get("line"),
                        "buildingId": bid,
                        "cityId": built.details[bid]["cityId"] if bid else built.city_of_file.get(path),
                        "shapeIds": list(built.shapes_by_file.get(path, [])), "verdict": None, "evidence": None})
        return out


def _site_kinds(steps: list[dict]) -> dict[str, str]:
    """Estimated kinds of the changed files with no building (from their sites)."""
    return {c["path"]: c["site"]["kind"] for st in steps for c in st["changes"] if c.get("site")}


def _observation(e: dict) -> bool:
    return e.get("source") == "agent"


def _needs_decision(e: dict) -> bool:
    """Observations about the agent's work never need a decision; refuted findings and code smells of the changed
    buildings (`smell`, shown with the layer "Jakość kodu" only, never sent to Friday) neither."""
    return not _observation(e) and e.get("source") != "smell" and e.get("verdict") != "refuted"


def layer_of(path: str, built: BuiltWorld, project) -> str:
    if is_test_path(path):
        return "tests"
    if path in built.data_only:
        return "data"              # a data-only file: shapes (cargo), no building
    bid = built.by_path.get(path)
    kind = built.details[bid]["kind"] if bid else None
    comp = None
    for c in project.components:
        if c.path == "" or path.startswith(c.path + "/"):
            if comp is None or len(c.path) > len(comp.path):
                comp = c
    role = comp.role if comp else None
    if kind is not None:       # a known building: its kind decides, `infra` and `other` are the rest
        return _LAYER_OF_KIND.get(kind, "other")
    if role != "frontend" and _DATA_PATH.search(path):
        return "data"
    if role == "backend" and _API_PATH.search(path):
        return "api"
    if role == "frontend":
        return "ui"
    if role == "backend":
        return "logic"
    return "other"


def build_steps(changes: list[Change], built: BuiltWorld, project) -> list[dict]:
    """Steps of a turn from its changed files; a satellite's change is a change of its homestead's building
    (`buildingId` and `annex`, docs/contract.md "Homesteads"), also for a satellite the PR adds."""
    groups: dict[str, list[dict]] = {}
    for c in changes:
        bid, annex = built.locate(c.path)
        if bid is None and c.status == "renamed" and c.old_path:
            old_bid, old_annex = built.locate(c.old_path)
            if old_annex is not None:
                bid, annex = old_bid, old_annex
        groups.setdefault(layer_of(c.path, built, project), []).append(
            {"path": c.path, "buildingId": bid if annex else built.by_path.get(c.path), "annex": annex,
             "status": c.status, "from": c.old_path, "additions": c.additions, "deletions": c.deletions,
             "shapeIds": list(built.shapes_by_file.get(c.path, []))})
    steps = []
    for layer in LAYERS:
        if layer in groups:
            steps.append({"index": len(steps), "title": STEP_TITLES[layer], "layer": layer,
                          "changes": sorted(groups[layer], key=lambda x: x["path"])})
    return steps


def _summary_friday(pr: dict) -> dict:
    return {"id": str(pr["number"]), "number": pr["number"], "title": pr["title"], "state": pr["state"],
            "author": pr["author"], "updatedAt": pr["updatedAt"], "additions": pr["additions"],
            "deletions": pr["deletions"], "files": pr["files"], "findings": pr["findings"], "verdict": pr["verdict"],
            "outcome": None, "costUsd": None, "fixups": None, "observations": 0, "source": "friday"}


def _summary_scenario(s: dict) -> dict:
    p = s["pr"]
    files = p.get("files")
    if isinstance(files, list):
        files = len(files)
    elif not isinstance(files, int):
        files = len(p.get("changes") or [])
        if not files and s.get("refactor") is not None:
            try:
                files = len(refactor.changes(refactor.parse(s["refactor"])))
            except refactor.RefactorError:
                files = 0
        files = files or len({e.get("file") for e in s["events"] if e.get("file")})
    return {"id": p["id"], "number": p.get("number") if isinstance(p.get("number"), int) else None,
            "title": p.get("title") or p["id"], "state": p.get("state") or "OPEN", "author": p.get("author") or "",
            "updatedAt": p.get("updatedAt"), "additions": p.get("additions"), "deletions": p.get("deletions"),
            "files": files, "findings": len(s["events"]), "verdict": p.get("verdict"), "outcome": None, "costUsd": None, "fixups": None,
            "observations": 0, "source": "scenario"}
