import hashlib
import json
import os
import random
import threading
import time
import unittest
import urllib.error
import urllib.request

from codecity import insights as ins_mod
from codecity.friday import FridayDB
from codecity.insights import InsightsService, OwnerError, assign_levels, budget, percentiles, select_estates
from codecity.server import App, make_server
from codecity.store import Store
from codecity.world import WorldService

from fixtures import TempDir, make_config, make_friday_db, make_repo

DAY = 86400
API = "backend/app/api/items.py"
SVC = "backend/app/services/item_service.py"
PAGE = "frontend/src/features/items/page.tsx"


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def build_db(path, now, head):
    ago = lambda d: iso(now - d * DAY)        # noqa: E731
    prs = [
        {"number": 7, "state": "OPEN", "head_sha": head, "ci_state": "SUCCESS", "created_at": ago(2),
         "updated_at": ago(0.5), "files": [API, "backend/app/services/tags.py"]},
        {"number": 8, "state": "OPEN", "head_sha": "h8", "ci_state": "FAILURE", "created_at": ago(5),
         "updated_at": ago(3), "files": [SVC], "url": "https://github.com/acme/demo/pull/8"},
        {"number": 9, "state": "OPEN", "head_sha": "h9", "ci_state": "SUCCESS", "mergeable": "CONFLICTING",
         "created_at": ago(1), "updated_at": ago(0.2), "files": [SVC]},
        {"number": 10, "state": "OPEN", "head_sha": "h10", "ci_state": "SUCCESS", "created_at": ago(1),
         "updated_at": ago(0.2), "files": [SVC]},
        {"number": 11, "state": "OPEN", "head_sha": "h11", "ci_state": "SUCCESS", "created_at": ago(1),
         "updated_at": ago(0.2), "files": [SVC]},
        {"number": 12, "state": "OPEN", "head_sha": "h12", "ci_state": "SUCCESS", "created_at": ago(1),
         "updated_at": ago(0.2), "files": [SVC]},
        {"number": 13, "state": "OPEN", "head_sha": "h13", "ci_state": "SUCCESS", "created_at": ago(1),
         "updated_at": ago(0.2), "files": [SVC]},
        {"number": 20, "state": "MERGED", "created_at": ago(2), "closed_at": ago(1), "updated_at": ago(1),
         "files": [PAGE]},
        {"number": 21, "state": "MERGED", "created_at": ago(9), "closed_at": ago(8), "updated_at": ago(8),
         "files": ["frontend/src/features/items/api.ts", "frontend/src/features/users/page.tsx"]},
        {"number": 22, "state": "MERGED", "created_at": ago(9), "closed_at": ago(8), "updated_at": ago(8),
         "files": ["frontend/src/App.tsx", "docs/readme.md"]},
        {"number": 23, "state": "MERGED", "created_at": ago(200), "closed_at": ago(199), "updated_at": ago(199),
         "files": [API]},                                                   # outside every window
        {"number": 24, "state": "MERGED", "created_at": ago(41), "closed_at": ago(40), "updated_at": ago(40),
         "files": [PAGE, "frontend/src/App.tsx"]},                         # chronicle only: a file given back
        {"number": 25, "state": "MERGED", "created_at": ago(51), "closed_at": ago(50), "updated_at": ago(50),
         "files": [PAGE]},                                                  # chronicle only: last review said hold
        {"number": 30, "kind": "issue", "state": "CLOSED", "created_at": ago(10)},
        {"number": 40, "kind": "issue", "state": "OPEN", "created_at": ago(1)},
        {"number": 99, "repo": "other/repo", "state": "OPEN", "files": [API]},
    ]
    reviews = [
        {"id": 1, "number": 12, "head_sha": "h12", "verdict": "take", "created_at": ago(0.3)},
        {"id": 2, "number": 13, "head_sha": "h13", "verdict": "take-fix", "created_at": ago(0.3)},
        {"id": 3, "number": 7, "head_sha": "old", "verdict": "take", "created_at": ago(1)},
        {"id": 6, "number": 25, "verdict": "take", "created_at": ago(52)},
        {"id": 7, "number": 25, "verdict": "hold", "created_at": ago(51)},
        {"id": 8, "number": 25, "verdict": "take", "created_at": ago(49)},     # after the merge: ignored
        {"id": 4, "number": 20, "verdict": "hold", "created_at": ago(1.5), "findings": [
            {"severity": "blocker", "file": PAGE, "line": 3, "title": "Błąd A"},
            {"severity": "major", "file": PAGE, "line": 4, "title": "Uwaga B"},
            {"severity": "major", "file": PAGE, "line": 5, "title": "Uwaga C"}]},
        {"id": 5, "number": 20, "verdict": "take-fix", "created_at": ago(1.4), "findings": [
            {"severity": "blocker", "file": PAGE, "line": 3, "title": "błąd a "}]},       # same finding again
    ]
    checks = [{"review_id": 4, "finding_index": 0, "verdict": "confirmed"},
              {"review_id": 4, "finding_index": 1, "verdict": "refuted"}]
    runs = [{"stage": "fixup", "number": 8, "cost": 1.0, "started_at": ago(3)},
            {"stage": "implement", "number": 30, "cost": 5.0, "started_at": ago(9)},     # issue 30 -> PR 22
            {"stage": "review", "number": 20, "cost": 2.0, "started_at": ago(1)},
            {"stage": "triage", "number": 40, "cost": 0.5, "started_at": ago(1)},       # issue without PR
            {"stage": "review", "number": 23, "cost": 9.0, "started_at": ago(199)},
            {"stage": "review", "number": 7, "cost": 9.0, "repo": "other/repo", "started_at": ago(1)}]
    work = [
        *({"kind": "fixup", "number": 8, "state": "done", "updated_at": ago(4), "result": {"files": [SVC]}}
          for _ in range(3)),
        {"kind": "fixup", "number": 10, "state": "queued", "updated_at": ago(0.1)},
        {"kind": "implement", "number": 30, "state": "done", "updated_at": ago(9),
         "result": {"pr": "done", "pr_url": "https://example.invalid/acme/demo/pull/22",
                    "files": ["frontend/src/main.tsx"], "reverted": []}},
        {"kind": "implement", "number": 40, "state": "failed", "updated_at": ago(1), "result": {"files": []}},
        {"kind": "merge", "number": 20, "state": "failed", "updated_at": ago(1)},
        {"kind": "fixup", "number": 21, "state": "done", "updated_at": ago(8),
         "result": {"files": ["frontend/src/features/items/api.ts"], "reverted": ["frontend/src/features/users/page.tsx"]}},
        {"kind": "fixup", "number": 21, "state": "done", "updated_at": ago(8), "result": {"files": []}},
        {"kind": "fixup", "number": 24, "state": "done", "updated_at": ago(40),
         "result": {"files": [PAGE], "reverted": ["frontend/src/App.tsx"]}},
    ]
    decisions = [
        {"id": 101, "number": 7, "kind": "scope", "question": "Czy rozszerzyć zakres?\nSzczegóły", "state": "open",
         "created_at": ago(1), "options": {"yes": "Tak", "no": "Nie"}, "recommendation": "yes"},
        {"id": 102, "number": 40, "kind": "implement", "state": "open", "created_at": ago(0.5)},
        {"id": 103, "number": 21, "state": "done", "answered_by": "owner", "created_at": ago(8.2),
         "answered_at": ago(8)},
        {"id": 104, "number": 22, "state": "done", "answered_by": "auto", "created_at": ago(8.1),
         "answered_at": ago(8)},
        {"id": 105, "number": 7, "state": "withdrawn", "created_at": ago(1)},
    ]
    risks = [{"number": 21, "kind": "forbidden_edit", "ts": ago(8),
              "detail": {"files": ["frontend/src/features/users/page.tsx"]}},
             {"number": 21, "kind": "file_grant", "actor_type": "owner", "ts": ago(8), "detail": {"file": PAGE}}]
    classifications = [{"number": 40, "components": ["backend"], "created_at": ago(2)},
                       {"number": 40, "components": ["frontend", "nope"], "created_at": ago(1)}]   # newest wins
    return make_friday_db(path, prs, reviews, checks, runs, work=work, decisions=decisions, risks=risks,
                          classifications=classifications, ci_runs=[
                              {"sha": "h8", "number": 8, "checks": [
                                  {"name": "ci-ok", "result": "FAILURE", "url": "https://github.com/acme/demo/runs/3"},
                                  {"name": "server", "result": "FAILURE", "url": "https://github.com/acme/demo/runs/2"}]},
                              {"sha": "h9", "number": 9, "state": "SUCCESS", "checks": [
                                  {"name": "server", "result": "SUCCESS", "url": "https://github.com/acme/demo/runs/9"}]}])


