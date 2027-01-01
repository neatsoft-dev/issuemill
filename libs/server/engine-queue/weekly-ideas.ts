/**
 * Weekly idea label sync (spy4x/issuemill#3461): drains pending `weekly_message_ideas` rows from
 * the host dispatcher and applies Approve / Undo-Approve swaps on GitHub labels.
 *
 * Adding the target priority label before removing the old label keeps the issue prioritized even
 * if the second `gh` call fails.
 *
 * @module
 */
import type postgres from "postgres"
import { scrubCommand } from "@spy4x/platform/universal/error-reporter"
import type { WeeklyPriority, WeeklySyncAction } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { install } from "@server/engine-settings/install.ts"
import { ERROR_MAX } from "./answered.ts"
import type { GitHub } from "./github.ts"
import { hasLabel } from "./plan.ts"

/** Priority label applied when the owner approves a weekly idea. */
export const APPROVED_PRIORITY = `p3-medium`

/** Low-priority labels removed when an approved idea moves to {@link APPROVED_PRIORITY}. */
const LOW_PRIORITIES: readonly WeeklyPriority[] = [`p4-low`, `p5-someday`]

/** One `weekly_message_ideas` row awaiting GitHub label sync. */
export interface PendingWeeklyIdea {
  id: string
  issue: string
  priority: WeeklyPriority
  decidedAt: Date | null
  syncAction: WeeklySyncAction
}

/** The outcome of attempting to sync one weekly idea's GitHub labels. */
export interface WeeklyIdeaSyncResult {
  id: string
  issue: string
  action: WeeklySyncAction
  decidedAt: Date | null
  status: `applied` | `failed`
  error: string | null
}

/** Database port for reading pending weekly idea sync rows and persisting outcomes. */
export interface WeeklyIdeaSyncStore {
  /** Rows with `sync_status = 'pending'` and a non-null `sync_action`, ordered by `id`. */
  pending(): Promise<PendingWeeklyIdea[]>
  /**
   * Persists `result` only when the row is still pending for the same `action` and `decidedAt`.
   * Returns `true` when the row was updated.
   */
  record(result: WeeklyIdeaSyncResult): Promise<boolean>
}

/** Scrubs secrets, collapses whitespace to one line, and caps length at {@link ERROR_MAX}. */
function formatSyncError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return scrubCommand(raw).replace(/\s+/g, ` `).trim().slice(0, ERROR_MAX)
}

/**
 * Drains pending weekly idea sync rows and applies their label swaps on GitHub.
 *
 * Refuses issues not authored by `owner` (defaulting to `install().owner`) without writing labels.
 * Each GitHub failure or refusal is recorded on that row so subsequent rows still run.
 */
export async function syncWeeklyIdeaLabels(
  store: WeeklyIdeaSyncStore,
  github: GitHub,
  options?: { owner?: string },
): Promise<WeeklyIdeaSyncResult[]> {
  const pending = await store.pending()
  if (pending.length === 0) return []
  const owner = options?.owner ?? install().owner
  const results: WeeklyIdeaSyncResult[] = []

  for (const row of pending) {
    let result: WeeklyIdeaSyncResult
    try {
      const view = await github.viewIssue(row.issue)
      if (view.author.login.toLowerCase() !== owner.toLowerCase()) {
        throw new Error(`Refused label sync: ${row.issue} was not authored by ${owner}`)
      }
      if (row.syncAction === `approve`) {
        if (!hasLabel(view, APPROVED_PRIORITY)) {
          await github.addLabel(row.issue, APPROVED_PRIORITY)
        }
        for (const label of LOW_PRIORITIES) {
          if (hasLabel(view, label)) await github.removeLabel(row.issue, label)
        }
      } else {
        if (!hasLabel(view, row.priority)) {
          await github.addLabel(row.issue, row.priority)
        }
        if (hasLabel(view, APPROVED_PRIORITY)) {
          await github.removeLabel(row.issue, APPROVED_PRIORITY)
        }
      }
      result = {
        id: row.id,
        issue: row.issue,
        action: row.syncAction,
        decidedAt: row.decidedAt,
        status: `applied`,
        error: null,
      }
    } catch (error) {
      result = {
        id: row.id,
        issue: row.issue,
        action: row.syncAction,
        decidedAt: row.decidedAt,
        status: `failed`,
        error: formatSyncError(error),
      }
    }
    await store.record(result)
    results.push(result)
  }

  return results
}

/** Postgres-backed {@link WeeklyIdeaSyncStore} over `weekly_message_ideas`. */
export const sqlWeeklyIdeaSyncStore = (
  sql: postgres.Sql,
  now: () => Date = () => new Date(),
): WeeklyIdeaSyncStore => ({
  async pending() {
    return await sql<PendingWeeklyIdea[]>`
      SELECT id, issue, priority, decided_at AS "decidedAt", sync_action AS "syncAction"
      FROM weekly_message_ideas
      WHERE sync_status = 'pending' AND sync_action IS NOT NULL
      ORDER BY id`
  },
  async record(result) {
    let updated = false
    await sql.begin(async (tx) => {
      const syncedAt = now()
      const rows = result.status === `applied`
        ? await tx<{ id: string }[]>`
          UPDATE weekly_message_ideas
          SET sync_status = 'applied', sync_error = NULL, synced_at = ${syncedAt}
          WHERE id = ${result.id}
            AND sync_status = 'pending'
            AND sync_action = ${result.action}
            AND decided_at IS NOT DISTINCT FROM ${result.decidedAt}
          RETURNING id`
        : result.action === `approve`
        ? await tx<{ id: string }[]>`
          UPDATE weekly_message_ideas
          SET sync_status = 'failed', sync_error = ${result.error}, synced_at = ${syncedAt},
            decision = NULL, decided_at = NULL, decided_by = NULL
          WHERE id = ${result.id}
            AND sync_status = 'pending'
            AND sync_action = ${result.action}
            AND decided_at IS NOT DISTINCT FROM ${result.decidedAt}
          RETURNING id`
        : await tx<{ id: string }[]>`
          UPDATE weekly_message_ideas
          SET sync_status = 'failed', sync_error = ${result.error}, synced_at = ${syncedAt}
          WHERE id = ${result.id}
            AND sync_status = 'pending'
            AND sync_action = ${result.action}
            AND decided_at IS NOT DISTINCT FROM ${result.decidedAt}
          RETURNING id`
      await announceEngineChange(tx, rows.length)
      updated = rows.length > 0
    })
    return updated
  },
})
