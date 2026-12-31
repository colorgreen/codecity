"""Estate split (docs/contract.md, "Estate split: a package plan from Friday"): a big estate is assessed as a coarse block
by Friday's stage `assess` (kind `package`); the owner decides per proposed estate, sends instructions as a new version
or approves the plan, and Friday queues one issue per estate, chained in the order of the plan's steps.

Code City never calls a model and keeps no plan of its own: ordering goes through Friday's HTTP API (the switches of
assess.py and findings.py), reading through Friday's database (read-only, friday.py). The town after a plan is the
refactor machinery of a scenario (refactor.py) fed with the plan's `moves`, cached by the plan's content. Example plans
in Friday's `data` shape may lie in `local/scenarios/<project>/*.json` (scenarios.load_plans): they are shown and
drawn like Friday's, but never ordered.
"""
from __future__ import annotations

import re
import urllib.parse

from . import refactor, scenarios
from .assess import ASSESS_HEADER, BLOCKED, OFF
from .gitrepo import GitError
from .multirepo import open_repo
from .prod import ProdError
from .sensitive import is_sensitive

KIND = "package"
MIN_FILES = 8                 # Friday refuses a package with fewer code files (pa_stages.assess_package_facts.MIN_FILES)
MAX_FILES = 400
CODE = re.compile(r"\.(py|ts|tsx|js|jsx|mjs|cjs|mts|cts)$")
MAX_NOTE, MAX_ESTATE_NOTE = 2000, 1000     # Friday's limits (pa_stages.assess_package)
MAX_ESTATES = 8
VERDICTS = ("keep", "drop", "change")
ESTATE_ID = re.compile(r"[a-z][a-z0-9_-]{0,23}")
ORDERS_OFF = "Zlecanie podziału jest wyłączone ([friday] orders w konfiguracji)."
EXAMPLE = ("To przykład (bez Friday), zapisany w pliku: zlecić można tylko plan, który przygotował Friday. Zleć ocenę "
           "osiedla, gdy Friday ją obsługuje.")
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def clean(text: str) -> str:
    """The owner's note as Friday gets it: no control characters, trimmed (Friday collapses whitespace itself)."""
    return CONTROL.sub(" ", text).strip()


def is_example(aid: str) -> bool:
    return aid.startswith("x-")


