---
slug: what-ai-agents-should-ask-a-human
language: en
title: What should wait on a human, and what shouldn't
seoTitle: "Which decisions should an AI coding agent ask a human?"
description: "Only what a revert cannot undo. In 3.7 weeks, 95 of 1,461 lead runs asked me anything. The rule text, the answer times, and what waited meanwhile."
tldr:
  - "Let an agent ask only about what a revert cannot undo: deleted data, a rotated secret, a message to customers, a running service nobody named."
  - "A choice between two good options is not a reason to stop. The agent picks, writes the pick on the issue, and keeps working."
  - "In 3.7 weeks, 95 of my 1,461 lead runs (6.5%) asked me anything. 85 of the asks were things only I could do."
  - "Of those 85, I answered 20, in a median of 9.6 hours, and 64 are still open. A wrong guess costs one revert, and in 3.7 weeks none of the engine's PRs was reverted."
topic: How it works
intro: "My agents may ask me only about what a revert cannot undo. Here is the rule word for word, what they asked in 1,461 lead runs, and how long they waited for me."
relatedFeature: null
cover: covers/what-ai-agents-should-ask-a-human.webp
coverAlt: "A small robot holding a parcel rings the doorbell of a closed door, a spider web between its arm and the parcel, while the robots behind it keep a conveyor belt busy."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-02T11:00:00Z
newsletter: false
devto: false
---

The decisions an AI coding agent should ask a human about are the ones a revert cannot undo:
deleting data, rotating a secret, messaging customers, or changing a running service that nobody
named in the task. Everything else, a choice between two good options included, the agent should
decide, write down where you will see it, and keep working. In 3.7 weeks of working that way, 95
of my 1,461 lead runs asked me anything, and most of what they asked was a thing only I could do.

An agent that asks a lot looks careful. Then you look at how long its questions wait for you.

## What did my agents ask me, by kind?

{product}
[runs Claude Code headless on GitHub issues](/blog/running-claude-code-unattended-on-github-issues)
in 11 of my projects. One lead run takes one issue and ends in one of a few ways. Two of them reach
me: it can stop with a decision for me to make, or it can name an action that only I can do.

From 6 November to 1 December 2026 there were 1,461 lead runs. 1,366 of them (93.5%) ended without
asking me anything. The engine recorded 90 asks from lead runs:

| Kind of ask                | Count | Answered | Time to my answer      |
| -------------------------- | ----- | -------- | ---------------------- |
| An action only I can do    | 85    | 20       | Median 9.6 hours       |
| A decision between options | 4     | 3        | 1.1, 4.8 and 5.8 hours |

An action is, for example, a missing value in an env file, which the agent may not fill in
itself. A decision is a real fork, where the issue does not say which way to
go and a revert would not fix the wrong way.

The 90th ask is my favourite. One run reported text that looked like instructions aimed at the
agent: a suspected prompt injection. That is exactly the kind of question I want to get.

Where the issue came from changed how often its runs asked. The queue takes issues from nine
sources; this table shows four of them:

| Where the issue came from            | Issues | Asked at least once | Merged without any ask |
| ------------------------------------ | ------ | ------------------- | ---------------------- |
| Planned for a milestone              | 224    | 24 (11%)            | 193                    |
| The backlog                          | 204    | 31 (15%)            | 148                    |
| A fix to my own tools (`p1-tooling`) | 143    | 4 (3%)              | 134                    |
| Unblocking other work                | 83     | 9 (11%)             | 72                     |

My reading: tool fixes almost never ask because the agent owns the whole problem, and backlog
issues ask the most because they are older and vaguer. That is a guess from the numbers, and the
engine does not record the topic of an ask, so I cannot check it.

## Which asks were unnecessary?

I do not know, and I would like you to notice how rarely a post about AI agents says that.

The engine records when an ask was made and when I answered it. It does not record whether the ask
was worth making. Sorting the asks by topic with keywords gave a split too unreliable to publish.

What I can see is this: 64 of the 85 actions are still open. Either 64 things only I can do are
waiting for me, or a good part of them never needed me. The next thing I check is those 64: I read
each one and close the ones the agent could have handled. That shows which line of the rule is too
wide.

## What is my rule now?

Two pieces of text decide when my agents stop. The first is my global rules file, which every agent
on my machine reads. Its section on autonomy says "Ask only when:" and then lists four cases. The
first two, word for word:

> a revert can't undo it: destroying data, rotating a secret, messaging customers, deleting the only
> copy;

> it stops, removes or changes a running service, site or data that belongs to someone else (a
> friend's or client's project), or one that looks like production rather than a local test or dev
> instance, mine included, and the task did not name that exact service.

The other two cases are narrower. An agent asks when the reviewer has failed the same work twice for
the same reason, because then the task description is wrong and only I can fix it. And it asks when
one of my rules disagrees with the document where I write down my current direction.

Then comes the line the rest depends on:

> A question costs my attention; a wrong reversible guess costs one revert. Prefer the revert.

And for choices, where most agents stop by default:

> Work that waits on a choice of mine (option A or B, materially different work, not naming) never
> stops for it.

The agent takes its pick, writes both options and its reason on the issue, and keeps going. The
rule adds: "I overrule on the issue." If I disagree, I say so there.

The second piece of text is the brief the engine gives every lead run. It turns the global rule
into the two ways a run can end on me:

> Before a fix to production data that the issue does not name, or one a revert cannot undo, end
> `blocked` with `decision` (global "Autonomy"), because the owner's answer brings the issue back to
> a run.

> `needs_owner`: what only the owner can do that is not a choice between options, or null.

The `decision` goes to a card on my dashboard where I pick an option, and my answer starts a new run
on the issue. The `needs_owner` becomes a to-do on a "Waiting on you" card, and I mark it done.
[How that card works](/how-it-works/needs-you) has its own page.

If you write a rule like this for your own team, write the cases where the agent must stop, and
make everything else the default. A list of things the agent may do never ends. A list of things
it must not do without you fits in four lines. If you would rather not write those lines alone,
[I help teams set this up](/contact).

## What does a wrong guess cost against a question?

A question costs time, mostly mine. A wrong guess costs a revert, mostly the agent's.

The question side I can measure. A decision waited 1.1 to 5.8 hours for me. An action that I did
answer waited a median of 9.6 hours, and the longest one 81.9 hours. While it waits, the issue sits
still.

The guess side was close to free in this period. Agents merged 859 PRs between 6 November and
1 December. Across all my repositories, one revert PR was merged in that time, and it did not undo
a PR the engine made. A wrong guess that the reviewer agent catches before merge costs a fix round
instead. In
[my numbers on cost per PR](/blog/claude-code-cost-per-merged-pull-request), one needs-fix verdict
took a PR's median cost from $4.19 to $8.00. That is the price of a wrong guess caught early, and
it is paid in minutes.

So on one side there is about four dollars and no waiting. On the other there is a median of 9.6
hours of the issue doing nothing. I take the four dollars.

## How long did answers take, and what waited meanwhile?

The asks the engine raised on GitHub show the same pattern. It flagged 353 pull requests whose
checks were not green, and the 325 that were closed took a median of 4.2 hours. It also raised 35
questions from GitHub, and the 27 that were closed took a median of 98 hours. Four days, for a
question.

That is the real cost of asking. It is not the minute I spend reading the question. It is the issue
that waits for me while I sleep, work on a client project, or take a day off. Nothing else in the
queue stops, because the engine moves on to the next issue, but that one piece of work is parked
until a human shows up.

Answering faster helps a little. Needing me less helps a lot more. So every line of the rule has to
earn its place, and each new line I add makes some issue wait for me while I sleep.
