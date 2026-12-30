"""The town after an estate split (docs/contract.md, "Estate split", "Po"): the new sub-estates are laid out inside the
estate being split, one plate per sub-estate in step order, the files that stay as the estate's own lots, nothing
outside it moved and nothing persisted; an estate too small for its plates grows where its parent has room, with a
warning, and a boxed-in one gets room made around it in this view (`BoxedInSplitTest`). Also the rows of plates (`_split_rows`) and which refactors count as a split (`refactor.splits`)."""
import json
import threading
import unittest

from codecity import refactor
from codecity.layout import BORDER_GAP, SIBLING_GAP, TOP_GAP, Layout, Rect, _split_rows
from codecity.store import Store
from codecity.server import App, make_server
from codecity.terrain import rect_gap

import test_prod
from fixtures import TempDir, commit, make_config, make_repo

PKG = "backend/app/stages"
N = 24
FILES = {f"{PKG}/__init__.py": ""}
for _i in range(N):
    _nxt = f"from app.stages import s{_i + 1:02d}\n" if _i + 1 < N else ""
    FILES[f"{PKG}/s{_i:02d}.py"] = _nxt + "".join(f"def f{_i}_{k}(x):\n    return x + {k}\n\n" for k in range(1 + _i % 7))
FILES[f"{PKG}/cache/__init__.py"] = ""
FILES[f"{PKG}/cache/store.py"] = "def get(k):\n    return k\n"
FILES[f"{PKG}/cache/keys.py"] = "from app.stages.cache import store\n\n\ndef key(x):\n    return store.get(x)\n"
GEO = ("islands", "areas", "lots", "placements", "bridges", "bridge_gates", "parked_lots")


def package(groups: dict[str, list[int]]) -> dict:
    """A package plan (Friday's data, camelCase as Code City serves it) moving files s<i> into sub-estates."""
    ests = [{"id": eid, "name": eid, "dir": f"{PKG}/{eid}", "responsibility": eid, "files": [f"{PKG}/s{i:02d}.py" for i in ix],
             "gate": [], "why": "", "origin": "model", "fileCount": len(ix), "nloc": 10 * len(ix), "importsToRewrite": 1,
             "dependsOn": []} for eid, ix in groups.items()]
    # the moves listed in reverse: the layout follows the steps, not the order of the moves
    moves = [{"from": f, "to": f"{e['dir']}/{f.rsplit('/', 1)[1]}", "estate": e["id"]} for e in reversed(ests) for f in e["files"]]
    return {"verdict": "change", "summary": "Podział.", "reasons": [], "estates": ests,
            "steps": [{"estate": e["id"], "risk": "low", "why": "", "step": k, "after": None} for k, e in enumerate(ests, 1)],
            "core": {"files": [], "reason": "", "fileCount": 0, "nloc": 0}, "moves": moves, "cycles": [], "warnings": [],
            "unassigned": [], "dropped": [], "facts": {"path": PKG, "module": "app.stages"}}


TWO = package({"alpha": list(range(0, 4)), "beta": list(range(4, 7))})
MANY = package({f"e{k}": [2 * k, 2 * k + 1] for k in range(11)})


def inside(outer: dict, inner: dict, pad: float) -> bool:
    return (inner["x"] >= outer["x"] + pad - 1e-6 and inner["z"] >= outer["z"] + pad - 1e-6 and
            inner["x"] + inner["w"] <= outer["x"] + outer["w"] - pad + 1e-6 and
            inner["z"] + inner["d"] <= outer["z"] + outer["d"] - pad + 1e-6)


def box(r: dict) -> tuple:
    return (r["x"], r["z"], r["x"] + r["w"], r["z"] + r["d"])


def brect(b: dict) -> dict:
    return {"x": b["x"], "z": b["z"], "w": b["w"], "d": b["d"]}


