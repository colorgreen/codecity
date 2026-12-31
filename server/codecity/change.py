"""What a change does: `ChangeDetail` of one changed file of a turn (docs/contract.md, "What a change does").

Computed lazily per (project, PR, path), without a model:

- `diff` (friday PRs whose base and head commits are in the clone): both blobs are read with read-only plumbing
  (`git cat-file --batch` of `<commit>:<path>`), the file's unified diff with `git diff -M <base> <head> -- <old>
  <new>`. Functions come from `analysis.function_spans` of both blobs (the scan's metrics plus end lines), compared
  by name; imports, endpoints, shapes, resource uses and test pairs from the semantic passes of both ends of the PR
  (`planchanges.sides`, shared with `Turn.plan` and cached by the turn service; they reuse the analysis cache per
  blob). The expensive facts are cached in memory per (base, head, old path, path); reasons are assembled on every
  call from the current turn (its events and plan change).
- `scenario` and `refactor`: only what the scenario says (status, line counts, its plan inputs, the refactor's moves,
  adds and rewires); no diff.
- `unavailable`: a friday PR whose commits are not in the clone: the turn's counts and events only.
"""
from __future__ import annotations

import ast
import io
import posixpath
import re
import threading
import tokenize
from collections import OrderedDict

from . import analysis, homestead, planchanges, refactor, scenarios
from .analyze_ts import strip_comments
from .gitrepo import GitError, GitRepo
from .multirepo import open_repo
from .sensitive import is_sensitive
from .turn import TurnError
from .world import CC_LIMIT, SIZE_LIMIT, _stem, is_test_path

DIFF_LINES = 600              # lines of `diff.hunks` (all hunks together)
TESTS_MIN_ADDED = 20          # a logic change of this many added lines wants a changed test
OUTLIER_ELSEWHERE = 4         # changed files in other districts that make a lonely change an outlier
CC_GROWTH = 5                 # growth of a function already above the limit that is worth a reason
NO_LOGIC = {"component", "page", "layout", "config", "other", "infra"}
TONES = {"bad": 0, "warn": 1, "ok": 2}
KINDS = ("finding", "dependency", "endpoint", "resource", "complexity", "tests", "outlier", "shape", "cosmetic")
FINDING_SOURCES = ("review", "scenario", "codemap")
SEVERITY_TONE = {"bad": "bad", "warn": "warn", "info": "ok"}
FLAG_TONE = {"forbidden": "bad", "cycle": "bad", "mutual": "warn", "upward": "warn", "cross-city": "warn"}
FLAG_TEXT = {"forbidden": "łamie regułę planu", "cycle": "zamyka cykl", "mutual": "import w obie strony",
             "upward": "import w górę warstw", "cross-city": "import między wyspami"}
ANONYMOUS = "(anonymous)"     # lizard's name of an arrow function or callback
KEEP_FACTS = 256
KEEP_SPANS = 512
KEEP_ROLES = 16

NOTE_NO_COMMITS = "Szczegóły zmiany niedostępne: commitów bazowego i końcowego PR-a nie ma w lokalnym klonie."
NOTE_PARTIAL = "Części pliku nie dało się przeczytać z klonu; opis zmiany może być niepełny."
NOTE_SCENARIO = "PR ze scenariusza: znane są tylko status, liczby linii, zdarzenia i plan opisane w scenariuszu."
NOTE_REFACTOR = "Propozycja refaktoru: znane są przeniesienia, nowe pliki i zmienione importy, nie treść plików."
_HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
_TS_TOKEN = re.compile(r"""'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|[\w$]+|\S""")


