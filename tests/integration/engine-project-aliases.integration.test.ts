import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { PROJECT_LIVE_SET_EVENT, RunMode } from "@domain/engine"
import { answerRow, undoAnswer } from "@server/engine-asks/+lib.ts"
import { GroupRole } from "@domain/groups"
import { UserRole } from "@domain/identity"
import { QueueStatus } from "@server/engine-queue/+lib.ts"
import { insertRun, RunStatus } from "@server/engine-runs/+lib.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { readProjectAliases } from "@server/engine-overview/project-aliases.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readQueue } from "@server/engine-overview/queue.ts"
import {
  readAdminOverview,
  readEngineProject,
  scopedPage,
} from "@server/engine-overview/read-overview.ts"
import { tokenReader } from "@server/engine-overview/tools.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import { readProjectGroups } from "@server/engine-settings/+lib.ts"
import { accountInGroup, engineGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

const NOW = new Date(`2026-12-30T12:00:00Z`)

Deno.test(`project rename history unifies reads, spend, list, priorities, and relations`, async () => {
  await withSchema(async (sql, app) => {
    const groupA = await engineGroup(sql)
    await accountInGroup(sql, `acct-a`, groupA)
    await onAccount(sql, `ringmaster`, `acct-a`)
    const groupB = await otherGroup(sql)

    await sql`INSERT INTO projects_added (name, repo) VALUES
      ('ringmaster', 'acme/ringmaster'),
      ('ringmaster-prototype', 'acme/ringmaster-prototype'),
      ('ledger', 'acme/ledger'),
      ('wallet', 'acme/wallet')`

    await sql`INSERT INTO queue_projects (project, shadow, repo_id, repo_name, updated_at) VALUES
      ('ringmaster', FALSE, 1449783249, 'acme/issuemill', ${NOW}),
      ('ringmaster-next', TRUE, 1449783249, 'acme/issuemill', ${NOW}),
      ('ringmaster-prototype', TRUE, 1449464653, 'acme/ringmaster-prototype', ${NOW}),
      ('ledger', FALSE, 965065702, 'acme/wallet', ${NOW}),
      ('wallet', FALSE, 965065702, 'acme/wallet', ${NOW})`

    await sql`INSERT INTO project_lead_limits (project, max_leads) VALUES
      ('ringmaster', 3),
      ('ringmaster-next', 7)`

    const runOld = uuidV7()
    const runNew = uuidV7()
    const runProto = uuidV7()
    const started = new Date(`2026-12-29T10:00:00Z`)
    const ended = new Date(`2026-12-29T10:15:00Z`)

    // Old engine run under ringmaster-next, new engine run under issuemill, and prototype run.
    await sql`INSERT INTO engine_runs (
      id, name, mode, model, effort, cwd, deadline_sec, budget_micros, max_turns, allow,
      project, issue, started_at, ended_at, status, cost_micros
    ) VALUES (
      ${runOld}, 'old-run', ${RunMode.Lead}, 'sonnet', 'medium', '/home/u/sync/code/ringmaster-next',
      600, 1000000, 10, '[]'::jsonb,
      'ringmaster-next', 'acme/ringmaster-next#1', ${started}, ${ended}, 'done', 1000000
    ), (
      ${runProto}, 'proto-run', ${RunMode.Lead}, 'sonnet', 'medium', '/home/u/sync/code/ringmaster-prototype',
      600, 1000000, 10, '[]'::jsonb,
      'ringmaster-prototype', 'acme/ringmaster-prototype#9', ${started}, ${ended}, 'done', 500000
    )`

    await insertRun(sql, {
      ...RUN,
      id: runNew,
      name: `new-run`,
      mode: RunMode.Lead,
      model: `sonnet`,
      account: `acct-a`,
      cwd: `/home/u/sync/code/issuemill`,
      issue: `acme/issuemill#42`,
      status: RunStatus.Done,
      startedAt: new Date(`2026-12-29T11:00:00Z`),
      endedAt: new Date(`2026-12-29T11:20:00Z`),
      costMicros: 2000000,
    })

    // Sessions and API call bins for spend (each charge counts once across names).
    await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project, started_at) VALUES
      ('s-old', ${runOld}, FALSE, '-home-u-sync-code-ringmaster-next', ${started}),
      ('s-cur', ${runNew}, FALSE, '-home-u-sync-code-issuemill', ${new Date(
      `2026-12-29T11:00:00Z`,
    )}),
      ('s-proto', ${runProto}, FALSE, '-home-u-sync-code-ringmaster-prototype', ${started})`

    await sql`INSERT INTO engine_api_call_bins (session_id, bin, calls, micros) VALUES
      ('s-old', ${started}, 1, 111),
      ('s-cur', ${new Date(`2026-12-29T11:00:00Z`)}, 1, 222),
      ('s-proto', ${started}, 1, 333)`

    // Queue items under ringmaster using the current repo name acme/issuemill.
    await sql`INSERT INTO queue_items (
      id, project, issue, title, status, source, rank, planned_at, updated_at
    ) VALUES (
      ${uuidV7()}, 'ringmaster', 'acme/issuemill#42', 'Main task', ${QueueStatus.Queued}, 'p1', 1,
      ${NOW}, ${NOW}
    )`

    // Relations: two open blockers (one stored under old repo prefix) and one closed blocker.
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at) VALUES
      ('acme/issuemill#42', 'acme/issuemill#10', 'blocked_by', TRUE, 'Open blocker', ${NOW}),
      ('acme/ringmaster#42', 'acme/issuemill#11', 'blocked_by', TRUE, 'Old-prefix open blocker', ${NOW}),
      ('acme/issuemill#42', 'acme/issuemill#12', 'blocked_by', FALSE, 'Closed blocker', ${NOW})`

    const aliases = await readProjectAliases(app)
    expect(aliases.ownerOf(`issuemill`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`ringmaster-next`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`ringmaster-prototype`)).toBe(`ringmaster-prototype`)
    expect(aliases.ownerOf(`ledger`)).toBe(`ledger`)
    expect(aliases.ownerOf(`wallet`)).toBe(`wallet`)
    expect(aliases.repoOf(`ringmaster-prototype`)).toBe(`acme/ringmaster-prototype`)

    // Project names list one owner and keep prototype + ambiguous ledger/wallet separate.
    const names = await readProjectNames(app, aliases)
    expect(names).toEqual([`ringmaster`, `ringmaster-prototype`, `ledger`, `wallet`])

    // Project list & priorities expose one owner with existing settings and verified displayName.
    const list = await readProjectList(app, NOW)
    const listNames = list.projects.map((p) => p.name)
    expect(listNames).toEqual([`ringmaster`, `ringmaster-prototype`, `ledger`, `wallet`])
    const rm = list.projects.find((p) => p.name === `ringmaster`)!
    expect(rm.displayName).toBe(`issuemill`)
    expect(rm.leadLimit).toBe(3)
    expect(rm.queued).toBe(1)
    expect(rm.spend7Micros).toBe(333)
    expect(list.priorities!.order).toEqual([
      `ringmaster`,
      `ringmaster-prototype`,
    ])
    const proto = list.projects.find((p) => p.name === `ringmaster-prototype`)!
    expect(proto.spend7Micros).toBe(333)

    // Both old names and current URL reach the same project history within its group.
    const byOwner = await readEngineProject(app, NOW, `ringmaster`)
    const byOld = await readEngineProject(app, NOW, `ringmaster-next`)
    const byCurrent = await readEngineProject(app, NOW, `issuemill`)
    expect(byOwner).not.toBeNull()
    expect(byOld).toEqual(byOwner)
    expect(byCurrent).toEqual(byOwner)
    expect(byOwner!.project).toBe(`ringmaster`)
    expect(byOwner!.displayName).toBe(`issuemill`)
    expect(byOwner!.repo).toBe(`acme/issuemill`)
    expect(byOwner!.spend7Micros).toBe(333)
    expect(byOwner!.runs!.map((r) => r.id)).toEqual([runNew, runOld])

    // Relations on /projects/issuemill show every open blocker and leave closed ones out.
    const mainItem = byCurrent!.queue!.open.find((i) => i.issue === `acme/issuemill#42`)!
    expect(mainItem.blockers).toEqual([
      { issue: `acme/issuemill#10`, title: `Open blocker` },
      { issue: `acme/issuemill#11`, title: `Old-prefix open blocker` },
    ])

    // Cross-group isolation: group B cannot reach /projects/issuemill or /projects/ringmaster-next.
    const scopeB = { groups: new Set([groupB]), unassigned: false }
    expect(await readEngineProject(app, NOW, `issuemill`, scopeB)).toBeNull()
    expect(await readEngineProject(app, NOW, `ringmaster-next`, scopeB)).toBeNull()
    expect(
      scopedPage(byOwner, scopeB, await readProjectGroups(app), names, aliases.ownerOf),
    ).toBeNull()

    // Group A sees its project via scopedPage.
    const scopeA = { groups: new Set([groupA]), unassigned: false }
    expect(
      scopedPage(byOwner, scopeA, await readProjectGroups(app), names, aliases.ownerOf)?.project,
    ).toBe(`ringmaster`)

    // Admin overview counts each run and charge once.
    const admin = await readAdminOverview(app, NOW)
    expect(admin.acrossProjects!.spend.find((r) => r.project === `ringmaster`)!.micros).toBe(333)
    expect(admin.acrossProjects!.spend.find((r) => r.project === `ringmaster-prototype`)!.micros)
      .toBe(333)
    expect(admin.runs.map((r) => r.id)).toEqual([runNew, runProto, runOld])
  })
})

