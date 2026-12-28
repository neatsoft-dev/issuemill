# Engine asks

How the new engine records what waits on the owner: a decision, an action, a reported injection,
as the old engine's asks do ([spy4x/ringmaster-prototype#181](https://github.com/spy4x/ringmaster-prototype/issues/181)).
An ended run's answer and `engine:ask` add them to the `asks` table.
The tick mirrors what waits on the owner on GitHub into it ([engine-waiting.md](engine-waiting.md)). A new decision sends one
push, tried again until ntfy takes it.

The "Needs you" card on Now reads the mirrored `engine_asks`, except their GitHub asks, and of the
`asks` table every open GitHub ask (source `github:`), every open ask raised by `engine:ask` (source
`ask:…`) and every run's open injection report (the next tick after its
answer is settled closes these two,
[Answered session asks](queue-review.md#answered-session-asks)), a run's own open action, which stands for
the item blocked on that run, and a run's own decision while its item is blocked on that run. An ask
raised by `engine:ask` stands for no blocked item: the item stays listed beside it. The
old engine is switched off, so its GitHub asks are frozen and the new engine's stand for them. Its
blocked queue items are a live project's `queue_items` (status blocked) and any other project's
`engine_queue` rows, never both: a live project is one whose `queue_projects` row is out of shadow
mode. A mirrored ask whose id is also in `asks` is read from `asks` only: it shows once, and not
at all while its `asks` row is closed. What Now lists is answered in the decision dock, on Now as
on every other page ([engine-overview.md](engine-overview.md#now)), or in place on its run's page
([engine-run-page.md](engine-run-page.md#needs-you)), through the API of
[Answers to "Needs you"](#answers-to-needs-you) below.

**You need:** this instance's Postgres with its migrations applied, and the push settings of
[engine pushes](engine-pushes.md) for the decision's push.

## engine:ask

```sh
deno task engine:ask --kind action --issue spy4x/seed#12 "Rotate the Stripe key"
deno task engine:ask --kind decision --option "Ship today" --option "Wait a week" \
  --context "CI is green, one flaky test" "Ship v2?"
```

| Flag                     | Meaning                                                                 |
| ------------------------ | ----------------------------------------------------------------------- |
| `--kind`                 | `decision`, `action`, `injection`, `outside` or `info`                  |
| `--issue <owner/repo#n>` | The issue it is about; its repository names the project                 |
| `--option <label>`       | A decision's choice, repeated, the recommended one first; at most 10    |
| `--context <text>`       | What the owner needs to decide, at most 4000 characters                 |
| the words after          | The question, at most 500 characters                                    |

A decision needs at least one `--option`; no other kind takes one. A flag's value that starts with
`--` is a bad argument, so a forgotten value never takes the next flag. Without `--issue`, the project
is the folder the command runs in (`/srv/code/<project>`, or `worktrees/<project>/` inside it).

Inside a run (`ENGINE_RUN_ID` is set) the ask records its run and is sourced `ask:<run id>`;
outside one it is sourced `ask:session:<ask id>` (older rows: `ask:session`). Outside a run an ask
adds nothing only while an open session ask has the same project, issue, kind and question. Inside
one, the same source, kind and question adds nothing, whether the first ask is open or closed.

It prints one JSON line: `{ "success": true, "output": { "id": "…" } }` for a new ask (a
decision adds `push`, what came of its push), or `"output": "already asked"`. A bad argument exits
with 2 and records nothing.

## What finish records

When `finish` closes a run (only that call: a second `finish` adds nothing), its answer becomes
asks:

| Answer field  | Ask                                                      |
| ------------- | -------------------------------------------------------- |
| `decision`    | `decision`, only when the run ended `blocked` and valid  |
| `needs_owner` | `action`, unless a decision was recorded                 |
| `injection`   | `injection`, besides its urgent push                     |

A blank field records nothing. A decision is valid with a non-blank question, 1 to 10 options,
each with a non-blank label of at most 200 characters and a detail of at most 1,000, and a context
of at most 4,000 (`Decision` in `libs/domain/engine/result.ts`, which the Run page, Now and the
MCP tools read too); a run's other decision is ignored, so its `needs_owner` is recorded instead. A question longer than 500 characters is cut with `…`, never dropped.

Each ask names the run's issue, or none for a run without one. Its project is the issue's repository,
because a lead starts in `/srv/code`; a run without an issue takes the project from its folder.
Each is sourced `run:<run id>`. Answering a decision whose item is blocked on that run
queues the item again ([queue-answers.md](queue-answers.md#answered-decisions)). `finish`'s output
lists the new asks' ids under `asks`. When they cannot be stored, the run still closes: `askError`
and an error event say why. A run of a `design` issue whose decision was asked ends `done` only
after an Approve, the decision's first option; else `finish` stores it failed
([queue-review.md](queue-review.md#design-approval)).

## The push

A new decision sends one push of kind ask, priority default, through the
[engine's push path](engine-pushes.md#what-a-push-goes-through):

```text
seed: decision needed
Ship v2?
Answer: https://<DOMAIN>/
```

The link is the panel's Now page on `DOMAIN`, over `http` when `ENV=dev`. Without a usable
`DOMAIN`, the line names Now's "Needs you" card instead.

A push that does not go out is not lost. A new decision is due 10 minutes after it is recorded
(`asks.push_due_at`), and a push that ntfy takes clears the time. On every poll the
[dispatcher](queue-dispatch.md#when-a-pass-runs) sends the due ones, oldest first, while the ask is
open and has no answer; an answer that is undone makes it due again. The first push that fails ends
that poll with one `dispatcher:` log line, and its ask is tried again 10 minutes later. While pushes
are off or the [guard](engine-pushes.md#settings) refuses the target, the dispatcher tries and logs
nothing, and the decision goes out once pushes work. A decision is pushed once, except when the
process dies, or the database fails, between ntfy taking the push and the time being cleared: then
it is pushed a second time.

## The table

`asks` (`2026_12_16_0010_engine_asks.sql`) has the columns of the mirrored `engine_asks`: the
project, the issue, the run, the source, the kind, the question, the options (JSONB, `label` and
`detail` each), the context, and when it was made, answered, closed and commented on. One row per
source, kind and question: the unique key is why a question is at most 500 characters, which keeps
its index entry under Postgres's limit in any script. Ids are UUID version 7.
`push_due_at` (`t_2026_12_25_060802_ask_push_due.sql`) is when a decision's push is next tried; it
is empty when none is owed, as on every other kind and every ask older than the column.

## Inbox triage

The overview, project counts, run pages, tools and answer command share `readWaiting`.
It leaves missing checks, single review failures, the automatic red-head action and failed runs
without an answer to the agents. A specific repeated review question or CI approval stays visible.
A stopped project defers dispatcher routing and background lead build requests until it resumes.
A manual issue takes precedence over copies with the same project, issue and title unless they
give a different reason. Identical unanswered actions on that issue with the same context appear
once. The copy shown is the one whose Mark done releases the issue: a run's own action over one
raised by `engine:ask`, and among own actions the one of a run that holds a blocked item. Otherwise
the oldest copy shows.
Live answers stay available for Undo.

### The sweep's recheck

The dispatcher's [three-hour sweep](queue-red.md#a-red-pipeline) rereads the visible,
unanswered rows (`libs/server/engine-queue/action-recheck.ts`) and records a disposition with its
reason for the three shapes below. Text over 2,000 characters and any other wording stays visible.
The rules run in this order:

| The request | Disposition | Hidden |
| ----------- | ----------- | ------ |
| An action whose every sentence only forwards one PR of its project's repository ("Send PR #44 to Sam in chat for him to merge."), once that PR is merged | `completed` | For good. An open or closed PR, or a failed lookup, keeps the row. So does a queue item, of either engine's queue, that the action's run still holds or blocks. |
| An action or blocked item of a stopped project whose first sentence asks a maintainer, a customer or a workflow owner to approve, merge or apply, with no later order and, outside double quotes, no mention of the owner ("owner", "you") and no credential, key, token, payment, sign-in or device word | `deferred`, `while_stopped` | Until the project resumes. |
| An action or blocked item that only points at a visible manual issue ("… cannot move until `#7` is done", or a last sentence "Tracked in `owner/repo#7`.") | `repeated`, `prerequisite` | While that manual row is listed and unanswered. Once the issue closes, or for a reader who cannot see it, the request returns at once. |

The sweep never replaces a person's disposition of the same request unless it is conditional
(`while_stopped` or `prerequisite`). It never answers, closes an ask, posts on GitHub or releases a
queue hold, and it never touches an `outside` row.

### By hand

For a request that needs judgment, a host process can record an exact disposition in
`waiting_triage`. Use the private, unredacted `WaitingRow` from the host. Record `agent` for work an
agent can do, `repeated` for a request already covered elsewhere, or `deferred` while a prerequisite
is missing. Keep the approval, access or other human step visible. An outside author's item,
a repeated review question and a decision whose first option starts with Approve stay visible.
Only an explicit deferral of that exact request can hide an approval, for example pending outside
permission. The approval stays unresolved. Remove the deferral when the prerequisite is met.

Bind all seven parameters. Set `while_stopped` only for a deferral tied to a project stop.
Resuming that project restores its stop-dependent requests. `reason` says why in plain words. Set
`prerequisite` to a manual issue's URL, as its row holds it, to hide the request only while that row
is listed, else `NULL`. The disposition may also be `completed`. The key is `ask:<askId>` for an
ask or `blocked:<issue>` for a block. The request is the JSON array
`[kind, issue, runId, title, reason, context, options.map(o => [o.label, o.detail])]`.

```sql
INSERT INTO waiting_triage
    (project, row_key, request, disposition, while_stopped, reason, prerequisite)
VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)
ON CONFLICT (project, row_key) DO UPDATE
SET request = excluded.request, disposition = excluded.disposition,
    while_stopped = excluded.while_stopped, reason = excluded.reason,
    prerequisite = excluded.prerequisite;
```

Recheck deferred prerequisites on the host. To restore the request, delete its disposition by
project and key. A changed request or run appears again automatically. A timestamp change alone
keeps the disposition. Triage never writes an answer, closes an ask, posts on GitHub or releases
a queue hold.

## Answers to "Needs you"

Now's "Needs you" rows, the mirrored asks, the new engine's own GitHub asks and `engine:ask` asks,
runs' actions and injection reports, decisions whose item is blocked on the run that asked, and
blocked queue items, can be answered. A decision or GitHub question takes an option, a typed reply,
or both. With neither, a question is **Mark done** and a decision is refused. Other asks and blocked
items take **Mark done** with an optional note. Undo takes an answer back until the tick has posted or
applied it. A run's page answers the same rows of that run, with the same commands, Undo and
messages. The answer is stored in this instance: nothing is written to the mirrored `engine_asks` or
`engine_queue`, and nothing reaches the old engine's file. The next tick posts every answer once as
a comment on its issue, when that issue is the owner's and the ask is neither `outside` nor
`injection`, and takes `needs-decision` off it
([queue-answers.md](queue-answers.md#answers-posted-on-github)); the old engine commented on a run's
pull request instead. It also applies the answer to one of the new engine's own decisions: it closes
the ask and queues the item again ([queue-answers.md](queue-answers.md#answered-decisions); a repeated
review finding queues its pull request's item, [there](queue-review.md#answered-review-questions); a design
issue's run still needs an Approve to end `done`, see [Design
approval](queue-review.md#design-approval)), and a Mark done of a blocked item or of a run's own
action queues that item again ([queue-review.md](queue-review.md#marked-done)).

**You need:** an account with the administrator role, and its second factor. Anyone else
signed in gets 403 `ENGINE_ADMIN_ONLY`, and nothing is stored.

Both are commands, sent over the socket or as `POST /api/call/<name>`, so a retry with the same
idempotency key acts once:

| Command              | Payload                                      | Result                           |
| -------------------- | -------------------------------------------- | -------------------------------- |
| `engine.answer`      | `{ askId, option?, optionLabel?, note? }` for an ask | `{ id, kind, option, note, at }` |
| `engine.answer`      | `{ issue, since, note? }` for a blocked item | the same                         |
| `engine.answer.undo` | `{ id }`, the answer's id                     | `{ id }`                         |

A row's address is in Now's data: `askId` for an ask, and `issue` and `since` (the moment the item
was blocked) for a blocked item, which stays the same while the item stays blocked for the same
reason. The answer also stores the item's own `reason` (`blocked_reason`; none when the item had
none), so the carry-over that prefixes it leaves the answer on its row; an item blocked again for
another reason is a new row that waits again ([Marked done](queue-review.md#marked-done)).
`option` is the option's index, from 0, and `optionLabel` (up to 200 characters) the label the page
showed for it. A re-read of the issue may rewrite an ask's options in place under the same id, so
an answer whose `optionLabel` is no longer that option's label is refused; one without it is
checked by index alone. Only the label as Now, a project's page or the run's page show it for the
writer's groups ([Issues of other groups](engine-run-page.md#issues-of-other-groups)) is accepted,
so a guess of a hidden full label is refused like any wrong one. Different labels cut to one text
are each numbered, as in ` (2)`, by their place among all the row's full labels in order. The full
label is stored, and the answer returned has the shown one. `note` is trimmed and may be up to 2,000 characters. Each
row in Now's data carries `answer`: `null`, or its live answer as `engine.answer` returns it. An answered
row stays listed, but the rail's count, Now's first line and the "Needs you" counts count only the
unanswered ones (the rail's count and the first line also add each group held by its daily limit). Now reads only the live answers of the rows it lists, never one of a closed ask or
an earlier block. A decision's row also carries its `options` (`label` and `detail` each, nothing
else the run wrote) and its `context`. A GitHub question's row carries its parsed options the same
way, when they are valid; every other row has no options. Every row but a decision's has an empty
`context`, and its ask's context is its `reason`.

The MCP `needs_me` tool ([mcp.md](mcp.md)) leaves out a row with a live answer, matched the same
way, and lists it again after Undo.

Both take the same-origin check every signed-in write takes. Each refusal writes nothing:

| Answer | Code                    | When                                                                     |
| ------ | ----------------------- | ------------------------------------------------------------------------ |
| 400    | `ANSWER_INVALID`        | The body is no answer: no address, another key, a note over 2,000 characters, an option on a blocked item. |
| 400    | `ANSWER_EMPTY`          | A decision with neither an option nor a note.                            |
| 400    | `ANSWER_OPTION_INVALID` | An index past the decision's or question's options, an option on any other ask, an `optionLabel` without an option, or an option whose label changed since the page loaded. The SPA reads Now again then, so the new options show. |
| 409    | `ASK_NOT_WAITING`       | Now does not list the row: the ask is closed, the decision's item is no longer blocked on its run, or the item is not blocked since that moment. Also a row of a project of a group the writer is not in ([Groups](engine-projects.md#groups)), answered or not. |
| 409    | `ASK_ANSWERED`          | The row has an answer that is not undone. Two answers at once: one wins. |
| 404    | `ANSWER_NOT_FOUND`      | Undo of an id no answer has, or of an answer on a project of a group the writer is not in, undone or not. |
| 409    | `ANSWER_UNDONE`         | Undo of an answer undone already, of one the tick has posted or filed on GitHub, or of one the tick has applied: a Mark done that moved its item or closed its action, or an answer whose own ask is closed. |

One transaction writes the row in `ask_answers` (`2026_12_16_0015_ask_answers.sql`: the row's
address, `answer` or `done`, the option's index and label, the note, who and when, `undone_at`
for Undo, and `commented_at`, set by the tick once the answer is posted on GitHub, or its note filed as an issue
([queue-answers.md](queue-answers.md#notes-filed-as-issues)), or will never be,
from `2026_12_16_0052_ask_answers_commented.sql`, and `applied_at`, set once the tick has applied a
Mark done, from `2026_12_16_0056_ask_answers_applied.sql`, and `blocked_reason`, the reason of the
blocked item the owner saw, from `t_2026_12_21_090700_ask_answers_blocked_reason.sql`), an `audit_events` row of kind `ask.answered`, `ask.done` or `ask.undone` with the row's
address, the option's label and the note's length (never its text), and an engine change
notification, so open dashboards read their data again. A partial unique index keeps one live
answer per row. The table has no foreign key to the mirrored tables, which the mirror deletes and
rewrites, and the mirror never writes it. An answer to an ask of this instance's `asks` locks the
ask first, so it waits for a sync that is changing the ask and is judged against the new options
([engine-waiting.md](engine-waiting.md)). Deleting an account for good clears the notes on that
person's answers and keeps the rows; a note the tick already copied to the ask's `answer`, to a
queue item's handoff or to GitHub, as a comment or an issue, stays there.

## Next

- [Engine pushes](engine-pushes.md): the push a decision sends.
- [Engine waiting](engine-waiting.md): the GitHub asks, and when a run's decision closes.
- [Engine runs](engine-runs.md): the `finish` that records a run's asks.
