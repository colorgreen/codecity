"""Abstractions (docs/contract.md, "Abstractions: interfaces, strategies, ports"): explicit interfaces, abstract
classes and protocols, strategy families dispatched through a registry, facades of estates; roles; the use and
implementation semantics of A -> B <- C; stable ids."""
import json
import unittest

from codecity import analyze_py, analyze_ts
from codecity.store import Store
from codecity.world import WorldService

from fixtures import TempDir, commit, git, make_config

FILES = {
    # an ABC with two strategies chosen through a registry dict
    "backend/app/__init__.py": "",
    "backend/app/caches/base.py": '''from abc import ABC, abstractmethod


class DepsCache(ABC):
    stack = ""

    @abstractmethod
    def spec(self, root):
        """The environment of a component."""

    @abstractmethod
    def runtime(self, local):
        """Interpreter or image."""

    def prune(self):
        return []
''',
    "backend/app/caches/venv.py": '''from app.caches.base import DepsCache


class VenvCache(DepsCache):
    stack = "python"

    def spec(self, root):
        return root + "/.venv"

    def runtime(self, local):
        return "py" if local else "image"
''',
    "backend/app/caches/node.py": '''from app.caches.base import DepsCache


class NodeCache(DepsCache):
    stack = "node"

    def spec(self, root):
        return root + "/node_modules"

    def runtime(self, local):
        return "node"
''',
    "backend/app/caches/__init__.py": '''from app.caches.base import DepsCache
from app.caches.node import NodeCache
from app.caches.venv import VenvCache

STRATEGIES: dict[str, DepsCache] = {s.stack: s for s in (VenvCache(), NodeCache())}


def for_stack(stack):
    return STRATEGIES.get(stack)
''',
    # a Protocol with structural implementations, used from another estate
    "backend/app/gh/reader.py": '''from typing import Protocol


class Reader(Protocol):
    def graphql(self, query: str) -> dict: ...

    def rest(self, path: str) -> dict: ...


class GhCli:
    def graphql(self, query):
        return {}

    def rest(self, path):
        return {}
''',
    "backend/app/gh/replay.py": '''class ReplayClient:
    def graphql(self, query):
        return {"q": query}

    def rest(self, path):
        return {"p": path}

    def extra(self):
        return 1
''',
    "backend/app/sync/pulls.py": '''from app.gh.reader import Reader


def pulls(gh: Reader):
    return gh.graphql("pulls")
''',
    "backend/app/sync/issues.py": '''from app.gh.reader import Reader


def issues(gh: Reader):
    return gh.rest("issues")
''',
    # sibling modules dispatched by a dynamic import (a plugin family without an interface)
    "backend/app/plugins/__init__.py": '''import importlib


def run_plugin(name, x):
    mod = importlib.import_module(f"{__name__}.{name}")
    return getattr(mod, "EXT")(x)
''',
    "backend/app/plugins/alpha.py": '''def handle(x):
    return x + 1


def describe():
    return "alpha"


EXT = handle
''',
    "backend/app/plugins/beta.py": '''def handle(x):
    return x * 2


def describe():
    return "beta"


EXT = handle
''',
    "backend/app/plugins/notes.py": '''def unrelated():
    return 0
''',
    # a sealed estate behind one facade
    "backend/app/billing/__init__.py": '''from app.billing.rates import rate
from app.billing.tax import tax


def total(x):
    return rate(x) + tax(x)
''',
    "backend/app/billing/rates.py": '''def rate(x):
    return x * 3
''',
    "backend/app/billing/tax.py": '''def tax(x):
    return x // 4
''',
    "backend/app/jobs/check.py": '''from app.billing import total
from app.caches import for_stack
from app.caches.base import DepsCache
from app.plugins import run_plugin


def check(stack) -> DepsCache:
    run_plugin("alpha", total(1))
    return for_stack(stack)
''',
    "backend/app/jobs/invoice.py": '''from app.billing import total


def invoice(x):
    return total(x)
''',
    # a data file with a NotImplementedError base; a private intermediate class
    "backend/app/hooks/base.py": '''from dataclasses import dataclass


@dataclass
class Event:
    name: str
    payload: str


@dataclass
class Result:
    ok: bool


class Hook:
    def fire(self, e):
        raise NotImplementedError
''',
    "backend/app/hooks/impl.py": '''from app.hooks.base import Hook


class _Remote(Hook):
    def url(self):
        return "x"


class MailHook(_Remote):
    def fire(self, e):
        return 1


class SmsHook(_Remote):
    def fire(self, e):
        return 2
''',
    # TS: an interface with a class and a typed object literal implementing it; an abstract class with one subclass
    "frontend/src/data/source.ts": '''export interface DataSource {
  mode: string
  world(key: string): Promise<string>
  projects: () => Promise<string[]>
}

export function label(s: DataSource): string {
  return s.mode
}
''',
    "frontend/src/data/http.ts": '''import type { DataSource } from './source'

export class HttpSource implements DataSource {
  mode = 'http'
  async world(key: string) { return key }
  projects = async () => []
}
''',
    "frontend/src/data/fixture.ts": '''import type { DataSource } from './source'

export const fixtureSource: DataSource = {
  mode: 'fixture',
  world: async (k: string) => k,
  projects: async () => ['demo'],
}
''',
    "frontend/src/app/app.ts": '''import type { DataSource } from '../data/source'
import { label } from '../data/source'

export class App {
  constructor(public source: DataSource) {}
  name() { return label(this.source) }
}
''',
    "frontend/src/main.ts": '''import { App } from './app/app'
import { HttpSource } from './data/http'
import { fixtureSource } from './data/fixture'

export const app = new App(location.search ? fixtureSource : new HttpSource())
''',
    "frontend/src/scene/layer.ts": '''export abstract class Layer {
  abstract build(): void
  dispose() { return 0 }
}
''',
    "frontend/src/scene/walls.ts": '''import { Layer } from './layer'

export class WallLayer extends Layer {
  build() { return }
}
''',
    # TS: sibling modules in a registry of namespace imports; a barrel most outside imports go through
    "frontend/src/exporters/csv.ts": '''export function render(rows: string[]) { return rows.join(',') }
export function mime() { return 'text/csv' }
''',
    "frontend/src/exporters/json.ts": '''export function render(rows: string[]) { return JSON.stringify(rows) }
export function mime() { return 'application/json' }
export function pretty() { return true }
''',
    "frontend/src/exporters/registry.ts": '''import * as csv from './csv'
import * as json from './json'

export const EXPORTERS = { csv, json }

export function exporter(kind: 'csv' | 'json') { return EXPORTERS[kind] }
''',
    "frontend/src/widgets/index.ts": '''export * from './Badge'
export * from './Card'
''',
    "frontend/src/widgets/Badge.tsx": '''export function Badge() { return <b /> }
''',
    "frontend/src/widgets/Card.tsx": '''export function Card() { return <div /> }
''',
    "frontend/src/pages/Home.tsx": '''import { Badge, Card } from '../widgets'
import { exporter } from '../exporters/registry'

export function Home() { exporter('csv'); return <Card><Badge /></Card> }
''',
    "frontend/src/pages/About.tsx": '''import { Card } from '../widgets'
import { Badge } from '../widgets/Badge'

export function About() { return <Card><Badge /></Card> }
''',
    "frontend/src/pages/Help.tsx": '''import { Card } from '../widgets'

export function Help() { return <Card /> }
''',
    "frontend/src/scene/stage.ts": '''import { WallLayer } from './walls'
import { Layer } from './layer'

export function stage(): Layer[] { return [new WallLayer()] }
''',
}


