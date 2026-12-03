---
slug: what-ai-agents-cost-to-build-your-software
language: en
title: What it costs to have AI agents build your software
seoTitle: "What it costs to have AI agents build software"
description: "AI agents building your software cost a Claude subscription, a machine and a person's time. The agent work itself: a median $5.59 per merged change."
tldr:
  - Every setup needs your own Claude subscription ($20 to $200 a month) and a machine to run the agents on.
  - "The agent work itself is cheap: a median $5.59 of Claude per merged change across 859 of mine, priced at API list prices while I paid a subscription."
  - "The real cost is a person: someone answers the agents' questions, reads what they ship and keeps the machine running."
  - "{product} is free to run yourself once the source opens; setup costs $1,500 ($900 for the first five customers), managed starts at $2,000 a month."
topic: For founders
intro: "Having AI agents build your software costs a Claude subscription, a machine and a person's time. The agent work itself is the small part: the median change my agents merged in November used $5.59 of Claude at API list prices, while I paid a subscription. Here is every cost, with my own numbers."
cover: covers/what-ai-agents-cost-to-build-your-software.webp
coverAlt: "On a balance scale, a small robot stacking toy blocks into a little house rides high on the light pan, while the heavy pan sinks under a big hourglass and an empty office chair with a coffee mug on its seat."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T12:00:00Z
newsletter: false
devto: false
---

Having AI agents build your software costs three things: your own Claude subscription (from $20 to
$200 a month), a machine for the agents to run on, and a person's time to set them up, answer their
questions and read what they ship. The agent work itself is the small part. Across the 859 changes
my agents merged between 6 November and 1 December 2026, the median one used $5.59 of Claude at API
list prices, while I paid a flat subscription. The person is the expensive part, whether that person
is you, your developer or me.

## What do you pay in each setup?