class SplitLayoutTest(unittest.TestCase):
    call = test_prod.ProdTest.call

    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        cls.repo = make_repo(root)
        commit(cls.repo, "stages", FILES)
        d = root / "scenarios" / "demo"
        d.mkdir(parents=True)
        head = __import__("fixtures").git(cls.repo, "rev-parse", "HEAD").strip()
        for name, data in (("two", TWO), ("many", MANY)):
            (d / f"{name}.json").write_text(json.dumps({"assessment": {"kind": "package", "path": PKG, "sha": head,
                                                                      "data": data}}), "utf-8")
        cls.conf = make_config(root, cls.repo)
        cls.project = cls.conf.projects[0]
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        _, cls.before = cls.call(cls, "/api/projects/demo/world", token=None)

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def geography(self):
        conn = self.app.store.conn
        return {t: sorted(map(tuple, conn.execute(f"SELECT * FROM {t}").fetchall())) for t in GEO}

    def after(self, name: str) -> dict:
        st, w = self.call(f"/api/projects/demo/assessments/x-{name}/world", token=None)
        self.assertEqual(st, 200, w)
        return w

    def check_inside(self, w: dict, dirs: list[str]):
        """Each new sub-estate in the estate's rectangle, BORDER_GAP inside; SIBLING_GAP between the sub-estates; the
        estate's own buildings clear of them; every building inside its own area."""
        areas = {a["path"]: a for a in w["areas"]}
        parent = areas[PKG]
        kids = [a for a in w["areas"] if a["parentId"] == parent["id"]]
        for dpath in dirs:
            a = areas[dpath]
            self.assertEqual(a["parentId"], parent["id"], dpath)
            self.assertEqual(a["name"], dpath.rsplit("/", 1)[1])
            self.assertTrue(inside(parent["rect"], a["rect"], BORDER_GAP), (dpath, a["rect"], parent["rect"]))
        for i, a in enumerate(kids):
            for b in kids[i + 1:]:
                self.assertGreaterEqual(rect_gap(box(a["rect"]), box(b["rect"])), SIBLING_GAP - 1e-6, (a["path"], b["path"]))
        by_id = {a["id"]: a for a in w["areas"]}
        for b in w["buildings"]:
            if not b["path"].startswith(PKG + "/"):
                continue
            self.assertTrue(inside(by_id[b["areaId"]]["rect"], brect(b), 0.0), b["path"])
            if b["areaId"] == parent["id"]:
                for a in kids:
                    self.assertGreater(rect_gap(box(brect(b)), box(a["rect"])), 0.0, (b["path"], a["path"]))
        own = [b for b in w["buildings"] if b["areaId"] == parent["id"]]
        for i, a in enumerate(own):                   # the core: lots of their own, no two buildings on each other
            for b in own[i + 1:]:
                self.assertGreater(rect_gap(box(brect(a)), box(brect(b))), 0.0, (a["path"], b["path"]))

    def check_rest_stands(self, w: dict):
        """Every building outside the estate stands where it stood; every area outside it too, except its ancestors,
        which may only grow around it (a grown estate) and keep their corner otherwise."""
        areas = {a["path"]: a for a in w["areas"]}
        before_areas = {a["path"]: a for a in self.before["areas"]}
        ab = {b["path"]: b for b in w["buildings"]}
        for b in self.before["buildings"]:
            if not b["path"].startswith(PKG + "/"):
                self.assertEqual(brect(ab[b["path"]]), brect(b), b["path"])
        up = set()
        p = before_areas[PKG]["parentId"]
        while p:
            a = next(a for a in self.before["areas"] if a["id"] == p)
            up.add(a["path"])
            p = a["parentId"]
        for path, a in before_areas.items():
            if path.startswith(PKG + "/"):
                continue
            if path in up or path == PKG:
                self.assertTrue(inside(areas[path]["rect"], a["rect"], 0.0), (path, a["rect"], areas[path]["rect"]))
            else:
                self.assertEqual(areas[path]["rect"], a["rect"], path)

    def test_sub_estates_inside_the_estate_and_nothing_else_moves(self):
        geo = self.geography()
        w = self.after("two")
        self.assertEqual(self.geography(), geo)                          # the persisted geography is never written
        self.check_inside(w, [f"{PKG}/alpha", f"{PKG}/beta"])
        self.check_rest_stands(w)
        areas = {a["path"]: a for a in w["areas"]}
        before_areas = {a["path"]: a for a in self.before["areas"]}
        self.assertNotIn(f"{PKG}/alpha", before_areas)
        # a narrow estate: the plates and the lanes between them need more room, it grows and says so
        r0, r1 = before_areas[PKG]["rect"], areas[PKG]["rect"]
        self.assertEqual(len(w["project"]["warnings"]), 1)
        self.assertIn(f"Osiedle {PKG} po podziale jest większe", w["project"]["warnings"][0])
        self.assertNotEqual(r0, r1)
        # the moved files stand in their sub-estate, the files that stay in the estate's own lots, the old
        # sub-estate is still there (moved whole)
        ab = {b["path"]: b for b in w["buildings"]}
        self.assertEqual(ab[f"{PKG}/alpha/s00.py"]["areaId"], areas[f"{PKG}/alpha"]["id"])
        self.assertEqual(ab[f"{PKG}/beta/s06.py"]["areaId"], areas[f"{PKG}/beta"]["id"])
        self.assertEqual(ab[f"{PKG}/s20.py"]["areaId"], areas[PKG]["id"])
        self.assertEqual(ab[f"{PKG}/cache/store.py"]["areaId"], areas[f"{PKG}/cache"]["id"])
        self.assertEqual((areas[f"{PKG}/cache"]["rect"]["w"], areas[f"{PKG}/cache"]["rect"]["d"]),
                         (before_areas[f"{PKG}/cache"]["rect"]["w"], before_areas[f"{PKG}/cache"]["rect"]["d"]))
        # step order, read like a page: alpha (step 1) before beta (step 2)
        ra, rb = areas[f"{PKG}/alpha"]["rect"], areas[f"{PKG}/beta"]["rect"]
        self.assertTrue(ra["z"] < rb["z"] or (ra["z"] == rb["z"] and ra["x"] < rb["x"]), (ra, rb))

    def test_the_same_town_every_time(self):
        w1 = self.after("two")
        self.app.turns.afters.forget("demo")
        w2 = self.after("two")
        self.assertEqual([(a["id"], a["path"], a["rect"]) for a in w1["areas"]],
                         [(a["id"], a["path"], a["rect"]) for a in w2["areas"]])
        self.assertEqual([(b["path"], brect(b)) for b in w1["buildings"]], [(b["path"], brect(b)) for b in w2["buildings"]])

    def test_many_plates(self):
        geo = self.geography()
        w = self.after("many")
        self.assertEqual(self.geography(), geo)
        self.assertEqual(len(w["project"]["warnings"]), 1, w["project"]["warnings"])
        self.check_inside(w, [f"{PKG}/e{k}" for k in range(11)])   # always: every plate inside the estate
        if "większe" in w["project"]["warnings"][0]:        # grown where its parent had room: nothing else moves
            self.check_rest_stands(w)
        else:                                                # no free land: room made in this view
            self.assertIn("potrzebuje więcej miejsca", w["project"]["warnings"][0])

    def test_which_refactors_are_a_split(self):
        built, sc, _ = self.app.worlds.get(self.project)
        rf = refactor.parse({"moves": [{"from": m["from"], "to": m["to"]} for m in TWO["moves"]]})
        self.assertEqual(refactor.splits(rf, sc, built), {PKG: [f"{PKG}/beta", f"{PKG}/alpha"]})
        # a file of a sub-estate moving to a new directory beside it: not a split of the parent
        rf = refactor.parse({"moves": [{"from": "backend/app/api/users.py", "to": "backend/app/people/api.py"}]})
        self.assertEqual(refactor.splits(rf, sc, built), {})
        # a new directory fed from two estates: not a split
        rf = refactor.parse({"moves": [{"from": f"{PKG}/s00.py", "to": "backend/app/mixed/a.py"},
                                       {"from": "backend/app/api/users.py", "to": "backend/app/mixed/b.py"}]})
        self.assertEqual(refactor.splits(rf, sc, built), {})


