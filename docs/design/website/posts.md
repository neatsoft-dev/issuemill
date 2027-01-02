# The Issuemill website: the first ten posts

Part of the website requirements, `report.md` (not in the public copy). Each post below is a
proposal in the shape the `blog-post` skill asks for: the title, the reader, the exact search
question, the one next step, the outline, the interactive part if a claim is worth testing, and the
first-hand proof that must exist before the post is written.

## Rules for all ten

- **Every number is real.** It comes from the product's own records (runs, costs per API call,
  reviewer verdicts, lessons, digests) or from GitHub. A post whose proof does not exist is
  rewritten around the proof that does, or it waits. Nothing is estimated.
- **No private project is named.** Counts say "11 of my projects". No number or detail from the
  owner's private notes goes into a post.
- **Each post opens with the answer.** A TL;DR of two to four lines, then a first paragraph that
  answers the search question alone, so a search snippet or an AI answer can quote it.
- **No post ends in a sales pitch.** It ends on its last useful point or a joke. At most one quiet
  link to an offer, in the body where the text needs it.
- **One next step per post**, named below, placed in the body.
- **Written as the author:** "I" for what he did, "you" for the reader, mistakes owned, opinions
  stated, jokes kept. The word list in [pages.md](pages.md) applies.
- **Languages:** English first. A post is written for another language only after it shows
  impressions there, starting with Japanese, Chinese, German and Portuguese, for that language's
  searchers and never word for word.
- **Other products' facts** (prices, limits, features) carry their source and the date checked.
- **Each post gets** a cover, a `BlogPosting` block, two or three internal links, and channel texts
  for X, LinkedIn, Reddit, Hacker News and the Telegram channel.
- Posts are rows in `blog_posts`, written in the admin app ([docs/blog.md](../../blog.md)). Seed's
  own posts are removed from this site first.

## The order, and why

The pillar and its first two spokes come first, so the site has a topic before anyone arrives. The
measurement is fourth on purpose: it is the post for Hacker News, and its readers should find three
solid posts and the "How it works" page, not an empty blog. The posts after it answer the questions
that thread will ask.

| # | Title | Kind | Search question | Next step |
| --- | --- | --- | --- | --- |
| 1 | Running Claude Code unattended on GitHub issues | How-to, the pillar | how to run Claude Code unattended on GitHub issues | `/how-it-works` |
| 2 | Why code, not a model, picks my next issue | Story and how-to | how to make an AI agent pick the next GitHub issue | `/how-it-works/queue` |
| 3 | Stuck headless Claude Code runs and the 3-hour fix | Question page | claude -p hangs and never exits | `/how-it-works` |
| 4 | What unattended Claude Code costs per merged PR | Measurement | how much does Claude Code cost per pull request | The email form |
| 5 | An AI reviewer as my merge gate | Measurement and story | can an AI reviewer gate merges safely | `/security` |
| 6 | Pacing headless Claude Code against the weekly limit | How-to and measurement | how to avoid hitting the Claude Code weekly limit | The email form |
| 7 | My worst week of unattended Claude Code | Story, a scar | claude code agent went wrong | None |
| 8 | Claude Code GitHub Actions or your own server? | Comparison | Claude Code GitHub Actions vs self-hosted | `/compare/claude-code` |
| 9 | A daily retro that fixes the agent workflow | Story and measurement | how to improve an AI coding agent workflow over time | The email form |
| 10 | What should wait on a human, and what shouldn't | Story and how-to | which decisions should an AI coding agent ask a human about | `/how-it-works/needs-you` |

Posts 1 and 4 are written first, because the pillar anchors the site and the measurement needs the
longest data work.

## 1. Running Claude Code unattended on GitHub issues

- **Reader:** a Claude Code user who wants it to keep working overnight.
- **Search question:** "how to run Claude Code unattended on GitHub issues".
- **Next step:** a link to `/how-it-works`, in the section about the queue.
- **Interactive part:** none.

Outline:

1. What does an unattended run need that a terminal session does not?
2. How does a run start? (`claude -p` as a systemd unit with a deadline, a memory cap and a process
   cap)
