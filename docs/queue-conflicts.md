#### A conflicting PR

Two leads work on one repository at once, so a PR whose gate passed often conflicts once the other
lead's PR merges. Merge on green then merges the base branch into it in code (`merge-main.ts`,
ported from the old engine's `mergeBase`), with a merge commit, never a rebase or a force push. It
works in a detached worktree of the main checkout `/srv/code/<repo>` at the gate's head, in a
temporary folder under `~/.local/state/issuemill/pins` that is removed on every path (a killed
dispatcher's at the next start, [Worktree sweep](queue-pulls.md#worktree-sweep)), shared with the
pin bump (`scratch-tree.ts`).

| What the merge finds                                                         | Result                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------- |
| A head branch in a fork, `main`, `master` or its base, or an unsafe name     | A lead run, before any command runs      |
| The owner's merged PR already contains all the changes                        | Closed with the landing PR named         |
| The merge applies cleanly without a verified landing                          | Pushed, with a comment moving the gate   |
| Only the root `deno.lock` or `bun.lock` conflicts: base's lock, install settles it | Pushed, with the same comment          |
| Only listed generated files, pins and the lock conflict (below)              | Pushed, with a comment naming the files  |
| Any other file conflicts without a verified landing                           | A lead run, naming the files             |
| A listed generated file was deleted on one side                              | A lead run                               |
| A symlink, submodule, `bunfig.toml`/`.npmrc`, `lock` or `workspaces` escapes | A lead run                               |
| An install or a generator changes any other file, or one of them fails       | A lead run                               |
| The lock does not settle                                                     | A lead run                               |
| The PR head already includes the base tip                                    | Held                                     |
| A step fails: the fetch, the worktree, the merge, the push                   | A lead run, naming the step              |

Three kinds of conflicted file are settled in code, alone or together. Any other file among them
sends the whole PR to a lead run, before any `deno` or `bun` command runs.

- The root `deno.lock` or `bun.lock`: the base's lock, then `deno install` (or
  `bun install --lockfile-only --ignore-scripts`, checked with `--frozen-lockfile`) until it
  settles. When a `bun run` generator also runs, `bun install --ignore-scripts --frozen-lockfile`
  installs packages first.
- A generated file on the base branch's list: the base's side, then the list's commands write it
  again.
- A `deno.json` or `deno.jsonc` whose every conflict block differs only in exact `jsr:` or `npm:`
  versions: each pin takes the higher one, and `deno install` settles the lock. A range, another
  edit inside the block, or a side that lowered a pin below the common ancestor's (a deliberate
  revert) sends the PR to a lead run. The engine parses the manifest as each side has it: only the
  versions of values in `imports` and `scopes` may differ. A changed key, or a changed version
  anywhere else, goes to a lead run. So does a manifest whose file mode changed on either side, one
  whose conflict reaches the last line, or one with a quoted exact pin in a comment, a repeated key,
  an escape that JSON does not need, or a control character other than a tab or a newline, which
  `deno` could read differently. The PR's edits outside the blocks stay.

Before the first `deno` or `bun` command of a settled conflict, a conflict in the lock alone
included, the engine makes sure no link or setting leads a write outside the scratch worktree. It
compares the merged files with the base branch: a symlink or submodule the PR added or changed stops
the merge, wherever it is, because installs write to `node_modules` and `vendor` too. A
`bunfig.toml` or `.npmrc` the PR added, changed or deleted anywhere in the repository also stops the
merge, and every `bun` command runs with `BUN_INSTALL_CACHE_DIR` set so a base `bunfig.toml` cannot
redirect its cache outside. A link or submodule the base branch holds unchanged is trusted, unless
it is the lock, any `node_modules` path segment (for a full Bun install or `library-unlink`), workspace paths, local `file:`/`link:` dependency targets or a listed path, or lies above or under
one. A root `deno.json` or `deno.jsonc` whose `lock` setting names a path, that does not parse or
that holds such a control character also stops the merge, and when Bun will run, a root
`package.json` that cannot be read safely or whose `workspaces` lead outside the repository stops it
too. After the commands, so does a lock or a listed path that one of them left as a symlink or a
submodule. What a listed command writes outside by its own code is not checked.

The list is `.ringmaster/generated.json`, read from the base branch only, never from the PR:

```json
{ "files": ["llms/", "icons/provenance.lock"], "run": [["deno", "task", "llms"]] }
```

`files` holds exact paths, or folders ending in `/` with everything under them. `run` holds argv
arrays whose first word is `deno`, or starting with `["bun", "run", "<script>"]`; they run in the scratch
worktree when a listed file conflicted or a pin was settled, each for at most 10 minutes. An unknown
key, an absolute path, a `.`, `..` or empty segment, or a backslash makes the list invalid: it then
counts as no list, and a stop says why. A lock-only conflict reads no list and runs no command.

A command may change the listed files, and `deno.lock` or `bun.lock` when the engine settled it.
The list must name every file its commands write: any other new or changed file stops the merge, so
the reviewed part of the PR is what the gate passed, and the gate moves to the new head.

