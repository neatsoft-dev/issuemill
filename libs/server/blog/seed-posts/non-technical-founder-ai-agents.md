---
slug: non-technical-founder-ai-agents
language: en
title: Can a non-technical founder have AI agents build the product?
seoTitle: Can a non-technical founder use AI agents to build software?
description: "Yes, a non-technical founder can use AI agents to build software, if someone technical sets limits and you decide what to build. Mine asked me 89 things."
tldr:
  - Yes, a non-technical founder can have AI agents build software, if someone technical sets up the fences once.
  - Your part is deciding what to build, writing it down plainly, and answering when the agents ask.
  - In 26 days, my agents asked me for 85 things only I could do and 4 real decisions.
  - The part you cannot skip is the first week, because that is when the setup breaks in ways only a developer notices.
topic: For founders
intro: "Yes, a non-technical founder can have AI agents build the product, with two conditions: someone technical sets up the fences once, and you do the part only an owner can do. Here is what that part looked like for me over 26 days, in real numbers."
cover: covers/non-technical-founder-ai-agents.webp
coverAlt: "A person sketches a simple house on a large sheet of paper at a desk, while small robots build the real house from blocks behind them, and one robot turns around holding up two different doors for the person to choose from."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T22:00:00Z
newsletter: false
devto: false
---

Yes, a non-technical founder can use AI agents to build software, with two conditions. Someone
technical sets up the fences once: deadlines, spending limits, a reviewer, and a rule for when a
change may go in. And you do the part only an owner can do: decide what to build, write it down
plainly, and answer when the agents ask. The agents write, test and review the code themselves.

I know the second part well, because I am the owner in my own setup. From 6 November to 1 December
2026, Claude Code, Anthropic's coding agent, worked through my task list with {product}, the tool I
built to run it. 859 of its changes merged into my products, and it asked me for 85 things only I
could do and 4 real decisions.

One caveat first. I am a developer, so these numbers come from an owner who can read the code. Below
I say where that mattered.

## What do the agents do without you?

Almost everything between "here is the task" and "it is merged". A run reads one task, writes the
code, runs the tests, and hands the change to a second agent that reviews it. When the reviewer says
"pass" and every automatic test is green, the change goes in. Nobody clicks anything.

Out of 1,461 runs that worked on a task, 1,366 finished without asking me a single question. Most of
what they did, I only saw afterwards, in the list of what merged.

## What is left for you?

Three jobs.

### Deciding what to build

The agents take tasks from GitHub issues. An issue is a short note in GitHub: what should change,
and how you will know it is done. Agents write many of my issues too, but I decide which features
get built.

How you write those notes matters more than anything else you do. A good one reads like a message to
a new employee: "On the invoice page, the total ignores the discount. It should subtract it. Done
when an invoice with a 10% discount shows the right total." A bad one says "invoices are weird".

My own numbers agree. Small, clear fixes to my tools merged without a single question 134 times out
of 143. Bigger planned features asked more, and 193 of 224 merged without one.

### Doing what only an owner can do

Some steps need you because the agents should not have the keys. Creating an account at another
service. Paying for it. Putting a password or a secret setting where the software can read it. An
agent that needs one of these stops, says exactly what it needs, and waits.

In 26 days I got 85 of these. I did not keep a record of what each one was about, so I cannot split
them by kind for you.

What I can tell you is that I was the slow part. Of the ones I have answered, half waited 9.6 hours
or more. 64 are still open. The agents are patient. They just move on to other tasks while yours
waits.

### Making the calls an undo cannot reverse

The agents decide small things themselves and write down why. They stop and ask before anything a
simple undo cannot fix, such as changing real customer data the task did not mention.

That happened 4 times. I answered three of them in 1.1, 4.8 and 5.8 hours. These are the questions
that need an owner, and they are rare.

## What can you not skip?

Someone technical, at least at the start.

My own first week was mostly fixing the setup around the agents: 89 changes to it in seven days, 37
of them fixes. Tasks got started twice. A finished change sat unmerged because a message from GitHub
went missing. Those problems look like nothing from the outside. Everything seems busy.

The worst one fooled me too, and I am a developer. 54 of my agents' changes merged and left the main
version of the code failing its tests, 21 of them on 13 November alone. Since 18 November, a rule
holds every merge while the tests fail. From the outside, work looked like it was shipping.
Underneath, the code everyone builds on kept breaking.

So the setup needs a person who can see that. After the first week, I would plan for a weekly read
of what merged.

## How do you get that person?

Three ways, from the cheapest:

- **A developer you already know** sets it up. {product} is free and open source under the AGPL-3.0
  licence, with every feature, once the source opens.
- **I set it up for you**: $1,500, fixed, on your machine with your own Claude subscriptions, up to
  five repositories (a repository is one project's code), the first week read together and 30 days
  of email help. The first five customers pay $900.
- **I run it for you**, from $2,000 a month: I keep it working, answer what the agents ask, read
  what merged every week, and tell you in plain words what happened. Cancel any month.

The difference between the last two is mostly who answers the agents at 3 a.m. I wrote more about
that choice in
[run AI coding agents yourself, or have someone run them?](/blog/run-ai-coding-agents-yourself-or-hire-someone).
If you want to talk about your product, [write to me](/contact).

## What does it cost to run?

Two bills: a Claude subscription, $100 a month for Max or $200 for Ultra
([claude.com/pricing](https://claude.com/pricing), checked 2026-12-01), and a machine to run on. The
subscription has to be yours, on your machine. Anthropic's terms say "You also may not make your
Account available to anyone else" ([Consumer Terms](https://www.anthropic.com/legal/consumer-terms),
section 2, checked 2026-12-01).

For a sense of the work you get: a merged change came to a median of $5.59 at API list prices, which
is what the same work would cost if paid per use instead of by subscription. The full breakdown is
in
[what it costs to have AI agents build your software](/blog/what-ai-agents-cost-to-build-your-software).

## What would I watch, in your place?

The number of questions per week. When it climbs, your issues got vague. When it drops to zero for a
long time, check that the agents are still running at all. Silence is either a very good week or a
very quiet machine.
