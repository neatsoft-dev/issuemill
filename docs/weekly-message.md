# Weekly message

Every Monday at 09:30 the engine pushes one notice, such as "This week: 41 shipped, 10 ideas to
approve". It links to the message's page, `/weekly/<id>`, which the app gets with
[#3462](https://github.com/spy4x/issuemill/issues/3462).

## What it contains

The message covers the previous week, Monday to Sunday in the engine's time zone
(`ENGINE_TIME_ZONE`, `UTC` when empty).

- **What shipped**, per project: each merged issue with a `feat` pull request by title and link,
  then one count for every other merged issue.
- **Up to ten ideas**: the title, the project, the first sentences of the issue and a link.

## Which ideas appear

An idea is an open issue of a live project that:

- the owner's account wrote;
- has the `enhancement` label and `p4-low` or `p5-someday`;
- is in no open milestone;
- has none of the labels `manual`, `needs-decision` and `in-progress`;
- was not approved before, and is not skipped now.

The job reads the newest 200 open `enhancement` issues of each project. Ideas never offered come
first. When they fill fewer than ten places, ideas offered before without an answer return, the
longest ago first. Then `p4-low` goes before `p5-someday`, and newer issues before older ones.
Projects take turns, one idea each, so the largest list does not fill every place.

## The answers

- **Approve** replaces the priority label with `p3-medium` on GitHub; the dispatcher makes the
  change on its next pass. When GitHub refuses it, the idea counts as unanswered again.
- **Skip** hides the idea for 90 days. The issue on GitHub stays unchanged.
- **Undo** takes either answer back. After an approval it restores the old priority label.
- **No answer** changes nothing, and the idea may return in a later week.

## When it runs

A systemd user timer starts it at 09:30 in the host's local time
([install it](homelab-engine-jobs.md#the-weekly-message)). If the machine was off then, it runs once
when the machine is back, and covers only the last full week. While a deploy holds the engine the
run is skipped until the next Monday, so run it by hand that week.

## Run it by hand

```sh
deno task engine:weekly --dry-run  # prints the message, stores and pushes nothing
deno task engine:weekly --no-push  # stores the message without a push
deno task engine:weekly            # stores the message and pushes the notice
```

Each week is stored once. A second run keeps the stored message, and pushes only when no push went
out before. The owner's real topic gets the push only where `ENGINE_PUSHES_LIVE` is `true`
([engine pushes](engine-pushes.md)).
