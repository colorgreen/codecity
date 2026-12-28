"""Homesteads: a file and its satellites as one building with annexes (docs/contract.md, "Homesteads").

Naming. A file `X.<ext>` of code (Python, TS/JS, Vue, Svelte) is a *main file*; the files of its directory (or of its
`__tests__/`, `__stories__/`, `__mocks__/`) that only accompany it are its satellites, recognised by name:

    stories   X.stories.*, X.story.*
    tests     X.test.*, X.spec.*, X_test.*, test_X.*     (and the tests the `hasTests` matcher pairs with X)
    styles    X.module.css|scss|sass|less, X.styles.*, X.style.*, X.css|scss|sass|less
    fixtures  X.fixtures.*, X.fixture.*, X.mock.*, X.mocks.*
    docs      X-rules.mdx, X.docs.*, X.mdx, X.md      (X compared loosely: any case, `-`/`_` ignored)
    index     index.* that only re-exports, in a directory (with its sub-directories) of exactly one homestead

A satellite without its main file stays what it is (a stories file is a building, a test is none). Two main files of
one stem in one directory (`a.ts`, `a.py`): the first in path order is the main file, the others stand alone.

Plots. A homestead's footprint (persisted by the layout) is a rectangle w x d, its depth along z: the house (edge h,
the main file's size class) stands at one end, the annexes in rows behind it (`footprint` picks the row width that
gives the smallest, not too deep lot). The network puts the door on the footprint's border where the house can stand:
on either end (the house then sits at that end, slid along it so that the door is in the middle of its front) or on
a long side within h of an end (`door_ok`, tried only when no end can take it); the annexes fill the other end, the
farthest row first, centred (against the far long side when the door is on a long side), PLOT_GAP apart, so nothing
stands between the door and the lane. Plot sizes are small and fixed per kind
(`plot_size`): a garden grows a little with its stories, the other plots do not grow.
"""
from __future__ import annotations

import posixpath
import re
from dataclasses import dataclass, field

KINDS = ("stories", "tests", "styles", "fixtures", "docs", "index")
SUB_DIRS = ("__tests__", "__stories__", "__mocks__")
HOUSE_GAP = 0.5      # between the house and the band of annexes
PLOT_GAP = 0.5       # between two annex plots
STEP = 0.25          # footprint edges are multiples of this
ASPECT = 1.6         # a footprint deeper than this x its width pays for the excess (`footprint`)
CODE_EXT = {".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue", ".svelte"}
STYLE_EXT = {".css", ".scss", ".sass", ".less"}
INDEX = re.compile(r"^index\.[cm]?[jt]sx?$")

_RULES = (                       # (kind, pattern on the file name, group = X); first match wins
    ("stories", re.compile(r"^(.+)\.(?:stories|story)\.[^.]+$")),
    ("tests", re.compile(r"^(.+)\.(?:test|spec)\.[^.]+$")),
    ("tests", re.compile(r"^test_(.+)\.[^.]+$")),
    ("tests", re.compile(r"^(.+)_test\.[^.]+$")),
    ("fixtures", re.compile(r"^(.+)\.(?:fixtures?|mocks?)\.[^.]+$")),
    ("styles", re.compile(r"^(.+)\.module\.(?:css|scss|sass|less)$")),
    ("styles", re.compile(r"^(.+)\.styles?\.[^.]+$")),
    ("styles", re.compile(r"^(.+)\.(?:css|scss|sass|less)$")),
    ("docs", re.compile(r"^(.+)-rules\.mdx$")),
    ("docs", re.compile(r"^(.+)\.docs\.[^.]+$")),
    ("docs", re.compile(r"^(.+)\.(?:mdx|md)$")),
)


def ext_of(name: str) -> str:
    return "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""


def satellite(path: str) -> tuple[str, str, str] | None:
    """(kind, directory of its main file, X) when the name is that of a satellite, else None."""
    d, name = posixpath.split(path)
    if posixpath.basename(d) in SUB_DIRS:
        d = posixpath.dirname(d)
    for kind, rx in _RULES:
        m = rx.match(name)
        if m:
            return kind, d, m.group(1)
    return None


def loose(x: str) -> str:
    """A name as docs refer to it: case-insensitive, `-`/`_` ignored (`button-rules` ~ `Button`, `date_picker` ~
    `DatePicker`)."""
    return re.sub(r"[-_]", "", x).lower()


def main_key(path: str) -> tuple[str, str] | None:
    """(directory, X) of a file that can be a main file (code, not named as a satellite), else None."""
    d, name = posixpath.split(path)
    if ext_of(name) not in CODE_EXT or satellite(path) is not None or posixpath.basename(d) in SUB_DIRS:
        return None
    return d, name.rsplit(".", 1)[0]


