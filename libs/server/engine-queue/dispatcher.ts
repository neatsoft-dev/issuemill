/**
 * The dispatcher (docs/queue-dispatch.md, "When a pass runs"): the old engine's
 * `src/dashboard/dispatcher.ts`, which starts a tick pass as soon as a lead slot frees instead of
 * on a timer. It polls the mirror's tables and runs one tick per pass, in this process. A pass
 * records decision rows, then starts the lead runs of the `start` rows (`starter.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { delay } from "@std/async"
import { recover } from "./recovery.ts"
import type { Pusher } from "@server/engine-pushes/+lib.ts"
import { WAITING_EVERY_MS } from "@server/engine-waiting/+lib.ts"
import type { CiPipelines } from "./ci-flake.ts"
import type { CheckoutPorts } from "./close-out.ts"
import { runTick } from "./cli.ts"
import { DiagnosticError, failureCategory } from "./failure.ts"
import { mainWatch, type MainWatchPorts } from "./main-watch.ts"
import { findGatePassed, oweSweeps, sweptProjects } from "./gate-sweep.ts"
import { withMergeLocks } from "./merge-lock.ts"
import { withoutLiveOldQueue } from "./carry-over.ts"
import { liveMains } from "./red-main.ts"
import { hostMilestoneDeps, milestonePushes } from "./milestone-pushes.ts"
import { hostLiveRedDeps, liveRedMains } from "./live-red-main.ts"
import {
  type ConflictHold,
  type LeadRoom,
  leadRoom,
  MERGE_LANES,
  type MergeCandidate,
  mergeCandidates,
  mergeGreen,
  type MergeLook,
  NO_ROOM,
  type RoomState,
} from "./merge-green.ts"
import type { MergeCleanups } from "./merge-cleanup.ts"
import { MainMerged, type MergeMain } from "./merge-main.ts"
import type { MergeTrainGit } from "./merge-train.ts"
import {
  ceilingOf,
  readInputs,
  readRunningRows,
  type RunningRow,
  type RunningRun,
  runningRunOf,
} from "./mirror.ts"
import type { ReleaseBumps } from "./release-bump.ts"
import { recordPulls, storeMergeWaits, storePullSteps } from "./pull-steps.ts"
import { projectOf, repoOf } from "./refs.ts"
import {
  ownInputs,
  readOwnCeiling,
  readOwnLimits,
  readOwnPause,
  readStartInputs,
} from "./own-settings.ts"
import { projectHold } from "./holds.ts"
import { ceilingFull, noLeadRoom, type Slot } from "./room.ts"
import { hostStandstillDeps, standstill } from "./standstill.ts"
import { guard, startDecided, type StarterDeps, startUnqueued } from "./starter.ts"
import {
  anotherRunWorks,
  CONTINUE_KINDS,
  type Decision,
  DecisionKind,
  QueueStatus,
} from "./queue.ts"
import {
  checkRules,
  liveProjects,
  manualOnly,
  readDiagnoses,
  readItems,
  readRedStreaks,
  redHeads,
  saveDiagnoses,
} from "./store.ts"
import { START_CAP_REASON, type TickDeps } from "./tick.ts"
import type { TickOutage } from "./tick-outage.ts"
import { notingGitHub, stoppingGitHub } from "./read-only.ts"
import { hostTroubleDeps, troublePushes } from "./trouble-pushes.ts"

/**
 * How often the mirror is read. The old engine polled its SQLite file every 3 seconds; the mirror
 * copies it only every 5 minutes, so a faster poll here would find nothing new.
 */
export const POLL_MS = 15_000
/** The rest between a lead's end and the pass that fills its slot. */
export const REST_MS = 10_000
/**
 * A pass while a slot stays free, for what the database cannot signal: a new issue on GitHub, an
 * issue a waiting item waits on closing, a lease running out.
 */
export const IDLE_PASS_MS = 5 * 60_000
/** A pass while no slot is free, so the tick still refreshes what waits on the owner. */
export { WAITING_EVERY_MS }

/** What the dispatcher reads from the mirror on each poll. */
export interface Signals {
  /** The running lead-slot runs' ids. */
  leads: string[]
  /** The settings a pass obeys (limits, projects, pause, ceiling, group limits), as one string. */
  settings: string
  /** Whether a pass could start a lead: not paused, below the ceiling, a project below its limit. */
  free: boolean
}

/** What the dispatcher remembers between polls. */
export interface Memo {
  seen: Signals | null
  /** When a rest after a lead's end runs out, or `null` when none is pending. */
  restUntil: number | null
  /** When the last pass started; 0 before the first. */
  lastPass: number
}

export const START: Memo = { seen: null, restUntil: null, lastPass: 0 }

/** The mirror rows {@link signalsOf} reads. */
export interface SignalRows {
  /** The `paused` and `max_leads` rows of `engine_meta`. */
  meta: { key: string; value: string }[]
  /** Each registered project's effective lead limit, including unlimited live projects. */
  projects: { name: string; leads: number }[]
  /** The `engine_project_limits` rows. */
  limits: { project: string; max_leads: number }[]
  /** The running runs of both engines. */
  runs: RunningRow[]
  /** Each group's daily limit: the `group_daily_limits` rows. */
  groupLimits: { group: string; usd: number }[]
  /** The own pause, `null` for none, when a project is live; left out when none is. */
  ownPause?: string | null
  /** The own ceiling, `null` for none, when a project is live and one is set; else left out. */
  ownCeiling?: number | null
}

/**
 * Count slots as the tick does. Live projects use the own pause and ceiling exclusively.
 * Shadow passes use the mirrored pause and ceiling.
 */
export function signalsOf(rows: SignalRows): Signals {
  const meta = new Map(rows.meta.map((row) => [row.key, row.value]))
  const live = rows.ownPause !== undefined
  const paused = live ? rows.ownPause : meta.get(`paused`)
  const ceiling = live ? rows.ownCeiling ?? null : ceilingOf(meta.get(`max_leads`))
  const obeyed = live ? [] : rows.meta
  const running: (RunningRun & { id: string })[] = rows.runs.map((run) => ({
    id: run.id,
    ...runningRunOf(run),
  }))
  const leads = running.filter((run) => run.lead)
  const below = rows.projects.some((project) =>
    leads.filter((run) => run.project === project.name).length < project.leads
  )
  const settings = JSON.stringify([
    [...rows.limits].sort((a, b) => a.project.localeCompare(b.project))
      .map((row) => [row.project, row.max_leads]),
    rows.projects.map((project) => project.name).sort(),
    [...obeyed].sort((a, b) => a.key.localeCompare(b.key)).map((row) => [row.key, row.value]),
    [...rows.groupLimits].sort((a, b) => a.group.localeCompare(b.group))
      .map((row) => [row.group, row.usd]),
    ...(live ? [rows.ownPause, [`ceiling`, ceiling]] : []),
  ])
  return {
    leads: leads.map((run) => run.id).sort(),
    settings,
    free: !paused &&
      ceilingFull({ ceiling, running }, []) === null && below,
  }
}

