"""Use cases: business processes traced from code (docs/contract.md, "Use cases"), on a synthetic repo."""
import gzip
import json
import threading
import unittest
import urllib.error
import urllib.request

from codecity import flowfacts
from codecity.server import App, make_server

from fixtures import TempDir, commit, git, make_config

CHAIN = "".join(f"def f{i}():\n    return f{i + 1}()\n\n\n" for i in range(16)) + "def f16():\n    return 0\n"

FILES = {
    "backend/app/__init__.py": "",
    "backend/app/main.py": '''from fastapi import FastAPI

from app.api import orders

app = FastAPI()
app.include_router(orders.router, prefix="/api")
''',
    "backend/app/api/__init__.py": "",
    "backend/app/api/orders.py": '''from fastapi import APIRouter
from sqlalchemy.orm import Session

from app.services import order_service as svc

router = APIRouter(prefix="/orders")


@router.get("")
def list_orders(db: Session):
    return svc.list_orders(db)


@router.post("")
def create_order(body: dict, db: Session):
    return svc.place(db, body)
''',
    "backend/app/models.py": '''from sqlalchemy import Column, Integer
from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "orders"

    id = Column(Integer, primary_key=True)
''',
    "backend/app/services/__init__.py": "",
    "backend/app/services/order_service.py": '''from sqlalchemy.orm import Session

from app.models import Order


class OrderService:
    def __init__(self, db: Session):
        self.db = db

    def submit(self, body):
        if body:
            self._save(Order(**body))
        return body

    def _save(self, order):
        self.db.add(order)
        self.db.commit()


def list_orders(db: Session):
    return db.query(Order).all()


def place(db: Session, body):
    svc = OrderService(db)
    return svc.submit(body)


def expire_old(db: Session):
    for o in db.query(Order).all():
        db.delete(o)
    db.commit()
''',
    "backend/app/services/mailer.py": '''import requests


def send_all():
    requests.post("https://mail.example.invalid/send", json={})
''',
    "backend/app/services/a.py": '''from app.services import b


def fa():
    return b.fb()
''',
    "backend/app/services/b.py": '''from app.services import a


def fb():
    return a.fa()
''',
    "backend/app/services/chain.py": CHAIN,
    "backend/app/jobs.py": '''from apscheduler.schedulers.background import BackgroundScheduler

from app.services import order_service as svc

sched = BackgroundScheduler()


def nightly():
    svc.expire_old(None)


sched.add_job(nightly, "cron", hour=2)
''',
    "backend/app/worker.py": '''import threading

from app.services.mailer import send_all


def loop():
    while True:
        send_all()


def start():
    threading.Thread(target=loop, daemon=True).start()
''',
    "backend/app/cli.py": '''import argparse

from app.services import a, chain
from app.services import order_service as svc


def cmd_expire(args):
    svc.expire_old(None)


def cmd_cycle(args):
    a.fa()


def cmd_deep(args):
    chain.f0()


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers()
    s = sub.add_parser("expire")
    s.set_defaults(fn=cmd_expire)
    s = sub.add_parser("cycle")
    s.set_defaults(fn=cmd_cycle)
    s = sub.add_parser("deep")
    s.set_defaults(fn=cmd_deep)
    args = p.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
''',
    "frontend/src/main.tsx": '''import { createRoot } from "react-dom/client"
import { App } from "./App"

createRoot(document.getElementById("root")!).render(<App />)
''',
    "frontend/src/App.tsx": '''import { createBrowserRouter, RouterProvider } from "react-router-dom"
import { OrdersPage } from "./pages/OrdersPage"

const router = createBrowserRouter([
  { path: "/orders", element: <OrdersPage /> },
])

export function App() {
  return <RouterProvider router={router} />
}
''',
    "frontend/src/lib/api.ts": '''async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method, body: JSON.stringify(body) })
  return (await res.json()) as T
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
}
''',
    "frontend/src/pages/OrdersPage.tsx": '''import { useEffect } from "react"
import { api } from "../lib/api"

export function OrdersPage() {
  useEffect(() => {
    api.get("/orders")
  }, [])
  const save = () => api.post("/orders", { id: 1 })
  return <button onClick={save}>Złóż zamówienie</button>
}
''',
}