@dataclass
class Homesteads:
    """Result of `group`: the annexes of every main file and the owner of every satellite."""
    annexes: dict[str, dict[str, list[str]]] = field(default_factory=dict)   # main -> kind -> paths (primary first)
    owner: dict[str, tuple[str, str]] = field(default_factory=dict)           # satellite -> (main, kind)
    redirect: dict[str, str] = field(default_factory=dict)                    # index annex -> its main file

    def satellites(self) -> set[str]:
        return set(self.owner)


def group(buildings: list[str], others: list[str], tests: list[str], test_pairs: dict[str, set[str]],
          barrels: set[str]) -> Homesteads:
    """Homesteads of a scan. `buildings`: building files (data-only files excluded); `others`: analysed files that are
    no buildings but may be satellites (documents, data-only files); `tests`: test files; `test_pairs`: test -> the
    buildings the `hasTests` matcher pairs with it; `barrels`: building files that only re-export."""
    out = Homesteads()
    mains: dict[tuple[str, str], str] = {}
    for p in sorted(buildings):
        k = main_key(p)
        if k is not None and k not in mains:
            mains[k] = p
    main_set = set(mains.values())
    loose_mains: dict[tuple[str, str], str] = {}     # docs name their file loosely (`button-rules.mdx` ~ Button.tsx)
    for (d, x), m in sorted(mains.items(), key=lambda kv: kv[1]):
        loose_mains.setdefault((d, loose(x)), m)

    def attach(sat: str, main: str, kind: str):
        out.annexes.setdefault(main, {}).setdefault(kind, []).append(sat)
        out.owner[sat] = (main, kind)

    for p in sorted(set(buildings) | set(others)):
        if p in main_set:
            continue
        s = satellite(p)
        if s is None:
            continue
        kind, d, x = s
        if kind == "tests":
            continue
        m = mains.get((d, x))
        if m is None and kind == "docs":
            m = loose_mains.get((d, loose(x)))
        if m is not None:
            attach(p, m, kind)
    # tests: by name in the directory first, then every building the matcher pairs with the test
    for t in sorted(tests):
        s = satellite(t)
        named = mains.get((s[1], s[2])) if s is not None and s[0] == "tests" else None
        pairs = set(test_pairs.get(t, ())) & main_set
        if named is not None:
            pairs.add(named)
        if not pairs:
            continue
        first = named or min(pairs, key=lambda m: (-_common(m, t), _stem_rank(m, t), m))
        for m in sorted(pairs, key=lambda m: (m != first, m)):
            out.annexes.setdefault(m, {}).setdefault("tests", []).append(t)
        out.owner[t] = (first, "tests")
    for m, by_kind in out.annexes.items():          # primary file of each kind first
        for kind, paths in by_kind.items():
            if kind == "tests":
                paths.sort(key=lambda t: (out.owner.get(t, ("", ""))[0] != m, not _named(t, m), t))
    # index: a re-exporting index.* in a directory holding exactly one homestead and nothing else (no building
    # deeper in its subtree either)
    by_dir: dict[str, list[str]] = {}
    for p in buildings:
        if p not in out.owner:
            by_dir.setdefault(posixpath.dirname(p), []).append(p)
    deep: set[str] = set()                                   # directories with building files further down
    for d in list(by_dir):
        while d:
            d = posixpath.dirname(d)
            deep.add(d)
    for d, ps in by_dir.items():
        idx = [p for p in ps if INDEX.match(posixpath.basename(p)) and p in barrels]
        rest = [p for p in ps if p not in idx]
        # the whole subtree: an index re-exporting a sub-directory's files is the facade of an estate, not a signpost
        if len(idx) == 1 and len(rest) == 1 and rest[0] in main_set and d not in deep:
            attach(idx[0], rest[0], "index")
            out.redirect[idx[0]] = rest[0]
    return out


def _common(a: str, b: str) -> int:
    n = 0
    for x, y in zip(a.split("/"), b.split("/")):
        if x != y:
            break
        n += 1
    return n


def _stem_rank(main: str, test: str) -> int:
    """0 when the test is named after the main file (stem match), else 1."""
    return 0 if _named(test, main) else 1


def _named(test: str, main: str) -> bool:
    s = satellite(test)
    x = s[2] if s is not None else posixpath.basename(test).rsplit(".", 1)[0]
    return x == posixpath.basename(main).rsplit(".", 1)[0]


# ---------------------------------------------------------------------------------------------------------- plots
def plot_size(kind: str, count: int | None) -> tuple[float, float]:
    """(width, depth) of an annex plot: small and fixed per kind; a garden grows a little with its stories."""
    if kind == "stories":
        e = 2.5 + 0.125 * min(max(count if count is not None else 2, 1), 8)
        e = round(e * 4) / 4
        return (e, e)
    return {"tests": (1.5, 1.5), "styles": (1.5, 1.5), "fixtures": (1.5, 1.5), "docs": (1.5, 1.0),
            "index": (1.0, 1.0)}.get(kind, (1.5, 1.5))


