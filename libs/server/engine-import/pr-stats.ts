/**
 * The PR stats refresh: reads the state, size, title and merge commit of the PRs the transcripts
 * link from GitHub, with `gh`, into `engine_pr_stats`, as the old engine's `refreshPrStats` did
 * (docs/engine-import.md, "PR stats"). The transcript import runs it at the end of each pass, then
 * the main CI refresh (`main-ci.ts`).
 *
 * @module
 */
import { type } from "arktype"
import type postgres from "postgres"
import type { MappedRow } from "@server/engine-mirror/read-snapshot.ts"
import { mapColumns, tableSpec } from "./rows.ts"

/** Runs `gh` with `args` and no shell until `signal` aborts; injected so tests fake GitHub. */
export type Gh = (
  args: string[],
  signal: AbortSignal,
) => Promise<{ success: boolean; stdout: string }>

/** How long one `gh pr view` may take before it counts as an error, so no hang holds the import. */
export const GH_TIMEOUT_MS = 30_000

/**
 * How long after its last read an open or unread PR waits before it is read again, so PRs left open
 * do not cost a `gh` call on every pass.
 */
export const RECHECK_MS = 60 * 60_000

/** The fields `gh pr view --json state,mergedAt,additions,deletions,title,mergeCommit` prints. */
const PrView = type({
  state: `string`,
  mergedAt: `string | null`,
  additions: `number.integer >= 0`,
  deletions: `number.integer >= 0`,
  title: `string`,
  mergeCommit: type({ oid: `string` }).or(`null`),
})

/** A repository as `gh --repo` takes it, so no value from a transcript can pass as a flag. */
export const REPO = /^\w[\w.-]*\/\w[\w.-]*$/

const PR_STATS = tableSpec(`pr_stats`)

/** What a refresh needs. */
export interface PrStatsOptions {
  sql: postgres.Sql
  gh: Gh
  /** Stored as every read PR's `checked_at`. */
  now: Date
  /** PRs read at most. */
  limit?: number
  /** Milliseconds one `gh` call may take; tests make it small. */
  ghTimeoutMs?: number
  /** Milliseconds before a PR read already, and not final, is read again; tests make it 0. */
  recheckMs?: number
}

/** The outcome of a refresh. On failure the PRs stored before the error stay. */
export interface PrStatsResult {
  success: boolean
  output: {
    /** PRs whose fields came from GitHub. */
    stored: number
    /** Rows whose state, merge time, size, title or merge commit changed, not `checked_at` alone. */
    changed: number
  }
  error?: string
}

/**
 * Reads state, merge time, size, title and merge commit from GitHub for up to `limit` PRs of
 * `engine_session_prs` that are not yet final in `engine_pr_stats`: never-read ones first, then the least recently read, then
 * the earliest linked, then by URL. MERGED and CLOSED rows are final and never read again; any
 * other row is read again only once `recheckMs` (an hour) has passed since its `checked_at`. A
 * `gh` error, bad output, a value the column refuses, or an odd repository or number only moves
 * the PR's `checked_at`, so it waits that long, then behind the others.
 *
 * The order is the old engine's SQLite query, `GROUP BY sp.url ORDER BY p.checked_at IS NOT NULL,
 * p.checked_at, MIN(sp.at), sp.url`: SQLite takes the repository and number from the row holding
 * `MIN(sp.at)`, as `DISTINCT ON` does here, and compares text by bytes, as `COLLATE "C"` does.
 */
export async function refreshPrStats(options: PrStatsOptions): Promise<PrStatsResult> {
  const { sql, gh, limit = 50, ghTimeoutMs = GH_TIMEOUT_MS, recheckMs = RECHECK_MS } = options
  const output = { stored: 0, changed: 0 }
  const readBefore = new Date(options.now.getTime() - recheckMs).toISOString()
  try {
    const due = await sql<{ url: string; repo: string; number: number }[]>`
      SELECT url, repo, number FROM (
        SELECT DISTINCT ON (sp.url) sp.url, sp.repo, sp.number, sp.at, p.checked_at
        FROM engine_session_prs sp LEFT JOIN engine_pr_stats p ON p.url = sp.url
        WHERE sp.repo IS NOT NULL AND sp.number IS NOT NULL
          AND COALESCE(p.state, '') NOT IN ('MERGED', 'CLOSED')
          AND (p.checked_at IS NULL OR p.checked_at <= ${readBefore})
        ORDER BY sp.url, sp.at, sp.session_id COLLATE "C"
      ) due
      ORDER BY checked_at IS NOT NULL, checked_at, at, url COLLATE "C"
      LIMIT ${limit}`
    const checkedAt = options.now.toISOString()
    for (const pr of due) {
      const view = REPO.test(pr.repo) && pr.number > 0
        ? await readPr(gh, pr.repo, pr.number, ghTimeoutMs)
        : undefined
      const [row] = await sql<{ changed: boolean }[]>`
        INSERT INTO engine_pr_stats AS o
          (url, repo, number, state, merged_at, additions, deletions, checked_at, title,
            merge_commit)
        VALUES (${pr.url}, ${pr.repo}, ${pr.number}, ${view?.state ?? null},
          ${view?.merged_at ?? null}, ${view?.additions ?? null}, ${view?.deletions ?? null},
          ${checkedAt}, ${view?.title ?? null}, ${view?.merge_commit ?? null})
        ON CONFLICT (url) DO UPDATE SET checked_at = excluded.checked_at,
          state = COALESCE(excluded.state, o.state),
          merged_at = COALESCE(excluded.merged_at, o.merged_at),
          additions = COALESCE(excluded.additions, o.additions),
          deletions = COALESCE(excluded.deletions, o.deletions),
          title = COALESCE(excluded.title, o.title),
          merge_commit = COALESCE(excluded.merge_commit, o.merge_commit)
        RETURNING (old.state, old.merged_at, old.additions, old.deletions, old.title,
            old.merge_commit)
          IS DISTINCT FROM (new.state, new.merged_at, new.additions, new.deletions, new.title,
            new.merge_commit) AS changed`
      if (view) output.stored++
      if (row.changed) output.changed++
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

/**
 * One PR's columns from `gh`, mapped as the mirror maps them, or undefined when `gh` fails, prints
 * something else, or prints a value the column refuses.
 */
async function readPr(
  gh: Gh,
  repo: string,
  number: number,
  timeoutMs: number,
): Promise<MappedRow | undefined> {
  try {
    const out = await gh([
      `pr`,
      `view`,
      String(number),
      `--repo`,
      repo,
      `--json`,
      `state,mergedAt,additions,deletions,title,mergeCommit`,
    ], AbortSignal.timeout(timeoutMs))
    if (!out.success) return undefined
    const view = PrView(JSON.parse(out.stdout))
    if (view instanceof type.errors) return undefined
    return mapColumns(PR_STATS, {
      state: view.state,
      merged_at: view.mergedAt || null,
      additions: view.additions,
      deletions: view.deletions,
      title: view.title,
      merge_commit: view.mergeCommit?.oid ?? null,
    })
  } catch {
    return undefined
  }
}
