import json
import unittest

from codecity import homestead
from codecity.store import Store
from codecity.turn import TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, make_config, make_repo

# a component with all its satellites, a second one with stories only, a stories file without a component, and a
# directory with two components (stays an area)
UI = {
    "frontend/src/ui/button/Button.tsx": '''import styles from "./Button.module.css"

export function Button({ label }: { label: string }) {
  return <button className={styles.b}>{label}</button>
}
''',
    "frontend/src/ui/button/Button.stories.tsx": '''import { Button } from "./Button"

export default { title: "UI/Button" }
export const Primary = () => <Button label="a" />
export const Secondary = () => <Button label="b" />
export const Small = () => <Button label="c" />
''',
    "frontend/src/ui/button/Button.test.tsx": '''import { Button } from "./Button"

it("renders", () => { Button({ label: "x" }) })
test("label", () => { Button({ label: "y" }) })
''',
    "frontend/src/ui/button/Button.module.css": ".b { color: red; }\n",
    "frontend/src/ui/button/button-rules.mdx": "# Button\n\nZasady.\n",
    "frontend/src/ui/button/index.ts": 'export * from "./Button"\n',
    "frontend/src/ui/card/Card.tsx": '''export function Card() {
  return <div />
}
''',
    "frontend/src/ui/card/Card.stories.tsx": '''import { Card } from "./Card"

export default { title: "UI/Card" }
export const Plain = () => <Card />
''',
    "frontend/src/ui/kpi.stories.tsx": '''export default { title: "UI/Kpi" }
export const One = () => null
''',
    "frontend/src/ui/pair/Left.tsx": "export const Left = () => null\n",
    "frontend/src/ui/pair/Right.tsx": "export const Right = () => null\n",
    "frontend/src/App.tsx": '''import { ItemsPage } from "./features/items/page"
import { Button } from "./ui/button"
import { Card } from "./ui/card/Card"
import { Left } from "./ui/pair/Left"
import { Right } from "./ui/pair/Right"

export function App() {
  return <ItemsPage />
}
''',
}


def inside(r, o, eps=1e-6):
    return (r[0] >= o[0] - eps and r[1] >= o[1] - eps and r[0] + r[2] <= o[0] + o[2] + eps and
            r[1] + r[3] <= o[1] + o[3] + eps)


def overlap(a, b, eps=1e-6):
    return (a[0] < b[0] + b[2] - eps and b[0] < a[0] + a[2] - eps and a[1] < b[1] + b[3] - eps and
            b[1] < a[1] + a[3] - eps)


class HomesteadTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls.root = cls._tmp.__enter__()
        cls.repo = make_repo(root)
        commit(cls.repo, "ui", UI)
        (root / "scenarios" / "demo").mkdir(parents=True)
        (root / "scenarios" / "demo" / "stories.json").write_text(json.dumps({
            "pr": {"id": "stories", "title": "Historie",
                   "changes": [{"path": "frontend/src/ui/button/Button.stories.tsx", "status": "modified"},
                               {"path": "frontend/src/ui/card/Card.test.tsx", "status": "added"},
                               {"path": "frontend/src/ui/button/Button.tsx", "status": "modified"}]},
            "events": []}), encoding="utf-8")
        cls.conf = make_config(root, cls.repo)
        cls.project = cls.conf.projects[0]
        cls.store = Store(cls.conf.state_db)
        cls.worlds = WorldService(cls.store)
        cls.built, _, _ = cls.worlds.get(cls.project)
        cls.w = json.loads(cls.built.raw)
        cls.by_path = {b["path"]: b for b in cls.w["buildings"]}

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def test_satellites_are_annexes(self):
        b = self.by_path["frontend/src/ui/button/Button.tsx"]
        for p in ("Button.stories.tsx", "Button.test.tsx", "Button.module.css", "button-rules.mdx", "index.ts"):
            self.assertNotIn("frontend/src/ui/button/" + p, self.by_path)
        ann = {a["kind"]: a for a in b["annexes"]}
        self.assertEqual(set(ann), {"stories", "tests", "styles", "docs", "index"})
        self.assertEqual(ann["stories"]["count"], 3)
        self.assertEqual(ann["tests"]["count"], 2)
        self.assertEqual(ann["tests"]["path"], "frontend/src/ui/button/Button.test.tsx")
        self.assertEqual(ann["tests"]["paths"][0], "frontend/src/ui/button/Button.test.tsx")
        self.assertGreater(ann["tests"]["nloc"], 0)
        self.assertTrue(b["hasTests"])
        # a stories file without its component stays a building
        self.assertIn("frontend/src/ui/kpi.stories.tsx", self.by_path)
        # the imports of the barrel count for its component
        app = self.by_path["frontend/src/App.tsx"]["id"]
        self.assertTrue(any(r["from"] == app and r["to"] == b["id"] for r in self.w["roads"]))

    def test_directory_of_one_homestead_is_no_area(self):
        areas = {a["path"] for a in self.w["areas"]}
        self.assertNotIn("frontend/src/ui/button", areas)
        self.assertNotIn("frontend/src/ui/card", areas)
        self.assertIn("frontend/src/ui/pair", areas)
        self.assertEqual(self.by_path["frontend/src/ui/button/Button.tsx"]["areaId"],
                         self.by_path["frontend/src/ui/kpi.stories.tsx"]["areaId"])

    def test_plots_inside_footprint(self):
        for b in self.w["buildings"]:
            fp = (b["x"], b["z"], b["w"], b["d"])
            h = b["house"]
            house = (h["x"], h["z"], h["w"], h["d"])
            self.assertTrue(inside(house, fp), b["path"])
            plots = [(a["x"], a["z"], a["w"], a["d"]) for a in b["annexes"]]
            for i, p in enumerate(plots):
                self.assertTrue(inside(p, fp), b["path"])
                self.assertFalse(overlap(p, house), b["path"])
                for q in plots[i + 1:]:
                    self.assertFalse(overlap(p, q), b["path"])
        b = self.by_path["frontend/src/ui/button/Button.tsx"]
        self.assertGreater(b["w"] * b["d"], b["house"]["w"] * b["house"]["d"])

    def test_plot_size_and_footprint(self):
        self.assertEqual(homestead.plot_size("tests", 50), (1.5, 1.5))
        self.assertEqual(homestead.plot_size("stories", 3), (3.0, 3.0))
        self.assertEqual(homestead.plot_size("stories", 100), homestead.plot_size("stories", 8))
        dims = [homestead.plot_size(k, 2) for k in ("stories", "tests", "styles")]
        w, d = homestead.footprint(3.0, dims)
        self.assertTrue(homestead.fits(w, d, 3.0, dims))
        self.assertEqual(homestead.footprint(3.0, []), (3.0, 3.0))
        for side, door in (("N", (w / 2, 0)), ("S", (w / 2, d)), ("W", (0, 1.0)), ("E", (w, d - 1.0))):
            house, plots = homestead.arrange(0, 0, w, d, 3.0, dims, side, door)
            for p in plots:
                self.assertTrue(inside(p, (0, 0, w, d)))
                self.assertFalse(overlap(p, house))

    def test_index_annex_only_for_a_lone_homestead(self):
        hs = homestead.group(["x/index.ts", "x/X.tsx", "a/index.ts", "a/cn.ts", "a/b/B.tsx"], [], [], {},
                             {"x/index.ts", "a/index.ts"})
        self.assertEqual(hs.owner.get("x/index.ts"), ("x/X.tsx", "index"))
        self.assertNotIn("a/index.ts", hs.owner)     # it re-exports a sub-directory: the estate's facade

    def test_unreached_estate_is_not_sealed(self):
        from codecity.flows import AreaIndex
        from codecity.world import _boundaries
        names = ("lonely", "facade", "gated", "wired", "twodoors", "mounted")
        areas = [{"id": a, "parentId": None, "cityId": "c", "buildings": 2} for a in names + ("boot",)]
        bs = [{"id": f"{a}{i}", "areaId": a, "cityId": "c", "kind": "util", "path": f"{a}/{i}.ts"}
              for a in names for i in (1, 2)]
        bs += [{"id": "main", "areaId": "boot", "cityId": "c", "kind": "entry", "path": "boot/main.ts"},
               {"id": "boot2", "areaId": "boot", "cityId": "c", "kind": "util", "path": "boot/x.ts"}]
        roads = [{"from": "lonely1", "to": "lonely2"}, {"from": "lonely1", "to": "facade1"},
                 {"from": "facade1", "to": "facade2"},
                 {"from": "main", "to": "wired1"},                                   # reached by wiring only
                 {"from": "main", "to": "twodoors1"}, {"from": "boot2", "to": "twodoors2"},   # two doors
                 {"from": "main", "to": "mounted2"}]                                 # a gate's router registered
        gates = [{"buildingId": "gated1", "endpoints": [{}]}, {"buildingId": "mounted1", "endpoints": [{}]}]
        _boundaries(areas, bs, roads, gates, AreaIndex(areas, bs))
        got = {a["id"]: a["boundary"]["sealed"] for a in areas if a["id"] != "boot"}
        self.assertEqual(got, {"lonely": False, "facade": True, "gated": True, "wired": True, "twodoors": False,
                               "mounted": True})
        bd = next(a["boundary"] for a in areas if a["id"] == "wired")
        self.assertEqual((bd["entrances"], bd["wired"], bd["inbound"]["imports"]), ([], ["wired1"], 0))

    def test_satellite_names(self):
        self.assertEqual(homestead.loose("date_picker"), homestead.loose("DatePicker"))
        self.assertEqual(homestead.loose("button"), homestead.loose("Button"))
        self.assertEqual(homestead.satellite("a/__tests__/X.test.ts"), ("tests", "a", "X"))
        self.assertEqual(homestead.satellite("a/x-rules.mdx"), ("docs", "a", "x"))
        self.assertEqual(homestead.satellite("a/test_x.py"), ("tests", "a", "x"))
        self.assertIsNone(homestead.satellite("a/x.ts"))
        self.assertEqual(homestead.main_key("a/x.ts"), ("a", "x"))
        self.assertIsNone(homestead.main_key("a/x.stories.tsx"))

    def test_changes_land_on_the_homestead(self):
        svc = TurnService(self.conf, self.store, self.worlds, None)
        t = svc.turn(self.project, "s-stories")
        ch = {c["path"]: c for st in t["steps"] for c in st["changes"]}
        bid = self.by_path["frontend/src/ui/button/Button.tsx"]["id"]
        card = self.by_path["frontend/src/ui/card/Card.tsx"]["id"]
        self.assertEqual((ch["frontend/src/ui/button/Button.stories.tsx"]["buildingId"],
                          ch["frontend/src/ui/button/Button.stories.tsx"]["annex"]), (bid, "stories"))
        self.assertEqual((ch["frontend/src/ui/card/Card.test.tsx"]["buildingId"],
                          ch["frontend/src/ui/card/Card.test.tsx"]["annex"], ch["frontend/src/ui/card/Card.test.tsx"]
                          ["status"]), (card, "tests", "added"))
        self.assertEqual((ch["frontend/src/ui/button/Button.tsx"]["buildingId"],
                          ch["frontend/src/ui/button/Button.tsx"]["annex"]), (bid, None))

    def test_boundaries(self):
        for a in self.w["areas"]:
            bd = a["boundary"]
            for k in ("buildings", "gates", "endpoints", "entrances", "inbound", "outbound", "internal", "sealed"):
                self.assertIn(k, bd)
            self.assertEqual(bd["sealed"], len(bd["entrances"]) <= 1 and bd["gates"] <= 1 and bd["buildings"] >= 2)
        areas = {a["path"]: a for a in self.w["areas"]}
        # services/: reached only through item_service (a.py and b.py import each other inside): sealed
        sv = areas["backend/app/services"]["boundary"]
        self.assertEqual(sv["entrances"], [self.by_path["backend/app/services/item_service.py"]["id"]])
        self.assertEqual((sv["gates"], sv["sealed"]), (0, True))
        self.assertGreaterEqual(sv["internal"], 2)
        # the wiring of main.py (entry) counts nowhere: api/ has no entrance, but two gates (not sealed)
        self.assertEqual(self.by_path["backend/app/main.py"]["kind"], "entry")
        api = areas["backend/app/api"]["boundary"]
        self.assertEqual((api["entrances"], api["gates"], api["sealed"]), ([], 2, False))
        self.assertEqual(api["outbound"]["areas"], 2)
        # pair/ is reached through two buildings: not sealed
        pair = areas["frontend/src/ui/pair"]["boundary"]
        self.assertEqual(len(pair["entrances"]), 2)
        self.assertFalse(pair["sealed"])


if __name__ == "__main__":
    unittest.main()
