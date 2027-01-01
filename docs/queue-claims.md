### Claims

One issue gets one lead run, also across a crash. The starter makes the run's id, then claims the
item with one conditional update: `status` 4, `run_id` and `lease_until`, 3 hours 15 minutes ahead
(the run's deadline plus 15 minutes). Only a queued row can be claimed, so of two starters one wins,
and the loser starts nothing. The queue walk never decides a claimed item, and no later plan, wake
or blocker queues it again. The gate sweep can still record a `would_start` row for a claimed issue
whose pull request passed its gate; that row starts nothing and changes no queue item.

| What happens after the claim      | The item                                                       |
| --------------------------------- | -------------------------------------------------------------- |
| The run starts                    | Stays claimed                                                  |
| The start answers a failure       | Queued again at once, so the next pass can start it            |
| The start throws                  | Stays claimed, because the unit may be running                 |
| The dispatcher dies before a unit | Stays claimed until the lease passes, then one failed attempt  |
| The lease passes, the run runs    | Stays claimed                                                  |
| The lease passes, the run is over | Settled late, else one failed attempt (`lease expired`), below |
| The run ends                      | Moves as the next table says                                   |

Every tick expires claims first, right after its lock and also while paused, and logs one
`lease expired: <issue>` line per item. A claim whose run has no row in `runs` counts as not
running.

A run can end while its item stays claimed, because `finish` failed or was killed before the item
moved. Its other unfinished work is its [closing steps](engine-runs.md#closing-steps). Each
dispatcher pass, also while paused, settles such a run from its stored answer before the
tick (`settle-ended.ts`), once it ended 870 seconds (`STOP_TIMEOUT_SEC`) ago; until then its claim
does not expire. The dispatcher checks lease expiry at the time it began collecting ended runs.
If the timeout passes during collection, the next pass can still settle the run first.
A failed try is an `Error` event `the ended run's item was not settled: …` on the
run. The claim still expires when its lease passes, and after 20 failed tries the run is not tried
again. A failed start and an expired lease both keep the item's `run_id`, so a lead's
`in-progress` label still on the issue stays this item's own claim and the next pass does not drop
the item and its handoff. The next claim replaces the `run_id`.

A failed attempt adds 1 to `attempts`. The item is queued again, or blocked at the second one, so
an item that keeps failing stops starting. Recovery queues an item blocked with `no answer` once
more, and "Needs you" leaves it out until then; when that run
also ends without an answer, the reason
counts the failed runs and "Needs you" shows the item. An expired
lease keeps the stored handoff. A dropped
item loses it, so an item queued again later starts without it. That holds on all four paths: a
new plan, the pass's own check, a dropped blocker queued again, and a dropped item a wake queues
again.

When a run ends, `finish` or the sweep that closes a dead unit moves the item it claimed
(`settle.ts`). H is the answer's `handoff`, S its `summary`, and "stored" the handoff already on the
row; a blank text counts as none. The previous end is the status of the newest lead run on the
same issue, in any letter case, that started before this run and is not running, parked, stopped or
refused at the usage limit, read from `runs`; none counts as not `done`. A park, a stop or a refusal
in between does not hide a done run, so done, parked, done on an open issue counts a failed attempt,
and a run settled late never reads a run that started after it.

| The run ended                                    | Status                | Reason                                         | Handoff           |
| ------------------------------------------------ | --------------------- | ---------------------------------------------- | ----------------- |
| `done`, issue closed                             | done                  | S                                              | cleared           |
| `done`, issue open or unreadable, the previous end not `done` | queued   | S                                              | H, S or stored    |
| `done`, issue open or unreadable, the previous end `done`     | failed attempt | `done twice, issue still open: <S or no answer>` | H, S or stored |
| `parked`                                         | queued at rank 0      | S                                              | H or stored       |
| `parked` again with a handoff, no valid merge, watch or issue wait, and no rescue work | queued at rank 0, retry in 30 minutes | S | H or stored |
| `parked` with no valid `merge`, `watch` or `waits_on`, a worktree unpushed again | failed attempt, at rank 0 while queued | `unpushed commits in <paths>: S` | H or stored |
| `stopped`, a worktree unpushed again             | failed attempt        | `unpushed commits in <paths>: stopped`         | H or stored       |
| `blocked`                                        | blocked               | the decision's question, `needs_owner` or S    | H or stored       |
| `waiting`                                        | waiting               | S                                              | H or stored       |
| `stopped`                                        | queued                | `stopped`                                      | H or stored       |
| `limited`                                        | queued, no attempt    | `refused by its provider (usage limit or sign-in), no attempt spent` | H or stored |
| `failed`, `timeout`, `budget`, `turns`           | failed attempt        | `<status>: <S or no answer>`; with no S from the third attempt on, `<status>: <n> runs failed, the last with no answer` | H or stored; with no S and no H, plus a line to inspect the run's events |

Every end that leaves the issue open (all of them but a `done` run on a closed issue) has its
unpushed work rescued (`rescue.ts`, ported from the old engine), so the next run does not build it
again. Settling first extends the claim's lease to at least the unit's stop limit
(`TimeoutStopSec`, 870 seconds) ahead, so no tick hands the item to another run while the pushes
run. A worktree counts when it is linked to `/srv/code/<repo name>`, is on a branch other than
`main` or `master`, and the run's working folder or its own tool calls (never a tool result or a
message) name it. The calls are read by the run's provider, a path under a `worktrees` folder counts
from `worktrees/` on, so a relative name counts too, and a log in no shape the provider's reader
knows counts as one that cannot be read. A worktree is unpushed again when its path is in the list
the row's reason starts with (`unpushed commits in <paths>`, up to the first
`: `) and the run before this one on the row,
its `last_run_status`, parked or stopped. A worktree another running
run's working folder or tool calls name is left
alone; while such a run's log cannot be read, only this run's own working folder is pushed. A
branch is pushed only when its tip was committed at or after the run's start, and always with a
fully qualified refspec. A worktree the row's reason already names as unpushed counts whether or not
this run named it, and its push is tried again however old its tip is. The branch's pull
requests of every state are asked for first (for every
branch with unpushed commits, since a stale `origin/<branch>` ref can outlive a squash merge). A
handed-over commit is one a parked run names in `merge`, or one stored in the `merges` of another
item that is neither done nor dropped. The first of these that fits decides:

