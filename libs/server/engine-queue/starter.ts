/**
 * The starter (docs/engine-queue.md, "When a pass runs"): after a tick has committed, it starts one
 * lead run for each `start` and each `continue` decision, through the run lifecycle
 * (`@server/engine-runs`). Only the dispatcher calls it; `engine:tick` records its decisions and
 * starts nothing. Every machine access is a port, so the tests run no process. Nothing throws out
 * of a pass: a refusal or a failure is one log line.
 *
 * @module
 */
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RunMode } from "@domain/engine"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import type { ParkedStart } from "./mirror.ts"
import { MODELS } from "./parked.ts"
import { type Decision, DecisionKind, type QueueItem } from "./queue.ts"
import { ISSUE_REF } from "./refs.ts"

/** The old engine's service: while it may be running, the new engine starts nothing. */
export const OLD_ENGINE_UNIT = `runs-dashboard.service`
/** The states of {@link OLD_ENGINE_UNIT} that allow a start. Any other output refuses it. */
const STOPPED_STATES = [`inactive`, `failed`]

/** The text every lead run's brief starts with. */
export const LEAD_BRIEF_FILE = new URL(`./lead-brief.md`, import.meta.url)

/** A lead run's limits: the deadline in seconds, the budget in micro-dollars, and its turns. */
export const LEAD_DEADLINE_SEC = 10_800
export const LEAD_BUDGET_MICROS = 100_000_000
export const LEAD_MAX_TURNS = 99_999
/** How long a claim holds its item: the run's deadline plus 15 minutes, as in the old engine. */
export const LEAD_LEASE_MS = (LEAD_DEADLINE_SEC + 900) * 1000

/** The longest GitHub-sourced value a brief or a log line carries. */
const LINE_MAX = 500

/** What a brief reads from an item's queue row. */
export type BriefItem = Pick<QueueItem, `issue` | `title` | `source` | `reason` | `handoff`>

/** What the starter needs from the machine. */
export interface StarterDeps {
  /** What `systemctl --user is-active` printed for {@link OLD_ENGINE_UNIT}; throws if it never ran. */
  oldEngineState(): Promise<string>
  /** The text of {@link LEAD_BRIEF_FILE}. */
  leadBrief(): Promise<string>
  /** The item's queue row as it stands after the commit, or `null` when it is gone. */
  readItem(issue: string): Promise<BriefItem | null>
  /** Claims the queued item for the run `runId`; answers false when it is not queued any more. */
  claim(issue: string, runId: string, leaseUntil: Date, now: Date): Promise<boolean>
  /** Queues again the item the run `runId` claimed. */
  giveBack(runId: string): Promise<void>
  /** The parked run `id` from its own row, or `null` when it is no longer parked with a handoff. */
  readParked(id: string): Promise<ParkedStart | null>
  /** Records that the run `runId` continues `parkedId`; false when another run did already. */
  claimParked(parkedId: string, runId: string, now: Date): Promise<boolean>
  /** Lets the parked run the run `runId` claimed wait again. */
  giveBackParked(runId: string): Promise<void>
  /** Closes the `runs` rows left running by a unit that died before `finish`. */
  closeDeadRuns(): Promise<void>
  /** Starts one run through the lifecycle. */
  start(input: StartInput): Promise<Outcome>
  now(): Date
  /** The home folder; every lead run works in `<home>/sync/code`. */
  home: string
  log(line: string): void
}

/**
 * `text` on one line, at most {@link LINE_MAX} characters: GitHub writes titles and sources, and a
 * line break in one could otherwise add a section of its own to the brief.
 */
export const oneLine = (text: string) =>
  text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ` `).trim().slice(0, LINE_MAX)

const messageOf = (error: unknown) =>
  oneLine(error instanceof Error ? error.message : String(error))

/** The old engine's state from `exec`; throws when `systemctl` never ran or was killed. */
export async function oldEngineState(
  exec: (argv: string[]) => Promise<RunCommandResult>,
): Promise<string> {
  const done = await exec([`systemctl`, `--user`, `is-active`, OLD_ENGINE_UNIT])
  if (done.code < 0 || done.signal) throw new Error(done.error ?? `systemctl did not finish`)
  return done.stdout
}

/** Why `output` of `systemctl is-active` refuses a start, or `null` when the old engine is stopped. */
export function refusal(output: string): string | null {
  const state = output.replace(/\n$/, ``)
  if (STOPPED_STATES.includes(state)) return null
  return state ? `${OLD_ENGINE_UNIT} is "${oneLine(state)}"` : `${OLD_ENGINE_UNIT} printed no state`
}