/**
 * The signals in one read-only snapshot: the mirror's, or with a live project the own pause, lead
 * limits, ceiling and registered projects, as the tick reads them, and each group's daily limit. Throws when Postgres or the mirror's
 * tables are away; the loop logs that and starts no pass.
 */
export async function readSignals(sql: postgres.Sql): Promise<Signals> {
  const rows = await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const projects = await liveProjects(tx)
    const live = projects.size > 0
    const own = live ? await readOwnLimits(tx, projects) : null
    return {
      meta: live ? [] : await tx<SignalRows[`meta`]>`
        SELECT key, value FROM engine_meta WHERE key IN ('paused', 'max_leads')`,
      projects: own
        ? own.filter((row) => row.registered).map((row) => ({
          name: row.project,
          leads: row.max_leads,
        }))
        : await tx<SignalRows[`projects`]>`
        SELECT p.name, COALESCE(l.max_leads, 0) AS leads FROM engine_projects p
          LEFT JOIN engine_project_limits l ON l.project = p.name`,
      limits: own ??
        await tx<SignalRows[`limits`]>`SELECT project, max_leads FROM engine_project_limits`,
      runs: await readRunningRows(tx),
      groupLimits: await tx<SignalRows[`groupLimits`]>`
        SELECT group_id AS "group", usd FROM group_daily_limits`,
      ...(live ? { ownPause: await readOwnPause(tx) } : {}),
      ownCeiling: live ? await readOwnCeiling(tx) : undefined,
    }
  })
  return signalsOf(rows)
}

/**
 * Whether to start a pass now, given the last memo and this poll's signals, and the next memo.
 * With a free slot, a pass starts at once on the first poll and after any settings change,
 * {@link REST_MS} after a lead ends, and {@link IDLE_PASS_MS} after the last pass while a slot
 * stays free. A refill or a due recheck skips the idle wait but respects a lead's rest.
 * Without a free slot, a pass starts {@link WAITING_EVERY_MS} after the last one, so
 * the tick still refreshes "Waiting on you".
 */
export function decide(
  memo: Memo,
  signals: Signals,
  now: number,
  requested = false,
): { pass: boolean; memo: Memo } {
  const ended = memo.seen?.leads.some((id) => !signals.leads.includes(id)) ?? false
  const restUntil = ended ? now + REST_MS : memo.restUntil
  const changed = memo.seen === null || memo.seen.settings !== signals.settings
  const rested = restUntil !== null && now >= restUntil
  // Not while resting: a slot that frees waits for its rest.
  const idle = restUntil === null && (requested || now - memo.lastPass >= IDLE_PASS_MS)
  // With no free slot, a pass still runs every 10 minutes: the tick reads what waits on the owner
  // first, then stops at the pause or the limit.
  const pass = signals.free ? changed || rested || idle : now - memo.lastPass >= WAITING_EVERY_MS
  return {
    pass,
    memo: {
      seen: signals,
      restUntil: pass ? null : restUntil,
      lastPass: pass ? now : memo.lastPass,
    },
  }
}

/** What the loop needs from the machine. */
export interface DispatcherDeps {
  /** Refreshes usage and reports a lifted hold even if the ordinary refresh failed. */
  refreshUsage(lifted: () => void): Promise<void>
  /**
   * Records the push state, sends the test pushes asked for (docs/engine-pushes.md, "Push state
   * and test pushes") and the decision pushes still owed (docs/engine-asks.md, "The push"), on
   * every poll, whether or not a pass runs; without it, nothing does.
   */
  pushes?(): Promise<void>
  /** Last confirmed GraphQL reset in milliseconds, even if it passed between polls. */
  graphqlReset?(): number
  /** When the next persisted post-merge cleanup is eligible to retry, in milliseconds. */
  cleanupRetryAt?(): number
  /** When GitHub takes REST requests again, in milliseconds, even if it passed between polls. */
  restReset?(): number
  /** This poll's signals; throws when the mirror cannot be read. */
  read(): Promise<Signals>
  /** Run one pass to its end, and answer the after part it leaves for the merge chain, if any. */
  pass(): Promise<AfterPass | null | void>
  /**
   * The watch on main's push pipelines (`main-watch.ts`), polled on every poll, and the merge step
   * it queues on the merge chain; without it, only passes merge.
   */
  mains?: Pick<MainWatchPorts, `repos` | `read`> & { step(repo: string): ReturnType<JobRun> }
  now(): number
  /** Waits `ms`, or less when the loop's signal aborts. */
  sleep(ms: number): Promise<void>
  log(text: string): void
  /** Tells the service manager's watchdog the loop is alive; without it nobody is told. */
  beat?(): Promise<void>
  /**
   * Calls `fn` every `ms` until the stop it answers is called: the beat during a pass. Without it,
   * or without `beat`, a pass beats nobody.
   */
  every?(ms: number, fn: () => void): () => void
  /** Told of each pass that throws and each failed read, until the loop's signal aborts. */
  outage?: Pick<TickOutage, `failed`>
}

/** How often a pass in flight beats the watchdog, well inside the unit's 30-minute `WatchdogSec`. */
export const PASS_BEAT_EVERY_MS = 10 * 60_000
/**
 * How long a pass, or an after part on the merge chain, may run and still beat. Past it the beats
 * stop, so the watchdog still kills one that hangs, one `WatchdogSec` after the last beat.
 */
export const PASS_BEAT_LIMIT_MS = 2 * 60 * 60_000

/** Logs a beat that failed; the poll or pass it came from goes on. */
function beatFailed(deps: DispatcherDeps, error: unknown): void {
  deps.log(`dispatcher: watchdog not told: ${failureCategory(error)}`)
}

/**
 * Runs one pass. It beats once as the pass starts, so passes that run back to back, each shorter
 * than {@link PASS_BEAT_EVERY_MS}, still feed the watchdog, then every {@link PASS_BEAT_EVERY_MS}
 * while the pass runs, until it has run {@link PASS_BEAT_LIMIT_MS}. The timer stops when the pass
 * ends or throws.
 */
async function beatingPass(deps: DispatcherDeps): Promise<AfterPass | null | void> {
  const { beat, every } = deps
  if (!beat || !every) return await deps.pass()
  const started = deps.now()
  beat().catch((error) => beatFailed(deps, error))
  const stop = every(PASS_BEAT_EVERY_MS, () => {
    if (deps.now() - started >= PASS_BEAT_LIMIT_MS) return stop()
    beat().catch((error) => beatFailed(deps, error))
  })
  try {
    return await deps.pass()
  } finally {
    stop()
  }
}

