---
slug: code-picks-the-next-issue-not-the-model
language: en
title: Why code, not a model, picks my next issue
seoTitle: "Make an AI agent pick the next GitHub issue: use code"
description: My AI agents never choose their next GitHub issue. A fixed rule in code does it, a model only proposes the order, and blocked issues never start.
tldr:
  - "A fixed rule in code picks my agents' next GitHub issue: p1-critical, then the current milestone, then p1-tooling in the slots left, then the backlog."
  - A planning run, which is a model, proposes the order inside each group, and code checks every answer before it counts.
  - An issue blocked by an open issue never starts. Between 12 Nov and 1 Dec 2026, that held 85 issues at least once.
  - You can try the rule on five sample issues further down.
topic: How it works
intro: "My AI agents never choose which GitHub issue to work on next. A short rule in code does, every time a run slot opens, and a model only gets to suggest the order. Here is the rule, the holds, and a toy queue you can play with."
relatedFeature: null
cover: covers/code-picks-the-next-issue-not-the-model.svg
coverAlt: "A robot fortune-teller beside its crystal ball holds out a paper slip to a turnstile that lets parcels through one at a time, while a parcel chained to an unfinished box waits beside it."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T11:00:00Z
newsletter: false
devto: false
---

The way I make an AI agent pick the next GitHub issue is to not let it pick. In {product}, a short
rule in code reads my labels, milestones and blockers and decides which issue a Claude Code run gets
next. A model still helps: a planning run proposes the order inside each group. But code checks that
proposal, and an issue blocked by an open issue never starts, whatever anyone proposed.

That rule picks the work for the unattended runs on 11 of my projects. How a run goes from issue to
merged pull request is in
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues).
This post is the part before that: who goes first.

## Why not let the model choose?

I never tried it for real. The queue was code from day one, so I have no "before" to show you, and I
won't pretend I do. What I have is the reason, and the cases where the rule earned its keep.

The choice repeats every 15 seconds, all day. It has to give the same answer for the same issues, or
two runs end up arguing over one file. And it has rules a model can forget halfway through a long
prompt: this label means "not yet", that issue waits on another one. A rule in code is free to run,
gives one answer, and has tests.

The blockers are where it shows. On 18 Nov 2026 at 11:40 UTC, the queue reached spy4x/seed#1120,
which needed two spy4x/preact-components issues first. The queue held it. When one of them closed,
it held it on the other. The run started at 22:19 that day, 10.6 hours later, on top of finished
work instead of half of it.

Two more, from the last days of November:

- spy4x/seed#1177 waited on spy4x/seed#1176 from 28 Nov 13:50 UTC and started at 20:53.
- spy4x/preact-components#1403 waited on spy4x/preact-components#1240 from 28 Nov 05:50 UTC and
  started on 29 Nov at 09:16, a full day later.

Agents find blockers too. 108 lead runs started, read the issue, found something unfinished
underneath it and ended as `waiting`. That is the cheap way to learn about a blocker, a median of
2.1 minutes and $0.56 at API prices, and it still takes a run slot. The GitHub "blocked by" link
costs nothing to read.

## What is the rule, in order?

For each repository I focus on, the queue tries issues in this order:

1. `p1-critical` issues: something is broken and it hurts now.
2. The current milestone: the one due first that still has an issue a run could take.
3. `p1-tooling` issues: an obstacle in my tools that slows every other run. They take the run slots
   the milestone leaves, and go ahead of it only when the milestone needs that fix first.
4. `p2-high` fixes in my tooling repositories, by the same rule.
5. The backlog, only when no milestone has an issue a run could take: issues in no milestone,
   labelled `p2-high`, `p3-medium` or with no priority label at all.

A milestone whose issues all wait holds nothing back: the tooling fixes and the backlog can start.

Inside each group the oldest issue goes first, unless a planning run proposed an order.
`p1-critical` stays on top whatever that order says. This is the real line that tells the queue what
goes behind the milestone:

```ts
/** The sources of tooling work, which goes behind its project's milestone. */
const TOOLING = [`p1-tooling`, `tooling`]
```

`tooling` is the queue's name for those `p2-high` fixes.

The fifth step surprises people. While the milestone has work a run can start, the backlog is not in
the plan at all. I want the milestone finished, and an agent with a free slot will happily polish a
nice-to-have instead.

Across projects, a second rule decides whose plan goes next: each project's share of run hours over
the last 24 hours, weighed against a priority weight I set. When two projects come out nearly even,
the one whose Claude account is further behind its weekly pace goes first, so quota that would
expire unused gets used.

## What does the queue refuse to start, and why?

Being first in the plan is not enough. Before a run starts, the queue checks the issue again, and
any of these holds it:

- **A label that says "not now":** `manual`, `needs-decision` or `in-progress` keeps an issue out
  everywhere; `p4-low` and `p5-someday` keep it out unless it is in the milestone.
- **An author who is not me:** only issues I opened can start a run. A stranger's issue is text, and
  text is not an instruction.
- **A date:** a line such as `Not before: 2026-11-23` in the body holds it until that day in UTC.
- **A blocker:** GitHub's "blocked by" link to an open issue, or a `Needs first:` line naming one.
- **Green pipelines it needs:** a `Needs pipelines:` line, until that many have passed.
- **A run already on it:** two runs on one issue, or on a pull request that closes it, is one too
  many.
- **Runs that did nothing:** an issue whose last runs parked with no pull request is held for an
  hour, doubled each time, up to a day.

Between 12 Nov and 1 Dec, the "blocked by" hold alone stopped 85 issues at least once. 30 of them
got their run later, a median of 19.3 hours after the first hold. The other 55 had no run by 1 Dec,
and cost nothing while they waited. [The queue page](/how-it-works/queue) lists every hold with its
exact wording.

## Where does a model still help?

Ordering a milestone well needs judgment: which issue unblocks three others, which two touch the
same screen. So a planning run, Claude Code with 20 minutes and a $5 spend limit, reads the plan and
answers with an order and the relations it sees between issues.

Then code checks the answer. An order never adds an issue, because the code ignores any issue that
is not already in the plan. It never moves anything above `p1-critical`. A proposed relation is
written to GitHub only when it passes code's checks.

Between 19 Nov and 1 Dec, 24 planning runs cost $11.86 in all. 14 of them returned an order, and the
queue applied it. The other 10 returned none, and the queue kept its own order without fuss. Code
left out 29 of the relations they proposed.

Here is the honest bit: code has never thrown away a whole order. The model's proposals are mostly
fine. The check is there for the day one isn't, so a bad answer costs me one ignored suggestion.

## Try the rule

These five issues start in this order:

| Order | Issue                           | Set to                     | What the queue does                      |
| ----- | ------------------------------- | -------------------------- | ---------------------------------------- |
| 1     | #105 Checkout crashes on Safari | `p1-critical`              | Starts next                              |
| 2     | #103 Sign-up page               | Milestone, blocked by #104 | Waits on #104                            |
| 3     | #104 Email verification         | Milestone                  | Queued                                   |
| 4     | #102 Speed up the test script   | `p1-tooling`               | Queued, after the milestone              |
| –     | #101 Export notes as CSV        | `p3-medium`                | Not planned while the milestone has work |

Change a label, tick a milestone box or pick a blocker, and the order follows the same rule as the
queue's code. Nothing you set leaves the page.

<QueueOrder />

Two things worth trying. Block #104 on #101, and the whole milestone waits. A waiting milestone holds
nothing back, so the tooling fix moves up to second and the backlog comes back into the plan. Then
clear that and block #103 on #102 instead: the tooling fix goes ahead of #104, because the milestone
needs it first.