/**
 * The brief of `item`'s lead run: the shared text, the item, then the handoff the last run stored,
 * its lines kept as written.
 */
export function leadBriefText(brief: string, item: BriefItem): string {
  const lines = [
    `- Issue: ${oneLine(item.issue)}`,
    `- Title: ${oneLine(item.title)}`,
    `- Source: ${oneLine(item.source)}`,
    ...(item.reason ? [`- Where an earlier run left it: ${oneLine(item.reason)}`] : []),
  ]
  const handoff = item.handoff ? [`## The last run's handoff`, item.handoff] : []
  return [brief.trim(), `## Your issue`, lines.join(`\n`), ...handoff].join(`\n\n`)
}

/** The run that works on `item`. */
export const leadInput = (item: BriefItem, brief: string, home: string): StartInput => ({
  name: `lead ${item.issue}`,
  issue: item.issue,
  mode: RunMode.Lead,
  model: `opus`,
  effort: `medium`,
  cwd: `${home}/sync/code`,
  deadlineSec: LEAD_DEADLINE_SEC,
  budgetMicros: LEAD_BUDGET_MICROS,
  maxTurns: LEAD_MAX_TURNS,
  allow: [],
  brief: leadBriefText(brief, item),
})

/**
 * The brief of the run that continues `parked`: the shared text, the issue, then the parked run's
 * handoff, its lines kept as written.
 */
export function continueBriefText(brief: string, parked: ParkedStart): string {
  const lines = [
    `- Issue: ${parked.issue ? oneLine(parked.issue) : `none`}`,
    `- Continues: the parked run ${parked.id}, from its handoff`,
  ]
  const handoff = [`## The last run's handoff`, parked.handoff]
  return [brief.trim(), `## Your issue`, lines.join(`\n`), ...handoff].join(`\n\n`)
}

/**
 * Why the parked row `parked` may not be started under `home`, or `null`: its model, its folder,
 * which must be `<home>/sync/code` or a folder in it, or its issue reference. The tick checked the
 * same, so a refusal here means the row changed or names another home.
 */
export function parkedRefusal(parked: ParkedStart, home: string): string | null {
  if (!MODELS.includes(parked.model)) return `its model ${oneLine(parked.model)} is not allowed`
  const root = `${home}/sync/code`
  const parts = parked.cwd.slice(root.length).split(`/`).slice(1)
  if (
    !(parked.cwd === root || parked.cwd.startsWith(`${root}/`)) ||
    parts.some((part) => part === `` || part === `.` || part === `..`)
  ) {
    return `its folder ${oneLine(parked.cwd)} is not in ${root}`
  }
  if (parked.issue !== null && !ISSUE_REF.test(parked.issue)) {
    return `its issue ${oneLine(parked.issue)} is no owner/repo#n`
  }
  return null
}

/** The run that continues `parked`: a lead run with its model and folder. */
export const continueInput = (parked: ParkedStart, brief: string): StartInput => ({
  name: parked.issue ? `lead ${parked.issue}` : `lead`,
  ...(parked.issue ? { issue: parked.issue } : {}),
  mode: RunMode.Lead,
  model: parked.model,
  effort: `medium`,
  cwd: parked.cwd,
  deadlineSec: LEAD_DEADLINE_SEC,
  budgetMicros: LEAD_BUDGET_MICROS,
  maxTurns: LEAD_MAX_TURNS,
  allow: [],
  brief: continueBriefText(brief, parked),
})

/**
 * Claims `parkedId` for a new run and starts that run from the parked row, and logs how that
 * went. A row that no longer passes {@link parkedRefusal} keeps its claim, so it is never tried
 * again. A start that answers a failure gives the claim back; one that throws keeps it, because
 * its unit may be running.
 */
async function continueOne(deps: StarterDeps, parkedId: string, brief: string): Promise<void> {
  const label = `continue ${parkedId}`
  try {
    const id = uuidV7()
    const parked = await deps.readParked(parkedId)
    if (!parked) return deps.log(`starter: ${label} skipped: it is no longer parked`)
    if (!await deps.claimParked(parkedId, id, deps.now())) {
      return deps.log(`starter: ${label} skipped: another run continued or ended it`)
    }
    const refused = parkedRefusal(parked, deps.home)
    if (refused) return deps.log(`starter: ${label} refused for good: ${refused}`)
    const { body } = await deps.start({ ...continueInput(parked, brief), id })
    if (body.success) return deps.log(`starter: ${label} started: ${JSON.stringify(body.output)}`)
    deps.log(`starter: ${label} failed: ${oneLine(body.error)}`)
    await deps.giveBackParked(id)
  } catch (error) {
    deps.log(`starter: ${label} failed: ${messageOf(error)}`)
  }
}

