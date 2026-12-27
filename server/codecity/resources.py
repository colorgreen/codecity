"""External resources a component integrates with (docs/contract.md, "Resources (mines, quarries, harbours)").

Detection is per file and conservative (`detect_py`, `detect_ts`, cached with the analysis): a signal needs a call
or a literal that shows the integration, not only an import.

- database: a database library imported (sqlite3, SQLAlchemy, psycopg, asyncpg, ...) and a connection or session
  call (connect, create_engine, execute, commit, query, add, ...); the world adds the files whose SQL or ORM code reads
  or writes entities. Reads: query / select / execute / `get(Model, key)` (a `get` with one argument is a dict's);
  writes: commit / add / delete / merge / executemany. A file that only names entity classes (type hints,
  dependencies) and has no database call of its own (also on a session handed in, `db.query(...)`) is no reader:
  it hands the session on.
- files: `open` with a mode (reads of literal config files .toml/.yml/.ini/.cfg/.env are ignored), Path
  read_text / write_text / mkdir / unlink / rename / replace, shutil, os.remove / makedirs / rename, json or pickle
  dump; Node `fs.*`. An island gets a quarry only when one of its files writes. Not data storage, so not counted:
  reads of files shipped with the code (a path built from `__file__`, from a module-level constant derived from it in
  any file of the component, from a local function returning one, or from a parameter defaulting to one: prompts,
  templates, package data), reads parsed straight as configuration (`yaml.safe_load(p.read_text())`, tomllib, toml),
  reads of secrets (a path named token, secret, password, key, cert, credentials, ...), the kernel's pseudo files
  (`/proc`, `/sys`, `/dev`), dumps to stdout or stderr, a `mkdir` of a path's parent (it prepares a place another
  call writes; that call counts when it is a file call) and methods of the class itself (`self.touch()`).
- cache, queue, mail: their client libraries with a call (redis, memcached; celery, rq, kafka, pika, SQS; smtplib,
  Telegram, Slack); also mail hosts such as api.telegram.org.
- external: SDKs (Anthropic, OpenAI, Stripe, AWS, Google Cloud, Sentry, Twilio), HTTP clients (requests, httpx,
  aiohttp, urllib, zeep, fetch / axios with an absolute URL) with the hosts their file holds or references (a
  URL constant assigned to a name in another file of the component, matched by the referenced name), and CLI tools
  run as subprocesses (a literal argument list starting with a known tool: git, gh, docker, claude, ...).
- storage (frontend): localStorage, sessionStorage, IndexedDB.

Hosts are mapped to systems by SYSTEMS (suffix rules); other hosts are named after the host. Local hosts, example
and schema hosts are ignored.
"""
from __future__ import annotations

import ast
import re

DB_LIBS = {"sqlite3", "sqlalchemy", "sqlmodel", "psycopg", "psycopg2", "asyncpg", "pymysql", "MySQLdb", "pymongo",
           "motor", "peewee", "duckdb", "tortoise", "aiosqlite", "databases"}
DB_CONNECT = {"connect", "create_engine", "create_async_engine", "create_pool", "MongoClient", "AsyncIOMotorClient",
              "sessionmaker", "async_sessionmaker"}
DB_READ = {"query", "scalars", "scalar", "fetchall", "fetchone", "get", "select"}
DB_WRITE = {"commit", "add", "add_all", "delete", "merge", "executemany", "bulk_save_objects", "flush"}
HTTP_LIBS = {"requests", "httpx", "aiohttp", "urllib", "http", "zeep", "urllib3"}
HTTP_CALLS = {"get", "post", "put", "patch", "delete", "request", "Session", "Client", "AsyncClient", "ClientSession",
              "urlopen", "Request", "HTTPSConnection", "HTTPConnection", "PoolManager"}
LIBS = {   # import root -> (kind, system key)
    "redis": ("cache", "redis"), "aioredis": ("cache", "redis"), "pymemcache": ("cache", "memcached"),
    "memcache": ("cache", "memcached"),
    "celery": ("queue", "celery"), "rq": ("queue", "rq"), "kafka": ("queue", "kafka"),
    "confluent_kafka": ("queue", "kafka"), "aiokafka": ("queue", "kafka"), "pika": ("queue", "rabbitmq"),
    "aio_pika": ("queue", "rabbitmq"), "kombu": ("queue", "rabbitmq"),
    "smtplib": ("mail", "smtp"), "aiosmtplib": ("mail", "smtp"), "sendgrid": ("mail", "sendgrid"),
    "telegram": ("mail", "telegram"), "telebot": ("mail", "telegram"), "aiogram": ("mail", "telegram"),
    "slack_sdk": ("mail", "slack"),
    "anthropic": ("external", "anthropic"), "openai": ("external", "openai"), "stripe": ("external", "stripe"),
    "boto3": ("external", "aws"), "botocore": ("external", "aws"), "google": ("external", "google-cloud"),
    "sentry_sdk": ("external", "sentry"), "twilio": ("external", "twilio"),
}
CLI = {"git": "git", "gh": "github", "docker": "docker", "podman": "docker", "kubectl": "kubernetes",
       "helm": "kubernetes", "systemctl": "systemd", "journalctl": "systemd", "claude": "claude", "codex": "openai",
       "gcloud": "google-cloud", "aws": "aws", "az": "azure", "terraform": "terraform", "ssh": "ssh",
       "rsync": "ssh", "ffmpeg": "ffmpeg", "bwrap": "bubblewrap"}
