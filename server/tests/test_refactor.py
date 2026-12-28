import json
import threading
import unittest
import urllib.error
import urllib.request

from codecity.server import App, make_server
from codecity.turn import TurnError

from fixtures import TempDir, make_config, make_repo

MOVED = ("backend/app/api/users.py", "backend/app/people/api.py")
REFACTOR = {
    "pr": {"id": "people", "title": "Osobny kontekst: ludzie"},
    "events": [],
    "refactor": {
        "moves": [{"from": MOVED[0], "to": MOVED[1]}],
        "adds": [{"path": "backend/app/people/__init__.py", "nloc": 1, "kind": None,
                  "imports": ["backend/app/people/api.py"]}],
        "rewires": [{"file": "backend/app/main.py", "drop": None, "add": "backend/app/people/__init__.py"}],
        "note": "users -> people",
    },
}
BAD = {
    "missing": {"moves": [{"from": "backend/app/nope.py", "to": "backend/app/x.py"}]},
    "conflict": {"moves": [{"from": MOVED[0], "to": "backend/app/database.py"}]},
    "shape": {"moves": "everything"},
    "rewire": {"rewires": [{"file": "backend/app/main.py", "drop": "backend/app/nothing.py", "add": None}]},
}
GEO = ("islands", "areas", "lots", "placements", "bridges", "bridge_gates", "parked_lots")


def rect(o):
    return (o["x"], o["z"], o["w"], o["d"])


class RefactorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        repo = make_repo(root)
        d = root / "scenarios" / "demo"
        d.mkdir(parents=True)
        (d / "people.json").write_text(json.dumps(REFACTOR), encoding="utf-8")
        for name, rf in BAD.items():
            (d / f"bad-{name}.json").write_text(json.dumps({"pr": {"id": f"bad-{name}", "title": name}, "events": [],
                                                            "refactor": rf}), encoding="utf-8")
        (d / "plain.json").write_text(json.dumps({"pr": {"id": "plain", "title": "x"}, "events": []}), "utf-8")
        cls.conf = make_config(root, repo)
        cls.project = cls.conf.projects[0]
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def call(self, path):
        try:
            with urllib.request.urlopen(self.base + path) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def geography(self):
        conn = self.app.store.conn
        return {t: sorted(map(tuple, conn.execute(f"SELECT * FROM {t}").fetchall())) for t in GEO}

    def test_town_after_the_refactor(self):
        st, before = self.call("/api/projects/demo/world")
        self.assertEqual(st, 200)
        geo = self.geography()
        st, t = self.call("/api/projects/demo/prs/s-people/turn")
        self.assertEqual(st, 200, t)
        self.assertTrue(t["after"])
        self.assertEqual(t["plan"]["basis"], "refactor")
        ch = {c["path"]: c for s in t["steps"] for c in s["changes"]}
        self.assertEqual((ch[MOVED[1]]["status"], ch[MOVED[1]]["from"]), ("renamed", MOVED[0]))
        self.assertEqual(ch["backend/app/people/__init__.py"]["status"], "added")
        self.assertEqual(ch["backend/app/main.py"]["status"], "modified")
        st, after = self.call("/api/projects/demo/prs/s-people/world")
        self.assertEqual(st, 200)
        self.assertTrue(after["project"]["hypothetical"])
        # the persisted geography is never written
        self.assertEqual(self.geography(), geo)
        # nothing untouched moves
        ab = {b["path"]: b for b in after["buildings"]}
        for b in before["buildings"]:
            if b["path"] == MOVED[0]:
                self.assertNotIn(b["path"], ab)
                continue
            self.assertIn(b["path"], ab)
            self.assertEqual(rect(ab[b["path"]]), rect(b), b["path"])
        aa = {a["path"]: a for a in after["areas"]}
        for a in before["areas"]:
            self.assertEqual(aa[a["path"]]["rect"], a["rect"], a["path"])
        # the new estate, with the moved building and its gate (same gate and bridge as before)
        people = aa["backend/app/people"]
        moved = ab[MOVED[1]]
        self.assertEqual(moved["areaId"], people["id"])
        g0 = next(g for g in before["gates"] if any(e["path"].startswith("/api/people") for e in g["endpoints"]))
        g1 = next(g for g in after["gates"] if g["id"] == g0["id"])
        self.assertEqual(g1["buildingId"], moved["id"])
        self.assertEqual(({e["path"] for e in g1["endpoints"]}, g1["bridgeId"], g1["x"], g1["z"]),
                         ({e["path"] for e in g0["endpoints"]}, g0["bridgeId"], g0["x"], g0["z"]))
        self.assertEqual(people["boundary"]["gates"], 1)
        # contexts: the new estate first
        ctx = t["contexts"]
        self.assertEqual((ctx[0]["path"], ctx[0]["status"], ctx[0]["areaIdBefore"]),
                         ("backend/app/people", "added", None))
        self.assertEqual(ctx[0]["after"], people["boundary"])
        # the plan is told in terms of the town after: its ids, its network; the note of the refactor
        pl = t["plan"]
        self.assertEqual((pl["basis"], pl["note"]), ("refactor", "users -> people"))
        seg_ids = {sg["id"] for sg in after["network"]["segments"]}
        area_ids = {a["id"] for a in after["areas"]}
        flow_ids = {f["id"] for f in after["flows"]}
        # people/ found no room inside app/, so it is a district of its own (an annex of app): the import of the
        # moved router and the wiring of main.py come from the district app
        dep = next(d for d in pl["dependencies"] if d["toAreaId"] == people["id"])
        self.assertEqual((dep["status"], dep["fromAreaId"], dep["importsBefore"], dep["importsAfter"]),
                         ("added", aa["backend/app"]["id"], 0, 2))
        self.assertIn(dep["flowId"], flow_ids)
        self.assertEqual(dep["examples"], [{"from": "backend/app/api/__init__.py", "to": MOVED[1]},
                                           {"from": "backend/app/main.py", "to": "backend/app/people/__init__.py"}])
        for d in pl["dependencies"]:
            self.assertTrue({d["fromAreaId"], d["toAreaId"]} <= area_ids | {None})
            self.assertTrue(set(d["segments"]) <= seg_ids)
            for ex in d["examples"]:          # an import of the new estate is never put on one of its ancestors
                for end, aid in ((ex["from"], d["fromAreaId"]), (ex["to"], d["toAreaId"])):
                    if end.startswith("backend/app/people/"):
                        self.assertEqual(aid, people["id"])
        # the new district stands as near to its gate's bridgehead as free room allows
        from codecity import refactor
        rf = refactor.parse(REFACTOR["refactor"])
        built, _, _ = self.app.worlds.get(self.project)
        self.assertEqual(refactor.anchors(rf, built), {"backend/app/people": (g0["x"], g0["z"])})
        # cached: the same world again
        st, again = self.call("/api/projects/demo/prs/s-people/world")
        self.assertEqual(again, after)

    def test_errors(self):
        st, err = self.call("/api/projects/demo/prs/s-plain/world")
        self.assertEqual((st, err["error"]["code"]), (404, "no_after_world"))
        st, t = self.call("/api/projects/demo/prs/s-plain/turn")
        self.assertEqual((st, t["after"], t["contexts"]), (200, False, []))
        for name, (status, code) in {"missing": (400, "bad_refactor"), "conflict": (409, "refactor_conflict"),
                                     "shape": (400, "bad_refactor"), "rewire": (400, "bad_refactor")}.items():
            for path in (f"/api/projects/demo/prs/s-bad-{name}/turn", f"/api/projects/demo/prs/s-bad-{name}/world"):
                st, err = self.call(path)
                self.assertEqual((st, err["error"]["code"]), (status, code), path)
                self.assertTrue(err["error"]["message"])
        with self.assertRaises(TurnError):
            self.app.turns.after_world(self.project, "s-nothing")


if __name__ == "__main__":
    unittest.main()
