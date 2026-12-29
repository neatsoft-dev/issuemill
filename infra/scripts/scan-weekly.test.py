"""Run with python3 -I infra/scripts/scan-weekly.test.py."""

import runpy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

weekly = runpy.run_path(str(Path(__file__).with_name("scan-weekly.py")))["weekly"]
state = runpy.run_path(str(Path(__file__).with_name("scan-state.py")))
A, B = "a" * 40, "b" * 40
INPUT = {"commit": A, "changed": ["a.ts"], "corpus": {"a.ts": A}}
EMPTY = {"duplicates": [], "complexity": [], "survivors": []}
SITE = {"file": "a.ts", "line": 2}
REPORT = {**EMPTY, "survivors": [SITE]}
LIVE = {"enabled": True, "shadow": False}


class Weekly(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "scan.db"
        self.inputs = Mock(return_value=INPUT)
        self.scan = Mock(return_value=REPORT)

    def snapshot(self):
        with state["ledger"](self.path, dry_run=True) as db:
            return state["snapshot"](db)

    def test_only_explicit_live_flags_allow_access(self):
        for flags in ({}, {"enabled": True}, {"shadow": False},
                      {"enabled": False, "shadow": True}, {**LIVE, "enabled": False},
                      {**LIVE, "shadow": True}, {**LIVE, "enabled": 1}, {**LIVE, "shadow": 0}):
            with self.subTest(flags=flags):
                self.assertIsNone(weekly(self.path, self.inputs, self.scan, **flags))
                self.assertFalse(self.path.exists())
                self.inputs.assert_not_called()
                self.scan.assert_not_called()

    def test_overlap_skips_only_busy_project_before_inputs(self):
        def during_inputs(base):
            for dry in (False, True):
                self.assertIsNone(weekly(self.path, self.fail, self.fail, dry_run=dry, **LIVE))
            other = self.path.with_name("other.db")
            self.assertEqual(weekly(other, self.inputs, self.scan, **LIVE), REPORT)
            return INPUT

        self.assertEqual(weekly(self.path, during_inputs, self.scan, **LIVE), REPORT)
        self.assertEqual(self.scan.call_count, 2)

    def test_lock_permission_error_propagates_before_inputs(self):
        with patch("socket.socket.bind", side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                weekly(self.path, self.inputs, self.scan, **LIVE)
        self.inputs.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_empty_changes_skip_scanner(self):
        self.inputs.return_value = {**INPUT, "changed": []}
        self.assertIsNone(weekly(self.path, self.inputs, self.scan, **LIVE))
        self.scan.assert_not_called()

    def test_first_scan_returns_and_saves_findings(self):
        self.assertEqual(weekly(self.path, self.inputs, self.scan, **LIVE), REPORT)
        self.inputs.assert_called_once_with(None)
        self.scan.assert_called_once_with(INPUT)
        head, pending = self.snapshot()
        self.assertEqual(head, A)
        self.assertEqual(list(pending.values()), [(A, "survivors", SITE)])

    def test_changed_scan_uses_last_success_and_saves_zero_findings(self):
        weekly(self.path, self.inputs, self.scan, **LIVE)
        changed = {**INPUT, "commit": B, "corpus": {"a.ts": B}}
        inputs, scan = Mock(return_value=changed), Mock(return_value=EMPTY)
        self.assertEqual(weekly(self.path, inputs, scan, **LIVE), EMPTY)
        inputs.assert_called_once_with(A)
        scan.assert_called_once_with(changed)
        self.assertEqual(self.snapshot()[0], B)

    def test_retry_at_same_commit_never_repeats_scan(self):
        weekly(self.path, self.inputs, self.scan, **LIVE)
        self.assertIsNone(weekly(self.path, self.inputs, self.scan, **LIVE))
        self.scan.assert_called_once_with(INPUT)

    def test_failures_leave_cursor_and_allow_retry(self):
        weekly(self.path, self.inputs, self.scan, **LIVE)
        before = self.snapshot()
        changed = {**INPUT, "commit": B, "corpus": {"a.ts": B}}
        self.inputs.return_value = changed
        error = Mock(side_effect=RuntimeError("preview failed"))
        partials = [{k: v for k, v in REPORT.items() if k != missing} for missing in REPORT]
        for inputs, scan, failure in [
            (error, self.scan, RuntimeError),
            (self.inputs, error, RuntimeError),
            (self.inputs, Mock(return_value={**REPORT, "survivors": None}), ValueError),
            *((self.inputs, Mock(return_value=p), ValueError) for p in partials),
        ]:
            with self.subTest(scan=scan):
                with self.assertRaises(failure):
                    weekly(self.path, inputs, scan, **LIVE)
                self.assertEqual(self.snapshot(), before)
        self.assertEqual(weekly(self.path, self.inputs, self.scan, **LIVE), REPORT)
        self.assertEqual(self.snapshot()[0], B)

    def test_dry_run_leaves_absent_and_existing_ledgers_untouched(self):
        self.assertEqual(weekly(self.path, self.inputs, self.scan, dry_run=True, **LIVE), REPORT)
        self.assertEqual(list(self.path.parent.iterdir()), [])
        weekly(self.path, self.inputs, self.scan, **LIVE)
        before = self.path.read_bytes()
        self.inputs.return_value = {**INPUT, "commit": B, "corpus": {"a.ts": B}}
        self.assertEqual(weekly(self.path, self.inputs, self.scan, dry_run=True, **LIVE), REPORT)
        self.inputs.assert_called_with(A)
        self.assertEqual(self.path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
