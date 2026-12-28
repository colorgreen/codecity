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


@dataclass
class Project:
    key: str
    name: str
    repo: Path
    ref: str
    friday_repo: str | None
    components: list[Component]
    roles: list[RoleRule] = field(default_factory=list)
    preview: Path | None = None        # a static Storybook build of the project (Previews), None without one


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

    def project(self, key: str) -> Project | None:
        return next((p for p in self.projects if p.key == key), None)


def _resolve(base: Path, value: str) -> Path:
    p = Path(value).expanduser()
    return p if p.is_absolute() else (base / p)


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
        for c in raw.get("components") or []:
            role = str(c.get("role") or "other")
            comps.append(Component(name=str(c["name"]), role=role if role in ROLES else "other",
                                   path=str(c.get("path") or "").strip("/"), stack=str(c.get("stack") or "")))
        if not comps:
            raise ConfigError(f"project {key!r} has no components")
        # `districts` (layout version 1) is ignored: areas always follow the directory tree
        roles = []
        for r in raw.get("roles") or []:
            kind = str(r.get("kind") or "")
            if kind not in BUILDING_KINDS:
                raise ConfigError(f"project {key!r}: unknown role kind {kind!r}")
            roles.append(RoleRule(match=[str(m) for m in r.get("match") or []], kind=kind))
        projects.append(Project(key=key, name=str(raw.get("name") or key), repo=_resolve(base, str(raw["repo"])),
                                ref=str(raw.get("ref") or "HEAD"), friday_repo=raw.get("friday_repo") or None,
                                components=comps, roles=roles,
                                preview=_resolve(base, str(raw["preview"])) if raw.get("preview") else None))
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
    )
