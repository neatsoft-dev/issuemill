/**
 * `deno task test`: the unit tests, in groups that each run `deno test` with only the permissions
 * their files need, two groups at a time by default. Most groups run files in parallel. The large DOM
 * group runs files one at a time beside other groups. A serial group runs alone at the end.
 *
 * - No arguments: a passing run prints one summary line. A failing group prints its failures,
 *   with the output of the failed tests, and the command that runs it again.
 * - `CI=true` or `--verbose`: every group's whole output, as `deno test` prints it.
 * - File or folder paths (`deno task test apps/api/routes/auth.test.ts --filter=429`): runs them
 *   with their group's permissions and prints everything. Other `-` arguments go to `deno test`.
 *   A `--filter` that selects no test fails the run (`FILTER_MISSED`).
 * - A full run first fails, naming each one, when a test file in the repository is in no group.
 * - On a Woodpecker pull request, a full run tests only the files whose imports reach a change
 *   (`relatedFlags` below), and fails when git cannot list the pull request's changes.
 */

import { changedFiles } from "./ci-files.ts"

/** One `deno test` run: its permission flags and the files and folders it tests. */
export interface TestGroup {
  flags: string[]
  paths: string[]
  /** Paths under `paths` that another group tests. */
  ignore?: string[]
  /** Runs without `--parallel`, alone, once every other group is done. */
  serial?: boolean
  /**
   * Takes more than half a GiB, so CI's `deno task check` starts it once the type check ends. The
   * app group takes the most, but it runs the longest, so it starts at once.
   */
  heavy?: boolean
  /** Runs files one at a time while other groups can still run. */
  oneFileAtATime?: boolean
}

// These files share a group without --parallel so their DOM heaps never peak together.
// Other groups can overlap them. Only TIMING_SENSITIVE needs the whole runner.
const LARGE_DOM_FILES = [
  `libs/ui/groups/groups.test.tsx`,
  `apps/spa/src/views/GroupEditorView.test.tsx`,
  `libs/ui/profile/preferences.test.tsx`,
  `libs/ui/limits-screen.test.tsx`,
]

/**
 * Tests that count timer turns or measure wall time, and fail when other test workers take the CPU.
 * They run in the serial group below.
 */
const TIMING_SENSITIVE = [
  `apps/api/routes/group-files.test.ts`,
  `apps/spa/src/offline/OfflineStatus.test.tsx`,
  `apps/spa/src/offline/index.test.ts`,
]

/**
 * libs/ui's interaction tests load happy-dom, whose WebSocket package reads the two WS_* variables;
 * the blog's tests read Seed's own posts. The preload keeps one file's Web Locks out of another's.
 */
const APP_FLAGS = [
  `--allow-env=WS_NO_BUFFER_UTIL,WS_NO_UTF_8_VALIDATE`,
  `--allow-read=libs/server/blog/seed-posts`,
  `--preload=infra/scripts/test-locks.ts`,
]