SYSTEMS = {   # system key -> (kind, name shown on the map)
    "redis": ("cache", "Redis"), "memcached": ("cache", "Memcached"), "celery": ("queue", "Celery"),
    "rq": ("queue", "RQ"), "kafka": ("queue", "Kafka"), "rabbitmq": ("queue", "RabbitMQ"),
    "smtp": ("mail", "Poczta (SMTP)"), "sendgrid": ("mail", "SendGrid"), "telegram": ("mail", "Telegram"),
    "slack": ("mail", "Slack"), "anthropic": ("external", "Anthropic"), "openai": ("external", "OpenAI"),
    "stripe": ("external", "Stripe"), "aws": ("external", "AWS"), "google-cloud": ("external", "Google Cloud"),
    "azure": ("external", "Azure"), "sentry": ("external", "Sentry"), "twilio": ("external", "Twilio"),
    "git": ("external", "Git"), "github": ("external", "GitHub"), "docker": ("external", "Docker"),
    "kubernetes": ("external", "Kubernetes"), "systemd": ("external", "systemd"), "claude": ("external", "Claude"),
    "terraform": ("external", "Terraform"), "ssh": ("external", "SSH"), "ffmpeg": ("external", "FFmpeg"),
    "bubblewrap": ("external", "Bubblewrap (piaskownica)"),
    "ksef": ("external", "KSeF (MF)"), "mf-whitelist": ("external", "Biała lista VAT (MF)"),
    "regon": ("external", "REGON (GUS)"), "turnstile": ("external", "Cloudflare Turnstile"),
    "cloudflare": ("external", "Cloudflare"), "ceidg": ("external", "CEIDG"), "vies": ("external", "VIES (UE)"),
}
HOSTS = (   # host suffix -> system key (first match)
    ("ksef.mf.gov.pl", "ksef"), ("wl-api.mf.gov.pl", "mf-whitelist"), ("stat.gov.pl", "regon"),
    ("challenges.cloudflare.com", "turnstile"), ("api.cloudflare.com", "cloudflare"),
    ("dane.biznes.gov.pl", "ceidg"), ("ec.europa.eu", "vies"), ("github.com", "github"),
    ("githubusercontent.com", "github"), ("api.telegram.org", "telegram"), ("hooks.slack.com", "slack"),
    ("slack.com", "slack"), ("api.anthropic.com", "anthropic"), ("api.openai.com", "openai"),
    ("api.stripe.com", "stripe"), ("amazonaws.com", "aws"), ("googleapis.com", "google-cloud"),
    ("sentry.io", "sentry"),
)
HINTS = {"ksef": "ksef", "gus": "regon", "regon": "regon", "whitelist": "mf-whitelist", "biala": "mf-whitelist",
         "github": "github", "telegram": "telegram", "turnstile": "turnstile", "ceidg": "ceidg", "vies": "vies"}
CONFIG_EXT = (".toml", ".yml", ".yaml", ".ini", ".cfg", ".env", ".conf")
_URL = re.compile(r"^https?://([A-Za-z0-9.-]+)(?::\d+)?(?:[/?#][^\s]*)?$")
_IGNORED_HOST = re.compile(r"(^|\.)(localhost|example\.(com|org|net)|example|test|invalid|local|w3\.org|"
                           r"json-schema\.org|schemas\.\w+|xmlsoap\.org|purl\.org)$|^(127\.|0\.0\.0\.0|10\.|192\.168\.)")


def host_of(url: str) -> str | None:
    m = _URL.match(url.strip())
    if not m:
        return None
    h = m.group(1).lower().strip(".")
    if not h or "." not in h and h != "localhost" or _IGNORED_HOST.search(h):
        return None
    return h


def system_of_host(host: str) -> str:
    for suffix, key in HOSTS:
        if host == suffix or host.endswith("." + suffix):
            return key
    return "host:" + re.sub(r"^(api|www)\.", "", host)


