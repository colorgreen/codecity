"""A file whose main content is shape definitions is data-only even with methods and small helpers."""
import unittest

from codecity import config as cfg
from codecity.store import Store
from codecity.world import WorldService

from fixtures import TempDir, commit, git

FILES = {
    "api/app/__init__.py": "",
    "api/app/db.py": "from sqlalchemy.orm import DeclarativeBase\n\n\nclass Base(DeclarativeBase):\n    pass\n",
    # ORM entity with methods, a property and __repr__: data-only
    "api/app/orm/__init__.py": "from app.orm.account import Account\n",
    "api/app/orm/account.py": '''import enum

from sqlalchemy import Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class Kind(str, enum.Enum):
    basic = "basic"
    pro = "pro"

    def label(self):
        return self.value.title()


class Account(Base):
    __tablename__ = "accounts"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(40))

    @property
    def display(self):
        return f"#{self.id} {self.name}"

    def rename(self, new):
        if not new:
            raise ValueError("empty")
        self.name = new.strip()

    def __repr__(self):
        return f"<Account {self.id}>"
''',
    # schema with a small validator helper: data-only
    "api/app/forms.py": '''from pydantic import BaseModel


def _clean(value):
    return value.strip()


class SignupIn(BaseModel):
    email: str
    name: str

    def normalized(self):
        return _clean(self.email).lower()
''',
    # service with one DTO and real logic: building
    "api/app/services/billing.py": '''from dataclasses import dataclass

from app.orm import Account


@dataclass
class Invoice:
    total: int


def charge(db, account_id, amount):
    acc = db.get(Account, account_id)
    if acc is None:
        raise KeyError(account_id)
    if amount <= 0:
        raise ValueError(amount)
    fee = amount // 50
    db.add(Invoice(amount + fee))
    db.commit()
    return amount + fee


def refund(db, account_id, amount):
    acc = db.get(Account, account_id)
    if acc is None:
        raise KeyError(account_id)
    db.add(Invoice(-amount))
    db.commit()
    return amount
''',
    # router with request schemas next to handlers: building
    "api/app/routes.py": '''from fastapi import APIRouter
from pydantic import BaseModel

from app.forms import SignupIn
from app.orm import Account

router = APIRouter()


class RenameIn(BaseModel):
    name: str


@router.post("/signup")
def signup(data: SignupIn):
    return {"email": data.normalized()}


@router.put("/accounts/{id}")
def rename(id: int, data: RenameIn):
    return Account(id=id, name=data.name)
''',
    # a directory with only data-only files
    "api/app/types/__init__.py": "",
    "api/app/types/one.py": "from pydantic import BaseModel\n\n\nclass One(BaseModel):\n    a: int\n",
    "api/app/types/two.py": "from pydantic import BaseModel\n\n\nclass Two(BaseModel):\n    b: int\n",
    "api/app/main.py": '''from fastapi import FastAPI

from app.routes import router
from app.types.one import One
from app.types.two import Two

app = FastAPI()
app.include_router(router)


def build():
    return One(a=1), Two(b=2)
''',
}


class DataOnlyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        repo = root / "repo"
        repo.mkdir()
        git(repo, "init", "-q", "-b", "main")
        commit(repo, "initial", FILES)
        conf = cfg.parse({"server": {"state_db": str(root / "s.db")},
                          "project": [{"key": "k", "name": "K", "repo": str(repo), "ref": "main", "components": [
                              {"name": "api", "role": "backend", "path": "api", "stack": "python"}]}]}, app_root=root)
        cls.store = Store(conf.state_db)
        cls.w = WorldService(cls.store).get(conf.projects[0])[0].world
        cls.by = {b["path"]: b for b in cls.w["buildings"]}
        cls.shapes = {s["name"]: s for s in cls.w["shapes"]}

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def test_orm_file_with_methods_is_data_only(self):
        self.assertNotIn("api/app/orm/account.py", self.by)
        self.assertEqual(self.shapes["Account"]["kind"], "entity")
        self.assertEqual([f["name"] for f in self.shapes["Account"]["fields"]], ["id", "name"])

    def test_schema_file_with_small_helper_is_data_only(self):
        self.assertNotIn("api/app/forms.py", self.by)
        self.assertEqual(self.shapes["SignupIn"]["kind"], "schema")

    def test_service_with_one_dto_stays_building(self):
        self.assertIn("api/app/services/billing.py", self.by)
        self.assertEqual(self.shapes["Invoice"]["kind"], "schema")

    def test_router_with_request_schemas_stays_building(self):
        self.assertIn("api/app/routes.py", self.by)
        self.assertEqual(self.shapes["RenameIn"]["kind"], "schema")

    def test_directory_of_data_only_files_has_no_area(self):
        paths = {a["path"] for a in self.w["areas"]}
        self.assertNotIn("api/app/types", paths)
        self.assertNotIn("api/app/orm", paths)
        for a in self.w["areas"]:
            self.assertTrue(a["buildings"], a["path"])
        self.assertNotIn("api/app/types/one.py", self.by)

    def test_imports_of_data_only_files_are_users_not_roads(self):
        ids = {b["id"]: p for p, b in self.by.items()}
        for r in self.w["roads"]:
            self.assertIn(r["from"], ids)
            self.assertIn(r["to"], ids)
        self.assertEqual({ids[u] for u in self.shapes["Account"]["users"]},
                         {"api/app/services/billing.py", "api/app/routes.py"})
        self.assertEqual({ids[u] for u in self.shapes["One"]["users"]} | {ids[u] for u in self.shapes["Two"]["users"]},
                         {"api/app/main.py"})
        self.assertEqual([ids[u] for u in self.shapes["SignupIn"]["users"]], ["api/app/routes.py"])


if __name__ == "__main__":
    unittest.main()
