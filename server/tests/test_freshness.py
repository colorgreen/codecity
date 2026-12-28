"""Freshness: the watcher, revisions and the long poll, `behind`, Code City's own mirrors (docs/contract.md
"Freshness: where the map comes from and how it refreshes")."""
import json
import sqlite3
import threading
import time
import unittest
import urllib.request

from codecity import config as cfg
from codecity.gitrepo import GitRepo, MirrorRepo, strip_credentials
from codecity.server import App, make_server
from codecity.world import Revisions

from fixtures import BACKEND, FRONTEND, TempDir, commit, git, make_config, make_friday_db, make_repo

SYNC_STATE = "CREATE TABLE sync_state (repo TEXT PRIMARY KEY, synced_at TEXT, main_ref TEXT, main_sha TEXT, " \
             "main_checked_at TEXT)"


def set_upstream(db, sha, ref="main"):
    conn = sqlite3.connect(db)
    conn.execute("CREATE TABLE IF NOT EXISTS " + SYNC_STATE[len("CREATE TABLE "):])
    conn.execute("INSERT OR REPLACE INTO sync_state VALUES ('acme/demo', '2026-01-05T00:00:00Z', ?, ?, "
                 "'2026-01-05T00:00:01Z')", (ref, sha))
    conn.commit()
    conn.close()


def refs(repo):
    return git(repo, "for-each-ref", "--format=%(refname) %(objectname)")


class RevisionsTest(unittest.TestCase):
    def test_wait_returns_early_on_a_bump_and_on_timeout_unchanged(self):
        r = Revisions()
        self.assertEqual(r.bump("p"), 1)
        threading.Timer(0.2, lambda: r.bump("p")).start()
        t0 = time.time()
        self.assertEqual(r.wait("p", 1, 5), 2)
        self.assertLess(time.time() - t0, 2)
        t0 = time.time()
        self.assertEqual(r.wait("p", 2, 0.3), 2)
        self.assertGreaterEqual(time.time() - t0, 0.29)
        self.assertEqual(r.wait("p", 7, 5), 2)            # a restarted server is lower: answered at once

    def test_world_swap_always_bumps(self):
        r = Revisions()
        r.bump("p")
        self.assertEqual(r.world_swapped("p", 1), 2)       # a Friday bump during the build does not swallow it
        self.assertEqual((r.peek("p"), r.world("p")), (2, 1))


class WatcherTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TempDir()
        self.root = self._tmp.__enter__()
        self.repo = make_repo(self.root)
        self.db = make_friday_db(self.root / "friday.db",
                                 prs=[{"number": 1, "files": ["backend/app/api/items.py"], "state": "OPEN"}],
                                 reviews=[], checks=[], runs=[])
        self.conf = make_config(self.root, self.repo, friday_db=self.db)
        self.app = App(self.conf)
        self.project = self.conf.projects[0]
        self.fresh = self.app.freshness
        self.fresh.log = lambda msg: None

    def tearDown(self):
        self.app.store.close()
        self._tmp.__exit__(None, None, None)

    def test_moved_ref_rebuilds_and_bumps(self):
        built, _sc, _ = self.app.worlds.get(self.project)
        self.fresh.check(self.project)                       # baseline: nothing changed
        r0 = self.app.revisions.peek("demo")
        self.assertEqual(built.world["project"]["revision"], r0)
        self.fresh.check(self.project)
        self.assertEqual(self.app.revisions.peek("demo"), r0)
        sha = commit(self.repo, "add", {"backend/app/new_mod.py": "def f():\n    return 1\n"})
        self.fresh.check(self.project)
        st = self.fresh.status(self.project)
        self.assertEqual(st["revision"], r0 + 1)
        self.assertEqual((st["sha"], st["worldRevision"], st["rebuilding"]), (sha, r0 + 1, False))
        w = self.app.worlds.cached("demo")[1].world
        self.assertIn("backend/app/new_mod.py", {b["path"] for b in w["buildings"]})
        self.assertEqual(w["project"]["revision"], r0 + 1)

    def test_old_world_is_served_while_rebuilding(self):
        built, _sc, _ = self.app.worlds.get(self.project)
        commit(self.repo, "add", {"backend/app/other.py": "X = 1\n"})
        self.app.worlds._building.add("demo")                # as if the watcher were rebuilding now
        self.assertIs(self.app.worlds.get(self.project)[0], built)
        self.assertTrue(self.fresh.status(self.project)["rebuilding"])
        self.app.worlds._building.discard("demo")
        self.assertIsNot(self.app.worlds.get(self.project)[0], built)

    def test_friday_change_invalidates_without_a_rebuild(self):
        self.app.worlds.get(self.project)
        self.app.owner.insights(self.project, 30)
        self.assertTrue(any(k[0] == "demo" for k in self.app.owner._cache))
        self.fresh.check(self.project)
        r0, w0 = self.app.revisions.peek("demo"), self.app.revisions.world("demo")
        self.assertIsNone(self.fresh.status(self.project)["friday"]["changedAt"])
        conn = sqlite3.connect(self.db)
        conn.execute("INSERT INTO reviews (id, repo, number, head_sha, verdict, findings, created_at) "
                     "VALUES (9, 'acme/demo', 1, 'x', 'take', '[]', '2026-01-09T00:00:00Z')")
        conn.commit()
        conn.close()
        self.fresh.check(self.project)
        st = self.fresh.status(self.project)
        self.assertEqual((st["revision"], st["worldRevision"]), (r0 + 1, w0))
        self.assertIsNotNone(st["friday"]["changedAt"])
        self.assertFalse(any(k[0] == "demo" for k in self.app.owner._cache))

    def test_behind(self):
        head = git(self.repo, "rev-parse", "HEAD").strip()
        parent = commit(self.repo, "second", {"backend/app/z.py": "Z = 1\n"})
        self.app.worlds.get(self.project)
        self.assertIsNone(self.fresh.status(self.project)["upstream"])       # no sync_state row
        cases = [("f" * 40, "main", True),                 # GitHub has a commit the clone never got
                 (head, "main", False),                    # GitHub is behind the clone (an ancestor)
                 (parent, "main", False),                  # the same commit
                 ("f" * 40, "dev", False)]                 # another branch than the configured ref follows
        for sha, ref, behind in cases:
            set_upstream(self.db, sha, ref)
            self.fresh.check(self.project)
            up = self.fresh.status(self.project)["upstream"]
            self.assertEqual((up["sha"], up["ref"], up["behind"]), (sha, ref, behind), (sha, ref))


class LongPollTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        cls.conf = make_config(root, make_repo(root))
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def get(self, path):
        with urllib.request.urlopen(self.base + path, timeout=40) as r:
            return json.loads(r.read())

    def test_long_poll(self):
        self.get("/api/projects/demo/world")
        st = self.get("/api/projects/demo/revision")
        n = st["revision"]
        self.assertEqual(st["worldRevision"], n)
        self.assertEqual(self.get("/api/projects")[0]["revision"], n)
        for k in ("sha", "scannedAt", "friday", "upstream", "fetch", "rebuilding"):
            self.assertIn(k, st)
        self.assertIsNone(st["friday"])
        # timeout: held about `wait` seconds, the revision unchanged
        t0 = time.time()
        self.assertEqual(self.get(f"/api/projects/demo/revision?after={n}&wait=1")["revision"], n)
        self.assertGreaterEqual(time.time() - t0, 0.95)
        # early: answered when the revision moves; other requests are served meanwhile
        out = {}
        th = threading.Thread(target=lambda: out.update(
            r=self.get(f"/api/projects/demo/revision?after={n}&wait=25"), t=time.time()))
        t0 = time.time()
        th.start()
        time.sleep(0.3)
        t1 = time.time()
        self.assertTrue(self.get("/api/health")["ok"])
        self.assertLess(time.time() - t1, 1)
        self.app.revisions.bump("demo")
        th.join(10)
        self.assertEqual(out["r"]["revision"], n + 1)
        self.assertLess(out["t"] - t0, 3)


