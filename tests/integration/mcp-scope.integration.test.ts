import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { callTool, type NeedsMe, tokenReader } from "@server/engine-overview/tools.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { readEngineOverview, viewerOverview } from "@server/engine-overview/read-overview.ts"
import { insertRun } from "@server/engine-runs/store.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Groups and the MCP server (https://github.com/spy4x/issuemill/issues/1137): every tool answers
 * only what the token's owner sees now (docs/mcp.md, "Who gets in"), and for a token made for a
 * group only that group; the runs by the Runs page's rule and the rest by the project's group. The
 * reader is the one `apps/api/index.ts` builds, `tokenReader`. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)

/**
 * `shop` is on the account `own` of the engine's group (G1), `notes` on no account, `gone` on `old`
 * of a deleted group, so of no group now, and `site` on `client` of the other group (G2). Each has
 * one old-engine run, started in this order, and queue items ranked in the reverse one, so `site`
 * comes first in both the run list and the queue.
 */
const ORDER = [`shop`, `notes`, `gone`, `site`] as const
type Project = typeof ORDER[number]

/** What each project's run cost, in dollars, so a total names the projects it counts. */
const COST: Record<Project, number> = { shop: 1, notes: 4, gone: 8, site: 2 }

/** The old-engine run of `project`. */
const runId = (project: Project) => `01a1ce00-0000-7000-8000-00000000000${ORDER.indexOf(project)}`

/** A new-engine run of `notes` on G1's account `own`, so of G1 by the Runs page's rule. */
const NOTES_OWN = `01a1ce00-0000-7000-8000-000000000009`

interface World {
  /** The schema's owner, to write rows with. */
  sql: postgres.Sql
  app: postgres.Sql
  /** An operator below administrator, a member of G1 only. */
  operator: number
  /** An operator below administrator, in no group. */
  loner: number
  /** An administrator, a member of G1 only. */
  admin: number
  /** An administrator in no group. */
  lonerAdmin: number
  /** An operator below administrator, a member of G1, of G2 and of the deleted group. */
  both: number
  g1: string
  g2: string
  deleted: string
}

const fixture = migratedSchema({ max: 4, appMax: 4 })

/** Runs `body` on a reset schema with a run, two queue items, an ask and a failed check each. */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  await fixture.withSchema(async (sql, app) => {
    await onAccount(sql, `shop`, `own`)
    const g2 = await otherGroup(sql)
    await accountInGroup(sql, `client`, g2)
    await onAccount(sql, `site`, `client`)
    const [{ id: deleted }] = await sql<{ id: string }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id),
        owner AS (INSERT INTO users (id) SELECT id FROM auth_user RETURNING id)
      INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
      SELECT ${uuidV7()}, 'Gone', id, id FROM owner RETURNING id`
    await accountInGroup(sql, `old`, deleted)
    await onAccount(sql, `gone`, `old`)
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${deleted}`
    await insertRun(sql, {
      ...RUN,
      id: NOTES_OWN,
      issue: `acme/notes#9`,
      account: `own`,
      startedAt: new Date(NOW.getTime() - 60 * 60_000),
    })
    for (const [i, project] of ORDER.entries()) {
      await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, allow, started_at, status, cost_micros, project)
        VALUES (${runId(project)}, ${`run ${project}`}, 2, 'opus', 'medium', '/work',
          ${`acme/${project}#1`}, 600, 5000000, 100, '[]'::jsonb,
          ${new Date(NOW.getTime() - (40 - i * 10) * 60_000)}, 'done',
          ${COST[project] * 1_000_000}, ${project})`
      await sql`INSERT INTO engine_queue (issue, title, source, rank, status, attempts, planned_at,
          updated_at)
        VALUES (${`acme/${project}#1`}, ${`Fix ${project}`}, 'plan', ${10 - i}, 'blocked', 1,
          '2026-11-01T00:00:00Z', '2026-11-13T00:00:00Z'),
          (${`acme/${project}#2`}, ${`Add ${project}`}, 'plan', ${10 - i}, 'queued', 0,
          '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
      await sql`INSERT INTO engine_asks (id, project, source, kind, question, options, context,
          created_at)
        VALUES (${uuidV7()}, ${project}, 'session', 'action', ${`Rotate ${project}'s key`},
          '[]'::jsonb, '', '2026-11-12T00:00:00Z')`
      await sql`INSERT INTO waiting_checks (repo, checked_at, error)
        VALUES (${`acme/${project}`}, '2026-11-13T09:00:00Z', 'HTTP 502')`
    }
    const g1 = await engineGroup(sql)
    const operator = await person(sql, UserRole.OPERATOR)
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, operator, g1)
    await joinEngineGroup(sql, admin, g1)
    const loner = await person(sql, UserRole.OPERATOR)
    const lonerAdmin = await person(sql, UserRole.ADMIN)
    const both = await person(sql, UserRole.OPERATOR)
    for (const group of [g1, g2, deleted]) await joinEngineGroup(sql, both, group)
    await body({ sql, app, operator, loner, admin, lonerAdmin, both, g1, g2, deleted })
  })
}

/** A signed-in person of `role`, in no group yet. */
async function person(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Person', ${role} FROM auth_user RETURNING id`
  return id
}

