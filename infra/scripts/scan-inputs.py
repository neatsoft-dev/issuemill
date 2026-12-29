"""List committed TypeScript sources for a weekly scan of a trusted local repository.

Run python3 -I infra/scripts/scan-inputs.py REPO [--since COMMIT] [--seed SEED].
The JSON contains the resolved origin/main commit, a corpus mapping paths to blob IDs,
sorted changed paths and since (the --since value or null). The first scan marks the entire
corpus changed.
"""
import argparse
from io import BytesIO
import json
import re
import subprocess

SKIP_DIRS = set(("e2e checks test tests testing _testing testdata examples fixtures sections i18n "
                 "bench media docs vendor infra").split())
MAIN = "refs/remotes/origin/main"


def git(repo, *args):
    return subprocess.check_output(["git", "--no-lazy-fetch", *args], cwd=repo)


def read_blobs(repo, blobs):
    """Read each committed object once, in request order."""
    sources = dict.fromkeys(blobs)
    batch = BytesIO(subprocess.check_output(
        ["git", "--no-lazy-fetch", "cat-file", "--batch"], cwd=repo,
        input="".join(blob + "\n" for blob in sources).encode(),
    ))
    for blob in sources:
        oid, kind, size = batch.readline().split()
        if oid.decode() != blob or kind != b"blob" or not size.isdigit():
            raise ValueError("Unexpected Git object")
        sources[blob] = batch.read(int(size)).decode()
        if batch.read(1) != b"\n":
            raise ValueError("Incomplete Git object")
    if batch.read(1):
        raise ValueError("Unexpected Git data")
    return sources


def sources(repo, commit):
    files = {}
    for entry in git(repo, "ls-tree", "-rz", "--full-tree", commit).split(b"\0"):
        if not entry:
            continue
        header, raw = entry.split(b"\t", 1)
        mode, _, blob = header.split()
        if mode not in (b"100644", b"100755"):
            continue
        path = raw.decode(errors="surrogateescape")
        *dirs, name = path.split("/")
        if not name.endswith((".ts", ".tsx")) or not SKIP_DIRS.isdisjoint(dirs):
            continue
        if name == "testing.ts" or name.endswith(".d.ts"):
            continue
        if name.rsplit(".", 1)[0].endswith(("-fixture", "-fixtures", "-testing", "-test-kit")):
            continue
        if any(marker in name for marker in (".test.", ".spec.", ".testing.")):
            continue
        files[path] = blob.decode()
    return files


def resolve(repo, ref):
    output = git(repo, "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}")
    return output.decode().strip()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("--since", help="full commit ID of the last successful scan")
    parser.add_argument("--seed", help="local Seed repository to exclude matching origin/main files")
    args = parser.parse_args()
    if args.since is not None and not re.fullmatch(r"(?i)[a-f0-9]{40}(?:[a-f0-9]{24})?", args.since):
        parser.error("--since requires a full commit ID")
    try:
        commit = resolve(args.repo, MAIN)
        corpus = sources(args.repo, commit)
        if args.seed is not None:
            seed = sources(args.seed, resolve(args.seed, MAIN))
            corpus = {p: blob for p, blob in corpus.items() if seed.get(p) != blob}
        previous = sources(args.repo, resolve(args.repo, args.since)) if args.since else {}
    except (OSError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    changed = sorted(p for p, blob in corpus.items() if previous.get(p) != blob)
    print(json.dumps({"commit": commit, "corpus": corpus, "changed": changed, "since": args.since},
                     sort_keys=True))
