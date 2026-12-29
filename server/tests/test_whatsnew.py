"""What changed since a commit: moved definitions, PRs, files, estates, the plan; `since` and `days`."""
import time
import unittest

from codecity.server import App
from codecity.turn import TurnError
from codecity import analysis
from codecity.whatsnew import bodies, compare, names

from fixtures import TempDir, commit, git, make_config, make_repo

SVC = "backend/app/services/item_service.py"
NOTIFY = "backend/app/notify/mailer.py"
BIG = '''class ItemService:
    def price(self, item):
        total = item.price
        total += 1
        return total

    def send_mail(self, item):
        text = f"cena {item.price}"
        print(text)
        return text
'''
SMALL = '''from app.notify.mailer import Mailer


class ItemService:
    def price(self, item):
        total = item.price
        total += 1
        return total
'''
MAILER = '''class Mailer:
    def send_mail(self, item):
        text = f"cena {item.price}"
        print(text)
        return text
'''


class CompareTest(unittest.TestCase):
    def cmp(self, before, after):
        sides = {"before": before, "after": after}
        facts = {(s, p): analysis.analyze_blob(p, src.encode()) for s, files in sides.items() for p, src in files.items()}
        keys = {s: [(p, *k) for p in files for k in names(facts[s, p])] for s, files in sides.items()}
        return compare(keys["before"], keys["after"],
                       lambda s, k: bodies(k[0], sides[s][k[0]].encode(), facts[s, k[0]])[k[1:]])

    def test_method_moves_to_a_new_class(self):
        got = self.cmp({"a.py": BIG}, {"a.py": SMALL, "b.py": MAILER})
        self.assertEqual([(a[2], b[0], b[2]) for a, b in got["moves"]], [("ItemService.send_mail", "b.py", "Mailer.send_mail")])
        self.assertEqual((got["added"], got["removed"]), ([("b.py", "Mailer")], []))

    def test_a_moved_class_speaks_for_its_methods(self):
        got = self.cmp({"a.py": BIG}, {"b.py": BIG})
        self.assertEqual([(a[1], b[2]) for a, b in got["moves"]], [("class", "ItemService")])

    def test_same_name_other_body_is_not_a_move(self):
        other = "def run(x):\n    a = 1\n    b = 2\n    return a + b\n"
        got = self.cmp({"a.py": "def run(x):\n    for i in x:\n        print(i)\n"}, {"b.py": other})
        self.assertEqual(got["moves"], [])

    def test_typescript_function(self):
        src = "export function toTotal(x: number) {\n  const y = x * 2;\n  return y;\n}\n"
        got = self.cmp({"a.ts": src}, {"lib/b.ts": src})
        self.assertEqual([(a[0], b[0], b[2]) for a, b in got["moves"]], [("a.ts", "lib/b.ts", "toTotal")])

    def test_short_and_nested_functions_are_left_out(self):
        one = "def outer(x):\n    def inner(y):\n        a = y\n        return a\n    return inner(x)\n\n\ndef tiny():\n    return 1\n"
        got = self.cmp({"a.py": one}, {"b.py": one})
        self.assertEqual([a[2] for a, _b in got["moves"]], ["outer"])


class WhatsNewTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        repo = make_repo(root)
        cls.start = commit(repo, "service", {SVC: BIG})
        cls.first = commit(repo, "Wydziel maila (#12)", {SVC: SMALL, "backend/app/notify/__init__.py": "", NOTIFY: MAILER})
        git(repo, "mv", "backend/app/database.py", "backend/app/db.py")
        cls.last = commit(repo, "Merge pull request #13 from acme/x\n\nZmiana nazwy bazy")
        cls.conf = make_config(root, repo)
        cls.app, cls.project = App(cls.conf), cls.conf.projects[0]

    @classmethod
    def tearDownClass(cls):
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def test_since(self):
        d = self.app.whatsnew.get(self.project, self.start, None)
        self.assertEqual((d["from"], d["to"], d["commits"]), (self.start, self.last, 2))
        self.assertEqual([(p["number"], p["title"]) for p in d["prs"]], [(13, "Zmiana nazwy bazy"), (12, "Wydziel maila")])
        (m,) = d["moves"]
        self.assertEqual((m["name"], m["from"]["symbol"], m["to"]["symbol"], m["to"]["path"], m["prs"]),
                         ("send_mail", "ItemService.send_mail", "Mailer.send_mail", NOTIFY, [12]))
        self.assertIsNotNone(m["to"]["buildingId"])
        self.assertEqual([c["symbol"] for c in d["classesAdded"]], ["Mailer"])
        self.assertEqual([(f["from"], f["path"], f["prs"]) for f in d["filesMoved"]],
                         [("backend/app/database.py", "backend/app/db.py", [13])])
        self.assertEqual([a["path"] for a in d["areasAdded"]], ["backend/app/notify"])
        self.assertEqual(d["plan"]["basis"], "diff")
        self.assertIn("added", {x["status"] for x in d["plan"]["dependencies"]})          # services -> notify
        self.assertNotIn("inputs", d)

    def test_nothing_new_and_unknown_commits(self):
        d = self.app.whatsnew.get(self.project, self.last, None)
        self.assertEqual((d["commits"], d["filesChanged"], d["moves"], d["plan"]["dependencies"]), (0, 0, [], []))
        for bad in ("f" * 40, "", "--all"):
            with self.assertRaises(TurnError) as e:
                self.app.whatsnew.get(self.project, bad, None)
            self.assertEqual(e.exception.code, "unknown_commit")

    def test_days(self):
        with self.assertRaises(TurnError) as e:
            self.app.whatsnew.get(self.project, None, 7)                                     # the whole history is newer
        self.assertEqual(e.exception.code, "no_commit")
        self.app.whatsnew.clock = lambda: time.time() + 8 * 86400
        try:
            self.assertEqual(self.app.whatsnew.get(self.project, None, 7)["commits"], 0)
        finally:
            self.app.whatsnew.clock = time.time


if __name__ == "__main__":
    unittest.main()