class SplitService:
    def __init__(self, conf, friday_db, prod, assess, worlds, turns):
        self.conf, self.friday, self.prod, self.assess, self.worlds, self.turns = conf, friday_db, prod, assess, worlds, turns

    # -- switches -----------------------------------------------------------------------------------------------------
    def orders_reason(self, project) -> str | None:
        """Why the final order of a plan cannot go to Friday (Polish), None when it can (`[friday] orders`)."""
        c = self.conf
        if not project.ask_friday:
            return BLOCKED
        if not c.friday_orders:
            return ORDERS_OFF
        if not c.friday_api or urllib.parse.urlsplit(c.friday_api).scheme not in ("http", "https"):
            return "Zlecanie wymaga adresu Friday ([friday] api) w konfiguracji."
        if not (project.friday_repo and self.friday and self.friday.available()):
            return "Zlecanie wymaga bazy Friday i friday_repo projektu."
        return None

    def _db(self, project) -> bool:
        return bool(project.friday_repo and self.friday and self.friday.available())

    # -- reading --------------------------------------------------------------------------------------------------------
    def same_tree(self, project, pairs: list[tuple[str, str, str]]) -> tuple[set, set]:
        """(assessed commit, commit now, directory) where the directory's tree is the same at both, and the ones whose
        assessed commit the repository does not have (not known)."""
        out = {x for x in pairs if x[0] == x[1]}
        ask = [x for x in pairs if x[0] != x[1]]
        if not ask:
            return out, set()
        git = open_repo(project)
        unknown = {x for x in ask if not git.has_commit(x[0])}
        for a, b, p in ask:
            if (a, b, p) in unknown:
                continue
            try:
                got = git._text(["rev-parse", "--verify", "--quiet", f"{a}:{p}", f"{b}:{p}"], check=False).split()
            except GitError:
                continue
            if len(got) == 2 and got[0] == got[1]:
                out.add((a, b, p))
        return out, unknown

    def _head(self, project) -> str | None:
        try:
            return open_repo(project).resolve(project.ref) or None
        except GitError:
            return None

    def examples(self, project, path: str | None) -> list[dict]:
        """Example plans of the project (for one directory), as assessment rows marked `example`."""
        rows = [p for p in scenarios.load_plans(self.conf.scenarios_dir, project.key) if path is None or p["path"] == path]
        head = self._head(project)
        flags = self._flags(project, head, [(p["sha"], p["path"]) for p in rows])
        return [{"id": p["id"], "repo": project.friday_repo if isinstance(project.friday_repo, str) else None, "number": None, "kind": KIND, "path": p["path"], "symbol": "",
                 "line": None, "focus": "", "state": "done", "requestedAt": None, "finishedAt": p["finishedAt"], "sha": p["sha"],
                 "error": None, "atHead": flags[(p["sha"], p["path"])],
                 "verdict": p["data"].get("verdict"), "summary": p["data"].get("summary"), "orders": [], "example": True,
                 "parent": None, "request": {}} for p in rows]

    def at_head(self, project, rows: list[dict]) -> list[dict]:
        """`atHead` of package rows: the directory is the same now as at the assessed commit."""
        head = self._head(project)
        flags = self._flags(project, head, [(r["sha"], r["path"]) for r in rows])
        return [{**r, "atHead": flags[(r["sha"], r["path"])]} for r in rows]

    def _flags(self, project, head: str | None, pairs: list[tuple[str | None, str]]) -> dict:
        """(assessed commit, directory) -> the same tree now (True / False), None when not known."""
        ask = [(s, head, p) for s, p in pairs if s and head]
        same, unknown = self.same_tree(project, ask)
        return {(s, p): None if not s or not head or (s, head, p) in unknown else (s, head, p) in same for s, p in pairs}

    def plan(self, project, aid: str) -> dict:
        """`GET .../assessments/{id}` of a package plan: the row, `data`, the versions, the owner's instructions of this
        version, whether it is the newest, and the state of the issues ordered from its estates."""
        if is_example(aid):
            p = scenarios.find_plan(self.conf.scenarios_dir, project.key, aid)
            if p is None:
                raise ProdError(404, "not_found", f"Nie ma przykładu {aid}.")
            row = self.examples(project, p["path"])
            row = next(r for r in row if r["id"] == aid)
            return {**row, "data": p["data"], "revision": 1, "revisions": [aid], "newest": True, "issues": {}}
        a = self.friday.assessment(int(aid)) if aid.isdigit() and self._db(project) else None
        if a is None or a["repo"] != project.friday_repo:
            raise ProdError(404, "not_found", f"Friday nie ma oceny #{aid} w tym projekcie.")
        a = self.at_head(project, [a])[0]
        chain = self.friday.assessment_chain(a["id"])
        ids = [x["id"] for x in chain] or [a["id"]]
        newest = ids[-1] == a["id"]
        issues = self._issues(chain or [a])
        return {**a, "example": False, "revision": ids.index(a["id"]) + 1 if a["id"] in ids else 1, "revisions": ids,
                "newest": newest, "request": a.get("request") or {}, "issues": issues}

    def _issues(self, chain: list[dict]) -> dict:
        """Estate id -> its queued item in Friday (`{id, state, number, title, url}`), from the orders of every version."""
        pairs = [(eid, i) for a in chain for o in a.get("orders") or [] for eid, i in zip(o.get("options") or [], o.get("issues") or [])]
        got = self.friday.queued_items([i for _e, i in pairs]) if pairs else {}
        return {eid: {"id": i, **got.get(i, {"state": "queued", "number": None, "title": "", "url": None})} for eid, i in pairs}

    # -- ordering an assessment (kind package) ------------------------------------------------------------------------
    def payload(self, project, body: dict) -> dict:
        """`POST .../assessments` with `kind: "package"`, validated against the map and Friday's data before Friday is
        called: {kind, path, refresh?, revise?, note?, estateNotes?} -> Friday's body."""
        path, refresh = body.get("path"), body.get("refresh", False)
        revise, note, notes = body.get("revise"), body.get("note", ""), body.get("estateNotes")

        def bad(msg):
            return ProdError(400, "bad_request", msg)
        if not isinstance(path, str) or not path.strip("/") or path.startswith("/") or ".." in path.split("/"):
            raise bad("Podaj katalog osiedla.")
        path = path.strip("/")
        if is_sensitive(path + "/"):
            raise ProdError(403, "sensitive", "Ten katalog może zawierać dane poufne i nie jest oceniany.")
        for k in ("symbol", "line", "focus", "prId"):
            if body.get(k) not in (None, ""):
                raise bad(f"Ocena osiedla nie przyjmuje pola {k} (zawsze cały katalog na gałęzi mapy).")
        if not isinstance(refresh, bool):
            raise bad("refresh musi być true albo false.")
        if not isinstance(note, str):
            raise bad("note musi być tekstem.")
        note = clean(note)
        if len(note) > MAX_NOTE:
            raise ProdError(400, "too_long", f"Polecenie jest za długie: najwyżej {MAX_NOTE} znaków.")
        self._check_dir(project, path)
        out = {"repo": project.friday_repo, "kind": KIND, "path": path, "refresh": refresh}
        if revise is not None:
            if not isinstance(revise, int) or isinstance(revise, bool) or revise < 1:
                raise bad("revise musi być numerem oceny z Friday (przykładu nie da się poprawić).")
            parent = self._parent(project, revise, path)
            got = self._notes(notes, parent)
            if not note and not got:
                raise bad("Nowa wersja potrzebuje polecenia: notatki albo decyzji przy osiedlach.")
            out["parent"] = revise                    # Friday's name of the field
            if got:
                out["estateNotes"] = got
        elif notes not in (None, []):
            raise bad("Decyzje przy osiedlach wysyła się tylko jako nowa wersja planu (revise).")
        if note:
            out["note"] = note
        return out

    def _check_dir(self, project, path: str) -> None:
        built, sc, _ = self.worlds.get(project)
        if not any(a["path"] == path for a in built.world["areas"]):
            raise ProdError(404, "not_found", f"Na mapie nie ma osiedla {path}.")
        n = sum(1 for f in sc.tracked if f.startswith(path + "/") and CODE.search(f) and not is_sensitive(f))
        if n < MIN_FILES:
            raise ProdError(400, "too_small", f"Za małe osiedle do podziału: {n} plików kodu, Friday dzieli od {MIN_FILES}.")
        if n > MAX_FILES:
            raise ProdError(400, "too_big", f"Za duże osiedle: {n} plików kodu, Friday ocenia najwyżej {MAX_FILES}; wybierz mniejsze.")

    def _parent(self, project, aid: int, path: str) -> dict:
        a = self.friday.assessment(aid) if self._db(project) else None
        if a is None or a["repo"] != project.friday_repo:
            raise ProdError(404, "not_found", f"Friday nie ma oceny #{aid} w tym projekcie.")
        if a["kind"] != KIND or a["path"] != path:
            raise ProdError(400, "bad_request", f"Ocena #{aid} nie dotyczy podziału osiedla {path}.")
        if a["state"] != "done" or not a["data"]:
            raise ProdError(409, "not_ready", "Ta wersja planu nie jest gotowa: popraw gotową.")
        chain = self.friday.assessment_chain(aid)
        if chain and chain[-1]["id"] != aid:
            raise ProdError(409, "stale_version", f"Jest nowsza wersja planu (#{chain[-1]['id']}): popraw ją.")
        return {**a, "_ordered": {i for x in chain or [a] for o in x["orders"] for i in o["options"] or []}}

    @staticmethod
    def _notes(raw, parent: dict) -> list[dict]:
        if raw is None:
            return []
        if not isinstance(raw, list) or len(raw) > 2 * MAX_ESTATES:
            raise ProdError(400, "bad_request", "estateNotes: lista {estate, verdict, note}.")
        known = {e.get("id") for e in (parent["data"] or {}).get("estates") or []}
        out, seen = [], set()
        for n in raw:
            if not isinstance(n, dict) or not isinstance(n.get("estate"), str) or not isinstance(n.get("note", ""), str):
                raise ProdError(400, "bad_request", "estateNotes: lista {estate, verdict, note}.")
            eid, verdict, note = n["estate"], n.get("verdict"), clean(n.get("note", ""))
            if not ESTATE_ID.fullmatch(eid) or eid not in known:
                raise ProdError(400, "bad_estate", f"W tej wersji planu nie ma osiedla „{eid[:40]}”.")
            if eid in seen:
                raise ProdError(400, "bad_request", f"Osiedle „{eid}” ma dwie decyzje.")
            if verdict not in VERDICTS:
                raise ProdError(400, "bad_request", "verdict musi być jednym z: keep, drop, change.")
            if verdict == "change" and not note:
                raise ProdError(400, "bad_request", f"Przy „Zmień” napisz, co zmienić w osiedlu „{eid}”.")
            if len(note) > MAX_ESTATE_NOTE:
                raise ProdError(400, "too_long", f"Notatka przy osiedlu jest za długa: najwyżej {MAX_ESTATE_NOTE} znaków.")
            if verdict != "keep" and eid in parent["_ordered"]:
                raise ProdError(409, "already_sent", f"Osiedle „{eid}” jest już zlecone: zostaje bez zmian.")
            seen.add(eid)
            out.append({"estate": eid, "verdict": verdict, **({"note": note} if note else {})})
        return out

    def order(self, project, body: dict, header: str | None) -> dict:
        """The order of a package assessment: Friday's `POST /api/refactor-assessments`, recorded like every call."""
        if header != "1":
            raise ProdError(403, "assess_header", f"Brak nagłówka {ASSESS_HEADER}.")
        why = self.assess.reason(project)
        if why is not None:
            raise ProdError(403 if not project.ask_friday else 409, "assess_off", why)
        payload = self.payload(project, body)
        target = f"package:{payload['path']}" + (f"#v{payload['parent']}" if "parent" in payload else "")
        with self.prod.lock:
            try:
                _st, data, _sum, _aid = self.prod.send(
                    project, "assessment", target, "POST", "/api/refactor-assessments", payload,
                    lambda d: (f"Nowa wersja planu podziału #{_id(d) or '?'} zlecona" if "parent" in payload
                               else f"Ocena osiedla #{_id(d) or '?'} zlecona") + "; Friday zaczyna od razu.")
            except ProdError as e:
                raise old_friday(e) from None
        if _id(data) is None:
            raise ProdError(502, "friday_rejected", "Friday nie podał numeru oceny.")
        return {"id": _id(data)}

    # -- the final decision: the plan's estates as issues -------------------------------------------------------------
    def approve(self, project, aid: str, body: dict, header: str | None) -> dict:
        """`POST .../assessments/{id}/orders` {options?: [estate ids], implement, note?}: Friday's
        `POST /api/refactor-assessments/{id}/orders` {options, destination: "issue", note, implement}."""
        if header != "1":
            raise ProdError(403, "assess_header", f"Brak nagłówka {ASSESS_HEADER}.")
        if is_example(aid):
            raise ProdError(409, "example", EXAMPLE)
        why = self.orders_reason(project)
        if why is not None:
            raise ProdError(403 if not project.ask_friday else 409, "orders_off", why)
        opts, implement, note = body.get("options"), body.get("implement"), body.get("note", "")
        if not isinstance(implement, bool):
            raise ProdError(400, "bad_request", "implement musi być true albo false.")
        if not isinstance(note, str) or len(clean(note)) > MAX_NOTE:
            raise ProdError(400, "bad_request", f"note: tekst, najwyżej {MAX_NOTE} znaków.")
        if opts is not None and (not isinstance(opts, list) or not all(isinstance(x, str) for x in opts)):
            raise ProdError(400, "bad_request", "options: lista id osiedli.")
        a = self.friday.assessment(int(aid)) if aid.isdigit() else None
        if a is None or a["repo"] != project.friday_repo or a["kind"] != KIND:
            raise ProdError(404, "not_found", f"Friday nie ma planu podziału #{aid} w tym projekcie.")
        if a["state"] != "done" or not a["data"]:
            raise ProdError(409, "not_ready", "Ten plan nie jest gotowy.")
        chain = self.friday.assessment_chain(a["id"])
        if chain and chain[-1]["id"] != a["id"]:
            raise ProdError(409, "stale_version", f"Jest nowsza wersja planu (#{chain[-1]['id']}): zatwierdź ją.")
        estates = [e.get("id") for e in a["data"].get("estates") or []]
        if not estates:
            raise ProdError(409, "nothing_to_do", "Ten plan nie ma osiedli do wydzielenia.")
        done = {i for x in chain or [a] for o in x["orders"] for i in o["options"] or []}
        wanted = list(dict.fromkeys(opts)) if opts else [e for e in estates if e not in done]
        if any(i not in estates for i in wanted):
            raise ProdError(400, "bad_estate", "Wybierz osiedla z tej wersji planu.")
        if not wanted or set(wanted) & done:
            raise ProdError(409, "already_sent", "To osiedle jest już zlecone we Friday." if wanted else "Wszystkie osiedla są już zlecone.")
        step = {s.get("estate"): s.get("step") for s in a["data"].get("steps") or [] if isinstance(s.get("step"), int)}
        order = sorted((e for e in estates if e in wanted), key=lambda e: (step.get(e, 10 ** 6), estates.index(e)))
        payload = {"options": order, "destination": "issue", "note": clean(note), "implement": implement}
        n = len(payload["options"])
        with self.prod.lock:
            _st, data, summary, _aid = self.prod.send(
                project, "split-order", f"assessment:{a['id']}", "POST", f"/api/refactor-assessments/{a['id']}/orders", payload,
                lambda d: f"{n} {'zgłoszenie' if n == 1 else 'zgłoszenia' if n < 5 else 'zgłoszeń'} w kolejce Friday, po kolei"
                          + (": " + ", ".join(f"#{i}" for i in (d or {}).get("issues") or []) if (d or {}).get("issues") else "")
                          + ("; implementacja kroku rusza po scaleniu poprzedniego." if implement else "; issue na GitHubie założy runner."))
        d = data if isinstance(data, dict) else {}
        return {"ok": True, "summary": summary, "issues": [i for i in d.get("issues") or [] if isinstance(i, int)],
                "sequence": d.get("sequence") if isinstance(d.get("sequence"), str) else None}

    # -- the town after the plan ----------------------------------------------------------------------------------------
    def refactor_of(self, project, aid: str, sc) -> tuple[refactor.Refactor, dict]:
        """The plan as a refactor proposal (its `moves`, plus the new package's `__init__.py` in Python), checked against
        the scanned commit: 409 `plan_stale` with both commits when its files do not fit the map."""
        p = self.plan(project, aid)
        data = p.get("data") or {}
        if p["state"] != "done" or not data:
            raise ProdError(409, "not_ready", "Ten plan nie jest gotowy.")
        moves = [m for m in data.get("moves") or [] if isinstance(m, dict)]
        # in step order: the new sub-estates are laid out in the estate in that order (refactor.splits)
        step = {s.get("estate"): s.get("step") for s in data.get("steps") or []
                if isinstance(s, dict) and isinstance(s.get("step"), int)}
        ids = [e.get("id") for e in data.get("estates") or [] if isinstance(e, dict)]
        moves.sort(key=lambda m: (step.get(m.get("estate"), 10 ** 6),
                                  ids.index(m.get("estate")) if m.get("estate") in ids else len(ids)))
        if data.get("verdict") != "change" or not moves:
            raise ProdError(404, "no_after_world", "Ten plan zostawia osiedle, jakie jest: nie ma miasta po zmianie.")
        facts = data.get("facts") or {}
        adds = []
        if facts.get("module"):
            for e in data.get("estates") or []:
                init = f"{e.get('dir')}/__init__.py"
                if isinstance(e.get("dir"), str) and init not in sc.tracked and all(m.get("to") != init for m in moves):
                    adds.append({"path": init, "nloc": 1, "kind": None, "imports": []})
        try:
            rf = refactor.parse({"moves": [{"from": m.get("from"), "to": m.get("to")} for m in moves], "adds": adds,
                                 "note": data.get("summary") if isinstance(data.get("summary"), str) else None})
            refactor.validate(rf, sc)
        except refactor.RefactorError as e:
            raise ProdError(409, "plan_stale", stale_text(p.get("sha"), sc.sha, e.message)) from None
        return rf, p

    def after_world(self, project, aid: str):
        built, sc, _ = self.worlds.get(project)
        rf, _p = self.refactor_of(project, aid, sc)
        try:
            return self.turns.afters.get(project, built, sc, rf)
        except refactor.RefactorError as e:
            raise ProdError(409, "plan_stale", stale_text(_p.get("sha"), sc.sha, e.message)) from None


