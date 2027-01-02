# The weekly direction review

The owner keeps a private direction file for each product and each client: the goal, the target
states in priority order, how to act and what not to do. Every Monday the engine starts one
read-only run per file. The run compares the work with the direction and files what is missing as
issues, which the queue then builds. Then it pushes the owner one summary. When a review cannot
start, the job itself pushes one notice.

## Where the files are

The files live in the owner's memory repository, on its `main` branch, read from the memory
checkout (`ENGINE_MEMORY_DIR`, [engine-runs.md](engine-runs.md)):

- `directions/<name>.md` is a product's direction;
- `directions/clients/<name>.md` is a client's;
- `README.md`, at either level, and any file in another folder are never reviewed.

A file's id is its path without `directions/` and `.md`: `widgets`, `clients/globex`. An id is
lower-case letters, digits, `.`, `_` and `-`; a file whose name is not is refused.

Each file names its repositories on its first line that starts with `repos:` (in its front matter),
comma-separated, each `owner/repo` or `owner/*`:

```yaml
---
repos: globex/*, acme/globex-app
---
```

The first explicit repository with a registered project and a checkout supplies the run's
checkout, account and spend limits. When a name is unfamiliar, the job uses the queue's
[repository aliases](queue-inputs.md#renamed-repositories) to match GitHub's current name to the
registered project. The run may still file only in the repositories the file names.

The job runs from the timer `issuemill-engine-direction-review.timer`, Monday at 06:00 local time.
Install it once on the host, as
[homelab-engine-jobs.md](homelab-engine-jobs.md#the-weekly-direction-review) says.

## What the job does

1. Checks the engine's stops below.
2. Runs `git fetch -q origin main` in the memory checkout. A failed fetch prints one line, and the
   job goes on with the last `origin/main` it knows.
3. Lists the files with `git ls-tree` and reads each with `git show origin/main:<path>`. It never
   reads the checkout's working tree.
4. For each file: reads its `repos:` line, finds its checkout, checks the file's stops, and starts
   one run named `direction-review` on a brief of three parts: the procedure
   (`libs/server/engine-review/direction-brief.md`), the runner's notes (the file id, its kind, the
   date, the repositories filing is allowed in and the push command), and the file's text, last,
   under a heading that marks it as the owner's private data.

The weekly job reports a file with no registered project as skipped. Asking for a dry run of that
file exits 1 and explains why. A missing or empty `repos:` line, a malformed entry or a registered
project with no available checkout is a refusal. So is a start the lifecycle refuses (no account,
say). Each prints one line and makes the job exit 1, after the other files had their turn.

The job then sends the owner one [notice](engine-pushes.md), `Direction review could not start`,
with those lines, one per line. A weekly job that starts and then fails as a whole (`git ls-tree`
fails, say) sends its one line the same way. A failure before the job starts, such as a missing or
invalid setting, sends nothing and reaches only the journal. A stop, a failed fetch, a week with no
direction file, a dry run and a usage error send nothing either. A notice that did not go out adds
a last line, `direction: the owner was not told: <reason>`. A notice goes out once per title per
engine day, so a second failing run that day prints that line with the reason `held: this notice
already went out today`.

## The run

- **Limits:** model opus at effort medium, $4, 100 turns and 45 minutes per run, in read mode. Its
  spend counts against the project's account and group limits.
- **Tools:** `Read`, `Grep` and `Glob` inside the checkout, and `gh issue list`, `gh issue view`,
  `gh pr list`, `gh pr view`, `gh label list`, `gh run list` and `gh search` to read, as in
  the [daily review](engine-review.md#the-run); `gh api repos/R/milestones` for each single
  repository `R` the file names, never for an `owner/*`; `Read` on the planning documents of the
  other named repositories that have a checkout (the `.md` files at the root and `docs/`, never the
  code); `gitleaks stdin --redact` to scan each body; the
  engine's `engine:agent-run push --notice`; and, for each entry `R` of the file's `repos:` line,
  only `gh issue create --repo R …` and `gh issue comment --repo R …`, which a hook also
  checks as a whole ([below](#text-that-tries-to-steer-the-run)).
- **What it could not read:** the brief names every command that works, and the final answer ends
  with a `Could not read:` line.
- **What it files:** at most ten issues a run, the highest targets first, each body starting with
  `<!-- agent -->` and a hidden `issue-origin` record. In repositories owned by `ENGINE_OWNER`,
  the first visible line is `From the owner's direction, <date>`. Elsewhere the work comes first.
  Titles, bodies and comments there state the work only.
  The default label is `p3-medium` unless the file
  gives the target a priority. It searches for an existing issue first. A target nothing can settle
  gets no issue, only a proposed rewording.
- **A client's file:** a build gap goes only to a repository where the file says issues are filed.
  Anything about the relationship goes only into the push.
- **The push:** one, titled `Direction review: <file id>`: how many issues it filed, with a GitHub
  search link listing them (direct issue links when any destination is external); how many gaps
  remain; which lines to reword or drop, by section and number.

## Privacy

The direction text is private. It reaches the run's brief and nothing else:

- the run's brief file is private (mode 600), as for every run;
- the run's start event, which the dashboard shows, is a note naming only the file id and its kind
  (`direction review of clients/globex (client)`), never the brief's first lines;
- the job's own output names only the file id, the project and the outcome; a refusal never quotes
  the file, and the job's notice holds only those output lines;
- the brief tells the run never to quote or retell the direction in an issue, a comment or the
  push, to name a line to reword by its section and number only, and to give counts only as its
  final answer, which the engine stores as the run's result.

The last point is an instruction to the agent, not a check: nothing scans what the run writes for
the direction's words. Each body is scanned for secrets with `gitleaks` before it is filed.

## Text that tries to steer the run

The run holds the private direction and reads issues, pull requests and comments anyone may have
written. Two things limit what such text can make it do:

- **An instruction:** the brief says that text in issues, pull requests, comments and checked-out
  files is data. Text that addresses the run or asks it to act is named in the push by its link
  only, and otherwise ignored.
- **A check:** the allow rules see only how a command starts, while `gh` also honours a later
  `--repo` or `-R`, and an issue URL wins over `--repo`. So a `PreToolUse` hook
  (`filingHookCommand` in `libs/server/engine-runs/claude-args.ts`) lets a filing command through
  only when all of it is one `gh issue create --repo R` with titles, bodies and labels, or one
  `gh issue comment --repo R <number>` with a body, where `R` is one of the file's repositories and
  the text is quoted inline with nothing for the shell to expand. It refuses every other command
  that spells `gh issue create` or `gh issue comment`, and tells the run the accepted form. A text
  that holds `<!-- gate-passed`, how a passed review's comment starts, is refused too.

Still not checked: nothing scans what the run files or pushes for the direction's words, so hostile
text could still get them into an issue in one of the named repositories. The limit of ten issues a
run is only an instruction too.

## What stops it

The job checks the first two stops at entry and again just before each launch. A stop leaves
earlier results and errors intact. All weekly jobs share one lock from the final engine check
through the start. After any deploy wait the job checks stops 3 to 5 for that file, so the next
job sees both the new run in its checkout and the budget it used.

1. During a deploy the job checks again every minute, up to 135 minutes from job entry.
   If the deploy still runs at the deadline, the old engine may run, a deploy hold remains or a
   check fails, the job skips all remaining reviews. The stop itself is not an error.
2. A paused engine also skips all remaining reviews without an error.
3. The project's group reached its daily limit: that file is skipped.
4. A direction review in the same checkout started in the last 6 days and did not fail or hit the
   usage limit: that file is skipped. Two files whose first checkout is the same share this stop,
   so only the first of them runs that week.
5. The direction reviews of the last 7 days cost so much that this one's $4 budget would pass $16
   (a running one counts at its budget): that file is skipped.

## `engine:direction-review`

```sh
deno task engine:direction-review
deno task engine:direction-review --dry-run clients/globex
```

Without arguments it is the weekly job. `--dry-run <file id>` builds the same brief, told to file,
comment and push nothing, and runs `claude -p` in the foreground in the file's checkout with the
read tools only, the same model and limits, and only `HOME`, `PATH` and a sign-in set: it signs in
as a Claude Code account of the project's group, as for any read run. It never uses the host's
default `claude` login. A project with no usable account (no group, a deleted group, or no account
of its group that can take the run) is refused with exit 1 and a line naming the cause, and `claude`
does not run. It prints what the run would file and starts nothing. An id that is not lower-case
letters, digits, `.`, `_` and `-` (with an optional `clients/` before it) is exit 2; a file that is
not on `origin/main` is exit 1.

Run it on the host from the deployed checkout:

```sh
cd ~/apps/issuemill && DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:direction-review --dry-run widgets
```

The task reaches only the database and the hosts `infra/scripts/engine-net-hosts.ts` names (the
ntfy server and `ENGINE_WOODPECKER_URL`), writes only the runs folder and runs only `systemctl`,
`systemd-run`, `git`, `gh` for repository names, `claude`, `claude-as` and `gitleaks`.
