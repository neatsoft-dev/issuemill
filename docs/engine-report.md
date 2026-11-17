# Engine report

How the new engine writes the daily report the owner reads each morning, as the old engine's
digest does ([spy4x/ringmaster#182](https://github.com/spy4x/ringmaster/issues/182)). It reads the
mirror's tables, read only, so the same facts give the same text as the old report.

Until the handover ([spy4x/ringmaster#60](https://github.com/spy4x/ringmaster/issues/60)), the
report runs in shadow mode: it is printed, and never pushed, because the old engine still pushes its
own digest and the owner would get two.

**You need:** this instance's Postgres with its migrations applied and the mirror running
([engine-mirror.md](engine-mirror.md)), `gh` signed in, and for a push the settings of
[engine pushes](engine-pushes.md#settings).

## engine:report

```sh
deno task engine:report
deno task engine:report --since 6h
deno task engine:report --since 24h --ntfy
```

| Flag                 | What it does                                             | Default |
| -------------------- | -------------------------------------------------------- | ------- |
| `--since <duration>` | The window, ending now: `90`, `90s`, `30m`, `2h` or `1d` | `24h`   |
| `--ntfy`             | Pushes the report too, once pushes are live              | off     |

The window is 1 second to 7 days. A bad argument exits with 2 and reads nothing; a failed read
exits with 1. A push never fails the command: its outcome is the output's last line.

## What the report says

It starts with the window's start, as `Since 2026-11-16 02:00 UTC`. Then, in this order, each
section only when it has something:

1. **Achievements**: the queue issues done in the window, under one `<repo>:` header per
   repository (the one with the most first), each as `#<n> <title>` with the first sentence of its
   last run's summary under it, then the runs' good news. `- none` when there is neither.
2. **Spend**: today's spend against the daily budget (the one
   [set here](engine-budget.md), else the mirrored one), the window's, the merged issues per $100,
   and how many done issues were features, split steps and dependencies.
3. **Failures**: failed, timed-out, over-budget and out-of-turns runs, and the blocked issues.
4. **Waiting**: the waiting issues with their PRs and what they wait on.
5. **Obstacles**: the open `p1-tooling` issues of every `spy4x/*` repository, or a line that says
   `gh` could not list them in 60 seconds.
6. **Bottlenecks**: the load holds, the 5 lesson kinds with the most minutes, and the 5 slowest
   steps.
7. Whether the loop is paused, and why.
8. **Runs**: each run that started or ended in the window, or still runs, with its cost, summary,
   PRs (as `PR owner/repo#n`), notes, what it needs from the owner, a reported injection, and what
   a running one does now.

Text a run wrote is quoted with its id, on one line, at most 300 characters, so it cannot pass for
the report's own line.

## The push

With `--ntfy` and `ENGINE_PUSHES_LIVE=true`, the report goes through the push module as a digest
push: title `Background lead digest`, priority default, after the same guard and secret scan as
every push. A digest is no good news, so the good-news cap never holds it back. A longer report is
cut to 4096 bytes: whole items go from the end, and a last line names the command that prints all
of them. A push ntfy took is a `pushes` row of kind 4.

Before that, `--ntfy` sends nothing and records nothing. The output then ends with
`Push skipped: shadow mode, ENGINE_PUSHES_LIVE is not true before the handover.`

The daily unit runs `engine:report --since 24h --ntfy` at 09:00: [install it](homelab-engine-jobs.md#the-daily-report).

## Next

- [Engine pushes](engine-pushes.md): the guard, the scan and the handover setting.
- [Mirror the old engine's data](engine-mirror.md): the tables the report reads.
