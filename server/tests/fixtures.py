"""Synthetic fixtures: a tiny git repo (FastAPI-like backend + TS frontend) and a Friday-like SQLite file."""
from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import tempfile
from pathlib import Path

from codecity import config as cfg

BACKEND = {
    "backend/app/__init__.py": "",
    "backend/app/main.py": '''from fastapi import FastAPI

from app.api import api_router

app = FastAPI(title="demo")
app.include_router(api_router)
''',
    "backend/app/database.py": '''def get_db():
    yield None
''',
    "backend/app/api/__init__.py": '''from fastapi import APIRouter

from app.api import items, users

api_router = APIRouter(prefix="/api")
api_router.include_router(items.router)
api_router.include_router(users.router, prefix="/people")
''',
    "backend/app/api/items.py": '''from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.database import get_db
from app.models import Item
from app.services import item_service

router = APIRouter(prefix="/items", tags=["items"])


class ItemIn(BaseModel):
    name: str
    price: Optional[float] = None


class ItemOut(BaseModel):
    id: int
    name: str


@router.get("", response_model=list[ItemOut])
def list_items(db=Depends(get_db)):
    return item_service.list_items(db)


@router.post("/{item_id}/tags", response_model=ItemOut)
def add_tag(item_id: int, body: ItemIn, db=Depends(get_db)):
    return item_service.tag(db, item_id, body.name)


@router.delete("/{item_id}")
def delete_item(item_id: int, db=Depends(get_db)):
    db.delete(db.get(Item, item_id))
''',
    "backend/app/api/users.py": '''from fastapi import APIRouter

router = APIRouter(tags=["users"])


@router.get("/{user_id}")
def get_user(user_id: int):
    return {"id": user_id}
''',
    "backend/app/admin_server.py": '''def get_stats(r):
    return 200, {}


def retry_job(job_id):
    return 202, {}


def build(R):
    add = R.add
    add("GET", "/api/admin/stats", get_stats)
    add("POST", "/api/admin/jobs/{id:int}/retry", lambda r: retry_job(r.params["id"]))
''',
    "backend/app/models/__init__.py": '''from app.models.item import Item
from app.models.user import User
''',
    "backend/app/models/base.py": '''from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass
''',
    "backend/app/models/item.py": '''from sqlalchemy import ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class Item(Base):
    __tablename__ = "items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
''',
    "backend/app/models/user.py": '''from sqlalchemy import Column, Integer, String

from app.models.base import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    email = Column(String, nullable=False)
''',
    "backend/app/services/__init__.py": "",
    "backend/app/services/item_service.py": '''from app.models import Item


def list_items(db):
    return db.query(Item).all()


def tag(db, item_id, name):
    return {"id": item_id, "name": name}


def classify(x, y, z):
    if x > 1:
        return 1
    if x > 2:
        return 2
    if y > 3 and z:
        return 3
    if y > 4 or z:
        return 4
    for i in range(x):
        if i == y:
            return 5
        elif i == z:
            return 6
    while x:
        x -= 1
        if x == 7:
            break
    return 0 if z else -1
''',
    "backend/app/services/a.py": '''from app.services import b


def fa():
    return b.fb()
''',
    "backend/app/services/b.py": '''from app.services import a


def fb():
    return a
''',
    "backend/tests/test_items.py": '''from app.services import item_service


def test_tag():
    assert item_service.tag(None, 1, "x")["id"] == 1
''',
    "backend/certs/server.pem": "-----BEGIN PRIVATE KEY-----\nnot a real key\n",
    ".env": "SECRET=do-not-read\n",
    "README.md": "# demo\n",
}