- a merged pull request whose head holds the branch's HEAD says nothing;
- an open pull request of the branch at a handed-over commit that HEAD holds: not pushed, since the
  push would move the pull request past the gate and hold the merge;
- a failed check: not pushed;
- any other merged pull request: not pushed, so a deleted remote branch stays deleted;
- otherwise the branch is pushed, also when it holds a handed-over commit of another pull request,
  as a branch stacked on a reviewed one does.

The checks and the pushes share one 10-minute deadline, and while the machine shuts down nothing is
asked or pushed; a branch that holds a handed-over commit then gets the line that says so. The
outcome is a `## Unpushed work` section after the handoff the end
keeps, one line per worktree, and each line is also a note event on the run. A rescue that fails
settles the item without the section. The rescue's commands, and so the branch's pre-push hook, get
only a lead run's variables, never the database login or an engine token; `gh` alone also gets
`GH_TOKEN`.

A worktree's commits stay unpushed when the push is refused or misses the deadline, when the pull
request check fails, or when another run's log cannot be read. They also stay unpushed when the
list above keeps the branch back for a handed-over commit. A row that then ends queued with no
`waits_on` starts its reason with `unpushed commits in <paths>: `. A usage-limit refusal keeps
its exact reason. A `waiting` run that names nothing and
nobody (no `waits_on` entry, no `needs_owner`, no `decision`) and whose issue holds no future
start date is then a failed attempt, so a push refused every time cannot start runs for ever: the
second one blocks the item. An issue that cannot be read keeps waiting, and so does every other
`waiting` run; a `blocked` item stays blocked. These rows gain only the section. A park that hands
over nothing and a stop are failed attempts for the same reason from the second one in a row that
leaves the same worktree unpushed: the third run blocks the
item. The first counts nothing. The count
starts only from a row whose reason names the worktree. A park with `waits_on`, a landing or a
usage-limit refusal stores another reason, so after one of them commits older than the next run are
not tried or counted again.

