# Channel texts: My worst week of unattended Claude Code

Post: `worst-week-of-unattended-claude-code`. Replace `<site>` with the site's domain once it is
chosen.

## X

On one day, 21 merges by my unattended Claude Code setup left main failing. My merge check only
looked at the PR, never at main. The fix: hold every merge while main is red.

https://<site>/blog/worst-week-of-unattended-claude-code?utm_source=x

## LinkedIn

My worst week with unattended AI agents was my own fault.

54 pull requests merged by my Claude Code setup left main's CI failing, 21 of them on 13 November.
Each one had passed a reviewer agent and its own CI. My merge check looked only at the pull request.
Nothing held a merge while main was red.

The same week also merged 556 issues. My worst week was my most productive one, which is a good
reason not to measure output alone.

I added three rules: merge main into each branch before review, order pull requests that touch the
same files, and hold every merge while main is red. The last one is code, and it is the one I would
keep.

https://<site>/blog/worst-week-of-unattended-claude-code?utm_source=linkedin

## Reddit

Subreddits: r/ClaudeAI, r/ClaudeCode, r/devops

**Title:** My unattended Claude Code agents left main failing 21 times in one day, and my merge rule
let them

**Body:**

I run Claude Code headless on GitHub issues in my own projects. A reviewer agent passes each change,
and plain code merges the PR once CI is green on it.

54 of those merges left main's CI failing, 21 of them on 13 November 2026. The causes in the run
records were ordinary:

- two PRs that each passed alone and rewrote the same translated text keys;
- two runs fixing the same flaky test at the same time;
- a two-file version bump that went red four times on four different flaky browser tests;
- the merge loop restarting a red pipeline as a server hiccup when the secret scanner had flagged a
  fake key in a test;
- a date test that passed with British dates locally and failed with American dates on CI.

The real bug was my merge check. It looked at the PR only. Nothing held a merge while main was red.

I added three rules: merge main into the branch before each review round, order parallel
PRs that touch the same files, and hold every merge while main is red. The hold is code. A few
merges still slip through, because it only sees that main is failing once main's tests finish.

https://<site>/blog/worst-week-of-unattended-claude-code?utm_source=reddit

## Hacker News

**Title:** My worst week of unattended Claude Code: 21 merges in one day left main failing

https://<site>/blog/worst-week-of-unattended-claude-code?utm_source=hackernews

## Telegram

My worst week with unattended Claude Code: on one day, 21 merges left main failing.

The model did what it was told. My merge check looked only at the pull request, and nothing asked
whether main was broken. Nothing held a merge while main was red.

The funny part: the same week merged 556 issues. Worst and most productive at once.

The fix is boring: hold every merge while main is red. Boring rules win.

https://<site>/blog/worst-week-of-unattended-claude-code?utm_source=telegram