/** One job on a repository's chain, which may answer the job that continues it. */
export type JobRun = () => Promise<JobRun | void>

/** One repository's work in a pass's after part. */
export interface RepoJob {
  repo: string
  run: JobRun
  dropped?(): Promise<void>
}

/**
 * What a pass leaves for after its starts: merge on green, the release steps and the pushes.
 * `dropped` runs instead when a newer pass's part replaces this one while it waits.
 */
export type AfterPass = (() => Promise<void>) & {
  dropped?(): Promise<void>
  recheck?: boolean
  repos?: readonly RepoJob[]
  shared?: () => Promise<void>
}

/** The per-repository and shared chains the after parts run on ({@link afterChain}). */
export interface AfterChain {
  /**
   * Schedules `after`: when it carries `repos` or `shared`, each repository job joins its own
   * chain (capped at `limit` running at once) and `shared` joins its own single-flight chain.
   * A plain callable runs on a single-flight global lane.
   */
  due(after: AfterPass): void
  /** Queues `run`, one repository's merge step, without replacing a waiting pass job. */
  step(repo: string, run: JobRun): void
  /** Resolves once no after part or step runs or waits and every `dropped` has ended. */
  settled(): Promise<void>
  /** When the oldest running job started, by the chain's clock; `null` while idle. */
  busySince(): number | null
}

type WaitReason = `none` | `same-repo` | `limit`

interface QueuedJob {
  run: JobRun
  dropped?(): Promise<void>
  queuedAt: number
  waitReason: WaitReason
}

interface RepoChainState {
  running: boolean
  step: QueuedJob | null
  pass: QueuedJob | null
  /** What continues the last job that answered one. */
  next: QueuedJob | null
}

const SHARED_KEY = Symbol(`shared`)
const GLOBAL_KEY = Symbol(`global`)

/**
 * Runs each repository's merge jobs and steps on its own chain (at most one running, one waiting
 * pass job, one waiting step and one waiting continuation), capped at `limit` concurrent repository
 * jobs across all repositories. Waiting steps run before waiting pass jobs and never replace them.
 * A newer pass's job replaces a waiting pass job for the same repository, logging one line and
 * running its `dropped`. The job that continues another ({@link JobRun}) runs after that
 * repository's waiting step and pass job, and after every other repository that is ready. Recovery
 * and pushes (`shared`) run on their own single-flight chain, not gated by the repository limit. A
 * plain `due(fn)` (without `repos` or `shared`) runs on a global lane that keeps repository jobs
 * and steps waiting. Once `signal` aborts, no new job starts, waiting jobs are cleared with one
 * logged line, and `settled()` waits for every running job and `dropped`.
 */
export function afterChain(
  log: (text: string) => void,
  signal: AbortSignal,
  now: () => number,
  limit = MERGE_LANES,
): AfterChain {
  const active = new Map<string | symbol, number>()
  const repos = new Map<string, RepoChainState>()
  const readyRepos: string[] = []
  const running = new Set<Promise<void>>()
  let activeRepoCount = 0
  let globalRunning = false
  let globalWaiting: AfterPass | null = null
  let sharedRunning = false
  let sharedWaiting: (() => Promise<void>) | null = null
  /** The `dropped` calls of the replaced parts. */
  let drops: Promise<unknown> = Promise.resolve()

  const getRepo = (repo: string): RepoChainState => {
    let state = repos.get(repo)
    if (!state) {
      state = { running: false, step: null, pass: null, next: null }
      repos.set(repo, state)
    }
    return state
  }

  const enqueueReady = (repo: string) => {
    if (!readyRepos.includes(repo)) readyRepos.push(repo)
  }

  const track = (promise: Promise<void>) => {
    running.add(promise)
    void promise.finally(() => running.delete(promise))
  }

  const clearWaiting = () => {
    let hadWaiting = globalWaiting !== null || sharedWaiting !== null || readyRepos.length > 0
    for (const [repo, state] of repos) {
      if (state.step || state.pass || state.next) hadWaiting = true
      state.step = null
      state.pass = null
      state.next = null
      if (!state.running) repos.delete(repo)
    }
    readyRepos.length = 0
    globalWaiting = null
    sharedWaiting = null
    if (hadWaiting) log(`dispatcher: stopping, the waiting merge chain never runs`)
  }

  const dropPass = (repo: string | null, replaced: { dropped?(): Promise<void> }) => {
    log(
      repo
        ? `dispatcher: a waiting merge chain for ${repo} is dropped for a newer pass's`
        : `dispatcher: a waiting merge chain is dropped for a newer pass's`,
    )
    const freed = replaced.dropped?.().catch((error) =>
      log(`dispatcher: a dropped merge chain was not cleaned up: ${failureCategory(error)}`)
    )
    drops = Promise.all([drops, freed])
  }

  const runRepoJob = (repo: string, state: RepoChainState, job: QueuedJob) => {
    state.running = true
    activeRepoCount++
    const startedAt = job.waitReason === `none` ? job.queuedAt : now()
    active.set(repo, startedAt)
    const waitedMs = Math.max(0, startedAt - job.queuedAt)
    log(
      `dispatcher: merge chain ${repo} started (active ${activeRepoCount}/${limit}, ` +
        `waited ${waitedMs}ms, wait ${job.waitReason})`,
    )
    track((async () => {
      let next: QueuedJob | null = null
      try {
        const run = await job.run()
        if (run) state.next = next = { run, queuedAt: now(), waitReason: `none` }
      } catch (error) {
        log(`dispatcher: merge chain failed: ${failureCategory(error)}`)
      } finally {
        const tookS = ((now() - startedAt) / 1000).toFixed(1)
        active.delete(repo)
        state.running = false
        activeRepoCount--
        log(
          `dispatcher: merge chain ${repo} finished in ${tookS}s ` +
            `(active ${activeRepoCount}/${limit})`,
        )
        if (signal.aborted) {
          clearWaiting()
        } else if (state.step || state.pass || state.next) {
          enqueueReady(repo)
          pump()
          if (next && state.next === next) {
            next.waitReason = state.running ? `same-repo` : `limit`
          }
        } else {
          repos.delete(repo)
          pump()
        }
      }
    })())
  }

  const runSharedJob = (fn: () => Promise<void>) => {
    sharedRunning = true
    active.set(SHARED_KEY, now())
    track((async () => {
      try {
        await fn()
      } catch (error) {
        log(`dispatcher: merge chain failed: ${failureCategory(error)}`)
      } finally {
        active.delete(SHARED_KEY)
        sharedRunning = false
        if (signal.aborted) clearWaiting()
        else pump()
      }
    })())
  }

  const runGlobalJob = (fn: AfterPass) => {
    globalRunning = true
    active.set(GLOBAL_KEY, now())
    track((async () => {
      try {
        await fn()
      } catch (error) {
        log(`dispatcher: merge chain failed: ${failureCategory(error)}`)
      } finally {
        active.delete(GLOBAL_KEY)
        globalRunning = false
        if (signal.aborted) clearWaiting()
        else pump()
      }
    })())
  }

  const pump = () => {
    if (signal.aborted) return
    while (!globalRunning && activeRepoCount < limit && readyRepos.length > 0) {
      const repo = readyRepos.shift()!
      const state = repos.get(repo)
      if (!state || state.running) continue
      const job = state.step ?? state.pass ?? state.next
      if (!job) continue
      if (state.step) state.step = null
      else if (state.pass) state.pass = null
      else state.next = null
      runRepoJob(repo, state, job)
    }
    if (!globalRunning && !sharedRunning && sharedWaiting) {
      const fn = sharedWaiting
      sharedWaiting = null
      runSharedJob(fn)
    }
    if (
      !globalRunning && activeRepoCount === 0 && !sharedRunning && readyRepos.length === 0 &&
      globalWaiting
    ) {
      const fn = globalWaiting
      globalWaiting = null
      runGlobalJob(fn)
    }
  }

  return {
    busySince: () => (active.size === 0 ? null : Math.min(...active.values())),
    step(repo, run) {
      if (signal.aborted) return log(`dispatcher: stopping, no merge chain starts`)
      const state = getRepo(repo)
      const job: QueuedJob = { run, queuedAt: now(), waitReason: `none` }
      state.step = job
      if (!state.running) enqueueReady(repo)
      pump()
      if (state.step === job) job.waitReason = state.running ? `same-repo` : `limit`
    },
    due(after) {
      if (signal.aborted) return log(`dispatcher: stopping, no merge chain starts`)
      if (after.repos === undefined && after.shared === undefined) {
        if (globalRunning || activeRepoCount > 0 || sharedRunning) {
          const replaced = globalWaiting
          globalWaiting = after
          if (replaced) dropPass(null, replaced)
          return
        }
        runGlobalJob(after)
        return
      }
      const added: [RepoChainState, QueuedJob][] = []
      for (const item of after.repos ?? []) {
        const state = getRepo(item.repo)
        const job: QueuedJob = {
          run: item.run,
          dropped: item.dropped,
          queuedAt: now(),
          waitReason: `none`,
        }
        const replaced = state.pass
        state.pass = job
        if (replaced) dropPass(item.repo, replaced)
        if (!state.running) enqueueReady(item.repo)
        added.push([state, job])
      }
      if (after.shared) {
        sharedWaiting = after.shared
      }
      pump()
      for (const [state, job] of added) {
        if (state.pass === job) job.waitReason = state.running ? `same-repo` : `limit`
      }
    },
    async settled() {
      while (running.size > 0) {
        await Promise.all([...running])
      }
      await drops
    },
  }
}

