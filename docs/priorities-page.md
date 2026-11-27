# Priorities

Priorities is where the administrator orders the projects, the first getting the next free run,
and turns "Focus today" on or off for each. The weights, the share mode and the longest wait are
sent back unchanged; the API sets them ([Set the priorities](engine-queue.md#set-the-priorities)).

**You need:** an account with the operator role or higher, and its second factor, to open it; a
save needs the administrator role (an operator or supervisor gets 403 `ENGINE_ADMIN_ONLY`).

## Where it is

| Where                                | What                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| SPA, `/priorities`                   | The page. Limits' last row "Edit priorities" and the palette's "Go to priorities" (or "order", "rank", "focus", "focus today", "queue", "приоритеты") open it. It has no rail entry and no hotkey ([ui-layout.md](design/ui-layout.md) rule 12). Anyone below operator goes to the app's home. |
| `GET /api/engine/projects`           | Its read: `priorities`, the priorities in force, beside what Limits reads.                              |
| The command `engine.priorities.set`  | Its one write ([engine-queue.md](engine-queue.md#set-the-priorities)).                                  |

The admin app has no Priorities page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

One card with a row per registered project, first first: a drag handle, the position, the name
(two lines at most), a muted "was N" when the row stands somewhere other than where it was saved,
the "Focus today" switch (named "Focus today: <project>"), and Move up and Move down buttons
(named "Move <project> up" and "down"). The first row has no Move up and the last no Move down,
each leaving an empty slot so the columns line up; with one project there are none. A line under
the card says Focus today ends at midnight on the engine's clock and that weights, share mode and
the longest wait stay as they are.

With no project the page offers "Add project". Before the first read it shows the loading
skeleton, and a failed read (or a read from an older server, which carries no priorities) shows
"Couldn't load the priorities." with Try again.

## The draft

Every move and switch changes a draft, not the engine. A row moves by dragging its handle, by the
keyboard on the handle (Space or Enter picks it up, the arrows move it, Space or Enter drops it,
Escape puts it back), or with its Move buttons, which stay out of the Tab order so the handle and
the switch are a row's two stops. After a button move focus stays on that button of the moved row,
or on the row's other one when the move took the row to an end.

While the draft differs from the saved priorities, a footer counts the changes: the fewest
projects that must move to get from the saved order to the draft's (one project moved from 12th to
1st is one change), plus each switch that differs. A draft moved back to the saved order is clean
and the footer goes. The footer has Discard, which puts the saved priorities back, and Save. While
a save is on its way the form is disabled and refuses a second submit. Offline, Save is hidden and
a line says to connect. Leaving the page by a link with a draft asks first (`UnsavedGuard`).

## Saving

Save sends one `engine.priorities.set` with:

- `value`: the draft's order and focus, with the saved weights, share mode and longest wait;
- `expected`: the priorities the page holds as saved. That is the read the page opened with, or the
  priorities a 409 named (`details.current`), or the answer of the last save. **Never the live read
  at the moment of the save:** a change made elsewhere while the owner edits must come back as a
  409, not be overwritten without a word.

A landed save toasts "Priorities saved." with who goes first now and Undo. Undo sends the
priorities from before as `value` and the saved ones as `expected`, and focuses the list. When the
API finds the priorities already set as sent, the toast says so, with no Undo.

A 409 `PRIORITIES_CHANGED` shows a warning above the list: "Someone else changed the priorities
while you were editing. Your order is kept: save again to replace theirs, or discard to take
theirs." The page takes `details.current` as saved, so the next save sends it as `expected`. The
draft keeps its order for the projects it knows, drops a project no longer registered, and adds a
new one at the end with its focus now. Any other refusal shows the API's words under the form, or
"Couldn't save the priorities. Check your connection, then try again." when it never answered; the
draft stays.

## Live reads

The page reads `GET /api/engine/projects` while it is open and again on every engine change
notice. A new read replaces the saved priorities and the draft only while the draft is clean; with
a dirty draft neither the draft nor `expected` changes, so a row never moves under the owner's
hands.

## Files

| File                                             | What                                                     |
| ------------------------------------------------ | -------------------------------------------------------- |
| `libs/ui/priorities-screen.tsx`                  | The screen: props in, callbacks out.                     |
| `libs/ui/priorities-draft.ts`                    | The draft's pure functions: moves, the count, "was N", the carry onto a 409's priorities, the value a save sends. |
| `libs/ui/priorities-text.ts`                     | The page's words, English only, as Limits'.              |
| `apps/spa/src/state/priorities-actions.ts`       | The page's state: the saved priorities, the draft, the save, Undo, the 409. |
| `apps/spa/src/views/PrioritiesView.tsx`          | The wiring: the projects read, the operator guard, `UnsavedGuard`. |