class RoomInsideTest(unittest.TestCase):
    """Layout.place on an in-memory geography: an estate that lost files has room, so its new sub-estate stands inside
    it, the estate keeps its rectangle and nothing is said."""

    def test_room_inside(self):
        files = [(f"backend/app/st/f{i:02d}.py", 20 + i, []) for i in range(40)] + \
            [(f"backend/app/other/g{i}.py", 30, []) for i in range(6)]
        store = Store(":memory:")
        self.addCleanup(store.close)
        Layout(store, "p").place([("backend", "backend", "backend", files)])
        geo = {t: store.conn.execute(f"SELECT * FROM {t}").fetchall() for t in GEO}
        before = Layout(store, "p").load()
        mem = refactor.copy_geography(store, "p")
        self.addCleanup(mem.close)
        kept = files[:10] + files[40:]
        moved = [(f"backend/app/st/alpha/f{i:02d}.py", 20 + i, []) for i in range(10, 16)]
        lay = Layout(mem, "p")
        res = lay.place([("backend", "backend", "backend", kept + moved)],
                        splits={"backend/app/st": ["backend/app/st/alpha"]})
        self.assertEqual({t: store.conn.execute(f"SELECT * FROM {t}").fetchall() for t in GEO}, geo)
        self.assertEqual(res.warnings, [])
        st0 = next(a for a in before.areas.values() if a.path == "app/st")
        st1 = res.areas[st0.id]
        self.assertEqual(st1.rect, st0.rect)
        alpha = next(a for a in res.areas.values() if a.path == "app/st/alpha")
        self.assertEqual((alpha.parent, alpha.name), (st0.id, "alpha"))
        self.assertTrue(Rect(st0.rect.x + BORDER_GAP, st0.rect.z + BORDER_GAP, st0.rect.w - 2 * BORDER_GAP,
                             st0.rect.d - 2 * BORDER_GAP).contains(alpha.rect))
        for p, b in res.buildings.items():
            if p.startswith("backend/app/st/alpha/"):
                self.assertEqual(b.area_id, alpha.id)
                self.assertTrue(alpha.rect.contains(b.lot), p)
            elif p.startswith("backend/app/st/"):
                self.assertEqual(b.area_id, st0.id)
                self.assertGreater(rect_gap(b.lot.box(), alpha.rect.box()), 0.0, p)
            else:
                self.assertEqual(b.lot, before.buildings[p].lot, p)       # the other estate stands where it stood
        for aid, a in before.areas.items():
            if aid != st0.id:
                self.assertEqual(res.areas[aid].rect, a.rect)