def system_info(key: str) -> tuple[str, str]:
    """(kind, name) of a system key."""
    if key in SYSTEMS:
        return SYSTEMS[key]
    return "external", key.split(":", 1)[-1]


# ------------------------------------------------------------------------------------------------------- python
def _dotted(node) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = _dotted(node.value)
        return f"{base}.{node.attr}" if base else node.attr
    if isinstance(node, ast.Call):
        return _dotted(node.func)
    return ""


def _url_parts(node) -> list[str]:
    out = []
    for n in ast.walk(node):
        if isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value[:4] == "http":
            out.append(n.value)
        elif isinstance(n, ast.JoinedStr) and n.values and isinstance(n.values[0], ast.Constant) and \
                isinstance(n.values[0].value, str) and n.values[0].value[:4] == "http":
            out.append(n.values[0].value)
    return out


_SECRET_WORDS = {"token", "tokens", "secret", "secrets", "password", "passwd", "psw", "pwd", "credential",
                 "credentials", "cert", "certs", "key", "keys", "pem", "apikey"}
_CONFIG_PARSE = {"safe_load", "load", "loads", "full_load", "unsafe_load", "safe_load_all"}
_CONFIG_LIBS = {"yaml", "tomllib", "toml", "tomli", "ruamel"}
_PSEUDO = ("/proc/", "/sys/", "/dev/")
_PATH_WORDS = {"Path", "PurePath", "str", "os", "path", "join", "resolve", "parent", "parents", "absolute",
               "expanduser", "open", "self", "cls"}
_CAMEL = re.compile(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+")


def _words(name: str) -> set[str]:
    return {w.lower() for part in name.split("_") for w in _CAMEL.findall(part)}


def _names_in(node) -> set[str]:
    """Names a path expression is built from: variables, attributes and called functions (`f()`)."""
    out = set()
    for n in ast.walk(node):
        if isinstance(n, ast.Name):
            out.add(n.id)
        elif isinstance(n, ast.Attribute):
            out.add(n.attr)
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name):
            out.add(n.func.id + "()")
    return out - _PATH_WORDS


def _pseudo_path(node) -> bool:
    for n in ast.walk(node):
        v = n.value if isinstance(n, ast.Constant) else None
        if isinstance(n, ast.JoinedStr) and n.values and isinstance(n.values[0], ast.Constant):
            v = n.values[0].value
        if isinstance(v, str) and v.startswith(_PSEUDO):
            return True
    return False