class AnalyzerFactsTest(unittest.TestCase):
    def test_python_class_facts(self):
        r = analyze_py.analyze(FILES["backend/app/caches/base.py"], "base.py")
        c = r["classes"][0]
        self.assertEqual(c["abstract"], ["spec", "runtime"])
        self.assertEqual(c["methods"], ["spec", "runtime", "prune"])
        r = analyze_py.analyze(FILES["backend/app/caches/__init__.py"], "__init__.py")
        self.assertEqual(r["registries"], [{"var": "STRATEGIES", "line": 5, "names": ["VenvCache", "NodeCache"]}])
        r = analyze_py.analyze(FILES["backend/app/plugins/__init__.py"], "__init__.py")
        self.assertEqual(r["dyn_imports"], [{"prefix": "{__name__}.", "line": 5}])
        self.assertEqual(r["getattrs"], ["EXT"])

    def test_python_not_implemented_and_typed(self):
        r = analyze_py.analyze('''class Base:
    def go(self):
        """Doc."""
        raise NotImplementedError


ENGINE: Base = Impl()
''', "x.py")
        self.assertEqual(r["classes"][0]["notimpl"], ["go"])
        self.assertEqual(r["typed"], [{"var": "ENGINE", "type": "Base", "cls": "Impl", "line": 7}])

    def test_ts_facts(self):
        a = analyze_ts.analyze(FILES["frontend/src/data/source.ts"], "source.ts")["abstr"]
        self.assertEqual(a["interfaces"][0]["methods"], ["world", "projects"])
        self.assertEqual(a["interfaces"][0]["members"], 3)
        a = analyze_ts.analyze(FILES["frontend/src/data/http.ts"], "http.ts")["abstr"]
        self.assertEqual(a["classes"][0]["implements"], ["DataSource"])
        self.assertEqual(a["classes"][0]["methods"], ["world", "projects"])
        a = analyze_ts.analyze(FILES["frontend/src/data/fixture.ts"], "fixture.ts")["abstr"]
        self.assertEqual(a["typed"], [{"var": "fixtureSource", "type": "DataSource", "line": 3}])
        a = analyze_ts.analyze('import * as fx from "./fx"\nconst x = { a: 1 } satisfies Foo\n'
                               'export const REG = { one: One, two: new Two() }\n', "r.ts")
        self.assertIn({"var": "x", "type": "Foo", "line": 2}, a["abstr"]["typed"])
        self.assertEqual(a["abstr"]["registries"], [{"var": "REG", "line": 3, "names": ["One", "Two"]}])
        self.assertEqual(a["imports"][0].get("alias"), "fx")
        a = analyze_ts.analyze(FILES["frontend/src/scene/layer.ts"], "layer.ts")["abstr"]
        self.assertTrue(a["classes"][0]["abstract"])
        self.assertEqual(a["classes"][0]["abstractMethods"], ["build"])

    def test_props_interface_without_implementation_is_no_abstraction_fact(self):
        a = analyze_ts.analyze('interface P { label: string; onClick: () => void }\nexport const C = (p: P) => p\n',
                               "c.tsx")["abstr"]
        self.assertEqual(a["interfaces"][0]["methods"], ["onClick"])
        self.assertEqual(a["classes"], [])
        self.assertEqual(a["typed"], [])


class AbstractionsWorldTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls.root = cls._tmp.__enter__()
        repo = cls.repo = root / "repo"
        repo.mkdir()
        git(repo, "init", "-q", "-b", "main")
        commit(repo, "initial", FILES)
        cls.conf = make_config(root, repo)
        cls.project = cls.conf.projects[0]
        cls.store = Store(cls.conf.state_db)
        cls.worlds = WorldService(cls.store)
        built, _, _ = cls.worlds.get(cls.project)
        cls.w = json.loads(built.raw)
        cls.by_path = {b["path"]: b for b in cls.w["buildings"]}
        cls.ab = {(a["kind"], a["name"]): a for a in cls.w["abstractions"]}

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls._tmp.__exit__(None, None, None)

    def bid(self, path):
        return self.by_path[path]["id"]

    def impl(self, a):
        return {(i["path"], i["name"], i["structural"]) for i in a["implementations"]}

    def test_shape_of_every_abstraction(self):
        keys = {"id", "name", "kind", "role", "buildingId", "path", "line", "methods", "implementations", "users",
                "registryBuildingId"}
        for a in self.w["abstractions"]:
            self.assertEqual(set(a), keys, a["name"])
            self.assertIn(a["kind"], ("interface", "abstract", "protocol", "family", "facade"))
            self.assertIn(a["role"], ("port", "strategy", "base"))
            self.assertTrue(a["id"].startswith("ab-"))
            for i in a["implementations"]:
                self.assertEqual(set(i), {"buildingId", "name", "path", "structural"})
        ids = [a["id"] for a in self.w["abstractions"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_abc_with_registry_is_a_strategy(self):
        a = self.ab[("abstract", "DepsCache")]
        self.assertEqual(a["role"], "strategy")
        self.assertEqual(a["buildingId"], self.bid("backend/app/caches/base.py"))
        self.assertEqual(a["methods"], ["spec", "runtime"])
        self.assertEqual(self.impl(a), {("backend/app/caches/venv.py", "VenvCache", False),
                                        ("backend/app/caches/node.py", "NodeCache", False)})
        self.assertEqual(a["registryBuildingId"], self.bid("backend/app/caches/__init__.py"))
        self.assertIn(self.bid("backend/app/jobs/check.py"), a["users"])
        # implementations are never users
        self.assertNotIn(self.bid("backend/app/caches/venv.py"), a["users"])

    def test_protocol_structural_and_port(self):
        a = self.ab[("protocol", "Reader")]
        self.assertEqual(self.impl(a), {("backend/app/gh/reader.py", "GhCli", True),
                                        ("backend/app/gh/replay.py", "ReplayClient", True)})
        self.assertEqual(set(a["users"]), {self.bid("backend/app/sync/pulls.py"), self.bid("backend/app/sync/issues.py")})
        self.assertEqual(a["role"], "port")

    def test_module_family_through_dynamic_import(self):
        a = self.ab[("family", "plugins")]
        self.assertEqual(a["role"], "strategy")
        self.assertEqual(a["buildingId"], self.bid("backend/app/plugins/__init__.py"))
        self.assertEqual(a["registryBuildingId"], a["buildingId"])
        self.assertEqual({i["name"] for i in a["implementations"]}, {"alpha", "beta"})
        self.assertEqual(a["methods"], ["EXT", "describe", "handle"])
        self.assertIn(self.bid("backend/app/jobs/check.py"), a["users"])

    def test_facade_of_a_sealed_estate(self):
        a = self.ab[("facade", "billing")]
        self.assertEqual(a["role"], "port")
        self.assertEqual(a["buildingId"], self.bid("backend/app/billing/__init__.py"))
        self.assertEqual({i["path"] for i in a["implementations"]}, {"backend/app/billing/rates.py",
                                                                     "backend/app/billing/tax.py"})
        self.assertEqual(set(a["users"]), {self.bid("backend/app/jobs/check.py"), self.bid("backend/app/jobs/invoice.py")})
        self.assertEqual(a["methods"], ["total"])
        area = next(x for x in self.w["areas"] if x["path"] == "backend/app/billing")
        self.assertTrue(area["boundary"]["sealed"])

    def test_ts_interface_class_and_typed_literal(self):
        a = self.ab[("interface", "DataSource")]
        self.assertEqual(a["methods"], ["world", "projects"])
        self.assertEqual(self.impl(a), {("frontend/src/data/http.ts", "HttpSource", False),
                                        ("frontend/src/data/fixture.ts", "fixtureSource", False)})
        self.assertEqual(a["users"], [self.bid("frontend/src/app/app.ts")])
        self.assertEqual(a["role"], "strategy")

    def test_abstract_class_with_one_subclass_is_a_base(self):
        a = self.ab[("abstract", "Layer")]
        self.assertEqual(a["role"], "base")
        self.assertEqual(self.impl(a), {("frontend/src/scene/walls.ts", "WallLayer", False)})
        self.assertEqual(a["users"], [self.bid("frontend/src/scene/stage.ts")])

    def test_use_and_implementation_arrows(self):
        """A (app.ts) uses B (source.ts): a road A -> B. C (http.ts) implements B: a road C -> B. No road C -> A."""
        roads = {(r["from"], r["to"]) for r in self.w["roads"]}
        a, b, c = self.bid("frontend/src/app/app.ts"), self.bid("frontend/src/data/source.ts"), \
            self.bid("frontend/src/data/http.ts")
        self.assertIn((a, b), roads)
        self.assertIn((c, b), roads)
        self.assertNotIn((c, a), roads)
        self.assertNotIn((a, c), roads)
        ds = self.ab[("interface", "DataSource")]
        self.assertNotIn(c, ds["users"])
        self.assertIn(c, {i["buildingId"] for i in ds["implementations"]})

    def test_contract_file_stays_a_building(self):
        """A Python file of data classes plus an interface is a building (the interface is a contract)."""
        self.assertIn("backend/app/hooks/base.py", self.by_path)
        a = self.ab[("abstract", "Hook")]
        self.assertEqual(a["buildingId"], self.bid("backend/app/hooks/base.py"))
        self.assertEqual(a["methods"], ["fire"])
        # the private step between the base and the leaves is no implementation
        self.assertEqual({i["name"] for i in a["implementations"]}, {"MailHook", "SmsHook"})

    def test_ts_module_family_through_a_registry_object(self):
        a = self.ab[("family", "EXPORTERS")]
        self.assertEqual(a["role"], "strategy")
        self.assertEqual(a["buildingId"], self.bid("frontend/src/exporters/registry.ts"))
        self.assertEqual({i["name"] for i in a["implementations"]}, {"csv", "json"})
        self.assertEqual(a["methods"], ["mime", "render"])
        self.assertEqual(a["users"], [self.bid("frontend/src/pages/Home.tsx")])

    def test_barrel_facade_of_an_open_estate(self):
        area = next(x for x in self.w["areas"] if x["path"] == "frontend/src/widgets")
        self.assertFalse(area["boundary"]["sealed"])        # About imports Badge directly: two entrances
        a = self.ab[("facade", "widgets")]
        self.assertEqual(a["buildingId"], self.bid("frontend/src/widgets/index.ts"))
        self.assertEqual(a["role"], "port")
        self.assertEqual(a["methods"], ["Badge", "Card"])
        self.assertEqual(len(a["users"]), 3)
        # an estate whose package file carries only half of the outside imports has no facade
        self.assertNotIn(("facade", "caches"), self.ab)

    def test_no_false_abstractions(self):
        names = {a["name"] for a in self.w["abstractions"]}
        # plain modules, a module outside the family, a class without subclasses
        for n in ("notes", "App", "HttpSource", "GhCli", "rates"):
            self.assertNotIn(n, names)

    def test_ids_stable_after_an_unrelated_commit(self):
        before = {a["id"]: (a["kind"], a["name"]) for a in self.w["abstractions"]}
        commit(self.repo, "more", {"backend/app/extra.py": "def extra():\n    return 1\n"})
        built, _, _ = self.worlds.get(self.project, force=True)
        after = {a["id"]: (a["kind"], a["name"]) for a in json.loads(built.raw)["abstractions"]}
        self.assertEqual(before, after)


if __name__ == "__main__":
    unittest.main()