interface Answers {
  list_runs: { runs: { id: string }[] }
  get_run: { run: { id: string } | null }
  queue: { counts: Record<string, number>; open: { issue: string }[]; total: number }
  needs_me: NeedsMe
  spend: { projects: { project: string }[]; totalMicros: number; today: { micros: number } }
}

/**
 * Calls tool `name` as person `userId` of `role`, with the reader `index.ts` builds for their token
 * of group `groupId`, or for an app they approved when it is `null`.
 */
async function asPerson<T extends keyof Answers>(
  app: postgres.Sql,
  userId: number,
  role: UserRole | null,
  name: T,
  args: Record<string, unknown> = {},
  groupId: string | null = null,
): Promise<Answers[T]> {
  const reader = await tokenReader(app, { userId, groupId }, role, () => NOW)
  return await callTool(reader, name, args) as Answers[T]
}

/** What every listing tool shows: runs by id, the rest by issue, project or repository. */
interface Seen {
  runs: string[]
  queue: string[]
  counts: Record<string, number>
  total: number
  needsMe: string[]
  failures: string[]
  spend: string[]
  totalMicros: number
  todayMicros: number
}

/** What every listing tool shows person `userId` of `role`, by a `groupId` as {@link asPerson}'s. */
async function seen(
  app: postgres.Sql,
  userId: number,
  role: UserRole | null,
  groupId: string | null = null,
): Promise<Seen> {
  const as = <T extends keyof Answers>(name: T) => asPerson(app, userId, role, name, {}, groupId)
  const queue = await as(`queue`)
  const needsMe = await as(`needs_me`)
  const spend = await as(`spend`)
  return {
    runs: (await as(`list_runs`)).runs.map((run) => run.id),
    queue: queue.open.map((item) => item.issue),
    counts: queue.counts,
    total: queue.total,
    needsMe: needsMe.rows.map((row) => `${row.project} ${row.kind}`).sort(),
    failures: needsMe.failures.map((failure) => failure.repo).sort(),
    spend: spend.projects.map((row) => row.project),
    totalMicros: spend.totalMicros,
    todayMicros: spend.today.micros,
  }
}

/**
 * What {@link seen} answers for a scope that sees exactly `projects`, and also the new-engine run
 * {@link NOTES_OWN} when `notesOwn`, as an operator of G1 sees it in the run list only.
 */
function only(projects: Project[], notesOwn: boolean): Seen {
  const newest = [...ORDER].reverse().filter((project) => projects.includes(project))
  const micros = newest.reduce((sum, project) => sum + COST[project] * 1_000_000, 0)
  return {
    runs: [...newest.map(runId), ...notesOwn ? [NOTES_OWN] : []],
    queue: [
      ...newest.map((project) => `acme/${project}#1`),
      ...newest.map((project) => `acme/${project}#2`),
    ],
    counts: newest.length === 0 ? {} : { blocked: newest.length, queued: newest.length },
    total: newest.length * 2,
    needsMe: newest.flatMap((project) => [`${project} action`, `${project} blocked`]).sort(),
    failures: newest.map((project) => `acme/${project}`).sort(),
    spend: [...newest].sort((a, b) => COST[b] - COST[a]),
    totalMicros: micros,
    todayMicros: micros,
  }
}

Deno.test(`an operator in one group sees only its projects in every tool, and its account's runs of no project group in the run list`, async () => {
  await withWorld(async ({ app, operator }) => {
    expect(await seen(app, operator, UserRole.OPERATOR)).toEqual(only([`shop`], true))
  })
})

