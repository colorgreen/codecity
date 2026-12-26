"""Role of a file (`Building.kind`, see docs/contract.md): explicit `roles` rules, then content signals, then path and
name conventions, otherwise `other`. Pure functions of the path and the analysed facts: no project-specific names."""
from __future__ import annotations

import fnmatch
import re

KINDS = ("controller", "service", "model", "schema", "repository", "integration", "job", "security", "config",
         "entry", "util", "page", "component", "layout", "hook", "store", "client", "types", "infra", "other")

_WORDS = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z0-9]+")


def _table(spec: dict[str, str]) -> dict[str, str]:
    return {w: kind for kind, words in spec.items() for w in words.split()}


# last word of the file name (snake, kebab, camel and dotted names are split into words) -> kind
_BACK_NAME = _table({
    "controller": "controller controllers router routers routes route endpoints endpoint handler handlers views api resource resources",
    "service": "service services manager usecase usecases workflow interactor",
    "repository": "repository repositories repo repos dao queries query store storage migration migrations crud database db session sessions engine connection",
    "model": "entity entities model models orm table tables",
    "schema": "schema schemas dto dtos request requests response responses payload serializer serializers",
    "integration": "client clients gateway adapter adapters connector integration integrations exporter exporters "
                   "importer importers parser parsers webhook sdk",
    "job": "job jobs task tasks worker workers scheduler cron consumer listener subscriber command commands cli daemon "
           "runner",
    "security": "auth authentication authorization security permission permissions crypto jwt oauth password passwords "
                "rbac acl token tokens secrets policy policies guard guards",
    "config": "config configuration settings constants const env options defaults deps dependencies container "
              "middleware logging logger telemetry bootstrap filter interceptor",
    "util": "util utils helper helpers common format formatter formatting misc shared tools lib mixin compat",
})
_BACK_DIR = _table({
    "controller": "controllers api routes routers endpoints handlers views resources",
    "service": "services domain usecases logic managers",
    "model": "models entities orm tables",
    "schema": "schemas dto dtos",
    "repository": "repositories repos dao db database migrations alembic queries store storage crud",
    "job": "jobs tasks workers scheduler cron commands cli",
    "integration": "integrations clients adapters connectors exporters importers parsers external gateways",
    "security": "auth security permissions policies",
    "config": "config configs settings middleware",
    "util": "utils util helpers common lib shared",
})
_FRONT_NAME = _table({
    "page": "page pages screen screens route routes",
    "layout": "layout layouts shell provider providers frame scaffold root",
    "store": "store stores slice reducer reducers context contexts atoms",
    "hook": "hook hooks",
    "client": "api client clients service services queries query mutations requests http fetcher endpoints sdk",
    "types": "types type interfaces dto schema schemas",
    "util": "util utils helper helpers format formatter formatting lib fixtures fixture mocks mock",
    "config": "config constants const env settings theme tokens",
    "component": "stories story",
})
_FRONT_DIR = _table({
    "page": "pages screens routes views",
    "layout": "layouts layout shell providers",
    "hook": "hooks",
    "store": "store stores state context contexts redux",
    "client": "api clients services queries",
    "component": "components ui widgets design-system stories",
    "types": "types interfaces",
    "util": "utils util helpers lib shared",
    "config": "config constants",
})
_FRONT_CLIENT_WORDS = {w for w, k in _FRONT_NAME.items() if k == "client"}
_ENTRY_NAMES = {"main", "app", "server", "asgi", "wsgi", "manage", "program", "startup", "application", "__main__"}
_ENTRY_SUFFIX = {"application", "program", "startup"}   # FooApplication.java, Program.cs
_JSX_EXT = {".tsx", ".jsx", ".vue", ".svelte"}

_PY_SEC = {"hmac", "jwt", "bcrypt", "passlib", "cryptography", "nacl", "authlib", "oauthlib", "itsdangerous"}
_PY_JOB = {"apscheduler", "celery", "schedule", "rq", "sched", "dramatiq", "huey"}
_PY_DB = {"sqlite3", "psycopg", "psycopg2", "pymysql", "asyncpg", "sqlalchemy", "pymongo", "redis", "aiosqlite",
          "mysql", "peewee", "databases"}
_PY_NET = {"requests", "httpx", "aiohttp", "urllib3", "boto3", "botocore", "grpc", "websockets", "smtplib", "ftplib",
           "paramiko", "openai", "anthropic", "stripe", "telegram", "slack_sdk", "twilio"}


def _words(base: str) -> list[str]:
    out = []
    for chunk in re.split(r"[._\-\s]+", base):
        out += [w.lower() for w in _WORDS.findall(chunk)]
    return out


def _stem_words(name: str) -> list[str]:
    stem = re.sub(r"\.(d\.ts|[a-z0-9]+)$", "", name)          # drop one extension (dotted names keep their parts)
    return _words(stem)


