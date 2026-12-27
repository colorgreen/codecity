"""Road network, routes on it, flows, tangles and streets (docs/contract.md, "Road network")."""
import json
import unittest

from codecity import config as cfg
from codecity import layout as lay
from codecity.store import Store
from codecity.world import WorldService

from fixtures import TempDir, commit, git, make_config, make_repo
from netcheck import check, violations


def _py(imports, body="def f():\n    return 1\n"):
    return "".join(f"from {m} import {n}\n" for m, n in imports) + "\n\n" + body


def town() -> dict[str, str]:
    """A backend with five districts (a 3-cycle services -> repo -> util -> services, a mutual pair api <-> services,
    a nested estate) and endpoints in three routers; a frontend with pages, components (components <-> pages), lib
    and features calling the endpoints."""
    f: dict[str, str] = {}
    router = '''from fastapi import APIRouter
{imports}
router = APIRouter(prefix="/api/{name}")


@router.get("")
def list_{name}():
    return []


@router.post("/{{item_id}}")
def update_{name}(item_id: int):
    return {{}}
'''
    f["backend/main.py"] = ("from fastapi import FastAPI\n\nfrom api import orders, users, reports\n\napp = FastAPI()\n"
                            "app.include_router(orders.router)\napp.include_router(users.router)\n"
                            "app.include_router(reports.router)\n")
    f["backend/settings.py"] = "DEBUG = True\n"
    f["backend/api/orders.py"] = router.format(name="orders", imports="from services.orders import place\n")
    f["backend/api/users.py"] = router.format(name="users", imports="from services.users import find\n")
    f["backend/api/reports.py"] = router.format(name="reports", imports="from services.billing import bill\n")
    f["backend/api/pagination.py"] = "def page(items):\n    return items[:10]\n"
    f["backend/services/orders.py"] = _py([("repo.orders", "load"), ("util.fmt", "money")], "def place():\n    return 1\n")
    f["backend/services/users.py"] = _py([("repo.users", "get"), ("api.pagination", "page")], "def find():\n    return 2\n")
    f["backend/services/billing.py"] = _py([("services.orders", "place"), ("api.orders", "router")],
                                           "def bill():\n    return 3\n")
    for i in range(4):
        f[f"backend/services/core/step{i}.py"] = _py([("services.orders", "place")] + (
            [(f"services.core.step{i - 1}", "f")] if i else []))
    f["backend/repo/orders.py"] = _py([("util.fmt", "money")], "def load():\n    return 4\n")
    f["backend/repo/users.py"] = _py([("util.dates", "today")], "def get():\n    return 5\n")
    for i in range(5):
        f[f"backend/repo/q{i}.py"] = _py([("repo.orders", "load")])
    f["backend/util/fmt.py"] = "def money(x):\n    return x\n"
    f["backend/util/dates.py"] = _py([("services.users", "find")], "def today():\n    return 0\n")
    f["backend/util/clock.py"] = _py([("services.orders", "place")], "def now():\n    return 0\n")
    for i in range(6):
        f[f"backend/util/h{i}.py"] = "def h():\n    return 0\n"
    f["web/src/main.tsx"] = 'import { App } from "./App"\nApp()\n'
    f["web/src/App.tsx"] = ('import { OrdersPage } from "./pages/OrdersPage"\n'
                            'export function App() { return <OrdersPage /> }\n')
    f["web/src/lib/api.ts"] = '''async function request<T>(method: string, path: string): Promise<T> {
  const res = await fetch(`/api${path}`, { method })
  return (await res.json()) as T
}
export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string) => request<T>("POST", path),
}
'''
    f["web/src/lib/format.ts"] = "export function fmt(x: number) { return String(x) }\n"
    for i in range(4):
        f[f"web/src/lib/util{i}.ts"] = f"export function u{i}(x: number) {{ return x + {i} }}\n"
    f["web/src/pages/OrdersPage.tsx"] = ('import { Table } from "../components/Table"\n'
                                         'import { useOrders } from "../features/orders/api"\n'
                                         'export function OrdersPage() { useOrders(); return <Table /> }\n')
    f["web/src/pages/UsersPage.tsx"] = ('import { Table } from "../components/Table"\n'
                                        'import { useUser } from "../features/users/api"\n'
                                        'export function UsersPage() { useUser(1); return <Table /> }\n')
    f["web/src/components/Table.tsx"] = ('import { Row } from "./Row"\nimport { fmt } from "../lib/format"\n'
                                         'export function Table() { fmt(1); return <Row /> }\n')
    f["web/src/components/Row.tsx"] = ('import { OrdersPage } from "../pages/OrdersPage"\n'
                                       'export function Row() { return <div>{String(OrdersPage)}</div> }\n')
    f["web/src/components/Menu.tsx"] = ('import { UsersPage } from "../pages/UsersPage"\n'
                                        'export function Menu() { return <div>{String(UsersPage)}</div> }\n')
    for i in range(5):
        f[f"web/src/components/Widget{i}.tsx"] = ('import { u0 } from "../lib/util0"\n'
                                                  f'export function Widget{i}() {{ return <div>{{u0({i})}}</div> }}\n')
    f["web/src/features/orders/api.ts"] = ('import { api } from "../../lib/api"\n'
                                           'export function useOrders() { return api.get("/orders") }\n'
                                           'export function saveOrder(id: number) { return api.post(`/orders/${id}`) }\n')
    f["web/src/features/orders/list.tsx"] = ('import { useOrders } from "./api"\nimport { Table } from "../../components/Table"\n'
                                             'export function List() { useOrders(); return <Table /> }\n')
    f["web/src/features/users/api.ts"] = ('import { api } from "../../lib/api"\n'
                                          'export function useUser(id: number) { return api.get(`/users/${id}`) }\n'
                                          'export function reports() { return api.get("/reports") }\n')
    f["web/src/features/users/card.tsx"] = ('import { useUser } from "./api"\n'
                                            'export function Card() { useUser(2); return <div /> }\n')
    return f


