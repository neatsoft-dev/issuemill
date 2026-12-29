"""Run with python3 -I infra/scripts/scan-review.test.py."""

import json
import runpy
import subprocess
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

state = runpy.run_path(str(Path(__file__).with_name("scan-state.py")))
ledger, snapshot, record = (state[name] for name in ("ledger", "snapshot", "record"))
SITE = {"file": "a.ts", "line": 2}
PAIR = {"left": {"file": "a.ts", "start_line": 1, "end_line": 2},
        "right": {"file": "b.ts", "start_line": 2, "end_line": 3}}
REPORT = {"duplicates": [PAIR], "complexity": [dict(SITE, score=31)], "survivors": [SITE]}


class Review(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        self.path = self.repo / "project.db"
        self.git("init", "-q")
        (self.repo / "a.ts").write_text("one\ntwo\nthree\n")
        (self.repo / "b.ts").write_text("four\nfive\nsix\n")
        self.git("add", "a.ts", "b.ts")
        self.git("commit", "-qm", "saved")
        self.head = self.git("rev-parse", "HEAD")
        self.manifest = {"commit": self.head, "corpus": {
            path: self.git("rev-parse", "HEAD:" + path) for path in ("a.ts", "b.ts")}}
        self.search = Mock(return_value="Existing issue 7")
        self.run = Mock(side_effect=self.dismiss)

    def git(self, *args):
        return subprocess.check_output(["git", "-c", "user.name=Test", "-c",
                                        "user.email=test@example.com", "-c", "commit.gpgSign=false",
                                        *args], cwd=self.repo, text=True).strip()

    def dismiss(self, evidence, matches, seconds):
        return {"dismissed": list(evidence), "groups": []}

    def seed(self, report=REPORT):
        with ledger(self.path) as db:
            record(db, None, self.manifest, report)
            return list(snapshot(db)[1])

    def review(self, **options):
        state["review"](self.path, self.repo, self.search, self.run, **options)

    def test_dry_and_zero_budget_never_open_or_change_ledger(self):
        for options in (dict(seconds=5, dry_run=True), dict(seconds=0)):
            self.review(**options)
            self.assertFalse(self.path.exists())
        self.seed()
        before = self.path.read_bytes()
        self.review(seconds=5, dry_run=True)
        self.review(seconds=0)
        self.assertEqual(self.path.read_bytes(), before)
        self.search.assert_not_called()
        self.run.assert_not_called()

    def test_empty_and_decided_skip_without_spending_budget(self):
        self.review(seconds=5)
        key, = self.seed({"survivors": [SITE]})
        with ledger(self.path) as db:
            state["decide"](db, key, "judged")
        self.review(seconds=5)
        self.search.assert_not_called()
        self.run.assert_not_called()
        self.seed()
        self.review(seconds=5)
        self.run.assert_called_once()

    def test_saved_ranges_and_matches_drive_one_durable_group_and_dismissal(self):
        pair, complexity, survivor = self.seed()
        (self.repo / "a.ts").write_text("changed\n")
        self.git("commit", "-qam", "newer")
        (self.repo / "b.ts").write_text("dirty\n")
        groups = [{"members": [complexity, survivor], "proposal": "Simplify the loop"}]

        def respond(evidence, matches, seconds):
            self.assertEqual((matches, seconds), ("Existing issue 7", 17))
            self.assertEqual(evidence[pair], (self.head, "duplicates", PAIR, ["one\ntwo", "five\nsix"]))
            self.assertEqual(evidence[complexity][-1], ["two"])
            self.assertEqual(evidence[survivor][-1], ["two"])
            self.seed({"survivors": [dict(SITE, line=3)]})
            return {"dismissed": [pair], "groups": groups}

        self.run.side_effect = respond
        self.review(seconds=17)
        self.search.assert_called_once_with(self.run.call_args.args[0])
        self.run.assert_called_once()
        with ledger(self.path) as db:
            self.assertEqual(list(snapshot(db)[1].values()),
                             [(self.head, "survivors", dict(SITE, line=3))])
            self.assertEqual(dict(db.execute("SELECT identity, decision FROM findings WHERE decision IS NOT NULL")),
                             {pair: "dismissed", complexity: "judged", survivor: "judged"})
            self.assertEqual(json.loads(db.execute("SELECT groups FROM reviews").fetchone()[0]), groups)

    def test_concurrent_and_reopened_retries_share_one_attempt_per_project_week(self):
        self.seed()
        self.run.side_effect = TimeoutError

        def attempt(_):
            try:
                self.review(seconds=5)
            except TimeoutError:
                pass

        with ThreadPoolExecutor(4) as pool:
            list(pool.map(attempt, range(4)))
        self.review(seconds=5)
        self.run.assert_called_once()
        self.search.assert_called_once()
        self.run.side_effect = self.dismiss
        with patch.dict(state["review"].__globals__, {"datetime": Mock()}) as clock:
            clock["datetime"].now.return_value.strftime.return_value = "2100-01"
            self.review(seconds=5)
        with ledger(self.path) as db:
            self.assertFalse(snapshot(db)[1])
        self.path = self.repo / "other.db"
        self.seed()
        self.review(seconds=5)
        self.assertEqual(self.run.call_count, 3)

    def test_twenty_findings_leave_the_rest_for_next_week(self):
        (self.repo / "a.ts").write_text("row\n" * 21)
        self.git("commit", "-qam", "longer")
        self.manifest["commit"] = self.git("rev-parse", "HEAD")
        self.manifest["corpus"]["a.ts"] = self.git("rev-parse", "HEAD:a.ts")
        keys = self.seed({"survivors": [dict(SITE, line=n) for n in range(1, 22)]})
        self.review(seconds=5)
        self.assertEqual(list(self.run.call_args.args[0]), keys[:20])
        with ledger(self.path) as db:
            self.assertEqual(list(snapshot(db)[1]), keys[20:])
        with patch.dict(state["review"].__globals__, {"datetime": Mock()}) as clock:
            clock["datetime"].now.return_value.strftime.return_value = "2100-01"
            self.review(seconds=5)
        self.assertEqual(list(self.run.call_args.args[0]), keys[20:])
        with ledger(self.path) as db:
            self.assertFalse(snapshot(db)[1])

    def test_invalid_seconds_do_not_spend_the_week(self):
        self.seed()
        for seconds in (-1, True, 1.5):
            with self.assertRaises(ValueError):
                self.review(seconds=seconds)
        self.search.assert_not_called()
        self.review(seconds=5)
        self.run.assert_called_once()

    def test_missing_line_stays_pending_without_search(self):
        keys = self.seed({"survivors": [dict(SITE, line=99)]})
        with self.assertRaisesRegex(ValueError, "missing source lines"):
            self.review(seconds=5)
        self.search.assert_not_called()
        with ledger(self.path) as db:
            self.assertEqual(list(snapshot(db)[1]), keys)

    def test_missing_source_or_failed_search_preserves_pending_batch(self):
        for mode in ("missing", "search"):
            self.path = self.repo / mode
            if mode == "missing":
                self.manifest["commit"] = "0" * 40
                error = subprocess.CalledProcessError
            else:
                self.manifest["commit"] = self.head
                self.search.side_effect = OSError
                error = OSError
            keys = self.seed()
            with self.assertRaises(error):
                self.review(seconds=5)
            with ledger(self.path) as db:
                self.assertEqual(list(snapshot(db)[1]), keys)
        self.run.assert_not_called()

    def test_conflicting_decision_rolls_back_the_batch(self):
        pair, complexity, survivor = self.seed()

        def respond(*args):
            with ledger(self.path) as db:
                state["decide"](db, survivor, "judged")
            return self.dismiss(*args)

        self.run.side_effect = respond
        with self.assertRaisesRegex(ValueError, "already decided"):
            self.review(seconds=5)
        with ledger(self.path) as db:
            self.assertEqual(set(snapshot(db)[1]), {pair, complexity})
            self.assertIsNone(db.execute("SELECT groups FROM reviews").fetchone()[0])

    def test_oversized_inputs_never_reach_runner(self):
        for mode in ("search", "source", "evidence"):
            self.path = self.repo / mode
            self.search.return_value = "x" * 16385 if mode == "search" else ""
            if mode != "search":
                size = 1024 * 1024 if mode == "source" else 256 * 1024
                prefix = "first\nshort\n" if mode == "source" else "first\n"
                (self.repo / "a.ts").write_text(prefix + "x" * size)
                self.git("commit", "-qam", mode)
                self.manifest["commit"] = self.git("rev-parse", "HEAD")
                self.manifest["corpus"]["a.ts"] = self.git("rev-parse", "HEAD:a.ts")
            self.seed({"survivors": [SITE]})
            with self.assertRaises(ValueError):
                self.review(seconds=5)
        self.run.assert_not_called()

    def test_large_first_finding_does_not_block_a_smaller_one(self):
        oversized = dict(SITE, line=99, detail="x" * 262144)
        large, small = self.seed({"survivors": [oversized, dict(SITE, line=1)]})
        self.review(seconds=5)
        self.assertEqual(list(self.run.call_args.args[0]), [small])
        with ledger(self.path) as db:
            self.assertEqual(list(snapshot(db)[1]), [large])

    def test_invalid_replies_leave_every_member_pending(self):
        a, b, c = self.seed()
        replies = [None, {}, {"dismissed": [a, b], "groups": []},
                   {"dismissed": [a, b, c], "groups": {}},
                   {"dismissed": {a: 1, b: 2, c: 3}, "groups": []},
                   {"dismissed": [a, b, "unknown"], "groups": []},
                   {"dismissed": [a, b, c], "groups": [{"members": [c], "proposal": "x"}]},
                   {"dismissed": [a, b, c], "groups": [{"members": [], "proposal": "x"}]},
                   {"dismissed": [a], "groups": [{"members": [b, c], "proposal": " "}]},
                   {"dismissed": [a], "groups": [{"members": [b, c], "proposal": "x" * 65536}]}]
        for index, reply in enumerate(replies):
            with self.subTest(index=index):
                self.path = self.repo / str(index)
                self.seed()
                self.run.side_effect = None
                self.run.return_value = reply
                with self.assertRaises(ValueError):
                    self.review(seconds=5)
                with ledger(self.path) as db:
                    self.assertEqual(list(snapshot(db)[1]), [a, b, c])
                    self.assertIsNone(db.execute("SELECT groups FROM reviews").fetchone()[0])


if __name__ == "__main__":
    unittest.main()
