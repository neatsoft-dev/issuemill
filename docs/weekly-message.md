# Weekly message

Every Monday at 09:30 the engine pushes one notice, such as "This week: 41 shipped, 10 ideas to
approve". It links to the message's page, `/weekly/<id>` ([the pages](#the-pages)).

## What it contains

The message covers the previous week, Monday to Sunday in the engine's time zone
(`ENGINE_TIME_ZONE`, `UTC` when empty).

- **Check times**, per enabled project: the week's median and p90 duration of finished pull-request
  runs, median time waiting for a runner machine, change against the lowest weekly median of the
  preceding four weeks, and the job that grew most (when at least 0.1 min slower). Cancelled,
  skipped, stale, in-progress, and empty PR runs are excluded. If GitHub fails for one project, it
  is recorded as **Not measured** with a short reason and the rest of the message still goes out.
- **What shipped**, per project: each merged issue with a `feat` pull request by title and link,
  then one count for every other merged issue.
- **Up to ten ideas**: the title, the project, the first sentences of the issue and a link.

The weekly push mentions check times only when at least one project slowed down by **more than
25% and more than 1 minute** compared with its lowest weekly median of the previous four weeks.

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

Each answer is a command (`POST /api/call/<name>`) that answers the idea as stored. It writes an
audit row and a change notice in the same transaction, so every open page refreshes.

- `engine.weekly_idea.answer` with `{ id, decision }`, where `decision` is `approve` or `skip`. The
  same answer again changes nothing. The other answer is 409 `WEEKLY_IDEA_ANSWERED`: undo first.
- `engine.weekly_idea.undo` with `{ id }`.

The API never calls GitHub: it records the label change as owed, and the dispatcher makes it
(`libs/server/engine-queue/weekly-ideas.ts`). Skipping an idea whose approval failed also takes back
any label that approval may have added.

## The pages

- `/weekly` lists the stored messages, newest week first, 30 at a time with "Show more". Each row
  shows the week's days, how many issues shipped and how many ideas wait for an answer. `j`/`k` move
  through the rows and Enter opens one.
- `/weekly/:id` shows the week's ideas first, because they wait for an answer, then check times
  (when recorded for that week), then what shipped. `[` opens the older week and `]` the newer. Each
  idea says where its answer stands with GitHub. When GitHub refused an approval or an Undo, the
  page says why, and a refused Undo offers "Try undo again". A week with no ideas, or with nothing
  shipped, says so.

Now's "Today" strip links to `/weekly` beside "Daily digests", and the palette has "Go to weekly
messages". The rail has no entry ([ui-layout rule 12](design/ui-layout.md)).

Titles and excerpts are text from GitHub. They render escaped, and a title links only to the address
made from the issue's own reference (`issueUrl`), never to a stored address.

- `GET /api/engine/weekly?before=<id>` answers `{ messages, next }`: rows of `{ id, weekStart,
  weekEnd, shippedCount, ideaCount, openCount }`. `next` is the id to pass as `before`, `null` on
  the last page. A `before` that is no UUID or names no message is 400.
- `GET /api/engine/weekly/:id` answers the row's fields, `shipped`, `checkTimes`, `ideas` and the
  neighbours. An id that is no UUID or names no message is 404.

## Who may read and answer

The pages are read as the [daily digests](digest-pages.md#who-may-read-them) are: on the engine
route, by a signed-in operator (or above) with the second factor. A message holds every group's
work, so only who sees every live group reads it (`seesEveryGroup`). Anyone else gets an empty list
and a 404 "Weekly message not found" on a page, as when none is stored. The SPA drops the messages,
and their copies on the device, on sign-out.

Only an administrator who sees every group may answer. Below administrator the API refuses with
`ENGINE_ADMIN_ONLY`, and the page shows no buttons.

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
