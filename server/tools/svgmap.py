"""Dev tool: dump a world as an SVG map (sea, river, islands, areas, buildings, roads by level, bridges, resources
with their links, flows).

    PYTHONPATH=server python3 server/tools/svgmap.py --config local/config.dev.toml ksef /tmp/ksef.svg
    PYTHONPATH=server python3 server/tools/svgmap.py --world world.json /tmp/map.svg

Options: --flows draws the flows on top, --no-labels hides the district names, --scale pixels per metre,
--focus AREA_PATH|CITY crops the map to that area or city (with a margin), --before WORLD_JSON marks what is new against that world
(estates outlined green, new or moved buildings outlined). Homesteads are drawn as their footprint (light), the house
(kind colour) and the annex plots (colour per annex kind); a sealed estate (`boundary.sealed`) gets a thick wall.
"""
from __future__ import annotations

import argparse
import html
import json
import sys

LEVEL_STYLE = {   # level -> (colour, width in metres)
    "bridge": ("#7a5230", None), "ferry": ("#2a6fb0", 1.2), "avenue": ("#f3efe2", 3.6),
    "lane": ("#e9e3cf", 1.6), "drive": ("#ddd6bf", 0.8),
}
RESOURCE_COLOUR = {"database": "#3d3d3d", "files": "#9c8f7a", "external": "#1f5f8b", "mail": "#c2185b",
                   "cache": "#7fd3e6", "queue": "#e67e22", "storage": "#8e6c3a"}
ANNEX_COLOUR = {"stories": "#7cb342", "tests": "#5c6bc0", "styles": "#ec407a", "fixtures": "#8d6e63",
                "docs": "#fdd835", "index": "#90a4ae"}
KIND_COLOUR = {
    "controller": "#b5651d", "service": "#8a6d3b", "repository": "#6b6b6b", "integration": "#c0392b",
    "job": "#a77b2c", "security": "#555a7a", "config": "#9b59b6", "entry": "#7f1d1d", "util": "#8f8f6f",
    "page": "#d35400", "component": "#e3a33b", "layout": "#6c3483", "hook": "#5d4037", "store": "#1f618d",
    "client": "#117a65", "infra": "#34495e", "other": "#a0a0a0",
}


def _pts(points, k: float, ox: float, oz: float) -> str:
    return " ".join(f"{(x - ox) * k:.1f},{(z - oz) * k:.1f}" for x, z in points)


def _rect(o: dict, k: float, ox: float, oz: float) -> str:
    return (f'x="{(o["x"] - ox) * k:.1f}" y="{(o["z"] - oz) * k:.1f}" width="{o["w"] * k:.1f}" '
            f'height="{o["d"] * k:.1f}"')


