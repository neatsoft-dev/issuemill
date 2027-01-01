# Moving a server to a new Postgres major version

The Compose file runs Postgres 19. A server or a development machine that ran this template on an
older Postgres (18, or 16 before that) has to move its data once per major version, with
`deno task db:upgrade`. A machine that starts on Postgres 19 needs nothing from this page.

Who runs it:

- **A product's server** (real people's data) runs the upgrade once, as "The upgrade" below says.
- **The live engine's host** (the server whose engine runs from the app's folder): the engine update
  runs the upgrade once itself when a deploy is refused because an older major's data was never
  moved over (exit 42), then deploys again. A refusal for a rollback, a newer version's finished
  upgrade, or a half-finished directory (exit 1) never starts an upgrade. A person, or a shell
  outside the engine's runs, can still run it by hand. A lead run never does: the script refuses to
  run inside any engine unit other than `issuemill-engine-update.service`, because it would freeze
  itself.
- **The template's live demo** holds nothing that must be kept, so it may be reset instead: delete
  its older data directory and let the demo seed itself again (docs/demo.md).

## Why a deploy alone is not enough

A new major version cannot open an older version's data directory. So every major version gets a
host directory of its own: Postgres 19 uses `.volumes/postgres19`, and older data stays where it
was, untouched (`.volumes/postgres18`, or `.volumes/postgres` for Postgres 16).

Left like that, the first deploy would start an empty Postgres 19, run the migrations on it and
serve an app with no users. `deno task compose` therefore refuses every command that can start the
database (`up`, `start`, `restart`, `run`, `create`, `scale`, `watch`) while an older directory
exists and no upgrade from it has finished:

```text
Refusing to start: ./.volumes/postgres18 holds a Postgres 18 database, and
Postgres 19 keeps its data in ./.volumes/postgres19. Starting now would serve an empty
database. Nothing was changed.
```

When several older directories exist, the newest one is the source. A server that went from 16 to
18 still has `.volumes/postgres` beside `.volumes/postgres18`; the 16 directory is what the move
before left behind, and it never counts once 18 is there. A server still on 16 has only
`.volumes/postgres`, and moves straight to 19.

**What you see when you deploy without upgrading:** `deno task deploy` skips the migrations, puts
the new files live and then fails at "Starting the app" with that message. The containers that were
running keep running: the
old Postgres, the old API and the old worker still serve the app. Nothing is lost and nothing is
empty; the deploy is simply not finished until the upgrade has run.

The check lives in `deno task compose` (`infra/scripts/postgres-data.ts`), which is what the
deploy and `deno task dev` run. `docker compose up` typed by hand goes around it and would start
the empty database: do not start this stack that way on a machine that still has an older
directory.

The same check refuses after a rollback, with a message that says "Postgres 18 may have run
again": see
"Rolling back".

It also refuses the other way round, when a version that runs an older Postgres is deployed onto a
server whose upgrade to a newer one finished: the older Postgres would start on its old directory
and serve the data from before the upgrade. A newer directory counts when it holds an
`upgraded-from-…` marker, or cannot be read; one without a marker is a failed upgrade, and one that
was renamed (`postgres20-rolled-back-…`) never counts. `deno task db:upgrade` refuses there too.

A deploy stops at "Migrating the database" for each of these two refusals: the server keeps its old
files and its running containers.

```text
Refusing to start: Postgres 20's upgrade finished here
(./.volumes/postgres20 holds its marker, or cannot be read to prove it does not), and
this version runs Postgres 19. Starting it would serve
the data from before the upgrade. Nothing was changed.
```

The check is part of the version that is deployed. A commit older than the one that added it, which
includes every version that runs Postgres 18 or older, has no such check: deployed onto an upgraded
server, it starts the old Postgres. Never deploy one except to roll back on purpose.

## The upgrade

It needs free disk space for one plain-text dump and one new data directory, each about the size
of the database. The app is down from the moment the API and the worker stop until they are back.
On the engine's host the engine also stands still from a little before that until the run ends,
and the script waits up to 15 minutes for the engine's running jobs, then up to 15 more for runs
that are just starting or ending, before it stops the app.
In the 16 to 18 rehearsal (87 MB, 110,562 rows in 40 tables) that was 31 seconds; a dump and a
restore grow with the data, so expect roughly proportionally more.

Run step 2 inside `tmux` or `screen`, so a lost SSH connection does not interrupt it. Do not run
`deno task compose down` before it: the script dumps from the running old Postgres container. Do not
run `deno task db:upgrade` while a backup is running either: `infra/backup/backup.sh` writes
`backup_status` when it finishes, which can change row counts during the copy. When the `backup`
profile is on, check `deno task compose logs --tail 20 backup` first and wait for it to finish.

