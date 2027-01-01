"""File one trusted project's reviewed weekly proposals. Load with runpy.run_path."""

import json
import re
import runpy
import sqlite3
import subprocess
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

review = runpy.run_path(str(Path(__file__).with_name("scan-review.py")))
_plain = review["state"]["plain_proposal"]
_key = review["state"]["proposal_key"]

_QUERY = """
query($owner:String!, $repo:String!, $after:String) {
  repository(owner:$owner, name:$repo) {
    issues(first:100, after:$after, states:[OPEN,CLOSED], filterBy:{createdBy:$owner}) {
      nodes { number author { login } title body }
      totalCount pageInfo { hasNextPage endCursor }
    }
  }
}"""
_HEADER = """<!-- agent -->
<!-- issue-origin {"v":1,"provider":"unknown","model":"unknown","effort":"unknown","actor":"issuemill","trigger":"weekly","why":"The weekly code scan found a problem."} -->"""
_ORIGIN_LABEL = "origin-review"
_ORIGIN_COLOR = "BFD4F2"
_ORIGIN_DESCRIPTION = "Filed by a daily or weekly review"


def _history(owner, repo):
    """Index owner coverage locally. Refuse partial pages or a changing issue count."""
    args = ["gh", "api", "graphql", "-f", "query=" + _QUERY,
            "-f", "owner=" + owner, "-f", "repo=" + repo]
    deadline = time.monotonic() + 180
    seen, total, cursor = set(), None, None
    markers, coverage = set(), set()
    try:
        while True:
            page = ["-f", "after=" + cursor] if cursor else []
            result = subprocess.run(args + page, capture_output=True, text=True,
                                    env=review["_scrubbed_env"](),
                                    timeout=min(30, deadline - time.monotonic()))
            if result.returncode:
                raise ValueError
            reply = json.loads(result.stdout)
            if reply.get("errors"):
                raise ValueError
            issues = reply["data"]["repository"]["issues"]
            rows, info = issues["nodes"], issues["pageInfo"]
            if total is None:
                total = issues["totalCount"]
            if (type(total) is not int or total != issues["totalCount"] or total > 20000
                    or not isinstance(rows, list) or len(rows) > 100
                    or type(info["hasNextPage"]) is not bool):
                raise ValueError
            for row in rows:
                number = row["number"]
                if type(number) is not int or number <= 0 or number in seen:
                    raise ValueError
                seen.add(number)
                login, title, body = row["author"]["login"], row["title"], row["body"]
                if not all(isinstance(s, str) for s in (login, title, body)) or not login:
                    raise ValueError
                if login != owner:
                    continue
                coverage.update((_key(title), _key(body)))
                lines = body.splitlines()
                marker = next((line for line in lines if re.fullmatch(
                    r"<!-- weekly-scan:[0-9]{4}-[0-9]{2}:[0-9]{1,2} -->", line)), None)
                if marker:
                    markers.add(marker)
                    if len(lines) == 5 and lines[2] == marker and lines[4].startswith("    "):
                        coverage.add(_key(lines[4]))
            if not info["hasNextPage"]:
                if len(seen) != total:
                    raise ValueError
                return markers, coverage
            after = info["endCursor"]
            if (not rows or len(seen) >= total or not isinstance(after, str)
                    or not after or after == cursor):
                raise ValueError
            cursor = after
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError):
        raise RuntimeError("weekly issue lookup failed or incomplete") from None


def filed_count(path, week):
    """Read confirmed sends charged to this UTC ISO week, even after a partial pass."""
    with closing(sqlite3.connect(Path(path).absolute().as_uri() + "?mode=ro", uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name = 'filings'").fetchone():
            return 0
        return db.execute("SELECT count(*) FROM filings WHERE charged_week = ? AND resolved = 1",
                          (week,)).fetchone()[0]


def file_project(path, project, *, owner, dry_run=False):
    """Return this week's confirmed total. Raise on blocked or uncertain submissions."""
    login, repo = review["_validate_project"](project).split("/")
    if login != review["_validate_owner"](owner) or repo == ".":
        raise ValueError("invalid weekly project or owner")
    path = Path(path)
    if dry_run or not path.exists():
        return 0
    history = None
    blocked = False
    label_ensured = False

    def lookup(project, marker, group):
        nonlocal history
        if history is None:
            history = _history(owner, repo)
        markers, coverage = history
        if f"<!-- {marker} -->" in markers:
            return True
        if _key(group["proposal"]) in coverage or _key(_plain(group)) in coverage:
            return review["state"]["TEXT_MATCH"]
        return False

    def create(project, marker, group, priority):
        nonlocal blocked, label_ensured
        text = _plain(group)
        title = "Weekly scan: " + text[:120]
        body = f"{_HEADER}\n<!-- {marker} -->\n\n    {text}"
        payload = title + "\n" + body
        if (not text or not re.fullmatch(r"weekly-scan:[0-9]{4}-[0-9]{2}:[0-9]{1,2}", marker)
                or len(payload.encode()) > 65536):
            blocked = True
            return False
        try:
            env = review["_scrubbed_env"]()
            env.pop("GH_TOKEN", None)
            scan = subprocess.run(
                ["gitleaks", "stdin", "--ignore-gitleaks-allow", "--no-banner"],
                input=group["proposal"] + "\n" + payload, env=env,
                text=True, capture_output=True, timeout=60,
            )
            if scan.returncode:
                blocked = True
                return False
        except (OSError, subprocess.SubprocessError, UnicodeError):
            blocked = True
            return False
        gh_env = review["_scrubbed_env"]()
        if not label_ensured:
            label_ensured = True
            try:
                subprocess.run(
                    ["gh", "label", "create", _ORIGIN_LABEL, "-R", project,
                     "--color", _ORIGIN_COLOR, "--description", _ORIGIN_DESCRIPTION],
                    text=True, capture_output=True, timeout=30, env=gh_env,
                )
            except (OSError, subprocess.SubprocessError):
                pass
        url_re = rf"https://github\.com/{re.escape(project)}/issues/[1-9][0-9]*"
        try:
            result = subprocess.run(
                ["gh", "issue", "create", "-R", project, "--label", priority,
                 "--label", _ORIGIN_LABEL, "--title", title, "--body-file", "-"],
                input=body, text=True, capture_output=True, timeout=30, env=gh_env,
            )
            if not result.returncode and re.fullmatch(url_re, result.stdout.strip()):
                return True
            if (result.returncode and re.search(r"label", result.stderr or "", re.I)
                    and not re.fullmatch(url_re, result.stdout.strip())):
                result = subprocess.run(
                    ["gh", "issue", "create", "-R", project, "--label", priority,
                     "--title", title, "--body-file", "-"],
                    input=body, text=True, capture_output=True, timeout=30, env=gh_env,
                )
                if not result.returncode and re.fullmatch(url_re, result.stdout.strip()):
                    return True
        except (OSError, subprocess.SubprocessError, UnicodeError):
            pass
        raise RuntimeError("weekly issue submission uncertain")

    with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True)) as db:
        if not db.execute("SELECT 1 FROM reviews WHERE json_array_length(groups) > 0").fetchone():
            return 0
    review["state"]["file_issues"](path, project, lookup, create)
    if blocked:
        raise RuntimeError("weekly issue failed preflight")
    return filed_count(path, datetime.now(timezone.utc).strftime("%G-%V"))
