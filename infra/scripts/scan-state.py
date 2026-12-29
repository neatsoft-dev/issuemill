"""Local ledger for one project's offline scans. Load with runpy.run_path."""

import json
import re
import sqlite3
from contextlib import closing, contextmanager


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
