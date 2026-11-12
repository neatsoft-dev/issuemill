# The operator's dashboard

The dashboard shows an operator every project of the old engine on one page, read from the
[engine mirror](engine-mirror.md) and the [transcript import](engine-import.md), and updates itself
when a pass of either changes rows.

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                            | What                                                         |
| -------------------------------- | ------------------------------------------------------------ |
| SPA, `/dashboard`                | The live page. An operator lands here after sign-in.         |
| Rail, "Dashboard"                | The first entry, shown to operators only.                    |
| Admin app, `/engine`             | The same overview, read-only, read once when the page opens. |
| `GET /api/engine/overview`       | The SPA's read. Anyone below operator gets 404.              |
| `GET /api/admin/engine/overview` | The admin app's read.                                        |

Seed's own `/overview` page is unchanged.

## What it shows

The wording and the numbers match the old engine's dashboard.

1. **Needs you**: the lead's pause, today's budget when spent, a run that failed or cost over $100
   in the last 24 hours, stalls of the headless loop in that time, and a transcript import whose newest session is older
   than a day.
2. **Waiting on you**: open asks and blocked queue items, grouped by project, read-only.
3. **Today's budget**: the cost of the runs that started today against the daily budget. The
   budget is `engine_meta.daily_budget_usd`, or $300 when unset or invalid.
4. **Key figures**: merged issues per $100 over 7 and 30 days, runs today and running now, and
   failed runs over 7 days.
5. **Lead runs**: the last 20, newest first.
6. **Spend per day**: 30 days, one series per kind of session.
7. **Queue**: counts per status and the open items, blocked first.

Days are the engine's local days, as in the old dashboard. Times on the page use the person's own
format and time zone.

## How it reads

The API reads every card in one read-only transaction, so the cards agree with each other while a
pass commits. The code is in `libs/server/engine-overview/`, one file per card.

The JSON columns are untrusted, since the old engine wrote them. A decision's options are checked
with arktype, and a bad one leaves that ask out. A list of strings keeps at most 50 entries. The
queue shows at most 200 open items. A PR or a waiting row links only to `https://github.com/`.

## Live updates

1. A mirror or import pass that changed rows sends `engine_change`
   ([engine-mirror.md](engine-mirror.md#change-notifications)).
2. The API hears it and sends a hint with the group id `engine` to every operator's sockets. The
   hint carries no data.
3. The SPA reads `/api/engine/overview` again, only while the dashboard is open.

A reconnecting socket pulls everything, the dashboard included, so a change missed while offline
shows up. There is no polling.

## Next

- [Mirror the old engine's data](engine-mirror.md)
- [The rebuild plan](https://github.com/spy4x/ringmaster/issues/21#issuecomment-6712891615)
