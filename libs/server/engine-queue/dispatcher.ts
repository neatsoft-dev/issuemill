/**
 * The dispatcher (docs/engine-queue.md, "When a pass runs"): the old engine's
 * `src/dashboard/dispatcher.ts`, which starts a tick pass as soon as a lead slot frees instead of
 * on a timer. It polls the mirror's tables and runs one tick per pass, in this process. A pass
 * records decision rows, then starts the lead runs of the `start` rows (`starter.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { delay } from "@std/async"
import { recover } from "./recovery.ts"
import { readGroupHolds } from "@server/engine-settings/groups.ts"
import type { Pusher } from "@server/engine-pushes/+lib.ts"
import { WAITING_EVERY_MS } from "@server/engine-waiting/+lib.ts"
import type { CiPipelines } from "./ci-flake.ts"
import { batchStore } from "./auto-batch.ts"
import { batchGit } from "./batch-git.ts"
import { batchReview } from "./batch-review.ts"
import type { ScratchPorts } from "./scratch-tree.ts"
import type { CheckoutPorts } from "./close-out.ts"
import { runTick } from "./cli.ts"
import { DiagnosticError, failureCategory } from "./failure.ts"
import { mainWatch, type MainWatchPorts } from "./main-watch.ts"
import { findGatePassed, sweptProjects } from "./gate-sweep.ts"
import { withoutLiveOldQueue } from "./carry-over.ts"
import { liveMains } from "./red-main.ts"
import { hostMilestoneDeps, milestonePushes } from "./milestone-pushes.ts"
import { hostLiveRedDeps, liveRedMains } from "./live-red-main.ts"
import {
  type ConflictHold,
  type LeadRoom,
  leadRoom,
  type MergeCandidate,
  mergeCandidates,
  type MergeDeps,
  mergeGreen,
  NO_ROOM,
  type RoomState,
} from "./merge-green.ts"
import { MainMerged, type MergeMain } from "./merge-main.ts"
import {
  ceilingOf,
  readInputs,
  readRunningRows,
  type RunningRow,
  type RunningRun,
  runningRunOf,
} from "./mirror.ts"
import type { ReleaseBumps } from "./release-bump.ts"
import { projectOf } from "./refs.ts"
import { heldBy } from "./load-hold.ts"
import { readLoadLimits } from "@server/engine-settings/load-limits.ts"
import { idleHold, projectHold } from "./holds.ts"
import { readOwnIdleHolds } from "./idle-hold.ts"
import {
  ownInputs,
  readOwnAccountHolds,
  readOwnCeiling,
  readOwnLimits,
  readOwnPause,
  readOwnProjects,
} from "./own-settings.ts"
import { ceilingFull, noLeadRoom } from "./room.ts"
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
  readDiagnoses,
  readItems,
  readRedStreaks,
  redHeads,
  saveDiagnoses,
} from "./store.ts"
import type { TickDeps } from "./tick.ts"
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
  /** Each registered project's lead limit; 0 when it has no limit row, as the tick reads it. */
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
    const live = (await liveProjects(tx)).size > 0
    return {
      meta: live ? [] : await tx<SignalRows[`meta`]>`
        SELECT key, value FROM engine_meta WHERE key IN ('paused', 'max_leads')`,
      projects: live ? await readOwnProjects(tx) : await tx<SignalRows[`projects`]>`
        SELECT p.name, COALESCE(l.max_leads, 0) AS leads FROM engine_projects p
          LEFT JOIN engine_project_limits l ON l.project = p.name`,
      limits: live
        ? await readOwnLimits(tx)
        : await tx<SignalRows[`limits`]>`SELECT project, max_leads FROM engine_project_limits`,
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
 * stays free. Without a free slot, a pass starts {@link WAITING_EVERY_MS} after the last one, so
 * the tick still refreshes "Waiting on you".
 */
export function decide(memo: Memo, signals: Signals, now: number): { pass: boolean; memo: Memo } {
  const ended = memo.seen?.leads.some((id) => !signals.leads.includes(id)) ?? false
  const restUntil = ended ? now + REST_MS : memo.restUntil
  const changed = memo.seen === null || memo.seen.settings !== signals.settings
  const rested = restUntil !== null && now >= restUntil
  // Not while resting: a slot that frees waits for its rest.
  const idle = restUntil === null && now - memo.lastPass >= IDLE_PASS_MS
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

type Standby = (() => Promise<void>)[]
type ReplaceStandby = (items: Standby) => void

/** What the loop needs from the machine. */
export interface DispatcherDeps {
  /** Brings the usage reading up to date, so the pass this poll may start can trust it. */
  refreshUsage(): Promise<void>
  /**
   * Records the push state, sends the test pushes asked for (docs/engine-pushes.md, "Push state
   * and test pushes") and the decision pushes still owed (docs/engine-asks.md, "The push"), on
   * every poll, whether or not a pass runs; without it, nothing does.
   */
  pushes?(): Promise<void>
  /** This poll's signals; throws when the mirror cannot be read. */
  read(): Promise<Signals>
  /** Run one pass to its end, and answer the after part it leaves for the merge chain, if any. */
  pass(replace: ReplaceStandby): Promise<AfterPass | null | void>
  /**
   * The watch on main's push pipelines (`main-watch.ts`), polled on every poll, and the merge step
   * it queues on the merge chain; without it, only passes merge.
   */
  mains?: Pick<MainWatchPorts, `repos` | `read`> & { step(repo: string): Promise<void> }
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
async function beatingPass(
  deps: DispatcherDeps,
  replace: ReplaceStandby,
): Promise<AfterPass | null | void> {
  const { beat, every } = deps
  if (!beat || !every) return await deps.pass(replace)
  const started = deps.now()
  beat().catch((error) => beatFailed(deps, error))
  const stop = every(PASS_BEAT_EVERY_MS, () => {
    if (deps.now() - started >= PASS_BEAT_LIMIT_MS) return stop()
    beat().catch((error) => beatFailed(deps, error))
  })
  try {
    return await deps.pass(replace)
  } finally {
    stop()
  }
}

/**
 * What a pass leaves for after its starts: merge on green, the release steps and the pushes.
 * `dropped` runs instead when a newer pass's part replaces this one while it waits.
 */
export type AfterPass = (() => Promise<void>) & { dropped?(): Promise<void> }

/** The single-flight chain the after parts run on ({@link afterChain}). */
export interface AfterChain {
  /**
   * Runs `after` now when the chain is idle, else keeps it waiting for the one that runs, in place
   * of any after part already waiting, whose `dropped` runs.
   */
  due(after: AfterPass): void
  /** Runs `run`, one repository's merge step, now when the chain is idle, else keeps it waiting. */
  step(repo: string, run: AfterPass): void
  /** Resolves once no after part runs or waits and every `dropped` has ended. */
  settled(): Promise<void>
  /** When the after part in hand started, by the chain's clock; `null` while the chain is idle. */
  busySince(): number | null
}

/**
 * Runs the after parts of passes, and the merge steps, one at a time. One due while another runs
 * waits for it. A newer pass's after part replaces the waiting one, which never runs, with one
 * logged line, since the newer tick read fresher candidates; its `dropped` runs, and a failure of
 * that is one logged line. A step waits beside it, since a pass
 * without a due sweep merges nothing: a repository has one waiting step, the newest, and waiting
 * steps run before the waiting after part. A failed part is logged and the next one still runs.
 * Once `signal` aborts, no part starts: one due then, or waiting then, is dropped with one logged
 * line, and the one in hand finishes. `now` times each part from its own start, a waiting one from
 * the moment it runs.
 */
export function afterChain(
  log: (text: string) => void,
  signal: AbortSignal,
  now: () => number,
): AfterChain {
  let running: Promise<void> | null = null
  let waiting: AfterPass | null = null
  const steps = new Map<string, AfterPass>()
  let since: number | null = null
  /** The `dropped` calls of the replaced parts. */
  let drops: Promise<unknown> = Promise.resolve()
  /** Takes the next part to run: the oldest waiting step, else the waiting after part. */
  const take = () => {
    for (const [repo, step] of steps) {
      steps.delete(repo)
      return step
    }
    const after = waiting
    waiting = null
    return after
  }
  const drain = async (first: AfterPass) => {
    for (let next: AfterPass | null = first; next;) {
      since = now()
      try {
        await next()
      } catch (error) {
        log(`dispatcher: merge chain failed: ${failureCategory(error)}`)
      }
      next = take()
      if (next && signal.aborted) {
        log(`dispatcher: stopping, the waiting merge chain never runs`)
        steps.clear()
        waiting = next = null
      }
    }
    running = null
    since = null
  }
  /** Runs `part` when the chain is idle, else has `keep` hold it; neither once aborted. */
  const queue = (part: AfterPass, keep: () => void) => {
    if (signal.aborted) return log(`dispatcher: stopping, no merge chain starts`)
    if (running) keep()
    else running = drain(part)
  }
  return {
    busySince: () => since,
    step: (repo, run) => queue(run, () => steps.set(repo, run)),
    due(after) {
      queue(after, () => {
        const replaced = waiting
        waiting = after
        if (!replaced) return
        log(`dispatcher: a waiting merge chain is dropped for a newer pass's`)
        const freed = replaced.dropped?.().catch((error) =>
          log(`dispatcher: a dropped merge chain was not cleaned up: ${failureCategory(error)}`)
        )
        drops = Promise.all([drops, freed])
      })
    },
    async settled() {
      await running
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
 * aborts, the loop returns only after the after part in hand finishes. Outside a pass the poll beats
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
  let standby: Standby = []
  let running: Promise<void> | null = null
  let pending = false
  const failed = (operation: string, error: unknown) =>
    deps.log(`dispatcher: ${operation} failed: ${failureCategory(error)}`)
  const passes = async () => {
    do {
      pending = false
      try {
        const after = await beatingPass(deps, (items) => standby = items)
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
        await deps.refreshUsage()
      } catch (error) {
        deps.log(`dispatcher: usage not refreshed: ${failureCategory(error)}`)
      }
      if (signal.aborted) break
      watch?.poll()
      await deps.pushes?.().catch((error) =>
        deps.log(`dispatcher: push work failed: ${failureCategory(error)}`)
      )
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
      const next = decide(memo, signals, now)
      const rested = memo.restUntil !== null && now >= memo.restUntil
      memo = next.memo
      if (next.pass && !signal.aborted) {
        if (signals.free && rested) {
          const current = standby
          for (const start of current) {
            if (signal.aborted || current !== standby) break
            await start().catch((error) => failed(`standby start`, error))
          }
        }
        if (signal.aborted) break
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
 * launch that hangs holds the next only for {@link LAUNCH_DEADLINE_MS}. A standby `starter`
 * (`StarterDeps.standby`) also refuses while its project's account is held, paused or without a
 * sign-in (only a quota hold or a pause can move to another account of its pool), its group is at
 * its daily limit, or its idle hold or a load hold is in force, and when any of them cannot be
 * read: the tick applied them to its own starts moments before. It refuses too while the issue's row
 * has stored merges or watches, which the next pass lands or settles first.
 */
export function startRoom(sql: postgres.Sql, starter: StarterDeps) {
  return <T>(
    candidate: Pick<Decision, `issue` | `project` | `mergeRun`> & { kind?: DecisionKind },
    start: () => Promise<T>,
  ) => {
    const launch = async () => {
      const { project, issue } = candidate
      if (!project) return
      const free = await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
        const now = starter.now()
        if (await readOwnPause(tx, now) || !(await liveProjects(tx)).has(project)) {
          return false
        }
        if ((await tx`SELECT 1 FROM project_stops WHERE project = ${project}`).length) return false
        const items = await readItems(tx, now)
        const item = items.find((row) => row.issue === issue)
        const queued = candidate.kind === DecisionKind.Start
        if (queued && item?.status !== QueueStatus.Queued) return false
        if (
          starter.standby && (await tx`SELECT 1 FROM queue_items
            WHERE issue = ${issue} AND (merges IS NOT NULL OR watches IS NOT NULL)`).length
        ) return false
        const ceiling = (await readOwnCeiling(tx)) ?? null
        const limits = new Map((await readOwnLimits(tx)).map((row) => [row.project, row.max_leads]))
        const running = (await readRunningRows(tx)).map(runningRunOf)
        if (issue && running.some((run) => run.issue?.toLowerCase() === issue.toLowerCase())) {
          return false
        }
        const slot = {
          project,
          issue,
          // A continuation is never exclusive, as in the tick (`parked.ts`).
          exclusive: !CONTINUE_KINDS.some((kind) => kind === candidate.kind) &&
            (item?.exclusive ?? false),
          source: queued && item ? item.source : ``,
        }
        if (noLeadRoom(slot, items, { ceiling, limits, running }, [], candidate.mergeRun)) {
          return false
        }
        if (!starter.standby) return true
        const held = {
          stops: new Map(),
          ...await readOwnAccountHolds(tx, now),
          groupHolds: await readGroupHolds(tx, now),
        }
        return projectHold(held, project) === null && await readOwnIdleHolds(tx)
      }).then(async (idle) => {
        if (typeof idle === `boolean`) return idle
        if (idleHold(idle, project, starter.now())) return false
        // The load signals are slow reads, so they come after the transaction.
        return !await heldBy(await readLoadLimits(sql), starter.signals)
      }).catch((error) => {
        starter.log(`starter: room unreadable: ${failureCategory(error)}`)
        return false
      })
      if (free) return await start()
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
 * The merge chain starts one sweep at a time. Keep its session only while it or a publication
 * still holds locks. After a database restart a new reservation can use a fresh connection.
 */
export function batchSessions<T extends { release(): void }>(
  pool: { reserve(): Promise<T> },
  publications: ReadonlyMap<string, Promise<void>>,
) {
  let current: T | undefined
  let users = 0
  return async () => {
    const sql = current ??= await pool.reserve()
    users++
    const release = () => {
      if (--users) return
      current = undefined
      sql.release()
    }
    return {
      sql,
      [Symbol.dispose]() {
        if (publications.size) void Promise.allSettled(publications.values()).then(release)
        else release()
      },
    }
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
 * ({@link afterPass}): the merges, the release steps and the pushes, which the dispatcher runs on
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
    batch?: {
      reserve: ReturnType<typeof batchSessions<postgres.ReservedSql>>
      scratch: ScratchPorts
      publications: Map<string, Promise<void>>
      deferred: Map<string, string>
    }
    replaceStandby?: ReplaceStandby
    mainQueue?: Map<string, string>
    conflictHolds?: Map<string, ConflictHold>
    previousBases?: Map<string, string[]>
    updates?: Map<string, Promise<void>>
    outage?: TickOutage
  },
  starter: StarterDeps,
  log: (text: string) => void,
  ci: CiPipelines = NO_CI,
  push: Pusher = NO_PUSH,
  mergeMain: MergeMain = NO_MERGE_MAIN,
  checkouts: CheckoutPorts | null = null,
  bumps: ReleaseBumps = NO_BUMPS,
  signal: AbortSignal = NEVER,
): Promise<AfterPass | null> {
  const stopped = stopping(signal, log)
  if (stopped(`the dead runs`)) return null
  await starter.closeDeadRuns().catch((error) =>
    log(`dispatcher: dead runs not closed: ${failureCategory(error)}`)
  )
  if (stopped(`the red mains`)) return null
  await liveRedMains(hostLiveRedDeps(deps.sql, deps.github, log, ci, deps.signals))
  if (stopped(`the tick`)) return null
  await starter.reconcileLaunches()
  const tick = await runTick({ ...deps, github: stoppingGitHub(deps.github, signal), signal })
  log(`dispatcher: ${tick.line}`)
  if (tick.committed) deps.outage?.good()
  else if (tick.failure !== null && !signal.aborted) await deps.outage?.failed(tick.failure)
  // The briefs reuse the tick's reads, so a pass reads each load signal at most once.
  const starts = tick.signals ? { ...starter, signals: tick.signals } : starter
  if (stopped(`the starts`)) return null
  const withRoom = startRoom(deps.sql, starter)
  deps.replaceStandby?.(
    tick.standby.map((item) => () => {
      const standby = { ...starter, standby: true as const }
      return startDecided([item], standby, startRoom(deps.sql, standby)).then(() => {})
    }),
  )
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
    checkouts,
    bumps,
    signal,
  }
  const after: AfterPass = () => afterPass(tick, rest)
  const { sweptAt } = tick
  if (sweptAt) {
    // Its search's merges never ran, so the next pass searches again. A newer search's time stays.
    after.dropped = async () => {
      await deps.sql`DELETE FROM gate_sweep WHERE swept_at = ${sweptAt}`
    }
  }
  return after
}

/** Whether `signal` aborted, logging the phase a pass then skips. */
function stopping(signal: AbortSignal, log: (text: string) => void) {
  return (phase: string) => {
    if (signal.aborted) log(`dispatcher: stopping, pass ends before ${phase}`)
    return signal.aborted
  }
}

/** What {@link afterPass} takes from {@link startingPass}'s arguments. */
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
  checkouts: CheckoutPorts | null
  bumps: ReleaseBumps
  signal: AbortSignal
}

/**
 * A pass's after part, from what its tick found: the gate-passed PRs ready to merge
 * (`merge-green.ts`), whose red pipelines go through `ci` and whose conflicts through `mergeMain`.
 * The merges walk every open PR and can take minutes, while a merge never frees a slot the tick
 * already decided on, so the pass ends before them (spy4x/ringmaster#1255, spy4x/issuemill#1075).
 * The merges take only the lead room the tick left after reserving its own starts, counted
 * against the runs running when each merge asks ({@link chainRoom}), since the next pass may have
 * started runs meanwhile. Without `ci` no pipeline can be read or restarted, so every red PR goes
 * to a lead run; without `mergeMain` every conflicting PR does. Without `checkouts` a merge's
 * close-out cleans no worktree or branch (`close-out.ts`). After the merges, `bumps` merges and
 * tags the releases in flight (`release-tag.ts`) and opens the bump PR of each recorded release
 * that may open one (`release-bump.ts`), outside the tick's transactions, since the checks, the
 * bump and their pushes take minutes; without it no release moves. Both release steps wait, with
 * one logged line, while the engine's own pause or the start guard holds ({@link releaseWait}):
 * the old engine may run or a deploy rewrites the live code. They wait too when that check throws.
 * Merges that throw are one line, so neither keeps the pushes from going out. Last, the trouble
 * pushes (`trouble-pushes.ts`) and the milestone pushes (`milestone-pushes.ts`), from the focus the
 * tick read and its queue rows, and the standstill push of each group that started nothing for hours
 * (`standstill.ts`), through `push`. Without `push` no push goes out, and each pass tries it again.
 */
async function afterPass(
  tick: Awaited<ReturnType<typeof runTick>>,
  { deps, starter, starts, failed, log, ci, push, mergeMain, checkouts, bumps, signal }: AfterDeps,
): Promise<void> {
  const { decisions, toMerge, unread, room, focus, hold } = tick
  const stopped = stopping(signal, log)
  if (stopped(`the merges`)) return
  const running = async () => (await readRunningRows(deps.sql)).map(runningRunOf)
  const slots = room ? chainRoom(room, running) : NO_ROOM
  try {
    const deploying = await mergePass(toMerge, {
      deps,
      starter,
      starts,
      log,
      ci,
      mergeMain,
      checkouts,
      signal,
    }, {
      room: slots,
      unread,
      batched: !!tick.sweptAt,
    })
    if (deploying && tick.sweptAt) {
      await deps.sql`DELETE FROM gate_sweep WHERE swept_at = ${tick.sweptAt}`
    }
  } catch (error) {
    log(`dispatcher: merge step failed: ${failureCategory(error)}`)
  }
  if (stopped(`the release steps`)) return
  const wait = await releaseWait(deps.sql, starter, deps.now()).catch((error) =>
    `they could not be checked: ${failureCategory(error)}`
  )
  if (wait) log(`dispatcher: release steps wait: ${wait}`)
  else {
    if (room && !room.stop && !signal.aborted) {
      await recover(deps, starts, slots, startRoom(deps.sql, starter), signal).catch((error) =>
        log(`dispatcher: recovery failed: ${failureCategory(error)}`)
      )
    }
    if (signal.aborted) return
    const bumped = await bumps().catch((error) => [
      `release bumps not run: ${failureCategory(error)}`,
    ])
    for (const line of bumped) log(`dispatcher: ${line}`)
  }
  if (stopped(`the trouble pushes`)) return
  await troublePushes(decisions, hostTroubleDeps(deps.sql, push, deps.now, log), hold, failed)
  if (stopped(`the milestone pushes`)) return
  await milestonePushes(focus, room?.items ?? [], hostMilestoneDeps(deps.sql, push, deps.now, log))
  const cause = room && { ...room, stop: hold ? `held: ${hold.why}` : room.stop }
  await standstill(decisions, cause, hostStandstillDeps(deps.sql, push, deps.now, log), failed)
}

/** What a merge pass needs of {@link AfterDeps}. */
type MergeParts = Pick<
  AfterDeps,
  `deps` | `starter` | `starts` | `log` | `ci` | `mergeMain` | `checkouts` | `signal`
>

/**
 * Merge on green over `toMerge`, with the ports of this host and the diagnoses read and saved. A
 * `batched` pass also runs the batches when the dispatcher has them. Answers whether the start
 * guard refused for a deploy.
 */
async function mergePass(
  toMerge: readonly MergeCandidate[],
  { deps, starter, starts, log, ci, mergeMain, checkouts, signal }: MergeParts,
  { room, unread, batched, only }: {
    room: LeadRoom
    unread: readonly string[]
    batched: boolean
    only?: string
  },
): Promise<boolean> {
  // A read failure keeps the normal cooldown, as does an active old engine.
  let deploying = false
  // Kept in the database, so a restart does not diagnose every red head again. Saved only after a
  // read that worked: an empty map from a failed one would wipe the table.
  const diagnosed = await readDiagnoses(deps.sql).catch((error) => {
    log(`dispatcher: diagnoses not read: ${error instanceof Error ? error.message : error}`)
    return null
  })
  const ports: MergeDeps = {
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
      await startRoom(deps.sql, starter)(
        { project: projectOf(item.issue), issue: item.issue },
        async () => {
          if ((await readGroupHolds(deps.sql, deps.now())).has(projectOf(item.issue))) return
          return await startUnqueued(starts, item, cause)
        },
      ) ??
        { line: `lead run not started: no longer room`, notStarted: true },
    mergeMain,
    mainQueue: deps.mainQueue,
    conflictHolds: deps.conflictHolds,
    diagnosed: diagnosed ?? new Map(),
    previousBases: deps.previousBases,
    updates: deps.updates,
    checkouts,
    now: deps.now,
    wait: (ms) => delay(ms, { signal }).catch(() => {}),
    signal,
    log,
    only,
  }
  if (deps.batch && checkouts && batched) {
    using session = await deps.batch.reserve()
    const lock = session.sql
    await mergeGreen(toMerge, {
      ...ports,
      unread,
      publications: deps.batch.publications,
      deferred: deps.batch.deferred,
      batches: {
        ...batchStore(lock, deps.now),
        git: batchGit(checkouts.exec, deps.batch.scratch, ci),
        review: (project, plan, previous, poll) =>
          batchReview(
            deps.sql,
            starts,
            project,
            plan.base,
            plan.head,
            previous,
            checkouts.exec,
            deps.scan,
            plan.included,
            poll,
          ),
      },
    })
  } else await mergeGreen(toMerge, ports)
  if (diagnosed) {
    await saveDiagnoses(deps.sql, diagnosed).catch((error) =>
      log(`dispatcher: diagnoses not saved: ${error instanceof Error ? error.message : error}`)
    )
  }
  return deploying
}

/** What {@link mergeStep} takes: {@link startingPass}'s arguments of the same names. */
export type StepDeps = Omit<MergeParts, `starts`>

/**
 * One repository's merge step (docs/engine-queue.md, "Merge on green"), run when its main's push
 * pipeline passed: reads that repository's gate-passed PRs, judges them on the queue as it is now,
 * and merges on green as a pass does, starting no lead run. It leaves the gate sweep's clock alone,
 * adopts nothing and runs no release step or push. After merging what it could, it throws when a
 * GitHub call failed, so the watch on main tries it again. A stopped one does not, nor one in which
 * GitHub refused a merge, since another try would count that refusal again.
 */
export async function mergeStep(repo: string, at: StepDeps): Promise<void> {
  const { deps, log, signal } = at
  log(`dispatcher: main's check passed in ${repo}, merge step for it`)
  let failed = false
  let refused = false
  const github = notingGitHub(deps.github, (refusal) => refusal ? refused = true : failed = true)
  const sweep = await findGatePassed(
    stoppingGitHub(github, signal),
    await sweptProjects(deps.sql),
    repo,
  )
  for (const line of sweep.lines) log(`dispatcher: ${line}`)
  const toMerge = await deps.sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const now = deps.now()
    const live = await liveProjects(tx)
    const mirrored = await readInputs(tx, now, live.size > 0)
    const inputs = live.size > 0
      ? withoutLiveOldQueue(await ownInputs(tx, mirrored, now, live), live)
      : mirrored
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
  if (toMerge.length && !signal.aborted) {
    await mergePass(toMerge, { ...at, deps: { ...deps, github }, starts: at.starter }, {
      room: NO_ROOM,
      unread: sweep.unread ?? [],
      batched: true,
      only: repo,
    })
  }
  if ((failed || sweep.lines.length) && !refused && !signal.aborted) {
    throw new DiagnosticError(`a GitHub call failed in the merge step for ${repo}`)
  }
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
  pipeline: () => Promise.resolve(null),
  stepLog: () => Promise.resolve(null),
  restart: () => Promise.resolve(false),
}