If the server's `infra/envs/.env` sets a `DB_MEM_LIMIT` larger than the example's 2048 MB, set the
five `DB_SHARED_BUFFERS`-style variables listed under it in `infra/envs/.env.example` before step
1, or Postgres starts with 512 MB of shared buffers whatever the limit.

1. On your machine, deploy this version. It stops at "Starting the app" as described above, with
   the new files on the server and the old containers still running.

   ```bash
   deno task deploy
   ```

2. On the server, in the app's directory (`PATH_ON_SERVER`), run the upgrade.

   ```bash
   deno task db:upgrade
   ```

   Use the actual app directory as `PATH_ON_SERVER`. A symlink to it gives the deploy and upgrade
   different locks. The task takes both server locks before reading the app configuration.
   If either is busy, the upgrade exits without touching the database. Wait for the deployment
   or upgrade to finish, check that the intended version is still in place, then repeat step 2.
   If locking still fails, check `flock` and write access to the app's parent directory.
   Leave the lock files in place. A deployment waits up to 30 minutes for the upgrade, including
   any automatic recovery. If it times out, check the upgrade result before retrying the deploy.

3. Check it: the database answers as 19, every container is up, and you can sign in.

   ```bash
   deno task compose ps
   docker exec <PROJECT>-db psql -U <DB_USER> -d <DB_NAME> -Atc 'show server_version'
   ```

What the script does, in order (`infra/scripts/db-upgrade.ts`). Before step 1 it checks that the
running database answers as the version of the source directory; a different version would dump
some other data, so it stops with "Nothing was changed". Only one upgrade runs at a time: a second
one refuses with "Nothing was changed". The lock is `.db-upgrade/lock`, which the system drops when
the script ends or is killed, so there is never a stale lock to remove; do not delete the file while
an upgrade runs.

1. Fetches the Postgres 19 image and builds the others while everything still runs. If the image
   cannot be fetched, it stops here and nothing was changed.
2. On the engine's host, holds what writes to the database outside Compose
   (`infra/scripts/engine-writers.ts`): it stops the engine's active timers, then the dispatcher and
   the chat starter (the dispatcher may take 25 minutes to finish its work), waits up to 15 minutes
   for the timers' jobs to end (one may be a deploy, so none is stopped), then freezes each run with
   `systemctl --user freeze`. A run that is just starting or ending is waited for, up to 15 minutes
   more. If any of this fails, or takes too long, the hold is undone and the run ends with "Nothing
   was changed". The host is the engine's when the linked `issuemill-engine-dispatcher.service` is
   the one in the app's folder, the rule `deploy-units.sh` uses; elsewhere this step does nothing.
   The hold does not cover commands typed by hand: start no run and change no engine setting until
   the script ends, or the row counts may differ and fail the upgrade.
3. Stops the API and the worker.
4. Counts the rows of every table in every database and dumps the whole server with `pg_dumpall`
   into `.db-upgrade/before-postgres-19-<time>.sql`, readable by you only. Both wait at most 30
   seconds for a table lock, so another session holding one fails the upgrade cleanly instead of
   hanging. If the count or the dump fails, or the dump is cut short, it starts the API and the
   worker again and stops: nothing else was changed. What the failed dump wrote stays beside it as
   `….sql.partial`; it is not a backup and can be deleted.
5. Stops the old Postgres and starts Postgres 19 on the new, empty `.volumes/postgres19`, and
   checks that it answers as 19. On a server whose project network was made from an older
   definition (one last deployed before the fixed subnet was removed), Compose has to recreate
   that network and cannot while any container runs on it, so the script removes every container
   of the project first: the SPA and the rest are down too from here until step 8, which creates
   them all again.
6. Restores the dump and counts the rows again. A table that is missing or extra, or a count that
   differs, fails the upgrade. So does any restore error other than the two a fresh server always
   gives (its own role and database exist already). The restore rebuilds every index and
   recomputes every stored generated column, so notes search (`notes.search_vector`) finds the
   same notes as before; `infra/backup/restore.test.sh` checks that.
7. Writes a marker naming the source, such as `.volumes/postgres19/upgraded-from-18`. From here on
   `deno task compose` starts the database again.
8. Runs `compose up -d`: the `migrate` service applies the pending migrations, then the API, the
   worker and everything else start.

On the engine's host the script then releases what step 2 held, on success and after any failure or
interruption: it thaws the runs, starts the dispatcher and the chat starter, then the timers. Only
what it stopped or froze is touched, so a timer that was off stays off. A step of the release that
fails is logged with the command to run by hand, and the others still run.

