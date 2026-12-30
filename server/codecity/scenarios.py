"""Hypothetical pull requests from `local/scenarios/<project key>/*.json`: `{pr, steps?, events}` (contract shapes).

Optional extra in `pr`: `changes: [{path, status?, from?, additions?, deletions?}]` (`from` = old path of a rename); without `steps` the steps are derived
from `pr.changes`, or else from the files named by the events. Optional top-level `plan`: authored plan inputs
`{imports: [{from, to, status}], endpoints: [...], resources: [...]}` resolved by `planchanges.plan`. Optional top-level
`refactor: {moves, adds, deletes, rewires, note}`: a reorganisation of files; the turn then has the town after it
(refactor.py), its changes are derived from it unless `pr.changes` or `steps` are authored.

A file holding `{assessment: {kind: "package", path, sha, data}}` instead of `pr` is an example plan of an estate split
(docs/contract.md, "Estate split"): Friday's `data` shape, shown on the estate's card as "przykład (bez Friday)" and never
ordered (`load_plans`)."""
from __future__ import annotations

import json
import re
from pathlib import Path

from .friday import camel


def _sid(value, fallback: str) -> str:
    s = str(value or fallback)
    return s if s.startswith("s-") else "s-" + s


def load(scenarios_dir: Path, project: str) -> list[dict]:
    base = Path(scenarios_dir) / project
    if not base.is_dir():
        return []
    out = []
    for f in sorted(base.glob("*.json")):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict) or not isinstance(data.get("pr"), dict):
            continue
        pr = dict(data["pr"])
        pr["id"] = _sid(pr.get("id"), f.stem)
        events = []
        for i, e in enumerate(data.get("events") or []):
            if isinstance(e, dict):
                e = dict(e)
                e["id"] = _sid(e.get("id"), f"{f.stem}-{i}")
                events.append(e)
        out.append({"pr": pr, "steps": data.get("steps"), "events": events, "file": f.name,
                    "plan": data.get("plan") if isinstance(data.get("plan"), dict) else None,
                    "refactor": data.get("refactor")})
    return out


def find(scenarios_dir: Path, project: str, pr_id: str) -> dict | None:
    return next((s for s in load(scenarios_dir, project) if s["pr"]["id"] == pr_id), None)


def load_plans(scenarios_dir: Path, project: str) -> list[dict]:
    """Example package plans of the project: `{id: "x-<file stem>", kind, path, sha, data, file}`; malformed files are
    skipped (data keys in camelCase like Friday's API; snake_case from its database is accepted too)."""
    base = Path(scenarios_dir) / project
    if not base.is_dir():
        return []
    out = []
    for f in sorted(base.glob("*.json")):
        try:
            raw = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        a = raw.get("assessment") if isinstance(raw, dict) and "pr" not in raw else None
        if not isinstance(a, dict) or a.get("kind", "package") != "package" or not isinstance(a.get("data"), dict):
            continue
        path = a.get("path")
        if not isinstance(path, str) or not path.strip("/") or ".." in path.split("/"):
            continue
        sha = a.get("sha") if isinstance(a.get("sha"), str) else None
        out.append({"id": "x-" + (re.sub(r"[^A-Za-z0-9_-]+", "-", f.stem).strip("-") or "plan"), "kind": "package",
                    "path": path.strip("/"), "sha": sha, "data": camel(a["data"]), "file": f.name,
                    "finishedAt": a.get("at") if isinstance(a.get("at"), str) else None})
    return out


def find_plan(scenarios_dir: Path, project: str, pid: str) -> dict | None:
    return next((p for p in load_plans(scenarios_dir, project) if p["id"] == pid), None)
