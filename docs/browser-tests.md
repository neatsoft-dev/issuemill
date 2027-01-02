# Run the browser tests

This page runs the Playwright specs in `e2e/` and says which of them CI runs, and when.

You need:

- A container tool, installed and running: Podman or Docker. `e2e:local` takes the one that is
  installed, and Podman when both are; `CONTAINER_PROVIDER` names another choice.
- `curl` and `openssl`.
- The Chromium of the pinned Playwright: `deno task e2e:browser`. `E2E_CHROMIUM` names another
  Chromium binary to use instead.
- For every spec but the website's, a system that resolves `app.localhost`. Many do by themselves.
  Where `getent hosts app.localhost` prints nothing, `e2e:local` stops and asks for this line in
  `/etc/hosts`:

  ```text
  127.0.0.1 app.localhost
  ```

## Run them

`e2e:local` starts a stack of its own on spare ports: Postgres, Valkey, the API, the worker, the
SPA and a proxy. It removes all of it when it ends or is stopped. A run killed with SIGKILL cannot:
the next run removes its containers. Postgres and Valkey keep their data in memory, at most 1 GB and
256 MB, and write none of it to a volume on disk.

```sh
deno task e2e:local
```

| To run                      | Command                                          |
| --------------------------- | ------------------------------------------------ |
| One spec                    | `deno task e2e:local e2e/sessions.e2e.ts`        |
| The test at one line        | `deno task e2e:local e2e/sessions.e2e.ts:42`     |
| Tests by name               | `deno task e2e:local -g "signing another"`       |
| The specs of some tiers     | `deno task e2e:local --tier=issuemill,core`      |
| One website spec            | `deno task e2e:local e2e/mpa/site.mpa.ts`        |
| Against the `dev` stack     | `deno task e2e`, at http://app.localhost         |
| The report of the last run  | `deno task e2e:report`                           |

The worker of this stack is given a file store that is not there, on purpose: the specs check what
a person sees while a file is still being made. So an uploaded catalog photo or profile picture
stays on "Preparing…", and a data export never turns ready. To see them finish, use the `dev` stack
(`deno task dev`) with `files` in `COMPOSE_PROFILES`, as `infra/envs/.env.example` has it: its
worker has Garage and `vips`. Upload a profile picture at http://app.localhost; for a catalog photo,
add `admin` to `COMPOSE_PROFILES` and upload at http://admin.localhost. The jobs that
make the copies are tested in `tests/integration/images.integration.test.ts` with `vips` faked,
serving a finished picture in `tests/integration/profile-pictures.integration.test.ts`, and the
store in `tests/files/garage.test.ts`.

Any argument that is not a spec path goes to Playwright as it is. A call that names a website spec
(`e2e/mpa/*.mpa.ts`) runs only website specs, through `e2e/mpa/run.sh`, and refuses an app spec
beside it; `:42` and `-g` work there too. The header of
[`infra/scripts/e2e-local.sh`](../infra/scripts/e2e-local.sh) lists the environment variables it
reads, and the process cap to allow when you run it under one.

## Look at a screen

`deno task screens <route>` saves one route as twelve screenshots, English and Arabic, light and
dark, at 390, 360 and 1440 px, on the same stack of its own, and prints the folder under
`e2e/results/screens/`. Use it instead of writing a spec to look at a screen.

| To look at                           | Command                                    |
| ------------------------------------ | ------------------------------------------ |
| An SPA page, as a new user           | `deno task screens /notes`                 |
| Now, as the operator                 | `deno task screens / --as operator`        |
| A page nobody signed in to           | `deno task screens /sign-in --as guest`    |
| An admin page, as operator           | `deno task screens /users --admin`         |
| A page only an administrator can use | `deno task screens /chat --as admin`       |
| A chat whose answer failed           | `deno task screens --setup chat-failed`    |
| Now, with a group that stands still  | `deno task screens --setup now-standstill` |
| Projects, with a long project name | `deno task screens --setup projects-long-name` |

On a busy machine, `--once` saves one screenshot (English, light, 390 px) instead of twelve, and
`--with` runs one app spec on the same stack, so the two need one start:

```sh
deno task screens /notes --once --with e2e/notes.e2e.ts
```

A page that needs data first takes `--setup <name>` in place of the route: the setup seeds the data
for each language's new account and returns the route to open. To add one, add its name and role to
`SETUPS` in `e2e/fixtures/screen-walk.ts` and a function in `e2e/fixtures/screen-walk-setups.ts`
that calls the `/api/test/*` dev routes and returns the route.

## Tiers

