/**
 * The overview of all projects, or of one, read from the mirrored `engine_*` tables and `v_*`
 * views (docs/engine-overview.md).
 *
 * @module
 */
import type postgres from "postgres"
import {
  type AdminOverview,
  type EngineAcrossProjects,
  type EngineOverview,
  type EngineRun,
  type ProjectAccount,
  projectOf,
} from "@domain/engine"
import type { UserRole } from "@domain/identity"
import { readProjectReview } from "@server/engine-review/+lib.ts"
import {
  type GroupScope,
  inScope,
  ownerRepo,
  type ProjectGroup,
  readGroupChoices,
  readOfferedAccounts,
  readProjectBinding,
  readProjectGroups,
  readRunAccount,
  readSelectedScope,
  readWorkstationCpuReadback,
} from "@server/engine-settings/+lib.ts"
import { readBanner, readBannerDetail } from "./banner.ts"
import { readDaily } from "./daily.ts"
import { readKpis, readTodayMicros } from "./kpis.ts"
import { readOutcomes } from "./outcomes.ts"
import { readProjectNames } from "./projects.ts"
import {
  EMPTY_PROJECT_ALIASES,
  type ProjectAliases,
  readProjectAliases,
} from "./project-aliases.ts"
import {
  cutQueueItem,
  cutRow,
  type IssueScope,
  issueScope,
  type ProjectGroupIds,
  projectScope,
} from "./project-scope.ts"
import { QUEUE_SHOWN, readQueue } from "./queue.ts"
import { readRunning, readRuns } from "./runs.ts"
import { readSlowSteps } from "./slow-steps.ts"
import { readSlugSpend, readSpend, spendByProject } from "./spend.ts"
import { readSignIns } from "./sign-ins.ts"
import { readStandstills } from "./standstills.ts"
import { readTimeLost } from "./time-lost.ts"
import { readWaiting } from "./waiting.ts"

/**
 * Reads the cards of Now in one read-only snapshot, so the cards agree with each other even while a
 * mirror pass commits. Any failed read fails the whole overview.
 * Every column with an underscore is read under a camelCase alias, so the rows look the same
 * through the API's `postgres.camel` client and through a plain one.
 * With `scope`, the running runs are of the projects it sees before their cap, so other groups'
 * rows never push a viewer's own out, and so are the totals: today's spend and the key figures
 * ({@link readKpis}), and the sum of the limits is of its groups. The rest is read whole: cut it
 * with {@link scopedOverview}. `groups` is the mapping to count by, read in the snapshot when not
 * given.
 */
export async function readEngineOverview(
  sql: postgres.Sql,
  now: Date,
  scope: GroupScope | null = null,
  groups?: ProjectGroupIds,
): Promise<EngineOverview> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const aliases = await readProjectAliases(db)
    const sees = scope === null
      ? undefined
      : projectScope(scope, groups ?? await readProjectGroups(db), aliases.ownerOf).sees
    const projects = await readProjectNames(db, aliases)
    const banner = await readBanner(
      db,
      now,
      await readTodayMicros(db, now, sees, aliases.ownerOf),
      scope,
    )
    const { cards } = await readCards(db, now, null, projects, scope, sees, aliases)
    const standstills = await readStandstills(db, now)
    return {
      ...cards,
      projects,
      banner,
      standstills,
      kpis: await readKpis(db, now, sees, aliases.ownerOf),
      runs: null,
      queue: null,
      workstationCpu: await readWorkstationCpuReadback(db),
    }
  })
}

/**
 * The admin app's overview of all projects: {@link readEngineOverview}'s cards, and the runs, the
 * queue, the daily spend, the cards across projects and what its banner decides from. `scope` cuts
 * the runs and the open queue items before their caps and counts the queue and the daily spend, too.
 * Time lost and the outcomes are not read at all with `scope`: both are empty.
 */
