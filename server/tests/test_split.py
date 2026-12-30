"""Estate split: ordering a package assessment (validation, the request sent to a FAKE Friday), reading the plan and its
versions from Friday's database (snake_case there, camelCase here), the final order of its estates, example plans from
local files, the town after a plan from its `moves`, and the plain answer of an older Friday."""
import json
import sqlite3
import threading
import unittest
import urllib.error
import urllib.request

from codecity.assess import ASSESS_HEADER
from codecity.server import App, make_server
from codecity.split import old_friday
from codecity.prod import ProdError

import test_prod
from fixtures import TempDir, git, make_config, make_repo

PKG = "backend/app"
WEB = ["backend/app/api/__init__.py", "backend/app/api/items.py", "backend/app/api/users.py"]
LOGIC = ["backend/app/services/__init__.py", "backend/app/services/a.py", "backend/app/services/b.py",
         "backend/app/services/item_service.py"]


def estate(eid, name, files, imports, depends=("core",)):
    return {"id": eid, "name": name, "dir": f"{PKG}/{name}", "responsibility": f"Odpowiedzialność {name}.", "files": files,
            "gate": files[:1], "why": "Bo tak.", "origin": "model", "file_count": len(files), "nloc": 40 * len(files),
            "imports_to_rewrite": imports, "depends_on": list(depends)}


def plan(estates, verdict="change", revision=1, parent=None):
    """A package result as Friday's database keeps it (pa_stages.assess_package_build.build: snake_case)."""
    return {"verdict": verdict, "summary": "Dwa osiedla.", "reasons": ["api osobno", "usługi osobno"], "estates": estates,
            "steps": [{"estate": e["id"], "risk": "low", "why": "", "step": k, "after": estates[k - 2]["id"] if k > 1 else None}
                      for k, e in enumerate(estates, 1)],
            "core": {"files": [f"{PKG}/main.py"], "reason": "Wejście.", "file_count": 1, "nloc": 10},
            "moves": [{"from": f, "to": f"{e['dir']}/{f[len(PKG) + 1:]}", "estate": e["id"]} for e in estates for f in e["files"]],
            "cycles": [], "warnings": [], "unassigned": [], "dropped": [],
            "facts": {"path": PKG, "files": 16, "nloc": 600, "edges": 9, "cochange_pairs": 0, "commits": 1, "langs": ["Python"],
                      "module": "app", "ignored": {}, "families": []}, "revision": revision, "parent": parent, "cost": 1.1}


V1 = plan([estate("web", "web", WEB, 4), estate("logic", "logic", LOGIC, 6, ("core", "web"))])
V2 = plan([estate("web", "web", WEB, 4)], revision=2, parent=1)


def add_tables(db, head):
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE refactor_assessments (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, number INTEGER, kind TEXT, "
                "path TEXT, symbol TEXT DEFAULT '', line INTEGER, focus TEXT DEFAULT '', state TEXT, requested_at TEXT, "
                "finished_at TEXT, sha TEXT, result TEXT, error TEXT, orders TEXT DEFAULT '[]', parent_id INTEGER, "
                "request TEXT NOT NULL DEFAULT '{}')")
    con.execute("CREATE TABLE new_items (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, title TEXT, body TEXT, state TEXT, "
                "number INTEGER, implement INTEGER)")
    ins = ("INSERT INTO refactor_assessments (id, repo, kind, path, state, sha, result, orders, parent_id, request) "
           "VALUES (?,?,?,?,?,?,?,?,?,?)")
    order = json.dumps([{"id": 1, "options": ["web"], "destination": "issue", "draft": False, "issue": 31, "issues": [31]}])
    con.executemany(ins, [
        (1, "acme/demo", "package", PKG, "done", head, json.dumps(V1), "[]", None, "{}"),
        (2, "acme/demo", "package", PKG, "done", head, json.dumps(V2), "[]", 1,
         json.dumps({"note": "bez usług", "estate_notes": [{"estate": "logic", "verdict": "drop", "note": ""}]})),
        (3, "acme/demo", "package", PKG, "failed", None, None, "[]", 2, json.dumps({"note": "x"})),
        (4, "acme/demo", "package", "backend/app/models", "done", head, json.dumps(plan([], verdict="keep")), "[]", None, "{}"),
        (5, "acme/demo", "package", "backend/old", "done", "0" * 40,
         json.dumps(plan([estate("x", "x", ["backend/old/gone.py", "backend/old/gone2.py"], 1)])), "[]", None, "{}"),
        (6, "acme/demo", "package", PKG, "done", head, json.dumps(V1), order, None, "{}"),
    ])
    con.execute("INSERT INTO new_items (id, app, repo, title, state, number) VALUES (31, 'demo', 'acme/demo', 'Refaktor app: web', 'created', 44)")
    con.execute("INSERT INTO items (repo, number, kind, title, state, url) VALUES ('acme/demo', 44, 'issue', 'web', 'OPEN', 'https://x/44')")
    con.commit()
    con.close()


