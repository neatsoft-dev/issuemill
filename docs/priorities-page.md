# Priorities

Priorities is where the administrator orders the projects, the first getting the next free run,
turns "Focus today" on or off for each, sets each one's weight, and picks the share mode and the
longest wait ([Set the priorities](engine-queue.md#set-the-priorities)). The engine stores all of
them and ranks free runs by all of them ([The ranking](engine-queue.md#the-ranking)).

**You need:** an account with the operator role or higher, and its second factor, to open it; a
save needs the administrator role (an operator or supervisor gets 403 `ENGINE_ADMIN_ONLY`).

## Where it is

| Where                                | What                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| SPA, `/priorities`                   | The page. Limits' last row "Edit priorities" and the palette's "Go to priorities" (or "order", "rank", "focus", "focus today", "queue", "приоритеты") open it. It has no rail entry and no hotkey ([ui-layout.md](design/ui-layout.md) rule 12). Anyone below operator goes to the app's home. |
| `GET /api/engine/projects`           | Its read: `priorities`, the priorities in force of the projects in every group the person sees (and, for an administrator, of no group), and `plans`, the newest planning order of each repository of the same projects, beside what Limits reads. |
| The command `engine.priorities.set`  | Its one write ([engine-queue.md](engine-queue.md#set-the-priorities)).                                  |

The admin app has no Priorities page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

One card with a row per project the Projects page lists (registered, or known only from runs, the
queue or a lead limit) in a group the person sees, first first: a drag handle, the position, the name
(two lines at most) with a muted line under it, Move up and Move down buttons (named "Move
<project> up" and "down"), the word "Weight" with a stepper from 0 to 10 (named "Weight:
<project>"), and the "Focus today" switch (named "Focus today: <project>"). The muted line says
"was N" when the row stands somewhere other than where it was saved, "weight was N" when its
weight differs from the saved one, or both, as "was 3 · weight was 1". The first row has no Move
up and the last no Move down, each leaving an empty slot so the columns line up; with one project
there are none. On a phone the row takes two lines, the weight and the switch on the second; from
640 px it is one line. A line under the card says Focus today ends at midnight on the engine's
clock, that in share mode a higher weight gets more of the free runs, and that weight 0 runs only
when no other project has work, unless Focus today is on for it.

A group "Sharing" follows, a card of its own: "Share mode" (Share or Strict) and "Longest wait"
(0 to 48 hours, 0 shown as "Off"), each with a hint, tied to its control, that says what the
value chosen does. The hints follow the engine's ranking: share splits free runs by weight over
the last 24 hours, ties by the order; strict goes by the order; with a longest wait on, a project
with weight above 0, work waiting, nothing running and no run started in that many hours goes
first.

Under them, "Planning order" shows, for each repository, the order its newest planning run that
ended done gave its issues ([Planning runs on a live project](engine-queue.md#planning-runs-on-a-live-project)),
newest run first. It is the order as the run answered it, not as it was cut to the run's
candidates. Each repository is one closed disclosure whose line reads "acme/shop · 12 issues ·
11 Nov 20:52"; open, it shows "Open the run" and the issues in that order, each linked to GitHub.
It shows only the repositories and issues of the projects this page lists: those in every group
the person is in, and for an administrator those of no group too. An order whose issues are all of
other groups' projects stays, with no issues. The server keeps only `owner/repo#n` entries, matches
them to projects in any letter case, and gives each once and at most 200 per run, counted after
that cut. A name that is not exactly a project with a group shows only when the person sees every
project it matches. With no such run the section says "No planning run has finished yet."; an older
server's read, which carries no `plans`, shows no section.

With no project the page offers "Add project". Before the first read it shows the loading
skeleton, and a failed read (or a read from an older server, which carries no priorities) shows
"Couldn't load the priorities." with Try again; a refusal (401, 403 or 404) says "The server
refused to show the priorities." instead, above the list when one is already shown and the device
is online. When the server cannot be reached and the device has a copy, the page shows it and
warns, online too, that it is one, with its time, and its date
when that was not today ("Not live: showing this page as of 14:00. …").

## The draft

Every move, switch, weight, mode and wait changes a draft, not the engine. A row moves by dragging its handle, by the
keyboard on the handle (Space or Enter picks it up, the arrows move it, Space or Enter drops it,
Escape puts it back), or with its Move buttons, which stay out of the Tab order so the handle, the weight and
the switch are a row's three stops; Share mode and Longest wait come after the list, before
Discard and Save. After a button move focus stays on that button of the moved row,
or on the row's other one when the move took the row to an end.

While the draft differs from the saved priorities, a footer counts the changes: the fewest
projects that must move to get from the saved order to the draft's (one project moved from 12th to
1st is one change), plus each switch and each weight that differs, plus one for the share mode and
one for the longest wait when they differ. A draft changed back to the saved priorities is clean
and the footer goes. The footer has Discard, which puts the saved priorities back, and Save. While
a save is on its way the form is disabled, the steppers with it, and refuses a second submit. Offline, Save is hidden and
a line says to connect. Leaving the page by a link with a draft asks first (`UnsavedGuard`).

## Saving

Save sends one `engine.priorities.set` with:

- `value`: the whole draft: its order, focus, share mode, longest wait and a weight for every
  project in the order (1 for one it has none for);
- `expected`: the priorities the page holds as saved. That is the read the page opened with, or the
  priorities a 409 named (`details.current`), or the answer of the last save. **Never the live read
  at the moment of the save:** a change made elsewhere while the owner edits must come back as a
  409, not be overwritten without a word.

A landed save toasts "Priorities saved." with who goes first now and Undo. Undo sends the
priorities from before as `value` and the saved ones as `expected`, and focuses the list. When the
API finds the priorities already set as sent, the toast says so, with no Undo. Edits made after the
save stay in the draft over the restored priorities, carried the same way as after a 409 (below), so
the next save does not write the undone change back.

A 409 `PRIORITIES_CHANGED` shows a warning above the list: "Someone else changed the priorities
while you were editing. Your changes are kept: save again to replace theirs, or discard to take
theirs." It shows only while the draft, carried as below, still differs from `details.current`: for
example, an Undo with no later edits, or a save whose only edit was moving a project since removed,
shows the new priorities without a message. The page takes `details.current` as saved, so the next
save sends it as `expected`. Any other refusal shows the API's words under the form, or "Couldn't
save the priorities. Check your connection, then try again." when it never answered; the draft stays.

The draft is carried onto `details.current` by one rule: it keeps its own value only where the owner
changed it from the priorities the page held as saved before; else it takes the new one. This holds
for each switch and weight, the share mode and the longest wait. For the order:

- The order is the new one, except for the projects the owner moved.
- Each project the owner moved goes back past the projects they had moved it past, and otherwise
  stands where the new order has it.
- A project no longer listed is dropped with its weight. A new one stands where the new order has
  it, with its focus and weight.

## Live reads

The page reads `GET /api/engine/projects` while it is open and again on every engine change
notice. A new read replaces the saved priorities and the draft only while the draft is clean; with
a dirty draft neither the draft nor `expected` changes, so a row never moves under the owner's
hands.

## Files

| File                                             | What                                                     |
| ------------------------------------------------ | -------------------------------------------------------- |
| `libs/ui/priorities-screen.tsx`                  | The screen: props in, callbacks out.                     |
| `libs/ui/priorities-draft.ts`                    | The draft's pure functions: moves, weights, the count, the "was" marks, the carry onto new saved priorities (a 409's or Undo's), the value a save sends. Tested in `priorities-draft.test.ts`. |
| `i18n/app/en.ts`                                 | The page's words, the `Priorities.*` keys, translated in the other catalogs of `i18n/app/`. |
| `apps/spa/src/state/priorities-actions.ts`       | The page's state: the saved priorities, the draft and its edits, the save, Undo, the 409. |
| `apps/spa/src/views/PrioritiesView.tsx`          | The wiring: the projects read, the operator guard, `UnsavedGuard`. |