Deno.test(`an operator in no group sees nothing of any project`, async () => {
  await withWorld(async ({ app, loner }) => {
    expect(await seen(app, loner, UserRole.OPERATOR)).toEqual(only([], false))
  })
})

Deno.test(`an administrator in no group sees the projects of no group, a deleted group's too`, async () => {
  await withWorld(async ({ app, lonerAdmin }) => {
    expect(await seen(app, lonerAdmin, UserRole.ADMIN)).toEqual(only([`notes`, `gone`], false))
  })
})

Deno.test(`an administrator in one group sees its projects and those of no group, never another group's`, async () => {
  await withWorld(async ({ app, admin }) => {
    expect(await seen(app, admin, UserRole.ADMIN)).toEqual(only([`shop`, `notes`, `gone`], true))
  })
})

Deno.test(`get_run answers another group's run and a run of no group to an operator as a missing id`, async () => {
  await withWorld(async ({ app, operator }) => {
    const get = async (id: string) =>
      (await asPerson(app, operator, UserRole.OPERATOR, `get_run`, { id })).run?.id ?? null
    expect(await get(runId(`site`))).toBe(null)
    expect(await get(runId(`notes`))).toBe(null)
    expect(await get(runId(`gone`))).toBe(null)
    expect(await get(`01a1ce00-0000-7000-8000-0000000000ff`)).toBe(null)
    expect(await get(runId(`shop`))).toBe(runId(`shop`))
    expect(await get(NOTES_OWN)).toBe(NOTES_OWN)
  })
})

Deno.test(`get_run answers a private chat's run, a retry's first attempt too, to its starter only, and the digest's summary to no one who misses a group, while list_runs keeps them (#2235)`, async () => {
  await withWorld(async ({ app, operator, admin }) => {
    const chat = uuidV7()
    const [first, second, digest] = [uuidV7(), uuidV7(), uuidV7()]
    await app`INSERT INTO chats (id, user_id, created_at, context)
      VALUES (${chat}, ${operator}, ${NOW}, 2)`
    await app`INSERT INTO chat_turns (id, chat_id, text, asked_at, retry_id)
      VALUES (${first}, ${chat}, 'Why?', ${NOW}, ${second})`
    for (const id of [first, second, digest]) {
      const name = id === digest ? `digest-summary` : `chat`
      await insertRun(app, { ...RUN, id, name, account: `own`, startedAt: NOW })
    }
    const get = async (userId: number, role: UserRole) => {
      const { runs } = await asPerson(app, userId, role, `list_runs`)
      expect(runs.map((run) => run.id)).toEqual(expect.arrayContaining([first, second, digest]))
      const read = async (id: string) =>
        (await asPerson(app, userId, role, `get_run`, { id })).run?.id ?? null
      return [await read(first), await read(second), await read(digest)]
    }
    expect(await get(admin, UserRole.ADMIN)).toEqual([null, null, null])
    expect(await get(operator, UserRole.OPERATOR)).toEqual([first, second, null])
    await joinEngineGroup(app, admin, await otherGroup(app))
    expect(await get(admin, UserRole.ADMIN)).toEqual([null, null, digest])
  })
})

Deno.test(`a group token opens no chat's run, its owner's own too, since a chat may tell of their other groups, while an approved app does (#2268)`, async () => {
  await withWorld(async ({ app, both, g1 }) => {
    const [chat, answer] = [uuidV7(), uuidV7()]
    await app`INSERT INTO chats (id, user_id, created_at, context)
      VALUES (${chat}, ${both}, ${NOW}, 2)`
    await app`INSERT INTO chat_turns (id, chat_id, text, asked_at)
      VALUES (${answer}, ${chat}, 'Why?', ${NOW})`
    await insertRun(app, { ...RUN, id: answer, name: `chat`, account: `own`, startedAt: NOW })
    const get = async (groupId: string | null) =>
      (await asPerson(app, both, UserRole.OPERATOR, `get_run`, { id: answer }, groupId)).run?.id
    expect(await get(null)).toBe(answer)
    expect(await get(g1)).toBeUndefined()
  })
})