class BoxedInSplitTest(unittest.TestCase):
    """Layout.place on an in-memory geography built like the demo's pa_stages: the estate being split stands in the
    bottom-right corner of its district (BORDER_GAP from its edge), a sibling above it and one to its left
    (SIBLING_GAP), other districts right of and below the district (TOP_GAP): no free land to grow into. The split
    still puts every new sub-estate inside the estate, which grows away from the river in this view only."""

    KIDS = ("a", "b", "c", "d")
    FILES = [(f"backend/app/st/f{i:02d}.py", 20 + i, []) for i in range(40)] + \
        [(f"backend/app/n/g{i:02d}.py", 30, []) for i in range(14)] + \
        [(f"backend/app/w/h{i:02d}.py", 30, []) for i in range(14)] + \
        [(f"backend/east/q{i:02d}.py", 30, []) for i in range(10)] + \
        [(f"backend/low/r{i:02d}.py", 30, []) for i in range(10)]

    def boxed_store(self) -> Store:
        store = Store(":memory:")
        self.addCleanup(store.close)
        lay = Layout(store, "p")
        lay.place([("backend", "backend", "backend", self.FILES)])
        with store.tx() as conn:                          # rearranged by hand, as the demo's geography grew
            st = lay._load(conn)
            A = {a.path: a for a in st.areas.values()}
            bank = max(a.rect.z2 for a in A.values() if a.parent is None)
            x0 = min(a.rect.x for a in A.values() if a.parent is None)
            app, P, n, w, east, low = (A[k] for k in ("app", "app/st", "app/n", "app/w", "east", "low"))

            def put(a, x, z):
                lay._shift(conn, st, a, round(x - a.rect.x, 4), round(z - a.rect.z, 4))

            az = bank - low.rect.d - TOP_GAP - BORDER_GAP - P.rect.d - SIBLING_GAP - n.rect.d - BORDER_GAP
            put(n, x0 + BORDER_GAP + w.rect.w + SIBLING_GAP, az + BORDER_GAP)
            put(P, n.rect.x, n.rect.z2 + SIBLING_GAP)
            put(w, x0 + BORDER_GAP, P.rect.z)
            app.rect = Rect(x0, az, round(P.rect.x2 + BORDER_GAP - x0, 4), round(P.rect.z2 + BORDER_GAP - az, 4))
            lay._save_area(conn, app)
            put(east, app.rect.x2 + TOP_GAP, app.rect.z)
            put(low, app.rect.x, app.rect.z2 + TOP_GAP)
            st.update_rects()
            for k in ("app", "east", "low"):
                self.assertIsNone(lay._top_error(st, st.cities["backend"], A[k].rect, exclude=A[k].id), k)
        return store

    def after(self, store: Store):
        mem = refactor.copy_geography(store, "p")
        self.addCleanup(mem.close)
        moved = [i for k in range(len(self.KIDS)) for i in range(4 + 6 * k, 10 + 6 * k)]
        kept = [f for f in self.FILES if not any(f[0] == f"backend/app/st/f{i:02d}.py" for i in moved)]
        new = [(f"backend/app/st/{e}/f{i:02d}.py", 20 + i, []) for k, e in enumerate(self.KIDS)
               for i in range(4 + 6 * k, 10 + 6 * k)]
        return Layout(mem, "p").place([("backend", "backend", "backend", kept + new)],
                                      splits={"backend/app/st": [f"backend/app/st/{e}" for e in self.KIDS]})

    def test_boxed_in_estate_keeps_all_its_sub_estates(self):
        store = self.boxed_store()
        geo = {t: store.conn.execute(f"SELECT * FROM {t}").fetchall() for t in GEO + ("resources",)}
        before = Layout(store, "p").load()
        res = self.after(store)
        self.assertEqual({t: store.conn.execute(f"SELECT * FROM {t}").fetchall() for t in GEO + ("resources",)}, geo)
        self.assertEqual(res.warnings, ["Po podziale osiedle backend/app/st potrzebuje więcej miejsca: w tym widoku "
                                        "sąsiednie osiedla są przesunięte."])
        A = {a.path: a for a in res.areas.values()}
        P, app = A["app/st"], A["app"]
        pad = lambda r: Rect(r.x + BORDER_GAP, r.z + BORDER_GAP, r.w - 2 * BORDER_GAP, r.d - 2 * BORDER_GAP)  # noqa
        for e in self.KIDS:                                # every new sub-estate inside the estate
            a = A[f"app/st/{e}"]
            self.assertEqual((a.parent, a.name), (P.id, e))
            self.assertTrue(pad(P.rect).contains(a.rect), (e, a.rect, P.rect))
        self.assertTrue(pad(app.rect).contains(P.rect), (P.rect, app.rect))
        self.assertGreater(P.rect.d, before.areas[P.id].rect.d)
        # no two sibling areas closer than their gap, every area inside its parent
        for a in res.areas.values():
            if a.parent is not None:
                self.assertTrue(pad(res.areas[a.parent].rect).contains(a.rect), a.path)
            for b in res.areas.values():
                if a.id < b.id and a.parent == b.parent:
                    gap = TOP_GAP if a.parent is None else SIBLING_GAP
                    self.assertGreaterEqual(rect_gap(a.rect.box(), b.rect.box()), gap - 1e-6, (a.path, b.path))
        # every building inside its area, clear of that area's sub-areas and of the other buildings there
        for p, b in res.buildings.items():
            area = res.areas[b.area_id]
            self.assertTrue(area.rect.contains(b.lot), p)
            for k in res.areas.values():
                if k.parent == area.id:
                    self.assertGreater(rect_gap(b.lot.box(), k.rect.box()), 0.0, (p, k.path))
            if p.startswith("backend/app/st/") and p.count("/") == 3:
                self.assertEqual(b.area_id, P.id, p)
            for e in self.KIDS:
                if p.startswith(f"backend/app/st/{e}/"):
                    self.assertEqual(b.area_id, A[f"app/st/{e}"].id, p)
        # outside the district nothing moved; inside it what stood north of the estate moved north whole
        for aid, a in before.areas.items():
            if a.path in ("east", "low", "app/w") or a.path.startswith(("east/", "low/")):
                self.assertEqual(res.areas[aid].rect, a.rect, a.path)
        dz = before.areas[P.id].rect.z - P.rect.z
        self.assertGreater(dz, 0.0)
        self.assertEqual(A["app/n"].rect, before.areas[A["app/n"].id].rect.moved(0.0, -dz))
        for p, b in before.buildings.items():
            if p.startswith("backend/app/n/"):
                self.assertEqual(res.buildings[p].lot, b.lot.moved(0.0, -dz), p)
            elif not p.startswith("backend/app/st/"):
                self.assertEqual(res.buildings[p].lot, b.lot, p)
        # deterministic: the same town from a fresh copy
        res2 = self.after(store)
        self.assertEqual(sorted((a.id, a.path, a.rect.box()) for a in res.areas.values()),
                         sorted((a.id, a.path, a.rect.box()) for a in res2.areas.values()))
        self.assertEqual({p: b.lot.box() for p, b in res.buildings.items()},
                         {p: b.lot.box() for p, b in res2.buildings.items()})