class ChangeCards:
    def __init__(self, turns):
        self.turns = turns
        self._facts: OrderedDict = OrderedDict()
        self._spans: OrderedDict = OrderedDict()
        self._roles: OrderedDict = OrderedDict()
        self._lock = threading.Lock()

    # -- entry ------------------------------------------------------------------------------------------------------
    def detail(self, project, pr_id: str, path: str | None) -> dict:
        path = (path or "").strip().lstrip("/")
        if not path or ".." in path.split("/"):
            raise TurnError(400, "bad_path", "Podaj ścieżkę zmienionego pliku.")
        if is_sensitive(path):
            raise TurnError(403, "sensitive", "Ten plik może zawierać dane poufne i nie jest udostępniany.")
        t = self.turns.turn(project, pr_id)
        ch = next((c for st in t["steps"] for c in st["changes"] if c["path"] == path), None)
        if ch is None:
            raise TurnError(404, "not_found", "Ten plik nie jest zmianą tego PR-a.")
        if ch.get("from") and is_sensitive(ch["from"]):
            raise TurnError(403, "sensitive", "Ten plik może zawierać dane poufne i nie jest udostępniany.")
        built, sc, _ = self.turns.worlds.get(project)
        role = None
        if pr_id.startswith("s-"):
            facts = self._scenario_facts(project, pr_id, ch, t, built)
        else:
            raw = self.turns.friday.pr(project.friday_repo, int(pr_id))
            facts = self._friday_facts(project, raw, ch, built, sc)
            role = self._role(project.friday_repo, raw["number"], raw.get("headSha"), path)
        return _card(ch, facts, t, built, role)

    # -- friday PRs -------------------------------------------------------------------------------------------------
    def _friday_facts(self, project, raw: dict, ch: dict, built, sc) -> dict:
        git = open_repo(project)
        bh = self.turns._commits(project, git, sc.sha, raw)
        if bh is None or ch["status"] == "unknown":
            return _unavailable(ch)
        key = (project.key, bh[0], bh[1], sc.sha, ch.get("from"), ch["path"], ch["status"])
        with self._lock:
            got = self._facts.get(key)
            if got is not None:
                self._facts.move_to_end(key)
                return got
        changes = self.turns._friday_changes(project, git, sc.sha, raw)
        try:
            both = self.turns.sides_of(project, git, sc, bh, changes)
            facts = self._diff_facts(git, bh, ch, changes, both, built)
        except GitError:
            return _unavailable(ch)
        with self._lock:
            self._facts[key] = facts
            while len(self._facts) > KEEP_FACTS:
                self._facts.popitem(last=False)
        return facts

    def _diff_facts(self, git: GitRepo, bh: tuple[str, str], ch: dict, changes, both, built) -> dict:
        base, head = bh
        sb, sh = both
        path, status = ch["path"], ch["status"]
        old = (ch.get("from") or path) if status != "added" else None
        new = path if status != "deleted" else None
        specs = ([(base, old)] if old else []) + ([(head, new)] if new else [])
        got = git.read_at(specs)
        ob, nb = (got.get((base, old)) if old else None), (got.get((head, new)) if new else None)
        partial = bool((old and ob is None) or (new and nb is None))
        text = git.diff_text(base, head, [p for p in (old, new) if p])
        diff, changed_old, changed_new, n_add, n_del = parse_diff(text)
        fb = self._spans_of(old, ob) if ob else {"nloc": None, "functions": []}
        fh = self._spans_of(new, nb) if nb else {"nloc": None, "functions": []}
        functions = compare_functions(fb["functions"], fh["functions"], changed_old, changed_new)
        if status == "added":
            nature = "new"
        elif status == "deleted":
            nature = "deleted"
        elif partial:
            nature = "unknown"
        elif ob[0] == nb[0]:
            nature = "moved" if status == "renamed" else "cosmetic"
        elif same_code(path, ob[1], nb[1]):
            nature = "cosmetic"
        else:
            nature = "code"
        renamed = {c.old_path: c.path for c in changes if c.status == "renamed" and c.old_path}

        def targets(sem, p, rename):
            out = set()
            for t, _type_only, _names in sem.resolved.get(p, []) if p else []:
                t = renamed.get(t, t) if rename else t
                if t not in (old, new):
                    out.add(t)
            return out
        ib, ih = targets(sb, old, True), targets(sh, new, False)
        imports = [{"status": "added", "path": p} for p in sorted(ih - ib)] + \
                  [{"status": "removed", "path": p} for p in sorted(ib - ih)]
        used_by = sorted(sh.imports_in.get(new, ())) if new else []
        eb = {(e["method"], e["path"]): e for e in sb.endpoints if old and e["_path"] == old}
        eh = {(e["method"], e["path"]): e for e in sh.endpoints if new and e["_path"] == new}
        endpoints = []
        for k in sorted(set(eb) | set(eh)):
            b, h = eb.get(k), eh.get(k)
            if b and h:
                if b["request"] != h["request"] or b["response"] != h["response"]:
                    endpoints.append({"status": "modified", "method": k[0], "path": k[1], "id": b["id"]})
            else:
                endpoints.append({"status": "added" if h else "removed", "method": k[0], "path": k[1],
                                  "id": (h or b)["id"]})
        shapes = []
        sob, soh = (sb.of_file.get(old, {}) if old else {}), (sh.of_file.get(new, {}) if new else {})
        for name in sorted(set(sob) | set(soh)):
            b, h = sob.get(name), soh.get(name)
            fb_ = [(x["name"], x.get("type"), x.get("optional")) for x in (b or {}).get("fields", [])]
            fh_ = [(x["name"], x.get("type"), x.get("optional")) for x in (h or {}).get("fields", [])]
            if b and h and fb_ == fh_:
                continue
            nb_, nh_ = [x[0] for x in fb_], [x[0] for x in fh_]
            users = set()
            if b:
                users |= sb.users.get(b["id"], set())
            if h:
                users |= sh.users.get(h["id"], set())
            users -= {old, new}
            shapes.append({"status": "modified" if b and h else "added" if h else "removed", "name": name,
                           "id": (b or h)["id"], "added": [x for x in nh_ if x not in nb_],
                           "removed": [x for x in nb_ if x not in nh_], "users": len(users)})
        rb = {r["id"]: r for r in sb.res_raw if old and old in r["users"]}
        rh = {r["id"]: r for r in sh.res_raw if new and new in r["users"]}
        resources = [{"status": "added", "kind": r["kind"], "name": r["name"], "resourceId": rid}
                     for rid, r in sorted(rh.items()) if rid not in rb] + \
                    [{"status": "removed", "kind": r["kind"], "name": r["name"], "resourceId": rid}
                     for rid, r in sorted(rb.items()) if rid not in rh]
        bid = ch.get("buildingId")
        main = built.paths.get(bid) if bid else path
        pairs = {t: set(p) for t, p in sh.test_pairs.items() if main in p}
        pairs_base = {renamed.get(t, t): set(p) for t, p in sb.test_pairs.items()
                      if (ch.get("from") or main) in p or main in p}
        kind = built.kinds.get(main) or (ch.get("site") or {}).get("kind") or sh.kinds.get(new or "")
        return {"basis": "diff", "note": NOTE_PARTIAL if partial else None,
                "additions": ch["additions"] if ch.get("additions") is not None else n_add,
                "deletions": ch["deletions"] if ch.get("deletions") is not None else n_del,
                "nature": nature, "functions": functions, "nlocBefore": fb["nloc"], "nlocAfter": fh["nloc"],
                "imports": imports, "usedBy": used_by, "endpoints": endpoints, "shapes": shapes,
                "resources": resources,
                "testsImporting": sorted(set(pairs) | set(pairs_base)), "tested": main in sh.tested,
                "kind": kind, "lang": analysis.lang_of(path), "diff": diff}

    def _spans_of(self, path: str, blob: tuple[str, bytes]) -> dict:
        key = (blob[0], analysis.ext_of(path))
        with self._lock:
            got = self._spans.get(key)
            if got is not None:
                self._spans.move_to_end(key)
                return got
        got = analysis.function_spans(path, blob[1])
        with self._lock:
            self._spans[key] = got
            while len(self._spans) > KEEP_SPANS:
                self._spans.popitem(last=False)
        return got

    def _role(self, repo: str, number: int, head: str | None, path: str) -> str | None:
        friday = self.turns.friday
        if friday is None:
            return None
        key = (repo, number, head)
        with self._lock:
            roles = self._roles.get(key)
        if roles is None:
            roles = friday.code_map_roles(repo, number, head)
            with self._lock:
                self._roles[key] = roles
                while len(self._roles) > KEEP_ROLES:
                    self._roles.popitem(last=False)
        return roles.get(path)

    # -- scenario PRs -----------------------------------------------------------------------------------------------
    def _scenario_facts(self, project, pr_id: str, ch: dict, t: dict, built) -> dict:
        s = scenarios.find(self.turns.conf.scenarios_dir, project.key, pr_id) or {}
        path, status = ch["path"], ch["status"]
        facts = {"basis": "scenario", "note": NOTE_SCENARIO, "additions": ch.get("additions"),
                 "deletions": ch.get("deletions"), "functions": [], "nlocBefore": None, "nlocAfter": None,
                 "imports": [], "endpoints": [], "shapes": [], "resources": [], "testsImporting": [], "tested": False,
                 "kind": built.kinds.get(path) or (ch.get("site") or {}).get("kind"), "lang": analysis.lang_of(path),
                 "diff": None, "nature": {"added": "new", "deleted": "deleted"}.get(status, "unknown")}
        if s.get("refactor") is not None:
            facts.update(basis="refactor", note=NOTE_REFACTOR)
            try:
                rf = refactor.parse(s["refactor"])
            except refactor.RefactorError:
                return facts
            if status == "renamed" and (ch.get("from"), path) in set(rf.moves):
                facts["nature"] = "moved"
            for a in rf.adds:
                if a["path"] == path:
                    facts["imports"] += [{"status": "added", "path": x} for x in a.get("imports") or []]
                    if facts["additions"] is None:
                        facts["additions"] = a.get("nloc")
            for r in rf.rewires:
                if r["file"] == path:
                    if r.get("add"):
                        facts["imports"].append({"status": "added", "path": r["add"]})
                    if r.get("drop"):
                        facts["imports"].append({"status": "removed", "path": r["drop"]})
                    if facts["nature"] == "unknown":
                        facts["nature"] = "code"
            return facts
        inputs = s.get("plan") or {}
        for imp in inputs.get("imports") or []:
            if isinstance(imp, dict) and imp.get("from") == path and imp.get("to"):
                facts["imports"].append({"status": "removed" if imp.get("status") == "removed" else "added",
                                         "path": imp["to"]})
        plan = t.get("plan") or {}
        for e, out in zip(inputs.get("endpoints") or [], plan.get("endpoints") or []):
            if isinstance(e, dict) and e.get("file") == path:
                facts["endpoints"].append({"status": out["status"], "method": out["method"], "path": out["path"],
                                           "id": None})
        for r, out in zip(inputs.get("resources") or [], plan.get("resources") or []):
            if isinstance(r, dict) and r.get("file") == path:
                facts["resources"].append({"status": out["status"], "kind": out["kind"], "name": out["name"],
                                           "resourceId": out["resourceId"], "flags": out["flags"]})
        return facts


