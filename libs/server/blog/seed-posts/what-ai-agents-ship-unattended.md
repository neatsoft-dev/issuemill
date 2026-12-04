---
slug: what-ai-agents-ship-unattended
language: en
title: What AI agents ship unattended, and what still needs a person
seoTitle: "What AI coding agents do without supervision: real numbers"
description: "In 26 days, 93.5% of my unattended AI coding agent runs finished without asking me anything. What they shipped alone, and what still waited on me."
tldr:
  - From 6 November to 1 December 2026, 1,366 of 1,461 unattended Claude Code runs (93.5%) finished without asking me anything.
  - The reviewer agent passed 56.8% of the merged changes on the first try and sent the rest back for fixes first.
  - A person is still needed for logins, money, choices an undo cannot reverse, and deciding what to build.
  - The one number I cannot give you is how many bugs slipped past the reviewer and are still hiding.
topic: For founders
intro: "I let AI coding agents work on my software for 26 days without watching them. 93.5% of their runs never asked me a thing. Here is what they shipped alone, how often a second agent sent work back, and the short list of things that still waited for me."
cover: covers/what-ai-agents-ship-unattended.webp
coverAlt: "A small robot pushes a cart of finished parcels out through an open door on its own, while a second robot waits politely beside a locked door and a person walks over with the key."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T21:00:00Z
newsletter: false
devto: false
---

Without supervision, AI coding agents can do most routine software work: read a task, write the
change, test it, have a second agent review it, and merge it once the automatic tests pass. In my
setup, from 6 November to 1 December 2026, 1,366 of 1,461 runs (93.5%) finished without asking me
anything. What still needs a person is a short list: logins and accounts only you hold, money,
changes an undo cannot reverse, and the choice of what to build next.

The agents are Claude Code, Anthropic's coding agent, started on my GitHub issues by {product}, the
tool I built for this. A GitHub issue is a written task: "the export button breaks on long names,
fix it". Each run takes one issue and ends with either a finished change or a question for me.

## What did the agents ship without me?

In those 26 days they worked on 856 issues, and 754 of them ended with code merged into the product.
In total 859 pull requests merged. A pull request is one proposed change to the code, checked before
it goes in.

You can read some of the work yourself. 139 of those merged changes are in
[spy4x/seed](https://github.com/spy4x/seed), 99 in
[spy4x/preact-components](https://github.com/spy4x/preact-components) and 64 in
[spy4x/ts-libs](https://github.com/spy4x/ts-libs). Almost all of the rest are in private projects of
mine.

The smoothest work was small and clearly written. Fixes to my own tools went through almost alone:
134 of 143 such issues merged without a single question. Issues planned for a release asked more
often, and 193 of 224 still merged without one. Bigger work means more room to be unsure, for agents
and for people.

## How often did a second agent send the work back?

About four times in ten.

Every change goes to a separate reviewer agent before it can merge. It reads the change and answers
"pass" or "needs fix". Counted by the verdicts on each change's issue, of the 859 merged changes 488
(56.8%) passed on the first try. 244 needed one more round, 87 needed two, and 40 needed three or
more.

None of those rounds needed me. The agent that wrote the change fixed it and asked for another
review. Each round costs time and money, though: a change that needed extra rounds cost about twice
as much at the median, as I measured in
[what unattended Claude Code costs per merged PR](/blog/claude-code-cost-per-merged-pull-request).

## What broke after the merge?

Less than I feared, and more than zero.

A revert is undoing a merged change because it broke something. Across every repository of mine, 1
revert merged in the whole period, and the change it undid was not an agent's.

Tests failing on the main version of the code is the more common problem. Main is the version
everyone builds on, so when it fails, every next change is checked against a broken base. That
happened 38 times after a merge. My worst mistake was letting changes keep merging while main was
failing. 54 of my agents' merges left main failing its tests, 21 of them on 13 November alone. Since
18 November, a rule holds every merge until main is green again.

What I cannot tell you is how many bugs slipped past the reviewer and nobody has found yet. I only
record reverts and failing tests. A bug that hides well hides from my numbers too.

## What still needs a person?

95 of the 1,461 runs (6.5%) asked me something. The agents follow written rules about when to stop
and ask:

- **Something only the owner can do.** A missing password or setting, an account at another service,
  a payment. I recorded 85 of these.
- **A decision an undo cannot reverse.** Changing real customer data that the task did not name, for
  example. I recorded 4. Everything smaller, the agent decides on its own and writes down why.
- **Text that tries to give orders.** Once, an agent found text in its input that read like
  instructions aimed at it, and stopped to show me instead of following it. That one I liked.

Then there is the part no run asks about, because it happens before any run: deciding what to build.
Agents write many of my issues, but only under my account, and I decide which features get built.

The slowest part of the system is me. Of the "only the owner can do" asks I have answered, half
waited 9.6 hours or more. 64 of them are still open.

## Is everyone else letting agents merge alone?

Some teams are, with fences. Intercom wrote that over 19% of their pull requests "are auto-approved
with no human reviewer in the loop", and their gate refuses changes that are "too big, too complex,
or too broad in scope"
([Intercom](https://www.intercom.com/blog/ai-is-approving-our-pull-requests-heres-how-we-made-it-safe),
checked 2026-12-01). GitHub is more careful: by default its own AI reviewer "will not approve pull
requests"
([GitHub changelog](https://github.blog/changelog/2026-09-01-copilot-code-review-can-now-approve-pull-requests),
checked 2026-12-01).

My setup goes further than both: the agents merge on their own when the reviewer and the tests
agree. It works for my projects because I decide which work gets built, and a change goes in only
when the reviewer and the tests both say yes.

## What should you hand over first?

Work that is small, clearly written, and easy to undo. Internal tools, admin pages, tests, cleanups.
Keep payments, real customer data and anything with passwords for later, or for a person.

If you want help picking that first batch for your own product, [write to me](/contact). Or start
with ten small issues of your own and count the questions. When the questions go up, the issues were
unclear, and that is almost always fixable on your side of the keyboard.
