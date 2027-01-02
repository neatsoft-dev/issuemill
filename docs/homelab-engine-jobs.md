# Run the engine's jobs on the homelab

Install the new engine's jobs on the owner's workstation: the dispatcher, the daily report,
the daily retro, the daily product review, the nightly docs check, the weekly
numbers issue, the weekly message, the chat starter and the
engine update. The report stores the daily digest and pushes nothing; the
retro starts one read-only run a day; the
review starts one read-only run a day for each product whose review is on; the docs check corrects
the documentation of the day's merged pull requests each night; the numbers issue asks
each week for the website's numbers to be refreshed; the weekly message pushes one notice of what
shipped and which ideas wait for an answer; the chat starter starts a read-only run for
each question the owner asks; the dispatcher starts runs only for a project off shadow mode.

**You need:**

- a shell on the owner's workstation, where the instance runs
  ([Issuemill on the homelab](homelab.md));
- the engine mirror's timer installed first, for the dispatcher, the daily report, the daily retro
  and the daily product review, which read the mirror's `engine_*` tables
  ([Fill the engine's data](homelab-engine-data.md#the-engine-mirror)). The retro and the review
  read `engine_runs` for a group's spend today. The numbers issue, the chat starter and the engine
  update read none of them;
- `gh` signed in for this user, for the dispatcher, the daily report, the weekly message,
  the nightly docs check and the numbers
  issue, and
  its token in a file for the time before login
  ([GitHub sign-in after a reboot](#github-sign-in-after-a-reboot));
- `/usr/bin/cat`, which the dispatcher runs to read the CPU pressure;
- `claude-as` and `claude` in `~/.local/bin`, for the lead runs the
  dispatcher starts, its usage reading, the
  retro run and the review runs;
- Bun 1.5.0 in `~/.bun/bin` (checked with `bun --version`), for Bun repositories.

Each job's units sit next to the mirror's in `infra/systemd/`. `deno task deploy` reloads the
linked units, restarts the dispatcher and the chat starter when each runs, and starts either one
that had failed, so a changed unit or new engine code needs no step by hand. A unit names no
folder of its own: `%Y` is the real folder of its linked file, the installation's
`infra/systemd`, so each runs `deno task --config=%Y/../../deno.jsonc` and works
from wherever the installation is. An engine unit, the failure handlers aside, runs its command
through `infra/scripts/engine-db-env.sh`, which sets `DB_HOST` and `DB_PORT` from the env file's
`DB_HOST_PORT`, where Compose publishes Postgres on this host (`127.0.0.1:<DB_PORT>` when empty),
since the file's own `DB_HOST` and `DB_PORT` name the Compose network. A value of another shape
stops the unit with a line that names the variable. Install a job by hand once, or after a
deploy that brings a new unit. Each command is
safe to run again.

## When a unit fails

Every job's unit but the dispatcher's has `OnFailure=issuemill-engine-failed@%N.service`; the
dispatcher has [a handler of its own](#when-the-dispatcher-stops). The shared handler,
`infra/scripts/engine-unit-failed.sh`, sends one urgent push, `issuemill: <job> failed`, with the
unit's result and the command that reads its journal:

- **The chat starter:** each time systemd gives up restarting it, past 5 starts in 10 minutes, a
  deploy's failed retry included. A stop that timed out, after which it runs again, sends none.
- **The mirror, import and retro**, whose timers run them again within 15 minutes, and **the
  update**, which runs again within the hour: at the first failure an hour or more after the first.
- **The other jobs:** at the first failure.

A timer job pushes once per failing streak: its stamp file in `~/.local/state/issuemill/failed/`
holds when the streak began, a run that passes deletes it, and deleting it by hand starts a new
streak. The push goes out through `infra/scripts/engine-alert.sh`: first `deno task engine:push`,
and when that fails or runs past 60 seconds, a plain `curl` to the same topic, so a merge that
breaks how tasks start cannot silence it. The `curl` fallback sends only when
`ENGINE_PUSHES_LIVE` is `true`, so a development copy stays quiet. A push that did not go out
leaves the stamp unmarked, and the next failure tries again.

The handler and the dispatcher's have no handler of their own: their failures show only in the
journal (`journalctl --user -u 'issuemill-engine-failed@*'`). A job linked by hand needs
`issuemill-engine-failed@.service` linked too; the deploy links it.

## GitHub sign-in after a reboot

`gh` keeps its token in the login keyring, which stays locked after a reboot until the owner logs
in, so before that every `gh` call of a unit gets `HTTP 401`. The units that run `gh` (the
dispatcher, the engine update, the transcript import, the daily report, the weekly message,
the nightly docs check and the numbers issue) read
`GH_TOKEN` from `~/.config/issuemill/github.env` instead. Without the file they fall back to
the keyring, and each pass logs one line that starts with `github: GH_TOKEN is unset`. The
dispatcher then also starts a `gh` process for each read it would make over HTTP, so passes are
slower ([queue-dispatch.md](queue-dispatch.md#when-a-pass-runs)).

Write the file once, while logged in, and again after each `gh auth login` or `gh auth refresh`,
which replace the token. Run it in your own shell, never inside a run, whose `gh` answers with the
token already in the file. `printf` is a shell builtin, so the token never shows in `ps`, and the
`umask` keeps the file readable by this user alone:

```sh
mkdir -p ~/.config/issuemill
(umask 077 && printf 'GH_TOKEN=%s\n' "$(gh auth token)" > ~/.config/issuemill/github.env)
```

Check that a unit signs in without the keyring; it prints `spy4x`:

```sh
systemd-run --user --wait --pipe -p EnvironmentFile="$HOME/.config/issuemill/github.env" gh api user --jq .login
```

Runs sign in from the same file: the `gh` first on their `PATH`, `infra/bin/gh`, reads it for each
call ([engine-runs.md](engine-runs.md#inside-a-run)), so a locked
keyring does not stop them. Without
the file they use the keyring too, and the steps below help.

### When the keyring locks during a run

A `gh` command hangs for minutes or answers `HTTP 401`, while `git push` over SSH still works. Two
read-only commands, each with a deadline, tell the cause:

```sh
busctl --user --timeout=5 get-property org.freedesktop.secrets /org/freedesktop/secrets/aliases/default org.freedesktop.Secret.Collection Locked
curl -sS -m 10 -o /dev/null -w '%{http_code}\n' https://api.github.com/
```

The first prints `b true` when the keyring is locked and `b false` when it is unlocked. The second
needs no sign-in and prints `200` when the GitHub API is up. A 5xx code means a GitHub outage. An
error or a timeout (`000`) means a GitHub outage or a fault in this host's own network. To tell them
apart, ask a site that does not depend on GitHub:

```sh
curl -sS -m 10 -o /dev/null -w '%{http_code}\n' https://example.com/
```

When that fails too, the host's network is down; otherwise the
fault is GitHub's. In both cases wait,
because the steps below will not help.

When the API is up and `gh` still answers `HTTP 401` with the keyring unlocked, or inside a run that
has the file, go to [When GitHub refuses the token](#when-github-refuses-the-token).

With the keyring locked and no login from the file, as in a shell outside a run, run `gh` with the
units' token. First check the account; this prints `spy4x`:

```sh
(unset GH_TOKEN; . ~/.config/issuemill/github.env && export GH_TOKEN="${GH_TOKEN:?missing from github.env}" && timeout 60 gh api user --jq .login)
```

Then run the command that was stuck in the same form. For example, to update a pull request:

```sh
(unset GH_TOKEN; . ~/.config/issuemill/github.env && export GH_TOKEN="${GH_TOKEN:?missing from github.env}" && timeout 60 gh pr edit <n> --repo <owner>/<repo> --body-file <file>)
```

The parentheses keep the token in the environment of that one command, off its argument list, out of
the logs and away from the rest of the run. Never print the file, and never export the token for the
whole run. `gh` is still found on `PATH`, so the harness's `gh` wrapper keeps checking posts and
merges.

A missing file or an empty token fails at once, before `gh` starts,
with a line that names the cause.
A `gh` that hangs is stopped after 60 seconds with exit code 124.
In either case, end the run and ask
the owner to unlock the wallet, or to
[write the file again](#github-sign-in-after-a-reboot).

### When GitHub refuses the token

`HTTP 401` with the API up and the keyring unlocked means that a token was replaced or revoked: the
one in the file, or the one `gh` keeps itself. A run uses the file's token even when `gh`'s own is
good. Two commands tell which one is refused, without printing either; each prints `spy4x` when its
token works:

```sh
(unset GH_TOKEN; . ~/.config/issuemill/github.env && export GH_TOKEN="${GH_TOKEN:?missing from github.env}" && timeout 60 gh api user --jq .login)
env -u GH_TOKEN -u GITHUB_TOKEN timeout 60 /usr/bin/gh api user --jq .login
```

- **Only the first is refused:** the file is out of date. The owner
  [writes it again](#github-sign-in-after-a-reboot).
- **The second is refused:** the owner signs in with `gh auth login`, then writes the file again.

A run cannot fix either, so it ends and asks the owner.

## The engine dispatcher

A systemd user service runs the new engine's tick as soon as a lead slot frees, after a settings
change, and every few minutes besides
([queue-dispatch.md](queue-dispatch.md#when-a-pass-runs)). Each
pass writes its decision rows to `tick_decisions`, but none for a live project's skipped items
(`queue_items.skip_reason` keeps the last pass's reason), and one summary row to `tick_passes`
([what a pass writes](queue-waits.md#what-a-pass-writes)). A project in
shadow mode, which every project is
until it has a `queue_projects` row with `shadow = false`, starts nothing. For a project off shadow
mode the pass starts a lead run per `start` row, and only while `runs-dashboard.service` reads
`inactive` or `failed`. The unit's `PATH` holds `~/.local/bin`, where both Claude launchers live.
It also keeps the [shared CPU quota](engine-runs.md#shared-cpu-budget) of the runs, reading the
desktops' locks with `loginctl`.

Install or refresh it; `restart` makes a running dispatcher load the new code:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-dispatcher.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-dispatcher-failed.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-dispatcher.service
systemctl --user restart issuemill-engine-dispatcher.service
```

Check that it runs and read its passes, one short `dispatcher: tick` line each: the tick's id, a
count per decision kind, the stop reasons, the load hold, the queue changes and the waiting read.
Each decision and its reason is in the `tick_decisions` table for 30 days, not the journal, except a
live project's `skipped` ones, which are no row. A waiting item's `queue_items` row names what it
waits on: the waits in `waits_on`, or, with none, the note that it waits until its issue changes
or for 24 hours, before the run's summary in `reason`. A shadow project's waiting item also has a
`skipped` row (kind 2) saying the same and naming the wait cycle that holds it, if any; for a live
project, `deno task engine:tick --dry-run` shows that reason. Each pass's duration, counts and stop
reason are in `tick_passes`:

```sh
systemctl --user status issuemill-engine-dispatcher.service --no-pager
journalctl --user -u issuemill-engine-dispatcher.service -n 20 --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-dispatcher.service`. Its pass
ends before the next phase: a merge or a start in hand finishes, a tick in hand reads no more from
GitHub and keeps nothing it decided, and the worktree sweep stops between worktrees. The merge
chain, which runs a pass's merges, release steps and pushes after the pass ends, starts no new
chain, and the dispatcher exits once the chain in hand has finished its phase in hand. The next
pass does the rest. The old engine is untouched either way. A stop or a restart, such as the
deploy's, exits 0 and sends no push: the unit's `KillMode=mixed` signals only `deno task`, which
hands the dispatcher one SIGTERM. systemd waits up to 25 minutes (`TimeoutStopSec`) for it: a push
may take 15, and the push of a merge of main, which may take 60, gets at most 15 more once asked to
stop. That covers a push running when the stop comes, or one that starts within about 10 minutes of
it.

### When the dispatcher stops

Two cases send one urgent push each ([engine-pushes.md](engine-pushes.md)), with the command that
shows why:

- **It fails.** systemd restarts a crashed dispatcher 30 seconds later. Past 5 starts in 10
  minutes it stops restarting and the unit fails; other failures, such as a stop that timed out,
  fail it too. Its `OnFailure=` starts `issuemill-engine-dispatcher-failed.service`, which sends
  `issuemill: dispatcher stopped` through `infra/scripts/engine-alert.sh`: `deno task engine:push`,
  then `curl` when that fails or runs past 60 seconds, only where `ENGINE_PUSHES_LIVE` is `true`
  ([When a unit fails](#when-a-unit-fails)). The push names the unit's result, which systemd hands
  the handler as `MONITOR_SERVICE_RESULT`: `start-limit-hit` says it crashed 5 times in 10
  minutes, any other result says the dispatcher stopped with that result, such as `timeout`. A stop
  that timed out during a restart, such as a deploy's, sends no push: the handler waits 5 seconds
  and, when the dispatcher is active again, writes one journal line instead. A push that cannot go
  out is tried up to 6 times, waiting 1, 2, 4, 8 and 15 minutes
  between tries, each try cut off after 2
  minutes and the unit after 45. Before each retry the handler looks again, and sends nothing once
  the dispatcher is active. Once the cause is fixed, start it again with
  `systemctl --user reset-failed issuemill-engine-dispatcher.service` and
  `systemctl --user start issuemill-engine-dispatcher.service`.
- **It hangs.** Outside a pass, each poll pings the unit's watchdog with
  `systemd-notify`. A pass pings it at the start and every 10 minutes for its first 2 hours.
  If any merge chain job (a repository's merges or release steps, or the shared recovery/push
  chain) runs for 2 hours, all pings stop until that job ends. Other repositories keep merging
  meanwhile. The journal says
  `dispatcher: merge chain running past 2 hours, the watchdog is no longer told` once per hung
  part. After 30 minutes without a ping, systemd kills and restarts the dispatcher and
  `ExecStopPost=` sends `issuemill: dispatcher hung` through `deno task engine:push` alone.

A push that cannot go out, such as one [the guard](engine-pushes.md#settings) holds back, fails
neither unit; the journal says why. Check that the failure unit is linked and that the
dispatcher runs under its watchdog and start limit:

```sh
systemctl --user cat issuemill-engine-dispatcher-failed.service --no-pager
systemctl --user show issuemill-engine-dispatcher.service -p OnFailure -p WatchdogUSec -p StartLimitBurst -p RestartMode
journalctl --user -u issuemill-engine-dispatcher-failed.service -n 5 --no-pager
```

`OnFailure` names the failure unit, `WatchdogUSec` reads `30min`, `StartLimitBurst` `5` and
`RestartMode` `direct`. The journal of the failure unit is empty until it first sends.

## The daily report

A systemd user timer writes the new engine's daily report at 09:00 every day
([engine-report.md](engine-report.md)). Each run stores the report as a `digests` row and
writes it to the journal; it pushes nothing.
It covers the time since the last stored report, so the one after a failed run covers that run's
hours too.
The unit allows a run 15 minutes.

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-report.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-report.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-report.timer
```

Make one report now and read it:

```sh
systemctl --user start issuemill-engine-report.service
journalctl --user -u issuemill-engine-report.service -n 80 --no-pager
```

Check that the timer is scheduled and the last report succeeded:

```sh
systemctl --user list-timers issuemill-engine-report.timer
systemctl --user status issuemill-engine-report.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-report.timer`. The old engine's
report is untouched either way.

## The daily retro

A systemd user timer runs the new engine's retro every 15 minutes from 00:05
([engine-lessons.md](engine-lessons.md#engineretro)). One retro runs per engine day: once it ran,
or 3 tries of the day failed or hit the usage limit, a pass does nothing. Otherwise it expires the
engine's lessons and, unless a stop holds (the old engine may run, the engine's own pause, the group
of its account reached its daily limit, or the account is held), starts one read-only retro run in a
unit of its own, with a one-hour deadline. So a pause or a usage limit at midnight only delays the
retro. The job itself only starts the run, so its unit allows 2 minutes.

The brief's template is this repository's `libs/server/engine-lessons/retro-brief.md`
(`ENGINE_BRIEFS_DIR=%Y/../../libs/server/engine-lessons` in the unit).

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-retro.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-retro.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-retro.timer
```

Run one retro now and read what it did (a stop's line, or the started run's id and unit; the run is
on the runs page):

```sh
systemctl --user start issuemill-engine-retro.service
journalctl --user -u issuemill-engine-retro.service -n 120 --no-pager
```

Check that the timer is scheduled and the last retro succeeded:

```sh
systemctl --user list-timers issuemill-engine-retro.timer
systemctl --user status issuemill-engine-retro.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-retro.timer`. The old engine's
retro is untouched either way.

## The daily product review

A systemd user timer runs the daily product review at 07:00 every day
([engine-review.md](engine-review.md)). For each project whose review is on, unless a stop holds,
it runs the project checkout's `deno task signals` and starts one read-only run in that checkout on
the checkout's own brief, in a unit of its own with a 30-minute deadline. Each signals task may
take 5 minutes. The job's unit allows 135 minutes for a deploy and 30 for the work.
What a product's signals read is set in that
product's checkout, in `infra/envs/.env.signals`, not in the engine's env file. When a review
cannot start, the job sends you one [notice](engine-pushes.md) naming the project and the reason.
From a shell, turn it on with `deno task engine:settings set review on --project seed`
([settings](#read-and-change-the-settings)).
Before starting the timer or service, run the read-only preflight
`deno task engine:review --check-briefs` to check for missing checkouts or
`infra/agents/self-improve.md` briefs; it verifies brief availability only
([engine-review.md](engine-review.md#enginereview)).

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-review.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-review.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-review.timer
```

Run one review now and read what it did (one line per project: a stop, or the started run's id
and unit):

```sh
systemctl --user start issuemill-engine-review.service
journalctl --user -u issuemill-engine-review.service -n 120 --no-pager
```

Check that the timer is scheduled and the last review succeeded:

```sh
systemctl --user list-timers issuemill-engine-review.timer
systemctl --user status issuemill-engine-review.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-review.timer`, or turn a
project's review off on its page.

## The nightly docs check

A systemd user timer runs the nightly docs check every 10 minutes from 02:00 to 08:50
([engine-docs.md](engine-docs.md)). Each pass publishes what the ended runs corrected and starts at
most two runs, each in a unit of its own with a 30-minute deadline. With the timer on, it covers
every live project that is not stopped. When a pass cannot do its work, it sends you one
[notice](engine-pushes.md) naming the project and the reason.

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-docs.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-docs.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-docs.timer
```

Run one pass now and read what it did (one line per project it settled or started something for):

```sh
systemctl --user start issuemill-engine-docs.service
journalctl --user -u issuemill-engine-docs.service -n 40 --no-pager
```

Check that the timer is scheduled and the last pass succeeded:

```sh
systemctl --user list-timers issuemill-engine-docs.timer
systemctl --user status issuemill-engine-docs.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-docs.timer`. A run already started
ends by itself, and its corrections wait for the next pass.

## Preview weekly code findings offline

On Linux with bubblewrap, uv and system Python 3.11+, prepare a dedicated directory once
with network access. Only install these tools there. The scanner can read the whole directory.

```sh
tools="$HOME/.local/share/issuemill/scan-preview"
uv pip install --python /usr/bin/python3 --target "$tools" \
  https://github.com/unclebob/dryer/archive/ad371d460854b937039410d2c3889a4da94a753a.tar.gz \
  https://github.com/unclebob/crapper/archive/fdd0c01387e4211c74b23c2cdd11c06d90883838.tar.gz \
  https://github.com/unclebob/mutator/archive/264dc965fa79b60942018143e7e323b517635a69.tar.gz \
  tree-sitter-language-pack==1.29.0 tree-sitter==0.27.0
DENO_DIR="$tools/deno" deno cache --no-config --no-lock jsr:@std/assert@1.0.14 npm:arktype@2.2.3
PYTHONPATH="$tools" XDG_CACHE_HOME="$tools/cache" /usr/bin/python3 -P -S -B \
  -c 'from tree_sitter_language_pack import download; download(["typescript", "tsx"])'
```

From Issuemill, preview a trusted local Seed checkout offline. This reads committed blobs from
local `origin/main`, prints JSON and neither files issues nor saves a checkpoint.

```sh
python3 -I infra/scripts/scan-preview.py ../seed
python3 -I infra/scripts/scan-preview.test.py
```

The first preview treats every input as changed. Pass `--since FULL_COMMIT_ID` to compare
against an earlier commit, or add `--seed PATH` on a product to exclude unchanged Seed files.
Both previews also take `--manifest` instead of those two flags: it reads the whole
`scan-inputs.py` JSON from stdin, so they scan exactly that commit.
Bubblewrap isolates the scanners from the network, environment and checkout. They receive
committed sources through a pipe. Dryer compares the full corpus at similarity 0.82 or higher
(minimum four lines and 20 syntax nodes). Only pairs touching changed files appear. Complexity
starts at one and counts Crapper's TypeScript decisions separately for each nested function.
Only scores above 30 appear when the function's own text changed or is new in that file.
A failed preview exits nonzero. Check the tools and cache before retrying.

The two packages above cover the scanner's own tests. Before scanning Seed, use a clean, trusted
checkout at the same commit as its local `origin/main`. With network access, cache its public test
dependencies using the same Deno version as the preview. Repeat when dependencies change. Keep
private packages and credentials out of this directory.

```sh
(
  cd ../seed || exit 1
  git ls-files -z '*.test.ts' '*.test.tsx' |
    grep -ziE '(^|[/_.-])(sign[-_]?in|tokens?|billing|validate[-_]address|address[-_]validation|email/address)([/_.-]|$)' |
    DENO_DIR="$tools/deno" xargs -0 deno cache --frozen-lockfile --node-modules-dir=none
)
```

Back in Issuemill, run the preview offline. Tests can read only a disposable snapshot of committed
TypeScript files, Deno configuration, package manifests, the root `deno.lock` and fixture JSON.
The preview freezes that lock when present and skips hidden paths, symlinks and type checking.
The two `ws` environment probes return `undefined`. Tests have no host environment, write, network
or subprocess access.

```sh
python3 -I infra/scripts/scan-mutations.test.py
python3 -I infra/scripts/scan-mutations.py ../seed
```

The same `--since` and `--seed` options apply. Mutator changes one site at a time on added or
edited lines in sign-in, token, billing and address validation paths (including `email/address`).
Only files with a sibling `.test.ts` or `.test.tsx` qualify. One Deno process at a time runs
with 10 seconds per invocation and two hours for the sandbox. JSON `survivors` lists each missed
change by file and line. An uncaught error reported for a test counts as a failure and kills
the mutation that triggered it. If an original test fails, cannot load, times out or runs no cases,
stderr names the skipped test and the preview continues. If every baseline is skipped, the
preview fails. If a mutation times out, stderr names its file and line. The preview skips that
mutation and continues with the next site. Runner errors and the two-hour sandbox limit still
fail the preview.
If the sandbox fails or returns an incomplete report, stdout stays empty and the command exits
nonzero. The last stderr line is JSON with `incomplete: true`, `survivors` from completed files and
`remaining` source paths. Never file findings or advance a checkpoint from a failed preview.

### Save offline scan results

The previews still run without saving anything. A local Python caller can load
`infra/scripts/scan-state.py` with `runpy.run_path`. Use `with ledger(path) as db` with a
separate SQLite `Path` per project outside the checkout. Pass `dry_run=True` to work in memory
without creating or updating the file.

`snapshot(db)` returns the last successful commit (initially `None`) and pending findings
keyed by identity. Use that commit as the base for all previews. Once all succeed on the same
commit, call `record(db, base, manifest, report)` with the scan inputs and combined preview
dictionaries, even when the lists are empty. On a stale base, read the latest snapshot and rescan.
Pending values retain the original commit, kind and row until `decide(db, key, decision)` marks
them `judged` or `dismissed`. A changed file on either side makes a pair eligible again.

For one offline weekly pass, load `infra/scripts/scan-weekly.py` with `runpy.run_path` and call
`weekly(path, inputs, scan, enabled=True, shadow=False)`. Only those exact flags allow a scan.
On Linux, overlapping calls for the same ledger return `None` before reading it. `inputs(base)`
returns the `scan-inputs.py` manifest. An unchanged commit or empty change list returns `None`.
Otherwise `scan(manifest)` must return all three lists (`duplicates`, `complexity`, `survivors`).
The pass saves and returns that report. Errors propagate and leave the last success retryable.
Pass `dry_run=True` to leave the ledger untouched. The Sunday job below saves its results.

For the real previews, `inputs_for(repo, seed)` returns the `inputs` callback and
`scan_for(repo)` returns the `scan` callback. `scan` runs both previews one after the other on the
same manifest, allowing 10 minutes for the first and 130 minutes for mutations. Pass `seconds` to
override both limits. Skipped tests appear on stderr even on success. A failed preview raises an
error that names it and carries its stderr. The last line is JSON with `incomplete: true` and the
lists of any preview that did complete.

For a manual dry run, which saves, reviews and files nothing:

```sh
python3 -I infra/scripts/scan-weekly.py ../seed LEDGER
```

`LEDGER` is the project's SQLite file and need not exist. Add `--seed PATH` on a product. The
command prints the report as JSON, or `null` when nothing changed or another pass holds the ledger.
On failure stdout stays empty, the error goes to stderr and the exit code is nonzero.

Run `python3 -I infra/scripts/scan-weekly.test.py` for the offline cases. They need bubblewrap and
Deno, but not the scanner tools.

### Review saved findings

Call `review(path, repo, search, run, seconds=budget)` from `scan-state.py` with the project
ledger path and trusted Git root, or call `review_project(path, repo, project, ...)` from
`infra/scripts/scan-review.py`, which wires live read-only callbacks:

- `search_for(project, owner=<login>, seconds=30, gh="gh")` runs `gh issue list` with a scrubbed
  environment (no database secrets), filters results in Python to issues authored by `owner`,
  ranks them by token overlap with the batch evidence, and caps output at 16,384 characters.
- `reviewer_for(repo, model="sonnet", effort="medium", budget_usd=1.0, max_turns=3, ...)` starts
  a read-only, toolless `engine:run` (`--mode read --no-tools --deadline <seconds>s --budget-usd
  <budget_usd> --max-turns <max_turns> --brief -`), waits within the remaining wall-clock budget,
  and calls `stop <id> --now` on timeout or unexpected wait failure. Briefs escape `<` inside
  `<scan_evidence>` and `<existing_issues>` as `\u003c` and stay within 512 KiB.

For a manual dry run that opens no ledger and starts neither `gh` nor `engine:run`:

```sh
python3 -I infra/scripts/scan-review.py REPO LEDGER PROJECT --owner OWNER --seconds 300 --budget-usd 1.0
```

Budget and retry behavior:

- Zero seconds or `dry_run=True` skips opening the ledger and spends nothing. Empty queues cost
  nothing.
- The first nonempty attempt reserves the project's UTC ISO week before reading sources. Each
  project gets at most one review attempt per UTC ISO week (default 300s deadline, `$1` cap,
  3 turns, no built-in tools).
- Each attempt takes up to 20 pending findings from the front of the queue. It moves them
  behind the other findings before reading sources. New arrivals join behind them.
- Missing objects or lines, unreadable sources and oversized findings stay pending. The job
  prints each skipped identity and reason to stderr and reviews what fits. If nothing fits,
  the attempt fails. Failed searches, runner errors, timeouts and invalid replies also spend
  the week and leave the batch pending.

Evidence maps each identity to its saved commit, kind, row and list of source excerpts.
Duplicates include both reported ranges, left then right. Survivors include the reported
line. Complexity findings include up to 40 lines starting at the reported line.
Each blob is limited to 1 MiB and the whole batch to 256 KiB of JSON.
Return a dictionary with each real identity exactly once, following this example.

```json
{"dismissed": ["a"], "groups": [{"members": ["b", "c"], "proposal": "Simplify the loop"}]}
```

Each group needs members and a nonblank proposal.
The ledger saves the groups as JSON (64 KiB total) in `reviews.groups` alongside the week
and marks their members judged in the same transaction as dismissals. It files nothing.

Run `python3 -I infra/scripts/scan-state.test.py` and `python3 -I infra/scripts/scan-review.test.py`
without installing the preview tools.

### File reviewed groups

Load `infra/scripts/scan-filing.py` with `runpy.run_path`. Call
`file_project(path, project, owner=login)` with the same ledger and its trusted owner and
repository (`spy4x/seed` for the Seed ledger). This can create real issues. Never derive the
target from a proposal. `dry_run=True` returns zero without opening the ledger or running
commands. Each pass checks the oldest 20 unresolved groups, including older
reviews. Each project can reserve three new issues per UTC ISO week. Run again next week for
overflow. Keep completed reviews immutable and retain the ledger across runs.

The callbacks for `scan-state.py`'s `file_issues` read owner-authored issues including closed
ones through `gh api graphql`. Lookup stops on incomplete history, over 20,000 issues or a
three-minute deadline. It compares the exact marker and matches proposals locally against
titles, bodies and previous weekly proposals, ignoring case and whitespace. Only the exact
marker can confirm an interrupted send. Each new `p4-low` issue carries the weekly origin
and marker. Gitleaks checks the original proposal and outgoing title and body before submission.

The return value is the project's confirmed total for the current UTC ISO week. Use it as
a replacement total on retry. Failures raise. Read `filed_count(path, week)` (for example,
`week="2026-53"`) to recover partial results from the ledger.

A confirmed rejection frees the slot for another pass. An interrupted send keeps its charge
and marker in `filings`. Groups with the same rendered proposal stay pending while that charge
is unresolved. Other proposals can still file. Rerun to reconcile the original marker. Once
confirmed, its saved proposal covers later matches even if the issue was edited or history is
stale. If it stays unresolved, stop all callers and verify the exact marker against the engine's
submission history. Only with proof the request never created an issue and cannot still finish,
delete that marker's row where `resolved = 0` and rerun. Otherwise leave it reserved.

Run `python3 -I infra/scripts/scan-filing.test.py` to exercise the callbacks offline.

## Sunday code scans

The optional user timer starts at 06:00 local time on Sunday and catches up after downtime.
Install the [preview tools](#preview-weekly-code-findings-offline) and the engine first. Check
GitHub sign-in, Gitleaks and the engine accounts. This job can run paid reviews and file issues.
From the installed checkout, verify and install it with:

```sh
systemd-analyze --user verify infra/systemd/issuemill-engine-scan.service infra/systemd/issuemill-engine-scan.timer
systemd-analyze calendar 'Sun *-*-* 06:00'
systemctl --user link "$PWD/infra/systemd/issuemill-engine-scan.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-scan.timer"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-scan.timer
systemctl --user list-timers issuemill-engine-scan.timer
```

For a manual pass or retry, run `systemctl --user start issuemill-engine-scan.service`.
Check `systemctl --user status issuemill-engine-scan.service --no-pager` and
`~/.local/state/issuemill/scans/status.json`. Run
`systemctl --user disable --now issuemill-engine-scan.timer` to stop future passes.
An active pass continues. Overlapping passes share one lock.

Only registered live projects under `ENGINE_OWNER` run. Zero or missing lead limits are
uncapped. Before each stage the job checks for a pause, project stop, account or group hold,
deployment or active old engine. It checks the mapped main checkout's origin and reads the
local `origin/main` snapshot without fetching. A snapshot with `.seed/commit` needs the mapped
Seed checkout to exclude identical files. Refresh the tracking refs before a manual pass.

After a rename, the job accepts a new origin only when GitHub confirms the registered name
redirects to the same owner's repository matching the checkout folder. The old folder may link
directly to that sibling. Review, filing and the ledger use the confirmed name. Registrations for
the same repository share one pass and one status row under the first eligible registered name.
Seed still needs an exact origin.

Projects run in sequence for up to 18 hours total. Each gets 145 minutes for inputs and both
previews, ten minutes for review and ten for filing. The ledger limits above still apply,
including one 300-second, $1 review attempt and three new issue reservations per UTC ISO week.

Keep the per-project SQLite files in the scans directory. A retry checks the cursor and
processes pending findings or proposals even without new changes. A spent review reservation
waits for next week. An uncertain send needs marker confirmation. A failed stage leaves other
projects eligible. The atomic status file records the starting UTC ISO `week`, UTC `updated`
timestamp and `projects` keyed by repository. Each row has `scanned` (cursor advances this pass),
`findings` (all saved identities), `pending` (undecided), `reviewed` (completed reviews that week),
`filed` (confirmed issues charged that week) and `proposals` (unresolved groups). A nonempty
`retry` array marks an unfinished or failed stage, or a settings or checkout failure at the
top level. Missing counts are unknown. Check the timestamp after an interrupted run.

## The weekly direction review

A systemd user timer runs the weekly direction review every Monday at 06:00
([engine-direction-review.md](engine-direction-review.md)). For each direction file on the memory
repository's `origin/main`, unless a stop holds, it starts one read-only run in the checkout of the
first repository the file names, in a unit of its own with a 45-minute deadline. The job itself
only fetches the memory checkout and starts the runs, and pushes one notice when a review cannot
start. Its unit allows 135 minutes for a deploy and 15 for the work. It needs the
memory checkout (`ENGINE_MEMORY_DIR`) and `git` signed in to fetch it.

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-direction-review.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-direction-review.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-direction-review.timer
```

Run one review now and read what it did (one line per file: its id, its project and a stop, a
refusal or the started run's id and unit):

```sh
systemctl --user start issuemill-engine-direction-review.service
journalctl --user -u issuemill-engine-direction-review.service -n 120 --no-pager
```

Check that the timer is scheduled and the last review succeeded:

```sh
systemctl --user list-timers issuemill-engine-direction-review.timer
systemctl --user status issuemill-engine-direction-review.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-direction-review.timer`.

## The weekly numbers issue

A systemd user timer opens an issue in spy4x/issuemill every Monday at 09:00
([website-numbers.md](website-numbers.md#the-weekly-issue)). The issue asks a lead to rerun
`deno task website:numbers` and open a pull request with the new `apps/mpa/numbers.json`. When the
last week's issue is still open, the job updates it instead of opening a second. The job runs only
`gh`, signed in from the token file
([GitHub sign-in after a reboot](#github-sign-in-after-a-reboot)),
and reads no database.

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-website-numbers.service"
systemctl --user link "$PWD/infra/systemd/issuemill-website-numbers.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-website-numbers.timer
```

Open or update this week's issue now and read the result line (`created` or `edited`, the issue,
and a warning when more than one is open):

```sh
systemctl --user start issuemill-website-numbers.service
journalctl --user -u issuemill-website-numbers.service -n 40 --no-pager
```

Check that the timer is scheduled and the last run succeeded:

```sh
systemctl --user list-timers issuemill-website-numbers.timer
systemctl --user status issuemill-website-numbers.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-website-numbers.timer`. An issue it
opened stays open until a pull request closes it.

## The weekly message

A systemd user timer sends the [weekly message](weekly-message.md) every Monday at 09:30 local
time: what shipped last week and up to ten ideas to approve. It pushes one notice, which links to
the message's page in the app ([the pages](weekly-message.md#the-pages)). It needs `gh` signed in
([GitHub sign-in after a reboot](#github-sign-in-after-a-reboot)). The unit allows a run 15
minutes.

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-weekly.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-weekly.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-weekly.timer
```

Send last week's message now and read what it did (the counts, the ideas and whether the push went
out):

```sh
systemctl --user start issuemill-engine-weekly.service
journalctl --user -u issuemill-engine-weekly.service -n 40 --no-pager
```

Check that the timer is scheduled and the last run succeeded:

```sh
systemctl --user list-timers issuemill-engine-weekly.timer
systemctl --user status issuemill-engine-weekly.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-weekly.timer`.

## The chat starter

A systemd user service answers the owner's chat questions: every 5 seconds it starts a read run
for each unanswered question, at most two at once, and links it to the question
([engine-runs.md](engine-runs.md#chat-questions)). It runs in its own service, not in the
dispatcher, whose passes take minutes. A deploy restarts it when it runs, so it runs the new code,
and starts it when it had failed. Past 5 starts in 10 minutes systemd stops restarting it and
[one push goes out](#when-a-unit-fails).

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-chat.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-chat.service
```

Check that it runs and read what it started (one line per run, and one per failed pass):

```sh
systemctl --user status issuemill-engine-chat.service --no-pager
journalctl --user -u issuemill-engine-chat.service -n 50 --no-pager
```

Run one pass by hand, for example while the service is stopped; it exits 1 when the pass failed:

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:chat --once
```

To stop it, `systemctl --user disable --now issuemill-engine-chat.service`; the questions
asked meanwhile wait, and the next start answers them.

## The engine update

Every hour the timer tests changed main and releases the newest verified commit.
Starting the service by hand also releases eligible changes. For an owner-requested hotfix,
run this one command from the installed checkout on the engine host:

```sh
flock -n "$XDG_RUNTIME_DIR/issuemill-update.lock" sh infra/scripts/engine-db-env.sh deno task engine:update --release-now
```

It shares the timer's lock and releases only that exact main tip. It starts a fresh suite
unless that tip already has a pending run. It waits up to three hours. A retry resumes
a pending run.
If another pass holds the lock, wait for it to finish before trying again. A failed hotfix
never falls back to another commit.

What to expect during a hotfix or retry:

- If the timer fires during a long hotfix, the service fails immediately. Both use
  `flock -n` so two passes cannot update the same checkout at once.
- A green push lets the updater retry a failed manual browser check. Both hourly and
  hotfix releases check the exact SHA if it leaves the 20 newest main commits.
- If a retest times out, the hourly release cannot use that SHA's earlier success while
  the new result is pending. The retest could still fail and revoke that success.
- A missing pipeline stays pending because a temporary outage can look the same. The next
  pass polls it again. If it is permanently gone, reconcile the saved pipeline number and
  SHA in `hourly-suite.json` with Woodpecker before expecting new runs.

An `hourly checks only` pass leaves the hold in `engine-update.json` unchanged unless
the oldest pending commit on `main` has waited more than six hours. Beyond that limit,
even this pass records an update problem for the usual stuck-update alert. It does
not count as a failed deploy or change which commits can ship.

Even a manual start of this service respects the [rollback hold](deploy-updates.md#roll-back).
While `~/.local/state/issuemill/update-held` exists, the pass skips the checkout and deploy.

The update works in a clone of its own, `~/.local/share/issuemill/checkout`
(`ENGINE_UPDATE_CHECKOUT`, set by the unit), never in the main checkout `~/sync/code/issuemill`,
where sessions and the owner work. No session or editor should open the clone. A file left in the
main checkout, or a branch switch there, no longer stops a deploy, as it did for four days in
[#866](https://github.com/spy4x/ringmaster/issues/866). The first pass makes the clone with
`git clone` over SSH; a clone that fails fails the pass. Each pass copies the age key,
`.age/key.txt`, from the main checkout (`issuemill` in `ENGINE_CODE_ROOT`, read from the
installation's `infra/envs/.env`) into the clone when the two differ, mode 0600, so a rotated key
follows, and then decrypts the prod env file (via `deno task env:decrypt` when `ENGINE_ENV_REPO` is
unset, or from `ENGINE_ENV_REPO` and `ENGINE_ENV_FILE_IN_REPO` into `$checkout/infra/envs/.env.prod`
at mode `0600` without copying any `.age` file into the app checkout), so a key that cannot decrypt
fails the pass before it gathers or deploys; with no key there, the clone keeps the one it has.
When `ENGINE_ENV_REPO` and `ENGINE_ENV_FILE_IN_REPO` are both set, the pass clones that repository
to `~/.local/share/issuemill/env-repo` (or verifies its `origin` matches `ENGINE_ENV_REPO`, fetches,
and fast-forwards `@{u}` on later passes) and requires the file path to be a relative path inside
the repository with no unencrypted values or line breaks after decryption.
The `.age/` folder is gitignored, so the
copy leaves the clone clean. The state file below does not depend on the checkout, so the first
pass in a new clone does not redeploy the deployed commit. Every push of a pass runs the
installation's `engine:push` from the installation, never from the clone, so a clone that cannot
be made or decrypted still sends `issuemill: update stuck`. The pass holds the whole installation
`.env`, but each command it starts gets only its own variables (`childEnv` in
`infra/scripts/engine-update.ts`): `PATH` and `HOME`, plus `SSH_AUTH_SOCK` for `git` and the
deploy, `GH_TOKEN` and the keyring's session bus for `gh`, `XDG_CONFIG_HOME`, `XDG_RUNTIME_DIR` and
`DBUS_SESSION_BUS_ADDRESS` for `db:upgrade`, and `DB_HOST` and `DB_PORT` for the push.
The task reads and writes only `~/.local/share/issuemill` and `~/.local/state/issuemill`, and
reads the main checkout's age key, whose path `infra/scripts/engine-read-paths.ts key` appends
from `ENGINE_CODE_ROOT`; a root with a comma or white space adds none, so the pass cannot copy the
key. The task also reads `infra/envs/.env.accounts` or `ENGINE_ACCOUNTS_FILE` for the Woodpecker
token. A pass run by hand with `ENGINE_UPDATE_CHECKOUT` or `ENGINE_UPDATE_STATE` outside those two
folders fails on permission; a state file it may not read counts as nothing deployed, so such a run
may redeploy main before it fails to record that.

The deploy runs under `timeout --kill-after=10s 1800s`, which signals its whole process group at
the 30-minute deadline, so its `rsync` and `ssh` die with it. Each `ssh` step of `deploy.ts` runs
with `-tt`, so the remote command gets a hangup and dies when its local `ssh` is killed, and never
overlaps the next pass's deploy on the server. A hangup during the migration starts the old API and
worker again. The deploy also takes a lock under `~/.local/state/issuemill/deploy-lock`, which a
deploy by hand takes too: whichever comes second waits up to 10 minutes of its 30, then fails.

Each pass, `deno task engine:update`:

1. Pins the tip of `origin/main` in the update clone. A dirty or divergent clone stops deployment.
2. Resumes a pending Woodpecker pipeline or requests a manual run on changed main. The updater
   saves the hour, pipeline number, SHA and last green SHA in
   `~/.local/state/issuemill/hourly-suite.json`. When a timer pass already holds a verified commit
   that is not deployed, has not failed deployment twice and is not the SHA being retested, it
   starts the next suite, checks that its scopes cover the launched SHA (starting a whole run and
   cancelling the limited one if needed), saves it as pending and returns the verified commit to
   deploy without waiting. Otherwise it polls for up to 45 minutes. A restarted pass or the next
   pass resumes that pending pipeline without starting it twice. A completed red or green tip waits
   for a new commit.

   The timer's request names the steps that the changes since the last green commit need
   (`AFFECTED_BASE` and `AFFECTED_SCOPES`, [the table](development.md#commands)). `check`,
   `secrets` and `integration` always run. The four image steps are added when the last green
   commit's images are not proven. When every changed file is known to spare Seed's hidden pages
   (`SHOWN_ONLY` in `infra/scripts/affected.ts`, a spec of another tier, a unit test, or a file
   `e2e-full` does not need), `AFFECTED_TIERS` names the
   [tiers](browser-tests.md#tiers) to run, without `seed-hidden`. The whole suite runs for a
   hotfix, without a green commit, when nothing is deployed, when `infra/scripts/affected.ts` or
   `infra/scripts/e2e-local-plan.ts` changed since the deployed commit, for a path the table does
   not know, and whenever git cannot tell. Main can move before the run starts, so the updater works
   the steps and tiers out again for the run's own SHA. If they hold one the request left out, it
   starts one whole run and cancels the limited one, without an issue. `check` repeats the same test
   in CI.
3. Verifies the pipeline number, event, branch and SHA, and that every step the run named passed:
   for the whole suite, server checks, integration, runtimes, MPA, SPA, Lighthouse and both
   end-to-end shards. A failed suite opens or updates one
   `p1-critical` issue with failed tests and a comparison since the last green. It never holds
   merges. The ordinary push and nightly repair rules still apply.

   The hourly `manual` pipeline retries failed browser tests once (`--retries=1` in `browser` and
   `e2e-full`). Passed or failed, the updater reads the `browser` and both `e2e-full` logs for
   tests Playwright lists as `flaky`: they failed, then passed on a retry. It records them on a
   separate `p1-tooling` issue, `Repair flaky tests in Issuemill's hourly suite`, once per
   pipeline. A second failure, incomplete suite, missing step id, unreadable or empty Playwright
   log, or incomplete `N flaky` summary blocks the update.
4. Selects the newest verified suite even if a newer commit failed, could not start, just started
   for the next pass or is still running after the deadline. Rechecks the rollback hold and commit
   checks before deploying.
   The push must pass unless GitHub reports exactly one `ci/woodpecker/push/ci` with `ERROR`
   and `Pipeline was canceled` or, for a push cancelled before it started,
   `Pipeline was skipped`. That exception requires every other check to pass and the
   same manual suite to have built the API, SPA, admin and MPA images successfully, or to have
   left an image out because the changes since a proven commit do not reach it. The
   updater saves image evidence by SHA in `hourly-suite.json`. Older records without it
   still need a green push. An incomplete lookup cannot authorize deployment.
   The commit must advance the recorded live revision and allow a fast-forward from the clone.
   A commit already deployed or one that failed deployment twice is skipped.
5. Fast-forwards to that exact commit, decrypts the prod env file (from `ENGINE_ENV_REPO` /
   `ENGINE_ENV_FILE_IN_REPO` into `infra/envs/.env.prod` at mode `0600` with no `.age` file copied
   into the checkout, or via `deno task env:decrypt` when unset) and runs `deno task deploy`,
   passing `--since <deployed>` when a deployed commit is recorded so unchanged images and
   host-only deploys skip unneeded builds, which reloads the units and restarts the dispatcher and
   the chat starter, and records the commit.
   When the first deploy exits 42 (`POSTGRES_UPGRADE_NEEDED`: an older Postgres major's data was
   never moved over, with no newer upgrade and no half-filled new directory), the pass runs
   `deno task db:upgrade` once from the installation (60-minute limit) and then deploys once more
   without `--since` (a full deploy);
   a rollback, newer-version refusal, or incomplete upgrade exits 1 and never triggers an upgrade.
   If `db:upgrade` fails, the pass does not retry that commit and sends one urgent push,
   `issuemill: Postgres upgrade failed`.
   The deploy's last step (`infra/scripts/deploy-units.sh`) also links each unit file in
   `infra/systemd` that is not linked yet and names it; a new timer still needs
   `systemctl --user enable --now <timer>`, and one notice push names the newly linked timers that
   are not enabled. The dispatcher or the chat starter that had failed and
   is enabled gets `reset-failed` and `start`; one that is neither running nor started, such as one
   a person stopped, is named and left alone. It prints a warning, and never fails the deploy, when
   the reload, the restart or the start fails, or either one it restarted or started is not running
   10 seconds later. It does nothing when the dispatcher is not linked from the deployed folder. It
   waits at most 5 minutes for the restart: a dispatcher still finishing its work then is said in
   one line and not checked, and systemd restarts it when it ends.
   On success the update journals newly linked units and summarizes unit warnings. It sends one
   notice for the warnings together. Linking a timer alone sends only the timer notice.
   When the deploy verifies that a newer commit is already live, the update reports and records
   that commit as deployed. The commit last tried remains the one the update requested.

To avoid cancelling a waiting push when the next merge lands, **Cancel previous pipelines**
leaves `push` off ([Activating a repository](woodpecker-ci-setup.md#activating-a-repository)).
At the start of every pass the update checks that setting, removes only `push` if present and
sends a notice after a successful change. If the read or write fails, the pass logs the failure
and continues with the deploy; the line ends with the error's message: the step that failed
(`repository lookup failed`, `repository read failed` or `repository update failed`), or the
network error, timeout, unreadable answer or unreadable account tokens file that stopped it.
Without a Woodpecker URL or token the pass skips the check silently, and a `null` list counts as
empty.
With it on, a day of merges every ten minutes and an hour-long CI queue cancelled every push
pipeline before it started, and nothing deployed
([#1034](https://github.com/spy4x/ringmaster/issues/1034)). Such a day shows as one hold, "the
checks of … still run", and pushes `issuemill: update stuck` an hour on, as below.

Lead runs live in their own units and survive the deploy, so a pass never waits for them. The unit
is a oneshot, so a pass that is still deploying when the timer fires again is not started twice.

A run unit loads its code from `~/apps/issuemill`, the folder the deploy rewrites, so no run
starts during a deploy. Every deploy, the update's and one by hand, holds the engine itself
(`infra/scripts/deploy-hold.sh`), on a server whose dispatcher is linked from the app's folder. Two
files in `~/.local/state/issuemill` say so:

- `deploying`, the deploy marker (the commit and since when, `deploy-marker.ts`), written after the
  images are built. Only the deploy holding the lock removes it when it ends. If killed before
  cleanup, it leaves a marker that expires 135 minutes after it was written or is replaced by the
  next deploy.
- `deploy-held`, one line saying why. It is written before the migration and stays when the deploy
  ends with code and database apart: a migration that did not finish, a database that was migrated
  while the new files were not all copied, a Postgres upgrade still to run, or a database that was
  not running. A deploy whose migration applied nothing puts back what was there, and one that
  starts the new app removes it. It never expires.

While the marker is fresh or a hold is present, the dispatcher starts and merges nothing
([queue-dispatch.md](queue-dispatch.md#when-a-pass-runs)), and no
chat answer, retro or review starts.
While `deploy-held` is there, the mirror, import, report and weekly message units also skip their
passes; the update still runs, since its next deploy is what lifts the hold. A failed deploy's push
names the hold. Read it with `cat ~/.local/state/issuemill/deploy-held`, and deploy again. Delete
the file by hand only once the code and the database match.

The update unit's `ExecStopPost=` leaves the marker alone because another deploy may already
own it. It runs `deno task db:upgrade --release` if
`.db-upgrade/held-writers.json` was left behind. A run that ends during a deploy can still fail its
`finish`; the dispatcher then runs that `finish` itself ([engine-runs.md](engine-runs.md)), so the
run keeps its answer.

The state file is `~/.local/state/issuemill/engine-update.json`: the deployed commit, the
commit last tried, its failures, and the failed deploys in a row. A missing or unreadable file
means nothing is deployed yet, so the next green pass deploys. The second failed deploy in a row,
whatever the commits, sends one urgent push, `issuemill: deploy failed`, through `engine:push`
([engine-pushes.md](engine-pushes.md)); later failures send none until a deploy works. A failed
Postgres upgrade always sends its own, `issuemill: Postgres upgrade failed`. A commit that failed
twice is skipped until `main` moves. To retry it sooner, delete the state file. If a push does not
go out, the file keeps it, and each pass that skips the commit sends it again; a newer commit that
fails sends its own push in its place, and one that deploys drops it.

A clone left off `main` (a detached head after `git checkout origin/main`, or another branch, put
there by hand since no session should work in it) goes back to `main` by itself when it is clean and
`origin/main` contains its head: the pass runs `git checkout --quiet main`, logs it as an
`engine-update step`, and goes on in the same pass. It switches only when there is something to
deploy: steps 1 and 2 come first, so while the picked commit is the deployed one, or failed to
deploy twice, the clone stays where it is, off `main`, with nothing wrong. The next commit on
`main` brings it back. One with local changes, or with a head `main` lacks, waits for a person, as
below.

The file also holds why the update is stuck: the skip reason of the last pass (a checkout off
`main`, dirty or diverged, checks not green, or a pass that failed before it could decide) and since
when deploys have been held. A new reason takes over the hold and keeps its start and its last
push, so checks that still run while `main` moves, or alternate with a failing fetch, count as one
hold. A file whose hold or unsent push is malformed loses both, never the deployed commit. When
the hold has lasted an hour while `origin/main` is ahead of the deployed commit, the next pass (so
one to two hours after the hold began) sends a
push (a pass that fails cannot tell whether `main` is ahead,
so failing for an hour pushes either way), `issuemill: update stuck`, naming the reason and
since when, and sends it again every 24 hours while the hold lasts. The push is urgent, so the
daily cap on good-news pushes never holds it. The pass records the push before sending it, so a
state file that cannot be written sends none instead of one every pass. A push that fails is sent
again the next pass, and its `engine-update push` log line carries the error
`engine:push` answered, or what the task said
when it gave no answer. Unless updates are paused manually, the daily report then
opens with `Deploys stopped since <time>:
<reason>`. A successful deploy clears the hold, so a later skip pushes again. When the selected
commit is already live or failed twice, the skip clears the hold unless a pending commit on
`main` has waited more than six hours. A pass that changes nothing in the hold does not write
the file.

A pass that ran and failed exits 3, which the unit counts as a success, since the pass pushes for
itself. A pass that cannot run at all (the script does not load: a syntax or import error, a wrong
task flag) exits 1 and fails the unit, whose `OnFailure=` starts
[the shared failure handler](#when-a-unit-fails). An hour into such a streak it sends
`issuemill: update failed`, which says main is not deployed. Any pass that runs ends the streak. A
reported failure therefore shows the unit as succeeded; its JSON line still says
`"success":false`.

The deploy needs the age key in the main checkout, and SSH with a key and no agent, as the unit has
none, to GitHub for the clone and to `spy4x@localhost` for the deploy.

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-update.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-update.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-update.timer
```

Check that the timer is scheduled and read the last passes. Each pass ends in one JSON line.
A pass that deployed nothing says why, for example
`hourly checks only. Oldest pending commit on main has waited 1h 2m 3s` in `output`.
The wait starts at the commit time of the first merge or direct commit after the live revision
on the first-parent history of the fetched `main`. A newer merge does not restart it.
The pass omits the wait when the live revision is current or unknown, or updates are on
manual hold. If Git cannot read the history, it says `Main wait unavailable`.
At more than six hours the same report appears in `error` with `"success":false`.
A deploy says `deployed 1a2b3c4`. A failed step reports its own error.

```sh
systemctl --user list-timers issuemill-engine-update.timer
journalctl --user -u issuemill-engine-update.service -n 20 --no-pager
cat ~/.local/state/issuemill/engine-update.json
systemctl --user show issuemill-engine-update.service -p OnFailure -p SuccessExitStatus
```

To stop it, `systemctl --user disable --now issuemill-engine-update.timer`. A deploy in
progress finishes; stop it too with `systemctl --user stop issuemill-engine-update.service`.

## Read and change the settings

`deno task engine:settings` reads and changes what the Limits and Priorities pages show, from a
shell in the main checkout, with no session. It loads the database settings from the env file as
`engine:dispatch` does, reaches Postgres (and GitHub through `gh`,
only for the alias check below) and
prints one JSON line. With no arguments it prints
the settings: the pause, the ceiling, the CPU limit, the
priorities, the accounts signed in, the accounts paused now, each account's last
usage reading with its age in minutes and
whether the queue trusts it, each project's live and review switches,
required checks, stop, lead limit and
account, each
live group with its accounts, its projects, its daily limit and today's spend, and the saved CPU
budgets with the dispatcher's last check of them (`workstationCpu`, read only:
[Shared CPU budget](engine-runs.md#shared-cpu-budget)). It prints no env
value or token.

From a shell on the host, set `DB_HOST=127.0.0.1 DB_PORT=5442` in front, as the other engine tasks
do: the task's network permission is built from those two variables before the env file loads,
so without them it fails with "invalid empty port".

```sh
export DB_HOST=127.0.0.1 DB_PORT=5442
deno task engine:settings
deno task engine:settings set pause host busy --until 2026-11-28T08:00:00Z
deno task engine:settings set lead-limit 2 --project spy4x/ringmaster
deno task engine:settings set checks "test,build" --project spy4x/zond
deno task engine:settings group create NeatSoft
deno task engine:settings group move-account neatsoft NeatSoft
deno task engine:settings set group-limit 100 --group NeatSoft
```

`set <name> <value>` reads the settings, then calls the setting's setter as the owner: the oldest
administrator who is neither blocked nor deleted, the one `operator:create` made
([The operator](homelab.md#the-operator)). The row, the audit row and the change notice are the
ones a set from the page writes, and the value is checked by the same rules with the same
messages. Every setter but twelve also gets the value just read as `expected`, so a value that
changed between the read and the set is refused, as on the page.
`live`, `review`, `command`, `checks`,
`merge-without-ci`, `merge-on-green`, `merge-all`, `manual-only`, `restart-main`, `reserve-files`,
`approval-checks` and `trunk-check` take no `expected`:
they write the new value whatever the
setting holds. The last nine send only the field they change, so two of them run at once on one
project both stay. A refusal, an unknown setting or project and a bad value print `"success":false`
with the reason and exit 1, writing nothing. `set budget` is refused the same way: there is no
engine-wide budget, and the message points to `set group-limit`. `on` and `off` count in any letter
case. A flag's value, or a word of a `group` command, that starts with `--` is refused.

One repository can be registered under two names, such as before and after a GitHub rename
([Renamed repositories](queue-inputs.md#renamed-repositories)). A `--project` set on a shadow
project is refused when GitHub gives its repository the id a live project is stored under: nothing
is saved, and the message names the live project to use. When GitHub cannot be asked, the set is
refused too. A live project or a project with no registered repository skips the GitHub lookup.
The database also checks [which name controls automation](engine-projects.md#set-a-project-live)
using stored repository IDs, even when the CLI skips that lookup.

| Setting                                                                     | Value                                                   |
| --------------------------------------------------------------------------- | ------------------------------------------------------- |
| `pause`                                                                     | a reason, optionally `--until <zoned ISO time>`; `off` resumes |
| `ceiling`                                                                   | the most lead runs at once, 0 for none                  |
| `load-pressure`                                                             | the CPU limit in percent, 0 for off                     |
| `wait-hours`                                                                | the longest wait in hours, 0 for off                    |
| `order`                                                                     | every project in Priorities, comma-separated, first first |

These take `--project <name or owner/repo>` too:

| Setting      | Value                             |
| ------------ | --------------------------------- |
| `live`       | `on`, or `off` for shadow mode    |
| `review`     | `on` or `off`: the daily product review |
| `checks`     | the required checks, comma-separated, replacing the list; `off` lists none |
| `merge-without-ci` | `on` or `off`: whether a head with no checks may merge |
| `merge-on-green` | `on` or `off`: whether merge on green merges the project's green PRs; off on a new project |
| `manual-only` | `on` or `off` (CLI only). Leave all PRs for a person to merge, including release bumps. Default off. |
| `merge-all` | `on` or `off` (CLI only). Merge every ready PR on the last finished green main push. Default off. See [Merge on green](queue-merge.md#merge-on-green). |
| `reserve-files` | `on` or `off` (CLI only). Have leads reserve files they plan to change via `agent-run reserve` and see overlapping reservations. Default off. |
| `approval-checks` | the checks that stay red until a person approves the pull request, comma-separated, replacing the list (CLI only); `off` lists none. See [An approval check](queue-red.md#an-approval-check). |
| `trunk-check` | the deno task name for local trunk-based landings (CLI only); `off` clears it. Default off. |
| `stop`       | a reason; `off` clears the stop   |
| `lead-limit` | a whole number, 0 for off         |
| `account`    | a signed-in account's name        |
| `weight`     | the project's priority weight     |

`group-limit` takes `--group <name or id>` instead: the group's daily limit in whole dollars, as on
Limits. There is no `off`: a limit of 0 starts nothing of the group's projects
([Daily dollar limits](engine-budget.md)). It is the only dollar limit.

`account-pause` takes `--account <name>` and a reason, optionally with `--until <zoned ISO time>`;
`off` resumes the account ([engine-pause.md](engine-pause.md#pause-one-account)). The account must
be signed in on this machine, or paused already. The read lists the pauses in force as
`accountPauses`.

```sh
deno task engine:settings set account-pause "Manual work" --account personal --until 2026-12-28T08:00:00Z
deno task engine:settings set account-pause off --account personal
```

`command` takes `--account <name>` and accepts only `claude-as <name>` for that same account.
`off` clears the stored command. The dispatcher still derives the named subscription launcher
([queue-dispatch.md](queue-dispatch.md#accounts)). It is split on spaces, never run by a shell. It
is set only here, never from the app, so no web session can choose what runs on the host. A set
writes an `account.command_set` audit row; a set to the value it holds writes nothing. The read
lists the commands as `commands`. An account of another coding agent, such as Codex, is refused
with exit 1 and nothing saved, `off` included: the ping is the command's only user.

```sh
deno task engine:settings set command "claude-as personal" --account personal
```

### Groups

Each account belongs to one group, and each project runs on an account of its own group
([Engine projects](engine-projects.md), "Groups"). Two commands shape them, as the owner, with no
second factor: the command runs on the host with database access, like every setting here.

- `group create <name>` makes a group the owner owns, with the owner as its owner member, through
  the same code as a group made in the app, so it gets the same audit row. A live group of that
  name already is printed with `"outcome":"exists"`, and nothing changes.
- `group move-account <account> <group>` moves the account and every project on it into the group,
  in one transaction: an `account.group_set` audit row, a `project.group_set` row per project and
  one change notice. Each project keeps its account, so it never runs on an account of another
  group. An account in that group already prints `"outcome":"unchanged"` and writes nothing. This is
  the only way to move an account of a live group that projects run on: the API refuses that move.
  An account of a deleted group can also be assigned from Limits, and its projects move with it.

## The repository rename

On 2026-11-28 `spy4x/ringmaster` became `spy4x/ringmaster-prototype` (archived) and
`spy4x/ringmaster-next` became `spy4x/ringmaster`. The cutover, in this order, with the engine
paused (`deno task engine:settings set pause "<reason>"` in the deployed app folder) and the update
timer stopped, once no run is going:

1. Rename both repositories on GitHub, the prototype first, and archive it. Run `repair` on both
   Woodpecker repositories (`POST repos/<id>/repair`), since the engine finds them by name.
2. Move `~/sync/code/ringmaster` to `ringmaster-prototype` and the `ringmaster-next` checkout to
   `ringmaster`, the same under `~/sync/code/worktrees/`. Then, in each moved main checkout, pass
   every moved worktree to `git worktree repair`, as in
   `git -C ~/sync/code/ringmaster worktree repair ~/sync/code/worktrees/ringmaster/*/*`.
   A symlink at the old checkout's path, pointing to `ringmaster`, kept open sessions working.
3. Rewrite the database: `infra/scripts/rename-ringmaster.sql`, as its header says. Its
   `rename-ringmaster-undo.sql` reverses it.
4. Merge the PR that renames the code, run the update once (the old code still checks the old
   origin), then `git remote set-url origin git@github.com:spy4x/ringmaster.git` in the checkout,
   unpause and start the timer. Without the new origin the update refuses with an Origin reason.

That rename kept the instance's names: the `ringmaster-next-*` units, its app, state and config
folders and its image. A later cutover moved the units and folders. The
mirror's `engine_*` tables keep the old engine's names, so in
`engine_pr_stats` `ringmaster` names the prototype in rows checked before the rename and this
repository in rows checked after it. The retro views read `engine_pr_stats` through
`v_pr_stats`, which maps the names by the cutover date
([engine-mirror-views.md](engine-mirror-views.md#the-views)).

## Next

- [Engine queue](engine-queue.md): what each dispatcher pass decides.
- [Engine report](engine-report.md): what the daily report holds.
- [Engine lessons](engine-lessons.md): the lessons the retro expires and briefs.
