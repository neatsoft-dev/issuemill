"""Local ledger for one project's offline scans. Load with runpy.run_path."""

import hashlib
import json
import re
import sqlite3
import subprocess
import sys
from contextlib import closing, contextmanager
from datetime import datetime, timezone


@contextmanager
def ledger(path, *, dry_run=False):
    """Open a project Path. Dry runs operate on a private in-memory snapshot."""
    with closing(sqlite3.connect(":memory:" if dry_run else path)) as db:
        if dry_run and path.exists():
            with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True)) as src:
                src.backup(db)
        db.execute("CREATE TABLE IF NOT EXISTS cursor (singleton INTEGER PRIMARY KEY, head TEXT)")
        db.execute("""CREATE TABLE IF NOT EXISTS findings (
                      identity TEXT PRIMARY KEY, revision TEXT, kind TEXT, payload TEXT,
                      decision TEXT)""")
        db.execute("CREATE TABLE IF NOT EXISTS reviews (week TEXT PRIMARY KEY, groups TEXT)")
        yield db


def snapshot(db):
    """Read the cursor and outstanding evidence together, including its original revision."""
    with db:
        db.execute("BEGIN")
        head, = db.execute("SELECT max(head) FROM cursor").fetchone()
        rows = db.execute("""SELECT identity, revision, kind, payload FROM findings
                             WHERE decision IS NULL""")
        return head, {key: (rev, kind, json.loads(payload)) for key, rev, kind, payload in rows}


def _oid(value):
    if not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", value):
        raise ValueError("expected full Git object ID")
    return value


def _identity(kind, row, corpus):
    """Key a finding by its source locations and contents, independent of pair order."""
    def location(site):
        path = site["file"]
        if kind == "duplicates":
            start, end = site["start_line"], site["end_line"]
        else:
            start = end = site["line"]
        if not path or type(start) != int or type(end) != int or not 1 <= start <= end:
            raise ValueError("invalid source location")
        return path, _oid(corpus[path]), start, end

    if kind == "duplicates":
        sites = sorted([location(row["left"]), location(row["right"])])
    else:
        if kind == "complexity" and (type(row["score"]) != int or row["score"] <= 30):
            raise ValueError("invalid complexity score")
        sites = [location(row)]
    return json.dumps([kind, sites])


def record(db, base, manifest, report):
    """Save one successful scan, comparing its input base under the writer lock."""
    head = _oid(manifest["commit"])
    if not isinstance(manifest.get("corpus"), dict):
        raise ValueError("missing scan corpus")
    if not report or report.keys() - {"duplicates", "complexity", "survivors"}:
        raise ValueError("invalid scan report")
    with db:
        db.execute("BEGIN IMMEDIATE")
        current, = db.execute("SELECT max(head) FROM cursor").fetchone()
        if current != base and current != head:
            raise ValueError("stale scan base")
        db.execute("INSERT OR REPLACE INTO cursor VALUES (1, ?)", (head,))
        for kind, rows in report.items():
            if not isinstance(rows, list):
                raise ValueError("expected a list of findings")
            for row in rows:
                key = _identity(kind, row, manifest["corpus"])
                db.execute("""INSERT INTO findings (identity, revision, kind, payload)
                              VALUES (?, ?, ?, ?) ON CONFLICT(identity) DO NOTHING""",
                           (key, head, kind, json.dumps(row, allow_nan=False)))


def decide(db, key, decision):
    """A retry can repeat a decision, but cannot overwrite another reviewer's choice."""
    if decision not in ("judged", "dismissed"):
        raise ValueError("unknown decision")
    with db:
        result = db.execute("""UPDATE findings SET decision = ? WHERE identity = ?
                               AND (decision IS NULL OR decision = ?)""", (decision, key, decision))
        if not result.rowcount:
            raise ValueError("unknown finding or conflicting decision")


def _source(repo, revision, site, kind):
    """Read only a bounded, committed blob, without fetching missing objects."""
    obj = _oid(revision) + ":" + site["file"]
    git = ["git", "--no-lazy-fetch", "--no-replace-objects", "cat-file"]
    size = subprocess.check_output([*git, "-s", obj], cwd=repo, timeout=5)
    if int(size) > 1024 * 1024:
        raise ValueError("source blob too large")
    source = subprocess.check_output([*git, "blob", obj], cwd=repo, timeout=5)
    lines = source.decode().split("\n")
    if lines[-1] == "":
        lines.pop()
    start = site["start_line"] if "start_line" in site else site["line"]
    end = site.get("end_line", start)
    if end > len(lines):
        raise ValueError("missing source lines")
    if kind == "complexity":
        end = start + 39
    return "\n".join(lines[start - 1:end])


def _decisions(reply, keys):
    """Require an exact partition of the submitted identities before accepting any decision."""
    if not isinstance(reply, dict) or reply.keys() != {"dismissed", "groups"}:
        raise ValueError("invalid review")
    dismissed, groups = reply["dismissed"], reply["groups"]
    if not isinstance(dismissed, list) or not isinstance(groups, list):
        raise ValueError("invalid review lists")
    members = dismissed.copy()
    for group in groups:
        if (not isinstance(group, dict) or group.keys() != {"members", "proposal"}
                or not isinstance(group["members"], list) or not group["members"]
                or not isinstance(group["proposal"], str) or not group["proposal"].strip()):
            raise ValueError("invalid proposal")
        members.extend(group["members"])
    if (len(members) != len(keys) or not all(isinstance(key, str) for key in members)
            or set(members) != keys):
        raise ValueError("expected each identity exactly once")
    encoded = json.dumps(groups)
    if len(encoded) > 65536:
        raise ValueError("proposals too large")
    return set(dismissed), encoded


