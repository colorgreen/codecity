"""Sub-areas of an estate placed like a graph and the curved roads between them (docs/contract.md, "Sub-areas of an
estate", "Road network"): the most tied one in the middle, strong ties near, untied ones at the edge, the roads round
whatever stands in between; the whole town keeps the geometry rules and nothing moves on a rescan."""
import math
import unittest

from codecity import roads
from codecity.layout import (LAYOUT_VERSION, SIBLING_GAP, Layout, MoveError, Node, Rect, graph_place, pack_node,
                             refine_block, _block_centres)
from codecity.network import Network
from codecity.store import Store
from codecity.world import WorldService

from fixtures import STAR_KIDS, TempDir, commit, make_config, make_star
from netcheck import check, violations
from test_network import all_streets


def _rects(sizes, ties, keys=None):
    keys = keys or [f"k{i:02d}" for i in range(len(sizes))]
    pos, w, d = graph_place(sizes, ties, keys)
    return [Rect(x, z, *s) for (x, z), s in zip(pos, sizes)], w, d


def _gap(a, b):
    return math.hypot(max(a.x - b.x2, b.x - a.x2, 0.0), max(a.z - b.z2, b.z - a.z2, 0.0))


def _mid(r):
    return r.x + r.w / 2, r.z + r.d / 2


class GraphPlaceTest(unittest.TestCase):
    SIZES = [(18.0, 16.0), (24.0, 14.0), (16.0, 22.0), (20.0, 20.0), (14.0, 14.0), (26.0, 18.0), (18.0, 18.0), (16.0, 14.0),
             (22.0, 16.0)]

    def assert_apart(self, rs):
        for i, a in enumerate(rs):
            for b in rs[i + 1:]:
                self.assertGreaterEqual(_gap(a, b), SIBLING_GAP - 1e-3, (a, b))

    def test_hub_of_a_star_stands_in_the_middle(self):
        for hub in (0, 3, 8):
            ties = {(min(hub, j), max(hub, j)): 3.0 for j in range(9) if j != hub}
            rs, w, d = _rects(self.SIZES, ties)
            self.assert_apart(rs)
            off = [math.hypot(_mid(r)[0] - w / 2, _mid(r)[1] - d / 2) for r in rs]
            self.assertEqual(min(range(9), key=lambda i: off[i]), hub, off)
            self.assertLess(off[hub], 0.25 * min(w, d))
            self.assertLessEqual(max(w, d) / min(w, d), 1.8)               # a compact estate, not a strip

    def test_strong_pair_nearer_than_weak_pair(self):
        # 1 and 2 import each other a lot; 3 and 4 hardly, each has two close friends of its own
        ties = {(1, 2): 40.0, (3, 4): 1.0, (3, 5): 10.0, (3, 6): 10.0, (4, 7): 10.0, (4, 8): 10.0, (0, 1): 5.0, (0, 3): 5.0,
                (0, 4): 5.0}
        rs, _w, _d = _rects([(18.0, 16.0)] * 9, ties)
        self.assertLess(math.dist(_mid(rs[1]), _mid(rs[2])), math.dist(_mid(rs[3]), _mid(rs[4])))
        self.assertLessEqual(_gap(rs[1], rs[2]), SIBLING_GAP + 4.0)        # neighbours, with room for a road

    def test_untied_one_at_the_edge(self):
        ties = {(0, j): 5.0 for j in range(1, 8)}
        ties.update({(1, 2): 5.0, (3, 4): 5.0})
        rs, w, d = _rects(self.SIZES, ties)                                # 8 is tied to nobody
        r = rs[8]
        self.assertLess(min(r.x, r.z, w - r.x2, d - r.z2), 1.0, r)
        far = math.dist(_mid(r), _mid(rs[0]))
        self.assertGreater(far, min(math.dist(_mid(rs[j]), _mid(rs[0])) for j in range(1, 8)))

    def test_deterministic_whatever_the_order_of_the_ties(self):
        ties = {(i, (i * 5 + 2) % 9): 1.0 + i % 4 for i in range(9) if i != (i * 5 + 2) % 9}
        a = _rects(self.SIZES, ties)
        self.assertEqual(a, _rects(self.SIZES, dict(reversed(list(ties.items())))))

    def test_nothing_and_one(self):
        self.assertEqual(graph_place([], {}, []), ([], 0.0, 0.0))
        self.assertEqual(graph_place([(5.0, 6.0)], {}, ["a"]), ([(0.0, 0.0)], 5.0, 6.0))

    def test_very_many_keep_the_gaps(self):
        sizes = [(10.0 + i % 5, 9.0 + i % 4) for i in range(60)]
        ties = {(0, j): 1.0 for j in range(1, 20)}
        rs, _w, _d = _rects(sizes, ties)
        self.assert_apart(rs)
        self.assertEqual((rs, _w, _d), _rects(sizes, ties))

    def test_sub_areas_with_traffic_outside_lean_to_its_side(self):
        kids = [Node(f"e/{k}", k, [f"e/{k}/f{i}.py" for i in range(4)]) for k in "abcd"]
        node = Node("e", "e", ["e/m0.py", "e/m1.py"], kids)
        fp = {f: 4.5 for f in node.all_files()}
        deps: dict[str, dict[str, float]] = {}
        for a, b in [(f"e/{k}/f0.py", "e/m0.py") for k in "abcd"] + [(f"e/a/f{i}.py", "out.py") for i in range(4)]:
            deps.setdefault(a, {})[b] = deps.setdefault(b, {})[a] = 2.0
        for x, z in ((-900.0, 0.0), (900.0, 0.0), (0.0, -900.0), (0.0, 900.0)):
            block = pack_node(node, fp, deps)
            pos = {"out.py": (x, z)}
            _block_centres(block, 0.0, 0.0, pos)
            refine_block(block, 0.0, 0.0, pos, deps)
            _c, b, kx, kz = next(k for k in block.kids if k[0].name == "a")
            side = (kx + b.w / 2 - block.w / 2) * x + (kz + b.d / 2 - block.d / 2) * z
            self.assertGreaterEqual(side, -1e-6, (x, z, kx, kz))


