"""Run with python3 -I infra/scripts/scan-weekly.test.py. Needs Linux, git, deno and bwrap."""

import io
import json
import os
import runpy
import subprocess
import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

SCRIPT = Path(__file__).with_name("scan-weekly.py")
dispatch = runpy.run_path(str(SCRIPT))
weekly = dispatch["weekly"]
state = runpy.run_path(str(SCRIPT.with_name("scan-state.py")))
fixtures = runpy.run_path(str(SCRIPT.with_name("scan-inputs.test.py")))
commit = fixtures["commit"]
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


# Fake tools report what reached them: the corpus, the changed files, their sizes and lines.
DRYER = """
import json, sys
current, previous = json.load(sys.stdin)
site = lambda p: {"file": p, "start_line": 1, "end_line": 1}
print(json.dumps({
    "duplicates": [{"left": site(p), "right": site(p)} for p in current],
    "complexity": [{"file": p, "line": 1 + len(previous[p].splitlines()),
                    "score": 31 + len(current[p])} for p in previous],
}))
raise SystemExit(0)
"""
MUTATOR = """
import json, sys
targets, files = json.load(sys.stdin)
for name, (unit, ranges) in targets.items():
    last = len(files[name].splitlines())
    print(json.dumps([name, [{"file": name, "line": line}
                             for lo, hi in ranges or [(last, last + 1)]
                             for line in range(lo, hi)]]))
raise SystemExit(0)
"""


def pair(path):
    site = {"file": path, "start_line": 1, "end_line": 1}
    return {"left": site, "right": site}


def complex_row(path, score):
    return {"file": path, "line": 1, "score": score}


SELECTED = {
    "duplicates": [pair("a.ts"), pair("token.ts")],
    "complexity": [complex_row("a.ts", 33), complex_row("token.ts", 33)],
    "survivors": [{"file": "token.ts", "line": 1}],
}


def running(marker):
    """Return the processes whose command line holds the marker."""
    found = []
    for command in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            if marker.encode() in command.read_bytes():
                found.append(command.parent.name)
        except OSError:
            pass
    return found


