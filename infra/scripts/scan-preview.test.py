"""CLI tests require the offline tools described in docs/homelab-engine-jobs.md."""
import json
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("scan-preview.py")
fixtures = runpy.run_path(str(SCRIPT.with_name("scan-inputs.test.py")))
commit = fixtures["commit"]
COPY = """function copy(value: number) {
  const next = value + 1
  if (next > 5) return next * 2
  return next - 1
}
"""
EMPTY = {"duplicates": [], "complexity": []}


class Preview(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        fixtures["git"](self.repo, "init", "-qb", "main")
        self.home = Path.home()

    def preview(self, *args, stdin="host stdin"):
        return subprocess.run(
            [sys.executable, "-I", SCRIPT, self.repo, *args], cwd=self.repo,
            env={"HOME": str(self.home), "PRIVATE": "host"}, text=True,
            capture_output=True, input=stdin,
        )

    def findings(self, *args, **kwargs):
        result = self.preview(*args, **kwargs)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def manifest(self, *args):
        return subprocess.check_output(
            [sys.executable, "-I", SCRIPT.with_name("scan-inputs.py"), self.repo, *args], text=True)

    def test_manifest_on_stdin_equals_since_and_seed(self):
        base = commit(self.repo, {"a.ts": COPY, "shared.ts": COPY})
        commit(self.repo, {"a.ts": COPY + "// changed", "b.ts": COPY})
        with tempfile.TemporaryDirectory() as temp:
            seed = Path(temp)
            fixtures["git"](seed, "init", "-qb", "main")
            commit(seed, {"shared.ts": COPY})
            args = ("--since", base, "--seed", str(seed))
            expected = self.findings(*args)
            self.assertEqual(len(expected["duplicates"]), 1)
            self.assertEqual(self.findings("--manifest", stdin=self.manifest(*args)), expected)

    def test_manifest_refuses_since_and_seed(self):
        base = commit(self.repo, {"a.ts": COPY})
        manifest = self.manifest()
        for args in [("--since", base), ("--since", ""), ("--seed", str(self.repo))]:
            with self.subTest(args=args):
                result = self.preview("--manifest", *args, stdin=manifest)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertIn("--manifest excludes --since and --seed", result.stderr)

    def test_only_pairs_touching_changes_once_including_dirty_odd_paths(self):
        paths = ["-a\n.ts", "b.ts", "c.ts", "d.ts"]
        base = commit(self.repo, {p: COPY for p in paths})
        commit(self.repo, {p: COPY + "// changed" for p in paths[::2]})
        (self.repo / paths[0]).write_text("")
        pairs = self.findings("--since", base)["duplicates"]
        self.assertCountEqual(
            [(row["left"]["file"], row["right"]["file"]) for row in pairs],
            [(paths[i], paths[j]) for i, j in [(0, 1), (0, 2), (0, 3), (1, 2), (2, 3)]],
        )

    def test_only_changed_functions_over_thirty_with_separate_nested_scores(self):
        decisions = "if (x) x++; " * 29
        old = f"function old() {{ {decisions}if (x) x++; }}\n"
        base = commit(self.repo, {"ui.tsx": old})
        commit(self.repo, {
            "ui.tsx": f"const view = () => {{ {decisions}\n"
                      f"  const inner = () => {{ {decisions}if (x) return <div/> }}\n}}\n" + old,
            "new.ts": old,
        })
        self.assertCountEqual(self.findings("--since", base)["complexity"], [
            {"file": "ui.tsx", "line": 2, "score": 31},
            {"file": "new.ts", "line": 1, "score": 31},
        ])

    def test_empty_success_and_invalid_inputs(self):
        commit(self.repo, {"a.ts": COPY})
        self.assertEqual(self.findings(), EMPTY)
        self.assertNotEqual(self.preview("--since", "invalid").returncode, 0)
        (self.repo / "a.ts").write_bytes(b"\xff")
        commit(self.repo, {})
        self.assertNotEqual(self.preview().returncode, 0)

    def test_no_changes_skip_scanner_and_crash_fails(self):
        base = commit(self.repo, {"a.ts": COPY})
        self.home = self.repo
        tools = self.home / ".local/share/issuemill/scan-preview"
        tools.mkdir(parents=True)
        (tools / "dryer.py").write_text("raise SystemExit(42)")
        self.assertEqual(self.findings("--since", base), EMPTY)
        self.assertNotEqual(self.preview().returncode, 0)

    def test_scanner_sees_no_host_environment_checkout_stdin_or_network(self):
        commit(self.repo, {"a.ts": COPY})
        self.home = self.repo
        tools = self.home / ".local/share/issuemill/scan-preview"
        tools.mkdir(parents=True)
        with socket.socket(socket.AF_UNIX) as host:
            host.bind("")
            host.listen(1)
            (tools / "dryer.py").write_text(f"""
import os, socket, sys
assert "PRIVATE" not in os.environ and "HOME" not in os.environ
assert os.getcwd() == "/" and not os.path.exists({str(self.repo)!r})
assert not os.path.exists("/proc") and not os.path.exists("/etc")
assert "host stdin" not in sys.stdin.read()
assert socket.socket(socket.AF_UNIX).connect_ex({host.getsockname()!r}) != 0
print('"isolated"')
raise SystemExit(0)
""")
            self.assertEqual(self.findings(), "isolated")


if __name__ == "__main__":
    unittest.main()
