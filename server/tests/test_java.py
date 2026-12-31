"""Java: types and members, imports to files, Spring routes, interfaces from OpenAPI, calls between backends, RTK Query."""
import unittest

from codecity import analyze_ts
from codecity import config as cfg
from codecity.analyze_java import analyze, is_spec, spec_operations
from codecity.server import App

import netcheck
from fixtures import TempDir, commit, git

SPEC = """openapi: 3.0.1
servers:
  - url: https://localhost/api/v1
paths:
  /orders/{order-id}/status:
    parameters:
      - name: order-id
        in: path
    patch:
      tags: [ sale-orders ]
      responses:
        200:
          description: get
  /publish:
    post:
      tags:
        - promo
      operationId: publishAll
components:
  schemas:
    get:
      type: string
"""
A = "a/src/main/java/x/"
SHOP = {
    "a/src/main/resources/openapi/rest.yml": SPEC,
    A + "web/OrderController.java": '''package x.web;

import static x.core.Prices.VAT;
import x.api.SaleOrdersApi;
import x.core.*;

/* class Fake { @GetMapping("/no") void no() {} } */
@RestController
@RequestMapping("/api/v1")
public class OrderController implements SaleOrdersApi {
  private static final String BASE = "/extra";
  private final OrderService service;

  @Override
  public ResponseEntity<Order> ordersOrderIdStatusPatch(Long id, Order body) { return service.go("}{", '{'); }

  @GetMapping(value = BASE + "/{id}", produces = "application/json")
  public ResponseEntity<List<Order>> extra(@PathVariable("id") Long id) { return null; }

  @RequestMapping(path = {"/one", "/two"}, method = RequestMethod.POST)
  public void many() {}
}
''',
    A + "core/OrderService.java": '''package x.core;

@Service
@RequiredArgsConstructor
public class OrderService implements OrderPort {
  private final OrderRepository repo;
  public Order go(String a, char b) { repo.save(new OrderEntity()); return null; }
}
''',
    A + "core/OrderPort.java": "package x.core;\npublic interface OrderPort {\n  Order go(String a, char b);\n}\n",
    A + "core/Prices.java": "package x.core;\npublic class Prices { public static final int VAT = 23; int f() { return VAT; } }\n",
    A + "core/OrderRepository.java": "package x.core;\npublic interface OrderRepository extends JpaRepository<OrderEntity, Long> {}\n",
    A + "core/Order.java": "package x.core;\npublic record Order(@NotNull Long id, Map<String, Integer> lines) {}\n",
    A + "core/OrderEntity.java": '''package x.core;
@Entity
@Table(name = "orders")
@Data
public class OrderEntity {
  @Id private Long id;
  @ManyToOne private Client client;
  private String name = "a;b{";
}
''',
    "a/src/test/java/x/core/OrderServiceTest.java": "package x.core;\nclass OrderServiceTest { OrderService s; @Test void a() {} }\n",
}
SHOP[A + "core/Client.java"] = "package x.core;\n@Entity\npublic class Client { @Id Long id; @OneToMany List<OrderEntity> orders; }\n"
B = "src/main/java/x/"                # the other backend has the same packages
OTHER = {
    "src/main/resources/openapi/client.yml": SPEC,
    B + "core/OrderService.java": '''package x.core;
import x.api.PromoApi;
@Service
public class OrderService {
  private final PromoApi api;
  void a() { api.publishAll(); }
}
''',
    B + "core/Entry.java": "package x.core;\nclass Entry { OrderService s; int a() { return 1; } }\n",
}
PROMO = {
    "src/main/resources/openapi/p.yml": SPEC,
    B + "PublishController.java": '''package x;
@RestController
class PublishController implements PromoApi {
  public ResponseEntity<Void> publishAll() { return null; }
}
''',
}
UI = {"src/store/api.ts": """import { createApi } from 'rtk';
export const api = createApi({ endpoints: (builder) => ({
  setStatus: builder.mutation<Order, { id: string }>({
    query: ({ id }) => ({ url: 'api/v1/orders/' + id + '/status', method: 'PATCH' }) }),
  publish: builder.mutation<void, void>({ query: () => ({ url: import.meta.env.VITE_URL + '/publish', method: 'POST' }) }),
  list: builder.query<Order[], void>({ query: () => 'orders' }),
}) });
"""}