# ------------------------------------------------------------------------------------------------------ pure parts
def parse_diff(text: str) -> tuple[dict | None, set[int], set[int], int, int]:
    """(`ChangeDetail.diff`, changed lines on the base side, changed lines on the head side, added, removed) of a
    unified diff; the hunks are capped at DIFF_LINES lines, the changed lines and counts never."""
    hunks: list[dict] = []
    old_changed: set[int] = set()
    new_changed: set[int] = set()
    n_add = n_del = total = 0
    truncated = False
    cur = None
    oi = ni = 0
    for line in text.split("\n"):
        if line.startswith("diff --git "):
            cur = None
            continue
        m = _HUNK.match(line)
        if m:
            oi, ni = int(m.group(1)), int(m.group(3))
            cur = {"header": line, "oldStart": oi, "newStart": ni, "lines": []}
            if total < DIFF_LINES:
                hunks.append(cur)
            else:
                truncated = True
            continue
        if cur is None or not line:
            continue
        c = line[0]
        if c == "+":
            new_changed.add(ni)
            ni += 1
            n_add += 1
        elif c == "-":
            old_changed.add(oi)
            oi += 1
            n_del += 1
        elif c == " ":
            oi += 1
            ni += 1
        elif c != "\\":
            continue
        if total < DIFF_LINES:
            cur["lines"].append(line)
            total += 1
        else:
            truncated = True
    hunks = [h for h in hunks if h["lines"]]
    return {"hunks": hunks, "truncated": truncated}, old_changed, new_changed, n_add, n_del