export async function readAdminOverview(
  sql: postgres.Sql,
  now: Date,
  scope: GroupScope | null = null,
  groups?: ProjectGroupIds,
): Promise<AdminOverview> {
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const aliases = await readProjectAliases(db)
    const sees = scope === null
      ? undefined
      : projectScope(scope, groups ?? await readProjectGroups(db), aliases.ownerOf).sees
    const projects = await readProjectNames(db, aliases)
    const banner = await readBanner(
      db,
      now,
      await readTodayMicros(db, now, sees, aliases.ownerOf),
      scope,
    )
    const { anyRun, cards } = await readCards(db, now, null, projects, scope, sees, aliases)
    const detail = await readBannerDetail(db, now)
    return {
      ...cards,
      projects,
      empty: !anyRun && detail.lastImport === null,
      banner: { ...banner, ...detail },
      todayMicros: banner.todayMicros,
      kpis: await readKpis(db, now, sees, aliases.ownerOf),
      daily: await readDaily(db, now, sees, aliases.knownNames(projects), aliases.ownerOf),
      runs: await readRuns(db, null, sees, aliases.ownerOf),
      queue: await readQueue(db, null, QUEUE_SHOWN, sees, aliases),
      acrossProjects: await readAcrossProjects(db, now, projects, scope !== null, aliases),
      workstationCpu: await readWorkstationCpuReadback(db),
    }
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
    const aliases = await readProjectAliases(db)
    const owner = aliases.ownerOf(project)
    const projects = await readProjectNames(db, aliases)
    if (!projects.includes(owner)) return null
    const group = (await readProjectGroups(db)).get(owner)?.group ?? null
    if (!inScope(scope, group?.id ?? null)) return null
    const { cards } = await readCards(db, now, owner, projects, scope, undefined, aliases)
    return {
      ...cards,
      kpis: null,
      runs: await readRuns(db, owner, undefined, aliases.ownerOf),
      queue: await readQueue(db, owner, QUEUE_SHOWN, undefined, aliases),
    }
  })
}

/**
 * What every answer holds, of `project` when given, and whether the mirror or the new engine holds
 * any run. The list of projects and the banner are `null` here: only the overviews of all projects
 * answer them, since on a project's page they would name other groups. A session's project is read
 * from its folder slug, which cannot tell a dash in a name from a folder break, so the names of the
 * projects with a page settle it.
 */
async function readCards(
  db: postgres.Sql,
  now: Date,
  project: string | null,
  projects: string[],
  scope: GroupScope | null = null,
  sees?: (project: string) => boolean,
  aliases: ProjectAliases = EMPTY_PROJECT_ALIASES,
): Promise<{ anyRun: boolean; cards: Omit<EngineOverview, `kpis` | `runs` | `queue`> }> {
  const visible = project === null ? (sees ? projects.filter(sees) : projects) : [project]
  const [{ anyRun, anyLeadLimit, leadLimit }] = await db<
    { anyRun: boolean; anyLeadLimit: boolean; leadLimit: number | null }[]
  >`
    SELECT EXISTS (SELECT 1 FROM engine_runs) OR EXISTS (SELECT 1 FROM runs) AS "anyRun",
      EXISTS (SELECT 1 FROM queue_projects
        WHERE NOT shadow AND project = ANY(${visible}::text[])
      ) AS "anyLeadLimit",
      ${
    project === null
      ? db`NULL::int4`
      : db`COALESCE((SELECT max_leads FROM v_lead_limits WHERE project = ${project}), 0)`
  } AS "leadLimit"`
  const displayName = project === null ? null : aliases.displayNameOf(project)
  const cards = {
    now: now.toISOString(),
    project,
    ...(project !== null && displayName !== null && displayName !== project ? { displayName } : {}),
    repo: project === null ? null : aliases.repoOf(project) ?? ownerRepo(project),
    projects: null,
    banner: null,
    running: await readRunning(db, project, sees, aliases.ownerOf),
    anyLeadLimit,
    leadLimit,
    account: project === null ? null : await readAccount(db, project, scope, now),
    review: project === null ? null : await readProjectReview(db, project),
    spend7Micros: project === null ? null : spendByProject(
      await readSlugSpend(db, now),
      aliases.knownNames(projects),
      aliases.ownerOf,
    ).get(project)?.micros ?? 0,
    waiting: await readWaiting(db, project, undefined, aliases),
  }
  return { anyRun, cards }
}

/**
 * `project`'s account and group on its page, its group's accounts the host has a sign-in for, why
 * no run of it would start (as the supervisor says it), and the groups `scope` may move it to.
 */
async function readAccount(
  db: postgres.Sql,
  project: string,
  scope: GroupScope | null,
  now: Date,
): Promise<ProjectAccount> {
  const own = (await readProjectGroups(db)).get(project) ?? null
  const signedIn = await readOfferedAccounts(db)
  const groups = await readGroupChoices(db, scope)
  const choice = groups.find((group) => group.id === own?.group.id)
  const signIn = await readRunAccount(db, project, { now })
  return {
    name: own?.account ?? null,
    signedIn: own !== null && own.account !== null && signedIn.includes(own.account),
    group: own?.group ?? null,
    deletedGroup: (await readProjectBinding(db, project))?.deletedGroup ?? null,
    offered: choice?.accounts ?? [],
    agents: choice?.agents ?? {},
    problem: signIn.problem ?? signIn.pool?.reason ?? null,
    groups,
  }
}

