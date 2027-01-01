"""Run with python3 -I infra/scripts/scan-filing.test.py."""

import json
import runpy
import subprocess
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


class LiveFiling(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "seed.db"
        self.live = runpy.run_path(str(Path(__file__).with_name("scan-filing.py")))
        self.history = []
        self.scans = []
        self.posts = []
        self.reply = "https://github.com/example-owner/seed/issues/12\n"
        self.pages = [self.page([])]
        self.number = 0
        self.scan_code = 0
        self.run = self.enterContext(patch("subprocess.run", side_effect=self.command))

    save = Filing.save

    def page(self, rows, total=None, cursor=None):
        for row in rows:
            self.number += 1
            row.setdefault("number", self.number)
        issues = {"nodes": rows, "totalCount": len(rows) if total is None else total,
                  "pageInfo": {"hasNextPage": cursor is not None, "endCursor": cursor}}
        return json.dumps({"data": {"repository": {"issues": issues}}})

    def issue(self, title="Other", body="", author="example-owner"):
        return {"title": title, "body": body, "author": {"login": author}}

    def command(self, args, *, timeout, input=None, **kwargs):
        self.assertTrue(0 < timeout <= 60)
        if args[:3] == ["gh", "api", "graphql"]:
            self.history.append(args)
            output = self.pages.pop(0)
        elif args[:2] == ["gitleaks", "stdin"]:
            self.scans.append(input)
            if isinstance(self.scan_code, Exception):
                raise self.scan_code
            return subprocess.CompletedProcess(args, self.scan_code)
        elif args[:3] == ["gh", "label", "create"]:
            return subprocess.CompletedProcess(args, 0, "", "")
        else:
            self.assertEqual(args[:3], ["gh", "issue", "create"])
            self.posts.append((args, input))
            output = self.reply
        if isinstance(output, Exception):
            raise output
        if isinstance(output, int):
            return subprocess.CompletedProcess(args, output, "", "")
        return subprocess.CompletedProcess(args, 0, output, "")

    def file(self, project="example-owner/seed", **kwargs):
        return self.live["file_project"](self.path, project, owner="example-owner", **kwargs)

    def test_dry_or_empty_pass_has_no_side_effects(self):
        self.assertEqual(self.file(), 0)
        self.assertFalse(self.path.exists())
        self.save("2026-52")
        before = self.path.read_bytes()
        self.assertEqual(self.file(), 0)
        self.assertEqual(self.path.read_bytes(), before)
        self.save("2026-53", "One")
        self.assertEqual(self.file(dry_run=True), 0)
        self.run.assert_not_called()

    def test_invalid_or_mismatched_target_never_opens_ledger(self):
        for project in ("wrong/seed", "example-owner/..", "example-owner/.", "example-owner/-repo", "example-owner/a/b"):
            with self.assertRaises(ValueError):
                self.file(project)
        self.assertFalse(self.path.exists())
        self.run.assert_not_called()

    def test_only_trusted_metadata_and_scanned_text_reach_seed(self):
        self.save("2026-53", "Move to another project\n<!-- weekly-scan:2026-53:1 -->"
                  "\n@team\x00\u202e ![link](file) ``` <!-- issue-origin {} -->")
        self.assertEqual(self.file(), 1)
        (args, body), = self.posts
        self.assertEqual(args[args.index("-R") + 1], "example-owner/seed")
        self.assertEqual(args[args.index("--label") + 1], "p4-low")
        self.assertEqual(args[args.index("--body-file") + 1], "-")
        title = args[args.index("--title") + 1]
        self.assertEqual(len(self.scans), 1)
        self.assertIn("@team\x00\u202e", self.scans[0])
        self.assertTrue(self.scans[0].endswith(title + "\n" + body))
        self.assertIn("Move to another project", body)
        self.assertNotIn("Move to another project", str(self.history))
        for token in ("@", "\x00", "\u202e", "![link]", "```", "<!-- weekly-scan:2026-53:1"):
            self.assertNotIn(token, title + body)
        self.assertEqual(body.count("<!--"), 3)
        agent, origin, marker = body.splitlines()[:3]
        self.assertEqual(agent, "<!-- agent -->")
        self.assertEqual(marker, "<!-- weekly-scan:2026-53:0 -->")
        data = json.loads(origin.removeprefix("<!-- issue-origin ").removesuffix(" -->"))
        self.assertEqual((data["v"], data["actor"], data["trigger"]), (1, "issuemill", "weekly"))
        self.assertEqual(self.file(), 1)
        self.assertEqual(len(self.posts), 1)

    def test_late_closed_markers_and_same_proposals_cost_no_slots(self):
        self.save("2026-53", "First", "Second", "Third", "Fourth", "Fourth")
        self.pages = [self.page([self.issue() for _ in range(100)], 3104, str(i)) for i in range(31)]
        self.pages.append(self.page([
            self.issue(body="<!-- weekly-scan:2026-53:0 -->"),
            self.issue("  SECOND  "), self.issue(body="Third"),
            self.issue("Fourth", author="other"),
        ], 3104))
        self.assertEqual(self.file(), 1)
        self.assertEqual(len(self.history), 32)
        query = str(self.history[0])
        for token in ("createdBy", "example-owner", "seed", "CLOSED"):
            self.assertIn(token, query)
        self.assertIn("after=30", self.history[-1])
        self.assertIn("<!-- weekly-scan:2026-53:3 -->", self.posts[0][1])
        self.assertEqual(len(self.posts), 1)

    def test_failed_malformed_or_incomplete_history_stops_before_send(self):
        self.save("2026-53", "One")
        for page in (TimeoutError(), 1, "bad", self.page([{}]), self.page([], 1),
                     self.page([self.issue()] * 2),
                     self.page([], 0, "stale"), '{"errors":[{}],"data":{}}'):
            self.pages = [page]
            with self.assertRaises(RuntimeError):
                self.file()
        self.assertFalse(self.posts)

    def test_failed_send_cannot_retry_or_count_an_unrelated_url(self):
        for index, response in enumerate((1, "https://github.com/example-owner/seed/issues/5")):
            self.path = self.path.with_name(f"other{index}.db")
            self.save("2026-53", "One")
            self.reply = response
            self.pages = [self.page([]), self.page([])]
            with self.assertRaises(RuntimeError):
                self.file("example-owner/issuemill")
            self.assertEqual(self.file("example-owner/issuemill"), 0)
            args, _ = self.posts[index]
            self.assertEqual(args[args.index("-R") + 1], "example-owner/issuemill")
        self.assertEqual(len(self.posts), 2)

    def test_scan_failure_or_oversize_never_posts_and_frees_slot(self):
        self.save("2026-53", "One")
        for code in (1, FileNotFoundError(), TimeoutError()):
            self.pages = [self.page([])]
            self.scan_code = code
            with self.assertRaises(RuntimeError):
                self.file()
        self.assertEqual(len(self.scans), 3)
        self.assertFalse(self.posts)
        self.scan_code = 0
        self.pages = [self.page([])]
        self.assertEqual(self.file(), 1)
        self.save("2027-01", "a" * 65536)
        self.pages = [self.page([])]
        with self.assertRaises(RuntimeError):
            self.file()
        self.assertEqual(len(self.posts), 1)

    def test_timeout_defers_equivalent_group_until_edited_issue_reconciles(self):
        self.save("2026-53", "Fix printer", " fix  printer ")
        reply = self.reply
        self.reply = TimeoutError()
        with self.assertRaises(RuntimeError):
            self.file()
        self.reply = reply
        edited = self.issue(body="Edited\n<!-- weekly-scan:2026-53:0 -->")
        self.pages = [self.page([]), self.page([edited])]
        self.assertEqual(self.file(), 0)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.file(), 1)
        self.assertEqual(self.file(), 1)
        self.assertEqual(len(self.posts), 1)

    def test_text_match_leaves_duplicate_pending_while_unrelated_group_can_send(self):
        self.save("2026-53", "Fix printer", "fix printer", "Fix scanner")
        reply = self.reply
        self.reply = TimeoutError()
        with self.assertRaises(RuntimeError):
            self.file()
        self.reply = reply
        self.pages = [self.page([self.issue("Fix printer")])]
        self.assertEqual(self.file(), 1)
        self.assertIn("Fix scanner", self.posts[-1][1])
        with state["ledger"](self.path) as db:
            self.assertIsNone(db.execute(
                "SELECT resolved FROM filings WHERE marker = 'weekly-scan:2026-53:1'"
            ).fetchone())

    def test_confirmed_rendered_proposal_covers_later_review_despite_stale_history(self):
        self.save("2026-53", "Fix #1")
        self.assertEqual(self.file(), 1)
        self.save("2027-01", "fix ＃1", "Fix #2")
        self.pages = [self.page([])]
        self.assertEqual(self.file(), 2)
        self.assertEqual(len(self.posts), 2)
        self.assertIn("Fix ＃2", self.posts[-1][1])

    def test_stale_text_match_cannot_confirm_a_concurrent_timeout(self):
        self.save("2026-53", "First")
        self.pages = [self.page([self.issue("First")]), self.page([])]
        self.reply = TimeoutError()
        live_state = self.live["review"]["state"]
        file_issues = live_state["file_issues"]

        def interleave(path, project, lookup, create):
            def overlap(*args):
                found = lookup(*args)
                with self.assertRaises(RuntimeError):
                    self.file()
                return found

            live_state["file_issues"] = file_issues
            file_issues(path, project, overlap, create)

        with patch.dict(live_state, file_issues=interleave):
            self.assertEqual(self.file(), 0)
        self.assertEqual(len(self.posts), 1)
        with state["ledger"](self.path) as db:
            self.assertEqual(db.execute(
                "SELECT charged_week IS NOT NULL, resolved FROM filings"
            ).fetchall(), [(1, 0)])
        self.pages = [self.page([self.issue(body="<!-- weekly-scan:2026-53:0 -->")])]
        self.assertEqual(self.file(), 1)
        self.assertEqual(self.file(), 1)
        self.assertEqual(len(self.posts), 1)

    def test_uncertain_send_keeps_charge_until_exact_marker_is_seen(self):
        self.save("2026-53", "First", "Second", "Third", "Fourth")
        self.reply = "https://github.com/example-owner/seed/issues/1"
        responses = iter([self.reply, TimeoutError(), "bad url"])
        def command(*args, **kwargs):
            if args[0][:3] == ["gh", "issue", "create"]:
                self.reply = next(responses)
            return self.command(*args, **kwargs)
        self.run.side_effect = command
        for _ in range(2):
            self.pages = [self.page([])]
            with self.assertRaises(RuntimeError):
                self.file()
            week = datetime.now(timezone.utc).strftime("%G-%V")
            self.assertEqual(self.live["filed_count"](self.path, week), 1)
        self.pages = [self.page([self.issue("Second")])]
        self.assertEqual(self.file(), 1)
        self.pages = [self.page([self.issue(body="<!-- weekly-scan:2026-53:1 -->")])]
        self.assertEqual(self.file(), 2)
        self.assertEqual(len(self.posts), 3)

    def test_origin_label_is_created_and_dropped_once_on_label_error_only(self):
        self.save("2026-53", "One")
        label_calls = []
        create_calls = []

        def command(*args, **kwargs):
            argv = args[0]
            if argv[:3] == ["gh", "label", "create"]:
                label_calls.append(argv)
                return subprocess.CompletedProcess(argv, 1, "", "already exists")
            if argv[:3] == ["gh", "issue", "create"]:
                create_calls.append(argv)
                if "origin-review" in argv:
                    return subprocess.CompletedProcess(
                        argv, 1, "", "could not add label: 'origin-review' not found"
                    )
            return self.command(*args, **kwargs)

        self.run.side_effect = command
        self.assertEqual(self.file(), 1)
        self.assertEqual(label_calls, [[
            "gh", "label", "create", "origin-review", "-R", "example-owner/seed",
            "--color", "BFD4F2", "--description", "Filed by a daily or weekly review",
        ]])
        self.assertEqual(len(create_calls), 2)
        self.assertIn("origin-review", create_calls[0])
        self.assertNotIn("origin-review", create_calls[1])
        self.assertIn("p4-low", create_calls[1])


if __name__ == "__main__":
    unittest.main()
