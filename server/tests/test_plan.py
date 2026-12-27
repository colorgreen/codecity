"""`Turn.plan`: what a pull request changes in the plan of the town (docs/contract.md, `PlanChanges`)."""
import json
import unittest

from codecity.friday import FridayDB
from codecity.layout import short_hash
from codecity.store import Store
from codecity.turn import TurnService
from codecity.world import WorldService

from fixtures import TempDir, commit, git, make_config, make_friday_db, make_repo
from netcheck import check

USERS_WITH_DB = '''import sqlite3

from fastapi import APIRouter

router = APIRouter(tags=["users"])


@router.get("/{user_id}")
def get_user(user_id: int):
    con = sqlite3.connect("users.db")
    con.commit()
    return {"id": user_id}
'''
ARCHIVE = '''

@router.post("/{item_id}/archive", response_model=ItemOut)
def archive_item(item_id: int, db=Depends(get_db)):
    return item_service.tag(db, item_id, "archived")
'''
SCENARIO = {
    "pr": {"id": "plan", "title": "Zmyślony plan", "updatedAt": "2027-01-01T00:00:00Z",
           "changes": [{"path": "backend/app/services/item_service.py", "status": "modified"},
                       {"path": "backend/app/api/items.py", "status": "modified"},
                       {"path": "backend/app/api/users.py", "status": "modified"}]},
    "events": [],
    "plan": {
        "imports": [{"from": "backend/app/services/item_service.py", "to": "backend/app/api/users.py",
                     "status": "added"},
                    {"from": "backend/app/api/items.py", "to": "backend/app/services/item_service.py",
                     "status": "removed"}],
        "endpoints": [{"status": "added", "method": "POST", "path": "/api/items/{item_id}/archive",
                       "file": "backend/app/api/items.py", "response": True},
                      {"status": "modified", "method": "GET", "path": "/api/items", "file": "backend/app/api/items.py",
                       "response": True},
                      {"status": "added", "method": "GET", "path": "/api/reports", "file": "backend/app/api/users.py"}],
        "resources": [{"status": "added", "kind": "database", "file": "backend/app/api/users.py"}],
    },
}


class PlanTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TempDir()
        root = self.root = self._tmp.__enter__()
        repo = self.repo = make_repo(root)
        git(repo, "switch", "-q", "-c", "plan")
        self.head = commit(repo, "plan work", {
            "backend/app/services/notify.py": "from app.api import users\n\n\ndef notify():\n    return users\n",
            "backend/app/api/items.py": (repo / "backend/app/api/items.py").read_text() + ARCHIVE,
            "backend/app/api/users.py": USERS_WITH_DB,
        })
        git(repo, "switch", "-q", "main")
        files = ["backend/app/services/notify.py", "backend/app/api/items.py", "backend/app/api/users.py"]
        db = make_friday_db(root / "friday.db", prs=[
            {"number": 12, "title": "Powiadomienia", "head_sha": self.head, "state": "OPEN", "files": files},
            {"number": 13, "title": "Bez commitów", "head_sha": "0123456789abcdef0123456789abcdef01234567",
             "state": "OPEN", "files": files},
        ], reviews=[], checks=[], runs=[])
        (root / "scenarios" / "demo").mkdir(parents=True)
        (root / "scenarios" / "demo" / "plan.json").write_text(json.dumps(SCENARIO), encoding="utf-8")
        self.conf = make_config(root, repo, friday_db=db)
        self.project = self.conf.projects[0]
        self.store = Store(self.conf.state_db)
        self.worlds = WorldService(self.store)
        self.svc = TurnService(self.conf, self.store, self.worlds, FridayDB(db))
        self.w = self.worlds.get(self.project)[0].world
        self.area = {a["path"]: a["id"] for a in self.w["areas"]}
        self.store.put_flow_rule(self.project.key, "rule-1", self.area["backend/app/services"],
                                 self.area["backend/app/api"], "forbid", "serwisy nie sięgają do API")

    def tearDown(self):
        self.store.close()
        self._tmp.__exit__(None, None, None)

    def assertOnNetwork(self, plan):
        """Every dependency and resource use of the plan rides segments the world shows, point by point."""
        res = check(self.worlds.get(self.project)[0].world, [], [plan])
        self.assertEqual((res["offNetwork"]["plans"], res["unknownSegmentIds"]["plans"], res["plansWithoutPath"]),
                         (0, 0, 0), res)

    def dep(self, plan, a, b):
        return next(d for d in plan["dependencies"]
                    if (d["fromAreaId"], d["toAreaId"]) == (self.area[a], self.area[b]))

    def test_plan_from_two_commits(self):
        t = self.svc.turn(self.project, "12")
        plan = t["plan"]
        self.assertEqual((plan["basis"], plan["note"]), ("diff", None))
        # the new service imports the API: a new dependency against the existing api -> services one
        d = self.dep(plan, "backend/app/services", "backend/app/api")
        self.assertEqual((d["status"], d["importsBefore"], d["importsAfter"]), ("added", 0, 1))
        self.assertIsNone(d["flowId"])
        self.assertEqual(d["flags"], ["mutual", "forbidden"])
        self.assertEqual(d["examples"], [{"from": "backend/app/services/notify.py", "to": "backend/app/api/users.py"}])
        self.assertTrue(d["points"] and d["segments"])
        self.assertEqual(len(plan["dependencies"]), 1)          # nothing else changes between areas
        # the new endpoint joins the items gate (same router) and its bridge
        items = next(g for g in self.w["gates"] if g["name"].startswith("items"))
        self.assertEqual(plan["endpoints"], [{"status": "added", "method": "POST", "path": "/api/items/{item_id}/archive",
                                              "gateId": items["id"], "bridgeId": items["bridgeId"],
                                              "buildingId": items["buildingId"], "request": False, "response": True}])
        # a controller opening the database itself: a new resource use that bypasses the logic
        db = next(r for r in self.w["resources"] if r["kind"] == "database")
        users = next(b for b in self.w["buildings"] if b["path"] == "backend/app/api/users.py")
        self.assertEqual([(r["status"], r["resourceId"], r["buildingId"], r["areaId"], r["flags"])
                          for r in plan["resources"]],
                         [("added", db["id"], users["id"], self.area["backend/app"], ["bypass"])])
        self.assertTrue(plan["resources"][0]["points"])
        self.assertOnNetwork(plan)
        # the agent's flagged-flow observation names the same pairs as the plan
        flagged = [e for e in t["events"] if e.get("kind") == "flagged-flow"]
        key = short_hash(f"{self.area['backend/app/services']}>{self.area['backend/app/api']}")
        self.assertEqual([e["id"] for e in flagged], [f"ag-12-flagged-flow-{key}"])
        self.assertEqual(flagged[0]["severity"], "bad")
        self.assertEqual(flagged[0]["file"], "backend/app/services/notify.py")
        # without the rule the flag goes, the cached diff stays
        self.store.delete_flow_rule(self.project.key, "rule-1")
        d = self.dep(self.svc.turn(self.project, "12")["plan"], "backend/app/services", "backend/app/api")
        self.assertEqual(d["flags"], ["mutual"])

    def test_unavailable_without_commits(self):
        plan = self.svc.turn(self.project, "13")["plan"]
        self.assertEqual(plan["basis"], "unavailable")
        self.assertIn("klonie", plan["note"])
        self.assertEqual((plan["dependencies"], plan["endpoints"], plan["resources"]), ([], [], []))

    def test_plan_from_scenario(self):
        plan = self.svc.turn(self.project, "s-plan")["plan"]
        self.assertEqual(plan["basis"], "scenario")
        add = self.dep(plan, "backend/app/services", "backend/app/api")
        self.assertEqual((add["status"], add["flags"]), ("added", ["forbidden"]))   # the reverse import goes away
        rem = self.dep(plan, "backend/app/api", "backend/app/services")
        self.assertEqual((rem["status"], rem["importsBefore"], rem["importsAfter"], rem["flags"]),
                         ("removed", 1, 0, []))
        self.assertEqual(rem["flowId"], next(f["id"] for f in self.w["flows"] if f["fromAreaId"] == rem["fromAreaId"]
                                             and f["toAreaId"] == rem["toAreaId"]))
        items = next(g for g in self.w["gates"] if g["name"].startswith("items"))
        eps = {(e["status"], e["path"]): e for e in plan["endpoints"]}
        self.assertEqual(eps[("added", "/api/items/{item_id}/archive")]["gateId"], items["id"])
        self.assertEqual(eps[("modified", "/api/items")]["bridgeId"], items["bridgeId"])
        self.assertTrue(eps[("modified", "/api/items")]["response"])
        new_gate = eps[("added", "/api/reports")]            # shares only /api with the users gate: a new gate
        self.assertEqual((new_gate["gateId"], new_gate["bridgeId"]), (None, None))
        self.assertIsNotNone(new_gate["buildingId"])
        self.assertEqual([r["flags"] for r in plan["resources"]], [["bypass"]])
        self.assertOnNetwork(plan)

    def test_plan_geometry_only_on_shown_segments(self):
        # a dependency between two areas no flow joins yet: the planned path may use lanes the world does not show;
        # the plan must route over the shown network instead
        built = self.worlds.get(self.project)[0]
        shown = {s["id"] for s in built.world["network"]["segments"]}
        flows = {(f["fromAreaId"], f["toAreaId"]) for f in built.world["flows"]}
        imports = []
        by_area = {}
        for b in built.world["buildings"]:
            by_area.setdefault(b["areaId"], b["path"])
        paths = sorted(by_area.items())
        for i, (a, pa) in enumerate(paths):
            for b, pb in paths[i + 1:]:
                if (a, b) not in flows and (b, a) not in flows:
                    imports.append({"from": pa, "to": pb, "status": "added"})
        from codecity import planchanges
        plan = planchanges.plan(built, self.project, {"imports": imports}, [], "scenario")
        self.assertTrue(plan["dependencies"])
        for d in plan["dependencies"]:
            self.assertTrue(set(d["segments"]) <= shown, d)
        self.assertOnNetwork(plan)


if __name__ == "__main__":
    unittest.main()
