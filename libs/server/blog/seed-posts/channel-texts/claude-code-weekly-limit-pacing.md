# Channel texts: Pacing headless Claude Code against the weekly limit

Post: `claude-code-weekly-limit-pacing`. Replace `<site>` with the site's domain once it is chosen.

## X

My headless Claude Code engine stopped at 90% of its weekly quota and then sat idle for 4.7 days.
Now it compares the quota used with the share of the week gone, and only ranks work by it.

https://<site>/blog/claude-code-weekly-limit-pacing?utm_source=x

## LinkedIn

My most careful employee was a rule: stop at 90% of the weekly Claude quota.

On 20 November my engine for unattended Claude Code reached 90% and stopped. It did nothing for
about 4.7 days, checked its queue 665 times, and said "paused" every time. In the week after,
starting 23 November, its run time fell to a third of the week before.

So I removed the stop. Now the engine compares two shares: how much of the weekly quota it used,
and how much of the week has gone. That comparison only decides which project goes first. A daily
dollar limit caps the spend, and on quota only Anthropic's own refusal stops a run.

The post has the code, a slider to try your own numbers, and the week-by-week figures.

https://<site>/blog/claude-code-weekly-limit-pacing?utm_source=linkedin

## Reddit

Subreddits: r/ClaudeAI, r/ClaudeCode

**Title:** Pacing headless Claude Code against the weekly limit: why a 90% stop was the wrong rule

**Body:**

I run Claude Code headless on GitHub issues on my own Claude subscriptions. In November I had a
rule: pause every run at 90% of the weekly quota until the reset. On 20 November it fired, and the
engine sat idle for about 4.7 days. The quota never ran out; the rule just never let it get used.

What I do now:

- Read the weekly usage from the `rate_limit_event` lines in `claude -p --output-format
  stream-json`. They carry the used percentage and the reset time for the five-hour and the
  seven-day window.
- Compare the share of the quota used with the share of the week gone. Ahead of an even pace, the
  work that can wait goes later. Behind it, the account needs more use before the reset.
- Use that only to break ties between projects. On quota, nothing stops a run except Anthropic
  refusing it at the real limit. A daily dollar limit caps the spend, and the engine also holds new
  runs while too many CI jobs wait or the CPU is busy.

On 1 December one account hit 100% two hours before its reset, which is close to ideal. The other
hit it about 14 hours early, so pacing alone does not prevent that.

Code, a slider to try your own numbers, and the week-by-week table:
https://<site>/blog/claude-code-weekly-limit-pacing?utm_source=reddit

## Hacker News

**Title:** Pacing headless Claude Code against the weekly limit

https://<site>/blog/claude-code-weekly-limit-pacing?utm_source=hackernews

## Telegram

My engine for unattended Claude Code had a careful rule: stop at 90% of the weekly quota. On 20
November it stopped and then did nothing for 4.7 days. Very careful. Very useless.

Now it compares the quota used with the share of the week gone, and only uses that to decide which
project goes first. On quota, only Anthropic's own refusal stops a run.

The code and a slider for your own numbers:
https://<site>/blog/claude-code-weekly-limit-pacing?utm_source=telegram
