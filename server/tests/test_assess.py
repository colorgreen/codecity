"""Refactor assessments: their own switch, the request sent to a FAKE Friday, reading from Friday's database and the
prod-mode action turning chosen options into a queue item."""
import json
import sqlite3
import threading
import unittest

from codecity.assess import ASSESS_HEADER
from codecity.config import ConfigError, parse
from codecity.server import App, make_server

import test_prod
from fixtures import TempDir, commit, git, make_config, make_repo

HEAD = test_prod.HEAD
PATH = "backend/app/services/item_service.py"
RESULT = {"verdict": "change", "summary": "Dwie role.", "reasons": [{"text": "zapis i mail", "line": 3}],
          "responsibilities": [{"id": "r1", "name": "Zapis", "description": ""}],
          "matrix": [{"name": "save", "line": 3, "cc": 2, "nloc": 5, "responsibilities": ["r1"], "evidence": "repo"}],
          "options": [{"id": "o1", "kind": "extract_class", "title": "Wydziel mail"}, {"id": "o2", "kind": "port", "title": "Port"}],
          "cleanups": [{"id": "c1", "kind": "dead_code", "title": "Usuń old", "fix": "Usuń.", "lines": [9]},
                       {"id": "c2", "kind": "magic_number", "title": "Próg 30", "fix": "Nazwij.", "lines": [4]}],
          "in_pr": False, "cost": 0.2}


def add_table(db):
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE refactor_assessments (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, number INTEGER, kind TEXT, "
                "path TEXT, symbol TEXT DEFAULT '', line INTEGER, focus TEXT DEFAULT '', state TEXT, requested_at TEXT, "
                "finished_at TEXT, sha TEXT, result TEXT, error TEXT, orders TEXT DEFAULT '[]')")
    ins = "INSERT INTO refactor_assessments (id, repo, number, kind, path, symbol, state, sha, result, orders) VALUES (?,?,?,?,?,?,?,?,?,?)"
    sent = json.dumps([{"id": 1, "options": ["o2"], "destination": "issue", "draft": False, "issue": 4, "by": "owner"}])
    done = json.dumps(RESULT)
    con.executemany(ins, [
        (1, "acme/demo", None, "class", PATH, "ItemService", "done", "old", done, "[]"),
        (2, "acme/demo", None, "class", PATH, "ItemService", "done", "old", done, sent),
        (3, "acme/demo", 7, "class", PATH, "ItemService", "done", HEAD, done, "[]"),
        (4, "acme/demo", None, "function", PATH, "ItemService.save", "queued", None, None, "[]"),
        (5, "other/repo", None, "class", PATH, "ItemService", "done", "x", done, "[]")])
    con.execute("INSERT INTO model_runs (stage, repo, cost) VALUES ('assess', 'acme/demo', 0.5)")
    con.commit()
    con.close()


