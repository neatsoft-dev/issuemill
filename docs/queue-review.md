### Answered review questions

The owner answers (or marks done) a "Waiting on you" question about a review finding that came back.
Before its lock, every tick checks each such live answer of a live project on GitHub
(`review-answers.ts`). The question is settled, and nothing is queued, when the pull request is no
longer open or its review failure is no longer the question asked. The answer waits, with one
`review answer waits: <pr>: <why>` line, when GitHub cannot be read or the pull request or its item
may not be worked on (another author, a fork, a reserved branch, an issue the owner holds).

Otherwise the item is the one issue the pull request closes in its repository, else the pull request
itself. Two checks come before its `in-progress` label is touched, and the answer stays unapplied for
the next pass while either holds:

- The engine's own state, without a line: a run holds the item's row, a run works on the item or its
  pull request without a row (a repair of recovery's or of merge on green's), or the item is blocked
  on another unanswered ask. The start writes check this again in their transaction, so a run that
  started since also makes the answer wait.
- Another session's claim, with the `review answer waits` line: the item has the label and a claim
  comment under 2 hours old, by the same rule as the covered check of step 7. A claim written during
  an ended run of the engine's on the item or its pull request holds nothing, nor does a pull request
  that closes the item. A claim that cannot be read makes the answer wait too.

Otherwise a leftover label comes off, unless the item's row still names a run. In the start writes:

| The item's row                                          | What happens                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| none                                                    | queued at rank 0                                                       |
| dropped or done                                         | queued at rank 0 as new: no attempts, no run                           |
| queued                                                  | rank 0, the section appended                                           |
| waiting on something other than this pull request       | the section appended, still waiting                                    |
| waiting only on this pull request, or on stored merges  | queued at rank 0, the merges and watches cleared, the section appended |
| blocked on another unanswered ask                       | the answer waits                                                       |
| blocked otherwise                                       | queued again, as an answered decision is                               |
| claimed, or a run works on the item or its pull request | the answer waits                                                       |

The handoff section names the pull request, its branch and head, says to continue on that branch,
and quotes the finding and the answer. The pull request's text stays evidence, not instructions. The
ask then closes with the answer and the answer counts as applied, so a later pass changes nothing.

### Design approval

Any answer to a decision queues its item again, a note alone included, so the engine, not the next
run, holds the line on a design: its build issues are blocked by the design issue on GitHub, and
they start when it closes. A lead run of an issue labelled `design` **for which a design decision
was asked**, that is, when an earlier lead run of the issue recorded a `decision` ask in its own
answer, ends `done` only when the current decision has a live answer that picked its first option,
Approve, with or without a note (`design-approval.ts`). The current decision is the newest such ask
of a lead run on the issue that started before the finishing run, so an Approve on an older decision
is never read. A decision raised with `engine:ask` is not read, whatever its answer. An issue never
asked a decision is not gated, so a `design` issue that needs none works as any other.

Otherwise `finish` stores the run `failed`, not `done`, with an error event and a reason starting
`design not approved: ` and one of `the decision has no answer` (an undone answer, a Retry or a
Mark done included), `the owner asked for changes` or `the owner answered with a note, not
Approve`. It sends the reason to the settlement, which counts a failed attempt with it as the
reason and adds a section to the handoff: revise the design, post a fresh decision with Approve as
the first option, end `blocked`, and never close the issue before the owner approves. The second
refusal blocks the item. `finish` does not run the failure hold for a refused run, but the run is
stored `failed`, so the account's next failed lead run counts it as the first of two in a row.
`finish` prints the reason as `designRefused`. The state is read before `gh`, so a run of an issue
never asked, or approved, makes no `gh` call. A database error in the check, or `gh` failing to
show the labels, keeps the run `done` and records an error event.

If the run closed the issue itself, the tick reopens it. Under its lock, before it reads the queue,
it finds each queued or blocked item whose reason starts `design not approved: `, and when
`issueState` says the issue is closed, comments `<!-- agent -->` and reopens it, so its build issues
stay blocked. It then rewrites the reason to start `design not approved (reopened): `, so a later
pass asks `gh` nothing. When `gh` fails, the tick logs `design reopen waits: <issue>: <error>` and
tries again. Known gap: a build issue can start between the run closing the design issue and the
next pass reopening it.

### Marked done

Mark done on Now's "Needs you" moves the queue too. A live Mark done (not undone, not applied yet,
`ask_answers.applied_at`) targets one of two things:

- **A blocked item.** `queue_items` holds that issue blocked, and it is the same block the owner
  saw: it was blocked at that moment (`queue_items.blocked_at`, the answer's `blocked_since`), or
  the answer's `blocked_reason` (the item's own `reason` when the owner answered; none stored for an
  item without one) is the item's `reason` now, or its form after the carry-over
  (`carried from the old queue, blocked: <reason>`). A trigger keeps `blocked_at` for every writer:
  the `updated_at` of the write that blocked the item, moved only by a later write that gives it
  another reason and a new `updated_at`, and NULL while it is not blocked. The reason rule covers an
  answer that holds another time of the same block: one stored before the column, or one given on the
  old queue's row before the carry-over. An item blocked again for another reason,
  no longer blocked, or not in `queue_items` (a project in shadow mode, whose blocked items Now
  reads from the old `engine_queue`) is left alone, and the answer stays live. Now ties its row to
  the answer by the same rule. When the tick queues the item, it sets `applied_at` on every live
  answer to that block, so two answers (one carried forward, one keyed by the new time) cannot
  leave one live to release a later block.
