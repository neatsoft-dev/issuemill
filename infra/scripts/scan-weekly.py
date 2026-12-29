"""Dispatch one project's offline scan. Load with runpy.run_path on Linux."""

import errno
import runpy
import socket
from hashlib import sha256
from pathlib import Path

state = runpy.run_path(str(Path(__file__).with_name("scan-state.py")))


def weekly(path, inputs, scan, *, enabled=False, shadow=True, dry_run=False):
    """Return the combined report, or None when no scan should run."""
    if enabled is not True or shadow is not False:
        return None

    # An abstract Unix socket locks even an absent ledger without writing a lock file.
    with socket.socket(socket.AF_UNIX) as lock:
        try:
            lock.bind(b"\0issuemill-scan-" + sha256(bytes(path.resolve())).digest())
        except OSError as error:
            if error.errno == errno.EADDRINUSE:
                return None
            raise

        with state["ledger"](path, dry_run=dry_run) as db:
            base, _ = state["snapshot"](db)
            manifest = inputs(base)
            if manifest["commit"] == base or not manifest["changed"]:
                return None
            report = scan(manifest)
            if not isinstance(report, dict) or report.keys() != {
                "duplicates", "complexity", "survivors"
            }:
                raise ValueError("expected complete scan report")
            state["record"](db, base, manifest, report)
            return report
