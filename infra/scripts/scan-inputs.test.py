"""Exercise the CLI on isolated local Git histories."""
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("scan-inputs.py")


def git(repo, *args):
    return subprocess.check_output(
        ["git", "-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", *args],
        text=True, env={"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"},
    ).strip()


def commit(repo, files):
    for path, content in files.items():
        file = repo / path
        file.parent.mkdir(parents=True, exist_ok=True)
        if content is None:
            file.unlink()
        else:
            file.write_text(content)
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "fixture")
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    return git(repo, "rev-parse", "HEAD")


class Inputs(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name) / "product"
        self.seed = Path(temp.name) / "seed"
        for repo in (self.repo, self.seed):
            repo.mkdir()
            git(repo, "init", "-qb", "main")

    def scan(self, *args):
        return subprocess.run([sys.executable, "-I", SCRIPT, self.repo, *args],
                              capture_output=True, text=True, env={})

    def check(self, tip, paths, changed, *args):
        result = self.scan(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["commit"], tip)
        self.assertEqual(sorted(data["corpus"]), paths)
        self.assertEqual(data["changed"], changed)
        for path in paths:
            self.assertEqual(data["corpus"][path], git(self.repo, "rev-parse", f"{tip}:{path}"))

    def test_bad_batch_object_or_framing_fails_both_previews(self):
        commit(self.repo, {"token.ts": "export default true", "token.test.ts": "export {}"})
        output = subprocess.check_output
        for script in ["scan-preview.py", "scan-mutations.py"]:
            for defect in ["oid", "type", "delimiter", "extra"]:
                with self.subTest(script=script, defect=defect):
                    def corrupt(command, **kwargs):
                        data = output(command, **kwargs)
                        if command[-1] != "--batch":
                            return data
                        return {"oid": b"x" + data, "type": data.replace(b" blob ", b" tree "),
                                "delimiter": data[:-1], "extra": data + b"x"}[defect]

                    path = str(SCRIPT.with_name(script))
                    with patch.object(subprocess, "check_output", corrupt), patch.object(
                            sys, "argv", [path, str(self.repo)]), self.assertRaises(ValueError):
                        runpy.run_path(path)["preview"]()

    def test_first_scan_marks_all_sources_changed(self):
        tip = commit(self.repo, {"b.tsx": "view", "a.ts": "logic"})
        self.check(tip, ["a.ts", "b.tsx"], ["a.ts", "b.tsx"])

    def test_manifest_records_the_since_argument(self):
        base = commit(self.repo, {"a.ts": "same"})
        for args, since in [((), None), (("--since", base), base)]:
            with self.subTest(since=since):
                manifest = json.loads(self.scan(*args).stdout)
                self.assertEqual(manifest.get("since", "absent"), since)

    def test_unchanged_sources_stay_in_corpus(self):
        base = commit(self.repo, {"a.ts": "same"})
        tip = commit(self.repo, {"readme.md": "other"})
        self.check(tip, ["a.ts"], [], "--since", base)

    def test_added_modified_and_renamed_paths_change(self):
        base = commit(self.repo, {"old.ts": "same", "edit.ts": "before", "keep.ts": "stay"})
        tip = commit(self.repo, {
            "old.ts": None, "new.ts": "same", "edit.ts": "after", "add.ts": "",
        })
        self.check(tip, ["add.ts", "edit.ts", "keep.ts", "new.ts"],
                   ["add.ts", "edit.ts", "new.ts"], "--since", base)

    def test_deleted_paths_disappear(self):
        base = commit(self.repo, {"gone.ts": "removed"})
        tip = commit(self.repo, {"gone.ts": None})
        self.check(tip, [], [], "--since", base)

    def test_seed_exclusion_requires_matching_path_and_blob(self):
        commit(self.seed, {"shared.ts": "same", "edit.ts": "original"})
        tip = commit(self.repo, {"shared.ts": "same", "edit.ts": "own", "copy.ts": "same"})
        self.check(tip, ["copy.ts", "edit.ts"], ["copy.ts", "edit.ts"], "--seed", self.seed)

    def test_only_regular_production_typescript(self):
        excluded = ["a.d.ts", "a.test.ts", "a.spec.tsx", "a.testing.ts", "testing.ts", "a.js"]
        excluded.extend(["a-fixture.ts", "a-fixtures.tsx", "a-testing.ts", "a-test-kit.tsx"])
        dirs = ("e2e checks test tests testing _testing testdata examples fixtures sections i18n bench "
                "media docs vendor infra")
        excluded.extend(f"nested/{d}/a.ts" for d in dirs.split())
        base = commit(self.repo, dict.fromkeys(excluded, "skip"))
        (self.repo / "link.ts").symlink_to("a.js")
        git(self.repo, "update-index", "--add", "--cacheinfo", f"160000,{base},module.ts")
        (self.repo / "module.ts").mkdir()
        kept = ["contest.ts", "fake-payments.ts"]
        tip = commit(self.repo, dict.fromkeys(kept, "keep"))
        self.assertTrue(git(self.repo, "ls-tree", tip, "module.ts").startswith("160000 "))
        self.check(tip, kept, kept)

    def test_preserves_spaces_tabs_and_newlines(self):
        path = "dir name/left\tright\nend.ts"
        tip = commit(self.repo, {path: "source"})
        self.check(tip, [path], [path])

    def test_ignores_local_head_index_and_dirty_files(self):
        tip = commit(self.repo, {"a.ts": "remote"})
        commit(self.repo, {"local.ts": "local"})
        git(self.repo, "update-ref", "refs/remotes/origin/main", tip)
        (self.repo / "a.ts").write_text("edited")
        (self.repo / "other.ts").write_text("untracked")
        self.check(tip, ["a.ts"], ["a.ts"])

    def test_missing_refs_option_like_refs_and_git_errors_fail(self):
        for args in [(), ("--since", "f" * 40), ("--since=--help",), ("--since=",), ("--since", "HEAD"),
                     ("--seed", self.seed), ("--seed", self.seed / "missing")]:
            with self.subTest(args=args):
                result = self.scan(*args)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertIn("error:", result.stderr)
            if not args:
                commit(self.repo, {"a.ts": "source"})


if __name__ == "__main__":
    unittest.main()