class ScoringTest(unittest.TestCase):
    def test_percentiles(self):
        self.assertEqual(percentiles([0, 0, 1, 2]), [0.0, 0.0, 0.75, 1.0])
        self.assertEqual(percentiles([3, 3]), [1.0, 1.0])
        self.assertEqual(percentiles([]), [])

    def test_attention_budget_caps(self):
        rnd = random.Random(7)
        for n in (1, 2, 5, 10, 19, 20, 21, 39, 40, 100, 333):
            for scores in ([100] * n, [rnd.randint(0, 100) for _ in range(n)]):
                ranked = sorted(((f"a{i}", s) for i, s in enumerate(scores)), key=lambda x: -x[1])
                lv = assign_levels(ranked)
                crit = sum(1 for v in lv.values() if v == "critical")
                cb = crit + sum(1 for v in lv.values() if v == "bad")
                cbw = cb + sum(1 for v in lv.values() if v == "watch")
                self.assertLessEqual(cbw, budget(n)[2], n)
                self.assertLessEqual(budget(n)[2], max(budget(n)[1], n * 0.40), n)
                if n >= 20:
                    self.assertLessEqual(crit, n * 0.05, n)
                    self.assertLessEqual(cb, n * 0.20, n)
                else:
                    self.assertLessEqual(crit, 1, n)
                    self.assertLessEqual(cb, max(1, n * 0.20), n)
        self.assertEqual(budget(10), (1, 2, 4))
        self.assertEqual(budget(40), (2, 8, 16))

    def test_level_floors(self):
        many = [(f"a{i}", 10) for i in range(40)]
        lv = assign_levels([("x", 59), ("y", 45), ("z", 44), ("u", 40), ("w", 39), ("v", 29)] + many)
        self.assertEqual([lv[k] for k in "xyzuwv"], ["bad", "bad", "watch", "watch", "ok", "ok"])
        lv = assign_levels([(f"s{i}", 50) for i in range(10)])           # watch capped at 40% by rank
        self.assertEqual([lv[f"s{i}"] for i in range(10)], ["bad"] * 2 + ["watch"] * 2 + ["ok"] * 6)
        lv = assign_levels([("x", 60), ("y", 60)] + many)
        self.assertEqual((lv["x"], lv["y"]), ("critical", "critical"))       # 42 estates: 2 critical allowed
        lv = assign_levels([("x", 99), ("y", 98), ("z", 97)])                 # under 20: one critical
        self.assertEqual([lv[k] for k in "xyz"], ["critical", "ok", "ok"])     # and 40% of 3 leaves no watch

    def test_estate_selection(self):
        def area(i, depth, n, parent=None):
            return {"id": i, "path": i, "depth": depth, "buildings": n, "parentId": parent}
        areas = [area("d1", 0, 10), area("d1/a", 1, 5, "d1"), area("d1/b", 1, 3, "d1"), area("d1/c", 1, 2, "d1"),
                 area("d2", 0, 10), area("d2/a", 1, 5, "d2"), area("d3", 0, 2), area("d4", 0, 3),
                 area("d1/a/x", 2, 3, "d1/a")]
        got = [a["id"] for a in select_estates(areas)]
        self.assertEqual(got, ["d1/a", "d1/b", "d2", "d4"])   # d1: children cover 80%; d2 only 50%; d3 too small


class InsightsTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TempDir()
        root = self.root = self._tmp.__enter__()
        self.repo = make_repo(root)
        self.now = time.time()
        self.db = build_db(root / "friday.db", self.now, "headsha7")
        self.db_hash = sha256(self.db)
        self.db_mtime = os.stat(self.db).st_mtime_ns
        self.conf = make_config(root, self.repo, friday_db=self.db)
        self.project = self.conf.projects[0]
        self.store = Store(self.conf.state_db)
        self.worlds = WorldService(self.store)
        self.svc = InsightsService(self.store, self.worlds, FridayDB(self.db))
        self.svc.clock = lambda: self.now
        self.built = self.worlds.get(self.project)[0]
        self.area = {a["path"]: a["id"] for a in self.built.world["areas"]}

    def tearDown(self):
        self.store.close()
        self.assertEqual(sha256(self.db), self.db_hash)
        self.assertEqual(os.stat(self.db).st_mtime_ns, self.db_mtime)
        self.assertFalse(os.path.exists(str(self.db) + "-wal"))
        self._tmp.__exit__(None, None, None)

    def fresh(self, days=30):
        self.svc.invalidate(self.project.key)
        return self.svc.insights(self.project, days)

    def by_area(self, ins):
        return {a["areaId"]: a for a in ins["areas"]}

    def test_scores_parts_and_reasons(self):
        ins = self.fresh()
        self.assertTrue(ins["hasFriday"])
        self.assertEqual(ins["days"], 30)
        self.assertEqual(len(ins["sha"]), 40)
        self.assertEqual({a["areaId"] for a in ins["areas"]},
                         {self.area[p] for p in ("backend/app", "frontend/src", "frontend/src/features")})
        for a in ins["areas"]:
            self.assertTrue(all(0 <= v <= 1 for v in a["parts"].values()))
            self.assertEqual(a["score"], round(100 * sum(ins_mod.WEIGHTS[k] * v for k, v in a["parts"].items())))
            self.assertLessEqual(len(a["reasons"]), 3)
            if a["score"]:
                self.assertTrue(a["reasons"])
            for k, v in a["parts"].items():
                if v == 0:
                    self.assertFalse(any(k == "attention" and "odpowiedzieć" in r for r in a["reasons"]))
        scores = [a["score"] for a in ins["areas"]]
        self.assertEqual(scores, sorted(scores, reverse=True))
        self.assertLessEqual(sum(1 for a in ins["areas"] if a["level"] == "critical"), 1)
        feats = self.by_area(ins)[self.area["frontend/src/features"]]
        raw = feats["raw"]
        self.assertEqual(raw["findingsConfirmed"], 1)          # duplicate merged, refuted dropped
        self.assertEqual(raw["findingsOpen"], 1)
        self.assertEqual(raw["prs"], 2)                        # PRs 20 and 21
        self.assertEqual(raw["fixups"], 2.0)
        self.assertEqual(raw["failedWork"], 1.0)
        self.assertEqual(raw["revertedFiles"], 1.0)            # given back inside the estate
        self.assertEqual(raw["riskEvents"], 1.0)               # owner file_grant not counted
        self.assertEqual(raw["ownerDecisions"], 1.0)
        self.assertEqual(raw["costUsd"], 2.0)
        self.assertEqual(feats["prIds"], ["20", "21"])
        # rates: under 3 PRs no rework/attention, under 200 changed lines no findings (absolute numbers stay)
        self.assertEqual(raw["reworkPerPr"], 3.5)                # (2 fixups + 2x1 failed + 2x1 given back + 1 risk) / 2
        self.assertEqual(raw["questionsPerPr"], 0.5)
        self.assertLess(raw["changedLines"], 200)
        self.assertEqual(raw["findingsPerKloc"], round(3000 / raw["changedLines"], 3))
        self.assertEqual((feats["parts"]["rework"], feats["parts"]["attention"], feats["parts"]["findings"]),
                         (0.0, 0.0, 0.0))
        backend = self.by_area(ins)[self.area["backend/app"]]
        self.assertGreaterEqual(backend["raw"]["overCc"], 1)
        self.assertGreater(backend["raw"]["changedLines"], 0)
        self.assertEqual(backend["raw"]["prs"], 7)             # 23 is outside the window
        self.assertEqual(backend["raw"]["reworkPerPr"], round(3 / 7, 3))     # PR 8: 3 fixups over 7 PRs
        self.assertGreater(backend["parts"]["rework"], 0)
        self.assertTrue(any("W 7 PR-ach" in r and "średnio 0,4" in r for r in backend["reasons"]),
                        backend["reasons"])
        # PR 22's implement cost (keyed by the issue) lands on the PR: frontend/src (App.tsx, main.tsx)
        src = self.by_area(ins)[self.area["frontend/src"]]
        self.assertEqual(src["raw"]["costUsd"], 5.0)
        self.assertEqual(src["raw"]["autoDecisions"], 1.0)
        self.assertEqual(ins["ranking"], [a["areaId"] for a in ins["areas"] if a["level"] in ("critical", "bad")])
        t = ins["totals"]
        self.assertEqual((t["prs"], t["fixups"], t["failedWork"], t["ownerDecisions"], t["autoDecisions"]),
                         (10, 5, 2, 1, 1))
        self.assertEqual(t["costUsd"], 8.5)
        self.assertEqual(t["medianDecisionHours"], 4.8)

    def test_sites_and_decisions(self):
        ins = self.fresh()
        st = {s["number"]: s["status"] for s in ins["sites"]}
        self.assertEqual(st, {7: "waiting-owner", 8: "ci-failing", 9: "conflict", 10: "fixing", 11: "in-review",
                              12: "ready", 13: "open"})
        s7 = next(s for s in ins["sites"] if s["number"] == 7)
        self.assertEqual((s7["prId"], s7["files"], s7["newFiles"], s7["decisionIds"]), ("7", 2, 1, ["101"]))
        self.assertEqual(s7["areaIds"], [self.area["backend/app"]])
        self.assertEqual(len(s7["buildingIds"]), 1)
        s8 = next(s for s in ins["sites"] if s["number"] == 8)
        self.assertEqual((s8["fixups"], s8["costUsd"]), (3, 1.0))
        self.assertEqual(s8["ciUrl"], "https://github.com/acme/demo/runs/2")     # the failed job, not ci-ok
        self.assertEqual({s["number"] for s in ins["sites"] if s["ciUrl"]}, {8})  # only where CI is red
        ds = ins["decisions"]
        self.assertEqual([d["id"] for d in ds], ["101", "102"])        # oldest first, open only
        d = ds[0]
        self.assertEqual((d["prId"], d["prNumber"], d["options"][0]), ("7", 7, {"key": "yes", "label": "Tak"}))
        self.assertEqual(d["areaIds"], [self.area["backend/app"]])
        self.assertAlmostEqual(d["ageHours"], 24.0, places=0)
        self.assertNotIn("_snoozed", d)
        self.assertEqual(d["cityIds"], ["c-backend"])
        self.assertEqual((ds[1]["prId"], ds[1]["areaIds"]), (None, []))  # an issue without a PR
        self.assertEqual(ds[1]["cityIds"], ["c-frontend"])               # located by its classification

    def test_tour_order_cap_and_ratings(self):
        ins = self.fresh()
        tour = ins["tour"]
        kinds = [s["kind"] for s in tour]
        self.assertEqual(kinds[:4], ["decision", "decision", "agent-trouble", "flow"])
        self.assertLessEqual(sum(1 for k in kinds if k != "spot-check"), 5)
        self.assertLessEqual(kinds.count("spot-check"), 1)
        self.assertEqual(tour[2]["id"], "site:8")
        self.assertEqual(tour[0]["id"], "decision:101")
        for s in tour:
            for k in ("id", "kind", "title", "reason", "areaId", "buildingId", "flowId", "prId", "decisionId",
                      "actions", "rating"):
                self.assertIn(k, s)
            self.assertTrue(s["reason"].endswith("."))
        self.assertEqual([s["id"] for s in self.fresh()["tour"]], [s["id"] for s in tour])   # stable ids
        flow_stop = tour[3]
        self.assertEqual(flow_stop["actions"], ["allow-flow", "forbid-flow", "look"])
        ins = self.svc.rate(self.project, flow_stop["id"], "noise")
        self.assertNotIn(flow_stop["id"], [s["id"] for s in ins["tour"]])
        self.assertEqual(ins["tourStats"], {"rated": 1, "useful": 0})
        ins = self.svc.rate(self.project, "decision:101", "useful")
        self.assertEqual(ins["tour"][0]["rating"], "useful")
        self.assertEqual(ins["tourStats"], {"rated": 2, "useful": 1})
        self.now += 15 * DAY                                     # noise expires after 14 days
        self.assertIn(flow_stop["id"], [s["id"] for s in self.fresh()["tour"]])
        self.now -= 15 * DAY
        ins = self.svc.rate(self.project, flow_stop["id"], None)  # clearing works even for a muted stop
        self.assertIn(flow_stop["id"], [s["id"] for s in ins["tour"]])
        with self.assertRaises(OwnerError) as e:
            self.svc.rate(self.project, "area:nope", "useful")
        self.assertEqual((e.exception.status, e.exception.code), (404, "unknown_stop"))
        with self.assertRaises(OwnerError) as e:
            self.svc.rate(self.project, "decision:101", "great")
        self.assertEqual(e.exception.code, "bad_query")

    def test_spot_check_is_ok_estate_that_changed(self):
        ins = self.fresh()
        spot = [s for s in ins["tour"] if s["kind"] == "spot-check"]
        levels = self.by_area(ins)
        for s in spot:
            a = levels[s["areaId"]]
            self.assertEqual(a["level"], "ok")
            self.assertTrue(a["raw"]["changedLines"] or a["raw"]["prs"])
            self.svc.rate(self.project, s["id"], "noise")
            self.assertNotIn(s["id"], [x["id"] for x in self.fresh()["tour"]])

    def test_plan_rules_and_their_effect(self):
        p = self.project
        flows = {(f["fromAreaId"], f["toAreaId"]): f for f in self.built.world["flows"] if f["fromAreaId"]}
        src, feats = self.area["frontend/src"], self.area["frontend/src/features"]
        api, svcs = self.area["backend/app/api"], self.area["backend/app/services"]
        flagged = flows[(src, feats)]
        self.assertTrue(flagged["flags"])
        plan = self.svc.plan(p)
        self.assertEqual((plan["rules"], plan["forbidden"]), ([], []))
        self.assertIn(flagged["id"], plan["undecided"])
        before = self.by_area(self.fresh())[feats]
        self.assertEqual((before["raw"]["tangles"], before["raw"]["flaggedFlows"]), (1, 1))

        plan = self.svc.put_rule(p, {"fromAreaId": src, "toAreaId": feats, "verdict": "allow", "note": "ok"})
        self.assertEqual(len(plan["rules"]), 1)
        self.assertNotIn(flagged["id"], plan["undecided"])
        ins = self.svc.insights(p, 30)                     # cache was invalidated by the write
        after = self.by_area(ins)[feats]
        self.assertEqual((after["raw"]["tangles"], after["raw"]["flaggedFlows"]), (0, 0))   # tangle fully allowed
        self.assertNotIn(f"flow:{flagged['id']}", [s["id"] for s in ins["tour"]])

        ok_flow = flows[(api, svcs)]
        self.assertFalse(ok_flow["flags"])
        plan = self.svc.put_rule(p, {"fromAreaId": api, "toAreaId": svcs, "verdict": "forbid", "note": ""})
        self.assertEqual(plan["forbidden"], [ok_flow["id"]])
        ins = self.svc.insights(p, 30)
        self.assertEqual(self.by_area(ins)[self.area["backend/app"]]["raw"]["flaggedFlows"], 2)   # counts double
        stop = next(s for s in ins["tour"] if s["id"] == f"flow:{ok_flow['id']}")
        self.assertEqual(stop["actions"], ["order-refactor", "look"])
        plan = self.svc.put_rule(p, {"fromAreaId": api, "toAreaId": svcs, "verdict": "allow", "note": "x"})
        self.assertEqual((len(plan["rules"]), plan["forbidden"]), (2, []))     # same pair replaced
        rid = next(r["id"] for r in plan["rules"] if r["fromAreaId"] == api)
        plan = self.svc.delete_rule(p, rid)
        self.assertEqual(len(plan["rules"]), 1)
        for body, code in (({"fromAreaId": "nope", "toAreaId": src, "verdict": "allow"}, "unknown_area"),
                           ({"fromAreaId": src, "toAreaId": src, "verdict": "allow"}, "bad_query"),
                           ({"fromAreaId": src, "toAreaId": feats, "verdict": "maybe"}, "bad_query")):
            with self.assertRaises(OwnerError) as e:
                self.svc.put_rule(p, body)
            self.assertEqual((e.exception.status, e.exception.code), (400, code))
        with self.assertRaises(OwnerError) as e:
            self.svc.delete_rule(p, rid)
        self.assertEqual((e.exception.status, e.exception.code), (404, "unknown_rule"))

    def test_refactor_draft(self):
        p = self.project
        d = self.svc.refactor_draft(p, self.area["backend/app"])
        self.assertEqual((d["type"], d["components"], d["areaId"]), ("improvement", ["backend"], self.area["backend/app"]))
        self.assertIn("backend/app", d["title"])
        body = d["body"]
        for part in ("**Cel:**", "## Dlaczego teraz", "## Problemy", "## Zakres", "bez zmiany zachowania".capitalize(),
                     "chyba że wymaga tego usunięcie zależności", "## Kryteria akceptacji", "testy przechodzą"):
            self.assertIn(part, body)
        self.assertIn(f"`{SVC}:", body)
        self.assertIn("funkcja `classify`", body)
        self.assertIn(SVC, d["files"])
        # worst first and the cap of 15
        cx = self.svc._ctx(p, 30)
        fake = [{"id": f"m-x{i}", "kind": "complexity", "severity": "warn" if i % 2 else "bad",
                 "title": f"Złożona funkcja f{i}", "detail": "", "buildingIds": [self.built.by_path[SVC]],
                 "areaIds": [], "file": SVC, "line": 100 + i, "function": f"f{i}", "value": 11 + i, "limit": 10}
                for i in range(20)]
        cx.w = dict(cx.w, smells=list(cx.w["smells"]) + fake)
        body = ins_mod._draft(cx, self.area["backend/app"], {})["body"]
        items = [ln for ln in body.split("## Problemy")[1].split("##")[0].splitlines() if ln[:1].isdigit()]
        self.assertEqual(len(items), 15)
        self.assertIn("f18", items[0])                      # bad and the highest value first
        self.assertIn("oraz 8 innych problemów", body)
        self.assertIn(f"`{SVC}:118` — funkcja `f18`: złożoność cyklomatyczna 29 (limit 10)\n", body + "\n")
        self.assertNotIn("Złożona funkcja", body)
        self.assertNotIn("Złożoność cyklomatyczna", body)
        # a forbidden flow lists its offending imports with the import line
        src, feats = self.area["frontend/src"], self.area["frontend/src/features"]
        self.svc.put_rule(p, {"fromAreaId": feats, "toAreaId": src, "verdict": "forbid", "note": ""})
        body = self.svc.refactor_draft(p, feats)["body"]
        self.assertIn("## Przepływy do naprawy", body)
        self.assertIn("zakazany przez właściciela", body)
        self.assertIn("`frontend/src/features/items/page.tsx:2` importuje `frontend/src/core/hooks.ts`", body)
        with self.assertRaises(OwnerError) as e:
            self.svc.refactor_draft(p, "nope")
        self.assertEqual((e.exception.status, e.exception.code), (400, "unknown_area"))

    def test_chronicle(self):
        ch = self.svc.chronicle(self.project, 12)
        weeks = ch["weeks"]
        self.assertEqual(len(weeks), 12)
        self.assertEqual(weeks, sorted(weeks, key=lambda w: w["start"]))
        self.assertEqual(sum(w["prs"] for w in weeks), 5)       # 20, 21, 22, 24, 25 (23 too old, open not merged)
        top = {p["number"]: p for w in weeks for p in w["top"]}
        self.assertEqual({n: p["outcome"] for n, p in top.items()},
                         {20: "rework",      # one failed work item; its hold was followed by a newer review
                          21: "trouble",     # a file given back
                          22: "clean", 24: "trouble",
                          25: "trouble"})    # the last review before the merge said hold
        wk24 = next(w for w in weeks if any(p["number"] == 24 for p in w["top"]))
        out24 = {a["areaId"]: a["outcome"] for a in wk24["areas"]}
        self.assertEqual(out24[self.area["frontend/src"]], "trouble")              # App.tsx was given back there
        self.assertEqual(out24[self.area["frontend/src/features"]], "clean")       # nothing given back here
        self.assertEqual(top[22]["costUsd"], 5.0)
        wk21 = next(w for w in weeks if any(p["number"] == 21 for p in w["top"]))
        self.assertEqual(wk21["top"][0]["number"], 22)          # costliest first
        wk21 = next(w for w in weeks if any(p["number"] == 21 for p in w["top"]))
        self.assertEqual({a["areaId"]: a["outcome"] for a in wk21["areas"]}[self.area["frontend/src/features"]],
                         "trouble")
        self.assertTrue(all(len(w["buildingIds"]) <= 150 for w in weeks))
        for w in weeks:
            self.assertEqual(sum(w["outcomes"].values()), w["prs"])
            for a in w["areas"]:
                self.assertEqual(sum(a["outcomes"].values()), a["prs"])
        self.assertEqual(sum(w["outcomes"]["trouble"] for w in weeks), 3)
        self.assertEqual(sum(w["outcomes"]["rework"] for w in weeks), 1)
        self.assertEqual(sum(w["outcomes"]["clean"] for w in weeks), 1)

    def test_pr_area_outcome(self):
        f = ins_mod._pr_area_outcome
        hold = {"failedWork": 0, "reverted": set(), "hold": True, "fixups": 0}
        self.assertEqual(f(hold, False, True), "trouble")
        self.assertEqual(f(hold, False, False), "rework")
        self.assertEqual(f(hold, True, False), "trouble")       # a given-back file lies in this area
        self.assertEqual(f({**hold, "hold": False, "failedWork": 2}, False, False), "rework")
        self.assertEqual(f({**hold, "hold": False, "fixups": 2}, False, False), "rework")
        self.assertEqual(f({**hold, "hold": False}, False, False), "clean")

    def test_area_outcome_proportional(self):
        f = ins_mod._area_outcome
        self.assertEqual(f({"clean": 0, "rework": 0, "trouble": 1}), "trouble")
        self.assertEqual(f({"clean": 1, "rework": 0, "trouble": 1}), "trouble")
        self.assertEqual(f({"clean": 2, "rework": 0, "trouble": 1}), "rework")
        self.assertEqual(f({"clean": 0, "rework": 0, "trouble": 2}), "trouble")
        self.assertEqual(f({"clean": 5, "rework": 0, "trouble": 1}), "rework")
        self.assertEqual(f({"clean": 3, "rework": 1, "trouble": 0}), "rework")
        self.assertEqual(f({"clean": 3, "rework": 0, "trouble": 0}), "clean")

    def test_rework_outcome(self):
        self.assertEqual(ins_mod._outcome({"failedWork": 0, "reverted": set(), "hold": False, "fixups": 2}), "rework")
        self.assertEqual(ins_mod._outcome({"failedWork": 1, "reverted": set(), "hold": False, "fixups": 0}), "rework")
        self.assertEqual(ins_mod._outcome({"failedWork": 2, "reverted": set(), "hold": False, "fixups": 0}), "trouble")
        self.assertEqual(ins_mod._outcome({"failedWork": 0, "reverted": {"x"}, "hold": False, "fixups": 0}), "trouble")
        self.assertEqual(ins_mod._outcome({"failedWork": 0, "reverted": {"x"}, "hold": False, "fixups": 0}, False),
                         "clean")
        self.assertEqual(ins_mod._outcome({"failedWork": 0, "reverted": set(), "hold": True, "fixups": 0}), "trouble")
        self.assertEqual(ins_mod._outcome({"failedWork": 0, "reverted": set(), "hold": False, "fixups": 1}), "clean")

    def test_cache(self):
        a = self.svc.insights(self.project, 30)
        self.assertIs(self.svc.insights(self.project, 30), a)
        self.now += 61
        self.assertIsNot(self.svc.insights(self.project, 30), a)

    def test_without_framework(self):
        conf = make_config(self.root, self.repo, friday_db=None)
        svc = InsightsService(self.store, self.worlds, None)
        ins = svc.insights(conf.projects[0], 30)
        self.assertFalse(ins["hasFriday"])
        self.assertEqual((ins["sites"], ins["decisions"]), ([], []))
        self.assertEqual(ins["totals"]["costUsd"], 0.0)
        self.assertIsNone(ins["totals"]["medianDecisionHours"])
        for a in ins["areas"]:
            for k in ("findings", "rework", "attention"):
                self.assertEqual(a["parts"][k], 0.0)
        self.assertTrue(any(a["score"] > 0 for a in ins["areas"]))
        self.assertTrue(all(s["kind"] in ("flow", "critical-area", "spot-check") for s in ins["tour"]))
        self.assertEqual(svc.chronicle(conf.projects[0], 4), {"weeks": []})


