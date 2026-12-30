"""Lanes inside an estate (docs/contract.md, "Road network"): streets along the rows of its own lots, a spine across
them, short straight drives, every door joined to the entrance (past the sub-estate by the curved roads between the two),
and the lots never moved by the roads."""
import math
import unittest

from codecity import network as net_mod
from codecity.layout import FOOTPRINTS, Layout, Node, Rect, pack_node
from codecity.network import Network
from codecity.store import Store
from codecity.world import WorldService

from fixtures import TempDir
from test_network import make_town, town_config


def _estate(n_own: int, n_kid: int):
    """One district packed like a new area (`layout.pack_node`): n_own files of mixed sizes and a sub-estate."""
    own = [f"e/f{i:02d}.py" for i in range(n_own)]
    sub = [f"e/sub/g{i:02d}.py" for i in range(n_kid)]
    fp = {f: FOOTPRINTS[(i * 7) % 3] for i, f in enumerate(own + sub)}
    kid = Node("e/sub", "sub", sub)
    block = pack_node(Node("e", "e", own, [kid] if sub else []), fp)
    areas = {"a-e": ("c", None, Rect(0.0, 0.0, block.w, block.d))}
    buildings, rows = {}, set()

    def place(aid, lots, ox, oz, files):
        for lr, f in lots:
            if f is None:
                continue
            e = fp[f]
            buildings["b-" + f] = ("c", aid, Rect(ox + lr.x + (lr.w - e) / 2, oz + lr.z + (lr.d - e) / 2, e, e))
            if aid == "a-e":
                rows.add(round(lr.z, 3))

    place("a-e", block.lots, 0.0, 0.0, own)
    for _cn, cb, cx, cz in block.kids:
        areas["a-sub"] = ("c", "a-e", Rect(cx, cz, cb.w, cb.d))
        place("a-sub", cb.lots, cx, cz, sub)
    net = Network(["c"], areas, buildings, {}, {"a-e": (block.w / 2, -1000.0)}, [], [], {})
    return net, areas, buildings, len(rows)


def _corners(pts):
    """Signed turns (> 20 degrees) along a polyline with the length of the leg before each."""
    out, legs = [], []
    for p, q in zip(pts, pts[1:]):
        ln = math.dist(p, q)
        if ln > 1e-6:
            a = math.atan2(q[1] - p[1], q[0] - p[0])
            if legs and abs(legs[-1][0] - a) < 1e-6:       # collinear pieces (a junction on the way) are one leg
                legs[-1] = (a, legs[-1][1] + ln)
            else:
                legs.append((a, ln))
    for (a1, l1), (a2, _l2) in zip(legs, legs[1:]):
        t = (a2 - a1 + math.pi) % (2 * math.pi) - math.pi
        if abs(t) > math.radians(20):
            out.append((t, l1))
    return out


class EstateLanesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.net, cls.areas, cls.buildings, cls.rows = _estate(46, 9)

    def test_every_lot_fronts_a_street_with_a_short_drive(self):
        net = self.net
        self.assertEqual(net.unattached, [])
        for bid in self.buildings:
            self.assertIn(bid, net.door, bid)
            self.assertIn(net.door_side[bid], "NS", bid)       # rows face their streets, no doors on the gables
            drives = [s for _m, s in net.adj[net.buildings[bid][1]][net.door[bid]]]
            self.assertEqual(len(drives), 1, bid)
            self.assertEqual(net.slevel[drives[0]], "drive")
            self.assertLessEqual(net.slen[drives[0]], 4.0, bid)

    def test_rows_back_to_back_share_one_street(self):
        net = self.net
        lines = set()
        for bid, (_c, aid, _r) in self.buildings.items():
            if aid == "a-e":
                lane_end = net.adj[net.buildings[bid][1]][net.door[bid]][0][0]      # the drive's other end lies on the street
                lines.add(round(net.xy[lane_end][1], 2))
        self.assertGreaterEqual(self.rows, 4)
        self.assertLessEqual(len(lines), (self.rows + 1) // 2 + 1, sorted(lines))
        zs = sorted(lines)
        for a, b in zip(zs, zs[1:]):
            self.assertGreaterEqual(b - a, net_mod.STREET_GAP - 1e-6, zs)   # no doubled streets

    def test_doors_reach_the_entrance_straight(self):
        net = self.net
        for bid, (_c, aid, _r) in sorted(self.buildings.items()):
            p = net.path(("building", bid), ("area", "a-e"))
            self.assertIsNotNone(p, bid)
            if aid != "a-e":                                     # the sub-estate's lots: through its own entrance
                continue
            home = net.buildings[bid][1]                         # the block of own lots: up to where the way leaves it
            pts = [net.xy[n] for n in p.nodes if n in net.adj[home]]
            turns = _corners(pts)
            # drive -> street -> spine (-> ring) -> way out: a few right angles, never a zig-zag or a reversal
            self.assertLessEqual(len(turns), 5, (bid, turns))
            for t, _l in turns:
                self.assertLess(abs(t), math.radians(135), bid)
            for (t1, _l1), (t2, l2) in zip(turns[1:], turns[2:]):
                self.assertFalse(t1 * t2 < 0 and l2 < 4.0, (bid, turns))
        for s in range(len(net.sa)):                             # streets and drives run along the axes
            if net.slevel[s] in ("lane", "drive") and net.sbox[s] != "a-e":
                (ax, az), (bx, bz) = net.xy[net.sa[s]], net.xy[net.sb[s]]
                self.assertTrue(abs(ax - bx) < 1e-6 or abs(az - bz) < 1e-6, s)

    def test_few_dead_ends(self):
        net = self.net
        adj = net.adj["a-e/0"]
        deg = {n: sum(1 for _m, s in nb if net.slevel[s] == "lane") for n, nb in adj.items()}
        ends = [n for n, d in deg.items() if d == 1 and n not in net.adj["a-e"]]
        streets = (self.rows + 1) // 2 + 1
        # a street ends at its last door on either side of the spine: at most two ends per street (and the sub-estate)
        self.assertLessEqual(len(ends), 2 * streets + 1, ends)

    def test_deterministic(self):
        again, *_ = _estate(46, 9)
        self.assertEqual(again.xy, self.net.xy)
        self.assertEqual({k: sorted(v) for k, v in again.adj.items()}, {k: sorted(v) for k, v in self.net.adj.items()})


class LanesKeepLotsTest(unittest.TestCase):
    def test_lanes_never_move_a_building(self):
        with TempDir() as root:
            conf = town_config(root, make_town(root))
            store = Store(conf.state_db)
            try:
                w = WorldService(store).get(conf.projects[0])[0].world
                placed = {p.id: p for p in Layout(store, "town").load().buildings.values()}
                self.assertEqual(len(placed), len(w["buildings"]))
                for b in w["buildings"]:
                    p = placed[b["id"]]
                    self.assertEqual((b["x"], b["z"], b["w"], b["d"]), (p.x, p.z, p.w, p.d), b["path"])
                for sg in w["network"]["segments"]:          # every drive is a short straight piece to its lane
                    if sg["level"] == "drive":
                        self.assertEqual(len(sg["points"]), 2)
                        self.assertLessEqual(math.dist(*sg["points"]), 10.0)
            finally:
                store.close()


if __name__ == "__main__":
    unittest.main()
