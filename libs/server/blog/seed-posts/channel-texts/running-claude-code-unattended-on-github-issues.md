# Channel texts: Running Claude Code unattended on GitHub issues

## X

Of 1,461 unattended Claude Code lead runs on my GitHub issues, 95 asked me something. The setup: a
systemd unit with a deadline, code picks the issue, a reviewer agent and green CI before merge.

https://<site>/blog/running-claude-code-unattended-on-github-issues?utm_source=x

## LinkedIn

In the first week of letting Claude Code work through my GitHub issues unattended, I made 89
commits to the engine around it. 37 were fixes.

The themes: the queue started the same item twice. Stale claims kept issues locked. A missed
webhook meant a green pull request did not merge. Runs hit their deadline before handing off.

Each of those became a rule in code. That is the whole lesson: an unattended agent needs
boring rules in code far more often than it needs a better prompt.

In 26 days it made 1,654 runs, and 859 of its pull requests merged. I wrote up the full setup:
the systemd unit, the labels that decide what is next, the brief, the reviewer gate, the daily
limit, and whether this is allowed on a Claude subscription.

https://<site>/blog/running-claude-code-unattended-on-github-issues?utm_source=linkedin

## Reddit

Subreddits: r/ClaudeAI, r/selfhosted, r/devops

**Title:** How I run Claude Code unattended on my GitHub issues: systemd deadlines, code-picked
issues and a reviewer gate

**Body:**

I've had `claude -p` working through my own GitHub issues on one machine for 26 days. 1,654 runs,
859 merged pull requests. What made it work, in short:

- Each run is a transient `systemd-run --user` unit with `RuntimeMaxSec=10800`,
  `KillMode=control-group`, `MemoryMax=8G` and `TasksMax=4000`. Claude Code has no wall-clock cap
  of its own; its docs point you to a process supervisor, and systemd is one.
- Claude Code starts from an empty environment. In `-p` mode an `ANTHROPIC_API_KEY` wins over your
  subscription when present, so keeping the environment empty keeps a stray key from billing you.
- Code picks the next issue from labels (`p1-critical` first, `manual` / `needs-decision` /
  `in-progress` never, `p4-low` only inside a milestone) and only queues issues I opened.
- The run ends with a JSON schema answer: `done`, `parked`, `waiting` or `blocked`. Code reads it.
- A separate reviewer agent passes a specific commit. The run does not merge: code re-reads the PR
  later and merges only if the head is still that commit and every check is green.
- A `PostToolUse` hook shows the run a stop file when one exists, which is how the run gets asked
  to wrap up 15 minutes before its deadline.

Of 1,461 lead runs, the median took 13.8 minutes and 95 (6.5%) asked me a question. The
first week was mostly fixing the loop around the agent: 37 of 89 commits were fixes.

Full write-up with the real config and Anthropic's terms quoted:
https://<site>/blog/running-claude-code-unattended-on-github-issues?utm_source=reddit

## Hacker News

Running Claude Code unattended on GitHub issues with systemd and a reviewer gate

https://<site>/blog/running-claude-code-unattended-on-github-issues?utm_source=hackernews

## Telegram

Claude Code has been working through my GitHub issues at night for 26 days: 859 merged pull
requests.

The funny part: in week one I made 89 commits to the engine around it, and 37 were fixes. A queue
that started the same item twice, stale claims, runs hitting the deadline before handing off.

Wrote up the whole setup (the systemd unit, the labels, the reviewer gate) and what Anthropic's
terms say about running it on a subscription:

https://<site>/blog/running-claude-code-unattended-on-github-issues?utm_source=telegram
