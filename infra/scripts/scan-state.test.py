"""Run with python3 -I infra/scripts/scan-state.test.py."""

import runpy
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

state = runpy.run_path(str(Path(__file__).with_name("scan-state.py")))
ledger, snapshot, record, decide = (state[k] for k in ("ledger", "snapshot", "record", "decide"))
A, B, C = (c * 40 for c in "abc")
LEFT = {"file": "a.ts", "start_line": 2, "end_line": 9}
RIGHT = {"file": "b.ts", "start_line": 5, "end_line": 12}
PAIR = {"left": LEFT, "right": RIGHT}
SITE = {"file": "a.ts", "line": 2}
REPORT = {"survivors": [SITE]}
EMPTY = {"duplicates": [], "complexity": [], "survivors": []}


def manifest(commit, left=A, right=B):
    return {"commit": commit, "corpus": {"a.ts": left, "b.ts": right}}


class Scan(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "scan.db"

    def test_success_including_empty_advances_commit(self):
        with ledger(self.path) as db:
            self.assertEqual(snapshot(db), (None, {}))
            record(db, None, manifest(A), EMPTY)
            self.assertEqual(snapshot(db), (A, {}))
            record(db, A, manifest(B), REPORT)
            commit, pending = snapshot(db)
            self.assertEqual(commit, B)
            self.assertEqual(list(pending.values()), [(B, "survivors", SITE)])

    def test_concurrent_retries_cannot_duplicate_or_revive(self):
        def save(_):
            with ledger(self.path) as db:
                record(db, None, manifest(A), REPORT)

        with ThreadPoolExecutor(2) as pool:
            list(pool.map(save, range(2)))
        with ledger(self.path) as db:
            key, = snapshot(db)[1]
            decide(db, key, "judged")
            decide(db, key, "judged")
            with self.assertRaises(ValueError):
                decide(db, key, "dismissed")
            record(db, None, manifest(A), REPORT)
            self.assertEqual(snapshot(db), (A, {}))

    def test_stale_base_cannot_add_work_or_rewind(self):
        with ledger(self.path) as db:
            record(db, None, manifest(A), EMPTY)
            record(db, A, manifest(C), EMPTY)
            with self.assertRaises(ValueError):
                record(db, A, manifest(B), REPORT)
            self.assertEqual(snapshot(db), (C, {}))

    def test_pair_decision_follows_both_blobs_and_ranges_in_either_order(self):
        for name, decision, blobs in [("left", "judged", (C, B)), ("right", "dismissed", (A, C))]:
            with ledger(self.path.with_name(name)) as db:
                record(db, None, manifest(A), {"duplicates": [PAIR]})
                key, = snapshot(db)[1]
                decide(db, key, decision)
                other = dict(PAIR, right=dict(RIGHT, start_line=6))
                reverse = {"left": RIGHT, "right": LEFT}
                record(db, A, manifest(B), {"duplicates": [reverse, other]})
                self.assertEqual(list(snapshot(db)[1].values()), [(B, "duplicates", other)])
                record(db, B, manifest(C, *blobs), {"duplicates": [PAIR]})
                self.assertIn((C, "duplicates", PAIR), snapshot(db)[1].values())

    def test_single_sites_distinguish_line_kind_and_blob(self):
        with ledger(self.path) as db:
            score = dict(SITE, score=31)
            second = dict(SITE, line=3)
            record(db, None, manifest(A), REPORT)
            key, = snapshot(db)[1]
            decide(db, key, "dismissed")
            record(db, A, manifest(B), {"complexity": [score], "survivors": [SITE, second]})
            self.assertCountEqual(snapshot(db)[1].values(),
                                  [(B, "complexity", score), (B, "survivors", second)])
            record(db, B, manifest(C, C), REPORT)
            self.assertIn((C, "survivors", SITE), snapshot(db)[1].values())

    def test_pending_survives_empty_scan_and_restart(self):
        with ledger(self.path) as db:
            record(db, None, manifest(A), REPORT)
            record(db, A, manifest(B), EMPTY)
        with ledger(self.path) as db:
            self.assertEqual(list(snapshot(db)[1].values()), [(A, "survivors", SITE)])

    def test_failed_second_insert_rolls_back_commit_and_first_insert(self):
        with ledger(self.path) as db:
            record(db, None, manifest(A), EMPTY)
            db.execute("""CREATE TRIGGER fail BEFORE INSERT ON findings
                          WHEN EXISTS (SELECT 1 FROM findings)
                          BEGIN SELECT RAISE(ABORT, 'full'); END""")
            with self.assertRaisesRegex(sqlite3.IntegrityError, "full"):
                record(db, A, manifest(B), {"survivors": [SITE, dict(SITE, line=3)]})
            self.assertEqual(snapshot(db), (A, {}))

    def test_dry_run_neither_creates_nor_changes_database(self):
        with ledger(self.path, dry_run=True) as db:
            record(db, None, manifest(A), REPORT)
            self.assertEqual(len(snapshot(db)[1]), 1)
        self.assertFalse(self.path.exists())
        with ledger(self.path) as db:
            record(db, None, manifest(A), REPORT)
        before = self.path.read_bytes()
        with ledger(self.path, dry_run=True) as db:
            key, = snapshot(db)[1]
            decide(db, key, "dismissed")
            record(db, A, manifest(B), EMPTY)
            self.assertEqual(snapshot(db), (B, {}))
        self.assertEqual(self.path.read_bytes(), before)

    def test_invalid_input_and_unknown_decisions_leave_pending(self):
        with ledger(self.path) as db:
            record(db, None, manifest(A), REPORT)
            key, = snapshot(db)[1]
            for data, report in [(manifest("bad"), REPORT), (manifest(B, ""), REPORT),
                                 (manifest(B), {"unknown": []}), (manifest(B), {}),
                                 (manifest(B), {"duplicates": {}}),
                                 (manifest(B), {"complexity": [dict(SITE, score=0)]}),
                                 ({"commit": B}, EMPTY),
                                 (manifest(B), {"survivors": [dict(SITE, line=0)]})]:
                with self.assertRaises(ValueError):
                    record(db, A, data, report)
            with self.assertRaises(ValueError):
                decide(db, key, "skip")
            with self.assertRaises(ValueError):
                decide(db, "missing", "judged")
            self.assertEqual(snapshot(db), (A, {key: (A, "survivors", SITE)}))

    def test_projects_have_independent_cursors_and_decisions(self):
        with ledger(self.path) as db:
            record(db, None, manifest(A), REPORT)
            key, = snapshot(db)[1]
            decide(db, key, "judged")
        with ledger(self.path.with_name("other.db")) as db:
            self.assertEqual(snapshot(db), (None, {}))
            record(db, None, manifest(B), REPORT)
            self.assertEqual(len(snapshot(db)[1]), 1)


if __name__ == "__main__":
    unittest.main()
