/**
 * `engine:tick`: one shadow tick (docs/engine-queue.md), answered as the exit code and one JSON
 * body, `{ success, output | error }`.
 *
 * @module
 */
import { DecisionKind } from "./queue.ts"
import { tick, type TickDeps } from "./tick.ts"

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
}

/**
 * Runs one tick. It takes no argument: one answers exit code 2 and runs nothing. A tick another
 * one holds back answers 0 with `skipped`; a failure (Postgres or `gh` away) answers 1.
 */
export async function main(args: readonly string[], deps: TickDeps): Promise<Outcome> {
  if (args.length > 0) {
    return { code: 2, body: { success: false, error: `engine:tick takes no argument` } }
  }
  try {
    const result = await tick(deps)
    if (!result) {
      return { code: 0, body: { success: true, output: { skipped: `another tick runs` } } }
    }
    return {
      code: 0,
      body: {
        success: true,
        output: {
          tickId: result.tickId,
          decisions: result.decisions.map((d) => ({ ...d, kind: KINDS[d.kind] })),
          queue: result.lines,
          waiting: result.waiting,
        },
      },
    }
  } catch (error) {
    return { code: 1, body: { success: false, error: (error as Error).message } }
  }
}
