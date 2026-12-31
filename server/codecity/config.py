"""Configuration (`local/config.toml`, see docs/contract.md)."""
from __future__ import annotations

import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

# Root of Code City itself (the directory holding `server/` and `web/`): relative paths in the config are resolved
# against it, unless env `CODECITY_HOME` is set (an installed release keeps its state outside the release directory).
APP_ROOT = Path(__file__).resolve().parents[2]
HOME_ENV = "CODECITY_HOME"

ROLES = ("backend", "frontend", "infra", "other")


class ConfigError(ValueError):
    pass


@dataclass
class Component:
    name: str
    role: str
    path: str          # repo-relative directory, no leading/trailing slash ("" = whole repo)
    stack: str


BUILDING_KINDS = ("controller", "service", "repository", "integration", "job", "security", "config", "entry", "util",
                  "page", "component", "layout", "hook", "store", "client", "infra", "other")


@dataclass
class RoleRule:
    match: list[str]
    kind: str


@dataclass(frozen=True)
class FridayRepos:
    """`friday_repo` of a project of several repositories: (Friday's name, mount) of each (fridaymulti.py)."""
    parts: tuple[tuple[str, str], ...]

    @property
    def names(self) -> list[str]:
        return [r for r, _m in self.parts]


@dataclass
class Project:
    key: str
    name: str
    repo: Path
    ref: str
    friday_repo: str | FridayRepos | None
    components: list[Component]
    roles: list[RoleRule] = field(default_factory=list)
    preview: Path | None = None        # a static Storybook build of the project (Previews), None without one
    mirror: bool = False               # read from Code City's own bare mirror (`repo` below), see "Freshness"
    checkout: Path | None = None       # with `mirror`: the configured checkout (only the source of the origin URL)
    configured_ref: str | None = None  # with `mirror`: the ref as configured (`origin/main`); `ref` is the mirror's
    mirror_url: str | None = None      # with `mirror`: clone from this URL instead of the checkout's remote.origin.url
    friday_app: str | None = None      # Friday's project (app) name for prod mode; None: read from Friday's database
    prod: bool = True                  # prod mode may be used for this project; false: none of its clicks reach Friday
    ask_friday: bool = True            # "Zgłoś do Friday" may send (prod mode); false for discreet projects: preview only
    mounts: dict[str, Path] = field(default_factory=dict)  # several repositories: mount (component name) -> clone
    snapshots: Path | None = None      # with `mounts`: the file with the snapshot ids (multirepo.py)


def mirror_ref(ref: str) -> str:
    """The configured ref in a bare mirror: `origin/<b>` and `refs/remotes/origin/<b>` are the mirror's
    `refs/heads/<b>`; anything else (`HEAD`, a tag, `main`) stays."""
    for prefix in ("refs/remotes/origin/", "origin/"):
        if ref.startswith(prefix) and len(ref) > len(prefix):
            return "refs/heads/" + ref[len(prefix):]
    return ref


@dataclass
class Config:
    host: str
    port: int
    state_db: Path
    friday_db: Path | None
    crews: int
    scenarios_dir: Path
    web_dist: Path
    projects: list[Project]
    watch_seconds: int = 30            # the freshness watcher's interval; 0 = off
    fetch_minutes: int = 10            # mirrors without Friday data are fetched this often
    mirrors_dir: Path | None = None
    friday_api: str | None = None      # prod mode: base URL of Friday's GUI API (`[friday] api`)
    prod_token_file: Path | None = None  # prod mode: file with the token the browser must send (`[friday] prod_token_file`)
    friday_orders: bool = False        # `[friday] orders`: findings of a file may become issues and work (findings.py)
    friday_assess: bool = False        # `[friday] assess`: refactor assessments may be ordered from Friday (assess.py)
    friday_gui: str | None = None      # prod mode: base URL of Friday's GUI for links (`[friday] gui_url`, optional)

    def project(self, key: str) -> Project | None:
        return next((p for p in self.projects if p.key == key), None)


def _resolve(base: Path, value: str) -> Path:
    p = Path(value).expanduser()
    return p if p.is_absolute() else (base / p)


def _mounts(key: str, raw: dict, base: Path) -> tuple[dict[str, Path], FridayRepos | None]:
    """The repositories of a project whose components have their own `repo`, mounted at the component's name; ({}, None)
    for a project of one repository."""
    comps = raw.get("components") or []
    own = [c for c in comps if c.get("repo")]
    if not own:
        return {}, None
    if len(own) != len(comps) or raw.get("repo") or raw.get("friday_repo"):
        raise ConfigError(f"project {key!r}: either one repo and friday_repo of the project, or a repo of every component")
    mounts: dict[str, Path] = {}
    for c in own:
        name, repo = str(c["name"]), _resolve(base, str(c["repo"]))
        if not name or "/" in name or name in (".", "..") or name in mounts:
            raise ConfigError(f"project {key!r}: component name {name!r} must be unique and a plain directory name")
        if repo in mounts.values():
            raise ConfigError(f"project {key!r}: two components with the same repo {repo}")
        mounts[name] = repo
    parts = tuple((str(c["friday_repo"]), str(c["name"])) for c in own if c.get("friday_repo"))
    return mounts, FridayRepos(parts) if parts else None


