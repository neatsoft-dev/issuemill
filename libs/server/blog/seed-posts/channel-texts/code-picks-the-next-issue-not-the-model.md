# Channel texts: Why code, not a model, picks my next issue

## X

My Claude Code agents never pick their next GitHub issue. A rule in code does. From 12 Nov to
1 Dec, its "blocked by" check alone held 85 issues off half-done work. The rule, and a toy queue:

https://<site>/blog/code-picks-the-next-issue-not-the-model?utm_source=x

## LinkedIn

I let AI agents write most of my code. I never let them choose what to work on next.

A short rule in code does that: urgent bugs first, then the current milestone, then fixes to my own
tools in the slots it leaves, and the backlog only once the milestone has nothing left to start. An
issue blocked by an open issue never starts. Between 12 Nov and 1 Dec, that check held 85 issues.

A model still helps. A planning run suggests the order inside each group, and code checks the
answer before it counts. It has never thrown out a whole order. The check is there for the day it
would.

The rule, the holds, and a toy queue you can play with:
https://<site>/blog/code-picks-the-next-issue-not-the-model?utm_source=linkedin

## Reddit

**Title:** Letting code, not the LLM, pick which GitHub issue a headless Claude Code run takes
next

**Body:**

I run Claude Code headless on GitHub issues across a bunch of repos. The agent never chooses its
next issue. A plain rule does:

1. `p1-critical`, oldest first.
2. The current milestone (due first) while it has an issue a run could start.
3. `p1-tooling` (obstacles in my tools) in the run slots the milestone leaves, or ahead of it when
   the milestone needs that fix first.
4. The backlog, only once the milestone has nothing to start: no milestone, `p2-high`, `p3-medium`
   or unlabelled, then `p4-low` and `p5-someday`.

Before a run starts, it is held for: a GitHub "blocked by" link to an open issue, a `Not before:`
date in the body, labels like `needs-decision`, an author who isn't me, or another run already on
the same issue.

A model still gets a say. A planning run (20 minutes, $5 limit) proposes the order inside each
group and relations between issues. Code ignores any issue it adds and never lets it move anything
above `p1-critical`. In 24 planning runs, code left out 29 of 123 proposed relations and never
rejected a whole order.

The blocker hold did most of the work: 85 issues held at least once between 12 Nov and 1 Dec.
Agents that started anyway and found a blocker themselves ended in about 2 minutes, which is cheap,
but still a run slot.

Write-up with an interactive toy queue:
https://<site>/blog/code-picks-the-next-issue-not-the-model?utm_source=reddit

**Subreddits:** r/ClaudeAI, r/ClaudeCode, r/ExperiencedDevs

## Hacker News

Why code, not a model, picks the next GitHub issue for my coding agents

## Telegram

Why code, not a model, picks my next issue

My Claude Code agents never choose their next GitHub issue. A short rule in code does: urgent bugs,
then the current milestone, then fixes to my tools in the slots it leaves, and the backlog last. An
issue blocked by an open issue never starts; between 12 Nov and 1 Dec that held 85 issues.

A model still proposes the order inside each group, and code checks it first. The post has a toy
queue: change the labels and watch the order move.

https://<site>/blog/code-picks-the-next-issue-not-the-model?utm_source=telegram
