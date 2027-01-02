"""Dispatch one project's offline scan. Load with runpy.run_path on Linux.

For a manual dry run: python3 -I infra/scripts/scan-weekly.py REPO LEDGER [--seed SEED].
"""

import argparse
import errno
import json
import runpy
import socket
import subprocess
import sys
from hashlib import sha256
from pathlib import Path

state = runpy.run_path(str(Path(__file__).with_name("scan-state.py")))
PREVIEWS = {"scan-preview.py": {"duplicates", "complexity"}, "scan-mutations.py": {"survivors"}}


def inputs_for(repo, seed=None):
    """Return weekly()'s inputs(base) callback for a trusted local repository."""
    def inputs(base):
        command = [sys.executable, "-I", Path(__file__).with_name("scan-inputs.py"), repo]
        if base:
            command += ["--since", base]
        if seed is not None:
            command += ["--seed", seed]
        return json.loads(subprocess.check_output(command))

    return inputs


def scan_for(repo, *, seconds=None):
    """Return weekly()'s scan(manifest) callback, which runs both previews on that manifest.

    A failure's last line is JSON with the findings of the previews that did complete.
    """
    def scan(manifest):
        report = {}
        for name, keys in PREVIEWS.items():
            command = [sys.executable, "-I", Path(__file__).with_name(name), repo, "--manifest"]
            stderr = b""
            try:
                limit = 7800 if name == "scan-mutations.py" else 600
                result = subprocess.run(command, input=json.dumps(manifest).encode(),
                                        capture_output=True, check=True,
                                        timeout=limit if seconds is None else seconds)
                stderr = result.stderr
                found = json.loads(result.stdout)
                if not isinstance(found, dict) or found.keys() != keys:
                    raise ValueError("unexpected findings keys")
            except (OSError, ValueError, RecursionError, subprocess.SubprocessError) as error:
                stderr = getattr(error, "stderr", None) or stderr
                raise RuntimeError(f"{name} failed: {error}\n"
                                   f"{stderr.decode(errors='replace').rstrip()}\n"
                                   + json.dumps({"incomplete": True, **report})) from error
            if stderr:
                sys.stderr.write(stderr.decode(errors="replace"))
            report.update(found)
        return report

    return scan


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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("ledger", type=Path)
    parser.add_argument("--seed")
    args = parser.parse_args()
    print(json.dumps(weekly(args.ledger, inputs_for(args.repo, args.seed), scan_for(args.repo),
                            enabled=True, shadow=False, dry_run=True)))
