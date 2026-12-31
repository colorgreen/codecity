"""A project of several repositories: one tree, snapshots as commits, PRs and Friday's data of all of them."""
import json
import unittest

from codecity import config as cfg
from codecity.config import FridayRepos
from codecity.fridaymulti import FridayMulti
from codecity.gitrepo import GitError
from codecity.multirepo import MultiRepo
from codecity.server import App
from codecity.world import is_test_path

from fixtures import BACKEND, FRONTEND, TempDir, commit, git, make_friday_db


def strip(files, top):
    return {p[len(top) + 1:]: s for p, s in files.items() if p.startswith(top + "/")}


def make(root, name, files):
    r = root / name
    r.mkdir()
    git(r, "init", "-q", "-b", "main")
    commit(r, "initial", files)
    return r


def project(**kw):
    comps = [{"name": "api", "role": "backend", "stack": "python", "repo": "api", "friday_repo": "O/api"},
             {"name": "ui", "role": "frontend", "stack": "node-web", "repo": "ui", "friday_repo": "O/ui", "path": "src"}]
    return {"key": "suite", "ref": "main", "components": comps, **kw}


class ConfigTest(unittest.TestCase):
    def test_component_repos(self):
        with TempDir() as d:
            p = cfg.parse({"project": [project()]}, app_root=d).projects[0]
        self.assertEqual([c.path for c in p.components], ["api", "ui/src"])
        self.assertEqual(list(p.mounts), ["api", "ui"])
        self.assertEqual(p.friday_repo, FridayRepos((("O/api", "api"), ("O/ui", "ui"))))
        self.assertFalse(p.prod or p.ask_friday)

    def test_wrong_mixtures_are_refused(self):
        half = project()
        del half["components"][1]["repo"]
        twice = project()
        twice["components"][1]["repo"] = "api"
        same = project()
        same["components"][1]["name"] = "api"
        for bad in (half, twice, same, project(repo="x"), project(friday_repo="O/x"), project(prod=True),
                    project(ask_friday=True), project(mirror=True)):
            with self.assertRaises(cfg.ConfigError):
                cfg.parse({"project": [bad]})


class MultiRepoTest(unittest.TestCase):
    def setUp(self):
        self.td = TempDir()
        self.root = self.td.__enter__()
        self.addCleanup(self.td.__exit__)
        self.api = make(self.root, "api", {"a.py": "x = 1\n", "same.py": "s = 1\n"})
        self.ui = make(self.root, "ui", {"src/b.ts": "export const b = 1\n", "same.py": "s = 1\n"})
        self.file = self.root / "snap" / "s.json"
        self.git = self.open()

    def open(self):
        return MultiRepo({"api": self.api, "ui": self.ui}, "main", self.file)

    def test_tree_and_snapshot(self):
        a = self.git.resolve("main")
        self.assertRegex(a, r"^[0-9a-f]{40}$")
        self.assertEqual({e.path for e in self.git.ls_tree(a)}, {"api/a.py", "api/same.py", "ui/src/b.ts", "ui/same.py"})
        self.assertEqual(self.git.resolve("main"), a)
        commit(self.ui, "more", {"src/c.ts": "export const c = 1\n"})
        b = self.git.resolve("main")
        self.assertNotEqual(a, b)
        self.assertTrue(self.git.is_ancestor(a, b))
        self.assertFalse(self.git.is_ancestor(b, a))
        self.assertEqual([(c.path, c.status) for c in self.git.diff(a, b)], [("ui/src/c.ts", "added")])
        self.assertEqual(self.git.read_at([(a, "ui/src/c.ts"), (b, "ui/src/c.ts"), (b, "api/a.py"), (b, "nope/x")]).keys(),
                         {(b, "ui/src/c.ts"), (b, "api/a.py")})
        self.assertEqual(self.open().diff(a, b)[0].path, "ui/src/c.ts")          # known after a restart
        with self.assertRaises(GitError):
            self.git.resolve("0" * 40)

    def test_pull_request_belongs_to_one_repository(self):
        git(self.ui, "checkout", "-q", "-b", "pr")
        head = commit(self.ui, "work", {"src/b.ts": "export const b = 2\n"})
        git(self.ui, "checkout", "-q", "main")
        commit(self.api, "api moves", {"a.py": "x = 2\n"})
        now = self.git.resolve("main")
        base = self.git.merge_base(now, head)
        self.assertEqual([c.path for c in self.git.diff(base, head)], ["ui/src/b.ts"])
        self.assertIn("export const b = 2", self.git.diff_text(base, head, ["ui/src/b.ts"]))
        self.assertEqual(self.git.diff_text(base, head, ["api/a.py"]), "")
        self.assertIn("api/a.py", {e.path for e in self.git.ls_tree(head)})       # the other repository as it is now
        self.assertEqual(self.git.missing_commits([head, "1" * 40]), ["1" * 40])

    def test_history(self):
        a = self.git.resolve("main")
        env = {"GIT_COMMITTER_DATE": "2040-01-01T00:00:00Z"}
        (self.api / "a.py").write_text("x = 3\n")
        git(self.api, "commit", "-qam", "Merged PR 7: feat: three", env=env)
        (self.ui / "src/b.ts").write_text("export const b = 3\n")
        git(self.ui, "commit", "-qam", "fix: b (#8)", env={"GIT_COMMITTER_DATE": "2040-01-02T00:00:00Z"})
        b = self.git.resolve("main")
        self.assertEqual([(n, t) for _s, _at, n, t in self.git.first_parent_log(a, b)], [(8, "fix: b"), (7, "feat: three")])
        self.assertEqual(set(self.git.pr_commits(b)), {7, 8})
        self.assertEqual(set().union(*self.git.first_parent_paths(a, b).values()), {"api/a.py", "ui/src/b.ts"})
        self.assertEqual(self.git.churn(b), {"api/a.py": 1, "ui/src/b.ts": 1})
        sets = self.git.churn_sets(b)
        self.assertFalse(sets["api/a.py"] & sets["ui/src/b.ts"])                  # two commits, not one
        self.assertEqual(self.git.churn(b, paths=["api", "ui/lib"]), {"api/a.py": 1})
        self.assertEqual(self.git.changed_lines(b, 2208988800, ["ui/src"]), {"ui/src/b.ts": 2})
        self.assertEqual(self.git.commit_before(b, 2208988799), a)
        self.assertIsNone(self.git.commit_before(b, 1))


