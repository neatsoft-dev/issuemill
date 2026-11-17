/**
 * The main CI refresh: reads the combined commit status of each recent merge commit, where the
 * default branch's push pipeline reports, into `engine_pr_stats.main_ci`, as the old engine's
 * `refreshMainCi` did (docs/engine-import.md, "Main CI"). The transcript import runs it after the
 * PR stats refresh.
 *
 * @module
 */
import { type } from "arktype"
import type postgres from "postgres"
import { type Gh, GH_TIMEOUT_MS, REPO } from "./pr-stats.ts"

/** The fields of `gh api repos/<repo>/commits/<sha>/status` this reads. */
const CommitStatus = type({
  state: `string`,
  total_count: `number.integer >= 0`,
  "statuses?": type({ state: `string`, "description?": `string | null` }).array(),
})

/** A commit's combined status as `gh` prints it. */
export type CommitStatus = typeof CommitStatus.infer

/** The description Woodpecker gives a pipeline it canceled, such as one a newer push superseded. */
const CANCELED = `pipeline was canceled`

/** A full commit sha, so no value from GitHub can pass as a flag or a path. */
const SHA = /^[0-9a-f]{40}$/

/** How long after a merge its commit status is still read. */
export const MAIN_CI_WINDOW_MS = 3 * 24 * 3600_000

/** How long a merge with no status at all waits before it counts as a repository without CI. */
export const NO_CI_AFTER_MS = 2 * 3600_000

const CI_STATES = new Set([`success`, `failure`, `error`, `pending`])

/** What a refresh needs. */
export interface MainCiOptions {
  sql: postgres.Sql
  gh: Gh
  /** Decides the 3-day window and the 2-hour wait for a commit with no status. */
  now: Date
  /** Merges read at most. */
  limit?: number
  /** Milliseconds one `gh` call may take; tests make it small. */
  ghTimeoutMs?: number
}

/** The outcome of a refresh. On failure the states stored before the error stay. */
export interface MainCiResult {
  success: boolean
  output: {
    /** Merges whose state came from GitHub. */
    stored: number
    /** Rows whose `main_ci` changed. */
    changed: number
  }
  error?: string
}

/**
 * The `main_ci` value for a merge's combined status, or undefined for a state this does not know:
 * `none` for a commit with no status 2 hours after `mergedAt`, `pending` before; `canceled` for a
 * failed or errored commit whose every failed or errored status says `Pipeline was canceled`, so a
 * superseded pipeline does not count as red; else GitHub's state.
 */
export function mainCiState(status: CommitStatus, mergedAt: Date, now: Date): string | undefined {
  if (status.total_count === 0) {
    return now.getTime() - mergedAt.getTime() >= NO_CI_AFTER_MS ? `none` : `pending`
  }
  if (!CI_STATES.has(status.state)) return undefined
  return isCanceled(status) ? `canceled` : status.state
}

/** Whether a failed or errored commit failed only because each failed pipeline was canceled. */
function isCanceled(status: CommitStatus): boolean {
  if (status.state !== `failure` && status.state !== `error`) return false
  const failed = (status.statuses ?? []).filter((s) => s.state === `failure` || s.state === `error`)
  return failed.length > 0 &&
    failed.every((s) => s.description?.trim().toLowerCase() === CANCELED)
}

/**
 * Reads the combined status of the merge commit for up to `limit` MERGED rows of `engine_pr_stats`
 * merged in the 3 days before `now` whose `main_ci` is unread or `pending`, earliest merge first,
 * then by URL in byte order, and stores {@link mainCiState}. Every other state is final. A `gh`
 * error, bad output, an unknown state, or an odd repository or sha leaves the row as it was.
 */
export async function refreshMainCi(options: MainCiOptions): Promise<MainCiResult> {
  const { sql, gh, now, limit = 50, ghTimeoutMs = GH_TIMEOUT_MS } = options
  const output = { stored: 0, changed: 0 }
  try {
    const due = await sql<{ url: string; repo: string; sha: string; merged_at: Date }[]>`
      SELECT url, repo, merge_commit AS sha, merged_at FROM engine_pr_stats
      WHERE state = 'MERGED' AND merge_commit IS NOT NULL
        AND COALESCE(main_ci, 'pending') = 'pending'
        AND merged_at >= ${new Date(now.getTime() - MAIN_CI_WINDOW_MS).toISOString()}
      ORDER BY merged_at, url COLLATE "C"
      LIMIT ${limit}`
    for (const pr of due) {
      if (!REPO.test(pr.repo) || !SHA.test(pr.sha)) continue
      const status = await readStatus(gh, pr.repo, pr.sha, ghTimeoutMs)
      const state = status && mainCiState(status, pr.merged_at, now)
      if (!state) continue
      const updated = await sql`UPDATE engine_pr_stats SET main_ci = ${state}
        WHERE url = ${pr.url} AND main_ci IS DISTINCT FROM ${state}`
      output.stored++
      output.changed += updated.count
    }
    return { success: true, output }
  } catch (error) {
    return {
      success: false,
      output,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** A commit's combined status from `gh`, or undefined when `gh` fails or prints something else. */
async function readStatus(
  gh: Gh,
  repo: string,
  sha: string,
  timeoutMs: number,
): Promise<CommitStatus | undefined> {
  try {
    const out = await gh(
      [`api`, `repos/${repo}/commits/${sha}/status`],
      AbortSignal.timeout(timeoutMs),
    )
    if (!out.success) return undefined
    const status = CommitStatus(JSON.parse(out.stdout))
    return status instanceof type.errors ? undefined : status
  } catch {
    return undefined
  }
}
