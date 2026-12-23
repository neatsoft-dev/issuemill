import type postgres from "postgres"
import { type EngineProjectList, projectOf } from "@domain/engine"
import { codeProject } from "@server/engine-settings/install.ts"
import { readActivePause } from "@server/engine-queue/own-settings.ts"
import { liveProjects } from "@server/engine-queue/store.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import {
  type GroupScope,
  inScope,
  readGroupChoices,
  readGroupLimits,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"
import { readCeiling } from "@server/engine-settings/ceiling.ts"
import { readLoadLimits } from "@server/engine-settings/load-limits.ts"
import { readPriorities, viewPriorities } from "@server/engine-settings/priorities.ts"
import { readAccountUsage } from "./accounts.ts"
import { readPlanOrders } from "./plan-orders.ts"
import { readProjectNames } from "./projects.ts"
import { queueRows } from "./queue.ts"
import { readSettingChanges } from "./setting-changes.ts"
import { readSlugSpend, spendByProject } from "./spend.ts"
import { readWaiting } from "./waiting.ts"

/** Adds one to `name`'s count in `counts`. */
const tally = (counts: Map<string, number>, name: string) =>
  counts.set(name, (counts.get(name) ?? 0) + 1)

/**
 * Both engines' runs going now, counted per project: each run's project comes from its issue and
 * folder.
 */
export async function readRunningByProject(db: postgres.Sql): Promise<Map<string, number>> {
  const running = new Map<string, number>()
  for (
    const run of await db<{ issue: string | null; cwd: string }[]>`
      SELECT issue, cwd FROM engine_runs WHERE status = 'running'
      UNION ALL
      SELECT issue, cwd FROM runs WHERE status = ${RunStatus.Running}`
  ) tally(running, codeProject(run.issue, run.cwd))
  return running
}

/**
 * Every project with a page ({@link readProjectNames}), in its order, with its runs going now, its
 * lead limit (`v_lead_limits`: 0 without a row), its account
 * and group (`null` for none), its `queued` queue items ({@link queueRows}), its unanswered "Needs you" rows as
 * {@link readWaiting} gives them to Now, and its sessions' spend since 7 × 24 hours before `now`,
 * as "Spend by project, 7 days" reads it. Read in one read-only snapshot with a fixed number of
 * queries, whatever the number of projects: each fact is read for every project at once and
 * counted in code, since a run's project comes from its issue and folder, and a session's from its
 * folder slug and the project names. Each row also says whether the project is live
 * ({@link liveProjects}), and the list carries the engine's own pause and its end ({@link readActivePause}), the
 * lead ceiling ({@link readCeiling}), the load limits in force ({@link readLoadLimits}) and the
 * priorities in force ({@link readPriorities}) with each repository's newest planning order
 * ({@link readPlanOrders}): the
 * values the Limits and Priorities pages' sets compare `expected` with, who changed each Limits setting last ({@link readSettingChanges}), and every account
 * with its usage and its runs, merged PRs and spend ({@link readAccountUsage}). Only the projects and accounts whose group `scope`
 * sees are listed (`null`: the host, which sees all), with the groups `choices` sees
 * ({@link readGroupChoices}; `scope` when left out), so a page scoped to one group still offers
 * every group to move to, and the daily limit and spend today of each group `scope` sees
 * ({@link readGroupLimits}). The priorities list the projects of every group `choices` sees
 * ({@link viewPriorities}), the ones the Priorities page sets, with the host-wide mode and longest
 * wait. The planning orders and the lead limit and live changes are cut to the same projects; the
 * pause, the ceiling, the load limits and who changed them are the host's, for all.
 */
export async function readProjectList(
  sql: postgres.Sql,
  now: Date,
  scope: GroupScope | null = null,
  choices: GroupScope | null = scope,
): Promise<EngineProjectList> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const names = await readProjectNames(db)
    const running = await readRunningByProject(db)
    const queued = new Map<string, number>()
    for (
      const item of await db<{ issue: string }[]>`
        SELECT issue FROM ${queueRows(db)} WHERE status = 'queued'`
    ) tally(queued, projectOf(item.issue, ``, ``))
    const limits = new Map(
      (await db<{ project: string; maxLeads: number }[]>`
        SELECT project, max_leads AS "maxLeads" FROM v_lead_limits`)
        .map((row) => [row.project, row.maxLeads]),
    )
    const needsYou = new Map<string, number>()
    for (const row of (await readWaiting(db)).rows) {
      if (row.answer === null) tally(needsYou, row.project)
    }
    const spend = spendByProject(await readSlugSpend(db, now), names)
    const live = await liveProjects(db)
    const owners = await readProjectGroups(db)
    const seen = names.filter((name) => inScope(scope, owners.get(name)?.group.id ?? null))
    const projects = seen.map((name) => ({
      name,
      running: running.get(name) ?? 0,
      leadLimit: limits.get(name) ?? 0,
      queued: queued.get(name) ?? 0,
      needsYou: needsYou.get(name) ?? 0,
      spend7Micros: spend.get(name)?.micros ?? 0,
      live: live.has(name),
      account: owners.get(name)?.account ?? null,
      group: owners.get(name)?.group ?? null,
    }))
    const pause = await readActivePause(db, now)
    const priorities = await readPriorities(db, now)
    const sees = (name: string) => inScope(choices, owners.get(name)?.group.id ?? null)
    // A planning run's repositories and issues may be in any letter case, as GitHub ignores it: a
    // name of no group's project needs every known project it may mean to be seen.
    const spellings = Map.groupBy(
      new Set([...names, ...owners.keys()]),
      (name) => name.toLowerCase(),
    )
    return {
      projects,
      pause: pause?.reason ?? null,
      pauseUntil: pause?.until?.toISOString() ?? null,
      ceiling: await readCeiling(db),
      loadLimits: await readLoadLimits(db),
      priorities: viewPriorities(
        priorities,
        new Set(priorities.order.filter(sees)),
      ),
      plans: await readPlanOrders(
        db,
        (name) =>
          owners.has(name) ? sees(name) : (spellings.get(name.toLowerCase()) ?? [name]).every(sees),
      ),
      accounts: await readAccountUsage(db, seen, now, scope),
      groups: await readGroupChoices(db, choices),
      groupLimits: await readGroupLimits(db, await readGroupChoices(db, scope), now),
      changes: await readSettingChanges(db, sees),
    }
  })
}
