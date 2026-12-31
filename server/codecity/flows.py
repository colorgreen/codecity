"""Flows between areas and cities, their architecture flags, `tangle` smells and bundled streets
(docs/contract.md, "Road network", `Flow`, `Street`, `Smell`).

Levels. A flow aggregates the imports (roads) and endpoint calls (routes) between two *sibling* areas: two districts
(top-level areas) of one city, or two sub-areas one level down inside one district; and between two cities (area ids
null). An import or call counts at the highest level where its two ends differ: cities, else districts, else the
sub-areas of their common district (imports from or to a district's own buildings are not counted one level down).
Calls inside one city count only when a component holds both callers and handlers.

Flags (per ordered pair, imports only unless said otherwise):
- `mutual`: imports run both ways between the two areas. When the directions are lopsided (weaker / stronger below
  MUTUAL_BALANCED) only the weaker direction is flagged (those are the imports to cut); balanced, both are. Every flow
  carries `reverse` = the opposite-direction flow between the same pair (`{flowId, imports}`) or None;
- `cycle`: the flow closes a longer cycle of areas. Inside a strongly connected component of three or more sibling
  areas of the import graph every import lies on some cycle, so only the flows against the component's dominant
  direction are flagged: its areas are ordered by import balance (imports made minus imports received, highest
  first, i.e. top layer first) and a flow from a later area to an earlier one is flagged when it lies on a cycle of
  at least three areas. These are the imports to remove to break the cycle;
- `cross-city`: imports (not calls) between two cities;
- `upward`: a lower layer imports a higher one. Every building kind has a layer, top to bottom: backend
  entry/controller (0), service/job/security (1), repository/integration/client (2), util/config (3); frontend
  entry/page (0), component/layout (1), hook/store/client (2), util/config (3); `other` and `infra` have none. An
  import goes up when the importer's layer is below the imported file's. A flow is upward when at least
  UPWARD_MIN of its imports go up and they are at least two thirds of its imports that change layer; and a flow from
  a central-quarter district to a district outside it is upward too (the shared quarter must not depend on
  features). (Areas with mostly shared buildings are not used for this: on real data that flags pages importing
  components.)

Composition root. An import whose importing building has kind `entry` (the application's startup file wiring routers,
schedulers and services together) is wiring: it counts in `imports`, in the cargo and on the map, and in `wiring`, but
not for `mutual`, `cycle`, `upward` or `tangle` smells (a direction left with no other import is absent for those).

Tangles. One `tangle` smell per pair of sibling areas importing each other and one per strongly connected component
of three or more sibling areas. A component of three or more is `bad`; a pair is `bad` when the weaker direction has
at least TANGLE_BAD_MIN imports, else `warn`. The smell lists the areas in `areaIds` and, in `buildingIds`, the
buildings at both ends of the imports where the fix usually is: a pair's weaker direction, a cycle's `cycle` flows.
"""
from __future__ import annotations

from collections import Counter

from .layout import short_hash

UPWARD_MIN = 2
MUTUAL_BALANCED = 0.5      # weaker / stronger direction at or above this: both directions are `mutual`
TANGLE_BAD_MIN = 5
CARGO_TOP = 12
LAYER_BACK = {"entry": 0, "controller": 0, "service": 1, "job": 1, "security": 1, "repository": 2, "integration": 2,
              "client": 2, "config": 3, "util": 3}
LAYER_FRONT = {"entry": 0, "page": 0, "component": 1, "layout": 1, "hook": 2, "store": 2, "client": 2, "config": 3,
               "util": 3}


def sccs(graph: dict[str, set[str]]) -> list[list[str]]:
    """Tarjan's strongly connected components (iterative)."""
    index, low, on, stack, out = {}, {}, set(), [], []
    counter = [0]
    for root in sorted(graph):
        if root in index:
            continue
        work = [(root, iter(sorted(graph.get(root, ()))))]
        index[root] = low[root] = counter[0]
        counter[0] += 1
        stack.append(root)
        on.add(root)
        while work:
            v, it = work[-1]
            nxt = next(it, None)
            if nxt is not None:
                if nxt not in graph:
                    continue
                if nxt not in index:
                    index[nxt] = low[nxt] = counter[0]
                    counter[0] += 1
                    stack.append(nxt)
                    on.add(nxt)
                    work.append((nxt, iter(sorted(graph.get(nxt, ())))))
                elif nxt in on:
                    low[v] = min(low[v], index[nxt])
                continue
            work.pop()
            if work:
                low[work[-1][0]] = min(low[work[-1][0]], low[v])
            if low[v] == index[v]:
                comp = []
                while True:
                    w = stack.pop()
                    on.discard(w)
                    comp.append(w)
                    if w == v:
                        break
                out.append(comp)
    return out


