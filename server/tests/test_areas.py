import json
import sqlite3
import unittest

from codecity import layout as lay
from codecity.layout import Layout, area_tree, ideal_assignment
from codecity.store import Store
from codecity.turn import TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, make_config, make_repo


def inside(o, i, eps=1e-6):
    return (i["x"] >= o["x"] - eps and i["z"] >= o["z"] - eps and i["x"] + i["w"] <= o["x"] + o["w"] + eps and
            i["z"] + i["d"] <= o["z"] + o["d"] + eps)


def overlaps(a, b):
    return (a["x"] < b["x"] + b["w"] - 1e-6 and b["x"] < a["x"] + a["w"] - 1e-6 and
            a["z"] < b["z"] + b["d"] - 1e-6 and b["z"] < a["z"] + a["d"] - 1e-6)


def rect(b):
    return {k: b[k] for k in ("x", "z", "w", "d")}


def assert_geometry(tc, w):
    """Every building inside its area and outside the area's children, every area inside its parent (or city),
    siblings and buildings never overlapping."""
    areas = {a["id"]: a for a in w["areas"]}
    cities = {c["id"]: c for c in w["cities"]}
    kids: dict = {}
    for a in w["areas"]:
        parent = areas[a["parentId"]]["rect"] if a["parentId"] else cities[a["cityId"]]["rect"]
        tc.assertTrue(inside(parent, a["rect"]), a["path"])
        if a["parentId"]:
            tc.assertEqual(a["depth"], areas[a["parentId"]]["depth"] + 1)
            tc.assertEqual(areas[a["parentId"]]["cityId"], a["cityId"])
        else:
            tc.assertEqual(a["depth"], 0)
        kids.setdefault((a["cityId"], a["parentId"]), []).append(a)
    for group in kids.values():
        for i, x in enumerate(group):
            for y in group[i + 1:]:
                tc.assertFalse(overlaps(x["rect"], y["rect"]), (x["path"], y["path"]))
    children = {}
    for a in w["areas"]:
        if a["parentId"]:
            children.setdefault(a["parentId"], []).append(a)
    for b in w["buildings"]:
        a = areas[b["areaId"]]
        tc.assertEqual(a["cityId"], b["cityId"])
        tc.assertTrue(inside(a["rect"], b), b["path"])
        for k in children.get(a["id"], []):
            tc.assertFalse(overlaps(k["rect"], b), (b["path"], k["path"]))
    bs = w["buildings"]
    for i, x in enumerate(bs):
        for y in bs[i + 1:]:
            tc.assertFalse(overlaps(x, y), (x["path"], y["path"]))
    # subtree counts
    count = {}
    for b in bs:
        a = areas[b["areaId"]]
        while a is not None:
            count[a["id"]] = count.get(a["id"], 0) + 1
            a = areas.get(a["parentId"]) if a["parentId"] else None
    for a in w["areas"]:
        tc.assertEqual(a["buildings"], count.get(a["id"], 0), a["path"])


class AreaTreeTest(unittest.TestCase):
    def names(self, nodes):
        return [(n.path, n.name, sorted(n.files), self.names(n.children)) for n in nodes]

    def test_single_child_chains_collapse(self):
        tops = area_tree(["a/b/c/x.py", "a/b/c/y.py"])
        self.assertEqual(self.names(tops), [("a/b/c", "a/b/c", ["a/b/c/x.py", "a/b/c/y.py"], [])])
        tops = area_tree(["p/x.py", "p/deep/er/one.py", "p/deep/er/two.py"])
        self.assertEqual(self.names(tops), [("p", "p", ["p/x.py"], [("p/deep/er", "deep/er",
                                                                       ["p/deep/er/one.py", "p/deep/er/two.py"], [])])])

    def test_lone_file_sits_in_parent_area(self):
        tops = area_tree(["p/x.py", "p/y.py", "p/q/z.py"])
        self.assertEqual(self.names(tops), [("p", "p", ["p/q/z.py", "p/x.py", "p/y.py"], [])])
        self.assertEqual(ideal_assignment(["p/x.py", "p/y.py", "p/q/z.py"])["p/q/z.py"], ("p", "p"))

    def test_two_building_threshold(self):
        tops = area_tree(["p/x.py", "p/q/z.py", "p/q/w.py"])
        self.assertEqual(self.names(tops), [("p", "p", ["p/x.py"], [("p/q", "q", ["p/q/w.py", "p/q/z.py"], [])])])
        # a directory with one building is never an area, files in the component root form the root area
        tops = area_tree(["main.py", "lib/a.py"])
        self.assertEqual(self.names(tops), [("", lay.ROOT_NAME, ["lib/a.py", "main.py"], [])])