def render(w: dict, scale: float = 2.0, flows: bool = False, labels: bool = True, max_px: int = 1600,
           focus: str | None = None, before: dict | None = None) -> str:
    b = w["bounds"]
    x0, z0, x1, z1 = b["minX"], b["minZ"], b["maxX"], b["maxZ"]
    if focus:
        fa = next((a for a in w["areas"] if a["path"] == focus), None) or \
            next((c for c in w["cities"] if focus in (c["name"], c["id"])), None)
        if fa is None:
            raise SystemExit(f"no area or city {focus!r}")
        r, m = fa["rect"], 6.0
        x0, z0, x1, z1 = r["x"] - m, r["z"] - m, r["x"] + r["w"] + m, r["z"] + r["d"] + m
    ox, oz = x0, z0
    span = max(x1 - x0, z1 - z0, 1.0)
    k = min(scale if not focus else max(scale, 8.0), max_px / span)
    W, H = (x1 - ox) * k, (z1 - oz) * k
    old_areas = {a["path"] for a in before["areas"]} if before else set()
    old_b = {x["path"]: (x["x"], x["z"]) for x in before["buildings"]} if before else {}
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W:.0f}" height="{H:.0f}" '
           f'viewBox="0 0 {W:.1f} {H:.1f}">', f'<rect width="100%" height="100%" fill="#9cc7e4"/>']
    t = w.get("terrain") or {}
    for isl in t.get("islands", []):
        out.append(f'<polygon points="{_pts(isl["outline"], k, ox, oz)}" fill="#bcd99a" stroke="#e8dcb0" '
                   f'stroke-width="{1.5 * k:.1f}"/>')
    rv = t.get("river")
    if rv:
        out.append(f'<polyline points="{_pts(rv["points"], k, ox, oz)}" fill="none" stroke="#7fb6dd" '
                   f'stroke-width="{rv["width"] * k:.1f}" stroke-linecap="round" stroke-linejoin="round" '
                   f'opacity="0.85"/>')
    for a in sorted(w["areas"], key=lambda a: a["depth"]):
        r = a["rect"]
        fill = "#d9e7c0" if a["depth"] == 0 else "#e6eed3"
        if a.get("central"):
            fill = "#e8e1c4"
        out.append(f'<rect x="{(r["x"] - ox) * k:.1f}" y="{(r["z"] - oz) * k:.1f}" width="{r["w"] * k:.1f}" '
                   f'height="{r["d"] * k:.1f}" rx="{1.5 * k:.1f}" fill="{fill}" stroke="#9aa77a" '
                   f'stroke-width="{0.3 * k:.2f}"' + (' stroke-dasharray="4 2"' if a.get("moved") else "") + '/>')
    walls = []                                         # drawn over the roads: a sealed estate's wall, new estates
    for a in w["areas"]:
        r = a["rect"]
        if (a.get("boundary") or {}).get("sealed"):
            walls.append(f'<rect x="{(r["x"] - ox) * k:.1f}" y="{(r["z"] - oz) * k:.1f}" width="{r["w"] * k:.1f}" '
                         f'height="{r["d"] * k:.1f}" rx="{1.5 * k:.1f}" fill="none" stroke="#6d4c41" '
                         f'stroke-width="{max(2.0, 0.9 * k):.1f}" opacity="0.8"/>')
        if before is not None and a["path"] not in old_areas:
            walls.append(f'<rect x="{(r["x"] - ox) * k:.1f}" y="{(r["z"] - oz) * k:.1f}" width="{r["w"] * k:.1f}" '
                         f'height="{r["d"] * k:.1f}" rx="{1.5 * k:.1f}" fill="none" stroke="#2e7d32" '
                         f'stroke-width="{max(2.0, 0.6 * k):.1f}" stroke-dasharray="6 3"/>')
    segs = w["network"]["segments"]
    order = {"drive": 0, "lane": 1, "avenue": 2, "ferry": 3, "bridge": 4}
    bwidth = {br["segmentId"]: br["width"] for br in t.get("bridges", [])}
    for s in sorted(segs, key=lambda s: order.get(s["level"], 0)):
        col, wd = LEVEL_STYLE.get(s["level"], ("#000", 1.0))
        if s["level"] == "bridge":
            wd = bwidth.get(s["id"], 3.0)
        if s["level"] in ("avenue", "lane"):
            out.append(f'<polyline points="{_pts(s["points"], k, ox, oz)}" fill="none" stroke="#b9ae8c" '
                       f'stroke-width="{(wd + 0.6) * k:.1f}" stroke-linecap="round" stroke-linejoin="round"/>')
        dash = ' stroke-dasharray="6 4"' if s["level"] == "ferry" else ""
        out.append(f'<polyline points="{_pts(s["points"], k, ox, oz)}" fill="none" stroke="{col}" '
                   f'stroke-width="{wd * k:.1f}" stroke-linecap="{"butt" if s["level"] == "bridge" else "round"}" '
                   f'stroke-linejoin="round"{dash}/>')
    out.extend(walls)
    for bd in w["buildings"]:
        col = KIND_COLOUR.get(bd["kind"], "#999")
        if bd.get("annexes"):
            out.append(f'<rect {_rect(bd, k, ox, oz)} fill="#f4f1e6" stroke="#c9c2a8" stroke-width="0.5"/>')
            out.append(f'<rect {_rect(bd["house"], k, ox, oz)} fill="{col}"/>')
            for an in bd["annexes"]:
                out.append(f'<rect {_rect(an, k, ox, oz)} fill="{ANNEX_COLOUR.get(an["kind"], "#bbb")}" '
                           f'stroke="#fff" stroke-width="0.4"/>')
        else:
            out.append(f'<rect {_rect(bd, k, ox, oz)} fill="{col}"/>')
        if before is not None and old_b.get(bd["path"]) != (bd["x"], bd["z"]):
            out.append(f'<rect {_rect(bd, k, ox, oz)} fill="none" stroke="#2e7d32" '
                       f'stroke-width="{max(1.5, 0.4 * k):.1f}"/>')
        if focus and labels:
            out.append(f'<text x="{(bd["x"] + bd["w"] / 2 - ox) * k:.1f}" y="{(bd["z"] + bd["d"] - oz) * k + 9:.1f}" '
                       f'font-family="sans-serif" font-size="8" text-anchor="middle" '
                       f'fill="#333">{html.escape(bd["name"][:22])}</text>')
    for g in w["gates"]:
        s = g["width"] * k / 2
        out.append(f'<rect x="{(g["x"] - ox) * k - s:.1f}" y="{(g["z"] - oz) * k - s:.1f}" width="{2 * s:.1f}" '
                   f'height="{2 * s:.1f}" fill="#4a2f1b" stroke="#fff" stroke-width="0.6"/>')
    for r in w.get("resources", []):
        col = RESOURCE_COLOUR.get(r["kind"], "#555")
        out.append(f'<rect x="{(r["x"] - ox) * k:.1f}" y="{(r["z"] - oz) * k:.1f}" width="{r["w"] * k:.1f}" '
                   f'height="{r["d"] * k:.1f}" rx="{2 * k:.1f}" fill="{col}" stroke="#222" stroke-width="0.8"/>')
        if labels:
            out.append(f'<text x="{(r["x"] + r["w"] / 2 - ox) * k:.1f}" y="{(r["z"] + r["d"] - oz) * k + 10:.1f}" '
                       f'font-family="sans-serif" font-size="{max(8, 2.6 * k):.0f}" text-anchor="middle" '
                       f'fill="#222">{html.escape(r["name"][:24])}</text>')
        for ln in r["links"]:
            if len(ln["points"]) > 1:
                out.append(f'<polyline points="{_pts(ln["points"], k, ox, oz)}" fill="none" stroke="{col}" '
                           f'stroke-width="{0.8 * k:.1f}" opacity="0.6" stroke-dasharray="'
                           f'{"2 2" if "bypass" in ln["flags"] else "none"}"/>')
    if flows:
        for f in w["flows"]:
            if len(f["points"]) < 2:
                continue
            col = "#c0392b" if set(f["flags"]) & {"mutual", "cycle", "upward"} else "#2c3e50"
            wd = 0.6 + 0.25 * min(12, (f["imports"] + f["calls"]) ** 0.5)
            out.append(f'<polyline points="{_pts(f["points"], k, ox, oz)}" fill="none" stroke="{col}" '
                       f'stroke-width="{wd * k:.1f}" opacity="0.45" stroke-linejoin="round"/>')
    if labels:
        for a in w["areas"]:
            if a["depth"] != 0 and not (focus and a["path"].startswith(focus)):
                continue
            r = a["rect"]
            out.append(f'<text x="{(r["x"] + r["w"] / 2 - ox) * k:.1f}" y="{(r["z"] - oz) * k - 3:.1f}" '
                       f'font-family="sans-serif" font-size="{max(9, 3.2 * k):.0f}" text-anchor="middle" '
                       f'fill="#2d3a1e">{html.escape(a["name"][:28])}</text>')
    out.append("</svg>")
    return "\n".join(out)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config")
    ap.add_argument("--world")
    ap.add_argument("--flows", action="store_true")
    ap.add_argument("--no-labels", action="store_true")
    ap.add_argument("--scale", type=float, default=2.0)
    ap.add_argument("--focus")
    ap.add_argument("--before")
    ap.add_argument("args", nargs="+")
    a = ap.parse_args(argv)
    if a.world:
        with open(a.world, encoding="utf-8") as fh:
            w = json.load(fh)
        dest = a.args[-1]
    else:
        from codecity import config as cfg
        from codecity.store import Store
        from codecity.world import WorldService
        conf = cfg.load(a.config)
        project = conf.project(a.args[0])
        if project is None:
            print(f"unknown project {a.args[0]!r}", file=sys.stderr)
            return 2
        w = WorldService(Store(conf.state_db)).get(project)[0].world
        dest = a.args[1]
    with open(dest, "w", encoding="utf-8") as fh:
        before = None
        if a.before:
            with open(a.before, encoding="utf-8") as bf:
                before = json.load(bf)
        fh.write(render(w, a.scale, a.flows, not a.no_labels, focus=a.focus, before=before))
    return 0


if __name__ == "__main__":
    sys.exit(main())
