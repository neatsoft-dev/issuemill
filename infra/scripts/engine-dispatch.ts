/**
 * `deno task engine:dispatch`: the new engine's dispatcher (docs/queue-dispatch.md, "When a pass
 * runs"). Polls the mirror and runs one tick per pass in this process, wired as `engine:tick` wires
 * it, then starts the lead runs the tick decided (`starter.ts`) and merges
 * the gate-passed PRs it found (`merge-green.ts`, through the same GitHub client). Runs until SIGINT or
 * SIGTERM, then ends the pass before its next phase and closes the query, merge and launch lock
 * pools. It is the only engine
 * command that starts runs from the queue or merges: beyond the tick's `gh` and `/usr/bin/cat` it
 * may run `systemctl`, which reads the old engine's state, `systemd-run`, which launches a run's
 * unit, the named Claude launcher for usage (`usage-reader.ts`), `codex app-server` under `timeout`
 * for the limits of a held Codex account (`codex-hold-recheck.ts`), `git` and `deno`, which bump an app's
 * pins before a release wake (`pin-bump.ts`) and merge main into a conflicting gate-passed PR
 * (`merge-main.ts`), both in `~/.local/state/issuemill/pins`, where a recorded release's
 * bump (`release-bump.ts`) also runs its recipe under `timeout` after reading `jsr.io`, and its
 * checks before the tag (`release-tag.ts`), before it watches the tag's build and JSR and says on
 * the issue that the release is out (`release-publish.ts`); the owner is told of a failed batched
 * release (`release-batch-record.ts`); a failed release is resolved once its
 * bump PR is closed or JSR shows its version or a newer one (`release-stop.ts`), and
 * `gitleaks`, which scans each test push asked for before it goes to the ntfy server: `ENGINE_NTFY_URL`, or else the
 * `NTFY_URL` of the account tokens file, whose host the task appends to its network permission
 * with that of `ENGINE_WOODPECKER_URL` (`engine-net-hosts.ts`). It reads the deploy
 * marker and hold (`deploy-marker.ts`) and starts and merges nothing while a deploy runs or holds
 * the engine. As it starts, it removes the scratch folders a killed one left in that folder
 * (`scratch-leftovers.ts`). Under its unit's
 * watchdog it runs `systemd-notify` on polls outside a pass, at each pass start and every 10
 * minutes for the pass's first 2 hours. All beats stop while a merge chain part runs past 2 hours
 * ({@link watchdogBeat}, {@link loopDeps}). Once a day, before a pass, it sweeps the worktrees
 * of ended PRs (`close-out.ts`, `sweepWorktrees`). Once an hour, before a pass, it files a Seed
 * sync for an app far behind (`seed-sync.ts`) and a library upgrade for an app that misses one
 * (`library-upgrade.ts`), and beside the passes it returns an app linked to an unreleased library
 * commit to the published versions (`library-unlink.ts`). Each poll, pass or none, it records whether pushes
 * are on and sends the test pushes the API recorded
 * (`engine-pushes/state.ts`, docs/engine-pushes.md, "Push state and test pushes"). Beside the
 * passes it is the one controller of the runs' shared CPU quota (`workstation-cpu-controller.ts`,
 * docs/engine-runs.md, "Shared CPU budget"): every five seconds it reads the desktops' locks with
 * `loginctl` and the online CPUs, and sets `app-issuemill.slice`'s quota with `systemctl`.
 *
 * @module
 */
