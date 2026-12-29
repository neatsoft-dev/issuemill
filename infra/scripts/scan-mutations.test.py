"""Offline CLI tests. Install the pinned tools in docs/homelab-engine-jobs.md first."""
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("scan-mutations.py")
fixtures = runpy.run_path(str(SCRIPT.with_name("scan-inputs.test.py")))
commit = fixtures["commit"]
SOURCE = "export const active = true\n"
TEST = 'Deno.test("ok", () => {})\n'


class Mutations(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        fixtures["git"](self.repo, "init", "-qb", "main")
        self.home = Path.home()
        self.path = os.environ["PATH"]

    def preview(self, *args, stdin=""):
        return subprocess.run(
            [sys.executable, "-I", SCRIPT, self.repo, *args], cwd=self.repo,
            env={"HOME": str(self.home), "PRIVATE": "host", "PATH": self.path},
            text=True, capture_output=True, timeout=45, input=stdin,
        )

    def findings(self, *args, **kwargs):
        result = self.preview(*args, **kwargs)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)["survivors"]

    def manifest(self, *args):
        return subprocess.check_output(
            [sys.executable, "-I", SCRIPT.with_name("scan-inputs.py"), self.repo, *args], text=True)

    def test_manifest_on_stdin_equals_since_and_seed(self):
        old = "export default [\n  false,\n]\n"
        base = commit(self.repo, {"token.ts": old, "token.test.ts": TEST})
        commit(self.repo, {"token.ts": "export default [\n  false,\n  true,\n]\n",
                           "billing.ts": SOURCE, "billing.test.ts": TEST})
        with tempfile.TemporaryDirectory() as temp:
            seed = Path(temp)
            fixtures["git"](seed, "init", "-qb", "main")
            commit(seed, {"billing.ts": SOURCE})
            args = ("--since", base, "--seed", str(seed))
            expected = self.findings(*args)
            self.assertEqual(expected, [{"file": "token.ts", "line": 3}])
            self.assertEqual(self.findings("--manifest", stdin=self.manifest(*args)), expected)

    def test_manifest_refuses_since_and_seed(self):
        base = commit(self.repo, {"a.ts": SOURCE})
        manifest = self.manifest()
        for args in [("--since", base), ("--since", ""), ("--seed", str(self.repo))]:
            with self.subTest(args=args):
                result = self.preview("--manifest", *args, stdin=manifest)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertIn("--manifest excludes --since and --seed", result.stderr)

    def test_skip_before_starting_tools(self):
        base = commit(self.repo, {"token.ts": SOURCE, "token.test.ts": TEST,
                                  "billing.ts": SOURCE + "// deleted\n", "billing.test.ts": TEST})
        (self.repo / "sign-in.test.ts").symlink_to("token.test.ts")
        commit(self.repo, {"sign-in.ts": SOURCE, "tokens.ts": SOURCE, "billing.ts": SOURCE,
                           "address-handoff.ts": SOURCE, "address-handoff.test.ts": TEST})
        self.home = self.repo
        self.assertEqual(self.findings("--since", base), [])

    def test_new_and_changed_sites_keep_duplicate_line_numbers(self):
        fixtures["git"](self.repo, "config", "color.ui", "always")
        paths = ["sign-in", "reset-token", "billing/plan", "validate-address", "email/address"]
        line = "  true,\n"
        base = commit(self.repo, {"sign-in.ts": "export default [\n" + line + "  false,\n]\n"})
        files = {p + ".ts": SOURCE for p in paths}
        files["sign-in.ts"] = "export default [\n" + line * 3 + "]\n"
        commit(self.repo, {**files, **{p + ".test.ts": TEST for p in paths}})
        self.assertCountEqual(self.findings("--since", base), [
            {"file": "sign-in.ts", "line": 3}, {"file": "sign-in.ts", "line": 4},
            *({"file": p + ".ts", "line": 1} for p in paths[1:]),
        ])

    def test_committed_test_kills_mutation_without_host_permissions(self):
        commit(self.repo, {
            "other.test.ts": 'Deno.test("unrelated", () => { throw 1 })',
            "fixtures/events/active.json": "true", "private.json": "false",
            "deno.json": '{"imports":{"@std/assert":"jsr:@std/assert@1.0.14"}}',
            "token.ts": SOURCE, ".env": "private", ".hidden.ts": SOURCE, "token.test.ts": """
import { assert } from "@std/assert"
import { type } from "npm:arktype@2.2.3"
import { active } from "./token.ts"
Deno.test("active", async () => {
  assert(type("boolean").allows(active))
  assert(await Deno.readTextFile("fixtures/events/active.json") === "true")
  for (const path of ["./.env", "./.hidden.ts", "./link.ts", "./dirty.ts", "./private.json"]) {
    assert(!await Deno.stat(path).then(() => true, () => false))
  }
  assert((await Deno.permissions.query({ name: "read", path: "/tools" })).state !== "granted")
  assert(active)
  for (const name of ["read", "write", "env", "net", "run"]) {
    assert((await Deno.permissions.query({ name })).state !== "granted")
  }
})
"""})
        (self.repo / "link.ts").symlink_to("token.ts")
        commit(self.repo, {})
        (self.repo / "token.test.ts").write_text(TEST)
        (self.repo / "dirty.ts").write_text(SOURCE)
        self.assertEqual(self.findings(), [])
        self.assertEqual((self.repo / "token.ts").read_text(), SOURCE)

    def test_load_time_throw_kills_mutation_and_keeps_other_survivor(self):
        commit(self.repo, {
            "billing.ts": SOURCE, "billing.test.ts": TEST,
            "token.ts": SOURCE, "token.test.ts": 'import { active } from "./token.ts"\n'
            'if (!active) throw 1\n' + TEST,
        })
        self.assertEqual(self.findings(), [{"file": "billing.ts", "line": 1}])

    def test_no_sites_and_two_sites_on_one_line(self):
        commit(self.repo, {"billing.ts": "export {}\n", "billing.test.ts": "throw 1",
                           "token.ts": "export default [true, false]", "token.test.ts": TEST})
        self.assertEqual(self.findings(), [{"file": "token.ts", "line": 1}] * 2)

    def test_later_failure_keeps_only_finished_files(self):
        load = 'import flags from "./token.ts"\n'
        for body in ["throw 1", "const =", load + 'Deno.test("async", async () => {'
                     'if (!flags[1]) queueMicrotask(() => { throw 1 }); await Promise.resolve() })',
                     load + 'if (!flags[1]) while (true) {}\n' + TEST]:
            with self.subTest(body=body):
                commit(self.repo, {"billing.ts": SOURCE, "billing.test.ts": TEST,
                                   "token.ts": "export default [true, true]", "token.test.ts": body,
                                   "tokens.ts": SOURCE, "tokens.test.ts": TEST})
                result = self.preview()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertIn('"incomplete"', result.stderr)
                self.assertEqual(json.loads(result.stderr.splitlines()[-1]), {
                    "incomplete": True, "survivors": [{"file": "billing.ts", "line": 1}],
                    "remaining": ["token.ts", "tokens.ts"],
                })

    def test_sandbox_failure_or_invalid_stream_never_succeeds(self):
        commit(self.repo, {"billing.ts": SOURCE, "billing.test.ts": TEST,
                           "token.ts": SOURCE, "token.test.ts": TEST})
        first = b'["billing.ts",[{"file":"billing.ts","line":1}]]\n'
        last = b'["token.ts",[]]\n'
        crash = subprocess.CalledProcessError(1, "bwrap")
        run = subprocess.run
        for data, failure in [(first, subprocess.TimeoutExpired("bwrap", 120)),
                              (first, crash), (first + last, crash),
                              (first, None), (first + last[:-1], None), (first + first, None),
                              (first + b'["token.ts",[{"file":"token.ts","line":true}]]\n', None),
                              (first + last + last, None)]:
            with self.subTest(data=data, failure=failure):
                def sandbox(command, **kwargs):
                    if command[0] != "bwrap":
                        return run(command, **kwargs)
                    kwargs["stdout"].write(data)
                    if failure:
                        raise failure
                    return subprocess.CompletedProcess(command, 0)

                with patch.object(subprocess, "run", sandbox), patch.object(
                        sys, "argv", [str(SCRIPT), str(self.repo)]), self.assertRaises(SystemExit) as error:
                    runpy.run_path(str(SCRIPT), run_name="__main__")
                self.assertIn('"incomplete"', str(error.exception))
                report = json.loads(str(error.exception).splitlines()[-1])
                self.assertEqual(report["survivors"], [{"file": "billing.ts", "line": 1}])
                self.assertEqual(report["remaining"], [] if data.startswith(first + last) else ["token.ts"])

    def test_failed_baseline_is_distinct(self):
        for body in ['Deno.test("red", () => {throw 1})', "throw 1"]:
            with self.subTest(body=body):
                commit(self.repo, {"token.ts": SOURCE, "token.test.ts": body})
                result = self.preview()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Baseline failed", result.stderr)
                self.assertEqual(result.stdout, "")

    def test_empty_or_skipped_baseline_fails_closed(self):
        for body in ["export {}", 'Deno.test.ignore("skip", () => {})']:
            with self.subTest(body=body):
                commit(self.repo, {"token.ts": SOURCE, "token.test.ts": body})
                self.assertIn("Mutation preview failed", self.preview().stderr)

    def test_missing_invalid_or_inconsistent_junit_fails_closed(self):
        commit(self.repo, {"token.ts": SOURCE, "token.test.ts": TEST})
        deno = self.repo / "deno"
        self.path = str(self.repo) + os.pathsep + self.path
        empty = '<testsuites name="deno test" tests="0" failures="0" errors="0" time="0.000"/>'
        for report, code in [(None, 1), ("<testsuites", 1), (empty.replace("testsuites", "other"), 1),
                             (empty.replace("deno test", "other"), 1),
                             (empty.replace('tests="0"', 'tests="1"'), 1), (empty, 2), (empty, -9)]:
            with self.subTest(report=report, code=code):
                write = f'Path("/tmp/results.xml").write_text({report!r})' if report else ""
                stop = "os.kill(os.getpid(), 9)" if code < 0 else f"raise SystemExit({code})"
                deno.write_text(f"#!/python\nimport os\nfrom pathlib import Path\n{write}\n{stop}\n")
                deno.chmod(0o755)
                result = self.preview()
                self.assertIn("Mutation preview failed", result.stderr)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")

    def test_missing_tools_crash_invalid_output_and_timeout_fail_closed(self):
        commit(self.repo, {"token.ts": SOURCE, "token.test.ts": TEST})
        self.home = self.repo
        self.assertIn("Mutation preview failed", self.preview().stderr)
        tools = self.repo / ".local/share/issuemill/scan-preview"
        tools.mkdir(parents=True)
        (tools / "deno/remote").mkdir(parents=True)
        (tools / "deno/npm").mkdir()
        for body in ["raise SystemExit(42)", "print('broken'); raise SystemExit(0)",
                     """print('{"survivors":[{}]}'); raise SystemExit(0)"""]:
            (tools / "mutator.py").write_text(body)
            result = self.preview()
            self.assertIn("Mutation preview failed", result.stderr)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
        self.home = Path.home()
        commit(self.repo, {"token.test.ts": 'Deno.test("hang", () => {while(true){}})'})
        self.assertIn("Mutation preview failed", self.preview().stderr)

    def test_driver_has_no_host_environment_checkout_or_network(self):
        commit(self.repo, {"token.ts": SOURCE, "token.test.ts": TEST})
        self.home = self.repo
        tools = self.repo / ".local/share/issuemill/scan-preview"
        (tools / "deno/remote").mkdir(parents=True)
        (tools / "deno/npm").mkdir()
        with socket.socket(socket.AF_UNIX) as host:
            host.bind("")
            host.listen(1)
            (tools / "mutator.py").write_text(f"""
import os, socket
assert "PRIVATE" not in os.environ and "HOME" not in os.environ
assert not os.path.exists({str(self.repo)!r})
assert socket.socket(socket.AF_UNIX).connect_ex({host.getsockname()!r}) != 0
assert not os.access("/tools", os.W_OK)
print('["token.ts",[]]')
raise SystemExit(0)
""")
            self.assertEqual(self.findings(), [])


if __name__ == "__main__":
    unittest.main()
