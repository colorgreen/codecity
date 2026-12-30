"""Whose work: PRs and questions about somebody else's work (`foreign`), read from Friday's accounts and item authors."""
import unittest

from codecity.friday import FridayDB, foreign_decision

from fixtures import TempDir, make_friday_db

PRS = [{"number": 1, "state": "OPEN", "author": "Me"}, {"number": 2, "state": "OPEN", "author": "ola"},
       {"number": 3, "kind": "issue", "state": "OPEN", "author": "ola"}]
DECISIONS = [{"id": 1, "number": 1, "kind": "merge"}, {"id": 2, "number": 2, "kind": "takeover"},
             {"id": 3, "number": 2, "kind": "review"}, {"id": 4, "number": 3, "kind": "implement"},
             {"id": 5, "number": 3, "kind": "implement", "created_by": "autoimpl"}, {"id": 6, "kind": "scope"},
             {"id": 7, "number": 3, "kind": "scope"}]


class Foreign(unittest.TestCase):
    def data(self, login):
        with TempDir() as td:
            db = make_friday_db(td / "f.db", PRS, [], [], [], decisions=DECISIONS, login=login)
            d = FridayDB(db).owner_data("acme/demo", "2026-01-01T00:00:00Z")
        return ([p["number"] for p in d["prs"] if p["foreign"]], [x["id"] for x in d["decisions"] if x["foreign"]])

    def test_author_other_than_fridays_account(self):
        self.assertEqual(self.data("me"), ([2], [2, 3, 5, 7]))

    def test_unknown_login_hides_only_the_takeover_questions(self):
        self.assertEqual(self.data(None), ([], [2]))
        self.assertEqual(self.data(""), ([], [2]))

    def test_takeover_is_always_somebody_elses(self):
        self.assertTrue(foreign_decision("takeover", "fixup", False, "pr"))
        self.assertTrue(foreign_decision("fix", None, True, "pr"))
        self.assertFalse(foreign_decision("fix", None, True, "issue"))


if __name__ == "__main__":
    unittest.main()