def synthetic(n_feat=6, per=5):
    rels = ["main.ts", "App.tsx"]
    for i in range(n_feat):
        for j in range(per + i % 3):
            rels.append(f"features/f{i}/part{j}.tsx")
        rels += [f"features/f{i}/sub/a{i}.ts", f"features/f{i}/sub/b{i}.ts"]
        if i % 2:
            rels.append(f"features/f{i}/lone/only.ts")
    rels += [f"components/table/t{j}.tsx" for j in range(4)] + [f"lib/util{j}.ts" for j in range(9)]
    return rels


class PackingTest(unittest.TestCase):
    def place(self, store, files, central=None):
        return Layout(store, "p").place([("web", "web/src", [("web/src/" + r, n) for r, n in files])],
                                        {"web": central or set()})

    def as_world(self, res, comp="web/src"):
        areas = [{"id": a.id, "cityId": "c-" + a.city, "parentId": a.parent, "path": a.path, "rect": a.rect.as_dict(),
                  "depth": 0, "buildings": 0} for a in res.areas.values()]
        by = {a["id"]: a for a in areas}
        for a in areas:
            d, cur = 0, a
            while cur["parentId"]:
                d += 1
                cur = by[cur["parentId"]]
            a["depth"] = d
        bs = [{"path": p, "areaId": b.area_id, "cityId": b.city_id, "x": b.x, "z": b.z, "w": b.w, "d": b.d}
              for p, b in res.buildings.items()]
        count = {}
        for b in bs:
            a = by[b["areaId"]]
            while a is not None:
                count[a["id"]] = count.get(a["id"], 0) + 1
                a = by.get(a["parentId"]) if a["parentId"] else None
        for a in areas:
            a["buildings"] = count.get(a["id"], 0)
        cities = [{"id": c.id, "rect": c.rect.as_dict()} for c in res.cities.values()]
        return {"areas": areas, "buildings": bs, "cities": cities}

    def test_containment_density_and_spare_lots(self):
        store = Store(":memory:")
        rels = synthetic()
        res = self.place(store, [(r, 30 + 37 * (i % 13)) for i, r in enumerate(rels)])
        w = self.as_world(res)
        assert_geometry(self, w)
        # nested areas follow the directory tree
        paths = {a["path"] for a in w["areas"]}
        self.assertIn("features", paths)
        self.assertIn("features/f1/sub", paths)
        self.assertNotIn("features/f1/lone", paths)              # lone file: parent's area
        b = next(x for x in w["buildings"] if x["path"].endswith("f1/lone/only.ts"))
        self.assertEqual(res.areas[b["areaId"]].path, "features/f1")
        # density: footprints cover at least ~30% of the leaf areas' ground
        leaves = [a for a in w["areas"] if not any(k["parentId"] == a["id"] for k in w["areas"])]
        foot = sum(x["w"] * x["d"] for x in w["buildings"])
        self.assertGreaterEqual(foot / sum(a["rect"]["w"] * a["rect"]["d"] for a in leaves), 0.3)
        # about 25% spare lots, at least one per area
        rows = store.q("SELECT area, COUNT(*) FROM lots WHERE project='p' GROUP BY area")
        used = dict(store.q("SELECT district, COUNT(*) FROM placements WHERE project='p' GROUP BY district"))
        for area, n in rows:
            self.assertGreaterEqual(n - used.get(area, 0), 1)
            self.assertLessEqual(n - used.get(area, 0), max(1, round(0.25 * used.get(area, 0))) + 0)

    def test_central_quarter_in_the_middle(self):
        store = Store(":memory:")
        rels = synthetic()
        res = self.place(store, [(r, 50) for r in rels], central={"lib"})
        city = next(iter(res.cities.values())).rect
        lib = next(a for a in res.areas.values() if a.path == "lib")
        self.assertTrue(lib.central)
        self.assertFalse(any(a.central for a in res.areas.values() if a.path != "lib"))
        cx, cz = lib.rect.x + lib.rect.w / 2, lib.rect.z + lib.rect.d / 2
        self.assertLess(abs(cx - (city.x + city.w / 2)) / city.w, 0.2)
        self.assertLess(abs(cz - (city.z + city.d / 2)) / city.d, 0.2)
        # decided once: a later placement with another central set moves and re-flags nothing
        before = {a.id: (a.rect.as_dict(), a.central) for a in res.areas.values()}
        res2 = self.place(store, [(r, 50) for r in rels], central={"features"})
        self.assertEqual({a.id: (a.rect.as_dict(), a.central) for a in res2.areas.values()}, before)