def detect_py(source: str) -> dict:
    """Resource facts of a Python file: signals [{k, sys, dir, line, what}] (file reads carry `base`, the names their
    path is built from), url constants by assigned name, the names it references that may hold a URL, whether it uses
    an HTTP client, the hosts of its own literals, the module-level names derived from `__file__` (`pkg`) and what
    other module-level names and local functions are derived from (`derive`, for package data across files)."""
    out = {"signals": [], "urls": {}, "refs": [], "http": None, "hosts": [], "pkg": [], "derive": {}, "dbcalls": 0}
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return out
    parent: dict = {}
    for n in ast.walk(tree):
        for c in ast.iter_child_nodes(n):
            parent[c] = n
    owner: dict = {}                        # node -> innermost enclosing function
    for fn in ast.walk(tree):
        if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            for n in ast.walk(fn):
                owner[n] = fn
    derive: dict[str, set[str]] = {}        # module-level name / local function `f()` -> names it is built from
    pkg: set[str] = set()
    for st in tree.body:
        if isinstance(st, (ast.Assign, ast.AnnAssign)) and st.value is not None:
            refs = _names_in(st.value) | {"__file__"} if any(isinstance(x, ast.Name) and x.id == "__file__"
                                                              for x in ast.walk(st.value)) else _names_in(st.value)
            for t in (st.targets if isinstance(st, ast.Assign) else [st.target]):
                if isinstance(t, ast.Name):
                    derive.setdefault(t.id, set()).update(refs)
        elif isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for r in ast.walk(st):
                if isinstance(r, ast.Return) and r.value is not None:
                    derive.setdefault(st.name + "()", set()).update(_names_in(r.value))
    changed = True
    while changed:
        changed = False
        for k, refs in derive.items():
            if k not in pkg and not k.endswith("()") and ("__file__" in refs or refs & pkg):
                pkg.add(k)
                changed = True
    out["pkg"] = sorted(pkg)
    out["derive"] = {k: sorted(v - {"__file__"})[:12] for k, v in sorted(derive.items()) if v and k not in pkg}

    def base_of(node) -> list[str]:
        """Names the path of a file call is built from, with the defaults of the enclosing function's parameters."""
        names = _names_in(node)
        fn = owner.get(node)
        if fn is not None and not isinstance(fn, ast.Lambda):
            args = fn.args.posonlyargs + fn.args.args
            defaults = dict(zip([a.arg for a in args][len(args) - len(fn.args.defaults):], fn.args.defaults))
            defaults.update({a.arg: d for a, d in zip(fn.args.kwonlyargs, fn.args.kw_defaults) if d is not None})
            for nm in {x.id for x in ast.walk(node) if isinstance(x, ast.Name)}:
                if nm in defaults:
                    names |= _names_in(defaults[nm])
        return sorted(names)

    def quiet_read(call, target) -> bool:
        """A read that is no data storage: package data (`__file__`), configuration parsed at once, secrets."""
        if target is not None and any(isinstance(x, ast.Name) and x.id == "__file__" for x in ast.walk(target)):
            return True
        up = parent.get(call)
        if isinstance(up, ast.Call) and up.args and up.args[0] is call:
            nm = _dotted(up.func)
            if nm.rsplit(".", 1)[-1] in _CONFIG_PARSE and roots.get(nm.split(".")[0]) in _CONFIG_LIBS:
                return True
        if target is not None:
            for nm in _names_in(target):
                if _words(nm.rstrip("()")) & _SECRET_WORDS:
                    return True
        return False
    roots: dict[str, str] = {}             # local name -> import root
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                roots[(a.asname or a.name).split(".")[0]] = a.name.split(".")[0]
        elif isinstance(n, ast.ImportFrom) and n.module and not n.level:
            for a in n.names:
                roots[a.asname or a.name] = n.module.split(".")[0]
    used = set(roots.values())
    subprocess_used = bool(used & {"subprocess", "asyncio"})
    handles = set()                         # variables holding a connection, session or cursor
    for n in ast.walk(tree):
        if isinstance(n, ast.Assign) and isinstance(n.value, ast.Call) and \
                _dotted(n.value.func).rsplit(".", 1)[-1] in DB_CONNECT | {"cursor", "Session", "SessionLocal"}:
            handles.update(t.id for t in n.targets if isinstance(t, ast.Name))
        elif isinstance(n, ast.withitem) and isinstance(n.optional_vars, ast.Name) and \
                isinstance(n.context_expr, ast.Call) and \
                _dotted(n.context_expr.func).rsplit(".", 1)[-1] in DB_CONNECT | {"cursor", "Session", "SessionLocal"}:
            handles.add(n.optional_vars.id)
    sig = out["signals"]
    refs: set[str] = set()

    def add(kind, sysk, d, line, what, base=None):
        if len(sig) < 30:
            sig.append({"k": kind, "sys": sysk, "dir": d, "line": line, "what": what[:60]})
            if base:
                sig[-1]["base"] = base[:12]

    for n in ast.walk(tree):
        if isinstance(n, (ast.Assign, ast.AnnAssign)):
            targets = n.targets if isinstance(n, ast.Assign) else [n.target]
            if any(isinstance(t, ast.Name) and any(w in t.id.lower() for w in ("cmd", "command", "argv", "args"))
                   for t in targets):
                _cli(n.value, add)
            for t in targets:
                nm = t.id if isinstance(t, ast.Name) else t.attr if isinstance(t, ast.Attribute) else None
                if nm and n.value is not None:
                    for u in _url_parts(n.value):
                        h = host_of(u)
                        if h:
                            out["urls"].setdefault(nm.lower(), []).append(h)
        elif isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value[:4] == "http":
            h = host_of(n.value)
            if h and h not in out["hosts"]:
                out["hosts"].append(h)
        elif isinstance(n, ast.JoinedStr):
            for u in _url_parts(n):
                h = host_of(u)
                if h and h not in out["hosts"]:
                    out["hosts"].append(h)
        elif isinstance(n, ast.Attribute):
            if any(w in n.attr.lower() for w in ("url", "host", "endpoint", "base")):
                refs.add(n.attr.lower())
        elif isinstance(n, ast.Name):
            if any(w in n.id.lower() for w in ("url", "host", "endpoint")):
                refs.add(n.id.lower())
        if not isinstance(n, ast.Call):
            continue
        name = _dotted(n.func)
        head, last = name.split(".")[0], name.rsplit(".", 1)[-1]
        root = roots.get(head)
        line = n.lineno
        if subprocess_used or any(w in last.lower() for w in ("run", "exec", "popen", "call", "check", "git", "gh")):
            for a in list(n.args) + [k.value for k in n.keywords]:
                _cli(a, add)
        if name in ("shutil.which", "which") and n.args and isinstance(n.args[0], ast.Constant) and \
                n.args[0].value in CLI:
            add("external", CLI[n.args[0].value], "u", line, f"which {n.args[0].value}")
        if (root in DB_LIBS or used & DB_LIBS) and (last in DB_CONNECT and (root in DB_LIBS or last != "connect")):
            add("database", None, "u", line, f"{name}()")
        elif not used & DB_LIBS and isinstance(n.func, ast.Attribute) and _db_handle(_dotted(n.func.value)) and \
                (last in DB_WRITE or last in DB_READ or last == "execute") and (last != "get" or len(n.args) >= 2):
            out["dbcalls"] += 1                  # a session handed in (e.g. by dependency injection): no signal alone
        elif used & DB_LIBS and isinstance(n.func, ast.Attribute) and (_db_handle(_dotted(n.func.value)) or
                                                          _dotted(n.func.value) in handles) and \
                (last in DB_WRITE or last in DB_READ or last == "execute") and (last != "get" or len(n.args) >= 2):
            d = "w" if last in DB_WRITE else "r"
            if last == "execute" and n.args:
                sql = n.args[0].value if isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str) \
                    else ""
                d = "w" if re.match(r"\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)", sql, re.I) else "r"
            add("database", None, d, line, f"{name}()")
        if root in HTTP_LIBS and last in HTTP_CALLS or name in ("urlopen", "urllib.request.urlopen"):
            if out["http"] is None:
                out["http"] = {"line": line, "what": f"{name}()"}
        if root in LIBS and isinstance(n.func, (ast.Attribute, ast.Name)):
            kind, sysk = LIBS[root]
            if root == "boto3" and n.args and isinstance(n.args[0], ast.Constant) and n.args[0].value == "sqs":
                kind, sysk = "queue", "aws-sqs"
            add(kind, sysk, "u", line, f"{name}()")
        recv = n.func.value if isinstance(n.func, ast.Attribute) else None
        own = isinstance(recv, ast.Name) and recv.id in ("self", "cls")      # a method of the class itself
        if name == "open" or name.endswith(".open") and head in ("io", "codecs", "gzip"):
            mode = n.args[1] if len(n.args) > 1 else next((k.value for k in n.keywords if k.arg == "mode"), None)
            m = mode.value if isinstance(mode, ast.Constant) and isinstance(mode.value, str) else "r"
            p0 = n.args[0] if n.args else None
            lit = p0.value if isinstance(p0, ast.Constant) and isinstance(p0.value, str) else ""
            w = any(c in m for c in "wax+")
            if p0 is not None and _pseudo_path(p0) or not w and quiet_read(n, p0):
                pass
            elif w or not lit.lower().endswith(CONFIG_EXT):
                add("files", None, "w" if w else "r", line, f"open({_src(p0)}, {m!r})",
                    base=None if w else base_of(p0) if p0 is not None else [])
        elif own or recv is not None and _pseudo_path(recv):
            pass
        elif last == "mkdir" and isinstance(n.func, ast.Attribute) and \
                isinstance(recv, ast.Attribute) and recv.attr == "parent":
            pass                                 # prepares a place; the call that writes there counts
        elif last in ("write_text", "write_bytes", "touch", "unlink", "rmdir", "mkdir") and \
                isinstance(n.func, ast.Attribute):
            add("files", None, "w", line, f"{name}()")
        elif last in ("rename", "replace") and isinstance(n.func, ast.Attribute) and len(n.args) == 1 and \
                not n.keywords and not isinstance(recv, ast.Constant) and root != "os":
            add("files", None, "w", line, f"{name}()")      # Path.rename / Path.replace (str.replace needs two)
        elif last in ("read_text", "read_bytes") and isinstance(n.func, ast.Attribute):
            if not quiet_read(n, recv):
                add("files", None, "r", line, f"{name}()", base=base_of(recv))
        elif root == "shutil" and last in ("copy", "copy2", "copyfile", "copytree", "move", "rmtree"):
            add("files", None, "w", line, f"{name}()")
        elif root == "os" and last in ("remove", "unlink", "makedirs", "mkdir", "rename", "replace", "rmdir"):
            add("files", None, "w", line, f"{name}()")
        elif root in ("json", "pickle") and last == "dump":
            dest = n.args[1] if len(n.args) > 1 else next((k.value for k in n.keywords if k.arg == "fp"), None)
            if _dotted(dest) not in ("sys.stdout", "sys.stderr"):
                add("files", None, "w", line, f"{name}()")
    out["refs"] = sorted(refs)[:40]
    for k in list(out["urls"]):
        out["urls"][k] = sorted(set(out["urls"][k]))[:6]
    return out


