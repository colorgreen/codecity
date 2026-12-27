"""Per-file analysis: metrics (lizard when installed, simple fallback) plus language facts. Results are keyed by
blob sha + analyzer version and cached in the state DB by the caller."""
from __future__ import annotations

import ast
import os
from concurrent.futures import ProcessPoolExecutor

from . import analyze_py, analyze_ts, resources

try:  # optional dependency
    import lizard  # type: ignore
    HAVE_LIZARD = True
except Exception:  # noqa: BLE001 - any import problem = fallback
    lizard = None
    HAVE_LIZARD = False

ANALYZER_NUMBER = "15"
ANALYZER_VERSION = f"{ANALYZER_NUMBER}{'L' if HAVE_LIZARD else 'F'}"
ANALYZER_VERSIONS = [ANALYZER_NUMBER + "L", ANALYZER_NUMBER + "F"]     # current results (with / without lizard)

PY_EXT = {".py"}
TS_EXT = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"}
CODE_EXT = PY_EXT | TS_EXT | {".vue", ".svelte", ".css", ".scss", ".sql", ".sh", ".go", ".rs", ".java", ".kt",
                              ".rb", ".php", ".cs", ".c", ".h", ".cpp", ".swift"}
BINARY_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip", ".gz", ".woff", ".woff2", ".ttf",
              ".eot", ".otf", ".mp3", ".mp4", ".wav", ".ogg", ".webm", ".jar", ".so", ".dll", ".exe", ".bin",
              ".lock", ".db", ".sqlite", ".avif", ".bmp", ".tiff", ".glb", ".gltf", ".hdr", ".ktx2"}
_LIZARD_EXT = TS_EXT | PY_EXT | {".go", ".rs", ".java", ".kt", ".rb", ".php", ".cs", ".c", ".h", ".cpp", ".swift",
                                 ".vue"}
MAX_ANALYZE_BYTES = 600_000


def ext_of(path: str) -> str:
    base = path.rsplit("/", 1)[-1]
    return "." + base.rsplit(".", 1)[-1].lower() if "." in base else ""


def lang_of(path: str) -> str:
    e = ext_of(path)
    if e in PY_EXT:
        return "py"
    if e in TS_EXT:
        return "ts"
    return "other"


def _py_functions(source: str) -> list[dict]:
    """Fallback metrics for Python from `ast`: cyclomatic complexity = 1 + branch points."""
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return []
    out = []
    branch = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler, ast.With, ast.AsyncWith, ast.IfExp,
              ast.comprehension, ast.Assert, ast.match_case)
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            cc = 1
            for n in ast.walk(node):
                if isinstance(n, branch):
                    cc += 1
                elif isinstance(n, ast.BoolOp):
                    cc += len(n.values) - 1
            end = getattr(node, "end_lineno", node.lineno)
            out.append({"name": node.name, "line": node.lineno, "nloc": end - node.lineno + 1, "cc": cc})
    return sorted(out, key=lambda f: f["line"])


def _metrics(path: str, source: str) -> dict:
    lines = source.count("\n") + (0 if source.endswith("\n") or not source else 1)
    e = ext_of(path)
    if HAVE_LIZARD and e in _LIZARD_EXT:
        try:
            r = lizard.analyze_file.analyze_source_code(path.rsplit("/", 1)[-1], source)
            funcs = [{"name": f.name, "line": f.start_line, "nloc": f.nloc, "cc": f.cyclomatic_complexity}
                     for f in r.function_list]
            return {"lines": lines, "nloc": r.nloc, "functions": funcs, "metrics": "lizard"}
        except Exception:  # noqa: BLE001 - lizard choked: fall back
            pass
    nloc = sum(1 for ln in source.splitlines() if ln.strip())
    if e in PY_EXT:
        funcs = _py_functions(source)
    elif e in TS_EXT:
        funcs = analyze_ts.fallback_functions(source)
    else:
        funcs = []
    return {"lines": lines, "nloc": nloc, "functions": funcs, "metrics": "fallback"}


def analyze_blob(path: str, data: bytes, metrics: bool = True) -> dict:
    """Facts of one file. `metrics=False` for test files (only imports needed)."""
    if len(data) > MAX_ANALYZE_BYTES or b"\0" in data[:4096]:
        return {"lines": data.count(b"\n"), "nloc": 0, "functions": [], "metrics": "skipped", "lang": "other"}
    source = data.decode("utf-8", "replace")
    res = _metrics(path, source) if metrics else {"lines": source.count("\n"), "nloc": 0, "functions": [],
                                                  "metrics": "none"}
    lang = lang_of(path)
    res["lang"] = lang
    name = path.rsplit("/", 1)[-1]
    if lang == "py":
        res["py"] = analyze_py.analyze(source, name)
        res["res"] = resources.detect_py(source)
    elif lang == "ts":
        res["ts"] = analyze_ts.analyze(source, name)
        res["res"] = resources.detect_ts(analyze_ts.strip_comments(source))
    return res


def _job(args):
    path, data, metrics = args
    return analyze_blob(path, data, metrics)


def analyze_many(jobs: list[tuple[str, bytes, bool]]) -> list[dict]:
    """Analyze many files, in parallel processes when there are enough of them."""
    if len(jobs) < 40 or os.environ.get("CODECITY_NO_PROCESSES"):
        return [_job(j) for j in jobs]
    workers = max(1, min(8, (os.cpu_count() or 2)))
    try:
        with ProcessPoolExecutor(max_workers=workers) as ex:
            return list(ex.map(_job, jobs, chunksize=8))
    except (OSError, RuntimeError):
        return [_job(j) for j in jobs]
