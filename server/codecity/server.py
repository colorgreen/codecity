"""HTTP server: JSON API from docs/contract.md, the built web client from `web/dist` and the projects' Storybook
builds under `/preview/{key}/` (Previews)."""
from __future__ import annotations

import gzip
import json
import math
import mimetypes
import re
import sys
import threading
import traceback
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import VERSION
from .expansion import ExpansionService
from .findings import FindingService, building_of
from .assess import ASSESS_HEADER, AssessService
from .questions import QuestionService
from .change import ChangeCards
from .config import Config
from .freshness import Freshness
from .fridaymulti import FridayMulti
from .gitrepo import GitError
from .multirepo import open_repo
from .insights import InsightsService, OwnerError
from .layout import MoveError
from .orders import OrderService
from .prod import TOKEN_HEADER, ProdError, ProdService
from .sensitive import is_sensitive
from .split import SplitService
from .store import Store
from .turn import TurnError, TurnService
from .usecases import UseCaseService
from .symbols import SymbolService
from .whatsnew import WhatsNew
from .world import WORLD_VERSION, WorldService

MAX_BODY = 64 * 1024
MAX_WAIT = 30                     # seconds a long poll of `.../revision` may hold
HASHED = re.compile(r"assets/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css)")  # built by Vite: content hash in the name
# content types of a static build (the module scripts of a sandboxed preview need an exact JavaScript type)
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
         ".webmanifest": "application/manifest+json; charset=utf-8", ".svg": "image/svg+xml",
         ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".png": "image/png",
         ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
         ".avif": "image/avif", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
         ".mdx": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".wasm": "application/wasm"}
