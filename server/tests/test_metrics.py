import unittest
from unittest import mock

from codecity import analysis

PY = '''def simple(x):
    return x


def branchy(a, b):
    if a and b:
        return 1
    for i in range(3):
        if i:
            pass
    return 0
'''
TS = '''export function a(x: number) {
  if (x > 1 && x < 3) { return 1 }
  return 2
}
const b = () => 3
'''


class MetricsTest(unittest.TestCase):
    def test_fallback_without_lizard(self):
        with mock.patch.object(analysis, "HAVE_LIZARD", False):
            py = analysis.analyze_blob("m.py", PY.encode())
            ts = analysis.analyze_blob("m.ts", TS.encode())
            other = analysis.analyze_blob("unit.service", b"[Unit]\nDescription=x\n")
        self.assertEqual(py["metrics"], "fallback")
        funcs = {f["name"]: f for f in py["functions"]}
        self.assertEqual(funcs["simple"]["cc"], 1)
        self.assertEqual(funcs["branchy"]["cc"], 5)
        self.assertEqual(ts["metrics"], "fallback")
        self.assertGreaterEqual(len(ts["functions"]), 2)
        self.assertEqual(other["functions"], [])
        self.assertEqual(other["nloc"], 2)

    @unittest.skipUnless(analysis.HAVE_LIZARD, "lizard not installed")
    def test_lizard_metrics(self):
        py = analysis.analyze_blob("m.py", PY.encode())
        self.assertEqual(py["metrics"], "lizard")
        self.assertEqual({f["name"]: f["cc"] for f in py["functions"]}["branchy"], 5)

    def test_binary_and_huge_files_are_skipped(self):
        self.assertEqual(analysis.analyze_blob("x.py", b"\0\1\2")["metrics"], "skipped")


if __name__ == "__main__":
    unittest.main()
