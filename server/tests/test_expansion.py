"""Expanding an estate (docs/contract.md, "Expanding an estate"): annexes come back into their estate, what stood in it
stays where it was inside it, a proposal persists nothing and equals what accepting it does."""
import threading
import unittest

from codecity.server import App, make_server
from codecity.store import Store
from codecity.world import WorldService

import test_prod
from fixtures import TempDir, commit, make_config, make_repo
from netcheck import check, violations
from test_areas import assert_geometry, inside

ITEMS = "frontend/src/features/items"
API = "backend/app/api"
GEO = ("islands", "areas", "lots", "placements", "bridges", "bridge_gates", "parked_lots", "resources", "layout_meta")


class ExpansionTest(unittest.TestCase):
    call = test_prod.ProdTest.call

    def setUp(self):
        self._tmp = TempDir()
        root = self._tmp.__enter__()
        self.repo = make_repo(root)
        self.conf = make_config(root, self.repo)
        self.project = self.conf.projects[0]
        store = Store(self.conf.state_db)
        WorldService(store).get(self.project)
        store.close()
        commit(self.repo, "overflow", {
            **{f"{ITEMS}/many_{i}.ts": f"export const V{i} = {i}\n" for i in range(30)},
            **{f"{API}/v2/h{i}.py": f"def h{i}():\n    return {i}\n" for i in range(40)}})
        self.app = App(self.conf)
        self.httpd = make_server(self.conf, "127.0.0.1", 0, self.app, quiet=True)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.before = self.world()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.app.store.close()
        self._tmp.__exit__(None, None, None)

    def world(self):
        return self.call("/api/projects/demo/world", token=None)[1]

    def geo(self):
        return {t: sorted(map(repr, self.app.store.q(f"SELECT * FROM {t}"))) for t in GEO}

    @staticmethod
    def area(w, path, annex=False):
        return next(a for a in w["areas"] if a["path"] == path and ("(aneks)" in a["name"]) == annex)

    def url(self, aid):
        return f"/api/projects/demo/areas/{aid}/expansion"

    def relative(self, w, aid):
        """Buildings of an estate (directly in it) relative to its kept south-west or other corner: pairwise offsets."""
        bs = sorted((b["path"], b["x"], b["z"]) for b in w["buildings"] if b["areaId"] == aid)
        return {p: (round(x - bs[0][1], 1), round(z - bs[0][2], 1)) for p, x, z in bs}

    def test_proposal_changes_nothing_and_accepting_it_does_exactly_that(self):
        items = self.area(self.before, ITEMS)
        annex = self.area(self.before, ITEMS, annex=True)
        geo = self.geo()
        code, got = self.call(self.url(items["id"]), token=None)
        self.assertEqual(code, 200, got)
        self.assertEqual(self.geo(), geo)
        self.assertEqual(self.world(), self.before)
        ex, after = got["expansion"], got["world"]
        self.assertTrue(after["project"]["hypothetical"])
        self.assertIn(annex["id"], [a["id"] for a in ex["annexes"]])
        self.assertEqual(ex["files"], sum(a["files"] for a in ex["annexes"]))
        self.assertGreater(ex["spareLots"], 0)
        # asked from the annex's own card: the same proposal
        self.assertEqual(self.call(self.url(annex["id"]), token=None)[1]["expansion"], ex)
        assert_geometry(self, after)
        self.assertEqual(violations(check(after)), 0, check(after))
        self.assertFalse([a for a in after["areas"] if a["path"] == ITEMS and "(aneks)" in a["name"]])
        for b in after["buildings"]:
            if b["path"].startswith(ITEMS + "/many_"):
                self.assertEqual(b["areaId"], items["id"])
        old = self.relative(self.before, items["id"])                # what stood in it did not move inside it
        new = {b["path"]: (b["x"], b["z"]) for b in after["buildings"] if b["path"] in old}
        first = new[min(new)]
        self.assertEqual({p: (round(x - first[0], 1), round(z - first[1], 1)) for p, (x, z) in new.items()}, old)

        code, done = self.call(self.url(items["id"]), {"stamp": ex["stamp"]}, token=None)
        self.assertEqual(code, 200, done)
        real = self.world()
        self.assertFalse(real["project"]["hypothetical"])
        for k in ("areas", "buildings", "gates", "resources", "terrain"):
            self.assertEqual(real[k], after[k], k)
        # a rescan keeps it; a second accept is refused, and there is nothing left to expand
        self.call("/api/projects/demo/rescan", {}, token=None)
        self.assertEqual(self.world()["areas"], real["areas"])
        self.assertEqual(self.call(self.url(items["id"]), {"stamp": ex["stamp"]}, token=None)[0], 409)
        code, err = self.call(self.url(items["id"]), token=None)
        self.assertEqual((code, err["error"]["code"]), (409, "nothing_to_expand"))

    def test_overflowed_subdirectory_becomes_a_sub_estate(self):
        api = self.area(self.before, API)
        v2 = self.area(self.before, API + "/v2", annex=True)
        self.app.store.put_flow_rule("demo", "rule-1", v2["id"], self.area(self.before, ITEMS)["id"], "forbidden", "nie")
        ex = self.call(self.url(v2["id"]), token=None)[1]["expansion"]
        self.assertEqual(ex["areaId"], api["id"])
        self.assertEqual(self.call(self.url(api["id"]), {"stamp": ex["stamp"]}, token=None)[0], 200)
        w = self.world()
        got = self.area(w, API + "/v2")
        self.assertEqual((got["parentId"], got["buildings"]), (api["id"], 40))
        self.assertTrue(inside(self.area(w, API)["rect"], got["rect"]))
        assert_geometry(self, w)
        self.assertEqual(violations(check(w)), 0, check(w))
        self.assertEqual([r["fromAreaId"] for r in self.app.store.flow_rules("demo")], [got["id"]])
        # the next new file of that directory finds a spare lot in it
        commit(self.repo, "one more", {f"{API}/v2/extra.py": "def extra():\n    return 1\n"})
        self.call("/api/projects/demo/rescan", {}, token=None)
        self.assertEqual(next(b for b in self.world()["buildings"] if b["path"] == f"{API}/v2/extra.py")["areaId"], got["id"])

    def test_refusals(self):
        items = self.area(self.before, ITEMS)
        geo = self.geo()
        self.assertEqual(self.call(self.url("a-nope"), token=None)[0], 404)
        self.assertEqual(self.call(self.url(items["id"]), {}, token=None)[0], 400)
        code, err = self.call(self.url(items["id"]), {"stamp": "old"}, token=None)
        self.assertEqual((code, err["error"]["code"]), (409, "stale"))
        self.assertEqual(self.geo(), geo)


if __name__ == "__main__":
    unittest.main()
