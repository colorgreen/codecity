import gzip
import json
import threading
import unittest
import urllib.error
import urllib.request

from codecity.server import App, make_server

from fixtures import TempDir, make_config, make_repo

SCENARIO = {"pr": {"id": "x", "title": "Scenariusz"},
            "events": [{"id": "a", "severity": "bad", "title": "Błąd", "file": "backend/app/api/items.py"}]}


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        repo = make_repo(root)
        (root / "scenarios" / "demo").mkdir(parents=True)
        (root / "scenarios" / "demo" / "x.json").write_text(json.dumps(SCENARIO), encoding="utf-8")
        cls.conf = make_config(root, repo)
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.root = root

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def call(self, path, body=None, headers=None, method=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, headers=headers or {},
                                     method=method or ("POST" if data is not None or path.endswith("/reset") else "GET"))
        try:
            with urllib.request.urlopen(req) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
                return r.status, json.loads(raw) if "json" in r.headers.get("Content-Type", "") else raw, r.headers
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read()), e.headers

    def test_projects_and_world(self):
        st, data, _ = self.call("/api/health")
        self.assertEqual((st, data["ok"]), (200, True))
        st, data, _ = self.call("/api/projects")
        self.assertEqual(st, 200)
        self.assertEqual(data[0]["key"], "demo")
        self.assertEqual(data[0]["hasFriday"], False)
        self.assertEqual(data[0]["prCount"], 1)
        self.assertEqual(len(data[0]["sha"]), 40)
        st, w, headers = self.call("/api/projects/demo/world", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(st, 200)
        self.assertEqual(headers.get("Content-Encoding"), "gzip")
        for key in ("project", "bounds", "cities", "areas", "buildings", "gates", "shapes", "roads",
                    "routes", "smells", "network", "flows", "terrain", "resources", "stats"):
            self.assertIn(key, w)
        self.assertEqual(set(w["terrain"]), {"islands", "river", "bridges"})
        self.assertIn("-v15-", headers.get("ETag"))
        bid = w["buildings"][0]["id"]
        st, d, _ = self.call(f"/api/projects/demo/building?id={bid}")
        self.assertEqual(st, 200)
        for key in ("functions", "importsOut", "importsIn", "exports", "props", "shapes", "endpoints"):
            self.assertIn(key, d)
        self.assertNotIn("lines", d)
        self.assertEqual(self.call("/api/projects/demo/building?id=nope")[0], 404)
        self.assertEqual(self.call("/api/projects/none/world")[0], 404)
        st, err, _ = self.call("/api/nothing")
        self.assertEqual((st, err["error"]["code"]), (404, "not_found"))

    def test_streets(self):
        st, w, _ = self.call("/api/projects/demo/world")
        by = {b["path"]: b for b in w["buildings"]}
        bid = by["frontend/src/features/items/page.tsx"]["id"]
        st, streets, _ = self.call(f"/api/projects/demo/streets?buildingId={bid}")
        self.assertEqual(st, 200)
        self.assertTrue(streets)
        seg_ids = {s["id"] for s in w["network"]["segments"]}
        for s in streets:
            for key in ("id", "roadIds", "fromBuildingId", "toBuildingId", "fromAreaId", "toAreaId", "count",
                        "cargo", "points", "segments"):
                self.assertIn(key, s)
            self.assertIn(bid, (s["fromBuildingId"], s["toBuildingId"]))
            self.assertEqual(s["count"], len(s["roadIds"]))
            self.assertTrue(set(s["segments"]) <= seg_ids)
        aid = by["backend/app/services/a.py"]["areaId"]
        st, streets, _ = self.call(f"/api/projects/demo/streets?areaId={aid}")
        self.assertEqual(st, 200)
        sid = next(x["id"] for x in w["shapes"] if x["name"] == "Item")
        self.assertEqual(self.call(f"/api/projects/demo/streets?shapeId={sid}")[0], 200)
        for q, code in (("", "bad_query"), ("buildingId=nope", "unknown_building"), ("areaId=nope", "unknown_area"),
                        ("shapeId=nope", "unknown_shape"), (f"buildingId={bid}&areaId={aid}", "bad_query")):
            st, err, _ = self.call(f"/api/projects/demo/streets?{q}")
            self.assertEqual((st, err["error"]["code"]), (400, code), q)

    def test_source_refuses_sensitive_and_untracked(self):
        st, src, _ = self.call("/api/projects/demo/source?path=backend/app/api/items.py&line=10&context=2")
        self.assertEqual(st, 200)
        self.assertEqual((src["start"], len(src["lines"])), (8, 5))
        for path, code in ((".env", 403), ("backend/certs/server.pem", 403), ("x/secret_notes.txt", 403),
                           ("../../etc/passwd", 400), ("not/there.py", 404)):
            st, err, _ = self.call(f"/api/projects/demo/source?path={path}")
            self.assertEqual(st, code, path)
            self.assertIn("error", err)

    def test_turn_over_http(self):
        st, prs, _ = self.call("/api/projects/demo/prs?withFindings=1")
        self.assertEqual([p["id"] for p in prs], ["s-x"])
        st, t, _ = self.call("/api/projects/demo/prs/s-x/turn")
        self.assertEqual((st, t["phase"]), (200, "build"))
        st, t, _ = self.call("/api/projects/demo/prs/s-x/decisions", {"eventId": "s-a", "action": "fix"})
        self.assertEqual((st, t["decisions"]["s-a"]), (200, "fix"))
        st, err, _ = self.call("/api/projects/demo/prs/s-x/phase", {"phase": "accepted"})
        self.assertEqual((st, err["error"]["code"]), (409, "phase_order"))
        st, t, _ = self.call("/api/projects/demo/prs/s-x/reset")
        self.assertEqual((st, t["decisions"]), (200, {}))
        st, r, _ = self.call("/api/projects/demo/rescan", {})
        self.assertEqual((st, len(r["sha"])), (200, 40))

    def test_streets_of_a_pr_are_those_of_every_building_it_changes(self):
        turn = self.call("/api/projects/demo/prs/s-x/turn")[1]
        mine = {c["buildingId"] for s in turn["steps"] for c in s["changes"] if c.get("buildingId")}
        st, streets, _ = self.call("/api/projects/demo/streets?prId=s-x")
        self.assertEqual(st, 200)
        roads = {r["id"]: r for r in self.call("/api/projects/demo/world")[1]["roads"]}
        self.assertEqual({r for s in streets for r in s["roadIds"]}, {i for i, r in roads.items() if r["from"] in mine or r["to"] in mine})

    def test_move_area_errors(self):
        st, w, h1 = self.call("/api/projects/demo/world")
        sub = next(a for a in w["areas"] if a["depth"] == 1)
        url = f"/api/projects/demo/areas/{sub['id']}/move"
        for body in ({"x": 1}, {"x": "a", "z": 2}, {"x": None, "z": 1}, [1, 2]):
            st, err, _ = self.call(url, body)
            self.assertEqual((st, err["error"]["code"]), (400, "bad_request"), body)
            self.assertTrue(err["error"]["message"])
        st, err, _ = self.call("/api/projects/demo/areas/a-nope/move", {"x": 0, "z": 0})
        self.assertEqual((st, err["error"]["code"]), (404, "not_found"))
        st, err, _ = self.call(url, {"x": sub["rect"]["x"] + 999, "z": sub["rect"]["z"]})
        self.assertEqual((st, err["error"]["code"]), (409, "outside"))
        # a move to its own place is valid: the answer is the area and its previous corner
        r = sub["rect"]
        st, out, _ = self.call(url, {"x": r["x"], "z": r["z"]})
        self.assertEqual(st, 200)
        self.assertEqual((out["area"]["id"], out["previous"]), (sub["id"], {"x": r["x"], "z": r["z"]}))
        self.assertFalse(out["area"]["moved"])
        st, w2, _ = self.call("/api/projects/demo/world")
        self.assertEqual(next(a for a in w2["areas"] if a["id"] == sub["id"])["rect"], r)

    def test_undo_move(self):
        st, w, _ = self.call("/api/projects/demo/world")
        sub = next(a for a in w["areas"] if a["depth"] == 1)
        url = f"/api/projects/demo/areas/{sub['id']}/move"
        st, err, _ = self.call("/api/projects/demo/areas/a-nope/move", method="DELETE")
        self.assertEqual((st, err["error"]["code"]), (404, "not_found"))
        st, out, _ = self.call(url, method="DELETE")                 # not moved: returned unchanged
        self.assertEqual((st, out["area"], out["previous"]), (200, sub, {"x": sub["rect"]["x"], "z": sub["rect"]["z"]}))
        r = sub["rect"]
        for dx, dz in ((0, 3), (3, 0), (-3, 0), (0, -3), (0, 6), (6, 0), (-6, 0), (0, -6)):
            st, out, _ = self.call(url, {"x": r["x"] + dx, "z": r["z"] + dz})
            if st == 200:
                break
        self.assertEqual((st, out["area"]["moved"]), (200, True))
        st, out, _ = self.call(url, method="DELETE")
        self.assertEqual((st, out["area"], out["previous"]), (200, sub, {"x": r["x"] + dx, "z": r["z"] + dz}))
        st, w2, _ = self.call("/api/projects/demo/world")
        self.assertGreater(w2["project"]["revision"], w["project"]["revision"])     # each re-plan is a new revision
        w2["project"]["revision"] = w["project"]["revision"]
        self.assertEqual(w2, w)

    def test_static_placeholder_without_dist(self):
        with urllib.request.urlopen(self.base + "/") as r:
            self.assertIn(b"Code City", r.read())


class StaticTest(unittest.TestCase):
    def test_hashed_assets_are_immutable_and_gzipped(self):
        with TempDir() as root:
            conf = make_config(root, make_repo(root))
            (root / "dist" / "assets").mkdir(parents=True)
            (root / "dist" / "index.html").write_text("<!doctype html><title>Code City</title>", encoding="utf-8")
            js = ("export const a = 1;\n" * 200).encode()
            (root / "dist" / "assets" / "index-Bb9cE9L4.js").write_bytes(js)
            app = App(conf)
            httpd = make_server(conf, "127.0.0.1", 0, app, quiet=True)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{httpd.server_address[1]}"
            try:
                for _ in range(2):              # the second answer comes from the in-memory cache
                    req = urllib.request.Request(base + "/assets/index-Bb9cE9L4.js", headers={"Accept-Encoding": "gzip"})
                    with urllib.request.urlopen(req) as r:
                        self.assertEqual(r.headers["Cache-Control"], "public, max-age=31536000, immutable")
                        self.assertEqual(r.headers["Content-Encoding"], "gzip")
                        self.assertEqual(gzip.decompress(r.read()), js)
                with urllib.request.urlopen(base + "/assets/index-Bb9cE9L4.js") as r:
                    self.assertIsNone(r.headers["Content-Encoding"])
                    self.assertEqual(r.read(), js)
                with urllib.request.urlopen(base + "/") as r:
                    self.assertEqual(r.headers["Cache-Control"], "no-cache")
                    self.assertIsNone(r.headers["Content-Encoding"])
            finally:
                httpd.shutdown()
                httpd.server_close()
                app.store.close()


if __name__ == "__main__":
    unittest.main()