import { delay } from "@std/async/delay"
import { fromFileUrl } from "@std/path"
import { type EnvReader, exitProcess, processEnv } from "@spy4x/platform/server/process"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { shutdownSignal } from "@spy4x/platform/server/shutdown-signal"
import {
  type AccountExec,
  accountsRecorder,
  checkRules,
  claimItem,
  claimParked,
  claimPlan,
  clearScratchTrees,
  type ConflictHold,
  dailyWorktreeSweep,
  deleteReleaseBranch,
  deployMarkerPath,
  deployRefusalAt,
  DiagnosticError,
  dispatch,
  type DispatcherDeps,
  failureCategory,
  ghCli,
  type GitHub,
  githubHttp,
  giveBackItem,
  holdRecheck,
  holdStore,
  hostGithubOutage,
  hostLibraryUnlinkDeps,
  hostLibraryUpgradeDeps,
  hostMergeCleanups,
  hostSeedSyncDeps,
  hostTickOutage,
  hourlyLibraryUnlinks,
  hourlyLibraryUpgrades,
  hourlySeedSyncs,
  jsrLatest,
  launchClaims,
  LEAD_BRIEF_FILE,
  mergeMainer,
  mergeStep,
  mergeTrainer,
  oldEngineState,
  pausedRest,
  pinBumper,
  PLAN_BRIEF_FILE,
  pollTips,
  readBriefItem,
  readParked,
  readRelations,
  readSignals,
  recheckedPoll,
  releaseAlerter,
  releaseBumper,
  releasePublisher,
  releaseResolver,
  releaseTagger,
  restAllowance,
  runningRuns,
  runtimeScratchFiles,
  saveAccounts,
  scrubbedRun,
  settleEndedRuns,
  sqlWeeklyIdeaSyncStore,
  type StarterDeps,
  startingPass,
  sweptRepos,
  syncWeeklyIdeaLabels,
  usagePoll,
  usageRefresher,
  usageStore,
  watchedRepos,
  withLocalGit,
} from "../../libs/server/engine-queue/+lib.ts"
import { BRIEF_LESSON_KINDS, lessonKinds } from "../../libs/server/engine-lessons/+lib.ts"
import { claudeCommand } from "../../libs/domain/engine/account.ts"
import { agyAccounts } from "../../libs/server/engine-runs/agy.ts"
import {
  activeRuns,
  agyPath,
  type AppServer,
  BRIEF_MAX_BYTES,
  claudeAgent,
  codexAgent,
  fillInstall,
  finishClosingSteps,
  keptEnv,
  offeredAccounts,
  readRateLimits,
  start,
} from "../../libs/server/engine-runs/+lib.ts"
import { pushDueAsks } from "../../libs/server/engine-asks/+lib.ts"
import { pushStatePoll, pushStateStore } from "../../libs/server/engine-pushes/+lib.ts"
import {
  install,
  readProjectChecks,
  runWorkstationCpu,
  warnOwnerCasing,
  workstationCpuDeps,
} from "../../libs/server/engine-settings/+lib.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../libs/server/db/host-sql.ts"
import type postgres from "postgres"
import {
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
    if (account.agyPrimary !== undefined) {
      const [primary] = await agyAccounts(hostAccountFiles, home, account.account)
      if (primary !== account.agyPrimary) {
        throw new DiagnosticError(`no sign-in: invalid Antigravity login`)
      }
      signal.throwIfAborted()
      return await exec(argv, {
        signal,
        clearEnv: true,
        cwd: `/`,
        env: { ...keptEnv(env), PATH: agyPath(env.get(`PATH`) ?? ``) },
      })
    }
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
      clearEnv: true,
    })
  }

/** How long `codex app-server` may live, should the read of its limits not end it first. */
const APP_SERVER_LIMIT_S = 20

/** Starts a program with piped stdin and stdout and its stderr dropped. */
export type SpawnPiped = (
  command: string,
  options: { args: string[]; env: Record<string, string>; clearEnv: true; cwd: string },
) => Deno.ChildProcess

const spawnPiped: SpawnPiped = (command, options) =>
  new Deno.Command(command, { ...options, stdin: `piped`, stdout: `piped`, stderr: `null` }).spawn()

/**
 * `codex app-server` on `account`'s sign-in, for the read of its plan limits
 * (`codex-rate-limits.ts`), with only the engine's kept variables of `env` and `CODEX_HOME`. Started
 * through `timeout`, which leads a process group of its own and ends all of it: `codex` is a
 * launcher with a child of its own.
 */
