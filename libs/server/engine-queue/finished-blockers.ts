/**
 * The open blockers that count as finished (spy4x/issuemill#908): a blocker's own queue row is
 * dropped and a pull request its newest run named merged. A library issue can stay open on the
 * waiting issue's own work, so without this the two waited on each other for good.
 *
 * @module
 */
import type postgres from "postgres"
import { pooledMap } from "@std/async"
import { stringList } from "@server/engine-overview/json.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import {
  BLOCKER_STATES_MAX,
  type BlockerStates,
  type Finished,
  READ_POOL,
  type Rows,
} from "./build.ts"
import type { GitHub } from "./github.ts"
import { QueueStatus } from "./queue.ts"
import { ISSUE_REF } from "./refs.ts"

/** The `prs` of each issue's newest ended run that named any, by lower-cased issue, untrusted. */
export type NewestPrs = (refs: readonly string[]) => Promise<ReadonlyMap<string, unknown>>

const PULL_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/

/** A run's PR link as `owner/repo#n`: a GitHub pull request URL or `owner/repo#n`, else `null`. */
export function pullRef(link: unknown): string | null {
  if (typeof link !== `string`) return null
  if (ISSUE_REF.test(link)) return link
  const [, repo, n] = PULL_URL.exec(link) ?? []
  return repo ? `${repo}#${n}` : null
}

/**
 * The blockers of waiting rows that GitHub shows open in `states` and whose own queue row is
 * dropped, lower-cased, at most {@link BLOCKER_STATES_MAX}: the only ones worth reading runs for.
 */
function droppedOpen(rows: Rows, states: BlockerStates): string[] {
  const dropped = new Set(
    [...rows.items.values()].filter((item) => item.status === QueueStatus.Dropped)
      .map((item) => item.issue.toLowerCase()),
  )
  const refs = new Set<string>()
  for (const item of rows.items.values()) {
    if (item.status !== QueueStatus.Waiting) continue
    for (const ref of item.waitsOn.map((ref) => ref.toLowerCase())) {
      if (states.get(ref)?.open === true && dropped.has(ref)) refs.add(ref)
    }
  }
  return [...refs].slice(0, BLOCKER_STATES_MAX)
}

/**
 * The open blockers of `rows` that count as finished, each with the merged PR, and one line per
 * failed read. Runs are read ({@link NewestPrs}) only for blockers open in `states` with a dropped
 * queue row, and GitHub is asked about their PRs, {@link READ_POOL} blockers at a time, in the
 * order the run named them, until one merged. A failed read counts as not merged and never
 * throws; no `states` (a failed refresh) reads nothing.
 */
export async function finishedBlockers(
  rows: Rows,
  states: BlockerStates | null,
  newestPrs: NewestPrs,
  github: Pick<GitHub, `prState`>,
): Promise<{ finished: Finished; lines: string[] }> {
  const lines: string[] = []
  const refs = states ? droppedOpen(rows, states) : []
  if (refs.length === 0) return { finished: new Map(), lines }
  let prs: ReadonlyMap<string, unknown>
  try {
    prs = await newestPrs(refs)
  } catch (error) {
    lines.push(
      `could not read the runs of dropped blockers: ${(error as Error).message.slice(0, 300)}`,
    )
    return { finished: new Map(), lines }
  }
  const merged = async (ref: string): Promise<[string, string] | null> => {
    for (const link of stringList(prs.get(ref))) {
      const pr = pullRef(link)
      if (!pr) continue
      try {
        if (await github.prState(pr) === `merged`) return [ref, link]
      } catch (error) {
        lines.push(`could not read ${link}: ${(error as Error).message.slice(0, 300)}`)
      }
    }
    return null
  }
  const found = await Array.fromAsync(pooledMap(READ_POOL, refs, merged))
  return { finished: new Map(found.filter((pair) => pair !== null)), lines }
}

/**
 * {@link NewestPrs} from both engines' runs, this instance's `runs` and the mirror's `engine_runs`:
 * per issue the newest ended run whose `result -> 'prs'` is a list with any entry. A savepoint
 * keeps a failed read from aborting the tick's transaction.
 */
export const sqlNewestPrs = (tx: postgres.TransactionSql): NewestPrs => async (refs) => {
  const rows = await tx.savepoint((sp) =>
    sp<{ issue: string; prs: unknown }[]>`
      SELECT DISTINCT ON (lower(issue)) lower(issue) AS issue, prs FROM (
        SELECT issue, result -> 'prs' AS prs, started_at, id FROM runs
         WHERE status <> ${RunStatus.Running}
        UNION ALL
        SELECT issue, result -> 'prs', started_at, id FROM engine_runs
         WHERE status <> 'running'
      ) r
      WHERE lower(issue) = ANY(${sp.array([...refs])})
        AND jsonb_typeof(prs) = 'array' AND prs <> '[]'::jsonb
      ORDER BY lower(issue), started_at DESC, id DESC`
  )
  return new Map(rows.map((row) => [row.issue, row.prs]))
}
