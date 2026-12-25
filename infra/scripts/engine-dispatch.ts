/**
 * `deno task engine:dispatch`: the new engine's dispatcher (docs/engine-queue.md, "When a pass
 * runs"). Polls the mirror and runs one tick per pass in this process, wired as `engine:tick` wires
 * it, on one Postgres pool, then starts the lead runs the tick decided (`starter.ts`) and merges
 * the gate-passed PRs it found (`merge-green.ts`, through the same `gh` port). Runs until SIGINT or
 * SIGTERM, then ends the pass before its next phase and closes the pool. It is the only engine
 * command that starts runs from the queue or merges: beyond the tick's `gh` and `/usr/bin/cat` it
 * may run `systemctl`, which reads the old engine's state, `systemd-run`, which launches a run's
 * unit, the named Claude launcher for usage (`usage-reader.ts`), `git` and `deno`, which bump an app's
 * pins before a release wake (`pin-bump.ts`) and merge main into a conflicting gate-passed PR
 * (`merge-main.ts`), both in `~/.local/state/issuemill/pins`, where a recorded release's
 * bump (`release-bump.ts`) also runs its recipe under `timeout` after reading `jsr.io`, and its
 * checks before the tag (`release-tag.ts`), before it watches the tag's build and JSR and says on
 * the issue that the release is out (`release-publish.ts`); a failed release is resolved once its
 * bump PR is closed or its version is on JSR (`release-stop.ts`), and
 * `gitleaks`, which scans each test push asked for before it goes to the ntfy server: `ENGINE_NTFY_URL`, or else the
 * `NTFY_URL` of the account tokens file, whose host the task appends to its network permission
 * with that of `ENGINE_WOODPECKER_URL` (`engine-net-hosts.ts`). It reads the deploy
 * marker (`deploy-marker.ts`) and starts and merges nothing while a deploy runs. Under its unit's
 * watchdog it runs `systemd-notify` on polls outside a pass, at each pass start and every 10
 * minutes for the pass's first 2 hours. All beats stop while a merge chain part runs past 2 hours
 * ({@link watchdogBeat}, {@link loopDeps}). Once a day, before a pass, it sweeps the worktrees
 * of ended PRs (`close-out.ts`, `sweepWorktrees`). Once an hour, before a pass, it files a Seed
 * sync for an app far behind (`seed-sync.ts`) and a library upgrade for an app that misses one
 * (`library-upgrade.ts`). Each poll, pass or none, it records whether pushes
 * are on and sends the test pushes the API recorded
 * (`engine-pushes/state.ts`, docs/engine-pushes.md, "Push state and test pushes").
 *
 * @module
 */
