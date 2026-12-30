"""Entrances of estates and the roads between them (docs/contract.md, "Road network", "Planning"): an estate opens to
every side it has partners on, roads that go the same way fork, nothing drives through a stranger's estate."""
import math
import unittest

from codecity.layout import Rect
from codecity.network import ENTRANCE_GAP, MAX_ENTRANCES, SPLIT_APART, Network
from codecity.terrain import make_field


class Town:
    """Estates of one island on hand-picked ground: `areas` {id: (x, z, width, depth)}, `inner` the estates inside
    another one {id: (parent, x, z, width, depth)}; two rows of three houses with a street between them on the free
    ground of each (`rows`: where the rows stand, for an estate with others inside)."""

    def __init__(self, areas, trips, inner=None, rows=None, cache=None):
        self.rects = {k: Rect(*map(float, r)) for k, r in areas.items()}
        self.parent = {k: None for k in areas}
        for k, (p, *r) in (inner or {}).items():
            self.rects[k], self.parent[k] = Rect(*map(float, r)), p
        self.buildings = {}
        for k, r in self.rects.items():
            z0 = (rows or {}).get(k, r.z + r.d / 2 - 11)
            for i in range(6):
                x = r.x + r.w / 2 + (i % 3 - 1) * 12 - 4
                self.buildings[f"{k}{i}"] = ("c", k, Rect(x, z0 + (i // 3) * 14, 8.0, 8.0))
        tops = [r for k, r in self.rects.items() if self.parent[k] is None]
        fl = make_field([(r.x, r.z, r.x2, r.z2) for r in tops], None, None, 0)
        self.trips = [(("building", a), ("building", b), float(w)) for a, b, w in trips]
        self.net = Network(["c"], {k: ("c", self.parent[k], r) for k, r in self.rects.items()}, self.buildings,
                           {"c": fl}, {}, [], [], self.trips, cache)
        self.net.settle([(a, b, None) for a, b, _w in self.trips])

    def sides(self, k):
        r, out = self.rects[k], []
        for n in self.net.entrances[k]:
            x, z = self.net.xy[n]
            out.append("N" if z == r.z else "S" if z == r.z2 else "W" if x == r.x else "E")
        return sorted(out)

    def xs(self, k):
        return sorted(self.net.xy[n][0] for n in self.net.entrances[k])

    def way(self, a, b):
        return self.net.path(("building", a), ("building", b))

    def length(self, p):
        return sum(self.net.slen[s] for s in p.segs)

    def shape(self):
        net = self.net
        return (net.entrances, net.xy, sorted((s, net.sa[s], net.sb[s], net.spts[s]) for s in net.skeleton()))


API = {"api": (100, 100, 70, 50)}


class EntranceSidesTest(unittest.TestCase):
    def test_partners_on_two_sides_get_an_entrance_each(self):
        t = Town({**API, "db": (0, 100, 70, 50), "services": (200, 100, 70, 50)},
                 [("api0", "db0", 5), ("api1", "services1", 5)])
        self.assertEqual(t.net.unattached, [])
        self.assertEqual(t.sides("api"), ["E", "W"])
        self.assertEqual((t.sides("db"), t.sides("services")), (["E"], ["W"]))
        for a, b in (("api0", "db0"), ("api1", "services1")):       # and each road goes straight there
            p = t.way(a, b)
            ends = [t.net.xy[n] for n in p.nodes if t.net.kind[n] == "entrance"]
            self.assertEqual(len(ends), 2)
            road = [s for s in p.segs if t.net.slevel[s] == "avenue"]
            self.assertLess(sum(t.net.slen[s] for s in road), 1.1 * math.dist(*ends))

    def test_two_groups_far_apart_on_one_side_get_two_entrances(self):
        t = Town({"api": (50, 100, 150, 50), "db": (0, 0, 70, 50), "services": (180, 0, 70, 50)},
                 [("api0", "db0", 5), ("api2", "services1", 5)])
        self.assertEqual(t.sides("api"), ["N", "N"])
        west, east = t.xs("api")
        self.assertGreaterEqual(east - west, max(ENTRANCE_GAP, SPLIT_APART))
        self.assertEqual((t.sides("db"), t.sides("services")), (["S"], ["S"]))
        # two roads, not one: they share no avenue
        roads = [{s for s in t.way(a, b).segs if t.net.slevel[s] == "avenue"}
                 for a, b in (("api0", "db0"), ("api2", "services1"))]
        self.assertTrue(roads[0] and roads[1])
        self.assertFalse(roads[0] & roads[1])

    def test_two_partners_close_together_share_an_entrance_and_the_road_forks(self):
        t = Town({"api": (60, 160, 60, 50), "db": (20, 0, 60, 50), "services": (100, 0, 60, 50)},
                 [("api0", "db0", 5), ("api2", "services1", 5)])
        self.assertEqual(t.sides("api"), ["N"])
        ways = [[s for s in t.way(a, b).segs if t.net.slevel[s] == "avenue"]
                for a, b in (("api0", "db0"), ("api2", "services1"))]
        shared = set(ways[0]) & set(ways[1])
        self.assertTrue(shared)                                       # the trunk of the Y
        self.assertTrue(set(ways[0]) - shared and set(ways[1]) - shared)       # and its two arms
        fork = [n for n, nb in t.net.adj["c"].items() if len(nb) == 3]
        self.assertEqual(len(fork), 1)

    def test_no_more_entrances_than_the_cap(self):
        around = {"n1": (0, 0, 60, 50), "n2": (240, 0, 60, 50), "s1": (0, 320, 60, 50), "s2": (240, 320, 60, 50),
                  "w1": (-120, 100, 60, 50), "w2": (-120, 220, 60, 50), "e1": (360, 100, 60, 50), "e2": (360, 220, 60, 50)}
        t = Town({"api": (0, 100, 300, 170), **around}, [(f"api{i % 6}", f"{k}0", 1 + i) for i, k in enumerate(around)])
        self.assertLessEqual(len(t.net.entrances["api"]), MAX_ENTRANCES)
        self.assertEqual(set(t.sides("api")), set("NSWE"))
        for i, k in enumerate(around):
            self.assertIsNotNone(t.way(f"api{i % 6}", f"{k}0"), k)

    def test_an_estate_without_traffic_keeps_one_entrance(self):
        t = Town({**API, "db": (0, 100, 70, 50), "docs": (200, 100, 70, 50)}, [("api0", "db0", 1)])
        self.assertEqual(len(t.net.entrances["docs"]), 1)
        self.assertIsNotNone(t.way("api0", "docs0"))                  # and stays reachable

    def test_deterministic_with_and_without_the_plan_cache(self):
        areas = {**API, "db": (0, 100, 70, 50), "services": (200, 100, 70, 50), "lib": (100, 0, 70, 50)}
        trips = [("api0", "db0", 5), ("api1", "services1", 3), ("lib0", "db1", 1), ("services2", "lib2", 2)]
        cache = {}
        first = Town(areas, trips, cache=cache).shape()
        self.assertTrue(cache)
        self.assertEqual(Town(areas, trips, cache=cache).shape(), first)
        self.assertEqual(Town(areas, trips).shape(), first)


class ThroughTrafficTest(unittest.TestCase):
    def test_nothing_drives_through_an_estate_that_holds_neither_end(self):
        # api stands in a row between db and services and is open to both: the straight way would lead through it
        t = Town({**API, "db": (0, 100, 70, 50), "services": (200, 100, 70, 50)},
                 [("api0", "db0", 9), ("api1", "services1", 9), ("db2", "services2", 1)])
        self.assertEqual(t.sides("api"), ["E", "W"])
        p = t.way("db2", "services2")
        self.assertNotIn("api", {t.net.sbox[s] for s in p.segs})
        back = t.way("services2", "db2")                              # the same way back
        self.assertEqual((back.nodes, back.segs), (p.nodes[::-1], p.segs[::-1]))

    def test_estates_inside_an_estate(self):
        # two estates in one: traffic between them stays inside, and each opens to where its partners are
        t = Town({"big": (0, 0, 220, 130), "out": (260, 0, 70, 50)},
                 [("left0", "right0", 5), ("right1", "out0", 5), ("left2", "out1", 1), ("big0", "left1", 1)],
                 inner={"left": ("big", 20, 60, 70, 50), "right": ("big", 130, 60, 70, 50)}, rows={"big": 15})
        self.assertEqual(t.net.unattached, [])
        self.assertIn("E", t.sides("left"))
        self.assertIn("W", t.sides("right"))
        self.assertEqual({t.net.sbox[s] for s in t.way("left0", "right0").segs}, {"left", "big", "right"})
        self.assertNotIn("right", {t.net.sbox[s] for s in t.way("left2", "out1").segs})


if __name__ == "__main__":
    unittest.main()
