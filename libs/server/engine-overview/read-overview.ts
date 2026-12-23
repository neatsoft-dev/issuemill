/**
 * The overview of all projects, or of one, read from the mirrored `engine_*` tables and `v_*`
 * views (docs/engine-overview.md).
 *
 * @module
 */
import type postgres from "postgres"
import {
  type EngineAcrossProjects,
  type EngineOverview,
  type EngineRun,
  type ProjectAccount,
  projectOf,
} from "@domain/engine"
import type { UserRole } from "@domain/identity"
import { RunStatus } from "@server/engine-runs/run.ts"
import { readProjectReview } from "@server/engine-review/settings.ts"
import { readOfferedAccounts } from "@server/engine-settings/account.ts"
import { ownerRepo } from "@server/engine-settings/install.ts"
import {
  type GroupScope,
  inScope,
  type ProjectGroup,
  readAccountGroups,
  readGroupChoices,
  readProjectBinding,
  readProjectGroups,
  readRunAccount,
  readSelectedScope,
  runGroup,
} from "@server/engine-settings/groups.ts"
import { readBanner } from "./banner.ts"
import { readDaily } from "./daily.ts"
import { readKpis, readTodayMicros } from "./kpis.ts"
import { readOutcomes } from "./outcomes.ts"
import { readProjectNames } from "./projects.ts"
import type { OverviewCache } from "./overview-cache.ts"
import { type ProjectGroupIds, projectScope } from "./project-scope.ts"
import { QUEUE_SHOWN, readQueue } from "./queue.ts"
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
 * With `scope`, the runs, the running runs and the open queue items are of the projects it sees
 * before their caps, so other groups' rows never push a viewer's own out, and so are the totals:
 * today's spend, the key figures, the daily spend and the queue's counts, by a project page's
 * rules, and the sum of the limits is of its groups. The rest is read whole: cut it with
 * {@link scopedOverview}. Time lost and the outcomes are not read at all with `scope`: both are
 * empty. `groups` is the mapping to count by, read in the snapshot when not given.
 */
export async function readEngineOverview(
  sql: postgres.Sql,
  now: Date,
  scope: GroupScope | null = null,
  groups?: ProjectGroupIds,
): Promise<EngineOverview> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const sees = scope === null
      ? undefined
      : projectScope(scope, groups ?? await readProjectGroups(db)).sees
    return await readCards(db, now, null, await readProjectNames(db), scope, sees)
  })
}

/**
 * One project's page, read the same way as {@link readEngineOverview}: its cards scoped to
 * `project`, or `null` when no project of that name has a page or `scope` does not see its group
 * (`null`: the host, which sees all).
 */