export const codexAppServer =
  (env: EnvReader, spawn = spawnPiped) => async (account: string): Promise<AppServer> => {
    const home = env.get(`HOME`)
    if (!home) throw new DiagnosticError(`no sign-in: HOME is not set`)
    const { signIn } = await codexAgent.readSignIn(hostAccountFiles, home, account)
    if (signIn === null) throw new DiagnosticError(`no sign-in`)
    const child = spawn(`timeout`, {
      args: [`--kill-after=5`, `${APP_SERVER_LIMIT_S}`, `codex`, `app-server`],
      env: { ...keptEnv(env), ...codexAgent.signInEnv(signIn) },
      clearEnv: true,
      cwd: `/`,
    })
    const stdin = child.stdin.getWriter()
    return {
      write: (line) => stdin.write(new TextEncoder().encode(`${line}\n`)),
      output: child.stdout,
      close: async () => {
        // Fails when the child is gone already, which is what is wanted.
        await stdin.close().catch(() => {})
        try {
          child.kill(`SIGTERM`)
        } catch {
          // It ended by itself.
        }
        await child.status
      },
    }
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
function hostStarter(
  locks: Parameters<typeof hostEngineDeps>[0],
  sql: Parameters<typeof hostEngineDeps>[0],
  home: string,
  github: Pick<GitHub, `ownIssueThreads` | `ensureLabels`>,
): StarterDeps {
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
    ...launchClaims(sql, locks, engine.runner),
    planBrief: async () =>
      new TextDecoder().decode(
        await hostFiles.readText(fromFileUrl(PLAN_BRIEF_FILE), BRIEF_MAX_BYTES),
      ),
    claimPlan: (repo, refs, now) => claimPlan(sql, repo, refs, now),
    readRelations: (refs) => readRelations(sql, refs),
    readThreads: (repo) => github.ownIssueThreads(repo),
    closeDeadRuns: async () => {
      await activeRuns(engine)
      await finishClosingSteps(engine)
      await settleEndedRuns(engine)
    },
    signals: hostSignals(),
    openLessons: () => lessonKinds(sql, BRIEF_LESSON_KINDS),
    ensureLabels: (repo, labels) => github.ensureLabels(repo, labels),
    start: (input) => start(engine, input),
    now: () => new Date(),
    home,
    log: console.error,
  }
}

/**
 * The tick's scratch commands and GitHub client. The client's reads go over HTTP when `env` holds
 * the login, and through `gh`, which finds its own, when it does not.
 */