/**
 * `page`, a project's page read for the host (scope `null`), as `scope` may see it: `null` when it
 * does not see the project's group, else with only the groups it sees to move to and the issues of
 * projects it does not see cut from its rows' links and texts, by `groups` and `names`, every
 * project with a page ({@link withoutUnseenLinks}). So one cached read serves every viewer. A
 * `null` scope, the host's, gets `page` itself.
 */
export function scopedPage(
  page: EngineOverview | null,
  scope: GroupScope | null,
  groups: ReadonlyMap<string, ProjectGroup>,
  names: readonly string[],
  ownerOf: (name: string) => string = (name) => name,
): EngineOverview | null {
  if (page === null || page.account === null || scope === null) return page
  if (!inScope(scope, page.account.group?.id ?? null)) return null
  const choices = page.account.groups.filter((group) => inScope(scope, group.id))
  return withoutUnseenLinks(
    { ...page, account: { ...page.account, groups: choices } },
    scope,
    groups,
    names,
    scope,
    ownerOf,
  )
}

/**
 * `overview` with every link its rows make to an issue `scope` does not see dropped, by
 * {@link issueScope} with the row's own project as the one always seen: a run's parent issue
 * becomes `null`, a blocker or an issue waited on leaves its list, and a source that frees such an
 * issue (`unblock:<issue>`) becomes empty. Such an issue is replaced in a run's name, title and
 * note, in every text of a waiting row ({@link cutRow}) and in a standstill's cause. The unseen fix
 * of a red main a standstill lists becomes `null`. Queue items are cut by {@link cutQueueItem}. The
 * waiting rows are cut by `reader` instead: an answer to one is checked by the label its writer's
 * whole scope shows (`answerRow`), whatever group they selected.
 */
function withoutUnseenLinks<T extends EngineOverview>(
  overview: T,
  scope: GroupScope,
  groups: ProjectGroupIds,
  names: readonly string[],
  reader: GroupScope = scope,
  ownerOf: (name: string) => string = (name) => name,
): T {
  const { seesIssue, cutText } = issueScope(scope, groups, names, null, ownerOf)
  const scopeOf = (project: string) => issueScope(scope, groups, names, project, ownerOf)
  const cutOrNull = (text: string | null, { cutText }: IssueScope) =>
    text === null ? null : cutText(text)
  const cutRun = <T extends EngineRun>(run: T): T => {
    const own = scopeOf(run.project)
    return {
      ...run,
      name: own.cutText(run.name),
      title: cutOrNull(run.title, own),
      parentIssue: run.parentIssue !== null && own.seesIssue(run.parentIssue)
        ? run.parentIssue
        : null,
    }
  }
  const { queue, waiting, standstills } = overview
  return {
    ...overview,
    ...(standstills && {
      standstills: standstills.map((stretch) => ({
        ...stretch,
        cause: cutText(stretch.cause),
        redMains: stretch.redMains.map(({ repo, issue }) => ({
          repo,
          issue: issue !== null && seesIssue(issue) ? issue : null,
        })),
      })),
    }),
    runs: overview.runs && overview.runs.map(cutRun),
    waiting: {
      ...waiting,
      rows: waiting.rows.map((row) =>
        cutRow(row, issueScope(reader, groups, names, row.project, ownerOf))
      ),
    },
    running: overview.running.map((run) => ({
      ...cutRun(run),
      note: cutOrNull(run.note, scopeOf(run.project)),
    })),
    queue: queue && {
      ...queue,
      open: queue.open.map((item) =>
        cutQueueItem(item, scopeOf(ownerOf(projectOf(item.issue, ``, ``))))
      ),
    },
  }
}

/**
 * `overview`, Now's or the admin app's overview of all projects read for the host or with `scope`'s
 * projects ({@link readEngineOverview}, {@link readAdminOverview}), as `scope` may see it
 * (docs/engine-overview.md, "Who sees what"). Every row that names a project, an issue or a group
 * keeps only the projects of groups `scope` sees, by `groups` (a project absent from it belongs to
 * no group); a failed check's repository counts as the project of its name, a queue item's issue
 * as the project of its repository. The rows kept name no issue of a project `scope` does not
 * see ({@link withoutUnseenLinks}). "Time lost" carries agents' text from any project, and the
 * outcomes count every project's issues, so both are kept only for a scope that sees every group
 * and no group. The other numbers are left as `overview` has them: read with `scope`, they are
 * already its own. A `null` scope, the host's, gets `overview` itself. `reader` is the viewer's
 * whole scope when `scope` is one group they selected: a waiting row names every issue it sees.
 */