class AppTest(unittest.TestCase):
    def test_world_and_pull_requests(self):
        with TempDir() as d:
            api, ui = make(d, "api", strip(BACKEND, "backend")), make(d, "ui", strip(FRONTEND, "frontend"))
            for r, n in ((api, 11), (ui, 12)):
                git(r, "checkout", "-q", "-b", "pr")
                commit(r, "w", {"src/extra.ts" if r == ui else "app/extra.py": "x = 1\n"})
                git(r, "checkout", "-q", "main")
            heads = {r: git(r, "rev-parse", "pr").strip() for r in (api, ui)}
            db = make_friday_db(d / "f.db", [
                {"repo": "O/api", "number": 11, "state": "OPEN", "head_sha": heads[api], "files": ["app/extra.py"]},
                {"repo": "O/ui", "number": 12, "state": "OPEN", "head_sha": heads[ui], "files": ["src/extra.ts"]}],
                [{"id": 1, "repo": "O/ui", "number": 12, "created_at": "2026-01-03T00:00:00Z",
                  "findings": [{"severity": "major", "title": "t", "file": "src/extra.ts", "line": 1}]}], [],
                [{"stage": "fixup", "repo": "O/api", "cost": 1.0}, {"stage": "fixup", "repo": "O/ui", "cost": 2.0},
                 {"stage": "fixup", "repo": "O/ui", "cost": 3.0}, {"stage": "fixup", "repo": "X/y", "cost": 99.0}])
            conf = cfg.parse({"server": {"state_db": str(d / "s.db"), "scenarios": str(d / "sc")},
                              "friday": {"db": str(db)}, "project": [project()]}, app_root=d)
            app = App(conf)
            p = conf.projects[0]
            built, _sc, _ = app.worlds.get(p)
            self.assertEqual({c["name"] for c in built.world["cities"]}, {"api", "ui"})
            self.assertTrue(built.world["flows"])                                 # calls of ui reach the api's gates
            self.assertEqual({x["id"] for x in app.turns.pr_summaries(p)}, {"11", "12"})
            t = app.turns.turn(p, "12")
            self.assertEqual([c["path"] for s in t["steps"] for c in s["changes"]], ["ui/src/extra.ts"])
            self.assertEqual(next(e["file"] for e in t["events"] if e["source"] == "review"), "ui/src/extra.ts")
            self.assertEqual(t["budget"]["avgFixupUsd"], 2.0)
            self.assertEqual(app.cards.detail(p, "11", "api/app/extra.py")["path"], "api/app/extra.py")
            json.dumps([app.freshness.status(p), app.orders.listing(p, built), app.assess.listing(p, "api/app/extra.py"),
                        app.findings.listing(p, "api/app/extra.py"), app.findings.work(p, built), app.prod.status(p),
                        app.whatsnew.get(p, built.world["project"]["sha"], None)])
            self.assertEqual(FridayMulti(db).pr_count("O/api"), 1)                # a plain name still works


class JavaTest(unittest.TestCase):
    def test_maven_tests_are_no_buildings(self):
        self.assertTrue(is_test_path("api/core/src/test/java/a/FooTest.java"))
        self.assertFalse(is_test_path("api/core/src/main/java/a/Foo.java"))


if __name__ == "__main__":
    unittest.main()