Deno.test(`all-shadow shared repo_id uses PROJECT_LIVE_SET_EVENT tie-breaker`, async () => {
  await withSchema(async (sql, app) => {
    await sql`INSERT INTO queue_projects (project, shadow, repo_id, repo_name, updated_at) VALUES
      ('alpha', TRUE, 777, 'acme/alpha-renamed', ${NOW}),
      ('beta', TRUE, 777, 'acme/alpha-renamed', ${NOW})`

    const unresolved = await readProjectAliases(app)
    expect(unresolved.ownerOf(`alpha`)).toBe(`alpha`)
    expect(unresolved.ownerOf(`beta`)).toBe(`beta`)
    expect(unresolved.ownerOf(`alpha-renamed`)).toBe(`alpha-renamed`)

    await sql`INSERT INTO audit_events (event_kind, entity_type, details) VALUES
      (${PROJECT_LIVE_SET_EVENT}, 'project', '{"project":"beta","old":"true","new":"false"}'::jsonb)`

    const resolved = await readProjectAliases(app)
    expect(resolved.ownerOf(`alpha`)).toBe(`beta`)
    expect(resolved.ownerOf(`beta`)).toBe(`beta`)
    expect(resolved.ownerOf(`alpha-renamed`)).toBe(`beta`)
    expect(resolved.displayNameOf(`beta`)).toBe(`alpha-renamed`)
  })
})