def review(path, repo, search, run, *, seconds, dry_run=False):
    """Spend at most one read-only review per project and UTC ISO week."""
    if dry_run or seconds == 0:
        return
    if type(seconds) != int or seconds < 1:
        raise ValueError("expected a positive whole number of seconds")
    with ledger(path) as db:
        with db:
            db.execute("BEGIN IMMEDIATE")
            week = datetime.now(timezone.utc).strftime("%G-%V")
            rows = db.execute("""SELECT identity, revision, kind,
                                   CASE WHEN length(payload) <= 262144 THEN payload END
                                 FROM findings
                                 WHERE decision IS NULL ORDER BY rowid LIMIT 20""").fetchall()
            if not rows or not db.execute(
                    "INSERT OR IGNORE INTO reviews (week) VALUES (?)", (week,)).rowcount:
                return

            # Queue this window behind existing work, ahead of future arrivals, even on failure.
            db.executemany("""UPDATE findings SET rowid = (SELECT max(rowid) + 1 FROM findings)
                              WHERE identity = ?""", [(row[0],) for row in rows])

        evidence = {}
        remaining = 256 * 1024
        failure = None
        for key, revision, kind, payload in rows:
            try:
                if payload is None:
                    raise ValueError("finding payload too large")
                row = json.loads(payload)
                sites = [row["left"], row["right"]] if kind == "duplicates" else [row]
                sources = [_source(repo, revision, site, kind) for site in sites]
                item = (revision, kind, row, sources)
                size = len(json.dumps({key: item}))
                if size > remaining:
                    raise ValueError("review evidence too large")
            except (OSError, subprocess.SubprocessError, ValueError) as error:
                print(f"Deferred {key}: {error}", file=sys.stderr)
                failure = error
                continue
            evidence[key] = item
            remaining -= size
        if not evidence:
            raise failure
        keys = set(evidence)
        matches = search(evidence)
        if not isinstance(matches, str) or len(matches) > 16384:
            raise ValueError("invalid issue search result")
        reply = run(evidence, matches, seconds)
        dismissed, groups = _decisions(reply, keys)
        with db:
            for key in keys:
                decision = "dismissed" if key in dismissed else "judged"
                if not db.execute("""UPDATE findings SET decision = ?
                                     WHERE identity = ? AND decision IS NULL""",
                                  (decision, key)).rowcount:
                    raise ValueError("finding already decided")
            db.execute("UPDATE reviews SET groups = ? WHERE week = ?", (groups, week))


def proposal_key(text):
    return hashlib.sha256(" ".join(text.split()).casefold().encode()).digest()


def plain_proposal(group):
    """Keep the proposal on one indented line. Neutralize markup and mentions in the title too."""
    text = " ".join(group["proposal"].split())
    return "".join(chr(ord(c) + 0xfee0) if c in "@<>[]`#!" else c for c in text if c.isprintable())


TEXT_MATCH = object()


def file_issues(path, project, lookup, create, *, dry_run=False):
    """File reviewed groups through trusted engine callbacks, oldest first."""
    if dry_run:
        return
    with ledger(path) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS filings (
                      marker TEXT PRIMARY KEY, charged_week TEXT, resolved INTEGER NOT NULL)""")
        # A completed review is immutable. Its week and array offset identify the
        # group within this project even when a later week pays for the issue.
        pending = db.execute("""
            SELECT 'weekly-scan:' || r.week || ':' || g.key AS identity, g.value
            FROM reviews r, json_each(r.groups) g
            LEFT JOIN filings f ON f.marker = identity
            WHERE f.resolved IS NOT 1
            ORDER BY r.week, g.key LIMIT 20""").fetchall()
        for marker, raw in pending:
            group = json.loads(raw)
            found = lookup(project, marker, group)
            if type(found) != bool and found is not TEXT_MATCH:
                raise ValueError("expected a definitive issue lookup")
            with db:
                db.execute("BEGIN IMMEDIATE")
                # Compare immutable proposals under the same lock as the reservation.
                if db.execute("SELECT 1 FROM filings WHERE marker = ?", (marker,)).fetchone():
                    # A reservation may have appeared during lookup. Only its marker confirms it.
                    if found is not True:
                        continue
                else:
                    charged = db.execute("""
                        SELECT f.resolved, g.value FROM reviews r, json_each(r.groups) g
                        JOIN filings f ON f.marker = 'weekly-scan:' || r.week || ':' || g.key
                        WHERE f.charged_week IS NOT NULL""")
                    key = proposal_key(plain_proposal(group))
                    matches = {resolved for resolved, saved in charged
                               if proposal_key(plain_proposal(json.loads(saved))) == key}
                    if 0 in matches:
                        continue
                    found = found or 1 in matches
                if found:
                    db.execute("""INSERT INTO filings VALUES (?, NULL, 1)
                                  ON CONFLICT(marker) DO UPDATE SET resolved = 1""", (marker,))
                    continue
                week = datetime.now(timezone.utc).strftime("%G-%V")
                # Commit the charge before sending. Even a stale negative lookup
                # cannot supersede a previous or concurrent attempt.
                if not db.execute("""INSERT OR IGNORE INTO filings
                                     SELECT ?, ?, 0 WHERE
                                     (SELECT count(*) FROM filings WHERE charged_week = ?) < 3""",
                                  (marker, week, week)).rowcount:
                    continue

            sent = create(project, marker, group, "p4-low")
            with db:
                if sent is True:
                    db.execute("UPDATE filings SET resolved = 1 WHERE marker = ?", (marker,))
                elif sent is False:
                    db.execute("DELETE FROM filings WHERE marker = ? AND resolved = 0", (marker,))
                else:
                    raise ValueError("unknown issue creation outcome")
