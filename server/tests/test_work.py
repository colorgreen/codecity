"""Work on a building: the orders made here (Code City's `prod_actions`) and how far Friday got with them, read from a
FAKE Friday database (read-only), docs/contract.md "Work on a building"."""
import json
import sqlite3
import time
import unittest
from types import SimpleNamespace

from codecity.findings import FindingService
from codecity.friday import FridayDB
from codecity.prod import ProdService, queue_ref
from codecity.store import Store

from fixtures import TempDir

REPO = "acme/demo"
SVC = "backend/app/services/items.py"
TEST = "backend/tests/test_items.py"
API = "backend/app/api/items.py"
CONV = "backend/app/conversation.py"


def friday_db(path):
    con = sqlite3.connect(path)
    con.executescript("""
CREATE TABLE items (repo TEXT, number INTEGER, kind TEXT, title TEXT, body TEXT, state TEXT, url TEXT, updated_at TEXT,
    PRIMARY KEY (repo, number));
CREATE TABLE work (id INTEGER PRIMARY KEY, kind TEXT, repo TEXT, number INTEGER, state TEXT, detail TEXT, result TEXT,
    requested_by TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE new_items (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, title TEXT, body TEXT, state TEXT, number INTEGER,
    implement INTEGER, created_by TEXT);
CREATE TABLE refactor_assessments (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, number INTEGER, kind TEXT, path TEXT,
    symbol TEXT DEFAULT '', line INTEGER, focus TEXT DEFAULT '', state TEXT, requested_at TEXT, finished_at TEXT,
    sha TEXT, result TEXT, error TEXT, orders TEXT DEFAULT '[]');
""")
    con.executemany("INSERT INTO new_items (id, repo, title, state, number, implement, created_by) VALUES (?,?,?,?,?,?,?)", [
        (1, REPO, "Czeka w kolejce", "queued", None, 1, "codecity"),
        (2, REPO, "Tylko issue, w kolejce", "queued", None, 0, "codecity"),
        (3, REPO, "Nie dało się założyć", "failed", None, 1, "codecity"),
        (4, REPO, "Założone, praca jeszcze nie ruszyła", "done", 40, 1, "codecity"),
        (5, REPO, "Friday poprawia", "done", 50, 1, "codecity"),
        (6, REPO, "Poprawka się nie udała", "done", 60, 1, "codecity"),
        (7, REPO, "PR czeka", "done", 70, 1, "codecity"),
        (8, REPO, "PR zmergowany", "done", 80, 1, "codecity"),
        (9, REPO, "Issue zamknięte", "done", 90, 0, "codecity"),
        (10, REPO, "Pominięte", "done", 100, 1, "codecity"),
        (11, REPO, "Odrzucone", "discarded", None, 1, "codecity"),
        (12, REPO, "Tylko issue, otwarte", "done", 120, 0, "codecity"),
        (13, "other/repo", "Czeka w kolejce", "queued", None, 1, "codecity"),
        (14, REPO, "Refaktor: stara funkcja", "done", 140, 1, "owner"),
        (15, REPO, "Refaktor: stara funkcja", "done", 150, 1, "codecity"),
        (16, REPO, "Z oceny", "done", 160, 1, "codecity"),
    ])
    con.executemany("INSERT INTO items (repo, number, kind, title, state, url) VALUES (?,?,?,?,?,?)", [
        (REPO, n, "issue", f"Issue {n}", "CLOSED" if n == 90 else "OPEN", f"https://gh/acme/demo/issues/{n}")
        for n in (40, 50, 60, 70, 80, 90, 100, 120, 140, 150, 160)] + [
        (REPO, 71, "pr", "PR 71", "OPEN", "https://gh/acme/demo/pull/71"),
        (REPO, 81, "pr", "PR 81", "MERGED", "https://gh/acme/demo/pull/81")])
    done = lambda pr, files: json.dumps({"pr_url": f"https://github.com/acme/demo/pull/{pr}", "files": files})  # noqa: E731
    con.executemany("INSERT INTO work (kind, repo, number, state, result, requested_by, updated_at) VALUES (?,?,?,?,?,?,?)", [
        ("implement", REPO, 50, "failed", "{}", "codecity", "2026-03-01T00:00:00Z"),   # an older attempt
        ("implement", REPO, 50, "running", "{}", "codecity", "2026-03-02T00:00:00Z"),
        ("implement", REPO, 60, "failed", "{}", "codecity", "2026-03-02T00:00:00Z"),
        ("implement", REPO, 70, "done", done(71, [SVC, API, ".env"]), "codecity", "2026-03-03T00:00:00Z"),
        ("implement", REPO, 80, "done", done(81, [SVC]), "codecity", "2026-03-03T00:00:00Z"),
        ("implement", REPO, 100, "skipped", "{}", "codecity", "2026-03-03T00:00:00Z"),
        ("fixup", REPO, 40, "running", "{}", "codecity", "2026-03-03T00:00:00Z"),       # not an implementation
        ("implement", REPO, 160, "queued", "{}", "codecity", "2026-03-04T00:00:00Z"),
    ])
    con.execute("INSERT INTO refactor_assessments (id, repo, kind, path, state, orders) VALUES (3, ?, 'module', ?, 'done', ?)",
                (REPO, CONV, json.dumps([{"id": 1, "options": ["o1"], "issue": 16}])))
    con.commit()
    con.close()
    return path


class OrderProgressTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TempDir()
        self.db = FridayDB(friday_db(self._tmp.__enter__() / "friday.db"))

    def tearDown(self):
        self._tmp.__exit__(None, None, None)

    def test_phases_and_finished_work_left_out(self):
        got = self.db.order_progress(REPO, list(range(1, 17)))
        self.assertEqual({i: g["phase"] for i, g in got.items()},
                         {1: "queued", 2: "reported", 3: "failed", 4: "queued", 5: "running", 6: "failed", 7: "pr",
                          12: "reported", 14: "queued", 15: "queued", 16: "queued"})
        self.assertEqual(got[7]["pr"], {"number": 71, "url": "https://gh/acme/demo/pull/71"})
        self.assertEqual(got[7]["changed"], [SVC, API, ".env"])
        self.assertEqual((got[5]["number"], got[5]["url"], got[5]["title"]), (50, "https://gh/acme/demo/issues/50", "Issue 50"))
        self.assertEqual((got[1]["number"], got[1]["url"], got[1]["title"]), (None, None, "Czeka w kolejce"))
        self.assertEqual(self.db.order_progress(REPO, []), {})

    def test_read_only_and_older_databases(self):
        with self.db.connect() as c:
            with self.assertRaises(sqlite3.OperationalError):
                c.execute("DELETE FROM work")
        empty = self.db.path.parent / "old.db"
        sqlite3.connect(empty).close()
        self.assertEqual(FridayDB(empty).order_progress(REPO, [1]), {})

    def test_queue_id_by_title_prefers_code_city(self):
        self.assertEqual(self.db.queue_id_by_title(REPO, "Refaktor: stara funkcja"), 15)
        self.assertIsNone(self.db.queue_id_by_title(REPO, "Nie ma"))

    def test_fingerprint_follows_the_assessments(self):
        before = self.db.freshness(REPO)[0]
        con = sqlite3.connect(self.db.path)
        con.execute("UPDATE refactor_assessments SET state='failed' WHERE id=3")
        con.commit()
        con.close()
        self.assertNotEqual(self.db.freshness(REPO)[0], before)

    def test_fingerprint_follows_the_work(self):
        before = self.db.freshness(REPO)[0]
        con = sqlite3.connect(self.db.path)
        con.execute("UPDATE work SET state='done', updated_at='2026-03-05T00:00:00Z' WHERE number=160")
        con.commit()
        con.close()
        self.assertNotEqual(self.db.freshness(REPO)[0], before)


def world():
    b = lambda bid, path, annexes=(): {"id": bid, "path": path, "annexes": list(annexes)}  # noqa: E731
    return SimpleNamespace(world={"buildings": [
        b("b-svc", SVC, [{"kind": "tests", "path": TEST, "paths": [TEST]}]), b("b-api", API), b("b-conv", CONV)]})


class WorkServiceTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TempDir()
        root = self._tmp.__enter__()
        self.friday = FridayDB(friday_db(root / "friday.db"))
        self.store = Store(":memory:")
        conf = SimpleNamespace(friday_api=None, prod_token_file=None)
        self.prod = ProdService(conf, self.store, self.friday)
        self.svc = FindingService(conf, self.store, self.friday, self.prod, None)
        self.project = SimpleNamespace(key="demo", friday_repo=REPO, ask_friday=True)

    def tearDown(self):
        self.store.close()
        self._tmp.__exit__(None, None, None)

    def log(self, kind, target, ref=None, ok=True, summary="", body=None, project="demo"):
        self.store.x("INSERT INTO prod_actions (project, at, kind, target, body, ok, summary, friday_ref) VALUES (?,?,?,?,?,?,?,?)",
                     (project, time.time(), kind, target, json.dumps(body or {}), int(ok), summary, ref))

    def test_orders_made_here_on_the_buildings(self):
        self.log("finding", f"smell:{SVC}", ref=5)                                  # running
        self.log("finding", f"smell:{TEST}", ref=7)                                 # PR: the test is an annex of b-svc
        self.log("finding", f"smell:{API}", ref=8)                                  # merged: finished
        self.log("finding", f"smell:{API}", body={"title": "Refaktor: stara funkcja"})   # older row: by title
        self.log("finding", f"smell:{CONV}", summary="Zgłoszenie #12 w kolejce Friday; issue założy runner.")
        self.log("assess-order", "assessment:3", body={"options": ["o1"]})          # by the assessment's orders
        self.log("assessment", f"file:{SVC}", ref=1)                                # an assessment is no work
        self.log("finding", f"smell:{SVC}", ref=6, ok=False)                        # Friday refused it
        self.log("finding", f"smell:{SVC}", ref=1, project="other")
        self.log("finding", "smell:backend/gone.py", ref=1)                         # no longer on the map
        items = self.svc.work(self.project, world())["items"]
        self.assertEqual([(i["phase"], i["number"], i["buildingIds"]) for i in items], [
            ("running", 50, ["b-svc"]),
            ("pr", 70, ["b-svc", "b-api"]),                                          # + the files the PR changed
            ("queued", 160, ["b-conv"]),
            ("queued", 150, ["b-api"]),
            ("reported", 120, ["b-conv"])])
        pr = items[1]
        self.assertEqual((pr["files"], pr["pr"]["number"], pr["kind"]), ([TEST, SVC, API], 71, "finding"))
        self.assertNotIn("changed", pr)
        self.assertEqual(items[2]["kind"], "assess-order")

    def test_one_row_per_queue_item_and_nothing_without_friday(self):
        self.log("finding", f"smell:{SVC}", ref=5)
        self.log("finding", f"smell:{SVC}", ref=5)
        self.assertEqual(len(self.svc.work(self.project, world())["items"]), 1)
        self.assertEqual(self.svc.work(SimpleNamespace(key="demo", friday_repo=None), world()), {"items": []})

    def test_queue_ref_of_friday_answers(self):
        self.assertEqual(queue_ref("finding", {"id": 81}), 81)
        self.assertEqual(queue_ref("assess-order", {"id": 1, "issue": 16}), 16)
        self.assertIsNone(queue_ref("decision-answer", {"id": 3}))
        self.assertIsNone(queue_ref("finding", {"id": True}))
        self.assertIsNone(queue_ref("finding", None))

    def test_older_log_gets_the_column(self):
        path = self.friday.path.parent / "old-state.db"
        con = sqlite3.connect(path)
        con.execute("CREATE TABLE prod_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, at REAL, kind TEXT, "
                    "target TEXT, method TEXT, path TEXT, body TEXT, friday_status INTEGER, ok INTEGER, summary TEXT)")
        con.commit()
        con.close()
        store = Store(path)
        try:
            ProdService(SimpleNamespace(), store, self.friday)
            self.assertIn("friday_ref", {r[1] for r in store.q("PRAGMA table_info(prod_actions)")})
        finally:
            store.close()


if __name__ == "__main__":
    unittest.main()