Deno.test(`naming another group's project answers an empty result, never an error`, async () => {
  await withWorld(async ({ app, operator }) => {
    const args = { project: `site` }
    const as = <T extends keyof Answers>(name: T) =>
      asPerson(app, operator, UserRole.OPERATOR, name, args)
    expect((await as(`list_runs`)).runs).toEqual([])
    expect(await as(`queue`)).toEqual({ counts: {}, open: [], total: 0 })
    const needsMe = await as(`needs_me`)
    expect(needsMe).toEqual({
      rows: [],
      checkedAt: null,
      failures: [],
      signIns: [],
      heldGroups: [],
    })
  })
})

Deno.test(`list_runs fills its limit with seen runs though newer runs are unseen`, async () => {
  await withWorld(async ({ app, operator }) => {
    const { runs } = await asPerson(app, operator, UserRole.OPERATOR, `list_runs`, { limit: 1 })
    expect(runs.map((run) => run.id)).toEqual([runId(`shop`)])
  })
})

Deno.test(`queue fills its limit with seen items though unseen items rank first`, async () => {
  await withWorld(async ({ app, operator }) => {
    const queue = await asPerson(app, operator, UserRole.OPERATOR, `queue`, { limit: 1 })
    expect({ open: queue.open.map((item) => item.issue), total: queue.total })
      .toEqual({ open: [`acme/shop#1`], total: 2 })
  })
})

Deno.test(`an app approved by an operator in two groups sees both`, async () => {
  await withWorld(async ({ app, both }) => {
    expect(await seen(app, both, UserRole.OPERATOR)).toEqual(only([`shop`, `site`], true))
  })
})

Deno.test(`a token made for one group sees only that group in every tool, though its owner is in two`, async () => {
  await withWorld(async ({ app, both, g1, g2 }) => {
    expect(await seen(app, both, UserRole.OPERATOR, g1)).toEqual(only([`shop`], true))
    expect(await seen(app, both, UserRole.OPERATOR, g2)).toEqual(only([`site`], false))
  })
})

Deno.test(`a group token gets another group's run as a missing id and another group's project as an empty result`, async () => {
  await withWorld(async ({ app, both, g1 }) => {
    const as = <T extends keyof Answers>(name: T, args: Record<string, unknown>) =>
      asPerson(app, both, UserRole.OPERATOR, name, args, g1)
    expect((await as(`get_run`, { id: runId(`site`) })).run).toBe(null)
    expect((await as(`get_run`, { id: runId(`shop`) })).run?.id).toBe(runId(`shop`))
    expect((await as(`list_runs`, { project: `site` })).runs).toEqual([])
    expect(await as(`queue`, { project: `site` })).toEqual({ counts: {}, open: [], total: 0 })
    expect(await as(`needs_me`, { project: `site` }))
      .toEqual({ rows: [], checkedAt: null, failures: [], signIns: [], heldGroups: [] })
  })
})

Deno.test(`an administrator's group token sees no project of no group in any tool`, async () => {
  await withWorld(async ({ app, admin, g1 }) => {
    expect(await seen(app, admin, UserRole.ADMIN, g1)).toEqual(only([`shop`], true))
    const get = async (id: string) =>
      (await asPerson(app, admin, UserRole.ADMIN, `get_run`, { id }, g1)).run?.id ?? null
    expect(await get(runId(`notes`))).toBe(null)
    expect(await get(runId(`gone`))).toBe(null)
    expect(await get(NOTES_OWN)).toBe(NOTES_OWN)
  })
})

Deno.test(`a token of a group its owner is not in sees nothing, an administrator's too`, async () => {
  await withWorld(async ({ app, admin, operator, g2 }) => {
    expect(await seen(app, operator, UserRole.OPERATOR, g2)).toEqual(only([], false))
    expect(await seen(app, admin, UserRole.ADMIN, g2)).toEqual(only([], false))
  })
})

Deno.test(`a token of a deleted group sees nothing, though its owner is still a member`, async () => {
  await withWorld(async ({ app, both, deleted }) => {
    expect(await seen(app, both, UserRole.OPERATOR, deleted)).toEqual(only([], false))
  })
})

Deno.test(`a group token whose owner's account is gone sees nothing`, async () => {
  await withWorld(async ({ app, both, g1 }) => {
    expect(await seen(app, both, null, g1)).toEqual(only([], false))
  })
})

/** A text that names another group's issue and pull request, and what an operator of G1 reads. */
const LEAK = `after acme/site#6, https://github.com/acme/site/pull/7`
const CUT = `after another group's issue, another group's issue`
const SITE_PR = `https://github.com/acme/site/pull/7`