class Previews(unittest.TestCase):
    """Run the real previews on real Git histories, with fake scanner tools."""

    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.temp = Path(directory.name)
        self.repo, self.seed = self.temp / "product", self.temp / "seed"
        for repo in (self.repo, self.seed):
            repo.mkdir()
            fixtures["git"](repo, "init", "-qb", "main")
        self.path = self.temp / "ledger" / "scan.db"
        self.path.parent.mkdir()
        self.tools = self.temp / ".local/share/issuemill/scan-preview"
        (self.tools / "deno/remote").mkdir(parents=True)
        (self.tools / "deno/npm").mkdir()
        self.tool("dryer", DRYER)
        self.tool("mutator", MUTATOR)
        home = patch.dict(os.environ, {"HOME": str(self.temp)})
        home.start()
        self.addCleanup(home.stop)
        self.head = commit(self.repo, {"a.ts": "a\n", "token.ts": "t\n", "token.test.ts": ""})

    def tool(self, name, source):
        (self.tools / f"{name}.py").write_text(source)

    def move(self):
        """Advance the product's origin/main with findings the selected commit lacks."""
        return commit(self.repo, {"a.ts": "moved\n", "token.ts": "t\nt\nt\n"})

    def run_weekly(self, inputs=None, seconds=60, **flags):
        return weekly(self.path, inputs or dispatch["inputs_for"](self.repo),
                      dispatch["scan_for"](self.repo, seconds=seconds), **LIVE, **flags)

    def snapshot(self):
        with state["ledger"](self.path, dry_run=True) as db:
            return state["snapshot"](db)

    def cli(self, *args):
        return subprocess.run([sys.executable, "-I", SCRIPT, self.repo, self.path, *args],
                              capture_output=True, text=True, timeout=60)

    def wait(self, ready, seconds=30):
        deadline = time.monotonic() + seconds
        while not ready():
            self.assertLess(time.monotonic(), deadline, f"no such process state in {seconds} s")
            time.sleep(0.05)

    def test_branch_moving_after_inputs_leaves_both_previews_on_the_selected_commit(self):
        def inputs(base):
            manifest = dispatch["inputs_for"](self.repo)(base)
            self.move()
            return manifest

        self.assertEqual(self.run_weekly(inputs), SELECTED)
        self.assertEqual(self.snapshot()[0], self.head)

    def test_branch_moving_between_previews_leaves_both_on_the_selected_commit(self):
        run = subprocess.run

        def moving(command, **kwargs):
            result = run(command, **kwargs)
            if any(str(part).endswith("scan-preview.py") for part in command):
                self.move()
            return result

        with patch.object(subprocess, "run", moving):
            self.assertEqual(self.run_weekly(), SELECTED)
        self.assertEqual(self.snapshot()[0], self.head)

    def test_seed_moving_after_inputs_keeps_the_selected_exclusion(self):
        commit(self.seed, {"token.ts": "t\n"})

        def inputs(base):
            manifest = dispatch["inputs_for"](self.repo, self.seed)(base)
            commit(self.seed, {"token.ts": "seed moved\n", "a.ts": "a\n"})
            return manifest

        self.assertEqual(self.run_weekly(inputs), {
            "duplicates": [pair("a.ts")], "complexity": [complex_row("a.ts", 33)], "survivors": [],
        })

    def test_ledger_head_limits_findings_to_lines_changed_since_it(self):
        self.run_weekly()
        head = commit(self.repo, {"token.ts": "new\nt\n"})
        self.assertEqual(self.run_weekly(), {
            "duplicates": [pair("a.ts"), pair("token.ts")],
            "complexity": [{"file": "token.ts", "line": 2, "score": 37}],
            "survivors": [{"file": "token.ts", "line": 1}],
        })
        self.assertEqual(self.snapshot()[0], head)

    def test_missing_tools_keep_the_cursor_and_allow_a_retry(self):
        self.run_weekly()
        before = self.snapshot()
        head = self.move()
        aside = self.tools.rename(self.temp / "aside")
        with self.assertRaisesRegex(RuntimeError, "scan-preview.py failed"):
            self.run_weekly()
        self.assertEqual(self.snapshot(), before)
        aside.rename(self.tools)
        self.assertIsNotNone(self.run_weekly())
        self.assertEqual(self.snapshot()[0], head)

    def test_hanging_preview_times_out_without_leaving_a_process(self):
        marker = f"hang-{self.temp}"
        hang = ('import os\nos.execv("/python", ["/python", "-c", '
                f'"import time; time.sleep(60)", {marker!r}])')
        for tool, fake, preview in [("dryer", DRYER, "scan-preview.py"),
                                    ("mutator", MUTATOR, "scan-mutations.py")]:
            with self.subTest(preview=preview), ThreadPoolExecutor(1) as pool:
                self.tool(tool, hang)
                future = pool.submit(self.run_weekly, seconds=10)
                self.wait(lambda: running(marker))
                with self.assertRaisesRegex(RuntimeError, f"{preview} failed: .*timed out"):
                    future.result(timeout=90)
                self.wait(lambda: not running(str(self.temp)), seconds=10)
                self.assertIsNone(self.snapshot()[0])
                self.tool(tool, fake)

    def test_mutation_preview_has_extra_time_and_forwards_skips(self):
        with patch.object(subprocess, "run", side_effect=[
            subprocess.CompletedProcess([], 0, b'{"duplicates":[],"complexity":[]}', b""),
            subprocess.CompletedProcess([], 0, b'{"survivors":[]}', b"Skipped token.test.ts\n"),
        ]) as run, patch("sys.stderr", new_callable=io.StringIO) as errors:
            self.assertEqual(dispatch["scan_for"](self.repo)(INPUT), EMPTY)
            self.assertEqual([call.kwargs["timeout"] for call in run.call_args_list], [600, 7800])
            self.assertEqual(errors.getvalue(), "Skipped token.test.ts\n")

    def test_incomplete_mutations_report_the_completed_duplicate_findings(self):
        self.move()
        commit(self.repo, {"billing.ts": "b\n", "billing.test.ts": ""})
        self.tool("mutator", MUTATOR.replace("\nraise", "\n    break\nraise"))
        with self.assertRaisesRegex(RuntimeError, "scan-mutations.py failed") as raised:
            self.run_weekly()
        lines = str(raised.exception).splitlines()
        self.assertEqual(json.loads(lines[-1]), {
            "incomplete": True,
            "duplicates": [pair("a.ts"), pair("billing.ts"), pair("token.ts")],
            "complexity": [complex_row("a.ts", 37), complex_row("billing.ts", 33),
                           complex_row("token.ts", 37)],
        })
        self.assertIn(json.dumps({"incomplete": True,
                                  "survivors": [{"file": "billing.ts", "line": 1}],
                                  "remaining": ["token.ts"]}), lines)
        self.assertIsNone(self.snapshot()[0])

    def test_malformed_preview_output_fails_and_keeps_the_cursor(self):
        run = subprocess.run
        for preview, output, code in [
            ("scan-preview.py", '{"duplicates": []}', 0),
            ("scan-preview.py", '{"duplicates": [], "complex": []}', 0),
            ("scan-preview.py", '{"duplicates": [], "complexity": [], "survivors": []}', 0),
            ("scan-preview.py", '[]', 0),
            ("scan-preview.py", '{"duplicates": [', 0),
            ("scan-mutations.py", '{}', 0),
            ("scan-mutations.py", '{"survivor": []}', 0),
            ("scan-mutations.py", 'null', 0),
            ("scan-mutations.py", '{"survivors": [', 0),
            ("scan-mutations.py", '{"survivors": []}', 1),
        ]:
            def fake(command, **kwargs):
                if any(str(part).endswith(preview) for part in command):
                    script = f"print({output!r})\nraise SystemExit({code})"
                    command = [sys.executable, "-I", "-c", script]
                return run(command, **kwargs)

            with self.subTest(preview=preview, output=output), patch.object(subprocess, "run", fake):
                with self.assertRaisesRegex(RuntimeError, f"{preview} failed"):
                    self.run_weekly()
                self.assertIsNone(self.snapshot()[0])

    def test_complete_previews_return_findings_or_none_and_advance(self):
        self.assertEqual(self.run_weekly(), SELECTED)
        self.assertEqual(self.snapshot()[0], self.head)
        head = self.move()
        self.tool("dryer", "print('{\"duplicates\": [], \"complexity\": []}')\nraise SystemExit(0)")
        self.tool("mutator", "print('[\"token.ts\", []]')\nraise SystemExit(0)")
        self.assertEqual(self.run_weekly(), EMPTY)
        self.assertEqual(self.snapshot()[0], head)

    def test_command_line_prints_findings_without_creating_a_ledger(self):
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), SELECTED)
        self.assertEqual(list(self.path.parent.iterdir()), [])
        commit(self.seed, {"token.ts": "t\n"})
        result = self.cli("--seed", self.seed)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["duplicates"], [pair("a.ts")])

    def test_command_line_leaves_an_existing_ledger_unchanged(self):
        self.run_weekly()
        before = self.path.read_bytes()
        commit(self.repo, {"token.ts": "t\nnew\n"})
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["survivors"], [{"file": "token.ts", "line": 2}])
        self.assertEqual(self.path.read_bytes(), before)

    def test_command_line_prints_null_when_nothing_changed(self):
        self.run_weekly()
        result = self.cli()
        self.assertEqual((result.returncode, result.stdout), (0, "null\n"), result.stderr)

    def test_command_line_failure_prints_only_to_stderr(self):
        self.tools.rename(self.temp / "aside")
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("scan-preview.py failed", result.stderr)
        self.assertEqual(json.loads(result.stderr.splitlines()[-1]), {"incomplete": True})
        fixtures["git"](self.repo, "update-ref", "-d", "refs/remotes/origin/main")
        result = self.cli()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("scan-inputs.py: error:", result.stderr)


if __name__ == "__main__":
    unittest.main()
