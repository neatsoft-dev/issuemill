### Trouble pushes

Near the end of each pass, before the milestone and standstill pushes, the dispatcher reads the
tick's decisions for three kinds of trouble (`trouble-pushes.ts`); the first two
are ported from the old engine's `pushGhFailures` and `dryPush`. Only live projects count, because
the old engine still sends its two pushes for the projects in shadow mode; with no live project
nothing is sent.

- **gh failed:** each decision whose reason starts with `gh could not read` names a read site, the
  reason with its refs written as "an issue" (`gh could not read an issue`, `gh could not read what
  blocks an issue`, `gh could not read what an issue closes`). Each site gets one urgent push a
  local engine day, naming the items it failed on. The gate sweep's failed reads are only lines of
  the pass and name no project, so they send nothing.
- **Nothing to start:** live items are held (`skipped` or `waiting`), none of a live project
  starts, continues or plans, no lead or planning run of a live project is running, and the pass
  ended only for that (`no queued item`, or `<n> queued item(s) skipped, none started`; a pause,
  the ceiling or a load hold sends nothing). One push of kind ask names the three most frequent
  reasons with their counts. It is sent once; a pass that starts a run of a live project clears it.
  A pass whose every decided start of a live project failed neither sends nor clears it: the
  [standstill push](#standstill-pushes) covers starts that keep failing.
- **Stale merge hand-off:** a queued or waiting row of a live project with at least one pull
  request in `merges` has kept the same hand-off (PRs and heads) for two days. One push of kind ask
  names the issue, its pull requests, since when it has waited and how many whole days. Its mark,
  `stale_handoff:<issue>`, holds `{ fingerprint, since, pushed }`, so unrelated
  `queue_items.updated_at` changes (such as replans) neither reset the two-day clock nor send a
  second push, while a new hand-off on the same issue starts a fresh episode.

Each push's mark (`gh_failed:<site>` holding the day's start, `dry_pushed` holding when it went
out, `stale_handoff:<issue>` holding its episode) is written to
`tick_push_marks` only once the push was sent, except that a stale hand-off's episode is saved with
`pushed: false` before two days elapse (or when a brand-new stale push fails) so later replans do
not reset its clock. Each push logs one `trouble-push:` line; an error of the pusher or the store is
one line and the pass goes on.

A failed tick has no decisions, so none of these can tell that every pass fails. The dispatcher's
loop sends that push itself (`tick-outage.ts`): one urgent push, `Engine: no pass works`, with the
last cause, once no tick has committed for an hour and ticks, passes or signal reads have kept
failing for 10 minutes. A skipped tick and a stop count as neither. The mark `no_tick` holds when it
went out, so a restart sends no second one; a tick that commits ends the outage. A push that did not
go out is tried again, at most every 5 minutes. Its lines start with `tick-outage:`.

### Milestone pushes

Right after the trouble pushes, the dispatcher reads the focus repositories the tick read this pass
and its queue rows for three pushes (`milestone-pushes.ts`): two milestone pushes, ported from the
old engine's `pushStuckMilestones` and `milestoneNews`, and one for a wait cycle. Only live
projects count; a pass that read no focus (paused, the ceiling, no focus) sends none.

- **Stuck:** every open issue the owner opened in an open milestone is `waiting`, and every end of
  their `waitsOn` chains (walked through waiting rows, each ref once, so a cycle ends) is a row the queue cannot
  take: dropped, or no row at all. A JSR version, a start date or a pipelines hold is no end, as
  each wakes its waiter; a queued, claimed, blocked or done end keeps the milestone moving. One
  urgent push per blocker names it, why the queue cannot take it (its status and reason, or `not in
  the queue`) and the issues waiting on it. The old engine named a blocker's skip reason from
  `queueBlockers`' lines first; the new `queueBlockers` writes no such line. Its mark,
  `stuck_pushed:<repo>:<milestone>:<blocker>`, is never cleared, so each blocker is pushed once.
- **Wait cycle:** waiting items that wait on each other (`a → b → a`, or one on itself), in a
  milestone or not, send one urgent push naming the path, as no run can start for them until a wait
  is removed. It is the shortest cycle through each waiting item, counted once from whichever
  member and in any letter case. At least one member must be in a live project. An item that also
  waits on a JSR version, a start date or a pipelines hold is in no cycle, as that wakes it. Its
  mark, `wait_cycle_pushed:<members>`, is never cleared, so each cycle is pushed once.
- **Done:** an open milestone with no open issue and at least one closed one sends one good push,
  `Milestone done: <title>`. Its mark, `milestone_done:<repo>:<title>`, is cleared by a pass that
  sees an open issue in it again, so a reopened milestone that finishes again pushes again. An
  empty new milestone sends nothing. GitHub lists open milestones only, so a milestone closed
  before a pass saw it with no open issue sends nothing.

Each mark holds when its push went out and is written to `tick_push_marks` only once the push was
sent. Each push logs one `milestone-push:` line; an error of the pusher or the store is one line,
and the other pushes and the pass go on.

### Standstill pushes

After the milestone pushes, the dispatcher looks at each group with a live project
(`standstill.ts`). A group stands still when it has queued work, its daily limit has room (a limit
of 0 has none), and no lead or planning run of its projects runs, in either run table. Each such stretch is a row of
`engine_standstills`, from the first pass that saw it until a pass that does not, or one that sees
a lead run of the group started since; a group has one open stretch at most.

A start the pass decided counts only when it happened. The starter answers each one that did not: a
refused guard or brief, a lost claim or a row that is gone, no room, or a start that failed or
threw. When every start decided for a group failed so, the group stands still. A failed start
leaves a `runs` row of status failed with no `End` event, which is no run.

The stretch's cause is, when every decided start of the group failed, the reason of the first one,
all such reasons counting as one cause; else the pass's stop (a pause, the ceiling, a load hold
such as CPU pressure), else the reason the tick gave most often for the group's queued items. Causes are compared with
their numbers left out, so "2 of 3 lead runs" and "3 of 3 lead runs" are one; a new cause is a new
row of `engine_standstill_causes`, so the stretch keeps each cause in order with when it began.

Once a stretch is three hours old, one push of kind ask, `<group>: nothing started for <n> h`,
names its cause and since when, in the engine's time zone. Each cause is pushed once a stretch:
a new cause sends one, a cause that comes back sends none. When main of one of the group's live
projects is red, the push adds how its fix issue stands: running, queued, held with the queue's
reason, or not filed yet. A push is recorded only once it was sent, so a failed one is tried again
next pass. Each change logs one `standstill:` line; an error is one line and the pass goes on. Now
shows the same stretch while it is open ([engine-overview.md](engine-overview.md#now)); the daily
digest lists its window's stretches of three hours or more
([engine-report.md](engine-report.md#what-the-report-says)).
