"""Prod mode (docs/contract.md, "Prod mode: actions executed by Friday"): a few of the owner's actions on the map are
carried out by Friday through Friday's own HTTP API (the one its GUI uses), never through its database.

Available only when `[friday] api` and `[friday] prod_token_file` are configured and the token file is readable and
not empty, for projects with `friday_repo` and a Friday database. Every action needs the header `X-Codecity-Token`
equal to the token file's content (compared in constant time); the token is never logged or stored. Before calling
Friday the action is checked against Friday's current data (read-only database). Each call that reaches (or tries to
reach) Friday is recorded in Code City's own database (`prod_actions`).
"""
from __future__ import annotations

import hmac
import json
import re
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

TOKEN_HEADER = "X-Codecity-Token"
ACTOR = "codecity"                   # `X-Forwarded-User`: Friday stores it as a label (answered_by, approved_by, audit)
TIMEOUT = 15                         # seconds per call to Friday
MAX_FINDINGS = 20                    # Friday keeps at most 20 selected findings of a review answer
HISTORY = 20
KINDS = ("review-answer", "decision-answer", "codemap-reaction", "codemap-approve", "new-item",
         "assess-order")   # `.../friday/actions`
# "dictation" ("Zgłoś do Friday") has its own endpoint `.../friday/dictation` and shares the log
CODEMAP_ACTIONS = ("fix", "ignore", "issue")
REVIEW_EVENT = re.compile(r"^r(\d+)-(\d+)$")
CODEMAP_EVENT = re.compile(r"^cm(\d+)-(.+)$")
NOT_WAITING = "Friday nie czeka teraz na decyzje o uwagach z recenzji tego PR."
MAX_TRANSCRIPT = 16000               # Friday cuts a dictation at this length (pa_stages.issuedraft.MAX_TRANSCRIPT)
ASK_SOURCES = ("speech", "text")
ASK_BLOCKED = "Zgłoszenia do Friday są wyłączone dla tego projektu (ask_friday = false w konfiguracji)."
NO_APP = "Nie wiem, jak ten projekt nazywa się w Friday: ustaw friday_app w konfiguracji."

SCHEMA = """CREATE TABLE IF NOT EXISTS prod_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, at REAL,
    kind TEXT, target TEXT, method TEXT, path TEXT, body TEXT, friday_status INTEGER, ok INTEGER, summary TEXT,
    friday_ref INTEGER)"""
# `friday_ref`: the id of the item Friday put in its queue (`new_items.id`) for an order that makes one; NULL otherwise
# and in rows recorded before the column existed (added to older files by `ALTER TABLE`).


class ProdError(Exception):
    """An error of a prod action: HTTP status, code and a Polish message; `extra` goes into the error object."""

    def __init__(self, status: int, code: str, message: str, **extra):
        super().__init__(message)
        self.status, self.code, self.message, self.extra = status, code, message, extra