3. How does it know which issue to take? (labels and priorities, an order chosen by code)
4. What is the lead told? (the brief, trimmed)
5. Who checks the change before it merges? (a separate reviewer agent, then CI)
6. What stops it spending? (the daily limit and the weekly pace)
7. What happens when it needs me? (parked runs and "Needs you")
8. What broke in my first week
9. Is this allowed on a Claude subscription? (Anthropic's terms, quoted with the date read)

Proof needed: the real unit file, the brief template, the labels in use, the permission setup, how
many days it has run, and what broke in week one. Every later post links back here.

## 2. Why code, not a model, picks my next issue

- **Reader:** someone building their own agent loop.
- **Search question:** "how to make an AI agent pick the next GitHub issue".
- **Next step:** `/how-it-works/queue`.
- **Interactive part:** a toy queue. The reader sets labels, a milestone and a blocker on five
  sample issues and sees the order change. It is worth building because the rule is the claim. The
  static fallback is a table of the same five issues in order, and nothing the reader sets is sent
  or stored.

Outline:

1. What went wrong when a model chose the order
2. What is the rule, in order? (milestone, priority, blockers, labels that hold an issue)
3. What does the queue refuse to start, and why?
4. Where does a model still help? (the planning run proposes; code decides)
5. Try the rule

Proof needed: how many times code rejected the planning run's proposed order, and two or three
real cases where waiting on a blocker saved a wasted run. If the first count is not recorded, the
post leads with the cases.

## 3. Stuck headless Claude Code runs and the 3-hour fix

- **Reader:** someone whose cron job or CI step hung on `claude -p`.
- **Search question:** "claude -p hangs" and "headless Claude Code run never exits".
- **Next step:** `/how-it-works`.
- **Interactive part:** none.

Outline:

1. Why does a headless run hang?
2. What does a deadline do that a retry does not?
3. Which systemd settings do the work? (the run time limit, the memory cap, the process cap, each
   with the real line)
4. What happens to the work when the deadline hits? (the run parks with a handoff and continues
   later)
5. How often does it happen to me?

Proof needed: the count of runs ended by the deadline, by the memory cap and by the process cap,
and the log of one real stuck run. The title's number is the product's real deadline; check it
against the unit file before publishing.

## 4. What unattended Claude Code costs per merged PR

- **Reader:** a developer deciding whether unattended runs pay off.
- **Search question:** "how much does Claude Code cost per pull request".
- **Next step:** the email form, as "the next measurement", after the method section.
- **Interactive part:** a chart of the real distribution of cost per merged pull request, which
  the reader can filter by the number of fix rounds, to test "most pull requests cost under $X" on
  the data. The static fallback is the table of the same buckets.

Outline:

1. What does one merged pull request cost? (the median and the 90th percentile, first)
2. How did I count? (every API call's cost at list price, joined to merged pull requests; dates,
   models and versions)
3. What do failed and parked runs add? (counted in, not hidden)
4. Which five cost the most, and why?
5. What did I actually pay? (two Claude subscriptions, not the list price)
6. What do these numbers not show?

Proof needed: the cost of every run joined to its pull request, the model mix, and the raw data
committed beside the post. This is the post submitted to Hacker News, as a normal link: Show HN
takes neither blog posts nor sign-up pages, and is saved for the day the source opens.

## 5. An AI reviewer as my merge gate

- **Reader:** a tech lead weighing whether an agent may merge.
- **Search question:** "can an AI reviewer gate merges safely".
- **Next step:** `/security`.
- **Interactive part:** a table of the reviewer's misses that sorts by kind. It is a plain sortable
  table and reads the same without JavaScript.

The title takes a real length of time from the data ("Six weeks of an AI reviewer as my merge
gate"); no number is put in it that the records do not hold.

Outline:

1. What does the reviewer see, and what is it not allowed to do?
2. How often did it pass a change the first time?
3. What did it catch?
4. What did it miss? (reverts and follow-up fixes after a merge)
5. Would I let it merge without CI? (no, and why)
6. When should a person still review?

Proof needed: the count of verdicts, passes on the first round against passes after fix rounds,
and the defects found after a merge with the ones the reviewer missed. Published within a week of
post 4, because "but who reviews it?" is the first question that thread asks.

## 6. Pacing headless Claude Code against the weekly limit

- **Reader:** a Claude Max subscriber running long jobs.
- **Search question:** "how to avoid hitting the Claude Code weekly limit".
- **Next step:** the email form.
- **Interactive part:** a slider for "share of the week's quota used" and "days left". It shows
  whether that is ahead of or behind an even pace and which work my rule would rank first. It
  describes my rule only and promises nothing about the reader's plan. The static fallback is a
  table of five sample points.

Outline:

1. Why does the weekly quota run out on Thursday?
2. What is "pace"? (the share used against the share of the week gone)
3. What does my rule do when I am ahead of pace? (it ranks; it does not stop a run)
4. Why did I remove the hard stop?
5. What is the daily dollar limit for, then?
6. What changed for me, week by week?

Proof needed: the weeks before and after the pace ranking shipped, the days the quota ran out, and
Anthropic's current limits quoted with the date. The earlier rule that stopped new runs at 90% and
95% was removed, so the post describes the ranking and says why the stop went.

## 7. My worst week of unattended Claude Code

- **Reader:** the sceptic, and the Hacker News reader.
- **Search question:** none exact; the long tail is "claude code agent went wrong".
- **Next step:** none. It ends on the lesson.
- **Interactive part:** none.

Outline:

1. What happened
2. What it cost (time, money, and what I had to undo)
3. Why my rules allowed it
4. What I changed
5. What I would still not trust it with

Proof needed: one real incident from the run records, with its dates, its cost and the rule that
changed afterwards. Any detail the records do not hold is cut, not guessed.

## 8. Claude Code GitHub Actions or your own server?

- **Reader:** a developer choosing a setup this month.
- **Search question:** "Claude Code GitHub Actions vs self-hosted".
- **Next step:** `/compare/claude-code`.
- **Interactive part:** none.

Outline:

1. What does each one run, and where?
2. Who pays for the tokens? (an API key or a subscription, with Anthropic's rule quoted)
3. How long can a run be?
4. Who picks the next issue?
5. Pick the Action if…
6. Pick your own server if…

Proof needed: my own reasons for local runs (the subscription, long runs, CI on the same machine,
deadlines), and every fact about the Action linked to Anthropic's docs with the date checked. The
verdict is fair: the Action is the better pick for a team that wants no machine to keep.

## 9. A daily retro that fixes the agent workflow

- **Reader:** a builder past their first week of agent runs.
- **Search question:** "how to improve an AI coding agent workflow over time".
- **Next step:** the email form.
- **Interactive part:** none.

Outline:

1. What does the retro read every night?
2. What may it change, and what may it only file?
3. Which of its fixes stayed, and which were reverted?
4. Did merged work per $100 move?
5. What does it still get wrong?

Proof needed: lessons recorded, fixes the retro filed, the ones kept against the ones reverted,
and merged issues per $100 before and after.

## 10. What should wait on a human, and what shouldn't

- **Reader:** a tech lead writing autonomy rules for agents.
- **Search question:** "which decisions should an AI coding agent ask a human about".
- **Next step:** `/how-it-works/needs-you`. One quiet link to the team setup may sit in the section
  about writing the rule, and nowhere else.
- **Interactive part:** none.

Outline:

1. What did my agents ask me, by kind?
2. Which asks were unnecessary?
3. What is my rule now? (the real text)
4. What does a wrong guess cost against a question?
5. How long did answers take, and what waited meanwhile?

Proof needed: the count of asks by kind, the median time to an answer, the asks that turned out
unnecessary, and the rule text as it stands.

## After these ten

Kept as candidates, in the order the search research ranked them, none written until its proof
exists:

- Merged issues per $100: one number for agent spend
- Parking runs instead of waiting on CI
- Lead, implementer, reviewer: subagents in production
- Opus or Sonnet for unattended runs: my numbers (only if both ran on comparable issues)
- Running `--dangerously-skip-permissions` on my machine
- Breaking big issues into PR-sized steps with agents
- What open lessons in a brief do for repeat mistakes
- Max subscription or API key for Claude automation
- The month in merged pull requests (the changelog post)
- Why Issuemill opens under AGPL-3.0 (for the day the source opens)