class MirrorTest(unittest.TestCase):
    """A bare "remote", a clone of it as the configured checkout, a second clone to push from."""

    def setUp(self):
        self._tmp = TempDir()
        self.root = root = self._tmp.__enter__()
        self.remote = root / "remote.git"
        git(root, "init", "-q", "--bare", "-b", "main", str(self.remote))
        self.dev = root / "dev"
        git(root, "clone", "-q", str(self.remote), str(self.dev))
        self.first = commit(self.dev, "initial", {**BACKEND, **FRONTEND})
        git(self.dev, "push", "-q", "origin", "HEAD:main")
        self.checkout = root / "checkout"
        git(root, "clone", "-q", str(self.remote), str(self.checkout))
        self.checkout_refs = refs(self.checkout)
        self.now = 1_000_000.0

    def tearDown(self):
        self.app.store.close()
        self._tmp.__exit__(None, None, None)

    def make_app(self, friday_db=None):
        data = {"server": {"state_db": str(self.root / "state.db"), "scenarios": str(self.root / "scenarios"),
                           "web_dist": str(self.root / "dist"), "fetch_minutes": 10},
                "project": [{"key": "demo", "name": "Demo", "repo": str(self.checkout), "ref": "origin/main",
                             "mirror": True, "components": [
                                 {"name": "backend", "role": "backend", "path": "backend", "stack": "python"},
                                 {"name": "frontend", "role": "frontend", "path": "frontend/src", "stack": "node-web"}]}]}
        if friday_db:
            data["friday"] = {"db": str(friday_db)}
            data["project"][0]["friday_repo"] = "acme/demo"
        self.conf = cfg.parse(data, app_root=self.root)
        self.app = App(self.conf)
        self.app.freshness.clock = lambda: self.now
        self.app.freshness.log = lambda msg: None
        self.project = self.conf.projects[0]
        return self.app

    def push_change(self):
        sha = commit(self.dev, "more", {"backend/app/fresh.py": "def fresh():\n    return 2\n"})
        git(self.dev, "push", "-q", "origin", "HEAD:main")
        pr = commit(self.dev, "pr", {"backend/app/pr_only.py": "P = 1\n"})
        git(self.dev, "push", "-q", "origin", f"{pr}:refs/pull/7/head")
        return sha, pr

    def test_mirror_created_fetched_and_checkout_untouched(self):
        app = self.make_app()
        self.assertEqual((self.project.ref, self.project.checkout), ("refs/heads/main", self.checkout))
        self.assertEqual(self.project.repo, self.root / "local" / "mirrors" / "demo.git")
        built, sc, _ = app._world(app._project("demo"))      # first use clones the mirror
        self.assertTrue(MirrorRepo(self.project.repo).exists())
        self.assertEqual(sc.sha, self.first)
        sha, pr = self.push_change()
        self.now += 120                                       # less than fetch_minutes: no fetch yet
        app.freshness.check(self.project)
        self.assertEqual(app.worlds.cached("demo")[0], self.first)
        self.now += 600
        r0 = app.revisions.peek("demo")
        app.freshness.check(self.project)
        st = app.freshness.status(self.project)
        self.assertEqual((st["sha"], st["fetch"]["ok"], st["revision"]), (sha, True, r0 + 1))
        mirror = GitRepo(self.project.repo)
        self.assertEqual(mirror.resolve("refs/pull/7/head"), pr)
        self.assertIn("backend/app/fresh.py", {b["path"] for b in app.worlds.cached("demo")[1].world["buildings"]})
        self.assertEqual(refs(self.checkout), self.checkout_refs)   # the configured checkout never moves

    def test_fetch_failure_keeps_the_old_world(self):
        app = self.make_app()
        app._world(app._project("demo"))
        self.push_change()
        self.remote.rename(self.root / "gone.git")
        self.now += 700
        r0 = app.revisions.peek("demo")
        app.freshness.check(self.project)
        st = app.freshness.status(self.project)
        self.assertEqual((st["sha"], st["fetch"]["ok"], st["revision"]), (self.first, False, r0 + 1))   # badge news
        self.assertTrue(st["fetch"]["error"].startswith("git fetch: fatal:"), st["fetch"]["error"])
        self.assertNotIn("\n", st["fetch"]["error"])
        self.assertTrue(app.worlds.cached("demo"))
        self.assertEqual(refs(self.checkout), self.checkout_refs)

    def test_friday_heads_trigger_a_fetch(self):
        db = make_friday_db(self.root / "friday.db", prs=[], reviews=[], checks=[], runs=[])
        app = self.make_app(db)
        app._world(app._project("demo"))
        sha, pr = self.push_change()
        conn = sqlite3.connect(db)
        conn.execute("INSERT INTO items (repo, number, kind, title, state, created_at, updated_at, head_sha, files) "
                     "VALUES ('acme/demo', 7, 'pr', 'PR', 'OPEN', '2026-01-01', '2026-01-02', ?, '[]')", (pr,))
        conn.commit()
        conn.close()
        set_upstream(db, sha)
        app.freshness.check(self.project)                    # within a minute of the clone: not yet
        self.assertTrue(app.freshness.status(self.project)["upstream"]["behind"])
        self.now += 61                                        # well before fetch_minutes: Friday knows more
        app.freshness.check(self.project)
        st = app.freshness.status(self.project)
        self.assertEqual((st["sha"], st["upstream"]["behind"], st["fetch"]["ok"]), (sha, False, True))
        self.assertTrue(GitRepo(self.project.repo).has_commit(pr))
        self.now += 61                                        # nothing missing any more: no fetch
        before = st["fetch"]["at"]
        app.freshness.check(self.project)
        self.assertEqual(app.freshness.status(self.project)["fetch"]["at"], before)

    def test_mirror_without_origin_reports_the_error(self):
        git(self.checkout, "remote", "remove", "origin")
        app = self.make_app()
        st = app.freshness.status(self.project)
        self.assertIsNone(st["fetch"])
        self.assertFalse(app.freshness.ensure_mirror(self.project))
        self.assertIn("remote.origin.url", app.freshness.status(self.project)["fetch"]["error"])


    def test_mirror_url_overrides_the_checkout_origin(self):
        # the checkout's origin points elsewhere (a fork): mirror_url names the repository where the PRs live
        git(self.checkout, "remote", "set-url", "origin", str(self.root / "no-such-fork.git"))
        self.make_app()
        self.project.mirror_url = str(self.remote)
        self.assertTrue(self.app.freshness.ensure_mirror(self.project))
        self.assertTrue((self.project.repo / "HEAD").exists())

class ConfigTest(unittest.TestCase):
    def test_mirror_ref_and_defaults(self):
        self.assertEqual([cfg.mirror_ref(r) for r in ("origin/main", "refs/remotes/origin/dev", "HEAD", "main")],
                         ["refs/heads/main", "refs/heads/dev", "HEAD", "main"])
        with TempDir() as root:
            conf = make_config(root, root)
            self.assertEqual((conf.watch_seconds, conf.fetch_minutes, conf.projects[0].mirror), (30, 10, False))
            self.assertEqual(conf.projects[0].repo, root)


class CredentialsTest(unittest.TestCase):
    def test_strip(self):
        self.assertEqual(strip_credentials("fatal: https://bob:tok3n@github.com/a/b.git not found"),
                         "fatal: https://github.com/a/b.git not found")
        self.assertEqual(strip_credentials("git@github.com:a/b.git"), "git@github.com:a/b.git")


if __name__ == "__main__":
    unittest.main()