COMPRESSIBLE = {".html", ".js", ".mjs", ".css", ".json", ".map", ".webmanifest", ".svg", ".txt", ".mdx", ".md"}
PREVIEW = re.compile(r"^/preview/([^/]+)/(.*)$")
PLACEHOLDER = """<!doctype html><html lang="pl"><meta charset="utf-8"><title>Code City</title>
<body style="font-family:system-ui;background:#1d2330;color:#e8e2d0;display:grid;place-items:center;height:100vh;margin:0">
<div style="max-width:36em;text-align:center"><h1>Code City</h1>
<p>Serwer działa, ale klient WWW nie jest jeszcze zbudowany (brak katalogu <code>web/dist</code>).</p>
<p>Zbuduj go poleceniem <code>cd web &amp;&amp; npm run build</code>. API jest dostępne pod <code>/api/projects</code>.</p>
</div></body></html>"""


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class App:
    def __init__(self, conf: Config, store: Store | None = None):
        self.conf = conf
        self.store = store or Store(conf.state_db)
        self.worlds = WorldService(self.store)
        self.friday = FridayMulti(conf.friday_db) if conf.friday_db else None
        self.turns = TurnService(conf, self.store, self.worlds, self.friday)
        self.owner = InsightsService(self.store, self.worlds, self.friday, self.turns.has_friday)
        self.turns.owner = self.owner            # one cache for insights and the baselines of the turn
        self.cards = ChangeCards(self.turns)
        self.prod = ProdService(conf, self.store, self.friday, self.owner)   # prod mode (docs/contract.md "Prod mode")
        self.assess = AssessService(conf, self.friday, self.prod)
        self.findings = FindingService(conf, self.store, self.friday, self.prod, self.worlds)
        self.orders = OrderService(conf, self.store)                         # "Zlecenia" (docs/contract.md "Orders")
        self.questions = QuestionService(conf, self.friday, self.prod, self.assess)
        self.split = SplitService(conf, self.friday, self.prod, self.assess, self.worlds, self.turns)   # estate split plans
        self.assess.split = self.split
        self.expansion = ExpansionService(self.worlds)                       # "Zaproponuj rozbudowę"
        self.revisions = self.worlds.revisions
        self.worlds.on_swap.append(self._world_swapped)
        self.freshness = Freshness(conf, self.worlds, self.friday, self.turns.has_friday,
                                   on_friday_change=self._friday_changed, on_fetched=self._fetched)
        self.usecases = UseCaseService(self.store, self.worlds)
        self.symbols = SymbolService(self.worlds)
        self.whatsnew = WhatsNew(self.store, self.worlds, self.friday, self.turns.has_friday)
        self.routes = [
            ("GET", r"/api/health", self.health),
            ("GET", r"/api/projects", self.projects),
            ("GET", r"/api/projects/([^/]+)/world", self.world),
            ("GET", r"/api/projects/([^/]+)/revision", self.revision),
            ("GET", r"/api/projects/([^/]+)/building", self.building),
            ("GET", r"/api/projects/([^/]+)/streets", self.streets),
            ("GET", r"/api/projects/([^/]+)/source", self.source),
            ("GET", r"/api/projects/([^/]+)/prs", self.prs),
            ("GET", r"/api/projects/([^/]+)/prs/([^/]+)/turn", self.turn),
            ("GET", r"/api/projects/([^/]+)/prs/([^/]+)/world", self.after_world),
            ("GET", r"/api/projects/([^/]+)/prs/([^/]+)/change", self.change),
            ("POST", r"/api/projects/([^/]+)/prs/([^/]+)/decisions", self.decision),
            ("POST", r"/api/projects/([^/]+)/prs/([^/]+)/phase", self.phase),
            ("POST", r"/api/projects/([^/]+)/prs/([^/]+)/reset", self.reset),
            ("POST", r"/api/projects/([^/]+)/rescan", self.rescan),
            ("POST", r"/api/projects/([^/]+)/areas/([^/]+)/move", self.move_area),
            ("DELETE", r"/api/projects/([^/]+)/areas/([^/]+)/move", self.unmove_area),
            ("GET", r"/api/projects/([^/]+)/areas/([^/]+)/expansion", self.propose_expansion),
            ("POST", r"/api/projects/([^/]+)/areas/([^/]+)/expansion", self.expand_area),
            ("GET", r"/api/projects/([^/]+)/insights", self.insights),
            ("POST", r"/api/projects/([^/]+)/tour/([^/]+)/rating", self.tour_rating),
            ("GET", r"/api/projects/([^/]+)/plan", self.plan),
            ("PUT", r"/api/projects/([^/]+)/plan/rules", self.put_rule),
            ("DELETE", r"/api/projects/([^/]+)/plan/rules/([^/]+)", self.delete_rule),
            ("GET", r"/api/projects/([^/]+)/areas/([^/]+)/refactor-draft", self.refactor_draft),
            ("GET", r"/api/projects/([^/]+)/chronicle", self.chronicle),
            ("GET", r"/api/projects/([^/]+)/symbols", self.symbol_index),
            ("GET", r"/api/projects/([^/]+)/changes", self.what_changed),
            ("GET", r"/api/projects/([^/]+)/usecases", self.use_cases),
            ("GET", r"/api/projects/([^/]+)/usecases/([^/]+)", self.use_case),
            ("GET", r"/api/projects/([^/]+)/friday/actions", self.prod_status),
            ("POST", r"/api/projects/([^/]+)/friday/actions", self.prod_act),
            ("POST", r"/api/projects/([^/]+)/friday/token", self.prod_token),
            ("POST", r"/api/projects/([^/]+)/friday/dictation", self.prod_dictation),
            ("GET", r"/api/projects/([^/]+)/prs/([^/]+)/friday", self.prod_targets),
            ("GET", r"/api/projects/([^/]+)/findings", self.findings_of),
            ("GET", r"/api/projects/([^/]+)/work", self.work_of),
            ("GET", r"/api/projects/([^/]+)/orders", self.orders_of),
            ("PUT", r"/api/projects/([^/]+)/orders/seen", self.orders_seen),
            ("PUT", r"/api/projects/([^/]+)/findings/ignored", self.finding_ignore),
            ("POST", r"/api/projects/([^/]+)/findings/orders", self.finding_order),
            ("GET", r"/api/projects/([^/]+)/assessments", self.assessments),
            ("GET", r"/api/projects/([^/]+)/questions", self.question_view),
            ("POST", r"/api/projects/([^/]+)/questions", self.question_ask),
            ("GET", r"/api/projects/([^/]+)/assessment-marks", self.assessment_marks),
            ("POST", r"/api/projects/([^/]+)/assessments", self.assess_order),
            ("GET", r"/api/projects/([^/]+)/assessments/([^/]+)", self.assessment),
            ("POST", r"/api/projects/([^/]+)/assessments/([^/]+)/orders", self.split_order),
            ("GET", r"/api/projects/([^/]+)/assessments/([^/]+)/world", self.split_world),
        ]
        self.routes = [(m, re.compile("^" + p + "$"), fn) for m, p, fn in self.routes]

    # -- freshness (docs/contract.md "Freshness") -------------------------------------------------------------------
    def _world_swapped(self, key):
        """A new world of the project is served: the caches built on the old one let go of it."""
        cur = self.worlds.cached(key)
        self.owner.invalidate(key)
        self.turns.forget(key, cur[0] if cur else None)
        self.symbols.forget(key)

    def _friday_changed(self, key):
        self.owner.invalidate(key)
        self.revisions.bump(key)

    def _fetched(self, key):
        """The mirror got PR heads it lacked: turns computed without them (no diff) are computed again."""
        self.turns.forget(key)
        self.owner.invalidate(key)
        self.revisions.bump(key)

    # -- helpers ----------------------------------------------------------------------------------------------------
    def _project(self, key, need_repo: bool = True):
        p = self.conf.project(key)
        if p is None:
            raise ApiError(404, "unknown_project", f"Nie ma projektu {key}.")
        if need_repo and p.mirror and not self.freshness.ensure_mirror(p):
            err = (self.freshness.state(p.key).fetch or {}).get("error") or "?"
            raise ApiError(502, "mirror_error", f"Nie udało się utworzyć kopii repozytorium: {err}")
        return p

    def _world(self, project):
        try:
            return self.worlds.get(project)
        except GitError as e:
            raise ApiError(502, "git_error", f"Nie udało się odczytać repozytorium: {e}") from None

    # -- endpoints --------------------------------------------------------------------------------------------------
    def health(self, req):
        return {"ok": True, "version": VERSION}

    def projects(self, req):
        out = []
        for p in self.conf.projects:
            try:
                sha = open_repo(p).resolve(p.ref) or None
            except GitError:
                sha = None
            try:
                count = self.turns.pr_count(p)
            except Exception:  # noqa: BLE001 - a broken Friday DB must not hide the project list
                count = 0
            out.append({"key": p.key, "name": p.name, "ref": p.ref, "sha": sha, "hasFriday": self.turns.has_friday(p),
                        "prCount": count, "revision": self.revisions.peek(p.key), "askFriday": p.ask_friday,
                        "assess": self.assess.reason(p) is None})
        return out

    def revision(self, req, key):
        """`GET .../revision[?after=n&wait=s]`: freshness of the project; with `after` and `wait` the answer waits (at
        most `wait` seconds, capped at 30) until the revision differs from `after`."""
        project = self._project(key, need_repo=False)
        after = _int(req.q("after"), None)
        wait = max(0, min(_int(req.q("wait"), 0), MAX_WAIT))
        if after is not None and wait:
            self.revisions.wait(project.key, after, wait)
        try:
            return self.freshness.status(project)
        except GitError as e:
            raise ApiError(502, "git_error", f"Nie udało się odczytać repozytorium: {e}") from None

    def world(self, req, key):
        built, _sc, _ = self._world(self._project(key))
        return RawJson(built.raw, built.gz, etag=f'"{key}-{built.world["project"]["sha"][:16]}-v{WORLD_VERSION}-{built.stamp}"')

    def building(self, req, key):
        built, _sc, _ = self._world(self._project(key))
        bid = req.q("id")
        if not bid or bid not in built.details:
            raise ApiError(404, "unknown_building", "Nie ma takiego budynku.")
        d = dict(built.details[bid])
        d.pop("lines", None)
        return d

    def streets(self, req, key):
        built, _sc, _ = self._world(self._project(key))
        given = [(k, req.q(k)) for k in ("buildingId", "areaId", "shapeId", "prId") if req.q(k)]
        if len(given) != 1:
            raise ApiError(400, "bad_query", "Podaj dokładnie jeden z parametrów: buildingId, areaId, shapeId albo prId.")
        k, v = given[0]
        if k == "prId":                               # the web of a PR: the imports of every building it changes
            turn = self.turns.turn(self._project(key), v)
            return built.streets(building_ids={c["buildingId"] for s in turn["steps"] for c in s["changes"]
                                               if c.get("buildingId") in built.details})
        w = built.world
        known = {"buildingId": built.details, "areaId": {a["id"] for a in w["areas"]},
                 "shapeId": {s["id"] for s in w["shapes"]}}[k]
        if v not in known:
            code, msg = {"buildingId": ("unknown_building", "Nie ma takiego budynku."),
                         "areaId": ("unknown_area", "Nie ma takiego osiedla."),
                         "shapeId": ("unknown_shape", "Nie ma takiego ładunku.")}[k]
            raise ApiError(400, code, msg)
        return built.streets(**{{"buildingId": "building_id", "areaId": "area_id", "shapeId": "shape_id"}[k]: v})

    def source(self, req, key):
        project = self._project(key)
        path = (req.q("path") or "").strip().lstrip("/")
        if not path or ".." in path.split("/"):
            raise ApiError(400, "bad_path", "Podaj ścieżkę pliku.")
        if is_sensitive(path):
            raise ApiError(403, "sensitive", "Ten plik może zawierać dane poufne i nie jest udostępniany.")
        aid = req.q("assessmentId")
        if aid:                                       # the version Friday assessed (its line numbers), not the map's
            data = self.assess.source_at(project, aid, path)
            if data is None:
                raise ApiError(404, "not_tracked", "Nie ma już wersji pliku, którą oceniła Friday.")
        else:
            _built, sc, _ = self._world(project)
            if path not in sc.tracked:
                raise ApiError(404, "not_tracked", "Nie ma takiego pliku w repozytorium na tej wersji.")
            try:
                data = open_repo(project).cat_blobs([sc.tracked[path]]).get(sc.tracked[path], b"")
            except GitError as e:
                raise ApiError(502, "git_error", str(e)) from None
        if b"\0" in data[:8192]:
            raise ApiError(415, "binary", "To plik binarny.")
        lines = data.decode("utf-8", "replace").splitlines()
        line = _int(req.q("line"), None)
        context = max(0, min(_int(req.q("context"), 30), 1000))
        if line is None:
            start, end = 1, min(len(lines), 3000)
        else:
            start = max(1, line - context)
            end = min(len(lines), line + context)
        return {"path": path, "start": start, "lines": lines[start - 1:end]}

    def prs(self, req, key):
        project = self._project(key)
        limit = max(1, min(_int(req.q("limit"), 50), 1000))
        wf = (req.q("withFindings") or "").lower() in ("1", "true", "yes")
        sort = req.q("sort")
        if sort not in (None, "", "trouble", "recent"):
            raise ApiError(400, "bad_query", "sort musi być jednym z: recent, trouble.")
        state = req.q("state")
        if state not in (None, "", "open", "all"):
            raise ApiError(400, "bad_query", "state musi być jednym z: open, all.")
        return self.turns.pr_summaries(project, limit, wf, sort or None, state == "open")

    def turn(self, req, key, pr):
        return self.turns.turn(self._project(key), pr)

    def after_world(self, req, key, pr):
        """The town after a pull request (docs/contract.md, "The town after a pull request")."""
        project = self._project(key)
        self._world(project)
        built = self.turns.after_world(project, pr)
        return RawJson(built.raw, built.gz, etag=f'"{key}-after-{built.stamp}-v{WORLD_VERSION}"')

    def change(self, req, key, pr):
        """What one changed file of the turn does (docs/contract.md, "What a change does")."""
        project = self._project(key)
        self._world(project)
        try:
            return self.cards.detail(project, pr, req.q("path"))
        except GitError as e:
            raise ApiError(502, "git_error", f"Nie udało się odczytać repozytorium: {e}") from None

    def decision(self, req, key, pr):
        body = req.json()
        return self.turns.decide(self._project(key), pr, body.get("eventId"), body.get("action"))

    def phase(self, req, key, pr):
        body = req.json()
        return self.turns.set_phase(self._project(key), pr, body.get("phase"))

    def reset(self, req, key, pr):
        return self.turns.reset(self._project(key), pr)

    def rescan(self, req, key):
        project = self._project(key)
        try:
            built, _sc, changed = self.worlds.get(project, force=True)
        except GitError as e:
            raise ApiError(502, "git_error", str(e)) from None
        self.owner.invalidate(project.key)
        return {"sha": built.world["project"]["sha"], "changed": changed}

    def move_area(self, req, key, area_id):
        """Move an estate by hand (docs/contract.md, "Moving an estate by hand")."""
        project = self._project(key)
        try:
            body = req.json()
        except ApiError as e:
            if e.status == 400:
                raise ApiError(400, "bad_request", e.message) from None
            raise
        x, z = body.get("x"), body.get("z")
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in (x, z)):
            raise ApiError(400, "bad_request", "Podaj nowy narożnik osiedla: liczby x i z.")
        self._world(project)
        try:
            out = self.worlds.move(project, area_id, float(x), float(z))
        except MoveError as e:
            raise ApiError(e.status, e.code, e.message) from None
        self.owner.invalidate(project.key)
        return out

    def unmove_area(self, req, key, area_id):
        """Give a moved estate back to the planner (docs/contract.md, "Moving an estate by hand")."""
        project = self._project(key)
        self._world(project)
        try:
            out = self.worlds.unmove(project, area_id)
        except MoveError as e:
            raise ApiError(e.status, e.code, e.message) from None
        self.owner.invalidate(project.key)
        return out

    def propose_expansion(self, req, key, area_id):
        """How an estate would take its annexes in, with the town after it (docs/contract.md, "Expanding an estate")."""
        project = self._project(key)
        self._world(project)
        try:
            out, after = self.expansion.propose(project, area_id)
        except MoveError as e:
            raise ApiError(e.status, e.code, e.message) from None
        raw = b'{"expansion":' + json.dumps(out, ensure_ascii=False).encode("utf-8") + b',"world":' + after.raw + b"}"
        return RawJson(raw, gzip.compress(raw, 5))

    def expand_area(self, req, key, area_id):
        """Carry out a proposed expansion; 409 `stale` when the map is no longer the one it was proposed on."""
        project = self._project(key)
        stamp = req.json().get("stamp")
        if not isinstance(stamp, str) or not stamp:
            raise ApiError(400, "bad_request", "Podaj stamp propozycji rozbudowy.")
        self._world(project)
        try:
            out = self.expansion.apply(project, area_id, stamp)
        except MoveError as e:
            raise ApiError(e.status, e.code, e.message) from None
        self.owner.invalidate(project.key)
        return out

    # -- owner's view -----------------------------------------------------------------------------------------------
    def _days(self, req):
        v = req.q("days")
        days = _int(v, None) if v is not None else 30
        if days is None or not 1 <= days <= 365:
            raise ApiError(400, "bad_query", "days musi być liczbą od 1 do 365.")
        return days

    def _owner_call(self, fn, *args):
        try:
            return fn(*args)
        except GitError as e:
            raise ApiError(502, "git_error", f"Nie udało się odczytać repozytorium: {e}") from None

    def insights(self, req, key):
        return self._owner_call(self.owner.insights, self._project(key), self._days(req))

    def tour_rating(self, req, key, stop):
        project = self._project(key)
        body = req.json()
        if "rating" not in body:
            raise ApiError(400, "bad_query", "Podaj rating: useful, noise albo null.")
        return self._owner_call(self.owner.rate, project, stop, body.get("rating"), self._days(req))

    def plan(self, req, key):
        return self._owner_call(self.owner.plan, self._project(key))

    def put_rule(self, req, key):
        project = self._project(key)
        return self._owner_call(self.owner.put_rule, project, req.json())

    def delete_rule(self, req, key, rule_id):
        return self._owner_call(self.owner.delete_rule, self._project(key), rule_id)

    def refactor_draft(self, req, key, area_id):
        return self._owner_call(self.owner.refactor_draft, self._project(key), area_id)

    def chronicle(self, req, key):
        v = req.q("weeks")
        weeks = _int(v, None) if v is not None else 12
        if weeks is None or not 1 <= weeks <= 52:
            raise ApiError(400, "bad_query", "weeks musi być liczbą od 1 do 52.")
        return self._owner_call(self.owner.chronicle, self._project(key), weeks)

    def what_changed(self, req, key):
        """`GET .../changes?since=<sha>` or `?days=n`: what changed on the map since then."""
        since, days = req.q("since"), _int(req.q("days"), None)
        if (since is None) == (req.q("days") is None) or (since is None and (days is None or not 1 <= days <= 365)):
            raise ApiError(400, "bad_query", "Podaj since (commit) albo days (od 1 do 365).")
        return self._owner_call(self.whatsnew.get, self._project(key), since, days)

    def symbol_index(self, req, key):
        """`GET .../symbols`: classes, interfaces, functions and methods of the map for the search."""
        try:
            data = self.symbols.get(self._project(key))
        except GitError as e:
            raise ApiError(502, "git_error", f"Nie udało się odczytać repozytorium: {e}") from None
        return RawJson(data["raw"], data["gz"], etag=data["etag"])

    def _use_cases(self, key):
        try:
            return self.usecases.get(self._project(key))
        except GitError as e:
            raise ApiError(502, "git_error", f"Nie udało się odczytać repozytorium: {e}") from None

    def use_cases(self, req, key):
        data = self._use_cases(key)
        return RawJson(data["list"], data["gz"], etag=data["etag"])

    def use_case(self, req, key, uc_id):
        data = self._use_cases(key)
        u = data["full"].get(uc_id)
        if u is None:
            raise ApiError(404, "unknown_usecase", "Nie ma takiego procesu (mapa mogła się zmienić).")
        return u

    # -- prod mode ---------------------------------------------------------------------------------------------------
    def prod_status(self, req, key):
        return self.prod.status(self._project(key, need_repo=False))

    def prod_targets(self, req, key, pr):
        return self.prod.targets(self._project(key, need_repo=False), pr)

    def prod_token(self, req, key):
        """Checks the token the owner typed when switching prod mode on; nothing is sent to Friday."""
        project = self._project(key, need_repo=False)
        req.json()
        self.prod.check_token(req.h.headers.get(TOKEN_HEADER))
        why = self.prod.reason(project)
        return {"ok": why is None, "reason": why}

    def prod_act(self, req, key):
        body = req.json()                       # read first: the connection stays usable after a refusal
        self.prod.check_token(req.h.headers.get(TOKEN_HEADER))
        return self._owner_call(self.prod.act, self._project(key), body, req.h.headers.get(TOKEN_HEADER))

    def prod_dictation(self, req, key):
        """"Zgłoś do Friday": the owner's request goes to Friday's `POST /api/dictations` (prod mode, token)."""
        body = req.json()
        self.prod.check_token(req.h.headers.get(TOKEN_HEADER))
        return self.prod.ask(self._project(key, need_repo=False), body, req.h.headers.get(TOKEN_HEADER))

    # -- refactor assessments ----------------------------------------------------------------------------------------
    def assessments(self, req, key):
        return self.assess.listing(self._project(key, need_repo=False), req.q("path"))

    def assessment_marks(self, req, key):
        project = self._project(key)
        return self.assess.marks(project, building_of(self._world(project)[0]), self.findings.ignored(project))

    def assessment(self, req, key, aid):
        return self.assess.get(self._project(key, need_repo=False), aid)

    def assess_order(self, req, key):
        body = req.json()
        return self.assess.order(self._project(key, need_repo=False), body, req.h.headers.get(ASSESS_HEADER))

    def question_view(self, req, key):
        return self.questions.view(self._project(key, need_repo=False), req.q("path"), req.q("prId"))

    def question_ask(self, req, key):
        body = req.json()
        return self.questions.ask(self._project(key, need_repo=False), body, req.h.headers.get(ASSESS_HEADER))

    def split_order(self, req, key, aid):
        """The final decision on a package plan: its estates become Friday's queued issues, one per step (split.py)."""
        body = req.json()
        return self.split.approve(self._project(key, need_repo=False), aid, body, req.h.headers.get(ASSESS_HEADER))

    def split_world(self, req, key, aid):
        """The town after a package plan (its `moves` through the refactor machinery), see "Estate split"."""
        project = self._project(key)
        self._world(project)
        try:
            built = self.split.after_world(project, aid)
        except GitError as e:
            raise ApiError(502, "git_error", f"Nie udało się odczytać repozytorium: {e}") from None
        return RawJson(built.raw, built.gz, etag=f'"{key}-plan-{aid}-{built.stamp}-v{WORLD_VERSION}"')

    def findings_of(self, req, key):
        return self.findings.listing(self._project(key, need_repo=False), req.q("path"))

    def work_of(self, req, key):
        project = self._project(key)
        return self.findings.work(project, self._world(project)[0])

    def orders_of(self, req, key):
        project = self._project(key)
        return self.orders.listing(project, self._world(project)[0])

    def orders_seen(self, req, key):
        return self.orders.mark_seen(self._project(key, need_repo=False), req.json())

    def finding_ignore(self, req, key):
        return self.findings.ignore(self._project(key, need_repo=False), req.json())

    def finding_order(self, req, key):
        body = req.json()
        if req.h.headers.get(ASSESS_HEADER) != "1":
            raise ProdError(403, "assess_header", f"Brak nagłówka {ASSESS_HEADER}.")
        return self.findings.order(self._project(key), body)

    def dispatch(self, method, path):
        allowed = False
        for m, rx, fn in self.routes:
            mt = rx.match(path)
            if mt:
                if m == method:
                    return fn, [urllib.parse.unquote(g) for g in mt.groups()]
                allowed = True
        if allowed:
            raise ApiError(405, "method_not_allowed", "Niedozwolona metoda.")
        raise ApiError(404, "not_found", "Nie ma takiego zasobu API.")


