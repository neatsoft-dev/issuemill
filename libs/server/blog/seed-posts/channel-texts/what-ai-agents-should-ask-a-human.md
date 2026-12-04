# Channel texts: What should wait on a human, and what shouldn't

Post: `what-ai-agents-should-ask-a-human`. Replace `<site>` with the site's domain once it is
chosen.

## X

My agents may ask me only about what a revert cannot undo. In 3.7 weeks, 95 of 1,461 lead runs
asked anything. The actions I answered waited a median of 9.6 hours. A wrong guess caught by the
reviewer costs about $4.

https://<site>/blog/what-ai-agents-should-ask-a-human?utm_source=x

## LinkedIn

A question from an AI agent costs more than it looks. The ones I answered waited a median of 9.6
hours for me.

So my rule for agents is short: ask only when a revert cannot undo it. Deleting data, rotating a
secret, messaging customers, changing a running service the task did not name. A choice between two
good options is not on the list: the agent picks, writes the pick on the issue, and keeps going.

In 3.7 weeks, 95 of 1,461 lead runs asked me anything. 85 of the asks were things only I could
do, like a missing env value. Across 859 merged agent PRs, none was reverted.

The post has the rule word for word, the asks by kind, and what waited while I was asleep.

https://<site>/blog/what-ai-agents-should-ask-a-human?utm_source=linkedin

## Reddit

Subreddits: r/ClaudeAI, r/ExperiencedDevs, r/ClaudeCode

**Title:** Which decisions should a coding agent ask a human about? My rule, and what 1,461 lead
runs asked under it

**Body:**

I run Claude Code headless on GitHub issues. My autonomy rule lets an agent ask me only when a
revert cannot undo the step (destroying data, rotating a secret, messaging customers, deleting the
only copy), when it would change a running service the task did not name, when the reviewer failed
the same work twice for the same reason, or when a rule disagrees with my written direction.
Everything else, choices included, it decides and writes down on the issue.

From 6 November to 1 December:

- 95 of 1,461 lead runs (6.5%) asked anything.
- 90 asks: 85 actions only I could do, 4 real decisions, 1 suspected prompt injection.
- Decisions were answered in 1.1 to 5.8 hours. Actions: median 9.6 hours, and 64 of 85 are still
  open.
- 859 agent PRs merged; the one revert merged in that time was not of an agent PR.

What I could not measure: which asks were unnecessary. The data records when I answered, not
whether the question was worth it.

The rule text and the tables:
https://<site>/blog/what-ai-agents-should-ask-a-human?utm_source=reddit

## Hacker News

**Title:** What should an AI coding agent ask a human? 95 of 1,461 lead runs asked

https://<site>/blog/what-ai-agents-should-ask-a-human?utm_source=hackernews

## Telegram

My agents may ask me only about what a revert cannot undo. Everything else they decide themselves
and write the choice on the issue.

In 3.7 weeks: 95 of 1,461 lead runs asked me anything. The actions I answered waited a median of
9.6 hours. A wrong guess that the reviewer catches costs about four dollars and no waiting. I take
the four dollars.

https://<site>/blog/what-ai-agents-should-ask-a-human?utm_source=telegram
