# Channel texts: What AI agents ship unattended, and what still needs a person

## X

1,366 of 1,461 unattended Claude Code runs (93.5%) finished without asking me anything. What
shipped alone, how often the reviewer agent sent work back, and what still waited for a person:

https://<site>/blog/what-ai-agents-ship-unattended?utm_source=x

## LinkedIn

For 26 days, AI coding agents worked on my software without me watching. 93.5% of their runs
never asked me a thing.

What they shipped alone: 859 merged changes, on 754 of the 856 tasks they picked up.

What still needed me:

- things only an owner can do, like an account at another service or a secret setting (85 times);
- decisions an undo cannot reverse, like changing real customer data (4 times);
- deciding what to build at all. Agents write many of the issues, but I pick which features get built.

The slowest part of the system was me. 64 of those owner-only requests are still open.

The full numbers, including the one I cannot measure:

https://<site>/blog/what-ai-agents-ship-unattended?utm_source=linkedin

## Reddit

Subreddits: r/ClaudeAI, r/ExperiencedDevs, r/startups

**Title:** I let Claude Code merge its own work for 26 days. 93.5% of runs never asked me
anything. Here is what still did.

**Body:**

Setup: each run takes one GitHub issue, writes the change, a separate reviewer agent must pass it,
and it merges only when every check and the main branch are green. 6 Nov to 1 Dec 2026.

- 1,461 runs, 1,366 (93.5%) ended without a question.
- 859 merged pull requests, on 754 of 856 issues worked on.
- Reviewer verdicts: 56.8% of merged PRs passed on the first review; 244 needed one more round,
  87 two, 40 three or more.
- After merge: 1 revert in the whole period across all my repositories, and not of an agent PR.
  Main went from green to red 38 times after a merge.
- 54 of my agents' merges left main failing its tests, 21 of them on 13 November. Since 18
  November, a rule holds every merge while main is red.

What still went to a person: 85 "only the owner can do this" requests (accounts, secrets,
payments), 4 decisions an undo cannot reverse, and 1 suspected prompt injection the agent stopped
on instead of following.

What I can't measure: bugs that got past the reviewer and haven't been found yet. I only record
reverts and failing tests.

Write-up: https://<site>/blog/what-ai-agents-ship-unattended?utm_source=reddit

## Hacker News

What AI coding agents shipped unattended in 26 days, and what still needed a person

https://<site>/blog/what-ai-agents-ship-unattended?utm_source=hackernews

## Telegram

26 days of AI coding agents working without me watching: 93.5% of runs never asked me anything.

The rest asked for things only I can do (accounts, secrets, payments), 4 real decisions, and once
an agent stopped because some text tried to give it orders. That one I liked.

The slowest part of the system, as usual, is me.

https://<site>/blog/what-ai-agents-ship-unattended?utm_source=telegram
