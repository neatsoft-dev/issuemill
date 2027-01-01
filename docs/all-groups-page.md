# All groups

All groups is the morning glance across every group the person is a member of: what each group
spent today against its daily limit, each account's runs, merged PRs and spend today and in
7 days, and whatever holds an account or a group. It changes nothing; a row opens
[Limits](limits-page.md) with that row's group chosen in the rail's group picker.

**You need:** an account with the operator role or higher, and its second factor, to open it.

## Where it is

| Where                      | What                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------- |
| SPA, `/limits/groups`      | The page. Limits' row "View all groups" and the palette's "Go to all groups" (or "groups", "overview", "accounts", "claude accounts", "subscriptions", "weekly usage", "holds", "held", "группы") open it. It has no rail entry and no hotkey ([ui-layout.md](design/ui-layout.md) rule 12); the rail keeps Limits marked, since the address is under `/limits`. Anyone below operator goes to the app's home. |
| `GET /api/engine/projects` | Its read, with no `?group=`: every group of the person's scope at once.                                 |

The admin app has no All groups page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

- **The title "All groups" and the verdict under it.** While the engine is paused, the page shows
  the reason and any end time, even with no accounts. For example, "Engine paused until 14:30.
  Scheduled maintenance" or "Engine paused. Scheduled maintenance". Rows still show their own holds.
  When the pause ends, the page returns to "Nothing is held" or "2 of 5 accounts held",
  with no verdict if there are no accounts.
  An account counts as held when it has no sign-in on this machine, it is paused by the owner,
  its agent refused it at its usage limit or two of its lead runs failed in a row and the hold
  is still in force, or its group is at its daily limit or has none set.
  Neither verdict appears while the page loads, after a failed read, offline or over the
  device's copy.
- **One section per group**, in the API's order (by name), each a group the person is a member
  of, with an account or not:
  - "Spent today" against the group's daily limit, the bar Now and Spend draw (red while the group
    is held), without their "Group limits" sum line, when the group owns an account and has a
    limit above 0.
  - Once, in the danger tone, why the group starts nothing: "At its limit: its projects start
    nothing new today." or "No limit set yet, so its projects start nothing. Set one to let them
    run." The account rows below do not repeat it.
  - One row per account, by name: its name; "No sign-in on this machine: its projects start
    nothing." in the danger tone; "Refused at its usage limit. Its projects wait until <time>."
    or "Two lead runs failed in a row. Its projects wait until <time>." in the warning tone; and
    Limits' two muted lines, "Today: 3 runs · 1 merged PR · $31 of the group's $50" and "7 days:
    12 runs · 5 merged PRs · $140.00".
  - A group with no account says "No account in this group yet." with the link "Assign one
    on Limits", which opens Limits with that group chosen.
- **"No group"**, last, for an administrator only: the accounts of no group, each saying "Offered
  to no project until you assign it to a group." Their today line has no group limit. They count
  as held only for no sign-in, the owner's pause, a refusal or failed lead runs.
- A person in no group, with nothing of no group to see, gets "You belong to no group yet" and
  "Once someone adds you to a group, its accounts and runs show here."

Each account shows its provider when known. The fill shows weekly usage and the tick shows how
much of the 168 hours before that account’s reset has passed. The difference between the two
whole percentages says how far ahead or behind it is. Pace changes neither holds nor scheduling.
The row gives the local reset time with its zone, the countdown and the age of the weekly reading.
A session report alone leaves that age unchanged. Without a reset the row shows usage alone.
If the weekly time is unknown or at least 15 minutes old, only a known reset remains. The same
applies offline, on a saved copy or after a failed read. At reset the row waits for the new week’s
first reading.

Each row is one link. Its name says where it leads, "work, Client A: open Client A's limits" (no
group: "loose, no group: open limits"), and its hold and number lines describe it
(`aria-describedby`). A click or Enter on it chooses its group in the rail's picker and opens
`/limits`; a row of no group opens `/limits` with the picker as it is. `j` and `k` move a highlight
through every row of every section, stopping at the ends, and Enter opens the highlighted one; they
do nothing while single-key shortcuts are off.

The page shows nothing for 300 ms, then skeletons. When the server cannot be reached (no network,
or a proxy's 502 during a deploy), the page shows the device's copy and warns, online too, that it
is one, with its time, and its date when that was not today ("Not live: showing groups as of
14:00. …"); offline with no copy it says
"You're offline. Groups show here once you're back online." With no copy, a failed read says
"Couldn't load groups. Check your connection, then try again." with "Try again", over the groups
already shown if any; a refusal (401, 403 or 404) says "The server refused to show these groups.
Sign in again, or try again later." instead.

## How it reads

The page has a store of its own, `allGroupsStore` (`apps/spa/src/state/engine-projects.ts`): the
Projects and Limits store's code with no group selected, so the rail's picker never narrows it. It
reads while the page is open and again on every hint that the mirror changed, keeps its last
answer on the device, and is cleared on sign-out. The server scopes the read with
`readSelectedScope` (`libs/server/engine-settings/groups.ts`): with no group it is the person's
whole scope, their live groups, plus the accounts of no group for an administrator. `groups` lists
every group of that scope, `groupLimits` the limit and spend today of each that owns an account,
and `accounts` each account with its group, sign-in, hold and `stats`. The integration test "All
groups' read without a group gives a member nothing of a group they are not in"
(`tests/integration/engine-account-groups.integration.test.ts`) covers that a member never gets
another group's accounts, choices, limits or spend, and that only an administrator gets the
accounts of no group.

## Next

- [Limits](limits-page.md): where each group's daily limit, the accounts and the lead limits are
  set.
- [Spend](spend-page.md): today's spend against the sum of the group limits, and a month's costs.
