# Run the engine's jobs on the homelab

Install the new engine's three jobs on the owner's workstation: the dispatcher, the daily report
and the daily retro. The report and the retro run in shadow mode until the handover; the dispatcher
starts runs only for a project off shadow mode.

**You need:**

- a shell on the owner's workstation, where the instance runs ([Ringmaster on the homelab](homelab.md));
- the engine mirror's timer installed first, since all three read the mirror's tables
  ([Fill the engine's data](homelab-engine-data.md#the-engine-mirror));
- `gh` signed in for this user, for the dispatcher and the daily report;
- `/usr/bin/cat`, which the dispatcher runs to read the CPU pressure;
- `claude` in `~/.local/bin`, for the lead runs the dispatcher starts and its usage reading.

Each job's units sit next to the mirror's in `infra/systemd/`. `deno task deploy` reloads the
linked units and restarts the dispatcher when it runs, so a changed unit or new engine code needs no
step by hand. Install a job by hand once, or after a deploy that brings a new unit. Each command is
safe to run again.

## The engine dispatcher

A systemd user service runs the new engine's tick as soon as a lead slot frees, after a settings
change, and every few minutes besides ([engine-queue.md](engine-queue.md#when-a-pass-runs)). Each
pass writes its decision rows to `tick_decisions`. A project in shadow mode, which every project is
until it has a `queue_projects` row with `shadow = false`, starts nothing. For a project off shadow
mode the pass starts a lead run per `start` row, and only while `runs-dashboard.service` reads
`inactive` or `failed`. The unit's `PATH` holds `~/.local/bin`, where `claude` is.

Install or refresh it; `restart` makes a running dispatcher load the new code:

```sh
cd /home/spy4x/apps/ringmaster-next
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-dispatcher.service"
systemctl --user daemon-reload
systemctl --user enable --now ringmaster-next-engine-dispatcher.service
systemctl --user restart ringmaster-next-engine-dispatcher.service
```

Check that it runs and read its passes, one `dispatcher:` line each with the tick's JSON:

```sh
systemctl --user status ringmaster-next-engine-dispatcher.service --no-pager
journalctl --user -u ringmaster-next-engine-dispatcher.service -n 20 --no-pager
```

To stop it, `systemctl --user disable --now ringmaster-next-engine-dispatcher.service`. It ends
after the pass it is in. The old engine is untouched either way.

## The daily report

A systemd user timer writes the new engine's daily report at 09:00 every day
([engine-report.md](engine-report.md)). Until the handover it pushes nothing: the report goes to
the journal only.

Install or refresh it:

```sh
cd /home/spy4x/apps/ringmaster-next
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-report.service"
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-report.timer"
systemctl --user daemon-reload
systemctl --user enable --now ringmaster-next-engine-report.timer
```

Make one report now and read it:

```sh
systemctl --user start ringmaster-next-engine-report.service
journalctl --user -u ringmaster-next-engine-report.service -n 80 --no-pager
```

Check that the timer is scheduled and the last report succeeded:

```sh
systemctl --user list-timers ringmaster-next-engine-report.timer
systemctl --user status ringmaster-next-engine-report.service --no-pager
```

To stop it, `systemctl --user disable --now ringmaster-next-engine-report.timer`. The old engine's
report is untouched either way.

## The daily retro

A systemd user timer runs the new engine's retro in shadow mode at 00:05 every day
([engine-lessons.md](engine-lessons.md#engineretro)). It expires the engine's lessons and writes the
retro's brief to the journal. It starts no run, sends no push and writes nothing to GitHub. Its
pause rule reads the mirror's tables.

The brief's template is this repository's `libs/server/engine-lessons/retro-brief.md`
(`ENGINE_BRIEFS_DIR=%h/apps/ringmaster-next/libs/server/engine-lessons` in the unit).

Install or refresh it:

```sh
cd /home/spy4x/apps/ringmaster-next
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-retro.service"
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-retro.timer"
systemctl --user daemon-reload
systemctl --user enable --now ringmaster-next-engine-retro.timer
```

Run one retro now and read its brief:

```sh
systemctl --user start ringmaster-next-engine-retro.service
journalctl --user -u ringmaster-next-engine-retro.service -n 120 --no-pager
```

Check that the timer is scheduled and the last retro succeeded:

```sh
systemctl --user list-timers ringmaster-next-engine-retro.timer
systemctl --user status ringmaster-next-engine-retro.service --no-pager
```

To stop it, `systemctl --user disable --now ringmaster-next-engine-retro.timer`. The old engine's
retro is untouched either way.

## Next

- [Engine queue](engine-queue.md): what each dispatcher pass decides.
- [Engine report](engine-report.md): what the daily report holds.
- [Engine lessons](engine-lessons.md): the lessons the retro expires and briefs.