def town_config(root, repo):
    return cfg.parse({
        "server": {"state_db": str(root / "state.db"), "scenarios": str(root / "scenarios"),
                   "web_dist": str(root / "dist")},
        "project": [{"key": "town", "name": "Town", "repo": str(repo), "ref": "main",
                     "components": [{"name": "svc", "role": "backend", "path": "backend", "stack": "python"},
                                    {"name": "web", "role": "frontend", "path": "web/src", "stack": "node-web"}]}],
    }, app_root=root)


def make_town(root):
    repo = root / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    commit(repo, "town", town())
    return repo


def all_streets(built):
    w = built.world
    out = []
    for b in w["buildings"]:
        out += built.streets(building_id=b["id"])
    for a in w["areas"]:
        out += built.streets(area_id=a["id"])
    for s in w["shapes"]:
        out += built.streets(shape_id=s["id"])
    return out


def network_shape(w):
    return (sorted((n["id"], n["x"], n["z"], n["kind"], n["refId"]) for n in w["network"]["nodes"]),
            sorted((s["id"], s["a"], s["b"], s["level"], s["routes"], s["imports"]) for s in w["network"]["segments"]))


class TownTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        cls.root = cls._tmp.__enter__()
        cls.repo = make_town(cls.root)
        cls.conf = town_config(cls.root, cls.repo)
        cls.store = Store(cls.conf.state_db)
        cls.built = WorldService(cls.store).get(cls.conf.projects[0])[0]
        cls.w = cls.built.world
        cls.area = {a["path"]: a for a in cls.w["areas"]}
        cls.by_path = {b["path"]: b for b in cls.w["buildings"]}

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def test_geometry_rules(self):
        res = check(self.w, all_streets(self.built))
        self.assertEqual(violations(res), 0, res)
        self.assertEqual(res["highwayCrossings"], 0)
        self.assertEqual(res["flowCrossingsCrossCity"], 0)
        self.assertEqual(self.built.net.unattached, [])
        levels = {s["level"] for s in self.w["network"]["segments"]}
        self.assertEqual(levels, {"highway", "avenue", "lane", "drive"})
        # every node but the highway's own junctions belongs to a city, and so does every non-highway segment
        nodes = {n["id"]: n for n in self.w["network"]["nodes"]}
        hw_nodes = {x for s in self.w["network"]["segments"] if s["level"] == "highway" for x in (s["a"], s["b"])}
        for n in nodes.values():
            if n["cityId"] is None:
                self.assertIn(n["id"], hw_nodes)
                self.assertEqual(n["kind"], "junction")
                self.assertLess(n["z"], 0)
        for sg in self.w["network"]["segments"]:
            self.assertEqual(sg["cityId"] is None, sg["level"] == "highway")

    def test_cities_along_the_corridor_with_gates_in_the_n_wall(self):
        cities = {c["name"]: c["rect"] for c in self.w["cities"]}
        self.assertEqual({r["z"] for r in cities.values()}, {0.0})
        nodes = self.w["network"]["nodes"]
        for g in self.w["gates"]:
            self.assertEqual((g["side"], g["z"]), ("N", 0.0))
        # gates in the order of their handler buildings
        hx = {b["id"]: b["x"] + b["w"] / 2 for b in self.w["buildings"]}
        gates = sorted(self.w["gates"], key=lambda g: g["x"])
        self.assertEqual([g["id"] for g in gates], [g["id"] for g in sorted(gates, key=lambda g: (hx[g["buildingId"]], g["name"]))])
        # the handlers' district stands in the row nearest the N wall
        api = self.area["backend/api"]["rect"]
        others = [a["rect"] for a in self.w["areas"] if a["depth"] == 0 and a["cityId"] == "c-svc" and a["path"] != "backend/api"]
        self.assertTrue(all(o["z"] >= api["z"] + api["d"] for o in others))
        # one postern per calling city, on its N wall; the highway stays north of every city
        exits = [n for n in nodes if n["kind"] == "exit"]
        self.assertEqual(sorted(n["cityId"] for n in exits), ["c-svc", "c-web"])
        for n in exits:
            self.assertEqual(n["z"], 0.0)
        byid = {n["id"]: n for n in nodes}
        for s in self.w["network"]["segments"]:
            if s["level"] == "highway":
                self.assertTrue(all(byid[x]["z"] <= 0.0 for x in (s["a"], s["b"])))

    def test_routes_ride_the_network(self):
        segs = {s["id"]: s for s in self.w["network"]["segments"]}
        nodes = {n["id"]: n for n in self.w["network"]["nodes"]}
        self.assertEqual(len(self.w["routes"]), 4)
        load = {}
        gate_nodes = {n["refId"]: n["id"] for n in nodes.values() if n["kind"] == "gate"}
        for r in self.w["routes"]:
            ids = r["segments"]
            for a, b in zip(ids, ids[1:]):            # consecutive segments share a node
                self.assertTrue({segs[a]["a"], segs[a]["b"]} & {segs[b]["a"], segs[b]["b"]}, (a, b))
            first, last = segs[ids[0]], segs[ids[-1]]
            self.assertEqual((first["level"], last["level"]), ("drive", "drive"))
            on = {x for s in ids for x in (segs[s]["a"], segs[s]["b"])}
            self.assertIn(gate_nodes[r["gateId"]], on)
            self.assertTrue(any(nodes[x]["kind"] == "exit" for x in on))
            self.assertIn("highway", {segs[s]["level"] for s in ids})
            for s in set(ids):
                load[s] = load.get(s, 0) + 1
        for sid, s in segs.items():
            self.assertEqual(s["routes"], load.get(sid, 0), sid)
        # calls to the same gate share the trunk: one highway segment set per gate approach
        orders = [r for r in self.w["routes"] if r["gateId"] == self.w["routes"][0]["gateId"]]
        hw = [{s for s in r["segments"] if segs[s]["level"] == "highway"} for r in orders]
        for h in hw[1:]:
            self.assertEqual(h, hw[0])

    def test_flows_and_flags(self):
        name = {a["id"]: a["path"] for a in self.w["areas"]}
        fl = {(name.get(f["fromAreaId"], f["fromCityId"]), name.get(f["toAreaId"], f["toCityId"])): f
              for f in self.w["flows"]}
        f = fl[("backend/services", "backend/repo")]
        self.assertIn("cycle", f["flags"])
        self.assertIn("cycle", fl[("backend/util", "backend/services")]["flags"])
        self.assertIn("upward", fl[("backend/util", "backend/services")]["flags"])
        self.assertIn("mutual", fl[("backend/api", "backend/services")]["flags"])
        self.assertIn("mutual", fl[("backend/services", "backend/api")]["flags"])
        self.assertIn("upward", fl[("backend/services", "backend/api")]["flags"])
        self.assertNotIn("upward", fl[("backend/api", "backend/services")]["flags"])
        self.assertIn("mutual", fl[("web/src/components", "web/src/pages")]["flags"])
        self.assertIn("upward", fl[("web/src/components", "web/src/pages")]["flags"])
        city = fl[("c-web", "c-svc")]
        self.assertEqual((city["fromAreaId"], city["toAreaId"], city["imports"]), (None, None, 0))
        self.assertEqual(city["calls"], 4)
        self.assertNotIn("cross-city", city["flags"])
        self.assertEqual(len(fl), len(self.w["flows"]))       # bundled: one flow per ordered pair
        segs = {s["id"]: s for s in self.w["network"]["segments"]}
        for f in self.w["flows"]:
            levels = {segs[s]["level"] for s in f["segments"]}
            area = self.w["areas"][[a["id"] for a in self.w["areas"]].index(f["fromAreaId"])] if f["fromAreaId"] else None
            if area is None:
                self.assertEqual(levels, {"highway"})
            elif area["depth"] == 0:
                self.assertLessEqual(levels, {"avenue"})
            self.assertTrue(f["points"])

    def test_mutual_lopsided_flags_only_weaker_direction(self):
        from codecity.flows import AreaIndex, build_flows
        areas = [{"id": "A", "cityId": "c", "parentId": None, "path": "x/a", "name": "a", "central": False},
                 {"id": "B", "cityId": "c", "parentId": None, "path": "x/b", "name": "b", "central": False}]
        bs = [{"id": f"a{i}", "areaId": "A", "cityId": "c", "kind": "other", "path": f"x/a/{i}.py"} for i in range(4)] + \
             [{"id": f"b{i}", "areaId": "B", "cityId": "c", "kind": "other", "path": f"x/b/{i}.py"} for i in range(4)]
        idx = AreaIndex(areas, bs)

        def flows_for(n_ab, n_ba):
            roads = [{"from": f"a{i}", "to": "b0", "cargo": []} for i in range(n_ab)] + \
                    [{"from": f"b{i}", "to": "a0", "cargo": []} for i in range(n_ba)]
            flows, smells = build_flows(idx, roads, [], {"c": "backend"})
            return {(f["fromAreaId"], f["toAreaId"]): f for f in flows}, smells

        fl, smells = flows_for(4, 1)                       # 1/4 < 0.5: only the weaker direction is mutual
        self.assertNotIn("mutual", fl[("A", "B")]["flags"])
        self.assertIn("mutual", fl[("B", "A")]["flags"])
        self.assertEqual(fl[("A", "B")]["reverse"], {"flowId": fl[("B", "A")]["id"], "imports": 1})
        self.assertEqual(fl[("B", "A")]["reverse"], {"flowId": fl[("A", "B")]["id"], "imports": 4})
        self.assertEqual(len([s for s in smells if s["kind"] == "tangle"]), 1)   # the pair tangle stays
        fl, _ = flows_for(4, 2)                            # balanced (0.5): both directions
        self.assertIn("mutual", fl[("A", "B")]["flags"])
        self.assertIn("mutual", fl[("B", "A")]["flags"])
        fl, _ = flows_for(3, 0)                            # one way: no mutual, no reverse
        self.assertEqual((fl[("A", "B")]["flags"], fl[("A", "B")]["reverse"]), ([], None))

    def test_composition_root_is_not_a_tangle(self):
        from codecity.flows import AreaIndex, build_flows
        areas = [{"id": x, "cityId": "c", "parentId": None, "path": f"x/{x.lower()}", "name": x.lower(),
                  "central": False} for x in "ABC"]

        def run(kind):
            bs = [{"id": "a0", "areaId": "A", "cityId": "c", "kind": kind, "path": "x/a/main.py"},
                  {"id": "a1", "areaId": "A", "cityId": "c", "kind": "util", "path": "x/a/util.py"},
                  {"id": "b0", "areaId": "B", "cityId": "c", "kind": "service", "path": "x/b/s.py"},
                  {"id": "b1", "areaId": "B", "cityId": "c", "kind": "service", "path": "x/b/t.py"},
                  {"id": "c0", "areaId": "C", "cityId": "c", "kind": "service", "path": "x/c/s.py"}]
            roads = [{"from": "a0", "to": "b0", "cargo": []}, {"from": "a0", "to": "c0", "cargo": []},
                     {"from": "b0", "to": "c0", "cargo": []}, {"from": "b1", "to": "a1", "cargo": []},
                     {"from": "c0", "to": "a1", "cargo": []}]
            flows, smells = build_flows(AreaIndex(areas, bs), roads, [], {"c": "backend"})
            return {(f["fromAreaId"], f["toAreaId"]): f for f in flows}, [s for s in smells if s["kind"] == "tangle"]

        fl, tangles = run("entry")
        self.assertEqual(tangles, [])
        self.assertTrue(all(not f["flags"] for f in fl.values()), [f["flags"] for f in fl.values()])
        self.assertEqual((fl[("A", "B")]["imports"], fl[("A", "B")]["wiring"], fl[("B", "A")]["wiring"]), (1, 1, 0))
        self.assertEqual(fl[("A", "B")]["reverse"]["imports"], 1)              # still on the map
        fl, tangles = run("service")                                           # same imports, not wiring
        self.assertIn("mutual", fl[("A", "B")]["flags"])
        self.assertTrue(any("cycle" in f["flags"] for f in fl.values()))
        self.assertTrue(tangles)
        self.assertEqual(fl[("A", "B")]["wiring"], 0)

    def test_tangle_smells(self):
        name = {a["id"]: a["path"] for a in self.w["areas"]}
        tangles = [s for s in self.w["smells"] if s["kind"] == "tangle"]
        got = {tuple(sorted(name[a] for a in s["areaIds"])): s for s in tangles}
        self.assertIn(("backend/api", "backend/services"), got)
        self.assertIn(("web/src/components", "web/src/pages"), got)
        cyc = got[("backend/api", "backend/repo", "backend/services", "backend/util")]   # api <-> services joins it
        self.assertEqual((cyc["severity"], cyc["value"]), ("bad", 4))
        pair = got[("backend/api", "backend/services")]
        self.assertEqual(pair["severity"], "warn")
        billing = self.by_path["backend/services/billing.py"]["id"]
        self.assertIn(billing, pair["buildingIds"])
        self.assertTrue(all("areaIds" in s for s in self.w["smells"]))
        self.assertTrue(all(s["areaIds"] == [] for s in self.w["smells"] if s["kind"] != "tangle"))

    def test_streets_are_bundled_per_pair_of_estates(self):
        table = self.by_path["web/src/components/Table.tsx"]["id"]
        streets = self.built.streets(building_id=table)
        self.assertTrue(all(table in (s["fromBuildingId"], s["toBuildingId"]) for s in streets))
        self.assertEqual(sum(s["count"] for s in streets),
                         sum(1 for r in self.w["roads"] if table in (r["from"], r["to"])))
        pages = self.area["web/src/pages"]["id"]
        st = [s for s in self.built.streets(area_id=pages)]
        keys = [(s["fromAreaId"], s["toAreaId"], s["fromBuildingId"], s["toBuildingId"]) for s in st]
        self.assertEqual(len(keys), len(set(keys)))
        into = [s for s in st if s["toAreaId"] == pages and s["fromAreaId"] != pages]
        self.assertTrue(into)
        for s in st:
            self.assertTrue(s["points"] and s["segments"])

    def test_deterministic_and_stable(self):
        w2 = WorldService(self.store).get(self.conf.projects[0], force=True)[0].world
        self.assertEqual(network_shape(w2), network_shape(self.w))
        self.assertEqual([f["points"] for f in w2["flows"]], [f["points"] for f in self.w["flows"]])
        self.assertEqual(json.dumps(w2["routes"]), json.dumps(self.w["routes"]))


