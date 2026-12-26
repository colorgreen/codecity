import unittest

from codecity import config as cfg
from codecity.store import Store
from codecity.world import WorldService

from fixtures import TempDir, commit, git

FILES = {
    # backend
    "backend/app/__init__.py": "",
    "backend/app/main.py": "from fastapi import FastAPI\n\napp = FastAPI()\n",
    "backend/app/api/orders.py": '''from fastapi import APIRouter

router = APIRouter(prefix="/api/orders")


@router.get("")
def list_orders():
    return []
''',
    "backend/app/models/order.py": '''from sqlalchemy import Integer
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
''',
    "backend/app/shapes.py": '''from pydantic import BaseModel


class OrderIn(BaseModel):
    name: str


class OrderOut(BaseModel):
    id: int
''',
    "backend/app/models/ledger.py": '''from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


class Entry(Base):
    __tablename__ = "entries"


def balance(db, account=None):
    q = db.query(Entry)
    if account is not None:
        q = q.filter(Entry.account == account)
    total = 0
    for row in q.all():
        total += row.amount
    return total
''',
    "backend/app/services/order_service.py": "def total(items):\n    return sum(items)\n",
    "backend/app/repositories/order_repo.py": "def find(db, i):\n    return db.get(i)\n",
    "backend/app/billing_gateway.py": "import requests\n\n\ndef charge(x):\n    return requests.post('u', json=x)\n",
    "backend/app/jobs/cleanup.py": "def run():\n    return 1\n",
    "backend/app/auth.py": "def check(user):\n    return bool(user)\n",
    "backend/app/config.py": "LIMIT = 3\n",
    "backend/app/helpers.py": "def slug(s):\n    return s.lower()\n",
    "backend/app/Report.java": "class Report {\n  int x() { return 1; }\n}\n",
    "backend/app/OrderController.java": "class OrderController {\n  int x() { return 1; }\n}\n",
    "backend/app/OrderService.java": "class OrderService {\n  int x() { return 1; }\n}\n",
    "backend/app/OrderRepository.cs": "class OrderRepository {\n  int X() { return 1; }\n}\n",
    # frontend
    "frontend/src/main.tsx": "import { createRoot } from 'react-dom/client'\ncreateRoot(document.body)\n",
    "frontend/src/pages/OrdersPage.tsx": "export function OrdersPage() {\n  return <div>x</div>\n}\n",
    "frontend/src/components/Button.tsx": "export function Button() {\n  return <button>x</button>\n}\n",
    "frontend/src/components/tax-settings.tsx": "export function TaxSettings() {\n  return <b>x</b>\n}\n",
    "frontend/src/layouts/AppShell.tsx": "export function AppShell() {\n  return <main>x</main>\n}\n",
    "frontend/src/hooks/useOrders.ts": "export function useOrders() {\n  return []\n}\n",
    "frontend/src/state/cart.ts": "import { createSlice } from '@reduxjs/toolkit'\nexport const cart = createSlice({})\n",
    "frontend/src/api.ts": "export function load() {\n  return fetch('/api/orders')\n}\n",
    "frontend/src/types.ts": "export interface Order {\n  id: number\n}\n",
    "frontend/src/shapes.ts": "export type Row = { id: number }\n",
    "frontend/src/types/money.ts": "export type Money = { amount: number }\nexport const ZERO = 0\n",
    "frontend/src/lib/format.ts": "export function fmt(x: number) {\n  return String(x)\n}\n",
    # ops
    "ops/deploy.sh": "echo hi\n",
}

EXPECTED = {
    "backend/app/__init__.py": "other",
    "backend/app/main.py": "entry",
    "backend/app/api/orders.py": "controller",
    "backend/app/models/ledger.py": "repository",
    "backend/app/services/order_service.py": "service",
    "backend/app/repositories/order_repo.py": "repository",
    "backend/app/billing_gateway.py": "integration",
    "backend/app/jobs/cleanup.py": "job",
    "backend/app/auth.py": "security",
    "backend/app/config.py": "config",
    "backend/app/helpers.py": "util",
    "backend/app/OrderController.java": "controller",
    "backend/app/OrderService.java": "service",
    "backend/app/OrderRepository.cs": "repository",
    "frontend/src/main.tsx": "entry",
    "frontend/src/pages/OrdersPage.tsx": "page",
    "frontend/src/components/Button.tsx": "component",
    "frontend/src/components/tax-settings.tsx": "component",
    "frontend/src/layouts/AppShell.tsx": "layout",
    "frontend/src/hooks/useOrders.ts": "hook",
    "frontend/src/state/cart.ts": "store",
    "frontend/src/api.ts": "client",
    "frontend/src/types/money.ts": "util",
    "frontend/src/lib/format.ts": "util",
    "ops/deploy.sh": "infra",
}


