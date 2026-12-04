# Channel texts: Setting up AI coding agents on your own servers, day by day

## X

In 1,461 unattended Claude Code runs on an issue, my 3-hour deadline had to stop one. Here is the whole setup
on your own server, day by day: machine, your own Claude login, labels, limits from $0, reviewer.

https://<site>/blog/ai-coding-agents-on-your-servers-day-by-day?utm_source=x

## LinkedIn

My own first week of running AI coding agents unattended was mostly fixing the setup around them:
89 changes in seven days, 37 of them fixes.

That is why I now plan any setup as five days, one step a day:

1. The machine, with your own Claude login typed in by you. Anthropic's terms forbid sharing an
   account, so it never runs on someone else's server.
2. Which repositories, and which GitHub issues the agents may take.
3. Spending limits, starting at $0.
4. A reviewer agent and the rule for when a change may go in.
5. The first real issues.

Then a week of reading every merged change together, because that week finds what nobody wrote
down.

I wrote it up for founders and operations leads, with every number from my own machine:

https://<site>/blog/ai-coding-agents-on-your-servers-day-by-day?utm_source=linkedin

## Reddit

Subreddits: r/selfhosted, r/ClaudeAI, r/startups

**Title:** What setting up AI coding agents on your own server looks like, step by step, with
numbers from 26 days of my own runs

**Body:**

I've run Claude Code unattended on my own GitHub issues for 26 days, on one Linux machine: 1,654
runs, 859 merged pull requests. The setup, in the order I would do it again:

- **The machine.** One run can use all 8 GB of memory I allow it, and 245 of the 1,661 agent
  processes in my system log did. So an 8 GB cloud server fits one run at a time and little else.
- **The Claude login stays on that machine, signed in by its owner.** Anthropic's Consumer Terms:
  "You also may not make your Account available to anyone else."
- **A fence per run.** Each run is a systemd unit with a 3-hour deadline, an 8 GB memory ceiling
  and a 4,000-process ceiling. The deadline stopped 1 of 1,461 runs on an issue: an agent busy with 745 tool
  calls on one issue. No run was killed for memory, and none hit the process ceiling.
- **Labels decide what the agents take**, and today only issues I opened are taken.
- **Spending limits start at $0**, per group of projects per day. An early rule of mine paused
  everything at 90% of the weekly quota and left the machine idle for about 4.7 days.
- **A reviewer agent plus green checks plus a green main branch** before anything merges. 54 of
  my agents' merges left main failing its tests, 21 of them in one day. Since 18 November, the
  "main must be green" rule holds every merge while main is failing.
- **Read the first week closely.** Mine was 89 commits to the setup, 37 of them fixes.

Full write-up: https://<site>/blog/ai-coding-agents-on-your-servers-day-by-day?utm_source=reddit

## Hacker News

Setting up AI coding agents on your own server, day by day

https://<site>/blog/ai-coding-agents-on-your-servers-day-by-day?utm_source=hackernews

## Telegram

How to set up AI coding agents on your own server, one day at a time.

My favourite number in it: in 1,461 runs on an issue, the 3-hour deadline stopped exactly one. That run was
not stuck. It was busy: 745 separate actions on one issue, and it never decided it was done.

The rest: your own Claude login on your own machine, labels, limits from $0, a reviewer agent and
a first week read closely.

https://<site>/blog/ai-coding-agents-on-your-servers-day-by-day?utm_source=telegram