/** Why this pass may not start or merge anything, or `null` when it may. A failed read refuses. */
export async function guard(deps: Pick<StarterDeps, `oldEngineState`>): Promise<string | null> {
  try {
    return refusal(await deps.oldEngineState())
  } catch (error) {
    return `the state of ${OLD_ENGINE_UNIT} could not be read: ${messageOf(error)}`
  }
}

/**
 * Claims `issue` and starts its lead run under the claimed id, and logs how that went. A start that
 * answers a failure gives the item back. A start that throws keeps the claim, because its unit may
 * be running: the lease decides (`expireClaims`, `store.ts`).
 */
async function startOne(deps: StarterDeps, issue: string, brief: string): Promise<void> {
  try {
    const id = uuidV7()
    const item = await deps.readItem(issue)
    if (!item) return deps.log(`starter: ${issue} skipped: its queue row is gone`)
    const now = deps.now()
    const leaseUntil = new Date(now.getTime() + LEAD_LEASE_MS)
    if (!await deps.claim(issue, id, leaseUntil, now)) {
      return deps.log(`starter: ${issue} skipped: it is no longer queued`)
    }
    const { body } = await deps.start({ ...leadInput(item, brief, deps.home), id })
    if (body.success) return deps.log(`starter: ${issue} started: ${JSON.stringify(body.output)}`)
    deps.log(`starter: ${issue} failed: ${oneLine(body.error)}`)
    await deps.giveBack(id)
  } catch (error) {
    deps.log(`starter: ${issue} failed: ${messageOf(error)}`)
  }
}

/**
 * Starts a lead run on `item` without claiming a queue row: merge on green's run on a red pipeline
 * (`merge-green.ts`), whose item may have no row. The caller has passed {@link guard} and records
 * the start per head. `notStarted` is true only when no run can be running: the brief could
 * not be read, or the start answered a failure; a start that throws may have left a unit running.
 */
export async function startUnqueued(
  deps: Pick<StarterDeps, `leadBrief` | `start` | `home`>,
  item: BriefItem,
): Promise<{ line: string; notStarted: boolean }> {
  let brief: string
  try {
    brief = await deps.leadBrief()
    if (!brief.trim()) throw new Error(`the lead brief is empty`)
  } catch (error) {
    return { line: `lead run not started: ${messageOf(error)}`, notStarted: true }
  }
  try {
    const { body } = await deps.start({ ...leadInput(item, brief, deps.home), id: uuidV7() })
    if (body.success) {
      return { line: `started a lead run: ${JSON.stringify(body.output)}`, notStarted: false }
    }
    return { line: `lead run failed: ${oneLine(body.error)}`, notStarted: true }
  } catch (error) {
    return { line: `lead run failed: ${messageOf(error)}`, notStarted: false }
  }
}

/**
 * Starts one lead run per `start` decision and per `continue` decision, in order. A pass without
 * one checks nothing. The old engine's state is read once, and anything but a stopped state
 * refuses every start of the pass. A failed start is logged and the next decision still goes on.
 */
export async function startDecided(
  decisions: readonly Decision[],
  deps: StarterDeps,
): Promise<void> {
  const starts = decisions.flatMap((decision) => {
    if (decision.kind === DecisionKind.Start && decision.issue) {
      return [(brief: string) => startOne(deps, decision.issue!, brief)]
    }
    if (decision.kind === DecisionKind.Continue && decision.parked) {
      return [(brief: string) => continueOne(deps, decision.parked!, brief)]
    }
    return []
  })
  if (starts.length === 0) return
  const refused = await guard(deps)
  if (refused) return deps.log(`starter: refused ${starts.length} start(s): ${refused}`)
  let brief: string
  try {
    brief = await deps.leadBrief()
    if (!brief.trim()) throw new Error(`the lead brief is empty`)
  } catch (error) {
    return deps.log(`starter: refused ${starts.length} start(s): ${messageOf(error)}`)
  }
  for (const start of starts) await start(brief)
}
