"""The owner's orders ("Zlecenia", docs/contract.md "Orders"): everything ordered here from Friday, assessments and
issues alike, how far Friday got, where it stands on the map, and whether the owner has looked at the outcome.

The status is Friday's own (`GET /api/orders`); Code City adds the buildings and keeps only what the owner has seen
(`seen_orders`). Unlike the marks on the map ("Work on a building") finished orders stay in the list.
"""
from __future__ import annotations

import time
import urllib.error
import urllib.parse
import urllib.request

from .config import FridayRepos
from .prod import _OPENER, ACTOR, ProdError, _parse
from .sensitive import is_sensitive

TIMEOUT = 5
LIMIT = 200                                      # Friday's largest page
MAX_SEEN = 500
# outcomes that call for no visit: the owner asked for an issue and got one, or dropped the request himself
QUIET = ("filed", "discarded")
OLD_FRIDAY = "Ta wersja Friday nie podaje jeszcze statusu zleceń (GET /api/orders). Zaktualizuj Friday."

SCHEMA = """CREATE TABLE IF NOT EXISTS seen_orders (project TEXT, id TEXT, state TEXT, at REAL,
    PRIMARY KEY (project, id))"""


def state_of(o: dict) -> str:
    """What the owner sees when he looks: a later phase, or the same one again, is news."""
    return f"{o['phase']}@{o.get('updatedAt') or ''}"


class OrderService:
    def __init__(self, conf, store):
        self.conf, self.store = conf, store
        self.store.x(SCHEMA)

    def _fetch(self, repo: str) -> list[dict]:
        q = urllib.parse.urlencode({"requestedBy": ACTOR, "repo": repo, "limit": LIMIT})
        req = urllib.request.Request(f"{self.conf.friday_api}/api/orders?{q}",
                                     headers={"Accept": "application/json", "User-Agent": "CodeCity"})
        try:
            with _OPENER.open(req, timeout=TIMEOUT) as r:
                data = _parse(r.read())
        except urllib.error.HTTPError as e:
            with e:
                raise ProdError(502, "friday_rejected", OLD_FRIDAY if e.code == 404 else
                                f"Friday odpowiedział błędem {e.code} na pytanie o zlecenia.") from None
        except OSError as e:                     # URLError and timeouts too
            raise ProdError(502, "friday_unreachable",
                            f"Nie udało się połączyć z Friday ({type(getattr(e, 'reason', e)).__name__}).") from None
        items = data.get("items") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise ProdError(502, "friday_rejected", OLD_FRIDAY)
        return [o for o in items if isinstance(o, dict) and isinstance(o.get("id"), str) and isinstance(o.get("phase"), str)]

    def _smell_paths(self, project) -> dict[int, str]:
        """Friday's queue item -> the file of the smell it was ordered from: only Code City knows it."""
        rows = self.store.q("SELECT friday_ref, target FROM prod_actions WHERE project=? AND ok=1 AND kind='finding' "
                            "AND friday_ref IS NOT NULL", (project.key,))
        return {ref: t.split(":", 1)[1] for ref, t in rows if str(t).startswith("smell:")}

    def listing(self, project, built) -> dict:
        """`GET .../orders`: `{available, reason, items}`, newest first."""
        if not self.conf.friday_api or not project.friday_repo:
            return {"available": False, "reason": "Zlecenia wymagają adresu Friday i friday_repo projektu.", "items": []}
        if isinstance(project.friday_repo, FridayRepos):
            return {"available": False, "reason": "Zlecenia nie działają jeszcze dla projektu z wielu repozytoriów.", "items": []}
        try:
            orders = self._fetch(project.friday_repo)
        except ProdError as e:
            return {"available": False, "reason": e.message, "items": []}
        owner: dict[str, str] = {}
        for b in built.world["buildings"]:
            for a in b.get("annexes") or []:
                for p in a.get("paths") or [a.get("path")]:
                    if p:
                        owner.setdefault(p, b["id"])
            owner[b["path"]] = b["id"]
        areas = {a["path"]: a["id"] for a in built.world["areas"]}
        smells = self._smell_paths(project)
        seen = dict(self.store.q("SELECT id, state FROM seen_orders WHERE project=?", (project.key,)))
        items = []
        for o in orders:
            path = o.get("path") or smells.get(o.get("newItem"))
            files = [f for f in dict.fromkeys([path, *(o.get("files") or [])]) if f and not is_sensitive(f)]
            state = state_of(o)
            items.append({
                **{k: o.get(k) for k in ("id", "kind", "title", "phase", "status", "detail", "issue", "pr", "decision",
                                         "implement", "requestedAt", "updatedAt")},
                "path": path if path in files else None, "areaId": areas.get(path),
                "buildingIds": list(dict.fromkeys(owner[f] for f in files if f in owner)), "state": state,
                "unseen": o.get("status") != "active" and o["phase"] not in QUIET and seen.get(o["id"]) != state})
        return {"available": True, "reason": None, "items": items}

    def mark_seen(self, project, body: dict) -> dict:
        """`PUT .../orders/seen` `{items: [{id, state}]}`: `state` is the one shown, so news since then stays news."""
        items = body.get("items")
        if not (isinstance(items, list) and len(items) <= MAX_SEEN and all(
                isinstance(i, dict) and isinstance(i.get("id"), str) and isinstance(i.get("state"), str) for i in items)):
            raise ProdError(400, "bad_request", "Podaj items: [{id, state}].")
        with self.store.tx() as conn:
            conn.executemany("INSERT OR REPLACE INTO seen_orders VALUES (?,?,?,?)",
                             [(project.key, i["id"], i["state"], time.time()) for i in items])
        return {"seen": len(items)}
