import json
import unittest

from codecity import config as cfg
from codecity.store import Store
from codecity.turn import TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, git

FILES = {
    # backend: data-only files and a mixed one
    "api/app/__init__.py": "",
    "api/app/models/__init__.py": "from app.models.order import Order\nfrom app.models.line import Line\n",
    "api/app/models/base.py": "from sqlalchemy.orm import DeclarativeBase\n\n\nclass Base(DeclarativeBase):\n    pass\n",
    "api/app/models/order.py": '''from sqlalchemy import Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(String(80))
''',
    "api/app/models/line.py": '''import enum

from app.models.base import Base


class Status(str, enum.Enum):
    open = "open"


class Line(Base):
    __tablename__ = "lines"
''',
    "api/app/schemas.py": '''from pydantic import BaseModel


class OrderIn(BaseModel):
    title: str


class OrderOut(BaseModel):
    id: int
    title: str
''',
    "api/app/services/orders.py": '''from app.models import Order
from app.schemas import OrderIn


def create_order(db, data: OrderIn, notify: bool = False):
    db.add(Order(title=data.title))
''',
    "api/app/services/report.py": '''from dataclasses import dataclass

from app.models import Order
from app.services.orders import create_order


@dataclass
class ReportRow:
    total: int
    label: str = ""


class Summary:
    """Real logic next to a shape: stays a building."""

    def total(self):
        return 1


def build_report(db, limit: int = 10):
    return create_order(db, None)
''',
    # frontend: shared table component used from two features, types in a data-only file
    "ui/src/types/order.ts": '''export interface OrderRow {
  id: number
  title?: string
}

export type OrderStatus = "open" | "closed"
''',
    "ui/src/types/index.ts": 'export * from "./order"\n',
    "ui/src/components/table/Table.tsx": '''import type { OrderRow } from "../../types"

interface TableProps {
  rows: OrderRow[]
  onSelect?: (row: OrderRow) => void
  dense: boolean
}

export function Table({ rows, onSelect, dense }: TableProps) {
  return <table>{rows.length}</table>
}

export const TABLE_SIZES = [10, 20]
''',
    "ui/src/components/table/cell.tsx": "export function Cell() {\n  return <td/>\n}\n",
    "ui/src/components/filter/Filter.tsx": '''import type { FilterProps } from "./props"

export default function Filter(props: FilterProps) {
  return <form/>
}
''',
    "ui/src/components/filter/props.ts": "export interface FilterProps {\n  query: string\n  limit?: number\n}\n",
    "ui/src/features/orders/OrderList.tsx": '''import { Table } from "../../components/table/Table"
import Filter from "../../components/filter/Filter"
import type { OrderRow } from "../../types/order"

export function OrderList({ rows }: { rows: OrderRow[] }) {
  return <div><Filter /><Table rows={rows} dense /></div>
}
''',
    "ui/src/features/orders/page.tsx": '''import { OrderList } from "./OrderList"

export default function OrdersPage() {
  return <OrderList rows={[]} />
}
''',
    "ui/src/features/archive/ArchiveList.tsx": '''import { Table } from "../../components/table/Table"
import { OrderRow } from "../../types"

export function ArchiveList({ rows }: { rows: OrderRow[] }) {
  return <Table rows={rows} dense={false} />
}
''',
    "ui/src/features/archive/page.tsx": '''import { ArchiveList } from "./ArchiveList"

export default function ArchivePage() {
  return <ArchiveList rows={[]} />
}
''',
}

SCENARIO = {
    "pr": {"id": "cargo", "title": "Zmiana kształtu", "changes": [
        {"path": "ui/src/types/order.ts", "status": "modified"},
        {"path": "api/app/services/report.py", "status": "modified"},
        {"path": "ui/src/features/orders/OrderList.tsx", "status": "modified"}]},
    "events": [
        {"id": "t1", "severity": "warn", "title": "Pole bez typu", "file": "ui/src/types/order.ts", "line": 3},
        {"id": "t2", "severity": "info", "title": "Nazwa", "file": "api/app/services/report.py"},
    ],
}


class ShapesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        repo = root / "repo"
        repo.mkdir()
        git(repo, "init", "-q", "-b", "main")
        commit(repo, "initial", FILES)
        (root / "scenarios" / "k").mkdir(parents=True)
        (root / "scenarios" / "k" / "cargo.json").write_text(json.dumps(SCENARIO), encoding="utf-8")
        cls.conf = cfg.parse({"server": {"state_db": str(root / "s.db"), "scenarios": str(root / "scenarios")},
                              "project": [{"key": "k", "name": "K", "repo": str(repo), "ref": "main", "components": [
                                  {"name": "api", "role": "backend", "path": "api", "stack": "python"},
                                  {"name": "ui", "role": "frontend", "path": "ui/src", "stack": "node-web"}]}]},
                             app_root=root)
        cls.store = Store(cls.conf.state_db)
        cls.worlds = WorldService(cls.store)
        cls.built = cls.worlds.get(cls.conf.projects[0])[0]
        cls.w = cls.built.world
        cls.by = {b["path"]: b for b in cls.w["buildings"]}
        cls.shapes = {(s["file"], s["name"]): s for s in cls.w["shapes"]}

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def shape(self, file, name):
        return self.shapes[(file, name)]

    def test_data_only_files_are_shapes_not_buildings(self):
        for path in ("api/app/models/__init__.py", "api/app/models/base.py", "api/app/models/order.py",
                     "api/app/models/line.py", "api/app/schemas.py", "ui/src/types/order.ts",
                     "ui/src/types/index.ts", "ui/src/components/filter/props.ts"):
            self.assertNotIn(path, self.by, path)
        self.assertEqual(self.shape("api/app/models/order.py", "Order")["kind"], "entity")
        self.assertEqual(self.shape("api/app/schemas.py", "OrderIn")["kind"], "schema")
        self.assertEqual(self.shape("ui/src/types/order.ts", "OrderRow")["kind"], "type")
        self.assertEqual(self.shape("ui/src/types/order.ts", "OrderStatus")["fields"], [])
        f = {x["name"]: x for x in self.shape("api/app/models/order.py", "Order")["fields"]}
        self.assertEqual((f["id"]["pk"], f["id"]["fk"]), (True, None))
        self.assertEqual(set(f["id"]), {"name", "type", "optional", "pk", "fk"})
        self.assertNotIn("models", {a["name"] for a in self.w["areas"]})
        self.assertEqual(self.w["stats"]["shapes"], len(self.w["shapes"]))
        self.assertEqual(self.w["stats"]["entities"], 2)
        for key in ("entities", "schemas", "districts"):
            self.assertNotIn(key, self.w)
        # a file with a shape and real logic stays a building, and its shape is still cargo
        self.assertIn("api/app/services/report.py", self.by)
        self.assertEqual(self.by["api/app/services/report.py"]["kind"], "service")
        row = self.shape("api/app/services/report.py", "ReportRow")
        self.assertEqual((row["kind"], [f["name"] for f in row["fields"]]), ("schema", ["total", "label"]))
        self.assertEqual(row["users"], [self.by["api/app/services/report.py"]["id"]])

    def test_imports_of_data_only_files_make_users_not_roads(self):
        ids = {b["id"]: p for p, b in self.by.items()}
        for r in self.w["roads"]:
            self.assertIn(r["from"], ids)
            self.assertIn(r["to"], ids)
        row = self.shape("ui/src/types/order.ts", "OrderRow")
        users = {ids[u] for u in row["users"]}
        # named import, import through the barrel, and the shared table that types its props with it
        self.assertEqual(users, {"ui/src/features/orders/OrderList.tsx", "ui/src/features/archive/ArchiveList.tsx",
                                 "ui/src/components/table/Table.tsx"})
        order = self.shape("api/app/models/order.py", "Order")
        self.assertEqual([ids[u] for u in order["writers"]], ["api/app/services/orders.py"])
        self.assertEqual([ids[u] for u in order["readers"]], ["api/app/services/report.py"])
        self.assertEqual({ids[u] for u in order["users"]}, {"api/app/services/orders.py", "api/app/services/report.py"})
        self.assertEqual(self.shape("api/app/models/line.py", "Line")["users"], [])   # not imported by name

    def test_road_cargo(self):
        ids = {b["id"]: p for p, b in self.by.items()}
        roads = {(ids[r["from"]], ids[r["to"]]): r for r in self.w["roads"]}
        row = self.shape("ui/src/types/order.ts", "OrderRow")["id"]
        self.assertEqual(roads[("ui/src/features/orders/OrderList.tsx", "ui/src/components/table/Table.tsx")]["cargo"],
                         [row])
        self.assertEqual(roads[("ui/src/features/orders/page.tsx", "ui/src/features/orders/OrderList.tsx")]["cargo"],
                         [])
        r = roads[("api/app/services/report.py", "api/app/services/orders.py")]
        self.assertEqual(r["cargo"], [self.shape("api/app/models/order.py", "Order")["id"]])
        self.assertEqual(r["scope"], "area")

    def test_shared_building_used_by_two_areas(self):
        areas = {a["path"]: a["id"] for a in self.w["areas"]}
        table = self.by["ui/src/components/table/Table.tsx"]
        self.assertEqual(sorted(table["usedBy"]), sorted([areas["ui/src/features/orders"],
                                                          areas["ui/src/features/archive"]]))
        self.assertTrue(table["shared"])
        self.assertEqual(sum(1 for b in self.w["buildings"] if b["path"].endswith("/Table.tsx")), 1)
        filt = self.by["ui/src/components/filter/Filter.tsx"]
        self.assertEqual((filt["usedBy"], filt["shared"]), ([areas["ui/src/features/orders"]], False))
        self.assertEqual(self.by["ui/src/features/orders/page.tsx"]["usedBy"], [])

    def test_prefab_exports_and_props(self):
        d = self.built.details[self.by["ui/src/components/table/Table.tsx"]["id"]]
        self.assertEqual([(e["name"], e["kind"]) for e in d["exports"]], [("Table", "component"),
                                                                          ("TABLE_SIZES", "const")])
        self.assertEqual(d["props"], [{"name": "rows", "type": "OrderRow[]", "optional": False},
                                      {"name": "onSelect", "type": "(row: OrderRow) => void", "optional": True},
                                      {"name": "dense", "type": "boolean", "optional": False}])
        # the shapes a file references, defined in it or imported (here the row type of its props)
        self.assertEqual(d["shapes"], [self.shape("ui/src/types/order.ts", "OrderRow")["id"]])
        # props typed by an interface in a data-only file: resolved from the shape
        d = self.built.details[self.by["ui/src/components/filter/Filter.tsx"]["id"]]
        self.assertEqual(d["props"], [{"name": "query", "type": "string", "optional": False},
                                      {"name": "limit", "type": "number", "optional": True}])
        self.assertEqual(d["exports"][0]["kind"], "component")
        # inline props type
        d = self.built.details[self.by["ui/src/features/orders/OrderList.tsx"]["id"]]
        self.assertEqual(d["props"], [{"name": "rows", "type": "OrderRow[]", "optional": False}])
        # python: parameters of the main exported function; a shape class is exported as a type
        d = self.built.details[self.by["api/app/services/orders.py"]["id"]]
        self.assertEqual(d["props"], [{"name": "db", "type": "?", "optional": False},
                                      {"name": "data", "type": "OrderIn", "optional": False},
                                      {"name": "notify", "type": "bool", "optional": True}])
        self.assertEqual(d["exports"], [{"name": "create_order", "kind": "function", "line": 5}])
        d = self.built.details[self.by["api/app/services/report.py"]["id"]]
        self.assertEqual({e["name"]: e["kind"] for e in d["exports"]},
                         {"ReportRow": "type", "Summary": "class", "build_report": "function"})
        self.assertEqual(d["shapes"], sorted([self.shape("api/app/services/report.py", "ReportRow")["id"],
                                              self.shape("api/app/models/order.py", "Order")["id"]]))
        d = self.built.details[self.by["ui/src/components/table/cell.tsx"]["id"]]
        self.assertEqual((d["exports"], d["props"]), ([{"name": "Cell", "kind": "component", "line": 1}], []))

    def test_shape_ids_in_a_turn(self):
        turns = TurnService(self.conf, self.store, self.worlds, None)
        t = turns.turn(self.conf.projects[0], "s-cargo")
        changes = {c["path"]: c for s in t["steps"] for c in s["changes"]}
        data = changes["ui/src/types/order.ts"]
        self.assertIsNone(data["buildingId"])
        self.assertEqual(sorted(data["shapeIds"]), sorted([self.shape("ui/src/types/order.ts", "OrderRow")["id"],
                                                           self.shape("ui/src/types/order.ts", "OrderStatus")["id"]]))
        data_step = next(s for s in t["steps"] if s["layer"] == "data")
        self.assertIn("ui/src/types/order.ts", [c["path"] for c in data_step["changes"]])
        self.assertEqual(changes["ui/src/features/orders/OrderList.tsx"]["shapeIds"], [])
        self.assertEqual(changes["api/app/services/report.py"]["buildingId"], self.by["api/app/services/report.py"]["id"])
        ev = {e["id"]: e for e in t["events"]}
        self.assertIsNone(ev["s-t1"]["buildingId"])
        self.assertEqual(ev["s-t1"]["cityId"], "c-ui")
        self.assertEqual(len(ev["s-t1"]["shapeIds"]), 2)
        self.assertEqual(ev["s-t2"]["shapeIds"], [self.shape("api/app/services/report.py", "ReportRow")["id"]])
        self.assertEqual(changes["api/app/services/report.py"]["shapeIds"], ev["s-t2"]["shapeIds"])


