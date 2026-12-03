# Channel texts: Stuck headless Claude Code runs and the deadline fix

## X

`claude -p` has no limit on a whole run's time. Mine run as systemd units with RuntimeMaxSec, an 8G
memory limit and KillMode=control-group. The deadline fired once in 1,461 lead runs:

https://<site>/blog/headless-claude-code-run-never-exits?utm_source=x

## LinkedIn

One of my unattended Claude Code runs made 745 tool calls in under 3 hours and never decided it was
done.

Nothing inside Claude Code would have stopped it: headless mode limits each command, never the whole
run. The docs leave that to a process supervisor.

So every run I start is a systemd unit with a deadline, a memory limit and a process limit, and it
is asked to hand its work over at 90 minutes and wrap up in its last 15. That deadline fired once in
1,461 lead runs. The next run finished the same issue in 73 minutes.

The settings, and what happens to the work at the cut:
https://<site>/blog/headless-claude-code-run-never-exits?utm_source=linkedin

## Reddit

**Title:** `claude -p` has no wall-clock limit. Here is the systemd unit I wrap every headless run
in

**Body:**

Claude Code's headless mode times out single Bash commands (2 minutes by default, 10 at most) and
background commands, but nothing limits the run as a whole. `--max-turns` has no limit by default,
and the docs say to send SIGTERM from a process supervisor, after which it exits with code 143.

I start every run with `systemd-run --user` and these properties:

- `RuntimeMaxSec` = the deadline (3 hours for my long runs, 20 minutes for planning runs)
- `KillMode=control-group`, so dev servers and watchers the agent left behind die with it
- `MemoryMax=8G` and `TasksMax=4000`, so a leak or a fork loop stays in its unit
- `TimeoutStopSec=780`, so a cleanup step can push unpushed branches after the cut

The run is also told to hand off at 90 minutes and to wrap up in its last 15 (commit, push, write a
handoff), so the next run continues instead of starting over.

How often it fired: 1 lead run in 1,461 hit the 3-hour deadline. It was not frozen, just busy: 745
tool calls and never "done". A fresh run finished the issue in 73 minutes. 245 units touched the 8G
line at their peak and none was killed for it.

Write-up: https://<site>/blog/headless-claude-code-run-never-exits?utm_source=reddit

**Subreddits:** r/ClaudeAI, r/ClaudeCode, r/selfhosted

## Hacker News

A headless Claude Code run has no wall-clock limit, so I give it a systemd deadline

## Telegram

Stuck headless Claude Code runs and the deadline fix

`claude -p` limits each command, never the whole run. So every run of mine is a systemd unit with a
deadline, a memory limit and a process limit, and it is asked to hand off before the cut.

It fired once in 1,461 lead runs: an agent that made 745 tool calls and never called it done. The next
run finished the issue in 73 minutes.

https://<site>/blog/headless-claude-code-run-never-exits?utm_source=telegram
