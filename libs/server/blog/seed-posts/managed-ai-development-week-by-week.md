---
slug: managed-ai-development-week-by-week
language: en
title: How a managed AI development setup works, week by week
seoTitle: "How a managed AI development service works, week by week"
description: "In a managed AI development service, AI agents work through your task list on your machine, and a person runs them, answers them and reports each week."
tldr:
  - "In a managed setup, AI agents work through your task list every day on your own machine, and a person keeps them working for you."
  - "Each week that person answers what the agents ask, reads everything that merged and tells you in plain words what changed."
  - "You still write the tasks, set the order and make the decisions only you can make: four, in my own first month."
  - "My first four weeks went from fixing the engine to a steady pace, with one stall and one scare on the way."
topic: For founders
intro: "In a managed AI development setup, AI agents work through your task list on your machine, and a person runs them for you, answers their questions and reports every week. Here is what those weeks look like, with my own first month as the example."
cover: covers/managed-ai-development-week-by-week.webp
coverAlt: "In a greenhouse, small robots tend four raised beds whose plants grow taller from left to right, one robot naps in a hammock above the third bed, and a person with a clipboard walks along the rows."
author: Anton Shubin
authorUrl: https://antonshubin.com/about
publishAt: 2026-12-01T14:00:00Z
newsletter: false
devto: false
---

A managed AI development service works like this: AI agents work through your list of tasks every
day on your own machine, and a person runs them for you. That person keeps the machine working,
answers what the agents ask, reads everything that merged each week and tells you in plain words
what changed. In my offer that person is me, from $2,000 a month, and you can cancel any month.
Below is what the weeks look like, told through my own first month with the same setup.

## What runs while nobody is watching?

The tool is {product}. It takes the next task from your list, hands it to Claude Code (Anthropic's
coding agent), and lets a second agent, the reviewer agent, check the work. The change is merged,
which means accepted into the main copy of your code, only when the reviewer has passed it and the
automated tests are green. Then it takes the next task.

Your tasks live as GitHub issues: one short note per thing you want, in the place your code already
lives. Labels on them set the order. A task the agents cannot finish without you comes to me first,
and to you only when it is a decision only you can make.

All of it runs on your machine, with your own Claude subscription. Anthropic's terms say: "You also
may not make your Account available to anyone else"
([Consumer Terms](https://www.anthropic.com/legal/consumer-terms), section 2, checked 2026-12-01).
So I never run your work on my subscription. The rest of the rules are in
[Run AI coding agents yourself, or
have someone run them?](/blog/run-ai-coding-agents-yourself-or-hire-someone).

## Week one: does it fit your setup?

My first week was only three days long, because I started on Friday, 6 November. In those days 204
main agent runs merged 79 changes. Most of my own effort went to the engine, the program that hands
tasks to the agents and checks their work: by 12 November I had changed it 89 times, and 37 of those
changes were fixes. The queue started the same task twice. A green change waited for a message from
GitHub that never came.

Your first week will not be mine, because the engine has those fixes now. It will have its own
surprises: a test that needs a password nobody wrote down, a repository with odd rules, a task
written for a human who knows the context. In the managed offer, I install {product} on your machine
and I spend that week finding those and fixing them, and we read what merged together.

## Week two: speed, and the first scare

My second week was the busiest: 520 main runs and 344 merged changes. At API list prices that week's
work would have cost $2,811; I paid a Claude subscription, so that number is what the same work
would cost billed per word, and the subscription was my real bill.

It was also the week I learned what "red main" means at volume. Each repository has a main copy of
its code, and tests run on it after every change; "red" means they fail. My agents merged only
changes whose own tests passed, but nothing stopped them merging while main was red. On 13 November
alone, 21 of my agents' merges left main failing its tests. Since 18 November every merge waits
while main is red, as soon as main's tests have shown it.

This is what "reads what merged every week" means in practice. It is less "admire the output" and
more "notice the pattern before it costs you a weekend".

## Week three: the quota pause

The third week merged 304 changes, and then the engine went quiet. A Claude subscription has a
weekly quota, an allowance that resets once a week. On 20 November my engine reached 90% of it and
paused itself, as I had built it to, for about 4.7 days. A daily spending limit of zero kept it off
until 27 November.

Nothing was broken, which is why nobody noticed. A managed setup is mostly that: someone whose job
is to notice the quiet.

## Week four: steady

The fourth week merged 99 changes, with the engine running only from 27 November. On 28 November I
replaced the percentage stop with a daily limit in dollars per group of projects, so the engine now
stops at a spend I chose. After the first three weeks, boring was the goal, and the fourth week was
boring: tasks in, reviewed changes out.

## What does the weekly report say?

Here is the report my week of 16 November would have produced, written for a founder rather than a
developer. I never sent it, since I was its only reader, but this is the shape you get:

> This week the agents merged 304 changes. Most were in the sign-up flow and the settings pages you
> asked for. Two tasks are waiting on you: a payment provider's test key, and a choice between two
> layouts for the pricing page (my pick is the first, reasons in the note). From Friday the agents
> were idle, because the engine paused itself near the subscription's weekly quota; they restart
> after the reset. Next week I want to split the reporting task, which went back for fixes three
> times.

The sign-up flow, the pricing page, the payment key and the reporting task are examples to show the
shape; my own week was spread over my own projects. The count and the idle Friday are real. So is
this: across my whole first month, exactly one change was undone in all my repositories, and it was
not one of the agents'.

If you would like weeks like that without being the one who runs them,
[tell me what you are building](/contact). If it is small enough that you would be better off
running it yourself, I will say that too.

## What do you still do?

Three things, and none of them needs a developer.

You write tasks as GitHub issues, in plain words: what you want and how you will know it works. A
clear task is cheaper: in my month, a change the reviewer agent sent back even once cost about twice
as much at the median ($8.00 against $4.19).

You set the order. A label or a milestone (a dated group of tasks) says what comes first, and the
engine follows it in code.

You make the decisions only an owner can make. In my first month, across 1,461 main agent runs,
there were four real decisions. I answered three of them within six hours, and one is still open,
which tells you something about me rather than about the system.

## Does it get better each week?

Mine mostly did. I measure every week by merged tasks per $100 of agent work at list prices. It went
from 10.1 in my first three days to 12.7 in my third week, then dipped to 12.6 in the fourth. A
daily retro, one more agent run, reads the day's runs, writes down what wasted time (waiting for
tests, rejected reviews, unclear tasks) and files a fix for the worst of it. I cannot prove how much
of the rise it caused, since it ran from day one, but I would not run without it.

Yours may move faster or slower. Your code, your tasks and your tests are not mine, so I promise the
work and the reports, never a number. The cost side of all this is in
[What it costs to have AI agents build your software](/blog/what-ai-agents-cost-to-build-your-software),
and the technical setup behind it in
[Running Claude Code unattended on GitHub issues](/blog/running-claude-code-unattended-on-github-issues).