class NonBuildingSmellTest(unittest.TestCase):
    def test_smells_in_data_only_files_have_no_buildings(self):
        with TempDir() as root:
            repo = root / "repo"
            repo.mkdir()
            git(repo, "init", "-q", "-b", "main")
            body = "".join(f"  f{i}: number\n" for i in range(420))
            commit(repo, "initial", {"ui/src/types/big.ts": "export interface Big {\n" + body + "}\n",
                                     "ui/src/a.ts": "import { Big } from './types/big'\nexport const a = (b: Big) => b\n"})
            conf = cfg.parse({"server": {"state_db": str(root / "s.db")}, "project": [{
                "key": "k", "name": "K", "repo": str(repo), "ref": "main",
                "components": [{"name": "ui", "role": "frontend", "path": "ui/src", "stack": "node-web"}]}]},
                app_root=root)
            store = Store(conf.state_db)
            w = WorldService(store).get(conf.projects[0])[0].world
            store.close()
            size = [s for s in w["smells"] if s["kind"] == "size"]
            self.assertEqual([(s["file"], s["buildingIds"]) for s in size], [("ui/src/types/big.ts", [])])
            self.assertEqual([b["path"] for b in w["buildings"]], ["ui/src/a.ts"])


if __name__ == "__main__":
    unittest.main()