def _cli(node, add):
    """A command list starting with a known tool: ["git", "log", ...] or [GIT_BIN, ...] / [str(CLAUDE_BIN), ...]."""
    if isinstance(node, ast.Starred):
        node = node.value
    if not isinstance(node, (ast.List, ast.Tuple)) or len(node.elts) < 2:
        return
    first = node.elts[0]
    if isinstance(first, ast.Call) and _dotted(first.func) == "str" and first.args:
        first = first.args[0]
    tool = None
    if isinstance(first, ast.Constant) and isinstance(first.value, str):
        tool = first.value
    elif isinstance(first, ast.Name) and first.id.lower().endswith(("_bin", "_cli", "_exe")):
        tool = first.id.lower().rsplit("_", 1)[0]
    if tool not in CLI:
        return
    second = node.elts[1]
    arg = second.value if isinstance(second, ast.Constant) and isinstance(second.value, str) else "…"
    if " " in arg:
        return
    add("external", CLI[tool], "u", node.lineno, f"{tool} {arg}")


_HANDLES = {"db", "session", "sess", "conn", "connection", "con", "cur", "cursor", "engine", "tx"}


def _db_handle(base: str) -> bool:
    """`base` (the object a method is called on) looks like a database session, connection or cursor."""
    last = base.rsplit(".", 1)[-1].lower().strip("_")
    return last in _HANDLES or any(w in last for w in ("session", "conn", "cursor"))