It ends with the number of rows and tables that matched and how long the apps were down. Run a
second time, it finds the marker, says "Already upgraded" and changes nothing.

The hold records the units it stopped or froze in `.db-upgrade/held-writers.json` (mode 0600,
written atomically) as it goes, and removes the file once they are released. If the engine update
is killed while `db:upgrade` runs, its `ExecStopPost=` runs `deno task db:upgrade --release`, which
acquires `.db-upgrade/lock` (skipping if another upgrade is active), validates the unit names,
thaws and starts everything recorded, and removes the file. `--release` takes neither server lock,
so a deploy in progress never leaves those units held.

The script never renames, writes or deletes an older data directory.

## When it fails

- **"Another `deno task db:upgrade` is already running in this folder"**: this run changed nothing.
  Wait for the other one to end.
- **Before Postgres 19 started** (the message ends "Nothing was changed"): the server is as it
  was, on the old Postgres, with the apps running. That includes a 30-second lock timeout during
  row counting or `pg_dumpall`. Fix the cause and run the upgrade again.
- **After Postgres 19 started** (the message says "The upgrade failed"): the database, the API and
  the worker are stopped (on a server whose network had to be recreated, every container of the
  project is removed), and `deno task compose up` is still refused, so the half-filled database
  is never served. If the message says the database could not be stopped, stop the database first
  (`docker stop <PROJECT>-db`). Roll back as below to bring the app back, then find the cause.
- **"The data is on Postgres 19 … but the apps did not start"**: the move is done and marked; a
  migration or an app failed afterwards. Read its log (`deno task compose logs migrate`), fix it
  and run `deno task compose up -d`.
- **"The database answers as Postgres …, but the newest older data directory … holds …"**: the
  running container is not the one the source directory belongs to. Start the old containers as
  below, then run the upgrade again.
- **On the engine's host, "Could not thaw …" or "Could not start …"**: the release could not undo
  that part of the hold. Run the command the line gives.
- **"This shell runs in …, one of the engine's own units"**: run the upgrade from a shell outside
  the engine's runs.
- **"Still running after 15 minutes: …"**: a job of the engine did not end. Nothing was changed; run
  the upgrade again once it has.

### When the run is interrupted

Ctrl-C, or a signal from a closed terminal, is handled like this:

- **Until the dump is whole**, the script stops, starts the API and the worker again and ends with
  "Interrupted … Nothing was changed".
- **Once it says "From here on the run cannot be stopped"**, it carries on to the end, because
  stopping there would leave the server without a database. Ctrl-C in a terminal also reaches the
  command the script is running at that moment; if that command dies, the run ends as "The upgrade
  failed" above.

When the script itself was killed, or the server went down, nothing put the apps back, and the
dump it was writing in `.db-upgrade` is partial although its name ends in `.sql`: delete it.

On the engine's host nothing released the hold either (after a restart of the server no run is
frozen and the enabled units are started again). Undo it by hand once the database is back, as
below: thaw the runs first, then start the dispatcher, the chat starter and the timers.

```bash
systemctl --user thaw 'issuemill-run-*.service'
systemctl --user start issuemill-engine-dispatcher.service issuemill-engine-chat.service
systemctl --user list-unit-files --state=enabled 'issuemill-*.timer'
systemctl --user start <each timer it lists>
```

Find where the run stopped:

```bash
deno task compose ps --all
ls .volumes
```

- **There is no `.volumes/postgres19`**: the old Postgres was never replaced. Either run
  `deno task db:upgrade` again, which does the whole upgrade from the start, or bring the app back
  as it was. `deno task compose start` is refused here, so start the old containers by name;
  starting a container that already runs does nothing.

  ```bash
  docker start <PROJECT>-db <PROJECT>-api <PROJECT>-worker
  ```

  The upgrade also needs that first container: when it answers "The database container does not
  answer", run `docker start <PROJECT>-db` and then the upgrade again.
- **`.volumes/postgres19` is there without an `upgraded-from-…` marker in it**: the script answers
  "an upgrade never finished". Roll back as below, move that directory away, then upgrade again.

## Rolling back

Rolling back is starting the old Postgres on its own directory again, which is what the previous
version's Compose file does. Everything written to Postgres 19 since the upgrade is lost: the old
directory holds the data as it was when the API and the worker stopped.

