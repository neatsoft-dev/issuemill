## When a pass runs

The dispatcher, `deno task engine:dispatch`, runs passes on the host, the way the old
dashboard's dispatcher runs the old tick
([homelab-engine-jobs.md](homelab-engine-jobs.md#the-engine-dispatcher)). Every 15 seconds it
reads the running lead and planning runs of both engines (the mirror's `engine_runs` and this
instance's `runs`), the project limits and the pause (the own ones with a live project, else the
mirror's), each group's daily limit and the mirrored `max_leads` setting. A slot is free when
the engine is not paused, the overall ceiling is not full, and some registered project runs fewer
lead slots than its limit, counted as the tick counts them. A live project at zero always has
room under its own limit. A tooling project outside the registry needs an explicit limit row.
With a free slot, a pass runs on the first read, at once after a settings
change, 10 seconds after a lead run ends, and every 5 minutes while the slot stays free. With no
free slot, a pass still runs every 10 minutes, so what waits on the owner stays fresh. The mirror
copies the old engine every 5 minutes, so a pass can come that much after the old engine's. A
failed read is one `dispatcher: signals not read: <category>`
line, logged once until a read succeeds
again (`dispatcher: signals readable again`) or the category changes.

If a pass launches new work and skips more candidates at the two-start cap, the dispatcher
requests one fresh pass on the first poll at least a minute after the launches finish. This
lets the 60-second CPU pressure reading reflect the new load. The pass still needs a free slot
and waits for any lead rest. Any intervening pass clears the request.

When the dispatcher loop or its pass catches an error, the line it logs names the operation and one
of a fixed set of categories (`failureCategory` in `libs/server/engine-queue/failure.ts`), never the
error's own text, which can hold private input. A message this codebase wrote for the log
(`DiagnosticError`), such as `the dispatcher is stopping: …`, is printed as it is. Lines that other
modules log to the same journal are not covered. A failed GitHub call names its cause: `GitHub: rate
limited`, `timed out`, `not signed in`, `not found or no access`, `access refused`, `server error`,
`not reached`, or `call failed` for nothing known. To find the cause behind
`unexpected error` or `GitHub: call failed`, run the operation again by hand.

With `GH_TOKEN` set ([where it comes from](homelab-engine-jobs.md#github-sign-in-after-a-reboot)),
the dispatcher makes the merge pass's GitHub reads over HTTP in its own process
(`libs/server/engine-queue/github-http.ts`), which takes half the time of a `gh` process per read.
Writes and every other read stay on `gh`, as do all reads without the token. An unchanged REST
answer is reused by its ETag, which costs no quota.

A repository's open issues are read over REST with `gh api`, token or not, not with `gh issue list`,
which costs GraphQL points each time. The owner's issues for planning and the issues for "Waiting on
you" come from that one read, pull requests dropped from it. Over HTTP each page is kept with its
ETag and its link to the next page, and a list that fails on any page fails as a whole.

### When GitHub's requests run out

GitHub gives the account 5,000 REST requests and 5,000 GraphQL points an hour, shared by the engine,
its runs and every other session. Each has its own pause, and one never stops the other.

The client reads `x-ratelimit-remaining` and `x-ratelimit-reset` from every answer it gets over
HTTP, REST's and GraphQL's apart (`libs/server/engine-queue/github-rest.ts`). The headers are the
authority: `gh api rate_limit` can disagree with them, so nothing asks it. Once an answer says none
is left, that resource is paused until the reset, and a call fails without leaving the machine.
For GraphQL these are `gh issue`, `gh pr`, `gh search prs` and `gh api graphql`, and the error names
the command and the UTC retry time. For REST they are `gh api`, `gh run` and `gh label`, which fail
as GitHub's own refusal does, so a pull request whose reads were skipped is held, never merged.
Handoffs wait without caching an answer if checks hit the limit.

`gh` prints no headers, so a refused call through it starts a pause of one minute. Each further
refusal doubles it, to at most 5 minutes, and a call that succeeds sets it back to one minute.
Refusals of calls sent together count once. A secondary rate limit starts no pause. A restarted
process knows of no pause until its first refusal.

With fewer than 1,000 REST requests or GraphQL points left (`REST_LOW`), the rest is kept for merges
until the reset: no full [gate sweep](queue-pass.md) starts, while the searches owed to a waiting
merge go on, and the [transcript import](engine-import.md#pr-stats) asks GitHub nothing.

Each poll keeps the shortage in the `tick_push_marks` row `github_rest`
(`libs/server/engine-queue/github-outage.ts`) and clears it at the reset. The import reads it. Only
used-up REST requests make Now show "GitHub requests are used up until 06:20" and send the owner one
push of kind notice per outage, tried again every 5 minutes if it did not go out. The push for
[failed `gh` reads](queue-pushes.md#trouble-pushes) is not sent while REST is used up. A pause
started without headers has no known reset, so nothing names one: Now says nothing of it, and the
push, which then names none, goes out only if calls are still refused 5 minutes after the first
refusal. Headers that arrive before that give the one push its time.

The dispatcher logs each upcoming reset, GraphQL's and REST's, once. On the first poll at or after
reset it requests a fresh pass, subject to the usual slot and rest limits. If a pass is running,
one follow-up waits for it to finish. The new pass reads overlap again, so an unreadable dependency
still prevents a start.

### Outages and the merge chain

When no tick has committed for an hour, the dispatcher sends one urgent push
([trouble pushes](queue-pushes.md#trouble-pushes)).

A pass ends once its starts are done. What it leaves,
[merge on green](queue-merge.md#merge-on-green) and the release steps, runs on one chain per
repository, so a slow repository delays only itself (spy4x/issuemill#3435). At most 8 repository
jobs run at once across all repositories (`MERGE_LANES` in
`libs/server/engine-queue/merge-green.ts`).
Each repository has at most one running job, one waiting pass job, one waiting merge step and one
waiting job that continues another. A newer pass's job for a
repository replaces its waiting pass job, which never runs
(`dispatcher: a waiting merge chain for <repo> is dropped for a newer pass's`), since the newer
tick read fresher candidates. A replaced swept job releases its sweep time for that repository
only, so the next pass searches it again. Each repository's release steps run after its merges on
the same chain, scoped to that repository, so a release merge and an ordinary merge of the same
repository never overlap. A repository with pending releases or eligible batches gets a job even
when no pull request is ready, and runs only its release steps unless it has merge candidates, is
covered by a clean partial search, or has remembered pull requests on a full sweep.

A job that ends on its [time limit](queue-merge.md#merge-on-green) with pull requests it never
inspected queues one more job for its repository
(`dispatcher: merge chain <repo> continues, <n> PR(s) still to inspect`). That job is a merge step,
described below: it reads the repository's pull requests again, looks first at those left over, and
starts no lead run. It runs after the repository's waiting step and pass job, and after the other
repositories that are ready. Nothing is queued when every pull request left over was inspected and
only waits for a turn, when the job inspected nothing that the jobs before it had not, or when it
counted a failed try, such as a merge GitHub refused, since those limits expect the time of a pass
between two tries. A job already waiting from before such a try still runs. A merge step in which a
GitHub call failed queues nothing either. A pause, a deploy or a stop ends it as it ends any merge
step.

Recovery and the pushes run on a small single-flight chain of their own right after the starts,
not gated by the 8 repository slots and not waiting for any merge. `busySince` reports the start
of the oldest running job across all chains, so one job running past 2 hours still stops watchdog
pings while other repositories keep merging. A job that fails is one
`dispatcher: merge chain failed: <category>` line, and the next one still runs. Each repository
job logs its start and finish with active count, limit, wait time, wait reason (`none`,
`same-repo`, or `limit`), and duration.
On a stop, no chain starts (`dispatcher: stopping, no merge chain starts`), waiting jobs are
cleared (`dispatcher: stopping, the waiting merge chain never runs`), and the dispatcher exits once
every running job finishes. Merges that throw are one `dispatcher: merge step failed: <category>`
line, and the release steps still run. When the check before the release steps throws, those
steps wait for the next pass.

The dispatcher also merges as soon as main passes. Every 15 seconds, unless the engine is paused, it
reads the last ten Woodpecker pushes to `main` of each live project that has merge on green on and
no stop. If the commits differ, it asks GitHub for the tip of `main` and watches only the newest
pipeline for that commit. If it cannot verify a match, it waits for the next poll. One query reads
the tips of all these repositories, at most once per poll; one that GitHub cannot read holds back
no other. Before it cancels an older pipeline, it asks for that repository's tip once more.
Once a merge step is queued, unchanged pushes need no further tip lookup unless the step
needs a retry or an older push on another commit is still pending or running.
On the second poll that sees the same newest pipeline passed (the
wait gives Woodpecker time to post the status to GitHub), it runs a merge step for that repository
alone: it reads that repository's gate-passed PRs and merges them by the rules below, with no tick,
no release steps and no pushes, and starts no lead run (`dispatcher: main's check passed in <repo>,
merge step for it`). A step in which GitHub failed is tried again on the next polls, 3 tries in all,
then the next pass takes over. One in which GitHub refused a merge is not, so a PR's refusal counts
once. After a restart the dispatcher has seen nothing, so a pipeline that passed earlier starts one
step too, and a check that finished meanwhile is not lost. A step runs on that repository's merge
chain, so two merge parts for the same repository never run at once: it waits for the job in hand
and runs before a waiting pass job for that repository, and neither replaces the other. A read that
fails or finds no pipeline is tried again at the next poll. Two limits remain: a step can wait for
its repository's job in hand (or for one of the 8 global slots), and a PR that turns green after
main passed waits for the next pass.

### Quota history

Seven days of weekly readings are kept in `engine_quota_history`, one timeline per provider,
subscription and model pool. The `all` pool covers every model. Its sources are a run's stream,
an agent's files on the host, the Claude ping and the Codex plan read. These readings are saved
with `engine_usage` in one transaction. Antigravity plan reads write only the two pool timelines.

For live projects the dispatcher checks Codex's `all` pool with the free
`account/rateLimits/read` request to `codex app-server`. It starts no turn and has no paid
fallback. A weekly reading less than six minutes old and before reset skips the request.
A session reading alone does not count. Future dates count as stale. An owner pause, a sign-in
hold or a failure hold skips the account. A timeout (15 seconds), failure, missing week or week
without a future reset adds nothing and follows the Claude retry schedule below. The dispatcher
dates the reading at request start. A valid week alone keeps an unexpired session.

Overlapping Codex polls share one pass. A due hold check and a due weekly read for the same
Codex subscription share one reply or failure. Only an explicit quota mapping joins different
account names. Separate reads run in sequence to avoid racing token refreshes. A refill must
pass the [hold checks](#a-refusal-at-the-usage-limit) before it can clear a hold. An ordinary
weekly reading never clears one.

The Antigravity reader uses only `agy usage --json` and accepts a successful response with zero
turns. It reports the percentage used in `gemini-weekly` and `3p-weekly` separately to the nearest
hundredth of a percentage point, ignoring five-hour windows. History keeps that precision. A null
reset leaves the reset unknown. An invalid, expired or duplicate weekly bucket leaves that pool
unknown. After 15 seconds the reader requests cancellation and discards late results.

The dispatcher reads once per verified Antigravity login used by live projects. Outside the retry
wait, it skips a read when both `gemini` and `3p` have observations less than six minutes old and
neither has reached a known reset. It dates both at request start. If a pool is missing or its
timeline rejects the reading, the dispatcher saves any accepted pool and follows the same retry
schedule as a failed Claude ping, even while a pool is stale. A failed or empty reply adds nothing.
The host rechecks the sign-in and subscription settings before launch. If the chosen account
disappears or changes login during the read, the dispatcher discards the reply.

- **Aliases.** `engine_accounts.quota_primary` names the login whose quota an account shares; only
  verified Antigravity aliases have one. They write and read one timeline and keep their own
  `engine_usage` rows. A removed or remapped alias reads under its own identity at once; the old
  timeline stays until it expires. An account that is not offered saves usage without history.
- **Rows and gaps.** A row is one stretch of equal readings: `first_at` when first seen, `last_at`
  its freshness. When an equal reading within 15 minutes crosses into a later 15-minute UTC bucket,
  `quarter_ends` appends the previous `last_at`, keeping the exact last accepted observation time of
  each completed earlier bucket without losing the compact stretch row. Pre-migration rows have
  `quarter_ends = NULL`: their `first_at` and `last_at` remain exact observations, interior hours
  are not recoverable and are never invented, and a later equal reading crossing a 15-minute
  boundary starts a new row. Equal readings more than 15 minutes apart start a new row, so the gap
  stays visible. Each accepted refill starts a row marked `refill`, even at the same percent and
  reset. Later equal readings extend that row without moving the confirmation time. Older rows that
  combined a refill with earlier readings cannot recover the exact confirmation time.
- **Ordering.** History ignores observations older than `last_at`, earlier resets and unconfirmed
  drops within a known window. Undated replays of the latest reading (same percent and same or
  missing reset) are ignored and never extend `last_at` or add a row. Unverified lower weekly
  readings from run streams or host files are ignored. Fresh provider reads (`Ping`, Codex
  `PlanRead`) confirm a lower weekly reading at the same future reset as one refill when no active
  hold blocks the subscription and no newer reading arrived; unexpired sessions stay intact and
  missing sessions stay unknown. Codex also requires `ordinaryUsageAllowed === true` with no limit
  or spend control reached. A refill must be newer than the latest observation. A marked row
  ignores replays at the same instant and readings that omit its known reset. Distinct ordinary
  readings in the same millisecond keep their write order. When history rejects a reading, the
  account keeps its previous usage and any hold stays in place.
- **Retention.** A sample is kept for seven days after `last_at`; reads leave older ones out and the
  nightly cleanup deletes them. A row holds no credential, prompt, run, project or group.

#### Reading the history

`GET /api/engine/quota` (`readQuotaPools`, `libs/server/engine-runs/quota-pools.ts`) answers
`{ now, pools }`: one row per subscription and model pool, never one per alias. Anyone below
operator gets 404. No screen reads it yet.

- **Who sees what.** `?group=<id>` and the viewer's groups choose the accounts, as on
  [Limits](limits-page.md). `accounts` names the offered accounts in that scope that share the
  allowance. Accounts of no group, or of a deleted one, need an administrator. The
  subscription's key can be the name of a hidden account, so the answer leaves it out. It does not
  say that hidden accounts share the allowance either.
- **Weekly comparison.** `compareWeek` (`libs/domain/engine/quota-week.ts`) is the calculation that
  places runs. Every row uses the same server time, `now`. `elapsed` is the percent of the plain
  seven days gone. `expected` is the percent an even pace would have used, counted from the
  confirmed refill and with promotions. `pace` is the percent per hour the
  [ranking](queue-limits.md#the-ranking) uses, 0 when on or ahead of pace.
- **State.** `state` is 1 for a current reading, 2 for a stale one (more than 15 minutes old, dated
  in the future or past its reset), 3 for a reset that is unknown or more than a week ahead and 4
  for no reading in seven days. Only a current reading has `expected` and `pace`; the others have
  `null`, never 0. Each pool the provider reports has a row, also when it has no reading.
- **Later times.** `reading` holds the last reading's time, percent and expected reset, the
  confirmed refill and the week's promotions. Pass it to `compareWeek` with a later time to update
  the row without another read. A promotion appears once it has started, so that takes a new read.
- **History.** `history` lists seven days of stretches, oldest first, each with `firstAt`, `lastAt`,
  the exact percent, the expected reset, whether the provider confirmed a refill at `firstAt` and
  optional `quarterEnds` (omitted when empty or from a pre-migration row). A passed deadline is not
  a refill. Times between two stretches had no reading. `recoverLocalHourObservations`
  (`libs/domain/engine/quota-hours.ts`) projects stretches onto distinct local hours (including
  fractional timezone offsets and DST fall-back repeated hours) using only `quarterEnds` and
  `lastAt`; for pre-migration rows without `quarterEnds` spanning multiple buckets, only `firstAt`
  and `lastAt` are exact and intervening hours are never invented.

The read only queries the database. It asks no provider, starts no run and changes no account.

#### Weekly promotions

The server can pass a fourth argument to `readQuotaPools`, an array of `QuotaPromotion` records.
It defaults to empty. Supply only a provider confirmation (`evidence: "provider"`) or a promotion
explicitly recorded by the operator (`"explicit"`). A possible reset or a change in usage is
insufficient. Each record names the provider, verified primary login (`subscription`) and exact
pool, with `start` and `end` dates, a finite allowance `multiplier` above one and a
`providerAdjusted` flag. Set it to true if the percentage already includes the benefit.

`reading.promotions` lists those that started by the read, ended ones included, clipped to the
current week and its latest confirmed refill. Identical terms count once, and a reading that already
includes the benefit adds none. Conflicting terms give `null`: the pace is then unknown and
dispatch gives the account no urgency. Percentages stay as reported. A multiplier applies only
within its interval, never to cumulative usage for the whole week.

### The start lock

Tick, recovery and merge starts share one lock. Before claiming a queue item and again under the
run insertion lock, the dispatcher checks the pause, project stops, account and group holds, lead
limits and running runs. An eligible reserve can take a held account's place. If a check fails or
cannot be read, no worker starts. A claimed item returns to the queue with its attempt count intact.
The conditional queue claim lets only one starter take the item.

A launch holds the shared lock for at most 5 minutes (`LAUNCH_DEADLINE_MS`): past it, one line
`starter: the launch of <issue> ran past 5 minutes, so the next start goes on` is logged and the
next start goes on; the slow launch is not cancelled. A lead that ends while a pass runs gets one
follow-up pass.

Before each read, the dispatcher records the accounts whose token file is non-empty in
`engine_accounts`; a failed recording is one
`dispatcher: accounts not recorded: <category>` line, and the
read below still runs. Then, for each Claude account a live project runs on with no reading younger
than 6 minutes (a run's or its own), it pings that account through its command
([Accounts](#accounts)), all such accounts at once:
`<command> -p "Reply with OK." --model haiku --output-format stream-json --verbose
--no-session-persistence --max-turns 1`, killed after 60 seconds. It takes the last
`rate_limit_event` of the ping's stream, the event a run reports, with the run's parser: the
weekly window, and the session window when the event has one. An event with no weekly window is a
failed read. Its child gets only the variables a run keeps (`PATH`, `HOME`, `USER`,
`XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`), so an `ANTHROPIC_API_KEY` in the dispatcher's
environment never reaches it; an account without a command gets its own sign-in too, from its
files, as a run does (`usageRun` in `engine-dispatch.ts`). Per account, after a success it waits 6
minutes; after a failed read or write it tries again 1 minute later, up to 3 times; when those 3
retries fail too, it waits 6 minutes once, then the retries start again, until a success resets
the count. A failed read or write keeps that account's stored reading, never skips the poll or
another account's read, and is one `dispatcher: usage not refreshed: <account>: <reason>` line
(several failed accounts share the line, split by `; `), where the reason is one of these:

- `<command> timed out after 60 s`: the ping was killed.
- `<command> failed with exit code <n>`: it exited non-zero, or never started, with no weekly window
  in its stream (a weekly window counts whatever the exit code, since at the weekly limit the CLI
  may exit 1 with the reading printed).
- `<command> printed no weekly usage`: it exited 0 with no `rate_limit_event` holding a weekly
  window, so the stream's shape changed and the parser needs a look.
- `no sign-in: <cause>`: the account has no command and no sign-in file the run could use.
- `<category>`: a start or a database write threw ([the categories](#when-a-pass-runs)).

An Antigravity login's reason is one of these:

- `agy could not start`: such as `agy` missing or not in the task's `--allow-run` list.
- `agy timed out after 15 s`: the read was cancelled.
- `agy failed with exit code <n>`: it started and failed.
- `agy printed an unexpected reply`: over 64 KiB, not JSON, or not a successful zero-turn usage
  reply.
- `agy printed no weekly usage`: the reply is valid and neither weekly pool can be read.
- `partial weekly usage`, `rejected weekly usage`: one pool was saved, but the other was missing or
  a timeline refused a reading.
- `no sign-in: <cause>`: the host no longer has that login.
- `<category>`: a start or a database write threw.

Then it records whether pushes are on and sends the test pushes the API recorded
([push state and test pushes](engine-pushes.md#push-state-and-test-pushes)); a failure there is a
`dispatcher:` line too and never skips the poll.

### Dry run

`deno task engine:tick --dry-run` prints what a pass would decide now, and why, keeping nothing:
`{ "dryRun": true, "decisions": [...], "queue": [...] }`. It is the tick's own pass (`dryTick` in
`tick.ts`), so it runs the same decision code as a real one. Its start writes roll back once it has
read the rows, and it has no save step, so no decision, queue row, claim or change notice stays, and
its GitHub port passes only the methods on its read list and refuses every other, a write added
later too, except the methods every object inherits, such as `toString` (`readOnlyGitHub` in
`read-only.ts`): a pass that would write fails with `a dry run writes
nothing to GitHub: <method>` instead. It takes no tick lock, so it prints the plan while a real
tick runs; beside that pass it waits for a row the pass's start writes hold, and fails with a
serialization error if they commit a change to it, while the real pass only waits for its
rollback. It skips the steps that run before the start writes (the "Waiting on you" read, the gate
sweep and the owner's answers and notes) and the pin bump, so what those would
add shows only on the next real pass.

### Accounts

A live project waits only while no account of its group can take a run ([group
pools](engine-providers.md#group-pools)); other groups' projects go on. An account cannot take one
without a sign-in on the host, while the owner pauses it
([engine-pause.md](engine-pause.md#pause-one-account)), or while a limit refusal's hold has not
ended ([below](#a-refusal-at-the-usage-limit)). When several apply to one account, the first in
that order counts. The item records every account's reason
(`its account is held: No sign-in for account …; …`), or `Group <name> has no account`.
Usage percentages hold nothing, whatever they read or however old the reading is: each group's
daily limit decides what runs, and a refusal holds the account its provider refused.

Every account's token file belongs to the engine's user, so any run can read any account's token,
not only its own. Separating them is not done.

#### A refusal at the usage limit

When an agent's provider (Anthropic, OpenAI or Google) refuses a run at its account's usage limit,
the run ends `limited`
([engine runs](engine-runs.md#a-refusal-at-the-usage-limit)). Only that account is held: no run
of it starts before the reset the refusal named; a named reset already past when the run settles
holds nothing. With no reset readable, the window that is not full tells which one refused: when
the account's last reading shows the weekly window under 100% and a session reset ahead
(`engine_usage.session_resets_at`), the hold lasts until that session reset, whatever the
session's own percent. Otherwise, with the weekly window at 100%, no reading or no session reset
ahead, it lasts until the next weekly reset (the reading's `engine_usage.weekly_resets_at`, else
the one the run's earlier events named), else one hour. It never lasts longer than a week
(`libs/domain/engine/limit-hold.ts`). The hold is one row per account in
`engine_account_holds`, replaced by the next refusal,
which never shortens a hold still running (only
a refilled Codex allowance lifts one early, below).
The item the run claimed goes back to `queued` with no attempt counted, and the run counts toward
no failure hold. Two failed lead runs in a row hold their account in the same table, with its
`failures_wait_ms` set ([engine-pause.md](engine-pause.md#a-failing-account-is-held)); a refusal
that ends later turns such a hold into its own. The Limits page shows the hold, which of the two it
is and its end under the account.

A Codex hold can also be lifted early, since OpenAI may give the weekly allowance back before the
reset the hold waits for (spy4x/ringmaster#2461). On its poll, after the usage pings, the
dispatcher reads the plan limits of one held Codex account through the `account/rateLimits/read`
request of `codex app-server`, which starts no thread and no turn and so costs no allowance. It
reads only a usage-limit hold that ends more than an hour after it was set, of an account the owner
has not paused: never a failure or a sign-in hold. It checks one hold per poll and waits at
least 10 minutes between hold checks for one account. The hold is lifted only when the answer
says ordinary use is allowed (a missing answer keeps the hold), its main limit has a weekly
window that resets more than 2 minutes
after the hold's end, and nothing in it says otherwise: no window full, without a future reset or
ending with the hold, and no limit or spend control reached (`holdRefilled` in
`libs/domain/engine/limit-hold.ts`). A hold that waits for the five-hour window also ends when the
answer allows use and no longer lists that window. The dispatcher removes the matching hold and
stores the refill in one transaction. It leaves both alone if the hold changed, another reading
dates from the start of the request or later, or the refill carries an earlier reset.
A verified refill can lower weekly usage without moving the weekly reset. A weekly-only refill
clears the old session and its reset time, even if it has yet to reset.
It logs `dispatcher: <account>: Codex refilled its allowance; its hold until <time> is
lifted`. With a free slot, the dispatcher requests a fresh pass after any lead rest.
A failed read keeps the hold and logs `dispatcher: Codex hold not rechecked: <account>:
<reason>`. `codex` is started through `timeout`, which ends it after 20 seconds, or 25 when it
ignores the first signal.

A refusal of the sign-in (HTTP 401 or 403, spy4x/issuemill#1717) holds its account the same way,
with `engine_account_holds.sign_in` set and an end of one hour from the refusal, whatever the
resets: a run refused again after the hour fails at its first request and costs nothing, so the
engine retries hourly until the owner signs in again. The tick and a read or plan run say
`<account> needs a sign-in: its provider refused access; it waits until <time>`, and Limits and
All groups say "Its provider refused the sign-in. Sign in again; its projects wait until <time>."
`sign_in` follows the same rule as `failures_wait_ms`: a hold that ends later replaces the row's
kind, an earlier one keeps it, and a failure hold clears it. The queue item's reason, for either
refusal, is `refused by its provider (usage limit or sign-in), no attempt spent`.

Every account's usage comes from its runs. Claude Code writes a `rate_limit_event` line to each
run's stream, with the five-hour (`five_hour`) and seven-day (`seven_day`) windows of the account
the run signs in as: each window's utilization (a fraction, 1 being the limit) and its reset time
in unix seconds. Reading the stream (`stream.ts`), the run stores the newest dated line (or last
undated line when none is dated) of each read as its account's row of `engine_usage`, in the same
transaction as the rest of the read (`saveIngest`): `session` and `weekly` in whole percent,
`session_resets_at` and `weekly_resets_at`, and `read_at`. The event may leave a window out; then
the stored window stays while its reset time is still ahead, and reads 0 with no reset time after.
When a run-stream event carries an explicit ISO-8601 timestamp with timezone (`timestamp`, then
`written_at`) or a Codex host-file event carries `timestamp`, that time dates `engine_usage` and
`engine_quota_history`, so a delayed sample cannot overwrite a newer reading or refill. Timestamps
ahead of the host clock are not trusted as dated: run streams treat them as undated, and host
files skip them. Undated host files are skipped. An undated stream event
is rejected whenever the account's shared quota timeline holds a refill whose reset covers the
reading (including a missing window or reset), while undated stream events with no covering refill
still save using ingestion time. Tool event timestamps (`run_events.at`) always use ingestion time.

Every Claude account of a live project also has a fallback ([When a pass runs](#when-a-pass-runs)):
a one-turn ping that reports the same event, written the same way.
For subscriptions it uses `claude-as <name>`.
A stored command must match that launcher and account exactly. Extra arguments, another name or
another executable stop the ping. Clear an obsolete setting with
`deno task engine:settings set command off --account <name>`. Only an explicit API key uses
`claude` with `ANTHROPIC_API_KEY`. `claude -p /usage` cannot
be the read: an account's `claude-as <profile> --setup` token lacks the `user:profile` scope that
command needs, and it prints only the cost summary. The ping runs in `/` with `--safe-mode` and
`--setting-sources ""`, so Claude Code loads no project file, skill, MCP server or user setting
(about 1.3 s and 19,000 tokens, against 4.3 s and 39,000 in the repo); never `--bare`, which
ignores OAuth tokens. An account with no reading,
or one older than 15 minutes, shows on the Limits page as
having no recent usage report. The readings are
information for the Limits page, they tell a refusal with no reset which window refused
([above](#a-refusal-at-the-usage-limit)), and their weekly percent and reset set an account's
weekly pace in [the ranking](queue-limits.md#the-ranking).

Each pass is one tick in the dispatcher's own process, on its Postgres pool, and logs the tick's
JSON on one line prefixed `dispatcher:`. Right after the tick has committed, before merge on green
([Merge on green](queue-merge.md#merge-on-green)), the starter (`starter.ts`)
starts one lead run per `start` row, in order, through the
[run lifecycle](engine-runs.md):

- **The old engine must be stopped.** A pass with a `start` row runs
  `systemctl --user is-active runs-dashboard.service` once. Only the output `inactive` or `failed`
  allows a start. Anything else, no output, or a command that cannot run refuses every start of the
  pass, with one `starter: refused` line in the log. A pass without a `start` row checks nothing.
- **No deploy may run.** Then the pass reads the deploy marker and the deploy hold every deploy
  writes ([homelab-engine-jobs.md](homelab-engine-jobs.md#the-engine-update)). A marker younger
  than 135 minutes, a hold of any age, or either one that cannot be read, refuses every start the
  same way. With no hold, a missing, older or invalid marker allows them, and an invalid one is
  logged.
- **Each run** is named `lead <issue>`, in lead mode on `opus` at `medium` effort. Before claiming
  the issue, the starter resolves its checkout under `ENGINE_CODE_ROOT`, including any
  `ENGINE_CHECKOUTS` mapping. Starting there lets the agent read the repository's instructions
  locally. The run has a deadline of 3 hours, a budget of $100 and at most 99999 turns. It records
  its issue in `runs.issue`, and a second lead on an issue a lead runs on is refused
  ([engine-runs.md](engine-runs.md#one-lead-per-issue)): its start answers a failure.
- **Its cause** goes to `runs.cause` when it is a follow-up run, for the
  [report](engine-report.md): `merge` when it finishes a merge whose watch passed with steps
  after it, `merge-stopped` when that watch stopped, `handoff` for an item with a handoff and for
  a `continue` row, and none for a fresh item or a planning run (`follow-up.ts`). Merge on green's
  lead runs record `red-ci` and `conflict`.
- **Its brief** is `lead-brief.md`, the old engine's lead brief
  ([engine-lead-brief.md](engine-lead-brief.md)), then `## Your issue` with the issue,
  title, source and where an earlier run left it, read from the item's `queue_items` row. Each value
  is cut to one line of at most 500 characters. Then `- Why now:` with the tick's reason for the
  start, `- Merge run:` when the merge it waited on went green (it also allows a deploy only when
  the newest push pipeline of `main` in the deployed repository is green on the commit deployed, or
  that `main` has no push pipeline), `- Load:` with the CPU pressure and the CI backlog of the
  pass, the tick's own reads, so a pass reads each signal at most once (a signal that cannot be
  read is left out), and
  `- Claim: stale` when its claim is stale; the tick sets the last two from flags on the decision,
  not from its reason's text. A handoff the last run stored follows under
  `## The last run's handoff`, its lines kept as written, and `## Open lessons` ends the brief
  ([engine-lessons.md](engine-lessons.md#what-a-brief-shows)). A run continued from a parked one
  gets the load and the open lessons too; a lead run merge on green starts has no `Why now`, since
  its item's reason says why.
- **A failure stays in its pass.** A failed start or a row that is gone is one log line, and the
  next `start` row still goes on.

Before its tick, a pass closes the `runs` rows left running by a unit that died before `finish`. A
failure there is one log line and the pass goes on.