/**
 * What each viewer of `shop`'s rows reads: an operator of G1 the cut ones, and an administrator in
 * both groups, who sees every project, the rows as written.
 */
async function viewers({ sql, operator, admin }: World) {
  await joinEngineGroup(sql, admin, await otherGroup(sql))
  return [
    { id: operator, role: UserRole.OPERATOR, text: CUT, all: false },
    { id: admin, role: UserRole.ADMIN, text: LEAK, all: true },
  ]
}

/** Fails when `answer` still names the other group's repository or its issue's title. */
function namesNoSite(answer: unknown): void {
  const json = JSON.stringify(answer)
  for (const secret of [`site#6`, `acme/site`, `Client invoices`]) {
    expect(json).not.toContain(secret)
  }
}

Deno.test(`queue hides another group's issues in every field of an item`, async () => {
  await withWorld(async (world) => {
    const { sql, app } = world
    const run = uuidV7()
    const shopPr = `https://github.com/acme/shop/pull/8`
    await insertRun(sql, { ...RUN, id: run, issue: `acme/shop#1`, account: `own` })
    await sql`UPDATE runs SET result = ${sql.json({ prs: [SITE_PR, shopPr] })} WHERE id = ${run}`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', FALSE, ${NOW})`
    const item = (n: number, status: QueueStatus, source: string, text: string | null) =>
      sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
          skip_reason, waits_on, run_id, planned_at, updated_at)
        VALUES (${uuidV7()}, ${`acme/shop#${n}`}, 'shop', ${`Fix ${LEAK}`}, ${source}, ${n},
          ${status}, ${text}, ${text},
          ${n === 1 ? [`acme/site#6`, `acme/shop#4`] : []}::text[], ${n === 1 ? run : null},
          ${NOW}, ${NOW})`
    await item(1, QueueStatus.Blocked, `unblock:acme/site#6`, LEAK)
    await item(2, QueueStatus.Queued, `milestone:${LEAK}`, null)
    await item(3, QueueStatus.Queued, `unblock:acme/shop#4`, null)
    await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at, title)
      VALUES ('acme/shop#1', 'acme/site#6', 'blocked_by', TRUE, ${NOW}, 'Client invoices'),
        ('acme/shop#1', 'acme/shop#4', 'blocked_by', TRUE, ${NOW}, ${LEAK})`

    for (const { id, role, text, all } of await viewers(world)) {
      const row = (n: number, status: string, source: string) => ({
        issue: `acme/shop#${n}`,
        title: `Fix ${text}`,
        status,
        source,
        reason: null as string | null,
        skipped: null as string | null,
        attempts: 0,
        prs: [] as string[],
        waitsOn: [] as string[],
        blockers: [] as { issue: string; title: string | null }[],
      })
      const answer = await asPerson(app, id, role, `queue`, { project: `shop` })
      expect(answer.open).toEqual([
        {
          ...row(1, `blocked`, all ? `unblock:acme/site#6` : ``),
          reason: text,
          skipped: text,
          prs: all ? [SITE_PR, shopPr] : [shopPr],
          waitsOn: all ? [`acme/site#6`, `acme/shop#4`] : [`acme/shop#4`],
          blockers: [
            { issue: `acme/shop#4`, title: text },
            ...all ? [{ issue: `acme/site#6`, title: `Client invoices` }] : [],
          ],
        },
        row(2, `queued`, `milestone:${text}`),
        row(3, `queued`, `unblock:acme/shop#4`),
      ])
      expect({ counts: answer.counts, total: answer.total })
        .toEqual({ counts: { blocked: 1, queued: 2 }, total: 3 })
      if (!all) namesNoSite(answer)
    }
  })
})

