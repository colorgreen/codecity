"""Resource detection (docs/contract.md, "Resources"): what counts as data storage and what does not."""
import unittest

from codecity.resources import aggregate, detect_py


def files_signals(src):
    return [(s["dir"], s["what"]) for s in detect_py(src)["signals"] if s["k"] == "files"]


def db_signals(src):
    return [(s["dir"], s["what"]) for s in detect_py(src)["signals"] if s["k"] == "database"]


class FilesTest(unittest.TestCase):
    def test_data_files_count(self):
        src = '''from pathlib import Path
import json, os, shutil

def save(state_dir, rows):
    p = state_dir / "rows.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows))
    tmp.replace(p)
    shutil.rmtree(state_dir / "old")
    with open(state_dir / "log.txt", "a") as f:
        json.dump(rows, f)
    return (state_dir / "rows.json").read_text()
'''
        got = files_signals(src)
        self.assertIn(("w", "tmp.write_text()"), got)
        self.assertIn(("w", "tmp.replace()"), got)                  # Path.replace moves a file
        self.assertIn(("w", "shutil.rmtree()"), got)
        self.assertIn(("w", "json.dump()"), got)
        self.assertIn(("r", "read_text()"), got)
        self.assertNotIn(("w", "p.parent.mkdir()"), got)            # only prepares the place tmp.replace writes

    def test_not_data_storage(self):
        src = '''import json, sys
from pathlib import Path
import yaml

PROMPTS = Path(__file__).resolve().parent / "prompts"
DOC = Path(__file__).parents[2] / "docs" / "standard.md"

def prompt(name):
    return (PROMPTS / f"{name}.md").read_text()

def standard(path: Path = DOC):
    return path.read_text()

def here():
    return Path(__file__).with_name("data.csv").read_text()

def settings(f):
    return yaml.safe_load(f.read_text()) or {}

def token(cfg):
    return cfg.token_file.read_text().strip()

def started(pid):
    return Path(f"/proc/{pid}/stat").read_text()

def emit(rows):
    json.dump(rows, sys.stdout)

class Pool:
    def end(self, repo):
        self.touch(repo)
'''
        rs = detect_py(src)
        self.assertEqual(rs["pkg"], ["DOC", "PROMPTS"])
        # left for the component-wide check: reads of paths built from those constants (`base`)
        self.assertEqual([(s["what"], s["base"]) for s in rs["signals"]],
                         [("read_text()", ["PROMPTS", "name"]), ("path.read_text()", ["DOC"])])
        rs2 = detect_py(src + '\ndef save(d):\n    (d / "x").write_text("1")\n')
        res = aggregate({"m.py": {"res": rs2}}, ["m.py"], {"m.py": "c"}, [], lambda s: s)
        self.assertEqual([w for _p, _l, w in res[0]["evidence"]], ["write_text()"])

    def test_package_data_across_files(self):
        common = detect_py('from pathlib import Path\nPROMPTS = Path(__file__).parent / "prompts"\n')
        user = detect_py('from .common import PROMPTS\n\ndef root():\n    return PROMPTS\n\n'
                         'def text(name):\n    return (root() / f"{name}.md").read_text()\n\n'
                         'def data(d):\n    (d / "x").write_text("1")\n    return (d / "y").read_text()\n')
        files = {"a/common.py": {"res": common}, "a/prompts.py": {"res": user}}
        city = {"a/common.py": "c", "a/prompts.py": "c"}
        res = aggregate(files, list(files), city, [], lambda s: s)
        quarry = next(r for r in res if r["kind"] == "files")
        self.assertEqual(quarry["writers"], ["a/prompts.py"])
        self.assertEqual([w for _p, _l, w in quarry["evidence"]], ["write_text()", "read_text()"])  # not root()


class DatabaseTest(unittest.TestCase):
    def test_dict_get_is_no_query(self):
        src = '''import sqlite3, yaml

def load(conn: sqlite3.Connection, f):
    cur = yaml.safe_load(f.read_text()) or {}
    return cur.get("key")

def item(session, model, key):
    return session.get(model, key)
'''
        self.assertEqual(db_signals(src), [("r", "session.get()")])

    def test_entity_names_alone_make_no_reader(self):
        entities = [{"id": "sh-user", "name": "User", "_r": {"api/report.py", "api/users.py"}, "_w": set()}]
        files = {"api/report.py": {"res": detect_py("from app.models import User\n\n"
                                                    "def report(db, user: User):\n    return helper(db, user.id)\n")},
                 "api/users.py": {"res": detect_py("from app.models import User\n\n"
                                                   "def get(db, uid):\n    return db.query(User).get(uid)\n")}}
        city = {p: "c" for p in files}
        res = aggregate(files, list(files), city, entities, lambda s: s)
        db = next(r for r in res if r["kind"] == "database")
        self.assertEqual(db["users"], ["api/users.py"])               # report.py only hands the session on


if __name__ == "__main__":
    unittest.main()
