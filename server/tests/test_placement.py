"""Lots of an estate placed by their dependencies (docs/contract.md, "Lots in an estate"; `placement.py`): files that
import each other stand side by side or face each other across their street, the most connected one stands in the
middle, the rows face their streets with one spine in the middle, the result is deterministic, and the geography stays
put on a rescan while a new file takes the free lot nearest to the files it is tied to."""
import math
import unittest

from codecity import placement
from codecity.layout import BUILDING_GAP, FOOTPRINTS, Layout, Node, Rect, pack_node
from codecity.network import Network
from codecity.store import Store


def _centres(plan):
    _w, _d, _spine, rects = plan.rects()
    return [(x + w / 2, z + d / 2) for x, z, w, d in rects]


def _road(plan, i, j):
    """Distance along the planned streets (the model `placement` minimises)."""
    return plan._dist(plan.u[i], plan.row[i], plan.u[j], plan.row[j])


def _lots(n, size=5.0, spares=0):
    return [(size, size)] * n + [(size, size)] * spares, [True] * n + [False] * spares


class PlanTest(unittest.TestCase):
    def test_connected_pairs_stand_side_by_side_or_face_each_other(self):
        sizes, keyed = _lots(36, spares=8)
        edges = {(2 * k, 2 * k + 1): 6.0 for k in range(8)}              # eight tightly tied pairs
        edges.update({(i, i + 5): 1.0 for i in range(16, 30)})             # and a weak web of the others
        p = placement.arrange(sizes, edges, keyed)
        c = _centres(p)
        for k in range(8):
            a, b = 2 * k, 2 * k + 1
            man = abs(c[a][0] - c[b][0]) + abs(c[a][1] - c[b][1])
            self.assertLessEqual(man, 5.0 + 1e-6, (a, b, c[a], c[b]))      # neighbours along or across the street
            self.assertLessEqual(_road(p, a, b), 5.0 + 1e-6)

    def test_hub_stands_in_the_middle(self):
        sizes, keyed = _lots(48, spares=12)
        hub = 17
        edges = {(min(hub, j), max(hub, j)): 2.0 for j in range(0, 48, 2) if j != hub}
        edges.update({(i, i + 1): 1.0 for i in range(1, 47, 4)})
        p = placement.arrange(sizes, edges, keyed)
        c = _centres(p)[:48]
        mx, mz = sum(x for x, _z in c) / len(c), sum(z for _x, z in c) / len(c)
        dist = [math.hypot(x - mx, z - mz) for x, z in c]
        rank = sum(1 for d in dist if d < dist[hub] - 1e-9)
        # among the most central eighth (the middle of the estate may fall between two streets)
        self.assertLessEqual(rank, len(c) // 8, (dist[hub], sorted(dist)[:8]))
        self.assertLess(abs(p.u[hub]), 5.0 + 1e-6)                          # next to the spine

    def test_rows_face_their_streets_split_by_one_spine(self):
        sizes = [(FOOTPRINTS[i % 4] + BUILDING_GAP, FOOTPRINTS[(i * 3) % 4] + BUILDING_GAP) for i in range(40)]
        edges = {(i, (i * 7) % 40): 1.0 for i in range(40) if i < (i * 7) % 40}
        p = placement.arrange(sizes, edges)
        width, depth, spine, rects = p.rects()
        self.assertGreater(len(p.rows), 1)
        self.assertEqual(len(p.rows) % 2, 0)                                # rows come in pairs, one street each
        z = 0.0
        for r, (west, east) in enumerate(p.rows):
            h = p.rh[r]
            for i in west + east:
                x, zz, w, d = rects[i]
                if r % 2 == 0:
                    self.assertAlmostEqual(zz + d, z + h)                   # fronts on the street below
                else:
                    self.assertAlmostEqual(zz, z)                           # fronts on the street above
            for i in west:
                self.assertLessEqual(rects[i][0] + rects[i][2], spine + 1e-9)
            for i in east:
                self.assertGreaterEqual(rects[i][0], spine - 1e-9)
            if west:
                self.assertAlmostEqual(rects[west[0]][0] + rects[west[0]][2], spine)   # every row meets the spine
            if east:
                self.assertAlmostEqual(rects[east[0]][0], spine)
            z += h
        for i, a in enumerate(rects):                                        # no overlaps, all inside the block
            self.assertGreaterEqual(a[0], -1e-9)
            self.assertGreaterEqual(a[1], -1e-9)
            self.assertLessEqual(a[0] + a[2], width + 1e-9)
            self.assertLessEqual(a[1] + a[3], depth + 1e-9)
            for b in rects[i + 1:]:
                self.assertFalse(a[0] < b[0] + b[2] - 1e-9 and b[0] < a[0] + a[2] - 1e-9 and
                                 a[1] < b[1] + b[3] - 1e-9 and b[1] < a[1] + a[3] - 1e-9, (a, b))

    def test_deterministic(self):
        sizes = [(FOOTPRINTS[i % 3] + BUILDING_GAP,) * 2 for i in range(30)]
        edges = {(i, (i * 5 + 3) % 30): 1.0 + i % 3 for i in range(30) if i < (i * 5 + 3) % 30}
        a = placement.arrange(sizes, edges).rects()
        b = placement.arrange(sizes, dict(reversed(list(edges.items())))).rects()
        self.assertEqual(a, b)

    def test_refine_follows_the_pins_inside_the_same_rectangle(self):
        sizes, keyed = _lots(30, spares=6)
        edges = {(i, i + 1): 1.0 for i in range(29)}
        p = placement.arrange(sizes, edges, keyed)
        w0, d0 = p.size()
        far = 1000.0                                                        # files 0..9 import much far to the east
        before = sum(_centres(p)[i][0] for i in range(10)) / 10
        placement.refine(p, {i: [(far, d0 / 2, 3.0)] for i in range(10)})
        w1, d1 = p.size()
        self.assertLessEqual(w1, w0 + 1e-9)
        self.assertLessEqual(d1, d0 + 1e-9)
        after = sum(_centres(p)[i][0] for i in range(10)) / 10
        self.assertGreater(after, before)


def _estate_files(n):
    return [f"web/src/e/f{i:02d}.ts" for i in range(n)]


def _deps(pairs):
    out = {}
    for a, b, w in pairs:
        out.setdefault(a, {})[b] = out.get(a, {}).get(b, 0.0) + w
        out.setdefault(b, {})[a] = out.get(b, {}).get(a, 0.0) + w
    return {"web": out}


class LayoutTest(unittest.TestCase):
    def place(self, store, files, deps):
        return Layout(store, "p").place([("web", "frontend", "web/src", [(f, 40) for f in files])], deps=deps)

    def test_same_input_same_lots(self):
        files = _estate_files(26)
        deps = _deps([(files[i], files[(i * 3 + 1) % 26], 1.0) for i in range(26)])
        got = []
        for _ in range(2):
            store = Store(":memory:")
            self.addCleanup(store.close)
            res = self.place(store, files, deps)
            got.append({p: (b.x, b.z, b.w, b.d) for p, b in res.buildings.items()})
        self.assertEqual(got[0], got[1])

    def test_no_overlaps_and_lots_inside_their_area(self):
        files = _estate_files(30) + [f"web/src/e/sub/g{i}.ts" for i in range(6)] + ["web/src/main.ts", "web/src/app.ts"]
        deps = _deps([(files[i], files[(i + 7) % len(files)], 1.0) for i in range(len(files))])
        store = Store(":memory:")
        self.addCleanup(store.close)
        res = self.place(store, files, deps)
        for aid, lots in res.lots.items():
            a = res.areas[aid].rect
            rs = [l.rect for l in lots.values()]
            for i, r in enumerate(rs):
                self.assertTrue(a.contains(r), (aid, r))
                for o in rs[i + 1:]:
                    self.assertFalse(r.near(o, 0.0), (r, o))
            for k in res.areas.values():                                   # nor under a sub-estate
                if k.parent == aid:
                    for r in rs:
                        self.assertFalse(r.near(k.rect, 0.0), (r, k.rect))

    def test_rescan_keeps_every_building_and_a_new_file_goes_near_its_imports(self):
        files = _estate_files(24)
        pairs = [(files[i], files[i + 1], 1.0) for i in range(23)]
        store = Store(":memory:")
        self.addCleanup(store.close)
        res = self.place(store, files, _deps(pairs))
        before = {p: (b.x, b.z, b.w, b.d) for p, b in res.buildings.items()}
        aid = res.buildings[files[0]].area_id
        used = {(b.lot.x, b.lot.z) for b in res.buildings.values()}
        free = [l.rect for l in res.lots[aid].values() if (l.rect.x, l.rect.z) not in used]
        self.assertGreaterEqual(len(free), 2)
        # the new file imports the two files farthest from the first free lot
        first = min(free, key=lambda r: (r.z, r.x))
        far = sorted(files, key=lambda f: -(abs(res.buildings[f].x - first.x) + abs(res.buildings[f].z - first.z)))
        ties = far[:2]
        cx = sum(res.buildings[f].lot.x + res.buildings[f].lot.w / 2 for f in ties) / 2
        cz = sum(res.buildings[f].lot.z + res.buildings[f].lot.d / 2 for f in ties) / 2
        want = min(free, key=lambda r: (abs(r.x + r.w / 2 - cx) + abs(r.z + r.d / 2 - cz), r.w * r.d))
        new = "web/src/e/zz_new.ts"
        res2 = self.place(store, files + [new], _deps(pairs + [(new, t, 1.0) for t in ties]))
        for p, xyz in before.items():                                      # nothing that stood moves
            b = res2.buildings[p]
            self.assertEqual((b.x, b.z, b.w, b.d), xyz, p)
        got = res2.buildings[new].lot
        self.assertEqual((got.x, got.z), (want.x, want.z))
        # a rescan with other imports moves nothing either
        res3 = self.place(store, files + [new], _deps([(files[0], files[-1], 9.0)]))
        self.assertEqual({p: (b.x, b.z) for p, b in res3.buildings.items()},
                         {p: (b.x, b.z) for p, b in res2.buildings.items()})

    def test_a_deleted_file_leaves_its_lot_empty(self):
        files = _estate_files(12)
        deps = _deps([(files[i], files[i + 1], 1.0) for i in range(11)])
        store = Store(":memory:")
        self.addCleanup(store.close)
        res = self.place(store, files, deps)
        gone = files[5]
        res2 = self.place(store, [f for f in files if f != gone], deps)
        self.assertNotIn(gone, res2.buildings)
        self.assertIn(gone, res2.gone)
        for f in files:
            if f != gone:
                self.assertEqual((res2.buildings[f].x, res2.buildings[f].z), (res.buildings[f].x, res.buildings[f].z))


class StreetsOfAPlacedEstateTest(unittest.TestCase):
    def test_every_lot_fronts_a_street_and_the_spine_runs_through_the_middle(self):
        own = [f"e/f{i:02d}.py" for i in range(40)]
        fp = {f: FOOTPRINTS[(i * 7) % 3] for i, f in enumerate(own)}
        deps = {}
        for i in range(40):
            for j in (i + 1, (i * 3) % 40):
                if j != i and j < 40:
                    deps.setdefault(own[i], {})[own[j]] = 1.0
                    deps.setdefault(own[j], {})[own[i]] = 1.0
        block = pack_node(Node("e", "e", own), fp, deps)
        areas = {"a-e": ("c", None, Rect(0.0, 0.0, block.w, block.d))}
        buildings = {}
        for lr, f in block.lots:
            if f is not None:
                e = fp[f]
                buildings["b-" + f] = ("c", "a-e", Rect(lr.x + (lr.w - e) / 2, lr.z + (lr.d - e) / 2, e, e))
        net = Network(["c"], areas, buildings, {}, {"a-e": (block.w / 2, -1000.0)}, [], [], {})
        self.assertEqual(net.unattached, [])
        xs = []
        for bid in buildings:
            self.assertIn(net.door_side[bid], "NS", bid)
            drive = [s for _m, s in net.adj["a-e"][net.door[bid]]][0]
            self.assertLessEqual(net.slen[drive], 2.0, bid)                  # the house fronts its street
            xs.append(buildings[bid][2].x + buildings[bid][2].w / 2)
        spine = net.spine_x["a-e"]
        west = sum(1 for x in xs if x < spine)
        self.assertGreaterEqual(min(west, len(xs) - west), len(xs) // 3)    # houses on both sides of the spine
        # the entrance faces north: it stands at the spine's end
        self.assertAlmostEqual(net.xy[net.entrances["a-e"][0]][0], spine)


if __name__ == "__main__":
    unittest.main()
