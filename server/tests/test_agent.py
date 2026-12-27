"""Observations about how the agent worked (docs/contract.md, "How the agent worked")."""
import hashlib
import json
import os
import time
import unittest

from codecity.agent import (MIN_BASELINE, is_costly, is_scattered, name_stem, p90, rework_severity)
from codecity.friday import FridayDB
from codecity.server import App
from codecity.store import Store
from codecity.turn import TurnError, TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, git, make_config, make_friday_db

DAY = 86400
E = "backend/app/e{}/{}.py"
TWIN = "backend/app/e2/services/invoice_printer.py"
LATE_TWIN = "backend/app/e1/services/report_builder.py"


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def initial_files():
    files = {"backend/app/__init__.py": ""}
    for e in range(1, 6):
        files[f"backend/app/e{e}/__init__.py"] = ""
        for f in "abc":                       # a ring of imports: the flow e5 -> e1 closes a cycle and is flagged
            imp = f"from app.e{e % 5 + 1} import a as other\n" if f == "a" else ""
            files[E.format(e, f)] = imp + f"def {f}{e}():\n    return {e}\n"
    for p in (TWIN, LATE_TWIN, "backend/app/e5/services/item_service.py", "backend/app/e1/services/__init__.py",
              "backend/app/e2/services/__init__.py", "backend/app/e5/services/__init__.py"):
        files[p] = "" if p.endswith("__init__.py") else "def run():\n    return 1\n"
    return files


class StemTest(unittest.TestCase):
    def test_stems(self):
        self.assertEqual(name_stem("a/invoice_printer_service.py"), "invoiceprinter")
        self.assertEqual(name_stem("a/Invoice-Printer.service.ts"), "invoiceprinter")
        self.assertEqual(name_stem("a/InvoicePrinterService.tsx"), "invoiceprinter")
        self.assertEqual(name_stem("a/invoice_printer.test.ts"), "invoiceprinter")
        self.assertEqual(name_stem("a/invoiceprinter.py"), name_stem("b/INVOICE_PRINTER.py"))

    def test_skipped(self):
        for p in ("a/index.ts", "a/__init__.py", "a/utils.py", "a/service.py", "a/types.ts", "a/constants.py",
                  "a/helpers.ts", "a/config.py", "a/models.py", "a/schemas.py", "a/fixtures.ts",
                  "a/item_service.py",      # stem `item`: shorter than 5
                  "a/tags.py", "a/abcd.py"):
            self.assertIsNone(name_stem(p), p)
        self.assertEqual(name_stem("a/abcde.py"), "abcde")           # exactly 5 characters is allowed


class ThresholdTest(unittest.TestCase):
    def test_p90_nearest_rank(self):
        self.assertEqual(p90(list(range(1, 21))), 18)
        self.assertEqual(p90([5]), 5)
        self.assertIsNone(p90([]))

    def test_rework(self):
        self.assertIsNone(rework_severity(2, 1))
        self.assertEqual(rework_severity(3, 0), "warn")
        self.assertEqual(rework_severity(0, 2), "warn")
        self.assertEqual(rework_severity(4, 2), "warn")
        self.assertEqual(rework_severity(5, 0), "bad")
        self.assertEqual(rework_severity(0, 3), "bad")

    def test_scattered(self):
        base = [1] * 18 + [3, 4]                       # n = 20, p90 = 1
        self.assertEqual(p90(base), 1)
        self.assertFalse(is_scattered(3, base))        # above p90 but fewer than 4 estates
        self.assertTrue(is_scattered(4, base))
        base = [4] * 18 + [6, 9]                       # p90 = 4: exactly at the percentile does not fire
        self.assertFalse(is_scattered(4, base))
        self.assertTrue(is_scattered(5, base))
        self.assertFalse(is_scattered(9, base[:MIN_BASELINE - 1]))   # 19 PRs: no baseline, no kind
        self.assertTrue(is_scattered(9, base))

    def test_costly(self):
        base = [0.01] * 18 + [0.02, 0.5]               # p90 = 0.01
        self.assertTrue(is_costly(5.0, 0.011, base))
        self.assertFalse(is_costly(4.99, 0.011, base))   # under 5 USD
        self.assertFalse(is_costly(5.0, 0.01, base))     # exactly the percentile
        self.assertFalse(is_costly(5.0, None, base))
        self.assertFalse(is_costly(50.0, 1.0, base[:MIN_BASELINE - 1]))


class AgentTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TempDir()
        root = self.root = self._tmp.__enter__()
        repo = self.repo = root / "repo"
        repo.mkdir()
        git(repo, "init", "-q", "-b", "main")
        commit(repo, "initial", initial_files())
        commit(repo, "Add printer twin (#301)", {"backend/app/e3/services/invoice_printer_service.py":
                                                 "def p():\n    return 2\n",
                                                 "backend/app/e3/services/__init__.py": ""})
        commit(repo, "Wire a new importer (#302)", {"backend/app/e2/d.py":
                                                    "from app.e1 import a as o\n\ndef d():\n    return 5\n"})
        commit(repo, "Short name (#303)", {"backend/app/e4/services/item_service.py": "def i():\n    return 1\n",
                                           "backend/app/e4/services/__init__.py": ""})
        commit(repo, "Builder twin (#305)", {"backend/app/e4/services/report_builder_service.py":
                                             "def b():\n    return 1\n"})
        now = self.now = time.time()
        ago = lambda d: iso(now - d * DAY)        # noqa: E731
        base_file = E.format(1, "b")
        prs = [{"number": n, "state": "MERGED", "created_at": ago(40 - n % 20), "closed_at": ago(30),
                "updated_at": ago(30), "files": [base_file]} for n in range(100, 125)]
        prs += [
            {"number": 301, "created_at": ago(20), "updated_at": ago(20), "files": ["backend/app/e3/services/invoice_printer_service.py"]},
            {"number": 302, "created_at": ago(19), "updated_at": ago(19), "files": ["backend/app/e2/d.py"]},
            {"number": 303, "created_at": ago(18), "updated_at": ago(18), "files": ["backend/app/e4/services/item_service.py"]},
            {"number": 305, "created_at": ago(17), "updated_at": ago(17), "files": ["backend/app/e4/services/report_builder_service.py"]},
            {"number": 306, "created_at": ago(16), "updated_at": ago(16), "files": [LATE_TWIN]},   # touches the twin later
            {"number": 400, "created_at": ago(15), "updated_at": ago(15), "files": [E.format(e, "c") for e in range(1, 6)]},
            {"number": 401, "created_at": ago(14), "updated_at": ago(14), "files": [base_file]},       # 6 USD
            {"number": 402, "created_at": ago(13), "updated_at": ago(13), "files": [base_file]},       # 4.9 USD
            {"number": 410, "created_at": ago(12), "updated_at": ago(12), "files": [E.format(1, "c")]},
            {"number": 411, "created_at": ago(11), "updated_at": ago(11), "files": [E.format(1, "c")]},
            {"number": 412, "created_at": ago(10), "updated_at": ago(10), "files": [E.format(1, "c")]},
            {"number": 413, "created_at": ago(9), "updated_at": ago(9), "files": [E.format(1, "c")]},
            {"number": 414, "created_at": ago(8), "updated_at": ago(8), "files": [E.format(1, "c")]},
            {"number": 415, "created_at": ago(7), "updated_at": ago(7), "files": [E.format(1, "c")]},
            {"number": 416, "created_at": ago(6), "updated_at": ago(6), "files": [E.format(1, "c")]},
            {"number": 417, "created_at": ago(5), "updated_at": ago(5), "files": [E.format(1, "c")]},
            {"number": 418, "created_at": ago(4), "updated_at": ago(4), "files": [E.format(1, "c")]},
            {"number": 419, "created_at": ago(3), "updated_at": ago(3),
             "files": [E.format(e, "c") for e in range(1, 4)]},                                       # 3 estates
        ]
        work = []
        for n, cnt in ((410, 3), (411, 2), (412, 5)):
            work += [{"kind": "fixup", "number": n, "state": "done"} for _ in range(cnt)]
        work += [{"kind": "implement", "number": n, "state": "failed"} for n, cnt in ((413, 2), (414, 3))
                 for _ in range(cnt)]
        work.append({"kind": "fixup", "number": 415, "state": "done",
                     "result": {"files": [E.format(1, "c")], "reverted": [E.format(1, "c")]}})
        risks = [{"number": 416, "kind": "test_deleted", "detail": {"files": ["backend/tests/test_x.py"]}},
                 {"number": 417, "kind": "test_change", "detail": {"file": "backend/tests/test_y.py"}}]
        runs = [{"stage": "review", "number": p["number"], "cost": 0.1, "started_at": ago(5)} for p in prs
                if p["number"] not in (401, 402)]
        runs += [{"stage": "review", "number": 401, "cost": 6.0}, {"stage": "review", "number": 402, "cost": 4.9}]
        reviews = [{"id": 1, "number": 410, "created_at": ago(12), "findings": [
            {"severity": "major", "file": E.format(1, "c"), "line": 2, "title": "Uwaga"}]}]
        self.db = make_friday_db(root / "friday.db", prs, reviews, [], runs, work=work, risks=risks)
        self.db_hash = sha256(self.db)
        self.conf = make_config(root, repo, friday_db=self.db, crews=1)
        self.project = self.conf.projects[0]
        self.store = Store(self.conf.state_db)
        self.svc = TurnService(self.conf, self.store, WorldService(self.store), FridayDB(self.db))
        self.svc.owner.clock = lambda: now

    def tearDown(self):
        self.store.close()
        self.assertEqual(sha256(self.db), self.db_hash)             # the framework database is never written
        self._tmp.__exit__(None, None, None)

    def obs(self, n):
        t = self.svc.turn(self.project, str(n))
        return t, [e for e in t["events"] if e["source"] == "agent"]

    def kinds(self, n):
        return sorted(e["kind"] for e in self.obs(n)[1])

    def test_each_kind_fires_and_stays_quiet(self):
        self.assertEqual(self.kinds(410), ["rework"])                       # 3 fixups
        self.assertEqual(self.kinds(411), [])                               # 2 fixups
        self.assertEqual(self.obs(412)[1][0]["severity"], "bad")            # 5 fixups
        self.assertEqual(self.obs(410)[1][0]["severity"], "warn")
        self.assertEqual(self.obs(413)[1][0]["severity"], "warn")           # 2 failed work items
        self.assertEqual(self.obs(414)[1][0]["severity"], "bad")            # 3
        self.assertEqual(self.kinds(415), ["given-back"])
        self.assertEqual(self.obs(415)[1][0]["severity"], "bad")
        self.assertEqual(self.kinds(416), ["tests-touched"])
        self.assertEqual(self.obs(416)[1][0]["severity"], "bad")            # deleted
        self.assertEqual(self.obs(417)[1][0]["severity"], "warn")           # weakened
        self.assertEqual(self.kinds(418), [])
        sc = self.obs(400)[1]
        self.assertEqual([e["kind"] for e in sc], ["scattered"])            # 5 estates > p90 (1) and >= 4
        self.assertEqual(self.kinds(419), [])                               # 3 estates: under the floor of 4
        self.assertEqual(self.kinds(401), ["costly"])                       # 6 USD
        self.assertEqual(self.obs(401)[1][0]["severity"], "info")
        self.assertEqual(self.kinds(402), [])                               # 4.9 USD: under 5

    def test_lookalike_and_flow(self):
        t, ev = self.obs(301)
        self.assertEqual([e["kind"] for e in ev], ["lookalike"])
        e = ev[0]
        self.assertEqual(e["severity"], "warn")
        self.assertIn(TWIN, e["detail"])
        self.assertEqual(e["file"], "backend/app/e3/services/invoice_printer_service.py")
        self.assertTrue(e["buildingId"] and e["cityId"])
        self.assertEqual(e["evidence"].split("\n"), [e["file"], TWIN])
        self.assertEqual(self.kinds(303), [])          # stem `item` is shorter than 5 characters
        self.assertEqual(self.kinds(305), [])          # the twin was touched by a later PR (306): maybe not there yet
        t, ev = self.obs(302)                          # a new file importing against the cycle
        self.assertEqual([e["kind"] for e in ev], ["flagged-flow"])
        self.assertEqual(ev[0]["file"], "backend/app/e2/d.py")
        self.assertEqual(ev[0]["severity"], "warn")
        self.assertEqual(self.kinds(306), [])          # a modified file is not new code in a flagged flow

    def test_forbidden_flow_is_bad(self):
        built = self.svc.worlds.get(self.project)[0]
        areas = {a["path"]: a["id"] for a in built.world["areas"]}
        self.store.put_flow_rule(self.project.key, "r1", areas["backend/app/e2"], areas["backend/app/e1"], "forbid", "")
        self.svc.owner.invalidate(self.project.key)
        ev = self.obs(302)[1]
        self.assertEqual([(e["kind"], e["severity"]) for e in ev], [("flagged-flow", "bad")])

    def test_flagged_flow_names_every_flagged_dependency_worst_first(self):
        view = self.svc.owner.agent_view(self.project)
        areas = [a["id"] for a in self.svc.worlds.get(self.project)[0].world["areas"]]
        flags = [["cross-city"], ["upward"], ["mutual"], ["cycle", "upward"], ["mutual", "forbidden"], ["upward"]]
        deps = [{"status": "added", "fromAreaId": areas[0], "toAreaId": areas[k + 1], "fromCityId": "c-backend",
                 "toCityId": "c-backend", "importsBefore": 0, "importsAfter": 1 + (k == 5), "flowId": None,
                 "flags": f, "examples": [{"from": f"backend/app/x{k}.py", "to": "y.py"}], "points": [], "segments": []}
                for k, f in enumerate(flags)]
        plan = {"basis": "diff", "note": None, "dependencies": deps, "endpoints": [], "resources": []}
        ev = view._flagged_flow(302, [], plan)
        self.assertEqual(len(ev), 6)                                       # no cap: the client folds the rest
        self.assertEqual([e["file"] for e in ev], [f"backend/app/x{k}.py" for k in (4, 3, 2, 5, 1, 0)])
        self.assertEqual([e["severity"] for e in ev], ["bad"] + ["warn"] * 5)
        self.assertEqual(len({e["id"] for e in ev}), 6)

    def test_events_ids_and_order(self):
        t, ev = self.obs(410)
        self.assertTrue(all(e["id"].startswith("ag-410-") for e in ev))
        kinds = [e["source"] for e in t["events"]]
        self.assertEqual(kinds, ["review", "agent"])           # observations come after review and smell events
        self.assertEqual({k: ev[0][k] for k in ("verdict", "line", "fix")}, {"verdict": None, "line": None, "fix": ""})

    def test_observations_do_not_decide_anything(self):
        t, ev = self.obs(410)
        self.assertEqual(t["summary"]["open"], 1)                           # only the review finding
        agent_id = ev[0]["id"]
        with self.assertRaises(TurnError) as cm:
            self.svc.decide(self.project, "410", agent_id, "fix")
        self.assertEqual(cm.exception.code, "not_decidable")
        t = self.svc.decide(self.project, "410", "r1-0", "fix")            # the one crew is still free
        self.assertEqual(t["summary"]["crewsUsed"], 1)
        self.assertNotIn(agent_id, t["decisions"])
        self.svc.set_phase(self.project, "410", "inspect")
        t = self.svc.set_phase(self.project, "410", "result")              # no `undecided` for the observation
        self.assertEqual((t["phase"], t["summary"]["open"]), ("result", 0))
        self.svc.set_phase(self.project, "410", "accepted")
        # an observation alone never blocks the phases either
        self.svc.set_phase(self.project, "412", "inspect")
        self.assertEqual(self.svc.set_phase(self.project, "412", "result")["phase"], "result")

    def test_turn_agent_numbers(self):
        t, ev = self.obs(412)
        a = t["agent"]
        self.assertEqual((a["outcome"], a["fixups"], a["failedWork"], a["givenBack"], a["estates"], a["observations"]),
                         ("rework", 5, 0, 0, 1, 1))
        self.assertEqual(a["medianEstates"], 1)
        self.assertEqual(a["costUsd"], 0.1)
        self.assertGreaterEqual(a["baselinePrs"], MIN_BASELINE)
        self.assertEqual(self.obs(415)[0]["agent"]["givenBack"], 1)
        self.assertEqual(self.obs(415)[0]["agent"]["outcome"], "trouble")
        self.assertEqual(self.obs(400)[0]["agent"]["estates"], 5)
        self.assertEqual(self.obs(418)[0]["agent"]["outcome"], "clean")

    def test_pr_summary_fields_and_sort(self):
        plain = {p["id"]: p for p in self.svc.pr_summaries(self.project, 1000)}
        for n in (410, 415, 418, 401):
            t = self.svc.turn(self.project, str(n))
            p = plain[str(n)]
            self.assertEqual(p["observations"], len([e for e in t["events"] if e["source"] == "agent"]))
            self.assertEqual({k: p[k] for k in ("outcome", "costUsd", "fixups")},
                             {k: t["pr"][k] for k in ("outcome", "costUsd", "fixups")})
            self.assertEqual(t["pr"]["observations"], p["observations"])
        self.assertEqual((plain["415"]["outcome"], plain["412"]["fixups"], plain["401"]["costUsd"]), ("trouble", 5, 6.0))
        rank = {"trouble": 0, "rework": 1, "clean": 2}
        ordered = self.svc.pr_summaries(self.project, 1000, sort="trouble")
        ranks = [rank[p["outcome"]] for p in ordered]
        self.assertEqual(ranks, sorted(ranks))
        self.assertEqual(ranks[0], 0)
        for r in (0, 1, 2):                                  # newest first inside each group
            ups = [p["updatedAt"] for p in ordered if rank[p["outcome"]] == r]
            self.assertEqual(ups, sorted(ups, reverse=True))
        self.assertEqual({p["id"] for p in ordered if p["outcome"] == "trouble"}, {"413", "414", "415"})
        newest = self.svc.pr_summaries(self.project, 1000)
        self.assertEqual([p["updatedAt"] for p in newest], sorted((p["updatedAt"] for p in newest), reverse=True))
        self.assertEqual(len(self.svc.pr_summaries(self.project, 3, sort="trouble")), 3)

    def test_baseline_needs_20_prs(self):
        # the same data with a short history: no `scattered` and no `costly`
        self.assertGreaterEqual(self.obs(400)[0]["agent"]["baselinePrs"], MIN_BASELINE)
        small = make_friday_db(self.root / "small.db", [
            {"number": n, "state": "MERGED", "created_at": iso(self.now - 5 * DAY), "closed_at": iso(self.now - 4 * DAY),
             "files": [E.format(e, "c") for e in range(1, 6)] if n == 1 else [E.format(1, "b")]}
            for n in range(1, 20)], [], [], [{"stage": "review", "number": 1, "cost": 9.0}])
        svc = TurnService(self.conf, self.store, WorldService(self.store), FridayDB(small))
        svc.owner.clock = lambda: self.now
        t = svc.turn(self.project, "1")
        self.assertEqual(t["agent"]["baselinePrs"], 19)
        self.assertEqual([e for e in t["events"] if e["source"] == "agent"], [])

    def test_scenario_has_no_observations(self):
        (self.root / "scenarios" / "demo").mkdir(parents=True)
        (self.root / "scenarios" / "demo" / "x.json").write_text(json.dumps({
            "pr": {"id": "s-x", "title": "t"}, "events": [{"id": "s-x-1", "title": "e", "file": E.format(1, "c")}]}))
        t = self.svc.turn(self.project, "s-x")
        self.assertIsNone(t["agent"])
        self.assertEqual([e["source"] for e in t["events"]], ["scenario"])
        p = next(p for p in self.svc.pr_summaries(self.project, 1000) if p["id"] == "s-x")
        self.assertEqual((p["outcome"], p["costUsd"], p["fixups"], p["observations"]), (None, None, None, 0))
        # a scenario sorts after every friday PR with an outcome
        self.assertEqual(self.svc.pr_summaries(self.project, 1000, sort="trouble")[-1]["id"], "s-x")

    def test_no_framework_database(self):
        root = self.root
        conf = make_config(root, self.repo)
        svc = TurnService(conf, self.store, WorldService(self.store), None)
        (root / "scenarios" / "demo").mkdir(parents=True, exist_ok=True)
        (root / "scenarios" / "demo" / "y.json").write_text(json.dumps({"pr": {"id": "s-y", "title": "t"},
                                                                          "events": []}))
        t = svc.turn(conf.projects[0], "s-y")
        self.assertIsNone(t["agent"])                          # without the framework: null, not zeros
        self.assertEqual([e for e in t["events"] if e["source"] == "agent"], [])
        self.assertIsNone(svc.owner.agent_view(conf.projects[0]))
        self.assertEqual(svc.pr_summaries(conf.projects[0])[0]["observations"], 0)


class ServerSortTest(unittest.TestCase):
    def test_sort_parameter(self):
        with TempDir() as root:
            repo = root / "repo"
            repo.mkdir()
            git(repo, "init", "-q", "-b", "main")
            commit(repo, "initial", initial_files())
            conf = make_config(root, repo)
            app = App(conf, Store(conf.state_db))
            self.addCleanup(app.store.close)

            class Req:
                def __init__(self, **q):
                    self._q = q

                def q(self, k):
                    return self._q.get(k)

            self.assertEqual(app.prs(Req(sort="trouble"), "demo"), [])
            self.assertEqual(app.prs(Req(sort="recent"), "demo"), [])
            with self.assertRaises(Exception) as cm:
                app.prs(Req(sort="nope"), "demo")
            self.assertEqual(cm.exception.code, "bad_query")


if __name__ == "__main__":
    unittest.main()
