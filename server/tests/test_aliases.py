import json
import unittest

from codecity import aliases
from codecity.store import Store
from codecity.world import TsIndex, WorldService

from fixtures import TempDir, commit, make_config, make_repo

TSCONFIG = """{
  // the root config: references the app config
  "files": [],
  "references": [{ "path": "./tsconfig.app.json" }, { "path": "../elsewhere" }],
  "compilerOptions": {
    "paths": { "@ui/*": ["./src/ui/*"], "@ui": ["./src/ui"], },  /* trailing comma */
  },
}
"""
TSCONFIG_APP = """{
  "extends": "./tsconfig.base.json",
  "compilerOptions": { "strict": true },
}
"""
TSCONFIG_BASE = """{ "compilerOptions": { "baseUrl": "src", "paths": { "#feat/*": ["features/*"] } } }"""
VITE = """import { defineConfig } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const dynamic = process.env.X;

export default defineConfig({
  server: { proxy: { "/api": { target: "http://127.0.0.1:1" } } },   // not an alias
  resolve: {
    alias: {
      "@lib": r("./src/lib"),
      "@core": path.resolve(__dirname, "./src/core"),
      "@dyn": dynamic,
      "@abs": "/somewhere",
    },
  },
});
"""
FILES = {
    "frontend/tsconfig.json": TSCONFIG,
    "frontend/tsconfig.app.json": TSCONFIG_APP,
    "frontend/tsconfig.base.json": TSCONFIG_BASE,
    "frontend/vite.config.ts": VITE,
    "frontend/src/ui/Thing.tsx": "export const Thing = () => null\n",
    "frontend/src/ui/Other.tsx": "export const Other = () => null\n",
    "frontend/src/ui/index.ts": 'export * from "./Thing"\nexport * from "./Other"\n',
    "frontend/src/features/users/list.tsx": '''import { Thing } from "@ui/Thing"
import { Other } from "@ui"
import { api } from "@lib/api"
import { Missing } from "@ui/Missing"
import { useApi } from "#feat/../core/hooks"
import { x } from "@dyn/x"

export const List = () => [Thing, Other, api, Missing, useApi, x]
''',
}


class Comp:
    def __init__(self, path, stack="node-web", role="frontend"):
        self.path, self.stack, self.role = path, stack, role


class AliasUnitTest(unittest.TestCase):
    def test_jsonc(self):
        self.assertEqual(json.loads(aliases.strip_jsonc(TSCONFIG))["compilerOptions"]["paths"]["@ui"], ["./src/ui"])
        self.assertEqual(json.loads(aliases.strip_jsonc('{"a": "x // not a comment", "b": [1, 2,],}')),
                         {"a": "x // not a comment", "b": [1, 2]})

    def test_vite_literals(self):
        got = dict(aliases.vite_aliases(VITE, "frontend"))
        self.assertEqual(got, {"@lib": "frontend/src/lib", "@core": "frontend/src/core"})
        arr = 'export default { resolve: { alias: [{ find: "@x", replacement: path.resolve(__dirname, "src/x") }] } }'
        self.assertEqual(aliases.vite_aliases(arr, "web"), [])          # not a relative literal: ignored
        arr = arr.replace('"src/x"', '"./src/x"')
        self.assertEqual(aliases.vite_aliases(arr, "web"), [("@x", "web/src/x")])

    def test_rules(self):
        tracked = {p: str(i) for i, p in enumerate(FILES)}
        rules = aliases.load([Comp("frontend/src"), Comp("backend", "python", "backend")], tracked, FILES.get)
        self.assertEqual(len(rules), 1)
        r = rules[0]
        self.assertEqual(r.scope, "frontend")
        self.assertEqual(r.base_url, "frontend/src")
        self.assertEqual(r.match("@ui/Thing"), ["frontend/src/ui/Thing"])
        self.assertEqual(r.match("@ui"), ["frontend/src/ui"])
        self.assertEqual(r.match("#feat/a/b"), ["frontend/src/features/a/b"])
        self.assertEqual(r.match("@lib/api"), ["frontend/src/lib/api"])
        self.assertEqual(r.match("@core"), ["frontend/src/core"])
        self.assertIsNone(r.match("@dyn/x"))
        self.assertIsNone(r.match("react"))
        self.assertIn("frontend/tsconfig.base.json", r.sources)

    def test_never_a_guess(self):
        rules = aliases.load([Comp("frontend/src")], {p: "" for p in FILES}, FILES.get)
        idx = TsIndex(["frontend/src/ui/Thing.tsx", "frontend/src/ui/index.ts"], ["frontend/src"], rules)
        imp = "frontend/src/features/users/list.tsx"
        self.assertEqual(idx.resolve(imp, "@ui/Thing"), "frontend/src/ui/Thing.tsx")
        self.assertEqual(idx.resolve(imp, "@ui"), "frontend/src/ui/index.ts")
        self.assertIsNone(idx.resolve(imp, "@ui/Missing"))
        self.assertEqual(idx.missed, {(imp, "@ui/Missing")})
        self.assertIsNone(idx.resolve("other/x.ts", "@ui/Thing"))     # outside the scope of the rules


class AliasWorldTest(unittest.TestCase):
    def test_world_follows_aliases(self):
        with TempDir() as root:
            repo = make_repo(root)
            commit(repo, "aliases", FILES)
            conf = make_config(root, repo)
            store = Store(conf.state_db)
            try:
                built, sc, _ = WorldService(store).get(conf.projects[0])
                self.assertEqual([r.scope for r in sc.aliases], ["frontend"])
                w = built.world
                by = {b["path"]: b["id"] for b in w["buildings"]}
                roads = {(r["from"], r["to"]) for r in w["roads"]}
                lst = by["frontend/src/features/users/list.tsx"]
                self.assertIn((lst, by["frontend/src/ui/Thing.tsx"]), roads)
                self.assertIn((lst, by["frontend/src/ui/index.ts"]), roads)
                self.assertTrue(any(f["toAreaId"] and next(a for a in w["areas"] if a["id"] == f["toAreaId"])
                                    ["path"] == "frontend/src/ui" for f in w["flows"]))
                self.assertIn(("frontend/src/features/users/list.tsx", "@ui/Missing"), built.sem.tsidx.missed)
            finally:
                store.close()


if __name__ == "__main__":
    unittest.main()