class AnalyzeTest(unittest.TestCase):
    def test_types_and_members(self):
        e = analyze(SHOP[A + "core/OrderEntity.java"], "OrderEntity.java")["classes"][0]
        self.assertEqual((e["shape"], e["table"]), ("entity", "orders"))
        self.assertEqual([(f["name"], f["pk"], f["fk"]) for f in e["fields"]],
                         [("id", True, None), ("client", False, "Client"), ("name", False, None)])
        r = analyze(SHOP[A + "core/Order.java"], "Order.java")["classes"][0]
        self.assertEqual((r["shape"], [f["name"] for f in r["fields"]]), ("schema", ["id", "lines"]))
        s = analyze(SHOP[A + "core/OrderService.java"], "OrderService.java")
        self.assertTrue(s["writes_orm"])
        self.assertEqual([p["name"] for p in s["params"]], ["repo"])

    def test_nested_types_enums_and_initializers(self):
        j = analyze('''package a;
enum Kind { A("{") { int f() { return 1; } }, B("x"); private final String v; Kind(String v) { this.v = v; } String get() { return v; } }
class Outer<T extends Comparable<T>> extends Base<Map<String, T>> implements One, Two<T> {
  Runnable r = new Runnable() { public void run() { int x = 1; } };
  int[] ns = {1, 2};
  static { init(); }
  static class Inner { void deep() {} }
  <R> R make(Function<T, R> f) throws IOException { return null; }
  abstract void none();
}
''', "Outer.java")
        c = {x["name"]: x for x in j["classes"]}
        self.assertEqual(set(c), {"Kind", "Outer", "Inner"})
        self.assertEqual(c["Outer"]["bases"], ["Base", "One", "Two"])
        self.assertEqual(c["Outer"]["methods"], ["make", "none"])
        self.assertEqual(c["Inner"]["nested"], "Outer")
        self.assertEqual(c["Kind"]["methods"], ["get"])

    def test_broken_source_does_not_raise(self):
        for src in ("", "class", "class A {", "class A { void f( }", "@interface X { String v() default \"\"; }", "}}}", "class A { @B( int x; }"):
            analyze(src, "A.java")

    def test_openapi(self):
        self.assertEqual([(o["api"], o["function"], o["method"], o["path"]) for o in spec_operations(SPEC)],
                         [("SaleOrdersApi", "ordersOrderIdStatusPatch", "PATCH", "/orders/{order-id}/status"),
                          ("PromoApi", "publishAll", "POST", "/publish")])
        self.assertEqual(spec_operations("- a\n: b\n"), [])
        self.assertTrue(is_spec("x/openapi/rest-v1.yml"))
        self.assertFalse(is_spec("x/application.yml"))

    def test_rtk_query(self):
        calls = analyze_ts.analyze(UI["src/store/api.ts"], "api.ts")["calls"]
        self.assertEqual([(c["callee"], c["method"], c["path"].replace(" ", "")) for c in calls],
                         [("setStatus", "PATCH", "/api/v1/orders/${id}/status"),
                          ("publish", "POST", "${import.meta.env.VITE_URL}/publish"), ("list", "GET", "/orders")])


class WorldTest(unittest.TestCase):
    def test_roads_gates_and_calls(self):
        with TempDir() as d:
            comps = []
            for name, role, stack, files in (("shop", "backend", "java", SHOP), ("other", "backend", "java", OTHER),
                                             ("promo", "backend", "java", PROMO), ("ui", "frontend", "node-web", UI)):
                r = d / name
                r.mkdir()
                git(r, "init", "-q", "-b", "main")
                commit(r, "initial", files)
                comps.append({"name": name, "role": role, "stack": stack, "repo": name})
            conf = cfg.parse({"server": {"state_db": str(d / "s.db")}, "project": [{"key": "p", "ref": "main", "components": comps}]},
                             app_root=d)
            app = App(conf)
            built, sc, _ = app.worlds.get(conf.projects[0])
            w, sem = built.world, built.sem
            shop = {p.rsplit("/", 1)[-1]: {t.rsplit("/", 1)[-1] for t in ts} for p, ts in sem.imports_out.items() if p.startswith("shop/")}
            self.assertEqual(shop["OrderController.java"], {"OrderService.java", "Prices.java"})
            self.assertEqual(shop["OrderService.java"], {"OrderPort.java", "OrderRepository.java"})
            self.assertEqual(sem.imports_out["other/" + B + "core/Entry.java"], {"other/" + B + "core/OrderService.java"})
            self.assertEqual(sem.data_only, {"shop/" + A + "core/Order.java", "shop/" + A + "core/OrderEntity.java",
                                             "shop/" + A + "core/Client.java"})
            self.assertEqual([m for m in w["smells"] if m["kind"] == "cycle"], [])       # entities both ways
            self.assertEqual({(e["method"], e["path"]) for e in sem.endpoints}, {
                ("PATCH", "/api/v1/orders/{order-id}/status"), ("GET", "/api/v1/extra/{id}"), ("POST", "/api/v1/one"),
                ("POST", "/api/v1/two"), ("POST", "/publish")})
            patch = next(e for e in sem.endpoints if e["method"] == "PATCH")
            self.assertEqual(sem.shape_by_id[patch["request"]]["name"], "Order")
            path_of = {e["id"]: e["path"] for e in sem.endpoints}
            self.assertEqual({(r["_from_city"], path_of[r["endpointId"]]) for r in sem.routes_raw}, {
                ("ui", "/api/v1/orders/{order-id}/status"), ("ui", "/publish"), ("other", "/publish")})
            entity = next(s for s in sem.shapes if s["name"] == "OrderEntity")
            self.assertEqual({p.rsplit("/", 1)[-1] for p in entity["_w"]}, {"OrderService.java"})
            self.assertEqual(sem.kinds["shop/" + A + "core/OrderRepository.java"], "repository")
            self.assertIn("shop/" + A + "core/OrderService.java", sem.tested)
            port = next(a for a in w["abstractions"] if a["name"] == "OrderPort")
            self.assertEqual([i["name"] for i in port["implementations"]], ["OrderService"])
            self.assertEqual(len(w["routes"]), 3)
            names = {row[0] for row in __import__("codecity.symbols", fromlist=["build"]).build(built, sc)["symbols"]}
            self.assertLessEqual({"OrderController", "OrderController.extra", "OrderPort"}, names)