def _src(node) -> str:
    if node is None:
        return ""
    try:
        s = ast.unparse(node)
    except Exception:  # noqa: BLE001
        return "?"
    return s if len(s) <= 30 else s[:29] + "…"


# --------------------------------------------------------------------------------------------------- typescript
_TS_STORAGE = re.compile(r"\b(localStorage|sessionStorage)\s*\.\s*(getItem|setItem|removeItem|clear)\b|"
                         r"\b(indexedDB)\s*\.\s*open\b")
_TS_FETCH = re.compile(r"\b(fetch|axios(?:\.\w+)?|ky(?:\.\w+)?)\s*\(\s*[`'\"](https?://[^`'\"\s]+)")
_TS_FS = re.compile(r"\b(?:fs|fsp|promises)\s*\.\s*(writeFile|appendFile|mkdir|rm|unlink|rename|readFile|readdir|"
                    r"createWriteStream|createReadStream)(?:Sync)?\b")
_TS_IMPORT = re.compile(r"""(?:from|require\()\s*['"]((?:node:)?fs(?:/promises)?|pg|mysql2|mongoose|@prisma/client|"""
                        r"""better-sqlite3|redis|ioredis|kafkajs|amqplib|nodemailer|stripe|openai|"""
                        r"""@anthropic-ai/sdk)['"]""")
_TS_LIB = {"pg": ("database", None), "mysql2": ("database", None), "mongoose": ("database", None),
           "@prisma/client": ("database", None), "better-sqlite3": ("database", None),
           "redis": ("cache", "redis"), "ioredis": ("cache", "redis"), "kafkajs": ("queue", "kafka"),
           "amqplib": ("queue", "rabbitmq"), "nodemailer": ("mail", "smtp"), "stripe": ("external", "stripe"),
           "openai": ("external", "openai"), "@anthropic-ai/sdk": ("external", "anthropic")}


def detect_ts(source: str) -> dict:
    """Resource facts of a TS/JS file (source with comments stripped)."""
    out = {"signals": [], "urls": {}, "refs": [], "http": None, "hosts": []}
    starts = [m.start() for m in re.finditer("\n", source)]

    def line(pos):
        lo, hi = 0, len(starts)
        while lo < hi:
            mid = (lo + hi) // 2
            if starts[mid] < pos:
                lo = mid + 1
            else:
                hi = mid
        return lo + 1

    sig = out["signals"]
    for m in _TS_STORAGE.finditer(source):
        if len(sig) >= 30:
            break
        api = m.group(1) or m.group(3)
        op = m.group(2) or "open"
        sig.append({"k": "storage", "sys": None, "dir": "w" if op in ("setItem", "removeItem", "clear") else "r",
                    "line": line(m.start()), "what": f"{api}.{op}()"})
    for m in _TS_FETCH.finditer(source):
        h = host_of(m.group(2))
        if h and len(sig) < 30:
            sig.append({"k": "external", "sys": system_of_host(h), "dir": "u", "line": line(m.start()),
                        "what": f"{m.group(1)} → {h}"})
    libs = {m.group(1) for m in _TS_IMPORT.finditer(source)}
    if any(x.endswith("fs") or x.endswith("fs/promises") for x in libs):
        for m in _TS_FS.finditer(source):
            if len(sig) < 30:
                op = m.group(1)
                sig.append({"k": "files", "sys": None, "dir": "r" if op.startswith("read") or "Read" in op else "w",
                            "line": line(m.start()), "what": f"fs.{op}()"})
    for lib in sorted(libs):
        if lib in _TS_LIB:
            kind, sysk = _TS_LIB[lib]
            pos = source.find(lib)
            sig.append({"k": kind, "sys": sysk, "dir": "u", "line": line(pos), "what": f"import {lib}"})
    return out