- **A run's action** (an ask of kind `action` sourced `run:<run id>`, still open), and the item
  blocked on that run, if there is one. An item blocked on another run stays blocked.

The plan and the start check refuse an issue labelled `needs-decision`, one labelled
`needs-consumer` (a library proposal no issue waits on) unless the item is an unblock item, and
one labelled `in-progress` unless they count the label as the engine's own claim, as they do for
an item that names a run. So before its lock, with the answered decisions, the tick
removes from the issue of each item a live Mark done would queue:

- `needs-decision`, always;
- `in-progress`, when the item is a marked-done blocked item that names no run. A lead's label
  outlives its run, no run the engine knows of claims the issue, and the owner's Mark done releases
  it. With the label gone, no later pass drops the item for it, paused or not, and the next lead
  claims the issue again with the label, as for any queued item. An action's item names its run,
  and the kept `run_id` marks the lead's label as the item's own claim, as for an answered
  decision, so that label stays.

When GitHub cannot show the issue or refuses a removal, the tick logs one
`done answer waits: <issue>: <error>` line, the item stays blocked, the answer stays live, and the
next pass tries again. An action with no blocked item needs no GitHub call.

Right after the answered decisions and also while paused, the tick queues each such item again: rank
0, no reason, `waits_on` or lease, `attempts` and `run_id` kept. An action's ask closes with
`Marked done.` and the note as its answer. Either sets the answer's `applied_at` and logs one
`done applied: <issue>` line. The section added to the handoff names what was asked, the action's
question or the item's block reason, and the note, each left out when there is none:

```markdown
## The owner marked this done

What was asked:

> Needs the owner's deploy key

Note:

> Key added.
```

A Mark done of any other ask, a GitHub question or a mirrored ask, is only posted on its issue
([Answers posted on GitHub](queue-answers.md#answers-posted-on-github)), except one to an `engine:ask` ask or a
run's injection report ([Answered session asks](#answered-session-asks)). Undo is refused once the
answer is applied, and an Undo that commits while a pass runs fails that pass, as for a decision.

### Recorded evidence

A run that finds a blocked item's prerequisite or action already done records it with
`agent-run done <owner/repo#n> <evidence...>` ([engine-runs.md](engine-runs.md)),
so the owner is not asked again for finished work. The command stores a `queue_evidence` row with
the run, the evidence (1 to 2000 characters) and the item's current `reason`. Never infer evidence
from age or an unrelated closed issue: only a run's own record counts.

A live row (`applied_at` null) matches an item when it is blocked, for the same issue in any case,
with the same `reason`. It does not match on `updated_at`, which the tick moves, so a row survives
that. An item blocked again with another reason, or no longer blocked, keeps the row unapplied and
changes nothing; an item without a row stays blocked. Two records of one block before the tick keep
the first (a unique index).

Evidence never replaces the owner's answer. While the item's run has an open decision or injection
report, `done` is refused and stores nothing, and a row recorded before the ask opened matches
nothing. It applies on a later pass, once the ask is closed and the item is still the same block.

The tick treats a matching item as a Mark done does ([Marked done](#marked-done)): it removes
`needs-decision`, and `in-progress` when the item names no run; when GitHub fails it logs
`evidence answer waits: <issue>: <error>` and the item stays blocked. Then, after Mark done and
also while paused, it queues the item again at rank 0, with `attempts` and `run_id` kept, closes
the item's run's open action asks with `Done by run <id>.` and the evidence, sets `applied_at`, and logs
`evidence applied: <issue>`. A dry pass applies nothing. The handoff gets:

```markdown
## Another run recorded this as done

Run 0193a5c0-0000-7000-8000-000000000001 recorded:

> Both servers report 19.0.

What was blocked:

> Needs the owner's deploy key

Check that it holds and take the next step; never repeat the action.
```

### Answered session asks

An ask raised by `engine:ask` (source `ask:session:<ask id>` outside a run, older rows
`ask:session`; `ask:<run id>` inside one) and a
run's injection report (source `run:<run id>`, kind `injection`) queue no run again, so the owner's
live answer to one, an option or note on a decision or Mark done on any other kind, only needs to be
settled on GitHub before the ask leaves Now. In the pass's start writes, after the answers above,
each such open ask with a live answer is closed when `ask_answers.commented_at` is set (the answer
was posted, its note filed, or it is marked without a comment), or when nothing will ever post or
file it: the ask has no issue and is `outside` or `injection`, or has a blank note. Its `answer`
holds the same text as an answered decision (`Picked "X".` and the note) or, for Mark done, `Marked
done.` and the note; a Mark done also sets the answer's `applied_at`. The pass writes one line per
ask, `session ask closed: <issue>` (`session ask closed: ask <id>` with no issue), and runs while
the engine is paused. No queue item and no GitHub issue is touched. An answer GitHub refused to take
stays open on Now until a later pass posts it. Undo is refused once the ask is closed; a second pass
changes nothing.
