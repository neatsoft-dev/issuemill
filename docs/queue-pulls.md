### One decision per pull request

Only [merge on green](queue-merge.md#merge-on-green) acts. For every gate-passed PR it logs,
`pull-steps.ts` records what the pass knew, what it did and what the pure function `nextStep`
suggests. It makes no extra GitHub or CI requests. Compare a week of passes and explain each
difference to the owner before changing what decides a merge (spy4x/issuemill#2586).

A branch update holds only its own PR. The record covers the attempt, including one abandoned
because main moved. Work that finishes after the pass stays in the dispatcher journal. In the merge
trial, a PR can merge despite a missing build if the last finished push was green. Recovery of a
lost push belongs to main, so it never counts as a restart of the PR's checks.

The `pull_steps` table groups consecutive identical observations by PR. Each row spans `at` to
`last_at` and counts `passes`. A save expires rows unseen for 21 days. The dispatcher continues
without waiting for the save. Rows that arrive while a save runs are saved next, the newest of each
PR. A save gives up after five seconds including the wait for a connection. A lock wait over one
millisecond drops it. The recorder logs only
the error category. A restart can lose the last observations.

Only `facts`, `did_step`, `did_wait`, `next_step` and `next_wait` belong in replay fixtures. Keep
PR references and heads local. The journal holds the original log line, which can contain private
text. A missing `did_step` means `stepOfLine` did not recognize that line.

Compare actual and proposed steps and wait reasons by kind of read. Start with fresh reads (3).
Shared snapshots (2) lack the base and labels. A pass may also wait without a read (1). An unknown
fact is null. A step that acts needs a known gate, base and owner hold status.

```sql
SELECT facts ->> 'read' AS source, did_step, did_wait, next_step, next_wait,
  count(*) AS observations, max(last_at) AS latest
FROM pull_steps
WHERE last_at >= now() - interval '7 days'
  AND (did_step, did_wait) IS DISTINCT FROM (next_step, next_wait)
GROUP BY 1, 2, 3, 4, 5 ORDER BY source DESC, observations DESC;
```

The numbers are the enums `Read`, `Step` and `WaitFor` in `next-step.ts`. Each observation can
represent several passes, including passes before the start of the window.

### Unfinished pull requests

A run that dies leaves its branch and its pull request, and its issue may have left the queue. So
the same three-hour sweep first queues the issue of each of the owner's open unfinished pull
requests in a live project whose newest commit is at least 24 hours old (`queueUnfinished` in
`unfinished.ts`). A pull request is unfinished when its title starts with `[WIP]`, or when all of
these hold, whether or not it conflicts with its base branch:

- its comments can be read, hold no passed gate marker for its head, and the newest
  [review verdict](engine-waiting.md) is not a failed review;
- at least one check succeeded, and none is still running or asks for an action.

The sweep's repairs take a failed review and a head with no green check, so those are left to them.

The item gets rank 0, the source `unfinished` and a handoff that names the pull request, its branch
and its head, and tells the next run to continue there. When the comments can be read and no
passed gate names the head, the handoff says so, and that a comment that only says a review passed
is not a gate. For a conflicting pull request it then tells the run to merge the base branch into
it and run the reviewer gate again before any merge. Otherwise it tells the run to finish what the
issue still needs, then run the reviewer gate before any merge.

A replan keeps the item though the plan does not list its issue, and it stays `unfinished`, inside
its project's lead limit, when a focus item waits on it. Queueing needs no free slot, and the start
checks room like any other item with a handoff.

It leaves the pull request alone when:

- it comes from a fork, requires a merge commit, closes no issue or several (one in another
  repository counts), has a label that waits on the owner, or its labels or newest commit date
  cannot be read;
- a running run works on it or on its issue, or either has an open ask;
- the queue has its issue claimed, blocked, done, first already with a handoff, or waiting on
  anything but this pull request;
- the issue's queue row is not dropped and stores merges or pipeline watches, which finish it;
- a queue row that is not dropped is under the pull request's own number, or under another
  name of the repository (its current GitHub name, or another project registered for it);
- the check before starting refuses the issue: a `Not before:` date, an open blocker, a label that
  waits on the owner, a live claim;
- an agent removed a label that waits on the owner from the issue.

`recovery_claims` keeps `wip:<pull request>@<head>`, written with the queue row in one transaction,
so each head queues its issue once and a new head may queue it again after another idle day. A pull
request that cannot be read is a line in the log, and the rest go on.

### Worktree sweep

The close-out above cleans only after the engine's own merge. A PR that a lead merges or that is
closed, and a run that parks or is abandoned, leave their worktree behind, so once a day, before a
pass, the dispatcher sweeps them (`sweepWorktrees` in `close-out.ts`). It atomically records the
completion time in `~/.local/state/issuemill/pins/worktree-sweep.json`. A restart skips the sweep
until 24 hours after completion. Missing, unreadable, invalid or future timestamps make it due
immediately. A stopped sweep or a failure to read the runs or repository list leaves it due.
Individual repository errors are logged and the sweep continues. If saving fails, the dispatcher
remembers completion until it restarts.

It covers every registered project's repository and the tooling ones.
In each main checkout `/srv/code/<repository>` it takes every linked worktree and removes it only
when all of these hold:

- it lies under `/srv/code/worktrees/<repository>/`, where engine runs make worktrees;
- no running run names it, by its working folder or its own tool calls, read as under
  [Claims](queue-claims.md#claims), relative names included; when any running run's log cannot be
  read, or the runs cannot be read at all, nothing is removed that day;
- its branch has a PR from this repository (a fork's PR of the same branch name counts for nothing)
  that is merged or closed, and none that is open;
- no file in it keeps it, by the rule below;
- its HEAD is that PR's last head or has no commit missing from `origin`.

One rule (`dirtyWhy`) decides which files keep a worktree, here and in the close-out after a merge.
An uncommitted or untracked file keeps it, and so does a `git status` that cannot be read. A
git-ignored file, such as a raw recording or a hand-made `.env`, keeps it too, and the line names up
to three of them. An ignored path does not count when one of these holds:

- a build, an install, a test or a lint run makes it again: it is, or lies in, a folder named
  `node_modules`, `_fresh`, `dist`, `.venv`, `__pycache__`, `.deno`, `.cache`, `.pytest_cache`,
  `.ruff_cache`, `test-results`, `playwright-report`, `.jscpd-report` or `.lighthouseci`, a folder
  whose name ends in `.egg-info`, or the folder `e2e/report` or `e2e/results`. A file or a link with
  such a name counts, and so does a `report` or `results` folder anywhere else;
- the main checkout has the same at the same path, byte for byte: a file for a file, a folder for a
  folder, and not one that a link in the main checkout leads to inside the worktree;
- it is a file whose encrypted copy, the same path with `.age` added, is tracked as a file in the
  worktree's commit, so it was decrypted from that copy. The two are not compared: an edit to the
  decrypted file that nobody encrypted again is lost with the worktree. This limit is known and
  accepted.

More than 50 ignored paths that no run makes again keep the worktree without any being compared,
and the line says there are too many to compare.

It removes the worktree with `git worktree remove`, never `--force`, so git itself refuses one with
changes. That deletes the worktree's ignored files too, which is why the rule above looks at them.
Then it deletes the local branch with `git update-ref -d` and the HEAD it checked as the
old value, so a branch that moved meanwhile stays; then it runs `git worktree prune`. Everything
else is kept, with one `sweep:` log line saying why. A worktree with no PR whose last commit is 14
days old or more is kept too, and the daily report lists it under "Obstacles" (`idleWorktrees`,
docs/engine-report.md).

Apart from the daily sweep, each start of the dispatcher clears the scratch folders a killed one
left in `~/.local/state/issuemill/pins`, where its git work in code runs
(`scratch-leftovers.ts`). It takes only a folder named as that code names one, holding nothing but
`tree` and `lock`, whose lock no live process holds, and removes git's record of its worktree too.
A folder it cannot remove is a `dispatcher:` log line and stays for the next start.
