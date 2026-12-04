/**
 * The report's group sections (docs/engine-report.md, "What the report says"): each live group's
 * runs, merged issues and spend of the window, its spend today against its daily limit and
 * whether it is held, then the runs and merged issues of no group.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { type GroupRef, projectOf } from "@domain/engine"
import { codeProject } from "@server/engine-settings/install.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import {
  type EngineGroupSummary,
  type ProjectGroup,
  readAccountGroups,
  readGroupSummaries,
  readHeldGroups,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"
import type { DoneItem, GroupSection } from "./digest.ts"

/** A run of the window as the group sections count it. */
export interface WindowRun {
  issue: string | null
  cwd: string
  /** The Claude account a new-engine run signed in as; `null` for a mirrored run. */
  account: string | null
  /** In millionths of a dollar; `null` when unknown. */
  costMicros: number | null
}

/** What {@link sectionsOf} counts. */
export interface GroupFacts {
  /** The live groups by name (`readGroupSummaries`). */
  groups: readonly Pick<EngineGroupSummary, `id` | `name` | `limitUsd` | `todayMicros`>[]
  /** The ids of the groups held now (`readHeldGroups`). */
  held: ReadonlySet<string>
  /** Project to its account and group (`readProjectGroups`). */
  projects: ReadonlyMap<string, ProjectGroup>
  /** Account to its group (`readAccountGroups`). */
  accounts: ReadonlyMap<string, GroupRef>
  runs: readonly WindowRun[]
  done: readonly DoneItem[]
}

/**
 * One section per live group, in their order, then the no-group section when it had a run or a
 * merged issue. A run counts for its project's group, else for its account's group, as the daily
 * limits count it (`readGroupSpendToday`), else for no group. A merged issue counts for its
 * project's group, else for no group.
 */
export function sectionsOf(facts: GroupFacts): GroupSection[] {
  const empty = { runs: 0, merged: 0, windowMicros: 0 }
  const named = new Map(facts.groups.map((group) => [group.id, {
    name: group.name,
    ...empty,
    todayMicros: group.todayMicros,
    limitUsd: group.limitUsd,
    held: facts.held.has(group.id),
  }]))
  const none: GroupSection = { name: null, ...empty, todayMicros: 0, limitUsd: 0, held: false }
  const sectionOf = (project: string, account: string | null) =>
    named.get(
      facts.projects.get(project)?.group.id ??
        (account === null ? `` : facts.accounts.get(account)?.id ?? ``),
    ) ?? none
  for (const run of facts.runs) {
    const section = sectionOf(codeProject(run.issue, run.cwd), run.account)
    section.runs++
    section.windowMicros += run.costMicros ?? 0
  }
  for (const item of facts.done) sectionOf(projectOf(item.issue, ``, ``), null).merged++
  return [...named.values(), ...none.runs + none.merged > 0 ? [none] : []]
}

const WindowRows = type({
  issue: `string | null`,
  cwd: `string`,
  account: `string | null`,
  cost_micros: `number | null`,
}).array()

/**
 * The group sections of the window from `since` until `now`, with `done` its merged issues
 * (`readDigest`'s). The window's runs are `readDigest`'s: those of either engine that started or
 * ended in it or still run, a mirrored run the new engine holds too counted once, as its row. A
 * new-engine run's cost is its estimate until its cost is known, as the daily limits count it.
 * Groups, limits and holds are read as they are now, in one read-only snapshot.
 */
export async function readGroupSections(
  sql: postgres.Sql,
  since: Date,
  now: Date,
  done: readonly DoneItem[],
): Promise<GroupSection[]> {
  return await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const rows = WindowRows(
      await db`
        SELECT r.issue, r.cwd, NULL::text AS account, r.cost_micros::float8 AS cost_micros
          FROM engine_runs r
         WHERE ((r.started_at >= ${since} AND r.started_at < ${now})
             OR (r.ended_at >= ${since} AND r.ended_at < ${now})
             OR (r.status = 'running' AND r.started_at < ${now}))
           AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = r.id)
        UNION ALL
        SELECT o.issue, o.cwd, o.account, COALESCE(o.cost_micros, o.estimate_micros)::float8
          FROM runs o
         WHERE (o.started_at >= ${since} AND o.started_at < ${now})
            OR (o.ended_at >= ${since} AND o.ended_at < ${now})
            OR (o.status = ${RunStatus.Running} AND o.started_at < ${now})`,
    )
    if (rows instanceof type.errors) {
      throw new Error(`engine_runs and runs rows are unreadable: ${rows.summary}`)
    }
    return sectionsOf({
      groups: await readGroupSummaries(db, now),
      held: new Set((await readHeldGroups(db, now)).map((group) => group.id)),
      projects: await readProjectGroups(db),
      accounts: await readAccountGroups(db),
      runs: rows.map((row) => ({ ...row, costMicros: row.cost_micros })),
      done,
    })
  }) as GroupSection[]
}