class AreaIndex:
    """Area chains and the bundling rules shared by flows and streets."""

    def __init__(self, areas: list[dict], buildings: list[dict]):
        self.area = {a["id"]: a for a in areas}
        self.chain: dict[str, list[str]] = {}
        for a in areas:
            c, cur = [], a
            while cur is not None:
                c.append(cur["id"])
                cur = self.area.get(cur["parentId"]) if cur["parentId"] else None
            self.chain[a["id"]] = c[::-1]                  # district first
        self.b_area = {b["id"]: b["areaId"] for b in buildings}
        self.b_city = {b["id"]: b["cityId"] for b in buildings}
        self.b_kind = {b["id"]: b["kind"] for b in buildings}
        self.b_path = {b["id"]: b["path"] for b in buildings}

    def bchain(self, bid: str) -> list[str]:
        return self.chain.get(self.b_area.get(bid), [])

    def inside(self, bid: str, aid: str) -> bool:
        return aid in self.bchain(bid)

    def sides(self, u: str, v: str) -> tuple[tuple[str, str], tuple[str, str]]:
        """Ports of the bundled street of an import u -> v: the sibling estates (or buildings) just below the lowest
        common area of both ends; districts for imports between cities."""
        cu, cv = self.bchain(u), self.bchain(v)
        if self.b_city.get(u) != self.b_city.get(v) or not cu or not cv:
            return ("area", cu[0]) if cu else ("building", u), ("area", cv[0]) if cv else ("building", v)
        k = 0
        while k < len(cu) and k < len(cv) and cu[k] == cv[k]:
            k += 1
        return (("area", cu[k]) if k < len(cu) else ("building", u),
                ("area", cv[k]) if k < len(cv) else ("building", v))


def _level_key(idx: AreaIndex, u: str, v: str):
    """Sibling pair an import or call between buildings u and v counts for (None: same area at both levels)."""
    cu, cv = idx.b_city.get(u), idx.b_city.get(v)
    if cu is None or cv is None:
        return None
    if cu != cv:
        return ("city", cu, cv)
    au, av = idx.bchain(u), idx.bchain(v)
    if not au or not av:
        return None
    if au[0] != av[0]:
        return ("area", au[0], av[0])
    if len(au) > 1 and len(av) > 1 and au[1] != av[1]:
        return ("area", au[1], av[1])
    return None


def _layer(kind: str, role: str):
    return (LAYER_FRONT if role == "frontend" else LAYER_BACK).get(kind)


def _closing(comp: list[str], agg: dict) -> set[tuple[str, str]]:
    """Flows of a strongly connected component that run against its dominant order and lie on a cycle of 3+."""
    members = set(comp)
    w = {(a, b): agg[("area", a, b)]["core"] for a in comp for b in comp if a != b and ("area", a, b) in agg and
         agg[("area", a, b)]["core"]}
    bal = {a: sum(n for (x, _y), n in w.items() if x == a) - sum(n for (_x, y), n in w.items() if y == a) for a in comp}
    rank = {a: i for i, a in enumerate(sorted(comp, key=lambda a: (-bal[a], a)))}
    out = set()
    for (a, b) in w:
        if rank[a] <= rank[b]:
            continue
        # a cycle of three or more through a -> b: b reaches a without the direct edge b -> a
        seen, stack = {b}, [b]
        while stack:
            x = stack.pop()
            for (p, q) in w:
                if p == x and q not in seen and q in members and not (p == b and q == a):
                    seen.add(q)
                    stack.append(q)
        if a in seen:
            out.add((a, b))
    return out