I run AI agents on my own machine with {product}, the tool I built for it. It hands Claude Code
(Anthropic's coding agent) one task at a time from your list, checks the result, and accepts the
change into your code only when the checks pass. You can have it four ways:

| Setup                 | You pay                                         | Who does the work                      |
| --------------------- | ----------------------------------------------- | -------------------------------------- |
| Run it yourself       | $0 for {product}                                | You, or your developer                 |
| Setup on your servers | $1,500 once ($900 for the first five customers) | I install it, you run it               |
| Managed               | From $2,000 a month, cancel any month           | I run it for you                       |
| Team AI workflow      | From $6,000                                     | For a team that has its own developers |

On top of every row: your own Claude subscription and your own machine. No setup has me reselling
Claude to you, and the next sections say why.

"Run it yourself" means the whole product, every feature, under the AGPL-3.0 licence: free to use
and change, and if you offer a changed copy to other people as a service, you share your changes. It
becomes yours to download when the source opens; until then, the other three rows are how you get
it.

The setup fee buys the install on your machine, up to five of your code repositories connected (a
repository is one project's code and its history), the rules tuned to your work, the first week read
together and 30 days of email help. The $900 price is a pilot for the first five customers: you
accept rough edges and tell me what broke. After five it ends.

## What does the Claude subscription cost?

Anthropic sells three plans that include Claude Code: Pro at $20 a month, Max at $100 and Ultra at
$200 ([claude.com/pricing](https://claude.com/pricing), checked 2026-12-01). Each has a weekly
quota, an allowance that resets once a week. Anthropic publishes no hour figures for it; how fast
you reach it "depends on the model you use" (same page).

The subscription is in your name, signed in on your machine. Anthropic's terms say: "You also may
not make your Account available to anyone else"
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, checked 2026-12-01).
That is why I never run your work on my subscription. The rest of the rules are in
[Run AI coding agents
yourself, or have someone run them?](/blog/run-ai-coding-agents-yourself-or-hire-someone).

## What does the machine cost?

Any computer that stays on will do, and your own is the cheapest. I use my own computer. A rented
server is a fixed monthly price: at Hetzner, a 4-core cloud server with 8 GB of memory costs €30.49
a month, and a dedicated 8-core one with 64 GB costs €99 a month plus a €49 setup fee
([Hetzner cloud](https://www.hetzner.com/cloud/regular-performance) and
[dedicated](https://www.hetzner.com/dedicated-rootserver/matrix-ax/), checked 2026-12-01, without
VAT). I give each agent up to 8 GB of memory, so if you want several working at once, the bigger one
is what I would rent.

## What does the agent work itself cost?

A merged change is the unit worth paying for. The agent proposes a change to your code as a pull
request; a pull request that passed every check and was accepted into the main copy is merged. That
is a feature, a fix or a cleanup you actually have.

From 6 November to 1 December, my agents merged 859 pull requests in 14 of my repositories. The
median one used $5.59 of Claude, and 9 in 10 used less than $14.76. Those are API list prices: what
Claude Code reports the same work would cost if you paid Anthropic per word processed. I paid a
subscription, so my bill was the subscription, and the dollar figure is a yardstick for comparing
work, which is how I use it.

What moves the price is the size of the change and how often the reviewer agent (a second agent
whose only job is to check the first one's work) sends it back:

| What the change was like      | Median cost |
| ----------------------------- | ----------- |
| Fewer than 100 lines changed  | $2.40       |
| 2,000 lines or more           | $15.10      |
| Passed review the first time  | $4.19       |
| Sent back three times or more | $10.69      |

So the cheapest thing you can do for your bill is write small, clear tasks. The most expensive
change I had cost $65.29: five runs, two rounds of fixes and over 7,000 new lines. A task that size
is two tasks wearing one coat.

Work that merged nothing cost me $385.55 over the same weeks, about one dollar in eighteen. Agents
try things that do not work out, like people, only faster and without the sulking.

## What does a subscription do instead of a bill?

On a subscription you never see a $6,970 invoice, which is what all my runs in those 26 days would
have cost at list prices. You see the weekly quota instead. When it runs out, the agents wait for
the reset. In November mine sat idle for about 4.7 days in one stretch, because my engine (the
program that hands tasks to the agents) stopped at 90% of the week's quota and waited for the reset.
I have since replaced that with a daily limit in dollars that I choose.

That is the honest trade: a subscription caps your spending, and the quota caps your speed.

## What does a person's time cost?

This is the line that matters most, and it is not on Anthropic's price page. Unattended agents still
need someone for three jobs.

### Answering their questions

Of my 1,461 main agent runs, 95 stopped to ask me something. Of the asks they recorded, 85 were
things only I could do, such as adding a password only I held, and four were real decisions. When I
answered an ask of the first kind, it took me a median of 9.6 hours, which tells you I am a person
with a life. The task waits meanwhile; the agents carry on with other ones.

### Reading what merged

Somebody has to know what changed in their own product. Automated checks catch broken code. They do
not catch a feature that works perfectly and was not what you meant.

### Keeping the machine running

In my first week I made 89 changes to the engine around the agents, and 37 of them were fixes. I
wrote the thing, and it still took a week to stop surprising me every morning.

If you have a developer who enjoys that work, their time is the cost and {product} is free. If you
do not, that person can be me: setup if you want to run it after the first week, managed if you
would rather never think about it. [Tell me what you want built](/contact), and I will say which
fits, including "neither".

## Which setup is cheapest for you?

Count the person's hours first, then everything else. Even the top Claude plan and the bigger server
above come to about $300 a month. The agent work is single dollars per change. The hours spent
answering, reading and fixing are where the money goes, so the cheapest setup is the one where those
hours cost least.

For a founder without a developer, that is usually someone else's hours. For a team with a bored
senior engineer who loves servers, it is free, and I envy you.

For what a managed month actually looks like, I wrote it out
[week by week](/blog/managed-ai-development-week-by-week). The technical setup behind every number
here is in
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues).
