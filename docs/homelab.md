# Ringmaster on the homelab

Where Ringmaster runs, how a person reaches it, how to deploy it again and where its backup goes.

## Where it runs

On the owner's workstation (portable, `spy4x-mini-pc`), next to the old dashboard of
`spy4x/ringmaster`, which it does not touch:

| What               | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| Compose project    | `ringmaster` (containers `ringmaster-api`, `ringmaster-db` and the rest) |
| Directory          | `/home/spy4x/apps/ringmaster-next`, outside Syncthing                    |
| The SPA and API    | `https://ringmaster.antonshubin.com`                                     |
| The admin app      | `https://ringmaster-admin.antonshubin.com`                               |
| Profiles           | `admin,files`                                                            |
| Postgres, Valkey   | `127.0.0.1:5442`, `127.0.0.1:6390`                                       |
| Env file           | `infra/envs/.env.prod`, committed as `.env.prod.age`                     |

The age key that decrypts `.env.prod.age` lives in `.age/key.txt` of the main checkout and in the
owner's password manager. Seed's own env files in `infra/envs/` stay encrypted with Seed's key.

## How a person reaches it

Nothing of Ringmaster or its proxy listens beyond loopback: not for the internet, the home network
or the VPN. The path of a request:

1. Cloudflare DNS points both hosts at the cloud server, which passes them through (SNI) to
   Pangolin.