def _shipped(files: dict[str, dict], city_of: dict[str, str]) -> dict[str, set[str]]:
    """Per file, the names whose paths point into the code itself: module-level names derived from `__file__` (an
    UPPER_CASE one counts in every file of its component, as it is imported under the same name; a lower-case one only
    in its own file), module-level names derived from those, and local functions returning one (`root()`)."""
    glob: dict[str, set[str]] = {}
    for path, f in files.items():
        for nm in (f.get("res") or {}).get("pkg") or []:
            if nm.upper() == nm:
                glob.setdefault(city_of[path], set()).add(nm)
    changed = True
    while changed:                            # constants built from other files' constants
        changed = False
        for path, f in files.items():
            g = glob.setdefault(city_of[path], set())
            for k, refs in ((f.get("res") or {}).get("derive") or {}).items():
                if k.upper() == k and not k.endswith("()") and k not in g and set(refs) & g:
                    g.add(k)
                    changed = True
    out = {}
    for path, f in files.items():
        rs = f.get("res") or {}
        mine = set(glob.get(city_of[path], set())) | set(rs.get("pkg") or [])
        changed = True
        while changed:
            changed = False
            for k, refs in (rs.get("derive") or {}).items():
                if k not in mine and set(refs) & mine:
                    mine.add(k)
                    changed = True
        if mine:
            out[path] = mine
    return out


# ---------------------------------------------------------------------------------------------------- per island
KEEP_EXTERNAL = 6            # clearly identified outside systems kept per island; the rest is folded into OTHER
OTHER = "other"
OTHER_NAME = "Inne systemy zewnętrzne"
KIND_NAME = {"database": "Baza danych", "files": "Pliki", "storage": "Pamięć przeglądarki"}
FOOTPRINT = {"database": (12.0, 10.0), "files": (10.0, 8.0), "external": (9.0, 7.0), "mail": (7.0, 7.0),
             "cache": (7.0, 7.0), "queue": (8.0, 7.0), "storage": (8.0, 6.0)}
MAX_EVIDENCE = 40
_TOKEN = re.compile(r"[a-z0-9]+")


