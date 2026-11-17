# Limits

Limits is where the administrator sets what the lead may spend and run: the daily budget for every
project, and each project's lead limit, the most lead runs the lead starts there at once.

**You need:** an account with the operator role or higher, and its second factor, to open it; a
change needs the administrator role (an operator or supervisor gets 403 `ENGINE_ADMIN_ONLY`).

## Where it is

| Where                                         | What                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| SPA, `/limits`                                | The page. The rail's "Limits" (in the Account sheet on a phone), `g l`, the palette's "Go to limits" (or "limit", "lead limit", "budget", "concurrency", "slots"), Spend's "All limits" and Now's spent-budget alarm open it. Anyone below operator goes to the app's home. |
| `PUT /api/engine/budget`                      | Sets the daily budget ([engine-budget.md](engine-budget.md)).   |
| `PUT /api/engine/projects/:name/lead-limit`   | Sets one project's lead limit ([engine-projects.md](engine-projects.md#set-the-lead-limit)). |

The admin app has no Limits page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

- **Daily budget**: the budget, today's spend, and an edit button that opens a field of whole
  dollars from 0 to 1000. It is Spend's field and saver, shared (`BudgetField` in
  `libs/ui/budget-field.tsx`, `createBudget` in `apps/spa/src/state/budget-actions.ts`), so it
  behaves as [Spend's](spend-page.md#change-the-daily-budget) does: Enter saves, Escape cancels,
  anything that is no budget (`150.5`, `1e3`, `1001`) is refused in the field before any request,
  and a saved budget toasts "Daily budget set to $X." with today's spend and Undo. On Limits, Undo
  also focuses the budget's edit button again.
- **Lead limits**: one row per project, in the API's order, with its runs going, "View project" and
  a stepper from Off (0) to 10. A step saves at once and toasts "<project>: lead limit set to N."
  with Undo, which focuses the stepper again.
- A change made elsewhere since the page read it (a 409) shows the number now and the API's words:
  in the budget field, which stays open, or under that project's row. The platform's API client
  drops an error's `details`, so the page reads its own data again to learn the number now.
- Offline the budget is plain text, every stepper is disabled, and the page says why once, under
  its title.
- The page shows nothing for 300 ms, then skeletons; a failed read gives its group its own error
  with "Try again", and the other group still shows. With no project, it offers Add project.

`j` and `k` move focus from the budget's edit button through each stepper and back, stopping at
the ends; they do nothing while the budget field is open or single-key shortcuts are off.

## How it reads

It shares two reads: Now's overview of all projects (`GET /api/engine/overview`, for the budget
and today's spend) and the Projects page's list (`GET /api/engine/projects`, for each lead limit and
its runs going). Both are read while the page is open and again on every hint that the mirror
changed. Each save is one request; the page's savers are made when it opens and dropped when it
closes, so a save still on its way never reports on the next page.

## Next

- [Spend](spend-page.md): today's spend against the daily budget, and a month's costs.
- [Add a project](engine-projects.md): register a repository, which starts at lead limit 0.