def _keyed(funcs: list[dict]) -> dict[tuple[str, int], dict]:
    """Functions by (name, occurrence): two functions of one name are told apart by their order in the file."""
    seen: dict[str, int] = {}
    out = {}
    for f in sorted(funcs, key=lambda f: f["line"]):
        k = seen.get(f["name"], 0)
        seen[f["name"]] = k + 1
        out[(f["name"], k)] = f
    return out


def _touched(f: dict, lines: set[int]) -> bool:
    return any(f["line"] <= x <= f["end"] for x in lines)


def compare_functions(before: list[dict], after: list[dict], changed_old: set[int],
                      changed_new: set[int]) -> list[dict]:
    """`ChangeDetail.functions`: added and removed by name, `changed` when a changed line falls inside the function on
    its side (removed lines on the base side, added lines on the head side); changed first, then added, removed.
    Anonymous functions (callbacks) are left out: a change in one counts for the named function around it."""
    kb = _keyed([f for f in before if f["name"] != ANONYMOUS])
    kh = _keyed([f for f in after if f["name"] != ANONYMOUS])
    out = []
    for k, h in kh.items():
        b = kb.get(k)
        if b is None:
            out.append({"name": k[0], "status": "added", "line": h["line"], "ccBefore": None, "ccAfter": h["cc"],
                        "nlocBefore": None, "nlocAfter": h["nloc"]})
        elif _touched(h, changed_new) or _touched(b, changed_old):
            out.append({"name": k[0], "status": "changed", "line": h["line"], "ccBefore": b["cc"], "ccAfter": h["cc"],
                        "nlocBefore": b["nloc"], "nlocAfter": h["nloc"]})
    for k, b in kb.items():
        if k not in kh:
            out.append({"name": k[0], "status": "removed", "line": b["line"], "ccBefore": b["cc"], "ccAfter": None,
                        "nlocBefore": b["nloc"], "nlocAfter": None})
    order = {"changed": 0, "added": 1, "removed": 2}
    out.sort(key=lambda f: (order[f["status"]], f["line"] or 0))
    return out