class GrowthTest(unittest.TestCase):
    def test_network_rules_hold_after_growth(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            store = Store(conf.state_db)
            w1 = WorldService(store).get(conf.projects[0])[0].world
            self.assertEqual(violations(check(w1)), 0, check(w1))
            gates1 = {n["refId"]: (n["x"], n["z"]) for n in w1["network"]["nodes"] if n["kind"] == "gate"}
            files = {f"frontend/src/features/items/many_{i}.ts": f"export const V{i} = {i}\n" for i in range(30)}
            files.update({f"backend/app/api/v2/h{i}.py": f"def h{i}():\n    return {i}\n" for i in range(12)})
            files["frontend/src/widgets/w1.ts"] = 'import { V1 } from "../features/items/many_1"\nexport const W = V1\n'
            files["frontend/src/widgets/w2.ts"] = 'import { W } from "./w1"\nexport const X = W\n'
            commit(repo, "grow", files)
            built = WorldService(store).get(conf.projects[0])[0]
            w2 = built.world
            res = check(w2, all_streets(built))
            self.assertEqual(violations(res), 0, res)
            self.assertTrue(any("(aneks)" in a["name"] for a in w2["areas"]))
            gates2 = {n["refId"]: (n["x"], n["z"]) for n in w2["network"]["nodes"] if n["kind"] == "gate"}
            self.assertEqual({k: gates2[k] for k in gates1}, gates1)
            store.close()

    def test_new_gate_takes_the_middle_between_its_neighbours(self):
        with TempDir() as root:
            repo = make_town(root)
            conf = town_config(root, repo)
            store = Store(conf.state_db)
            w1 = WorldService(store).get(conf.projects[0])[0].world
            g1 = {g["id"]: g["x"] for g in w1["gates"]}
            commit(repo, "new router", {"backend/api/zz.py": '''from fastapi import APIRouter

router = APIRouter(prefix="/api/zz")


@router.get("")
def list_zz():
    return []
'''})
            w2 = WorldService(store).get(conf.projects[0])[0].world
            g2 = {g["id"]: g for g in w2["gates"]}
            self.assertEqual({k: g2[k]["x"] for k in g1}, g1)
            new = [g for k, g in g2.items() if k not in g1]
            self.assertEqual(len(new), 1)
            city = next(c for c in w2["cities"] if c["id"] == new[0]["cityId"])["rect"]
            self.assertEqual((new[0]["side"], new[0]["z"]), ("N", city["z"]))
            self.assertTrue(city["x"] + lay.MARGIN <= new[0]["x"] <= city["x"] + city["w"] - lay.MARGIN)
            self.assertNotIn(new[0]["x"], g1.values())
            self.assertEqual(violations(check(w2)), 0)
            store.close()


if __name__ == "__main__":
    unittest.main()