FRONTEND = {
    "frontend/src/main.tsx": '''import { createRoot } from "react-dom/client"
import { App } from "./App"

createRoot(document.getElementById("root")!).render(<App />)
''',
    "frontend/src/App.tsx": '''import { ItemsPage } from "./features/items/page"

export function App() {
  return <ItemsPage />
}
''',
    "frontend/src/lib/api.ts": '''// Thin client: every path is relative to /api
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method, body: JSON.stringify(body) })
  return (await res.json()) as T
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  delete: <T>(path: string) => request<T>("DELETE", path),
}
''',
    "frontend/src/core/hooks.ts": '''export function useApi<T>(path: string): T | null {
  return null
}

export function useAction<B>(path: string | ((b: B) => string), message: string, method = "POST") {
  return { path, message, method }
}
''',
    "frontend/src/features/items/api.ts": '''import { api } from "@/lib/api"

export interface ItemView {
  id: number
  name?: string
  tags: string[]
}

const base = (id: number) => `/items/${id}`

// api.get("/not/a/real/endpoint") inside a comment must be ignored
export function useItems() {
  return api.get<ItemView[]>("/items")
}

export function tagItem(id: number) {
  return api.post<ItemView>(`${base(id)}/tags`, { name: "x" })
}

export function removeItem(id: number) {
  return api.delete(`/items/${id}`)
}
''',
    "frontend/src/features/items/page.tsx": '''import { useItems, removeItem } from "./api"
import { useAction } from "../../core/hooks"

export function ItemsPage() {
  const items = useItems()
  const retry = useAction<{ id: number }>((b) => `/api/admin/jobs/${b.id}/retry`, "Ponowione")
  const navigate = (p: string) => p
  navigate("/items/3")
  return null
}
''',
    "frontend/src/features/users/page.tsx": '''import { useApi } from "../../core/hooks"

export type UserView = { id: number; email: string }

export function UserPage({ uid }: { uid: number }) {
  const q = useApi<UserView>(`/api/people/${uid}`)
  return q
}
''',
    "frontend/src/features/items/page.test.tsx": '''import { ItemsPage } from "./page"

test("renders", () => { ItemsPage() })
''',
}


def git(repo: Path, *args: str, env: dict | None = None) -> str:
    e = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid", GIT_COMMITTER_NAME="t",
             GIT_COMMITTER_EMAIL="t@example.invalid", GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_SYSTEM="/dev/null")
    if env:
        e.update(env)
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=e).stdout


def write_files(repo: Path, files: dict[str, str]) -> None:
    for rel, content in files.items():
        p = repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")


def commit(repo: Path, message: str, files: dict[str, str] | None = None, remove: list[str] | None = None) -> str:
    if files:
        write_files(repo, files)
    for rel in remove or []:
        git(repo, "rm", "-q", rel)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", message)
    return git(repo, "rev-parse", "HEAD").strip()


def make_repo(root: Path) -> Path:
    repo = root / "repo"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    commit(repo, "initial", {**BACKEND, **FRONTEND})
    return repo


# An estate with sub-estates tied like a star: every one imports `core`, `orders` and `stock` each other a lot, `bills`
# only once, `ads` nobody and nobody imports it.
STAR_KIDS = ("ads", "bills", "core", "mail", "orders", "plans", "stock", "users")


def star_files() -> dict[str, str]:
    files = {"backend/shop/__init__.py": "", "backend/shop/app.py": "from shop.core.m0 import f0\n\n\ndef app():\n    return f0()\n",
             "backend/shop/conf.py": "A = 1\n"}
    for k in STAR_KIDS:
        files[f"backend/shop/{k}/__init__.py"] = ""
        for i in range(8 if k == "core" else 5):
            uses = [] if k in ("ads", "core") else [("core", i)] if k != "bills" else [("core", 0)][:1 - i]
            if k in ("orders", "stock"):
                other = "stock" if k == "orders" else "orders"
                uses += [(other, m) for m in range(5) if (k == "orders") == (m > i) and m != i]
            head = "".join(f"from shop.{o}.m{m} import f{m} as {o}_{m}\n" for o, m in uses)
            call = " + ".join(f"{o}_{m}()" for o, m in uses) or str(i)
            files[f"backend/shop/{k}/m{i}.py"] = f"{head}\n\ndef f{i}():\n    return {call}\n"
    return files


def make_star(root: Path) -> Path:
    """A repository with the star estate `backend/shop` beside the usual frontend."""
    repo = root / "star"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    commit(repo, "initial", {**star_files(), **FRONTEND})
    return repo


def make_config(root: Path, repo: Path, friday_db: Path | None = None, crews: int = 3,
                preview: Path | None = None) -> cfg.Config:
    data = {
        "server": {"state_db": str(root / "state.db"), "scenarios": str(root / "scenarios"),
                   "web_dist": str(root / "dist")},
        "game": {"crews": crews},
        "project": [{
            "key": "demo", "name": "Demo", "repo": str(repo), "ref": "main",
            "friday_repo": "acme/demo" if friday_db else None,
            "components": [
                {"name": "backend", "role": "backend", "path": "backend", "stack": "python"},
                {"name": "frontend", "role": "frontend", "path": "frontend/src", "stack": "node-web"},
            ],
        }],
    }
    if friday_db:
        data["friday"] = {"db": str(friday_db)}
    if preview:
        data["project"][0]["preview"] = str(preview)
    if not data["project"][0]["friday_repo"]:
        del data["project"][0]["friday_repo"]
    return cfg.parse(data, app_root=root)


