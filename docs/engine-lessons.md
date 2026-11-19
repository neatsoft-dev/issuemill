# Engine lessons and the retro

How the new engine records what a run or the owner learned about the flow, and how its daily retro
reads those lessons, as the old engine's `agent-run lesson` and `agent-run retro` do
([spy4x/ringmaster#183](https://github.com/spy4x/ringmaster/issues/183)). Lessons go to the
engine's own `lessons` table; the mirrored `engine_lessons` stays the old engine's. The morning
report ([engine-report.md](engine-report.md)) groups the open lessons of both tables.

Until the handover ([spy4x/ringmaster#60](https://github.com/spy4x/ringmaster/issues/60)), the
retro runs in shadow mode: it expires lessons and prints its brief, and it starts no run, sends no
push and writes nothing to GitHub. The dispatcher's lead runs already carry the open lessons in
their brief; the handover wires the retro's brief to its start.

**You need:** this instance's Postgres with its migrations applied, and for the retro the mirror
running ([engine-mirror.md](engine-mirror.md)), since its pause rule reads the mirror's
`engine_meta`.

## engine:lesson

```sh
deno task engine:lesson --kind slow-ci --minutes 25 --tokens 4000 "CI took 25 minutes"
deno task engine:lesson --close <lesson id> "Fixed in spy4x/seed#40"
deno task engine:lesson close --kind slow-ci --reason "Filed spy4x/seed#41"
```

| Form                                                  | What it does                              |
| ----------------------------------------------------- | ----------------------------------------- |
| `--kind <k> [--minutes n] [--tokens n] <detail...>`   | Adds a lesson; prints its id              |
| `--close <id> <reason...>`                            | Closes one open lesson                    |
| `close --kind <k> --reason <text>`                    | Closes every open lesson of the kind      |

The checks are the old command's:

- The kind is a short slug: lowercase letters, digits and dashes, not starting with a dash.
- `--minutes` and `--tokens` are decimal numbers of 0 or more, such as `25` or `0.5`, written
  without an exponent, a plus sign or a zero before other digits (`05`); tokens are rounded.
  Tokens above 9007199254740991 are refused too, because the column could not hold them.
- A lesson needs a detail, and `--close` a reason: the words that are not flags.
- In `close --kind k --reason Filed #9`, the words after `close` belong to the reason.
- A flag keeps its last value. Unlike the old command, an unknown flag, or a flag with no value,
  is refused.

Inside a run (`ENGINE_RUN_ID` names a run of this engine) a new lesson records its run; any other
value records none. It prints one JSON line, `{ "success": true, "output": "<id>" }`, or
`"closed <id>"`, or `"closed <n> <kind> lessons"`. A refusal (a bad argument, no open lesson with
that id, no open lesson of that kind) exits with 2, says `refused: <why>` under `error`, and writes
nothing.

## Denied commands

When `finish` closes a run ([engine-runs.md](engine-runs.md)), each distinct command in its result
event's `permission_denials` becomes one open lesson of kind `denied`: the tool's name and the
first 120 characters of the command, on one line. Nothing else of the tool's input is kept,
because it can hold a secret; the engine drops it while it reads the result event, so it never
reaches the database. A run adds at most 100 such lessons, and a second `finish` adds none. When
they cannot be stored, the run still closes: `lessonError` and an error event say why.

## What a brief shows

Open lessons are grouped by kind: most minutes first, then the most open, then the kind. Each line
reads:

```text
- slow-ci: 2 open, 25 min, 4000 tokens, newest 2026-11-13. Newest: "CI took 25 minutes"; "x"
```

Minutes and tokens are left out when they are 0, and the date is the newest lesson's, in UTC.
The two newest details are quoted: on one line, at most 300 characters, so a detail cannot pass for
a line of the brief. `None yet.` stands for no open lesson.

A lead run's brief (`leadBriefText`, `engine-queue/starter.ts`) carries the top 5 kinds under
`## Open lessons`, at its end, read once per dispatcher pass. Lessons have no project, so every
lead brief gets the same open lessons, as in the old engine; a failed read leaves
`Could not be read this pass.` and the run still starts. A continued run's brief carries them too. The retro's brief carries every kind. Its template is this
repository's own `libs/server/engine-lessons/retro-brief.md`, which names only this engine's
commands, tables and units.

## engine:retro

```sh
ENGINE_BRIEFS_DIR=$PWD/libs/server/engine-lessons deno task engine:retro
```

The daily retro, in this order:

1. It closes, with reason `expired`, every open lesson of a kind that has no lesson, open or
   closed, from the last 7 days.
2. It stops when the old engine is paused (`engine_meta` key `paused`), unless the pause starts
   with `two tick runs failed in a row`: the retro runs to fix that. The day's budget never stops
   it.
3. It builds the brief: `retro-brief.md` from `ENGINE_BRIEFS_DIR`, then
   `## Open lessons by kind` and `## Commands`. Before the handover the brief's places name what is
   true now: `{{database}}` is a placeholder that says a retro run cannot read the new engine's
   database yet, `{{state}}` is the engine's runs folder (`ENGINE_RUNS_DIR`), and the commands line
   names `deno task engine:agent-run` (`note`, `link` and `lesson`) and `deno task engine:lesson`.

It prints `Expired <n> lessons.`, then either `retro: paused: <reason>` or the shadow line and the
whole brief, so the journal keeps it. `ENGINE_BRIEFS_DIR` is required, an absolute path; without
it the retro exits with 1 before it expires anything, on a paused day too. Without the template,
or when Postgres fails, it exits with 1 as well. It takes no arguments.

The task may reach only Postgres and read files. It may not write files or run any program, and its
code holds no pusher, so a shadow retro can send no push and write nothing to GitHub. A daily unit
runs it at 00:05: [install it](homelab-engine-jobs.md#the-daily-retro).

## engine:experiment

```sh
deno task engine:experiment "Retro 2026-11-19, kept: #12, 0 reverts"
```

The retro logs each decision as one row of `experiments/background-lead.md` in spy4x/ai-memory:
`- <local date time>, run <ENGINE_RUN_ID or none>: <text>`, the text folded onto one line. One
attempt fetches `origin/main` into the memory checkout (`ENGINE_MEMORY_DIR`, or
`~/sync/code/ai-memory`), cuts a detached worktree from it in a new folder under `TMPDIR` (or
`/tmp`), appends the row, commits only that file, pushes the commit to a new `experiment/<id>`
branch, opens its pull request and merges it. A pull request that does not merge is closed with its
branch. The worktree and its folder are removed whatever happens.

The main checkout lends its objects and remote only: its files, branches and uncommitted changes are
never touched, so the owner's work in progress neither stops the row nor travels with it. A failed
attempt starts again from a fresh `origin/main`, 3 attempts in all. A row that did not land exits
with 1 and prints `not logged: <reason>`; an empty row exits with 2 and runs nothing; a landed row
prints `logged: <pull request URL>`.

`git` and `gh` run from argument lists, never a shell, and the row's text goes only into the file:
no argument holds it, so it cannot become a flag. The task may run only `git` and `gh`.

## The table

`lessons` (`2026_12_16_0013_engine_lessons.sql`) has the columns of the mirrored
`engine_lessons`: the run, the time, the kind, the minutes, the tokens, the detail, the status and
why it was closed. The status is `open` or `closed`, and the table refuses any other. A lesson's run
is cleared when the run is deleted. Ids are UUID version 7.

## Next

- [Engine runs](engine-runs.md): the `finish` that records a run's denied commands.
- [Engine report](engine-report.md): the daily report, whose lesson kinds still come from the
  mirror.
