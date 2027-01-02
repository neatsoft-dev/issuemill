# Every task

Every `deno task` of the repository root, what it does, and where it is explained. The tasks
themselves are in [`deno.jsonc`](../deno.jsonc).

To run the stack for the first time, follow [Run the local stack](local-stack.md).

## What a new machine needs

- **`deno task check`** needs the Deno version of `Dockerfile.base`, Git, `rsync` and the
  `en_US.UTF-8` locale. Another Deno can format differently and fail `fmt:check`. Two image tests
  also need `vips` with its AVIF encoder. Without them the check skips both tests and prints a line
  that starts with `Skipped:`; CI runs them always. On Debian or Ubuntu:

  ```sh
  sudo apt-get install rsync locales libvips-tools libheif-plugin-aomenc
  sudo localedef -i en_US -f UTF-8 en_US.UTF-8
  ```

- **`deno task e2e:local`** needs a container tool, a Chromium and a name that resolves:
  [Run the browser tests](browser-tests.md) lists them.

## Tasks

| Task                         | What it does                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| **Set up and run**           |                                                                                                 |
| `init`                       | Once after cloning: the env file with generated secrets, and the web push keys                  |
| `link`                       | Installs a ts-libs or preact-components commit in this workspace                               |
| `unlink`                     | Removes the links and installs the released library versions                                   |
| `seed:sync`                  | [Sync a product with Seed](products.md#take-seeds-changes), or just list conflicts with `--preview` |
| `dev`                        | Creates missing web push keys, starts Traefik unless one runs, then builds and starts the whole development stack |
| `compose`                    | Runs Compose for the project. Refuses a start when a host port it needs is taken               |
| `proxy:network`              | Creates the shared `proxy` network when it is missing                                           |
| `proxy:start`                | Starts Traefik on its own, with the engine `CONTAINER_PROVIDER` names                           |
| `proxy:stop`                 | Stops Traefik                                                                                   |
| `vapid-key:create`           | Writes new web push keys to `infra/configs/vapid.json`                                          |
| **Database**                 |                                                                                                 |
| `db:migrate`                 | Applies the SQL migrations in `libs/server/db/migrations`                                       |
| `db:schema`                  | Prints the schema, or one table, view or function, without a database ([guide](aggregates.md#reading-the-schema)) |
| `db:seed`                    | Adds the demo data and the development administrator                                           |
| `db:reset`                   | Drops, migrates and seeds a development database (`ENV=dev` only)                               |
| `db:upgrade`                 | Once per server and major version: moves the data to the current Postgres ([guide](postgres-upgrade.md)) |
| **Issuemill engine** | |
| `engine:settings` | Prints settings or changes them as the owner, including account groups ([guide](homelab-engine-jobs.md#read-and-change-the-settings)) |
| `engine:mirror`              | One pass of the engine mirror from the old SQLite file ([guide](engine-mirror.md))              |
| `engine:import`              | One pass of the transcript import from `~/.claude/projects` ([guide](engine-import.md))         |
| `engine:run`                 | Starts, waits for, stops and reports the engine's runs ([guide](engine-runs.md))                |
| `engine:push`                | One push to the engine's ntfy topic, the owner's real topic only where `ENGINE_PUSHES_LIVE=true` ([guide](engine-pushes.md)) |
| `engine:ask`                 | One ask of the new engine, what waits on the owner; a new decision pushes once ([guide](engine-asks.md)) |
| `engine:lesson`              | Records or closes a lesson of the new engine ([guide](engine-lessons.md#enginelesson)) |
| `engine:issue`               | Creates, comments on or closes an issue in the owner's `issuemill` repository after scanning its title and body ([guide](engine-lessons.md#engineissue)) |
| `engine:agent-run`           | What a lead calls `agent-run`: `note`, `link`, `done`, `push` and `lesson` ([guide](engine-runs.md#inside-a-run)) |
| `engine:land`                | Lands a reviewed branch onto a project's `trunk` branch as one squashed commit with `Issuemill-*` trailers ([guide](queue-trunk.md)) |
| `engine:facts`               | Runs a PR's Facts commands from the lead's local file at its head and rewrites its body's Facts block, refusing an unbacked or stale claim ([guide](engine-runs.md#facts)) |
| `engine:experiment` | Scans one experiment log entry with gitleaks and lands it by pull request in the memory repository ([guide](engine-lessons.md#engineexperiment)) |
| `engine:review` | Runs the daily product review for enabled projects using their signals and review briefs ([guide](engine-review.md)) |
| `engine:docs` | Runs one pass of the nightly docs check, which corrects the documentation and comments of merged pull requests ([guide](engine-docs.md)) |
| `engine:direction-review` | Starts weekly reviews of direction files to file issues for gaps in the projects they name ([guide](engine-direction-review.md)) |
| `engine:chat` | Starts runs to answer pending questions, up to two at once. Use `--once` for one pass ([guide](homelab-engine-jobs.md#the-chat-starter)) |
| `engine:retro`               | The daily retro: expires lessons, then starts one read-only retro run unless a stop holds ([guide](engine-lessons.md#engineretro)) |
| `engine:retro-sql` | The retro run's one read: a single query as the read-only role `engine_retro`, refusing a second argument or a backslash ([guide](engine-lessons.md#the-retros-database-access)) |
| `engine:tick`                | One tick: builds the queue, records its decisions, starts nothing ([guide](engine-queue.md)) |
| `engine:dispatch`            | Runs until stopped: a tick as soon as a lead slot frees, then a lead run for each project off shadow mode, refusing every start while the old engine's unit is active ([guide](queue-dispatch.md#when-a-pass-runs)) |
| `engine:report`              | The daily report of the window, from both engines' tables; `--store` stores it with no AI summary and upserts group-scoped `daily_digests` calendar-day records; `--date` regenerates one date; it pushes nothing ([guide](engine-report.md)) |
| `engine:weekly`              | Builds and stores the previous week's shipped summary and low-priority ideas list, and sends one idempotent ntfy notice; `--dry-run` stores and pushes nothing, `--no-push` stores without pushing ([guide](weekly-message.md)) |
| `engine:compare`             | Compares every dashboard view, or with `--tables` every transcript table, between the old SQLite file and Postgres ([guide](engine-mirror-views.md#compare-the-views)) |
| `engine:update` | Deploys a newer green commit on `origin/main` from the update's own clean clone ([guide](homelab-engine-jobs.md#the-engine-update)) |
| `errors:setup`               | With the `errors` profile: makes GlitchTip's projects and fills the two DSNs ([guide](stack.md#error-tracking)) |
| **Checks and tests**         |                                                                                                 |
| `check`                      | `check:all` in a slot of `heavy.sh` (below the table)                                           |
| `check:all`                  | Lint, format check, type check, the focused-test and clock-bound checks and unit tests          |
| `fix`                        | Fixes lint findings and formats every file                                                      |
| `fix-n-check`                | `fix`, then `check`                                                                             |
| `lint:check`, `lint:fix`     | Lint, or lint and fix                                                                           |
| `fmt:check`, `fmt:fix`       | Check the format, or format                                                                     |
| `audit` | Fails on a known advisory in a locked npm package |
| `ts:check`                   | Type check                                                                                      |
| `only:check`                 | Fails on a focused test (`.only`) in a tracked test file, naming its file and line              |
| `clock:check`                | Fails on a new upper bound on a duration measured from the clock in a test (below the table)    |
| `guards`                     | The fast repo-wide guards: `only:check`, `clock:check`, `tests/*.test.ts`, and the translation, page, guide and lead-brief checks; run after merging `main`, before review |
| `test:affected`              | Local preview of unit tests that import the changed files (below the table)                      |
| `affected`                   | Prints which deployed parts changed since `--base <commit>` (below the table)                   |
| `test`                       | Unit tests, in parallel; one file or folder too (below the table)                               |
| `test:runtime`               | Unit tests without type checking, paired with `ts:check` in `check:all`                         |
| `guards`                     | Fast checks that read the whole repository; run after the last merge of `main`, before review   |
| `test:integration`           | Integration tests against your Postgres and Valkey; one file too (below the table)              |
| `test:engine-systemd`        | Host only: proves engine runs on the real systemd user manager ([guide](engine-runs.md))        |
| `test:integration:throwaway` | The same, against a Postgres and Valkey of their own, removed when it ends                      |
| `test:backup`                | Backs a database up and restores it, in containers of its own                                   |
| `test:files`                 | The file store against a Garage container of its own                                            |
| `test:runtimes`              | The API, the worker and the website on Deno, Node and Bun, against a running Postgres and Valkey ([policy](runtime-policy.md)) |
| `e2e`                        | Browser tests against the stack `dev` started ([guide](browser-tests.md))                       |
| `e2e:local`                  | The same browser tests against a stack of their own; `e2e/limits.e2e.ts` runs that spec only, `e2e/mpa/site.mpa.ts` a website spec ([busy machine](#one-spec-on-a-busy-machine)) |
| `screens`                    | Screenshots of one route in two languages, two themes and three widths, signed in as nobody, a user, an operator or an administrator with `--as`, or a page that needs data first with `--setup <name>`; `--once` saves one, `--with <spec>` runs a spec on the same stack ([guide](browser-tests.md#look-at-a-screen)) |
| `e2e:browser`                | Installs the Chromium of the pinned Playwright; stops a stalled download after ten minutes      |
| `e2e:report`                 | Opens the report of the last browser test run                                                   |
| `load`, `load:group`         | Load tests against the local stack ([capacity](capacity.md))                                    |
| `hooks:install`              | Turns on `.githooks/pre-push` in every worktree: it refuses a push that fails its check         |
| **Apps**                     |                                                                                                 |
| `build`                      | Builds the SPA for production                                                                   |
| `api:dev`, `api:prod`        | Starts the API, with or without reloading on change. Compose runs them                          |
| `server:build`               | Bundles the API, the worker, the migration and the healthcheck into `dist/server`               |
| `api:node`, `api:bun`        | Runs the API on Node or Bun, from that bundle                                                   |
| `worker:node`, `worker:bun`  | Runs the worker on Node or Bun, from that bundle                                                |
| `mpa:node`, `mpa:bun` | Builds and serves the public website on Node or Bun |
| `spa:dev`, `spa:build`       | Starts or builds the SPA                                                                        |
| `admin:dev`, `admin:build`   | Starts or builds the admin app                                                                  |
| `mpa:dev`, `mpa:build`       | Starts or builds the public website                                                             |
| `mpa:start`, `mpa:check`     | Serves the built website, or checks it                                                          |
| `mpa:node`, `mpa:bun`        | Builds the website and serves it on Node or Bun                                                 |
| `changelog`                  | Reads the git history into `apps/mpa/changelog.json` for `/changelog`                           |
| `website:numbers`            | Rewrites `apps/mpa/numbers.json`, the website's counts of runs, merged PRs and their cost, read only ([guide](website-numbers.md)) |
| `website:numbers-issue`      | Opens this week's issue to refresh those numbers, or updates the open one ([guide](website-numbers.md#the-weekly-issue)) |
| `lighthouse`                 | Measures the built website against its Lighthouse budget                                        |
| `android:build`              | Builds the Android app's debug APK ([guide](android.md))                                       |
| `ios:build`                  | Builds the iOS app for the simulator, on macOS with Xcode ([guide](ios.md))                     |
| **Operate**                  |                                                                                                 |
| `deploy`                     | Copies the production files to the server and starts them ([deploy](deploy.md))                 |
| `deploy:migrate`             | A step of `deploy`, on the server: applies migrations before the new files go live             |
| `user:role`                  | Gives a person a role by their address ([apps](apps.md#the-admin-app))                          |
| `operator:create`            | Creates an administrator without mail ([access](operator-access.md#the-first-operator))         |
| `blog:social` | Prints a Seed post's LinkedIn, Telegram and X copy by slug |
| `signals`                    | Writes the day's scrubbed signals to `.signals/<date>/` ([guide](self-improving.md))            |
| `signals:notify`             | Sends one notice, `--title` and `--body`, through `SIGNALS_NOTIFY` ([guide](self-improving.md#tell-the-owner)) |
| `linkedin:sign-in` | Signs in to LinkedIn and prints the env lines the worker posts with ([blog](blog.md#linkedin)) |
| `youtube:sign-in` | Signs in to YouTube and prints the env lines the video upload will need ([blog](blog.md#youtube)) |
| `subscribers:send`           | Queues an issue for a mailing list, in the worker container ([below](#mailing-list-issues))     |
| `env:encrypt`, `env:decrypt` | Encrypts or decrypts the env files ([below](#env-files))                                        |
| `env:status`, `env:keygen`   | Lists the env files and whether a key is present, or makes a new key                            |
| `bench:mixed-load`           | Measures agent jobs per hour and desktop latency per CPU setting ([results](mixed-load.md))      |
| **Other**                    |                                                                                                 |
| `approval:css`               | Rebuilds the styles of the page that approves an app, after its markup or the theme changes     |
| `i18n:pending`               | Lists pending translations by language; `--strict` exits 1 when any remain ([i18n](../i18n/TRANSLATING.md)) |
| `i18n:stamp`                 | Records which English each translation was made from ([i18n](../i18n/TRANSLATING.md))           |
| `video:admin`                | Records the website's admin panel video from a local stack                                      |
| `demo-video`                 | Records the home page's demo video into `media/demo`                                            |
| `demo-video:how-it-works`    | Records the `/how-it-works` video into `media/how-it-works`                                     |
| `demo-video:reviewer`        | Records the `/how-it-works/reviewer` video into `media/reviewer`                                |
| `demo-video:needs-you`       | Records the `/how-it-works/needs-you` video into `media/needs-you`                              |
| `demo-video:limits`          | Records the `/how-it-works/limits` video into `media/limits`                                    |
| `demo-video:security`        | Records the `/security` video into `media/security`                                             |
| `demo-video:digest`          | Records the `/how-it-works/digest` video into `media/digest`                                    |
| `demo-video:queue`           | Records the `/how-it-works/queue` video into `media/queue`                                      |
| `video:cut`                  | Cuts a talking-head recording into a long cut, one Short and drafts ([guide](video.md))         |
| `video:test`                 | Runs `video:cut` end to end on a generated clip; needs ffmpeg ([guide](video.md))               |
| `video:send`                 | Sends a `video:cut` folder to a blog post as a draft ([guide](video.md))                        |
| `blog:cover`                 | Makes the SVG cover of one of Seed's own posts with an AI command-line tool ([guide](../libs/server/blog/seed-posts/README.md)) |
| `blog:social`                | Prints the LinkedIn, Telegram and X texts of one of Seed's own posts ([guide](../libs/server/blog/seed-posts/README.md)) |
| `deps:check`, `deps:update`  | Lists outdated dependencies, or updates them one by one                                         |
| `agent-bench`                | Runs a standard task with a fresh agent and records its cost ([bench](../bench/README.md))       |

`init` generates these secrets (`SECRETS` in `infra/scripts/init.ts`): `KV_PASSWORD`,
`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `GARAGE_RPC_SECRET`, `GRAFANA_PASS`,
`AUTH_COOKIE_SECRET`, `AUTH_PEPPER`, `SEED_PASSWORD`, `GLITCHTIP_DB_PASS`, `GLITCHTIP_SECRET_KEY`
and `GLITCHTIP_ADMIN_PASSWORD`.

`check`, `guards`, `e2e`, `e2e:local`, `screens`, `lighthouse` and `test:integration:throwaway`
without paths run through `infra/scripts/heavy.sh`. On a machine with the owner's dotfiles tools,
it waits for a slot of their `heavy.sh`, so parallel sessions cannot overload the machine;
`HEAVY_SH` names another limiter. Elsewhere, CI included, the command runs plainly. A call inside a
slot, such as the pre-push hook under `ship.sh`, runs at once, and a limiter that finds no slot in
time exits 75.

The video recorders, `video:admin` and `demo-video`, take a slot the same way.

`deno.lock` is frozen (`lock.frozen` in `deno.jsonc`), so no command rewrites it unasked. A command
that needs a package the lock lacks fails with "The lockfile is out of date". So does every
`deno task` once a manifest change makes the lock out of date, such as a new package or version. To
change the lock on purpose, run `deno task deps:update`, or `deno install --frozen=false` after
editing a manifest by hand, and commit `deno.lock`.

`deno task test` prints the failures and one summary line. Give it files or folders to run only
those, with their permissions and all their output: `deno task test apps/api/routes/auth.test.ts
--filter 429` (or `--filter=429`). `deno test` matches a filter against top-level test names only:
an `it` inside a `describe` is a step and never matches, and a file with a top-level `beforeAll` or
`afterAll` has one top-level test, `global`. To run one such test, mark it `it.only` for the run and
remove the `.only` before you commit: in a file with a top-level hook the run still passes, so a
forgotten one would silently cut the file to that test. `deno task check` enforces it: its
`only:check` step fails on `it.only(`, `describe.only(` or `test.only(` (which covers
`Deno.test.only(` and `test.describe.only(`) and on `only: true` in a tracked test file. Its
`clock:check` step fails on a new upper bound on a duration measured from the real clock, such as
`expect(performance.now() - started).toBeLessThan(1_000)` or `assert(elapsed < 1000)` after
`const elapsed = performance.now() - t0`: on a busy host it fails with no defect in the code, so
count the work (calls, rows, bytes) instead. `infra/scripts/clock-check.allow` holds each file's
older bounds; lower its count when you remove one, and never raise it. A filter
that selects no test fails the task, so a miss never looks like a pass. `--verbose` or `CI=true`
prints the whole output of every run. The test groups and their permissions are in
`infra/scripts/test.ts`. A full run fails at once, naming the file, when a test file is in no
group, so a new test never skips silently. In a pull request's CI, `deno task test` and
`deno task test:integration` run only the test files a change can affect
([woodpecker-ci-setup.md](woodpecker-ci-setup.md)); a local run, without CI's variables,
runs them all.

For quick local feedback, run `deno task test:affected libs/server/engine-queue/rank.ts`.
Name one or more changed files relative to the repository root. Deno follows direct and indirect
imports in every permission group without type-checking. A preview with no matching tests fails.
Missing files, configuration, fixtures and paths outside supported app and library sources trigger
a full unit run. The preview can miss tests that read a file or start a process at runtime.
Run `deno task guards`, format, lint and types before review. CI runs the full check on the pull
request.

`deno task affected --base <commit>` names the deployed parts (`api`, `spa`, `admin`, `mpa`,
`engine`) that the commits since `<commit>` touch, so later steps can skip the others. A path it
does not know, or a base it cannot trust, affects every part. Add a new folder to the table in
[`infra/scripts/affected.ts`](../infra/scripts/affected.ts). The API, SPA, admin and website
Dockerfiles copy only their own inputs, so a new input also needs a `COPY` line there.
`tests/affected-graph.test.ts` names a file that lacks one; list in it any input no import shows.

The same file names the CI steps each part needs (`CI_STEPS`), which the hourly check uses to
start only those, and the files that spare the hidden pages' browser specs (`SHOWN_ONLY`).
`deno task affected --check-scopes`, in CI's `check` step, fails when `AFFECTED_SCOPES` misses a
step or `AFFECTED_TIERS` a [tier](browser-tests.md#tiers).

With `CI=woodpecker` or `CI=true`, `TEST_GROUPS` sets how many unit groups run at once (1 to 6).
`TEST_WORKERS` sets Deno workers per parallel group (1 to 12). Missing or invalid values default
independently to two groups and four workers. Locally, two groups run at once with Deno's usual
worker count.
Serial tests always run alone at the end. In CI's `deno task check`, `deno task test` also starts
the type check, and `ts:check` only says so. The groups marked `heavy` wait until the type check
ends, because together they can need more than the container's 8 GiB. A type check that fails there
lets the tests finish and report first.

The unit and integration tasks give each test group 45 minutes, including when you name files,
except that `deno task test` gives a group whose flags only allow reading files 2 minutes. GNU
`timeout` stops the process group with SIGKILL at the deadline. On Linux the runner also finds
detached workers through an inherited marker in `/proc`, sends SIGTERM and gives them five seconds
before SIGKILL. Workers that clear their environment lose the marker. If the parent already exited
and a worker holds its output open, the runner keeps the parent's exit status.
The clock runs on while the processes are paused (frozen), so a pause counts:
when a timed-out group took over a minute longer than its limit,
the runner says it was probably paused and to run it again. The runner prints the command that timed
out and keeps the last output even in the short failure summary. It also names the tests that Deno
reported running for over a minute and never finished, except where
`deno task test:integration` prints straight to the terminal, which is every run but a pull
request's related one. In the app's test groups each test file has Web
Lock names of its own (`infra/scripts/test-locks.ts`), as a browser of its own would, because in
Deno 2.9.7 a file that ends while it waits for a lock can leave that lock held for good. The
pre-push hook enforces a separate twenty-minute limit per check part. It sends SIGTERM
first and SIGKILL five seconds later if needed. On a machine too busy or CPU-capped for twenty
minutes, such as a headless engine run, `PRE_PUSH_PART_SECONDS=3600 git push` raises that limit;
a value that is not a whole number above 0 keeps twenty minutes.

`deno task test:integration` runs `tests/integration` in sequential groups of up to 50 files.
Each group gets 45 minutes. If a group fails or times out, the runner lists its files, finishes
the remaining groups and exits with the first failure's status. The last line counts passed and
failed groups. This applies with no arguments
or only `--parallel` and `--no-check`. Sharded runs, related runs, explicit paths and other flags
keep one invocation; when `--shard` is set on a related run, the summary prints `(shard <n>/<m>)`
instead of counting skipped files. GitHub Actions pull requests split integration tests across
three parallel jobs (`integration-1` to `integration-3`) with `--shard=1/3` through `--shard=3/3`,
while the hourly Woodpecker suite runs them unsharded. Give it files to run only those:
`deno task test:integration tests/integration/engine-overview.integration.test.ts`. It needs a
Postgres and a Valkey; [handoff.md](handoff.md#running-it) starts throwaway ones. Both tasks pass
`--filter`, `--reporter`, `--junit-path` and `--seed` to `deno test` with the value after them;
any other flag takes its value with `=`, since an argument that does not start with `-` counts as
a file.

A new integration test takes its database from `tests/integration/test-database.ts`:
`createTestDatabase` copies a ready one that already has every migration, which takes a fraction of
the time of running them. `migratedSchema` (`migrated-schema.ts`) wraps it for a file whose cases
share one database and empty it between them. Only a test of a migration itself runs migrations.

`deno task hooks:install` sets `core.hooksPath`, which git keeps in the config every worktree
shares, so run it once. The hook picks one of three checks from the files the push changes against
`origin/main`. If the remote tip is an ancestor with a local full pass and only test files
changed since then, the hook checks those changes instead.

Every check runs on CI's Deno, the version `DENO_VERSION` in `infra/envs/.env.example` pins, since
another version formats some Markdown differently. On a host with another version the hook
downloads the pinned one once into `${XDG_CACHE_HOME:-~/.cache}/deno-pinned/<version>/`, which
every checkout shares, and says so. When that download fails, it says so and checks on the host's
Deno; a red format or lint check may then come from the version difference.

The full check runs when the push sets `FULL_CHECK=1` (`FULL_CHECK=1 git push`), changes `deno.lock`
or any `deno.json` or `deno.jsonc` (except edits to task descriptions alone), changes a path
git quotes, or has no history shared with
`origin/main`. It runs `deno install --frozen` with CI's three attempts, each killed after five
minutes, and then each task `check:all` runs, one after another, in CI's locale
(`en_US.UTF-8`) on the working tree, all in one `heavy.sh` slot when the machine has one (above). It
refuses the push when any fails, so a stale `deno.lock` stops here instead of in CI, and ends its
output with the red tasks and their failure lines, such as a failed test's name. When no `heavy.sh`
slot comes free within `HEAVY_MAX_WAIT`, it refuses the push with exit 75, names no task red, and
asks you to push again later: the check did not run. `deno task check:all` runs those tasks at
once, lets each finish, and ends with `Checks passed!` or a line for each that failed.

The scoped check runs for any other code push, in seconds rather than the full check's minutes. It
runs the same install, then `fmt:check`, `lint:check` and `only:check` on the whole repository,
`deno check` of the changed `.ts` and `.tsx` files, and `deno task test` of each changed test file
and of the `<name>.test.ts` or `<name>.test.tsx` next to each changed source file, deleted or not,
in the same locale and on the working tree, without a `heavy.sh` slot. Test files under
`tests/integration` and `tests/files` are left to their own tasks. A red part refuses the push the
same way. Tests in other files that import a changed one run in CI on the pull request.

The hook and `deno task guards` first check that new migrations sort after the newest one
on the fetched `origin/main`, and prose width in changed and new guides under `docs/`, including
subfolders. Wrap prose at 100 columns. Fetch main before checking migrations.

A push that changes only internal Markdown runs `deno task fmt:check` instead: root `*.md`, any
`README.md`, `docs/**/*.md` and `i18n/*.md`, the Markdown part of `markdown_only` in
`.woodpecker/ci.yml`. Other Markdown, such as a blog post, runs the scoped check because tests or
the engine read it. `deno fmt` leaves out `docs/`, `infra/` except `infra/scripts/`, and `media/`
except each video's `recipe/` folder, so the format check does not cover Markdown there. The hook
skips a branch deletion and a branch with no change against `origin/main`. A tree that already
passed the full check runs only the early checks. The hook records it only if the tree matched the
commit before and after the check, in `pre-push-passed/` inside the git directory, and a later green
full
check deletes records older than 14 days. A green scoped or format check records nothing. CI still
runs `check` on every pull request.

Each app also has tasks of its own, in its `deno.json`. Run one from the root with
`deno task --cwd apps/<app> <task>`. The website's `og` task draws its Open Graph cards, and its
`screenshots` task takes the panel's screenshots for the home page
([how](../apps/mpa/screenshots/README.md)).

## Empty declarations

After a failed type check, the checker lists any zero-byte `.d.ts` files it finds under
`node_modules/.deno`. These may explain missing types. Check each path against a clean worktree
at the same commit with its own cache. From the repository root, run the following in one shell.

```sh
scratch=$(mktemp -d) &&
  git worktree add --detach "${scratch:?}/clean" HEAD &&
  (cd "$scratch/clean" && DENO_DIR="$scratch/cache" deno install --frozen)
```

Only after the install succeeds, set `file` to a reported relative path. If the clean copy is
also empty, leave the file alone. An installed file may share an inode with the cache and other
worktrees. Never copy over it or edit it in place. Copy into a fresh file beside it, use GNU
`chmod` to preserve the original file's permissions, then rename it over the local entry.

```sh
file='node_modules/.deno/@types+node@26.6.12/node_modules/@types/node/index.d.ts'
test -s "${scratch:?}/clean/$file" &&
  replacement=$(mktemp "$file.XXXXXX") &&
  cp "$scratch/clean/$file" "$replacement" &&
  chmod --reference="$file" "$replacement" &&
  mv "$replacement" "$file"
```

Repeat for each affected file, then clean up and retry the check.

```sh
git worktree remove "${scratch:?}/clean" && find "${scratch:?}" -delete
deno task ts:check
```

## Profiling integration tests

Use a successful full nightly run. Save the integration step's plain text output as
`integration.log` without timestamps or colour codes. Rank files and individual tests together
by reported milliseconds (test rows include `=>`):

```sh
awk -F ' \\.\\.\\. ' '/^\.\/.* => .* \.\.\. ok \([0-9]+m?s\)$/ && NF == 2 {
  split($1, parts, " => ")
  t = $2
  gsub(/[^0-9]/, "", t)
  ms = t * ($2 ~ /ms/ ? 1 : 1000)
  print ms, $1
  total[parts[1]] += ms
}
END { for (file in total) print total[file], file }' integration.log | sort -rn
```

Check that the test row count matches Deno's passed count. Nested steps have an extra ` ... `
separator and their parent already includes their time. These sums use rounded durations and
exclude work outside tests. The four workers overlap, so use Deno's summary for elapsed time.

## Trying a library change before its release

You need Deno, Git and access to `codeload.github.com`. A fresh checkout with links also needs
`sh` and `timeout`. Check who wrote the commit before you link it. GitHub can serve a fork’s
commit under the original repository’s address.

To test an unreleased ts-libs or preact-components change, use either command or both with full
40-digit hexadecimal commit IDs. The package versions at each commit must match Issuemill’s JSR
pins. Deno can otherwise warn and use the published version. The link task rejects that mismatch.

```sh
deno task link ts-libs <commit>
deno task link preact-components <commit>
```

`link` only installs the pinned code. Run a test that exercises the change separately.
For example, to check the notes menu, run `deno task test libs/ui/notes/notes.test.tsx`.
Browser tests still use released npm copies under `@jsr/spy4x__*`, so linking cannot test
a change to preact-playwright itself.

- **Local experiment:** Run `deno task unlink` before committing to restore the existing pins.
- **Share with CI:** Commit `linked.txt`, `deno.jsonc` and the generated `deno.lock`.
  The lock diff can span hundreds of lines.

In a fresh checkout of the pull request, run `sh infra/scripts/linked.sh install` **before any Deno
command**. Deno needs `infra/vendor/<library>` even to read the task list. CI does this for you.
The script keeps the workspace packages, aligns their dependencies with Issuemill’s pins and leaves
type checking inside the library to its own checks.

The required release check fails while `linked.txt` or a root `links` or `patch` key remains.
After publication and before merging, pass the released versions to `unlink`. This example
updates ts-libs.

```sh
deno task unlink ts-libs=1.163.0
```

For two releases, add `preact-components=<version>` to the command. Plain `deno task unlink`
returns to the existing pins. It removes both links and runs Deno’s installer. For a clean
lock diff, unlink uses Git to replay the link from the common ancestor with `origin/main`.
It keeps a lock that has independent updates. Commit the resulting pins and lockfile along
with the removal of `linked.txt`. The preact-components version also appears in the lint settings
of `apps/mpa/deno.json` and `libs/ui/deno.json`.

The website's `npmFileIds` plugin (`apps/mpa/npm-file-ids.ts`) keeps one copy of preact and the
signals on the server while a checkout is linked. Without it the server bundle holds two copies of
`@preact/signals`, and pages fail with `Cycle detected`.

## The smoke set

`deno task e2e:local --smoke` runs the specs used on tags.
[Nightly checks, and hourly ones that need it](browser-tests.md#what-ci-runs), run the whole
suite.

- `auth-profile-ws-push.e2e.ts`
- `sign-in-next.e2e.ts`
- `profile-two-tabs.e2e.ts`
- `groups-pages.e2e.ts`
- `url-filters.e2e.ts`
- `admin-jobs.e2e.ts`
- `engine-run-answer.e2e.ts`
- `engine-run-stop.e2e.ts`
- `project.e2e.ts`

## One spec on a busy machine

A spec path runs that file only: `deno task e2e:local e2e/limits.e2e.ts` does not run
`plan-limits.e2e.ts`. When the load average (`cat /proc/loadavg`) is above twice the CPU count
(`nproc`), the Vite dev server can fail its warm-up. Serve the built SPA instead:

```sh
E2E_SPA=built deno task e2e:local e2e/limits.e2e.ts
```

The build takes a minute or two more, but the run no longer depends on the dev server.

## Try a library change before it is released

The `@spy4x/*` packages come from JSR and load from Deno's cache. Editing a file in the shared
cache would change every checkout on the machine. Instead, link your local copy of the library in
a throwaway checkout, with a cache of its own:

```sh
git worktree add --detach ../try-lib HEAD && cd ../try-lib
export DENO_DIR=$(mktemp -d)
# In deno.jsonc: add "links": ["/srv/code/preact-components/ui"], and set the
# package's import to the version in that folder's deno.json, e.g. "jsr:@spy4x/preact-ui@18.1.0".
deno install   # deno.lock now records the linked version
deno task test libs/ui/notes/notes.test.tsx
```

Deno uses the link only when the versions match; otherwise it warns "Linked package … was not
used" and loads JSR's copy. Afterwards delete the checkout and its cache
(`git worktree remove --force ../try-lib`, then `find "$DENO_DIR" -delete`). Never commit the
changed `deno.jsonc` or `deno.lock`: release the library and take the new version instead.
## Browser tests with the notes off

`NOTES=false SPA_NOTES=false deno task e2e:local e2e/notes-off.e2e.ts` runs the stack with the notes
example off, as a product that turns it off does ([settings](settings.md)). The API
and the worker read `NOTES`, the warm-up writes no note, and the SPA's `/config.json` carries
`SPA_NOTES` from the dev server, the image and nginx alike. `notes-off.e2e.ts` skips, saying why,
on a stack with the notes on, and the other specs expect them on.

## Env files

Seed's own env files are committed encrypted, one value at a time, as `infra/envs/*.age`. With the
key in place, a fresh worktree of Seed starts after `deno task env:decrypt` and `deno task dev`,
without `init`.

| Task          | What it does                                                                     |
| ------------- | -------------------------------------------------------------------------------- |
| `env:decrypt` | Writes the plain files next to the `.age` ones, with the key in `.age/key.txt`   |
| `env:encrypt` | Updates the `.age` files after you edit a plain one                              |
| `env:keygen`  | Makes a new key in `.age/key.txt`. It never overwrites one                       |
| `env:status`  | Lists the plain and encrypted env files, and whether a key is present            |

`deno task deploy` stops when its env file's `.age` file is newer and their values differ.

A product made from Seed cannot read Seed's files. Delete them, then make its own:

```sh
deno task env:keygen
deno task env:encrypt
```

Keep a copy of the key in a password manager.

Issuemill commits only `infra/envs/.env.example`; the encrypted production file is
[kept outside](homelab.md#the-env-file). The `engine:*` tasks read `infra/envs/.env` when it exists,
as on the server, where the deploy writes it, and `infra/envs/.env.prod` otherwise, so they run in a
checkout or worktree that holds one of them.

An env file made before [#798](https://github.com/spy4x/ringmaster/pull/798) lacks the
installation's settings: every engine command stops, and the engine pages fail, with an error that
names the missing one. Copy `ENGINE_OWNER` and `ENGINE_CODE_ROOT` from `infra/envs/.env.example`
into it, with your own values; `ENGINE_TIME_ZONE`, `ENGINE_ACCOUNTS_FILE`, `ENGINE_MEMORY_DIR` and
`ENGINE_WOODPECKER_URL` may stay empty ([the installation](engine-runs.md#the-installation)).

## Mailing list issues

`subscribers:send` runs in the worker container. It takes a list and the issue, read from standard
input when the path is `-`. Run it from the project folder, with the issue file on the host:

```sh
deno task compose exec -T worker deno task subscribers:send news - < issue.json
```

The file's format is in [Mail subscriptions](architecture.md#mail-subscriptions).

## Next

- [Run the local stack](local-stack.md)
- [Run the browser tests](browser-tests.md)
- [Add your first feature](first-feature.md)
