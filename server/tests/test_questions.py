"""Questions about the code: the request sent to a FAKE Friday (a thread of its own, or the PR's conversation) and the answers
read from Friday's database."""
import json
import sqlite3
import threading
import unittest
import urllib.error
import urllib.request

from codecity.assess import ASSESS_HEADER
from codecity.questions import QUOTE, quote, quoted_path
from codecity.server import App, make_server

import test_prod
from fixtures import TempDir, make_config, make_repo

PATH = "backend/app/services/item_service.py"


class QuestionsTest(unittest.TestCase):
    call = test_prod.ProdTest.call

    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        db = test_prod.friday_db(root)
        con = sqlite3.connect(db)
        con.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, repo TEXT, number INTEGER, role TEXT, text TEXT, state TEXT DEFAULT 'done', created_at TEXT DEFAULT 'x')")
        con.executemany("INSERT INTO messages (repo, number, role, text, state) VALUES (?,?,?,?,?)", [
            ("acme/demo", -1, "user", quote(PATH, 3, "plik") + "\n\nStare?", "done"), ("acme/demo", -1, "assistant", "Tak.", "done"),
            ("acme/demo", -2, "user", quote(PATH, None, "") + "\n\nPo co?", "done"), ("acme/demo", -2, "assistant", "Bo tak.", "done"),
            ("acme/demo", -2, "user", "A tam?", "pending"), ("other/x", -3, "user", quote(PATH, None, "") + "\n\nCudze", "done"),
            ("acme/demo", 7, "user", "Zwykłe", "done")])
        con.commit()
        con.close()
        cls.fake = test_prod.FakeFriday()
        cls.conf = make_config(root, make_repo(root), friday_db=db)
        cls.conf.friday_api, cls.conf.friday_assess = cls.fake.url, True
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    tearDownClass = classmethod(lambda cls: (cls.httpd.shutdown(), cls.httpd.server_close(), cls.fake.close(), cls.app.store.close(),
                                             cls._tmp.__exit__(None, None, None)))

    def setUp(self):
        self.fake.requests.clear()
        self.fake.replies.clear()
        self.conf.friday_assess, self.conf.projects[0].ask_friday = True, True

    def ask(self, body, header="1"):
        req = urllib.request.Request(self.base + "/api/projects/demo/questions", json.dumps(body).encode(),
                                     {"Content-Type": "application/json", **({ASSESS_HEADER: header} if header else {})}, method="POST")
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def test_the_newest_thread_of_a_path_and_a_pr_conversation(self):
        _, v = self.call(f"/api/projects/demo/questions?path={PATH}")
        self.assertEqual((v["enabled"], v["thread"], v["pending"]), (True, 2, True))
        self.assertEqual([(m["role"], m["text"], m["about"]) for m in v["messages"]],
                         [("user", "Po co?", PATH), ("assistant", "Bo tak.", None), ("user", "A tam?", None)])
        self.assertEqual(self.call("/api/projects/demo/questions?path=README.md")[1]["thread"], None)
        self.assertEqual([m["text"] for m in self.call(f"/api/projects/demo/questions?path={PATH}&prId=7")[1]["messages"]], ["Zwykłe"])
        self.assertEqual(self.fake.requests, [])

    def test_where_a_question_goes(self):
        self.fake.replies[("POST", "/api/code-questions")] = (201, {"id": 9})
        self.assertEqual(self.ask({"path": PATH, "line": 4, "label": "klasa A", "question": " Czemu? "}), (200, {"thread": 9}))
        self.assertEqual(self.fake.requests[-1]["body"], {"repo": "acme/demo", "path": PATH, "label": "klasa A", "question": "Czemu?", "line": 4})
        self.assertEqual(self.ask({"path": PATH, "question": "Dalej?", "thread": 2})[1], {"thread": 2})
        self.assertEqual((self.fake.requests[-1]["path"], self.fake.requests[-1]["body"]), ("/api/code-questions/2/messages", {"question": "Dalej?"}))
        self.assertEqual(self.ask({"path": "README.md", "question": "?", "thread": 2})[0], 404)
        self.assertEqual(self.ask({"path": PATH, "question": "W PR?", "prId": "7"})[0], 200)
        self.assertEqual((self.fake.requests[-1]["path"], self.fake.requests[-1]["body"]),
                         ("/api/items/acme/demo/7/messages", {"text": f"{QUOTE}`{PATH}`\n\nW PR?"}))
        self.ask({"question": "Cały PR?", "prId": "7"})
        self.assertEqual(self.fake.requests[-1]["body"], {"text": "Cały PR?"})

    def test_refusals(self):
        good = {"path": PATH, "question": "?"}
        self.assertEqual(self.ask(good, header=None)[0], 403)
        for bad in ({"question": ""}, {"path": None}, {"path": "../x"}, {"line": 0}, {"prId": "s-1"}, {"thread": -1}, {"question": "x" * 5000}):
            self.assertEqual(self.ask({**good, **bad})[0], 400, bad)
        self.assertEqual(self.ask({**good, "path": ".env"})[0], 403)
        self.conf.friday_assess = False
        self.assertEqual(self.ask(good)[0], 409)
        self.conf.friday_assess, self.conf.projects[0].ask_friday = True, False
        self.assertEqual(self.ask(good)[0], 403)
        self.assertEqual(self.fake.requests, [])

    def test_a_friday_without_the_endpoint(self):
        self.fake.replies[("POST", "/api/code-questions")] = (404, {"detail": "brak"})
        st, r = self.ask({"path": PATH, "question": "?"})
        self.assertEqual((st, r["error"]["code"]), (502, "friday_old"))

    def test_quote_round_trip(self):
        self.assertEqual(quoted_path(quote("a/b.ts", 12, "klasa `X`")), "a/b.ts")
        self.assertIsNone(quoted_path("zwykły `a/b.ts`"))


if __name__ == "__main__":
    unittest.main()
