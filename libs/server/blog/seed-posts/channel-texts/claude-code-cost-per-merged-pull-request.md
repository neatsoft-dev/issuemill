# Channel texts: What unattended Claude Code costs per merged PR

Post: `claude-code-cost-per-merged-pull-request`. Replace `<site>` with the site's domain once it
is chosen.

## X

859 merged PRs from unattended Claude Code on Opus 5.5: median $5.59 per PR at API list prices,
90% under $14.76. One needs-fix verdict from the reviewer agent nearly doubles it. Raw CSV inside.

https://<site>/blog/claude-code-cost-per-merged-pull-request?utm_source=x

## LinkedIn

One "needs fix" from my AI reviewer nearly doubles what a pull request costs.

For almost four weeks, Claude Code worked through GitHub issues in 11 of my projects on its own. I
priced every one of the 859 PRs it merged. The median was $5.59 at API list prices. PRs that passed
review the first time had a median of $4.19; one needs-fix verdict took it to $8.00.

The most expensive PR cost $65.29: thousands of lines, five runs on one issue. My takeaway is
boring and useful: split big issues before a run starts.

The method, what the numbers do not show, and the raw CSV are in the post.

https://<site>/blog/claude-code-cost-per-merged-pull-request?utm_source=linkedin

## Reddit

Subreddits: r/ClaudeAI, r/ClaudeCode, r/ExperiencedDevs

**Title:** I priced 859 PRs that headless Claude Code merged on its own: median $5.59 at API list
prices

**Body:**

From 6 November to 1 December 2026 I ran Claude Code (Opus 5.5) headless on GitHub issues in my own
projects. Each issue got a lead session that spawned an implementer and a reviewer agent; code
merged the PR when CI was green and the reviewer passed it. I split each issue's total run cost
evenly over the PRs it merged.

What came out:

- Median $5.59 per merged PR, 90th percentile $14.76, mean $7.43, max $65.29.
- PRs whose issue passed review first time: median $4.19. One needs-fix verdict: $8.00. Two: $8.33.
- Under 100 changed lines: median $2.40. 2,000 lines or more: $15.10.
- Runs on issues that merged nothing added 5.7% on top.

The costs are what Claude Code reports per headless run (`total_cost_usd`), cross-checked against
per-call pricing within 1%. The runs were on a subscription, so these are API-equivalent prices,
not a bill. It says nothing about code quality, and the fix-round count is per issue, not per PR.

The write-up has the method, the limits and the CSV with one row per PR:
https://<site>/blog/claude-code-cost-per-merged-pull-request?utm_source=reddit

## Hacker News

**Title:** What unattended Claude Code costs per merged PR: 859 PRs, median $5.59

https://<site>/blog/claude-code-cost-per-merged-pull-request?utm_source=hackernews

## Telegram

I priced every PR that Claude Code merged on its own in almost four weeks: 859 of them, all on
Opus 5.5.

Median $5.59 at API list prices, 90% under $14.76. One needs-fix verdict from the reviewer agent
nearly doubles it: $4.19 against $8.00.

The worst one cost $65.29: thousands of lines and five runs on one issue. So now I split big issues
before a run starts. Boring lesson, cheap fix.

Method, limits and the CSV with every PR:
https://<site>/blog/claude-code-cost-per-merged-pull-request?utm_source=telegram