def by_name(ucs):
    return {u["name"]: u for u in ucs}


class UseCasesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls.root = cls._tmp.__enter__()
        repo = cls.repo = root / "repo"
        repo.mkdir()
        git(repo, "init", "-q", "-b", "main")
        commit(repo, "initial", FILES)
        cls.conf = make_config(root, repo)
        cls.app = App(cls.conf)
        cls.project = cls.conf.projects[0]
        cls.data = cls.app.usecases.get(cls.project)
        cls.ucs = by_name(cls.data["full"].values())

    @classmethod
    def tearDownClass(cls):
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def steps(self, name):
        return [(s["kind"], s["function"], s["cond"]) for s in self.ucs[name]["steps"]]

    def test_every_entry_kind(self):
        kinds = {u["kind"] for u in self.ucs.values()}
        self.assertEqual(kinds, {"screen", "action", "endpoint", "job", "worker", "cli"})
        self.assertEqual(sorted(self.ucs), sorted([
            "Otwarcie ekranu Orders", "„Złóż zamówienie” na ekranie Orders", "GET /api/orders", "POST /api/orders",
            "Zadanie nightly", "Wątek loop", "Polecenie cycle", "Polecenie deep", "Polecenie expire"]))

    def test_button_goes_through_api_to_the_database(self):
        u = self.ucs["„Złóż zamówienie” na ekranie Orders"]
        self.assertEqual(u["entry"]["path"], "frontend/src/pages/OrdersPage.tsx")
        self.assertEqual(self.steps(u["name"]), [("call", "OrdersPage", None), ("http", "create_order", None),
                                                 ("call", "place", None), ("write", "OrderService._save", "alt")])
        http = u["steps"][1]
        self.assertEqual(http["call"], "POST /api/orders")
        self.assertTrue(http["routeId"] and http["endpointId"])
        self.assertTrue(u["steps"][3]["resourceId"].startswith("res-"))
        self.assertEqual(u["resources"], [u["steps"][3]["resourceId"]])
        self.assertEqual(u["confidence"], "exact")
        self.assertFalse(u["truncated"])
        for s in u["steps"][1:]:
            self.assertGreaterEqual(len(s["points"]), 2, s)
            self.assertTrue(s["segments"], s)
        self.assertEqual([s["index"] for s in u["steps"]], [0, 1, 2, 3])
        self.assertGreaterEqual(len(u["buildings"]), 3)

    def test_screen_opening_reads_but_does_not_post(self):
        self.assertEqual(self.steps("Otwarcie ekranu Orders"), [
            ("call", "OrdersPage", None), ("http", "list_orders", None), ("call", "list_orders", None),
            ("read", "list_orders", None)])

    def test_endpoint_resolves_import_alias(self):
        # `from app.services import order_service as svc` then `svc.place(...)`
        self.assertEqual(self.steps("POST /api/orders"), [
            ("http", "create_order", None), ("call", "place", None), ("write", "OrderService._save", "alt")])

    def test_job_worker_and_cli(self):
        self.assertEqual(self.ucs["Zadanie nightly"]["steps"][0]["call"], "harmonogram: cron")
        self.assertEqual([k for k, _, _ in self.steps("Zadanie nightly")], ["call", "call", "read", "write"])
        self.assertEqual(self.steps("Wątek loop"), [
            ("call", "loop", None), ("call", "send_all", "loop"), ("external", "send_all", "loop")])
        self.assertEqual(self.ucs["Polecenie expire"]["entry"]["path"], "backend/app/cli.py")
        self.assertEqual([k for k, _, _ in self.steps("Polecenie expire")], ["call", "call", "read", "write"])

    def test_cycle_stops(self):
        self.assertEqual(self.steps("Polecenie cycle"), [
            ("call", "cmd_cycle", None), ("call", "fa", None), ("call", "fb", None)])
        self.assertEqual(self.ucs["Polecenie cycle"]["confidence"], "exact")

    def test_depth_limit(self):
        u = self.ucs["Polecenie deep"]
        self.assertTrue(u["truncated"])
        self.assertEqual(u["confidence"], "partial")
        self.assertEqual(len(u["steps"]), 2)

    def test_list_has_no_geometry(self):
        lst = json.loads(self.data["list"])
        self.assertEqual(len(lst), len(self.ucs))
        for u in lst:
            self.assertEqual(u["id"], self.data["full"][u["id"]]["id"])
            self.assertEqual(u["length"], len(self.data["full"][u["id"]]["steps"]))
            for s in u.get("steps", []):
                self.assertNotIn("points", s)
                self.assertNotIn("segments", s)
        self.assertEqual(json.loads(gzip.decompress(self.data["gz"])), lst)

    def test_ids_are_stable(self):
        ids = {u["name"]: u["id"] for u in self.ucs.values()}
        self.assertEqual(len(set(ids.values())), len(ids))
        commit(self.repo, "unrelated", {"README.md": "# zmiana\n"})
        try:
            again = self.app.usecases.get(self.project)
            self.assertIsNot(again, self.data)
            self.assertEqual({u["name"]: u["id"] for u in again["full"].values()}, ids)
        finally:
            git(self.repo, "reset", "-q", "--hard", "HEAD~1")

    def test_http(self):
        httpd = make_server(self.conf, "127.0.0.1", 0, self.app, quiet=True)
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        base = f"http://127.0.0.1:{httpd.server_address[1]}/api/projects/demo"

        def get(path, headers=None):
            try:
                with urllib.request.urlopen(urllib.request.Request(base + path, headers=headers or {})) as r:
                    raw = r.read()
                    if r.headers.get("Content-Encoding") == "gzip":
                        raw = gzip.decompress(raw)
                    return r.status, json.loads(raw), r.headers
            except urllib.error.HTTPError as e:
                with e:
                    return e.code, json.loads(e.read()), e.headers
        try:
            st, lst, h = get("/usecases", {"Accept-Encoding": "gzip"})
            self.assertEqual(st, 200)
            self.assertEqual(h.get("Content-Encoding"), "gzip")
            self.assertTrue(h.get("ETag"))
            uid = next(u["id"] for u in lst if u["kind"] == "action")
            st, u, _ = get(f"/usecases/{uid}")
            self.assertEqual((st, u["id"]), (200, uid))
            self.assertIn("points", u["steps"][1])
            st, err, _ = get("/usecases/uc-nope")
            self.assertEqual((st, err["error"]["code"]), (404, "unknown_usecase"))
            self.assertEqual(get("/../none/usecases")[0], 404)
        finally:
            httpd.shutdown()
            httpd.server_close()


