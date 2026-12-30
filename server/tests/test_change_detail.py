"""`ChangeDetail`: what one changed file of a turn does (docs/contract.md, "What a change does")."""
import json
import sqlite3
import unittest
import urllib.error
import urllib.parse
import urllib.request
import threading

from codecity.change import ChangeCards, parse_diff, same_code
from codecity.friday import FridayDB
from codecity.server import make_server
from codecity.store import Store
from codecity.turn import TurnError, TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, git, make_config, make_friday_db, make_repo

ITEM_SERVICE = '''from app.models import Item


def list_items(db):
    return db.query(Item).all()


def tag(db, item_id, name):
    clean = name.strip().lower()
    return {"id": item_id, "name": clean}


def archive(db, item_id):
    item = db.get(Item, item_id)
    if item is None:
        return None
    item.archived = True
    item.name = item.name + " (archived)"
    db.add(item)
    db.flush()
    log = []
    log.append(item_id)
    log.append("archived")
    log.append(item.name)
    db.commit()
    db.refresh(item)
    result = {"id": item.id}
    result["name"] = item.name
    result["archived"] = True
    result["log"] = log
    result["ok"] = True
    return result
'''
DATABASE = '''# Database session helpers.


def get_db():
    """One session per request."""
    # nothing to yield yet
    yield   None
'''
USERS = '''from fastapi import APIRouter

router = APIRouter(tags=["users"])


@router.get("/{user_id}")
def get_user(user_id: int):
    if user_id < 0:
        return None
    if user_id == 0:
        return {}
    if user_id == 1:
        return {"id": 1}
    if user_id == 2:
        return {"id": 2}
    if user_id == 3:
        return {"id": 3}
    if user_id == 4:
        return {"id": 4}
    if user_id == 5:
        return {"id": 5}
    if user_id == 6:
        return {"id": 6}
    if user_id == 7:
        return {"id": 7}
    if user_id == 8:
        return {"id": 8}
    if user_id == 9:
        return {"id": 9}
    return {"id": user_id}
'''
NOTIFY = '''from app.api import users


def notify(user):
    return {"to": user, "via": users}
'''
HOOKS = '''export function useApi<T>(path: string): T | null {
  if (!path) return null
  return null
}

export function useAction<B>(path: string | ((b: B) => string), message: string, method = "POST") {
  return { path, message, method }
}
'''
PAGE_TEST = '''import { ItemsPage } from "./page"

test("renders", () => { ItemsPage() })
test("renders twice", () => { ItemsPage(); ItemsPage() })
'''
TEST_ITEMS = '''from app.services import item_service


def test_tag():
    assert item_service.tag(None, 1, "X ")["name"] == "x"
'''
SCENARIO = {
    "pr": {"id": "kolory", "title": "Zmyślony PR", "updatedAt": "2027-01-01T00:00:00Z",
           "changes": [{"path": "backend/app/api/users.py", "status": "modified", "additions": 30, "deletions": 2},
                       {"path": "backend/app/services/report.py", "status": "added", "additions": 12, "deletions": 0}]},
    "events": [{"id": "e1", "title": "Brak walidacji", "severity": "high", "file": "backend/app/api/users.py"}],
    "plan": {"imports": [{"from": "backend/app/api/users.py", "to": "backend/app/database.py", "status": "added"}],
             "endpoints": [{"status": "added", "method": "GET", "path": "/api/people/{user_id}/report",
                            "file": "backend/app/api/users.py"}]},
}
REFACTOR = {
    "pr": {"id": "przeprowadzka", "title": "Przeprowadzka", "updatedAt": "2027-01-02T00:00:00Z"},
    "events": [],
    "refactor": {"moves": [{"from": "backend/app/services/a.py", "to": "backend/app/core/a.py"}],
                 "adds": [], "deletes": [], "rewires": [{"file": "backend/app/services/b.py",
                                                         "drop": "backend/app/core/a.py", "add": None}]},
}


class ChangeDetailTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls.root = cls._tmp.__enter__()
        repo = cls.repo = make_repo(root)
        git(repo, "switch", "-q", "-c", "pr-a")
        items = (repo / "backend/app/api/items.py").read_text()
        items = items[:items.index('@router.delete("/{item_id}")')].rstrip() + "\n"
        git(repo, "mv", "backend/app/admin_server.py", "backend/app/admin_tools.py")
        cls.head_a = commit(repo, "pr a", {
            "backend/app/services/item_service.py": ITEM_SERVICE, "backend/app/database.py": DATABASE,
            "backend/app/api/users.py": USERS, "backend/app/services/notify.py": NOTIFY,
            "backend/app/api/items.py": items, "frontend/src/core/hooks.ts": HOOKS,
            "frontend/src/features/items/page.test.tsx": PAGE_TEST})
        git(repo, "switch", "-q", "-c", "pr-b")
        cls.head_b = commit(repo, "pr b", {"backend/app/services/item_service.py": ITEM_SERVICE,
                                           "backend/tests/test_items.py": TEST_ITEMS})
        git(repo, "switch", "-q", "main")
        files = ["backend/app/services/item_service.py", "backend/app/api/users.py"]
        db = make_friday_db(root / "friday.db", prs=[
            {"number": 21, "title": "Archiwum", "head_sha": cls.head_a, "state": "OPEN", "files": files},
            {"number": 22, "title": "Archiwum z testem", "head_sha": cls.head_b, "state": "OPEN", "files": files},
            {"number": 23, "title": "Bez commitów", "head_sha": "0123456789abcdef0123456789abcdef01234567",
             "state": "OPEN", "files": files},
        ], reviews=[{"id": 1, "number": 21, "head_sha": cls.head_a, "created_at": "2026-01-02T00:00:00Z",
                     "findings": [{"severity": "high", "title": "Archiwizacja bez uprawnień",
                                   "file": "backend/app/services/item_service.py", "line": 14},
                                  {"severity": "low", "title": "Odrzucone", "file": "backend/app/database.py"}]}],
            checks=[{"review_id": 1, "finding_index": 1, "verdict": "refuted"}], runs=[])
        con = sqlite3.connect(db)
        con.execute("CREATE TABLE code_maps (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, number INTEGER, "
                    "head_sha TEXT, state TEXT, finished_at TEXT, map TEXT)")
        node = {"id": "n1", "name": "item_service", "kind": "module", "layer": "logic",
                "file": "backend/app/services/item_service.py"}
        con.execute("INSERT INTO code_maps (repo, number, head_sha, state, finished_at, map) VALUES (?,?,?,?,?,?)",
                    ("acme/demo", 21, "old", "done", "2026-01-01T00:00:00Z",
                     json.dumps({"nodes": [dict(node, role="stara rola")]})))
        con.execute("INSERT INTO code_maps (repo, number, head_sha, state, finished_at, map) VALUES (?,?,?,?,?,?)",
                    ("acme/demo", 21, cls.head_a, "done", "2025-12-01T00:00:00Z",
                     json.dumps({"nodes": [dict(node, role="logika archiwum")]})))
        con.execute("INSERT INTO code_maps (repo, number, head_sha, state, finished_at, map) VALUES (?,?,?,?,?,?)",
                    ("acme/demo", 21, cls.head_a, "failed", "2026-02-01T00:00:00Z", None))
        con.commit()
        con.close()
        sdir = root / "scenarios" / "demo"
        sdir.mkdir(parents=True)
        (sdir / "kolory.json").write_text(json.dumps(SCENARIO), encoding="utf-8")
        (sdir / "przeprowadzka.json").write_text(json.dumps(REFACTOR), encoding="utf-8")
        cls.conf = make_config(root, repo, friday_db=db)
        cls.project = cls.conf.projects[0]
        cls.store = Store(cls.conf.state_db)
        cls.worlds = WorldService(cls.store)
        cls.turns = TurnService(cls.conf, cls.store, cls.worlds, FridayDB(db))
        cls.cards = ChangeCards(cls.turns)
        cls.world = cls.worlds.get(cls.project)[0].world

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def card(self, pr, path):
        return self.cards.detail(self.project, pr, path)

    def kinds(self, c):
        return [r["kind"] for r in c["reasons"]]

    def bid(self, path):
        return next(b["id"] for b in self.world["buildings"] if b["path"] == path)

    def test_modified_added_removed_functions(self):
        c = self.card("21", "backend/app/services/item_service.py")
        self.assertEqual((c["basis"], c["note"], c["status"], c["nature"]), ("diff", None, "modified", "code"))
        self.assertEqual(c["buildingId"], self.bid("backend/app/services/item_service.py"))
        got = {(f["name"], f["status"]) for f in c["functions"]}
        self.assertEqual(got, {("tag", "changed"), ("archive", "added"), ("classify", "removed")})
        classify = next(f for f in c["functions"] if f["name"] == "classify")
        self.assertGreater(classify["ccBefore"], 10)
        self.assertIsNone(classify["ccAfter"])
        self.assertEqual(c["verdict"]["text"], "Zmienia 1 funkcję, dodaje 1, usuwa 1")
        self.assertEqual(c["role"], "logika archiwum")           # the code map of the PR head wins
        self.assertTrue(c["diff"]["hunks"] and not c["diff"]["truncated"])
        self.assertTrue(any(ln.startswith("+def archive") for h in c["diff"]["hunks"] for ln in h["lines"]))
        self.assertEqual(c["additions"], sum(1 for h in c["diff"]["hunks"] for ln in h["lines"] if ln[0] == "+"))

    def test_finding_is_the_worst_reason(self):
        c = self.card("21", "backend/app/services/item_service.py")
        self.assertEqual(c["reasons"][0]["kind"], "finding")
        self.assertEqual(c["reasons"][0]["tone"], "bad")
        self.assertEqual(c["reasons"][0]["ref"]["t"], "ev")
        self.assertEqual(c["verdict"]["tone"], "bad")
        # a refuted finding is no reason
        self.assertNotIn("finding", self.kinds(self.card("21", "backend/app/database.py")))

    def test_logic_without_tests_and_with_a_changed_test(self):
        a = self.card("21", "backend/app/services/item_service.py")
        self.assertIn("tests", self.kinds(a))
        self.assertEqual(a["tests"], {"changed": [], "hasTests": True})
        tr = next(r for r in a["reasons"] if r["kind"] == "tests")
        self.assertEqual((tr["tone"], tr["text"]), ("warn", "Zmiana logiki bez zmiany testów"))
        b = self.card("22", "backend/app/services/item_service.py")
        self.assertNotIn("tests", self.kinds(b))
        self.assertEqual(b["tests"]["changed"], ["backend/tests/test_items.py"])
        self.assertIsNone(b["role"])                              # no code map for this PR

    def test_cosmetic_change(self):
        c = self.card("21", "backend/app/database.py")
        self.assertEqual(c["nature"], "cosmetic")
        self.assertEqual(c["verdict"], {"text": "Tylko komentarze i formatowanie", "tone": "ok"})
        self.assertEqual(self.kinds(c), ["cosmetic"])

    def test_rename_with_identical_content(self):
        c = self.card("21", "backend/app/admin_tools.py")
        self.assertEqual((c["status"], c["from"], c["nature"]), ("renamed", "backend/app/admin_server.py", "moved"))
        self.assertEqual(c["verdict"]["text"], "Przeniesiony bez zmian treści")
        self.assertEqual(c["functions"], [])
        self.assertEqual(c["diff"]["hunks"], [])

    def test_complexity_crossing_the_limit(self):
        c = self.card("21", "backend/app/api/users.py")
        f = next(f for f in c["functions"] if f["name"] == "get_user")
        self.assertEqual(f["status"], "changed")
        self.assertLessEqual(f["ccBefore"], 10)
        self.assertGreater(f["ccAfter"], 10)
        r = next(r for r in c["reasons"] if r["kind"] == "complexity")
        self.assertEqual(r["tone"], "warn")
        self.assertIn("get_user", r["text"])
        self.assertIn("tests", self.kinds(c))                    # a controller counts as logic

    def test_removed_endpoint_with_callers(self):
        c = self.card("21", "backend/app/api/items.py")
        e = next(e for e in c["endpoints"] if e["method"] == "DELETE")
        self.assertEqual((e["status"], e["path"], e["callers"]), ("removed", "/api/items/{item_id}", 1))
        self.assertIsNotNone(e["endpointId"])
        r = next(r for r in c["reasons"] if r["kind"] == "endpoint")
        self.assertEqual((r["tone"], r["ref"]), ("bad", {"t": "ep", "id": e["endpointId"]}))
        self.assertIn("1 plik frontu", r["text"])
        self.assertEqual([f["name"] for f in c["functions"]], ["delete_item"])
        self.assertEqual(c["functions"][0]["status"], "removed")

    def test_new_file(self):
        c = self.card("21", "backend/app/services/notify.py")
        self.assertEqual((c["status"], c["nature"], c["buildingId"]), ("added", "new", None))
        self.assertEqual(c["verdict"]["text"], "Nowy plik: 1 funkcja")
        self.assertEqual([(f["name"], f["status"]) for f in c["functions"]], [("notify", "added")])
        self.assertEqual([(i["status"], i["path"]) for i in c["imports"]], [("added", "backend/app/api/users.py")])
        self.assertEqual(c["usedBy"], [])                        # nothing imports it yet
        # services -> api against the existing api -> services: a flagged dependency that starts in this file
        r = next(r for r in c["reasons"] if r["kind"] == "dependency")
        self.assertEqual((r["tone"], r["ref"]["t"]), ("warn", "dep"))
        self.assertIn("import w obie strony", r["text"])
        plan = self.turns.turn(self.project, "21")["plan"]
        self.assertIn("mutual", plan["dependencies"][r["ref"]["id"]]["flags"])

    def test_outlier_and_satellite(self):
        c = self.card("21", "frontend/src/core/hooks.ts")
        self.assertEqual(c["nature"], "code")
        r = next(r for r in c["reasons"] if r["kind"] == "outlier")
        self.assertEqual(r["tone"], "warn")
        self.assertEqual(r["ref"]["t"], "a")
        self.assertEqual([(f["name"], f["status"]) for f in c["functions"]], [("useApi", "changed")])
        self.assertNotIn("outlier", self.kinds(self.card("21", "backend/app/api/users.py")))
        s = self.card("21", "frontend/src/features/items/page.test.tsx")
        self.assertEqual((s["annex"], s["buildingId"]), ("tests", self.bid("frontend/src/features/items/page.tsx")))
        self.assertEqual(s["nature"], "code")
        self.assertEqual(s["tests"]["changed"], ["frontend/src/features/items/page.test.tsx"])
        self.assertNotIn("tests", self.kinds(s))

    def test_missing_commits(self):
        c = self.card("23", "backend/app/api/users.py")
        self.assertEqual((c["basis"], c["nature"], c["status"], c["diff"]), ("unavailable", "unknown", "unknown", None))
        self.assertIn("klonie", c["note"])
        self.assertIn("niedostępne", c["verdict"]["text"])

    def test_scenario(self):
        c = self.card("s-kolory", "backend/app/api/users.py")
        self.assertEqual((c["basis"], c["nature"], c["diff"], c["additions"]), ("scenario", "unknown", None, 30))
        self.assertTrue(c["note"])
        self.assertEqual(c["reasons"][0]["kind"], "finding")
        self.assertEqual([(i["status"], i["path"]) for i in c["imports"]], [("added", "backend/app/database.py")])
        self.assertEqual([(e["status"], e["path"]) for e in c["endpoints"]],
                         [("added", "/api/people/{user_id}/report")])
        self.assertNotIn("tests", self.kinds(c))
        n = self.card("s-kolory", "backend/app/services/report.py")
        self.assertEqual((n["nature"], n["status"]), ("new", "added"))

    def test_refactor_move(self):
        c = self.card("s-przeprowadzka", "backend/app/core/a.py")
        self.assertEqual((c["basis"], c["nature"], c["from"]), ("refactor", "moved", "backend/app/services/a.py"))
        self.assertEqual(c["verdict"]["text"], "Przeniesiony bez zmian treści")
        r = self.card("s-przeprowadzka", "backend/app/services/b.py")
        self.assertEqual([(i["status"], i["path"]) for i in r["imports"]], [("removed", "backend/app/core/a.py")])

    def test_sensitive_and_unknown_paths(self):
        for path in (".env", "backend/certs/server.pem"):
            with self.assertRaises(TurnError) as e:
                self.card("21", path)
            self.assertEqual((e.exception.status, e.exception.code), (403, "sensitive"))
        with self.assertRaises(TurnError) as e:
            self.card("21", "backend/app/main.py")
        self.assertEqual((e.exception.status, e.exception.code), (404, "not_found"))
        with self.assertRaises(TurnError) as e:
            self.card("99", "backend/app/main.py")
        self.assertEqual(e.exception.status, 404)

    def test_http_route(self):
        httpd = make_server(self.conf, "127.0.0.1", 0, quiet=True)
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        try:
            base = f"http://127.0.0.1:{httpd.server_address[1]}/api/projects/demo/prs/21/change?path="
            with urllib.request.urlopen(base + urllib.parse.quote("backend/app/database.py")) as r:
                self.assertEqual(json.loads(r.read())["nature"], "cosmetic")
            for path, status in ((".env", 403), ("backend/app/main.py", 404)):
                with self.assertRaises(urllib.error.HTTPError) as e:
                    urllib.request.urlopen(base + urllib.parse.quote(path))
                with e.exception:
                    self.assertEqual(e.exception.code, status)
                    self.assertIn("error", json.loads(e.exception.read()))
        finally:
            httpd.shutdown()
            httpd.server_close()
            httpd.app.store.close()


class PureTest(unittest.TestCase):
    def test_same_code(self):
        self.assertTrue(same_code("a.py", b"x = 1  # one\n", b"# head\nx = (1)\n"))
        self.assertFalse(same_code("a.py", b"if a:\n    b()\nc()\n", b"if a:\n    b()\n    c()\n"))
        self.assertTrue(same_code("a.ts", b"const a = f(1, 2,); // x\n", b"/* y */ const a = f(\n  1,\n  2\n)\n"))
        self.assertFalse(same_code("a.ts", b"const a = 'x y'\n", b"const a = 'x  y'\n"))
        self.assertTrue(same_code("a.md", b"# A\ntext  here\n", b"# A\n\ntext here\n"))

    def test_parse_diff_caps_lines(self):
        text = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,0 +1,700 @@\n" + "".join(f"+l{i}\n" for i in range(700))
        diff, old, new, add, dele = parse_diff(text)
        self.assertTrue(diff["truncated"])
        self.assertEqual(sum(len(h["lines"]) for h in diff["hunks"]), 600)
        self.assertEqual((len(new), add, dele, old), (700, 700, 0, set()))


if __name__ == "__main__":
    unittest.main()