class OwnerHttpTest(unittest.TestCase):
    def test_routes_and_read_only(self):
        with TempDir() as root:
            repo = make_repo(root)
            db = build_db(root / "friday.db", time.time(), "headsha7")
            before, mtime = sha256(db), os.stat(db).st_mtime_ns
            conf = make_config(root, repo, friday_db=db)
            app = App(conf)
            httpd = make_server(conf, "127.0.0.1", 0, app, quiet=True)
            base = f"http://127.0.0.1:{httpd.server_address[1]}/api/projects/demo"
            threading.Thread(target=httpd.serve_forever, daemon=True).start()

            def call(method, path, body=None):
                data = json.dumps(body).encode() if body is not None else None
                req = urllib.request.Request(base + path, data=data, method=method)
                try:
                    with urllib.request.urlopen(req) as r:
                        return r.status, json.loads(r.read())
                except urllib.error.HTTPError as e:
                    with e:
                        return e.code, json.loads(e.read())
            try:
                st, ins = call("GET", "/insights?days=14")
                self.assertEqual((st, ins["days"], ins["hasFriday"]), (200, 14, True))
                self.assertEqual(call("GET", "/insights?days=x")[1]["error"]["code"], "bad_query")
                st, plan = call("GET", "/plan")
                self.assertEqual(st, 200)
                fid = plan["undecided"][0]
                w = call("GET", "/world")[1]
                f = next(x for x in w["flows"] if x["id"] == fid)
                st, plan = call("PUT", "/plan/rules", {"fromAreaId": f["fromAreaId"], "toAreaId": f["toAreaId"],
                                                       "verdict": "forbid", "note": "nie"})
                self.assertEqual((st, plan["forbidden"]), (200, [fid]))
                st, err = call("PUT", "/plan/rules", {"fromAreaId": "x", "toAreaId": "y", "verdict": "allow"})
                self.assertEqual((st, err["error"]["code"]), (400, "unknown_area"))
                st, plan = call("DELETE", f"/plan/rules/{plan['rules'][0]['id']}")
                self.assertEqual((st, plan["rules"]), (200, []))
                self.assertEqual(call("DELETE", "/plan/rules/rule-x")[0], 404)
                stop = ins["tour"][0]["id"]
                st, ins2 = call("POST", f"/tour/{stop}/rating", {"rating": "useful"})
                self.assertEqual((st, ins2["tourStats"]["useful"]), (200, 1))
                self.assertEqual(call("POST", "/tour/nope/rating", {"rating": "noise"})[0], 404)
                self.assertEqual(call("POST", f"/tour/{stop}/rating", {})[1]["error"]["code"], "bad_query")
                st, d = call("GET", f"/areas/{ins['areas'][0]['areaId']}/refactor-draft")
                self.assertEqual((st, d["type"]), (200, "improvement"))
                self.assertEqual(call("GET", "/areas/nope/refactor-draft")[1]["error"]["code"], "unknown_area")
                st, ch = call("GET", "/chronicle?weeks=3")
                self.assertEqual((st, len(ch["weeks"])), (200, 3))
                self.assertEqual(call("GET", "/chronicle?weeks=0")[0], 400)
                st, projects = 200, json.loads(urllib.request.urlopen(base.rsplit("/", 1)[0]).read())
                self.assertTrue(projects[0]["hasFriday"])
            finally:
                httpd.shutdown()
                httpd.server_close()
                app.store.close()
            self.assertEqual(sha256(db), before)               # the framework database was never written
            self.assertEqual(os.stat(db).st_mtime_ns, mtime)
            self.assertFalse(os.path.exists(str(db) + "-wal"))
            self.assertFalse(os.path.exists(str(db) + "-journal"))


if __name__ == "__main__":
    unittest.main()