def same_code(path: str, a: bytes, b: bytes) -> bool:
    """True when two versions differ only in comments, whitespace or formatting. Python: equal syntax trees without
    docstrings (token streams without comments and layout when a side does not parse); TS/JS: equal token streams
    without comments, `;` and trailing commas; other files: equal words."""
    sa, sb = a.decode("utf-8", "replace"), b.decode("utf-8", "replace")
    lang = analysis.lang_of(path)
    if lang == "py":
        ta, tb = _py_tree(sa), _py_tree(sb)
        if ta is not None and tb is not None:
            return ta == tb
        ta, tb = _py_tokens(sa), _py_tokens(sb)
        return ta is not None and ta == tb
    if lang == "ts":
        return _ts_tokens(sa) == _ts_tokens(sb)
    return sa.split() == sb.split()


def _py_tree(src: str) -> str | None:
    try:
        tree = ast.parse(src)
    except (SyntaxError, ValueError):
        return None
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and \
                    isinstance(first.value.value, str):
                node.body = node.body[1:] or [ast.Pass()]
    return ast.dump(tree)


_PY_SKIP = {tokenize.COMMENT, tokenize.NL, tokenize.ENCODING, tokenize.ENDMARKER}
_PY_LAYOUT = {tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT}


def _py_tokens(src: str) -> list | None:
    try:
        return [(t.type, "" if t.type in _PY_LAYOUT else t.string)
                for t in tokenize.generate_tokens(io.StringIO(src).readline) if t.type not in _PY_SKIP]
    except (tokenize.TokenError, SyntaxError, ValueError):
        return None


def _ts_tokens(src: str) -> list[str]:
    toks = _TS_TOKEN.findall(strip_comments(src))
    out = []
    for i, t in enumerate(toks):
        if t == ";":
            continue
        if t == "," and i + 1 < len(toks) and toks[i + 1] in (")", "]", "}"):
            continue
        out.append(t)
    return out


def _unavailable(ch: dict) -> dict:
    return {"basis": "unavailable", "note": NOTE_NO_COMMITS, "additions": ch.get("additions"),
            "deletions": ch.get("deletions"), "nature": "unknown", "functions": [], "nlocBefore": None,
            "nlocAfter": None, "imports": [], "endpoints": [], "shapes": [], "resources": [], "testsImporting": [],
            "tested": False, "kind": None, "lang": analysis.lang_of(ch["path"]), "diff": None}


# ---------------------------------------------------------------------------------------------------------- the card
def _pl(n: int, one: str, few: str, many: str) -> str:
    if n == 1:
        return one
    if n % 10 in (2, 3, 4) and n % 100 not in (12, 13, 14):
        return few
    return many


def _area_of(built, ch: dict) -> str | None:
    bid = ch.get("buildingId")
    if bid and bid in built.details:
        return built.details[bid]["areaId"]
    site = ch.get("site")
    return site["areaId"] if site else None


def _district(built, ch: dict) -> str | None:
    a = _area_of(built, ch)
    chain = built.index.chain.get(a) if a else None
    return chain[0] if chain else None


def _area_of_path(built, path: str) -> str | None:
    """Area of a file of the world (its building's), else of the deepest area whose directory holds it."""
    bid, _annex = built.locate(path)
    if bid:
        return built.details[bid]["areaId"]
    d = posixpath.dirname(path)
    city = built.city_of_file.get(path)
    best = None
    for a in built.world["areas"]:
        if city and a["cityId"] != city:
            continue
        if a["path"] and (d == a["path"] or d.startswith(a["path"] + "/")):
            if best is None or len(a["path"]) > len(best["path"]):
                best = a
    return best["id"] if best else None


def _tests_changed(ch: dict, facts: dict, changes: list[dict], built) -> list[str]:
    bid = ch.get("buildingId")
    main = built.paths.get(bid) if bid else ch["path"]
    annex_tests = set()
    if bid and bid in built.details:
        for a in built.details[bid].get("annexes") or []:
            if a["kind"] == "tests":
                annex_tests.update(a["paths"])
    importing = set(facts.get("testsImporting") or [])
    stem = _stem(main)
    out = []
    for c in changes:
        p = c["path"]
        if not (is_test_path(p) or c.get("annex") == "tests"):
            continue
        sat = homestead.satellite(p)
        named = _stem(p) == stem and (is_test_path(p) or (sat is not None and sat[0] == "tests"))
        own_annex = bool(bid) and c.get("annex") == "tests" and c.get("buildingId") == bid
        if p in annex_tests or p in importing or named or own_annex:
            out.append(p)
    return sorted(set(out))