class FreeRoomTest(unittest.TestCase):
    def test_free_spot_keeps_gaps_and_stays_inside(self):
        region = lay.Rect(0, 0, 20, 10)
        obstacles = [(lay.Rect(0, 0, 8, 10), 2.0)]
        self.assertEqual(lay._free_spot(region, obstacles, 6, 6), (10.0, 0))
        self.assertIsNone(lay._free_spot(region, obstacles, 11, 6))
        self.assertIsNone(lay._free_spot(region, obstacles, 6, 11))


class StabilityTest(unittest.TestCase):
    def test_growth_moves_nothing(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            w1 = WorldService(store).get(project)[0].world
            assert_geometry(self, w1)
            before = {b["path"]: b for b in w1["buildings"]}
            areas1 = {a["id"]: a for a in w1["areas"]}
            deleted = "backend/app/services/a.py"
            self.assertIn(deleted, before)
            new_files = {
                "backend/app/services/new_service.py": "def f():\n    return 1\n",        # free lot in its area
                "backend/app/newpkg/thing.py": "def g():\n    return 2\n",                # lone: parent's area
                "frontend/src/features/orders/list.tsx": "export const L = 1\n",          # a new subdirectory
                "frontend/src/features/orders/filter.tsx": "export const F = 1\n",
                "frontend/src/features/orders/table/cells.tsx": "export const C = 1\n",
                "frontend/src/features/orders/table/head.tsx": "export const H = 1\n",
                "frontend/src/widgets/w1.ts": "export const W = 2\n",                     # a new top-level dir
                "frontend/src/widgets/w2.ts": "export const W = 3\n",
            }
            # enough files in one directory to overflow its area and force an annex
            new_files.update({f"frontend/src/features/items/many_{i}.ts": f"export const V{i} = {i}\n"
                              for i in range(30)})
            commit(repo, "second", new_files, remove=[deleted])
            store.close()
            store = Store(conf.state_db)                                    # a new process reads the state DB
            w2 = WorldService(store).get(project)[0].world
            assert_geometry(self, w2)
            after = {b["path"]: b for b in w2["buildings"]}
            for path, b in before.items():
                if path == deleted:
                    continue
                self.assertEqual(rect(after[path]), rect(b), path)
                self.assertEqual((after[path]["areaId"], after[path]["id"]), (b["areaId"], b["id"]), path)
            self.assertNotIn(deleted, after)
            for path in new_files:
                self.assertIn(path, after)
            areas2 = {a["id"]: a for a in w2["areas"]}
            for aid, a in areas1.items():
                self.assertEqual(areas2[aid]["rect"], a["rect"], a["path"])
                self.assertEqual(areas2[aid]["parentId"], a["parentId"])
            by_path = {a["path"]: a for a in w2["areas"]}
            orders = by_path["frontend/src/features/orders"]
            self.assertIn("frontend/src/features/orders/table", by_path)
            self.assertEqual(by_path["frontend/src/features/orders/table"]["parentId"], orders["id"])
            self.assertEqual(after["frontend/src/features/orders/list.tsx"]["areaId"], orders["id"])
            self.assertIn("frontend/src/widgets", by_path)
            # the lone new file stands in its parent's area
            self.assertEqual(after["backend/app/newpkg/thing.py"]["areaId"], by_path["backend/app"]["id"])
            self.assertEqual(after["backend/app/services/new_service.py"]["areaId"],
                             by_path["backend/app/services"]["id"])
            # overflow: an annex area for the full directory
            annex = [a for a in w2["areas"] if a["path"] == "frontend/src/features/items" and a["id"] not in areas1]
            self.assertTrue(annex)
            self.assertTrue(all("(aneks)" in a["name"] for a in annex))
            # the deleted file leaves an empty lot: no new building stands on it
            gone = rect(before[deleted])
            for path in new_files:
                self.assertFalse(overlaps(rect(after[path]), gone), path)
            # cities only grow towards +Z; gates keep their place
            c1 = {c["id"]: c["rect"] for c in w1["cities"]}
            for c in w2["cities"]:
                r0, r = c1[c["id"]], c["rect"]
                self.assertEqual((r["x"], r["z"], r["w"]), (r0["x"], r0["z"], r0["w"]))
                self.assertGreaterEqual(r["d"], r0["d"])
            g1 = {g["id"]: (g["side"], g["x"], g["z"]) for g in w1["gates"]}
            g2 = {g["id"]: (g["side"], g["x"], g["z"]) for g in w2["gates"]}
            self.assertEqual({k: g2[k] for k in g1}, g1)

            # a rescan without changes gives identical geometry
            w3 = WorldService(store).get(project, force=True)[0].world
            self.assertEqual([(b["path"], rect(b), b["areaId"]) for b in w3["buildings"]],
                             [(b["path"], rect(b), b["areaId"]) for b in w2["buildings"]])
            self.assertEqual([(a["id"], a["rect"]) for a in w3["areas"]], [(a["id"], a["rect"]) for a in w2["areas"]])

            # the deleted file comes back: it gets its old lot again
            commit(repo, "third", {deleted: "from app.services import b\n"})
            w4 = WorldService(store).get(project)[0].world
            again = {b["path"]: b for b in w4["buildings"]}
            self.assertEqual(rect(again[deleted]), gone)
            assert_geometry(self, w4)
            store.close()

    def test_new_subdirectory_without_room_goes_to_an_annex(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            w1 = WorldService(store).get(project)[0].world
            c1 = {c["name"]: c["rect"] for c in w1["cities"]}
            big = {f"backend/app/api/v2/h{i}.py": f"def h{i}():\n    return {i}\n" for i in range(40)}
            commit(repo, "big new subdirectory", big)
            w2 = WorldService(store).get(project)[0].world
            assert_geometry(self, w2)
            v2 = next(a for a in w2["areas"] if a["path"] == "backend/app/api/v2")
            self.assertIsNone(v2["parentId"])                     # no room in its parent: annex at the city edge
            self.assertIn("(aneks)", v2["name"])
            city = next(c for c in w2["cities"] if c["name"] == "backend")["rect"]
            self.assertGreater(city["d"], c1["backend"]["d"])         # the city grew towards +Z
            self.assertGreaterEqual(v2["rect"]["z"], c1["backend"]["z"] + c1["backend"]["d"] - lay.MARGIN - 1e-6)
            store.close()


class LayoutVersionTest(unittest.TestCase):
    def test_new_layout_version_rebuilds_once_and_keeps_decisions(self):
        with TempDir() as root:
            repo = make_repo(root)
            (root / "scenarios" / "demo").mkdir(parents=True)
            (root / "scenarios" / "demo" / "x.json").write_text(json.dumps({
                "pr": {"id": "x", "title": "t"},
                "events": [{"id": "a", "severity": "bad", "title": "b", "file": "backend/app/api/items.py"}]}))
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            svc = WorldService(store)
            turns = TurnService(conf, store, svc, None)
            built = svc.get(project)[0]
            self.assertTrue(built.rebuilt)
            w1 = built.world
            turns.decide(project, "s-x", "s-a", "fix")
            turns.set_phase(project, "s-x", "inspect")
            # pretend the state DB comes from layout version 1: old rows of the old model, old version number
            with store.tx() as conn:
                conn.execute("UPDATE layout_meta SET version=1 WHERE project=?", (project.key,))
                conn.execute("INSERT INTO districts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                             (project.key, "d-old", "backend", "old", "{}", 0, 0, 1, 1, 1, 1, 0))
                conn.execute("INSERT INTO placements VALUES (?,?,?,?,?,?,?,?)",
                             (project.key, "backend/app/gone.py", "d-old", 0, 2.5, 1, 0, None))
            store.close()
            store = Store(conf.state_db)
            svc = WorldService(store)
            built = svc.get(project)[0]
            self.assertTrue(built.rebuilt)
            w2 = built.world
            self.assertEqual(store.q("SELECT COUNT(*) FROM districts WHERE project=?", (project.key,))[0][0], 0)
            self.assertEqual(store.q("SELECT COUNT(*) FROM placements WHERE project=? AND district='d-old'",
                                     (project.key,))[0][0], 0)
            self.assertEqual(store.q("SELECT version FROM layout_meta WHERE project=?", (project.key,))[0][0],
                             lay.LAYOUT_VERSION)
            # the rebuilt geography is the same as a fresh one (deterministic), decisions and phase survive
            self.assertEqual([(b["path"], rect(b), b["areaId"]) for b in w2["buildings"]],
                             [(b["path"], rect(b), b["areaId"]) for b in w1["buildings"]])
            t = TurnService(conf, store, svc, None).turn(project, "s-x")
            self.assertEqual((t["decisions"], t["phase"]), ({"s-a": "fix"}, "inspect"))
            # only once
            self.assertFalse(WorldService(store).get(project, force=True)[0].rebuilt)
            store.close()

    def test_old_state_db_without_version_table_migrates(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            db = sqlite3.connect(conf.state_db)          # a state DB written by layout version 1 code
            db.executescript("""
CREATE TABLE cities (project TEXT, name TEXT, x REAL, z REAL, w REAL, d REAL, d0 REAL,
    annex_x REAL, annex_z REAL, annex_row REAL, created_at REAL, PRIMARY KEY (project, name));
CREATE TABLE districts (project TEXT, id TEXT, city TEXT, name TEXT, rules TEXT,
    x REAL, z REAL, w REAL, d REAL, cols INTEGER, rows INTEGER, created_at REAL, PRIMARY KEY (project, id));
CREATE TABLE placements (project TEXT, path TEXT, district TEXT, lot INTEGER, size REAL,
    present INTEGER, created_at REAL, removed_at REAL, PRIMARY KEY (project, path));
CREATE TABLE gates (project TEXT, id TEXT, city TEXT, side TEXT, slot INTEGER, x REAL, z REAL,
    width REAL, created_at REAL, PRIMARY KEY (project, id));
CREATE TABLE decisions (project TEXT, pr TEXT, event TEXT, action TEXT, updated_at REAL,
    PRIMARY KEY (project, pr, event));
INSERT INTO cities VALUES ('demo', 'backend', 0, 0, 500, 500, 500, 0, 0, 0, 0);
INSERT INTO placements VALUES ('demo', 'backend/app/main.py', 'd-x', 3, 8.0, 1, 0, NULL);
INSERT INTO gates VALUES ('demo', 'g-x', 'backend', 'S', 0, 1, 500, 6, 0);
INSERT INTO decisions VALUES ('demo', '7', 'r1-0', 'defer', 0);
""")
            db.commit()
            db.close()
            store = Store(conf.state_db)
            w = WorldService(store).get(conf.projects[0])[0].world
            assert_geometry(self, w)
            self.assertLess(next(c for c in w["cities"] if c["name"] == "backend")["rect"]["w"], 500)
            self.assertNotIn("g-x", {g["id"] for g in w["gates"]})
            self.assertEqual(store.decisions("demo", "7"), {"r1-0": "defer"})
            store.close()


if __name__ == "__main__":
    unittest.main()