Use the old Compose file for this database rollback. Pause other deploys first, including CI.
Older scripts may lack the server lock and migration checks. For an application rollback, use
[the guarded rollback](deploy-updates.md#roll-back) instead.

Start from a clean checkout with the current production settings. Keep today's plain
`infra/envs/.env.prod` and restore its encrypted counterpart from the starting commit before
running any task on the rollback branch. Never decrypt the old settings.

```bash
current=$(git rev-parse HEAD)
git switch -c rollback-postgres <last commit that ran the old Postgres>
git restore --source="$current" --staged --worktree -- infra/envs/.env.prod.age
git diff --cached --quiet || git commit -m "fix: keep current production settings"
```

Verify the plain settings still match today's encrypted file and the old Compose file can use
them. Resolve any mismatch before deploying. Keep this branch local.

First, on the server, in the app's directory, stop the app and move the new data directory away. An
older commit that has the check is refused while `.volumes/postgres19` holds its upgrade marker (see
"Why a deploy alone is not enough"). On the engine's host, before this, stop the engine's timers,
dispatcher and chat starter, wait for its jobs to end and freeze its runs with
`systemctl --user freeze 'issuemill-run-*.service'`, or they keep using the app. After the deploy,
undo it as "When the run is interrupted" says.

```bash
deno task compose stop
sudo mv .volumes/postgres19 .volumes/postgres19-rolled-back-$(date +%F)
```

Then, on your machine, deploy the local rollback branch. A deploy from an older commit
replaces every newer file on the server, the Compose file included.

`deno task db:upgrade` run by hand on the engine's host leaves the deploy's hold in place: deploy
once more afterwards, and the engine starts again
([The engine update](homelab-engine-jobs.md#the-engine-update)).

```bash
deno task deploy
git switch -
```

In the 16 to 18 rehearsal the rollback took 9 seconds, and Postgres 16 showed the same 110,562
rows it had before the upgrade.

### Upgrading again after a rollback

With `.volumes/postgres19` moved away as above, upgrading again is the same as the first time:
deploy this version, which stops at "Starting the app", and run `deno task db:upgrade`.

A server can also be rolled back with that directory left in place: by a commit older than the
newer-upgrade check, or by starting the old containers by hand. Then `.volumes/postgres19` still
holds the copy from before the rollback, and its marker. Postgres
creates and removes `postmaster.pid` in its data directory each time it starts and stops, which
moves that directory's modification time. Postgres 18 keeps its data in
`.volumes/postgres18/18/docker` (Compose mounts `.volumes/postgres18` at `/var/lib/postgresql`),
so `deno task compose` sees that this directory changed after the marker was written and refuses
to start Postgres 19 on that older copy:

```text
Refusing to start: Postgres 18 may have run again after the upgrade to Postgres
19 finished (a rollback): ./.volumes/postgres18/18/docker changed after the marker
was written, or cannot be read to prove it did not. If it ran, ./.volumes/postgres19 misses
everything written since, and starting now would serve that older copy.
Nothing was changed.
```

So deploying this version again stops at "Migrating the database", with the old files and the old
Postgres still serving. On the server, move the stale directory away:

```bash
sudo mv .volumes/postgres19 .volumes/postgres19-rolled-back-$(date +%F)
```

Then deploy this version again. It now stops at "Starting the app" with the new files in place, as
on the first deploy, and `deno task db:upgrade` on the server moves the data.

The check compares two modification times: the data directory of the version the marker names
(`.volumes/postgres18/18/docker` for 18, `.volumes/postgres` itself for 16) and the marker itself.
It also refuses when that data directory is missing or the user running the deploy cannot look it
up, because then nothing proves the old Postgres did not run. If you created or removed a file
directly in that directory by hand after an upgrade and the old Postgres never ran again, the
refusal is a false alarm; `sudo touch` on the marker (such as
`.volumes/postgres19/upgraded-from-18`) clears it.

## Afterwards

The old data directory and the dump stay on the server until you remove them by hand. Keep them
until you trust the new database and a backup of it exists (docs/backups.md). Once the old
directory is gone, rolling back is no longer possible.

```bash
sudo rm -r .volumes/postgres18 .db-upgrade
```

A `.volumes/postgres` left over from the move to 18 can go at the same time.

## On a development machine

`deno task dev` gives the same refusal when an older directory exists. To keep the data, run
`deno task db:upgrade` while the old containers are still running (if they are stopped, start them
from the last commit that ran the old Postgres). To start empty instead, delete the older
directories (`.volumes/postgres18`, `.volumes/postgres`), run `deno task dev` and then
`deno task db:seed`.

## The next major version

Raise `CURRENT_MAJOR` in `infra/scripts/postgres-data.ts`, point the `db` service's volume in
`infra/compose/compose.shared.yml` at the new `.volumes/postgres<major>`, bump every image pin
(`tests/compose-postgres.test.ts` lists them) and update this page's version numbers.