/**
 * The lead room of a merge chain, from the tick's `state`, that counts the runs running when each
 * `why` asks, read by `read`, instead of the tick's snapshot: the next pass may have started runs
 * since. A run on an item this pass started, or the chain took, counts once, as started. Any other
 * running run on the item refuses it, as the tick's overlap check does. A failed read refuses the
 * room.
 */
export function chainRoom(
  state: RoomState,
  read: () => Promise<readonly RunningRun[]>,
): LeadRoom {
  // `leadRoom` reads `inputs.running` at each `why`, so each one sees the runs read just before it.
  const inputs = { ...state.inputs }
  const room = leadRoom({ ...state, inputs })
  const counted = new Set(state.started.map((slot) => slot.issue))
  return {
    async why(item) {
      try {
        const fresh = await read()
        inputs.running = fresh.filter((run) => run.issue === null || !counted.has(run.issue))
      } catch (error) {
        return `the running runs could not be read: ${failureCategory(error)}`
      }
      // The tick's overlap check saw only its own snapshot, so a run started since is checked here.
      const mine = item.toLowerCase()
      if (inputs.running.some((run) => run.issue?.toLowerCase() === mine)) {
        return anotherRunWorks(item)
      }
      return await room.why(item)
    },
    take(item) {
      counted.add(item)
      room.take(item)
    },
  }
}

/**
 * Poll and start passes until `signal` aborts, one pass at a time: polls keep running and
 * coalesce requests during a pass into one follow-up. A pass ends after its starts and
 * hands what it leaves, its merges, release steps and pushes, to the merge chain
 * ({@link afterChain}), so the next pass and its tick can start while they run. Once `signal`
 * aborts, the loop returns only after every running merge chain job finishes. Outside a pass the poll beats
 * the watchdog, and each pass beats as it starts, so back-to-back passes keep it fed. Each poll
 * refreshes usage. A failed beat or refresh is logged and that poll goes on, and an abort during
 * the refresh ends the loop. Then it does the push work, whose failure is logged too. A pass beats
 * the watchdog while it runs ({@link beatingPass}). If a merge chain part runs for
 * {@link PASS_BEAT_LIMIT_MS}, all beats stop until that part ends so the watchdog can restart
 * the dispatcher. The first skipped beat logs one line per hung part.
 * A failed pass is logged and the loop goes on. A failed read is logged once, until a read
 * succeeds again, which logs `dispatcher: signals readable again`, or the failure's category
 * changes ({@link failureCategory}). `outage` is told of each failed pass and of each failed read,
 * logged or not, but of none once `signal` aborted, since a stop is no failure.
 */
export async function dispatch(deps: DispatcherDeps, signal: AbortSignal): Promise<void> {
  const chain = afterChain(deps.log, signal, deps.now)
  const send = deps.beat
  let told: number | null = null
  const beat = send && (() => {
    const since = chain.busySince()
    if (since === null || deps.now() - since < PASS_BEAT_LIMIT_MS) return send()
    if (told !== since) {
      deps.log(`dispatcher: merge chain running past 2 hours, the watchdog is no longer told`)
    }
    told = since
    return Promise.resolve()
  })
  const { mains } = deps
  const watch = mains && mainWatch({
    repos: mains.repos,
    read: mains.read,
    step: (repo, failed) =>
      chain.step(repo, () =>
        mains.step(repo).catch((error) => {
          failed()
          throw error
        })),
    log: deps.log,
  })
  try {
    await polling({ ...deps, beat }, signal, chain, watch)
  } finally {
    await watch?.settled()
    await chain.settled()
  }
}

