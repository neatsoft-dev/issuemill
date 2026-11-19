# Engine waiting

How the new engine reads what waits on the owner on GitHub, the old dashboard's "Waiting on you"
list, ported from the old engine's `src/waiting.ts`
([spy4x/ringmaster#191](https://github.com/spy4x/ringmaster/issues/191)). Each tick pass reads it
at most every 10 minutes into the `waiting` table and mirrors it into [asks](engine-asks.md).

Until the handover ([spy4x/ringmaster#60](https://github.com/spy4x/ringmaster/issues/60)), the
dashboard's card reads the mirrored `engine_asks`, so the rows this mirror writes show in no screen
yet.

**You need:** what the [tick](engine-queue.md) needs: this instance's Postgres with its migrations
applied, the mirror filling `engine_projects`, and `gh` signed in on the `PATH`.

## What it reads

Every registered project's repository (`engine_projects`, in the mirror's order), then
`spy4x/dotfiles` and `spy4x/ringmaster`, once each, whatever their lead limit. For each, two `gh`
calls, both read-only: the open issues with their bodies (at most 200) and the open pull requests
with their checks and comments (at most 100). Every answer is checked against its expected shape
and every call has the tick's 60-second deadline.

Each open item gives at most one row:

| Kind             | When                                                                                      | Since                |
| ---------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| `outside`        | Its author is not `spy4x`, whatever its labels                                            | Opened               |
| `manual`         | The owner's issue labelled `manual`                                                       | Last update          |
| `question`       | The owner's issue labelled `needs-decision`, with the options its body names              | Last update          |
| `gate-failed`    | The owner's PR whose newest comment is the owner account's `<!-- agent -->` comment saying the gate or review failed | That comment         |
| `no-green-check` | Any other owner PR with no successful check and no update for an hour                    | Last update          |

A question's options are the list items `A` to `E` under "What I suggest" (else anywhere in the
body) with a "My pick: X" line, the pick first. Fewer than two, a repeated letter or no pick among
them gives none, and the reason asks for an answer on the issue instead.

Bodies and comments are untrusted. Each is read up to 65,536 characters, GitHub's own limit, and
every pattern runs in time linear in its length: two of the old engine's patterns backtracked in
quadratic or cubic time on a long run of spaces, so they are written differently here with the
same matches. A read holds at most 200 issue bodies and 100 pull requests with their comments.

## The tick step

At the start of every pass, before the stops (so the list stays fresh while paused or at a limit),
outside the pass's transaction (so the `gh` calls hold no lock on the queue):

1. **The gate.** The read is skipped when the newest `waiting_checks.checked_at` is under 10
   minutes old, or while another pass holds the read's session lock. The
   [dispatcher](engine-queue.md#when-a-pass-runs) runs a pass at least every 10 minutes.
2. **Each repository**, one after another: its rows replace the old ones, its asks are mirrored
   and its check time is stored, in one transaction. A failed read (`gh` failed, timed out or
   answered an unexpected shape) stores its error in `waiting_checks` and keeps the repository's
   old rows and asks.
3. **Repositories no longer read** lose their rows and checks, and their open GitHub asks close.
4. **Stale decisions** close (below), on every pass, gated or not.

Nothing in the step fails the pass: each failure is a line in the tick's output. `engine:tick`
prints the step under `waiting`:

```json
{ "read": true, "repos": 3, "rows": 8, "opened": 8, "closed": 0, "stale": 0, "errors": [] }
```

`opened` counts the asks opened, opened again or given new options or reason; `closed` the asks
closed because their item left or their project is no longer read.

## The mirror into asks

As the old engine's `syncGithubAsks`: each row is an ask of the row's kind, sourced
`github:<kind>:<url>`, with the project (the repository's name), the issue (`owner/repo#n` of the
URL), the title as the question, the reason as the context, the options and the URL. A new row
opens an ask; one that went and came back while unanswered opens again; an open GitHub ask of the
project that is not among the rows closes. An unanswered ask takes the row's current options and
reason. An ask the owner answered stays closed. An ask already as its row says is not written, so
a second read of the same GitHub state changes nothing.

## Stale decisions

The old engine closed a run's open decision once its queue item was no longer `blocked` on that
run. A decision in the new queue (`queue_items`) does not record which run's block it answers, so
the rule is: an open `decision` ask sourced `run:<id>` whose issue has no `queue_items` row, or only
a `dropped` or `done` one, closes, because its item moved on. An item still queued, waiting, claimed
or blocked can still take the answer. A
decision that names no issue stays open: nothing tells when it moved on. A run's asks name the
run's issue ([engine-asks.md](engine-asks.md#what-finish-records)), so only the decision of a run
without one stays open this way.

## The tables

| Table            | What it holds                                                                          |
| ---------------- | -------------------------------------------------------------------------------------- |
| `waiting`        | One row per item: project, kind, title, URL, reason, author, since; key project and URL |
| `waiting_checks` | One row per repository: when it was last read, and that read's error or NULL          |

Both come from `2026_12_16_0011_engine_waiting.sql`, with the old engine's columns; times are
`TIMESTAMPTZ(3)`.

## Code

`libs/server/engine-waiting/`: `classify.ts` the kinds and the options parser, `waiting.ts` the
read, the mirror and the stale decisions. The `gh` calls are `waitingIssues` and `waitingPulls` in
`libs/server/engine-queue/github.ts`. Tests: `classify.test.ts` beside the code, with the old
engine's cases, and `tests/integration/engine-waiting.integration.test.ts` on Postgres.

## Next

- [Engine asks](engine-asks.md): the table these rows are mirrored into.
- [Engine queue](engine-queue.md): the tick that runs this step.
