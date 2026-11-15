# A run's page

A run's page shows an operator one run of the old engine: its report, its facts and its progress
notes, read from the [engine mirror](engine-mirror.md). A run of the new engine
([engine runs](engine-runs.md)) the mirror does not hold has a page too, read from `runs` and
`run_events`. It updates itself when a mirror pass
changes rows, so the status, the activity line and the cost follow a running run.

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                              | What                                                           |
| ---------------------------------- | -------------------------------------------------------------- |
| SPA, `/runs/:id`                   | The live page. A row on Now, Runs or a project's page opens it. |
| Admin app, `/engine/runs/:id`      | The same page, read-only, read once when it opens.             |
| `GET /api/engine/runs/:id`         | The SPA's read. Anyone below operator gets 404, and no read.   |
| `GET /api/admin/engine/runs/:id`   | The admin app's read.                                          |

An id that is no UUID, or a run neither the mirror nor the new engine holds, answers 404, and the page says "Run not
found". The run a run picks up from links to its own page. The project shows as text, since there
are no project pages.

## What it shows

The wording matches the old engine's run page.

1. **Report**: the status and what it means, the activity line ("Now: …") while the run goes, and
   the parts of the run's final answer: what happened, what needs you, its pull requests, a
   handoff, what it waits on, a planning run's queue order and proposed relations, the issue's
   relations on GitHub, an alert, good news, what it noticed outside the issue, and its lessons.
2. **Facts**: status, issue with its full title, project, model, start, duration, cost, turns,
   review rounds, CI wait, and the run it picks up from.
3. **Progress notes**: the run's notes and the old engine's own events, oldest first. The prompt
   (`start`) and every tool call (`tool`) are left out.

The header names the run "#12 Its title", on one line on a phone and wrapping from `sm` up, so
Facts carries the full title a phone cuts. It reads "Run" while the page loads and when the read
fails; after a successful Try again, focus moves to it. The SPA's rail marks Runs, the admin's
Engine.

The old page's stop control is not here yet. The data has what it needs: `stop` is the stop asked
of a run of the new engine (`askedAt`, the graceful stop's `deadline`, or `now: true`), `null` when
none was, and `stoppable` is true only for a run of the new engine that is running. A run of the
old instance has `stop: null` and `stoppable: false`, so the page never offers to stop it. The
stop itself: [engine runs, "From the API"](engine-runs.md#from-the-api). Times use the person's
own format and time zone.

A run of the new engine has no issue, title, parent, review rounds, CI wait, lessons or relations;
its timeline holds its stop asks, its stop, its cost alert and its end.

## How it reads

The API reads the run, its notes, its lessons and its issue's relations in one read-only
transaction. The code is in `libs/server/engine-run/`.

Everything the run wrote is untrusted. Its answer (`runs.result`) is checked field by field with
arktype, and a malformed field is left out. Each text keeps at most 20,000 characters, a list at
most 50 entries, the timeline the newest 500 events, and the lessons and relations 100 each. A
pull request links only when it is the owner's (`https://github.com/spy4x/<repo>/pull/<n>`),
and the run's text renders as plain text, never as markup or a link.

## Live updates

The page uses the dashboard's path ([engine-overview.md](engine-overview.md#live-updates)): a pass
that changed rows sends `engine_change`, the API sends the `engine` hint to every operator's
sockets, and the SPA reads the open run again. There is no polling.

The mirror passes every 5 minutes, so the activity line is at most about 5 minutes behind the
run. A pass rewrites only the rows that changed.

## Next

- [The operator's dashboard](engine-overview.md)
- [Mirror the old engine's data](engine-mirror.md)
