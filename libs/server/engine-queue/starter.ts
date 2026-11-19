/**
 * The starter (docs/engine-queue.md, "When a pass runs"): after a tick has committed, it starts one
 * lead run for each `start` decision, through the run lifecycle (`@server/engine-runs`). Only the
 * dispatcher calls it; `engine:tick` records its decisions and starts nothing. Every machine access
 * is a port, so the tests run no process. Nothing throws out of a pass: a refusal or a failure is
 * one log line.
 *
 * @module
 */
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RunMode } from "@domain/engine"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { type Decision, DecisionKind, type QueueItem } from "./queue.ts"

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
 * Starts one lead run per `start` decision, in order. A pass without one checks nothing. The old
 * engine's state is read once, and anything but a stopped state refuses every start of the pass. A
 * failed start is logged and the next decision still goes on.
 */
export async function startDecided(
  decisions: readonly Decision[],
  deps: StarterDeps,
): Promise<void> {
  const issues = decisions.flatMap((decision) =>
    decision.kind === DecisionKind.Start && decision.issue ? [decision.issue] : []
  )
  if (issues.length === 0) return
  const refused = await guard(deps)
  if (refused) return deps.log(`starter: refused ${issues.length} start(s): ${refused}`)
  let brief: string
  try {
    brief = await deps.leadBrief()
    if (!brief.trim()) throw new Error(`the lead brief is empty`)
  } catch (error) {
    return deps.log(`starter: refused ${issues.length} start(s): ${messageOf(error)}`)
  }
  for (const issue of issues) await startOne(deps, issue, brief)
}
