import hashlib
import json
import os
import sqlite3
import unittest

from codecity.friday import FridayDB, ro_uri
from codecity.store import Store
from codecity.turn import TurnError, TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, git, make_config, make_friday_db, make_repo

FINDINGS = [
    {"severity": "blocker", "file": "backend/app/api/items.py", "line": 30, "title": "Brak sprawdzenia uprawnień",
     "detail": "Każdy może usunąć element.", "fix": "Dodaj zależność auth.", "needs_owner": False},
    {"severity": "minor", "file": "frontend/src/features/items/api.ts", "line": "12", "title": "Literówka w nazwie",
     "detail": "d", "fix": "f", "needs_owner": False},
    {"severity": "major", "file": "nowhere/x.py", "line": None, "title": "Brak testu dla tagów", "detail": "",
     "fix": "", "needs_owner": True},
]
SCENARIO = {
    "pr": {"id": "demo", "title": "Wymyślona zmiana", "updatedAt": "2027-01-01T00:00:00Z"},
    "events": [
        {"id": "e1", "kind": "bug", "severity": "bad", "title": "Zmyślony błąd", "file": "backend/app/api/users.py",
         "line": 7},
        {"id": "e2", "severity": "warn", "title": "Druga uwaga", "file": "frontend/src/App.tsx"},
    ],
}


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


class TurnTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TempDir()
        root = self.root = self._tmp.__enter__()
        repo = self.repo = make_repo(root)
        git(repo, "switch", "-q", "-c", "feature")
        self.head7 = commit(repo, "feature work", {
            "backend/app/api/items.py": (repo / "backend/app/api/items.py").read_text() + "\n# more\n",
            "backend/app/services/tags.py": "def tags():\n    return []\n",
        })
        git(repo, "switch", "-q", "main")
        commit(repo, "Faster classify (#8)", {"backend/app/services/item_service.py":
                                              (repo / "backend/app/services/item_service.py").read_text() + "\n"})
        self.db = make_friday_db(root / "friday.db", prs=[
            {"number": 7, "title": "Tagi", "head_sha": self.head7, "updated_at": "2026-03-01T00:00:00Z",
             "files": ["backend/app/api/items.py", "backend/app/services/tags.py"]},
            {"number": 8, "state": "OPEN", "title": "Szybciej", "head_sha": "0123456789abcdef0123456789abcdef01234567",
             "updated_at": "2026-02-01T00:00:00Z", "files": ["backend/app/services/item_service.py"]},
            {"number": 9, "title": "Stary", "updated_at": "2026-01-15T00:00:00Z",
             "files": ["backend/app/database.py", "docs/x.md"]},
            {"number": 10, "kind": "issue", "title": "To jest issue"},
            {"number": 11, "repo": "other/repo", "title": "Inne repo"},
        ], reviews=[
            {"id": 1, "number": 7, "created_at": "2026-02-27T00:00:00Z", "findings": FINDINGS[:1]},
            {"id": 2, "number": 7, "created_at": "2026-02-28T00:00:00Z", "findings": FINDINGS, "head_sha": "abc"},
            {"id": 3, "number": 7, "created_at": "2026-02-28T10:00:00Z", "findings": [], "verdict": "take"},
            {"id": 4, "number": 9, "created_at": "2026-01-16T00:00:00Z", "findings": []},
        ], checks=[
            {"review_id": 2, "finding_index": 1, "verdict": "refuted", "evidence": "To nie literówka."},
            {"review_id": 2, "finding_index": 0, "verdict": "confirmed", "evidence": "Potwierdzone testem."},
        ], runs=[
            {"stage": "fixup", "cost": 0.1}, {"stage": "fixup", "cost": 0.3}, {"stage": "review", "cost": 5.0},
            {"stage": "fixup", "cost": 9.0, "repo": "other/repo"},
        ])
        (root / "scenarios" / "demo").mkdir(parents=True)
        (root / "scenarios" / "demo" / "demo.json").write_text(json.dumps(SCENARIO), encoding="utf-8")
        self.db_hash = sha256(self.db)
        self.db_mtime = os.stat(self.db).st_mtime_ns
        self.conf = make_config(root, repo, friday_db=self.db, crews=2)
        self.project = self.conf.projects[0]
        self.store = Store(self.conf.state_db)
        self.friday = FridayDB(self.db)
        self.svc = TurnService(self.conf, self.store, WorldService(self.store), self.friday)

    def tearDown(self):
        self.store.close()
        # Friday's database was never modified (opened read-only, no journal left behind)
        self.assertEqual(sha256(self.db), self.db_hash)
        self.assertEqual(os.stat(self.db).st_mtime_ns, self.db_mtime)
        self.assertFalse(os.path.exists(str(self.db) + "-wal"))
        self.assertFalse(os.path.exists(str(self.db) + "-journal"))
        self._tmp.__exit__(None, None, None)

    def test_friday_db_is_read_only(self):
        self.assertIn("mode=ro", ro_uri(self.db))
        conn = self.friday.connect()
        with self.assertRaises(sqlite3.OperationalError):
            conn.execute("INSERT INTO items (repo, number, kind) VALUES ('x', 1, 'pr')")
        with self.assertRaises(sqlite3.OperationalError):
            conn.execute("CREATE TABLE evil (a)")
        conn.close()

    def test_pr_list(self):
        prs = self.svc.pr_summaries(self.project, 50)
        self.assertEqual([p["id"] for p in prs], ["s-demo", "7", "8", "9"])
        self.assertEqual(prs[1]["findings"], 3)
        self.assertEqual(prs[1]["verdict"], "take-fix")
        self.assertEqual(prs[0]["source"], "scenario")
        self.assertEqual(prs[1]["source"], "friday")
        self.assertEqual([p["id"] for p in self.svc.pr_summaries(self.project, 50, with_findings=True)], ["s-demo", "7"])
        self.assertEqual(len(self.svc.pr_summaries(self.project, 2)), 2)
        # open ones only, chosen before the limit: newer merged ones do not push an older open one out
        self.assertEqual([p["id"] for p in self.svc.pr_summaries(self.project, 2, only_open=True)], ["s-demo", "8"])
        self.assertEqual(self.svc.pr_count(self.project), 2)

    def test_turn_from_friday(self):
        t = self.svc.turn(self.project, "7")
        self.assertEqual(t["review"]["id"], 2)
        self.assertEqual(t["budget"], {"crews": 2, "avgFixupUsd": 0.2})
        changes = {c["path"]: c for s in t["steps"] for c in s["changes"]}
        self.assertEqual(changes["backend/app/api/items.py"]["status"], "modified")
        self.assertEqual(changes["backend/app/services/tags.py"]["status"], "added")
        self.assertEqual(changes["backend/app/api/items.py"]["additions"], 2)
        self.assertIsNone(changes["backend/app/services/tags.py"]["buildingId"])   # not on the ref yet
        layers = [s["layer"] for s in t["steps"]]
        self.assertEqual(layers, ["logic", "api"])
        ev = {e["id"]: e for e in t["events"]}
        self.assertEqual(ev["r2-0"]["severity"], "bad")
        self.assertEqual(ev["r2-0"]["verdict"], "confirmed")
        self.assertEqual(ev["r2-0"]["kind"], "security")
        self.assertIsNotNone(ev["r2-0"]["buildingId"])
        self.assertEqual(ev["r2-0"]["cityId"], "c-backend")
        self.assertEqual(ev["r2-1"]["severity"], "info")
        self.assertEqual(ev["r2-1"]["verdict"], "refuted")
        self.assertEqual(ev["r2-1"]["line"], 12)
        self.assertEqual(ev["r2-2"]["severity"], "warn")
        self.assertEqual(ev["r2-2"]["kind"], "tests")
        self.assertIsNone(ev["r2-2"]["buildingId"])
        smells = [e for e in t["events"] if e["source"] == "smell"]
        self.assertTrue(any(e["kind"] == "architecture" and e["file"] == "backend/app/api/items.py" for e in smells))

        t8 = self.svc.turn(self.project, "8")
        self.assertEqual([(c["path"], c["status"]) for s in t8["steps"] for c in s["changes"]],
                         [("backend/app/services/item_service.py", "modified")])
        self.assertTrue(any(e["source"] == "smell" and e["kind"] == "smell" for e in t8["events"]))
        t9 = self.svc.turn(self.project, "9")
        self.assertEqual({c["status"] for s in t9["steps"] for c in s["changes"]}, {"unknown"})
        self.assertEqual([s["layer"] for s in t9["steps"]], ["data", "other"])
        with self.assertRaises(TurnError) as e:
            self.svc.turn(self.project, "10")
        self.assertEqual(e.exception.status, 404)

    def test_rules_of_the_turn(self):
        p = self.project
        t = self.svc.turn(p, "7")
        ids = [e["id"] for e in t["events"]]
        open_ids = [e["id"] for e in t["events"] if e["verdict"] != "refuted" and e["source"] != "smell"]
        self.assertTrue(any(e["source"] == "smell" for e in t["events"]))
        self.assertEqual(t["phase"], "build")
        self.assertEqual(t["summary"]["open"], len(open_ids))
        self.svc.decide(p, "7", ids[0], "fix")
        t = self.svc.decide(p, "7", ids[1], "fix")
        self.assertEqual(t["summary"]["crewsUsed"], 2)
        with self.assertRaises(TurnError) as e:                     # crew limit = 2
            self.svc.decide(p, "7", ids[2], "fix")
        self.assertEqual((e.exception.status, e.exception.code), (409, "crew_limit"))
        t = self.svc.decide(p, "7", ids[0], "fix")                  # re-setting the same fix is fine
        t = self.svc.decide(p, "7", ids[1], None)                   # clearing frees a crew
        self.assertNotIn(ids[1], t["decisions"])
        t = self.svc.decide(p, "7", ids[2], "fix")
        self.assertEqual(t["summary"]["crewsUsed"], 2)
        for bad in (("nope", "fix"), (ids[0], "burn")):
            with self.assertRaises(TurnError):
                self.svc.decide(p, "7", *bad)
        with self.assertRaises(TurnError) as e:                     # phases move one step at a time
            self.svc.set_phase(p, "7", "result")
        self.assertEqual(e.exception.code, "phase_order")
        t = self.svc.set_phase(p, "7", "inspect")
        self.assertEqual(t["phase"], "inspect")
        t = self.svc.decide(p, "7", ids[0], None)
        with self.assertRaises(TurnError) as e:                     # undecided events block the result
            self.svc.set_phase(p, "7", "result")
        self.assertEqual(e.exception.code, "undecided")
        for i in open_ids:
            if i not in t["decisions"] and self.svc.turn(p, "7")["decisions"].get(i) is None:
                t = self.svc.decide(p, "7", i, "defer")
        self.assertNotIn("r2-1", t["decisions"])                    # refuted event needs no decision
        self.assertFalse(any(e["source"] == "smell" and e["id"] in t["decisions"] for e in t["events"]))  # smells neither
        t = self.svc.set_phase(p, "7", "result")
        self.assertEqual(t["phase"], "result")
        self.assertEqual(t["summary"]["open"], 0)
        with self.assertRaises(TurnError) as e:
            self.svc.decide(p, "7", ids[0], "accept")
        self.assertEqual(e.exception.code, "phase_locked")
        t = self.svc.set_phase(p, "7", "accepted")
        self.assertEqual(t["phase"], "accepted")
        with self.assertRaises(TurnError):
            self.svc.set_phase(p, "7", "bogus")
        t = self.svc.reset(p, "7")
        self.assertEqual((t["phase"], t["decisions"]), ("build", {}))
        self.assertEqual(self.store.decisions(p.key, "7"), {})
        # a review whose only undecided events are code smells moves to the result
        t8 = self.svc.turn(p, "8")
        for e in t8["events"]:
            if e["source"] != "smell" and e["verdict"] != "refuted":
                self.svc.decide(p, "8", e["id"], "defer")
        self.svc.set_phase(p, "8", "inspect")
        t8 = self.svc.set_phase(p, "8", "result")
        self.assertEqual((t8["phase"], t8["summary"]["open"]), ("result", 0))
        self.svc.reset(p, "8")
        # decisions of another PR are independent
        self.svc.decide(p, "8", self.svc.turn(p, "8")["events"][0]["id"], "accept")
        self.assertEqual(self.svc.turn(p, "7")["decisions"], {})

    def test_scenario_turn(self):
        t = self.svc.turn(self.project, "s-demo")
        self.assertEqual(t["pr"]["source"], "scenario")
        self.assertIsNone(t["review"])
        ev = {e["id"]: e for e in t["events"]}
        self.assertEqual(set(ev), {"s-e1", "s-e2"})   # only the authored events, no smell events
        self.assertEqual(ev["s-e1"]["cityId"], "c-backend")
        self.assertEqual((ev["s-e2"]["kind"], ev["s-e2"]["severity"]), ("bug", "warn"))   # kind derived from title
        self.assertEqual([s["layer"] for s in t["steps"]], ["api", "ui"])
        t = self.svc.decide(self.project, "s-demo", "s-e1", "fix")
        self.assertEqual(t["decisions"], {"s-e1": "fix"})
        with self.assertRaises(TurnError):
            self.svc.turn(self.project, "s-missing")

    def test_works_without_friday(self):
        conf = make_config(self.root, self.repo, friday_db=None)
        svc = TurnService(conf, self.store, WorldService(self.store), None)
        project = conf.projects[0]
        self.assertFalse(svc.has_friday(project))
        self.assertEqual([p["id"] for p in svc.pr_summaries(project)], ["s-demo"])
        self.assertIsNone(svc.turn(project, "s-demo")["budget"]["avgFixupUsd"])
        with self.assertRaises(TurnError):
            svc.turn(project, "7")


if __name__ == "__main__":
    unittest.main()
