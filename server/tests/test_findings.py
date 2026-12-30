"""Findings of a file: issues that name it, ignoring, and turning one finding into work through a FAKE Friday."""
import json
import sqlite3
import threading
import unittest
import urllib.error
import urllib.request

from codecity.config import ConfigError, parse
from codecity.findings import smell_key
from codecity.server import App, make_server

import test_prod
from fixtures import TempDir, commit, make_config, make_repo
from test_assess import PATH, add_table

BIG = "backend/app/services/big.py"
TWISTED = "def twisted(a):\n" + "".join(f"    if a == {i}:\n        a += {i}\n" for i in range(14)) + "    return a\n"


class FindingsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        db = test_prod.friday_db(root)
        add_table(db)
        con = sqlite3.connect(db)
        con.execute("CREATE TABLE new_items (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, title TEXT, body TEXT, state TEXT, number INTEGER, implement INTEGER)")
        con.executemany("INSERT INTO items (repo, number, kind, title, body, state, url, updated_at) VALUES ('acme/demo', ?, 'issue', ?, ?, ?, ?, ?)", [
            (31, "Zamknięte", f"`{PATH}`", "CLOSED", "https://x/31", "2026-03-03"), (30, "Otwarte", f"plik {PATH}:3", "OPEN", "https://x/30", "2026-03-01"),
            (32, "Nie ten plik", "inny", "OPEN", "https://x/32", "2026-03-04")])
        con.execute("INSERT INTO new_items (app, repo, title, body, state, implement) VALUES ('demo', 'acme/demo', 'Czeka', ?, 'queued', 1)", (PATH,))
        con.commit()
        con.close()
        repo = make_repo(root)
        commit(repo, "big", {BIG: TWISTED})
        cls.fake = test_prod.FakeFriday()
        cls.conf = make_config(root, repo, friday_db=db)
        cls.conf.friday_api = cls.fake.url
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}/api/projects/demo/"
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
        self.conf.friday_orders = True
        self.conf.projects[0].ask_friday = True

    def call(self, path, body=None, method=None, header=True):
        h = {"Content-Type": "application/json", **({"X-Codecity-Assess": "1"} if header else {})}
        req = urllib.request.Request(self.base + path, json.dumps(body).encode() if body is not None else None, h, method=method)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def smell(self):
        return next(s for s in self.call("world")[1]["smells"] if s["file"] == BIG and s["kind"] == "complexity")

    def test_issues_that_name_the_file_open_first_then_the_queue(self):
        got = self.call(f"findings?path={PATH}")[1]
        self.assertEqual([(i["number"], i["state"]) for i in got["issues"]], [(30, "open"), (31, "closed"), (None, "queued")])
        self.assertTrue(got["canOrder"])
        self.assertNotIn("body", got["issues"][0])
        self.assertEqual(self.call("findings?path=a/.env")[0], 400)

    def test_ignoring_stays_here(self):
        key = smell_key(self.smell())
        self.assertEqual(self.call("findings/ignored", {"key": key, "ignored": True}, "PUT")[1]["ignored"], [key])
        self.assertEqual(self.call(f"findings?path={BIG}")[1]["ignored"], [key])
        self.assertEqual(self.call("findings/ignored", {"key": key, "ignored": False}, "PUT")[1]["ignored"], [])
        self.assertEqual(self.call("findings/ignored", {"key": ""}, "PUT")[0], 400)
        self.assertEqual(self.fake.requests, [])

    def test_a_smell_becomes_an_item_written_on_the_server(self):
        self.fake.replies[("POST", "/api/new-items")] = (201, {"id": 9})
        s = self.smell()
        status, out = self.call("findings/orders", {"smellId": s["id"], "implement": True, "title": "z przeglądarki"})
        self.assertEqual((status, "#9" in out["summary"]), (200, True))
        body = self.fake.requests[0]["body"]
        self.assertEqual((body["repo"], body["implement"], body["type"]), ("acme/demo", True, "chore"))
        self.assertIn("twisted", body["title"])
        self.assertIn(BIG, body["body"])
        # Friday's item is remembered with the order: the map follows it ("Work on a building")
        self.assertEqual(self.app.store.q("SELECT friday_ref FROM prod_actions WHERE kind='finding' ORDER BY id DESC LIMIT 1"), [(9,)])
        self.assertEqual(self.call("work"), (200, {"items": []}))        # Friday has no item 9: nothing to show

    def test_an_option_of_an_assessment(self):
        self.fake.replies[("POST", "/api/refactor-assessments/2/orders")] = (201, {"issue": 5})
        self.assertEqual(self.call("findings/orders", {"assessmentId": 2, "option": "o1", "implement": False})[0], 200)
        self.assertEqual(self.fake.requests[0]["body"]["options"], ["o1"])
        self.assertEqual(self.call("findings/orders", {"assessmentId": 2, "option": "o2", "implement": False})[1]["error"]["code"], "already_sent")

    def test_cleanups_of_an_assessment_go_together(self):
        self.fake.replies[("POST", "/api/refactor-assessments/2/orders")] = (201, {"issue": 6})
        self.assertEqual(self.call("findings/orders", {"assessmentId": 2, "options": ["c1", "c2"], "implement": True})[0], 200)
        self.assertEqual((self.fake.requests[0]["body"]["options"], self.fake.requests[0]["body"]["implement"]), (["c1", "c2"], True))
        self.assertEqual(self.call("findings/orders", {"assessmentId": 2, "options": ["c9"], "implement": True})[0], 400)
        self.assertEqual(self.call("findings/orders", {"assessmentId": 2, "options": [], "implement": True})[0], 400)

    def test_refusals_never_reach_friday(self):
        ok = {"smellId": self.smell()["id"], "implement": False}
        self.assertEqual(self.call("findings/orders", ok, header=False)[0], 403)
        self.assertEqual(self.call("findings/orders", {**ok, "smellId": "m-x"})[0], 404)
        self.assertEqual(self.call("findings/orders", {"smellId": ok["smellId"]})[0], 400)
        self.conf.friday_orders = False
        self.assertEqual(self.call("findings/orders", ok)[0], 409)
        self.conf.friday_orders, self.conf.projects[0].ask_friday = True, False
        self.assertEqual(self.call("findings/orders", ok)[0], 403)
        self.assertEqual(self.fake.requests, [])

    def test_config(self):
        self.assertFalse(parse({"project": []}).friday_orders)
        with self.assertRaises(ConfigError):
            parse({"friday": {"orders": "yes"}, "project": []})


if __name__ == "__main__":
    unittest.main()