FRIDAY_SCHEMA = """
CREATE TABLE items (repo TEXT, number INTEGER, kind TEXT, title TEXT, body TEXT, state TEXT, author TEXT, labels TEXT,
    url TEXT, created_at TEXT, updated_at TEXT, closed_at TEXT, draft INTEGER, head_sha TEXT, head_ref TEXT,
    base_ref TEXT, is_fork INTEGER, additions INTEGER, deletions INTEGER, files TEXT, ci_state TEXT, mergeable TEXT,
    PRIMARY KEY (repo, number));
CREATE TABLE reviews (id INTEGER PRIMARY KEY, repo TEXT, number INTEGER, head_sha TEXT, verdict TEXT, confidence REAL,
    summary TEXT, findings TEXT, risks TEXT, model TEXT, cost REAL, posted INTEGER, created_at TEXT, mode TEXT,
    base_head TEXT);
CREATE TABLE finding_checks (id INTEGER PRIMARY KEY, review_id INTEGER, finding_index INTEGER, verdict TEXT,
    evidence TEXT, by TEXT, repro_test TEXT, created_at TEXT);
CREATE TABLE model_runs (id INTEGER PRIMARY KEY, stage TEXT, repo TEXT, number INTEGER, model TEXT, started_at TEXT,
    secs REAL, cost REAL, status TEXT);
CREATE TABLE work (id INTEGER PRIMARY KEY, kind TEXT, repo TEXT, number INTEGER, head_sha TEXT, state TEXT, round INTEGER,
    detail TEXT, result TEXT, requested_by TEXT, created_at TEXT, updated_at TEXT, params TEXT);
CREATE TABLE decisions (id INTEGER PRIMARY KEY, app TEXT, repo TEXT, number INTEGER, kind TEXT, question TEXT,
    summary TEXT, options TEXT, recommendation TEXT, context TEXT, state TEXT, answer TEXT, note TEXT, answered_by TEXT,
    answered_at TEXT, result TEXT, created_by TEXT, created_at TEXT, answer_data TEXT, snoozed_at TEXT);
CREATE TABLE risks (id INTEGER PRIMARY KEY, ts TEXT, app TEXT, repo TEXT, number INTEGER, actor TEXT, actor_type TEXT,
    kind TEXT, severity TEXT, title TEXT, detail TEXT, decision_id INTEGER, state TEXT, ack_by TEXT, ack_at TEXT,
    ack_note TEXT);
CREATE TABLE classifications (repo TEXT, number INTEGER, item_updated_at TEXT, type TEXT, priority TEXT, components TEXT,
    security INTEGER, needs_decision INTEGER, summary TEXT, rationale TEXT, model TEXT, created_at TEXT, fingerprint TEXT);
"""
# Newer Friday databases only; created when `make_friday_db` gets `ci_runs` (None = an older database without it).
CI_RUNS_SCHEMA = """
CREATE TABLE ci_runs (repo TEXT NOT NULL, sha TEXT NOT NULL, number INTEGER, state TEXT, queued_at TEXT, started_at TEXT,
    completed_at TEXT, checks TEXT NOT NULL DEFAULT '[]', seen_at TEXT, PRIMARY KEY (repo, sha));
"""


