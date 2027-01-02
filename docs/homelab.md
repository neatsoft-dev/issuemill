# Issuemill on the homelab

Where Issuemill runs, how a person reaches it, how to deploy it again, where its backup goes and
how the operator's account is made.

**You need:** a shell on the owner's workstation, and the age key in place to deploy
([Deploy again](#deploy-again)).

## Where it runs

On the owner's workstation (portable, `spy4x-mini-pc`), next to the old dashboard of
`spy4x/ringmaster-prototype`, which it does not touch:

| What               | Value                                                                    |
| ------------------ | ------------------------------------------------------------------------ |
| Compose project    | `ringmaster` (containers `ringmaster-api`, `ringmaster-db` and the rest) |
| Directory          | `/home/spy4x/apps/issuemill`, outside Syncthing                    |
| The SPA and API    | `https://app.issuemill.com`                                               |
| The admin app      | `https://issuemill-admin.antonshubin.com`; the old `ringmaster-admin.antonshubin.com` redirects |
| The website        | `https://issuemill.com` (`MPA_DOMAIN`); `www.issuemill.com` redirects    |
| Profiles           | `admin,files,mpa`                                                        |
| Monitoring         | the host's shared stack ([Monitoring](#monitoring))                      |
| Postgres, Valkey   | `127.0.0.1:5442`, `127.0.0.1:6390`                                       |
| Env file           | `infra/envs/.env`, copied by each deploy from `infra/envs/.env.prod`     |

### The env file

The encrypted production file, `.env.prod.age`, is not in this repository. It lives in the private
repository that `ENGINE_ENV_REPO` names, at the path `ENGINE_ENV_FILE_IN_REPO`. At each deploy the
engine update fetches it (cloned to `~/.local/share/issuemill/env-repo`) and decrypts it into
`infra/envs/.env.prod` (mode `0600`) of its own clone, copying no `.age` file there. The age key
that decrypts it lives in `.age/key.txt` of the main checkout and in the owner's password manager;
the update copies it into its clone when it changes
([homelab-engine-jobs.md](homelab-engine-jobs.md#the-engine-update)).

To change a setting:

1. In a fresh worktree that has the age key, copy the private repository's current file to
   `infra/envs/.env.prod.age` and run `deno task env:decrypt`.
2. Edit the plain `infra/envs/.env.prod`, then run `deno task env:encrypt`.
3. Copy only `infra/envs/.env.prod.age` into the private repository and open a pull request there.
   Never commit it here: `.gitignore` lets it through.

The change goes live with the next Issuemill deploy.

To go back to a local file:

1. Hold updates with the [`update-held` file](deploy-updates.md#roll-back).
2. Remove the two `ENGINE_ENV_*` lines from `infra/envs/.env` of the installation
   (`~/apps/issuemill`), because the update reads them there.
3. Put your own file, also without those lines, at `infra/envs/.env.prod` in the update's clone
   (`~/.local/share/issuemill/checkout`), then release the hold.

## How a person reaches it

Nothing of Issuemill or its proxy listens beyond loopback: not for the internet, the home network
or the VPN. The path of a request:

1. Cloudflare DNS points the app and admin hosts and their old names at the server `gcp-sg-1`, where
   Pangolin answers on ports 80 and 443.
2. Pangolin sends the request down the newt tunnel to `https://127.0.0.1:443` on this machine. It
   asks for no sign-in of its own on these hosts (`sso-enabled: false`), so MCP clients reach
   `/api/mcp` with their API token alone ([mcp.md](mcp.md#claude-desktop)).
3. There the machine's shared Seed Traefik, container `traefik` on the `proxy` network, routes by
   host name to the SPA, the API or the admin app. It has no certificate for these hosts and serves
   its default one; Pangolin does not check the certificate of a target.

Both `issuemill.antonshubin.com` and `ringmaster.antonshubin.com` permanently redirect to
`app.issuemill.com` with the same path and query (`APP_REDIRECT_RULE`). The old admin host
`ringmaster-admin.antonshubin.com` still redirects to `issuemill-admin.antonshubin.com`
(`ADMIN_REDIRECT_RULE`). Sessions and passkeys belong to the host. Sign in again on the new
app host and register a new passkey there if you used one. Point [MCP clients](mcp.md) directly
at `https://app.issuemill.com/api/mcp` so they do not have to forward credentials across hosts.

Seed's own sign-in is the only gate: sign-up is by invitation only ([The operator](#the-operator)).

The website runs here too, for `issuemill.com` and `www.issuemill.com`. The `mpa` profile serves
it, and this Traefik sends `www` to the apex with a permanent redirect (`MPA_REDIRECT_RULE`).
Visitors cannot reach it yet: [spy4x/homelab#260](https://github.com/spy4x/homelab/issues/260)
adds its DNS records, its Pangolin resources and its uptime check. Until then, links to the website
from the SPA, the admin app and the newsletter mails lead nowhere. Its visits count in the owner's
Umami, `https://stats.antonshubin.com`, as the website "Issuemill" (`MPA_UMAMI_ORIGIN` and
`MPA_UMAMI_WEBSITE_ID`, [Analytics](analytics.md)).

Most of it is declared in the `homelab` repository: `servers/mini/configs/newt/blueprint.yaml`
(the Pangolin resources, with SSO off for the SPA and the admin app),
`servers/tower/configs/gatus.yml` (the uptime checks of the app and the admin app) and
`servers/cloud/configs/gatus.yml` (the website's). `servers/mini/configs/newt/README.md` lists the
steps outside that repository.

Every request reaches the API from the same address, because no hop carries the client's own, so
the per-address rate limits are one budget for every visitor
([#64](https://github.com/spy4x/ringmaster/issues/64)). The contact form's limit is one such
budget, so it is set higher here ([contact.md](contact.md#what-happens-on-send)).

The password sign-in keeps the owner out of the shared sign-in budget, and out of the lock on
their name that strangers' wrong passwords set off: a
right password leaves a signed device cookie for that login, and the browser's later sign-ins to it
spend a budget of their own, 10 attempts in 15 minutes per device
([#77](https://github.com/spy4x/ringmaster/issues/77), `apps/api/services/sign-in-device.ts`).
The cookie works only with the password it was earned with: a password reset or change ends every
older cookie of that login. Each device also has its own lock, with the policy of the lock per name,
so a stolen cookie gets no more guesses than a name does. A browser without a working cookie, after
180 days, after a new password or in a new browser, signs in as any visitor does.

The shared Traefik is the one every Seed development stack on this machine uses. It runs from the
directory above, with `PROXY_HTTPS_HOST_PORT=127.0.0.1:443` and `PROXY_HTTP_HOST_PORT=127.0.0.1:80`,
so it answers on loopback only. **It must stay on loopback**: on `0.0.0.0` anyone on the same
network as this machine (home, a café's Wi-Fi, the VPN) reaches both hosts directly, without
Pangolin in between. Check it:

```sh
sudo ss -ltnp | grep -E ':(80|443) '   # every line must show 127.0.0.1
```

While it is stopped, both hosts answer with an error and Gatus alerts. Start it again here, never
from a worktree that may be deleted:

```sh
cd /home/spy4x/apps/issuemill && deno task proxy:start
```

## Deploy again

From a checkout of `main`, with the age key in place, copy the private repository's current file to
`infra/envs/.env.prod.age` first ([The env file](#the-env-file)). Without it `env:decrypt` writes
nothing and the deploy sends whatever old `.env.prod` is there.

```sh
deno task env:decrypt
deno task deploy
```

The deploy reaches this machine over SSH as `spy4x@localhost`, builds and migrates in
`/home/spy4x/apps/issuemill.next`, then copies that folder over the directory above and runs
`deno task compose up -d` there ([What a deploy does](deploy-updates.md#what-a-deploy-does)). The
engine's timers load their code from the directory above, so a failed build or migration changes
nothing for them.

This machine runs Fedora with SELinux on, and the web push key the deploy makes
(`infra/configs/vapid.json`) gets a label containers may not read, so the API stops at start with
"Permission denied" on `./vapid.json`. After a deploy that made the key (the first, or one after it
was deleted), give it the container label and restart the API and the worker:

```sh
cd /home/spy4x/apps/issuemill &&
  chcon -t container_file_t infra/configs/vapid.json &&
  docker restart ringmaster-api ringmaster-worker
```

### Upgrade Postgres

A merge that raises the Postgres major version makes every deploy stop at "Starting the app" until
`deno task db:upgrade` has run in `/home/spy4x/apps/issuemill`. The engine update runs it by itself,
once, and then deploys again; if it fails, it sends an urgent push
([The engine update](homelab-engine-jobs.md#the-engine-update)). A person, or a session in a shell
outside the engine's runs, can still run it by hand, never a lead run. The script holds the engine
while it runs: [Moving a server to a new Postgres major version](postgres-upgrade.md).

### After a merge that adds a migration

A merge to `main` reaches this instance through the engine update's next pass, within about an
hour once its checks are green, or at once by hand
([The engine update](homelab-engine-jobs.md#the-engine-update)).
Until that deploy, or while the update skips a commit, the database stays behind `main`.
Two pull requests can land their migrations in either order, so the newest name alone can match
while an older one is still pending. From a checkout of `main`, list every migration file the
database has no row for, named as the runner records it (without `.sql` and `.no_transaction`):

```sh
comm -23 \
  <(ls libs/server/db/migrations | sed -n 's/\(\.no_transaction\)\{0,1\}\.sql$//p' | LC_ALL=C sort) \
  <(docker exec ringmaster-db sh -c \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT name FROM migrations"' | LC_ALL=C sort)
```

When it prints any name, [deploy again](#deploy-again). Compose's `migrate` service applies the
pending migrations before the API and the worker start. Do not apply them alone: the engine mirror
that fills the new columns ships with the deploy, so a migrated database with the old code leaves
them empty.

The deploy's last step reloads the engine's systemd units, links new ones, and restarts the
[dispatcher](homelab-engine-jobs.md#the-engine-dispatcher) and the
[chat starter](homelab-engine-jobs.md#the-chat-starter) when each runs, so they load the new code.
It also starts either one that is enabled and had failed, and leaves a stopped one stopped: start
that one yourself. A new timer is linked but not started: enable it with
`systemctl --user enable --now <timer>`. The deploy sends one notice push naming the new timers that
are not enabled.

## Monitoring

This instance has no stores or alerts of its own: it uses the machine's shared stack, rostok's
`victoria-metrics` ([Shared stack on the same host](stack.md#shared-stack-on-the-same-host)). A
deploy starts the collectors (vmagent, Vector, its socket proxy and the Postgres exporter), and it
fails if the network `victoria-metrics_metrics` is missing.

- **Metrics:** the host's VictoriaMetrics, `project="ringmaster"`, kept 14 days.
- **Logs:** the host's VictoriaLogs, `project:ringmaster`, kept 14 days. The host's promtail stores
  them; Vector sends none.
- **Grafana:** `127.0.0.1:3000` on this machine.
- **Alerts:** the host's `hl-vmalert` evaluates them and `hl-alertmanager` sends them to the owner's
  ntfy. The rules are `servers/mini/configs/victoria-metrics/alerts/seed-projects.yml` in the
  `homelab` repository, a copy of Seed's rules: a rule changed in this repository does nothing live
  until it is copied there. Of these rules only `ApiErrors` has data for this instance: the two disk
  rules need the bundled stack, and `BackupMissing` needs the `backup` profile. The host's own
  `HostDiskSpaceLow` (under 10% free) watches the disk that holds this instance's data.

Check each part:

```sh
# Metrics: the API's request counter.
docker exec hl-victoria-metrics wget -qO- \
  'http://127.0.0.1:8428/api/v1/query?query=api_requests_total{project="ringmaster"}'
# Alerts: ApiErrors is among the rules.
curl -s http://127.0.0.1:8880/api/v1/rules
# Logs: one line of this project's log.
curl -s http://127.0.0.1:9428/select/logsql/query \
  --data-urlencode 'query=project:ringmaster' --data-urlencode 'limit=1'
```

## Backups

Seed's `backup` profile ([Backups](backups.md)) stays off here: it needs an S3 bucket away from the
server, and there is none. Instead the homelab's nightly backup on this machine (rostok's runner,
19:00 local, from root's crontab) saves the database (`.volumes/postgres<version>`, the one in use),
the file store (`.volumes/garage`) and the web push keys (`infra/configs/vapid.json`) into the
restic repository `/home/spy4x/sync/backups/ringmaster-next`, which Syncthing copies to the other
machines. It stops `ringmaster-db` and `ringmaster-garage` for about 20 seconds; the API and the
worker reconnect. The env file is not in it: it is kept [encrypted elsewhere](#the-env-file).

Two things report trouble, both to the owner's ntfy topic for backups:

- **A backup that failed**: the runner itself, right after its run.
- **A backup that did not run**: `backup-watch`, a user timer on this machine at 19:30. It writes
  the time of the last successful backup into the `backup_status` table, which the admin's System
  page shows, and pushes when that time is more than 48 hours old. When it cannot read the runner's
  log or the database, it pushes that it could not tell. Its log:
  `journalctl --user -u backup-watch`.

The config, the watch and the restore steps are in the `homelab` repository:
`servers/mini/configs/backup/ringmaster-next.backup.ts`,
`servers/mini/configs/backup/backup-watch.ts` and `docs/servers/mini.md`, "Restore". Restore by
hand, as written there, not with rostok's `restore.ts`, which does not work for this stack
(spy4x/rostok#578). List the snapshots:

```sh
sudo -n sh -c '. /home/spy4x/rostok/backup/.env && RESTIC_PASSWORD="$BACKUPS_PASSWORD" restic -r /home/spy4x/sync/backups/ringmaster-next snapshots'
```

The steps restore a snapshot of the running Postgres version, and one made before a major upgrade.
Both were rehearsed on 2026-12-25 beside the live stack, on copies; holding the engine and starting
the app again were not part of it.

## The operator

The owner is the only operator. To make one, on this machine:

```sh
cd /home/spy4x/apps/issuemill &&
  deno task compose exec worker deno task operator:create <address>
```

The command makes the account an administrator. Reading the engine's pages needs the operator
role or higher; changing the engine (add a project, answer or undo a "Needs you" row, stop a run,
set a lead limit or a group's daily limit) needs the administrator role, since those steer agent
runs that act with full rights on this machine. An operator or supervisor who tries gets 403
`ENGINE_ADMIN_ONLY` and nothing changes.

Sign-up is closed: `.env.prod` sets `SIGN_UP=invite`, so the API makes no account without an
invitation and guest accounts are off ([Who may sign up](deploy.md#who-may-sign-up)). The command
above still makes the owner's account, since it writes to the database and never asks the API. The
SPA's screens for signing up with an invitation are
[spy4x/seed#913](https://github.com/spy4x/seed/issues/913).

## Next

- [Fill the engine's data on the homelab](homelab-engine-data.md): the engine mirror and the
  transcript import timers.
- [Run the engine's jobs on the homelab](homelab-engine-jobs.md): the dispatcher, the daily report
  and the daily retro.
