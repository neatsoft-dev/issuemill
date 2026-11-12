# Engine asks

How the new engine records what waits on the owner: a decision, an action, a reported injection,
as the old engine's asks do ([spy4x/ringmaster#181](https://github.com/spy4x/ringmaster/issues/181)).
An ended run's answer and `engine:ask` add them to the `asks` table, and the tick mirrors what waits
on the owner on GitHub into it ([engine-waiting.md](engine-waiting.md)). A new decision sends one
push.

Until the handover ([spy4x/ringmaster#60](https://github.com/spy4x/ringmaster/issues/60)), the
dashboard's "Waiting on you" card still reads the mirrored `engine_asks`, so these asks show in no
screen yet. Answering them on the panel is
[spy4x/ringmaster#58](https://github.com/spy4x/ringmaster/issues/58).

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

A decision needs at least one `--option`; no other kind takes one. Without `--issue`, the project
is the folder the command runs in (`~/sync/code/<project>`, or `worktrees/<project>/` inside it).

Inside a run (`ENGINE_RUN_ID` is set) the ask records its run and is sourced `ask:<run id>`;
outside one it is sourced `ask:session`. The same source, kind and question again adds nothing,
whether the first ask is open or closed.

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

A blank field records nothing. A decision is valid with a non-blank question and 1 to 10 options,
each with a non-blank label; a run's other decision is ignored, so its `needs_owner` is recorded
instead. A question longer than 500 characters is cut with `…`, never dropped.

A new run names no issue, so its asks have none, and the project comes from the run's folder. Each
is sourced `run:<run id>`. The new queue has no blocked item a decision could steer, so answering
one will only store the answer. `finish`'s output lists the new asks' ids under `asks`. When they
cannot be stored, the run still closes: `askError` and an error event say why.

## The push

A new decision sends one push of kind ask, priority default, through the
[engine's push path](engine-pushes.md#what-a-push-goes-through):

```text
seed: decision needed
Ship v2?
Answer: https://<DOMAIN>/dashboard
```

The link is the panel's dashboard on `DOMAIN`, over `http` when `ENV=dev`. Without a usable
`DOMAIN`, the line names the dashboard's "Waiting on you" card instead.

## The table

`asks` (`2026_12_16_0010_engine_asks.sql`) has the columns of the mirrored `engine_asks`: the
project, the issue, the run, the source, the kind, the question, the options (JSONB, `label` and
`detail` each), the context, and when it was made, answered, closed and commented on. One row per
source, kind and question: the unique key is why a question is at most 500 characters, which keeps
its index entry under Postgres's limit in any script. Ids are UUID version 7.

## Next

- [Engine pushes](engine-pushes.md): the push a decision sends.
- [Engine waiting](engine-waiting.md): the GitHub asks, and when a run's decision closes.
- [Engine runs](engine-runs.md): the `finish` that records a run's asks.