def _rows(dims: list[tuple[float, float]], width: float) -> list[list[int]] | None:
    rows, cur, cur_w = [], [], 0.0
    for i, (w, _d) in enumerate(dims):
        if w > width + 1e-9:
            return None
        add = w + (PLOT_GAP if cur else 0.0)
        if cur and cur_w + add > width + 1e-9:
            rows.append(cur)
            cur, cur_w = [], 0.0
            add = w
        cur.append(i)
        cur_w += add
    if cur:
        rows.append(cur)
    return rows


def _depth(rows, dims) -> float:
    return sum(max(dims[i][1] for i in r) for r in rows) + PLOT_GAP * max(0, len(rows) - 1)


def fits(w: float, d: float, house: float, dims: list[tuple[float, float]]) -> bool:
    """True when a house of edge `house` and the annex plots fit a w x d footprint (house at one end, rows behind)."""
    if w < house - 1e-9 or d < house - 1e-9:
        return False
    if not dims:
        return True
    rows = _rows(dims, w)
    return rows is not None and _depth(rows, dims) <= d - house - HOUSE_GAP + 1e-9


def footprint(house: float, dims: list[tuple[float, float]]) -> tuple[float, float]:
    """(width, depth) of the smallest homestead footprint: the house at the front end, the annexes in rows behind it
    (the depth runs along z); among the widths that change the rows, the smallest area, a footprint deeper than
    ASPECT times its width paying for the excess."""
    if not dims:
        return (house, house)
    widths = {max(house, max(w for w, _ in dims))}
    acc = 0.0
    for w, _ in dims:                                # every prefix of the row as a candidate width
        acc += w + (PLOT_GAP if acc else 0.0)
        widths.add(max(house, acc))
    best, best_key = None, None
    for w in sorted(widths):
        w = round(-(-w // STEP) * STEP, 4)
        rows = _rows(dims, w)
        if rows is None:
            continue
        d = round(-(-(house + HOUSE_GAP + _depth(rows, dims)) // STEP) * STEP, 4)
        key = (w * d * (1.0 + max(0.0, d / w - ASPECT)), w)
        if best_key is None or key < best_key:
            best, best_key = (w, d), key
    return best


def door_ok(rect: tuple[float, float, float, float], house: float, side: str, x: float, z: float) -> bool:
    """A door point on the footprint's border can be on the house: always on the front or back end (the house
    slides along it), on a long side only within `house` of an end."""
    fx, fz, fw, fd = rect
    if side in ("N", "S"):
        return True
    return z - fz <= house + 1e-6 or fz + fd - z <= house + 1e-6


def arrange(fx: float, fz: float, fw: float, fd: float, house: float, dims: list[tuple[float, float]], side: str,
            door: tuple[float, float]) -> tuple[tuple[float, float, float, float], list[tuple[float, float, float, float]]]:
    """House rect and annex plots (x, z, w, d) on the footprint (fx, fz, fw, fd) with the door at the point `door` of
    its `side` ("N" = minimum z, "S", "W" = minimum x, "E"): the house at the end with the door (slid along the
    front to put the door in the middle of it, or against the long side with the door), the rows of annexes behind
    it, the farthest row first, centred."""
    dx, dz = door
    if side == "N":
        north = True
    elif side == "S":
        north = False
    else:
        north = dz - fz <= house + 1e-6
    if side == "W":
        hx = fx
    elif side == "E":
        hx = fx + fw - house
    else:
        hx = min(max(dx - house / 2, fx), fx + fw - house)
    hz = fz if north else fz + fd - house
    plots: list[tuple[float, float, float, float]] = [(0.0, 0.0, 0.0, 0.0)] * len(dims)
    rows = _rows(dims, fw) or [[i] for i in range(len(dims))]
    v = 0.0                                           # distance from the far end
    for r in rows:
        depth = max(dims[i][1] for i in r)
        width = sum(dims[i][0] for i in r) + PLOT_GAP * (len(r) - 1)
        u = fx + (fw - width) / 2                     # centred; away from a door on a long side
        if side == "W":
            u = fx + fw - width
        elif side == "E":
            u = fx
        for i in r:
            w, d = dims[i]
            off = v + (depth - d) / 2
            pz = fz + fd - off - d if north else fz + off
            plots[i] = (u, pz, w, d)
            u += w + PLOT_GAP
        v += depth + PLOT_GAP
    rnd = lambda t: tuple(round(x, 3) for x in t)     # noqa: E731
    return rnd((hx, hz, house, house)), [rnd(p) for p in plots]
