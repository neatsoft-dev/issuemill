# Fill the engine's data on the homelab

Install the two timers that keep this instance's Postgres filled: the engine mirror and the
transcript import.

**You need:** a shell on the owner's workstation, where the instance runs
([Issuemill on the homelab](homelab.md)), and, for the transcript import, `gh`
signed in as the user who runs the timers.

Both timers' units are in `infra/systemd/`, and the deploy copies them to the instance's directory
with the rest of the files. Install or refresh a timer after a deploy that brings or changes its
units. Each command is safe to run again.

## The engine mirror

A systemd user timer copies the old engine's data into this instance's Postgres every 5 minutes
([engine-mirror.md](engine-mirror.md)).

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-mirror.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-mirror.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-mirror.timer
```

Run one pass now and read its report:

```sh
systemctl --user start issuemill-engine-mirror.service
journalctl --user -u issuemill-engine-mirror.service -n 20 --no-pager
```

Check that the timer is scheduled and the last pass succeeded:

```sh
systemctl --user list-timers issuemill-engine-mirror.timer
systemctl --user status issuemill-engine-mirror.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-mirror.timer`. The old engine
and its file are untouched either way.

### The checkouts for "Add project"

The same pass records the checkouts under `ENGINE_CODE_ROOT` (from the installation's
`infra/envs/.env`, which the unit hands to the task) for "Add
project" ([engine-mirror.md](engine-mirror.md#checkouts)). The API runs in a container that cannot
see that folder, and the folder is not mounted into it: the API reads the list the mirror wrote.

A repository cloned a moment ago can be added after the next pass, or after a pass started by hand
as above. Its report ends with one line, `engine-mirror checkouts`, with the number recorded:

```sh
journalctl --user -u issuemill-engine-mirror.service -n 20 --no-pager | grep checkouts
```

## The transcript import

A systemd user timer reads what Claude Code's transcripts in `~/.claude/projects` gained into this
instance's Postgres every 10 minutes ([engine-import.md](engine-import.md)). It only reads the
transcripts, then reads the state of the PRs they link or the engine's runs name, and the CI of
their merge commits, with `gh`, signed
in as the user who runs the timer.

Install or refresh it:

```sh
cd /home/spy4x/apps/issuemill
systemctl --user link "$PWD/infra/systemd/issuemill-engine-import.service"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-import.timer"
systemctl --user link "$PWD/infra/systemd/issuemill-engine-failed@.service"
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-import.timer
```

Run one pass now and read its report, one JSON line with the files, lines, rows it changed and PRs
it read:

```sh
systemctl --user start issuemill-engine-import.service
journalctl --user -u issuemill-engine-import.service -n 20 --no-pager
```

Check that the timer is scheduled and the last pass succeeded:

```sh
systemctl --user list-timers issuemill-engine-import.timer
systemctl --user status issuemill-engine-import.service --no-pager
```

To stop it, `systemctl --user disable --now issuemill-engine-import.timer`. The transcripts
are untouched either way.

## Next

- [Run the engine's jobs on the homelab](homelab-engine-jobs.md): the dispatcher, the daily report
  and the daily retro, which read the mirror's tables.
- [Mirror the old engine's data](engine-mirror.md): what the mirror copies.
- [Import Claude Code transcripts](engine-import.md): what the import reads.