def _card(ch: dict, facts: dict, t: dict, built, role: str | None) -> dict:
    path = ch["path"]
    bid = ch.get("buildingId")
    annex = ch.get("annex")
    changes = [c for st in t["steps"] for c in st["changes"]]
    w = built.world
    eps = {e["id"]: e for g in w["gates"] for e in g["endpoints"]}
    eps_by_route = {(e["method"], e["path"]): e for g in w["gates"] for e in g["endpoints"]}
    shape_ids = {s["id"] for s in w["shapes"]}
    area_names = {a["id"]: a["name"] for a in w["areas"]}
    city_names = {c["id"]: c["name"] for c in w["cities"]}
    reasons: list[dict] = []

    def reason(kind, tone, text, ref=None):
        reasons.append({"kind": kind, "tone": tone, "text": text, "ref": ref})

    # finding: review (and scenario, code map) events of the turn in this file
    files = {path, ch.get("from")} - {None}
    for e in t["events"]:
        if e.get("file") in files and e.get("source") in FINDING_SOURCES and e.get("verdict") != "refuted":
            reason("finding", SEVERITY_TONE.get(e.get("severity"), "warn"), e.get("title") or "Uwaga z przeglądu",
                   {"t": "ev", "id": e["id"]})

    # imports, endpoints, shapes of the card
    imports = []
    for imp in facts["imports"]:
        b, _a = built.locate(imp["path"])
        imports.append({"status": imp["status"], "path": imp["path"], "buildingId": b,
                        "areaId": _area_of_path(built, imp["path"])})
    used_by = [{"path": p, "buildingId": built.locate(p)[0], "areaId": _area_of_path(built, p)}
               for p in facts.get("usedBy") or []]
    endpoints = []
    for e in facts["endpoints"]:
        we = eps.get(e.get("id")) or eps_by_route.get((e["method"], e["path"]))
        n = len(we["callers"]) if we and e["status"] != "added" else 0
        endpoints.append({"status": e["status"], "method": e["method"], "path": e["path"],
                          "endpointId": we["id"] if we else None, "callers": n})
    shapes = [{"status": s["status"], "name": s["name"], "shapeId": s["id"] if s.get("id") in shape_ids else None,
               "fields": {"added": s.get("added", []), "removed": s.get("removed", [])}} for s in facts["shapes"]]

    # dependency: flagged plan dependencies that gain imports from this file
    plan = t.get("plan") or {}
    my_area = _area_of(built, ch)
    my_chain = set(built.index.chain.get(my_area, [])) if my_area else set()
    my_city = built.details[bid]["cityId"] if bid in built.details else (ch.get("site") or {}).get("cityId")
    added_to = [i for i in imports if i["status"] == "added"]
    for i, d in enumerate(plan.get("dependencies") or []):
        if not d["flags"] or d["importsAfter"] <= d["importsBefore"]:
            continue
        hit = any(x.get("from") == path for x in d.get("examples") or [])
        if not hit and annex is None and facts["basis"] == "diff":
            for imp in added_to:
                ta = imp["areaId"]
                tc = built.details[imp["buildingId"]]["cityId"] if imp["buildingId"] in built.details else None
                if d["fromAreaId"]:
                    if d["fromAreaId"] in my_chain and ta and d["toAreaId"] in built.index.chain.get(ta, []):
                        hit = True
                elif my_city == d["fromCityId"] and tc == d["toCityId"]:
                    hit = True
        if not hit:
            continue
        flags = sorted(d["flags"], key=lambda f: TONES[FLAG_TONE.get(f, "warn")])
        a = area_names.get(d["fromAreaId"]) or city_names.get(d["fromCityId"]) or "?"
        b = area_names.get(d["toAreaId"]) or city_names.get(d["toCityId"]) or "?"
        word = "Nowa zależność" if d["status"] == "added" else "Więcej importów"
        reason("dependency", FLAG_TONE.get(flags[0], "warn"),
               f"{word} {a} → {b}: {', '.join(FLAG_TEXT.get(f, f) for f in flags)}", {"t": "dep", "id": i})

    # endpoint
    added_eps = []
    for e in endpoints:
        ref = {"t": "ep", "id": e["endpointId"]} if e["endpointId"] else None
        n = e["callers"]
        callers = f"{n} {_pl(n, 'plik', 'pliki', 'plików')} frontu"
        if e["status"] == "removed" and n:
            reason("endpoint", "bad", f"Usuwa endpoint {e['method']} {e['path']}, który woła {callers}", ref)
        elif e["status"] == "modified" and n:
            reason("endpoint", "warn", f"Zmienia kontrakt endpointu {e['method']} {e['path']}, który woła {callers}",
                   ref)
        elif e["status"] == "added":
            added_eps.append(e)
    if len(added_eps) == 1:                       # added endpoints: one reason for all of them
        e = added_eps[0]
        reason("endpoint", "ok", f"Nowy endpoint {e['method']} {e['path']}",
               {"t": "ep", "id": e["endpointId"]} if e["endpointId"] else None)
    elif added_eps:
        names = ", ".join(f"{e['method']} {e['path']}" for e in added_eps[:3])
        more = f" i {len(added_eps) - 3} więcej" if len(added_eps) > 3 else ""
        n = len(added_eps)
        reason("endpoint", "ok", f"{n} {_pl(n, 'nowy endpoint', 'nowe endpointy', 'nowych endpointów')}: {names}{more}")

    # resource
    kind = facts.get("kind")
    for r in facts["resources"]:
        if r["status"] != "added":
            continue
        bypass = "bypass" in (r.get("flags") or []) or (r.get("flags") is None and kind in planchanges.LAYER_KINDS)
        if bypass:
            reason("resource", "warn", f"Nowe użycie zasobu {r['name']} z pominięciem warstwy logiki")
        else:
            reason("resource", "ok", f"Nowe użycie zasobu {r['name']}")

    # complexity
    bref = {"t": "b", "id": bid} if bid else None
    test_file = is_test_path(path)
    for f in [] if test_file else facts["functions"]:
        a, b = f["ccAfter"], f["ccBefore"]
        if a is None:
            continue
        if a > CC_LIMIT and (b is None or b <= CC_LIMIT):
            text = (f"Nowa funkcja {f['name']} ma złożoność {a} (limit {CC_LIMIT})" if b is None else
                    f"Funkcja {f['name']} przekracza limit złożoności: {b} → {a} (limit {CC_LIMIT})")
            reason("complexity", "warn", text, bref)
        elif b is not None and b > CC_LIMIT and a - b >= CC_GROWTH:
            reason("complexity", "warn", f"Funkcja {f['name']} jeszcze bardziej złożona: {b} → {a} (limit {CC_LIMIT})",
                   bref)
    nb, na = facts["nlocBefore"] or 0, facts["nlocAfter"]
    if na is not None and not test_file and facts["lang"] in ("py", "ts", "java") and nb < SIZE_LIMIT <= na:
        reason("complexity", "warn", f"Plik przekracza {SIZE_LIMIT} linii kodu ({nb} → {na})", bref)

    # tests
    tests_changed = _tests_changed(ch, facts, changes, built)
    if annex is None and kind and kind not in NO_LOGIC and not test_file \
            and facts["nature"] in ("code", "new") and (facts["additions"] or 0) >= TESTS_MIN_ADDED \
            and not tests_changed:
        reason("tests", "warn", "Zmiana logiki bez zmiany testów", bref)

    # outlier
    mine = _district(built, ch) if facts["basis"] != "refactor" and facts["nature"] != "moved" else None
    if mine is not None:
        others = [_district(built, c) for c in changes if c is not ch]
        if mine not in others and sum(1 for x in others if x is not None) >= OUTLIER_ELSEWHERE:
            reason("outlier", "warn", "Jedyny plik PR-a w tej dzielnicy: sprawdź, czy należy do tej zmiany",
                   {"t": "a", "id": mine})

    # shape
    for s, out in zip(facts["shapes"], shapes):
        if not s.get("users"):
            continue
        ref = {"t": "sh", "id": out["shapeId"]} if out["shapeId"] else None
        users = f"{s['users']} {_pl(s['users'], 'budynek', 'budynki', 'budynków')}"
        if s["status"] == "removed":
            reason("shape", "warn", f"Usuwa ładunek {s['name']}, którego używa {users}", ref)
        elif s["status"] == "added":
            reason("shape", "ok", f"Nowy ładunek {s['name']} (używa go {users})", ref)
        elif s.get("removed"):
            reason("shape", "warn", f"Usuwa pola {', '.join(s['removed'])} z {s['name']} (używa go {users})", ref)
        elif s.get("added"):
            reason("shape", "ok", f"Dodaje pola {', '.join(s['added'])} do {s['name']} (używa go {users})", ref)

    if facts["nature"] == "cosmetic":
        reason("cosmetic", "ok", "Tylko komentarze i formatowanie")

    reasons.sort(key=lambda r: (TONES[r["tone"]], KINDS.index(r["kind"])))
    tone = reasons[0]["tone"] if reasons else "ok"
    has_tests = built.details[bid]["hasTests"] if bid in built.details else (True if facts.get("tested") else None)
    return {"path": path, "from": ch.get("from"), "status": ch["status"], "buildingId": bid, "annex": annex,
            "basis": facts["basis"], "note": facts["note"], "additions": facts["additions"],
            "deletions": facts["deletions"], "nature": facts["nature"],
            "verdict": {"text": _verdict(ch, facts, built), "tone": tone}, "reasons": reasons, "role": role,
            "functions": facts["functions"], "imports": imports, "usedBy": used_by,
            "endpoints": endpoints, "shapes": shapes,
            "tests": {"changed": tests_changed, "hasTests": has_tests}, "diff": facts["diff"]}


