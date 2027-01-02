"""Islands, resources, moving an estate by hand and the turn's construction sites (docs/contract.md, "Coordinates")."""
import json
import time
import unittest

from codecity.layout import Layout, MoveError
from codecity.store import Store
from codecity.turn import TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, make_config, make_repo, make_star
from netcheck import check, violations

# an export service that writes files and calls an outside system; a controller that writes the database itself
EXTRA = {
    "backend/app/services/export_service.py": '''import requests
from pathlib import Path

STRIPE_URL = "https://api.stripe.com/v1/charges"


def export(rows):
    Path("/var/exports/items.csv").write_text("\\n".join(rows))
    return requests.post(STRIPE_URL, json={"rows": len(rows)})
''',
    "backend/app/api/admin.py": '''from fastapi import APIRouter, Depends

from app.database import get_db
from app.models import Item
from app.services.export_service import export

router = APIRouter(prefix="/admin")


@router.post("/purge")
def purge(db=Depends(get_db)):
    db.query(Item).delete()
    db.commit()
    export([])
    return {}
''',
}

SCENARIO = {
    "pr": {"id": "kolory", "title": "Przykład: wszystkie kolory zmian",
           "changes": [
               {"path": "backend/app/api/items.py", "status": "modified", "additions": 4, "deletions": 1},
               {"path": "frontend/src/features/users/page.tsx", "status": "modified", "additions": 2, "deletions": 2},
               {"path": "backend/app/services/tags.py", "status": "added", "additions": 120, "deletions": 0},
               {"path": "frontend/src/features/orders/page.tsx", "status": "added", "additions": 300, "deletions": 0},
               {"path": "frontend/src/features/orders/api.ts", "status": "added", "additions": 20, "deletions": 0},
               {"path": "backend/app/services/a.py", "status": "deleted", "additions": 0, "deletions": 6},
               {"path": "backend/app/admin_server.py", "status": "deleted", "additions": 0, "deletions": 12},
               {"path": "backend/app/services/c.py", "from": "backend/app/services/b.py", "status": "renamed",
                "additions": 1, "deletions": 1},
               {"path": "frontend/src/lib/items_api.ts", "from": "frontend/src/features/items/api.ts",
                "status": "renamed", "additions": 3, "deletions": 0},
               {"path": "backend/tests/test_tags.py", "status": "added", "additions": 30, "deletions": 0},
               {"path": "docs/notes.md", "status": "added", "additions": 5, "deletions": 0},
           ]},
    "events": [{"id": "1", "severity": "bad", "title": "Błąd", "file": "backend/app/services/tags.py"},
               {"id": "2", "severity": "warn", "title": "Uwaga", "file": "backend/app/api/items.py"},
               {"id": "3", "severity": "info", "title": "Drobiazg", "file": "frontend/src/features/orders/page.tsx"}],
}


def rect(x):
    return (x["x"], x["z"], x["w"], x["d"])


def _lots(store, project):
    return {(k, i): (l.rect.x, l.rect.z, l.rect.w, l.rect.d)
            for k, v in Layout(store, project).load().lots.items() for i, l in v.items()}


def overlap(a, b, gap=0.0):
    return a[0] < b[0] + b[2] + gap and b[0] < a[0] + a[2] + gap and a[1] < b[1] + b[3] + gap and b[1] < a[1] + a[3] + gap


class GeographyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        cls.root = cls._tmp.__enter__()
        cls.repo = make_repo(cls.root)
        commit(cls.repo, "extra", EXTRA)
        (cls.root / "scenarios" / "demo").mkdir(parents=True)
        (cls.root / "scenarios" / "demo" / "kolory.json").write_text(json.dumps(SCENARIO), encoding="utf-8")
        cls.conf = make_config(cls.root, cls.repo)
        cls.project = cls.conf.projects[0]
        cls.store = Store(cls.conf.state_db)
        cls.svc = WorldService(cls.store)
        cls.built = cls.svc.get(cls.project)[0]
        cls.w = cls.built.world

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def test_resources_from_the_code(self):
        res = {r["kind"]: r for r in self.w["resources"]}
        self.assertEqual(set(res), {"database", "files", "external"})
        by_path = {b["path"]: b["id"] for b in self.w["buildings"]}
        db, files, ext = res["database"], res["files"], res["external"]
        self.assertEqual(db["name"], "Baza danych")
        self.assertIn(by_path["backend/app/api/admin.py"], db["users"])
        self.assertIn(by_path["backend/app/api/items.py"], db["writers"])
        self.assertTrue(any(s["name"] == "Item" for s in self.w["shapes"] if s["id"] in db["shapes"]))
        self.assertEqual(files["writers"], [by_path["backend/app/services/export_service.py"]])
        self.assertEqual((ext["name"], ext["tech"]), ("Stripe", "api.stripe.com"))
        self.assertEqual(ext["users"], [by_path["backend/app/services/export_service.py"]])
        for r in self.w["resources"]:
            self.assertEqual(r["cityId"], "c-backend")
            self.assertTrue(r["evidence"] and len(r["evidence"]) <= 40)
            self.assertTrue(set(r["readers"]) | set(r["writers"]) <= set(r["users"]))
            self.assertTrue(r["links"])
            for a in self.w["areas"]:              # a resource stands in the green, away from every area
                if a["depth"] == 0:
                    self.assertFalse(overlap(rect(r), rect(a["rect"]), 2.0), (r["name"], a["path"]))
        # the controller writes the database itself: its district's link is a bypass
        api_top = next(a for a in self.w["areas"] if a["path"] == "backend/app")["id"]
        flags = {l["areaId"]: l["flags"] for l in db["links"]}
        self.assertIn("bypass", flags[api_top])
        self.assertEqual(flags.get(api_top), ["bypass"])
        segs = {s["id"]: s for s in self.w["network"]["segments"]}
        node = next(n for n in self.w["network"]["nodes"] if n["kind"] == "resource" and n["refId"] == db["id"])
        for l in db["links"]:
            self.assertTrue(l["points"] and l["segments"])
            self.assertIn(node["id"], {segs[l["segments"][-1]][k] for k in ("a", "b")})
        self.assertEqual(violations(check(self.w, [])), 0, check(self.w, []))

    def test_islands_and_river(self):
        t = self.w["terrain"]
        self.assertGreaterEqual(t["river"]["width"], 30)
        for isl in t["islands"]:
            pts = isl["outline"]
            self.assertLessEqual(len(pts), 240)
            area2 = sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
                        for i in range(len(pts)))
            self.assertLess(area2, 0)              # counter-clockwise seen from above (x right, z towards the viewer)
        self.assertEqual(json.dumps(self.svc.get(self.project, force=True)[0].world["terrain"]), json.dumps(t))

    def test_move_an_estate(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            svc = WorldService(store)
            w1 = svc.get(project)[0].world
            tops = [a for a in w1["areas"] if a["depth"] == 0 and a["cityId"] == "c-backend"]
            a = max(tops, key=lambda x: x["buildings"])
            r = a["rect"]
            t = time.time()
            out = None
            for dx, dz in ((-40, -30), (40, -30), (-60, -10), (60, -10), (0, -80)):   # free ground on its bank
                nx, nz = r["x"] + dx, r["z"] + dz
                try:
                    out = svc.move(project, a["id"], nx, nz)
                    break
                except MoveError:
                    continue
            self.assertLess(time.time() - t, 3.0)
            self.assertEqual(out["previous"], {"x": r["x"], "z": r["z"]})
            self.assertEqual((out["area"]["rect"]["x"], out["area"]["rect"]["z"]), (nx, nz))
            self.assertTrue(out["area"]["moved"])
            w2 = svc.get(project)[0].world
            self.assertEqual(violations(check(w2, [])), 0, check(w2, []))
            dx, dz = nx - r["x"], nz - r["z"]
            moved_ids = {a["id"]}
            ids = {x["id"]: x for x in w1["areas"]}
            for x in w1["areas"]:                  # sub-areas follow
                p = x
                while p["parentId"]:
                    p = ids[p["parentId"]]
                    if p["id"] == a["id"]:
                        moved_ids.add(x["id"])
            after = {x["id"]: x for x in w2["areas"]}
            for x in w1["areas"]:
                got = after[x["id"]]["rect"]
                if x["id"] in moved_ids:
                    self.assertAlmostEqual(got["x"], round(x["rect"]["x"] + dx, 2), delta=0.011)
                    self.assertAlmostEqual(got["z"], round(x["rect"]["z"] + dz, 2), delta=0.011)
                else:
                    self.assertEqual(got, x["rect"], x["path"])        # nothing else moves
            b1 = {b["id"]: b for b in w1["buildings"]}
            for b in w2["buildings"]:
                if b["areaId"] not in moved_ids:
                    self.assertEqual(rect(b), rect(b1[b["id"]]))
            self.assertEqual({g["id"]: (g["x"], g["z"]) for g in w2["gates"]},
                             {g["id"]: (g["x"], g["z"]) for g in w1["gates"]})
            # errors
            res = w2["resources"][0]                # onto a resource: too close
            with self.assertRaises(MoveError) as e:
                svc.move(project, a["id"], res["x"], res["z"])
            self.assertEqual((e.exception.status, e.exception.code), (409, "overlap"))
            subs = {x["path"]: x for x in w2["areas"]}
            api, services = subs["backend/app/api"], subs["backend/app/services"]
            with self.assertRaises(MoveError) as e:              # a sub-area onto its sibling
                svc.move(project, api["id"], services["rect"]["x"], services["rect"]["z"])
            self.assertEqual((e.exception.status, e.exception.code), (409, "overlap"))
            with self.assertRaises(MoveError) as e:
                svc.move(project, a["id"], r["x"], 400.0)             # across the river
            self.assertEqual((e.exception.status, e.exception.code), (409, "outside"))
            sub = next(x for x in w2["areas"] if x["depth"] == 1)
            with self.assertRaises(MoveError) as e:
                svc.move(project, sub["id"], sub["rect"]["x"] + 500, sub["rect"]["z"])
            self.assertEqual((e.exception.status, e.exception.code), (409, "outside"))
            with self.assertRaises(MoveError) as e:
                svc.move(project, "a-nope", 0, 0)
            self.assertEqual((e.exception.status, e.exception.code), (404, "not_found"))
            # persisted: a rescan with a new file keeps the manual position
            commit(repo, "more", {"backend/app/services/zz.py": "def zz():\n    return 1\n"})
            store.close()
            store = Store(conf.state_db)
            svc = WorldService(store)
            w3 = svc.get(project)[0].world
            got = next(x for x in w3["areas"] if x["id"] == a["id"])
            self.assertEqual((got["rect"]["x"], got["rect"]["z"], got["moved"]), (nx, nz, True))
            # a second move takes it back
            back = svc.move(project, a["id"], r["x"], r["z"])
            self.assertEqual(back["previous"], {"x": nx, "z": nz})
            self.assertEqual(back["area"]["rect"], r)
            w4 = svc.get(project)[0].world
            self.assertEqual(violations(check(w4, [])), 0, check(w4, []))       # the re-plan keeps the rules
            store.close()

    def test_undo_a_move_leaves_no_trace(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            svc = WorldService(store)
            w0 = json.loads(json.dumps(svc.get(project)[0].world))
            lots0 = _lots(store, project.key)
            # every area, district or nested: a move and its undo give back the very same world (roads and coast too)
            for a in w0["areas"]:
                r = a["rect"]
                for dx, dz in ((-60, -10), (60, -10), (0, -80), (0, 3), (3, 0), (-3, 0), (0, -3), (0, 6), (6, 0),
                               (0, 1), (1, 0), (-1, 0), (0, -1)):
                    try:
                        svc.move(project, a["id"], r["x"] + dx, r["z"] + dz)
                        break
                    except MoveError:
                        continue
                else:
                    self.fail(f"no free place for {a['path']}")
                out = svc.unmove(project, a["id"])
                self.assertEqual(out["previous"], {"x": round(r["x"] + dx, 2), "z": round(r["z"] + dz, 2)})
                self.assertEqual((out["area"]["rect"], out["area"]["moved"]), (r, False))
                w1 = svc.get(project)[0].world
                self.assertGreater(w1["project"]["revision"], w0["project"]["revision"])   # every re-plan is new
                w1 = dict(w1, project=dict(w1["project"], revision=w0["project"]["revision"]))
                self.assertEqual([k for k in w0 if w0[k] != w1[k]], [], a["path"])
                self.assertEqual(_lots(store, project.key), lots0)
            # idempotent: an area that was not moved comes back unchanged; an unknown one is not found
            a = w0["areas"][0]
            out = svc.unmove(project, a["id"])
            self.assertEqual((out["area"], out["previous"]), (a, {"x": a["rect"]["x"], "z": a["rect"]["z"]}))
            with self.assertRaises(MoveError) as e:
                svc.unmove(project, "a-nope")
            self.assertEqual((e.exception.status, e.exception.code), (404, "not_found"))
            # two moves, one undo: back to the planner's corner, not to the first manual one
            top = next(x for x in w0["areas"] if x["depth"] == 0 and x["cityId"] == "c-backend")
            r = top["rect"]
            svc.move(project, top["id"], r["x"] - 60, r["z"] - 10)
            svc.move(project, top["id"], r["x"] - 61, r["z"] - 10)
            self.assertEqual(svc.unmove(project, top["id"])["area"]["rect"], r)
            # a move back onto the planner's corner by hand is the same as the undo
            svc.move(project, top["id"], r["x"] - 60, r["z"] - 10)
            back = svc.move(project, top["id"], r["x"], r["z"])
            self.assertFalse(back["area"]["moved"])
            w1 = svc.get(project)[0].world
            self.assertEqual(dict(w1, project=dict(w1["project"], revision=w0["project"]["revision"])), w0)
            store.close()

    def test_undo_brings_back_covered_lots(self):
        with TempDir() as root:
            conf = make_config(root, make_star(root))
            project = conf.projects[0]
            store = Store(conf.state_db)
            svc = WorldService(store)
            w0 = svc.get(project)[0].world
            lay = Layout(store, project.key)
            spot = None
            shifts = sorted(((dx, dz) for dx in range(-40, 41, 2) for dz in range(-40, 41, 2)
                             if max(abs(dx), abs(dz)) >= 8), key=lambda s: (abs(s[0]) + abs(s[1]), s))
            for sub in (x for x in w0["areas"] if x["depth"] >= 1):
                r = sub["rect"]
                for dx, dz in shifts:                   # a place at least 8 m away, so a 4 m lot fits beside r
                    try:
                        lay.move(sub["id"], r["x"] + dx, r["z"] + dz)
                    except MoveError:
                        continue
                    lay.unmove(sub["id"])
                    spot = (r["x"] + dx, r["z"] + dz)
                    break
                if spot:
                    break
            self.assertIsNotNone(spot)
            # an empty lot of the parent (as growth makes them) on the far side of where the sub-area is going to stand
            if abs(dx) >= 8:
                lx, lz = (spot[0] + r["w"] - 4.0 if dx > 0 else spot[0]), spot[1] + r["d"] / 2 - 2.0
            else:
                lx, lz = spot[0] + r["w"] / 2 - 2.0, (spot[1] + r["d"] - 4.0 if dz > 0 else spot[1])
            with store.tx() as conn:
                idx = 1 + conn.execute("SELECT max(idx) FROM lots WHERE project=? AND area=?",
                                       (project.key, sub["parentId"])).fetchone()[0]
                conn.execute("INSERT INTO lots VALUES (?,?,?,?,?,?,?)", (project.key, sub["parentId"], idx, lx, lz, 4.0, 4.0))
            lots0 = _lots(store, project.key)
            lay.move(sub["id"], *spot)
            self.assertNotIn((sub["parentId"], idx), _lots(store, project.key))          # covered: parked
            self.assertEqual(store.q("SELECT count(*) FROM parked_lots")[0][0], 1)
            area, _prev = lay.unmove(sub["id"])
            self.assertEqual((round(area.rect.x, 2), round(area.rect.z, 2), area.moved), (r["x"], r["z"], False))
            self.assertEqual(_lots(store, project.key), lots0)                            # and back again
            self.assertEqual(store.q("SELECT count(*) FROM parked_lots")[0][0], 0)
            store.close()

    def test_undo_refused_when_the_ground_is_taken(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            svc = WorldService(store)
            w0 = svc.get(project)[0].world
            lay = Layout(store, project.key)
            tops = [x for x in w0["areas"] if x["depth"] == 0 and x["cityId"] == "c-frontend"]
            self.assertGreaterEqual(len(tops), 2)
            a, b = tops[0], tops[1]
            ra = a["rect"]
            moved = False
            for dx, dz in ((0, 400), (300, 60), (-300, 60), (0, 200), (200, 0), (-200, 0)):
                try:
                    lay.move(a["id"], ra["x"] + dx, ra["z"] + dz)
                    moved = True
                    break
                except MoveError:
                    continue
            self.assertTrue(moved)
            lay.move(b["id"], ra["x"], ra["z"])                     # b takes a's planned ground
            with self.assertRaises(MoveError) as e:
                lay.unmove(a["id"])
            self.assertEqual((e.exception.status, e.exception.code), (409, "overlap"))
            got = {x.id: x for x in lay.load().areas.values()}
            self.assertTrue(got[a["id"]].moved)
            self.assertEqual((round(got[b["id"]].rect.x, 2), round(got[b["id"]].rect.z, 2)), (ra["x"], ra["z"]))
            store.close()

    def test_turn_sites_for_all_four_colours(self):
        # a merged PR removed admin_server.py: its lot stays empty and the scenario's deletion is drawn there
        with TempDir() as root:
            repo = make_repo(root)
            (root / "scenarios" / "demo").mkdir(parents=True)
            (root / "scenarios" / "demo" / "kolory.json").write_text(json.dumps(SCENARIO), encoding="utf-8")
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            worlds = WorldService(store)
            w0 = worlds.get(project)[0].world
            old = next(b for b in w0["buildings"] if b["path"] == "backend/app/admin_server.py")
            commit(repo, "drop admin", {}, remove=["backend/app/admin_server.py"])
            built = worlds.get(project)[0]
            w = built.world
            t = TurnService(conf, store, worlds, None).turn(project, "s-kolory")
            ch = {c["path"]: c for s in t["steps"] for c in s["changes"]}
            self.assertEqual({c["status"] for c in ch.values()}, {"modified", "added", "deleted", "renamed"})
            by_path = {b["path"]: b for b in w["buildings"]}
            areas = {a["id"]: a for a in w["areas"]}
            area_of = {a["path"]: a["id"] for a in w["areas"]}
            # modified: coloured on its building, no site
            for p in ("backend/app/api/items.py", "frontend/src/features/users/page.tsx"):
                self.assertEqual((ch[p]["buildingId"], ch[p]["site"], ch[p]["from"]), (by_path[p]["id"], None, None))
            # added in an existing directory: a site in that directory's area
            s = ch["backend/app/services/tags.py"]["site"]
            self.assertEqual((s["areaId"], s["cityId"], s["size"]), (area_of["backend/app/services"], "c-backend", 2))
            # added in a new directory: a site in the nearest ancestor area
            s = ch["frontend/src/features/orders/page.tsx"]["site"]
            self.assertEqual((s["areaId"], s["kind"], s["size"]), (area_of["frontend/src/features"], "page", 3))
            # deleted, still on the ref (an open PR deletes it): red on its building
            self.assertEqual((ch["backend/app/services/a.py"]["buildingId"], ch["backend/app/services/a.py"]["site"]),
                             (by_path["backend/app/services/a.py"]["id"], None))
            # deleted by a merged PR: a site on its old, still empty lot
            s = ch["backend/app/admin_server.py"]["site"]
            self.assertEqual((ch["backend/app/admin_server.py"]["buildingId"], s["x"], s["z"]), (None, old["x"], old["z"]))
            # renamed in its directory: yellow on the old building, no site
            c = ch["backend/app/services/c.py"]
            self.assertEqual((c["from"], c["buildingId"], c["site"]),
                             ("backend/app/services/b.py", by_path["backend/app/services/b.py"]["id"], None))
            # moved to another directory: the old building plus a site for the new end
            c = ch["frontend/src/lib/items_api.ts"]
            self.assertEqual((c["from"], c["buildingId"]),
                             ("frontend/src/features/items/api.ts", by_path["frontend/src/features/items/api.ts"]["id"]))
            self.assertEqual(c["site"]["areaId"], area_of["frontend/src"])     # lib/ has no area of its own
            # tests and non-code files: neither building nor site
            for p in ("backend/tests/test_tags.py", "docs/notes.md"):
                self.assertEqual((ch[p]["buildingId"], ch[p]["site"]), (None, None))
            # sites lie inside their area, never on each other nor on a building
            sites = [c["site"] for c in ch.values() if c["site"]]
            self.assertEqual(len(sites), 5)
            for i, s in enumerate(sites):
                ar = areas[s["areaId"]]["rect"]
                self.assertTrue(ar["x"] <= s["x"] and s["x"] + s["w"] <= ar["x"] + ar["w"] and
                                ar["z"] <= s["z"] and s["z"] + s["d"] <= ar["z"] + ar["d"], s)
                for b in w["buildings"]:
                    self.assertFalse(overlap(rect(s), rect(b)), (s, b["path"]))
                for g in w["network"]["segments"]:                              # nor on a road
                    if g["level"] in ("lane", "avenue"):
                        for (ax, az), (bx, bz) in zip(g["points"], g["points"][1:]):
                            for k in range(21):
                                x, z = ax + (bx - ax) * k / 20, az + (bz - az) * k / 20
                                self.assertFalse(s["x"] < x < s["x"] + s["w"] and s["z"] < z < s["z"] + s["d"], (s, g["id"]))
                for o in sites[i + 1:]:
                    self.assertFalse(overlap(rect(s), rect(o)))
            # stable for the same turn, and never persisted (the world does not change)
            t2 = TurnService(conf, store, worlds, None).turn(project, "s-kolory")
            self.assertEqual(json.dumps(t2["steps"]), json.dumps(t["steps"]))
            self.assertEqual(worlds.get(project)[0].stamp, built.stamp)
            store.close()


if __name__ == "__main__":
    unittest.main()
