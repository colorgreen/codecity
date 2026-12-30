"""Orders ("Zlecenia"): Friday's `GET /api/orders` answered by a FAKE local server, the place on the map, what was seen."""
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace

from codecity.orders import OLD_FRIDAY, OrderService
from codecity.prod import ProdError, ProdService
from codecity.store import Store

SVC, TEST, API = "backend/app/items.py", "backend/tests/test_items.py", "backend/app/api.py"


def order(oid, phase, status, **kw):
    return {"id": oid, "kind": "issue", "title": "T", "phase": phase, "status": status, "path": None, "newItem": None,
            "files": [], "updatedAt": "2026-12-30T10:00:00Z", **kw}


class OrdersTest(unittest.TestCase):
    def setUp(self):
        test = self
        self.answer, self.asked = (200, {"items": []}), []

        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                test.asked.append(self.path)
                raw = json.dumps(test.answer[1]).encode()
                self.send_response(test.answer[0])
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, *a):
                pass

        self.http = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.http.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.store = Store(":memory:")
        conf = SimpleNamespace(friday_api=f"http://127.0.0.1:{self.http.server_port}", prod_token_file=None)
        ProdService(conf, self.store, None)
        self.svc = OrderService(conf, self.store)
        self.project = SimpleNamespace(key="demo", friday_repo="acme/demo")
        self.built = SimpleNamespace(world={
            "buildings": [{"id": "b-svc", "path": SVC, "annexes": [{"paths": [TEST]}]}, {"id": "b-api", "path": API}],
            "areas": [{"id": "a-app", "path": "backend/app"}]})

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.store.close()

    def items(self, *orders):
        self.answer = (200, {"items": list(orders)})
        got = self.svc.listing(self.project, self.built)
        self.assertTrue(got["available"])
        return got["items"]

    def test_places_on_the_map(self):
        self.store.x("INSERT INTO prod_actions (project, at, kind, target, ok, friday_ref) VALUES ('demo', ?, 'finding', ?, 1, 7)",
                     (time.time(), f"smell:{TEST}"))
        got = self.items(order("issue-1", "pr", "attention", path=SVC, files=[API, ".env", "gone.py"]),
                         order("issue-7", "queued", "active", newItem=7),
                         order("assessment-2", "ready", "attention", path="backend/app"),
                         order("issue-3", "queued", "active", newItem=9))
        self.assertEqual([(o["path"], o["areaId"], o["buildingIds"]) for o in got],
                         [(SVC, None, ["b-svc", "b-api"]), (TEST, None, ["b-svc"]), ("backend/app", "a-app", []), (None, None, [])])
        self.assertEqual(self.asked, ["/api/orders?requestedBy=codecity&repo=acme%2Fdemo&limit=200"])

    def test_unseen_until_looked_at_and_again_after_news(self):
        pr = order("issue-1", "pr", "attention")
        got = self.items(pr, order("issue-2", "running", "active"), order("issue-3", "filed", "finished"),
                         order("issue-4", "merged", "finished"))
        self.assertEqual([o["unseen"] for o in got], [True, False, False, True])
        self.svc.mark_seen(self.project, {"items": [{"id": "issue-1", "state": got[0]["state"]}]})
        self.assertFalse(self.items(pr)[0]["unseen"])
        self.assertTrue(self.items({**pr, "phase": "merged", "status": "finished"})[0]["unseen"])
        self.assertTrue(self.items({**pr, "updatedAt": "2026-12-31T10:00:00Z"})[0]["unseen"])
        other = SimpleNamespace(key="other", friday_repo="acme/other")
        self.assertTrue(self.svc.listing(other, self.built)["items"][0]["unseen"])

    def test_bad_seen_body(self):
        for body in ({}, {"items": "x"}, {"items": [{"id": 1, "state": "s"}]}):
            with self.assertRaises(ProdError) as e:
                self.svc.mark_seen(self.project, body)
            self.assertEqual(e.exception.status, 400)

    def test_friday_missing_or_older(self):
        self.answer = (404, {"title": "Not Found"})
        got = self.svc.listing(self.project, self.built)
        self.assertEqual((got["available"], got["reason"], got["items"]), (False, OLD_FRIDAY, []))
        self.svc.conf.friday_api = "http://127.0.0.1:1"
        self.assertIn("Nie udało się połączyć", self.svc.listing(self.project, self.built)["reason"])
        self.assertFalse(self.svc.listing(SimpleNamespace(key="demo", friday_repo=None), self.built)["available"])


if __name__ == "__main__":
    unittest.main()