| Repository        | What it needs                                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| seed              | No list: only pins and the lock conflict, as it commits no generated file of this kind.                                                                                           |
| ts-libs           | No list: only `release:bump` writes `llms.txt`, so a PR never changes it.                                                                                                         |
| preact-components | A list of `llms/`, `theme/classes/` and `icons/provenance.lock` running `deno task llms`, `deno task --cwd theme generate` and `deno task --cwd icons provenance`, not yet added. `deno task --cwd theme generate` writes other files in `theme/` too, such as `component-classes.ts`, so the list must name those as well, but not `tokens.css` or `ink.css`: it rewrites only a part of each, and a listed file loses the PR's side. |
| antonshubin.com   | A list of `scripts/og-hashes.json` and `static/img/og/` running `deno task og`, not yet added.                                                                                    |

Until a repository has its list, its generated files' conflicts go to a lead run. So does a
conflict in antonshubin.com's `seed-site/deno.lock`, which is not the root lock.

For a clean merge that leaves the base tree unchanged, the engine walks back up to 50 first-parent
commits to find where the PR landed. For a conflict other than the lock alone, checked before
anything is settled, it compares every path the PR changed
since the common ancestor against the base tip, then walks back while all changes are present.
It accepts identical file contents and modes. For regular text files of up to 1 MB with unchanged
line counts and modes, it compares Git's zero-context hunks from the common ancestor. Each hunk
must replace as many lines as it removes. Every replacement in the PR must match the replacement
of the same ancestor line on main. A squash can also replace adjacent lines.

The default branch is read fresh for this check. On it, if one of the 50 most recently merged PRs
belongs to the owner and matches the landing commit and base, the engine rechecks the head and gate,
reads the head and the default branch again right before the close, and closes the redundant PR with
a comment naming the landing PR. A head that moved, or a default branch that changed, keeps the PR
open and writes nothing, and so does a default branch that cannot be read at either read. It closes
only open issues by the owner that both PRs close, then the PR, so a failed close leaves the PR
open and the next sweep tries again. If it cannot verify the
landing for another reason, the same scratch merge goes on to the usual push or conflict handling,
with no second merge. Taking the base lock alone never proves a landing.

The push skips the pre-push hook (`--no-verify`): CI on the pushed head runs the same checks, and
the merge waits for them. Where the project may merge with no CI, or that setting cannot be read,
the hook runs. The push is never forced; it goes onto the gate's head, so a branch that moved since
refuses it. It may take 5 minutes, or 15 with the hook.
A clean merge of main keeps the gate (the owner's decision
on spy4x/ringmaster#262): the comment, starting `<!-- agent -->`, says the engine merged
`origin/<base>` because GitHub reported a conflict, that the gate passed on the old head, and ends
with `Reviewer gate passed on <new head>.` and its gate marker, so the next sweep finds the new
head. CI runs on it, and a later sweep merges it on green. A settled conflict keeps the gate the
same way, and its comment names the conflicted files. A comment GitHub refuses is a line, and the
new head then has no gate.

A red PR gets the same merge without a conflict: when every failing test is in a known file the PR
does not change (an `untouched` fault), the newest finished commit of main is green and this head
was not restarted before, the engine merges `origin/<base>` in instead of restarting, because the
fix is likely on main and the branch lacks it. Only a PR whose base is the repository's default
branch gets it (a base that differs is held before this; a default branch that cannot be read at
this step restarts as before),
and a PR gets it once per green main commit: its `ci_red_heads` row (act 11, under the green main
commit's OID) is written before the merge and given back when the merge adds nothing or stops, so a
later untouched red restarts and goes to a lead run. The comment says the checks failed only in
files the PR does not change while main is green, and the rest is as above. A merge that adds
nothing (main is in the head already) or stopped (a fork, a conflict, a refused push) restarts the
pipelines as before, and its line says why it stopped; a head restarted before goes to a lead run. A
red main is not touched by this: the red PR is restarted as before. A shadow PR only says it would
merge.

A PR red only on `audit` gets this merge too, because a new advisory is fixed in main's lockfile and
the log names no file. Every failed step must be named `audit` with its log read, at least one log
must show no passing fault (when all end on one, such as a network fault, they restart as usual, and
the next advisory red can still merge), and the PR's changed files, read in full, must hold no
lockfile (`deno.lock`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`,
`bun.lock` or `bun.lockb`, in any folder). The newest finished commit of main must be green and have
a pipeline whose `audit` step succeeded, the default branch must be readable, no lead run may hold
the head, and the PR must not have had this main commit merged in before. Otherwise it goes to a
lead run and is never restarted. A merge that adds nothing or stopped goes to a lead run too, and
keeps its act 11 row for that main commit, so no later sweep retries the same commit while that run
waits for room; once main advances to a newer green commit, it is tried again.

A PR headed to a lead run gets this merge too when its newest finished push commit on main is green,
no lead run holds the head, the default branch is readable, it does not fix a red main, and every
failed Woodpecker step (ignoring canceled pipelines, with `wip/<step>` matching `<any>/<step>`) also
failed on main's newest non-canceled red push commit before that green one. The act 11 row is kept
per green main commit, so if the merge adds nothing, stops, or leaves the head red at the same main
commit, it starts a lead run without retrying that commit.

The lead run starts as a red head's does, with the same room, and its own `ci_red_heads` row (act
5) once per head: a head a lead run took is not merged again, and a lead run that did not start
gives the row back. File names are JSON-quoted, cut, and have every `<!--` broken up; the head
branch's name never reaches the reason.