def build_flows(idx: AreaIndex, roads: list[dict], routes: list[dict], city_role: dict[str, str]):
    """Flows (without geometry: `_from`/`_to` ports for routing) and tangle smells."""
    agg: dict[tuple, dict] = {}

    def entry(key):
        e = agg.get(key)
        if e is None:
            e = agg[key] = {"imports": 0, "core": 0, "wiring": 0, "calls": 0, "cargo": Counter(), "up": 0, "down": 0, "pairs": []}
        return e

    for r in roads:
        key = _level_key(idx, r["from"], r["to"])
        if key is None:
            continue
        e = entry(key)
        e["imports"] += 1
        e["cargo"].update(r["cargo"])
        if idx.b_kind.get(r["from"]) == "entry":
            e["wiring"] += 1                               # composition root: not an architecture violation
            continue
        e["core"] += 1
        e["pairs"].append((r["from"], r["to"]))
        role = city_role.get(idx.b_city[r["from"]], "")
        lu, lv = _layer(idx.b_kind.get(r["from"], ""), role), _layer(idx.b_kind.get(r["to"], ""), role)
        if lu is not None and lv is not None:
            if lu > lv:
                e["up"] += 1
            elif lu < lv:
                e["down"] += 1
    for r in routes:
        key = _level_key(idx, r["fromBuildingId"], r["toBuildingId"])
        if key is None:
            continue
        e = entry(key)
        e["calls"] += 1
        e["cargo"].update(x for x in (r["cargo"].get("request"), r["cargo"].get("response")) if x)

    # sibling import graphs (parent = city for districts, district for sub-areas)
    graphs: dict[str, dict[str, set[str]]] = {}
    for (lvl, a, b), e in agg.items():
        if lvl == "area" and e["core"]:
            parent = idx.area[a]["parentId"] or idx.area[a]["cityId"]
            g = graphs.setdefault(parent, {})
            g.setdefault(a, set()).add(b)
            g.setdefault(b, set())
    cycles: list[list[str]] = []
    closing: set[tuple[str, str]] = set()
    for parent in sorted(graphs):
        for comp in sccs(graphs[parent]):
            if len(comp) >= 3:
                cycles.append(sorted(comp))
                closing |= _closing(sorted(comp), agg)

    flows = []
    for (lvl, a, b) in sorted(agg):
        e = agg[(lvl, a, b)]
        flags = []
        back = agg.get((lvl, b, a))
        if lvl == "area":
            if e["core"] and back and back["core"]:
                lo, hi = sorted((e["core"], back["core"]))
                if lo / hi >= MUTUAL_BALANCED or e["core"] < back["core"]:
                    flags.append("mutual")
            if (a, b) in closing:
                flags.append("cycle")
            up = e["up"] >= UPWARD_MIN and 3 * e["up"] >= 2 * (e["up"] + e["down"])
            central = idx.area[a].get("central") and not idx.area[b].get("central") and e["core"] > 0
            if up or central:
                flags.append("upward")
            fc, tc = idx.area[a]["cityId"], idx.area[b]["cityId"]
            src, dst = ("area", a), ("area", b)
            fa, ta = a, b
        else:
            if e["imports"]:
                flags.append("cross-city")
            fc, tc = a, b
            src, dst = ("city", a), ("city", b)
            fa = ta = None
        cargo = [s for s, _n in sorted(e["cargo"].items(), key=lambda kv: (-kv[1], kv[0]))[:CARGO_TOP]]
        flows.append({"id": "f-" + short_hash(f"{a}>{b}"), "fromAreaId": fa, "toAreaId": ta, "fromCityId": fc,
                      "toCityId": tc, "imports": e["imports"], "wiring": e["wiring"], "calls": e["calls"],
                      "cargo": cargo,
                      "points": [], "segments": [], "flags": flags,
                      "reverse": {"flowId": "f-" + short_hash(f"{b}>{a}"), "imports": back["imports"]} if back else None,
                      "_from": src, "_to": dst})

    def name(aid):
        return idx.area[aid]["path"] or idx.area[aid]["name"]

    smells = []
    done = set()
    for (lvl, a, b), e in sorted(agg.items()):
        if lvl != "area" or (b, a) in done or not e["core"]:
            continue
        back = agg.get(("area", b, a))
        if not back or not back["core"]:
            continue
        done.add((a, b))
        x, y = sorted((a, b), key=name)
        nxy, nyx = agg[("area", x, y)]["core"], agg[("area", y, x)]["core"]
        weak = agg[("area", x, y)] if nxy <= nyx else agg[("area", y, x)]
        weak_n = min(nxy, nyx)
        bids = sorted({u for u, _v in weak["pairs"]} | {v for _u, v in weak["pairs"]})
        importers = sorted({u for u, _v in weak["pairs"]}, key=lambda u: idx.b_path.get(u, u))
        smells.append({"id": "m-" + short_hash(f"tangle:{x}|{y}"), "kind": "tangle",
                       "severity": "bad" if weak_n >= TANGLE_BAD_MIN else "warn",
                       "title": f"Osiedla importują się nawzajem: {name(x)} ⇄ {name(y)}",
                       "detail": f"{name(x)} importuje z {name(y)} {nxy}×, {name(y)} importuje z {name(x)} {nyx}×. "
                                 f"Słabszy kierunek ({weak_n}×) zwykle wskazuje importy do usunięcia.",
                       "buildingIds": bids[:24], "areaIds": [x, y],
                       "file": idx.b_path.get(importers[0]) if importers else None, "line": None,
                       "function": None, "value": weak_n, "limit": 0})
    for comp in cycles:
        names = sorted(name(a) for a in comp)
        members = set(comp)
        close = sorted((x, y) for x, y in closing if x in members and y in members)
        pairs = [pr for x, y in close for pr in agg[("area", x, y)]["pairs"]]
        importers = sorted({u for u, _v in pairs}, key=lambda u: idx.b_path.get(u, u))
        bids = sorted({u for u, _v in pairs} | {v for _u, v in pairs})
        against = ", ".join(f"{name(x)} → {name(y)} ({agg[('area', x, y)]['core']}×)" for x, y in close[:6])
        smells.append({"id": "m-" + short_hash("tangle:" + "|".join(comp)), "kind": "tangle", "severity": "bad",
                       "title": f"Cykl osiedli ({len(comp)})",
                       "detail": "Osiedla zależą od siebie w kółko: " + ", ".join(names[:10]) +
                                 ("…" if len(names) > 10 else "") + "." +
                                 (f" Cykl zamykają importy pod prąd: {against}." if against else ""),
                       "buildingIds": bids[:24], "areaIds": sorted(comp, key=name),
                       "file": idx.b_path.get(importers[0]) if importers else None, "line": None,
                       "function": None, "value": len(comp), "limit": 2})
    return flows, smells


