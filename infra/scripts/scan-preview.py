"""Preview committed TypeScript findings. See docs/homelab-engine-jobs.md for setup."""
import argparse
from collections import Counter
from dataclasses import asdict
from io import BytesIO
import json
from pathlib import Path
import runpy
import subprocess
import sys


def complex_functions(path, source):
    """Yield each expensive function's own source, line and cyclomatic complexity."""
    from crapper.languages.typescript import _is_decision
    from dryer.treesitter import parse

    data, tree = parse(source, "tsx" if path.endswith(".tsx") else "typescript")
    functions = {"function_declaration", "method_definition", "arrow_function",
                 "function_expression", "generator_function", "generator_function_declaration"}
    pending = [tree.root_node]
    while pending:
        root = pending.pop()
        score = 1
        start = root.start_byte
        parts = []
        stack = [root]
        while stack:
            node = stack.pop()
            if node is not root and node.type in functions:
                pending.append(node)
                parts.append(data[start:node.start_byte])
                start = node.end_byte
            else:
                score += _is_decision(node)
                stack.extend(reversed(node.children))
        if root.type in functions and score > 30:
            parts.append(data[start:root.end_byte])
            yield tuple(parts), root.start_point[0] + 1, score


def scan():
    """Only executed inside bubblewrap. No source path is opened as a file."""
    from dryer.extract import entries_in_source
    from dryer.scan import find_duplicates

    current, previous = json.load(sys.stdin)
    entries = []
    complexity = []
    for path, source in current.items():
        found, warning = entries_in_source("typescript", source, path, path)
        if warning:
            raise ValueError(warning)
        entries.extend(e for e in found if e.end_line - e.start_line + 1 >= 4 and e.nodes >= 20)
        if path in previous:
            old = Counter(key for key, _, _ in complex_functions(path, previous[path]))
            for key, line, score in complex_functions(path, source):
                if old[key]:
                    old[key] -= 1
                else:
                    complexity.append({"file": path, "line": line, "score": score})
    pairs = [asdict(pair) for pair in find_duplicates(entries, 0.82)
             if pair.left.file in previous or pair.right.file in previous]
    print(json.dumps({"duplicates": pairs, "complexity": complexity}))


def preview():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("--since")
    parser.add_argument("--seed")
    args = parser.parse_args()
    inputs = Path(__file__).with_name("scan-inputs.py")
    manifest = json.loads(subprocess.check_output([sys.executable, "-I", inputs, *sys.argv[1:]]))
    if not manifest["changed"]:
        return {"duplicates": [], "complexity": []}

    previous = runpy.run_path(str(inputs))["sources"](args.repo, args.since) if args.since else {}
    corpus = manifest["corpus"]
    changed = {p: previous.get(p) for p in manifest["changed"]}
    ids = dict.fromkeys([*corpus.values(), *filter(None, changed.values())])
    batch = BytesIO(subprocess.check_output(
        ["git", "--no-lazy-fetch", "cat-file", "--batch"], cwd=args.repo,
        input="".join(blob + "\n" for blob in ids).encode(),
    ))
    sources = {None: ""}
    for blob in ids:
        oid, kind, size = batch.readline().split()
        if oid.decode() != blob or kind != b"blob":
            raise ValueError("Unexpected Git object")
        sources[blob] = batch.read(int(size)).decode()
        if batch.read(1) != b"\n":
            raise ValueError("Incomplete Git object")

    tools = Path.home() / ".local/share/issuemill/scan-preview"
    result = subprocess.check_output([
        "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv",
        "--chdir", "/", "--ro-bind", "/usr/bin/python3", "/python",
        "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
        "--symlink", "/lib", "/usr/lib", "--symlink", "/lib64", "/usr/lib64",
        "--ro-bind", tools, "/tools", "--ro-bind", __file__, "/preview.py",
        "--setenv", "XDG_CACHE_HOME", "/tools/cache", "--setenv", "PYTHONPATH", "/tools",
        "/python", "-P", "-S", "-B", "-c", "import runpy; runpy.run_path('/preview.py')['scan']()",
    ], input=json.dumps([{p: sources[b] for p, b in files.items()}
                         for files in (corpus, changed)]).encode(), stderr=subprocess.PIPE)
    return json.loads(result)


if __name__ == "__main__":
    try:
        print(json.dumps(preview()))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Preview failed: {error}")
