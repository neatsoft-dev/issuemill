/**
 * The design gate (docs/engine-queue.md, "Design approval"): a lead run of a `design` issue whose
 * decision was asked ends `done` only when the owner's live answer to the current decision picked
 * its first option, Approve. Else `finish` stores the run as failed, so the build issues the design
 * issue blocks stay held, and the tick reopens the issue if the run closed it.
 *
 * @module
 */
import type postgres from "postgres"
import { RunMode } from "@domain/engine"
import { type Run, RunStatus } from "@server/engine-runs/run.ts"
import { ERROR_MAX } from "./answered.ts"
import type { GitHub } from "./github.ts"
import { hasLabel } from "./plan.ts"
import { QueueStatus } from "./queue.ts"

/** The label of an issue whose design the owner approves before its build issues start. */
export const DESIGN = `design`

/** What a refusal's reason starts with. */
export const REFUSAL = `design not approved: `

/** What the reason starts with once the issue is open again, so no later pass asks `gh`. */
const REOPENED = `design not approved (reopened): `

/**
 * Where the current decision of an issue stands: `none` when no earlier lead run's own answer asked
 * one, `unanswered` without a live answer, `approved` for the first option, `changes` for another
 * option, and `note` for a live note that picked none.
 */
export type DesignState = `none` | `unanswered` | `approved` | `changes` | `note`

/**
 * The state of the newest decision that a lead run on `issue`, started before `startedAt`, asked
 * in its own answer, so an Approve on an older decision is never read. A decision raised with
 * `engine:ask` is not read. The live answer is the one not undone; an answer that `applyAnswers`
 * has not yet applied still counts.
 */
export async function readDesignState(
  sql: postgres.Sql,
  issue: string,
  startedAt: Date,
): Promise<DesignState> {
  const [row] = await sql<{ index: number | null; note: string | null; answered: boolean }[]>`
    SELECT ans.option_index AS "index", ans.note, ans.id IS NOT NULL AS answered
    FROM asks a
    JOIN runs r ON r.id = a.run_id AND r.mode = ${RunMode.Lead}
      AND lower(r.issue) = lower(${issue}) AND r.started_at < ${startedAt}
    LEFT JOIN ask_answers ans ON ans.ask_id = a.id AND ans.undone_at IS NULL
      AND ans.kind = 'answer'
    WHERE a.kind = 'decision' AND a.source = 'run:' || a.run_id::text
    ORDER BY a.created_at DESC, a.id DESC LIMIT 1`
  if (!row) return `none`
  if (!row.answered) return `unanswered`
  if (row.index === 0) return `approved`
  return row.index === null ? `note` : `changes`
}

/** Why a run that ended `status` on an issue with (`design`) or without the label is refused. */
export function designRefusal(status: RunStatus, design: boolean, state: DesignState) {
  if (status !== RunStatus.Done || !design || state === `none` || state === `approved`) return null
  return REFUSAL + {
    unanswered: `the decision has no answer`,
    changes: `the owner asked for changes`,
    note: `the owner answered with a note, not Approve`,
  }[state]
}

/**
 * The check `finish` runs before it stores a `done` run: the reason to store it failed instead, or
 * `null`. The state is read first, so a run of an issue never asked a decision, or approved,
 * makes no `gh` call. A database or `gh` error throws, and `finish` keeps the run done, since a
 * decision answered with another option is routine on issues that are no design.
 */
export function designGate(
  deps: { sql: postgres.Sql; github: Pick<GitHub, `viewIssue`> },
) {
  return async (
    run: Pick<Run, `mode` | `issue` | `status` | `startedAt`>,
  ): Promise<string | null> => {
    if (run.mode !== RunMode.Lead || !run.issue || run.status !== RunStatus.Done) return null
    const state = await readDesignState(deps.sql, run.issue, run.startedAt)
    if (state === `none` || state === `approved`) return null
    const design = hasLabel(await deps.github.viewIssue(run.issue), DESIGN)
    return designRefusal(run.status, design, state)
  }
}

/**
 * Reopens each issue of a queued or blocked item whose run `finish` refused, and rewrites the
 * reason to {@link REOPENED}'s, so a later pass asks `gh` nothing. Runs under the tick's lock,
 * before the pass reads any row and outside a transaction. `updated_at` stays, so a blocked item
 * keeps its `blocked_at`, which `answered.ts` matches an answer on. An issue `gh` fails on keeps
 * its reason, so the next pass tries again; its line says why.
 */
export async function reopenRefused(sql: postgres.Sql, github: GitHub): Promise<string[]> {
  const items = await sql<{ issue: string; reason: string }[]>`
    SELECT issue, reason FROM queue_items
    WHERE status = ANY(${[QueueStatus.Queued, QueueStatus.Blocked]}::int[])
      AND starts_with(reason, ${REFUSAL}) ORDER BY issue`
  const lines: string[] = []
  for (const { issue, reason } of items) {
    try {
      if (await github.issueState(issue) === `closed`) {
        await github.reopenIssue(
          issue,
          `<!-- agent -->\nReopened: the design was closed before the owner approved it. ` +
            `${reason.slice(REFUSAL.length)}. Its build issues stay blocked until the owner ` +
            `picks Approve.`,
        )
        lines.push(`design reopened: ${issue}`)
      }
      await sql`UPDATE queue_items SET reason = ${REOPENED + reason.slice(REFUSAL.length)}
        WHERE issue = ${issue} AND reason = ${reason}`
    } catch (error) {
      const why = (error as Error).message.replace(/\s+/g, ` `).slice(0, ERROR_MAX)
      lines.push(`design reopen waits: ${issue}: ${why}`)
    }
  }
  return lines
}
