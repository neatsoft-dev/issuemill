"""Sunday job. Run through engine-db-env.sh as documented in homelab-engine-jobs.md."""

import fcntl
import json
import multiprocessing
import os
import re
import runpy
import signal
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
weekly = runpy.run_path(str(HERE / "scan-weekly.py"))
state = weekly["state"]
review_project = runpy.run_path(str(HERE / "scan-review.py"))["review_project"]
filing = runpy.run_path(str(HERE / "scan-filing.py"))
file_project = filing["file_project"]
LIMITS = {"scan": 8700, "review": 600, "file": 600}
NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}")


def week():
    return datetime.now(timezone.utc).strftime("%G-%V")


def settings():
    root = HERE.parents[1]
    env = root / "infra/envs/.env"
    if not env.is_file():
        env = env.with_name(".env.prod")
    return json.loads(subprocess.check_output([
        "deno", "run", "--no-prompt", f"--env-file={env}", "-E", "-R", "--allow-run=systemctl",
        f"-N={os.environ['DB_HOST']}:{os.environ['DB_PORT']}", HERE / "scan-projects.ts",
    ], cwd=root, stderr=subprocess.DEVNULL, timeout=60))


def checkout(root, owner, slug, folder, *, allow_rename=False):
    if (not NAME.fullmatch(folder) or not slug.startswith(owner + "/")
            or not NAME.fullmatch(slug.split("/", 1)[1])):
        raise ValueError
    repo = root / folder
    linked = repo.is_symlink()
    if linked:
        if not allow_rename or slug != owner + "/" + folder:
            raise ValueError
        repo = root / repo.readlink()
        if repo.parent != root or not NAME.fullmatch(repo.name) or repo.is_symlink():
            raise ValueError
    if (repo.resolve(strict=True) != repo or not (repo / ".git").is_dir()
            or (repo / ".git").is_symlink()):
        raise ValueError
    url = subprocess.check_output(["git", "remote", "get-url", "origin"], cwd=repo,
                                  stderr=subprocess.DEVNULL, timeout=10).decode().removesuffix("\n")
    origin = url.removesuffix(".git")
    if not linked and origin in ("git@github.com:" + slug, "https://github.com/" + slug):
        return repo, slug
    canonical = owner + "/" + repo.name
    if (not allow_rename or canonical == slug
            or origin not in ("git@github.com:" + canonical, "https://github.com/" + canonical)):
        raise ValueError
    confirmed = subprocess.check_output(
        ["gh", "api", "repos/" + slug, "--jq", ".full_name"],
        env=filing["review"]["_scrubbed_env"](), stderr=subprocess.DEVNULL, timeout=10)
    if confirmed.decode().removesuffix("\n") != canonical:
        raise ValueError
    return repo, canonical


def stage(name, path, repo, slug, owner, account, seed_folder):
    """Keep command diagnostics, source and child failures out of the journal."""
    os.setsid()
    with open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    if name == "scan":
        marker = subprocess.check_output(
            ["git", "--no-lazy-fetch", "ls-tree", "refs/remotes/origin/main", ".seed/commit"],
            cwd=repo, timeout=10)
        seed = checkout(repo.parent, owner, owner + "/seed", seed_folder)[0] if marker else None
        weekly["weekly"](path, weekly["inputs_for"](repo, seed), weekly["scan_for"](repo),
                         enabled=True, shadow=False)
    elif name == "review":
        review_project(path, repo, slug, owner=owner, account=account)
    else:
        file_project(path, slug, owner=owner)


def counts(path, row, period):
    """Read durable results, including partial sends and failed weekly reservations."""
    with state["ledger"](path) as db:
        head, = db.execute("SELECT max(head) FROM cursor").fetchone()
        row["findings"], row["pending"] = db.execute(
            "SELECT count(*), count(*) FILTER (WHERE decision IS NULL) FROM findings"
        ).fetchone()
        reserved, row["reviewed"] = db.execute(
            "SELECT count(*), count(groups) FROM reviews WHERE week = ?", (period,)
        ).fetchone()
        total, = db.execute("SELECT coalesce(sum(json_array_length(groups)),0) FROM reviews").fetchone()
        if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'filings'").fetchone():
            total -= db.execute("SELECT count(*) FROM filings WHERE resolved = 1").fetchone()[0]
            if (db.execute("SELECT 1 FROM filings WHERE resolved = 0").fetchone()
                    and "file" not in row["retry"]):
                row["retry"].append("file")
        row["proposals"] = total
        row["filed"] = filing["filed_count"](path, period)
    return head, reserved


def dispatch(data):
    """Serialize timer and manual passes. Publish after each stage, even on partial failure."""
    data.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (data / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        status = dict(week=week(), projects={}, retry=["settings"])

        def save():
            status["updated"] = datetime.now(timezone.utc).isoformat()
            tmp = data / "status.tmp"
            tmp.write_text(json.dumps(status))
            tmp.replace(data / "status.json")

        save()
        try:
            config = settings()
            owner, root = config["owner"], Path(config["codeRoot"])
            if (not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}", owner)
                    or not root.is_absolute() or root == Path("/")
                    or root.resolve(strict=True) != root or not isinstance(config["projects"], list)):
                raise ValueError
        except Exception:
            return 1
        status["retry"] = []
        seen = set()
        for project in config["projects"]:
            try:
                slug = project["repo"]
                repo, canonical = checkout(root, owner, slug, project["folder"], allow_rename=True)
                if canonical in seen:
                    continue
                if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,39}", project["account"]):
                    raise ValueError
                path = data / (canonical.replace("/", "+") + ".sqlite")
                if path.is_symlink():
                    raise ValueError
            except Exception:
                status["retry"].append("checkout")
                continue
            seen.add(canonical)
            row = status["projects"][slug] = dict(scanned=0, retry=[])
            try:
                base, reserved = counts(path, row, status["week"])
                for name, seconds in LIMITS.items():
                    if name == "review" and (reserved or not row["pending"]):
                        if reserved and not row["reviewed"]:
                            row["retry"].append(name)
                        continue
                    if name == "file" and not row["proposals"]:
                        continue
                    # A previous project or scan may have run for hours.
                    current = settings()
                    if (owner != current["owner"] or root != Path(current["codeRoot"])
                            or project not in current["projects"]):
                        break
                    if name not in row["retry"]:
                        row["retry"].append(name)
                    save()
                    worker = multiprocessing.get_context("fork").Process(
                        target=stage, args=(name, path, repo, canonical, owner, project["account"],
                                            current["seedFolder"]))
                    worker.start()
                    worker.join(seconds)
                    if worker.is_alive():
                        try:
                            os.killpg(worker.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            worker.kill()
                        worker.join()
                    if worker.exitcode == 0:
                        row["retry"].remove(name)
                    head, reserved = counts(path, row, status["week"])
                    row["scanned"] = int(head != base)
                    save()
            except Exception:
                row["retry"].append("settings-or-ledger")
            save()
        save()
        return int(bool(status["retry"]) or any(r["retry"] for r in status["projects"].values()))


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(dispatch(Path.home() / ".local/state/issuemill/scans"))
    except Exception:
        sys.exit("Sunday scan could not save status")
