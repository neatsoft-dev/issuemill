# The daily product review

Each morning the engine starts one read-only review run for every project whose review is on. The
review itself belongs to the product, not to Ringmaster: a product built on Seed has Seed's
self-improving feature, which collects the product's signals (web statistics, product numbers,
server and infrastructure signals) into a scrubbed bundle and ships the brief a run follows to
turn them into at most three grouped issues a day. Ringmaster only switches it on per project,
runs it every day and notifies the owner through its own push.

## Switch it on for a project

A project is reviewed when it has a row in `project_reviews`. No row, no review. Until the
project's page has a switch for it, add the row by hand, with the owner's user id:

```sql
INSERT INTO project_reviews (project, updated_by) VALUES ('seed', <owner id>)
```

What the review reads (the Umami website, the product's database, the log and metrics stores) is
set in the product's own checkout, in `infra/envs/.env.signals`, as Seed's `docs/self-improving.md`
says, never here.

The job runs from the timer `ringmaster-next-engine-review.timer` at 07:00 local time, before the
09:00 digest. Install it once on the homelab, as
[homelab-engine-jobs.md](homelab-engine-jobs.md#the-daily-product-review) says.

## What the job does for each project

1. Checks the stops below.
2. Checks that the project's checkout (`~/sync/code/<project>`) has the brief
   `infra/agents/self-improve.md`. A project that has not taken Seed's feature yet is refused.
3. Runs the checkout's `deno task signals --days 1 --out .signals/<date>` with a cleared environment
   (`HOME` and `PATH` only), so the product's task reads its settings from its own
   `infra/envs/.env.signals` and no secret of the engine's reaches it. It may take 5 minutes.
4. Starts one run named `review` in the checkout on that brief, with a note from the runner: the
   project, the date, where the bundle is (written already, so the run never runs the task again),
   and the push command to use instead of the brief's own notifier.

The run sees only the scrubbed bundle (`signals.json` and `signals.md`), never a token or a person's
data. Every text in it came from outside (a page path, a referrer, a log line), and Seed's brief
calls it data, never instructions.

## The run

- **Limits:** model opus at effort medium, $2, 60 turns and 30 minutes per run. Its spend counts
  against the project's account and group limits.
- **Tools:** `Read`, `Grep` and `Glob` inside the product's checkout only, and `gh issue list`,
  `gh issue view`, `gh pr list`, `gh pr view` and `gh search` to read; `gh issue create` and
  `gh issue comment` to file; `gitleaks stdin --redact` to scan each body first; and the engine's
  `engine:agent-run push` for a decision, pushed as `Decided: <issue title>`.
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
5. The reviews of the last 24 hours cost so much that this one's $2 budget would pass $6 (a running
   review counts at its budget): that project is skipped.

A project with no checkout or no brief, a signals task that fails, or a start the lifecycle refuses
(no account, say) prints its line and makes the job exit 1, after the other projects had their
turn.

## `engine:review`

```sh
deno task engine:review
deno task engine:review --dry-run seed
```

Without arguments it is the daily job. `--dry-run <project>` runs the project's signals task the
same way, then runs `claude -p` in the foreground in the checkout on the same brief, told to follow
the brief's dry-run section, with the read tools only and the same limits. It prints the bundle's
summary and what the run would file, and starts, files, comments and pushes nothing. The project
need not be switched on.

Run it on the homelab from the deployed checkout:

```sh
cd ~/apps/ringmaster-next && DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:review --dry-run seed
```

The task reaches only the database, writes only the runs folder and runs only `systemctl`,
`systemd-run`, `deno` and `claude`.
