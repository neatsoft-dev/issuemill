# Channel texts: Run AI coding agents yourself, or have someone run them?

## X

I wrote my AI agent engine myself, and week one still took 37 fixes. Then a 4.7-day stall on the
weekly quota. Then 21 merges in one day that left main failing its tests. Run it yourself, or hire
it out?

https://<site>/blog/run-ai-coding-agents-yourself-or-hire-someone?utm_source=x

## LinkedIn

I built the engine that runs my AI coding agents, and my first month with it still went like this:
37 fixes in week one, a 4.7-day stall when my engine paused near the weekly Claude quota, and 54 of my agents'
merges that left the main code failing its tests, 21 of them in one day. Since 18 November, a rule
holds every merge while main is failing.

So should a founder run AI coding agents themselves, or have someone run them?

If a developer on your side enjoys that kind of plumbing, run it yourself and save the money. If
nobody does, hire it out. Either way, the Claude subscription stays yours, on your machine:
Anthropic's terms say an account may not be made available to anyone else.

The fair comparison, with the case for doing it yourself first:

https://<site>/blog/run-ai-coding-agents-yourself-or-hire-someone?utm_source=linkedin

## Reddit

Subreddits: r/selfhosted, r/ClaudeAI, r/startups

**Title:** What self-hosting AI coding agents took in the first month, from the person who wrote the
engine

**Body:**

I run Claude Code unattended on my own GitHub issues, on my own machine. Even with the engine
written by me, the first month had three kinds of trouble worth knowing before you self-host:

- Plumbing. Week one: 89 commits to the engine, 37 of them fixes. Items started twice, stale locks,
  a missed webhook leaving a green PR unmerged.
- Quota. A subscription has a weekly quota. My engine paused at 90% and sat idle about 4.7 days.
- Broken main. The engine only merged PRs with green checks, but nothing held the next merge while
  main was red. 54 agent merges left main red, 21 of them on 13 November. Since 18 November, a
  "hold while main is red" rule stops merges piling onto a red main. A few still slip through while main's tests are running.

On the terms side: Anthropic's Consumer Terms say "You also may not make your Account available to
anyone else", and the Claude Code legal page says customers may not pay for, resell or intermediate
Claude usage. So whoever runs it, the subscription should be the user's own, on their own machine.

Write-up with sources: https://<site>/blog/run-ai-coding-agents-yourself-or-hire-someone?utm_source=reddit

## Hacker News

Self-hosting AI coding agents: what the first month took

https://<site>/blog/run-ai-coding-agents-yourself-or-hire-someone?utm_source=hackernews

## Telegram

Run AI coding agents yourself or hire someone? I wrote the engine myself and still got 37 fixes in
week one, a 4.7-day stall on the weekly quota and 54 agent merges that left the main code failing
its tests.

My take: if a developer of yours likes this kind of plumbing, do it yourself. If not, hire it out.
And either way, your Claude subscription stays on your machine, by Anthropic's terms.

https://<site>/blog/run-ai-coding-agents-yourself-or-hire-someone?utm_source=telegram