class ProdService:
    def __init__(self, conf, store, friday_db, owner=None):
        self.conf, self.store, self.friday, self.owner = conf, store, friday_db, owner
        self.lock = threading.Lock()                 # one action at a time: no double answer from a double click
        self.store.x(SCHEMA)
        if "friday_ref" not in {r[1] for r in self.store.q("PRAGMA table_info(prod_actions)")}:
            self.store.x("ALTER TABLE prod_actions ADD COLUMN friday_ref INTEGER")

    # -- availability -----------------------------------------------------------------------------------------------
    def _token(self) -> str | None:
        f = self.conf.prod_token_file
        if not self.conf.friday_api or f is None:
            return None
        try:
            tok = f.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeDecodeError):
            return None
        return tok or None

    def reason(self, project) -> str | None:
        """Why prod mode is off for the project (Polish), None when it is available."""
        c = self.conf
        if not c.friday_api or c.prod_token_file is None:
            return "Tryb prod wyłączony w konfiguracji"
        if not project.prod:
            return "Tryb prod wyłączony dla tego projektu (prod = false w konfiguracji)"
        if urllib.parse.urlsplit(c.friday_api).scheme not in ("http", "https"):
            return "Tryb prod wyłączony: [friday] api musi być adresem http(s)"
        if self._token() is None:
            return "Tryb prod wyłączony: nie da się odczytać pliku z tokenem"
        if not self.friday or not self.friday.available():
            return "Tryb prod wyłączony: brak bazy Friday"
        if not project.friday_repo:
            return "Ten projekt nie ma friday_repo: Friday go nie obsługuje"
        return None

    def check_token(self, given: str | None) -> None:
        tok = self._token()
        if tok is None:
            raise ProdError(403, "prod_off", "Tryb prod wyłączony w konfiguracji")
        if not given or not hmac.compare_digest(given.strip().encode(), tok.encode()):
            raise ProdError(403, "prod_token", "Zły token trybu prod. Wpisz go ponownie.")

    def _app(self, project) -> str | None:
        if project.friday_app:
            return project.friday_app
        if not project.friday_repo or not self.friday or not self.friday.available():
            return None
        return self.friday.app_of(project.friday_repo)

    def _gui(self, project, path: str) -> str | None:
        app = self._app(project)
        return f"{self.conf.friday_gui}/{urllib.parse.quote(app)}{path}" if self.conf.friday_gui and app else None

    def status(self, project) -> dict:
        """`GET .../friday/actions`: availability, the link to Friday's GUI, average costs and the action history."""
        why, ask = self.reason(project), self.ask_reason(project)
        out = {"available": why is None, "reason": why, "guiUrl": None, "costs": {}, "history": self.history(project),
               "app": self._app(project), "ask": {"enabled": ask is None, "reason": ask, "blocked": not project.ask_friday}}
        if why is None:
            out["guiUrl"] = self._gui(project, "/decisions")
            out["costs"] = self.friday.stage_costs(project.friday_repo)
        return out

    def targets(self, project, pr_id: str) -> dict:
        """`GET .../prs/{prId}/friday`: what Friday waits for on the PR right now: the open review decision (and
        whether the turn's review findings are the ones it asks about) and the newest code map."""
        why = self.reason(project)
        out = {"available": why is None, "reason": why, "prId": pr_id, "review": None, "reviewReason": NOT_WAITING,
               "codeMap": None, "costs": {}, "guiUrl": None}
        if why is not None or not pr_id.isdigit():
            if why is None:
                out["reviewReason"] = "Ten PR jest hipotetyczny: Friday go nie zna."
            return out
        repo, number = project.friday_repo, int(pr_id)
        out["costs"] = self.friday.stage_costs(repo)
        out["guiUrl"] = self._gui(project, f"/item/{repo}/{number}")
        d = self.friday.open_review_decision(repo, number)
        if d is not None:
            raw = self.friday.pr(repo, number)
            rv = (raw or {}).get("review")
            match = bool(rv and d["headSha"] and rv["headSha"] == d["headSha"])
            out["review"] = {"decisionId": d["id"], "question": d["question"], "options": d["options"],
                             "headSha": d["headSha"], "reviewId": rv["id"] if rv else None, "matches": match,
                             "reason": None if match else _STALE_REVIEW, "guiUrl": self._gui(project, "/decisions")}
            out["reviewReason"] = None if match else _STALE_REVIEW
        m = self.friday.code_map(repo=repo, number=number)
        if m is not None:
            pr = self.friday.pr_head(repo, number)
            out["codeMap"] = {"id": m["id"], "state": m["state"], "headSha": m["headSha"],
                              "current": bool(pr and pr["headSha"] == m["headSha"]), "open": bool(pr and pr["state"] == "OPEN"),
                              "approved": bool(m["approvedAt"]),
                              "drafts": sum(1 for v in m["marks"].values() if isinstance(v, dict) and v.get("draft")),
                              "guiUrl": self._gui(project, f"/code-maps/{m['id']}")}
        return out

    def history(self, project, limit: int = HISTORY) -> list[dict]:
        rows = self.store.q("SELECT id, at, kind, target, friday_status, ok, summary FROM prod_actions WHERE project=? "
                            "ORDER BY id DESC LIMIT ?", (project.key, limit))
        return [{"id": r[0], "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(r[1])), "kind": r[2], "target": r[3],
                 "fridayStatus": r[4], "ok": bool(r[5]), "summary": r[6] or ""} for r in rows]

    def app_name(self, project) -> str | None:
        return self._app(project)

    def _assess_order(self, project, body):
        return self.assess_order(project, body)

    # -- actions ----------------------------------------------------------------------------------------------------
    def act(self, project, body: dict, token: str | None) -> dict:
        """`POST .../friday/actions`: check the token, validate against Friday's data, call Friday, record it."""
        self.check_token(token)
        why = self.reason(project)
        if why is not None:
            raise ProdError(409, "prod_off", why)
        kind = body.get("kind")
        if kind not in KINDS:
            raise ProdError(400, "bad_request", "kind musi być jednym z: " + ", ".join(KINDS) + ".")
        with self.lock:
            method, path, payload, target, summarize = getattr(self, "_" + kind.replace("-", "_"))(project, body)
            status, data, summary, aid = self.send(project, kind, target, method, path, payload, summarize)
        return {"ok": True, "fridayStatus": status, "summary": summary, "action": self._one(aid),
                "guiUrl": self._target_link(project, kind, target)}

    def send(self, project, kind, target, method, path, payload, summarize):
        status, data = self._call(project, kind, target, method, path, payload)
        summary = summarize(data)
        aid = self._record(project, kind, target, method, path, payload, status, True, summary, queue_ref(kind, data))
        return status, data, summary, aid

    # -- "Zgłoś do Friday": a dictated or typed request becomes Friday's issue draft -----------------------------------
    def ask_reason(self, project) -> str | None:
        """Why "Zgłoś do Friday" cannot send for the project now (Polish), None when it can."""
        if not project.ask_friday:
            return ASK_BLOCKED
        why = self.reason(project)
        if why is not None:
            return why
        if not self._app(project):
            return NO_APP
        return None

    def ask(self, project, body: dict, token: str | None) -> dict:
        """`POST .../friday/dictation` {transcript, source: speech|text, draft, target?}: the owner's request (the
        context preamble already in the transcript, exactly as previewed) goes to Friday's `POST /api/dictations`
        {app, transcript, source, draft}; Friday keeps it as an issue draft (`new_items`) and its runner files it."""
        self.check_token(token)
        if not project.ask_friday:
            raise ProdError(403, "ask_blocked", ASK_BLOCKED)
        why = self.reason(project)
        if why is not None:
            raise ProdError(409, "prod_off", why)
        text, source, draft = body.get("transcript"), body.get("source", "text"), body.get("draft", False)
        if not isinstance(text, str) or not text.strip():
            raise ProdError(400, "bad_request", "Napisz albo podyktuj, co Friday ma zrobić.")
        if len(text) > MAX_TRANSCRIPT:
            raise ProdError(400, "too_long", f"Zgłoszenie jest za długie: najwyżej {MAX_TRANSCRIPT} znaków.")
        if source not in ASK_SOURCES:
            raise ProdError(400, "bad_request", "source musi być jednym z: " + ", ".join(ASK_SOURCES) + ".")
        if not isinstance(draft, bool):
            raise ProdError(400, "bad_request", "draft musi być true albo false.")
        target = body.get("target")
        target = target[:120] if isinstance(target, str) and target else "project"
        app = self._app(project)
        if not app:
            raise ProdError(409, "no_app", NO_APP)
        payload = {"app": app, "transcript": text, "source": source, "draft": draft}
        with self.lock:
            status, data, summary, aid = self.send(project, "dictation", target, "POST", "/api/dictations", payload,
                                                    _dictation_summary)
        d = data if isinstance(data, dict) else {}
        return {"ok": True, "fridayStatus": status, "summary": summary, "action": self._one(aid),
                "item": {"id": d.get("id"), "state": d.get("state")}, "guiUrl": self._gui(project, "/items")}

    def _target_link(self, project, kind, target) -> str | None:
        if kind in ("new-item", "dictation", "assess-order", "finding"):
            return self._gui(project, "/items")
        if kind.startswith("codemap"):
            return self._gui(project, f"/code-maps/{target.split('#')[0].split(':')[1]}")
        return self._gui(project, "/decisions")

    def _one(self, aid: int) -> dict:
        r = self.store.q("SELECT id, at, kind, target, friday_status, ok, summary FROM prod_actions WHERE id=?", (aid,))[0]
        return {"id": r[0], "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(r[1])), "kind": r[2], "target": r[3],
                "fridayStatus": r[4], "ok": bool(r[5]), "summary": r[6] or ""}

    def _record(self, project, kind, target, method, path, payload, status, ok, summary, ref=None) -> int:
        with self.store.lock:
            cur = self.store.conn.execute(
                "INSERT INTO prod_actions (project, at, kind, target, method, path, body, friday_status, ok, summary, "
                "friday_ref) VALUES (?,?,?,?,?,?,?,?,?,?,?)", (project.key, time.time(), kind, target, method, path,
                                                 json.dumps(payload, ensure_ascii=False), status, int(ok), summary, ref))
            return cur.lastrowid

    def _call(self, project, kind, target, method, path, payload) -> tuple[int, object]:
        """One request to Friday: `X-FRIDAY: 1`, no `Origin`, `X-Forwarded-User: codecity`, 15 s. Friday's errors and
        a failed connection are recorded and raised as ProdError with a Polish message."""
        url = self.conf.friday_api + path
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(url, data=data, method=method, headers={
            "Content-Type": "application/json; charset=utf-8", "Accept": "application/json",
            "X-FRIDAY": "1", "X-Forwarded-User": ACTOR, "User-Agent": "CodeCity-prod"})
        try:
            with _OPENER.open(req, timeout=TIMEOUT) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            with e:
                status, raw = e.code, e.read()
            msg = _friday_error(status, _parse(raw))
            self._record(project, kind, target, method, path, payload, status, False, msg)
            raise ProdError(502, "friday_rejected", msg, fridayStatus=status) from None
        except (TimeoutError, socket.timeout):
            msg = (f"Friday nie odpowiedział w {TIMEOUT} s. Sprawdź w Friday, czy akcja się wykonała, zanim ją "
                   "powtórzysz.")
            self._record(project, kind, target, method, path, payload, None, False, msg)
            raise ProdError(504, "friday_timeout", msg) from None
        except (urllib.error.URLError, OSError) as e:
            reason = getattr(e, "reason", e)
            if isinstance(reason, (TimeoutError, socket.timeout)):
                msg = (f"Friday nie odpowiedział w {TIMEOUT} s. Sprawdź w Friday, czy akcja się wykonała, zanim ją "
                       "powtórzysz.")
                self._record(project, kind, target, method, path, payload, None, False, msg)
                raise ProdError(504, "friday_timeout", msg) from None
            msg = f"Nie udało się połączyć z Friday ({type(reason).__name__}). Akcja nie została wykonana."
            self._record(project, kind, target, method, path, payload, None, False, msg)
            raise ProdError(502, "friday_unreachable", msg) from None
        return status, _parse(raw)

    # -- one method per kind: validation against Friday's data and the request -------------------------------------
    def _pr_number(self, body) -> int:
        pr = body.get("prId")
        if not isinstance(pr, str) or not pr.isdigit():
            raise ProdError(400, "bad_request", "Podaj prId PR-a z Friday (hipotetyczne PR-y nie trafiają do Friday).")
        return int(pr)

    def _review_answer(self, project, body):
        """The turn's review findings chosen for a fix (`eventIds`, review events `r<reviewId>-<index>`) answer
        Friday's open `review` decision of the PR: `fix` with those findings, or `ignore` when none is chosen."""
        repo, number = project.friday_repo, self._pr_number(body)
        ids = body.get("eventIds") if body.get("eventIds") is not None else []
        if not isinstance(ids, list) or not all(isinstance(x, str) for x in ids):
            raise ProdError(400, "bad_request", "eventIds musi być listą identyfikatorów zgłoszeń.")
        d = self.friday.open_review_decision(repo, number)
        if d is None:
            raise ProdError(409, "not_waiting", NOT_WAITING)
        raw = self.friday.pr(repo, number)
        rv = (raw or {}).get("review")
        if not rv or not d["headSha"] or rv["headSha"] != d["headSha"]:
            raise ProdError(409, "stale_review", _STALE_REVIEW)
        found = []
        for eid in dict.fromkeys(ids):
            m = REVIEW_EVENT.match(eid)
            if not m or int(m.group(1)) != rv["id"] or int(m.group(2)) >= len(rv["findings"]):
                raise ProdError(400, "bad_event", f"Zgłoszenie {eid} nie jest uwagą recenzji, o którą pyta Friday.")
            found.append(int(m.group(2)))
        if len(found) > MAX_FINDINGS:
            raise ProdError(400, "too_many", f"Friday przyjmuje najwyżej {MAX_FINDINGS} uwag w jednej odpowiedzi.")
        option = "fix" if found else "ignore"
        keys = {o["key"] for o in d["options"]}
        if option not in keys:
            raise ProdError(409, "no_option", f"Pytanie Friday nie ma odpowiedzi „{option}”.")
        payload = {"option": option, "findings": sorted(found)} if found else {"option": option}
        target = f"decision:{d['id']}#{number}"
        return "POST", f"/api/decisions/{d['id']}/answers", payload, target, _answer_summary(d["id"], option, len(found))

    def _decision_answer(self, project, body):
        """An open decision of the project (the owner's view, "Czeka na Ciebie") answered with one of its options."""
        try:
            did = int(body.get("decisionId"))
        except (TypeError, ValueError):
            raise ProdError(400, "bad_request", "Podaj decisionId.") from None
        option = body.get("option")
        d = self.friday.decision(did)
        if d is None or d["repo"] != project.friday_repo:
            raise ProdError(404, "not_found", f"Friday nie ma decyzji #{did} w tym projekcie.")
        if d["state"] != "open":
            raise ProdError(409, "not_waiting", "Friday nie czeka już na tę decyzję (ktoś na nią odpowiedział albo ją wycofano).")
        if not isinstance(option, str) or option not in {o["key"] for o in d["options"]}:
            raise ProdError(400, "bad_option", "Wybierz jedną z odpowiedzi tej decyzji.")
        target = f"decision:{did}" + (f"#{d['number']}" if d["number"] is not None else "")
        return "POST", f"/api/decisions/{did}/answers", {"option": option}, target, _answer_summary(did, option, None)

    def _codemap_reaction(self, project, body):
        """A reaction to a finding of a code map (a draft in Friday until the map's review is sent)."""
        try:
            mid = int(body.get("codeMapId"))
        except (TypeError, ValueError):
            raise ProdError(400, "bad_request", "Podaj codeMapId.") from None
        fid, action = body.get("finding"), body.get("action")
        if action not in CODEMAP_ACTIONS:
            raise ProdError(400, "bad_action", "action musi być jednym z: fix, ignore, issue.")
        m = self._current_map(project, mid)
        if not isinstance(fid, str) or not any(f["id"] == fid for f in m["findings"]):
            raise ProdError(404, "not_found", f"Mapa kodu #{mid} nie ma uwagi {fid}.")
        mark = m["marks"].get(fid)
        if isinstance(mark, dict) and not mark.get("draft"):
            raise ProdError(409, "already_sent", "Ta uwaga ma już wysłaną reakcję w Friday.")
        payload = {"finding": fid, "action": action, "note": "", "remember": "none"}
        word = {"fix": "popraw", "ignore": "ignoruj", "issue": "zgłoś jako issue"}[action]
        return ("POST", f"/api/code-maps/{mid}/reactions", payload, f"codemap:{mid}#{fid}",
                lambda _d: f"Szkic reakcji „{word}” zapisany w mapie kodu #{mid}; Friday wyśle go przy „Odbierz budowę”.")

    def _codemap_approve(self, project, body):
        """"Odbierz budowę" on a PR with a code map: its newest map is approved (`PUT .../approval`); when reactions
        wait as drafts, the map's review is sent instead (`POST .../reviews`): fixes as one fixup, issues queued, and
        the map approved only when there is no fix."""
        number = self._pr_number(body)
        m = self.friday.code_map(repo=project.friday_repo, number=number)
        if m is None:
            raise ProdError(409, "no_code_map", "Ten PR nie ma mapy kodu w Friday.")
        m = self._current_map(project, m["id"])
        drafts = sum(1 for v in m["marks"].values() if isinstance(v, dict) and v.get("draft"))
        if not drafts and m["approvedAt"]:
            raise ProdError(409, "nothing_to_do", "Mapa kodu tego commita jest już zatwierdzona.")
        target = f"codemap:{m['id']}#{number}"
        if drafts:
            return "POST", f"/api/code-maps/{m['id']}/reviews", {}, target, _review_summary(m["id"])
        return ("PUT", f"/api/code-maps/{m['id']}/approval", {}, target,
                lambda _d: f"Mapa kodu #{m['id']} zatwierdzona: bramka „Mapa kodu” zwolniona.")

    def _current_map(self, project, mid: int) -> dict:
        m = self.friday.code_map(mid=mid)
        if m is None or m["repo"] != project.friday_repo:
            raise ProdError(404, "not_found", f"Friday nie ma mapy kodu #{mid} w tym projekcie.")
        if m["state"] != "done":
            raise ProdError(409, "map_not_ready", "Mapa kodu jeszcze się liczy.")
        pr = self.friday.pr_head(m["repo"], m["number"])
        if pr is None or pr["headSha"] != m["headSha"]:
            raise ProdError(409, "stale_map", "Mapa kodu dotyczy starszego commita PR-a: poczekaj na nową.")
        if pr["state"] != "OPEN":
            raise ProdError(409, "pr_closed", "PR nie jest otwarty.")
        return m

    def _new_item(self, project, body):
        """"Zleć refaktor": the estate's refactor order (built here from the same template as the draft, never taken
        from the browser) becomes a new item in Friday's queue; Friday's runner files it on GitHub."""
        area = body.get("areaId")
        if not isinstance(area, str) or not area:
            raise ProdError(400, "bad_request", "Podaj areaId osiedla.")
        if self.owner is None:
            raise ProdError(409, "prod_off", "Ten serwer nie przygotowuje zleceń refaktoru.")
        d = self.owner.refactor_draft(project, area)
        app = self._app(project)
        if not app:
            raise ProdError(409, "no_app", NO_APP)
        payload = {"app": app, "repo": project.friday_repo, "title": d["title"], "body": d["body"],
                   "type": d.get("type") or "improvement", "components": list(d.get("components") or [])}
        return ("POST", "/api/new-items", payload, f"area:{area}",
                lambda data: f"Zgłoszenie #{(data or {}).get('id', '?')} w kolejce Friday; issue na GitHubie założy runner.")

    def assess_order(self, project, body):
        """Options the owner chose from a finished refactor assessment become one item in Friday's queue (an issue on
        GitHub); with `implement` Friday also starts the work."""
        if not project.ask_friday:
            raise ProdError(403, "ask_blocked", ASK_BLOCKED)
        aid, ids, note, implement = body.get("assessmentId"), body.get("options"), body.get("note", ""), body.get("implement", False)
        if not isinstance(aid, int) or isinstance(aid, bool) or not isinstance(note, str) or not isinstance(implement, bool):
            raise ProdError(400, "bad_request", "Podaj assessmentId, options, note i implement.")
        if not isinstance(ids, list) or not ids or not all(isinstance(x, str) for x in ids):
            raise ProdError(400, "bad_request", "Wybierz co najmniej jedną opcję.")
        a = self.friday.assessment(aid)
        if a is None or a["repo"] != project.friday_repo:
            raise ProdError(404, "not_found", f"Friday nie ma oceny #{aid} w tym projekcie.")
        if a["state"] != "done" or not a["data"]:
            raise ProdError(409, "not_ready", "Ta ocena nie jest gotowa.")
        ids = list(dict.fromkeys(ids))
        known = {o.get("id") for o in [*(a["data"]["options"] or []), *(a["data"].get("cleanups") or [])]}
        if any(i not in known for i in ids):
            raise ProdError(400, "bad_option", "Wybierz opcje z tej oceny.")
        if {i for o in a["orders"] for i in o["options"] or []} & set(ids):
            raise ProdError(409, "already_sent", "Ta opcja jest już zlecona we Friday.")
        payload = {"options": ids, "destination": "issue", "note": note[:2000], "implement": implement}
        return ("POST", f"/api/refactor-assessments/{aid}/orders", payload, f"assessment:{aid}",
                lambda d: f"Zgłoszenie #{(d or {}).get('issue', '?')} w kolejce Friday; issue na GitHubie założy runner.")


