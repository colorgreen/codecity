import gzip
import http.client
import json
import threading
import unittest

from codecity.server import App, make_server

from fixtures import TempDir, commit, make_config, make_repo
from test_homesteads import UI

INDEX = {"v": 5, "entries": {
    "ui-button--docs": {"id": "ui-button--docs", "type": "docs", "name": "Docs", "title": "UI/Button",
                        "importPath": "./src/ui/button/Button-rules.mdx"},
    "ui-button--primary": {"id": "ui-button--primary", "type": "story", "name": "Primary", "title": "UI/Button",
                           "importPath": "./src/ui/button/Button.stories.tsx",
                           "componentPath": "./src/ui/button/Button.tsx"},
    "ui-button--secondary": {"id": "ui-button--secondary", "type": "story", "name": "Secondary", "title": "UI/Button",
                             "importPath": "./src/ui/button/Button.stories.tsx",
                             "componentPath": "./src/ui/button/Button.tsx"},
    "ui-card--plain": {"id": "ui-card--plain", "type": "story", "name": "Plain", "title": "UI/Card",
                       "importPath": "./src/ui/card/Card.stories.tsx"},
    "ui-kpi--one": {"id": "ui-kpi--one", "type": "story", "name": "One", "title": "UI/Kpi",
                    "importPath": "./src/ui/kpi.stories.tsx"},
    "gone--x": {"id": "gone--x", "type": "story", "name": "X", "title": "Gone",
                "importPath": "./src/gone/Gone.stories.tsx", "componentPath": "./src/gone/Gone.tsx"},
}}
FILES = {
    "index.json": json.dumps(INDEX),
    "codecity-preview.json": json.dumps({"sha": "0" * 40, "ref": "main", "builtAt": "2026-12-01T00:00:00Z"}),
    "iframe.html": "<!doctype html><script type=module src=./assets/iframe-ByaiJyQY.js></script>",
    "assets/iframe-ByaiJyQY.js": "export const x = 1;\n" * 200,
    "assets/plain.js": "export const y = 2;\n",
    "sb-addons/a/manager-bundle.mjs": "export {};\n",
    "fonts/nunito-sans-regular.woff2": "wOF2",
    "logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
    ".env": "SECRET=1\n",
    "secret.json": "{}",
}


class PreviewTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = TempDir()
        root = cls._tmp.__enter__()
        repo = make_repo(root)
        commit(repo, "ui", UI)
        sb = root / "storybook"
        for name, text in FILES.items():
            (sb / name).parent.mkdir(parents=True, exist_ok=True)
            (sb / name).write_text(text, encoding="utf-8")
        (root / "outside.txt").write_text("outside", encoding="utf-8")
        cls.conf = make_config(root, repo, preview=sb)
        cls.app = App(cls.conf)
        cls.httpd = make_server(cls.conf, "127.0.0.1", 0, cls.app, quiet=True)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.app.store.close()
        cls._tmp.__exit__(None, None, None)

    def get(self, path, headers=None, method="GET"):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        c.request(method, path, headers=headers or {})   # sent as is: no client-side path normalisation
        r = c.getresponse()
        body = r.read()
        c.close()
        return r.status, r.headers, body

    def world(self):
        st, h, body = self.get("/api/projects/demo/world", {"Accept-Encoding": "gzip"})
        self.assertEqual(st, 200)
        return json.loads(gzip.decompress(body) if h.get("Content-Encoding") == "gzip" else body)

    def test_buildings_get_their_stories(self):
        w = self.world()
        self.assertEqual(w["project"]["preview"],
                         {"sha": "0" * 40, "builtAt": "2026-12-01T00:00:00Z", "stale": True})
        by = {b["path"]: b for b in w["buildings"]}
        self.assertEqual(by["frontend/src/ui/button/Button.tsx"]["preview"],
                         {"stories": [{"id": "ui-button--primary", "name": "Primary"},
                                      {"id": "ui-button--secondary", "name": "Secondary"}]})
        # matched through the stories annex (no componentPath in the index)
        self.assertEqual(by["frontend/src/ui/card/Card.tsx"]["preview"]["stories"][0]["id"], "ui-card--plain")
        # a stories file without a component shows its own stories
        self.assertEqual(by["frontend/src/ui/kpi.stories.tsx"]["preview"]["stories"][0]["id"], "ui-kpi--one")
        self.assertIsNone(by["frontend/src/App.tsx"]["preview"])
        self.assertIsNone(by["backend/app/main.py"]["preview"])

    def test_serves_the_build(self):
        st, h, body = self.get("/preview/demo/iframe.html")
        self.assertEqual((st, h["Content-Type"], h["Cache-Control"]), (200, "text/html; charset=utf-8", "no-cache"))
        self.assertEqual(h["Access-Control-Allow-Origin"], "*")
        self.assertEqual(self.get("/preview/demo/iframe.html", {"If-None-Match": h["ETag"]})[0], 304)
        st, h, body = self.get("/preview/demo/assets/iframe-ByaiJyQY.js", {"Accept-Encoding": "gzip"})
        self.assertEqual((st, h["Content-Encoding"]), (200, "gzip"))
        self.assertIn("immutable", h["Cache-Control"])
        self.assertTrue(h["Content-Type"].startswith("text/javascript"))
        self.assertEqual(gzip.decompress(body), FILES["assets/iframe-ByaiJyQY.js"].encode())
        st, h, _ = self.get("/preview/demo/assets/plain.js")
        self.assertEqual((st, h["Cache-Control"]), (200, "no-cache"))
        for path, ctype in (("sb-addons/a/manager-bundle.mjs", "text/javascript; charset=utf-8"),
                            ("fonts/nunito-sans-regular.woff2", "font/woff2"), ("logo.svg", "image/svg+xml"),
                            ("index.json", "application/json; charset=utf-8")):
            st, h, _ = self.get("/preview/demo/" + path)
            self.assertEqual((st, h["Content-Type"]), (200, ctype), path)
            self.assertEqual(h["Access-Control-Allow-Origin"], "*")
        self.assertEqual(self.get("/preview/demo/index.json")[1]["Cache-Control"], "no-cache")
        self.assertEqual(self.get("/preview/demo/logo.svg", method="HEAD")[0], 200)

    def test_refuses_what_is_not_the_build(self):
        for path in ("/preview/demo/../outside.txt", "/preview/demo/%2e%2e/outside.txt",
                     "/preview/demo/assets/..%2f..%2foutside.txt", "/preview/demo/.env", "/preview/demo/secret.json",
                     "/preview/demo/", "/preview/demo/nope.js", "/preview/none/iframe.html", "/preview/demo//etc/passwd",
                     "/preview/demo/%2fetc%2fpasswd", "/preview/demo/assets"):
            st, h, body = self.get(path)
            self.assertEqual(st, 404, path)
            self.assertNotIn(b"outside", body)
            self.assertNotIn(b"SECRET", body)
            self.assertEqual(h["Access-Control-Allow-Origin"], "*")


class NoPreviewTest(unittest.TestCase):
    def test_no_build_no_preview(self):
        with TempDir() as root:
            repo = make_repo(root)
            conf = make_config(root, repo)
            app = App(conf)
            httpd = make_server(conf, "127.0.0.1", 0, app, quiet=True)
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            try:
                c = http.client.HTTPConnection("127.0.0.1", httpd.server_address[1], timeout=30)
                c.request("GET", "/preview/demo/iframe.html")
                r = c.getresponse()
                r.read()
                self.assertEqual(r.status, 404)
                c.close()
                c = http.client.HTTPConnection("127.0.0.1", httpd.server_address[1], timeout=30)
                c.request("GET", "/api/projects/demo/world")
                w = json.loads(c.getresponse().read())
                c.close()
                self.assertIsNone(w["project"]["preview"])
                self.assertTrue(all(b["preview"] is None for b in w["buildings"]))
            finally:
                httpd.shutdown()
                httpd.server_close()
                app.store.close()


if __name__ == "__main__":
    unittest.main()