export function scopedOverview<T extends EngineOverview>(
  overview: T,
  scope: GroupScope | null,
  groups: ReadonlyMap<string, ProjectGroup>,
  reader: GroupScope | null = scope,
  ownerOf: (name: string) => string = (name) => name,
  names: readonly string[] = overview.projects ?? [],
): T {
  if (scope === null) return overview
  const { sees, seesAll } = projectScope(scope, groups, ownerOf)
  const { banner, waiting, queue, standstills } = overview
  const cut: T = {
    ...overview,
    ...(standstills && {
      standstills: standstills.filter((stretch) => inScope(scope, stretch.group.id)),
    }),
    projects: overview.projects && overview.projects.filter(sees),
    banner: banner &&
      { ...banner, held: banner.held.filter((group) => inScope(scope, group.id)) },
    runs: overview.runs && overview.runs.filter((run) => sees(run.project)),
    running: overview.running.filter((run) => sees(run.project)),
    waiting: {
      ...waiting,
      rows: waiting.rows.filter((row) => sees(row.project)),
      failures: waiting.failures.filter((failure) => sees(failure.repo.split(`/`)[1] ?? ``)),
    },
    queue: queue &&
      {
        ...queue,
        open: queue.open.filter((item) => sees(ownerOf(projectOf(item.issue, ``, ``)))),
      },
  }
  return withoutUnseenLinks(
    isAdmin(cut) ? withoutUnseenAdminRows(cut, sees, seesAll) : cut,
    scope,
    groups,
    names,
    reader ?? scope,
    ownerOf,
  )
}

/** True for the admin app's overview, the one with the cards across projects. */
const isAdmin = <T extends EngineOverview>(overview: T): overview is T & AdminOverview =>
  `acrossProjects` in overview

/** The rows only the admin app's overview has, cut as {@link scopedOverview} says. */
function withoutUnseenAdminRows<T extends AdminOverview>(
  overview: T,
  sees: (project: string) => boolean,
  seesAll: boolean,
): T {
  const { banner, acrossProjects: across } = overview
  return {
    ...overview,
    banner: { ...banner, runs: banner.runs.filter((run) => sees(run.project)) },
    acrossProjects: across && {
      ...across,
      spend: across.spend.filter((row) => sees(row.project)),
      timeLost: seesAll ? across.timeLost : [],
      slowSteps: across.slowSteps.filter((step) => sees(step.project)),
      outcomes: seesAll ? across.outcomes : [],
    },
  }
}

/**
 * Now for `viewer`, cut to the groups it sees now, or to `group`'s rows (plus those of no group
 * for an administrator) when given ({@link readSelectedScope}), whose waiting rows still name the
 * issues of every group it sees; `null` when `viewer` is no member of `group`, read before
 * anything else. The overview comes from `kept`, the SPA's cache or the
 * admin app's read: a scope that sees every group gets the host's, with the engine's totals; any
 * other one of its own projects and their totals, read before the caps, so other groups' rows never
 * push its own out. The scope and each project's group are read per request and never cached, and a
 * timed pause that ended since a kept read is dropped ({@link withoutEndedPause}).
 */
export async function viewerOverview<T extends EngineOverview>(
  sql: postgres.Sql,
  kept: (scope: GroupScope | null, groups: ProjectGroupIds) => Promise<T>,
  viewer: { id: number; role: UserRole | null },
  now: Date,
  group: string | null = null,
): Promise<T | null> {
  const selected = await readSelectedScope(sql, viewer.id, viewer.role, group)
  if (selected === null) return null
  const scope = selected.rows
  const groups = await readProjectGroups(sql)
  const aliases = await readProjectAliases(sql)
  const raw = await kept(
    projectScope(scope, groups, aliases.ownerOf).seesAll ? null : scope,
    groups,
  )
  const overview = withoutEndedPause(
    scopedOverview(
      raw,
      scope,
      groups,
      selected.choices,
      aliases.ownerOf,
      aliases.knownNames(raw.projects ?? []),
    ),
    now,
  )
  const signIns = await readSignIns(sql, now, scope, groups)
  return signIns.length ? { ...overview, signIns } : overview
}

/**
 * `overview` without a timed pause whose end has come by `now`. A kept overview can be older than
 * the end, and the page reads only once when it passes (docs/engine-pause.md).
 */
export function withoutEndedPause<T extends EngineOverview>(overview: T, now: Date): T {
  const { banner } = overview
  if (!banner?.pausedUntil || Date.parse(banner.pausedUntil) > now.getTime()) return overview
  return { ...overview, banner: { ...banner, paused: null, pausedUntil: null } }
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
  aliases: ProjectAliases = EMPTY_PROJECT_ALIASES,
): Promise<EngineAcrossProjects> {
  const known = aliases.knownNames(projects)
  return {
    spend: await readSpend(db, now, known, aliases.ownerOf),
    timeLost: scoped ? [] : await readTimeLost(db, now),
    slowSteps: await readSlowSteps(db, now, known, aliases.ownerOf),
    outcomes: scoped ? [] : await readOutcomes(db, now),
  }
}