/** The poll loop of {@link dispatch}, which hands each pass's after part to `chain`. */
async function polling(
  deps: DispatcherDeps,
  signal: AbortSignal,
  chain: AfterChain,
  watch?: ReturnType<typeof mainWatch>,
) {
  let memo = START
  let running: Promise<void> | null = null
  let pending = false
  // Keep the request across failed reads until a pass starts.
  let refilled = false
  let recheckAt = Infinity
  const limits = [
    { name: `GraphQL`, read: deps.graphqlReset, reset: 0, announced: 0, handled: 0 },
    { name: `REST`, read: deps.restReset, reset: 0, announced: 0, handled: 0 },
  ]
  let cleanupHandled = 0
  const failed = (operation: string, error: unknown) =>
    deps.log(`dispatcher: ${operation} failed: ${failureCategory(error)}`)
  const passes = async () => {
    do {
      pending = false
      refilled = false
      recheckAt = Infinity
      try {
        const after = await beatingPass(deps)
        // Give the host's avg60 pressure reading a full minute after the last launch.
        if (after?.recheck) recheckAt = deps.now() + 60_000
        if (after) chain.due(after)
      } catch (error) {
        failed(`pass`, error)
        if (!signal.aborted) await deps.outage?.failed(failureCategory(error))
      }
    } while (pending && !signal.aborted)
    running = null
  }
  /** The category of the read failure last logged; undefined while reads succeed. */
  let readFailure: string | undefined
  try {
    while (!signal.aborted) {
      // During a pass only its start and bounded timer beat, so a hung tick still trips the
      // watchdog.
      if (!running) await deps.beat?.().catch((error) => beatFailed(deps, error))
      try {
        await deps.refreshUsage(() => {
          refilled = true
        })
      } catch (error) {
        deps.log(`dispatcher: usage not refreshed: ${failureCategory(error)}`)
      }
      if (signal.aborted) break
      watch?.poll()
      await deps.pushes?.().catch((error) =>
        deps.log(`dispatcher: push work failed: ${failureCategory(error)}`)
      )
      for (const limit of limits) {
        limit.reset = limit.read?.() ?? 0
        if (limit.reset <= limit.announced) continue
        limit.announced = limit.reset
        if (limit.reset <= deps.now()) continue
        const until = new Date(limit.reset).toISOString()
        deps.log(`dispatcher: GitHub ${limit.name} rate limited, retry at ${until}`)
      }
      let signals: Signals
      try {
        signals = await deps.read()
      } catch (error) {
        const category = failureCategory(error)
        if (category !== readFailure) deps.log(`dispatcher: signals not read: ${category}`)
        readFailure = category
        if (!signal.aborted) await deps.outage?.failed(category)
        if (!signal.aborted) await deps.sleep(POLL_MS)
        continue
      }
      if (readFailure !== undefined) deps.log(`dispatcher: signals readable again`)
      readFailure = undefined
      const now = deps.now()
      for (const limit of limits) {
        if (limit.reset <= limit.handled || limit.reset > now) continue
        limit.handled = limit.reset
        refilled = true
      }
      const cleanupAt = deps.cleanupRetryAt?.() ?? 0
      if (cleanupAt > cleanupHandled && cleanupAt <= now) {
        cleanupHandled = cleanupAt
        refilled = true
      }
      const next = decide(memo, signals, now, refilled || now >= recheckAt)
      memo = next.memo
      if (next.pass && !signal.aborted) {
        if (running) pending = true
        else running = passes()
      }
      if (!signal.aborted) await deps.sleep(POLL_MS)
    }
  } finally {
    await running
  }
}

// All passes and merge chains in the dispatcher share this queue through the lifecycle start.
let lastStart = Promise.resolve()

/**
 * How long one launch (its room check and its start) holds the next start back: 5 minutes, with
 * slack over a normal launch (a few seconds). Past it, the next start goes on and one line is
 * logged; the hung launch is not cancelled.
 */
export const LAUNCH_DEADLINE_MS = 5 * 60_000

/**
 * Serialize a fresh room check and its start. A failed start must not poison the next one, and a
 * launch that hangs holds the next only for {@link LAUNCH_DEADLINE_MS}. It reads again only what can
 * change in the moments since the tick: the pause, holds, queue row and lead limits. Check room
 * again under the run insertion lock, after slow work and any claim on the queued item.
 */
export function startRoom(sql: postgres.Sql, starter: StarterDeps) {
  return <T>(
    candidate: Pick<Decision, `issue` | `project` | `mergeRun`> & { kind?: DecisionKind },
    start: (guarded: StarterDeps) => Promise<T>,
  ) => {
    const launch = async () => {
      const { project, issue } = candidate
      if (!project) return
      const hasRoom = async (tx: postgres.TransactionSql, selected: string | null) => {
        const now = starter.now()
        const live = await liveProjects(tx)
        if (!live.has(project)) return false
        const { inputs, pools, groups } = await readStartInputs(tx, now, [project], live)
        if (inputs.paused || projectHold(inputs, project)) return false
        // After placement, a free reserve cannot stand in for the account already signed in.
        const pool = pools.get(groups.get(project)!)
        if (selected !== null && !pool?.available.some((a) => a.account === selected)) {
          return false
        }
        const items = await readItems(tx, now)
        const item = items.find((row) => row.issue === issue)
        const queued = candidate.kind === DecisionKind.Start
        if (selected === null && queued && item?.status !== QueueStatus.Queued) return false
        const { ceiling, limits } = inputs
        const running = (await readRunningRows(tx)).map(runningRunOf)
        if (issue && running.some((run) => run.issue?.toLowerCase() === issue.toLowerCase())) {
          return false
        }
        const continues = CONTINUE_KINDS.some((kind) => kind === candidate.kind)
        const slot: Slot = {
          project,
          issue,
          // A continuation is never exclusive, as in the tick (`parked.ts`).
          exclusive: !continues && (item?.exclusive ?? false),
          source: queued && item ? item.source : ``,
          ...(continues && { continues }),
        }
        return !noLeadRoom(slot, items, { ceiling, limits, running }, [], candidate.mergeRun)
      }
      const unreadable = (error: unknown) => {
        starter.log(`starter: room unreadable: ${failureCategory(error)}`)
        return false
      }
      const free = await sql.begin(
        `ISOLATION LEVEL REPEATABLE READ READ ONLY`,
        (tx) => hasRoom(tx, null),
      ).catch(unreadable)
      if (free) {
        return await start({
          ...starter,
          start: (input) =>
            starter.start({
              ...input,
              hasRoom: (tx, account) => hasRoom(tx, account).catch(unreadable),
            }),
        })
      }
    }
    let release!: () => void
    const gate = new Promise<void>((resolve) => release = resolve)
    const result = lastStart.then(() => {
      const timer = setTimeout(() => {
        starter.log(
          `starter: the launch of ${candidate.issue ?? candidate.project} ran past ` +
            `${LAUNCH_DEADLINE_MS / 60_000} minutes, so the next start goes on`,
        )
        release()
      }, LAUNCH_DEADLINE_MS)
      return launch().finally(() => {
        clearTimeout(timer)
        release()
      })
    })
    lastStart = gate
    return result
  }
}

