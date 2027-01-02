# Engine waiting

How the new engine reads what waits on the owner on GitHub, the old dashboard's "Waiting on you"
list, ported from the old engine's `src/waiting.ts`
([spy4x/ringmaster-prototype#191](https://github.com/spy4x/ringmaster-prototype/issues/191)).
Each tick pass reads it
at most every 10 minutes into the `waiting` table and mirrors it into [asks](engine-asks.md).

The old engine is switched off, so its mirrored GitHub asks and checks are frozen. Now's "Needs you"
card lists the open asks this mirror writes instead, their options and context with them, and its
freshness banners read `waiting_checks` ([engine-overview.md](engine-overview.md#now)).

**You need:** what the [tick](queue-inputs.md#engine-queue) needs: this instance's Postgres
with its migrations
applied and `gh` signed in on the `PATH`.

## What it reads

The tick reads live and shadow projects from `queue_projects` by name, then any remaining
`projects_added` entries by name, then the configured tooling repositories, once each. It uses
the full repository name from `projects_added` when present, otherwise the configured checkout
or the installation owner's repository. Lead limits do not affect the list.
Each list uses a read-only `gh` call. It classifies up to 1000 open issues with their bodies
and 100 open pull
requests with their checks and comments. It requests one extra of each to detect a cut list.
When the PR list is cut, the tick reads missing PRs from previous rows and open asks by number.
A failed read keeps the previous state. Every answer is checked against its expected shape
and every call has the tick's 60-second deadline.

Each open item gives at most one row:

| Kind             | When                                                                                      | Since                |
| ---------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| `outside`        | Its author is not `ENGINE_OWNER`, whatever its labels                                            | Opened               |
| `manual`         | The owner's issue labelled `manual`                                                       | Last update          |
| `question`       | The owner's issue labelled `needs-decision`, with the options its body names              | Last update          |
| `gate-failed`    | The owner's PR whose newest review verdict (below) says the gate or review failed         | That verdict         |
| `no-green-check` | Any other owner PR with no successful check and no update for an hour                    | Last update          |
| `no-green-check` | The owner's gate-passed PR that only waits for its project's [approval checks](queue-red.md#an-approval-check) | Last update |

A review verdict is a comment by the owner account that starts `<!-- agent -->` and says the gate
or review failed, or passed (a `<!-- gate-passed <head> -->` marker, or a line that starts with
"Reviewer gate passed", "Review passed" or "Gate passed"). Every other comment is skipped, so a
progress note or an answer posted on the pull request leaves the last verdict standing. A refusal is
repeated when the verdict just before it names the same finding.

A question's options are the list items `A` to `E` under "What I suggest" (else anywhere in the
body) with a "My pick: X" line, the pick first. Fewer than two, a repeated letter or no pick among
them gives none, and the reason asks for an answer on the issue instead. An option's bold lead
(`**A. Label.**`) is its label, cut to 80 characters at the last space (or at 80 when it has none),
with the rest moved to the front of the detail; without one, its first sentence is the label when
it is at most 80 characters.

A `question` or `manual` row also carries what its body asks of the owner, so the decision dock
shows it without a trip to GitHub: the body's `## In short` section, where the agents' issue
shape states the question or the owner's step, else its first paragraph before any heading.
Whole-line HTML comments (the `<!-- agent -->` mark) and bold marks are dropped, line breaks stay,
and the text is cut to 1,000 characters with an ellipsis. It stays untrusted text: the screen
renders it as plain text, never as HTML or Markdown.

Bodies and comments are untrusted. Each is read up to 65,536 characters, GitHub's own limit, and
every pattern runs in time linear in its length: two of the old engine's patterns backtracked in
quadratic or cubic time on a long run of spaces, so they are written differently here with the
same matches. The initial lists hold at most 1001 issue bodies and 101 pull requests with
their comments.

## The tick step

At the start of every pass, before the stops (so the list stays fresh while paused or at a limit),
before the pass takes the tick's lock, with no transaction open during a `gh` call:

1. **The gate.** The read is skipped when the newest `waiting_checks.checked_at` is under 10
   minutes old, or while another pass holds the read's session lock. The
   [dispatcher](queue-dispatch.md#when-a-pass-runs) runs a pass at least every 10 minutes.
2. **Each repository**, one after another: its rows replace the old ones (only those that differ are
   written), its asks are mirrored and its check time and any cut list are stored, in one
   transaction. A second save of the same project waits for the first one to end. If the open
   pull request list fails with HTTP 502, 503 or 504, the engine waits five seconds and tries
   that list once more. Timeouts, rate limits and access errors take precedence and skip the retry.
   If the read still fails or the answer has an unexpected shape, the engine stores the error
   in `waiting_checks` and keeps the repository's old rows and asks.
3. **Repositories no longer read** lose their rows and checks, and their open GitHub asks close.
4. **Stale decisions** close (below), on every pass, gated or not.

A call that changed rows sends one `engine_change` hint at its end, after its writes committed
([engine-mirror.md](engine-mirror.md#change-notifications)). A re-read that finds the same rows and
a new check time alone change nothing and send none; a check's error appearing, going or changing
counts.

Nothing in the step fails the pass: each failure is a line in the tick's output. `engine:tick`
prints the step under `waiting`:

```json
{ "read": true, "repos": 3, "rows": 8, "opened": 8, "closed": 0, "stale": 0, "errors": [] }
```

`opened` counts the asks opened, opened again or given new options or context; `closed` the asks
closed because their item left or their project is no longer read; `stale` the run decisions and
actions closed because their item moved on (below).

## The mirror into asks

Technical PR rows feed [dispatcher recovery](queue-merge.md#merge-on-green).
Only an explicit CI approval, a head that waits for its
[approval check](queue-red.md#an-approval-check)
or two successive review refusals naming the same unresolved finding open an owner request.
A mention of a failure on main is not a review verdict.
Other rows open asks of their own kind, sourced
`github:<kind>:<url>`, with the project (the repository's name), the issue (`owner/repo#n` of the
URL), the title as the question, the options and the URL. Its context is the body's text above,
a blank line and the reason, or the reason alone when the body gives none. A new row opens an
ask. One that went and came back while unanswered opens again. After the owner answers, the same
question is asked again, under the source `github:<kind>:<url>@<asked time>`, only when it was asked
after the answer: a newer refusal of the pull request, or `needs-decision` or `manual` put on the
issue again. The label's time is read from the issue's timeline, and a failed read keeps the
repository's old rows and asks. A missing PR ask closes; when the
PR list is cut, only after the individual checks. A missing issue ask closes unless the issue list
is cut. If either list is cut, the tick names the repository and the cut lists in `errors` and in
the check's `error`, so Now says that items may be missing. Visible rows still open or update asks.
An unanswered ask takes the row's current options and context,
so an edited issue body shows on the next read. An ask the owner answered, on GitHub or with
a live (not undone) answer on Now, neither opens
again nor takes new options or context; one answered on Now stays open while its row is there, and
the tick posts the answer on the issue. An ask that would stay as it is is neither written nor
locked, so a second read of the same GitHub state writes no ask. An ask that would change is
locked before the check for an answer, so an answer on Now that commits during that wait keeps it.
A sync updates only an ask it locked: after an Undo that lands meanwhile, the next read updates it.

## Stale decisions

The old engine closed a run's open decision once its queue item was no longer `blocked` on that
run. A decision in the new queue (`queue_items`) does not record which run's block it answers, so
the rule is: an open `decision` ask sourced `run:<id>` whose issue has no `queue_items` row, or only
a `dropped` or `done` one, closes, because its item moved on. An item still queued, waiting,
claimed or blocked can still take the answer.

An `action` ask (the run's `needs_owner`) is a to-do that can outlive its item: a run that ends
`done` often asks for a step after the merge, such as a key rotation. So an action sourced
`run:<id>` closes only when its issue has no row or only a `dropped` one, or when that run ended
`blocked` and the item has since gone `dropped` or `done`, because the block was lifted another
way. A blocked run's open action also closes once a later run of the same issue ended with an
answer (`done`, `parked`, `waiting`, or `blocked` with its own open `action` or `decision`): a
later run that is still running or ended `failed`, `timeout`, `budget`, `turns`, `stopped` or
`limited`, or ended `blocked` without leaving an open `action` or `decision`, closes nothing. An
action of a run that ended `done`, or in any other status, stays open while its item is `done`.

A lead run for failed CI (`red-ci`) can start without a queue item. The absence of a queue row
does not retire an approval. The tick closes the action once all its recorded PRs are merged
or closed.

An ask that names no issue stays open: nothing tells when it moved on. A run's asks name the run's
issue ([engine-asks.md](engine-asks.md#what-finish-records)), so only the ask of a run without one
stays open this way.

## The tables

| Table            | What it holds                                                                          |
| ---------------- | -------------------------------------------------------------------------------------- |
| `waiting`        | One row per item: project, kind, title, URL, reason, author, since; key project and URL |
| `waiting_checks` | One row per repository: last read time, and its error, its cut lists or NULL           |

Both come from `2026_12_16_0011_engine_waiting.sql`, with the old engine's columns; times are
`TIMESTAMPTZ(3)`.

## Code

`libs/server/engine-waiting/`: `classify.ts` the kinds, the options parser and the body's text
(`askText`), `waiting.ts` the
read, the mirror and the stale decisions. The `gh` calls are `waitingIssues` and `waitingPulls` in
`libs/server/engine-queue/github.ts`. Tests: `classify.test.ts` beside the code, with the old
engine's cases, and `tests/integration/engine-waiting.integration.test.ts` on Postgres.

## Next

- [Engine asks](engine-asks.md): the table these rows are mirrored into.
- [Engine queue](engine-queue.md): the tick that runs this step.
