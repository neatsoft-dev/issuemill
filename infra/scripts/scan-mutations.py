"""Preview surviving TypeScript mutations. See docs/homelab-engine-jobs.md for setup."""
import argparse
from io import BytesIO
import json
import os
from pathlib import Path
import re
import resource
import runpy
import shutil
import subprocess
import sys
from xml.etree import ElementTree

SENSITIVE = re.compile(
    r"(?:^|[/_.-])(?:sign[-_]?in|tokens?|billing|validate[-_]address|address[-_]validation|"
    r"email/address)(?=$|[/_.-])", re.I,
)


def test(path):
    report = Path("/tmp/results.xml")
    report.unlink(missing_ok=True)
    result = subprocess.run([
        "/deno", "test", "--cached-only", "--no-lock", "--no-check", "--no-prompt",
        "--allow-read=/tmp/src", "--node-modules-dir=none", "--junit-path", report, "./" + path,
    ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    root = ElementTree.parse(report).getroot()
    cases = root.findall("testsuite/testcase")
    failures = sum(case.find("failure") is not None for case in cases)
    if (root.tag != "testsuites" or root.get("name") != "deno test" or not root.get("time")
            or root.get("tests") != str(len(cases)) or root.get("errors") != "0"
            or root.get("failures") != str(failures) or root.find(".//error") is not None):
        raise ValueError("Invalid Deno report")
    # Deno reports an uncaught module error before registration as an empty run with exit 1.
    if not len(root) and result.returncode == 1:
        return False
    if all(case.find("skipped") is not None for case in cases):
        raise ValueError("No tests ran")
    if result.returncode != int(failures > 0):
        raise ValueError("Unexpected test exit")
    return not failures


def scan():
    """Run serially inside bubblewrap. Only the trusted driver writes the snapshot."""
    resource.setrlimit(resource.RLIMIT_FSIZE, (8 << 20, 8 << 20))
    from mutator.sites import apply_site, discover_raw

    targets, files = json.load(sys.stdin)
    for name, source in files.items():
        path = Path(name)
        if path.is_absolute() or ".." in path.parts:
            raise ValueError("Invalid source path")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source)
    survivors = []
    for name, (unit, ranges) in targets.items():
        source = files[name]
        sites = [s for s in discover_raw(source, "typescript", name)
                 if ranges is None or any(lo <= s.line < hi for lo, hi in ranges)]
        if not sites:
            continue
        if not test(unit):
            print(json.dumps({"baseline": unit}))
            return
        for site in sites:
            Path(name).write_text(apply_site(source, site.start, site.end, site.mutant))
            if test(unit):
                survivors.append({"file": name, "line": site.line})
        Path(name).write_text(source)
    print(json.dumps({"survivors": survivors}))


def snapshot(repo, files):
    ids = dict.fromkeys(files.values())
    batch = BytesIO(subprocess.check_output(
        ["git", "--no-lazy-fetch", "cat-file", "--batch"], cwd=repo,
        input="".join(b + "\n" for b in ids).encode(),
    ))
    for blob in ids:
        oid, kind, size = batch.readline().split()
        if oid.decode() != blob or kind != b"blob":
            raise ValueError("Invalid snapshot")
        ids[blob] = batch.read(int(size)).decode()
        if batch.read(1) != b"\n":
            raise ValueError("Incomplete snapshot")
    return {p: ids[b] for p, b in files.items()}


def preview():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("--since")
    parser.add_argument("--seed")
    args = parser.parse_args()
    inputs = Path(__file__).with_name("scan-inputs.py")
    manifest = json.loads(subprocess.check_output([sys.executable, "-I", inputs, *sys.argv[1:]]))
    git = runpy.run_path(str(inputs))["git"]
    files = {}
    for entry in git(args.repo, "ls-tree", "-rz", "--full-tree", manifest["commit"]).split(b"\0"):
        if not entry:
            continue
        header, raw = entry.split(b"\t", 1)
        mode, _, blob = header.split()
        path = Path(raw.decode(errors="surrogateescape"))
        if mode not in (b"100644", b"100755") or any(p.startswith(".") for p in path.parts):
            continue
        fixture = path.suffix == ".json" and "fixtures" in path.parts
        if fixture or path.suffix in (".ts", ".tsx") or path.name in ("deno.json", "deno.jsonc"):
            files[str(path)] = blob.decode()

    targets = {}
    for name in manifest["changed"]:
        if name not in files or not SENSITIVE.search(name):
            continue
        siblings = (str(Path(name).with_suffix(ext)) for ext in (".test.ts", ".test.tsx"))
        unit = next((p for p in siblings if p in files), None)
        if not unit:
            continue
        ranges = None
        if args.since:
            diff = git(args.repo, "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
                       "--no-color", "--no-renames", "-U0", args.since, manifest["commit"], "--", name)
            ranges = [(int(start), int(start) + int(count or 1)) for start, count in
                      re.findall(rb"^@@ -[0-9,]+ \+(\d+)(?:,(\d+))? @@", diff, re.M) if count != b"0"]
            if not ranges:
                continue
        targets[name] = (unit, ranges)
    if not targets:
        return {"survivors": []}

    tools = Path.home() / ".local/share/issuemill/scan-preview"
    command = [
        "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv",
        "--ro-bind", "/usr/bin/python3", "/python", "--ro-bind", shutil.which("deno"), "/deno",
        "--symlink", "/deno", "/proc/self/exe",
        "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
        "--symlink", "/lib", "/usr/lib", "--symlink", "/lib64", "/usr/lib64",
        "--ro-bind", tools, "/tools", "--ro-bind", __file__, "/preview.py",
        "--setenv", "XDG_CACHE_HOME", "/tools/cache", "--setenv", "PYTHONPATH", "/tools",
        "--dev", "/dev", "--size", str(256 << 20), "--tmpfs", "/tmp", "--dir", "/tmp/src",
        "--chdir", "/tmp/src", "--setenv", "DENO_DIR", "/tmp/deno",
        "--ro-bind", tools / "deno/remote", "/tmp/deno/remote",
        "--ro-bind", tools / "deno/npm", "/tmp/deno/npm",
        "/python", "-P", "-S", "-B", "-c", "import runpy; runpy.run_path('/preview.py')['scan']()",
    ]
    # The same file limit bounds both JUnit and the driver's in-memory output.
    with os.fdopen(os.memfd_create("mutations"), "w+b") as output:
        subprocess.run(command, input=json.dumps([targets, snapshot(args.repo, files)]).encode(),
                       stdout=output, stderr=subprocess.DEVNULL, check=True, timeout=120)
        output.seek(0)
        report = json.load(output)
    if set(report) == {"baseline"} and report["baseline"] in [v[0] for v in targets.values()]:
        sys.exit("Baseline failed: " + report["baseline"])
    if set(report) != {"survivors"} or not isinstance(report["survivors"], list):
        raise ValueError("Invalid report")
    for row in report["survivors"]:
        if (set(row) != {"file", "line"} or row["file"] not in targets
                or type(row["line"]) is not int or row["line"] < 1):
            raise ValueError("Invalid survivor")
    return report


if __name__ == "__main__":
    try:
        print(json.dumps(preview()))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        sys.exit("Mutation preview failed")