/**
 * One pass: closes the runs whose unit died, so the tick can expire their claims (a failure is
 * logged and the pass goes on), then main of each live project (`live-red-main.ts`), so the tick and
 * the merges see a fresh red main, then a tick with
 * `deps`, logged as one short line (`tickLine`, `cli.ts`), then, with the tick committed, the
 * lead runs it decided to start. The briefs reuse the load signals the tick read, so a pass reads
 * each at most once. `outage` is told of a tick that committed or failed, not of one skipped for
 * another tick or stopped by `signal`. The pass then ends and answers its after part
 * ({@link buildAfterParts}): the merges, the release steps and the pushes, which the dispatcher runs on
 * its merge chain ({@link afterChain}), so the next pass need not wait for them. It answers `null`
 * when it stopped before its starts.
 *
 * Once `signal` aborts (the unit's SIGTERM), the pass, and its after part, start no further phase
 * and log one line naming the phase skipped. The phase in hand finishes: a tick refuses its
 * GitHub reads (`stoppingGitHub`) and keeps nothing it decided, the starts in hand go out, and the
 * merge in hand finishes and the merge wait ends early. A branch update off the pass is not part of
 * it: the caller that gave `updates` waits for those.
 */
export async function startingPass(
  deps: TickDeps & {
    mergeLocks?: Pick<postgres.Sql, `reserve`>
    deferred?: Map<string, string>
    conflictHolds?: Map<string, ConflictHold>
    previousBases?: Map<string, string[]>
    updates?: Map<string, Promise<void>>
    outage?: TickOutage
    cleanups?: MergeCleanups
  },
  starter: StarterDeps,
  log: (text: string) => void,
  ci: CiPipelines = NO_CI,
  push: Pusher = NO_PUSH,
  mergeMain: MergeMain = NO_MERGE_MAIN,
  checkouts: CheckoutPorts | null = null,
  bumps: ReleaseBumps = NO_BUMPS,
  signal: AbortSignal = NEVER,
  mergeTrain?: MergeTrainGit,
): Promise<AfterPass | null> {
  const stopped = stopping(signal, log)
  if (stopped(`the dead runs`)) return null
  // A run that ages out of the stop timeout during collection must get a turn next pass.
  const expireAt = deps.now()
  await starter.closeDeadRuns().catch((error) =>
    log(`dispatcher: dead runs not closed: ${failureCategory(error)}`)
  )
  if (stopped(`the red mains`)) return null
  await liveRedMains(hostLiveRedDeps(deps.sql, deps.github, log, ci))
  if (stopped(`the tick`)) return null
  await starter.reconcileLaunches()
  const tick = await runTick({
    ...deps,
    expireAt,
    github: stoppingGitHub(deps.github, signal),
    signal,
  })
  log(`dispatcher: ${tick.line}`)
  if (tick.committed) deps.outage?.good()
  else if (tick.failure !== null && !signal.aborted) await deps.outage?.failed(tick.failure)
  // The briefs reuse the tick's reads, so a pass reads each load signal at most once.
  const starts = tick.signals ? { ...starter, signals: tick.signals } : starter
  if (stopped(`the starts`)) return null
  const withRoom = startRoom(deps.sql, starts)
  const failed = await startDecided(tick.decisions, starts, withRoom)
  const rest = {
    deps,
    starter,
    starts,
    failed,
    log,
    ci,
    push,
    mergeMain,
    mergeTrain,
    checkouts,
    bumps,
    signal,
  }
  const { repos, shared } = await buildAfterParts(tick, rest)
  const after: AfterPass = async () => {
    for (const job of repos) {
      await job.run()
      if (signal.aborted) return
    }
    await shared()
  }
  after.repos = repos
  after.shared = shared
  after.recheck =
    tick.decisions.some((d) => d.kind === DecisionKind.Skipped && d.reason === START_CAP_REASON) &&
    tick.decisions.some((d) => d.kind === DecisionKind.Start && !d.finishing && !failed.has(d))
  const { sweptAt } = tick
  if (sweptAt) {
    // Its search's merges never ran, so the next pass searches those repositories again.
    after.dropped = () => oweSweeps(deps.sql, coveredRepos(tick), sweptAt)
  }
  return after
}

/** The repositories a pass's merges stand for: those searched, else those with a candidate. */
function coveredRepos({ searched, toMerge }: Awaited<ReturnType<typeof runTick>>): string[] {
  return searched?.repos ?? [...new Set(toMerge.map(({ pr }) => repoOf(pr)))]
}

/** Whether `signal` aborted, logging the phase a pass then skips. */
function stopping(signal: AbortSignal, log: (text: string) => void) {
  return (phase: string) => {
    if (signal.aborted) log(`dispatcher: stopping, pass ends before ${phase}`)
    return signal.aborted
  }
}

/** What {@link buildAfterParts} takes from {@link startingPass}'s arguments. */
interface AfterDeps {
  deps: Parameters<typeof startingPass>[0]
  starter: StarterDeps
  /** The starter with the tick's load signals, for the leads the merges start. */
  starts: StarterDeps
  /** The tick's decided starts that did not happen, as `startDecided` answered. */
  failed: ReadonlyMap<Decision, string>
  log: (text: string) => void
  ci: CiPipelines
  push: Pusher
  mergeMain: MergeMain
  mergeTrain?: MergeTrainGit
  checkouts: CheckoutPorts | null
  bumps: ReleaseBumps
  signal: AbortSignal
}

/**
 * Builds the per-repository jobs and shared recovery/push job for a pass's after part.
 *
 * A repository gets a job when it has candidates in `toMerge`, is covered by a clean partial
 * search, has remembered PRs on a full sweep, or has rows in `queue_releases`. Only the first three
 * call `mergePass` (so a release-only repository never clears remembered PRs between sweeps).
 */