import { delay } from "@std/async/delay"
import { fromFileUrl } from "@std/path"
import { type EnvReader, exitProcess, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { shutdownSignal } from "@spy4x/platform/server/shutdown-signal"
import {
  dailyWorktreeSweep,
  runningRuns,
  sweptRepos,
} from "../../libs/server/engine-queue/close-out.ts"
import { deployMarkerPath, deployRefusalAt } from "../../libs/server/engine-queue/deploy-marker.ts"
import {
  batchSessions,
  dispatch,
  type DispatcherDeps,
  mergeStep,
  readSignals,
  startingPass,
} from "../../libs/server/engine-queue/dispatcher.ts"
import { DiagnosticError } from "../../libs/server/engine-queue/failure.ts"
import { ghCli } from "../../libs/server/engine-queue/github.ts"
import { watchedRepos } from "../../libs/server/engine-queue/main-watch.ts"
import type { ConflictHold } from "../../libs/server/engine-queue/merge-green.ts"
import { mergeMainer } from "../../libs/server/engine-queue/merge-main.ts"
import { pinBumper } from "../../libs/server/engine-queue/pin-bump.ts"
import { releaseBumper } from "../../libs/server/engine-queue/release-bump.ts"
import { releasePublisher } from "../../libs/server/engine-queue/release-publish.ts"
import { releaseResolver } from "../../libs/server/engine-queue/release-stop.ts"
import { releaseTagger } from "../../libs/server/engine-queue/release-tag.ts"
import { runtimeScratchFiles, scrubbedRun } from "../../libs/server/engine-queue/scratch-tree.ts"
import {
  hostLibraryUpgradeDeps,
  hourlyLibraryUpgrades,
} from "../../libs/server/engine-queue/library-upgrade.ts"
import { hostSeedSyncDeps, hourlySeedSyncs } from "../../libs/server/engine-queue/seed-sync.ts"
import {
  LEAD_BRIEF_FILE,
  oldEngineState,
  PLAN_BRIEF_FILE,
  type StarterDeps,
} from "../../libs/server/engine-queue/starter.ts"
import { readParked, readRelations } from "../../libs/server/engine-queue/mirror.ts"
import {
  claimItem,
  claimParked,
  claimPlan,
  giveBackItem,
  giveBackParked,
  readBriefItem,
} from "../../libs/server/engine-queue/store.ts"
import { BRIEF_LESSON_KINDS, lessonKinds } from "../../libs/server/engine-lessons/lessons.ts"
import {
  type AccountExec,
  accountsRecorder,
  saveAccounts,
  usagePoll,
  usageRefresher,
  usageStore,
} from "../../libs/server/engine-queue/usage-reader.ts"
import { claudeCommand } from "../../libs/domain/engine/account.ts"
import { claudeAgent, offeredAccounts } from "../../libs/server/engine-runs/agent.ts"
import { BRIEF_MAX_BYTES } from "../../libs/server/engine-runs/flags.ts"
import { fillInstall } from "../../libs/server/engine-runs/harness.ts"
import { pushDueAsks } from "../../libs/server/engine-asks/+lib.ts"
import { pushStatePoll, pushStateStore } from "../../libs/server/engine-pushes/+lib.ts"
import { activeRuns, keptEnv, start } from "../../libs/server/engine-runs/lifecycle.ts"
import { install, warnOwnerCasing } from "../../libs/server/engine-settings/install.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../apps/api/services/db-direct.ts"
import {
  clearEnvSpawner,
  hostAccountFiles,
  hostEngineDeps,
  hostFiles,
  hostPusher,
  hostReadAccounts,
  hostScan,
  readEvents,
  runsDir,
} from "./engine-run.ts"
import {
  hostCiReads,
  hostConditionReads,
  hostMainPipeline,
  hostSignals,
  hostTagPipeline,
} from "./engine-tick.ts"

/**
 * How the usage ping runs on this host: with only the engine's kept variables of `env`
 * ({@link keptEnv}: `PATH` finds the command, `HOME` its sign-in files) and nothing inherited, so
 * an inherited API key never reaches it. Run in / so Claude loads no project files.
 */
export const usageRun =
  (env: EnvReader, exec = runCommand): AccountExec => async (account, argv, { signal }) => {
    const home = env.get(`HOME`)
    if (!home) throw new DiagnosticError(`no sign-in: HOME is not set`)
    const read = await claudeAgent.readSignIn(hostAccountFiles, home, account.account)
    if (read.signIn === null) {
      // A cause is `readClaudeSignIn`'s own words, never a sign-in file's or an error's text.
      throw new DiagnosticError(`no sign-in: ${read.cause ?? `invalid account`}`)
    }
    const signIn = claudeAgent.signInEnv(read.signIn)
    const command = claudeCommand(account.account, !!signIn.ANTHROPIC_API_KEY)
    return await exec([...command, ...argv.slice(2)], {
      signal,
      env: { ...keptEnv(env), ...signIn },
      cwd: `/`,
      spawn: clearEnvSpawner,
    })
  }

/** How long the read of the old engine's state may take. */
const GUARD_TIMEOUT_MS = 10_000

/** How long one watchdog ping may take. */
const BEAT_TIMEOUT_MS = 10_000

/** The command that pings the unit's watchdog; the unit's `NotifyAccess=all` lets a child send it. */
export const BEAT_COMMAND = [`systemd-notify`, `WATCHDOG=1`]

/**
 * The watchdog ping, or none when the service manager set no watchdog (`WATCHDOG_USEC`), as when
 * the task runs by hand. A ping that fails throws, so the loop logs it.
 */
export function watchdogBeat(
  env: EnvReader,
  run: (argv: string[], options: { signal: AbortSignal }) => Promise<{ success: boolean }>,
): (() => Promise<void>) | undefined {
  if (!env.get(`WATCHDOG_USEC`)) return undefined
  return async () => {
    const result = await run(BEAT_COMMAND, { signal: AbortSignal.timeout(BEAT_TIMEOUT_MS) })
    if (!result.success) throw new Error(`${BEAT_COMMAND[0]} failed`)
  }
}

/**
 * The loop's dependencies that need no database: the clock, the wait that `signal` ends early, the
 * log, the watchdog beat when the service manager set a watchdog, and the timer that beats during
 * a pass.
 */
export function loopDeps(
  env: EnvReader,
  run: Parameters<typeof watchdogBeat>[1],
  signal: AbortSignal,
): Pick<DispatcherDeps, `now` | `sleep` | `log` | `beat` | `every`> {
  return {
    now: () => Date.now(),
    // An abort ends the wait early; the loop then sees the signal and stops.
    sleep: (ms) => delay(ms, { signal }).catch(() => {}),
    log: console.error,
    beat: watchdogBeat(env, run),
    every: (ms, fn) => {
      const timer = setInterval(fn, ms)
      return () => clearInterval(timer)
    },
  }
}

/** The shipped lead brief, read capped, with this installation's paths and names filled in. */
export async function readLeadBrief(): Promise<string> {
  return fillInstall(new TextDecoder().decode(
    await hostFiles.readText(fromFileUrl(LEAD_BRIEF_FILE), BRIEF_MAX_BYTES),
  ))
}

/** This host's starter, on the run lifecycle `engine:run` uses. */
function hostStarter(sql: Parameters<typeof hostEngineDeps>[0], home: string): StarterDeps {
  const engine = hostEngineDeps(sql, processEnv)
  return {
    oldEngineState: () =>
      oldEngineState((argv) => runCommand(argv, { signal: AbortSignal.timeout(GUARD_TIMEOUT_MS) })),
    deployRefusal: () =>
      deployRefusalAt(runtimeFileSystem, deployMarkerPath(home), Date.now(), console.error),
    leadBrief: readLeadBrief,
    readItem: (issue) => readBriefItem(sql, issue),
    claim: (issue, runId, leaseUntil, now) => claimItem(sql, issue, runId, leaseUntil, now),
    giveBack: (runId) => giveBackItem(sql, runId, new Date()),
    readParked: (id) => readParked(sql, id),
    claimParked: (parkedId, runId, now) => claimParked(sql, parkedId, runId, now),
    giveBackParked: (runId) => giveBackParked(sql, runId),
    planBrief: async () =>
      new TextDecoder().decode(
        await hostFiles.readText(fromFileUrl(PLAN_BRIEF_FILE), BRIEF_MAX_BYTES),
      ),
    claimPlan: (repo, refs, now) => claimPlan(sql, repo, refs, now),
    readRelations: (refs) => readRelations(sql, refs),
    closeDeadRuns: async () => {
      await activeRuns(engine)
    },
    signals: hostSignals(),
    openLessons: () => lessonKinds(sql, BRIEF_LESSON_KINDS),
    start: (input) => start(engine, input),
    now: () => new Date(),
    home,
    log: console.error,
  }
}

/** Runs the dispatcher until `signal` aborts and answers the exit code. */
export async function main(signal: AbortSignal): Promise<number> {
  const home = processEnv.get(`HOME`)
  if (!home) {
    console.error(`dispatcher: Missing environment variable: HOME`)
    return 1
  }
  const sql = createHostSql(processEnv, HOST_LOCK_POOL_MAX)
  if (!sql) {
    console.error(`dispatcher: Missing environment variable: DB_HOST`)
    return 1
  }
  await warnOwnerCasing(runCommand, (line) => console.error(`dispatcher: ${line}`))
  // The concurrent tick already needs the waiting lock and a free connection for queries.
  const batchSql = createHostSql(processEnv)!
  const publications = new Map<string, Promise<void>>()
  const updates = new Map<string, Promise<void>>()
  try {
    const scratch = {
      run: scrubbedRun(processEnv, clearEnvSpawner),
      files: runtimeScratchFiles,
      home,
    }
    const tick = {
      sql,
      batch: {
        reserve: batchSessions(batchSql, publications),
        scratch,
        publications,
        deferred: new Map<string, string>(),
      },
      github: ghCli((argv, { signal }) => runCommand(argv, { signal })),
      now: () => new Date(),
      signals: hostSignals(),
      conditions: hostConditionReads(),
      pins: pinBumper(scratch),
      scan: hostScan(processEnv),
    }
    const bumper = releaseBumper(sql, { scratch, github: tick.github, fetch }, () => new Date())
    const tagger = releaseTagger(sql, { scratch, github: tick.github }, () => new Date())
    const publisher = releasePublisher(
      sql,
      { reads: { ...tick.conditions, tagPipeline: hostTagPipeline() }, github: tick.github },
      () => new Date(),
    )
    const resolver = releaseResolver(
      sql,
      { github: tick.github, jsrPublished: tick.conditions.jsrPublished },
      () => new Date(),
    )
    // The failed releases first, so one resolved this pass lets the next bump of its repository
    // open; the merge and tag next, so one pass can merge a bump PR and tag it; the tag's build
    // and publish next, which watch the tags of earlier passes.
    const bumps = async () => [
      ...await resolver(),
      ...await tagger(),
      ...await publisher(),
      ...await bumper(),
    ]
    const starter = hostStarter(sql, home)
    const push = hostPusher(sql, processEnv)
    const pushes = async () => {
      await pushStatePoll({
        env: processEnv,
        readAccounts: hostReadAccounts(processEnv),
        store: pushStateStore(sql),
        send: (test) => push(test, null),
        now: () => new Date(),
        log: console.error,
      })
      await pushDueAsks({
        sql,
        push,
        env: processEnv,
        readAccounts: hostReadAccounts(processEnv),
        now: () => new Date(),
        log: console.error,
      })
    }
    const recordAccounts = accountsRecorder({
      signedIn: () => offeredAccounts(hostAccountFiles, home),
      save: saveAccounts(sql),
      log: console.error,
      now: () => new Date(),
    })
    const refresh = usageRefresher({
      run: usageRun(processEnv),
      store: usageStore(sql),
      now: () => new Date(),
    })
    const exec = (argv: string[], { signal }: { signal: AbortSignal }) =>
      runCommand(argv, { signal })
    const runs = runsDir(processEnv)
    // Before the pass, so no run it starts is yet to name its worktree.
    const sweep = dailyWorktreeSweep({
      exec,
      home,
      now: () => new Date(),
      repos: () => sweptRepos(sql),
      active: () => runningRuns(sql, (id) => readEvents(hostFiles, runs, id)),
      signal,
    })
    const seedSyncs = hourlySeedSyncs(
      hostSeedSyncDeps(sql, tick.github, console.log, signal),
    )
    const libraryUpgrades = hourlyLibraryUpgrades(
      hostLibraryUpgradeDeps(sql, tick.github, console.log, signal),
    )
    const mainQueue = new Map<string, string>()
    const conflictHolds = new Map<string, ConflictHold>()
    const previousBases = new Map<string, string[]>()
    await dispatch({
      // Merge steps share the maps the passes keep, so neither redoes the other's work.
      mains: {
        repos: () => watchedRepos(sql, install().owner),
        read: hostMainPipeline(),
        step: (repo) =>
          mergeStep(repo, {
            deps: { ...tick, mainQueue, conflictHolds, previousBases, updates },
            starter,
            log: console.log,
            ci: hostCiReads(),
            mergeMain: mergeMainer(scratch),
            checkouts: { exec, home },
            signal,
          }),
      },
      refreshUsage: usagePoll({ record: recordAccounts, refresh, log: console.error }),
      pushes,
      read: () => readSignals(sql),
      pass: async (replaceStandby) => {
        for (const line of await sweep()) console.log(`sweep: ${line}`)
        await seedSyncs()
        await libraryUpgrades()
        // The merges, release steps and pushes it leaves run on the dispatcher's merge chain.
        return await startingPass(
          { ...tick, replaceStandby, mainQueue, conflictHolds, previousBases, updates },
          starter,
          console.log,
          hostCiReads(),
          push,
          mergeMainer(scratch),
          { exec, home },
          bumps,
          signal,
        )
      },
      ...loopDeps(processEnv, (argv, { signal }) => runCommand(argv, { signal }), signal),
    }, signal)
    console.error(`dispatcher: stopped`)
    return 0
  } finally {
    // A branch update off the pass ends first: a push without its gate marker loses the gate.
    await Promise.allSettled([...updates.values(), ...publications.values()])
    await Promise.all([sql.end({ timeout: 5 }), batchSql.end({ timeout: 5 })])
  }
}

if (import.meta.main) exitProcess(await main(shutdownSignal()))
