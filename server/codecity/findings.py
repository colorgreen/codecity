"""The table "Do poprawy" of a file (docs/contract.md, "Findings of a file"): GitHub issues that name the file (Friday's
database, read-only), findings the owner ignores (kept here), turning one finding into work: an item of Friday's
queue, which its runner files as an issue on GitHub; with `implement` Friday also starts the change. The text of an item
is built here from the map or the assessment, never taken from the browser; and how far Friday got with the work
ordered here ("Work on a building").
"""
from __future__ import annotations

import json
import re
import time
import urllib.parse

from .friday import WORK_PHASES
from .prod import NO_APP, ProdError
from .sensitive import is_sensitive

OFF = "Zlecanie poprawek i zgłoszeń jest wyłączone ([friday] orders w konfiguracji)."
BLOCKED = "Zgłoszenia do Friday są wyłączone dla tego projektu (ask_friday = false w konfiguracji)."
WHAT = {
    "complexity": "Podziel funkcję na mniejsze, z nazwami mówiącymi, co robią.",
    "size": "Podziel plik według odpowiedzialności.",
    "cycle": "Rozerwij cykl: przenieś wspólną część albo odwróć jedną z zależności.",
    "layer": "Przenieś zapis do warstwy usług; endpoint tylko ją woła.",
    "coupling": "Usuń bezpośredni import między komponentami.",
    "tangle": "Rozplącz zależności między katalogami.",
}


_REF = re.compile(r"Zgłoszenie #(\d+)")


def _json(raw) -> dict:
    try:
        d = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        return {}
    return d if isinstance(d, dict) else {}


def smell_key(s: dict) -> str:
    """Stable across commits: the line of a function moves, its name does not."""
    return "|".join(("smell", s["kind"], s["file"], s.get("function") or ""))


def building_of(built) -> dict[str, str]:
    """path -> the building that stands for it (its own, or the one it is an annex of)."""
    owner: dict[str, str] = {}
    for b in built.world["buildings"]:
        for a in b.get("annexes") or []:
            for p in a.get("paths") or [a.get("path")]:
                if p:
                    owner.setdefault(p, b["id"])
        owner[b["path"]] = b["id"]
    return owner


