# Priorities

Priorities is where the administrator sets each project’s weight and picks the
longest wait ([Set the priorities](queue-limits.md#set-the-priorities)). A free run goes first to a
project that has waited past the longest wait, then by run hours per weight. Saved order breaks
ties ([The ranking](queue-limits.md#the-ranking)).

**You need:** an account with the operator role or higher, and its second factor, to open it; only
an
administrator can change it. An operator or supervisor sees the saved values without controls.

## Where it is

| Where                                | What                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| SPA, `/priorities`                   | The page. Projects, the last row in Limits ("Edit priorities" for administrators, "View priorities" for readers) and the palette's "Go to priorities" (or "order", "rank", "queue", "приоритеты") open it. It has no rail entry and no hotkey ([ui-layout.md](design/ui-layout.md) rule 12). Anyone below operator goes to the app's home. |
| `GET /api/engine/projects`           | Its read: `priorities`, the priorities in force of the projects in every group the person sees (and, for an administrator, of no group), and `plans`, the newest planning order of each repository of the same projects, beside what Limits reads. |
| The command `engine.priorities.set`  | Its one write ([queue-limits.md](queue-limits.md#set-the-priorities)).                                  |

The admin app has no Priorities page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

One card lists the editable projects in groups the person sees and the unassigned projects an
administrator sees. After a rename, only the
[name that controls automation](engine-projects.md#set-a-project-live)
has a row. Higher saved weights appear first. Equal weights
keep their saved order. Each row has a project name and a Weight stepper from 0 to 10. On a phone
the weight sits below the name. A changed row says "weight was N". A zero weight shows
"Spare capacity only". The project can start only when no project with a positive weight can start.

"Settings for all groups" follows, a card of its own with "Longest wait" (0 to 48 hours, 0 shown as
"Off")
and a hint, tied to its control, that says what the value chosen does: with a longest wait on, a
project with weight above 0, work waiting, nothing running and no run started in that many hours
goes first.

Under it, "Planning order" shows, for each repository, the order its newest planning run that
ended done gave its issues ([Planning runs on a live
project](queue-tables.md#planning-runs-on-a-live-project)),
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

With no project an administrator sees "Add project". Before the first read it shows the loading
skeleton, and a failed read (or a read from an older server, which carries no priorities) shows
"Couldn't load the priorities." with Try again; a refusal (401, 403 or 404) says "The server
refused to show the priorities." instead, above the list when one is already shown and the device
is online. When the server cannot be reached and the device has a copy, the page shows it and
warns, online too, that it is one, with its time, and its date
when that was not today ("Not live: showing this page as of 14:00. …").

## The draft

The weight is each row's only Tab stop. Longest wait comes after the list, before Discard and Save.
Rows stay in place while editing. Save sorts by the new weights. Save and Discard return focus to
the last setting edited.

The footer counts each changed weight once, plus the longest wait if it changed.
A draft changed back to the saved priorities is clean
and the footer goes. The footer has Discard, which puts the saved priorities back, and Save. While
a save is on its way the form is disabled, the steppers with it, and refuses a second submit.
Offline, Save is hidden and
a line says to connect. Leaving the page by a link with a draft asks first (`UnsavedGuard`).

## Saving

Save sends one `engine.priorities.set` with:

- `value`: the saved tie order, longest wait and a weight for every
  project in the order (1 for one it has none for);
- `expected`: the priorities the page holds as saved. That is the read the page opened with, or the
  priorities a 409 named (`details.current`), or the answer of the last save. **Never the live read
  at the moment of the save:** a change made elsewhere while the owner edits must come back as a
  409, not be overwritten without a word.

A landed save toasts "Priorities saved." with Undo. Undo sends the
priorities from before as `value` and the saved ones as `expected`, and focuses the list. When the
API finds the priorities already set as sent, the toast says so, with no Undo. Edits made after the
save stay in the draft over the restored priorities, carried the same way as after a 409 (below), so
the next save does not write the undone change back.

A 409 `PRIORITIES_CHANGED` shows a warning above the list: "Someone else changed the priorities
while you were editing. Your changes are kept: save again to replace theirs, or discard to take
theirs." It shows only while the draft, carried as below, still differs from `details.current`: for
example, an Undo with no later edits, or a save whose only edit was to a project since removed,
shows the new priorities without a message. The page takes `details.current` as saved, so the next
save sends it as `expected`. Any other refusal shows the API's words under the form, or "Couldn't
save the priorities. Check your connection, then try again." when it never answered; the draft
stays.

The draft is carried onto `details.current` by one rule: it keeps its own value only where the owner
changed it from the priorities the page held as saved before; else it takes the new one. This holds
for each weight and the longest wait. It takes the latest saved order. A project no longer
listed is dropped with its weight. A new project keeps its saved weight.

## Live reads

The page reads `GET /api/engine/projects` while it is open and again on every engine change
notice. A new read replaces the saved priorities and the draft only while the draft is clean; with
a dirty draft neither the draft nor `expected` changes, so a row never moves under the owner's
hands.

## Files

| File                                             | What                                                     |
| ------------------------------------------------ | -------------------------------------------------------- |
| `libs/ui/priorities-screen.tsx`                  | The screen: props in, callbacks out.                     |
| `libs/ui/priorities-draft.ts`                    | The draft's pure functions: weights, the count, the "was" marks, the carry onto new saved priorities (a 409's or Undo's), the value a save sends. Tested in `priorities-draft.test.ts`. |
| `i18n/app/en.ts`                                 | The page's words, the `Priorities.*` keys, translated in the other catalogs of `i18n/app/`. |
| `apps/spa/src/state/priorities-actions.ts`       | The page's state: the saved priorities, the draft and its edits, the save, Undo, the 409. |
| `apps/spa/src/views/PrioritiesView.tsx`          | The wiring: the projects read, the operator guard, `UnsavedGuard`. |