def role_override(path: str, rules) -> str | None:
    for r in rules or ():
        if any(fnmatch.fnmatch(path, g) for g in r.match):
            return r.kind
    return None


def classify(path: str, f: dict, comp, *, rules=(), is_entity=False, is_route=False, calls_endpoints=False,
             schema_only=False) -> str:
    """Kind of one building. `comp` is the owning component (role, path)."""
    forced = role_override(path, rules)
    if forced:
        return forced
    name = path.rsplit("/", 1)[-1]
    ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    role = comp.role
    if role == "infra":
        return "infra"
    rel = path[len(comp.path) + 1:] if comp.path and path.startswith(comp.path + "/") else path
    dirs = [d.lower() for d in rel.split("/")[:-1]]
    words = _stem_words(name)
    last = words[-1] if words else ""
    ts = f.get("ts") or {}
    py = f.get("py") or {}
    if ext == ".sh":
        return "infra"
    if ext == ".sql":
        return "repository"
    if role != "frontend" and name.rsplit(".", 1)[0].lower() in _ENTRY_NAMES and "/" not in rel and not is_entity:
        return "entry"
    # content signals shared by both sides
    if is_entity:
        return "model"
    if is_route:
        return "controller"
    if schema_only:
        return "schema"
    if role == "frontend":
        return _frontend(name, ext, dirs, words, last, f, ts, calls_endpoints)
    return _backend(name, ext, dirs, words, last, f, py, ts)


def _jsx_file(ext: str, ts: dict) -> bool:
    return ext in (".vue", ".svelte") or (ext in _JSX_EXT | {".js", ".mjs"} and bool(ts.get("jsx")))


def _hooks_only(ts: dict) -> bool:
    ex = ts.get("exports") or []
    return bool(ex) and all(re.match(r"use[A-Z0-9]", x) for x in ex)


def _frontend(name, ext, dirs, words, last, f, ts, calls_endpoints) -> str:
    jsx = _jsx_file(ext, ts)
    if ts.get("only_types") and not jsx:
        return "types"
    hookish = (len(words) > 1 and words[0] == "use") or _hooks_only(ts)
    if "stories" in words or "story" in words:
        return "component"
    if calls_endpoints and not jsx:
        return "client" if last in _FRONT_CLIENT_WORDS or not hookish else "hook"
    if ext in (".css", ".scss"):
        return "other"
    if words == ["main"] or ts.get("main"):
        return "entry"
    if words == ["app"]:
        return "layout"
    if hookish and not jsx:
        return "hook"
    kind = _FRONT_NAME.get(last)
    if kind is None and words and words[0] == "use" and len(words) > 1:
        kind = "hook"
    if kind is None:
        for d in reversed(dirs):
            if d in _FRONT_DIR:
                kind = _FRONT_DIR[d]
                break
    if jsx and kind in ("config", "util", "client", "types"):
        kind = "component"           # a component named after what it shows (`tax-settings`, `price-format`)
    if kind in ("component", "page", "layout") and not jsx:
        kind = "util" if not ts.get("state") else "store"
    if kind is not None:
        return kind
    if jsx:
        return "component"
    if ts.get("state"):
        return "store"
    if words == ["index"]:
        return "other"
    if f.get("lang") == "ts" and f.get("nloc", 0) > 0:
        return "util" if f.get("functions") else "config"
    return "other"


def _py_modules(py: dict) -> set[str]:
    out = set()
    for im in py.get("imports") or []:
        if im.get("level"):
            continue
        mod = im.get("module") or ""
        out.add(mod.split(".")[0])
        out.add(mod)
    return out


def _backend(name, ext, dirs, words, last, f, py, ts) -> str:
    depth = len(dirs)
    if (len(words) == 1 and words[0] in _ENTRY_NAMES and depth <= 2) or (last in _ENTRY_SUFFIX and len(words) > 1):
        return "entry"
    kind = _BACK_NAME.get(last)
    if kind is None:
        for d in reversed(dirs):
            if d in _BACK_DIR:
                kind = _BACK_DIR[d]
                break
    if kind is not None:
        return kind
    if name == "__init__.py" and not (f.get("functions") or py.get("classes")):
        return "other"
    mods = _py_modules(py)
    if mods & _PY_SEC:
        return "security"
    if mods & _PY_JOB:
        return "job"
    if py.get("sql_reads") or py.get("sql_writes") or py.get("writes_orm") or mods & _PY_DB:
        return "repository"
    if mods & _PY_NET:
        return "integration"
    if py.get("main") or ts.get("main"):
        return "job" if py.get("main") else "entry"
    if ext in (".py", ".go", ".rs", ".java", ".kt", ".cs", ".rb", ".php", ".ts", ".js", ".mjs", ".cjs", ".swift",
               ".cpp", ".c", ".h"):
        if f.get("functions") or py.get("classes") or py.get("topfuncs"):
            return "service"
        if f.get("nloc", 0) > 0:
            return "config"
    return "other"