class FindingService:
    def __init__(self, conf, store, friday_db, prod, worlds):
        self.conf, self.store, self.friday, self.prod, self.worlds = conf, store, friday_db, prod, worlds

    def reason(self, project) -> str | None:
        """Why a finding cannot become work for the project (Polish), None when it can."""
        c = self.conf
        if not project.ask_friday:
            return BLOCKED
        if not c.friday_orders:
            return OFF
        if not c.friday_api or urllib.parse.urlsplit(c.friday_api).scheme not in ("http", "https"):
            return "Zlecanie wymaga adresu Friday ([friday] api) w konfiguracji."
        if not self._db(project):
            return "Zlecanie wymaga bazy Friday i friday_repo projektu."
        return None

    def _db(self, project) -> bool:
        return bool(project.friday_repo and self.friday and self.friday.available())

    def ignored(self, project) -> list[str]:
        return [r[0] for r in self.store.q("SELECT key FROM ignored_findings WHERE project=? ORDER BY at", (project.key,))]

    def listing(self, project, path: str | None) -> dict:
        """`GET .../findings?path=`."""
        if not path or is_sensitive(path):
            raise ProdError(400, "bad_path", "Podaj ścieżkę pliku.")
        why = self.reason(project)
        return {"canOrder": why is None, "reason": why, "ignored": self.ignored(project),
                "issues": self.friday.issues_naming(project.friday_repo, path) if self._db(project) else []}

    def work(self, project, built) -> dict:
        """`GET .../work`: the work the owner ordered here on files of the map, as far as Friday got with it
        (docs/contract.md, "Work on a building"). Orders come from Code City's own log (`prod_actions`), their progress
        from Friday's database (read-only)."""
        if not self._db(project):
            return {"items": []}
        owner = building_of(built)
        orders = self._orders(project)
        progress = self.friday.order_progress(project.friday_repo, list({o["ref"] for o in orders}))
        items, seen = [], set()
        for o in orders:                                  # newest first: one row per item of Friday's queue
            st = progress.get(o["ref"])
            if st is None or o["ref"] in seen:
                continue
            seen.add(o["ref"])
            files = [o["path"]] + [f for f in st.pop("changed") if f != o["path"]]
            files = [f for f in files if f in owner and not is_sensitive(f)]
            if files:
                items.append({**st, "kind": o["kind"], "orderedAt": o["at"], "files": files,
                              "buildingIds": list(dict.fromkeys(owner[f] for f in files))})
        rank = {p: i for i, p in enumerate(WORK_PHASES)}
        items.sort(key=lambda x: rank[x["phase"]])        # stable: newest first within a phase
        return {"items": items}

    def _orders(self, project) -> list[dict]:
        """Successful orders of work on one file, newest first, with the id of Friday's queue item they made: recorded
        with it (`friday_ref`), else for older rows the item with the same title, else the number in the summary."""
        rows = self.store.q("SELECT id, at, kind, target, body, summary, friday_ref FROM prod_actions WHERE project=? AND "
                            "ok=1 AND kind IN ('finding', 'assess-order') ORDER BY id DESC LIMIT 200", (project.key,))
        out = []
        for _id, at, kind, target, body, summary, ref in rows:
            payload = _json(body)
            path = None
            if kind == "finding" and str(target).startswith("smell:"):
                path = target.split(":", 1)[1]
            elif kind == "assess-order" and str(target).startswith("assessment:") and target[11:].isdigit():
                a = self.friday.assessment(int(target[11:]))
                path = a["path"] if a else None
                if ref is None and a:                     # Friday keeps the queue item of each order of the assessment
                    opts = set(payload.get("options") or [])
                    ref = next((o["issue"] for o in a["orders"] if set(o.get("options") or []) == opts
                                and isinstance(o.get("issue"), int)), None)
            if not path:
                continue
            if ref is None and isinstance(payload.get("title"), str):
                ref = self.friday.queue_id_by_title(project.friday_repo, payload["title"])
            if ref is None:
                m = _REF.search(summary or "")
                ref = int(m.group(1)) if m else None
            if ref is not None:
                out.append({"ref": ref, "kind": kind, "path": path,
                            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))})
        return out

    def ignore(self, project, body: dict) -> dict:
        """`PUT .../findings/ignored` {key, ignored}: only in Code City, nothing is sent anywhere."""
        key, on = body.get("key"), body.get("ignored")
        if not isinstance(key, str) or not 0 < len(key) <= 600 or not isinstance(on, bool):
            raise ProdError(400, "bad_request", "Podaj key i ignored.")
        if on:
            self.store.x("INSERT OR REPLACE INTO ignored_findings (project, key, at) VALUES (?,?,?)", (project.key, key, time.time()))
        else:
            self.store.x("DELETE FROM ignored_findings WHERE project=? AND key=?", (project.key, key))
        return {"ignored": self.ignored(project)}

    def order(self, project, body: dict) -> dict:
        """`POST .../findings/orders` {smellId} or {assessmentId, options}, and implement: one item for Friday (several options or
        cleanups together are one issue and one PR). `option`: a single one, as older clients send it."""
        why = self.reason(project)
        if why is not None:
            raise ProdError(403 if not project.ask_friday else 409, "orders_off", why)
        implement = body.get("implement")
        if not isinstance(implement, bool):
            raise ProdError(400, "bad_request", "implement musi być true albo false.")
        with self.prod.lock:
            if isinstance(body.get("smellId"), str):
                kind, (method, path, payload, target, say) = "finding", self._smell(project, body["smellId"], implement)
            else:
                kind = "assess-order"
                method, path, payload, target, say = self.prod.assess_order(
                    project, {"assessmentId": body.get("assessmentId"), "options": body["options"] if "options" in body else [body.get("option")], "implement": implement})
            _status, _data, summary, _aid = self.prod.send(project, kind, target, method, path, payload, say)
        return {"ok": True, "summary": summary}

    def _smell(self, project, sid: str, implement: bool):
        built = self.worlds.get(project)[0]
        s = next((x for x in built.world["smells"] if x["id"] == sid), None)
        if s is None:
            raise ProdError(404, "not_found", "Tej uwagi nie ma już na mapie: odśwież ją.")
        app = self.prod.app_name(project)
        if not app:
            raise ProdError(409, "no_app", NO_APP)
        where = s["file"] + (f":{s['line']}" if s["line"] else "")
        title = f"Refaktor: {s['title']}" + (f" ({s['file'].rsplit('/', 1)[-1]})" if s["function"] else "")
        if self.friday.open_title(project.friday_repo, title):
            raise ProdError(409, "already_sent", "To jest już zgłoszone.")
        text = "\n".join([f"Zgłoszone z mapy kodu (commit `{built.world['project']['sha'][:8]}`).", "", f"**Miejsce:** `{where}`",
                          f"**Problem:** {s['detail']}", "", "**Do zrobienia:**", f"- {WHAT.get(s['kind'], 'Usuń przyczynę uwagi.')}",
                          "", "**Kryteria odbioru:**", "- zachowanie bez zmian, dotychczasowe testy przechodzą"])
        payload = {"app": app, "repo": project.friday_repo, "title": title[:250], "body": text, "type": "chore", "implement": implement}
        return ("POST", "/api/new-items", payload, f"smell:{s['file']}",
                lambda d: f"Zgłoszenie #{(d or {}).get('id', '?')} w kolejce Friday" + (": od razu zlecona poprawka." if implement else "; issue założy runner."))
