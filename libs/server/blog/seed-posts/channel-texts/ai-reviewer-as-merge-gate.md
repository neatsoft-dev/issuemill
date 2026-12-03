# Channel texts: An AI reviewer as my merge gate

Post: `ai-reviewer-as-merge-gate`. Replace `<site>` with the site's domain once it is chosen.

## X

For 26 days a reviewer agent decided whether my unattended Claude Code runs could merge. It sent
back 433 of 1,526 changes. One catch I didn't expect: PR descriptions that no longer matched the
code.

https://<site>/blog/ai-reviewer-as-merge-gate?utm_source=x

## LinkedIn

My AI reviewer caught something I didn't expect: pull request descriptions that said something
untrue.

For 26 days, a separate reviewer agent decided whether Claude Code's work in 11 of my projects
could merge. It cannot edit code and cannot merge. It sent back 433 of 1,526 changes. Reading its
verdicts back, I found descriptions that no longer matched the code, and a real security hole.

It never merges alone. Code merges only when the reviewer passed the exact commit and CI is green
on it, because a reviewer reads and CI runs, and they catch different things.

What it missed, I can't count: I never recorded bugs found after a merge. The post says what I do
have.

https://<site>/blog/ai-reviewer-as-merge-gate?utm_source=linkedin

## Reddit

Subreddits: r/ClaudeAI, r/ClaudeCode, r/ExperiencedDevs

**Title:** I let a Claude Code reviewer agent gate merges for 26 days: it sent back 28% of 1,526
changes

**Body:**

Setup: Claude Code runs headless on GitHub issues in my own projects. Each issue gets a lead
session that starts an implementer, then a separate reviewer agent with a fresh context. The
reviewer reads the diff, counts the claims in the PR description, breaks the code on purpose to see
a test go red, and answers pass or needs-fix. It cannot edit or merge. Plain code merges only when
the reviewer passed that exact commit and CI is green on it.

What came out, 6 November to 1 December 2026:

- Code reviewer: 1,526 verdicts, 433 needs-fix (28.4%). Design reviewer: 375, 112 needs-fix.
- 488 of 859 merged PRs (56.8%) never got a needs-fix on their issue; 40 needed three or more.
- Reading its needs-fix verdicts back, I found PR descriptions that were no longer true, usually
  because a fix round changed the code and not the text. I also found a real security hole.
- After a merge, main's CI was red 54 times, green 338 times, and unknown 467 times.

What I can't tell you: how many bugs it missed. I never recorded defects found after a merge. A red
main mixes reviewer misses with flaky tests and PRs that broke main together.

Would I drop CI and trust the reviewer alone? No. One test passed on a dev machine with British
dates and failed on CI with American ones. Reading a diff can't find that.

https://<site>/blog/ai-reviewer-as-merge-gate?utm_source=reddit

## Hacker News

**Title:** An AI reviewer as a merge gate: 1,526 verdicts, 28% sent back

https://<site>/blog/ai-reviewer-as-merge-gate?utm_source=hackernews

## Telegram

For 26 days, a reviewer agent decided what my unattended Claude Code could merge. It sent back 433
of 1,526 changes.

The funny part: some of its catches were the PR description lying. The code was often fine; the text
about the code was stale.

It never merges alone. CI must be green on the same commit, because one test passed with British
dates and failed with American ones, and no reviewer sees that by reading.

https://<site>/blog/ai-reviewer-as-merge-gate?utm_source=telegram