Every `e2e/*.e2e.ts` is in one tier, listed in `TIERS` in
[`infra/scripts/e2e-local-plan.ts`](../infra/scripts/e2e-local-plan.ts). The
hourly run leaves out `seed-hidden` when every changed file is known to spare the hidden pages
([the engine update](homelab-engine-jobs.md#the-engine-update)); every other run takes every spec.

| Tier          | Holds                                                                          |
| ------------- | ------------------------------------------------------------------------------ |
| `issuemill`   | The pages Issuemill shows                                                      |
| `core`        | What every page relies on, such as sign-in, the shell, groups and offline      |
| `seed-hidden` | Seed's pages the SPA links from nowhere, and admin pages without an engine part |

To add a spec, add its file name to one tier. When in doubt, pick `core`: a spec wrongly in
`seed-hidden` could miss a break. A `seed-hidden` spec must not open a page whose files `SHOWN_ONLY`
in [`infra/scripts/affected.ts`](../infra/scripts/affected.ts) lists. `deno task check` fails and
names a spec with no tier or two, and a tier's name with no file.

`--tier` takes one tier or several, separated by commas. It refuses a named spec, `--smoke` and a
website spec beside it. `--shard=<i>/<n>` (or `--shard <i>/<n>`) then takes every n-th spec of the
chosen ones, from the i-th on, so the n shards together run each once. A shard that gets no spec
says so and passes without starting anything. Without `--tier`, `--shard` goes to Playwright.

## The two passes

These specs start the app with no network or take an open page offline: `e2e/offline.e2e.ts`,
`e2e/local-data.e2e.ts`, `e2e/tags-offline.e2e.ts`, `e2e/notes-restore-offline.e2e.ts`,
`e2e/engine-copies.e2e.ts`, `e2e/groups-socket.e2e.ts`, `e2e/realtime-resume.e2e.ts` and
`e2e/push-sign-out.e2e.ts`. They run against the built SPA, the image a deploy serves, and so does
`e2e/connect-app.e2e.ts`. Every other spec runs against the dev server.
[The app shell](offline-app-shell.md#offline-tests-run-against-the-built-spa) says why.

A run that needs both makes two passes: the dev server first, then the built SPA in its place.

- The run fails when either pass fails. Its last lines give the counts of each pass.
- The second pass's report is in `e2e/report/offline`. `e2e:report` does not open it.
- The traces of a pass's failed tests stay in `results/` of its report folder, whatever the
  reporter: open one with `deno run -A npm:playwright@1.57.0 show-trace <trace.zip>`. A run with
  `CI` set records none.
- `E2E_SPA=dev` or `E2E_SPA=built` puts every spec on that one server. The hourly and nightly
  `e2e-full` step sets `built`.
- A spec that saves screenshots for a reviewer saves them under `e2e/results/shots/`, which git
  ignores. The HTML reporter empties `e2e/report` when it writes the report, so a file saved there
  is gone when the run ends.

## What CI runs

The hourly release check requests a manual run on the pinned main commit. It starts the browser
steps only when the changes since the last green commit can reach them, and every step in any doubt
([the CI guide](woodpecker-ci-setup.md)).
A PR never starts a browser workflow. Run the affected specs locally before pushing.
See [the CI guide](woodpecker-ci-setup.md) for the workflows.

| When                    | Step         | Specs                                                    |
| ----------------------- | ------------ | -------------------------------------------------------- |
| Manual or hourly        | `e2e-full`   | Both shards of the app suite                             |
| A tag                   | `e2e-smoke`  | The smoke set below (`deno task e2e:local --smoke`)      |
| The `nightly` schedule  | `e2e-full`   | Every `e2e/*.e2e.ts` (`deno task e2e:local --shard=…`)   |
| All three               | `browser`    | The website's `e2e/mpa/*.mpa.ts`                         |
| All three               | `browser`    | `e2e/spa/*.spa.ts`, on the SPA behind nginx              |
| All three, see below    | `lighthouse` | The website's Lighthouse budget (`deno task lighthouse`) |

Manual runs measure the quick Lighthouse pages. Tags and nightly runs measure all pages.

The smoke set is `SMOKE_SPECS` in
[`infra/scripts/e2e-local-plan.ts`](../infra/scripts/e2e-local-plan.ts):

| Spec                            | What it covers                                                  |
| ------------------------------- | --------------------------------------------------------------- |
| `e2e/auth-profile-ws-push.e2e.ts` | Sign-in through the form, a profile edit and sign-out         |
| `e2e/sign-in-next.e2e.ts`       | Sign-in from a link to a page, with and without a one-time code |
| `e2e/profile-two-tabs.e2e.ts`   | A name saved in one tab shows in another                        |
| `e2e/groups-pages.e2e.ts`       | A group created, renamed, deleted and restored                  |
| `e2e/url-filters.e2e.ts`        | Filters in the address follow the browser's back and forward    |
| `e2e/engine-run-answer.e2e.ts`  | A run's question answered from the run's page                   |
| `e2e/engine-run-stop.e2e.ts`    | A run asked to wrap up, then stopped                            |
| `e2e/project.e2e.ts`            | A project's lead limit changed, and all its runs stopped        |

The hourly and nightly suites cover specs outside the smoke set. The engine
[tracks red checks on main](queue-main.md#a-red-main-of-a-live-project).

Both steps stop early: `e2e-smoke` after three failed tests, the whole suite after ten in a
pass. A red step may list only some failures, so run the specs on your machine for the rest.

## Add a spec to the smoke set

1. Run it ten times in a row on a healthy branch:

   ```sh
   E2E_LOCAL_TIMEOUT=3600 deno task e2e:local e2e/<spec> --repeat-each=10 --workers=1
   ```

   Ten runs take ten times as long as one. `E2E_LOCAL_TIMEOUT` is the deadline of the first pass or
   the only one, 1500 s by default, which ten runs of a long spec such as `e2e/notes.e2e.ts`
   outgrow on a busy machine.

2. Add it to `SMOKE_SPECS` only when every run passed. A spec that fails once can hold a deployment.
3. Name it in the table above, in "The smoke set" of [Every task](development.md#the-smoke-set) and
   in [the CI guide](woodpecker-ci-setup.md). `tests/ci-browser-tests.test.ts` reads the last two
   and fails until both name it.

## Next

- [Every task](development.md)
- [Run the local stack](local-stack.md)
