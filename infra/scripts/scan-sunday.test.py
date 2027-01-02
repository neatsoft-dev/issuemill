"""Run with python3 -I infra/scripts/scan-sunday.test.py."""

import json
import os
import runpy
import subprocess
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

job = runpy.run_path(str(Path(__file__).with_name("scan-sunday.py")))
dispatch = job["dispatch"]
state = job["state"]
WEEK = job["week"]()


class Sunday(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = self.root / "state"
        self.calls = self.root / "calls"
        self.calls.touch()
        self.config = dict(owner="acme", codeRoot=tmp.name, projects=[], seedFolder="template")
        for name in ["one", "two"]:
            repo = self.root / name
            subprocess.run(["git", "init", "-q", repo], check=True)
            self.snapshot(repo)
            slug = "acme/" + name
            subprocess.run(["git", "remote", "add", "origin", "git@github.com:" + slug + ".git"],
                           cwd=repo, check=True)
            self.config["projects"].append(dict(repo=slug, folder=name, account="test"))
        self.failure = None
        self.expected_projects = {"one": "acme/one", "two": "acme/two"}
        self.hang = False
        self.metadata = b"acme/one\n"
        self.lookups = []
        output = subprocess.check_output

        def local_output(args, **kwargs):
            if args[0] != "gh":
                return output(args, **kwargs)
            self.lookups.append(args)
            self.assertLessEqual(kwargs["timeout"], 10)
            self.assertNotIn("DB_PASSWORD", kwargs["env"])
            if isinstance(self.metadata, Exception):
                raise self.metadata
            return self.metadata

        self.enterContext(patch.object(subprocess, "check_output", local_output))
        self.enterContext(patch.dict(dispatch.__globals__, settings=lambda: self.config,
                                    review_project=self.review, file_project=self.file,
                                    LIMITS={"scan": 2, "review": 2, "file": 2}))
        self.enterContext(patch.dict(job["weekly"], inputs_for=lambda repo, seed=None: self.inputs,
                                    scan_for=lambda repo: lambda manifest: self.scan(repo)))

    def snapshot(self, repo):
        tree = subprocess.check_output(["git", "write-tree"], cwd=repo).strip()
        subprocess.run(["git", "update-ref", "refs/remotes/origin/main", tree], cwd=repo, check=True)

    def test_only_derived_projects_pass_the_mapped_seed_checkout(self):
        repo = self.root / "one"
        (repo / ".seed").mkdir()
        (repo / ".seed/commit").write_text("c" * 40)
        subprocess.run(["git", "add", ".seed/commit"], cwd=repo, check=True)
        self.snapshot(repo)
        seed = self.root / "template"
        subprocess.run(["git", "init", "-q", seed], check=True)
        subprocess.run(["git", "remote", "add", "origin", "git@github.com:acme/seed.git"],
                       cwd=seed, check=True)

        def inputs_for(path, source=None):
            self.assertEqual(source, seed if path == repo else None)
            return self.inputs

        with patch.dict(job["weekly"], inputs_for=inputs_for):
            self.assertEqual(self.tick()[0], 0)

    def inputs(self, base):
        return dict(commit="a" * 40, corpus={"a.ts": "b" * 40}, changed=["a.ts"])

    def call(self, name, stage):
        with self.calls.open("a") as log:
            print(name, stage, file=log)
        if name == "one" and stage == self.failure:
            if self.hang:
                time.sleep(10)
            raise RuntimeError("private detail")

    def scan(self, repo):
        self.call(repo.name, "scan")
        return dict(duplicates=[], complexity=[], survivors=[dict(file="a.ts", line=2)])

    def review(self, path, repo, project, *, owner, account):
        self.assertEqual((project, owner, account), (self.expected_projects[repo.name], "acme", "test"))
        self.call(repo.name, "review")
        with state["ledger"](path) as db, db:
            db.execute("UPDATE findings SET decision = 'judged'")
            db.execute("INSERT INTO reviews VALUES (?, ?)", (WEEK, '[{"proposal":"change"}]'))

    def file(self, path, project, *, owner):
        self.call(project.split("/")[1], "file")
        state["file_issues"](path, project, lambda *_: False, lambda *_: True)

    def tick(self):
        self.calls.write_text("")
        code = dispatch(self.data)
        text = (self.data / "status.json").read_text()
        self.assertNotIn("private", text)
        return code, json.loads(text), self.calls.read_text().splitlines()

    def test_changed_then_clean_keeps_weekly_totals_without_repeating_jobs(self):
        code, status, calls = self.tick()
        self.assertEqual(code, 0)
        self.assertEqual(calls, ["one scan", "one review", "one file",
                                 "two scan", "two review", "two file"])
        self.assertEqual(status["projects"]["acme/one"], dict(
            scanned=1, findings=1, pending=0, reviewed=1, filed=1, proposals=0, retry=[]))
        code, status, calls = self.tick()
        self.assertEqual((code, calls), (0, []))
        row = status["projects"]["acme/one"]
        self.assertEqual((row["scanned"], row["reviewed"], row["filed"]), (0, 1, 1))

    def test_zero_findings_advance_without_review_or_filing(self):
        with patch.object(self, "scan", return_value=dict(duplicates=[], complexity=[], survivors=[])):
            code, status, calls = self.tick()
        row = status["projects"]["acme/one"]
        self.assertEqual((code, calls, row["scanned"], row["findings"]), (0, [], 1, 0))

    def test_failed_reservation_stays_visible_without_second_review(self):
        def reserve(path, *args, **kwargs):
            with state["ledger"](path) as db, db:
                db.execute("INSERT INTO reviews (week) VALUES (?)", (WEEK,))
            raise TimeoutError
        with patch.dict(dispatch.__globals__, review_project=reserve):
            self.assertEqual(self.tick()[0], 1)
        code, status, calls = self.tick()
        row = status["projects"]["acme/one"]
        self.assertEqual((code, calls, row["pending"], row["retry"]), (1, [], 1, ["review"]))

    def test_uncertain_send_is_pending_until_reconciled(self):
        def uncertain(path, project, **kwargs):
            def create(*args):
                raise TimeoutError
            state["file_issues"](path, project, lambda *_: False, create)
        with patch.dict(dispatch.__globals__, file_project=uncertain):
            self.assertEqual(self.tick()[0], 1)
        code, status, calls = self.tick()
        row = status["projects"]["acme/one"]
        self.assertEqual((code, calls, row["filed"], row["retry"]),
                         (1, ["one file", "two file"], 0, ["file"]))

    def test_empty_selection_starts_nothing(self):
        self.config["projects"] = []
        code, status, calls = self.tick()
        self.assertEqual((code, status["projects"], calls), (0, {}, []))

    def test_confirmed_rename_reviews_and_confirms_filing_under_canonical_name(self):
        def offline(args, **kwargs):
            if args[0] == "gitleaks":
                return subprocess.CompletedProcess(args, 0)
            self.assertEqual(args[:5], ["gh", "issue", "create", "-R", "acme/one"])
            self.call("one", "file")
            return subprocess.CompletedProcess(args, 0, "https://github.com/acme/one/issues/1")

        def file(path, project, *, owner):
            with patch.object(subprocess, "run", offline), patch.dict(
                    job["file_project"].__globals__, _history=lambda *_: (set(), set())):
                job["file_project"](path, project, owner=owner)

        self.enterContext(patch.dict(dispatch.__globals__, file_project=file))
        (self.root / "old").symlink_to("one")
        for folder in ["one", "old"]:
            with self.subTest(folder=folder), patch.dict(os.environ, DB_PASSWORD="unused"):
                self.config["projects"] = [dict(repo="acme/old", folder=folder, account="test")]
                self.data = self.root / ("state-" + folder)
                self.lookups.clear()
                code, status, calls = self.tick()
                self.assertEqual(status["retry"], [])
                self.assertEqual((code, calls), (0, ["one scan", "one review", "one file"]))
                self.assertEqual(status["projects"]["acme/old"]["filed"], 1)
                self.assertTrue((self.data / "acme+one.sqlite").is_file())
                self.assertEqual(self.lookups, [["gh", "api", "repos/acme/old", "--jq", ".full_name"]])

    def test_alias_and_current_registration_share_one_pass_and_ledger_after_reorder(self):
        current = self.config["projects"][0]
        alias = dict(current, repo="acme/old")
        for first, second in [(alias, current), (current, alias)]:
            with self.subTest(first=first):
                self.data = self.root / ("state-" + first["repo"].split("/")[1])
                self.config["projects"] = [first, second]
                code, status, calls = self.tick()
                self.assertEqual((code, calls), (0, ["one scan", "one review", "one file"]))
                self.assertEqual(list(status["projects"]), [first["repo"]])
                self.config["projects"].reverse()
                code, status, calls = self.tick()
                self.assertEqual((code, calls), (0, []))
                self.assertEqual(list(status["projects"]), [second["repo"]])
                row = status["projects"][second["repo"]]
                self.assertEqual((row["scanned"], row["reviewed"], row["filed"]), (0, 1, 1))

    def test_exact_origin_in_mapped_folder_keeps_registered_identity(self):
        (self.root / "one").rename(self.root / "mapped")
        self.config["projects"] = [dict(repo="acme/one", folder="mapped", account="test")]
        self.expected_projects["mapped"] = "acme/one"
        code, status, calls = self.tick()
        self.assertEqual((code, calls), (0, ["mapped scan", "mapped review", "one file"]))
        self.assertEqual(status["projects"]["acme/one"]["filed"], 1)
        self.assertTrue((self.data / "acme+one.sqlite").is_file())
        self.assertEqual(self.lookups, [])

    def test_unconfirmed_rename_never_starts_work(self):
        self.config["projects"] = [dict(repo="acme/old", folder="one", account="test")]
        for metadata in [b"", b"acme/old", b"acme/two", b"other/one",
                         subprocess.TimeoutExpired("gh", 10)]:
            with self.subTest(metadata=metadata):
                self.metadata = metadata
                code, status, calls = self.tick()
                self.assertEqual((code, status["retry"], calls), (1, ["checkout"], []))

    def test_seed_never_follows_a_project_rename(self):
        with self.assertRaises(ValueError):
            job["checkout"](self.root, "acme", "acme/seed", "one")
        self.assertEqual(self.lookups, [])

    def test_rename_rejects_alias_chains_escapes_and_unrelated_origins_before_lookup(self):
        (self.root / "alias").symlink_to("one")
        (self.root / "old").symlink_to("alias")
        (self.root / "same").symlink_to("one")
        nested = self.root / "nested"
        nested.mkdir()
        (nested / "old").symlink_to(self.root / "one")
        for root, folder, origin in [
            (self.root, "alias", "git@github.com:acme/one.git"),
            (self.root, "old", "git@github.com:acme/one.git"),
            (self.root, "same", "git@github.com:acme/same.git"),
            (nested, "old", "git@github.com:acme/one.git"),
            (self.root, "one", "git@github.com:other/one.git"),
            (self.root, "one", "git@github.com:acme/two.git"),
            (self.root, "one", "https://example.org/acme/one"),
        ]:
            with self.subTest(root=root, folder=folder, origin=origin):
                subprocess.run(["git", "remote", "set-url", "origin", origin],
                               cwd=self.root / "one", check=True)
                self.config["codeRoot"] = str(root)
                slug = "acme/same" if folder == "same" else "acme/old"
                self.config["projects"] = [dict(repo=slug, folder=folder, account="test")]
                code, status, calls = self.tick()
                self.assertEqual((code, status["retry"], calls), (1, ["checkout"], []))
                self.assertEqual(self.lookups, [])

    def test_bad_owner_path_symlink_or_remote_never_starts_work(self):
        first, second = self.config["projects"]
        (self.root / "link").symlink_to(self.root / "one")
        other = self.root / "foreign"
        subprocess.run(["git", "init", "-q", other], check=True)
        subprocess.run(["git", "remote", "add", "origin", "git@github.com:other/one.git"],
                       cwd=other, check=True)
        for change in [dict(repo="other/one", folder="foreign"), dict(folder="../one"),
                       dict(folder="link"),
                       dict(folder="two"), dict(account=None)]:
            with self.subTest(change=change):
                self.config["projects"] = [dict(first, **change), second]
                code, status, calls = self.tick()
                self.assertEqual(code, 1)
                self.assertEqual(status["retry"], ["checkout"])
                self.assertNotIn("acme/one", status["projects"])
                self.assertFalse(any(c.startswith("one ") for c in calls))
                self.assertEqual(status["projects"]["acme/two"]["filed"], 1)

    def test_bad_settings_are_visible_and_safe(self):
        self.config["owner"] = ""
        code, status, calls = self.tick()
        self.assertEqual((code, status["retry"], calls), (1, ["settings"], []))

    def test_overlapping_pass_cannot_enter_during_filing(self):
        def overlap(*args, **kwargs):
            with patch.dict(dispatch.__globals__, settings=lambda: None):
                self.assertEqual(dispatch(self.data), 0)
            self.file(*args, **kwargs)
        with patch.dict(dispatch.__globals__, file_project=overlap):
            code, _, calls = self.tick()
        self.assertEqual((code, calls.count("one file")), (0, 1))

    def test_failures_and_timeouts_isolate_projects_and_resume_at_pending_stage(self):
        stages = ["scan", "review", "file"]
        for self.hang in [False, True]:
            for i, self.failure in enumerate(stages):
                with self.subTest(stage=self.failure, timeout=self.hang):
                    self.data = self.root / f"{self.failure}-{self.hang}"
                    dispatch.__globals__["LIMITS"][self.failure] = 0.25
                    code, status, calls = self.tick()
                    self.assertEqual(code, 1)
                    row = status["projects"]["acme/one"]
                    self.assertEqual(row["retry"], [self.failure])
                    self.assertEqual((row["filed"], row["reviewed"]), (0, int(i == 2)))
                    self.assertEqual(status["projects"]["acme/two"]["filed"], 1)
                    self.failure = None
                    code, status, calls = self.tick()
                    self.assertEqual((code, calls), (0, ["one " + s for s in stages[i:]]))
                    self.assertEqual(status["projects"]["acme/one"]["filed"], 1)


if __name__ == "__main__":
    unittest.main()
