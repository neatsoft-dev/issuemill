/**
 * `engine:tick`: one tick that records its decisions and starts nothing (docs/engine-queue.md),
 * answered as the exit code and one JSON body, `{ success, output | error }`.
 *
 * @module
 */
import type { LoadHold, LoadSignals } from "./load-hold.ts"
import type { MergeCandidate, RoomState } from "./merge-green.ts"
import { type Decision, DecisionKind } from "./queue.ts"
import type { FocusState } from "./plan.ts"
import { readOnlyGitHub } from "./read-only.ts"
import { dryTick, tick, type TickDeps } from "./tick.ts"

/** The exit code and the JSON body the script prints. */
export interface Outcome {
  code: number
  body: { success: true; output: unknown } | { success: false; error: string }
}

/** The decision kinds by name, as the output prints them. */
export const KINDS: Record<DecisionKind, string> = {
  [DecisionKind.WouldStart]: `would_start`,
  [DecisionKind.Skipped]: `skipped`,
  [DecisionKind.Waiting]: `waiting`,
  [DecisionKind.Dropped]: `dropped`,
  [DecisionKind.Stopped]: `stopped`,
  [DecisionKind.WouldContinue]: `would_continue`,
  [DecisionKind.WouldPlan]: `would_plan`,
  [DecisionKind.WouldHoldMerge]: `would_hold_merge`,
  [DecisionKind.WouldFileFix]: `would_file_fix`,
  [DecisionKind.WouldAlert]: `would_alert`,
  [DecisionKind.WouldRelease]: `would_release`,
  [DecisionKind.WouldHoldRelease]: `would_hold_release`,
  [DecisionKind.WouldReleaseStep]: `would_release_step`,
  [DecisionKind.Start]: `start`,
  [DecisionKind.Continue]: `continue`,
  [DecisionKind.Plan]: `plan`,
}

/**
 * Runs one tick and answers its outcome and, once its transaction has committed, its decisions and
 * the PRs the dispatcher may merge, the focus, load hold and load signals it read; none when
 * another tick held it back or it failed, so `hold` is then `undefined`: not read this pass.
 */
export async function runTick(
  deps: TickDeps,
): Promise<{
  outcome: Outcome
  decisions: readonly Decision[]
  toMerge: readonly MergeCandidate[]
  room: RoomState | null
  focus: readonly FocusState[]
  hold: LoadHold | null | undefined
  signals: LoadSignals | undefined
}> {
  const none = {
    decisions: [],
    toMerge: [],
    room: null,
    focus: [],
    hold: undefined,
    signals: undefined,
  }
  try {
    const result = await tick(deps)
    if (!result) {
      const body = { success: true as const, output: { skipped: `another tick runs` } }
      return { outcome: { code: 0, body }, ...none }
    }
    const output = {
      tickId: result.tickId,
      decisions: result.decisions.map((d) => ({ ...d, kind: KINDS[d.kind] })),
      queue: result.lines,
      waiting: result.waiting,
    }
    return {
      outcome: { code: 0, body: { success: true, output } },
      decisions: result.decisions,
      toMerge: result.toMerge,
      room: result.room,
      focus: result.focus,
      hold: result.hold,
      signals: result.signals,
    }
  } catch (error) {
    const body = { success: false as const, error: (error as Error).message }
    return { outcome: { code: 1, body }, ...none }
  }
}

/**
 * Runs one {@link dryTick} with a GitHub that refuses writes and answers what the tick would
 * decide now, keeping nothing.
 */
async function runDry(deps: TickDeps): Promise<Outcome> {
  try {
    const result = await dryTick({ ...deps, github: readOnlyGitHub(deps.github) })
    if (!result) {
      return { code: 0, body: { success: true, output: { skipped: `another tick runs` } } }
    }
    const output = {
      dryRun: true,
      decisions: result.decisions.map((d) => ({ ...d, kind: KINDS[d.kind] })),
      queue: result.lines,
    }
    return { code: 0, body: { success: true, output } }
  } catch (error) {
    return { code: 1, body: { success: false, error: (error as Error).message } }
  }
}

/**
 * `engine:tick`: runs one tick and records it, starting nothing. `--dry-run` instead prints what
 * the tick would decide now and why, by the tick's own code, writing nothing to the database or
 * GitHub. Any other argument answers exit code 2 and runs nothing. A tick another one holds back
 * answers 0 with `skipped`; a failure (Postgres or `gh` away) answers 1.
 */
export async function main(args: readonly string[], deps: TickDeps): Promise<Outcome> {
  if (args.length === 1 && args[0] === `--dry-run`) return await runDry(deps)
  if (args.length > 0) {
    const error = `engine:tick takes no argument but --dry-run`
    return { code: 2, body: { success: false, error } }
  }
  return (await runTick(deps)).outcome
}