def queue_ref(kind: str, data) -> int | None:
    """The id of the item Friday queued (`new_items.id`) from its answer: `{id}` of `POST /api/new-items`, `{issue}`
    of an assessment's order (`id` there is the order's own)."""
    v = (data or {}).get("issue" if kind == "assess-order" else "id") if isinstance(data, dict) else None
    return v if isinstance(v, int) and not isinstance(v, bool) and kind in QUEUE_KINDS else None


# actions whose answer is an item of Friday's queue
QUEUE_KINDS = ("finding", "assess-order", "new-item", "dictation")

_STALE_REVIEW = ("Friday pyta o recenzję innego commita niż ta, z której pochodzą uwagi w Code City: odśwież turę "
                 "albo odpowiedz w Friday.")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):        # a write is never re-sent somewhere else
        return None


# no proxies from the environment (Friday is a local service) and no redirects
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def _parse(raw: bytes):
    try:
        return json.loads(raw) if raw else None
    except ValueError:
        return None


def _answer_summary(did, option, n):
    def f(_data):
        what = f"„{option}”" + (f" z {n} {'uwagą' if n == 1 else 'uwagami'}" if n else "")
        return f"Odpowiedź {what} zapisana w decyzji #{did}; wykona ją runner Friday w najbliższym cyklu."
    return f


