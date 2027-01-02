# Woodpecker CI Setup Guide

## Overview

Issuemill's own pull requests are checked by GitHub Actions: the one required check is the job
`ci` in `.github/workflows/ci.yml`. Woodpecker runs only its pushes to `main`, the hourly suite
(event `manual`), the nightly run and release tags. What this guide says about pull requests is for
a repository whose Woodpecker checks them.

There, a ready pull request runs `.woodpecker/ci.yml`. Its required status is
`ci/woodpecker/pr/ci`. This workflow also runs on main pushes, hourly candidates, tags and nightly.
A main push runs `check`, `secrets` and the four deployed images. Other pushes run nothing.

`ci-browser.yml` runs on manual requests (including the hourly deployment check), tags and
nightly. Hourly and nightly runs add the whole suite in `e2e-nightly.yml`. Each workflow has
its own checkout and services. Workflows run together unless ordered by `depends_on`.

A manual run may set `AFFECTED_SCOPES`, a comma list of step names, and `AFFECTED_BASE`, the
commit the changes start at; the hourly check does
([the engine update](homelab-engine-jobs.md#the-engine-update)). Only the named steps start,
besides `check`, `secrets` and `integration`, which always do. `check` fails a list that misses
a step the changes need. `ready` is named whenever a browser step is. `AFFECTED_TIERS`, a comma
list of [browser test tiers](browser-tests.md#tiers), limits `e2e-full` the same way. Without them,
as for a manual run you start yourself, every step and spec runs. Cron and tag runs ignore both.

A pull request whose title starts with `[WIP]` runs `.woodpecker/wip.yml` instead: `check` and
`secrets` only, reported as `ci/woodpecker/pr/wip`. It shares `ci.yml`'s setup and secrets scan
and skips dependency installation and `deno task check` only when Git proves the PR head is a
single empty commit directly on its merge base with the target. A missing base or failed comparison
runs both commands. The secret scan always runs.

Removing `[WIP]` sends the same `edited` event as fixing a typo. Both run `ready.yml`,
which records the request without cloning the repository. The dispatcher's main watch looks
up the latest push to that PR head. If the push is queued or running, the dispatcher checks
again on the next poll. After checking the live PR, it restarts the finished WIP push
to run `ci.yml` unless full checks already exist. A later edit cannot
cancel a push. A new push with a ready title runs `ci.yml` directly.

If Woodpecker missed the push, the dispatcher restarts the request itself. When the dispatcher
is paused or offline, drop `[WIP]` and restart the finished WIP push in Woodpecker to start
the full check. Restart a failed or cancelled full run there to try again. Follow the
[merge rule](../AGENTS.md#merging) on the current head.

```
ci.yml (Postgres and Valkey)                ci-browser.yml (Postgres and two Valkey services)

secrets                                     ready, browser (e2e-mpa then e2e-spa),
check ──┬── integration                     e2e-smoke (tag)
        ├── backup-restore                      │
        ├── alert-rules                     lighthouse (manual, nightly, tag)
        ├── runtimes
        └── video (matching pull requests)
image-node, image-bun,                      e2e-nightly.yml, after ci-browser.yml (hourly and nightly):
image-mpa-node, image-mpa-bun,              e2e-full, shards 1/2 and 2/2 at the same time
image-api, image-mpa-prod,
image-spa-prod, image-admin-prod
```

Ready PRs run `check` and `secrets`. The check also refuses unreleased links, including
`linked.txt`, local `links` or `patch`. Changes under `tests/integration/`, to any `deno.json` or
`deno.jsonc`, or to `RUN_ALL` in `infra/scripts/test.ts` (including `deno.lock`,
`libs/server/db/migrations/`, `libs/server/engine-lessons/retro-brief.md`,
`infra/backup/end-access.sql`, `infra/scripts/db-schema.ts`,
`infra/scripts/db-migrate.ts`, `infra/scripts/migration-run.ts` and
`infra/scripts/rollback-newsletter.sh`) also run integration. The same
paths apply to restarted title edits. The [video tests](video.md#tests) run after `check`
only on pull requests and metadata retries that change the demo encoder, cutter, cutter tests
or `.woodpecker/ci.yml`. Runtime checks run hourly, nightly and on tags.

Woodpecker runs the steps of a workflow in stages: a step starts only when the whole stage before
it has ended, so a workflow's wall time is the slowest step of each stage, added up, and the
pipeline's is that of the slower workflow. Checks that must run one after another in the shared
checkout are therefore commands of one step, `browser` (the reasons are in `ci-browser.yml`).
`lighthouse` is a stage of its own in `ci-browser.yml`, because lab performance falls when another
step shares the CPU; `ci.yml`'s steps run at the same time in their own workflow, and may share
the host with it.

- `check` runs `deno task check`: format, lint, type check and unit tests. On a pull request, the
  unit tests and `integration` run only the test files whose imports reach a file the pull request
  changes, against the tip of its target branch, and the log says how many ran and how many were
  skipped. The clone step fetches that tip (`fetch_target_branch` in `clone:`), because no later
  step fetches; when git cannot list the changes, the step fails.
  A change the imports cannot show (`deno.lock`, a `deno.json`, `.woodpecker/`, the migrations,
  fixtures, the test scripts: `RUN_ALL` in `infra/scripts/test.ts`) runs them all,
  as does an edit with missing or invalid file data. Edits use Woodpecker’s `CI_PIPELINE_FILES`
  because the clone fetches no target branch. A path absent from the checkout runs all tests.
  Test groups that read the source tree from disk or run a program
  always run whole. A push to `main`, a tag and the nightly run test everything.
  CI has no `heavy.sh` limiter, so `check` runs at once ([development.md](development.md)).
- `secrets` scans commits for secrets with gitleaks, beside `check`, on every event `check` runs
  on. Every event scans the whole history of the commit, so a key added and then removed still
  fails it. The workflow clones the whole history for it (`clone:` in ci.yml), because no later
  step fetches. The log shows each finding with its
  value redacted. Run it locally with `gitleaks git . --redact` (every branch) or
  `gitleaks git . --redact --log-opts=origin/main..HEAD` (only your branch's commits). A fake
  secret in a test file (`*.test.ts`, `*.test.tsx`) passes when its value contains `fake` (any
  case) or the run `0123456789`; any other fake test value gets an anchored regex in
  `.gitleaks.toml`, which allows a value only in test files and holds whatever the commit hash.
  To allow another false positive, end its line with a `gitleaks:allow` comment; a finding outside
  test files in a commit that is already pushed goes into `.gitleaksignore` instead, as the
  fingerprint gitleaks prints, under a `#` comment that says why it is no secret. A fingerprint
  names its commit, and a squash merge makes a new one, so code a pull request squash-merges
  also needs the squash commit's entry. A real secret is revoked first: removing it from the
  history does not help once it is public.
- `integration` runs `deno task test:integration --parallel --no-check`, four test files at a
  time by default, without type-checking them again after `check`, against a throw-away
  `postgres:19.0-alpine` service (user `tester`, password `ci-throwaway`, database `template_test`,
  reachable as host `postgres`) and a `valkey/valkey:8.1` service (password `ci-throwaway`, host
  `valkey`). Woodpecker (including the hourly suite) runs it unsharded; GitHub Actions pull
  requests split it across three parallel shard jobs (`integration-1` to `integration-3`,
  `--shard=1/3` through `--shard=3/3`). It waits over TCP for both servers, see docs/handoff.md trap
  3. The Postgres service runs with `fsync`, `synchronous_commit` and `full_page_writes` off: its
  data is thrown away with the run. It keeps that data in memory when `/dev/shm` has 1 GiB free,
  else on the agent's disk.
  Docker gives a container 64 MB there; to raise it, set
  `WOODPECKER_BACKEND_DOCKER_LIMIT_SHM_SIZE=2147483648` (2 GiB, in bytes) on the agent. It applies
  to every step and service, and used memory counts against `WOODPECKER_BACKEND_DOCKER_LIMIT_MEM`.
  Both workflows set `max_locks_per_transaction=512` to leave room for concurrent schema changes. To
  run 16 files at once on a dedicated Docker agent, write `16` to
  `/etc/issuemill-integration-workers` on the Docker host and add
  `/etc/issuemill-integration-workers:/etc/issuemill-integration-workers:ro` to the agent's
  `WOODPECKER_BACKEND_DOCKER_VOLUMES`. Restart that agent. Every container on it can read the file,
  so mount only this nonsecret file. The repository stays untrusted. Use one decimal number from 1
  through 16 with an optional final newline. Missing, unreadable or invalid files (including signs,
  leading zeros, spaces and extra lines) leave the limit at four. Leave shared agents unset.
- `backup-restore` runs `infra/backup/restore.test.sh` in the CI tools image (`pg_dump`,
  `pg_restore`, `restic`) against the same Postgres service: it backs a database up with restic,
  restores it into an empty one and compares them (docs/backups.md). It and the alert tests run
  nightly and on tags.
- `browser` runs two checks in sequence:
  - e2e-mpa: the website's browser tests (`e2e/mpa/run.sh`);
  - e2e-spa: the production SPA build behind nginx (`e2e/spa/run.sh`).
- `lighthouse` reuses the browser step’s website build when present and runs `deno task lighthouse`
  (`apps/mpa/lighthouse/run.sh`). The dependency install and the esbuild download before the build
  get three attempts each, so a dropped download does not fail the step; the build itself is not
  retried. The website's pages, served behind nginx with gzip, must score at least 95 for
  performance and 100 for accessibility, best practices and SEO in Lighthouse mobile. The pages are
  listed in `apps/mpa/lighthouse/lighthouserc.json`, and the nightly run and a tag measure each
  three times. Manual runs measure the quick pages in `apps/mpa/lighthouse/quick.ts` three times
  each and check the median against the same thresholds, regardless of the changed files. A busy
  host also lowers only performance, so when nothing else failed and at most four pages missed it,
  `run.sh` measures just those pages again, the same way, up to three rounds in all; a page that
  misses in every round fails the step. Each round logs the host's load and every run's metrics.
  Lighthouse waits for the first stage (`ready`, `browser` and `e2e-smoke`, skipping any that do not
  run). It measures alone before the nightly `e2e-full` shards start. No page is skipped by path;
  only a manual run's `AFFECTED_SCOPES` can leave the whole step out.
- Pushes and manual runs on `main` build the four deployed images (a manual run with
  `AFFECTED_SCOPES` builds the named ones). `image-api`, `image-spa-prod`,
  `image-admin-prod` and `image-mpa-prod` each join `Dockerfile.base` to the app's Dockerfile
  so the build needs no published base. The nightly run builds the Node and Bun versions of the
  API and website (`image-node`, `image-bun`, `image-mpa-node` and `image-mpa-bun`). A tag
  builds all eight. Each step runs kaniko without pushing.
- `e2e-smoke` runs on tags with
  `deno task e2e:local --smoke --max-failures=3`, the script a developer runs, against the Postgres
  and Valkey services (`E2E_SERVICES=environment`). The set is `SMOKE_SPECS` in
  `infra/scripts/e2e-local-plan.ts`: `auth-profile-ws-push.e2e.ts`, `sign-in-next.e2e.ts`,
  `profile-two-tabs.e2e.ts`, `groups-pages.e2e.ts`, `url-filters.e2e.ts`,
  `engine-run-answer.e2e.ts`, `engine-run-stop.e2e.ts` and `project.e2e.ts`. A change that
  breaks sign-in, the profile, the groups pages, or answering, stopping or limiting agent runs in a
  browser fails here.
- `e2e-full`, in `e2e-nightly.yml`, runs every `e2e/*.e2e.ts` hourly and nightly: `deno task
  e2e:local --max-failures=10 --shard=<n>/2`, one workflow per shard (the `matrix` list; it must
  hold every shard of the total), all in one pass on the built SPA in the container's own nginx
  (`E2E_SPA=built`, `E2E_BUILT=nginx`): on a busy host the dev server, which sends every module on
  its own, is too slow for the limits. The suite is split because one workflow cannot hold it
  within the server's 90-minute limit. The workflow waits for `ci-browser.yml`, so Lighthouse
  measures with no suite beside it, and runs when that one is red too. It is not part of the
  pull-request check, so it blocks no pull request by its checks; a red nightly run says a merge
  broke a screen outside the smoke set.
- Both files carry `speed: fast`, so only the machines with that label run them. On a busier one the
  browser tests and Lighthouse missed their limits.
- The browser steps of both files run in Seed's CI image ("The CI image" below), built on
  `mcr.microsoft.com/playwright`, which ships Chromium and its system libraries, with the pinned
  Deno release in it. Playwright's own browser download, run through Deno in the plain Deno image,
  hangs.
- The smoke API reads `./vapid.json` in a temporary working directory. Its worker uses
  `valkey-smoke`, so it cannot take jobs from `browser` or lose its own jobs to that worker.
  The website and SPA scripts in `browser` still share the checkout's key file and `valkey`,
  so they run in sequence. Each stack has its own database on the same Postgres service.
- Both browser-test steps stop after that many failed tests.
  With sign-in broken every test fails, each after 30 s, and a step would otherwise run into its
  limit for one pass: 25 minutes for `e2e-smoke`, 55 for `e2e-full`.
- Pull requests, tags, nightly cron runs and local runs do not retry failed tests: one failure
  fails the step, so a test that fails every second run shows red, not green
  (`tests/playwright-retries.test.ts`). Only the hourly `manual` pipeline retries failed browser
  tests once (`--retries=1` in `browser` and `e2e-full`), records every recovered test on a
  separate `p1-tooling` repair issue, and blocks the update if any retry result cannot be read.

None of these steps needs a secret. A pull request from a fork waits until someone approves it in
Woodpecker, because the repository requires approval for forks.

Every Deno step runs `deno install --frozen` first, so a `deno.lock` that does not match
`deno.jsonc` fails the pipeline instead of being rewritten. The install gets three attempts of at
most five minutes each (`timeout 300`), so a dropped or stalled download does not fail or hang the
step; a stale `deno.lock` still fails, after the same three attempts.

## The nightly run

A cron run on `main` every night runs three workflow files: `check`, `secrets`, the stack's steps
(`integration`, `backup-restore`, `alert-rules`, `runtimes`), in `ci-browser.yml` `browser` and the
full `lighthouse` run, and then `e2e-full` in `e2e-nightly.yml`. It skips the images, which the push
to `main` built, and `e2e-smoke`, whose specs `e2e-full` runs too. The slow steps, `e2e-full` and
the full Lighthouse run, run here rather than on each push to `main` for two reasons: each push
pipeline runs in its turn ([Activating a repository](#activating-a-repository)), so an hour of
browser tests on every merge would hold the queue for hours on a busy day; and a merge no longer
waits for them. A red nightly run is the sign that a merge broke something pull requests do not
test. No pull request has it as a check, but the engine holds merges while the newest finished
commit of `main` is red.

Woodpecker keeps crons on the server, not in the workflow files, so create it once per repository:

- In the web interface: the repository's settings, **Crons**, name `nightly`, branch `main`,
  schedule `0 4 * * *` (04:00 UTC every day). It has an hour of its own because the nightly run
  takes about an hour and other repositories run theirs on the same CI agent: two at once make the
  browser suites time out.
- Or with the API and a personal access token:

  ```sh
  curl -fsS -X POST -H "Authorization: Bearer $WOODPECKER_TOKEN" -H 'Content-Type: application/json' \
    -d '{"name":"nightly","branch":"main","schedule":"0 4 * * *"}' \
    "$WOODPECKER_SERVER/api/repos/<repo id>/cron"
  ```

The schedule takes five fields (minute, hour, day of month, month, day of week) or a descriptor such
as `@daily`, with no seconds field, in the cron's time zone, UTC unless set.

## How a merge reaches the live instance

[The engine update](homelab-engine-jobs.md#the-engine-update) tests changed main hourly,
then deploys the newest verified commit. Its Woodpecker account needs
permission to request manual pipelines. A hotfix uses the same checks immediately.
The manual pipeline includes integration and, as far as the changes need them, runtime checks,
the four deployed image builds, MPA, SPA, quick Lighthouse and both end-to-end shards. The updater
reports failures, and tests that passed only on a retry, separately from merge checks, and blocks
deployment if any retry log is missing, unreadable, empty or incomplete. If the push ends in
`ERROR` with `Pipeline was canceled` (cancelled while it ran) or `Pipeline was skipped` (cancelled
before it started), the updater can still deploy that SHA when the suite proves all four
image builds passed, or were proven at an earlier commit and unchanged, and every other check
succeeded. It checks the exact SHA again before
deployment, even after the commit leaves the 20 most recent main commits.

### Seven-day switch and undo

Before switching the engine, verify a successful hourly run on the merged main SHA,
including both shards. Confirm the live updater has the same gate. From the installation:

```sh
sh infra/scripts/engine-db-env.sh deno task engine:settings set checks ci --project issuemill
date -u +%FT%TZ
systemctl --user daemon-reload
systemctl --user enable --now issuemill-engine-update.timer
```

Review [#2580](https://github.com/spy4x/issuemill/issues/2580) seven days after the switch.
Stop for one user-visible regression reaching live through this change or a main suite
unrepaired for 24 hours.

1. Add the browser tests to `.github/workflows/ci.yml` as jobs that `ci` waits for, keeping the
   manual runs.
2. Refresh every open pull request against that base, so its `ci` runs them.
3. After a fully checked green main, retire the hourly gate. Keep manual triggers until the
   updater has deployed its replacement, then remove them.

If the database still lacks a migration, see
[After a merge that adds a migration](homelab.md#after-a-merge-that-adds-a-migration).

## Deploy on every push to main

Deploys run from a developer's machine with `deno task deploy` ([Deploy an
update](deploy-updates.md)) until a repository turns on `.woodpecker/deploy.yml.example`. Then every
push to the default branch that passes `ci.yml` deploys itself the same way. Issuemill does not
use it: its own server updates through the engine's update, as the section above says.

1. Copy the file: `cp .woodpecker/deploy.yml.example .woodpecker/deploy.yml`. Change `main` in its
   `when` when the default branch has another name.
2. Make an SSH key for the pipeline alone: `ssh-keygen -t ed25519 -N '' -f deploy_key`. Add
   `deploy_key.pub` to the deploy user's `~/.ssh/authorized_keys` on the server.
3. In Woodpecker, open the repository's secrets and add four, each for the **push** event only:

   | Secret | Value |
   | --- | --- |
   | `deploy_ssh_key` | The private key, `deploy_key`. |
   | `deploy_ssh_config` | An SSH `Host` block named as `SSH_TO_SERVER`, with `HostName`, `Port` and `User`. |
   | `deploy_known_hosts` | `ssh-keyscan -p <port> <host>`, checked against the server's own keys. |
   | `deploy_env_key` | The contents of `.age/key.txt`, the key that decrypts the env files. |

4. Delete the local copies of `deploy_key` and `deploy_key.pub`, then merge the copy to the
   default branch. Its push pipeline is the first deploy. `gh pr checks` does not show it; the
   Woodpecker page of that push does.

The step holds the age key and an SSH key that can run Docker on the server, so its secrets are
limited to the push event: a pull request never sees them. Only code that reached the default
branch runs the deploy. A failed deploy turns that push pipeline red; fix it before the next merge.

## Activating a repository

1. In Woodpecker, open the repository and enable it. The forge webhook is created for you.
2. Leave the repository's **Pipeline path** empty. Woodpecker then uses `.woodpecker/`. Setting it
   to another path (for example `infra/configs/`) hides the pipeline from every copy of the
   template.
3. Where Woodpecker checks pull requests, check that a ready PR reports `ci/woodpecker/pr/ci` on
   its head.
4. In the repository's settings, **Cancel previous pipelines**, keep `pull_request` and
   `pull_request_metadata` and leave `push` off. With `push` on, Woodpecker cancels a waiting
   push pipeline whenever the next merge lands. On a busy day this can cancel every push
   ([#1034](https://github.com/spy4x/ringmaster/issues/1034)). Woodpecker keeps this setting in
   its database only, so set it again on a rebuilt CI server, with the API too:
   `tools/woodpecker-api.sh repos/<repo id> -X PATCH -H 'Content-Type: application/json' -d
   '{"cancel_previous_pipeline_events":["pull_request","pull_request_metadata"]}'` from the
   dotfiles repository. Every hour the engine update checks this repository and removes
   `push` if it returns. It leaves the other events alone and sends one push about the change.

## Releases

`.woodpecker/release.yml` waits for `ci.yml` and `ci-browser.yml` and runs when a tag `v<digit>*` is
pushed. Setup:

1. In the Woodpecker server, make the global secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`
   available to the `tag` event.
2. Set `IMAGE_PREFIX` at the top of `release.yml` (the Docker Hub name, without the image suffix).
3. Keep only the base image public, because the builds pull it without a login. Create the other
   seven repositories as private: [Before the first release](releases.md#before-the-first-release).

Steps: `guard` (the tagged commit must be an ancestor of `main`), `build-base`, `publish-base`, then
`build-api`, `build-spa` and `build-mpa` in parallel, each followed by its `publish-*`.
`check-private` runs after `guard`, and every `publish-*` but `publish-base` waits for it: it asks
Docker Hub whether the other seven repositories exist and are private, and fails when one is not.
Kaniko builds into a tar file without any secret, and crane pushes it. Only `check-private` and the
`publish-*` steps hold the token. A version without a pre-release suffix also gets `latest`. The
worker and the migration run the API image, so there is no worker image. How to cut a release:
[Publish a release](releases.md).

## The CI image

The browser steps (`browser`, `lighthouse` and `e2e-smoke` in `ci-browser.yml`, `e2e-full` in
`e2e-nightly.yml`) run
in Seed's CI image, `antonshubin/template-ci`, pinned by tag and digest: the Playwright image, plus
`unzip`, `nginx`, `vips`, Deno and a Deno cache (`DENO_DIR=/opt/deno`) that already holds Lighthouse
CI. A step that runs in it downloads none of them. Seed's `infra/ci/playwright.dockerfile` defines
it, and Seed's `.woodpecker/ci-image.yml` publishes it on a `ci-image-<n>` tag. Image 3 holds
Playwright 1.57.0, Deno 2.9.7 and Lighthouse CI 0.15.1.

Its Playwright and Deno versions must equal this repository's: Playwright in `deno.jsonc` (`e2e`
task), because the browser build in the image belongs to that version, and Deno in `ci.yml`.
When this repository moves either one, take the Seed image that has the same versions, or publish
one in Seed first, and pin it in the four steps (`image:
antonshubin/template-ci:<n>@sha256:<digest>`). The digest is on Docker Hub:

```bash
curl -s https://hub.docker.com/v2/repositories/antonshubin/template-ci/tags/3 | jq -r .digest
```

## Publish the CI tools image

The separate public image `antonshubin/template-ci-tools` contains command-line tools for
non-browser steps: `check`, `video`, `integration`, `backup-restore` and `runtimes` in `ci.yml`,
`check` in `wip.yml`, `changelog` in `release.yml`, `request` in `ready.yml` and `deploy` in
`deploy.yml.example` run in it, pinned by tag and digest, so no step installs packages with
`apt-get`. To bump a tool, update [the Dockerfile](../infra/ci/tools.dockerfile), including the
digest of any changed base image. Keep the build context (`infra/ci`) free of application files.
After review and merge, tag the exact recipe on main from the repository root:

```bash
git fetch origin main
hash=$(git show origin/main:infra/ci/tools.dockerfile | sha256sum | cut -d' ' -f1)
git tag "ci-tools-$hash" origin/main && git push origin "refs/tags/ci-tools-$hash"
```

[The workflow](../.woodpecker/ci-tools.yml) checks ancestry and the hash before building and
testing the tools. Only crane receives the release login. The guard catches mistakes, since the
tagged commit itself supplies the workflow. Never move a tag. After publication, get the digest
with `crane digest "antonshubin/template-ci-tools:$hash"`. Then replace the `image:` value in
those steps (and the `&tools` anchor in `ci.yml`) with
`antonshubin/template-ci-tools:<hash>@sha256:<digest>`. Every `deno install --frozen` line says why
it has no shared Deno cache: the repository is untrusted in Woodpecker, volumes are disabled.

## Changing the Deno version

Publish a CI tools image with the new Deno version and pin it in `ci.yml`, `wip.yml` and
`release.yml` (above), then pin a Seed CI image with the same Deno version in the
browser steps of `ci-browser.yml` and `e2e-nightly.yml` (above). `ready` in `ci-browser.yml` pins
the Deno image by tag and digest: update both. Keep them equal to `DENO_VERSION` in
`infra/envs/.env.example` and `Dockerfile.base`. The CI tools image holds the Deno version of
those steps.

## Running the steps locally

```bash
# The checks, the integration tests (recipe in docs/handoff.md) and the smoke set
deno task check
deno task test:integration
deno task e2e:local --smoke
# The secrets scan of your branch
gitleaks git . --redact --log-opts=origin/main..HEAD
```

## Additional Resources

- [Woodpecker CI Documentation](https://woodpecker-ci.org/docs)
- [Woodpecker Secrets](https://woodpecker-ci.org/docs/usage/secrets)
- [Services in Woodpecker](https://woodpecker-ci.org/docs/usage/services)