class FlowFactsTest(unittest.TestCase):
    def test_python_conditions_and_spawns(self):
        f = flowfacts.py_facts('''import threading
from app import svc as s


def run(xs):
    try:
        s.a()
    except Exception:
        s.b()
    for x in xs:
        s.c(x)
    threading.Thread(target=run).start()
''')
        calls = {c["f"]: c for c in f["fns"]["run"]["calls"]}
        self.assertNotIn("c", calls["s.a"])          # a try body runs every time
        self.assertEqual(calls["s.b"].get("c"), "alt")
        self.assertEqual(calls["s.c"].get("c"), "loop")
        self.assertEqual(f["imports"]["s"][:2], ["app", "svc"])
        self.assertTrue(any(e["k"] == "worker" for e in f["entries"]))

    def test_ts_action_label_and_routes(self):
        f = flowfacts.ts_facts('''export function P() {
  const go = () => api.post("/x")
  return <form onSubmit={go}><input aria-label="Nazwa" /><button type="submit">Wyślij</button></form>
}
const routes = [{ path: "/p", element: <P /> }]
''')
        a = f["actions"][0]
        self.assertEqual((a["ev"], a["tag"], a["label"]), ("onSubmit", "form", "Wyślij"))
        self.assertEqual(f["screens"][0]["path"], "/p")
        self.assertIn("P.go", f["fns"])


if __name__ == "__main__":
    unittest.main()