def _dictation_summary(data):
    d = data if isinstance(data, dict) else {}
    return f"Friday analizuje zgłoszenie #{d.get('id', '?')}; issue na GitHubie założy runner."


def _review_summary(mid):
    def f(data):
        d = data if isinstance(data, dict) else {}
        parts = [f"poprawki: {d.get('fixes', 0)}" + (f" (praca #{d['work']})" if d.get("work") else ""),
                 f"issues: {d.get('issues', 0)}", f"zignorowane: {d.get('ignored', 0)}"]
        tail = "mapa zatwierdzona" if d.get("approved") else "mapa czeka na commit po poprawce"
        return f"Recenzja mapy kodu #{mid} wysłana: {', '.join(parts)}; {tail}."
    return f


def _friday_error(status: int, data) -> str:
    """Friday's error (`{"error": "..."}`, Polish already) as a friendly sentence."""
    err = data.get("error") if isinstance(data, dict) else None
    text = err if isinstance(err, str) else (err.get("message") if isinstance(err, dict) else None) or ""
    text = str(text)[:300]
    if status == 403:
        return f"Friday odrzucił żądanie (zabezpieczenie zapisu): {text or 'brak szczegółów'}."
    if status == 404:
        return f"Friday nie zna tego elementu: {text or 'nie znaleziono'}."
    if status == 409:
        return f"Friday nie wykonał akcji, bo stan się zmienił: {text or 'konflikt'}."
    if status in (400, 422):
        return f"Friday nie przyjął akcji: {text or 'zły kształt żądania'}."
    if status >= 500:
        return f"Friday zgłosił błąd serwera ({status}): {text or 'brak szczegółów'}. Sprawdź w Friday, czy akcja się wykonała."
    return f"Friday odpowiedział {status}: {text or 'brak szczegółów'}."