Deno.test(`needs_me hides another group's issues in every field of a row`, async () => {
  await withWorld(async (world) => {
    const { sql, app } = world
    const shopPr = `https://github.com/acme/shop/pull/8`
    const decision = uuidV7()
    const [{ id: action }] = await sql<{ id: string }[]>`
      UPDATE engine_asks SET question = ${`Rotate ${LEAK}`}, context = ${LEAK}, url = ${shopPr},
        issue = 'acme/shop#1'
      WHERE project = 'shop' RETURNING id`
    await sql`INSERT INTO engine_asks (id, project, issue, run_id, source, kind, question, options, context,
        url, created_at)
      VALUES (${decision}, 'shop', 'acme/site#6', ${
      runId(`shop`)
    }, 'session', 'decision', ${`Ship ${LEAK}`},
        ${sql.json([{ label: `Merge ${LEAK}`, detail: LEAK }])}, ${LEAK}, ${SITE_PR},
        '2026-11-12T01:00:00Z')`
    await sql`UPDATE engine_queue SET title = ${`Fix ${LEAK}`}, reason = ${LEAK}
      WHERE issue = 'acme/shop#1'`

    for (const { id, role, text, all } of await viewers(world)) {
      const answer = await asPerson(app, id, role, `needs_me`, { project: `shop` })
      expect(answer).toEqual({
        rows: [
          {
            project: `shop`,
            kind: `action`,
            title: `Rotate ${text}`,
            url: shopPr,
            issue: `acme/shop#1`,
            runId: null,
            reason: text,
            since: `2026-11-12T00:00:00.000Z`,
            ask: { id: action, options: [], context: `` },
          },
          {
            project: `shop`,
            kind: `decision`,
            title: `Ship ${text}`,
            url: all ? SITE_PR : null,
            issue: all ? `acme/site#6` : null,
            runId: runId(`shop`),
            reason: ``,
            since: `2026-11-12T01:00:00.000Z`,
            ask: {
              id: decision,
              options: [{ label: `Merge ${text}`, detail: text }],
              context: text,
            },
          },
          {
            project: `shop`,
            kind: `blocked`,
            title: `Fix ${text}`,
            url: null,
            issue: `acme/shop#1`,
            runId: null,
            reason: text,
            since: `2026-11-13T00:00:00.000Z`,
            ask: null,
          },
        ],
        checkedAt: `2026-11-13T09:00:00.000Z`,
        failures: [{ repo: `acme/shop`, at: `2026-11-13T09:00:00.000Z`, error: `HTTP 502` }],
        signIns: [],
        heldGroups: [],
      })
      if (!all) namesNoSite(answer)
    }
  })
})

Deno.test(`a group token reads another group's issue as hidden, though its owner is in both`, async () => {
  await withWorld(async ({ sql, app, both, g1 }) => {
    await sql`UPDATE engine_runs SET name = ${LEAK} WHERE id = ${runId(`shop`)}`
    const run = async (groupId: string | null) =>
      (await asPerson(app, both, UserRole.OPERATOR, `get_run`, { id: runId(`shop`) }, groupId)).run
    expect(await run(g1)).toMatchObject({ name: CUT })
    expect(await run(null)).toMatchObject({ name: LEAK })
  })
})

/** A run's result that names {@link LEAK} in every text, with `prs`. */
const leakingResult = (prs: string[]) => ({
  summary: LEAK,
  needs_owner: LEAK,
  prs,
  decision: {
    question: `Ship ${LEAK}`,
    options: [{ label: `Merge ${LEAK}`, detail: LEAK }],
    context: LEAK,
  },
})

/** {@link leakingResult} as `get_run` answers it to a viewer who reads `text` for {@link LEAK}. */
const readResult = (text: string, prs: string[]) => ({
  summary: text,
  needsOwner: text,
  prs,
  decision: {
    question: `Ship ${text}`,
    options: [{ label: `Merge ${text}`, detail: text }],
    context: text,
  },
})

Deno.test(`list_runs hides another group's issues in a run's name and title, never its own`, async () => {
  await withWorld(async (world) => {
    const { sql, app } = world
    await sql`UPDATE engine_runs SET name = ${`run ${LEAK}`} WHERE id = ${runId(`shop`)}`
    await sql`UPDATE engine_queue SET title = ${`Fix ${LEAK}`} WHERE issue = 'acme/shop#1'`
    await sql`UPDATE runs SET name = ${`acme/notes#9 ${LEAK}`} WHERE id = ${NOTES_OWN}`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, 'acme/notes#9', 'notes', ${`acme/notes#9 ${LEAK}`}, 'p1', 0,
        ${QueueStatus.Queued}, ${NOW}, ${NOW})`

    for (const { id, role, text, all } of await viewers(world)) {
      const { runs } = await asPerson(app, id, role, `list_runs`)
      const mine = runs.filter((run) => [runId(`shop`), NOTES_OWN].includes(run.id))
      expect(mine).toEqual([
        {
          id: runId(`shop`),
          name: `run ${text}`,
          project: `shop`,
          mode: 2,
          issue: `acme/shop#1`,
          title: `Fix ${text}`,
          status: `done`,
          startedAt: `2026-11-13T09:20:00.000Z`,
          endedAt: null,
          costMicros: 1_000_000,
        },
        {
          id: NOTES_OWN,
          name: `acme/notes#9 ${text}`,
          project: `notes`,
          mode: RUN.mode,
          issue: `acme/notes#9`,
          title: `acme/notes#9 ${text}`,
          status: `running`,
          startedAt: `2026-11-13T09:00:00.000Z`,
          endedAt: null,
          costMicros: 0,
        },
      ])
      if (!all) namesNoSite(mine)
    }
  })
})

