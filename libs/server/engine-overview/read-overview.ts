/**
 * The overview of all projects, or of one, read from the mirrored `engine_*` tables and `v_*`
 * views (docs/engine-overview.md).
 *
 * @module
 */
import type postgres from "postgres"
import type { EngineAcrossProjects, EngineOverview, ProjectAccount } from "@domain/engine"
import { readOfferedAccounts, readProjectAccount } from "@server/engine-settings/account.ts"
import { readBanner } from "./banner.ts"
import { readDaily } from "./daily.ts"
import { readKpis, readTodayMicros } from "./kpis.ts"
import { readOutcomes } from "./outcomes.ts"
import { readProjectNames } from "./projects.ts"
import { readQueue } from "./queue.ts"
import { readRunning, readRuns } from "./runs.ts"
import { readSlowSteps } from "./slow-steps.ts"
import { readSlugSpend, readSpend, spendByProject } from "./spend.ts"
import { readTimeLost } from "./time-lost.ts"
import { readWaiting } from "./waiting.ts"

/**
 * Reads every card in one read-only snapshot, so the cards agree with each other even while a
 * mirror pass commits. Any failed read fails the whole overview.
 * Every column with an underscore is read under a camelCase alias, so the rows look the same
 * through the API's `postgres.camel` client and through a plain one.
 */
export async function readEngineOverview(sql: postgres.Sql, now: Date): Promise<EngineOverview> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    return await readCards(db, now, null, await readProjectNames(db))
  })
}

/**
 * One project's page, read the same way as {@link readEngineOverview}: its cards scoped to
 * `project`, or `null` when no project of that name has a page.
 */
export async function readEngineProject(
  sql: postgres.Sql,
  now: Date,
  project: string,
): Promise<EngineOverview | null> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const projects = await readProjectNames(db)
    return projects.includes(project) ? await readCards(db, now, project, projects) : null
  })
}

/**
 * The cards, of `project` when given. A session's project is read from its folder slug, which
 * cannot tell a dash in a name from a folder break, so the names of the projects with a page
 * settle it.
 */
async function readCards(
  db: postgres.Sql,
  now: Date,
  project: string | null,
  projects: string[],
): Promise<EngineOverview> {
  const todayMicros = await readTodayMicros(db, now)
  const banner = await readBanner(db, now, todayMicros, project)
  const [{ anyRun, anyLeadLimit, leadLimit }] = await db<
    { anyRun: boolean; anyLeadLimit: boolean; leadLimit: number | null }[]
  >`
    SELECT EXISTS (SELECT 1 FROM engine_runs) AS "anyRun",
      EXISTS (SELECT 1 FROM v_lead_limits
        WHERE max_leads > 0 AND ${project === null ? db`TRUE` : db`project = ${project}`}
      ) AS "anyLeadLimit",
      ${
    project === null
      ? db`NULL::int4`
      : db`COALESCE((SELECT max_leads FROM v_lead_limits WHERE project = ${project}), 0)`
  } AS "leadLimit"`
  return {
    now: now.toISOString(),
    project,
    projects,
    empty: !anyRun && banner.lastImport === null,
    banner,
    todayMicros,
    kpis: await readKpis(db, now, project),
    daily: await readDaily(db, now, project, projects),
    runs: await readRuns(db, project),
    running: await readRunning(db, project),
    anyLeadLimit,
    leadLimit,
    account: project === null ? null : await readAccount(db, project),
    spend7Micros: project === null
      ? null
      : spendByProject(await readSlugSpend(db, now), projects).get(project)?.micros ?? 0,
    waiting: await readWaiting(db, project),
    queue: await readQueue(db, project),
    acrossProjects: project === null ? await readAcrossProjects(db, now, projects) : null,
  }
}

/** `project`'s account on its page, with the accounts the host has a sign-in for. */
async function readAccount(db: postgres.Sql, project: string): Promise<ProjectAccount> {
  const name = await readProjectAccount(db, project)
  const offered = await readOfferedAccounts(db)
  return { name, signedIn: offered.includes(name), offered }
}

/** The cards only the overview of all projects shows, as the old dashboard had them. */
async function readAcrossProjects(
  db: postgres.Sql,
  now: Date,
  projects: string[],
): Promise<EngineAcrossProjects> {
  return {
    spend: await readSpend(db, now, projects),
    timeLost: await readTimeLost(db, now),
    slowSteps: await readSlowSteps(db, now, projects),
    outcomes: await readOutcomes(db, now),
  }
}