async function buildAfterParts(
  tick: Awaited<ReturnType<typeof runTick>>,
  { deps, starter, starts, failed, log, ci, push, mergeMain, mergeTrain, checkouts, bumps, signal }:
    AfterDeps,
): Promise<{ repos: RepoJob[]; shared: () => Promise<void> }> {
  const { decisions, toMerge, room, focus, hold } = tick
  const stopped = stopping(signal, log)
  const running = async () => (await readRunningRows(deps.sql)).map(runningRunOf)
  const slots = room ? chainRoom(room, running) : NO_ROOM

  const byRepo = new Map<string, MergeCandidate[]>()
  for (const candidate of toMerge) {
    const repo = repoOf(candidate.pr)
    const list = byRepo.get(repo)
    if (list) list.push(candidate)
    else byRepo.set(repo, [candidate])
  }

  const allRepos = new Set<string>(byRepo.keys())
  if (tick.searched) {
    for (const repo of tick.searched.repos) {
      if (byRepo.has(repo) || tick.searched.clean) allRepos.add(repo)
    }
  }

  const rememberedRepos = new Set<string>()
  if (tick.sweptAt !== null && !tick.searched && toMerge.length > 0) {
    for (const pr of deps.deferred?.keys() ?? []) rememberedRepos.add(repoOf(pr))
    for (const pr of deps.conflictHolds?.keys() ?? []) rememberedRepos.add(repoOf(pr))
    const diagnosed = await readDiagnoses(deps.sql).catch(() => null)
    for (const pr of diagnosed?.keys() ?? []) rememberedRepos.add(repoOf(pr))
    for (const repo of rememberedRepos) allRepos.add(repo)
  }

  const releaseRepos = await deps.sql<{ repo: string }[]>`
    SELECT DISTINCT repo FROM queue_releases ORDER BY repo
  `.then((rows) => rows.map((row) => row.repo)).catch((error) => {
    log(`dispatcher: release repositories not read: ${failureCategory(error)}`)
    return []
  })
  for (const repo of releaseRepos) allRepos.add(repo)

  const repos: RepoJob[] = [...allRepos].sort().map((repo) => {
    const candidates = byRepo.get(repo) ?? []
    const shouldMerge = byRepo.has(repo) ||
      (tick.searched !== null && tick.searched !== undefined && tick.searched.clean &&
        tick.searched.repos.includes(repo)) ||
      (tick.sweptAt !== null && !tick.searched && rememberedRepos.has(repo))
    const job: RepoJob = {
      repo,
      async run() {
        let look: MergeLook | undefined
        if (shouldMerge) {
          if (stopped(`the merges`)) return
          try {
            const { deploying, look: looked } = await mergePass(candidates, {
              deps,
              starter,
              starts,
              log,
              ci,
              mergeMain,
              mergeTrain,
              checkouts,
              signal,
            }, {
              room: slots,
              swept: !!tick.sweptAt,
              tickId: tick.tickId,
              only: [repo],
            })
            look = looked
            if (deploying && tick.sweptAt) await oweSweeps(deps.sql, [repo], tick.sweptAt)
          } catch (error) {
            log(`dispatcher: merge step failed: ${failureCategory(error)}`)
          }
        }
        if (stopped(`the release steps`)) return
        const wait = await releaseWait(deps.sql, starter, deps.now()).catch((error) =>
          `they could not be checked: ${failureCategory(error)}`
        )
        if (wait) log(`dispatcher: release steps wait: ${wait}`)
        else if (!signal.aborted) {
          const bumped = await bumps(repo).catch((error) => [
            `release bumps not run: ${failureCategory(error)}`,
          ])
          for (const line of bumped) log(`dispatcher: ${line}`)
        }
        const step = { deps, starter, log, ci, mergeMain, mergeTrain, checkouts, signal }
        return look && continuation(repo, look, step)
      },
    }
    if (tick.sweptAt && shouldMerge) {
      const sweptAt = tick.sweptAt
      job.dropped = () => oweSweeps(deps.sql, [repo], sweptAt)
    }
    return job
  })

  const shared = async () => {
    if (stopped(`the release steps`)) return
    const wait = await releaseWait(deps.sql, starter, deps.now()).catch((error) =>
      `they could not be checked: ${failureCategory(error)}`
    )
    if (wait) log(`dispatcher: release steps wait: ${wait}`)
    else if (room && !room.stop && !signal.aborted) {
      await recover(deps, starts, slots, startRoom(deps.sql, starts), signal, checkouts).catch(
        (error) => log(`dispatcher: recovery failed: ${failureCategory(error)}`),
      )
    }
    if (stopped(`the trouble pushes`)) return
    if (deps.cleanups && !signal.aborted) {
      await deps.cleanups.resume().then(
        (lines) => {
          for (const line of lines) log(`merge-cleanup: ${line}`)
        },
        (error) => log(`merge-cleanup: resume failed: ${failureCategory(error)}`),
      )
    }
    await troublePushes(decisions, hostTroubleDeps(deps.sql, push, deps.now, log), failed)
    if (stopped(`the milestone pushes`)) return
    await milestonePushes(
      focus,
      room?.items ?? [],
      hostMilestoneDeps(deps.sql, push, deps.now, log),
    )
    const cause = room && { ...room, stop: hold ? `held: ${hold.why}` : room.stop }
    await standstill(decisions, cause, hostStandstillDeps(deps.sql, push, deps.now, log), failed)
  }

  return { repos, shared }
}

/** What a merge pass needs of {@link AfterDeps}. */
type MergeParts = Pick<
  AfterDeps,
  `deps` | `starter` | `starts` | `log` | `ci` | `mergeMain` | `mergeTrain` | `checkouts` | `signal`
>

/**
 * Merge on green over `toMerge`. Answers whether the start guard refused for a deploy, and what it
 * looked at. Exported for the test that runs two at once.
 */
export async function mergePass(
  toMerge: readonly MergeCandidate[],
  { deps, starter, starts, log, ci, mergeMain, mergeTrain, checkouts, signal }: MergeParts,
  { room, swept, only, tickId }: {
    room: LeadRoom
    swept: boolean
    only?: readonly string[]
    tickId?: string
  },
): Promise<{ deploying: boolean; look?: MergeLook }> {
  // A read failure keeps the normal cooldown, as does an active old engine.
  let deploying = false
  // Kept in the database, so a restart does not diagnose every red head again. Saved only after a
  // read that worked: an empty map from a failed one would wipe the table.
  const diagnosed = await readDiagnoses(deps.sql).catch((error) => {
    log(`dispatcher: diagnoses not read: ${error instanceof Error ? error.message : error}`)
    return null
  })
  // What the pass changes of it is what it saves.
  const read = new Map(diagnosed ?? [])
  const recorded = recordPulls(toMerge, {
    manualOnly: (project) => manualOnly(deps.sql, project),
    github: deps.github,
    oldEngineState: () => starter.oldEngineState(),
    deployRefusal: async () => {
      const reason = await starter.deployRefusal()
      deploying ||= !!reason
      return reason
    },
    ci,
    redHeads: redHeads(deps.sql, deps.now),
    room,
    startLead: async (item, cause) =>
      await startRoom(deps.sql, starts)(
        { project: projectOf(item.issue), issue: item.issue },
        (guarded) => startUnqueued(guarded, item, cause),
      ) ??
        { line: `lead run not started: no longer room`, notStarted: true },
    mergeMain,
    mergeTrain,
    conflictHolds: deps.conflictHolds,
    diagnosed: diagnosed ?? new Map(),
    previousBases: deps.previousBases,
    updates: deps.updates,
    checkouts,
    cleanups: deps.cleanups,
    now: deps.now,
    wait: (ms) => delay(ms, { signal }).catch(() => {}),
    signal,
    log,
    only,
  })
  const { ports } = recorded
  let look: MergeLook | undefined
  if (deps.mergeLocks && swept) {
    await withMergeLocks(
      deps.mergeLocks,
      async (locked) => {
        look = await mergeGreen(toMerge, { ...ports, deferred: deps.deferred, locked })
      },
    )
  } else look = await mergeGreen(toMerge, ports)
  if (diagnosed) {
    await saveDiagnoses(deps.sql, read, diagnosed).catch((error) =>
      log(`dispatcher: diagnoses not saved: ${error instanceof Error ? error.message : error}`)
    )
  }
  // Not awaited: the rows only feed a comparison.
  void storePullSteps(deps.sql, recorded.rows(), deps.now, log)
  await storeMergeWaits(deps.sql, tickId, recorded.waits(), log)
  return { deploying, look }
}

