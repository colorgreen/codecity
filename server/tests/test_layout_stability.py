import unittest

from codecity.layout import default_groups
from codecity.store import Store
from codecity.world import WorldService

from fixtures import TempDir, commit, make_config, make_repo


def rect(b):
    return (b["x"], b["z"], b["w"], b["d"])


def overlaps(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


class StableGeographyTest(unittest.TestCase):
    def test_rescan_after_new_commit_moves_nothing(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            project = conf.projects[0]
            store = Store(conf.state_db)
            w1 = WorldService(store).get(project)[0].world
            before = {b["path"]: b for b in w1["buildings"]}
            deleted = "backend/app/services/a.py"
            self.assertIn(deleted, before)

            new_files = {
                "backend/app/services/new_service.py": "def f():\n    return 1\n",
                "backend/app/newpkg/thing.py": "def g():\n    return 2\n",
                "frontend/src/features/items/extra.tsx": "export const X = 1\n",
                "frontend/src/widgets/w.ts": "export const W = 2\n",
            }
            # enough files in one directory to overflow its district and force an annex
            new_files.update({f"frontend/src/core/many_{i}.ts": f"export const V{i} = {i}\n" for i in range(30)})
            commit(repo, "second", new_files, remove=[deleted])

            # a fresh service (new process) must read the persisted geography from the state DB
            store.close()
            store = Store(conf.state_db)
            w2 = WorldService(store).get(project)[0].world
            after = {b["path"]: b for b in w2["buildings"]}

            for path, b in before.items():
                if path == deleted:
                    continue
                self.assertIn(path, after)
                self.assertEqual(rect(after[path]), rect(b), path)
                self.assertEqual(after[path]["districtId"], b["districtId"], path)
                self.assertEqual(after[path]["id"], b["id"])
            self.assertNotIn(deleted, after)
            for path in new_files:
                self.assertIn(path, after)
            # the deleted file leaves an empty lot: no new building stands on it
            gone = rect(before[deleted])
            for path in new_files:
                self.assertFalse(overlaps(rect(after[path]), gone), path)
            # no two buildings overlap
            rects = sorted(rect(b) for b in w2["buildings"])
            for i, a in enumerate(rects):
                for b in rects[i + 1:]:
                    self.assertFalse(overlaps(a, b), (a, b))
            # districts and cities stay where they were (cities may only grow towards +Z)
            d1 = {d["id"]: d["rect"] for d in w1["districts"]}
            d2 = {d["id"]: d["rect"] for d in w2["districts"]}
            for k, r in d1.items():
                self.assertEqual(d2[k], r)
            self.assertGreater(len(d2), len(d1))           # annex and new top-level directory
            names = {d["name"] for d in w2["districts"]}
            self.assertTrue(any("(aneks" in n for n in names), names)
            self.assertIn("app/newpkg", names)
            c1 = {c["id"]: c["rect"] for c in w1["cities"]}
            for c in w2["cities"]:
                r0 = c1[c["id"]]
                r = c["rect"]
                self.assertEqual((r["x"], r["z"], r["w"]), (r0["x"], r0["z"], r0["w"]))
                self.assertGreaterEqual(r["d"], r0["d"])
                for d in w2["districts"]:
                    if d["cityId"] == c["id"]:
                        dr = d["rect"]
                        self.assertLessEqual(dr["z"] + dr["d"], r["z"] + r["d"])
                        self.assertLessEqual(dr["x"] + dr["w"], r["x"] + r["w"])
            g1 = {g["id"]: (g["side"], g["x"], g["z"]) for g in w1["gates"]}
            g2 = {g["id"]: (g["side"], g["x"], g["z"]) for g in w2["gates"]}
            self.assertEqual({k: g2[k] for k in g1}, g1)

            # the deleted file comes back: it gets its old lot again
            commit(repo, "third", {deleted: "from app.services import b\n"})
            w3 = WorldService(store).get(project)[0].world
            again = {b["path"]: b for b in w3["buildings"]}
            self.assertEqual(rect(again[deleted]), gone)
            store.close()

    def test_default_groups_size(self):
        rels = [f"features/f{i}/x{j}.ts" for i in range(20) for j in range(5)] + \
               [f"core/c{j}.ts" for j in range(30)] + ["main.ts"]
        groups = default_groups(rels)
        self.assertGreaterEqual(len(groups), 4)
        self.assertLessEqual(len(groups), 14)
        files = sorted(f for g in groups for f in g["files"])
        self.assertEqual(files, sorted(rels))


if __name__ == "__main__":
    unittest.main()
