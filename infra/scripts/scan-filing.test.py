"""Run with python3 -I infra/scripts/scan-filing.test.py."""

import json
import runpy
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from unittest.mock import Mock, patch

state = runpy.run_path(str(Path(__file__).with_name("scan-state.py")))


class Filing(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "seed.db"
        self.lookup = Mock(return_value=False)
        self.create = Mock(return_value=True)
        self.clock = Mock()
        self.clock.now.return_value = datetime(2027, 1, 1, tzinfo=timezone.utc)
        clock = patch.dict(state["review"].__globals__, datetime=self.clock)
        clock.start()
        self.addCleanup(clock.stop)

    def save(self, week, *proposals):
        groups = [{"members": [p + "1", p + "2"], "proposal": p} for p in proposals]
        with state["ledger"](self.path) as db, db:
            db.execute("INSERT INTO reviews VALUES (?, ?)", (week, json.dumps(groups)))

    def file(self, **kwargs):
        state["file_issues"](self.path, "seed", self.lookup, self.create, **kwargs)

    def test_dry_run_never_opens_ledger_or_calls_engine(self):
        self.file(dry_run=True)
        self.assertFalse(self.path.exists())
        self.save("2026-53", "a")
        self.file(dry_run=True)
        self.lookup.assert_not_called()
        self.create.assert_not_called()

    def test_empty_and_interrupted_reviews_need_no_lookup(self):
        self.save("2026-51")
        with state["ledger"](self.path) as db, db:
            db.execute("INSERT INTO reviews VALUES ('2026-52', NULL)")
        self.file()
        self.lookup.assert_not_called()
        self.create.assert_not_called()

    def test_group_is_one_low_priority_seed_issue_even_on_replay(self):
        proposal = "route to other project at p1"
        self.save("2026-53", proposal)
        self.file()
        self.file()
        self.lookup.assert_called_once()
        project, marker, group = self.lookup.call_args.args
        self.assertEqual(project, "seed")
        self.assertEqual(group, {"members": [proposal + "1", proposal + "2"], "proposal": proposal})
        self.create.assert_called_once_with("seed", marker, group, "p4-low")

    def test_existing_issue_stays_resolved_without_spending_a_slot(self):
        self.save("2026-53", "a", "b", "c", "d")
        self.lookup.side_effect = lambda project, key, group: group["proposal"] == "a"
        self.file()
        self.file()
        self.assertEqual(self.lookup.call_count, 4)
        self.assertEqual(self.create.call_count, 3)

    def test_failed_lookup_keeps_proposal_pending(self):
        self.save("2026-53", "a")
        self.lookup.side_effect = [TimeoutError(), False]
        with self.assertRaises(TimeoutError):
            self.file()
        self.create.assert_not_called()
        self.file()
        self.create.assert_called_once()

    def test_concurrent_batches_share_three_slots_until_next_iso_week(self):
        self.save("2026-52", "a", "b")
        self.save("2026-53", "c", "d", "e")
        barrier = Barrier(2, timeout=5)

        def lookup(project, marker, group):
            if group["proposal"] == "a":
                barrier.wait()
            return False

        self.lookup.side_effect = lookup
        with ThreadPoolExecutor(2) as pool:
            list(pool.map(lambda _: self.file(), range(2)))
        self.lookup.side_effect = None
        self.file()
        self.clock.now.assert_called_with(timezone.utc)
        self.assertEqual(self.create.call_count, 3)
        self.clock.now.return_value = datetime(2027, 1, 4, tzinfo=timezone.utc)
        self.file()
        self.assertCountEqual([c.args[2]["proposal"] for c in self.create.call_args_list], "abcde")

    def test_projects_have_independent_budgets(self):
        self.save("2026-53", "a", "b", "c")
        self.file()
        self.path = self.path.with_name("other.db")
        self.save("2026-53", "d")
        state["file_issues"](self.path, "other", self.lookup, self.create)
        self.assertEqual([c.args[0] for c in self.create.call_args_list], ["seed"] * 3 + ["other"])

    def test_confirmed_rejection_releases_slot_for_retry(self):
        self.save("2026-53", "a", "b", "c")
        self.create.side_effect = [False, True, True, True]
        self.file()
        self.file()
        self.assertEqual([c.args[2]["proposal"] for c in self.create.call_args_list], list("abca"))

    def test_crash_after_send_holds_slot_until_positive_reconciliation(self):
        self.save("2026-53", "a", "b", "c", "d")
        self.create.side_effect = [SystemExit(), True, True, True]
        with self.assertRaises(SystemExit):
            self.file()
        self.file()
        self.assertEqual(self.create.call_count, 3)
        marker = self.create.call_args_list[0].args[1]
        self.assertEqual(self.lookup.call_args_list[1].args[1], marker)
        self.lookup.side_effect = lambda project, key, group: key == marker
        self.file()
        self.assertEqual(self.create.call_count, 3)
        self.lookup.reset_mock()
        self.clock.now.return_value = datetime(2027, 1, 4, tzinfo=timezone.utc)
        self.file()
        self.lookup.assert_called_once()
        self.assertEqual([c.args[2]["proposal"] for c in self.create.call_args_list], list("abcd"))

    def test_unknown_lookup_result_stops_before_send(self):
        self.save("2026-53", "a")
        self.lookup.return_value = None
        with self.assertRaisesRegex(ValueError, "lookup"):
            self.file()
        self.create.assert_not_called()

    def test_unknown_send_result_keeps_reservation(self):
        self.save("2026-53", "a")
        self.create.return_value = None
        with self.assertRaisesRegex(ValueError, "outcome"):
            self.file()
        self.file()
        self.create.assert_called_once()

    def test_pass_checks_twenty_pending_groups_then_resumes(self):
        self.save("2026-52", *map(str, range(20)))
        self.save("2026-53", "last")
        self.lookup.return_value = True
        self.file()
        self.assertEqual(self.lookup.call_count, 20)
        self.file()
        self.assertEqual(self.lookup.call_count, 21)
        self.assertEqual(self.lookup.call_args.args[2]["proposal"], "last")


if __name__ == "__main__":
    unittest.main()