class BentRoadTest(unittest.TestCase):
    def test_road_goes_round_the_sibling_in_between(self):
        a, mid, b = (5.0, 20.0, 25.0, 40.0), (35.0, 12.0, 55.0, 44.0), (65.0, 20.0, 85.0, 40.0)
        fl = roads.Ground((0.0, 0.0, 90.0, 60.0), [a, mid, b])
        ports = [roads.Port("a:a", 25.0, 30.0, 1.0, 0.0, exempt=5.0, stub=3.0),
                 roads.Port("a:b", 65.0, 30.0, -1.0, 0.0, exempt=5.0, stub=3.0)]
        pl = roads.plan(fl, ports, [("a:a", "a:b", 5.0)])
        self.assertEqual((pl.unreached, pl.sharp), ([], 0))
        pts = [p for _a, _b, line in pl.roads for p in line]
        total = sum(math.dist(p, q) for _a, _b, line in pl.roads for p, q in zip(line, line[1:]))
        for _a, _b, line in pl.roads:
            for (px, pz), (qx, qz) in zip(line, line[1:]):
                for t in (0.0, 0.25, 0.5, 0.75, 1.0):
                    x, z = px + (qx - px) * t, pz + (qz - pz) * t
                    self.assertGreaterEqual(math.hypot(max(mid[0] - x, 0.0, x - mid[2]), max(mid[1] - z, 0.0, z - mid[3])),
                                            roads.LANE.area_clear - 0.01)
            for k in range(1, len(line) - 1):                              # bends, not corners
                self.assertGreaterEqual(roads._kink_radius(line, k), roads.LANE.fillet_min - 0.05)
        self.assertTrue(min(z for _x, z in pts) < mid[1] or max(z for _x, z in pts) > mid[3])
        self.assertLess(total, 1.35 * 2 * math.dist((25.0, 30.0), (45.0, 45.0)))


