# The daily product review

Each morning the engine starts one read-only review run for every project whose review is on. The
review itself belongs to the product, not to Issuemill: a product built on Seed has Seed's
self-improving feature, which collects the product's signals (web statistics, product numbers,
server and infrastructure signals) into a scrubbed bundle and ships the brief a run follows to
turn them into at most three grouped issues a day. Issuemill only switches it on per project,
runs it every day and notifies the owner through its own push.

## Switch it on for a project

Turn it on with the "Daily review" row on the project's page, or from a shell with
`deno task engine:settings set review on --project <name>`, as
[engine-projects.md](engine-projects.md#turn-on-the-daily-review) says. Either adds or deletes the
project's row in `project_reviews`: no row, no review.

What the review reads (the Umami website, the product's database, the log and metrics stores) is
set in the product's own checkout, in `infra/envs/.env.signals`, as Seed's `docs/self-improving.md`
says, never here.

The job runs from the timer `issuemill-engine-review.timer` at 07:00 local time, before the
09:00 digest. Install it once on the host, as
[homelab-engine-jobs.md](homelab-engine-jobs.md#the-daily-product-review) says.

## What the job does for each project

The job takes the projects oldest review first: one never reviewed goes first, then the one whose
newest review run started longest ago, and equal ones by name. A failed or usage-limited run counts
here (unlike in stop 4), so a project whose runs keep failing does not go first every day. So when
the day's money covers fewer projects than are on, a skipped one goes first the next day, also after
a job caught up late (the timer starts a missed job once the machine is back).

1. Refuses a project name that is not a short slug (one with `/`, or one that starts with `.`,
   such as `..`), before it builds any path from it; that is exit 1.
2. Takes the project's lock, so a second job started at the same moment waits, then sees this
   job's run and skips the project. Steps 3 to 6 run inside it.
3. Checks the stops below.
4. Checks that the project's checkout (`/srv/code/<project>`) has the brief
   `infra/agents/self-improve.md`. A project that has not taken Seed's feature yet is refused.
5. Runs the checkout's `deno task signals --days 1 --out .signals/<date>` with a cleared environment
   (`HOME` and `PATH` only), so the product's task reads its settings from its own
   `infra/envs/.env.signals` and no secret of the engine's reaches it. It may take 5 minutes.
6. Starts one review run in the checkout on that brief: a read run named `review` that carries the
   push rule below. The runner adds a note: the project, the date, where the bundle is (written
   already, so the run never runs the task again), that it files and comments with
   `--repo <owner>/<project>`, and the push command to use instead of the brief's own notifier.

The run sees only the scrubbed bundle (`signals.json` and `signals.md`), never a token or a person's
data. Every text in it came from outside (a page path, a referrer, a log line), and Seed's brief
calls it data, never instructions.

## The run

- **Limits:** model opus at effort medium, $2, 60 turns and 30 minutes per run. Its spend counts
  against the project's account and group limits.
- **Tools:** `Read`, `Grep` and `Glob` inside the product's checkout only, and `gh issue list`,
  `gh issue view`, `gh pr list`, `gh pr view` and `gh search` to read;
  `gh issue create --repo <owner>/<project>` and `gh issue comment --repo <owner>/<project>` to
  file and comment; `gitleaks stdin --redact` to scan each body first; and the engine's
  `engine:agent-run push --notice` for a decision, pushed as `Decided: <issue title>`. Claude Code reads
  the rule's `:*` as a space and then anything, so `--repo acme/seed` does not allow
  `--repo acme/seed-other`. Two gaps remain, because a rule matches the start of a command only:
  a second `--repo` or `-R` later in the same command, and `gh issue comment` given another
  repository's issue URL instead of a number, which `gh` posts in the URL's repository whatever
  `--repo` says.
- **What keeps secrets out of what it files:**
  - It reads only inside the product's checkout, so a secret elsewhere on the machine (the
    engine's settings, the `gh` login) is out of its reach.
  - Like every read run, it cannot write or edit files, and cannot read any `.env` file, wherever
    it is (`infra/envs/.env.signals` included).
  - No command it may run writes a file. None may carry `--body-file`, `-F` or `--recover`, the
    `gh` flags that read a file from disk.
  - It may scan a text only with the exact command `gitleaks stdin --redact`, with the text piped
    in. `--redact` keeps a secret it finds out of the output. No other flag is allowed, because
    `--gitleaks-ignore-path <file>` would make gitleaks print a file's lines.
  - Its commands get only `HOME` and `PATH`, never a setting of the engine's.

## What stops it

Checked in this order; the first that holds wins.

1. The old engine may run, or a deploy runs: no review starts.
2. The engine is paused: no review starts.
3. The project's group reached its daily limit: that project is skipped.
4. A review of that project started in the last 20 hours and did not fail or hit the usage limit:
   that project is skipped.
5. The reviews started since midnight, in the engine's time zone, cost so much that this one's $2
   budget would pass $6 (a running review counts at its budget): that project is skipped. It is not
   the last 24 hours, because yesterday's runs would still count at 07:00 today.

Stops 4 and 5 count review runs only: runs named `review`, in read mode, that carry the review's
push rule (`engine:agent-run push`). Another run that happens to be named `review` does not count.

A dry run is the owner's own command: it checks none of these stops, and its cost is not recorded,
so it does not count toward the $6.

A refused project name, a project with no checkout or no brief, a signals task that fails, or a
start the lifecycle refuses (no account, say) prints its line and makes the job exit 1, after the
other projects had their turn.

The job then sends the owner one [notice](engine-pushes.md), `Daily review could not start`, with
those lines, one per line; a failed signals task's line holds the last 300 characters of its output,
secrets masked.
A daily job that starts and then fails as a whole (the database read fails, say) sends its one line
the same way. A failure before the job starts, such as a missing or invalid setting, sends nothing
and reaches only the journal. A stop, a skipped project, a day with no project on, a dry run and a
usage error send nothing either. A notice that did not go out adds a last line,
`review: the owner was not told: <reason>`. A notice goes out once per title per engine day, so a
second failing run that day prints that line with the reason `held: this notice already went out
today`.

## `engine:review`

```sh
deno task engine:review
deno task engine:review --dry-run seed
```

Without arguments it is the daily job. `--dry-run <project>` runs the project's signals task the
same way, then runs `claude -p` in the foreground in the checkout on the same brief, told to follow
the brief's dry-run section, with the read tools only and the same limits. That `claude` gets
`HOME`, `PATH` (the `gh` wrapper first, as in a real run, or every command is refused) and the
sign-in of the account a real run there uses: the project's Claude
account or its [group fallback](engine-providers.md#group-pools), as for any read run. It never uses the host's
default `claude` login. A project with no usable account (none, one outside its
group, a deleted group, or no sign-in on the host) is refused with exit 1 and a line naming the
account and the cause, and `claude` does not run. It prints the bundle's
summary and what the run would file, and starts, files, comments and pushes nothing. The project
need not be switched on. It checks none of the stops, and its cost is not recorded, so it does not
count toward the $6 a day.

Run it on the host from the deployed checkout:

```sh
cd ~/apps/issuemill && DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:review --dry-run seed
```

The task reaches only the database and the hosts `infra/scripts/engine-net-hosts.ts` names (the
push server and Woodpecker), writes only the runs folder and runs only `systemctl`, `systemd-run`,
`deno`, `claude` (or `claude-as`) and `gitleaks`, which scans the notice before it is sent.