export async function readEngineProject(
  sql: postgres.Sql,
  now: Date,
  project: string,
  scope: GroupScope | null = null,
): Promise<EngineOverview | null> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const projects = await readProjectNames(db)
    if (!projects.includes(project)) return null
    const group = (await readProjectGroups(db)).get(project)?.group ?? null
    if (!inScope(scope, group?.id ?? null)) return null
    return await readCards(db, now, project, projects, scope)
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
  scope: GroupScope | null = null,
  sees?: (project: string) => boolean,
): Promise<EngineOverview> {
  const counts = project === null ? sees : (name: string) => name === project
  const todayMicros = await readTodayMicros(db, now, sees)
  const banner = await readBanner(db, now, todayMicros, project, sees === undefined ? null : scope)
  const [{ anyRun, anyLeadLimit, leadLimit }] = await db<
    { anyRun: boolean; anyLeadLimit: boolean; leadLimit: number | null }[]
  >`
    SELECT EXISTS (SELECT 1 FROM engine_runs) OR EXISTS (SELECT 1 FROM runs) AS "anyRun",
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
    repo: project === null ? null : ownerRepo(project),
    projects,
    empty: !anyRun && banner.lastImport === null,
    banner,
    todayMicros,
    kpis: await readKpis(db, now, counts),
    daily: await readDaily(db, now, counts, projects),
    runs: await readRuns(db, project, sees),
    running: await readRunning(db, project, sees),
    anyLeadLimit,
    leadLimit,
    account: project === null ? null : await readAccount(db, project, scope),
    review: project === null ? null : await readProjectReview(db, project),
    spend7Micros: project === null
      ? null
      : spendByProject(await readSlugSpend(db, now), projects).get(project)?.micros ?? 0,
    waiting: await readWaiting(db, project),
    queue: await readQueue(db, project, QUEUE_SHOWN, sees),
    acrossProjects: project === null
      ? await readAcrossProjects(db, now, projects, scope !== null)
      : null,
  }
}

/**
 * `project`'s account and group on its page, its group's accounts the host has a sign-in for, why
 * no run of it would start (as the supervisor says it), and the groups `scope` may move it to.
 */
async function readAccount(
  db: postgres.Sql,
  project: string,
  scope: GroupScope | null,
): Promise<ProjectAccount> {
  const own = (await readProjectGroups(db)).get(project) ?? null
  const signedIn = await readOfferedAccounts(db)
  const groups = await readGroupChoices(db, scope)
  const choice = groups.find((group) => group.id === own?.group.id)
  const { problem } = await readRunAccount(db, project)
  return {
    name: own?.account ?? null,
    signedIn: own !== null && signedIn.includes(own.account),
    group: own?.group ?? null,
    deletedGroup: (await readProjectBinding(db, project))?.deletedGroup ?? null,
    offered: choice?.accounts ?? [],
    agents: choice?.agents ?? {},
    problem,
    groups,
  }
}

/**
 * `page`, a project's page read for the host (scope `null`), as `scope` may see it: `null` when it
 * does not see the project's group, else with only the groups it sees to move to and its rows'
 * links to issues of projects it does not see dropped, by `groups` ({@link withoutUnseenLinks}).
 * So one cached read serves every viewer. A `null` scope, the host's, gets `page` itself.
 */
export function scopedPage(
  page: EngineOverview | null,
  scope: GroupScope | null,
  groups: ReadonlyMap<string, ProjectGroup>,
): EngineOverview | null {
  if (page === null || page.account === null || scope === null) return page
  if (!inScope(scope, page.account.group?.id ?? null)) return null
  const choices = page.account.groups.filter((group) => inScope(scope, group.id))
  return withoutUnseenLinks(
    { ...page, account: { ...page.account, groups: choices } },
    scope,
    groups,
  )
}

/** What a reason's text says in place of an issue the viewer does not see. */
const HIDDEN_ISSUE = `another group's issue`

/**
 * `overview` with every link its runs and open queue items make to an issue whose project `scope`
 * does not see, by `groups`, dropped: a run's parent issue becomes `null`, a blocker or an issue
 * waited on leaves its list, and a source that frees such an issue (`unblock:<issue>`) becomes
 * empty, and such an issue in a queue item's or a waiting row's reason reads {@link HIDDEN_ISSUE},
 * so the row names neither its number nor its title. A linked issue's project is its
 * repository, matched to `groups` without regard to letter case, as GitHub matches repositories.
 */
function withoutUnseenLinks(
  overview: EngineOverview,
  scope: GroupScope,
  groups: ReadonlyMap<string, ProjectGroup>,
): EngineOverview {
  const { sees } = projectScope(scope, groups)
  const names = new Map([...groups.keys()].map((name) => [name.toLowerCase(), name]))
  const seesIssue = (issue: string) => {
    const repo = projectOf(issue, ``, ``)
    return sees(names.get(repo.toLowerCase()) ?? repo)
  }
  const cutParent = <T extends EngineRun>(run: T): T =>
    run.parentIssue === null || seesIssue(run.parentIssue) ? run : { ...run, parentIssue: null }
  const cutText = (text: string) =>
    text.replace(/[\w.-]+\/[\w.-]+#\d+/g, (issue) => seesIssue(issue) ? issue : HIDDEN_ISSUE)
  const { queue, waiting } = overview
  return {
    ...overview,
    runs: overview.runs.map(cutParent),
    waiting: {
      ...waiting,
      rows: waiting.rows.map((row) => ({ ...row, reason: cutText(row.reason) })),
    },
    running: overview.running.map(cutParent),
    queue: {
      ...queue,
      open: queue.open.map((item) => ({
        ...item,
        source: item.source.startsWith(`unblock:`) && !seesIssue(item.source.slice(8))
          ? ``
          : item.source,
        reason: item.reason === null ? null : cutText(item.reason),
        waitsOn: item.waitsOn.filter(seesIssue),
        blockers: item.blockers.filter((blocker) => seesIssue(blocker.issue)),
      })),
    },
  }
}

/**
 * `overview`, the overview of all projects read for the host or with `scope`'s projects
 * ({@link readEngineOverview}), as `scope` may see it (docs/engine-overview.md, "Who sees what").
 * Every row that names a project, an issue or a group keeps only the projects of groups `scope`
 * sees, by `groups` (a project absent from it belongs to no group); a failed check's repository
 * counts as the project of its name, a queue item's issue as the project of its repository. The
 * rows kept link to no issue of a project `scope` does not see ({@link withoutUnseenLinks}). "Time
 * lost" carries agents' text from any project, and the outcomes count every project's issues, so
 * both are kept only for a scope that sees every group and no group. The other numbers are left as
 * `overview` has them: read with `scope`, they are already its own. A `null` scope, the host's,
 * gets `overview` itself.
 */
export function scopedOverview(
  overview: EngineOverview,
  scope: GroupScope | null,
  groups: ReadonlyMap<string, ProjectGroup>,
): EngineOverview {
  if (scope === null) return overview
  const { sees, seesAll } = projectScope(scope, groups)
  const { banner, waiting, queue, acrossProjects: across } = overview
  const cut: EngineOverview = {
    ...overview,
    projects: overview.projects.filter(sees),
    banner: {
      ...banner,
      held: banner.held.filter((group) => inScope(scope, group.id)),
      runs: banner.runs.filter((run) => sees(run.project)),
    },
    runs: overview.runs.filter((run) => sees(run.project)),
    running: overview.running.filter((run) => sees(run.project)),
    waiting: {
      ...waiting,
      rows: waiting.rows.filter((row) => sees(row.project)),
      failures: waiting.failures.filter((failure) => sees(failure.repo.split(`/`)[1] ?? ``)),
    },
    queue: { ...queue, open: queue.open.filter((item) => sees(projectOf(item.issue, ``, ``))) },
    acrossProjects: across && {
      ...across,
      spend: across.spend.filter((row) => sees(row.project)),
      timeLost: seesAll ? across.timeLost : [],
      slowSteps: across.slowSteps.filter((step) => sees(step.project)),
      outcomes: seesAll ? across.outcomes : [],
    },
  }
  return withoutUnseenLinks(cut, scope, groups)
}

/**
 * Now for `viewer`, cut to the groups it sees now, or to `group`'s rows (plus those of no group
 * for an administrator) when given ({@link readSelectedScope}); `null` when `viewer` is no member
 * of `group`, read before anything else. The overview comes from the cache the SPA and the admin
 * app share (`kept`): a scope that sees every group gets the host's, with the engine's totals; any
 * other one of its own projects and their totals, read before the caps, so other groups' rows never
 * push its own out. The scope and each project's group are read per request and never cached, and a
 * timed pause that ended since the kept read is dropped ({@link withoutEndedPause}).
 */
export async function viewerOverview(
  sql: postgres.Sql,
  kept: OverviewCache["get"],
  viewer: { id: number; role: UserRole | null },
  now: Date,
  group: string | null = null,
): Promise<EngineOverview | null> {
  const scope = (await readSelectedScope(sql, viewer.id, viewer.role, group))?.rows
  if (scope === undefined) return null
  const groups = await readProjectGroups(sql)
  const overview = withoutEndedPause(
    scopedOverview(
      await kept(projectScope(scope, groups).seesAll ? null : scope, groups),
      scope,
      groups,
    ),
    now,
  )
  // The account is the hold's primary key. Recheck it outside the shared overview cache so an
  // expired hold, a successful new run or a change of account group removes the request.
  const holds = await sql<{
    id: string
    name: string
    cwd: string
    account: string
  }[]>`
    SELECT r.id, r.name, r.cwd, r.account
    FROM engine_account_holds h JOIN runs r ON r.id = h.run_id AND r.account = h.account
    WHERE h.sign_in AND h.until > ${now} AND r.issue IS NULL AND r.status = ${RunStatus.Limited}
      AND NOT EXISTS (SELECT 1 FROM runs newer WHERE newer.account = r.account
        AND newer.started_at > r.started_at AND newer.status = ${RunStatus.Done})
    ORDER BY r.account`
  if (!holds.length) return overview
  const accounts = await readAccountGroups(sql)
  const signIns = holds.filter((row) =>
    inScope(scope, accounts.get(row.account)?.id ?? null) &&
    inScope(scope, runGroup({ ...row, issue: null }, groups, accounts))
  )
    .map(({ id, name, account }) => ({ id, name, account }))
  return { ...overview, signIns }
}

/**
 * `overview` without a timed pause whose end has come by `now`. A kept overview can be older than
 * the end, and the page reads only once when it passes (docs/engine-pause.md).
 */
export function withoutEndedPause(overview: EngineOverview, now: Date): EngineOverview {
  const { pausedUntil } = overview.banner
  if (!pausedUntil || Date.parse(pausedUntil) > now.getTime()) return overview
  return { ...overview, banner: { ...overview.banner, paused: null, pausedUntil: null } }
}

/**
 * The cards only the overview of all projects shows, as the old dashboard had them. A `scoped` read
 * is for a viewer who does not see everything, so it skips time lost and the outcomes, which
 * {@link scopedOverview} would drop.
 */
async function readAcrossProjects(
  db: postgres.Sql,
  now: Date,
  projects: string[],
  scoped: boolean,
): Promise<EngineAcrossProjects> {
  return {
    spend: await readSpend(db, now, projects),
    timeLost: scoped ? [] : await readTimeLost(db, now),
    slowSteps: await readSlowSteps(db, now, projects),
    outcomes: scoped ? [] : await readOutcomes(db, now),
  }
}