2. Pangolin sends the request down the newt tunnel to `https://127.0.0.1:443` on portable. It asks
   for no sign-in of its own on these two hosts (`sso-enabled: false`), so MCP clients reach
   `/api/mcp` with their API token alone ([mcp.md](mcp.md#claude-desktop)).
3. There the machine's shared Seed Traefik, container `traefik` on the `proxy` network, routes by
   host name to the SPA, the API or the admin app. It has no certificate for these hosts and serves
   its default one; Pangolin does not check the certificate of a target.

Seed's own sign-in is the only gate: sign-up is by invitation only ([The operator](#the-operator)).

All of it is declared in the `homelab` repository: `servers/portable/configs/newt/blueprint.yaml`
(the Pangolin resources, with SSO off for these two), `servers/cloud/configs/traefik/dynamic/02-pangolin.yml`
(the SNI routes) and `servers/home/configs/gatus.yml` (the uptime checks).
`servers/portable/configs/newt/README.md` lists the steps outside that repository.

Every request reaches the API from the same address, because no hop carries the client's own, so
the per-address rate limits are one budget for every visitor
([#64](https://github.com/spy4x/ringmaster-next/issues/64)). The password sign-in keeps the owner
out of that budget, and out of the lock on their name that strangers' wrong passwords set off: a
right password leaves a signed device cookie for that login, and the browser's later sign-ins to it
spend a budget of their own, 10 attempts in 15 minutes per device
([#77](https://github.com/spy4x/ringmaster-next/issues/77), `apps/api/services/sign-in-device.ts`).
The cookie works only with the password it was earned with: a password reset or change ends every
older cookie of that login. Each device also has its own lock, with the policy of the lock per name,
so a stolen cookie gets no more guesses than a name does. A browser without a working cookie, after
180 days, after a new password or in a new browser, signs in as any visitor does.

The shared Traefik is the one every Seed development stack on this machine uses. It runs from the
directory above, with `PROXY_HTTPS_HOST_PORT=127.0.0.1:443` and `PROXY_HTTP_HOST_PORT=127.0.0.1:80`,
so it answers on loopback only. **It must stay on loopback**: on `0.0.0.0` anyone on the same
network as this machine (home, a café's Wi-Fi, the VPN) reaches both hosts directly, without the
cloud server and Pangolin in between. Check it:

```sh
sudo ss -ltnp | grep -E ':(80|443) '   # every line must show 127.0.0.1
```

While it is stopped, both hosts answer with an error and Gatus alerts. Start it again here, never
from a worktree that may be deleted:

```sh
cd /home/spy4x/apps/ringmaster-next && deno task proxy:start
```

## Deploy again

From a checkout of `main`, with the age key in place:

```sh
deno task env:decrypt
deno task deploy
```

`env:decrypt` exits with 1 and "no identity matched" for the three files still on Seed's key
(`.env.age`, `.env.backup.age`, `.env.prod.stale-2026-01.age`); it writes `.env.prod` all the same,
so run the two commands one after the other, not joined with `&&`.

The deploy reaches this machine over SSH as `spy4x@localhost`, copies the files to the directory
above and runs `deno task compose up -d --build` there.

This machine runs Fedora with SELinux on, and the web push key the deploy makes
(`infra/configs/vapid.json`) gets a label containers may not read, so the API stops at start with
"Permission denied" on `./vapid.json`. After a deploy that made the key (the first, or one after it
was deleted), give it the container label and restart the API and the worker:

```sh
cd /home/spy4x/apps/ringmaster-next &&
  chcon -t container_file_t infra/configs/vapid.json &&
  docker restart ringmaster-api ringmaster-worker
```

## Backups

Seed's `backup` profile ([Backups](backups.md)) stays off here: it needs an S3 bucket away from the
server, and there is none. Instead the homelab's nightly backup on this machine (rostok's runner,
19:00 local, from root's crontab) saves the database (`.volumes/postgres18`), the file store
(`.volumes/garage`) and the web push keys (`infra/configs/vapid.json`) into the restic repository
`/home/spy4x/sync/backups/ringmaster-next`, which Syncthing copies to the other machines. It stops
`ringmaster-db` and `ringmaster-garage` for about 20 seconds; the API and the worker reconnect. The
env file is not in it: it is `infra/envs/.env.prod.age` in this repository.

The config and the restore steps are in the `homelab` repository:
`servers/portable/configs/backup/ringmaster-next.backup.ts` and `docs/servers/portable.md`,
"ringmaster-next backed up by the runner". Restore by hand, as written there, not with rostok's
`restore.ts`, which does not work for this stack (spy4x/rostok#578). List the snapshots:

```sh
sudo -n sh -c '. /home/spy4x/rostok/backup/.env && RESTIC_PASSWORD="$BACKUPS_PASSWORD" restic -r /home/spy4x/sync/backups/ringmaster-next snapshots'
```

To restore one in place, follow the steps in that section of `docs/servers/portable.md`. They
were rehearsed on 2026-11-12 on the live stack, and the original data was put back afterwards.

## The operator

The owner is the only operator. To make one, on this machine:

```sh
cd /home/spy4x/apps/ringmaster-next &&
  deno task compose exec worker deno task operator:create <address>
```

The command makes the account an administrator. Reading the engine's pages needs the operator
role or higher; changing the engine (add a project, answer or undo a "Needs you" row, stop a run,
set a lead limit or the daily budget) needs the administrator role, since those steer agent runs
that act with full rights on this machine. An operator or supervisor who tries gets 403
`ENGINE_ADMIN_ONLY` and nothing changes.

Sign-up is closed: `.env.prod` sets `SIGN_UP=invite`, so the API makes no account without an
invitation and guest accounts are off ([Who may sign up](deploy.md#who-may-sign-up)). The command
above still makes the owner's account, since it writes to the database and never asks the API. The
SPA's screens for signing up with an invitation are
[spy4x/seed#913](https://github.com/spy4x/seed/issues/913).

## The engine mirror

A systemd user timer copies the old engine's data into this instance's Postgres every 5 minutes
([engine-mirror.md](engine-mirror.md)). Its units are in `infra/systemd/`, and the deploy copies
them here with the rest of the files.

Install or refresh it after a deploy that brings or changes the units. Each command is safe to run
again:

```sh
cd /home/spy4x/apps/ringmaster-next
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-mirror.service"
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-mirror.timer"
systemctl --user daemon-reload
systemctl --user enable --now ringmaster-next-engine-mirror.timer
```

Run one pass now and read its report:

```sh
systemctl --user start ringmaster-next-engine-mirror.service
journalctl --user -u ringmaster-next-engine-mirror.service -n 20 --no-pager
```

Check that the timer is scheduled and the last pass succeeded:

```sh
systemctl --user list-timers ringmaster-next-engine-mirror.timer
systemctl --user status ringmaster-next-engine-mirror.service --no-pager
```

To stop it, `systemctl --user disable --now ringmaster-next-engine-mirror.timer`. The old engine
and its file are untouched either way.

The same pass records the checkouts under `~/sync/code` (`ENGINE_CODE_ROOT` in the unit) for "Add
project" ([engine-mirror.md](engine-mirror.md#checkouts)). The API runs in a container that cannot
see that folder, and the folder is not mounted into it: the API reads the list the mirror wrote.
A repository cloned a moment ago can be added after the next pass, or after a pass started by hand
as above. Its report ends with one line, `engine-mirror checkouts`, with the number recorded:

```sh
journalctl --user -u ringmaster-next-engine-mirror.service -n 20 --no-pager | grep checkouts
```

## The transcript import

A systemd user timer reads what Claude Code's transcripts in `~/.claude/projects` gained into this
instance's Postgres every 10 minutes ([engine-import.md](engine-import.md)). It only reads the
transcripts, then reads the linked PRs' state with `gh`, signed in as the user who runs the timer.
Its units sit next to the mirror's in `infra/systemd/`.

Install or refresh it after a deploy that brings or changes the units. Each command is safe to run
again:

```sh
cd /home/spy4x/apps/ringmaster-next
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-import.service"
systemctl --user link "$PWD/infra/systemd/ringmaster-next-engine-import.timer"
systemctl --user daemon-reload
systemctl --user enable --now ringmaster-next-engine-import.timer
```

Run one pass now and read its report, one JSON line with the files, lines, rows it changed and PRs
it read:

```sh
systemctl --user start ringmaster-next-engine-import.service
journalctl --user -u ringmaster-next-engine-import.service -n 20 --no-pager
```

Check that the timer is scheduled and the last pass succeeded:

```sh
systemctl --user list-timers ringmaster-next-engine-import.timer
systemctl --user status ringmaster-next-engine-import.service --no-pager
```

To stop it, `systemctl --user disable --now ringmaster-next-engine-import.timer`. The transcripts
are untouched either way.

## The engine dispatcher

A systemd user service runs the new engine's shadow tick as soon as a lead slot frees, after a
settings change, and every few minutes besides ([engine-queue.md](engine-queue.md#when-a-pass-runs)).
Each pass writes its decision rows to `tick_decisions` and starts nothing. It reads the mirror's
tables, so install the mirror first. Its unit sits next to the mirror's in `infra/systemd/`; it
needs `gh` signed in for this user.

Install or refresh it after a deploy that brings or changes the unit. Each command is safe to run
again; `restart` makes a running dispatcher load the new code:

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
([engine-report.md](engine-report.md)). It reads the mirror's tables, so install the mirror first,
and it needs `gh` signed in for this user. Until the handover it pushes nothing: the report goes to
the journal only. Its units sit next to the mirror's in `infra/systemd/`.

Install or refresh it after a deploy that brings or changes the units. Each command is safe to run
again:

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
retro's brief to the journal; it starts no run, sends no push and writes nothing to GitHub. Its
pause rule reads the mirror's tables, so install the mirror first. The brief's template comes from
the old repository's `src` (`ENGINE_BRIEFS_DIR=%h/sync/code/ringmaster/src` in the unit), so the
briefs keep one source until the handover.

Install or refresh it after a deploy that brings or changes the units. Each command is safe to run
again:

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
