"""Refactor assessments (docs/contract.md, "Refactor assessments: ordered here, made by Friday"): the owner points at a
class, function, data entity or file; Friday calls the model and keeps the answer. Code City only orders and shows.

Ordering has its own switch, `[friday] assess = true` (needs `[friday] api`), apart from prod mode: an assessment costs
model money but changes no repository and writes nothing to GitHub. Never for `ask_friday = false`. Reading goes through
Friday's database (read-only), like everything Code City reads from Friday. Turning chosen options into work is an
action of prod mode (`assess-order` in prod.py).
"""
from __future__ import annotations

import re
import urllib.parse

from .gitrepo import GitError
from .multirepo import open_repo
from .prod import ProdError
from .sensitive import is_sensitive

# a custom header: a page of another origin cannot send it without a CORS preflight, which this server never grants
ASSESS_HEADER = "X-Codecity-Assess"
KINDS = ("class", "function", "entity", "module")
FOCUS = ("", "extract_class", "strategy", "port", "move_domain", "new_domain", "split_function", "split_entity",
         "value_object", "separate_contract")
SYMBOL = re.compile(r"[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*")
WAITING = ("queued", "running")
OFF = "Oceny refaktoru są wyłączone w konfiguracji ([friday] assess)."
BLOCKED = "Oceny refaktoru są wyłączone dla tego projektu (ask_friday = false w konfiguracji)."


class AssessService:
    def __init__(self, conf, friday_db, prod):
        self.conf, self.friday, self.prod = conf, friday_db, prod
        self.split = None                 # SplitService (split.py): package plans of an estate

    def reason(self, project) -> str | None:
        """Why an assessment cannot be ordered for the project (Polish), None when it can."""
        c = self.conf
        if not project.ask_friday:
            return BLOCKED
        if not c.friday_assess:
            return OFF
        if not c.friday_api or urllib.parse.urlsplit(c.friday_api).scheme not in ("http", "https"):
            return "Oceny refaktoru wymagają adresu Friday ([friday] api) w konfiguracji."
        if not self.friday or not self.friday.available():
            return "Oceny refaktoru wymagają bazy Friday."
        if not project.friday_repo:
            return "Ten projekt nie ma friday_repo: Friday go nie obsługuje."
        return None

    def _heads(self, project, rows) -> dict:
        """number (None = the map's ref) -> its commit now, for `atHead` (is the assessed file still the same)."""
        out = {}
        for n in {r["number"] for r in rows}:
            if n is None:
                try:
                    out[n] = open_repo(project).resolve(project.ref) or None
                except GitError:
                    out[n] = None
            else:
                out[n] = (self.friday.pr_head(project.friday_repo, n) or {}).get("headSha")
        return out

    def _views(self, project, rows) -> list[dict]:
        if self.split is not None and any(r.get("kind") == "package" for r in rows):
            # a directory: the same tree now (split.py); the files as before
            pkg = {r["id"]: r for r in self.split.at_head(project, [r for r in rows if r.get("kind") == "package"])}
            files = iter(self._views(project, [r for r in rows if r.get("kind") != "package"]))
            return [pkg[r["id"]] if r.get("kind") == "package" else next(files) for r in rows]
        heads = self._heads(project, rows)
        pairs = [(r["sha"], heads[r["number"]], r["path"]) for r in rows if r["sha"] and heads[r["number"]]]
        same = self._same_file(project, pairs)
        return [{**r, "atHead": (r["sha"], heads[r["number"]], r["path"]) in same if r["sha"] and heads[r["number"]] else None}
                for r in rows]

    def _same_file(self, project, pairs) -> set:
        """(assessed commit, commit now, path) where the file is the same at both: a commit that does not touch the
        file does not make its assessment old."""
        same, ask = {x for x in pairs if x[0] == x[1]}, [x for x in pairs if x[0] != x[1]]
        if ask:
            try:
                blobs = open_repo(project).read_at([(c, p) for a, b, p in ask for c in (a, b)])
            except GitError:
                return same
            blob = {k: v[0] for k, v in blobs.items()}
            same |= {(a, b, p) for a, b, p in ask if blob.get((a, p)) and blob.get((a, p)) == blob.get((b, p))}
        return same

    def listing(self, project, path: str | None) -> dict:
        """`GET .../assessments?path=`: may one be ordered, its average cost, and the file's assessments: the newest one
        of every question (element, focus, PR)."""
        why = self.reason(project)
        out = {"enabled": why is None, "reason": why, "avgUsd": None, "items": []}
        if self.split is not None:        # the final order of a package plan has the switch of findings (`orders`)
            o = self.split.orders_reason(project)
            out.update(ordersEnabled=o is None, ordersReason=o)
        examples = self.split.examples(project, path) if self.split is not None and path else []
        if not project.friday_repo or not self.friday or not self.friday.available():
            out["items"] = examples
            return out
        out["avgUsd"] = self.friday.stage_costs(project.friday_repo).get("assess")
        if path:
            seen, rows = set(), []
            for r in self.friday.assessments(project.friday_repo, path):
                key = (r["number"], r["kind"], r["symbol"], r["focus"])
                if key not in seen:
                    seen.add(key)
                    rows.append(r)
            out["items"] = self._views(project, rows) + examples
        return out

    def marks(self, project, owner: dict[str, str], ignored: list[str]) -> dict:
        """`GET .../assessment-marks`: per file of the map with an assessment, how many of its proposals still wait for
        the owner: recommended options and cleanups neither ordered nor ignored. `owner`: path -> building."""
        if not project.friday_repo or not self.friday or not self.friday.available():
            return {"items": []}
        rows = [r for r in self.friday.file_assessments(project.friday_repo) if r["path"] in owner and r["data"]]
        gone, out = set(ignored), []
        for r in self._views(project, rows):
            sent = {i for o in r["orders"] for i in o.get("options") or []}
            left = [sum(1 for x in part if x.get("id") not in sent and option_key(r["path"], x) not in gone)
                    for part in ([o for o in r["data"].get("options") or [] if o.get("recommended")],
                                 r["data"].get("cleanups") or [])]
            out.append({"id": r["id"], "path": r["path"], "buildingId": owner[r["path"]], "options": left[0],
                        "cleanups": left[1], "open": sum(left), "atHead": r["atHead"]})
        out.sort(key=lambda x: (-x["open"], x["path"]))
        return {"items": out}

    def source_at(self, project, aid: str, path: str) -> bytes | None:
        """The file as the assessment read it: the lines it names are lines of that version. None when it is gone."""
        a = self.friday.assessment(int(aid)) if aid.isdigit() and self.friday and self.friday.available() else None
        if a is None or a["repo"] != project.friday_repo or a["path"] != path or not a["sha"]:
            return None
        try:
            got = open_repo(project).read_at([(a["sha"], path)]).get((a["sha"], path))
        except GitError:
            return None
        return got[1] if got else None

    def get(self, project, aid: str) -> dict:
        if self.split is not None and (aid.startswith("x-") or self._is_package(aid)):
            return self.split.plan(project, aid)
        a = self.friday.assessment(int(aid)) if aid.isdigit() and self.friday and self.friday.available() else None
        if a is None or a["repo"] != project.friday_repo:
            raise ProdError(404, "not_found", f"Friday nie ma oceny #{aid} w tym projekcie.")
        return self._views(project, [a])[0]

    def _is_package(self, aid: str) -> bool:
        a = self.friday.assessment(int(aid)) if aid.isdigit() and self.friday and self.friday.available() else None
        return bool(a and a["kind"] == "package")

    def order(self, project, body: dict, header: str | None) -> dict:
        """`POST .../assessments` {kind, path, symbol?, line?, focus?, refresh?, prId?}: Friday's
        `POST /api/refactor-assessments`; recorded in the action log like every call to Friday. `kind: "package"` (an
        estate's directory) goes to split.py."""
        if body.get("kind") == "package" and self.split is not None:
            return self.split.order(project, body, header)
        if header != "1":
            raise ProdError(403, "assess_header", f"Brak nagłówka {ASSESS_HEADER}.")
        why = self.reason(project)
        if why is not None:
            raise ProdError(403 if not project.ask_friday else 409, "assess_off", why)
        payload = _payload(project.friday_repo, body)
        target = f"file:{payload['path']}" + (f"#{payload['symbol']}" if payload["symbol"] else "")
        with self.prod.lock:
            _status, data, _summary, _aid = self.prod.send(
                project, "assessment", target, "POST", "/api/refactor-assessments", payload,
                lambda d: f"Ocena refaktoru #{_id(d) or '?'} zlecona; Friday zaczyna od razu.")
        if _id(data) is None:
            raise ProdError(502, "friday_rejected", "Friday nie podał numeru oceny.")
        return {"id": _id(data)}