def _verdict(ch: dict, facts: dict, built) -> str:
    nature = facts["nature"]
    funcs = facts["functions"]
    n_fun = lambda n: f"{n} {_pl(n, 'funkcję', 'funkcje', 'funkcji')}"   # noqa: E731
    if nature == "new":
        n = sum(1 for f in funcs if f["status"] == "added")
        if n:
            return f"Nowy plik: {n} {_pl(n, 'funkcja', 'funkcje', 'funkcji')}"
        lines = facts["nlocAfter"] if facts["nlocAfter"] is not None and facts["lang"] != "other" \
            else facts["additions"]
        if lines:
            return f"Nowy plik: {lines} {_pl(lines, 'linia', 'linie', 'linii')}"
        return "Nowy plik"
    if nature == "deleted":
        bid = ch.get("buildingId")
        n = len(built.details[bid].get("importsIn") or []) if bid in built.details and not ch.get("annex") else 0
        if n:
            who = _pl(n, "budynek go importował", "budynki go importowały", "budynków go importowało")
            return f"Usunięty plik ({n} {who})"
        return "Usunięty plik"
    if nature == "moved":
        return "Przeniesiony bez zmian treści"
    if nature == "cosmetic":
        return "Tylko komentarze i formatowanie"
    counts = facts["additions"], facts["deletions"]
    lines = f" (+{counts[0]}/-{counts[1]})" if None not in counts else ""
    if nature == "unknown":
        return f"Zmiana pliku{lines}: szczegóły niedostępne"
    by = {s: sum(1 for f in funcs if f["status"] == s) for s in ("changed", "added", "removed")}
    parts = []
    if by["changed"]:
        parts.append(f"zmienia {n_fun(by['changed'])}")
    if by["added"]:
        parts.append(f"dodaje {by['added'] if parts else n_fun(by['added'])}")
    if by["removed"]:
        parts.append(f"usuwa {by['removed'] if parts else n_fun(by['removed'])}")
    if not parts:                                 # nothing in functions: what else the file changes
        sh = {s: [x for x in facts["shapes"] if x["status"] == s] for s in ("added", "modified", "removed")}
        for st, verb in (("added", "dodaje"), ("modified", "zmienia"), ("removed", "usuwa")):
            if len(sh[st]) == 1:
                parts.append(f"{verb} ładunek {sh[st][0]['name']}")
            elif sh[st]:
                n = len(sh[st])
                parts.append(f"{verb} {n} {_pl(n, 'ładunek', 'ładunki', 'ładunków')}")
        if facts["imports"] and not parts:
            parts.append("zmienia importy")
    eps = {s: sum(1 for e in facts["endpoints"] if e["status"] == s) for s in ("added", "modified", "removed")}
    if eps["added"]:
        n = eps["added"]
        parts.append(f"{n} {_pl(n, 'nowy endpoint', 'nowe endpointy', 'nowych endpointów')}")
    if eps["removed"]:
        n = eps["removed"]
        parts.append(f"usuwa {n} {_pl(n, 'endpoint', 'endpointy', 'endpointów')}")
    if eps["modified"]:
        n = eps["modified"]
        parts.append(f"zmienia kontrakt {n} {_pl(n, 'endpointu', 'endpointów', 'endpointów')}")
    if not parts:
        parts.append(("zmienia kod poza funkcjami" if facts["lang"] in ("py", "ts", "java") else "zmienia treść pliku") + lines)
    text = ", ".join(parts)
    if ch["status"] == "renamed":
        return "Przeniesiony i zmieniony: " + text
    return text[0].upper() + text[1:]