def stale_text(assessed: str | None, now: str, why: str) -> str:
    when = (f"Plan oceniono na commicie {assessed[:7]}, a mapa pokazuje {now[:7]}" if assessed and assessed != now
            else f"Plan nie pasuje do mapy (commit {now[:7]})")
    return f"{when}: {why} Zleć nową ocenę osiedla."


def _id(data) -> int | None:
    v = data.get("id") if isinstance(data, dict) else None
    return v if isinstance(v, int) and not isinstance(v, bool) else None


_KINDS = re.compile(r"kind:\s*([a-z |]+)")


def old_friday(e: ProdError) -> ProdError:
    """Friday's refusal in plain words when it does not know package assessments yet: an older Friday answers 400 with
    the kinds it knows (`kind: class | function | entity | module`), a newer one 409 while its migration waits."""
    status = e.extra.get("fridayStatus")
    text = e.message
    m = _KINDS.search(text)
    if status in (400, 422) and m and "package" not in m.group(1):
        known = ", ".join(k.strip() for k in m.group(1).split("|") if k.strip())
        return ProdError(502, "friday_no_package",
                         f"Friday nie ma jeszcze oceny osiedli: zna tylko oceny {known}. Wdróż wersję Friday z oceną pakietu "
                         "(kind: package) i zleć ponownie.", fridayStatus=status)
    if status == 409 and "migrac" in text.lower():
        return ProdError(502, "friday_migration", "Friday czeka jeszcze na migrację bazy ocen osiedli (po zakończeniu "
                         "starszego runnera). Zleć za kilka minut.", fridayStatus=status)
    return e