class RiverTest(unittest.TestCase):
    """Several backends and frontends in one project: islands opposite their partners, bridges on their own side, a
    ferry between two backends round the one that stands between them."""

    def world(self, d):
        ctl = "package x;\n@RestController\n@RequestMapping(\"/%s\")\nclass %sController {\n  @GetMapping(\"/all\") void all() {}\n}\n"
        feign = "package x;\n@FeignClient(name = \"a\", path = \"/aa\")\ninterface AaClient {\n  @GetMapping(\"/all\") void all();\n}\n"
        comps = []
        for name in ("aa", "bb", "cc"):
            files = {B + f"p{i}/{name.upper()}{i}.java": f"package x.p{i};\nclass {name.upper()}{i} {{ int a() {{ return {i}; }} }}\n"
                     for i in range(12)}
            files[B + f"{name.capitalize()}Controller.java"] = ctl % (name, name.capitalize())
            if name == "cc":
                files[B + "AaClient.java"] = feign
            comps.append((name, "backend", files))
        for name in ("aa", "cc"):
            comps.append(("ui-" + name, "frontend", {"src/api.ts": f"export const f = () => fetch('/{name}/all');\n",
                                                     "src/a.ts": "import { f } from './api';\nf();\n"}))
        for name, _role, files in comps:
            r = d / name
            r.mkdir()
            git(r, "init", "-q", "-b", "main")
            commit(r, "initial", files)
        conf = cfg.parse({"server": {"state_db": str(d / "s.db")}, "project": [{"key": "p", "ref": "main", "components": [
            {"name": n, "role": role, "stack": "java" if role == "backend" else "node-web", "repo": n} for n, role, _f in comps]}]},
            app_root=d)
        return App(conf).worlds.get(conf.projects[0])[0].world

    def test_islands_bridges_and_ferry(self):
        with TempDir() as d:
            w = self.world(d)
        rect = {c["id"]: c["rect"] for c in w["cities"]}
        mid = {k: r["x"] + r["w"] / 2 for k, r in rect.items()}
        self.assertLess(abs(mid["c-ui-cc"] - mid["c-cc"]), 1.0)
        bridges = {b["fromCityId"] if b["fromCityId"][2:4] != "ui" else b["toCityId"] for b in w["terrain"]["bridges"]}
        self.assertEqual(bridges, {"c-aa", "c-bb", "c-cc"})
        self.assertEqual(len(w["routes"]), 3)
        ferry = next(s for s in w["network"]["segments"] if s["level"] == "ferry")
        bb = rect["c-bb"]
        self.assertGreater(len(ferry["points"]), 2)
        for (ax, az), (bx, bz) in zip(ferry["points"], ferry["points"][1:]):
            for i in range(11):
                x, z = ax + (bx - ax) * i / 10, az + (bz - az) * i / 10
                self.assertFalse(bb["x"] < x < bb["x"] + bb["w"] and bb["z"] < z < bb["z"] + bb["d"], (x, z))
        self.assertEqual({k: v for k, v in netcheck.check(w).items() if k in ("crossingArea", "joinOffNode", "routesMissingGate",
                                                                              "flowsWithoutPath", "sharpCorners") and v}, {})


if __name__ == "__main__":
    unittest.main()