def make(root, roles=None):
    repo = root / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    commit(repo, "initial", FILES)
    proj = {"key": "k", "name": "K", "repo": str(repo), "ref": "main", "components": [
        {"name": "backend", "role": "backend", "path": "backend", "stack": "python"},
        {"name": "frontend", "role": "frontend", "path": "frontend/src", "stack": "node-web"},
        {"name": "ops", "role": "infra", "path": "ops", "stack": ""}]}
    if roles:
        proj["roles"] = roles
    return repo, cfg.parse({"server": {"state_db": str(root / "s.db")}, "project": [proj]}, app_root=root)


def kinds_of(conf):
    store = Store(conf.state_db)
    try:
        w = WorldService(store).get(conf.projects[0])[0].world
    finally:
        store.close()
    return w, {b["path"]: b for b in w["buildings"]}


class KindsTest(unittest.TestCase):
    def test_every_kind_and_valid_size(self):
        with TempDir() as root:
            _, conf = make(root)
            w, by = kinds_of(conf)
            for path, kind in EXPECTED.items():
                self.assertEqual(by[path]["kind"], kind, path)
            self.assertEqual(set(EXPECTED.values()), set(cfg.BUILDING_KINDS))
            self.assertEqual(len(cfg.BUILDING_KINDS), 17)
            for gone in ("model", "schema", "types"):
                self.assertNotIn(gone, cfg.BUILDING_KINDS)
            # data-only files are shapes, not buildings
            for path in ("backend/app/models/order.py", "backend/app/shapes.py", "frontend/src/types.ts",
                         "frontend/src/shapes.ts"):
                self.assertNotIn(path, by)
            kinds = {(s["file"], s["name"]): s["kind"] for s in w["shapes"]}
            self.assertEqual(kinds[("backend/app/models/order.py", "Order")], "entity")
            self.assertEqual(kinds[("backend/app/shapes.py", "OrderIn")], "schema")
            self.assertEqual(kinds[("frontend/src/types.ts", "Order")], "type")
            self.assertEqual(kinds[("frontend/src/types/money.ts", "Money")], "type")   # shapes of a building too
            for b in w["buildings"]:
                self.assertIn(b["kind"], cfg.BUILDING_KINDS)
                self.assertIn(b["size"], (1, 2, 3, 4))
                self.assertNotIn("h", b)
                self.assertEqual(b["size"], {2.5: 1, 3.5: 2, 4.5: 3, 5.5: 4}[b["w"]])

    def test_size_follows_footprint_classes(self):
        with TempDir() as root:
            repo, conf = make(root)
            store = Store(conf.state_db)
            commit(repo, "big", {"backend/app/big.py": "".join(f"def f{i}():\n    return {i}\n" for i in range(250))})
            w = WorldService(store).get(conf.projects[0])[0].world
            store.close()
            by = {b["path"]: b for b in w["buildings"]}
            self.assertEqual(by["backend/app/big.py"]["size"], 4)
            self.assertEqual(by["backend/app/auth.py"]["size"], 1)

    def test_roles_override_and_reclassification_moves_nothing(self):
        with TempDir() as root:
            _, conf = make(root)
            _, before = kinds_of(conf)
            roles = [{"match": ["backend/app/helpers.py", "frontend/src/pages/*"], "kind": "security"},
                     {"match": ["backend/app/*"], "kind": "job"}]
            _, conf2 = make_again(root, conf, roles)
            _, after = kinds_of(conf2)
            self.assertEqual(after["backend/app/helpers.py"]["kind"], "security")     # first rule wins
            self.assertEqual(after["frontend/src/pages/OrdersPage.tsx"]["kind"], "security")
            self.assertEqual(after["backend/app/config.py"]["kind"], "job")
            self.assertEqual(after["frontend/src/lib/format.ts"]["kind"], before["frontend/src/lib/format.ts"]["kind"])
            self.assertEqual(set(after), set(before))
            for path, b in before.items():
                self.assertEqual({k: after[path][k] for k in ("id", "x", "z", "w", "d", "areaId", "size")},
                                 {k: b[k] for k in ("id", "x", "z", "w", "d", "areaId", "size")}, path)

    def test_unknown_role_kind_is_a_config_error(self):
        with TempDir() as root:
            with self.assertRaises(cfg.ConfigError):
                make(root, roles=[{"match": ["x"], "kind": "castle"}])


def make_again(root, conf, roles):
    """Same repository and state DB, new config with `roles`."""
    proj = conf.projects[0]
    data = {"server": {"state_db": str(conf.state_db)}, "project": [{
        "key": proj.key, "name": proj.name, "repo": str(proj.repo), "ref": proj.ref, "roles": roles,
        "components": [{"name": c.name, "role": c.role, "path": c.path, "stack": c.stack} for c in proj.components]}]}
    return None, cfg.parse(data, app_root=root)


if __name__ == "__main__":
    unittest.main()
