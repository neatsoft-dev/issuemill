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
  prLink,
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
import { readBanner, readBannerDetail } from "./banner.ts"
import { readDaily } from "./daily.ts"
import { readKpis, readTodayMicros } from "./kpis.ts"
import { readOutcomes } from "./outcomes.ts"
import { readProjectNames } from "./projects.ts"
import {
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
import { readStandstills } from "./standstills.ts"
import { readTimeLost } from "./time-lost.ts"
import { readWaiting } from "./waiting.ts"

/**
 * Reads the cards of Now in one read-only snapshot, so the cards agree with each other even while a
 * mirror pass commits. Any failed read fails the whole overview.
 * Every column with an underscore is read under a camelCase alias, so the rows look the same
 * through the API's `postgres.camel` client and through a plain one.
 * With `scope`, the running runs are of the projects it sees before their cap, so other groups'
 * rows never push a viewer's own out, and so are the totals: today's spend and the key figures, by
 * a project page's rules, and the sum of the limits is of its groups. The rest is read whole: cut it with
 * {@link scopedOverview}. `groups` is the mapping to count by, read in the snapshot when not given.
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
    const projects = await readProjectNames(db)
    const banner = await readBanner(db, now, await readTodayMicros(db, now, sees), scope)
    const { cards } = await readCards(db, now, null, projects, scope, sees)
    const standstills = await readStandstills(db, now)
    return {
      ...cards,
      projects,
      banner,
      standstills,
      kpis: await readKpis(db, now, sees),
      runs: null,
      queue: null,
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
    const sees = scope === null
      ? undefined
      : projectScope(scope, groups ?? await readProjectGroups(db)).sees
    const projects = await readProjectNames(db)
    const banner = await readBanner(db, now, await readTodayMicros(db, now, sees), scope)
    const { anyRun, cards } = await readCards(db, now, null, projects, scope, sees)
    const detail = await readBannerDetail(db, now)
    return {
      ...cards,
      projects,
      empty: !anyRun && detail.lastImport === null,
      banner: { ...banner, ...detail },
      todayMicros: banner.todayMicros,
      kpis: await readKpis(db, now, sees),
      daily: await readDaily(db, now, sees, projects),
      runs: await readRuns(db, null, sees),
      queue: await readQueue(db, null, QUEUE_SHOWN, sees),
      acrossProjects: await readAcrossProjects(db, now, projects, scope !== null),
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
    const projects = await readProjectNames(db)
    if (!projects.includes(project)) return null
    const group = (await readProjectGroups(db)).get(project)?.group ?? null
    if (!inScope(scope, group?.id ?? null)) return null
    const { cards } = await readCards(db, now, project, projects, scope)
    return {
      ...cards,
      kpis: null,
      runs: await readRuns(db, project),
      queue: await readQueue(db, project, QUEUE_SHOWN),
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
): Promise<{ anyRun: boolean; cards: Omit<EngineOverview, `kpis` | `runs` | `queue`> }> {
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
  const cards = {
    now: now.toISOString(),
    project,
    repo: project === null ? null : ownerRepo(project),
    projects: null,
    banner: null,
    running: await readRunning(db, project, sees),
    anyLeadLimit,
    leadLimit,
    account: project === null ? null : await readAccount(db, project, scope),
    review: project === null ? null : await readProjectReview(db, project),
    spend7Micros: project === null
      ? null
      : spendByProject(await readSlugSpend(db, now), projects).get(project)?.micros ?? 0,
    waiting: await readWaiting(db, project),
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
): EngineOverview | null {
  if (page === null || page.account === null || scope === null) return page
  if (!inScope(scope, page.account.group?.id ?? null)) return null
  const choices = page.account.groups.filter((group) => inScope(scope, group.id))
  return withoutUnseenLinks(
    { ...page, account: { ...page.account, groups: choices } },
    scope,
    groups,
    names,
  )
}

/**
 * `overview` with every link its rows make to an issue `scope` does not see dropped, by
 * {@link issueScope} with the row's own project as the one always seen: a run's parent issue
 * becomes `null`, a blocker or an issue waited on leaves its list, and a source that frees such an
 * issue (`unblock:<issue>`) becomes empty. Such an issue is replaced in a run's name, title and
 * note, in every text of a waiting row ({@link cutRow}), in a queue item's title, source, reason,
 * skip and blockers' titles, and in a standstill's cause. The unseen fix of a red main a standstill lists
 * becomes `null`. A queue item's `prs` keep only the GitHub pull request addresses in a repository
 * `scope` sees. The waiting rows are cut by `reader` instead: an answer to one is checked by the
 * label its writer's whole scope shows (`answerRow`), whatever group they selected.
 */
function withoutUnseenLinks<T extends EngineOverview>(
  overview: T,
  scope: GroupScope,
  groups: ProjectGroupIds,
  names: readonly string[],
  reader: GroupScope = scope,
): T {
  const { seesIssue, cutText } = issueScope(scope, groups, names)
  const scopeOf = (project: string) => issueScope(scope, groups, names, project)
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
      rows: waiting.rows.map((row) => cutRow(row, issueScope(reader, groups, names, row.project))),
    },
    running: overview.running.map((run) => ({
      ...cutRun(run),
      note: cutOrNull(run.note, scopeOf(run.project)),
    })),
    queue: queue && {
      ...queue,
      open: queue.open.map((item) => {
        const own = scopeOf(projectOf(item.issue, ``, ``))
        return {
          ...item,
          title: own.cutText(item.title),
          source: item.source.startsWith(`unblock:`) && !own.seesIssue(item.source.slice(8))
            ? ``
            : own.cutText(item.source),
          reason: cutOrNull(item.reason, own),
          skipped: cutOrNull(item.skipped, own),
          waitsOn: item.waitsOn.filter(own.seesIssue),
          blockers: item.blockers.filter(({ issue }) => own.seesIssue(issue))
            .map(({ issue, title }) => ({ issue, title: cutOrNull(title, own) })),
          prs: item.prs.filter((url) => {
            const pr = prLink(url)
            return pr !== null && own.seesName(pr.label.split(`#`)[0])
          }),
        }
      }),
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
): T {
  if (scope === null) return overview
  const { sees, seesAll } = projectScope(scope, groups)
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
      { ...queue, open: queue.open.filter((item) => sees(projectOf(item.issue, ``, ``))) },
  }
  return withoutUnseenLinks(
    isAdmin(cut) ? withoutUnseenAdminRows(cut, sees, seesAll) : cut,
    scope,
    groups,
    overview.projects ?? [],
    reader ?? scope,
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
  const overview = withoutEndedPause(
    scopedOverview(
      await kept(projectScope(scope, groups).seesAll ? null : scope, groups),
      scope,
      groups,
      selected.choices,
    ),
    now,
  )
  // The account is the hold's primary key. Recheck it outside the overview cache so an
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
): Promise<EngineAcrossProjects> {
  return {
    spend: await readSpend(db, now, projects),
    timeLost: scoped ? [] : await readTimeLost(db, now),
    slowSteps: await readSlowSteps(db, now, projects),
    outcomes: scoped ? [] : await readOutcomes(db, now),
  }
}