class RawJson:
    def __init__(self, raw: bytes, gz: bytes | None = None, etag: str | None = None):
        self.raw, self.gz, self.etag = raw, gz, etag


def _int(v, default):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


class Request:
    def __init__(self, handler, query):
        self.h = handler
        self.query = query

    def q(self, name):
        v = self.query.get(name)
        return v[0] if v else None

    def json(self) -> dict:
        n = _int(self.h.headers.get("Content-Length"), 0)
        if n > MAX_BODY:
            raise ApiError(413, "too_large", "Za duże ciało żądania.")
        raw = self.h.rfile.read(n) if n > 0 else b""
        if not raw:
            return {}
        try:
            data = json.loads(raw)
        except ValueError:
            raise ApiError(400, "bad_json", "Ciało żądania nie jest poprawnym JSON-em.") from None
        if not isinstance(data, dict):
            raise ApiError(400, "bad_json", "Ciało żądania musi być obiektem JSON.")
        return data


def make_handler(app: App, quiet: bool = False):
    dist = Path(app.conf.web_dist)
    gz_cache: dict[tuple[str, int, int], bytes] = {}
    gz_lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        server_version = f"CodeCity/{VERSION}"
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            if not quiet:
                sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

        def _send(self, status, body: bytes, ctype: str, extra: dict | None = None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status, obj):
            if isinstance(obj, RawJson):
                headers = {"Cache-Control": "no-cache"}
                if obj.etag:
                    headers["ETag"] = obj.etag
                    if self.headers.get("If-None-Match") == obj.etag:
                        self.send_response(304)
                        self.send_header("ETag", obj.etag)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                body = obj.raw
                if obj.gz is not None and "gzip" in (self.headers.get("Accept-Encoding") or ""):
                    body = obj.gz
                    headers["Content-Encoding"] = "gzip"
                    headers["Vary"] = "Accept-Encoding"
                return self._send(status, body, "application/json; charset=utf-8", headers)
            body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self._send(status, body, "application/json; charset=utf-8", {"Cache-Control": "no-store"})

        def _error(self, status, code, message, extra: dict | None = None):
            self._json(status, {"error": {**(extra or {}), "code": code, "message": message}})

        def _api(self, method):
            url = urllib.parse.urlsplit(self.path)
            try:
                fn, args = app.dispatch(method, url.path.rstrip("/") or "/")
                req = Request(self, urllib.parse.parse_qs(url.query))
                self._json(200, fn(req, *args))
            except (ApiError, TurnError, OwnerError) as e:
                self._error(e.status, e.code, e.message)
            except ProdError as e:
                self._error(e.status, e.code, e.message, e.extra)
            except Exception as e:  # noqa: BLE001 - report as 500 JSON
                traceback.print_exc()
                self._error(500, "internal", f"Błąd serwera: {type(e).__name__}")

        def _static(self):
            url = urllib.parse.urlsplit(self.path)
            rel = urllib.parse.unquote(url.path).lstrip("/")
            if not dist.is_dir():
                if rel in ("", "index.html"):
                    return self._send(200, PLACEHOLDER.encode(), "text/html; charset=utf-8")
                return self._send(404, b"not found", "text/plain; charset=utf-8")
            root = dist.resolve()
            target = (root / rel).resolve() if rel else root / "index.html"
            if root not in target.parents and target != root / "index.html":
                return self._send(404, b"not found", "text/plain; charset=utf-8")
            if target.is_dir():
                target = target / "index.html"
            if not target.is_file():
                if "." in rel.rsplit("/", 1)[-1]:
                    return self._send(404, b"not found", "text/plain; charset=utf-8")
                target = root / "index.html"          # client-side routes
                if not target.is_file():
                    return self._send(200, PLACEHOLDER.encode(), "text/html; charset=utf-8")
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype += "; charset=utf-8"
            if not HASHED.fullmatch(target.relative_to(root).as_posix()):
                cache = "no-cache" if target.name == "index.html" else "public, max-age=3600"
                return self._send(200, target.read_bytes(), ctype, {"Cache-Control": cache})
            headers = {"Cache-Control": "public, max-age=31536000, immutable", "Vary": "Accept-Encoding"}
            if "gzip" not in (self.headers.get("Accept-Encoding") or ""):
                return self._send(200, target.read_bytes(), ctype, headers)
            headers["Content-Encoding"] = "gzip"
            self._send(200, self._gzip(target), ctype, headers)

        def _gzip(self, target: Path) -> bytes:
            st = target.stat()
            key = (str(target), st.st_mtime_ns, st.st_size)
            with gz_lock:
                body = gz_cache.get(key)
            if body is None:                    # compressed once per file version, kept in memory
                body = gzip.compress(target.read_bytes(), compresslevel=9, mtime=0)
                with gz_lock:
                    if len(gz_cache) > 2000:
                        gz_cache.clear()
                    gz_cache[key] = body
            return body

        def _preview(self):
            """`GET /preview/{key}/<path>`: the files of the project's Storybook build (docs/contract.md, "Previews"):
            never a path outside it, never a sensitive name; hashed assets immutable and gzipped, everything else
            revalidated (ETag); `Access-Control-Allow-Origin: *`, so a sandboxed (opaque-origin) iframe can load its
            module scripts."""
            cors = {"Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin"}
            url = urllib.parse.urlsplit(self.path)
            m = PREVIEW.match(url.path)
            if not m:
                return self._send(404, b"not found", "text/plain; charset=utf-8", cors)
            key, rel = urllib.parse.unquote(m.group(1)), urllib.parse.unquote(m.group(2))
            project = app.conf.project(key)
            base = getattr(project, "preview", None) if project else None
            parts = rel.split("/")
            if base is None or not rel or "\0" in rel or "\\" in rel or rel.startswith("/") or \
                    any(x in ("", ".", "..") for x in parts) or is_sensitive(rel):
                return self._send(404, b"not found", "text/plain; charset=utf-8", cors)
            root = Path(base).resolve()
            target = (root / rel).resolve()
            if root not in target.parents or not target.is_file():
                return self._send(404, b"not found", "text/plain; charset=utf-8", cors)
            ext = ("." + target.name.rsplit(".", 1)[-1].lower()) if "." in target.name else ""
            ctype = TYPES.get(ext) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            st = target.stat()
            headers = dict(cors)
            if HASHED.fullmatch(target.relative_to(root).as_posix()):
                headers["Cache-Control"] = "public, max-age=31536000, immutable"
            else:
                etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
                headers.update({"Cache-Control": "no-cache", "ETag": etag})
                if self.headers.get("If-None-Match") == etag:
                    self.send_response(304)
                    for k, v in headers.items():
                        self.send_header(k, v)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
            if ext in COMPRESSIBLE:
                headers["Vary"] = "Accept-Encoding"
                if "gzip" in (self.headers.get("Accept-Encoding") or ""):
                    headers["Content-Encoding"] = "gzip"
                    return self._send(200, self._gzip(target), ctype, headers)
            self._send(200, target.read_bytes(), ctype, headers)

        def do_GET(self):
            if self.path.startswith("/api/") or self.path == "/api":
                return self._api("GET")
            if self.path.startswith("/preview/"):
                return self._preview()
            self._static()

        def do_HEAD(self):
            self.do_GET()

        def do_POST(self):
            if self.path.startswith("/api/"):
                return self._api("POST")
            self._error(405, "method_not_allowed", "Niedozwolona metoda.")

        def do_PUT(self):
            self._api("PUT")

        def do_DELETE(self):
            self._api("DELETE")

    return Handler


def make_server(conf: Config, host: str, port: int, app: App | None = None, quiet: bool = False) -> ThreadingHTTPServer:
    app = app or App(conf)
    httpd = ThreadingHTTPServer((host, port), make_handler(app, quiet))
    httpd.daemon_threads = True
    httpd.app = app
    return httpd


def serve(conf: Config, host: str = "127.0.0.1", port: int = 8791) -> None:
    httpd = make_server(conf, host, port)
    print(f"Code City {VERSION} on http://{host}:{port}/ (projects: {', '.join(p.key for p in conf.projects)})",
          flush=True)
    httpd.app.freshness.start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.app.freshness.stop()
        httpd.server_close()
        httpd.app.store.close()


__all__ = ["App", "make_server", "serve", "HTTPStatus"]
