"""Config paths: relative paths follow `CODECITY_HOME` when set, else the app root; the release version."""
from __future__ import annotations

import io
import os
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from codecity import __main__ as cli
from codecity import config as cfg
from codecity import release_version

from fixtures import TempDir

APP = Path("/opt/app")
HOME = Path("/srv/cc")

FULL = {
    "server": {"state_db": "local/s.db", "scenarios": "local/sc", "web_dist": "local/dist"},
    "friday": {"db": "../friday/state/state.db"},
    "project": [{"key": "p", "repo": "repos/p", "preview": "local/previews/p",
                 "components": [{"name": "c", "role": "backend", "path": "", "stack": "python"}]}],
}


def _env(home: str | None):
    env = {k: v for k, v in os.environ.items() if k != cfg.HOME_ENV}
    if home is not None:
        env[cfg.HOME_ENV] = home
    return mock.patch.dict(os.environ, env, clear=True)


class HomeTest(unittest.TestCase):
    def test_without_home_relative_paths_follow_app_root(self):
        with _env(None):
            c = cfg.parse(FULL, app_root=APP)
        self.assertEqual(c.state_db, APP / "local/s.db")
        self.assertEqual(c.scenarios_dir, APP / "local/sc")
        self.assertEqual(c.web_dist, APP / "local/dist")
        self.assertEqual(c.friday_db, APP / "../friday/state/state.db")
        self.assertEqual(c.projects[0].repo, APP / "repos/p")
        self.assertEqual(c.projects[0].preview, APP / "local/previews/p")

    def test_home_takes_every_relative_path(self):
        with _env(str(HOME)):
            c = cfg.parse(FULL, app_root=APP)
        self.assertEqual(c.state_db, HOME / "local/s.db")
        self.assertEqual(c.scenarios_dir, HOME / "local/sc")
        self.assertEqual(c.web_dist, HOME / "local/dist")
        self.assertEqual(c.friday_db, HOME / "../friday/state/state.db")
        self.assertEqual(c.projects[0].repo, HOME / "repos/p")
        self.assertEqual(c.projects[0].preview, HOME / "local/previews/p")

    def test_defaults(self):
        for home, base in ((None, APP), ("", APP), (str(HOME), HOME)):
            with self.subTest(home=home), _env(home):
                c = cfg.parse({}, app_root=APP)
                self.assertEqual(c.state_db, base / "local/codecity.db")
                self.assertEqual(c.scenarios_dir, base / "local/scenarios")
                self.assertEqual(c.web_dist, APP / "web/dist")      # the shipped client, never under the home
                self.assertIsNone(c.friday_db)

    def test_absolute_paths_stay(self):
        with _env(str(HOME)):
            c = cfg.parse({"server": {"state_db": "/data/s.db"}, "friday": {"db": "/f/state.db"}}, app_root=APP)
        self.assertEqual((c.state_db, c.friday_db), (Path("/data/s.db"), Path("/f/state.db")))

    def test_load_uses_home(self):
        with TempDir() as root:
            path = root / "config.toml"
            path.write_text('[server]\nstate_db = "local/x.db"\n', encoding="utf-8")
            with _env(str(HOME)):
                self.assertEqual(cfg.load(path, app_root=APP).state_db, HOME / "local/x.db")


class VersionTest(unittest.TestCase):
    def test_release_version(self):
        with TempDir() as root:
            self.assertEqual(release_version(root), "dev")
            (root / "VERSION").write_text("0.1.7\nabc123\n2026-01-01T00:00:00Z\n", encoding="utf-8")
            self.assertEqual(release_version(root), "0.1.7")
            (root / "VERSION").write_text("", encoding="utf-8")
            self.assertEqual(release_version(root), "dev")

    def test_version_command(self):
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(cli.main(["version"]), 0)
        self.assertEqual(out.getvalue().strip(), cli.VERSION)


if __name__ == "__main__":
    unittest.main()