/** What {@link mergeStep} takes: {@link startingPass}'s arguments of the same names. */
export type StepDeps = Omit<MergeParts, `starts`>

/**
 * The merge step that continues a job of `repo` whose time limit left PRs that no job since `seen`
 * began has inspected, or nothing. It adds what this job inspected to `seen`. A job that inspected
 * nothing new is not continued, so a slow GitHub cannot keep a repository running in circles, nor
 * is one that counted a failed try ({@link MergeLook.counted}).
 */
function continuation(
  repo: string,
  look: MergeLook,
  at: StepDeps,
  seen: Set<string> = new Set(),
): JobRun | undefined {
  const before = seen.size
  for (const pr of look.inspected) seen.add(pr)
  const left = look.uninspected.filter((pr) => !seen.has(pr)).length
  if (left === 0 || seen.size === before || look.counted || at.signal.aborted) return
  at.log(`dispatcher: merge chain ${repo} continues, ${left} PR(s) still to inspect`)
  return () => mergeStep(repo, at, seen)
}

/**
 * One repository's merge step (docs/queue-merge.md, "Merge on green"), run when its main's push
 * pipeline passed: reads that repository's gate-passed PRs, judges them on the queue as it is now,
 * and merges on green as a pass does, starting no lead run. It leaves the gate sweep's clock alone,
 * adopts nothing and runs no release step or push. After merging what it could, it throws when a
 * GitHub call failed, so the watch on main tries it again; a step that continues another job is
 * only logged, and the next pass takes over. A stopped one does not, nor one in which GitHub
 * refused a merge, since another try would count that refusal again. It answers the step that
 * continues it ({@link continuation}), if any; `seen` is set in such a step.
 */
export async function mergeStep(
  repo: string,
  at: StepDeps,
  seen?: Set<string>,
): Promise<JobRun | void> {
  const { deps, log, signal } = at
  if (!seen) log(`dispatcher: main's check passed in ${repo}, merge step for it`)
  let failed = false
  let refused = false
  const github = notingGitHub(deps.github, (refusal) => refusal ? refused = true : failed = true)
  const sweep = await findGatePassed(
    stoppingGitHub(github, signal),
    await sweptProjects(deps.sql),
    [repo],
  )
  for (const line of sweep.lines) log(`dispatcher: ${line}`)
  let paused = false
  const toMerge = await deps.sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const now = deps.now()
    const live = await liveProjects(tx)
    const mirrored = await readInputs(tx, live.size > 0)
    const inputs = live.size > 0
      ? withoutLiveOldQueue(await ownInputs(tx, mirrored, now, live), live)
      : mirrored
    paused = inputs.paused !== null
    return mergeCandidates(
      sweep.found,
      inputs,
      live,
      [],
      await readItems(tx, now),
      liveMains(await readRedStreaks(tx), live),
      await checkRules(tx),
    )
  })
  // With no candidate the pass only clears what it remembers of the repository, so only after a
  // search that read everything, and never while a pause hides its PRs.
  let look: MergeLook | undefined
  if ((toMerge.length || (!sweep.lines.length && !paused)) && !signal.aborted) {
    ;({ look } = await mergePass(
      toMerge,
      { ...at, deps: { ...deps, github }, starts: at.starter },
      {
        room: NO_ROOM,
        swept: true,
        only: [repo],
      },
    ))
  }
  if ((failed || sweep.lines.length) && !refused && !signal.aborted) {
    throw new DiagnosticError(`a GitHub call failed in the merge step for ${repo}`)
  }
  if (look) return continuation(repo, look, at, seen)
}

/**
 * Why the release steps wait this pass, or `null` when they may run, read only with a live
 * project, since only a live project's releases move, and in shadow mode the old engine runs on
 * purpose: the engine's own pause at `now`, since a release cannot be undone, then the start guard
 * (`guard`, `starter.ts`). An unreadable project list or pause waits too.
 */
async function releaseWait(
  sql: postgres.Sql,
  starter: StarterDeps,
  now: Date,
): Promise<string | null> {
  try {
    if ((await liveProjects(sql)).size === 0) return null
  } catch (error) {
    return `the live projects could not be read: ${failureCategory(error)}`
  }
  try {
    const paused = await readOwnPause(sql, now)
    if (paused) return `the engine is paused: ${paused}`
  } catch (error) {
    return `the pause could not be read: ${failureCategory(error)}`
  }
  return await guard({
    oldEngineState: () => starter.oldEngineState(),
    deployRefusal: () => starter.deployRefusal(),
  })
}

/** A merge of main that never runs, so the conflict goes to a lead run. */
const NO_MERGE_MAIN: MergeMain = () =>
  Promise.resolve({ kind: MainMerged.Stopped, why: `this host merges no main in code` })

/** Release bumps that open nothing. */
const NO_BUMPS: ReleaseBumps = () => Promise.resolve([])

/** A signal that never aborts: a pass without one runs every phase. */
const NEVER = new AbortController().signal

/** A pusher that sends nothing. */
const NO_PUSH: Pusher = () => Promise.resolve({ sent: false, detail: `no pusher` })

/** A Woodpecker that reads nothing and restarts nothing. */
const NO_CI: CiPipelines = {
  activeFull: () => Promise.resolve(null),
  cancelRedundantPipelines: () => Promise.resolve([]),
  hasPush: () => Promise.resolve(null),
  pipeline: () => Promise.resolve(null),
  stepLog: () => Promise.resolve(null),
  restart: () => Promise.resolve(false),
}