def make_friday_db(path: Path, prs: list[dict], reviews: list[dict], checks: list[dict], runs: list[dict],
                   work: list[dict] | None = None, decisions: list[dict] | None = None,
                   risks: list[dict] | None = None, classifications: list[dict] | None = None,
                   ci_runs: list[dict] | None = None, login: str | None = None) -> Path:
    conn = sqlite3.connect(path)
    conn.executescript(FRIDAY_SCHEMA)
    if login is not None:          # None = an older database without the logins of Friday's accounts
        conn.execute("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        conn.execute("INSERT INTO settings VALUES ('gh_login', ?)", (login,))
    if ci_runs is not None:
        conn.executescript(CI_RUNS_SCHEMA)
        for r in ci_runs:          # checks: [{name, result, url?}]; queued/start/end are not read by Code City
            conn.execute("INSERT INTO ci_runs (repo, sha, number, state, checks, seen_at) VALUES (?,?,?,?,?,?)",
                         (r.get("repo", "acme/demo"), r["sha"], r.get("number"), r.get("state", "FAILURE"),
                          json.dumps(r.get("checks", [])), "2026-01-03T00:00:00Z"))
    for p in prs:
        conn.execute("INSERT INTO items (repo, number, kind, title, state, author, created_at, updated_at, head_sha, "
                     "base_ref, additions, deletions, files, closed_at, draft, ci_state, mergeable, url) "
                     "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                     (p.get("repo", "acme/demo"), p["number"], p.get("kind", "pr"), p.get("title", "t"),
                      p.get("state", "MERGED"), p.get("author", "dev"), p.get("created_at", "2026-01-01T00:00:00Z"),
                      p.get("updated_at", "2026-01-02T00:00:00Z"), p.get("head_sha"), "main", 10, 2,
                      json.dumps(p.get("files", [])), p.get("closed_at"), int(bool(p.get("draft"))),
                      p.get("ci_state"), p.get("mergeable", "UNKNOWN"), p.get("url")))
    for i, w in enumerate(work or [], 1):
        conn.execute("INSERT INTO work (id, kind, repo, number, head_sha, state, result, created_at, updated_at) "
                     "VALUES (?,?,?,?,?,?,?,?,?)",
                     (w.get("id", i), w["kind"], w.get("repo", "acme/demo"), w["number"], w.get("head_sha"),
                      w.get("state", "done"), json.dumps(w["result"]) if "result" in w else None,
                      w.get("created_at", "2026-01-01T00:00:00Z"), w.get("updated_at", w.get("created_at",
                                                                                            "2026-01-01T00:00:00Z"))))
    for i, d in enumerate(decisions or [], 1):
        conn.execute("INSERT INTO decisions (id, app, repo, number, kind, question, summary, options, recommendation, "
                     "state, answered_by, answered_at, created_at, snoozed_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                     (d.get("id", i), "demo", d.get("repo", "acme/demo"), d.get("number"), d.get("kind", "scope"),
                      d.get("question", "Pytanie?"), d.get("summary", "s"),
                      json.dumps(d.get("options", {"yes": "Tak", "no": "Nie"})), d.get("recommendation"),
                      d.get("state", "open"), d.get("answered_by"), d.get("answered_at"),
                      d.get("created_at", "2026-01-01T00:00:00Z"), d.get("snoozed_at"), d.get("created_by")))
    for k in classifications or []:
        conn.execute("INSERT INTO classifications (repo, number, components, created_at) VALUES (?,?,?,?)",
                     (k.get("repo", "acme/demo"), k["number"], json.dumps(k["components"]),
                      k.get("created_at", "2026-01-01T00:00:00Z")))
    for r in risks or []:
        conn.execute("INSERT INTO risks (ts, app, repo, number, actor_type, kind, severity, detail, state) "
                     "VALUES (?,?,?,?,?,?,?,?,?)",
                     (r.get("ts", "2026-01-01T00:00:00Z"), "demo", r.get("repo", "acme/demo"), r.get("number"),
                      r.get("actor_type", "agent"), r["kind"], r.get("severity", "medium"),
                      json.dumps(r.get("detail", {})), "open"))
    for r in reviews:
        conn.execute("INSERT INTO reviews (id, repo, number, head_sha, verdict, summary, findings, created_at) "
                     "VALUES (?,?,?,?,?,?,?,?)", (r["id"], r.get("repo", "acme/demo"), r["number"], r.get("head_sha"),
                                                  r.get("verdict", "take-fix"), r.get("summary", "s"),
                                                  json.dumps(r.get("findings", [])), r["created_at"]))
    for c in checks:
        conn.execute("INSERT INTO finding_checks (review_id, finding_index, verdict, evidence, created_at) "
                     "VALUES (?,?,?,?,?)", (c["review_id"], c["finding_index"], c["verdict"], c.get("evidence"),
                                            "2026-01-03T00:00:00Z"))
    for m in runs:
        conn.execute("INSERT INTO model_runs (stage, repo, number, cost, started_at) VALUES (?,?,?,?,?)",
                     (m["stage"], m.get("repo", "acme/demo"), m.get("number", 1), m["cost"],
                      m.get("started_at", "2026-01-01T00:00:00Z")))
    conn.commit()
    conn.close()
    return path


class TempDir:
    def __enter__(self) -> Path:
        self._td = tempfile.TemporaryDirectory(prefix="codecity-test-")
        return Path(self._td.name)

    def __exit__(self, *exc):
        self._td.cleanup()
        return False