Deno.test(`answerRow redacts decision option labels naming a renamed project alias`, async () => {
  await withSchema(async (sql, app) => {
    const groupA = await engineGroup(sql)
    await accountInGroup(sql, `acct-a`, groupA)
    await onAccount(sql, `shop`, `acct-a`)
    const groupB = await otherGroup(sql)
    await accountInGroup(sql, `acct-b`, groupB)
    await onAccount(sql, `site`, `acct-b`)

    await sql`INSERT INTO queue_projects (project, shadow, repo_id, repo_name, updated_at) VALUES
      ('shop', FALSE, 1001, 'acme/shop', ${NOW}),
      ('site', FALSE, 1002, 'acme/site-next', ${NOW})`

    const [{ id: userId }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`

    const askId = uuidV7()
    const options = [{ label: `Close site-next#42`, detail: `` }]
    await sql`INSERT INTO asks (id, project, issue, source, kind, question, options, created_at)
      VALUES (${askId}, 'shop', 'acme/shop#1', 'github:acme/shop#1', 'decision',
        'Pick one', ${sql.json(options)}, ${NOW})`

    const scopeA = { groups: new Set([groupA]), unassigned: false }
    const result = await answerRow(
      app,
      { askId, option: 0 },
      { userId, requestId: null },
      scopeA,
    )
    expect(result.outcome).toBe(`answered`)
    if (result.outcome === `answered`) {
      expect(result.answer.option).toBe(`Close another group's issue`)
    }
  })
})

Deno.test(`answerRow authorizes blocked queue_items of a renamed repo by its canonical owner`, async () => {
  await withSchema(async (sql, app) => {
    const groupA = await engineGroup(sql)
    await accountInGroup(sql, `acct-a`, groupA)
    await onAccount(sql, `ringmaster`, `acct-a`)
    const groupB = await otherGroup(sql)

    await sql`INSERT INTO queue_projects (project, shadow, repo_id, repo_name, updated_at) VALUES
      ('ringmaster', FALSE, 1449783249, 'acme/issuemill', ${NOW}),
      ('ringmaster-next', TRUE, 1449783249, 'acme/issuemill', ${NOW})`

    await sql`INSERT INTO queue_items (
      id, project, issue, title, status, source, rank, blocked_at, planned_at, updated_at
    ) VALUES (
      ${uuidV7()}, 'ringmaster', 'acme/issuemill#42', 'Blocked task', ${QueueStatus.Blocked}, 'p1',
      1, ${NOW}, ${NOW}, ${NOW}
    )`

    const [{ id: userId }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`

    const input = { issue: `acme/issuemill#42`, since: NOW.toISOString() }
    const actor = { userId, requestId: null }
    const scopeBAdmin = { groups: new Set([groupB]), unassigned: true }
    const scopeA = { groups: new Set([groupA]), unassigned: false }

    expect(await answerRow(app, input, actor, scopeBAdmin)).toEqual({ outcome: `not_waiting` })
    expect((await answerRow(app, input, actor, scopeA)).outcome).toBe(`answered`)
  })
})

Deno.test(`undoAnswer authorizes an engine_asks answer under a shadow alias by its canonical owner`, async () => {
  await withSchema(async (sql, app) => {
    const groupA = await engineGroup(sql)
    await accountInGroup(sql, `acct-a`, groupA)
    await onAccount(sql, `ringmaster`, `acct-a`)
    const groupB = await otherGroup(sql)

    await sql`INSERT INTO queue_projects (project, shadow, repo_id, repo_name, updated_at) VALUES
      ('ringmaster', FALSE, 1449783249, 'acme/issuemill', ${NOW}),
      ('ringmaster-next', TRUE, 1449783249, 'acme/issuemill', ${NOW})`

    const [{ id: userId }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`

    const askId = uuidV7()
    const runId = uuidV7()
    const answerId = uuidV7()
    await sql`INSERT INTO engine_asks (
      id, project, issue, run_id, source, kind, question, created_at
    ) VALUES (
      ${askId}, 'ringmaster-next', 'acme/ringmaster-next#7', ${runId}, ${`run:${runId}`},
      'action', 'Check deploy', ${NOW}
    )`
    await sql`INSERT INTO ask_answers (id, ask_id, kind, answered_by, answered_at)
      VALUES (${answerId}, ${askId}, 'done', ${userId}, ${NOW})`

    const actor = { userId, requestId: null }
    const scopeBAdmin = { groups: new Set([groupB]), unassigned: true }
    const scopeA = { groups: new Set([groupA]), unassigned: false }

    expect(await undoAnswer(app, answerId, actor, scopeBAdmin)).toBe(`not_found`)
    expect(await undoAnswer(app, answerId, actor, scopeA)).toBe(`undone`)
  })
})

Deno.test(`old-engine run under a shadow alias is hidden from other-group admins and readable by its owner`, async () => {
  await withSchema(async (sql, app) => {
    const groupA = await engineGroup(sql)
    await accountInGroup(sql, `acct-a`, groupA)
    await onAccount(sql, `ringmaster`, `acct-a`)
    const groupB = await otherGroup(sql)

    await sql`INSERT INTO queue_projects (project, shadow, repo_id, repo_name, updated_at) VALUES
      ('ringmaster', FALSE, 1449783249, 'acme/issuemill', ${NOW}),
      ('ringmaster-next', TRUE, 1449783249, 'acme/issuemill', ${NOW})`

    const runOld = uuidV7()
    const started = new Date(`2026-12-29T10:00:00Z`)
    const ended = new Date(`2026-12-29T10:15:00Z`)
    await sql`INSERT INTO engine_runs (
      id, name, mode, model, effort, cwd, deadline_sec, budget_micros, max_turns, allow,
      project, issue, started_at, ended_at, status, cost_micros
    ) VALUES (
      ${runOld}, 'old-run', ${RunMode.Lead}, 'sonnet', 'medium', '/home/u/sync/code/ringmaster-next',
      600, 1000000, 10, '[]'::jsonb,
      'ringmaster-next', 'acme/ringmaster-next#1', ${started}, ${ended}, 'done', 1000000
    )`
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail) VALUES
      (1, ${runOld}, ${started}, 'note', 'confidential group A detail')`

    const [{ id: adminB }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Admin', 'B', ${UserRole.ADMIN} FROM auth_user RETURNING id`
    const [{ id: opA }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Operator', 'A', ${UserRole.OPERATOR} FROM auth_user RETURNING id`
    await sql`INSERT INTO group_members (group_id, user_id, role) VALUES
      (${groupB}, ${adminB}, ${GroupRole.ADMIN}), (${groupA}, ${opA}, ${GroupRole.EDITOR})`

    const readerB = await tokenReader(app, { userId: adminB, groupId: null }, UserRole.ADMIN)
    const readerA = await tokenReader(app, { userId: opA, groupId: null }, UserRole.OPERATOR)
    const scopeBAdmin = { groups: new Set([groupB]), unassigned: true }
    const scopeA = { groups: new Set([groupA]), unassigned: false }

    expect(await readerB.listRuns({ limit: 20 })).toEqual([])
    expect(await readerB.getRun(runOld)).toBeNull()
    expect(await readEngineRun(app, runOld, NOW, scopeBAdmin)).toBeNull()

    expect((await readerA.listRuns({ limit: 20 })).map((r) => r.id)).toEqual([runOld])
    expect((await readerA.getRun(runOld))?.events.map((e) => e.detail)).toContain(
      `confidential group A detail`,
    )
    expect((await readEngineRun(app, runOld, NOW, scopeA))?.events.map((e) => e.detail)).toContain(
      `confidential group A detail`,
    )
  })
})

Deno.test(`readQueue and readProjectList exclude engine_queue rows whose repo resolves to a live owner`, async () => {
  await withSchema(async (sql, app) => {
    const groupA = await engineGroup(sql)
    await accountInGroup(sql, `acct-a`, groupA)
    await onAccount(sql, `ringmaster`, `acct-a`)

    await sql`INSERT INTO queue_projects (project, shadow, repo_id, repo_name, updated_at) VALUES
      ('ringmaster', FALSE, 1449783249, 'acme/issuemill', ${NOW}),
      ('ringmaster-next', TRUE, 1449783249, 'acme/issuemill', ${NOW})`

    await sql`INSERT INTO queue_items (
      id, project, issue, title, status, source, rank, planned_at, updated_at
    ) VALUES (
      ${uuidV7()}, 'ringmaster', 'acme/issuemill#42', 'Live item', ${QueueStatus.Queued}, 'p1', 1,
      ${NOW}, ${NOW}
    )`

    await sql`INSERT INTO engine_queue (
      issue, title, source, rank, status, planned_at, updated_at
    ) VALUES (
      'acme/issuemill#42', 'Stale duplicate', 'p1', 1, 'queued', ${NOW}, ${NOW}
    ), (
      'acme/ringmaster-next#43', 'Stale shadow item', 'p1', 2, 'queued', ${NOW}, ${NOW}
    )`

    const aliases = await readProjectAliases(app)
    const queue = await readQueue(app, null, 50, undefined, aliases)
    expect(queue.counts.queued).toBe(1)
    expect(queue.open).toHaveLength(1)
    expect(queue.open[0].issue).toBe(`acme/issuemill#42`)

    const list = await readProjectList(app, NOW)
    const rm = list.projects.find((p) => p.name === `ringmaster`)!
    expect(rm.queued).toBe(1)
  })
})