export const GROUPS: TestGroup[] = [
  {
    flags: APP_FLAGS,
    paths: [
      `apps/api`,
      `apps/spa/src`,
      `apps/admin/src`,
      `apps/worker`,
      `apps/healthcheck.test.ts`,
      `libs`,
      `e2e/fixtures`,
      `docs/screenshots`,
    ],
    ignore: [
      ...TIMING_SENSITIVE,
      ...LARGE_DOM_FILES,
      `libs/server/engine-projects/checkouts.test.ts`,
      `libs/server/engine-runs/docker-label.test.ts`,
      `libs/server/engine-queue/rescue.test.ts`,
      `libs/server/engine-queue/close-out.test.ts`,
      `libs/server/engine-queue/git-local.test.ts`,
      `libs/server/engine-queue/starter.test.ts`,
      `libs/server/engine-runs/chat-starter.test.ts`,
      `libs/server/engine-runs/chat-images-strip.test.ts`,
      `libs/server/engine-runs/harness.test.ts`,
      `libs/server/engine-lessons/retro.test.ts`,
      `libs/server/engine-lessons/retro-role.test.ts`,
      `libs/server/engine-review/direction.test.ts`,
      `libs/server/engine-queue/pin-bump.test.ts`,
      `libs/server/engine-queue/library-unlink.test.ts`,
      `libs/server/engine-queue/library-upgrade-bump.test.ts`,
      `libs/server/engine-runs/message-hook.test.ts`,
      `libs/server/engine-queue/merge-main.test.ts`,
      `libs/server/engine-queue/bun-lock-real.test.ts`,
      `libs/server/engine-queue/merge-train.test.ts`,
      `libs/server/engine-docs/publish.test.ts`,
      `libs/server/engine-queue/release-batch.test.ts`,
      `libs/server/engine-queue/release-bump.test.ts`,
      `libs/server/engine-queue/release-tag.test.ts`,
      `libs/server/engine-queue/scratch-tree.test.ts`,
      `libs/server/engine-queue/scratch-leftovers.test.ts`,
      `libs/server/db/host-sql.test.ts`,
      `apps/api/services/cache.test.ts`,
      `apps/api/services/config.test.ts`,
    ],
  },
  // Starts processes and stops them with `Deno.kill`.
  {
    flags: [...APP_FLAGS, `--allow-write`, `--allow-run`],
    paths: [`bench`],
  },
  { flags: APP_FLAGS, paths: LARGE_DOM_FILES, oneFileAtATime: true, heavy: true },
  { flags: APP_FLAGS, paths: TIMING_SENSITIVE, serial: true },
  // The cache's test starts the API's cache module in a child `deno` against a fake local Valkey,
  // and the config's test loads the config in one.
  {
    flags: [`--allow-net=127.0.0.1`, `--allow-run`, `--allow-read`],
    paths: [`apps/api/services/cache.test.ts`, `apps/api/services/config.test.ts`],
  },
  // postgres.js reads a PG* variable for each of its options when it builds a client, which the
  // host pool's test does without connecting.
  { flags: [`--allow-env=PG*`], paths: [`libs/server/db/host-sql.test.ts`] },
  // The chat starter's test runs one pass of the real `main` against a held engine, which reads the
  // brief templates and builds a client, which reads PG* variables, without connecting.
  {
    flags: [
      `--allow-env=PG*`,
      `--allow-read=deno.jsonc,infra/systemd,libs/server/engine-runs,tests`,
      `--allow-write=tests`,
    ],
    paths: [`infra/scripts/engine-chat.test.ts`],
  },
  // The starter's test renders the planning brief from its file.
  {
    flags: [`--allow-read=libs/server/engine-queue/plan-brief.md`],
    paths: [`libs/server/engine-queue/starter.test.ts`],
  },
  // The retro's test renders the shipped retro brief from its file.
  {
    flags: [`--allow-read=libs/server/engine-lessons/retro-brief.md`],
    paths: [`libs/server/engine-lessons/retro.test.ts`],
  },
  // The retro role's test compares its table list with the brief and the schema.
  {
    flags: [
      `--allow-read=libs/server/engine-lessons/retro-brief.md,libs/server/db/schema.sql`,
    ],
    paths: [`libs/server/engine-lessons/retro-role.test.ts`],
  },
  // The direction review's test reads the shipped direction brief.
  {
    flags: [`--allow-read=libs/server/engine-review/direction-brief.md`],
    paths: [`libs/server/engine-review/direction.test.ts`],
  },
  // The chat starter's test renders the chat briefs from their files.
  {
    flags: [
      `--allow-read=libs/server/engine-runs/chat-brief.md,libs/server/engine-runs/chat-follow-up.md,libs/server/engine-runs/chat-general.md`,
    ],
    paths: [`libs/server/engine-runs/chat-starter.test.ts`],
  },
  // The harness's test reads the shipped harness, every brief a run gets, the lead brief's page,
  // and the deploy's include list with the scripts the lead brief names under the install.
  {
    flags: [
      `--allow-read=harness,docs/engine-lead-brief.md,infra/deploy/include.txt,infra/scripts/engine-agent-run.ts,infra/scripts/engine-facts.ts,libs/server/engine-queue/lead-brief.md,libs/server/engine-queue/plan-brief.md,libs/server/engine-lessons/retro-brief.md,libs/server/engine-runs/chat-brief.md,libs/server/engine-runs/chat-follow-up.md,libs/server/engine-runs/chat-general.md,libs/server/engine-review/direction-brief.md`,
    ],
    paths: [`libs/server/engine-runs/harness.test.ts`],
  },
  // Fresh reads its build id from DENO_DEPLOYMENT_ID, GITHUB_SHA or CI_COMMIT_SHA when it loads.
  // The stage test reads apps/mpa/routes to build the website from its route files.
  {
    flags: [
      `--allow-env=DENO_DEPLOYMENT_ID,GITHUB_SHA,CI_COMMIT_SHA`,
      `--allow-read=.`,
    ],
    paths: [`apps/mpa`],
    heavy: true,
    ignore: [`apps/mpa/changelog-start.test.ts`],
  },
  {
    flags: [`--allow-env=GIT_DIR`, `--allow-read`, `--allow-write`, `--allow-run=git`],
    paths: [`apps/mpa/changelog-start.test.ts`],
  },
  // The rescue of a run's unpushed work pushes with real git in a temporary home, the close-out
  // after a merge removes worktrees and branches there, and the scratch code locks and clears its
  // folders there.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=git`],
    paths: [
      `libs/server/engine-queue/rescue.test.ts`,
      `libs/server/engine-queue/close-out.test.ts`,
      `libs/server/engine-queue/scratch-tree.test.ts`,
      `libs/server/engine-queue/scratch-leftovers.test.ts`,
      `libs/server/engine-queue/git-local.test.ts`,
    ],
    heavy: true,
  },
  // The pin bump, the merge of main, a release's bump and its tag push with real git in a
  // temporary home.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=git,timeout`],
    paths: [
      `libs/server/engine-queue/pin-bump.test.ts`,
      `libs/server/engine-queue/library-unlink.test.ts`,
      `libs/server/engine-queue/library-upgrade-bump.test.ts`,
      `libs/server/engine-queue/merge-main.test.ts`,
      `libs/server/engine-queue/merge-train.test.ts`,
      `libs/server/engine-docs/publish.test.ts`,
      `libs/server/engine-queue/release-batch.test.ts`,
      `libs/server/engine-queue/release-bump.test.ts`,
    ],
    heavy: true,
  },
  // Release tag tests prepend a fake `gh` directory to `PATH` so the dotfiles git guard allows
  // fetching `refs/pull/7/head` from the fixture's local bare remote.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=git,timeout`, `--allow-env=PATH`],
    paths: [`libs/server/engine-queue/release-tag.test.ts`],
    heavy: true,
  },
  // Settles a real `bun.lock` conflict with real `bun` when installed on the host.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-env=HOME,PATH`, `--allow-run=git,timeout`],
    paths: [`libs/server/engine-queue/bun-lock-real.test.ts`],
    heavy: true,
  },
  // Chat image tests use a temporary folder and require real vips in CI.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=vips,vipsheader`, `--allow-env=CI`],
    paths: [`libs/server/engine-runs/chat-images-strip.test.ts`],
  },
  // The message and fetch hooks run in a real `sh`, the message one against temporary files.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=sh`],
    paths: [`libs/server/engine-runs/message-hook.test.ts`],
  },
  // Each test below reads files, so it runs with its own read grant.
  {
    flags: [`--allow-read=apps,libs`],
    paths: [
      `tests/spacing.test.ts`,
      `tests/test-catalog-boundary.test.ts`,
      `tests/dependency-order.test.ts`,
    ],
  },
  {
    flags: [`--allow-read=apps,libs/ui`],
    paths: [`tests/ui-boundary.test.ts`, `tests/no-direct-date-format.test.ts`],
  },
  {
    flags: [`--allow-read=apps/api`],
    paths: [
      `tests/api-error-shape.test.ts`,
      `tests/api-spa-switch.test.ts`,
      `tests/api-notes-switch.test.ts`,
      `tests/api-demo-admin-switch.test.ts`,
      `tests/api-handler-registration.test.ts`,
    ],
  },
  {
    flags: [`--allow-read=apps/api,apps/worker`],
    paths: [`tests/api-files-switch.test.ts`],
  },
  {
    flags: [
      `--allow-read=deno.jsonc,Dockerfile.base,apps/api/dockerfile.node,apps/api/dockerfile.bun,apps/mpa/dockerfile.node,apps/mpa/dockerfile.bun`,
    ],
    paths: [`tests/dockerfile-base.test.ts`],
  },
  {
    flags: [`--allow-read=deno.jsonc,deno.lock`],
    paths: [`tests/dependency-age.test.ts`],
  },
  {
    flags: [`--allow-read=.dockerignore,.gitignore,infra/deploy/include.txt`],
    paths: [`tests/dockerignore.test.ts`, `tests/gitignore.test.ts`],
  },
  {
    flags: [`--allow-read=LICENSE,LICENSES,README.md`],
    paths: [`tests/licence.test.ts`],
  },
  {
    flags: [`--allow-read=.`, `--allow-run=git`],
    paths: [`tests/private-names.test.ts`],
  },
  // The repository rules below read the code, the pipelines, the compose files and the docs.
  {
    flags: [
      `--allow-read=apps,libs,e2e,docs,deno.jsonc,Dockerfile.base,.dockerignore,.gitignore,infra/backup/end-access.sql,infra/deploy/include.txt,infra/compose,infra/configs/garage.toml,infra/postgres,infra/envs/.env.example,infra/scripts/e2e-local.sh,infra/configs/glitchtip-db.sql,infra/agents,.woodpecker,tests,playwright.config.ts`,
    ],
    paths: [
      `tests/api-operation-budget.test.ts`,
      `tests/brand-fonts.test.ts`,
      `tests/compose-assetlinks.test.ts`,
      `tests/console-calls.test.ts`,
      `tests/layer-boundary.test.ts`,
      `tests/native-apps.test.ts`,
      `tests/nginx-cache.test.ts`,
      `tests/realtime-listeners.test.ts`,
      `tests/restore-access.test.ts`,
      `tests/tasks-doc.test.ts`,
      `tests/ui-arrows.test.ts`,
    ],
  },
  {
    flags: [`--allow-read=infra/compose,infra/configs,tests`, `--allow-write=tests`],
    paths: [`tests/compose-settings.test.ts`],
  },
  // Runs the key commands of docs/deploy.md in a real `sh`.
  {
    flags: [`--allow-read=docs/deploy.md,tests`, `--allow-write=tests`, `--allow-run=sh`],
    paths: [`tests/deploy-keys.test.ts`],
  },
  { flags: [`--allow-read=.`], paths: [`tests/deploy-list.test.ts`] },
  {
    flags: [`--allow-read=.`, `--allow-run=git`],
    paths: [`tests/no-lib-back-imports.test.ts`, `tests/deno-version.test.ts`],
  },
  // Each starts child `deno` processes.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-env`, `--allow-run=deno`],
    paths: [
      `tests/test-locks.test.ts`,
      `tests/root-tasks.test.ts`,
      `tests/worker-demo-admins.test.ts`,
    ],
  },
  // Also lists the tracked files with git.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-env`, `--allow-run=deno,git`],
    paths: [`tests/affected-graph.test.ts`],
  },
  {
    flags: [
      `--allow-read=.woodpecker,infra/backup,infra/compose/compose.shared.yml,infra/scripts/e2e-local.sh,tests`,
      `--allow-write=tests`,
      `--allow-run=bash`,
    ],
    paths: [`tests/backup-files.test.ts`, `tests/runtimes-smoke.test.ts`],
  },
  { flags: [], paths: [`tests/stack-database.test.ts`] },
  {
    flags: [`--allow-read=infra/compose,infra/configs/garage.toml,apps/worker/+main.ts`],
    paths: [
      `tests/compose-migrate.test.ts`,
      `tests/compose-mpa.test.ts`,
      `tests/compose-oauth.test.ts`,
      `tests/compose-api-env.test.ts`,
      `tests/compose-exposure.test.ts`,
      `tests/compose-admin.test.ts`,
      `tests/compose-host-redirects.test.ts`,
      `tests/compose-runtime.test.ts`,
      `tests/compose-deno-dir.test.ts`,
      `tests/compose-profiles.test.ts`,
      `tests/compose-images.test.ts`,
    ],
  },
  {
    flags: [
      `--allow-read=infra/compose,infra/postgres,infra/ci/tools.dockerfile,infra/envs/.env.example,infra/scripts/e2e-local.sh,tests/engine-systemd/proof.sh,.woodpecker/ci.yml,.woodpecker/ci-browser.yml,.woodpecker/e2e-nightly.yml,docs/handoff.md,docs/woodpecker-ci-setup.md`,
    ],
    paths: [`tests/compose-postgres.test.ts`],
  },
  {
    flags: [`--allow-read=infra/compose,infra/configs/glitchtip-db.sql,infra/envs/.env.example`],
    paths: [`tests/compose-errors.test.ts`],
  },
  {
    flags: [
      `--allow-read=infra/compose,infra/configs,infra/backup`,
      `--allow-run=sh`,
    ],
    paths: [
      `tests/compose-monitoring.test.ts`,
      `tests/monitoring-alerts.test.ts`,
    ],
  },
  // Starts the browser tests' proxy between two servers of its own.
  {
    flags: [`--allow-net=127.0.0.1`, `--allow-read`, `--allow-run=deno`],
    paths: [`tests/e2e-proxy.test.ts`],
  },
  // Compares the migrations with the ones git holds on the base branch.
  {
    flags: [
      `--allow-read=libs/server/db/migrations`,
      `--allow-run=git`,
      `--allow-env=CI_PIPELINE_EVENT,CI_COMMIT_TARGET_BRANCH`,
    ],
    paths: [`tests/migration-names.test.ts`],
  },
  {
    flags: [`--allow-read=docs`],
    paths: [`tests/docs-map.test.ts`],
  },
  {
    flags: [`--allow-read=infra/agents`],
    paths: [`tests/self-improve-brief.test.ts`],
  },
  // infra/scripts' tests, with the reads its host scripts need and the docs their tasks name.
  {
    flags: [
      `--allow-read=infra/envs,infra/compose/compose.shared.yml,deno.jsonc,tests,libs/server/engine-queue/lead-brief.md,libs/server/engine-lessons/retro-brief.md,infra/systemd,docs,infra/scripts/init.ts`,
      `--allow-write=tests`,
      `--allow-run=git`,
      // vapid-keys-create.test.ts sets umask 022 so a file mode the code forgot shows up.
      `--allow-sys=umask`,
    ],
    paths: [`infra/scripts`],
    heavy: true,
    ignore: [
      `infra/scripts/video-cut-flow.test.ts`,
      `infra/scripts/engine-mirror.test.ts`,
      `infra/scripts/engine-import.test.ts`,
      `infra/scripts/engine-unit-failed.test.ts`,
      `infra/scripts/engine-alert.test.ts`,
      `infra/scripts/engine-dispatcher-failed.test.ts`,
      `infra/scripts/engine-db-env.test.ts`,
      `infra/scripts/engine-facts-exec.test.ts`,
      `infra/scripts/heavy.test.ts`,
      `infra/scripts/deploy-units.test.ts`,
      `infra/scripts/deploy-hold.test.ts`,
      `infra/scripts/engine-chat.test.ts`,
      `infra/scripts/deploy-lock.test.ts`,
      `infra/scripts/deploy-migrate.test.ts`,
      `infra/scripts/deploy-plan.test.ts`,
      `infra/scripts/engine-run-host.test.ts`,
      `infra/scripts/only-check.test.ts`,
      `infra/scripts/db-schema.test.ts`,
      `infra/scripts/affected.test.ts`,
      `infra/scripts/clock-check.test.ts`,
      `infra/scripts/test.test.ts`,
      `infra/scripts/engine-issue.test.ts`,
      `infra/scripts/engine-read-paths.test.ts`,
      `infra/scripts/engine-gh-shim.test.ts`,
      `infra/scripts/engine-account-shim.test.ts`,
      `infra/scripts/blog-social.test.ts`,
      `infra/scripts/check.test.ts`,
      `infra/scripts/compose-ask.test.ts`,
      `infra/scripts/oauth-callback.test.ts`,
      `infra/scripts/youtube-sign-in.test.ts`,
      `infra/scripts/linked.test.ts`,
    ],
  },
  // Open the sign-in scripts' callback on a loopback port and come back to it as the browser does.
  {
    flags: [`--allow-net=127.0.0.1`],
    paths: [`infra/scripts/oauth-callback.test.ts`, `infra/scripts/youtube-sign-in.test.ts`],
  },
  // Runs `sleep` as a command that misses its deadline, `printenv` to read what a command got.
  {
    flags: [`--allow-run=sleep,printenv`],
    paths: [`infra/scripts/compose-ask.test.ts`],
  },
  // Runs `deno task blog:social`, which grants its own permissions.
  {
    flags: [`--allow-run=deno`],
    paths: [`infra/scripts/blog-social.test.ts`],
  },
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-env`, `--allow-run=deno`],
    paths: [`infra/scripts/check.test.ts`],
  },
  // The issue task's test reads deno.jsonc's tasks and runs the task's main, which writes the
  // body's scan to a temporary folder of /tmp.
  {
    flags: [`--allow-read=deno.jsonc`, `--allow-write=/tmp`],
    paths: [`infra/scripts/engine-issue.test.ts`],
  },
  // The host's account files in a temp dir, and real `env` children started with a clean
  // environment while this process holds an API key.
  {
    flags: [
      `--allow-read`,
      `--allow-write`,
      `--allow-env=ANTHROPIC_API_KEY`,
      `--allow-run=/usr/bin/env,/usr/bin/which,/usr/bin/test`,
    ],
    paths: [`infra/scripts/engine-run-host.test.ts`],
  },
  // Runs the .only check as a Deno subprocess in a temporary git repository.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=git,deno`],
    paths: [`infra/scripts/only-check.test.ts`],
  },
  // Publishes and reads the schema branch in temporary git repositories.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=git,deno,bash`],
    paths: [`infra/scripts/db-schema.test.ts`],
  },
  // Maps changes in temporary git repositories, and runs the `affected` task itself.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=git,deno`],
    paths: [`infra/scripts/affected.test.ts`],
  },
  // Run the clock check and the test runners as Deno subprocesses in temporary git repositories.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=git,deno`],
    paths: [`infra/scripts/clock-check.test.ts`, `infra/scripts/test.test.ts`],
  },
  // Runs the engine tasks' read-paths script as a Deno subprocess.
  {
    flags: [`--allow-read`, `--allow-run=deno`],
    paths: [`infra/scripts/engine-read-paths.test.ts`],
  },
  // The deploy's units and hold scripts run under sh, in a temporary home.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=sh`],
    paths: [`infra/scripts/deploy-units.test.ts`, `infra/scripts/deploy-hold.test.ts`],
  },
  // Run the deploy's scripts as Deno subprocesses in scratch folders under tests/, with fake ssh and
  // docker first on PATH.
  {
    flags: [
      `--allow-read`,
      `--allow-write=tests`,
      `--allow-run=git,deno,sh,timeout`,
      `--allow-env=PATH`,
    ],
    paths: [
      `infra/scripts/deploy-lock.test.ts`,
      `infra/scripts/deploy-migrate.test.ts`,
      `infra/scripts/deploy-plan.test.ts`,
    ],
  },
  // Runs infra/scripts/heavy.sh against fake limiters in a temp dir, and reads deno.jsonc's tasks.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=bash`],
    paths: [`infra/scripts/heavy.test.ts`],
  },
  // Runs copies of e2e-local.sh and without-slot.sh in a temp dir, with fake tools first on PATH.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=bash`, `--allow-env=PATH`],
    paths: [`tests/e2e-local-slot.test.ts`],
  },
  // A fact command's real children: signalling their process group takes the whole `--allow-run`.
  // The script writes its pid to a file in /tmp.
  {
    flags: [`--allow-run`, `--allow-env`, `--allow-read=/tmp`, `--allow-write=/tmp`],
    paths: [`infra/scripts/engine-facts-exec.test.ts`],
  },
  // The units' failure handlers, alarm and database wrapper run under sh with fake tools, in a
  // temporary home, folder or installation.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=sh`],
    paths: [
      `infra/scripts/engine-unit-failed.test.ts`,
      `infra/scripts/engine-alert.test.ts`,
      `infra/scripts/engine-dispatcher-failed.test.ts`,
      `infra/scripts/engine-db-env.test.ts`,
    ],
  },
  // Build SQLite files like the old engine's, transcripts, and checkouts, in a temporary directory.
  {
    flags: [`--allow-read`, `--allow-write`],
    paths: [
      `infra/scripts/engine-mirror.test.ts`,
      `infra/scripts/engine-import.test.ts`,
      `libs/server/engine-projects/checkouts.test.ts`,
    ],
  },
  // The docker shim's tests run `sh`, the shim, fake binaries and Deno in a temporary directory.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run`],
    paths: [`libs/server/engine-runs/docker-label.test.ts`],
  },
  // The gh and account shims' tests run them under `sh` with fake binaries in a temporary
  // directory.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=/bin/sh`],
    paths: [`infra/scripts/engine-gh-shim.test.ts`, `infra/scripts/engine-account-shim.test.ts`],
  },
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-env`, `--allow-run=deno`],
    paths: [`tests/db-reset-main.test.ts`],
  },
  {
    flags: [`--allow-read=apps/spa,docs/offline.md`],
    paths: [`tests/offline-removal.test.ts`],
  },
  {
    flags: [`--allow-read=apps/spa`],
    paths: [`tests/realtime-removal.test.ts`, `tests/spa-reads.test.ts`],
  },
  {
    flags: [
      `--allow-read=apps/spa,tests`,
      `--allow-write=tests`,
      `--allow-run=sh`,
    ],
    paths: [`tests/spa-runtime-config.test.ts`],
  },
  {
    flags: [
      `--allow-read=apps/spa,tests,.woodpecker/release.yml`,
      `--allow-write=tests`,
      `--allow-run=sh`,
    ],
    paths: [`tests/spa-sourcemaps.test.ts`],
  },
  {
    flags: [
      `--allow-read=.woodpecker,e2e,docs/browser-tests.md,docs/woodpecker-ci-setup.md,Dockerfile.base,apps/api/dockerfile,apps/admin/dockerfile.prod,apps/spa/dockerfile.prod,apps/mpa/dockerfile.prod,deno.jsonc,playwright.config.ts,infra/scripts/e2e-local.sh`,
      `--allow-run=bash`,
    ],
    paths: [`tests/ci-browser-tests.test.ts`],
  },
  {
    flags: [`--allow-read=.woodpecker`],
    paths: [`tests/ci-git-fetch.test.ts`],
  },
  // Runs the Postgres service's entrypoint with fake tools in a scratch folder under tests/.
  {
    flags: [`--allow-read=.woodpecker,tests`, `--allow-write=tests`, `--allow-run=bash`],
    paths: [`tests/ci-postgres.test.ts`],
  },
  {
    flags: [`--allow-read=.woodpecker,infra/ci`, `--allow-run=sh`],
    paths: [`tests/ci-tools.test.ts`, `tests/ci-runtimes.test.ts`, `tests/release-private.test.ts`],
  },
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=bash,git`, `--allow-env=PATH`],
    paths: [`tests/release-translations.test.ts`],
  },
  {
    flags: [
      `--allow-read=.github/workflows,.woodpecker,/tmp`,
      `--allow-write=/tmp`,
      `--allow-env=PATH`,
      `--allow-run=bash`,
    ],
    paths: [`tests/github-ci-workflow.test.ts`],
  },
  // Reads every file git tracks (docs/ids.md), which `git ls-files` lists.
  {
    flags: [`--allow-read=.`, `--allow-write=tests`, `--allow-run=git`],
    paths: [`tests/no-uuid-v4.test.ts`],
  },
  // Reads every file git tracks, for the product's old name.
  { flags: [`--allow-read=.`, `--allow-run=git`], paths: [`tests/no-old-name.test.ts`] },
  // Reads every TypeScript file git tracks, which `git ls-files` lists.
  {
    flags: [`--allow-read=apps,libs,e2e,tests,playwright.config.ts`],
    paths: [`tests/no-issue-numbers-in-comments.test.ts`],
  },
  // Reads the list of files git tracks, for a Playwright configuration nobody listed.
  {
    flags: [`--allow-read=e2e,infra/scripts/e2e-local.sh,tests/runtimes/smoke.sh`],
    paths: [`tests/e2e-run-scripts.test.ts`],
  },
  { flags: [`--allow-read=e2e`], paths: [`tests/e2e-spec-location.test.ts`] },
  {
    flags: [`--allow-read=.`, `--allow-env`, `--allow-sys`, `--allow-run=git`],
    paths: [`tests/playwright-retries.test.ts`],
  },
  // Looks for Dockerfiles in every directory.
  { flags: [`--allow-read=.`], paths: [`tests/dockerfiles.test.ts`] },
  // Walks a tree of its own in a temp folder.
  { flags: [`--allow-read`, `--allow-write`], paths: [`tests/source-files.test.ts`] },
  { flags: [], paths: [`tests/load/group-plan.test.ts`] },
  // Pushes from a git repository of its own in a temp folder, with a fake deno first on PATH.
  {
    flags: [
      `--allow-read`,
      `--allow-write`,
      `--allow-run=git`,
      `--allow-env=PATH,HOME,DENO_DIR,XDG_CACHE_HOME`,
    ],
    paths: [`tests/pre-push-hook.test.ts`],
  },
  // Runs a copy of e2e-local.sh in a temp folder, with fake commands first on PATH.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=bash`, `--allow-env=PATH`],
    paths: [`tests/e2e-local-install.test.ts`, `tests/linked-packages.test.ts`],
  },
  {
    flags: [
      `--allow-read`,
      `--allow-write`,
      `--allow-run=git,deno`,
      `--allow-env=PATH,HOME,DENO_DIR,XDG_CACHE_HOME`,
    ],
    paths: [`infra/scripts/linked.test.ts`],
  },
  // The Lighthouse step's rounds run run.sh itself, with fake servers and a fake Lighthouse CI.
  {
    flags: [`--allow-read`, `--allow-write`, `--allow-run=bash`, `--allow-env=PATH`],
    paths: [`tests/lighthouse-rounds.test.ts`],
  },
  // The catalogs, and the apps' and libraries' sources for the keys they name.
  { flags: [`--allow-read=i18n,apps,libs`], paths: [`i18n`], ignore: [`i18n/pending.test.ts`] },
  // Creates a temporary flat catalog folder to test collectCatalogProblems.
  { flags: [`--allow-read`, `--allow-write`], paths: [`i18n/pending.test.ts`] },
]

