"""Hypothetical pull requests from `local/scenarios/<project key>/*.json`: `{pr, steps?, events}` (contract shapes).

Optional extra in `pr`: `changes: [{path, status?, from?, additions?, deletions?}]` (`from` = old path of a rename); without `steps` the steps are derived
from `pr.changes`, or else from the files named by the events. Optional top-level `plan`: authored plan inputs
`{imports: [{from, to, status}], endpoints: [...], resources: [...]}` resolved by `planchanges.plan`. Optional top-level
`refactor: {moves, adds, deletes, rewires, note}`: a reorganisation of files; the turn then has the town after it
(refactor.py), its changes are derived from it unless `pr.changes` or `steps` are authored."""
from __future__ import annotations

import json
from pathlib import Path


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