export function tickCommands(env: EnvReader, spawn?: CommandSpawner, request = fetch) {
  const run = scrubbedRun(env, spawn)
  const token = env.get(`GH_TOKEN`)
  let retryAt = 0
  const rest = restAllowance()
  const graphql = restAllowance(`graphql`)
  const exec = token ? githubHttp(run, { token, fetch: request, allowance: rest, graphql }) : run
  const gh = ghCli(
    exec,
    undefined,
    (reset) => {
      retryAt = reset
    },
    rest,
    graphql,
  )
  // Its read of main's tip is a REST call too.
  const restRun = pausedRest(run, rest)
  const github = withLocalGit(
    gh,
    (argv, options) => (argv[0] === `gh` ? restRun : run)(argv, options),
    console.error,
  )
  // GraphQL's low mark holds back the same work as REST's; only used-up REST requests are announced.
  const shortage = () => {
    const core = rest.shortage()
    const points = core?.usedUp ? null : graphql.shortage()
    return points ? { reset: points.reset, usedUp: false } : core
  }
  return { run, github, graphqlReset: () => retryAt, rest, shortage }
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
  const mergeLocks = createHostSql(processEnv)!
  const locks = createHostSql(processEnv)!
  // The CPU budget's own connection, so no pass waits for it and it waits for no pass.
  const cpuSql = createHostSql(processEnv, 1)!
  return await runDispatcher(signal, { sql, locks, mergeLocks, cpuSql }, async (updates) => {
    const { run, github, graphqlReset, rest, shortage } = tickCommands(processEnv)
    const scratch = {
      run,
      files: runtimeScratchFiles,
      home,
      withoutCi: async (project: string) => (await readProjectChecks(sql, project)).withoutCi,
    }
    // A merge's push may take far longer than a stop may wait, so it alone is told of the stop.
    const mergeMain = mergeMainer({ ...scratch, stop: signal })
    const mergeTrain = mergeTrainer({ ...scratch, stop: signal })
    for (const line of await clearScratchTrees(scratch, signal)) {
      console.error(`dispatcher: ${line}`)
    }
    const tick = {
      sql,
      mergeLocks,
      deferred: new Map<string, string>(),
      github,
      now: () => new Date(),
      signals: hostSignals(),
      conditions: hostConditionReads(),
      pins: pinBumper(scratch),
      scan: hostScan(processEnv),
      restLow: () => shortage() !== null,
    }
    const bumper = releaseBumper(sql, { scratch, github: tick.github, fetch }, () => new Date())
    const tagger = releaseTagger(sql, { scratch, github: tick.github, fetch }, () => new Date())
    const publisher = releasePublisher(
      sql,
      { reads: { ...tick.conditions, tagPipeline: hostTagPipeline() }, github: tick.github },
      () => new Date(),
    )
    const resolver = releaseResolver(
      sql,
      {
        github: tick.github,
        jsrPublished: tick.conditions.jsrPublished,
        jsrLatest: (name) => jsrLatest(fetch, name),
        deleteBranch: (repo, version, head) => deleteReleaseBranch(scratch, repo, version, head),
      },
      () => new Date(),
    )
    // The failed releases first, so one resolved this pass lets the next bump of its repository
    // open; the merge and tag next, so one pass can merge a bump PR and tag it; the tag's build
    // and publish next, which watch the tags of earlier passes.
    const push = hostPusher(sql, processEnv)
    // Before the resolver, which frees some failed rows at once.
    const alerter = releaseAlerter(sql, { github: tick.github, push, now: () => new Date() })
    const bumps = async (target?: string) => [
      ...await alerter(target),
      ...await resolver(target),
      ...await tagger(target),
      ...await publisher(target),
      ...await bumper(target),
    ]
    const starter = hostStarter(locks, sql, home, tick.github)
    const outage = hostTickOutage(sql, push, () => new Date(), console.error)
    const cleanups = hostMergeCleanups(sql, {
      github,
      graphqlReset,
      now: () => new Date(),
    })
    await cleanups.load().catch((error) =>
      console.error(`dispatcher: merge cleanups not read: ${failureCategory(error)}`)
    )
    const githubOutage = hostGithubOutage(sql, {
      shortage,
      push,
      now: () => new Date(),
      log: console.error,
    })
    const pushes = async () => {
      await githubOutage()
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
      try {
        await syncWeeklyIdeaLabels(sqlWeeklyIdeaSyncStore(sql), tick.github)
      } catch (error) {
        console.error(`engine-dispatch: weekly idea label sync failed:`, error)
      }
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
    const pollCodex = holdRecheck({
      read: (account) => readRateLimits(() => codexAppServer(processEnv)(account)),
      store: holdStore(sql),
      now: () => new Date(),
      log: console.error,
    })
    const exec = (argv: string[], { signal }: { signal: AbortSignal }) =>
      runCommand(argv, { signal })
    const runs = runsDir(processEnv)
    const checkouts = {
      exec,
      home,
      active: () => runningRuns(sql, (id) => readEvents(hostFiles, runs, id)),
    }
    // Before the pass, so no run it starts is yet to name its worktree.
    const sweep = dailyWorktreeSweep({
      ...checkouts,
      now: () => new Date(),
      repos: () => sweptRepos(sql),
      signal,
    })
    const seedSyncs = hourlySeedSyncs(
      hostSeedSyncDeps(sql, tick.github, console.log, signal),
    )
    const libraryUpgrades = hourlyLibraryUpgrades(
      hostLibraryUpgradeDeps(sql, tick.github, scratch, console.log, signal),
    )
    // An install takes minutes, so no pass waits for it.
    const libraryUnlinks = hourlyLibraryUnlinks(
      hostLibraryUnlinkDeps(sql, tick.github, scratch, console.log, signal),
    )
    const conflictHolds = new Map<string, ConflictHold>()
    const previousBases = new Map<string, string[]>()
    const tips = pollTips(
      () => watchedRepos(sql, install().owner),
      (repos) => tick.github.defaultTips(repos),
    )
    const deps: DispatcherDeps = {
      graphqlReset,
      cleanupRetryAt: () => cleanups.nextRetryAt(),
      restReset: rest.retryAt,
      // Merge steps share the maps the passes keep, so neither redoes the other's work.
      mains: {
        repos: tips.repos,
        read: hostMainPipeline(
          tick.github,
          async (repo, fresh) => {
            const tip = await (fresh ? tick.github.defaultTip(repo) : tips.tip(repo))
            if (tip.branch !== `main`) return
            const rule = (await checkRules(sql)).get(repo.split(`/`)[1])
            return { tip: tip.oid, cancel: !!(rule?.merging && !rule.manualOnly && rule.mergeAll) }
          },
          async (repo) => (await checkRules(sql)).get(repo.split(`/`)[1])?.required,
        ),
        step: (repo) =>
          mergeStep(repo, {
            deps: { ...tick, conflictHolds, previousBases, updates, cleanups },
            starter,
            log: console.log,
            ci: hostCiReads(),
            mergeMain,
            mergeTrain,
            checkouts,
            signal,
          }),
      },
      refreshUsage: recheckedPoll(
        usagePoll({ record: recordAccounts, refresh, log: console.error }),
        pollCodex,
        console.error,
      ),
      pushes,
      outage,
      read: () => readSignals(sql),
      pass: async () => {
        for (const line of await sweep()) console.log(`sweep: ${line}`)
        await seedSyncs()
        libraryUpgrades.start()
        libraryUnlinks.start()
        // The merges, release steps and pushes it leaves run on the dispatcher's merge chain.
        return await startingPass(
          { ...tick, conflictHolds, previousBases, updates, outage, cleanups },
          starter,
          console.log,
          hostCiReads(),
          push,
          mergeMain,
          checkouts,
          bumps,
          signal,
          mergeTrain,
        )
      },
      ...loopDeps(processEnv, (argv, { signal }) => runCommand(argv, { signal }), signal),
    }
    return async (stop) => {
      try {
        await dispatch(deps, stop)
      } finally {
        await libraryUpgrades.idle()
        await libraryUnlinks.idle()
      }
    }
  })
}

/** Keep CPU control running through the dispatcher's drain, then close all four pools. */
export async function runDispatcher(
  signal: AbortSignal,
  { sql, locks, mergeLocks, cpuSql }: {
    sql: postgres.Sql
    locks: postgres.Sql
    mergeLocks: postgres.Sql
    cpuSql: postgres.Sql
  },
  prepare: (
    updates: Map<string, Promise<void>>,
  ) => Promise<(signal: AbortSignal) => Promise<void>>,
  runCpu = runWorkstationCpu,
): Promise<number> {
  const cpuStop = new AbortController()
  let cpu: Promise<void> | undefined
  const updates = new Map<string, Promise<void>>()
  try {
    const run = await prepare(updates)
    cpu = runCpu(
      workstationCpuDeps(cpuSql, cpuStop.signal, (line) => console.error(`dispatcher: ${line}`)),
      cpuStop.signal,
    )
    await run(signal)
    console.error(`dispatcher: stopped`)
    return 0
  } finally {
    // A branch update off the pass ends first: a push without its gate marker loses the gate.
    await Promise.allSettled(updates.values())
    cpuStop.abort()
    await cpu
    await Promise.all([
      cpuSql.end({ timeout: 5 }),
      sql.end({ timeout: 5 }),
      mergeLocks.end({ timeout: 5 }),
      locks.end({ timeout: 5 }),
    ])
  }
}

if (import.meta.main) exitProcess(await main(shutdownSignal()))