/**
 * The `deno test` arguments of a group, for the given paths (all of the group's by default). The
 * `related` flags apply only to a group that `selectable` allows; any other runs whole.
 */
export function testArgs(
  group: TestGroup,
  paths = group.paths,
  extra: string[] = [],
  related: string[] = [],
): string[] {
  const ignore = group.ignore?.length ? [`--ignore=${group.ignore.join(`,`)}`] : []
  return [
    `test`,
    `--no-prompt`,
    ...group.serial || group.oneFileAtATime ? [] : [`--parallel`],
    ...group.flags,
    ...ignore,
    ...extra,
    ...selectable(group) ? related : [],
    ...paths,
  ]
}

function covers(root: string, path: string): boolean {
  return path === root || path.startsWith(`${root}/`)
}

function cleanPath(path: string): string {
  return path.replace(/^\.\//, ``).replace(/\/$/, ``)
}

/** The group whose paths hold `path` and do not ignore it. Undefined when no group tests it. */
export function groupOf(path: string): TestGroup | undefined {
  const clean = cleanPath(path)
  return GROUPS.find((group) =>
    group.paths.some((root) => covers(root, clean)) &&
    !group.ignore?.some((ignored) => covers(ignored, clean))
  )
}

/**
 * Test files that tasks of their own run: `test:integration`, `test:files`, and `video:test`, which
 * needs ffmpeg (CI step `video`).
 */
export const ELSEWHERE = [
  `tests/integration`,
  `tests/files`,
  `infra/scripts/video-cut-flow.test.ts`,
]

/** The files among `files` that no group tests and no other task runs. */
export function ungrouped(files: string[]): string[] {
  return files.filter((file) =>
    !groupOf(file) && !ELSEWHERE.some((root) => covers(root, file.replace(/^\.\//, ``)))
  )
}

/**
 * Changes the import graph cannot see, besides any `deno.json` or `deno.jsonc`: files tests read
 * from disk, and what sets up the run. A pull request that changes one runs every test.
 */
export const RUN_ALL = [
  `deno.lock`,
  `package.json`,
  `.woodpecker`,
  `libs/server/db/migrations`,
  `libs/server/db/schema.sql`,
  `libs/server/blog/seed-posts`,
  `e2e/fixtures`,
  `apps/mpa/testdata`,
  `infra/scripts/ci-files.ts`,
  `infra/scripts/test.ts`,
  `infra/scripts/test-integration.ts`,
  `infra/scripts/test-locks.ts`,
  `infra/bin`,
  `infra/scripts/account-shim.sh`,
  `infra/scripts/engine-db-env.sh`,
  `infra/scripts/db-schema.ts`,
  `infra/scripts/db-migrate.ts`,
  `infra/scripts/migration-run.ts`,
  `infra/scripts/rollback-newsletter.sh`,
  `tests/engine-systemd/checkout.sh`,
]

/** Whether a change to `path` runs every test. */
export function runsAll(path: string): boolean {
  return /(^|\/)deno\.jsonc?$/.test(path) || RUN_ALL.some((root) => covers(root, path))
}

/**
 * Whether a pull request may run only the files of `group` whose imports reach a change: it runs no
 * program and reads or preloads nothing from disk but what `runsAll`, so its imports are all it
 * depends on.
 */
export function selectable(group: TestGroup): boolean {
  return group.flags.every((flag) =>
    flag.startsWith(`--allow-env`) ||
    flag.startsWith(`--allow-read=`) &&
      flag.slice(`--allow-read=`.length).split(`,`).every(runsAll) ||
    flag.startsWith(`--preload=`) && runsAll(flag.slice(`--preload=`.length))
  )
}

/** A file a pull request changes, and whether its head deleted it. */
export interface Change {
  path: string
  deleted: boolean
}

/** The changes in the output of `git diff --name-status --no-renames -z`. */
export function changesOf(output: string): Change[] {
  const fields = output.split(`\0`)
  const changes: Change[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    changes.push({ path: fields[i + 1], deleted: fields[i] === `D` })
  }
  return changes
}

/** Why every test runs for `changes`, or undefined when only the files they reach need to. */
export function runAllReason(changes: Change[]): string | undefined {
  const unseen = changes.find((change) => runsAll(change.path))
  if (unseen) return `${unseen.path} changed, which the import graph cannot see`
  if (!changes.some((change) => !change.deleted)) return `no changed file is left to trace`
}

/** Runs `git <args>` and returns its stdout; throws with its stderr when it fails. */
export async function git(args: string[]): Promise<string> {
  const { success, stdout, stderr } = await new Deno.Command(`git`, { args }).output()
  const decoder = new TextDecoder()
  if (!success) throw new Error(`git ${args[0]} failed: ${decoder.decode(stderr).trim()}`)
  return decoder.decode(stdout)
}

/**
 * The `--related` flags that limit a Woodpecker pull request's tests to the files whose imports
 * reach a change, or none to run every test; on a pull request, with a note for the log that
 * says which.
 *
 * The changes are the diff between the head and the target branch's tip, which also counts the
 * target's newer changes: a test whose imports reach neither runs the same code the target
 * already passed. The tip is `refs/remotes/origin/<target>`, which Woodpecker's clone step
 * fetches on a `pull_request` event (`fetch_target_branch` in `.woodpecker/ci.yml`): no later
 * step fetches, so this function uses no network.
 * Title edits have no target ref. Use the forge list only when every path still exists
 * in this checkout. Missing paths may be deletions, renames or a stale list.
 * On a pull request, a git failure throws rather than quietly running every
 * test, so a broken clone shows up as a red step. `env` and `run` stand in for the process's in
 * tests.
 */
export async function relatedFlags(
  env = (name: string) => Deno.env.get(name),
  run = git,
): Promise<{ flags: string[]; note?: string }> {
  const event = env(`CI_PIPELINE_EVENT`)
  const target = env(`CI_COMMIT_TARGET_BRANCH`)
  if (!target) return { flags: [] }
  let changes: Change[]
  try {
    if (event === `pull_request_metadata`) {
      const files = changedFiles(env(`CI_PIPELINE_FILES`))
      if (!files) return { flags: [] }
      const tracked = new Set((await run([`ls-files`, `-z`])).split(`\0`))
      if (files.some((file) => !file || !tracked.has(file))) return { flags: [] }
      changes = files.map((path) => ({ path, deleted: false }))
    } else if (event === `pull_request`) {
      const ref = `refs/remotes/origin/${target}`
      changes = changesOf(await run([`diff`, `--name-status`, `--no-renames`, `-z`, ref, `HEAD`]))
    } else return { flags: [] }
  } catch (error) {
    throw new Error(
      `cannot find the files this pull request changed: ${(error as Error).message}`,
      { cause: error },
    )
  }
  const reason = runAllReason(changes)
  if (reason) return { flags: [], note: `every test runs: ${reason}` }
  return {
    flags: changes.filter((change) => !change.deleted).map((change) => `--related=${change.path}`),
    note: `only the tests whose imports reach the ${changes.length} changed files run`,
  }
}

/**
 * The number of test files `deno test` ran, read from its `running N tests from` lines and, under
 * `--parallel`, which prints none, from the `./file => test` prefix of its result lines.
 */
export function filesRun(output: string): number {
  const lines = output.replace(ANSI, ``)
    .matchAll(/^(?:running \d+ tests? from (\S+)|(\.\/\S+) => )/gm)
  return new Set(Array.from(lines, ([, serial, parallel]) => serial ?? parallel)).size
}

/** The log line that says how many of `total` test files ran and how many were skipped. */
export function filesLine(task: string, run: number, total: number): string {
  return `${task}: ${run} of ${total} test files ran; ${total - run} skipped, ` +
    `their imports reach no change`
}

/**
 * Every `*.test.ts` and `*.test.tsx` file git tracks or would track: new files count, and ignored
 * folders (`node_modules`, `.volumes`, build output) do not.
 */
export async function testFiles(): Promise<string[]> {
  const files = await git([
    `ls-files`,
    `-z`,
    `-co`,
    `--exclude-standard`,
    `*.test.ts`,
    `*.test.tsx`,
  ])
  return files.split(`\0`).filter(Boolean)
}

/** Test and step counts read from `deno test` summary lines. */
export interface Totals {
  passed: number
  failed: number
  ignored: number
  steps: number
}

// deno-lint-ignore no-control-regex -- \x1b (ESC) starts the colour codes this strips
const ANSI = /\x1b\[[0-9;]*m/g

/** Adds up the counts of every `ok | … passed …` or `FAILED | …` line in `output`. */
export function totalsOf(output: string): Totals {
  const totals: Totals = { passed: 0, failed: 0, ignored: 0, steps: 0 }
  for (const line of output.replace(ANSI, ``).split(`\n`)) {
    if (!/^(ok|FAILED) \| /.test(line)) continue
    for (
      const [, count, kind, steps] of line.matchAll(
        /(\d+) (passed|failed|ignored)(?: \((\d+) steps?\))?/g,
      )
    ) {
      totals[kind as `passed` | `failed` | `ignored`] += Number(count)
      if (kind === `passed`) totals.steps += Number(steps ?? 0)
    }
  }
  return totals
}

const PASSED = / \.\.\. ok \(/
const BLOCK_START = /^------- (post-test )?output -------$/
const BLOCK_END = /^----- (post-test )?output end -----$/

/**
 * The output of a failed group without what passed: the result lines of passing tests and steps,
 * the output those tests printed, the "running N tests" headers and the "Check" lines. Failed tests,
 * their output,
 * the ERRORS section and anything else stay.
 */
export function failuresOf(output: string): string {
  // Lines, with each output block gathered into one entry; a block belongs to the result line
  // that follows it.
  const entries: string[][] = []
  let block: string[] | undefined
  for (const line of output.split(`\n`)) {
    const plain = line.replace(ANSI, ``)
    if (block) {
      block.push(line)
      if (BLOCK_END.test(plain)) block = undefined
    } else if (BLOCK_START.test(plain)) entries.push(block = [line])
    else entries.push([line])
  }
  const kept = entries.filter((entry, index) => {
    const plain = entry[0].replace(ANSI, ``)
    if (entry.length > 1 || BLOCK_START.test(plain)) {
      const result = entries.slice(index + 1).find((next) => next.length === 1)?.[0] ?? ``
      return !PASSED.test(result.replace(ANSI, ``))
    }
    return !PASSED.test(plain) && !/ \.\.\.$/.test(plain) && !/^Check /.test(plain) &&
      !/^running \d+ tests? from /.test(plain)
  })
  return kept.flat().join(`\n`).replace(/\n{3,}/g, `\n\n`).trim()
}

/** What a test file says it skipped on this machine: the lines it prints that start `Skipped: `. */
export function skipNotes(output: string): string[] {
  return output.replace(ANSI, ``).split(`\n`).filter((line) => line.startsWith(`Skipped: `))
}

/**
 * The locale every test run gets, whatever the machine's, so a test that formats through the
 * default locale sees the same result everywhere. CI's image sets no locale: `Intl` formats as
 * `en-US` there already, and this only turns its `navigator.language` from `en-US-u-va-posix`
 * into `en-US`. The image lacks this locale, so a shell a test starts may warn about it on stderr.
 */
export const LOCALE_ENV = { LANG: `en_US.UTF-8`, LC_ALL: `en_US.UTF-8` }

/**
 * The names of the tests `deno test` output reports as running for long and never as finished.
 * Deno's warning names no file, so a name stays listed until it has as many results as warnings of
 * one age, the last of them after its last warning. A result in milliseconds is a quick namesake's.
 */
export function unfinishedTests(output: string): string[] {
  const tests = new Map<string, { ages: Map<string, number>; results: number; after: boolean }>()
  const finish = (name: string) => {
    const test = tests.get(name)
    if (!test) return
    test.results++
    test.after = true
  }
  // A serial run glues a warning to the open `name ...` line, and then prints a bare ` ok (…)`.
  let open: string | undefined
  for (const line of output.replace(ANSI, ``).split(`\n`)) {
    const warned = line.indexOf(`' has been running for over (`)
    if (warned < 0) {
      const result = line.match(/^(?:\.\/\S+ => )?(.*) \.\.\. (?:ok|FAILED) \((?!\d+ms\))/)
      if (result) finish(result[1])
      else if (open !== undefined && /^ (?:ok|FAILED) \((?!\d+ms\))/.test(line)) {
        finish(open)
        open = undefined
      }
      continue
    }
    const head = line.slice(0, warned)
    const glue = head.indexOf(` ...'`)
    if (glue < 0 && !head.startsWith(`'`)) continue
    // Glued to a step's line, the next bare result is the step's: its indented name is no test's.
    if (glue >= 0) open = head.slice(0, glue)
    const name = head.slice(glue < 0 ? 1 : glue + ` ...'`.length)
    const age = line.slice(line.indexOf(`(`, warned))
    const test = tests.get(name) ?? { ages: new Map(), results: 0, after: false }
    test.ages.set(age, (test.ages.get(age) ?? 0) + 1)
    test.after = false
    tests.set(name, test)
  }
  return [...tests].filter(([, { ages, results, after }]) =>
    !after || results < Math.max(...ages.values())
  ).map(([name]) => name)
}

function inCI(env = (name: string) => Deno.env.get(name)): boolean {
  const ci = env(`CI`)
  return ci === `true` || ci === `woodpecker`
}

/** In CI's `deno task check`, this runner starts the type check, so it knows when that ends. */
export function runsTypeCheck(env = (name: string) => Deno.env.get(name)): boolean {
  return inCI(env) && env(`CHECK_WORKSPACE_TYPES`) === `true`
}

/** The worker limit for a CI unit group. Local runs inherit Deno's settings. */
export function runEnv(
  env = (name: string) => Deno.env.get(name),
): Record<string, string> | undefined {
  if (!inCI(env)) return
  const workers = env(`TEST_WORKERS`) ?? ``
  return { DENO_JOBS: /^(?:[1-9]|1[0-2])$/.test(workers) ? workers : `4` }
}

/** The flags `CHECK_WORKSPACE_TYPES=true` adds. `env` stands in for the process's in tests. */
export function checkFlags(env = (name: string) => Deno.env.get(name)): string[] {
  // During `deno task check`, infra/scripts/type-check.ts already checks every test file.
  return env(`CHECK_WORKSPACE_TYPES`) === `true` ? [`--no-check`] : []
}

// Only a hung group should meet it: every integration file took 29 minutes on the busy CI host.
const GROUP_SECONDS = 2700
// A group that may only read files finishes in under 25 s on a loaded host.
const SMALL_GROUP_SECONDS = 120

/** How long `group` may run: the small limit when its flags grant nothing but reading files. */
export function groupSeconds(group: TestGroup): number {
  return group.flags.every((flag) => flag.startsWith(`--allow-read`))
    ? SMALL_GROUP_SECONDS
    : GROUP_SECONDS
}

/**
 * The sentence for a timed-out group when over a minute more than its limit of `seconds` passed:
 * the clock of `timeout` runs on while the processes are frozen, so it kills them on thaw.
 */
export function pausedNote(seconds: number, elapsedMs: number): string | undefined {
  if (elapsedMs <= (seconds + 60) * 1000) return
  const minutes = Math.round(elapsedMs / 60_000)
  return `The run was probably paused rather than hung: ${minutes} minutes passed. Run it again.`
}

/** Bound the process group and mark descendants that may start their own session. */
export async function runGroup(
  args: string[],
  mode: `capture` | `scoped` | `integration` | `related` = `scoped`,
  seconds = GROUP_SECONDS,
) {
  const capture = mode === `capture`
  const integration = mode === `integration` || mode === `related`
  const started = performance.now()
  const mark = `SEED_TEST_GROUP_${crypto.getRandomValues(new Uint8Array(16)).toHex()}`
  const child = new Deno.Command(`timeout`, {
    args: [`-s`, `KILL`, String(seconds), `deno`, ...args],
    env: {
      ...LOCALE_ENV,
      [mark]: `1`,
      ...(integration ? { ENV: `test` } : capture ? runEnv() : {}),
    },
    stdin: `inherit`,
    stdout: mode === `integration` ? `inherit` : `piped`,
    stderr: capture ? `piped` : `inherit`,
  }).spawn()
  // The parent may have exited while a detached worker still holds a pipe. Never wait for EOF
  // to start cleanup. Conversely, a timeout can close all pipes before this timer fires.
  let cleanup: Promise<void> | undefined
  const pipes = new AbortController()
  const stop = () => {
    cleanup ??= new Deno.Command(`timeout`, {
      args: [
        `-s`,
        `KILL`,
        `12`,
        `deno`,
        `run`,
        `--no-config`,
        `-A`,
        import.meta.resolve(`./test-capture.ts`),
        mark,
      ],
    }).output().then(({ success }) => {
      if (!success) console.error(`Could not stop every test group process`)
    }).finally(() => pipes.abort())
  }
  const deadline = setTimeout(stop, seconds * 1000)
  const slow = capture && setTimeout(
    () => console.log(`Still running after 2 min: deno ${args.join(` `)}`),
    120_000,
  )
  try {
    let output = ``
    let errors = ``
    // Stop reading even if a worker discarded the marker and kept a pipe open.
    if (mode !== `integration`) {
      const { signal } = pipes
      const [kept, shown] = capture ? [child.stdout] : child.stdout.tee()
      try {
        await Promise.all([
          kept.pipeThrough(new TextDecoderStream()).pipeTo(
            new WritableStream({
              write: (chunk) => {
                output += chunk
              },
            }),
            { signal },
          ),
          capture
            ? child.stderr.pipeThrough(new TextDecoderStream()).pipeTo(
              new WritableStream({
                write: (chunk) => {
                  errors += chunk
                },
              }),
              { signal },
            )
            : shown!.pipeTo(Deno.stdout.writable, {
              signal,
              preventClose: true,
              preventAbort: true,
            }),
        ])
      } catch (error) {
        if (error !== signal.reason) throw error
      }
    }
    const { success, code } = await child.status
    const elapsed = performance.now() - started
    const timedOut = (code === 124 || code === 137) && elapsed >= seconds * 1000
    if (timedOut) stop()
    if (timedOut) console.error(`Timed out after ${seconds}s: deno ${args.join(` `)}`)
    const paused = timedOut && pausedNote(seconds, elapsed)
    if (paused) console.error(paused)
    // Integration mode prints straight to the terminal, so there is no output to read names from.
    if (timedOut && mode !== `integration`) {
      const names = unfinishedTests(output)
      console.error(
        names.length
          ? `Unfinished tests:\n  ${names.join(`\n  `)}`
          : `No test reported running for over a minute.`,
      )
    }
    const timeoutOutput = timedOut ? output.slice(-4096) + errors.slice(-4096) : undefined
    return { success, code, output: output + errors, timeoutOutput }
  } finally {
    clearTimeout(deadline)
    if (slow) clearTimeout(slow)
    await cleanup
  }
}

/** The type check as this runner starts it; the argument tells it from a `ts:check` beside it. */
const TYPE_CHECK = [
  `run`,
  `--allow-read`,
  `--allow-run=deno`,
  `infra/scripts/type-check.ts`,
  `--from-tests`,
]

/** Concurrent groups, independent of the number of parallel workers inside each. */
export function groupJobs(env = (name: string) => Deno.env.get(name)): number {
  const groups = inCI(env) ? env(`TEST_GROUPS`) : undefined
  return groups && /^[1-6]$/.test(groups) ? Number(groups) : 2
}

/**
 * Run the parallel groups up to the host limit, then each serial group alone. `typeCheck` runs
 * beside them; no heavy or serial group starts before it ends.
 */
export async function runGroups<T>(
  run: (group: TestGroup) => Promise<T>,
  env = (name: string) => Deno.env.get(name),
  typeCheck?: () => Promise<void>,
) {
  const parallel = GROUPS.filter((group) => !group.serial)
  const serial = GROUPS.filter((group) => group.serial)
  const results: T[] = []
  let checking = typeCheck?.().finally(() => checking = undefined)
  const waiting = [...parallel]
  const worker = async () => {
    while (waiting.length) {
      const next = checking ? waiting.findIndex((group) => !group.heavy) : 0
      if (next < 0) {
        await checking
        continue
      }
      const [group] = waiting.splice(next, 1)
      results[parallel.indexOf(group)] = await run(group)
    }
  }
  await Promise.all(Array.from({ length: Math.min(groupJobs(env), parallel.length) }, worker))
  await checking
  for (const group of serial) results.push(await run(group))
  return { results, order: [...parallel, ...serial] }
}

/**
 * `deno test` flags whose value may come as the next argument (`--filter held`). Flags whose value
 * Deno takes only joined (`--ignore=…`, `--coverage=…`) are left out: Deno reads the next argument
 * after them as a path.
 */
const VALUE_FLAGS = new Set([
  `--filter`,
  `--reporter`,
  `--junit-path`,
  `--seed`,
  `--config`,
  `-c`,
  `--import-map`,
  `--lock`,
  `--location`,
  `--cert`,
  `--ext`,
  `--shard`,
  `--retry`,
  `--repeats`,
  `--related`,
  `--coverage-threshold`,
  `--preload`,
  `--require`,
  `--conditions`,
])

/**
 * Splits a task's arguments into the flags for `deno test` and the paths to run. An argument that
 * starts with `-` is a flag, and so is the value after a flag in `VALUE_FLAGS`, so
 * `--filter "held"` never counts as a path and `--filter --no-run` is a real run.
 */
export function splitArgs(args: string[]): { flags: string[]; paths: string[]; dryRun: boolean } {
  const flags: string[] = []
  const paths: string[] = []
  let dryRun = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (!arg.startsWith(`-`)) paths.push(arg)
    else if (VALUE_FLAGS.has(arg) && index + 1 < args.length) {
      flags.push(arg, args[++index])
    } else {
      if (arg === `--no-run`) dryRun = true
      flags.push(arg)
    }
  }
  return { flags, paths, dryRun }
}

/**
 * Why a `--filter` run that selected no test fails. `deno test` matches the filter against the
 * top-level test names only: a `describe` is one top-level test and its `it` blocks are its steps,
 * and a file with a top-level `beforeAll` or `afterAll` holds a single top-level test, `global`.
 */
export const FILTER_MISSED = `No test matched the filter, so none ran. deno test --filter ` +
  `matches only top-level names, never an it() inside a describe(). To run one nested test, ` +
  `mark it it.only for the run and remove the .only before you commit.`

/** `true` when `deno test` output selected no test at all: every one was filtered out. */
export function filterMissed(output: string): boolean {
  const { passed, failed, ignored } = totalsOf(output)
  return passed + failed + ignored === 0 && /\| \d+ filtered out/.test(output.replace(ANSI, ``))
}

/**
 * Runs the given paths, each with its group's permissions, printing everything as it comes. A
 * `--filter` that selects no test in any of them fails the run with `FILTER_MISSED`. `run` runs
 * `deno` with the given arguments.
 */
export async function runPaths(
  paths: string[],
  extra: string[],
  run: (
    args: string[],
    mode: `scoped`,
    seconds: number,
  ) => Promise<{ success: boolean; output: string; timeoutOutput?: string }> = runGroup,
): Promise<number> {
  const runs = new Map<TestGroup, string[]>()
  // Folder runs exclude the large DOM files from the app group. Schedule those files separately.
  const requested = new Set<string>()
  for (const path of paths) {
    const clean = cleanPath(path)
    if (!LARGE_DOM_FILES.includes(clean)) requested.add(path)
    for (const file of LARGE_DOM_FILES) {
      if (covers(clean, file)) requested.add(file)
    }
  }
  for (const path of requested) {
    const group = groupOf(path)
    if (!group) {
      console.error(`No test group covers ${path}; the groups are in infra/scripts/test.ts.`)
      return 2
    }
    runs.set(group, [...runs.get(group) ?? [], path])
  }
  let code = 0
  let output = ``
  for (const [group, groupPaths] of runs) {
    // A cold harness type check can exhaust the read-only group's entire execution budget.
    let flags = extra
    if (group.paths[0] === `libs/server/engine-runs/harness.test.ts`) {
      const execution = [`--no-check`]
      let split = true
      for (let i = 0; i < extra.length; i++) {
        const flag = extra[i]
        if (flag === `--no-run` || flag === `--no-check`) split = false
        if (/^--(?:no-)?check(?:=|$)/.test(flag)) continue
        execution.push(flag)
        if (VALUE_FLAGS.has(flag) && i + 1 < extra.length) execution.push(extra[++i])
      }
      if (split) {
        const args = testArgs(group, groupPaths, [`--no-run`, ...extra])
        const check = await run(args, `scoped`, GROUP_SECONDS)
        if (check.timeoutOutput !== undefined) console.error(`Harness type check timed out.`)
        if (!check.success) {
          code = 1
          continue
        }
        flags = execution
      }
    }
    const result = await run(testArgs(group, groupPaths, flags), `scoped`, groupSeconds(group))
    if (flags !== extra && result.timeoutOutput !== undefined) {
      console.error(`Harness test execution timed out.`)
    }
    if (!result.success) code = 1
    output += result.output
  }
  if (code === 0 && filterMissed(output)) {
    console.error(FILTER_MISSED)
    return 1
  }
  return code
}

/**
 * Runs every group, a few at a time, and prints failures and one summary line, or everything. The
 * `related` flags limit the groups that `selectable` allows.
 */
async function runAll(
  extra: string[],
  verbose: boolean,
  related: string[],
  preview = false,
): Promise<number> {
  const files = await testFiles()
  const missing = ungrouped(files)
  if (missing.length) {
    console.error(`No test group covers these files; add each to a group in infra/scripts/test.ts:`)
    for (const file of missing.sort()) console.error(`  ${file}`)
    return 2
  }
  const started = performance.now()
  const args = (group: TestGroup) =>
    preview
      ? testArgs(group, group.paths, [...extra, ...related])
      : testArgs(group, group.paths, extra, related)
  let typesFailed = false
  const checkTypes = async () => {
    const { success, output } = await runGroup(TYPE_CHECK, `capture`)
    typesFailed = !success
    if (typesFailed) console.log(output)
  }
  const { results, order } = await runGroups(
    (group) => runGroup(args(group), `capture`, groupSeconds(group)),
    undefined,
    runsTypeCheck() ? checkTypes : undefined,
  )
  let failed = 0
  results.forEach(({ success, output, timeoutOutput }, index) => {
    if (verbose) console.log(output)
    if (success) return
    if (!verbose) console.log(timeoutOutput ?? failuresOf(output))
    failed++
    console.log(`\nFailed: deno ${args(order[index]).join(` `)}\n`)
  })
  const output = results.map((result) => result.output).join(`\n`)
  if (related.length) {
    const count = filesRun(output)
    console.log(
      filesLine(
        preview ? `test:affected` : `test`,
        count,
        files.filter((file) => groupOf(file)).length,
      ),
    )
    if (preview && !failed && !count) {
      console.error(`No unit tests matched. Run deno task test to cover runtime dependencies.`)
      return 1
    }
  }
  if (!verbose) { for (const note of skipNotes(output)) console.log(note) }
  const totals = totalsOf(output)
  const seconds = Math.round((performance.now() - started) / 1000)
  const counts = `${totals.passed} passed (${totals.steps} steps) | ${totals.failed} failed` +
    (totals.ignored ? ` | ${totals.ignored} ignored` : ``)
  const failures = [
    ...typesFailed ? [`type check failed`] : [],
    ...failed ? [`${failed} of ${GROUPS.length} groups failed`] : [],
  ]
  console.log(
    failures.length
      ? `test: FAILED | ${counts} | ${failures.join(` | `)} | ${seconds}s`
      : `test: ok | ${counts} | ${GROUPS.length} groups | ${seconds}s`,
  )
  if (failed) console.log(`One file with all its output: deno task test <file>`)
  return failures.length ? 1 : 0
}

/** Local feedback only. Unlike CI, trace even the groups that also read files or run programs. */
async function preview(paths: string[]): Promise<number> {
  if (inCI() || Deno.env.get(`CI_PIPELINE_EVENT`) || !paths.length) {
    console.error(`Use deno task test:affected <changed file> ... locally only.`)
    return 2
  }
  const files = new Set((await git([`ls-files`, `-z`, `-co`, `--exclude-standard`])).split(`\0`))
  for (const deleted of (await git([`ls-files`, `-z`, `-d`])).split(`\0`)) files.delete(deleted)
  const changed = paths.map((path) => path.replace(/^\.\//, ``))
  const unsafe = changed.find((path) =>
    !files.has(path) || !/^(apps|libs)\/[\w./-]+\.tsx?$/.test(path) ||
    /[./-]config\.tsx?$/.test(path) || path === `apps/api/services/cache.ts` ||
    runsAll(path) || !groupOf(path)
  )
  if (unsafe !== undefined) {
    console.warn(`Cannot trace ${unsafe}. Running every unit test.`)
    return await runAll([], false, [])
  }
  console.warn(
    `Preview only. Static imports can miss runtime dependencies. Run deno task check before review.`,
  )
  const flags = changed.map((path) => `--related=${path}`)
  return await runAll([`--no-check`], false, flags, true)
}

if (import.meta.main) {
  if (Deno.args[0] === `--runs-all`) {
    const raw = await new Response(Deno.stdin.readable).text()
    console.log(raw.split(`\0`).some((path) => path.length > 0 && runsAll(path)) ? `true` : `false`)
    Deno.exit(0)
  }
  if (Deno.args[0] === `--affected`) Deno.exit(await preview(Deno.args.slice(1)))
  const verbose = Deno.args.includes(`--verbose`) || Deno.env.get(`CI`) === `true`
  const { flags: given, paths } = splitArgs(Deno.args)
  const extra = given.filter((arg) => arg !== `--verbose`)
  if (paths.length) Deno.exit(await runPaths(paths, extra))
  extra.push(...checkFlags())
  const { flags, note } = await relatedFlags()
  if (note) console.log(`test: ${note}`)
  Deno.exit(await runAll(extra, verbose, flags))
}
