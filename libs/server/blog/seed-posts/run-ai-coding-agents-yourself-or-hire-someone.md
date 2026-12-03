---
slug: run-ai-coding-agents-yourself-or-hire-someone
language: en
title: Run AI coding agents yourself, or have someone run them?
seoTitle: "Self-host AI coding agents or hire someone to run them?"
description: "Self-host AI coding agents if a developer of yours enjoys running a machine; hire someone if nobody does. The agents and your Claude account stay yours."
tldr:
  - Run AI coding agents yourself when someone on your side enjoys keeping a machine running and can give it a rough first month.
  - Have someone run them when nobody does, or when that person's hours cost more than the fee.
  - "Either way the agents run on your machine with your own Claude subscription: Anthropic's terms keep an account with the person who holds it."
  - "My own first month needed 37 fixes to the engine in week one, a 4.7-day stall on the weekly quota and a rule I added only after 21 of my agents' merges left the main code failing its tests in one day."
topic: For founders
intro: "Self-host AI coding agents if someone on your side enjoys running a machine and has a rough month to spare; have someone run them if nobody does. Here is a fair comparison, what my own first month cost me, and why your Claude subscription stays yours either way."
cover: covers/run-ai-coding-agents-yourself-or-hire-someone.webp
coverAlt: "Two identical workshops, each with a small robot building at a workbench: in the left one a person lies under the bench fixing a leaking pipe with a wrench, in the right one a person reads in an armchair while a helper robot with a toolbox fixes the same leak."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T13:00:00Z
newsletter: false
devto: false
---

Self-host AI coding agents if someone on your side, you or a developer, enjoys keeping a machine
running and can give it a rough first month. Hire someone to run them if nobody does, or if that
person's hours cost more than the fee. The software is the same either way: {product} is free, and
the agents run on your machine with your own Claude subscription, because Anthropic's terms keep a
subscription with the person who holds it.

I build {product} and I sell help with it, so read this with that in mind. I will make the case for
doing it yourself first, because it is a good case.

## Why would you run the agents yourself?

It costs nothing but your time. {product} is free under the AGPL-3.0 licence with every feature,
nothing held back for a paid tier, and you can run it yourself once the source opens. Your bill is
your Claude subscription and a machine. What that comes to is in
[What it costs to have AI agents build your software](/blog/what-ai-agents-cost-to-build-your-software).

Nobody stands between you and your code. The agents work on your machine, in your GitHub, on your
account. You see every task they take and every change they make, the moment they make it.

You learn the thing. AI agents will be part of how software gets built from now on, and a team that
has run them for a month knows what to ask of them. You cannot buy that from me in a weekly report.

If you have a developer who reads that list and gets excited, stop here and let them do it.

## What did running it myself actually take?

I wrote the engine, the program that hands tasks to my agents and checks their work, so I had every
advantage. The first month was still bumpy.

### A week of fixes

In the first week I made 89 changes to the engine around the agents, and 37 of them were fixes. The
queue started the same task twice. A finished task stayed locked as if an agent still held it. A
change that passed every check sat there unmerged because a message from GitHub never arrived. None
of that is the AI being clever or stupid. It is plumbing, and plumbing needs someone who likes
plumbing.

### Four and a half days of nothing

A Claude subscription has a weekly quota, an allowance that resets once a week. My engine was set to
stop at 90% of it. On 20 November it did, and the agents sat idle for about 4.7 days until the
reset. Then a daily spending limit of zero kept them off until 27 November. Nothing was broken. It
was waiting, very politely, for me to notice.

### 54 merges that left main failing

Each of my repositories has a main copy of the code, and automated tests run on it after every
change. When those tests fail, developers call the main copy "red". My agents only merged a change
once its own tests passed, but nothing stopped the next merge while the main copy was failing. 54 of
my agents' changes merged and left the main copy failing its tests, 21 of them on 13 November alone.
Since 18 November a rule holds every merge while main is failing, so one bad change no longer gets
twenty more piled on top. A few still slip through: the rule only sees that main is failing once its
tests finish, and a merge can land while they are still running.

That is the honest picture of doing it yourself: the tool works, and the first month teaches you
where your setup is different from mine.

## What does hiring someone change?

Hiring changes who does that month, and nothing else. Your machine, your code, your GitHub and your
Claude subscription stay yours. If you stop paying me, the install stays on your machine, and
{product} stays free to run.

I offer two levels:

- Setup on your servers, $1,500 once. I install it on your machine with your Claude subscription,
  connect up to five repositories (a repository is one project's code and history), tune the rules
  to your work, read the first week's results with you and answer email for 30 days. The first five
  customers pay $900: they accept rough edges and tell me what broke. After five, that price ends.
- Managed, from $2,000 a month. I run it for you: I keep it working, answer what the agents ask,
  read what merged every week and report to you in plain words. Cancel any month.

There is also a team offer from $6,000, for companies that have their own developers and want rules,
review and training for their AI workflow. It starts with a free call.

If you are leaning towards hiring, [tell me what you are building](/contact). I would rather talk
you into doing it yourself than sell you a month you do not need.

## Why does your Claude subscription stay yours?

Because the terms say so, and because it is safer for you.

Anthropic's Consumer Terms, which cover the Pro, Max and Ultra plans, say: "You also may not make
your Account available to anyone else"
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, checked 2026-12-01).
Claude Code's own legal page adds that products built on it may not route requests through a
subscription "on behalf of their users", and that "Customers may not pay for, resell, or
intermediate Claude usage"
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), checked 2026-12-01).

My reading: your subscription is signed in on your machine, for your work. I never run your tasks on
my subscription, and I never put yours on a server of mine. There is no cloud version of {product}
to sign up for, either. I am not your lawyer, and Anthropic may enforce "without prior notice" (same
page), so read those two pages yourself before you plan a business on them.

## Side by side

|                                      | Yourself | Setup                                         | Managed                                     |
| ------------------------------------ | -------- | --------------------------------------------- | ------------------------------------------- |
| What you pay me                      | Nothing  | $1,500 once, or $900 as one of the first five | From $2,000 a month                         |
| Who fixes it when it breaks          | You      | Me for 30 days, then you                      | Me                                          |
| Who answers the agents               | You      | You                                           | Me, and you for decisions only you can make |
| Who reads what merged                | You      | Both of us in week one, then you              | Me, with a plain report to you              |
| Your Claude subscription and machine | Yours    | Yours                                         | Yours                                       |

## When is doing it yourself the better choice?

When you have a developer who would enjoy the plumbing above. When your work is small enough that a
weekly quota stall costs you nothing. When learning how agents work is part of the point. In all
three cases, save the money.

Hire someone when the person who would run it is you, a founder whose hour is worth more on
customers than on reading why a merge was held. Or when you tried, spent a weekend, and the agents
are now very busy doing something you did not ask for.

How a managed month goes, week by week, is in
[How a managed AI development setup works, week by week](/blog/managed-ai-development-week-by-week).
If you go the other way and want the technical setup, start with
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues).