class SplitTest(unittest.TestCase):
    call = test_prod.ProdTest.call

    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls.root = cls._tmp.__enter__()
        cls.repo = make_repo(root)
        cls.head = git(cls.repo, "rev-parse", "HEAD").strip()
        db = test_prod.friday_db(root)
        add_tables(db, cls.head)
        d = root / "scenarios" / "demo"
        d.mkdir(parents=True)
        (d / "app-plan.json").write_text(json.dumps({"assessment": {"kind": "package", "path": PKG, "sha": cls.head, "data": V1}}), "utf-8")
        (d / "stale.json").write_text(json.dumps({"assessment": {"kind": "package", "path": PKG, "sha": "f" * 40,
                                      "data": plan([estate("y", "y", ["backend/app/nope.py", "backend/app/nope2.py"], 1)])}}), "utf-8")
        (d / "junk.json").write_text(json.dumps({"assessment": {"path": "../x", "data": {}}}), "utf-8")
        cls.fake = test_prod.FakeFriday()
        cls.conf = make_config(root, cls.repo, friday_db=db)
        cls.conf.friday_api, cls.conf.friday_assess, cls.conf.friday_orders = cls.fake.url, True, True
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
        self.conf.friday_assess, self.conf.friday_orders = True, True
        self.conf.projects[0].ask_friday = True

    def post(self, path, body, header="1"):
        h = {"Content-Type": "application/json", **({ASSESS_HEADER: header} if header else {})}
        req = urllib.request.Request(self.base + path, json.dumps(body).encode(), h, method="POST")
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def order(self, body, header="1"):
        return self.post("/api/projects/demo/assessments", body, header)

    # -- reading --------------------------------------------------------------------------------------------------------
    def test_listing_has_the_newest_version_and_the_example(self):
        _, s = self.call(f"/api/projects/demo/assessments?path={PKG}", token=None)
        self.assertEqual((s["enabled"], s["ordersEnabled"]), (True, True))
        ids = [a["id"] for a in s["items"]]
        self.assertEqual(ids, [6, "x-app-plan", "x-stale"])                 # one question per path; examples after
        self.assertTrue(s["items"][0]["atHead"])
        self.assertEqual(s["items"][1]["example"], True)
        self.assertIsNone(s["items"][2]["atHead"])                          # its commit is not in the repo
        self.assertEqual(self.fake.requests, [])

    def test_plan_in_camel_case_with_versions_and_request(self):
        _, a = self.call("/api/projects/demo/assessments/2", token=None)
        self.assertEqual((a["revision"], a["revisions"], a["newest"], a["parent"]), (2, [1, 2], True, 1))
        self.assertEqual(a["request"], {"note": "bez usług", "estateNotes": [{"estate": "logic", "verdict": "drop", "note": ""}]})
        e = a["data"]["estates"][0]
        self.assertEqual((e["fileCount"], e["importsToRewrite"], e["dependsOn"]), (3, 4, ["core"]))
        self.assertEqual(a["data"]["core"]["fileCount"], 1)
        _, v1 = self.call("/api/projects/demo/assessments/1", token=None)
        self.assertEqual((v1["revision"], v1["newest"]), (1, False))       # the failed version 3 does not count
        _, ordered = self.call("/api/projects/demo/assessments/6", token=None)
        self.assertEqual(ordered["issues"]["web"], {"id": 31, "state": "open", "number": 44, "title": "Refaktor app: web",
                                                    "url": "https://x/44"})
        _, x = self.call("/api/projects/demo/assessments/x-app-plan", token=None)
        self.assertEqual((x["example"], x["data"]["estates"][1]["importsToRewrite"]), (True, 6))
        self.assertEqual(self.call("/api/projects/demo/assessments/x-nope", token=None)[0], 404)

    def test_an_older_database_without_versions(self):
        with TempDir() as root:
            db = test_prod.friday_db(root)
            con = sqlite3.connect(db)
            con.execute("CREATE TABLE refactor_assessments (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, number INTEGER, kind TEXT, "
                        "path TEXT, symbol TEXT, line INTEGER, focus TEXT, state TEXT, requested_at TEXT, finished_at TEXT, "
                        "sha TEXT, result TEXT, error TEXT, orders TEXT DEFAULT '[]')")
            con.execute("INSERT INTO refactor_assessments (id, repo, kind, path, symbol, state, result) VALUES "
                        "(1, 'acme/demo', 'module', 'a.py', '', 'done', '{}')")
            con.commit()
            con.close()
            from codecity.friday import FridayDB
            f = FridayDB(db)
            a = f.assessment(1)
            self.assertNotIn("parent", a)
            self.assertEqual([x["id"] for x in f.assessment_chain(1)], [1])
            self.assertEqual(f.queued_items([1]), {})

    # -- ordering ---------------------------------------------------------------------------------------------------------
    def test_order_maps_to_friday(self):
        self.fake.replies[("POST", "/api/refactor-assessments")] = (202, {"id": 12})
        self.assertEqual(self.order({"kind": "package", "path": PKG + "/"}), (200, {"id": 12}))
        self.assertEqual(self.fake.requests[0]["body"], {"repo": "acme/demo", "kind": "package", "path": PKG, "refresh": False})
        st, _ = self.order({"kind": "package", "path": PKG, "revise": 2, "note": "  usługi\x07 osobno ",
                            "estateNotes": [{"estate": "web", "verdict": "change", "note": "bez users.py"}]})
        self.assertEqual(st, 200)
        self.assertEqual(self.fake.requests[1]["body"], {"repo": "acme/demo", "kind": "package", "path": PKG, "refresh": False,
                                                         "revise": 2, "estateNotes": [{"estate": "web", "verdict": "change",
                                                                                       "note": "bez users.py"}],
                                                         "note": "usługi  osobno"})
        log = self.app.prod.history(self.conf.projects[0])
        self.assertEqual((log[0]["kind"], log[0]["target"]), ("assessment", f"package:{PKG}#v2"))

    def test_refusals_never_reach_friday(self):
        ok = {"kind": "package", "path": PKG}
        self.assertEqual(self.order(ok, header=None)[1]["error"]["code"], "assess_header")
        for body, code in (({**ok, "path": "../x"}, "bad_request"), ({**ok, "path": "backend/nope"}, "not_found"),
                           ({**ok, "path": "backend/app/api"}, "too_small"), ({**ok, "symbol": "X"}, "bad_request"),
                           ({**ok, "note": "x" * 2001}, "too_long"), ({**ok, "refresh": "yes"}, "bad_request"),
                           ({**ok, "estateNotes": [{"estate": "web", "verdict": "keep"}]}, "bad_request"),
                           ({**ok, "revise": 1, "note": "x"}, "stale_version"), ({**ok, "revise": 4, "note": "x"}, "bad_request"),
                           ({**ok, "revise": 3, "note": "x"}, "not_ready"), ({**ok, "revise": 99, "note": "x"}, "not_found"),
                           ({**ok, "revise": 2}, "bad_request"), ({**ok, "revise": "x-app-plan", "note": "x"}, "bad_request"),
                           ({**ok, "revise": 2, "estateNotes": [{"estate": "zzz", "verdict": "keep"}]}, "bad_estate"),
                           ({**ok, "revise": 2, "estateNotes": [{"estate": "web", "verdict": "change"}]}, "bad_request"),
                           ({**ok, "revise": 2, "estateNotes": [{"estate": "web", "verdict": "maybe"}]}, "bad_request"),
                           ({**ok, "revise": 2, "estateNotes": [{"estate": "web", "verdict": "drop", "note": "x" * 1001}]}, "too_long")):
            self.assertEqual(self.order(body)[1]["error"]["code"], code, body)
        self.conf.projects[0].ask_friday = False
        self.assertEqual(self.order(ok)[0], 403)
        self.conf.projects[0].ask_friday, self.conf.friday_assess = True, False
        self.assertEqual(self.order(ok)[1]["error"]["code"], "assess_off")
        self.assertEqual(self.fake.requests, [])

    def test_old_friday_says_so_plainly(self):
        self.fake.replies[("POST", "/api/refactor-assessments")] = (400, {"error": "kind: class | function | entity | module"})
        st, out = self.order({"kind": "package", "path": PKG})
        self.assertEqual((st, out["error"]["code"]), (502, "friday_no_package"))
        self.assertIn("Friday nie ma jeszcze oceny osiedli: zna tylko oceny class, function, entity, module", out["error"]["message"])
        self.assertNotIn("Traceback", out["error"]["message"])
        self.fake.replies[("POST", "/api/refactor-assessments")] = (409, {"error": "baza czeka na migrację ocen pakietu - zleć za chwilę"})
        self.assertEqual(self.order({"kind": "package", "path": PKG})[1]["error"]["code"], "friday_migration")
        self.fake.replies[("POST", "/api/refactor-assessments")] = (409, {"error": "ta ocena już powstaje"})
        self.assertEqual(self.order({"kind": "package", "path": PKG})[1]["error"]["code"], "friday_rejected")
        self.assertFalse(self.app.prod.history(self.conf.projects[0])[0]["ok"])
        e = old_friday(ProdError(502, "friday_rejected", "Friday nie przyjął akcji: kind: class | module | package.", fridayStatus=400))
        self.assertEqual(e.code, "friday_rejected")                     # a Friday that knows packages: its own words

    # -- the final decision ---------------------------------------------------------------------------------------------
    def test_approve_maps_to_friday(self):
        self.fake.replies[("POST", "/api/refactor-assessments/2/orders")] = (201, {"issues": [51], "sequence": "po kolei"})
        st, out = self.post("/api/projects/demo/assessments/2/orders", {"implement": True, "note": "ostrożnie"})
        self.assertEqual((st, out["issues"], out["sequence"]), (200, [51], "po kolei"))
        self.assertEqual(self.fake.requests[0]["body"], {"options": ["web"], "destination": "issue", "note": "ostrożnie", "implement": True})
        self.assertIn("1 zgłoszenie", out["summary"])
        self.assertEqual(self.app.prod.history(self.conf.projects[0])[0]["kind"], "split-order")
        self.post("/api/projects/demo/assessments/6/orders", {"implement": False})       # the estates not ordered yet
        self.assertEqual(self.fake.requests[1]["body"]["options"], ["logic"])

    def test_approve_refusals(self):
        p = "/api/projects/demo/assessments/{}/orders"
        for aid, body, code in (
                                ("2", {"implement": "yes"}, "bad_request"), ("1", {"implement": False}, "stale_version"),
                                ("3", {"implement": False}, "not_ready"), ("4", {"implement": False}, "nothing_to_do"),
                                ("6", {"implement": False, "options": ["web"]}, "already_sent"),
                                ("2", {"implement": False, "options": ["zzz"]}, "bad_estate"), ("99", {"implement": False}, "not_found"),
                                ("x-app-plan", {"implement": False}, "example")):
            got = self.post(p.format(aid), body)[1]
            self.assertEqual(got.get("error", {}).get("code"), code, (aid, body, got))
        self.assertEqual(self.post(p.format(2), {"implement": False}, header=None)[1]["error"]["code"], "assess_header")
        self.conf.friday_orders = False
        self.assertEqual(self.post(p.format(2), {"implement": False})[1]["error"]["code"], "orders_off")
        self.assertEqual(self.fake.requests, [])

    # -- the town after ---------------------------------------------------------------------------------------------------
    def test_town_after_the_plan(self):
        for aid in ("1", "x-app-plan"):
            st, w = self.call(f"/api/projects/demo/assessments/{aid}/world", token=None)
            self.assertEqual(st, 200, w)
            self.assertTrue(w["project"]["hypothetical"])
            paths = {a["path"] for a in w["areas"]}
            self.assertTrue({f"{PKG}/web", f"{PKG}/logic", f"{PKG}/web/api"} <= paths, paths)
            files = {b["path"] for b in w["buildings"]}
            self.assertIn(f"{PKG}/web/api/items.py", files)
            self.assertNotIn(f"{PKG}/api/items.py", files)
            self.assertIn(f"{PKG}/web/__init__.py", files)                 # the new Python package's own file
        _, today = self.call("/api/projects/demo/world", token=None)
        self.assertIn(f"{PKG}/api/items.py", {b["path"] for b in today["buildings"]})   # nothing written

    def test_town_after_a_plan_that_does_not_fit(self):
        st, out = self.call("/api/projects/demo/assessments/x-stale/world", token=None)
        self.assertEqual((st, out["error"]["code"]), (409, "plan_stale"))
        self.assertIn("Plan oceniono na commicie fffffff, a mapa pokazuje " + self.head[:7], out["error"]["message"])
        self.assertEqual(self.call("/api/projects/demo/assessments/5/world", token=None)[1]["error"]["code"], "plan_stale")
        self.assertEqual(self.call("/api/projects/demo/assessments/4/world", token=None)[1]["error"]["code"], "no_after_world")


if __name__ == "__main__":
    unittest.main()
