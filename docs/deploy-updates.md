# Deploy an update

How every deploy after the first works, how to roll back, and the one-time steps for a server
deployed with an older Seed.

**You need** a server deployed once as [Deploy to a server](deploy.md) says.

To deploy every push to `main` from CI instead of by hand, see
[Deploy on every push to main](woodpecker-ci-setup.md#deploy-on-every-push-to-main).

## Deploy

1. Commit or stash your changes. The deploy stops when the working tree has uncommitted changes,
   untracked files included, and lists them.
2. Deploy from your machine:

   ```sh
   deno task deploy
   ```

To deploy another env file than `infra/envs/.env.prod`, name it; it must live under `infra/`:

```sh
deno task deploy infra/envs/.env.staging
```

Use `deno task deploy --force` to rebuild a version that is already live, for example after
changing a setting outside the env file. The usual safety checks still run.

Use `deno task deploy --since <commit>` to deploy only what changed since `<commit>`. The deploy
reuses `infra/scripts/affected.ts` to map changed paths to enabled Compose services.

- When only host files changed (such as engine scripts or systemd units), it skips the changelog,
  image build, migrations, `compose up -d` and image prune, switches the files and reloads the
  engine units.
- When only some images changed, it builds only those services (`compose build <services>`), runs
  migrations only when `api` is affected, and runs an ordinary `compose up -d` so unchanged
  containers stay running with their existing container IDs.
- It runs `deno task changelog` only when the `mpa` profile is on and the website image is built.
- It falls back to a full deploy and prints why whenever `--force`, `--allow-dirty` or
  `--allow-missing-migrations` is given, the live receipt is missing, held or mismatched, `--since`
  does not match the receipt commit or is not an ancestor of `HEAD` (including rollbacks), `.env`
  changed, or any path is unmapped or affects all images.

Two accepted effects: un-rebuilt containers still report the commit they were built from, and the
website changelog updates only when the website image is next built.

To send uncommitted changes anyway, add `--allow-dirty`. The server then runs code that matches no
commit:

```sh
deno task deploy --allow-dirty
```

| Variable         | What it does                                                          | Default |
| ---------------- | --------------------------------------------------------------------- | ------- |
| `SSH_TO_SERVER`  | The SSH destination: `user@host`, or a `Host` alias from your config. | none    |
| `PATH_ON_SERVER` | The app's directory, absolute or relative to the SSH user's home.     | none    |
| `DENO_ON_SERVER` | The command that runs Deno on the server, after `~/.deno/bin`.        | `deno`  |

The deploy stops when one of the first two is empty.

## What a deploy does

- It waits for other deploys to the same directory, including those from CI. Check the
  [server lock requirements](deploy.md) before updating an older server.
- After waiting locally, it checks the checkout and env file again. It returns the exit code
  of the first matching deploy that finished during the wait, even if another deploy ran
  afterward. The env files must match byte for byte and the completed deploy must cover this
  commit or a newer one on `origin/main`. This includes failures.
  Both deploys must use the same home directory and run without `--force`, `--allow-dirty`
  or `--allow-missing-migrations`. A later retry checks the server again.
- It refuses an env file whose `.age` file is newer and holds other values, or cannot be read with
  your key, and names what differs. Run `deno task env:decrypt`, which overwrites the plain files.
- It refuses an env file that does not set `ENV=prod`. It also refuses one where a secret is empty
  or equals the public value of `infra/envs/.env.example`, or is a service's built-in password
  (`GRAFANA_PASS=admin`), and names each. Keep the example file: the check reads it.
- It refuses `MPA_DOMAIN` without the `mpa` profile in `COMPOSE_PROFILES`, since the links the app
  mails would lead nowhere, and the profile without `MPA_DOMAIN`, since the website would not
  start.
- Under the server lock it reports `already live` and stops successfully if the last successful
  deploy matches this commit or Git can prove it is a newer commit on `origin/main`. It checks
  the local and live env files byte for byte against the recorded digest and verifies that the
  same app containers are still running and passing their health checks. An engine hold, an
  inconclusive check, `--allow-dirty` or `--allow-missing-migrations` always leads to a full deploy.
- Before copying it clears the server's private receipt, `<PATH_ON_SERVER>.deploy.live`. A clean
  deploy records the commit, env digest and container identities there after a successful start.
  A failed deploy leaves the next attempt free to repair a partial update.
- It copies your checkout to a staging folder on the server, `<PATH_ON_SERVER>.next`, and the env
  file to `infra/envs/.env` there, readable by the deploy user only.
- It builds the images there and checks the staged migration files against the running database.
  The check runs no pending SQL and starts no dependencies. A first install with no database
  container or data directory skips it. If the database is stopped or unreachable, start it from
  the live release before retrying. A failed build or check leaves the live files and services
  alone.
- It applies pending migrations from the new image. The old API and worker are stopped meanwhile, so
  the app is down for that time. When a migration fails, they start again and the deploy fails.
- It switches: it copies the staging folder over the app's folder. Every file that differs is
  replaced, one edited on the server included, files your checkout no longer has are deleted, and
  the env file is replaced. Other env files, the web push keys and the data are never touched.
- It creates the web push keys (`infra/configs/vapid.json`) on the server when they are missing. It
  never sends yours and never replaces existing ones.
- A changed settings file in `infra/configs/` recreates only the services that mount it, since each
  names the file's hash in a label. The first deploy with these labels recreates all of them once.
- It starts the product first: the database, Valkey, the migrations, the API, the worker and the
  SPA (unless `SPA=false`), and the website and admin app when their profiles are on. Everything
  else, such as monitoring, starts after.
- When the product does not start and one of its services is not up, it tries again every 10
  seconds for 2 minutes: a service that stops once while starting does not fail the deploy. A
  failed migration is not retried.
- When it gives up, it starts the SPA, website and admin app that are not up without waiting for
  the API, so their pages still load. The deploy fails, the monitoring and other services are not
  started, and the error names what is not up.
- Before it reports success, it waits up to 3 minutes until every product service is running and,
  where it has a healthcheck, healthy. Otherwise the deploy fails and names them.
- Once the app is up, it removes the images older builds left untagged (`image prune --force`,
  with the engine `CONTAINER_PROVIDER` names), so they do not fill the disk. On Docker only images
  Compose built are removed, never one pulled by digest, such as those CI uses on the same host.
  Images of services whose profile is off stay. A failed prune prints a warning and the deploy
  still succeeds.

- After the start it waits, up to 7 minutes, until the product's health checks stop reporting
  `starting`. A product service that is then `unhealthy` or still `starting` fails the deploy
  (`Not up: api (unhealthy).`), and the containers stay running; `deno task compose logs <service>`
  shows why. Optional services, such as the backup, are never waited for. The same wait runs in
  development after `deno task compose up -d`.

When a monitoring container cannot start, the product already runs the new version. The deploy
still fails, and its last lines name the services that are not up, leaving out those still starting.
With `podman-compose`, see the [Deploy reference](deploy-reference.md).

### When a deploy fails

- **Before "Switching to the new files":** the app's folder is as it was and the old version runs.
  Do not run `deno task compose up` on the server then: the images can already be the new ones, and
  it would start them with the old Compose files. Fix the cause and deploy again.
- **After the migrations passed:** the old API and worker stay stopped, because the old code must
  not run on the new database. The app is down until a deploy succeeds.
- **Killed with SIGKILL, or by a power cut, during the migration:** the old API and worker stay
  stopped too. Deploy again, or start them with `docker start <PROJECT>-api <PROJECT>-worker`.
- **On a server that runs the engine:** a deploy holds the engine, and the hold stays when the code
  and the database were left apart, so nothing starts until a deploy succeeds
  ([The engine update](homelab-engine-jobs.md#the-engine-update)).

The staging folder stays on the server between deploys. It holds a copy of the code and of the env
file, passwords included, with the same mode 600.

A deploy never restarts the proxy. To restart the existing container on the server, run
`docker restart traefik` or `podman restart traefik`.

## Roll back

On a host with [automatic updates](homelab-engine-jobs.md#the-engine-update), first pause them
as the user who runs the timer. Write a short reason in plain text without secrets.
The [daily report](engine-report.md#what-the-report-says) includes it in the stored digest and
the service journal. If the file already exists,
check with whoever placed the hold before changing or releasing it.

```sh
mkdir -p ~/.local/state/issuemill
(set -C && printf '%s\n' 'Investigating a regression' > ~/.local/state/issuemill/update-held)
```

Stop here if writing failed. Even an empty file blocks automatic deploys across restarts.
This is separate from `deploy-held`, which protects the engine during a deploy. If the installed
updater or the rollback version predates `update-held`, record the timer's current settings and
run `systemctl --user disable --now issuemill-engine-update.timer` before rolling back. Leave it
disabled and avoid manual updater starts until the guard is installed again.

A pass that already checked the file can still deploy. Let it finish. Repeat
`systemctl --user show issuemill-engine-update.service -p ActiveState -p Job` until the service
is `inactive` with no queued job. A running oneshot can say `activating`. Investigate any failure
before continuing. Wait for any updater started outside systemd too.

Rolling back code never reverses migrations or Valkey changes. Read traps 10, 11 and 14 in
[the handoff](handoff.md#traps-in-this-codebase) first. Check that the older code can use today's
schema and data, including revoked tokens and queued jobs. If the target newsletter worker reads
only the old delivery array, replace the final deploy command below with the
[newsletter rollback](#newsletter-rollback).

Keep the current deploy and migration tools. An old checkout can predate the guard entirely.
Keep today's plain `infra/envs/.env.prod`. The commands below leave it in place. If it needs
refreshing, decrypt the current [encrypted file](homelab.md#the-env-file) before deploying. Never
decrypt a previous revision's settings for a rollback.
From a clean, guarded revision, make a rollback branch and restore the older application and its
migration files. For example, replace `<commit>` with the target revision:

```sh
git switch -c rollback
git restore --source=<commit> --staged --worktree -- apps libs i18n
git restore --source=HEAD --staged --worktree -- 'apps/**/dockerfile*' libs/server/db/postgres-env.ts
git diff --cached --stat
deno task check
git commit -m "fix: restore the previous application"
deno task deploy
```

Resolve compatibility problems before deploying. Keep the guarded `infra/`, manifest, lockfile
and image builds. If the check lists recorded migrations missing from the target, restore any
accidentally omitted files. Review each intentional omission against the live schema. Only when
the old code is safe with every change, run `deno task deploy --allow-missing-migrations` for
that deploy. The flag allows missing files only. Edited or renamed migrations still fail, and
pending files still run at startup. Prefer a forward fix if compatibility is uncertain.

### Resume automatic updates

Keep the hold until the updater can safely deploy from `main` again. A manual rollback does
not change the updater's recorded commit. If it already records the version you want, deploy
that version by hand first. To release your hold, run `unlink ~/.local/state/issuemill/update-held`.
If you disabled the timer, [link it again](homelab-engine-jobs.md#the-engine-update) and restore
its previous settings. The next pass applies the usual checks.

### Newsletter rollback

The guarded rollback normally keeps a version of `@spy4x/server` that reads both
`subscriber_sends.recipients` and `subscriber_send_recipients`. Skip this step if the target
worker reads both, or the database has never had the table. Before starting an array-only
worker (for example, 1.160.0) against a database with that table, copy the delivery marks
or a retry can mail the same person twice.

1. Pause automatic deploys and restarts on all hosts. Block new sends, let active deliveries
   finish recording their marks, then stop every sender sharing the database. Verify all
   workers are down. Keep them down and exclude other deploys through the transfer.
2. From the rollback branch on your machine, use the exact `SSH_TO_SERVER` and `PROJECT` from
   the target deploy settings. For Docker, run this **instead of** `deno task deploy`:

   ```sh
   SSH_TO_SERVER=deploy@192.0.2.10 PROJECT=example sh infra/scripts/rollback-newsletter.sh
   ```

   Pass the same deploy arguments after the script name, including any alternate env file.
   The script merges marks per list and issue in one statement, keeps the table for upgrades
   and deploys only on success. If the transfer fails or disconnects, leave senders stopped,
   fix the cause and repeat the command. Repeating it keeps each mark once.
3. Verify the deployed worker before restoring automatic deploys and restarts. Repeat the
   transfer if a newer sender ran again before the rollback.

## A server deployed with an older Seed

Do these once, before or right after its next deploy.

1. A server that runs Podman: set `CONTAINER_PROVIDER=podman` in its env file. Without it the
   deploy runs Docker, fails at "Building the app", and the old containers stay up.
2. To stop serving the dashboard at `proxy.<DOMAIN>`, recreate the proxy on the server.
   A restart keeps the old configuration. Run this only from the project root that started
   Traefik, after updating its proxy file. Another project uses a different certificate folder.

   ```sh
   deno task proxy:stop && deno task proxy:start
   ```

3. When the deploy stops at "Starting the app" naming a port, something else on the server holds
   it. Set the variable it names, such as `GRAFANA_HOST_PORT`, to a free `127.0.0.1:<port>` and
   deploy again. The API and the worker are down until then ("When a deploy fails" above).
4. A server that ran an older Postgres major version stops at "Starting the app" too, and keeps
   serving. Move the data with `deno task db:upgrade` on the server, as
   [the Postgres upgrade guide](postgres-upgrade.md) says.
5. An env file keeps its own `WORKER_MEM_LIMIT`, `256M` in an older one. The worker still starts,
   but a phone photo can need more than that, and it is refused after two runs. Set
   `WORKER_MEM_LIMIT=1G`, or `512M` on a small server, and deploy again:
   [Memory](file-uploads.md#memory) says what each value fits.

That first deploy also recreates the project's network, so it removes and recreates every container
of the project, the database included. Expect a short outage of everything, not the usual restart
of the app. Data is kept: it lives in `.volumes`.

The base image is now named `<PROJECT>/deno-base`. Remove the old one when you like:

```sh
docker image rm app/deno-base:<version>
```

## Next

- [HTTPS certificates](certificates.md)
- [Publish a release](releases.md)
- [Backups](backups.md)
