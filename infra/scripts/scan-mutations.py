"""Preview surviving TypeScript mutations. See docs/homelab-engine-jobs.md for setup."""
import argparse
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


def test(path, *, baseline=False):
    report = Path("/tmp/results.xml")
    report.unlink(missing_ok=True)
    lock = ["--lock=deno.lock", "--frozen-lockfile"] if Path("deno.lock").exists() else ["--no-lock"]
    with open("/tmp/errors", "w+b") as errors:
        result = subprocess.run([
            "/deno", "test", "--cached-only", *lock, "--no-check", "--no-prompt",
            "--ignore-env=WS_NO_BUFFER_UTIL,WS_NO_UTF_8_VALIDATE",
            "--allow-read=/tmp/src", "--node-modules-dir=none", "--junit-path", report, "./" + path,
        ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=errors, timeout=10)
        # Deno can reject the module graph before it starts the JUnit reporter.
        if baseline and result.returncode == 1 and not report.exists():
            errors.seek(0)
            diagnostic = errors.read(1024)
            if (diagnostic.startswith((b"error: SyntaxError:", b"error: Module not found"))
                    or (diagnostic.startswith(b"error: Unknown export '") and b"' for '@" in diagnostic)
                    or (diagnostic.startswith(b'error: Import "') and b'" not a dependency' in diagnostic)
                    or b"not found in cache:" in diagnostic):
                return False
    root = ElementTree.parse(report).getroot()
    cases = root.findall("testsuite/testcase")
    failures = sum(case.find("failure") is not None for case in cases)
    uncaught = [case.find("error") for case in cases if case.find("error") is not None
                and case.find("failure") is None and case.find("skipped") is None]
    if (root.tag != "testsuites" or root.get("name") != "deno test" or not root.get("time")
            or root.get("tests") != str(len(cases)) or root.get("errors") != str(len(uncaught))
            or root.get("failures") != str(failures)
            or uncaught != root.findall(".//error")
            or any(not error.get("message") for error in uncaught)):
        raise ValueError("Invalid Deno report")
    # Deno reports an uncaught module error before registration as an empty run with exit 1.
    if not len(root) and result.returncode == 1:
        return False
    if all(case.find("skipped") is not None for case in cases):
        if baseline and result.returncode == 0 and not failures:
            return False
        raise ValueError("No tests ran")
    failed = failures > 0 or bool(uncaught)
    if result.returncode != int(failed):
        raise ValueError("Unexpected test exit")
    return not failed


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
    skipped = ran = False
    for name, (unit, ranges) in targets.items():
        rows = []
        source = files[name]
        sites = [s for s in discover_raw(source, "typescript", name)
                 if ranges is None or any(lo <= s.line < hi for lo, hi in ranges)]
        if not sites:
            print(json.dumps([name, []]), flush=True)
            continue
        try:
            ready = test(unit, baseline=True)
        except subprocess.TimeoutExpired:
            ready = False
        if not ready:
            print(json.dumps({"baseline": unit}), flush=True)
            skipped = True
            continue
        for site in sites:
            Path(name).write_text(apply_site(source, site.start, site.end, site.mutant))
            try:
                if test(unit):
                    rows.append({"file": name, "line": site.line})
            except subprocess.TimeoutExpired:
                rows.append({"timeout": name, "line": site.line})
        ran = True
        Path(name).write_text(source)
        print(json.dumps([name, rows]), flush=True)
    if skipped and not ran:
        sys.exit(1)


def preview():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("--since")
    parser.add_argument("--seed")
    parser.add_argument("--manifest", action="store_true",
                        help="read the scan-inputs.py JSON from stdin")
    args = parser.parse_args()
    inputs = Path(__file__).with_name("scan-inputs.py")
    if not args.manifest:
        manifest = json.loads(subprocess.check_output([sys.executable, "-I", inputs, *sys.argv[1:]]))
    elif args.since is None and args.seed is None:
        manifest = json.load(sys.stdin)
    else:
        parser.error("--manifest excludes --since and --seed")
    reader = runpy.run_path(str(inputs))
    git = reader["git"]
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
        if (fixture or path.suffix in (".ts", ".tsx") or str(path) == "deno.lock"
                or path.name in ("deno.json", "deno.jsonc", "package.json")):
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
        if manifest["since"]:
            diff = git(args.repo, "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
                       "--no-color", "--no-renames", "-U0", manifest["since"], manifest["commit"],
                       "--", name)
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
        "--chdir", "/tmp/src", "--setenv", "DENO_DIR", "/tmp/deno", "--setenv", "NO_COLOR", "1",
        "--ro-bind", tools / "deno/remote", "/tmp/deno/remote",
        "--ro-bind", tools / "deno/npm", "/tmp/deno/npm",
        "/python", "-P", "-S", "-B", "-c", "import runpy; runpy.run_path('/preview.py')['scan']()",
    ]
    blobs = reader["read_blobs"](args.repo, files.values())
    snapshot = {p: blobs[b] for p, b in files.items()}
    survivors = []
    # The same file limit bounds both JUnit and the driver's in-memory output.
    with os.fdopen(os.memfd_create("mutations"), "w+b") as output:
        try:
            subprocess.run(command, input=json.dumps([targets, snapshot]).encode(),
                           stdout=output, stderr=subprocess.DEVNULL, check=True, timeout=7200)
            succeeded = True
        except subprocess.SubprocessError:
            succeeded = False
        output.seek(0)
        # Accept only a contiguous prefix of whole, newline-terminated files.
        for name in list(targets):
            record = output.readline()
            if not record.endswith(b"\n"):
                break
            try:
                report = json.loads(record)
            except (ValueError, RecursionError):
                break
            if report == {"baseline": targets[name][0]}:
                print("Baseline failed, skipped:", json.dumps(targets[name][0]), file=sys.stderr)
                del targets[name]
                continue
            if (not isinstance(report, list) or len(report) != 2 or report[0] != name
                    or not isinstance(report[1], list)):
                break
            rows = report[1]
            if any(not isinstance(row, dict) or len(row) != 2
                   or type(row.get("line")) is not int or row["line"] < 1
                   or (row.get("file") != name and row.get("timeout") != name)
                   for row in rows):
                break
            for row in rows:
                if "timeout" in row:
                    print(f'Mutation timed out, skipped: {json.dumps(name)}:{row["line"]}',
                          file=sys.stderr)
                else:
                    survivors.append(row)
            del targets[name]
        if succeeded and not targets and not output.read(1):
            return {"survivors": survivors}
    sys.exit("Mutation preview failed\n" + json.dumps({
        "incomplete": True, "survivors": survivors, "remaining": list(targets),
    }))


if __name__ == "__main__":
    try:
        print(json.dumps(preview()))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        sys.exit("Mutation preview failed")