def _component_path(c: dict, mounts: dict) -> str:
    path = str(c.get("path") or "").strip("/")
    return "/".join(x for x in (str(c["name"]), path) if x) if mounts else path


def home(app_root: Path = APP_ROOT) -> Path:
    """Base of relative config paths: `CODECITY_HOME` when set (non-empty), else `app_root`."""
    value = os.environ.get(HOME_ENV, "")
    return Path(value).expanduser().absolute() if value else app_root


def load(path: str | Path, app_root: Path = APP_ROOT) -> Config:
    path = Path(path)
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as e:
        raise ConfigError(f"cannot read config {path}: {e}") from None
    return parse(data, app_root)


def parse(data: dict, app_root: Path = APP_ROOT) -> Config:
    base = home(app_root)
    server = data.get("server") or {}
    mirrors = base / "local" / "mirrors"            # Code City's own bare mirrors (`mirror = true`)
    friday = data.get("friday") or {}
    game = data.get("game") or {}
    projects = []
    seen = set()
    for raw in data.get("project") or []:
        key = str(raw.get("key") or "").strip()
        if not key or not key.replace("-", "").replace("_", "").isalnum():
            raise ConfigError(f"project key must be alphanumeric: {key!r}")
        if key in seen:
            raise ConfigError(f"duplicate project key {key!r}")
        seen.add(key)
        comps = []
        mounts, friday_repos = _mounts(key, raw, base)
        for c in raw.get("components") or []:
            role = str(c.get("role") or "other")
            comps.append(Component(name=str(c["name"]), role=role if role in ROLES else "other",
                                   path=_component_path(c, mounts), stack=str(c.get("stack") or "")))
        if not comps:
            raise ConfigError(f"project {key!r} has no components")
        # `districts` (layout version 1) is ignored: areas always follow the directory tree
        roles = []
        for r in raw.get("roles") or []:
            kind = str(r.get("kind") or "")
            if kind not in BUILDING_KINDS:
                raise ConfigError(f"project {key!r}: unknown role kind {kind!r}")
            roles.append(RoleRule(match=[str(m) for m in r.get("match") or []], kind=kind))
        repo = next(iter(mounts.values())) if mounts else _resolve(base, str(raw["repo"]))
        ref = str(raw.get("ref") or "HEAD")
        mirror = raw.get("mirror", False)
        if not isinstance(mirror, bool):
            raise ConfigError(f"project {key!r}: mirror must be true or false")
        mirror_url = str(raw.get("mirror_url") or "").strip() or None
        ask = raw.get("ask_friday", not mounts)
        if not isinstance(ask, bool):
            raise ConfigError(f"project {key!r}: ask_friday must be true or false")
        prod = raw.get("prod", not mounts)
        if not isinstance(prod, bool):
            raise ConfigError(f"project {key!r}: prod must be true or false")
        if mounts and (ask or prod or mirror):
            raise ConfigError(f"project {key!r}: ask_friday, prod and mirror are not available with a repo per component")
        projects.append(Project(key=key, name=str(raw.get("name") or key),
                                repo=mirrors / f"{key}.git" if mirror else repo,
                                ref=mirror_ref(ref) if mirror else ref, friday_repo=friday_repos if mounts else raw.get("friday_repo") or None,
                                components=comps, roles=roles,
                                preview=_resolve(base, str(raw["preview"])) if raw.get("preview") else None,
                                mirror=mirror, checkout=repo if mirror else None,
                                configured_ref=ref if mirror else None, mirror_url=mirror_url if mirror else None,
                                friday_app=str(raw["friday_app"]) if raw.get("friday_app") else None,
                                ask_friday=ask, prod=prod, mounts=mounts,
                                snapshots=base / "local" / "snapshots" / f"{key}.json" if mounts else None))
    orders = friday.get("orders", False)
    if not isinstance(orders, bool):
        raise ConfigError("friday.orders must be true or false")
    assess = friday.get("assess", False)
    if not isinstance(assess, bool):
        raise ConfigError("[friday] assess must be true or false")
    crews = int(game.get("crews", server.get("crews", 3)))
    return Config(
        host=str(server.get("host") or "127.0.0.1"),
        port=int(server.get("port") or 8791),
        state_db=_resolve(base, str(server.get("state_db") or "local/codecity.db")),
        friday_db=_resolve(base, str(friday["db"])) if friday.get("db") else None,
        crews=max(0, crews),
        scenarios_dir=_resolve(base, str(server.get("scenarios") or "local/scenarios")),
        # the default client is the one shipped next to the server; only an explicit path follows CODECITY_HOME
        web_dist=_resolve(base, str(server["web_dist"])) if server.get("web_dist") else app_root / "web" / "dist",
        projects=projects,
        watch_seconds=max(0, int(server.get("watch_seconds", 30))),
        fetch_minutes=max(1, int(server.get("fetch_minutes", 10))),
        mirrors_dir=mirrors,
        friday_api=str(friday["api"]).rstrip("/") if friday.get("api") else None,
        prod_token_file=_resolve(base, str(friday["prod_token_file"])) if friday.get("prod_token_file") else None,
        friday_assess=assess,
        friday_orders=orders,
        friday_gui=str(friday["gui_url"]).rstrip("/") if friday.get("gui_url") else None,
    )