def option_key(path: str, x: dict) -> str:
    """The key under which a proposal is ignored; the same as the client's `optionKey` (web/src/logic/findings.ts)."""
    return "|".join(("option", path, str(x.get("kind") or ""), str(x.get("title") or "")))[:600]


def _id(data) -> int | None:
    v = data.get("id") if isinstance(data, dict) else None
    return v if isinstance(v, int) else None


def _payload(repo: str, b: dict) -> dict:
    kind, path, symbol, focus = b.get("kind"), b.get("path"), b.get("symbol") or "", b.get("focus") or ""
    line, pr, refresh = b.get("line"), b.get("prId"), b.get("refresh", False)

    def bad(msg):
        return ProdError(400, "bad_request", msg)
    if kind not in KINDS:
        raise bad("kind musi być jednym z: " + ", ".join(KINDS) + ".")
    if not isinstance(path, str) or not path or path.startswith("/") or ".." in path.split("/"):
        raise bad("Podaj ścieżkę pliku.")
    if is_sensitive(path):
        raise ProdError(403, "sensitive", "Ten plik może zawierać dane poufne i nie jest oceniany.")
    if not isinstance(symbol, str) or (kind != "module" and not SYMBOL.fullmatch(symbol)):
        raise bad("Podaj nazwę klasy, funkcji albo encji.")
    if focus not in FOCUS:
        raise bad("focus: nieznany rodzaj opcji.")
    if line is not None and (not isinstance(line, int) or isinstance(line, bool) or line < 1):
        raise bad("line musi być liczbą dodatnią.")
    if not isinstance(refresh, bool):
        raise bad("refresh musi być true albo false.")
    if pr is not None and not (isinstance(pr, str) and pr.isdigit()):
        raise bad("prId musi być numerem PR-a z Friday (hipotetyczne PR-y nie trafiają do Friday).")
    out = {"repo": repo, "kind": kind, "path": path, "symbol": "" if kind == "module" else symbol, "focus": focus,
           "refresh": refresh}
    if line is not None:
        out["line"] = line
    if pr is not None:
        out["number"] = int(pr)
    return out