def aggregate(files: dict[str, dict], buildings: list[str], city_of: dict[str, str], entities: list[dict],
              hash_fn) -> list[dict]:
    """Resources (without geometry) of every island. `files`: analysed facts by path (data-only files included: they
    may hold URL constants); `buildings`: the building paths; `entities`: entity shapes with `_r`/`_w` sets of
    paths. Readers / writers / users / evidence are paths here (the world maps them to building ids); `places` counts the
    places in the code per path and direction (read / write) for `World.traffic`."""
    urls: dict[str, dict[str, list[str]]] = {}
    for path, f in files.items():
        for name, hosts in ((f.get("res") or {}).get("urls") or {}).items():
            urls.setdefault(city_of[path], {}).setdefault(name, []).extend(hosts)
    groups: dict[tuple[str, str, str], dict] = {}

    def hit(city, kind, key, path, d, line, what, tech=None):
        g = groups.setdefault((city, kind, key), {"r": set(), "w": set(), "u": set(), "ev": [], "tech": {},
                                                   "rn": {}, "wn": {}})
        g["u"].add(path)
        if d == "r":
            g["r"].add(path)
            g["rn"][path] = g["rn"].get(path, 0) + 1
        elif d == "w":
            g["w"].add(path)
            g["wn"][path] = g["wn"].get(path, 0) + 1
        if len(g["ev"]) < 4 * MAX_EVIDENCE:
            g["ev"].append((path, line, what))
        if tech:
            g["tech"][tech] = g["tech"].get(tech, 0) + 1

    is_b = set(buildings)
    shipped = _shipped(files, city_of)
    own_db: set[str] = set()
    for path in sorted(buildings):
        f = files[path]
        city = city_of[path]
        rs = f.get("res") or {}
        py = f.get("py") or {}
        db_libs = sorted({(i.get("module") or "").split(".")[0] for i in py.get("imports") or []} & DB_LIBS)
        if py.get("sql_writes") or py.get("sql_reads") or rs.get("dbcalls") or \
                any(x["k"] == "database" for x in rs.get("signals") or []):
            own_db.add(path)
        local = shipped.get(path, set())
        for s in rs.get("signals") or []:
            if s["k"] == "files" and s["dir"] == "r" and set(s.get("base") or ()) & local:
                continue                     # a file shipped with the code (prompts, templates, package data)
            if s["k"] in ("database", "files", "storage"):
                hit(city, s["k"], s["k"], path, s["dir"], s["line"], s["what"],
                    db_libs[0] if db_libs and s["k"] == "database" else None)
            else:
                kind = system_info(s["sys"])[0] if s["sys"] in SYSTEMS else s["k"]
                hit(city, kind, s["sys"] or OTHER, path, s["dir"], s["line"], s["what"], s["sys"])
        for t in py.get("sql_writes") or []:
            hit(city, "database", "database", path, "w", None, f"SQL zapis: {t}", db_libs[0] if db_libs else None)
        for t in py.get("sql_reads") or []:
            hit(city, "database", "database", path, "r", None, f"SQL odczyt: {t}", db_libs[0] if db_libs else None)
        http = rs.get("http")
        if http:
            hosts = list(rs.get("hosts") or [])
            if not hosts:
                for ref in rs.get("refs") or []:
                    hosts += urls.get(city, {}).get(ref, [])
            keys = sorted({system_of_host(h) for h in hosts})
            if not keys:
                toks = set(_TOKEN.findall(path.lower()))
                keys = sorted({HINTS[t] for t in toks if t in HINTS}) or [OTHER]
            for key in keys:
                kind = system_info(key)[0] if key != OTHER else "external"
                host = next((h for h in hosts if system_of_host(h) == key), None)
                hit(city, kind, key, path, "u", http["line"], http["what"] + (f" → {host}" if host else ""), host)
    for e in entities:                       # ORM readers (with a database call of their own) and writers
        for d, paths in (("r", e["_r"]), ("w", e["_w"])):
            for p in paths:
                if p in is_b and (d == "w" or p in own_db):
                    hit(city_of[p], "database", "database", p, d, None, f"{'zapis' if d == 'w' else 'odczyt'} "
                                                                       f"encji {e['name']}")
    # a quarry only where something is written; the outside systems of an island: the clearly identified ones with
    # most users, the rest folded into one resource
    for key in [k for k in groups if k[1] == "files" and not groups[k]["w"]]:
        del groups[key]
    by_city: dict[str, list[tuple]] = {}
    for key in groups:
        if key[1] == "external":
            by_city.setdefault(key[0], []).append(key)
    for city, keys in by_city.items():
        named = sorted((k for k in keys if k[2] != OTHER), key=lambda k: (-len(groups[k]["u"]), k[2]))
        for k in named[KEEP_EXTERNAL:]:
            g = groups.pop(k)
            o = groups.setdefault((city, "external", OTHER), {"r": set(), "w": set(), "u": set(), "ev": [],
                                                              "tech": {}, "rn": {}, "wn": {}})
            for x in ("r", "w", "u"):
                o[x] |= g[x]
            for x in ("rn", "wn"):
                for pth, n in g[x].items():
                    o[x][pth] = o[x].get(pth, 0) + n
            o["ev"] += g["ev"]
    out = []
    for (city, kind, key), g in sorted(groups.items()):
        if kind in KIND_NAME:
            name = KIND_NAME[kind]
        elif key == OTHER:
            name = OTHER_NAME
        else:
            name = system_info(key)[1]
        tech = max(g["tech"], key=lambda t: (g["tech"][t], t)) if g["tech"] else None
        if tech and tech.startswith("host:"):
            tech = tech[5:]
        if kind in ("external", "mail", "cache", "queue") and key in SYSTEMS and tech == key:
            tech = None
        seen, ev = set(), []
        for p, line, what in sorted(g["ev"], key=lambda e: (e[0], e[1] or 0)):
            if (p, what) in seen:
                continue
            seen.add((p, what))
            ev.append((p, line, what))
        first = {}
        for e in ev:                         # one piece of evidence per file first, then the rest
            first.setdefault(e[0], e)
        ev = list(first.values()) + [e for e in ev if first[e[0]] is not e]
        out.append({"id": "res-" + hash_fn(f"{city}:{kind}:{key}"), "city": city, "kind": kind, "name": name,
                    "tech": tech, "readers": sorted(g["r"]), "writers": sorted(g["w"]), "users": sorted(g["u"]),
                    "places": {"r": dict(sorted(g["rn"].items())), "w": dict(sorted(g["wn"].items()))},
                    "evidence": ev[:MAX_EVIDENCE],
                    "shapes": sorted(e["id"] for e in entities if (e["_r"] | e["_w"]) & g["u"]) if kind == "database"
                    else []})
    return out
