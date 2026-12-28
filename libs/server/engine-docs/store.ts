/**
 * The nightly docs job's record (docs/engine-docs.md): the `docs_runs` table.
 *
 * @module
 */
import type postgres from "postgres"
import type { Coverage } from "./material.ts"
import { RunStatus } from "@server/engine-runs/run.ts"

/** What a docs run does. */
export enum DocsKind {
  /** Checks the documentation and comments that merged pull requests changed. */
  Check = 1,
  /** Corrects what the review of the documentation pull request found. */
  Fix = 2,
  /** Reviews the documentation pull request. */
  Review = 3,
}

/** Where a docs run stands. */
export enum DocsState {
  Running = 1,
  Done = 2,
  Failed = 3,
}

/** One row of `docs_runs`. */
export interface DocsRun extends Coverage {
  id: string
  project: string
  kind: DocsKind
  state: DocsState
  /** The commit its folder was copied from. */
  tree: string | null
  /** How many merged pull requests were left for the next run. */
  rest: number
  /** The open documentation pull request's number. */
  pull: number | null
  /** A review's verdict. */
  passed: boolean | null
  detail: string
  createdAt: Date
}

/** How a docs run ended. */
export interface DocsEnd {
  state: DocsState.Done | DocsState.Failed
  detail: string
  pull?: number | null
  passed?: boolean
}

/** The engine's run behind a docs run. */
export interface EngineRun {
  status: RunStatus
  /** Its structured answer, unchecked; null until it ended. */
  result: unknown
  /** The folder it ran in: its copy. */
  cwd: string
}

const DETAIL_MAX = 2_000

/** The nightly docs job's reads and writes. */
export interface DocsStore {
  /** The project's docs runs created at or after `since`, oldest first. */
  runsSince(project: string, since: Date): Promise<DocsRun[]>
  /** Every unfinished docs run, oldest first. */
  running(): Promise<DocsRun[]>
  /** The moment up to which the project's merged pull requests are covered, or null at first. */
  coveredUntil(project: string): Promise<Coverage | null>
  /** What the last finished review of the commit `head` said, or null without one. */
  verdict(project: string, head: string): Promise<boolean | null>
  /** Records a run about to start, or a night with nothing to check. */
  add(run: Omit<DocsRun, `passed`>): Promise<void>
  /** Forgets an unfinished run the engine would not start yet. */
  forget(id: string): Promise<void>
  /** Ends an unfinished run; a second call changes nothing. */
  end(id: string, end: DocsEnd, at: Date): Promise<void>
  /** The run itself, or `undefined` when it never started. */
  engineRun(id: string): Promise<EngineRun | undefined>
  /** What the docs runs started at or after `since` cost, a running one at its budget, in micros. */
  costSince(since: Date): Promise<number>
}

/** {@link DocsStore} on `sql`. */
export function docsStore(sql: postgres.Sql): DocsStore {
  const columns = sql`id, project, kind, state, tree, merged_until AS "mergedUntil", rest, pull,
    line_offset AS "lineOffset", passed, detail, created_at AS "createdAt"`
  return {
    runsSince: async (project, since) =>
      await sql<DocsRun[]>`
        SELECT ${columns} FROM docs_runs
        WHERE project = ${project} AND created_at >= ${since} ORDER BY created_at, id`,
    running: async () =>
      await sql<DocsRun[]>`
        SELECT ${columns} FROM docs_runs
        WHERE state = ${DocsState.Running} ORDER BY created_at, id`,
    coveredUntil: async (project) =>
      (await sql<Coverage[]>`
        SELECT merged_until AS "mergedUntil", line_offset AS "lineOffset" FROM docs_runs
        WHERE project = ${project} AND kind = ${DocsKind.Check} AND state = ${DocsState.Done}
        ORDER BY merged_until DESC, line_offset DESC LIMIT 1`)[0] ?? null,
    verdict: async (project, head) =>
      (await sql<{ passed: boolean | null }[]>`
        SELECT passed FROM docs_runs
        WHERE project = ${project} AND kind = ${DocsKind.Review} AND state = ${DocsState.Done}
          AND tree = ${head}
        ORDER BY created_at DESC, id DESC LIMIT 1`)[0]?.passed ?? null,
    async forget(id) {
      await sql`DELETE FROM docs_runs WHERE id = ${id} AND state = ${DocsState.Running}`
    },
    async add(run) {
      const ended = run.state === DocsState.Running ? null : run.createdAt
      await sql`
        INSERT INTO docs_runs
          (id, project, kind, state, tree, merged_until, line_offset, rest, pull,
           detail, created_at, ended_at)
        VALUES (${run.id}, ${run.project}, ${run.kind}, ${run.state}, ${run.tree},
          ${run.mergedUntil}, ${run.lineOffset}, ${run.rest}, ${run.pull},
          ${run.detail.slice(0, DETAIL_MAX)},
          ${run.createdAt}, ${ended})`
    },
    async end(id, { state, detail, pull, passed }, at) {
      await sql`
        UPDATE docs_runs SET state = ${state}, detail = ${detail.slice(0, DETAIL_MAX)},
          pull = ${pull === undefined ? sql`pull` : pull}, passed = ${passed ?? null},
          ended_at = ${at}
        WHERE id = ${id} AND state = ${DocsState.Running}`
    },
    async engineRun(id) {
      const [row] = await sql<EngineRun[]>`SELECT status, result, cwd FROM runs WHERE id = ${id}`
      return row
    },
    async costSince(since) {
      const [{ micros }] = await sql<{ micros: string | null }[]>`
        SELECT SUM(CASE WHEN r.status = ${RunStatus.Running} THEN r.budget_micros
                        ELSE COALESCE(r.cost_micros, 0) END) AS micros
        FROM docs_runs d JOIN runs r USING (id) WHERE d.created_at >= ${since}`
      return Number(micros ?? 0)
    },
  }
}

/** The advisory lock a pass holds. */
const DOCS_JOB_LOCK = 4_900_574

/** Runs `fn` while no other pass does; null, without running it, when one does. */
export async function onePass<T>(sql: postgres.Sql, fn: () => Promise<T>): Promise<T | null> {
  const lock = await sql.reserve()
  try {
    const [row] = await lock<{ taken: boolean }[]>`
      SELECT pg_try_advisory_lock(${DOCS_JOB_LOCK}) AS taken`
    if (!row.taken) return null
    try {
      return await fn()
    } finally {
      await lock`SELECT pg_advisory_unlock(${DOCS_JOB_LOCK})`
    }
  } finally {
    lock.release()
  }
}

/** The live projects that are not stopped, by name. */
export async function docsProjects(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ project: string }[]>`
    SELECT q.project FROM queue_projects q
     WHERE NOT q.shadow
       AND NOT EXISTS (SELECT 1 FROM project_stops s WHERE s.project = q.project)
     ORDER BY q.project`
  return rows.map(({ project }) => project)
}