Deno.test(`get_run hides another group's issues in every field of an old-engine run`, async () => {
  await withWorld(async (world) => {
    const { sql, app } = world
    const shopPr = `https://github.com/acme/shop/pull/8`
    await sql`UPDATE engine_runs SET name = ${`run ${LEAK}`}, model = ${LEAK},
        result = ${sql.json(leakingResult([SITE_PR, shopPr]))}
      WHERE id = ${runId(`shop`)}`
    await sql`UPDATE engine_queue SET title = ${`Fix ${LEAK}`} WHERE issue = 'acme/shop#1'`
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
      VALUES (1, ${runId(`shop`)}, ${NOW}, 'note', ${LEAK})`

    for (const { id, role, text, all } of await viewers(world)) {
      const answer = await asPerson(app, id, role, `get_run`, { id: runId(`shop`) })
      expect(answer.run).toEqual({
        id: runId(`shop`),
        name: `run ${text}`,
        project: `shop`,
        mode: 2,
        issue: `acme/shop#1`,
        title: `Fix ${text}`,
        status: `done`,
        startedAt: `2026-11-13T09:20:00.000Z`,
        endedAt: null,
        costMicros: 1_000_000,
        model: text,
        parent: null,
        turns: null,
        result: readResult(text, all ? [SITE_PR, shopPr] : [shopPr]),
        events: [{ at: NOW.toISOString(), kind: `note`, detail: text }],
      })
      if (!all) namesNoSite(answer)
    }
  })
})

Deno.test(`get_run hides another group's issues in a new-engine run of a project of no group, never its own`, async () => {
  await withWorld(async (world) => {
    const { sql, app } = world
    const notesPr = `https://github.com/acme/notes/pull/3`
    await sql`UPDATE runs SET name = ${`acme/notes#9 ${LEAK}`}, model = ${LEAK},
        result = ${sql.json(leakingResult([SITE_PR, notesPr]))}
      WHERE id = ${NOTES_OWN}`
    await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${uuidV7()}, ${NOTES_OWN}, ${NOW}, ${RunEventKind.Note}, ${`acme/notes#9 ${LEAK}`})`

    for (const { id, role, text, all } of await viewers(world)) {
      const answer = await asPerson(app, id, role, `get_run`, { id: NOTES_OWN })
      expect(answer.run).toEqual({
        id: NOTES_OWN,
        name: `acme/notes#9 ${text}`,
        project: `notes`,
        mode: RUN.mode,
        issue: `acme/notes#9`,
        title: null,
        status: `running`,
        startedAt: `2026-11-13T09:00:00.000Z`,
        endedAt: null,
        costMicros: 0,
        model: text,
        parent: null,
        turns: null,
        result: readResult(text, all ? [SITE_PR, notesPr] : [notesPr]),
        events: [{ at: NOW.toISOString(), kind: `note`, detail: `acme/notes#9 ${text}` }],
      })
      if (!all) namesNoSite(answer)
    }
  })
})

/** The runs whose expired sign-in holds `own` (G1) and `client` (G2). */
const OWN_HOLD = `01a1ce00-0000-7000-8000-00000000000a`
const CLIENT_HOLD = `01a1ce00-0000-7000-8000-00000000000b`

/**
 * {@link withWorld} with a live sign-in hold on `own` and `client`, a daily limit of $1 that both
 * groups have reached, and `admin` in both groups.
 */
async function withStops(body: (world: World) => Promise<void>): Promise<void> {
  await withWorld(async (world) => {
    const { sql, admin } = world
    const until = new Date(NOW.getTime() + 3_600_000)
    for (const [id, account] of [[OWN_HOLD, `own`], [CLIENT_HOLD, `client`]]) {
      await insertRun(sql, { ...RUN, id, account, name: `Kit of ${account}` })
      await sql`UPDATE runs SET status = ${RunStatus.Limited}, ended_at = ${NOW} WHERE id = ${id}`
      await sql`INSERT INTO engine_account_holds (account, until, run_id, sign_in)
        VALUES (${account}, ${until}, ${id}, true)`
    }
    await sql`UPDATE group_daily_limits SET usd = 1`
    await joinEngineGroup(sql, admin, await otherGroup(sql))
    await body(world)
  })
}

