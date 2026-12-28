"""Symbols for the search (docs/contract.md "Symbols"): classes, interfaces, functions and methods per file."""
import gzip
import json
import threading
import unittest
import urllib.error
import urllib.request

from codecity import analysis, symbols
from codecity.server import App, make_server

from fixtures import TempDir, commit, git, make_config

FILES = {
    "backend/app/__init__.py": "",
    "backend/app/packs.py": '''class StackPack:
    """A stack."""

    def detect(self, root):
        def inner():
            return 1
        return inner()

    def _hidden(self):
        return 2


async def run_claude(prompt):
    return prompt


def one(): return 1
''',
    "backend/app/.env.py": "def secret_fn():\n    return 1\n",
    "frontend/src/main.ts": '''import { Store } from "./store";

export interface Repo {
  load(id: string): Promise<string>;
}

export class Store implements Repo {
  load(id: string) { return Promise.resolve(id); }
  save = (x: number) => x + 1;
}

export function boot(): void {
  const helper = () => 1;
  helper();
  [1, 2].map((x) => x * 2);
}
''',
    "frontend/src/store.ts": "export const store = 1;\n",
}


def by_name(data):
    paths = data["files"]
    return {name: {"kind": kind, "path": paths[fi][0], "buildingId": paths[fi][1], "line": line}
            for name, kind, fi, line in data["symbols"]}


class SymbolsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls.root = cls._tmp.__enter__()
        repo = cls.repo = root / "repo"
        repo.mkdir()
        git(repo, "init", "-q", "-b", "main")
        commit(repo, "initial", FILES)
        cls.conf = make_config(root, repo)
        cls.app = App(cls.conf)
        cls.project = cls.conf.projects[0]
        cls.data = json.loads(cls.app.symbols.get(cls.project)["raw"])
        cls.syms = by_name(cls.data)

    @classmethod
    def tearDownClass(cls):
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def test_python_classes_methods_functions(self):
        s = self.syms
        self.assertEqual(s["StackPack"]["kind"], "class")
        self.assertEqual(s["StackPack"]["line"], 1)
        self.assertEqual((s["StackPack.detect"]["kind"], s["StackPack.detect"]["line"]), ("method", 4))
        self.assertEqual(s["StackPack._hidden"]["kind"], "method")
        if analysis.HAVE_LIZARD:                   # the fallback metrics do not tell nested functions apart
            self.assertEqual(s["StackPack.detect.inner"]["kind"], "function")
        self.assertEqual((s["run_claude"]["kind"], s["run_claude"]["line"]), ("function", 13))
        self.assertIn("one", s)                    # a one-line def

    def test_ts_interfaces_classes_methods(self):
        s = self.syms
        self.assertEqual((s["Repo"]["kind"], s["Repo"]["line"]), ("interface", 3))
        self.assertEqual((s["Store"]["kind"], s["Store"]["line"]), ("class", 7))
        self.assertEqual(s["Store.load"]["kind"], "method")
        self.assertEqual(s["Store.save"]["kind"], "method")
        self.assertEqual((s["boot"]["kind"], s["boot"]["path"]), ("function", "frontend/src/main.ts"))
        self.assertFalse(any(n.startswith("(") for n in s))

    def test_building_ids_match_the_world(self):
        built, _sc, _ = self.app.worlds.get(self.project)
        ids = {b["path"]: b["id"] for b in built.world["buildings"]}
        for path, bid in self.data["files"]:
            self.assertEqual(ids[path], bid)
        self.assertEqual(self.data["sha"], built.world["project"]["sha"])
        self.assertFalse(self.data["truncated"])

    def test_sensitive_files_never_appear(self):
        self.assertNotIn("secret_fn", self.syms)
        self.assertFalse(any(".env" in p for p, _b in self.data["files"]))

    def test_cached_per_world_and_dropped_on_a_new_one(self):
        first = self.app.symbols.get(self.project)
        self.assertIs(self.app.symbols.get(self.project), first)
        commit(self.repo, "more", {"backend/app/extra.py": "class Extra:\n    pass\n"})
        try:
            again = self.app.symbols.get(self.project)
            self.assertIsNot(again, first)
            self.assertIn("Extra", by_name(json.loads(again["raw"])))
        finally:
            git(self.repo, "reset", "-q", "--hard", "HEAD~1")
            self.app.worlds.get(self.project)

    def test_symbols_of_caps_and_skips_anonymous(self):
        facts = {"lang": "ts", "functions": [{"name": "(anonymous)", "line": 1}, {"name": "fn@2", "line": 2}]
                 + [{"name": f"f{i}", "line": i + 3} for i in range(symbols.PER_FILE + 50)]}
        got = symbols.symbols_of(facts)
        self.assertEqual(len(got), symbols.PER_FILE)
        self.assertEqual(got[0], ("f0", "function", 3))

    def test_http(self):
        httpd = make_server(self.conf, "127.0.0.1", 0, self.app, quiet=True)
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        base = f"http://127.0.0.1:{httpd.server_address[1]}/api/projects"

        def get(path, headers=None):
            try:
                with urllib.request.urlopen(urllib.request.Request(base + path, headers=headers or {})) as r:
                    raw = r.read()
                    if r.headers.get("Content-Encoding") == "gzip":
                        raw = gzip.decompress(raw)
                    return r.status, json.loads(raw) if raw else None, r.headers
            except urllib.error.HTTPError as e:
                with e:
                    body = e.read()
                    return e.code, json.loads(body) if body else None, e.headers
        try:
            st, data, h = get("/demo/symbols", {"Accept-Encoding": "gzip"})
            self.assertEqual(st, 200)
            self.assertEqual(h.get("Content-Encoding"), "gzip")
            self.assertIn("StackPack", by_name(data))
            st, _, _ = get("/demo/symbols", {"If-None-Match": h.get("ETag")})
            self.assertEqual(st, 304)
            st, err, _ = get("/nope/symbols")
            self.assertEqual((st, err["error"]["code"]), (404, "unknown_project"))
        finally:
            httpd.shutdown()
            httpd.server_close()


if __name__ == "__main__":
    unittest.main()