class AssessTest(unittest.TestCase):
    call, act = test_prod.ProdTest.call, test_prod.ProdTest.act

    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        db = test_prod.friday_db(root)
        add_table(db)
        cls.fake = test_prod.FakeFriday()
        cls.conf = make_config(root, make_repo(root), friday_db=db)
        (root / "token").write_text(test_prod.TOKEN, encoding="utf-8")
        cls.conf.friday_api, cls.conf.friday_assess = cls.fake.url, True
        cls.token_file = root / "token"
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.fake.close()
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def setUp(self):
        self.fake.requests.clear()
        self.fake.replies.clear()
        self.conf.friday_assess, self.conf.prod_token_file = True, None       # prod mode is OFF: the switches are separate
        self.conf.projects[0].ask_friday = True

    def order(self, body, header="1"):
        import urllib.error
        import urllib.request
        h = {"Content-Type": "application/json", **({ASSESS_HEADER: header} if header else {})}
        req = urllib.request.Request(self.base + "/api/projects/demo/assessments", json.dumps(body).encode(), h, method="POST")
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def test_listing_and_detail(self):
        _, s = self.call(f"/api/projects/demo/assessments?path={PATH}")
        self.assertEqual((s["enabled"], s["reason"], s["avgUsd"]), (True, None, 0.5))
        self.assertEqual([a["id"] for a in s["items"]], [4, 3, 2])                # the newest of each question, this repo only
        self.assertEqual([a["atHead"] for a in s["items"]], [None, True, False])
        self.assertEqual((s["items"][2]["verdict"], s["items"][2]["orders"][0]["options"]), ("change", ["o2"]))
        self.assertNotIn("data", s["items"][0])
        _, a = self.call("/api/projects/demo/assessments/2")
        self.assertEqual([o["id"] for o in a["data"]["options"]], ["o1", "o2"])
        for bad in ("5", "99", "x"):
            self.assertEqual(self.call(f"/api/projects/demo/assessments/{bad}")[0], 404)
        self.assertTrue(self.call("/api/projects")[1][0]["assess"])
        self.assertEqual(self.fake.requests, [])                                  # GETs never call Friday

    def test_marks_count_what_still_waits_for_the_owner(self):
        project = self.conf.projects[0]
        head = git(project.repo, "rev-parse", "HEAD").strip()
        result = {**RESULT, "options": [{**RESULT["options"][0], "recommended": True}, {**RESULT["options"][1], "recommended": False}]}
        con = sqlite3.connect(self.conf.friday_db)
        try:
            con.executemany("INSERT INTO refactor_assessments (id, repo, kind, path, state, sha, result, orders) VALUES (?,?,?,?,?,?,?,?)", [
                (20, "acme/demo", "module", PATH, "done", head, json.dumps(RESULT), "[]"),
                (21, "acme/demo", "module", PATH, "done", head, json.dumps(result), json.dumps([{"id": 1, "options": ["c1"]}])),
                (22, "acme/demo", "module", "gone.py", "done", head, json.dumps(result), "[]")])
            con.commit()
            marks = lambda: self.call("/api/projects/demo/assessment-marks")[1]["items"]
            got = marks()
            self.assertEqual([(m["path"], m["id"], m["options"], m["cleanups"], m["open"], m["atHead"]) for m in got], [(PATH, 21, 1, 1, 2, True)])
            self.app.findings.ignore(project, {"key": f"option|{PATH}|magic_number|Próg 30", "ignored": True})
            self.assertEqual(marks()[0]["open"], 1)
            st, src = self.call(f"/api/projects/demo/source?path={PATH}&assessmentId=21&line=1&context=0")
            self.assertEqual((st, src["start"], len(src["lines"])), (200, 1, 1))
            self.assertEqual(self.call(f"/api/projects/demo/source?path=README.md&assessmentId=21")[0], 404)
        finally:
            self.app.findings.ignore(project, {"key": f"option|{PATH}|magic_number|Próg 30", "ignored": False})
            con.execute("DELETE FROM refactor_assessments WHERE id >= 20")
            con.commit()
            con.close()

    def test_at_head_follows_the_file_not_the_commit(self):
        project, svc = self.conf.projects[0], self.app.assess
        with TempDir() as root:
            old, project.repo = project.repo, make_repo(root)
            try:
                first = git(project.repo, "rev-parse", "HEAD").strip()
                row = {"number": None, "path": PATH, "sha": first}
                commit(project.repo, "another file", {"backend/other.py": "x = 1\n"})
                self.assertTrue(svc._views(project, [row])[0]["atHead"])
                commit(project.repo, "this file", {PATH: "x = 1\n"})
                self.assertFalse(svc._views(project, [row])[0]["atHead"])
            finally:
                project.repo = old

    def test_order_without_prod_mode(self):
        self.fake.replies[("POST", "/api/refactor-assessments")] = (202, {"id": 12})
        st, out = self.order({"kind": "class", "path": PATH, "symbol": "ItemService", "line": 3, "focus": "move_domain", "prId": "7"})
        self.assertEqual((st, out), (200, {"id": 12}))
        r = self.fake.requests[0]
        self.assertEqual(r["body"], {"repo": "acme/demo", "kind": "class", "path": PATH, "symbol": "ItemService",
                                     "focus": "move_domain", "refresh": False, "line": 3, "number": 7})
        self.assertEqual(r["headers"].get("x-friday"), "1")
        self.assertEqual(self.app.prod.history(self.conf.projects[0])[0]["kind"], "assessment")

    def test_refusals_never_reach_friday(self):
        ok = {"kind": "module", "path": PATH}
        self.assertEqual(self.order(ok, header=None)[1]["error"]["code"], "assess_header")
        for body, status in (({**ok, "kind": "x"}, 400), ({**ok, "path": "../a"}, 400), ({**ok, "path": "a/.env"}, 403),
                             ({"kind": "class", "path": PATH}, 400), ({**ok, "focus": "x"}, 400), ({**ok, "line": 0}, 400),
                             ({**ok, "prId": "s-1"}, 400), ({**ok, "refresh": 1}, 400)):
            self.assertEqual(self.order(body)[0], status, body)
        self.conf.projects[0].ask_friday = False                                  # a discreet project
        self.assertEqual(self.order(ok)[0], 403)
        self.conf.projects[0].ask_friday, self.conf.friday_assess = True, False
        self.assertEqual(self.order(ok)[1]["error"]["code"], "assess_off")
        self.assertEqual(self.fake.requests, [])

    def test_friday_refusal_is_reported(self):
        self.fake.replies[("POST", "/api/refactor-assessments")] = (409, {"error": "ta ocena już powstaje"})
        st, out = self.order({"kind": "module", "path": PATH})
        self.assertEqual((st, out["error"]["code"]), (502, "friday_rejected"))
        self.assertIn("już powstaje", out["error"]["message"])

    def test_chosen_options_need_prod_mode(self):
        body = {"kind": "assess-order", "assessmentId": 2, "options": ["o1"], "note": "bez zmiany API", "implement": True}
        self.assertEqual(self.act(body)[1]["error"]["code"], "prod_off")
        self.conf.prod_token_file = self.token_file
        self.assertEqual(self.act(body, token="wrong")[1]["error"]["code"], "prod_token")
        self.fake.replies[("POST", "/api/refactor-assessments/2/orders")] = (201, {"id": 2, "issue": 31})
        st, out = self.act(body)
        self.assertEqual(st, 200, out)
        self.assertIn("#31", out["summary"])
        self.assertEqual(self.fake.requests[0]["body"],
                         {"options": ["o1"], "destination": "issue", "note": "bez zmiany API", "implement": True})
        self.fake.requests.clear()
        for change, status in (({"options": ["o2"]}, 409), ({"options": ["o9"]}, 400), ({"options": []}, 400),
                               ({"assessmentId": 5}, 404), ({"assessmentId": 4}, 409)):
            self.assertEqual(self.act({**body, **change})[0], status, change)
        self.assertEqual(self.fake.requests, [])

    def test_older_friday_database(self):
        with TempDir() as root:
            conf = make_config(root, make_repo(root), friday_db=test_prod.friday_db(root))
            app = App(conf)
            try:
                self.assertEqual(app.assess.listing(conf.projects[0], PATH)["items"], [])
            finally:
                app.store.close()

    def test_config_switch(self):
        base = {"friday": {"assess": "yes"}, "project": []}
        with self.assertRaises(ConfigError):
            parse(base)
        self.assertFalse(parse({"project": []}).friday_assess)


if __name__ == "__main__":
    unittest.main()