const OWN_SIGN_IN = { id: OWN_HOLD, account: `own`, name: `Kit of own` }
const CLIENT_SIGN_IN = { id: CLIENT_HOLD, account: `client`, name: `Kit of client` }

/** The sign-ins and held groups `needs_me` answers person `userId` of `role`. */
async function stops(
  app: postgres.Sql,
  userId: number,
  role: UserRole,
  args: Record<string, unknown> = {},
) {
  const { signIns, heldGroups } = await asPerson(app, userId, role, `needs_me`, args)
  return { signIns, heldGroups }
}

/** Both groups as held groups, G2 first by name. */
async function held(sql: postgres.Sql) {
  return {
    client: { id: await otherGroup(sql), name: `Client`, limitUsd: 1, todayMicros: 2_000_000 },
    engine: { id: await engineGroup(sql), name: `Engine tests`, limitUsd: 1, todayMicros: 1e6 },
  }
}

Deno.test(`needs_me names the expired sign-ins and held groups of the groups its viewer sees, as Now does (#2248)`, async () => {
  await withStops(async ({ sql, app, operator, loner, admin, lonerAdmin }) => {
    const { client, engine } = await held(sql)
    const none = { signIns: [], heldGroups: [] }
    for (
      const [id, role, expected] of [
        [operator, UserRole.OPERATOR, { signIns: [OWN_SIGN_IN], heldGroups: [engine] }],
        [admin, UserRole.ADMIN, {
          signIns: [CLIENT_SIGN_IN, OWN_SIGN_IN],
          heldGroups: [client, engine],
        }],
        [loner, UserRole.OPERATOR, none],
        [lonerAdmin, UserRole.ADMIN, none],
      ] as const
    ) {
      expect(await stops(app, id, role)).toEqual(expected)
      const now = await viewerOverview(
        app,
        (rows, groups) => readEngineOverview(app, NOW, rows, groups),
        { id, role },
        NOW,
      )
      expect({ signIns: now?.signIns ?? [], heldGroups: now?.banner?.held }).toEqual(expected)
    }
  })
})

Deno.test(`needs_me with a project names only the account and group that project runs on (#2248)`, async () => {
  await withStops(async ({ sql, app, operator, admin }) => {
    const { client, engine } = await held(sql)
    const of = (project: string) => stops(app, admin, UserRole.ADMIN, { project })
    expect(await of(`shop`)).toEqual({ signIns: [OWN_SIGN_IN], heldGroups: [engine] })
    expect(await of(`site`)).toEqual({ signIns: [CLIENT_SIGN_IN], heldGroups: [client] })
    const none = { signIns: [], heldGroups: [] }
    expect(await of(`notes`)).toEqual(none)
    expect(await of(`nothing`)).toEqual(none)
    expect(await stops(app, operator, UserRole.OPERATOR, { project: `site` })).toEqual(none)
  })
})

Deno.test(`needs_me hides a visible account's sign-in when its run is another group's (#2248)`, async () => {
  await withStops(async ({ sql, app, operator }) => {
    const signIns = async () => (await stops(app, operator, UserRole.OPERATOR)).signIns
    expect(await signIns()).toEqual([OWN_SIGN_IN])
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/site' WHERE id = ${OWN_HOLD}`
    expect(await signIns()).toEqual([])
  })
})

Deno.test(`needs_me leaves out an ended sign-in hold, a hold that asks no sign-in and a group below its limit (#2248)`, async () => {
  await withStops(async ({ sql, app, admin }) => {
    const { engine } = await held(sql)
    await sql`UPDATE engine_account_holds SET until = ${NOW} WHERE account = 'own'`
    await sql`UPDATE engine_account_holds SET sign_in = false WHERE account = 'client'`
    await sql`UPDATE group_daily_limits SET usd = 1000
      WHERE group_id = ${await otherGroup(sql)}`
    expect(await stops(app, admin, UserRole.ADMIN)).toEqual({ signIns: [], heldGroups: [engine] })
  })
})