class CrowdedEstateTest(unittest.TestCase):
    """Own lots that came later fill the ground between the sub-areas: no road gets past their blocks."""

    def net(self, crowded: bool):
        areas = {"e": ("c", None, Rect(0.0, 0.0, 90.0, 70.0)), "a": ("c", "e", Rect(36.0, 28.0, 18.0, 14.0)),
                 "b": ("c", "e", Rect(62.0, 28.0, 18.0, 14.0))}
        at = {"a0": ("a", 41.0, 33.0), "a1": ("a", 47.0, 33.0), "b0": ("b", 67.0, 33.0), "b1": ("b", 73.0, 33.0)}
        if crowded:                                     # lots 2.5 apart all round the two, up to the border
            free = [(3.5 + 5.0 * i, 3.5 + 5.0 * j) for j in range(13) for i in range(17)]
            free = [(x, z) for x, z in free if not (30.4 < x < 83.0 and 22.4 < z < 45.0)]
        else:
            free = [(5.0 + 5.0 * i, 8.0 + 5.0 * j) for j in range(2) for i in range(4)]
        at.update({f"o{i:03d}": ("e", x, z) for i, (x, z) in enumerate(free)})
        blds = {k: ("c", aid, Rect(x, z, 2.5, 2.5)) for k, (aid, x, z) in at.items()}
        trips = [(("building", "a0"), ("building", "b0"), 3.0), (("building", "a1"), ("building", "o000"), 1.0)]
        return Network(["c"], areas, blds, {}, {"e": (45.0, -900.0)}, [], [], trips)

    def test_roads_go_on_a_grid_where_the_blocks_leave_no_way(self):
        for crowded in (False, True):
            net = self.net(crowded)
            self.assertEqual(net.on_grid, {"e"} if crowded else set())
            self.assertEqual(net.unattached, [])
            for b in net.buildings:
                self.assertIsNotNone(net.path(("building", b), ("area", "e")), (crowded, b))
            self.assertIsNotNone(net.path(("area", "a"), ("area", "b")))


class StarTownTest(unittest.TestCase):
    """A whole town with the star estate: rules, hub, rescan, moves, rebuild of an old database."""

    @classmethod
    def setUpClass(cls):
        cls.ctx = TempDir()
        cls.root = cls.ctx.__enter__()
        cls.addClassCleanup(cls.ctx.__exit__, None, None, None)
        cls.repo = make_star(cls.root)
        cls.conf = make_config(cls.root, cls.repo)
        cls.project = cls.conf.projects[0]
        cls.store = Store(cls.conf.state_db)
        cls.addClassCleanup(cls.store.close)
        cls.svc = WorldService(cls.store)
        cls.built = cls.svc.get(cls.project)[0]
        cls.world = cls.built.world
        cls.area = {a["path"]: a for a in cls.world["areas"]}

    def kid(self, name):
        return self.area[f"backend/shop/{name}"]

    def test_rules_hold(self):
        res = check(self.world, all_streets(self.built), complete=True)
        self.assertEqual(violations(res), 0, res)

    def test_hub_in_the_middle_untied_outside(self):
        shop = self.area["backend/shop"]["rect"]
        mid = lambda r: (r["x"] + r["w"] / 2, r["z"] + r["d"] / 2)  # noqa: E731
        kids = [k for k in STAR_KIDS if f"backend/shop/{k}" in self.area]
        self.assertEqual(kids, list(STAR_KIDS))
        off = {k: math.dist(mid(self.kid(k)["rect"]), mid(shop)) for k in kids}
        self.assertEqual(min(off, key=off.get), "core", off)
        self.assertGreater(off["ads"], off["core"] * 2)

    def test_roads_between_sub_areas_are_curved_lanes(self):
        aid = self.area["backend/shop"]["id"]
        mine = [s for s in self.world["network"]["segments"] if s["areaId"] == aid]
        self.assertTrue(mine)
        self.assertEqual({s["level"] for s in mine} - {"lane", "drive"}, set())
        slanted = [s for s in mine if any(abs(p[0] - q[0]) > 0.05 and abs(p[1] - q[1]) > 0.05
                                          for p, q in zip(s["points"], s["points"][1:]))]
        self.assertTrue(slanted)

    def test_same_repository_same_town(self):
        store = Store(self.root / "again.db")
        try:
            w = WorldService(store).get(self.project)[0].world
            for k in ("areas", "buildings", "network", "flows", "routes"):
                self.assertEqual(w[k], self.world[k], k)
        finally:
            store.close()


