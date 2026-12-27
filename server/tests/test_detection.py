import math
import unittest

from codecity.gitrepo import GitError, GitRepo
from codecity.sensitive import is_sensitive
from codecity.store import Store
from codecity.terrain import point_in_poly, poly_dist
from codecity.world import WorldService, _match, endpoint_segments, frontend_segments

from fixtures import TempDir, make_config, make_repo


class DetectionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        cls.repo = make_repo(root)
        cls.conf = make_config(root, cls.repo)
        cls.store = Store(cls.conf.state_db)
        cls.built, cls.scan, _ = WorldService(cls.store).get(cls.conf.projects[0])
        cls.w = cls.built.world
        cls.by_path = {b["path"]: b for b in cls.w["buildings"]}

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def endpoints(self):
        return {(e["method"], e["path"]): (g, e) for g in self.w["gates"] for e in g["endpoints"]}

    def test_endpoints_with_router_prefixes_and_route_tables(self):
        eps = self.endpoints()
        self.assertEqual(set(eps), {
            ("GET", "/api/items"), ("POST", "/api/items/{item_id}/tags"), ("DELETE", "/api/items/{item_id}"),
            ("GET", "/api/people/{user_id}"), ("GET", "/api/admin/stats"),
            ("POST", "/api/admin/jobs/{id:int}/retry"),
        })
        gate, ep = eps[("POST", "/api/items/{item_id}/tags")]
        self.assertEqual(self.built.paths[gate["buildingId"]], "backend/app/api/items.py")
        self.assertEqual(ep["function"], "add_tag")
        # one gate per router: the three item endpoints share a gate
        self.assertIs(eps[("GET", "/api/items")][0], gate)
        self.assertEqual(len(gate["endpoints"]), 3)
        self.assertTrue(gate["bridgeId"])
        self.assertEqual(self.by_path["backend/app/api/items.py"]["kind"], "controller")

    def test_schemas_on_endpoints(self):
        schemas = {s["id"]: s for s in self.w["shapes"]}
        _, ep = self.endpoints()[("POST", "/api/items/{item_id}/tags")]
        self.assertEqual(schemas[ep["request"]]["name"], "ItemIn")
        self.assertEqual(schemas[ep["response"]]["name"], "ItemOut")
        fields = {f["name"]: f for f in schemas[ep["request"]]["fields"]}
        self.assertFalse(fields["name"]["optional"])
        self.assertTrue(fields["price"]["optional"])
        self.assertEqual(schemas[ep["request"]]["kind"], "schema")
        ts = [s for s in self.w["shapes"] if s["name"] == "ItemView"]
        self.assertEqual(len(ts), 1)
        self.assertEqual(ts[0]["kind"], "type")
        self.assertEqual({f["name"]: f["optional"] for f in ts[0]["fields"]}, {"id": False, "name": True, "tags": False})
        self.assertTrue(any(s["name"] == "UserView" for s in self.w["shapes"]))

    def test_entities(self):
        ents = {e["name"]: e for e in self.w["shapes"] if e["kind"] == "entity"}
        self.assertEqual(set(ents), {"Item", "User"})
        item = {f["name"]: f for f in ents["Item"]["fields"]}
        self.assertTrue(item["id"]["pk"])
        self.assertEqual(item["owner_id"]["fk"], "users.id")
        self.assertTrue({f["name"]: f for f in ents["User"]["fields"]}["id"]["pk"])
        self.assertEqual(ents["Item"]["file"], "backend/app/models/item.py")
        # data-only files (entities, their declarative base, the re-exporting package) are not buildings
        for path in ("backend/app/models/item.py", "backend/app/models/user.py", "backend/app/models/base.py",
                     "backend/app/models/__init__.py"):
            self.assertNotIn(path, self.by_path)
        items_api = self.by_path["backend/app/api/items.py"]["id"]
        self.assertIn(items_api, ents["Item"]["writers"])
        self.assertIn(self.by_path["backend/app/services/item_service.py"]["id"], ents["Item"]["readers"])

    def test_frontend_calls_matched_to_endpoints(self):
        eps = {e["id"]: (e["method"], e["path"]) for g in self.w["gates"] for e in g["endpoints"]}
        got = {(self.built.paths[r["fromBuildingId"]], eps[r["endpointId"]]) for r in self.w["routes"]}
        self.assertEqual(got, {
            ("frontend/src/features/items/api.ts", ("GET", "/api/items")),
            ("frontend/src/features/items/api.ts", ("POST", "/api/items/{item_id}/tags")),
            ("frontend/src/features/items/api.ts", ("DELETE", "/api/items/{item_id}")),
            ("frontend/src/features/items/page.tsx", ("POST", "/api/admin/jobs/{id:int}/retry")),
            ("frontend/src/features/users/page.tsx", ("GET", "/api/people/{user_id}")),
        })
        doors = {n["refId"]: n for n in self.w["network"]["nodes"] if n["kind"] == "door"}
        for r in self.w["routes"]:
            self.assertGreaterEqual(len(r["points"]), 4)
            src, dst = doors[r["fromBuildingId"]], doors[r["toBuildingId"]]      # from door to door
            self.assertEqual(r["points"][0], [src["x"], src["z"]])
            self.assertEqual(r["points"][-1], [dst["x"], dst["z"]])
            gate = next(g for g in self.w["gates"] if g["id"] == r["gateId"])
            bridge = next(b for b in self.w["terrain"]["bridges"] if b["id"] == gate["bridgeId"])
            self.assertIn(bridge["segmentId"], r["segments"])                     # over the gate's bridge
            for end in bridge["points"][0], bridge["points"][-1]:
                self.assertIn(end, r["points"])
        tag = next(r for r in self.w["routes"] if eps[r["endpointId"]][1].endswith("/tags"))
        names = {s["id"]: s["name"] for s in self.w["shapes"]}
        self.assertEqual(names[tag["cargo"]["request"]], "ItemIn")
        self.assertEqual(names[tag["cargo"]["response"]], "ItemOut")
        callers = self.endpoints()[("GET", "/api/items")][1]["callers"]
        self.assertEqual(callers, [self.by_path["frontend/src/features/items/api.ts"]["id"]])

    def test_toll_houses_stand_at_the_backend_bridgehead(self):
        islands = {i["cityId"]: i["outline"] for i in self.w["terrain"]["islands"]}
        bridges = {b["id"]: b for b in self.w["terrain"]["bridges"]}
        for g in self.w["gates"]:
            br = bridges[g["bridgeId"]]
            self.assertEqual(br["fromCityId"], g["cityId"])
            self.assertTrue(point_in_poly(g["x"], g["z"], islands[g["cityId"]]), g)
            self.assertLess(math.dist((g["x"], g["z"]), br["points"][0]), 6)
            self.assertLess(poly_dist(g["x"], g["z"], islands[g["cityId"]]), 8)    # on the shore
            self.assertTrue(-math.pi <= g["angle"] <= math.pi)

    def test_kinds_tests_and_smells(self):
        self.assertNotIn("backend/tests/test_items.py", self.by_path)
        self.assertNotIn("frontend/src/features/items/page.test.tsx", self.by_path)
        self.assertTrue(self.by_path["backend/app/services/item_service.py"]["hasTests"])
        self.assertFalse(self.by_path["backend/app/services/a.py"]["hasTests"])
        self.assertTrue(self.by_path["frontend/src/features/items/page.tsx"]["hasTests"])
        self.assertEqual(self.by_path["frontend/src/main.tsx"]["kind"], "entry")
        self.assertEqual(self.by_path["backend/app/main.py"]["kind"], "entry")
        self.assertEqual(self.by_path["frontend/src/features/items/api.ts"]["kind"], "client")
        kinds = {}
        for s in self.w["smells"]:
            kinds.setdefault(s["kind"], []).append(s)
        cc = kinds["complexity"]
        self.assertEqual([s["function"] for s in cc], ["classify"])
        self.assertIn("overCc", self.by_path["backend/app/services/item_service.py"]["flags"])
        cyc = kinds["cycle"]
        self.assertEqual(len(cyc), 1)
        self.assertEqual(sorted(self.built.paths[b] for b in cyc[0]["buildingIds"]),
                         ["backend/app/services/a.py", "backend/app/services/b.py"])
        self.assertEqual([s["file"] for s in kinds["layer"]], ["backend/app/api/items.py"])
        self.assertEqual(self.w["stats"]["overCc"], 1)
        self.assertEqual(self.w["stats"]["endpoints"], 6)

    def test_sensitive_files_are_never_buildings_nor_tracked(self):
        for p in (".env", "backend/certs/server.pem"):
            self.assertNotIn(p, self.by_path)
            self.assertNotIn(p, self.scan.tracked)
        for p in (".env", ".env.local", "a/certs/x.txt", "k.key", "x.pem", "c.crt", "pw.psw", "my_secret.py",
                  "aws-credentials.json", "config/secrets/a.yml"):
            self.assertTrue(is_sensitive(p), p)
        self.assertFalse(is_sensitive("backend/app/api/items.py"))

    def test_areas_and_cities(self):
        cities = {c["name"]: c for c in self.w["cities"]}
        self.assertEqual(set(cities), {"backend", "frontend"})
        a, b = cities["backend"]["rect"], cities["frontend"]["rect"]
        self.assertGreater(b["z"], a["z"] + a["d"] + 30)    # on opposite banks of the river
        for d in self.w["areas"]:
            c = next(c for c in self.w["cities"] if c["id"] == d["cityId"])["rect"]
            r = d["rect"]
            self.assertTrue(c["x"] <= r["x"] and r["x"] + r["w"] <= c["x"] + c["w"])
            self.assertTrue(c["z"] <= r["z"] and r["z"] + r["d"] <= c["z"] + c["d"])
        paths = {a["path"]: a for a in self.w["areas"]}
        self.assertEqual(paths["backend/app/api"]["parentId"], paths["backend/app"]["id"])
        self.assertEqual(paths["backend/app/api"]["depth"], 1)
        self.assertEqual(self.by_path["backend/app/api/items.py"]["areaId"], paths["backend/app/api"]["id"])

    def test_git_layer_refuses_writing_commands(self):
        g = GitRepo(self.repo)
        for cmd in (["checkout", "main"], ["fetch"], ["reset", "--hard"], ["stash"], ["commit"], ["pull"]):
            with self.assertRaises(GitError):
                g._run(cmd)

    def test_path_matching(self):
        E = endpoint_segments("/api/items/{item_id:int}/tags")
        self.assertIsNotNone(_match(frontend_segments("/api/items/\0/tags?x=1"), E))
        self.assertIsNone(_match(frontend_segments("/api/items/\0"), E))
        self.assertIsNotNone(_match(frontend_segments("/api/items/\0/\0/x"),
                                    endpoint_segments("/api/items/{owner}/{repo}/{n}/x")))


if __name__ == "__main__":
    unittest.main()
