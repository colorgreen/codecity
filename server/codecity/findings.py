"""The table "Do poprawy" of a file (docs/contract.md, "Findings of a file"): GitHub issues that name the file (Friday's
database, read-only), findings the owner ignores (kept here) and turning one finding into work: an item of Friday's
queue, which its runner files as an issue on GitHub; with `implement` Friday also starts the change. The text of an item
is built here from the map or the assessment, never taken from the browser.
"""
from __future__ import annotations

import time
import urllib.parse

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


def smell_key(s: dict) -> str:
    """Stable across commits: the line of a function moves, its name does not."""
    return "|".join(("smell", s["kind"], s["file"], s.get("function") or ""))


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
        """`POST .../findings/orders` {smellId} or {assessmentId, option}, and implement: one item for Friday."""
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
                    project, {"assessmentId": body.get("assessmentId"), "options": [body.get("option")], "implement": implement})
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
