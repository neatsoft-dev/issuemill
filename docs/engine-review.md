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
[engine-projects.md](engine-projects.md#turn-on-the-daily-review) says. A `project_reviews` row
under any name sharing a verified repository ID schedules one review under the sole live name,
or the last name paused when all are paused. Without a clear owner, the job skips that repository
and keeps its settings. Names without a verified ID keep independent switches.

What the review reads (the Umami website, the product's database, the log and metrics stores) is
set in the product's own checkout, in `infra/envs/.env.signals`, as Seed's `docs/self-improving.md`
says, never here.

To let the review open pages of the product's site, add the site's host to that same file:

```sh
SIGNALS_SITE_HOST=example.com
```

It is one lower-case host name with a dot, without scheme, port, path or wildcard; `www.example.com`
is another host than `example.com`, so name the one the site answers on. Without the file or the
key, or with a blank value, the review opens no page. The runner reads this one key from the file
and no other. It accepts one `KEY=value` per line, not a value over several lines or Windows line
endings. A file it cannot parse stops that project's review, and the notice names the file.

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
   So is one whose `SIGNALS_SITE_HOST` is set and is not one host name; the line does not repeat
   the value.
5. Runs the checkout's `bun run signals --days 1 --out .signals/<date>` (when `package.json` defines
   `scripts.signals`) or `deno task signals --days 1 --out .signals/<date>` with a cleared
   environment
   (`HOME` and `PATH` only), so the product's task reads its settings from its own
   `infra/envs/.env.signals` and no secret of the engine's reaches it. It may take 5 minutes.
6. After any deploy wait, checks that the review is still on and checks stops 3 to 5 again.
   If eligible, starts one review run in the checkout on that brief, a read run named `review` that
   carries the push rule below. The runner adds a note: the project, the date, where the bundle is
   (written already, so the run never runs the task again), that it files and comments with
   `--repo <owner>/<project>`, and the push command to use instead of the brief's own notifier. With
   a site host, the note also gives `https://<host>`, to check targets about the live site there,
   and says never to put words of the owner's direction in an address.

Of the product's signals the run sees only the scrubbed bundle (`signals.json` and `signals.md`),
never a token or a person's data. With a site host it also sees the pages it opens there, without
any sign-in. Every text in the bundle came from outside (a page path, a referrer, a log line), and
Seed's brief calls it data, never instructions.

## The run

- **Limits:** model opus at effort medium, $2, 60 turns and 30 minutes per run. Its spend counts
  against the project's account and group limits.
- **Tools:** `Read`, `Grep` and `Glob` inside the product's checkout only, and `gh issue list`,
  `gh issue view`, `gh pr list`, `gh pr view`, `gh label list`, `gh run list` and `gh search`
  to read, and exactly `gh api repos/<owner>/<project>/milestones`, because `gh api` with any other
  argument could write;
  `gh issue create --repo <owner>/<project>` and `gh issue comment --repo <owner>/<project>` to
  file and comment; `gitleaks stdin --redact` to scan each body first; and the engine's
  `engine:agent-run push --notice` for a decision, pushed as `Decided: <issue title>`.
  Filing also passes
  [the direction review's hook](engine-direction-review.md#text-that-tries-to-steer-the-run):
  one plain command to the product's own repository, its text quoted inline, and never the comment
  a passed review leaves (`<!-- gate-passed`), so hostile text cannot forge a review.
- **What it could not read:** the runner's note names every command that works, and has the run end
  its final answer with a `Could not read:` line.
- **Pages:** with a site host, also `WebFetch` on `https://<host>` only. The allow rule
  `WebFetch(domain:<host>)` is not enough on its own, because Claude Code also opens a built-in
  list of documentation hosts without asking. So the run gets a `PreToolUse` hook that refuses
  every address that does not start `https://<host>/` or equal `https://<host>`: `http`, another
  subdomain, a port and upper case are refused too.
- **What keeps secrets out of what it files and fetches:**
  - An address it opens is text that leaves the machine. The hook lets it reach the product's own
    host only, so hostile text in the signals cannot make the run send the owner's direction to
    another server inside an address.
  - It reads only inside the product's checkout, so a secret elsewhere on the machine (the
    engine's settings, the `gh` login) is out of its reach.
  - Like every read run, it cannot write or edit files, and cannot read any `.env` file, wherever
    it is (`infra/envs/.env.signals` included), nor the folder of the key that opens the product's
    encrypted settings (`AGE_KEY`).
  - No command it may run writes a file. None may carry `--body-file`, `-F` or `--recover`, the
    `gh` flags that read a file from disk.
  - It may scan a text only with the exact command `gitleaks stdin --redact`, passing the text on
    stdin (for example with a heredoc `<<'EOF'`, no pipe). `--redact` keeps a secret it finds out
    of the output. No other flag is allowed, because `--gitleaks-ignore-path <file>` would make
    gitleaks print a file's lines.
  - Its commands get only `HOME` and `PATH`, never a setting of the engine's.

## What stops it

The job checks the first two stops at entry and again just before each launch. A stop leaves
earlier results and errors intact. The other checks apply to each project separately.

1. During a deploy the job checks again every minute, up to 135 minutes from job entry.
   If the deploy still runs at the deadline, the old engine may run, a deploy hold remains or a
   check fails, the job skips all remaining reviews. The stop itself is not an error.
2. A paused engine also skips all remaining reviews without an error.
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

A refused project name, a project with no checkout or no brief, a `SIGNALS_SITE_HOST` that is not
one host name, an env file that does not parse, a signals task that fails, or a start the lifecycle
refuses (no account, say) prints its line and makes the job exit 1, after the other projects had
their turn.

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
deno task engine:review --check-briefs
```

Without arguments it is the daily job. `--check-briefs` is a read-only preflight to run after
enabling daily review or changing checkouts, before the next 07:00 run. It visits every enabled
project and verifies checkout and `infra/agents/self-improve.md` availability only: it does not
check `bun run signals` / `deno task signals`, `infra/envs/.env.signals`/`SIGNALS_SITE_HOST`, stops,
or account
sign-in. It runs no signals task or agent, sends no notice, writes nothing, and never prints file
contents, absolute paths, or raw errors. A missing checkout and a missing brief each print a
distinct message with the next step, and an invalid project name fails before any filesystem access.
It exits 0 for an empty enabled list (printed explicitly) or when every enabled project is healthy,
and exits 1 if any project fails. `--dry-run <project>` runs the project's signals task the
same way, then runs `claude -p` in the foreground in the checkout on the same brief, told to follow
the brief's dry-run section, with the read tools only (and, with a site host, the same fetch rule
and hook as the real run) and the same limits. That `claude` gets
`HOME`, `PATH` (the `gh` wrapper first, as in a real run, or every command is refused) and the
sign-in of the account a real run there would start on, a Claude Code account of the project's
[group](engine-providers.md#group-pools). It
never uses the host's default `claude` login. A project with no usable account (none, one outside
its group, a deleted group, or no sign-in on the host) is refused with exit 1 and a line naming the
account and the cause, and `claude` does not run. It prints the bundle's
summary and what the run would file, and starts, files, comments and pushes nothing. The project
need not be switched on. It checks none of the stops, and its cost is not recorded, so it does not
count toward the $6 a day.

Run it on the host from the deployed checkout:

```sh
cd ~/apps/issuemill && DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:review --check-briefs
cd ~/apps/issuemill && DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:review --dry-run seed
```

The task reaches only the database and the hosts `infra/scripts/engine-net-hosts.ts` names (the
push server and Woodpecker), writes only the runs folder and runs only `systemctl`, `systemd-run`,
`deno`, `bun`, `gh`, `claude` (or `claude-as`) and `gitleaks`, which scans the notice before it is
sent.
