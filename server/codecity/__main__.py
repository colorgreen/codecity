"""CLI: `python3 -m codecity serve --config <path>`, `python3 -m codecity scan --config <path> <project>` and
`python3 -m codecity version`."""
from __future__ import annotations

import argparse
import sys
import time

from . import VERSION
from . import config as cfg
from .store import Store


def _scan(args) -> int:
    from .world import WorldService
    conf = cfg.load(args.config)
    project = conf.project(args.project)
    if project is None:
        print(f"unknown project {args.project!r}; known: {', '.join(p.key for p in conf.projects)}", file=sys.stderr)
        return 2
    store = Store(conf.state_db)
    svc = WorldService(store)
    t0 = time.time()
    built, sc, _ = svc.get(project, force=True)
    total = time.time() - t0
    w = built.world
    by_kind: dict[str, int] = {}
    for s in w["smells"]:
        by_kind[s["kind"]] = by_kind.get(s["kind"], 0) + 1
    kinds: dict[str, int] = {}
    for b in w["buildings"]:
        kinds[b["kind"]] = kinds.get(b["kind"], 0) + 1
    print(f"project {project.key} @ {project.ref} = {sc.sha[:12]}")
    print(f"scan {sc.timings['total']:.2f}s (analyzed {sc.analyzed}, cached {sc.cached}), world {total:.2f}s total")
    print(f"cities {len(w['cities'])}, areas {len(w['areas'])}, buildings {len(w['buildings'])} "
          f"({', '.join(f'{k} {v}' for k, v in sorted(kinds.items()))})")
    for c in w["cities"]:
        na = sum(1 for d in w["areas"] if d["cityId"] == c["id"])
        r = c["rect"]
        print(f"  city {c['name']} ({c['role']}): {c['stats']['buildings']} buildings, {na} areas, "
              f"nloc {c['stats']['nloc']}, rect {r['w']:.0f} x {r['d']:.0f}")
    shapes: dict[str, int] = {}
    for s in w["shapes"]:
        shapes[s["kind"]] = shapes.get(s["kind"], 0) + 1
    print(f"gates {len(w['gates'])}, endpoints {w['stats']['endpoints']}, shapes {len(w['shapes'])} "
          f"({', '.join(f'{k} {v}' for k, v in sorted(shapes.items()))}), routes {len(w['routes'])}, "
          f"roads {len(w['roads'])} ({sum(1 for r in w['roads'] if r['cargo'])} with cargo), "
          f"shared buildings {sum(1 for b in w['buildings'] if b['shared'])}")
    print(f"functions {w['stats']['functions']}, overCc {w['stats']['overCc']}, smells {len(w['smells'])} "
          f"({', '.join(f'{k} {v}' for k, v in sorted(by_kind.items()))})")
    levels: dict[str, int] = {}
    for s in w["network"]["segments"]:
        levels[s["level"]] = levels.get(s["level"], 0) + 1
    flags: dict[str, int] = {}
    for f in w["flows"]:
        for x in f["flags"]:
            flags[x] = flags.get(x, 0) + 1
    print(f"network {len(w['network']['nodes'])} nodes, {len(w['network']['segments'])} segments "
          f"({', '.join(f'{k} {v}' for k, v in sorted(levels.items()))}); flows {len(w['flows'])} "
          f"({', '.join(f'{k} {v}' for k, v in sorted(flags.items())) or 'no flags'}); world {len(built.raw)} bytes")
    t = w["terrain"]
    piers = sum(1 for b in t["bridges"] if b["toCityId"] is None)
    print(f"terrain {len(t['islands'])} islands, {len(t['bridges']) - piers} bridges, {piers} piers, "
          f"{sum(1 for g in w['gates'] if g['bridgeId'] is None)} gates without a bridge")
    for r in w["resources"]:
        print(f"  resource {r['kind']} {r['name']!r} ({r['tech'] or '-'}) on {r['cityId']}: {len(r['users'])} users, "
              f"{len(r['links'])} links ({sum(1 for l in r['links'] if 'bypass' in l['flags'])} bypass)")
    store.close()
    return 0


def _serve(args) -> int:
    from .server import serve
    conf = cfg.load(args.config)
    serve(conf, host=args.host or conf.host, port=args.port or conf.port)
    return 0


def _version(args) -> int:
    print(VERSION)
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="codecity")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="serve the JSON API and the web client")
    s.add_argument("--config", required=True)
    s.add_argument("--host")
    s.add_argument("--port", type=int)
    s.set_defaults(fn=_serve)
    c = sub.add_parser("scan", help="scan one project and print a summary")
    c.add_argument("--config", required=True)
    c.add_argument("project")
    c.set_defaults(fn=_scan)
    v = sub.add_parser("version", help="print the release version (`dev` outside a packaged release)")
    v.set_defaults(fn=_version)
    args = ap.parse_args(argv)
    try:
        return args.fn(args)
    except cfg.ConfigError as e:
        print(f"config error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