A parked run also stores its `waits_on`, its valid `merge` entries and its valid `watch` entries,
and a waiting run its `waits_on`. Before a waiting run's item is updated,
each issue in its `waits_on` that lies in a
`<owner>/` repository, other than the item's own, is linked on GitHub as blocking the item (no POST
when GitHub already lists it) and recorded in `issue_links`, as `engine:agent-run link` does
([engine-runs.md](engine-runs.md#inside-a-run)). A sample, a
JSR version and another owner's issue are
stored but never linked. A link that fails is a note on the run, `could not link <ref> as blocking:
<error>`, and the item still settles. Linking first means the issue's own update on GitHub does not
queue the item again. A parked run links nothing. An item keeps its `run_id` on every end except one
that leaves it `done`: a waiting or blocked item holds its project by it (an exclusive one, though
a waiting one not against what it waits on), and a queued one tells the tick that the lead's
`in-progress` label on its issue is its own, so the label
is not read as a claim nobody holds
([spy4x/issuemill#1651](https://github.com/spy4x/issuemill/issues/1651)).
The update is conditional on the claim: a second call, or a run that holds
no claimed item, changes nothing. A failure to settle is an `Error` event on the run (`finish`) or a
log line (the sweep), the run stays closed, and a later pass settles the item ([Claims](#claims)).

A run's answer is written by a model, so each field is capped before it is stored: a handoff and a
reason at 65,536 characters, `waits_on` at 20 different references of at most 240 characters, and
`merge` and `watch` at 20 entries each. A `watch` entry is kept only when its address is
a pipeline on the engine's own Woodpecker server (`<ENGINE_WOODPECKER_URL>/repos/<id>/pipeline/<n>`;
none without the setting),
the only host its token is sent to, and its `after` holds something; the address is rebuilt from its
id and number, and each entry starts its 3-hour clock
(`pendingSince`) at the settle. The settle of a
park also records, in its transaction, a note on the run for each `watch` entry whose `after` is
missing or blank (`error: watch on <pipeline> has no after…`, at most 20), since that pipeline is
not watched; the run's page shows it. Every other end clears the watches. One handoff costs at most
20 `gh` calls per tick for its pending checks.

`deno task engine:tick` records the same decisions and never starts a run or merges a PR.

The dispatcher may run `gh`, `git`, `deno`, `timeout`, `/usr/bin/cat`, `systemctl`, `systemd-run`
and `claude`, `docker`, which removes the containers of a run whose unit ended without its `finish`,
and nothing else; `git` pushes a dead run's unpushed work ([Claims](#claims))
and a [pin bump](queue-waits.md#pin-bump),
which `deno` refreshes the lock for and `timeout` bounds. Beyond Postgres its own code reads only
the account tokens file, the lead brief, the runs folder `~/.local/state/issuemill/runs` (a
dead run's event log) and the pins folder `~/.local/state/issuemill/pins`, writes only those
two folders, and reaches only Postgres, the ntfy server, `jsr.io`, `api.github.com:443`, the host
of `ENGINE_WOODPECKER_URL` and, with a valid `SLACK_TOKEN_KEY`, `slack.com:443`
(`engine-net-hosts.ts`). The commands it runs are not held
to that. `cat` reads the CPU pressure file. `ENGINE_RUNS_DIR` does not
widen that grant, so a dispatcher with another
runs folder fails its starts. The Woodpecker token goes only to `ENGINE_WOODPECKER_URL`. SIGTERM or
SIGINT ends the pass before its next phase: the phase in hand finishes, and a stopped tick keeps
nothing it decided.
