"""Link to the failed CI job of a red PR (`Site.ciUrl`), read from Friday's `ci_runs`."""
import unittest

from codecity.friday import FridayDB, checks_page_url, failed_job_url

from fixtures import TempDir, make_friday_db

JOB = "https://github.com/acme/demo/actions/runs/1/job/11"
PR = "https://github.com/acme/demo/pull/5"


class FailedJobUrl(unittest.TestCase):
    def test_prefers_a_job_over_the_summary_check(self):
        checks = [{"name": "changes", "result": "SUCCESS", "url": "https://x/ok"},
                  {"name": "ci-ok", "result": "FAILURE", "url": "https://x/ci-ok"},
                  {"name": "lint", "result": "CANCELLED", "url": "https://x/lint"},
                  {"name": "web", "result": "TIMED_OUT", "url": JOB},
                  {"name": "server", "result": "FAILURE", "url": "https://x/server"}]
        self.assertEqual(failed_job_url(checks), JOB)

    def test_summary_check_only_when_it_is_the_only_failure(self):
        self.assertEqual(failed_job_url('[{"name": "ci-ok", "result": "FAILURE", "url": "https://x/ci-ok"},'
                                        ' {"name": "web", "result": "SUCCESS", "url": "https://x/web"}]'),
                         "https://x/ci-ok")

    def test_first_failed_check_with_a_url(self):
        checks = [{"name": "a", "result": "FAILURE"}, {"name": "b", "result": "STARTUP_FAILURE", "url": ""},
                  {"name": "c", "result": "action_required", "url": JOB}]
        self.assertEqual(failed_job_url(checks), JOB)

    def test_no_link(self):
        for raw in (None, "", "not json", "{}", "[]", '[{"name": "a", "result": "FAILURE"}]',
                    '[{"name": "a", "result": "CANCELLED", "url": "https://x"}]',
                    '[{"name": "a", "result": "FAILURE", "url": "javascript:alert(1)"}]'):
            self.assertIsNone(failed_job_url(raw), raw)

    def test_checks_page_only_on_github(self):
        self.assertEqual(checks_page_url(PR), PR + "/checks")
        for url in (None, "", "https://gitlab.com/acme/demo/-/merge_requests/5", "https://github.com/acme/demo/issues/5",
                    "https://forgejo.example/acme/demo/pulls/5"):
            self.assertIsNone(checks_page_url(url), url)


class OwnerDataCiUrl(unittest.TestCase):
    PRS = [
        {"number": 1, "state": "OPEN", "head_sha": "a1", "ci_state": "FAILURE", "url": "https://github.com/acme/demo/pull/1"},
        {"number": 2, "state": "OPEN", "head_sha": "a2", "ci_state": "ERROR", "url": "https://github.com/acme/demo/pull/2"},
        {"number": 3, "state": "OPEN", "head_sha": "a3", "ci_state": "FAILURE",
         "url": "https://git.example/acme/demo/pulls/3"},
        {"number": 4, "state": "OPEN", "head_sha": "a4", "ci_state": "SUCCESS", "url": "https://github.com/acme/demo/pull/4"},
        {"number": 5, "state": "MERGED", "head_sha": "a5", "ci_state": "FAILURE", "url": "https://github.com/acme/demo/pull/5"},
    ]
    RUNS = [
        {"sha": "a1", "number": 1, "checks": [{"name": "server", "result": "FAILURE", "url": JOB}]},
        {"sha": "a2", "number": 2, "checks": [{"name": "server", "result": "FAILURE"}]},   # older row: no url
        {"sha": "a4", "number": 4, "state": "SUCCESS", "checks": [{"name": "server", "result": "SUCCESS", "url": JOB}]},
    ]

    def urls(self, runs):
        with TempDir() as td:
            db = make_friday_db(td / "f.db", self.PRS, [], [], [], ci_runs=runs)
            prs = FridayDB(db).owner_data("acme/demo", "2026-01-01T00:00:00Z")["prs"]
        return {p["number"]: p["ciUrl"] for p in prs}

    def test_job_link_with_fallbacks(self):
        self.assertEqual(self.urls(self.RUNS), {1: JOB, 2: "https://github.com/acme/demo/pull/2/checks", 3: None,
                                                4: None, 5: None})

    def test_database_without_ci_runs(self):
        self.assertEqual(self.urls(None), {1: "https://github.com/acme/demo/pull/1/checks",
                                           2: "https://github.com/acme/demo/pull/2/checks", 3: None, 4: None, 5: None})


if __name__ == "__main__":
    unittest.main()
