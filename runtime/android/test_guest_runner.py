"""Run offline with python -B -m unittest discover -s runtime/android."""
import unittest

from guest_runner import test_counts as parse_counts


class TestReceipts(unittest.TestCase):
    def test_unittest_summary(self):
        for count, summary, passed, skipped, failed, expected in [
            (1, "OK (skipped=1)", 0, 1, 0, 0),
            (2, "OK (skipped=1)", 1, 1, 0, 0),
            (1, "OK (expected failures=1)", 0, 0, 0, 1),
            (3, "FAILED (failures=1, errors=1)", 1, 0, 2, 0),
            (10, "OK", 10, 0, 0, 0),
        ]:
            with self.subTest(summary=summary):
                tests = "test" if count == 1 else "tests"
                output = f"Ran {count} {tests} in 0.01s\n\n{summary}\n"
                self.assertEqual(parse_counts("python", output), dict(
                    passed=passed, skipped=skipped, failed=failed, expectedFailures=expected, notRun=0))
        self.assertIsNone(parse_counts("python", "Ran 1 test in 0.01s\n"))

    def test_node_summary(self):
        output = "# tests 5\n# suites 1\n# pass 2\n# fail 0\n# cancelled 1\n# skipped 1\n# todo 1\n"
        self.assertEqual(parse_counts("node", output), dict(
            passed=2, skipped=1, failed=0, expectedFailures=0, notRun=2))
        self.assertIsNone(parse_counts("node", "# pass 1\n"))