class StarLifeTest(unittest.TestCase):
    def test_old_database_rebuilds_and_a_rescan_moves_nothing(self):
        with TempDir() as root:
            repo = make_star(root)
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            first = WorldService(store).get(project)[0].world
            with store.tx() as conn:                                       # a geography of the version before
                conn.execute("UPDATE layout_meta SET version=?", (LAYOUT_VERSION - 1,))
                conn.execute("UPDATE areas SET x=x+500")
            store.close()
            store = Store(conf.state_db)
            w1 = WorldService(store).get(project)[0].world
            self.assertEqual({a["id"]: a["rect"] for a in w1["areas"]}, {a["id"]: a["rect"] for a in first["areas"]})
            # growth: files in a sub-estate, in the estate itself, a new sub-estate
            files = {f"backend/shop/mail/n{i}.py": f"from shop.core.m1 import f1\n\n\ndef n{i}():\n    return f1()\n" for i in range(9)}
            files.update({f"backend/shop/own{i}.py": f"A = {i}\n" for i in range(6)})
            files.update({f"backend/shop/gifts/g{i}.py": f"from shop.core.m2 import f2\n\n\ndef g{i}():\n    return f2()\n"
                          for i in range(4)})
            commit(repo, "grow", files)
            built = WorldService(store).get(project)[0]
            w2 = built.world
            after = {b["id"]: b for b in w2["buildings"]}
            for b in w1["buildings"]:
                self.assertEqual([after[b["id"]][k] for k in "xzwd"], [b[k] for k in "xzwd"], b["path"])
            rects = {a["id"]: a["rect"] for a in w2["areas"]}
            for a in w1["areas"]:
                self.assertEqual(rects[a["id"]], a["rect"], a["path"])
            res = check(w2, all_streets(built), complete=True)
            self.assertEqual(violations(res), 0, res)
            store.close()

    def test_a_sub_estate_moves_and_comes_back(self):
        with TempDir() as root:
            conf = make_config(root, make_star(root))
            project = conf.projects[0]
            store = Store(conf.state_db)
            svc = WorldService(store)
            w0 = svc.get(project)[0].world
            done = 0
            for a in (x for x in w0["areas"] if x["depth"] == 1 and x["path"].startswith("backend/")):
                for dx, dz in ((9, 0), (-9, 0), (0, 9), (0, -9), (1, 0), (-1, 0), (0, 1), (0, -1)):
                    try:
                        svc.move(project, a["id"], a["rect"]["x"] + dx, a["rect"]["z"] + dz)
                    except MoveError:
                        continue
                    built = svc.get(project)[0]
                    w1 = built.world
                    res = check(w1, all_streets(built), complete=True)
                    self.assertEqual(violations(res), 0, (a["path"], dx, dz, res))
                    self.assertEqual(svc.unmove(project, a["id"])["area"]["rect"], a["rect"])
                    done += 1
                    break
            self.assertGreaterEqual(done, 4)
            w2 = svc.get(project)[0].world
            self.assertEqual(dict(w2, project=None), dict(w0, project=None))
            self.assertEqual(len(Layout(store, project.key).load().areas), len(w0["areas"]))
            store.close()


if __name__ == "__main__":
    unittest.main()