class SplitRowsTest(unittest.TestCase):
    def test_rows_keep_the_order_and_the_gaps(self):
        items = [[(10.0, 10.0)], [(10.0, 10.0)], [(10.0, 10.0)], [(10.0, 10.0)]]
        pos, pick, w, d = _split_rows(items, 37.0, 7.0)
        self.assertEqual(pos, [(0.0, 0.0), (17.0, 0.0), (0.0, 17.0), (17.0, 17.0)])
        self.assertEqual((pick, w, d), ([0, 0, 0, 0], 27.0, 27.0))

    def test_a_shape_that_fits_the_row(self):
        # the second item comes deep and narrow or shallow and wide: the shallow one keeps one row
        pos, pick, w, d = _split_rows([[(20.0, 10.0)], [(8.0, 30.0), (20.0, 10.0)]], 50.0, 7.0)
        self.assertEqual((pos, pick, w, d), ([(0.0, 0.0), (27.0, 0.0)], [0, 1], 47.0, 10.0))
        # too narrow for both side by side: two rows, each item in its shallowest shape
        pos, pick, w, d = _split_rows([[(20.0, 10.0)], [(8.0, 30.0), (20.0, 10.0)]], 30.0, 7.0)
        self.assertEqual((pos, pick, w, d), ([(0.0, 0.0), (0.0, 17.0)], [0, 1], 20.0, 27.0))


if __name__ == "__main__":
    unittest.main()