def street_groups(idx: AreaIndex, roads: list[dict], building_id: str | None = None, area_id: str | None = None,
                  shape_id: str | None = None, building_ids: set[str] | None = None) -> list[dict]:
    """Bundled streets (without geometry: `_from`/`_to` ports) of a building, several buildings, an area or a shape; with
    no filter, the plain bundles of all imports (used for the import load of the network)."""
    mine = {building_id} if building_id is not None else building_ids
    groups: dict[tuple, dict] = {}
    for r in roads:
        u, v = r["from"], r["to"]
        if mine is not None and u not in mine and v not in mine:
            continue
        if shape_id is not None and shape_id not in r["cargo"]:
            continue
        if area_id is not None:
            iu, iv = idx.inside(u, area_id), idx.inside(v, area_id)
            if not iu and not iv:
                continue
        su, sv = idx.sides(u, v)
        if mine is not None:
            if u in mine:
                su = ("building", u)
            if v in mine:
                sv = ("building", v)
        elif area_id is not None:
            if iu and not iv:
                su = ("area", area_id)
            elif iv and not iu:
                sv = ("area", area_id)
        g = groups.get((su, sv))
        if g is None:
            g = groups[(su, sv)] = {"roads": [], "cargo": Counter(), "from": set(), "to": set()}
        g["roads"].append(r["id"])
        g["cargo"].update(r["cargo"])
        g["from"].add(u)
        g["to"].add(v)
    out = []
    for (su, sv), g in sorted(groups.items()):
        out.append({"id": "st-" + short_hash(f"{su[0]}:{su[1]}>{sv[0]}:{sv[1]}"), "roadIds": sorted(g["roads"]),
                    "fromBuildingId": su[1] if su[0] == "building" else None,
                    "toBuildingId": sv[1] if sv[0] == "building" else None,
                    "fromAreaId": su[1] if su[0] == "area" else idx.b_area.get(su[1]),
                    "toAreaId": sv[1] if sv[0] == "area" else idx.b_area.get(sv[1]),
                    "count": len(g["roads"]),
                    "cargo": [s for s, _n in sorted(g["cargo"].items(), key=lambda kv: (-kv[1], kv[0]))[:CARGO_TOP]],
                    "points": [], "segments": [], "_from": su, "_to": sv})
    return out
