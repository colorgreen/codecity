"""Prod mode (docs/contract.md, "Prod mode: actions executed by Friday"): token, validation against Friday's data,
the requests sent to a FAKE Friday API (never the real one), timeouts, the action log, codemap events of the turn."""
import json
import sqlite3
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from codecity import config as cfg
from codecity import prod
from codecity.server import App, make_server

from fixtures import TempDir, make_config, make_friday_db, make_repo

TOKEN = "s3cret-token-for-tests"
HEAD = "a" * 40
FINDINGS = [{"severity": "high", "title": "Błąd A", "file": "backend/app/api/items.py", "line": 3},
            {"severity": "minor", "title": "Literówka", "file": "backend/app/api/items.py", "line": 5},
            {"severity": "major", "title": "Błąd C", "file": "backend/app/services/item_service.py", "line": 1}]
MAP = {"nodes": [], "findings": [
    {"id": "f1", "node": "n1", "file": "backend/app/api/items.py", "line": 4, "category": "duplication",
     "severity": "bad", "title": "Martwy duplikat", "suggestion": "Usuń kopię.", "options": ["Alias"]},
    {"id": "f2", "node": "n1", "file": "backend/app/api/items.py", "line": 9, "category": "naming",
     "severity": "warn", "title": "Nazwa", "suggestion": "Zmień nazwę."}]}


class FakeFriday:
    """A tiny Friday GUI API on an ephemeral 127.0.0.1 port: records every request, answers from `replies`."""

    def __init__(self):
        self.requests = []
        self.replies = {}          # (method, path) -> (status, body)
        self.delay = 0.0
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _any(self):
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n) if n else b""
                fake.requests.append({"method": self.command, "path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()},
                                      "body": json.loads(raw) if raw else None})
                if fake.delay:
                    time.sleep(fake.delay)
                status, body = fake.replies.get((self.command, self.path), (201, {"id": 1}))
                data = json.dumps(body).encode()
                try:
                    self.send_response(status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):     # the client gave up (the timeout test)
                    pass

            do_POST = do_PUT = do_GET = _any

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def friday_db(root):
    db = make_friday_db(root / "friday.db", prs=[
        {"number": 7, "title": "Tagi", "state": "OPEN", "head_sha": HEAD, "files": ["backend/app/api/items.py"]},
        {"number": 8, "title": "Bez pytania", "state": "OPEN", "head_sha": "b" * 40, "files": []},
        {"number": 9, "title": "Inna recenzja", "state": "OPEN", "head_sha": "c" * 40, "files": []},
    ], reviews=[
        {"id": 5, "number": 7, "head_sha": HEAD, "created_at": "2026-03-01T00:00:00Z", "findings": FINDINGS},
        {"id": 6, "number": 9, "head_sha": "c" * 40, "created_at": "2026-03-01T00:00:00Z", "findings": FINDINGS},
    ], checks=[], runs=[{"stage": "fixup", "cost": 0.2}, {"stage": "fixup", "cost": 0.4},
                        {"stage": "codemap", "cost": 0.6}, {"stage": "fixup", "cost": 9.0, "repo": "other/repo"}],
        decisions=[
        {"id": 11, "number": 7, "kind": "review", "options": {"fix": "Zastosuj", "close": "Zamknij", "ignore": "Zostaw"}},
        {"id": 12, "number": 7, "kind": "scope", "options": {"yes": "Tak", "no": "Nie"}},
        {"id": 13, "number": 7, "kind": "scope", "state": "done"},
        {"id": 14, "number": 9, "kind": "review", "options": {"fix": "Zastosuj", "ignore": "Zostaw"}},
        {"id": 15, "number": 1, "kind": "scope", "repo": "other/repo"},
    ])
    con = sqlite3.connect(db)
    con.execute("UPDATE decisions SET context=?", (json.dumps({"head_sha": HEAD}),))
    con.execute("UPDATE decisions SET context=? WHERE id=14", (json.dumps({"head_sha": "old" + "c" * 37}),))
    con.execute("CREATE TABLE code_maps (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, number INTEGER, head_sha TEXT, "
                "state TEXT, requested_by TEXT, finished_at TEXT, map TEXT, error TEXT, approved_by TEXT, "
                "approved_at TEXT, marks TEXT DEFAULT '{}')")
    con.execute("INSERT INTO code_maps (id, app, repo, number, head_sha, state, finished_at, map, marks) VALUES "
                "(3, 'demo', 'acme/demo', 7, ?, 'done', '2026-03-01T00:00:00Z', ?, ?)",
                (HEAD, json.dumps(MAP), json.dumps({"f2": {"action": "ignore", "sentAt": "x"}})))
    con.execute("INSERT INTO code_maps (id, app, repo, number, head_sha, state, finished_at, map, marks) VALUES "
                "(4, 'demo', 'acme/demo', 9, 'old', 'done', '2026-03-01T00:00:00Z', ?, '{}')", (json.dumps(MAP),))
    con.commit()
    con.close()
    return db


class ProdTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls.root = cls._tmp.__enter__()
        cls.repo = make_repo(root)
        cls.db = friday_db(root)
        cls.fake = FakeFriday()
        cls.conf = make_config(root, cls.repo, friday_db=cls.db)
        (root / "token").write_text(TOKEN + "\n", encoding="utf-8")
        cls.conf.friday_api = cls.fake.url
        cls.conf.prod_token_file = root / "token"
        cls.conf.friday_gui = "https://friday.example"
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
        self.fake.delay = 0.0

    def call(self, path, body=None, token=TOKEN, method=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers[prod.TOKEN_HEADER] = token
        req = urllib.request.Request(self.base + path, data=data, headers=headers,
                                     method=method or ("POST" if data is not None else "GET"))
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def act(self, body, token=TOKEN):
        return self.call("/api/projects/demo/friday/actions", body, token)

    # -- availability and token -------------------------------------------------------------------------------------
    def test_status_and_targets(self):
        st, s = self.call("/api/projects/demo/friday/actions", token=None)
        self.assertEqual(st, 200)
        self.assertTrue(s["available"])
        self.assertIsNone(s["reason"])
        self.assertEqual(s["guiUrl"], "https://friday.example/demo/decisions")
        self.assertEqual(s["costs"]["fixup"], 0.3)              # this repo only
        self.assertNotIn(TOKEN, json.dumps(s))
        st, t = self.call("/api/projects/demo/prs/7/friday", token=None)
        self.assertEqual(st, 200)
        self.assertEqual(t["review"]["decisionId"], 11)
        self.assertTrue(t["review"]["matches"])
        self.assertIsNone(t["reviewReason"])
        self.assertEqual(t["codeMap"]["id"], 3)
        self.assertTrue(t["codeMap"]["current"])
        self.assertFalse(t["codeMap"]["approved"])
        self.assertEqual(t["codeMap"]["guiUrl"], "https://friday.example/demo/code-maps/3")
        _, t8 = self.call("/api/projects/demo/prs/8/friday", token=None)
        self.assertIsNone(t8["review"])
        self.assertEqual(t8["reviewReason"], "Friday nie czeka teraz na decyzje o uwagach z recenzji tego PR.")
        _, t9 = self.call("/api/projects/demo/prs/9/friday", token=None)
        self.assertFalse(t9["review"]["matches"])
        self.assertFalse(t9["codeMap"]["current"])
        self.assertEqual(self.fake.requests, [])               # GETs never call Friday

    def test_unavailable_without_config(self):
        with TempDir() as root:
            conf = make_config(root, self.repo, friday_db=self.db)
            app = App(conf)
            try:
                s = app.prod.status(conf.projects[0])
                self.assertFalse(s["available"])
                self.assertEqual(s["reason"], "Tryb prod wyłączony w konfiguracji")
                conf.friday_api = self.fake.url
                conf.prod_token_file = root / "missing"
                self.assertIn("pliku z tokenem", app.prod.reason(conf.projects[0]))
                with self.assertRaises(prod.ProdError) as e:
                    app.prod.act(conf.projects[0], {"kind": "decision-answer", "decisionId": 12, "option": "yes"}, TOKEN)
                self.assertEqual(e.exception.code, "prod_off")
            finally:
                app.store.close()
        self.assertEqual(self.fake.requests, [])

    def test_token(self):
        body = {"kind": "decision-answer", "decisionId": 12, "option": "yes"}
        for tok in (None, "", "wrong", TOKEN + "x"):
            st, e = self.act(body, tok)
            self.assertEqual((st, e["error"]["code"]), (403, "prod_token"), tok)
        st, e = self.call("/api/projects/demo/friday/token", {}, "wrong")
        self.assertEqual((st, e["error"]["code"]), (403, "prod_token"))
        st, ok = self.call("/api/projects/demo/friday/token", {})
        self.assertEqual((st, ok["ok"]), (200, True))
        self.assertEqual(self.fake.requests, [])

    # -- the requests per kind --------------------------------------------------------------------------------------
    def last(self):
        self.assertEqual(len(self.fake.requests), 1)
        r = self.fake.requests[0]
        self.assertEqual(r["headers"].get("x-friday"), "1")       # Friday reads headers case-insensitively
        self.assertNotIn("origin", r["headers"])
        self.assertNotIn("x-codecity-token", r["headers"])
        self.assertEqual(r["headers"].get("x-forwarded-user"), "codecity")
        self.assertNotIn(TOKEN, json.dumps(r))
        return r

    def test_review_answer_fix_and_ignore(self):
        st, out = self.act({"kind": "review-answer", "prId": "7", "eventIds": ["r5-2", "r5-0"]})
        self.assertEqual(st, 200, out)
        r = self.last()
        self.assertEqual((r["method"], r["path"]), ("POST", "/api/decisions/11/answers"))
        self.assertEqual(r["body"], {"option": "fix", "findings": [0, 2]})
        self.assertEqual(out["fridayStatus"], 201)
        self.assertIn("decyzji #11", out["summary"])
        self.fake.requests.clear()
        st, out = self.act({"kind": "review-answer", "prId": "7", "eventIds": []})
        self.assertEqual(st, 200)
        self.assertEqual(self.last()["body"], {"option": "ignore"})

    def test_review_answer_validation(self):
        cases = [({"kind": "review-answer", "prId": "8", "eventIds": []}, 409, "not_waiting"),
                 ({"kind": "review-answer", "prId": "9", "eventIds": []}, 409, "stale_review"),
                 ({"kind": "review-answer", "prId": "7", "eventIds": ["r4-0"]}, 400, "bad_event"),
                 ({"kind": "review-answer", "prId": "7", "eventIds": ["r5-9"]}, 400, "bad_event"),
                 ({"kind": "review-answer", "prId": "7", "eventIds": ["cm3-f1"]}, 400, "bad_event"),
                 ({"kind": "review-answer", "prId": "s-x", "eventIds": []}, 400, "bad_request"),
                 ({"kind": "nope"}, 400, "bad_request")]
        for body, status, code in cases:
            st, e = self.act(body)
            self.assertEqual((st, e["error"]["code"]), (status, code), body)
        _, e = self.act(cases[0][0])
        self.assertEqual(e["error"]["message"], "Friday nie czeka teraz na decyzje o uwagach z recenzji tego PR.")
        self.assertEqual(self.fake.requests, [])

    def test_decision_answer(self):
        st, out = self.act({"kind": "decision-answer", "decisionId": "12", "option": "no"})
        self.assertEqual(st, 200, out)
        r = self.last()
        self.assertEqual((r["path"], r["body"]), ("/api/decisions/12/answers", {"option": "no"}))
        self.fake.requests.clear()
        for body, status, code in [({"decisionId": 12, "option": "maybe"}, 400, "bad_option"),
                                   ({"decisionId": 13, "option": "yes"}, 409, "not_waiting"),
                                   ({"decisionId": 15, "option": "yes"}, 404, "not_found"),
                                   ({"decisionId": 999, "option": "yes"}, 404, "not_found")]:
            st, e = self.act({"kind": "decision-answer", **body})
            self.assertEqual((st, e["error"]["code"]), (status, code), body)
        self.assertEqual(self.fake.requests, [])

    def test_codemap_reaction_and_approve(self):
        st, out = self.act({"kind": "codemap-reaction", "codeMapId": 3, "finding": "f1", "action": "issue"})
        self.assertEqual(st, 200, out)
        r = self.last()
        self.assertEqual((r["method"], r["path"]), ("POST", "/api/code-maps/3/reactions"))
        self.assertEqual(r["body"], {"finding": "f1", "action": "issue", "note": "", "remember": "none"})
        self.fake.requests.clear()
        for body, status, code in [({"codeMapId": 3, "finding": "f2", "action": "fix"}, 409, "already_sent"),
                                   ({"codeMapId": 3, "finding": "f9", "action": "fix"}, 404, "not_found"),
                                   ({"codeMapId": 3, "finding": "f1", "action": "defer"}, 400, "bad_action"),
                                   ({"codeMapId": 4, "finding": "f1", "action": "fix"}, 409, "stale_map")]:
            st, e = self.act({"kind": "codemap-reaction", **body})
            self.assertEqual((st, e["error"]["code"]), (status, code), body)
        self.assertEqual(self.fake.requests, [])
        # no drafts: approval
        st, out = self.act({"kind": "codemap-approve", "prId": "7"})
        self.assertEqual(st, 200, out)
        r = self.last()
        self.assertEqual((r["method"], r["path"], r["body"]), ("PUT", "/api/code-maps/3/approval", {}))
        self.fake.requests.clear()
        # a draft waits (the fake did not store it; the database is Friday's): the map's review is sent instead
        con = sqlite3.connect(self.db)
        con.execute("UPDATE code_maps SET marks=? WHERE id=3", (json.dumps({"f1": {"action": "fix", "draft": True}}),))
        con.commit()
        con.close()
        self.fake.replies[("POST", "/api/code-maps/3/reviews")] = (201, {"fixes": 1, "issues": 0, "ignored": 0,
                                                                         "work": 77, "approved": False})
        try:
            st, out = self.act({"kind": "codemap-approve", "prId": "7"})
            self.assertEqual(st, 200, out)
            r = self.last()
            self.assertEqual((r["method"], r["path"]), ("POST", "/api/code-maps/3/reviews"))
            self.assertIn("praca #77", out["summary"])
        finally:
            con = sqlite3.connect(self.db)
            con.execute("UPDATE code_maps SET marks=? WHERE id=3", (json.dumps({"f2": {"action": "ignore"}}),))
            con.commit()
            con.close()
        self.fake.requests.clear()
        st, e = self.act({"kind": "codemap-approve", "prId": "8"})
        self.assertEqual((st, e["error"]["code"]), (409, "no_code_map"))

    def test_new_item(self):
        area = self.app.worlds.get(self.conf.projects[0])[0].world["areas"][0]["id"]
        st, out = self.act({"kind": "new-item", "areaId": area, "text": "z przeglądarki", "title": "nie to"})
        self.assertEqual(st, 200, out)
        r = self.last()
        self.assertEqual((r["method"], r["path"]), ("POST", "/api/new-items"))
        b = r["body"]
        self.assertEqual((b["app"], b["repo"], b["type"]), ("demo", "acme/demo", "improvement"))
        draft = self.app.owner.refactor_draft(self.conf.projects[0], area)
        self.assertEqual((b["title"], b["body"]), (draft["title"], draft["body"]))    # never the browser's text
        self.assertEqual(b["components"], draft["components"])
        self.assertEqual(out["guiUrl"], "https://friday.example/demo/items")

    # -- "Zgłoś do Friday" (POST .../friday/dictation -> Friday's POST /api/dictations) ------------------------------
    def ask(self, body, token=TOKEN):
        return self.call("/api/projects/demo/friday/dictation", body, token)

    def test_dictation_forwards_body_exactly(self):
        self.fake.replies[("POST", "/api/dictations")] = (202, {"id": 42, "state": "analyzing"})
        text = "Kontekst z Code City: plik backend/app/api/items.py (osiedle api).\n\nPrzenieś to do services."
        st, out = self.ask({"transcript": text, "source": "speech", "draft": True, "target": "b:backend/app/api/items.py",
                            "app": "nie-to", "files": [{"name": "x", "text": "y"}]})
        self.assertEqual(st, 200, out)
        r = self.last()
        self.assertEqual((r["method"], r["path"]), ("POST", "/api/dictations"))
        self.assertEqual(r["body"], {"app": "demo", "transcript": text, "source": "speech", "draft": True})
        self.assertEqual(r["headers"].get("content-type"), "application/json; charset=utf-8")
        self.assertEqual(out["item"], {"id": 42, "state": "analyzing"})
        self.assertEqual((out["fridayStatus"], out["guiUrl"]), (202, "https://friday.example/demo/items"))
        self.assertIn("#42", out["summary"])
        self.assertEqual((out["action"]["kind"], out["action"]["target"]), ("dictation", "b:backend/app/api/items.py"))
        self.fake.requests.clear()
        st, out = self.ask({"transcript": "Tylko tekst"})                 # defaults: typed text, no draft
        self.assertEqual(st, 200, out)
        self.assertEqual(self.last()["body"], {"app": "demo", "transcript": "Tylko tekst", "source": "text", "draft": False})

    def test_dictation_token_and_validation(self):
        for tok in (None, "", "wrong"):
            st, e = self.ask({"transcript": "x"}, tok)
            self.assertEqual((st, e["error"]["code"]), (403, "prod_token"), tok)
        for body, code in (({"transcript": "  "}, "bad_request"), ({}, "bad_request"), ({"transcript": 5}, "bad_request"),
                           ({"transcript": "x", "source": "voice"}, "bad_request"),
                           ({"transcript": "x", "draft": "yes"}, "bad_request"),
                           ({"transcript": "x" * (prod.MAX_TRANSCRIPT + 1)}, "too_long")):
            st, e = self.ask(body)
            self.assertEqual((st, e["error"]["code"]), (400, code), body)
        self.assertEqual(self.fake.requests, [])

    def test_dictation_blocked_and_prod_off(self):
        p = self.conf.projects[0]
        p.ask_friday = False
        try:
            _, s = self.call("/api/projects/demo/friday/actions", token=None)
            self.assertEqual(s["ask"], {"enabled": False, "reason": prod.ASK_BLOCKED, "blocked": True})
            st, e = self.ask({"transcript": "x"})
            self.assertEqual((st, e["error"]["code"], e["error"]["message"]), (403, "ask_blocked", prod.ASK_BLOCKED))
            st, e = self.ask({"transcript": "x"}, "wrong")              # a wrong token is still a wrong token
            self.assertEqual((st, e["error"]["code"]), (403, "prod_token"))
            _, projects = self.call("/api/projects", token=None)
            self.assertEqual(projects[0]["askFriday"], False)
        finally:
            p.ask_friday = True
        _, s = self.call("/api/projects/demo/friday/actions", token=None)
        self.assertEqual((s["ask"], s["app"]), ({"enabled": True, "reason": None, "blocked": False}, "demo"))
        repo = p.friday_repo
        p.friday_repo = None                                          # prod mode not available for the project
        try:
            st, e = self.ask({"transcript": "x"})
            self.assertEqual((st, e["error"]["code"]), (409, "prod_off"))
        finally:
            p.friday_repo = repo
        f = self.conf.prod_token_file
        self.conf.prod_token_file = None                              # prod mode off in the configuration
        try:
            st, e = self.ask({"transcript": "x"})
            self.assertEqual((st, e["error"]["code"]), (403, "prod_off"))
            _, s = self.call("/api/projects/demo/friday/actions", token=None)
            self.assertEqual(s["ask"]["reason"], "Tryb prod wyłączony w konfiguracji")
        finally:
            self.conf.prod_token_file = f
        self.assertEqual(self.fake.requests, [])

    def test_dictation_friday_error_logged(self):
        self.fake.replies[("POST", "/api/dictations")] = (422, {"error": "pusta transkrypcja"})
        st, e = self.ask({"transcript": "x", "target": "a:backend/app"})
        self.assertEqual((st, e["error"]["code"], e["error"]["fridayStatus"]), (502, "friday_rejected", 422))
        self.assertIn("pusta transkrypcja", e["error"]["message"])
        _, s = self.call("/api/projects/demo/friday/actions", token=None)
        h = s["history"][0]
        self.assertEqual((h["kind"], h["target"], h["ok"]), ("dictation", "a:backend/app", False))

    def test_prod_off_for_one_project(self):
        p = self.conf.projects[0]
        p.prod = False
        try:
            _, s = self.call("/api/projects/demo/friday/actions", token=None)
            self.assertFalse(s["available"])
            self.assertIn("prod = false", s["reason"])
            st, e = self.act({"kind": "decision-answer", "decisionId": 12, "option": "yes"})
            self.assertEqual((st, e["error"]["code"]), (409, "prod_off"))
            st, e = self.ask({"transcript": "x"})
            self.assertEqual((st, e["error"]["code"]), (409, "prod_off"))
        finally:
            p.prod = True
        self.assertEqual(self.fake.requests, [])

    def test_prod_config(self):
        base = {"key": "k", "repo": "r", "components": [{"name": "a", "path": "a"}]}
        self.assertTrue(cfg.parse({"project": [base]}, app_root=self.root).projects[0].prod)
        self.assertFalse(cfg.parse({"project": [{**base, "prod": False}]}, app_root=self.root).projects[0].prod)
        with self.assertRaises(cfg.ConfigError):
            cfg.parse({"project": [{**base, "prod": "no"}]}, app_root=self.root)

    def test_ask_friday_config(self):
        base = {"key": "k", "repo": "r", "components": [{"name": "a", "path": "a"}]}
        self.assertTrue(cfg.parse({"project": [base]}, app_root=self.root).projects[0].ask_friday)
        self.assertFalse(cfg.parse({"project": [{**base, "ask_friday": False}]}, app_root=self.root).projects[0].ask_friday)
        with self.assertRaises(cfg.ConfigError):
            cfg.parse({"project": [{**base, "ask_friday": "no"}]}, app_root=self.root)

    # -- Friday's errors, timeouts, the log --------------------------------------------------------------------------
    def test_friday_errors_and_log(self):
        self.fake.replies[("POST", "/api/decisions/12/answers")] = (422, {"error": "decyzja nie czeka na odpowiedź"})
        st, e = self.act({"kind": "decision-answer", "decisionId": 12, "option": "yes"})
        self.assertEqual((st, e["error"]["code"], e["error"]["fridayStatus"]), (502, "friday_rejected", 422))
        self.assertIn("decyzja nie czeka na odpowiedź", e["error"]["message"])
        self.assertTrue(e["error"]["message"].startswith("Friday nie przyjął akcji"))
        _, s = self.call("/api/projects/demo/friday/actions", token=None)
        h = s["history"][0]
        self.assertEqual((h["kind"], h["target"], h["fridayStatus"], h["ok"]), ("decision-answer", "decision:12#7", 422, False))
        rows = self.app.store.q("SELECT body FROM prod_actions")
        self.assertNotIn(TOKEN, json.dumps(rows))

    def test_timeout_and_unreachable(self):
        old = prod.TIMEOUT
        prod.TIMEOUT = 0.3
        self.fake.delay = 1.0
        try:
            st, e = self.act({"kind": "decision-answer", "decisionId": 12, "option": "yes"})
        finally:
            prod.TIMEOUT = old
            self.fake.delay = 0.0
        self.assertEqual((st, e["error"]["code"]), (504, "friday_timeout"))
        self.assertIn("Sprawdź w Friday", e["error"]["message"])
        url = self.conf.friday_api
        s = __import__("socket").socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()                                 # a free port: nobody listens
        self.conf.friday_api = f"http://127.0.0.1:{port}"
        try:
            st, e = self.act({"kind": "decision-answer", "decisionId": 12, "option": "yes"})
        finally:
            self.conf.friday_api = url
        self.assertEqual((st, e["error"]["code"]), (502, "friday_unreachable"))
        _, s = self.call("/api/projects/demo/friday/actions", token=None)
        self.assertEqual([x["ok"] for x in s["history"][:2]], [False, False])

    def test_config_keys(self):
        conf = cfg.parse({"friday": {"db": "f.db", "api": "http://127.0.0.1:9/", "prod_token_file": "local/t",
                                     "gui_url": "https://g.example/"},
                          "project": [{"key": "k", "repo": "r", "friday_repo": "o/r", "friday_app": "kk",
                                       "components": [{"name": "a", "role": "backend", "path": "a"}]}]},
                         app_root=self.root)
        self.assertEqual((conf.friday_api, conf.friday_gui), ("http://127.0.0.1:9", "https://g.example"))
        self.assertEqual(conf.prod_token_file, self.root / "local" / "t")
        self.assertEqual(conf.projects[0].friday_app, "kk")
        bare = cfg.parse({"project": [{"key": "k", "repo": "r", "components": [{"name": "a", "path": "a"}]}]},
                         app_root=self.root)
        self.assertEqual((bare.friday_api, bare.prod_token_file, bare.friday_gui), (None, None, None))

    # -- codemap findings in the turn -------------------------------------------------------------------------------
    def test_turn_has_codemap_events(self):
        st, t = self.call("/api/projects/demo/prs/7/turn", token=None)
        self.assertEqual(st, 200, t)
        cm = [e for e in t["events"] if e["source"] == "codemap"]
        self.assertEqual([e["id"] for e in cm], ["cm3-f1", "cm3-f2"])
        self.assertEqual(cm[0]["severity"], "bad")
        self.assertEqual(cm[0]["fix"], "Usuń kopię.")
        self.assertEqual(cm[0]["codeMap"], {"id": 3, "finding": "f1", "headSha": HEAD, "sent": None, "draft": None})
        self.assertEqual(cm[1]["codeMap"]["sent"], "ignore")


if __name__ == "__main__":
    unittest.main()
