import { expect } from "@std/expect"
import { Hono, type MiddlewareHandler } from "hono"
import type postgres from "postgres"
import { AuthAuditEventType, UserRole } from "@domain/identity"
import { mintApiToken } from "@server/api-tokens/api-tokens.ts"
import { liveUserRole } from "@server/auth/admin-users.ts"
import { tokenReader } from "@server/engine-overview/tools.ts"
import { RUN_EVENTS_MAX } from "@server/engine-overview/read.ts"
import { answerRow, undoAnswer } from "@server/engine-asks/+lib.ts"
import { QUEUE_SHOWN, readQueue } from "@server/engine-overview/queue.ts"
import { QueueStatus } from "@server/engine-queue/+lib.ts"
import { addEvent, insertRun, RunEventKind, RunStatus } from "@server/engine-runs/+lib.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { RunMode } from "@domain/engine"
import { AppDbBase } from "../../apps/api/services/db-base.ts"
import { createApiTokens } from "../../apps/api/services/api-tokens.ts"
import { createMcpRoute } from "../../apps/api/routes/mcp.ts"
import { UNEXPECTED_ERROR_MESSAGE } from "../../apps/api/services/error-response.ts"
import type { APIContext } from "../../apps/api/_types.ts"
import "@server/engine-settings/testing.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { accountInGroup, joinEngineGroup, onAccount } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The MCP server (docs/mcp.md) against a real Postgres with every migration applied, through the
 * real token lookup and the real engine queries: who gets in, and that each tool answers what the
 * old dashboard shows for the same rows. The projects are in the group the token was made for;
 * `mcp-scope.integration.test.ts` covers the other groups. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are
 * missing rather than skipping.
 */

// 03:00 on 2026-11-12 in Asia/Ho_Chi_Minh (UTC+7), still 2026-11-11 in UTC: today is the local
// day. Local midnight was 2026-11-11T17:00:00Z.
const NOW = new Date("2026-11-11T20:00:00.000Z")
const TOKEN_KEY = "integration-test-only-api-token-key-0123456789"
const MCP = "http://app.example.com/api/mcp"

const { withSchema } = migratedSchema({ max: 10, camel: true })

/** A person with a group of their own, which holds every project here, and a token in it. */
async function personWithToken(
  sql: postgres.Sql,
  role: UserRole,
  { expiresAt = null as Date | null, revoked = false } = {},
): Promise<{ userId: number; tokenId: string; secret: string }> {
  const [user] = await sql<{ id: number }[]>`INSERT INTO auth_users DEFAULT VALUES RETURNING id`
  await sql`INSERT INTO users (id, first_name, last_name, role)
    VALUES (${user.id}, 'Op', '', ${role})`
  const groupId = uuidV7()
  await sql`INSERT INTO groups (id, name, owner_user_id) VALUES (${groupId}, 'Home', ${user.id})`
  await joinEngineGroup(sql, user.id, groupId)
  await accountInGroup(sql, "own", groupId)
  for (const project of ["shop", "seed", "mig"]) await onAccount(sql, project, "own")
  const { secret, hash } = await mintApiToken(TOKEN_KEY)
  const tokenId = uuidV7()
  await sql`INSERT INTO api_tokens
      (id, user_id, group_id, name, token_hash, access, expires_at, revoked_at)
    VALUES (${tokenId}, ${user.id}, ${groupId}, 'mcp', ${hash}, 1, ${expiresAt},
      ${revoked ? NOW : null})`
  return { userId: user.id, tokenId, secret }
}

const passThrough: MiddlewareHandler = async (_c, next) => await next()

/** The route as `index.ts` mounts it, with open rate limits and the clock at {@link NOW}. */
function buildApp(sql: postgres.Sql, readTimeoutMs?: number) {
  const tokens = createApiTokens({
    db: new AppDbBase({ sql }),
    key: TOKEN_KEY,
    checkPassword: () => Promise.reject(new Error("not part of this test")),
    countPasswordCheck: () => Promise.reject(new Error("not part of this test")),
    mayAuditRefusal: () => Promise.resolve(true),
    logError: (message, error) => {
      throw new Error(`${message}: ${error}`)
    },
  })
  const app = new Hono<APIContext>().basePath("/api")
  app.use("*", async (c, next) => {
    c.set("requestId", "req-test-1")
    await next()
  })
  app.route(
    "/mcp",
    createMcpRoute({
      authenticate: (c, presented) => tokens.authenticate(c, presented),
      resourceMetadataUrl: "https://app.example.com/.well-known/oauth-protected-resource/api/mcp",
      roleOf: (userId) => liveUserRole(sql, userId),
      auditRefusal: (c, tokenId, reason) => tokens.auditRefusal(c, tokenId, reason),
      limitByIp: passThrough,
      limitByToken: passThrough,
      reader: (token, role) => tokenReader(sql, token, role, () => NOW, readTimeoutMs),
    }),
  )
  let id = 1
  const rpc = (secret: string | null, method: string, params?: unknown) =>
    app.request(MCP, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(secret === null ? {} : { authorization: `Bearer ${secret}` }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: id++, method, params }),
    })
  const tool = async (secret: string, name: string, args: unknown = {}) => {
    const response = await rpc(secret, "tools/call", { name, arguments: args })
    expect(response.status).toBe(200)
    const answer = await response.json()
    if (answer.error) throw new Error(`${name} failed: ${JSON.stringify(answer.error)}`)
    return JSON.parse(answer.result.content[0].text)
  }
  return { rpc, tool }
}

const R1 = "019a0000-0000-7000-8000-000000000001"
const R2 = "019a0000-0000-7000-8000-000000000002"
const R3 = "019a0000-0000-7000-8000-000000000003"
const R4 = "019a0000-0000-7000-8000-000000000004"
const R5 = "019a0000-0000-7000-8000-000000000005"

const DECISION_OPTIONS = [{ label: "Ship it", detail: "Merge as is" }, {
  label: "Wait",
  detail: "",
}]
const QUESTION_OPTIONS = [{ label: "MIT", detail: "" }, { label: "AGPL", detail: "" }]

async function run(
  sql: postgres.Sql,
  id: string,
  project: string,
  startedAt: string,
  status: string,
  costMicros: number | null,
  { issue = null as string | null, result = null as unknown } = {},
) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, cost_micros, result, project)
    VALUES (${id}, ${`run ${id.slice(-1)}`}, 2, 'opus', 'medium',
      ${`/home/u/sync/code/${project}`}, ${issue}, 600, 5000000, 100, '[]'::jsonb,
      ${startedAt}, ${status}, ${costMicros}, ${result === null ? null : sql.json(result as never)},
      ${project})`
}

/**
 * Runs on both sides of local midnight, a queue with two blocked items, and asks that show, hide
 * and cover them, as the old dashboard reads them.
 */
async function seedEngine(sql: postgres.Sql) {
  // 23:59:59.999 on 2026-11-11, local.
  await run(sql, R1, "shop", "2026-11-11T16:59:59.999Z", "done", 1_000_000, {
    issue: "acme/shop#4",
  })
  // 00:00 on 2026-11-12, local: today's first run.
  await run(sql, R2, "shop", "2026-11-11T17:00:00.000Z", "failed", 2_500_000, {
    issue: "acme/shop#1",
    result: {
      summary: "Tests red",
      needs_owner: "Pick a fix",
      prs: ["https://github.com/acme/shop/pull/9"],
      decision: { question: "Which fix?", context: "Two ways", options: DECISION_OPTIONS },
    },
  })
  await run(sql, R5, "seed", "2026-11-12T05:00:00.000Z", "stopped", null)
  // 23:59:59 on 2026-11-12, local: today's last run.
  await run(sql, R3, "seed", "2026-11-12T16:59:59.000Z", "running", 500_000, {
    issue: "spy4x/seed#2",
  })
  // 00:00 on 2026-11-13, local: tomorrow.
  await run(sql, R4, "seed", "2026-11-12T17:00:00.000Z", "done", 9_000_000)

  await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail) VALUES
    (1, ${R2}, '2026-11-11T17:00:00Z', 'start', 'the prompt'),
    (2, ${R2}, '2026-11-11T17:01:00Z', 'tool', 'Bash'),
    (3, ${R2}, '2026-11-11T17:02:00Z', 'note', 'tests red'),
    (4, ${R2}, '2026-11-11T17:03:00Z', 'end', 'failed'),
    (5, ${R1}, '2026-11-11T17:04:00Z', 'note', 'another run')`

  await sql`INSERT INTO engine_queue (issue, title, source, rank, status, reason, attempts, run_id,
      planned_at, updated_at, waits_on) VALUES
    ('acme/shop#1', 'Fix sync', 'plan', 2, 'blocked', NULL, 2, ${R2},
      '2026-11-01T00:00:00Z', '2026-11-11T18:00:00Z', NULL),
    ('spy4x/seed#2', 'Bump libs', 'plan', 1, 'blocked', 'CI red', 2, ${R3},
      '2026-11-01T00:00:00Z', '2026-11-12T02:00:00Z', '["spy4x/seed#1"]'::jsonb),
    ('acme/shop#3', 'Add export', 'plan', 3, 'queued', NULL, 0, NULL,
      '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', NULL),
    ('acme/shop#4', 'Old work', 'plan', 4, 'done', NULL, 1, ${R1},
      '2026-11-01T00:00:00Z', '2026-11-11T17:30:00Z', NULL)`

  const ask = (
    id: string,
    fields: {
      project: string
      issue: string | null
      runId: string | null
      source: string
      kind: string
      question: string
      options: unknown
      context: string
      createdAt: string
      closedAt?: string
    },
  ) =>
    sql`INSERT INTO engine_asks (id, project, issue, run_id, source, kind, question, options,
        context, url, created_at, closed_at)
      VALUES (${id}, ${fields.project}, ${fields.issue}, ${fields.runId}, ${fields.source},
        ${fields.kind}, ${fields.question}, ${sql.json(fields.options as never)}, ${fields.context},
        NULL, ${fields.createdAt}, ${fields.closedAt ?? null})`
  // R2's decision: its queue item is still blocked on R2, so it is open and covers that item.
  await ask("019a0000-0000-7000-8000-0000000000a1", {
    project: "shop",
    issue: "acme/shop#1",
    runId: R2,
    source: R2,
    kind: "decision",
    question: "Which fix?",
    options: DECISION_OPTIONS,
    context: "Two ways",
    createdAt: "2026-11-11T18:30:00Z",
  })
  // R1's decision: its queue item moved on to done, so it is hidden.
  await ask("019a0000-0000-7000-8000-0000000000a2", {
    project: "shop",
    issue: "acme/shop#4",
    runId: R1,
    source: R1,
    kind: "decision",
    question: "Stale?",
    options: DECISION_OPTIONS,
    context: "",
    createdAt: "2026-11-11T17:10:00Z",
  })
  // An action from a session, the oldest open row.
  await ask("019a0000-0000-7000-8000-0000000000a3", {
    project: "seed",
    issue: null,
    runId: null,
    source: "session",
    kind: "action",
    question: "Rotate the key",
    options: [],
    context: "It leaked",
    createdAt: "2026-11-10T00:00:00Z",
  })
  // Closed: hidden.
  await ask("019a0000-0000-7000-8000-0000000000a4", {
    project: "seed",
    issue: null,
    runId: null,
    source: "session",
    kind: "info",
    question: "Done already",
    options: [],
    context: "",
    createdAt: "2026-11-09T00:00:00Z",
    closedAt: "2026-11-09T01:00:00Z",
  })
  // R3's decision without valid options: left out, so it does not cover R3's blocked item.
  await ask("019a0000-0000-7000-8000-0000000000a5", {
    project: "seed",
    issue: "spy4x/seed#2",
    runId: R3,
    source: R3,
    kind: "decision",
    question: "Broken",
    options: [],
    context: "",
    createdAt: "2026-11-12T03:00:00Z",
  })
  // The old engine's GitHub question: frozen since it was switched off, so it is left out.
  await ask("019a0000-0000-7000-8000-0000000000a7", {
    project: "seed",
    issue: "spy4x/seed#7",
    runId: null,
    source: "github:spy4x/seed#7",
    kind: "question",
    question: "Which licence?",
    options: [],
    context: "Asked on the issue",
    createdAt: "2026-11-12T04:00:00Z",
  })
  // The new engine's GitHub question: shown with its parsed options, its context as the reason.
  await sql`INSERT INTO asks (id, project, issue, source, kind, question, options, context, url,
      created_at)
    VALUES ('019a0000-0000-7000-8000-0000000000a6', 'seed', 'spy4x/seed#7',
      'github:question:https://github.com/spy4x/seed/issues/7', 'question', 'Which licence?',
      ${sql.json(QUESTION_OPTIONS)}, 'Pick one.', 'https://github.com/spy4x/seed/issues/7',
      '2026-11-12T04:00:00Z')`
  // The old engine's checks are frozen too: only the new engine's say how fresh GitHub is.
  await sql`INSERT INTO engine_waiting_checks (repo, checked_at, error) VALUES
    ('spy4x/seed', '2026-11-12T10:00:00Z', 'HTTP 500')`
  await sql`INSERT INTO waiting_checks (repo, checked_at, error) VALUES
    ('acme/shop', '2026-11-12T09:00:00Z', 'HTTP 502'),
    ('spy4x/seed', '2026-11-12T09:30:00Z', NULL)`
}

const ACTION_ROW = {
  project: "seed",
  kind: "action",
  title: "Rotate the key",
  url: null,
  issue: null,
  runId: null,
  reason: "It leaked",
  since: "2026-11-10T00:00:00.000Z",
  ask: { id: "019a0000-0000-7000-8000-0000000000a3", options: [], context: "" },
}
const DECISION_ROW = {
  project: "shop",
  kind: "decision",
  title: "Which fix?",
  url: null,
  issue: "acme/shop#1",
  runId: R2,
  reason: "",
  since: "2026-11-11T18:30:00.000Z",
  ask: {
    id: "019a0000-0000-7000-8000-0000000000a1",
    options: DECISION_OPTIONS,
    context: "Two ways",
  },
}
const BLOCKED_ROW = {
  project: "seed",
  kind: "blocked",
  title: "Bump libs",
  url: null,
  issue: "spy4x/seed#2",
  runId: R3,
  reason: "CI red",
  since: "2026-11-12T02:00:00.000Z",
  ask: null,
}
const QUESTION_ROW = {
  project: "seed",
  kind: "question",
  title: "Which licence?",
  url: "https://github.com/spy4x/seed/issues/7",
  issue: "spy4x/seed#7",
  runId: null,
  reason: "Pick one.",
  since: "2026-11-12T04:00:00.000Z",
  ask: { id: "019a0000-0000-7000-8000-0000000000a6", options: QUESTION_OPTIONS, context: "" },
}

Deno.test("refuses a call without a live operator token, and audits revoked, expired and below-operator ones", async () => {
  await withSchema(async (sql) => {
    const { rpc } = buildApp(sql)
    const revoked = await personWithToken(sql, UserRole.OPERATOR, { revoked: true })
    const expired = await personWithToken(sql, UserRole.OPERATOR, {
      expiresAt: new Date(Date.now() - 60_000),
    })
    const viewer = await personWithToken(sql, UserRole.VIEWER)
    const blocked = await personWithToken(sql, UserRole.ADMIN)
    await sql`UPDATE users SET blocked_at = now() WHERE id = ${blocked.userId}`

    const status = async (secret: string | null) => {
      const response = await rpc(secret, "tools/list")
      expect(response.headers.get("www-authenticate")).toContain("Bearer")
      return response.status
    }
    expect(await status(null)).toBe(401)
    expect(await status("tpl_not_a_real_token")).toBe(401)
    expect(await status(`${revoked.secret}x`)).toBe(401)
    expect(await status(revoked.secret)).toBe(401)
    expect(await status(expired.secret)).toBe(401)
    expect(await status(blocked.secret)).toBe(401)
    expect(await status(viewer.secret)).toBe(403)
    expect(await liveUserRole(sql, blocked.userId)).toBeNull()
    expect(await liveUserRole(sql, viewer.userId)).toBe(UserRole.VIEWER)
    await sql`UPDATE users SET deleted_at = now() WHERE id = ${viewer.userId}`
    expect(await liveUserRole(sql, viewer.userId)).toBeNull()

    const audits = await sql<{ userId: number; identifier: string }[]>`
      SELECT user_id, identifier FROM auth_audits
      WHERE event_type = ${AuthAuditEventType.API_TOKEN_REFUSED} ORDER BY id`
    expect(audits.map((row) => [row.userId, row.identifier.match(/reason=(\w+)/)?.[1]])).toEqual([
      [revoked.userId, "revoked"],
      [expired.userId, "expired"],
      [viewer.userId, "scope"],
    ])
  })
})

Deno.test("an operator's token initializes and lists the tools", async () => {
  await withSchema(async (sql) => {
    const { rpc } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.OPERATOR)
    const init = await rpc(secret, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    })
    expect(init.status).toBe(200)
    expect((await init.json()).result.serverInfo).toMatchObject({
      name: "issuemill",
      title: "Issuemill",
    })
    const list = await (await rpc(secret, "tools/list")).json()
    expect(list.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "list_runs",
      "get_run",
      "queue",
      "needs_me",
      "spend",
    ])
  })
})

Deno.test("needs_me answers Now's waiting rows, oldest first, without the old engine's frozen GitHub asks and checks", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    expect(await tool(secret, "needs_me")).toEqual({
      rows: [ACTION_ROW, DECISION_ROW, BLOCKED_ROW, QUESTION_ROW],
      checkedAt: "2026-11-12T09:30:00.000Z",
      failures: [{ repo: "acme/shop", at: "2026-11-12T09:00:00.000Z", error: "HTTP 502" }],
      signIns: [],
      heldGroups: [],
    })
    expect(await tool(secret, "needs_me", { project: "seed" })).toEqual({
      rows: [ACTION_ROW, BLOCKED_ROW, QUESTION_ROW],
      checkedAt: "2026-11-12T09:30:00.000Z",
      failures: [],
      signIns: [],
      heldGroups: [],
    })
  })
})

Deno.test("needs_me leaves out an ask and a blocked item answered on Now, and lists them again after Undo", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    const { tool } = buildApp(sql)
    const { secret, userId } = await personWithToken(sql, UserRole.ADMIN)
    const actor = { userId, requestId: null }
    // An answer to an earlier block of the same item addresses a row that is gone.
    await sql`INSERT INTO ask_answers (id, issue, blocked_since, kind, answered_by)
      VALUES (${uuidV7()}, ${BLOCKED_ROW.issue}, '2026-11-01T00:00:00Z', 'done', ${userId})`
    expect((await tool(secret, "needs_me")).rows).toEqual([
      ACTION_ROW,
      DECISION_ROW,
      BLOCKED_ROW,
      QUESTION_ROW,
    ])

    const action = await answerRow(sql, { askId: ACTION_ROW.ask.id }, actor, null)
    const blocked = await answerRow(
      sql,
      { issue: BLOCKED_ROW.issue, since: BLOCKED_ROW.since },
      actor,
      null,
    )
    if (action.outcome !== "answered" || blocked.outcome !== "answered") {
      throw new Error(`not answered: ${action.outcome}, ${blocked.outcome}`)
    }
    expect((await tool(secret, "needs_me")).rows).toEqual([DECISION_ROW, QUESTION_ROW])

    expect(await undoAnswer(sql, action.answer.id, actor, null)).toBe("undone")
    expect(await undoAnswer(sql, blocked.answer.id, actor, null)).toBe("undone")
    expect((await tool(secret, "needs_me")).rows).toEqual([
      ACTION_ROW,
      DECISION_ROW,
      BLOCKED_ROW,
      QUESTION_ROW,
    ])
  })
})

Deno.test("answers the new engine's GitHub question by one of its options, and lists it again after Undo", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    const { tool } = buildApp(sql)
    const { secret, userId } = await personWithToken(sql, UserRole.ADMIN)
    const actor = { userId, requestId: null }
    const askId = QUESTION_ROW.ask.id
    expect((await answerRow(sql, { askId, option: 2 }, actor, null)).outcome).toBe(
      "option_invalid",
    )
    const answered = await answerRow(sql, { askId, option: 1 }, actor, null)
    if (answered.outcome !== "answered") throw new Error(`not answered: ${answered.outcome}`)
    expect(answered.answer).toMatchObject({ kind: "answer", option: "AGPL", note: null })
    expect((await tool(secret, "needs_me")).rows).not.toContainEqual(QUESTION_ROW)

    expect(await undoAnswer(sql, answered.answer.id, actor, null)).toBe("undone")
    expect((await tool(secret, "needs_me")).rows).toContainEqual(QUESTION_ROW)
  })
})

Deno.test("spend counts runs by local day in Asia/Ho_Chi_Minh, today as the old dashboard counts it", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    // The old dashboard's sum: runs started from local midnight to the next local midnight.
    const [{ spent }] = await sql<{ spent: string }[]>`
      SELECT sum(cost_micros)::text AS spent FROM engine_runs
      WHERE started_at >= '2026-11-11T17:00:00Z' AND started_at < '2026-11-12T17:00:00Z'`
    expect(Number(spent)).toBe(3_000_000)

    expect(await tool(secret, "spend")).toEqual({
      zone: "Asia/Ho_Chi_Minh",
      today: { day: "2026-11-12", micros: 3_000_000 },
      since: "2026-11-12",
      until: "2026-11-12",
      totalMicros: 3_000_000,
      days: [{ day: "2026-11-12", runs: 3, micros: 3_000_000 }],
      projects: [{ project: "shop", runs: 1, micros: 2_500_000 }, {
        project: "seed",
        runs: 2,
        micros: 500_000,
      }],
    })
    expect(await tool(secret, "spend", { since: "2026-11-11", until: "2026-11-13" })).toEqual({
      zone: "Asia/Ho_Chi_Minh",
      today: { day: "2026-11-12", micros: 3_000_000 },
      since: "2026-11-11",
      until: "2026-11-13",
      totalMicros: 13_000_000,
      days: [
        { day: "2026-11-11", runs: 1, micros: 1_000_000 },
        { day: "2026-11-12", runs: 3, micros: 3_000_000 },
        { day: "2026-11-13", runs: 1, micros: 9_000_000 },
      ],
      projects: [{ project: "seed", runs: 3, micros: 9_500_000 }, {
        project: "shop",
        runs: 2,
        micros: 3_500_000,
      }],
    })
  })
})

Deno.test("list_runs answers runs newest first, filtered and limited", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    const ids = async (args: unknown) =>
      (await tool(secret, "list_runs", args)).runs.map((row: { id: string }) => row.id)
    expect(await ids({})).toEqual([R4, R3, R5, R2, R1])
    expect(await ids({ limit: 2 })).toEqual([R4, R3])
    expect(await ids({ project: "shop" })).toEqual([R2, R1])
    expect(await ids({ status: "failed" })).toEqual([R2])
    expect(await ids({ since: "2026-11-11T17:00:00Z", until: "2026-11-12T16:59:59Z" }))
      .toEqual([R5, R2])
    expect((await tool(secret, "list_runs", { project: "shop", limit: 1 })).runs).toEqual([{
      id: R2,
      name: "run 2",
      project: "shop",
      mode: 2,
      issue: "acme/shop#1",
      title: "Fix sync",
      status: "failed",
      startedAt: "2026-11-11T17:00:00.000Z",
      endedAt: null,
      costMicros: 2_500_000,
    }])
  })
})

Deno.test("get_run answers one run with its timeline and parsed result", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    const { run: detail } = await tool(secret, "get_run", { id: R2 })
    expect(detail.result).toEqual({
      summary: "Tests red",
      needsOwner: "Pick a fix",
      prs: ["https://github.com/acme/shop/pull/9"],
      decision: { question: "Which fix?", context: "Two ways", options: DECISION_OPTIONS },
    })
    expect(detail.events).toEqual([
      { at: "2026-11-11T17:02:00.000Z", kind: "note", detail: "tests red" },
      { at: "2026-11-11T17:03:00.000Z", kind: "end", detail: "failed" },
    ])
    expect(await tool(secret, "get_run", { id: uuidV7() })).toEqual({ run: null })
  })
})

Deno.test("get_run answers at most its first 200 timeline events, oldest first", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    // R1 has one seeded note; these 200 more make 201 timeline events.
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
      SELECT 100 + i, ${R1}, '2026-11-11T18:00:00Z'::timestamptz + i * interval '1 second',
        'note', 'note ' || i
      FROM generate_series(1, 200) AS i`
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    const { run: detail } = await tool(secret, "get_run", { id: R1 })
    expect(RUN_EVENTS_MAX).toBe(200)
    expect(detail.events).toHaveLength(RUN_EVENTS_MAX)
    expect(detail.events[0].detail).toBe("another run")
    expect(detail.events.at(-1).detail).toBe("note 199")
  })
})

const N1 = "019a0000-0000-7000-8000-0000000000a1"
const N2 = "019a0000-0000-7000-8000-0000000000a2"

/**
 * Two runs of the new engine beside {@link seedEngine}'s, both on local day 2026-11-12: N1 done on
 * acme/mig#3 with no cost, so its estimate of 500 counts, and N2 running in seed's folder at a
 * cost of 700, above its estimate.
 */
async function seedNewRuns(sql: postgres.Sql) {
  await insertRun(sql, {
    ...RUN,
    id: N1,
    mode: RunMode.Lead,
    issue: "acme/mig#3",
    cwd: "/home/u/sync/code/worktrees/mig/fix/x",
    startedAt: new Date("2026-11-12T10:00:00.000Z"),
  })
  await insertRun(sql, {
    ...RUN,
    id: N2,
    cwd: "/home/u/sync/code/seed",
    startedAt: new Date("2026-11-12T11:00:00.000Z"),
  })
  const result = { summary: "Export added", needs_owner: null, prs: [], decision: null }
  await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = '2026-11-12T10:30:00Z',
      estimate_micros = 500, turns = 4, result = ${sql.json(result)}
    WHERE id = ${N1}`
  await sql`UPDATE runs SET cost_micros = 700, estimate_micros = 650 WHERE id = ${N2}`
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
      updated_at)
    VALUES (${uuidV7()}, 'acme/mig#3', 'mig', 'Add export', 'plan', 1, ${QueueStatus.Done},
      '2026-11-01T00:00:00Z', '2026-11-12T10:30:00Z')`
}

Deno.test("list_runs answers the new engine's runs beside the old one's, filtered before the limit", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    await seedNewRuns(sql)
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    const ids = async (args: unknown) =>
      (await tool(secret, "list_runs", args)).runs.map((row: { id: string }) => row.id)
    expect(await ids({})).toEqual([R4, R3, N2, N1, R5, R2, R1])
    expect(await ids({ status: "running" })).toEqual([R3, N2])
    expect(await ids({ since: "2026-11-12T09:00:00Z", until: "2026-11-12T10:30:00Z" }))
      .toEqual([N1])
    // R4, R3 and N2 of seed are newer, so a filter after the limit would answer none.
    expect((await tool(secret, "list_runs", { project: "mig", limit: 1 })).runs).toEqual([{
      id: N1,
      name: RUN.name,
      project: "mig",
      mode: RunMode.Lead,
      issue: "acme/mig#3",
      title: "Add export",
      status: "done",
      startedAt: "2026-11-12T10:00:00.000Z",
      endedAt: "2026-11-12T10:30:00.000Z",
      costMicros: 500,
    }])
    expect((await tool(secret, "list_runs", { project: "seed", limit: 3 })).runs.at(-1))
      .toMatchObject({ id: N2, status: "running", costMicros: 700 })
  })
})

Deno.test("get_run answers a new engine's run with its result and its timeline from run_events", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    await seedNewRuns(sql)
    await addEvent(sql, N1, RunEventKind.Tool, "Bash", new Date("2026-11-12T10:05:00Z"))
    await addEvent(sql, N1, RunEventKind.Note, "export written", new Date("2026-11-12T10:10:00Z"))
    await addEvent(sql, N1, RunEventKind.End, "done", new Date("2026-11-12T10:30:00Z"))
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    expect((await tool(secret, "get_run", { id: N1 })).run).toEqual({
      id: N1,
      name: RUN.name,
      project: "mig",
      mode: RunMode.Lead,
      issue: "acme/mig#3",
      title: "Add export",
      status: "done",
      startedAt: "2026-11-12T10:00:00.000Z",
      endedAt: "2026-11-12T10:30:00.000Z",
      costMicros: 500,
      model: RUN.model,
      parent: null,
      turns: 4,
      result: { summary: "Export added", needsOwner: null, prs: [], decision: null },
      events: [
        { at: "2026-11-12T10:10:00.000Z", kind: "note", detail: "export written" },
        { at: "2026-11-12T10:30:00.000Z", kind: "end", detail: "done" },
      ],
    })
  })
})

Deno.test("spend counts the new engine's runs beside the old one's, by day and by project", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    await seedNewRuns(sql)
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    expect(await tool(secret, "spend")).toEqual({
      zone: "Asia/Ho_Chi_Minh",
      today: { day: "2026-11-12", micros: 3_001_200 },
      since: "2026-11-12",
      until: "2026-11-12",
      totalMicros: 3_001_200,
      days: [{ day: "2026-11-12", runs: 5, micros: 3_001_200 }],
      projects: [
        { project: "shop", runs: 1, micros: 2_500_000 },
        { project: "seed", runs: 3, micros: 500_700 },
        { project: "mig", runs: 1, micros: 500 },
      ],
    })
  })
})

Deno.test("queue answers counts by status and the open items, blocked first by rank", async () => {
  await withSchema(async (sql) => {
    await seedEngine(sql)
    await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at, title)
      VALUES ('spy4x/seed#2', 'spy4x/seed#1', 'blocked_by', TRUE, now(), 'Login')`
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    const queue = await tool(secret, "queue")
    expect(queue.counts).toEqual({ blocked: 2, queued: 1, done: 1 })
    expect(queue.open.map((item: { issue: string }) => item.issue)).toEqual([
      "spy4x/seed#2",
      "acme/shop#1",
      "acme/shop#3",
    ])
    expect(queue.open.map((item: { source: string }) => item.source)).toEqual([
      "plan",
      "plan",
      "plan",
    ])
    expect(queue.open[0].waitsOn).toEqual(["spy4x/seed#1"])
    expect(queue.open[0].blockers).toEqual([{ issue: "spy4x/seed#1", title: "Login" }])
    expect(queue.open[1].blockers).toEqual([])
    expect(queue.open[1].prs).toEqual(["https://github.com/acme/shop/pull/9"])
    const shop = await tool(secret, "queue", { project: "shop", limit: 1 })
    expect(shop.total).toBe(2)
    expect(shop.open).toEqual([queue.open[1]])
    expect((await tool(secret, "queue", { project: "seed" })).counts).toEqual({ blocked: 1 })
  })
})

Deno.test("queue limits open items independently of the Now page and keeps full counts", async () => {
  await withSchema(async (sql) => {
    const items = Array.from({ length: QUEUE_SHOWN + 1 }, (_, i) => ({
      issue: `spy4x/seed#${i + 1}`,
      title: `Item ${i + 1}`,
      source: "plan",
      rank: i,
      status: "queued",
      attempts: 0,
      planned_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
    }))
    await sql`INSERT INTO engine_queue ${sql(items)}`
    const { tool } = buildApp(sql)
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    const queue = await tool(secret, "queue")
    expect(queue.open).toHaveLength(50)
    expect(queue.total).toBe(items.length)
    expect(queue.counts).toEqual({ queued: items.length })
    expect((await tool(secret, "queue", { limit: 200 })).open).toHaveLength(200)
    expect((await readQueue(sql)).open).toHaveLength(QUEUE_SHOWN)
  })
})

Deno.test("a slow MCP read times out with -32603 without affecting unrelated queries on the same pool", async () => {
  await withSchema(async (sql) => {
    const { secret } = await personWithToken(sql, UserRole.ADMIN)
    const { rpc } = buildApp(sql, 50)
    const holder = await sql.reserve()
    let answered: { error?: { code: number; message: string } }
    try {
      await holder`BEGIN`
      await holder`LOCK TABLE engine_queue IN ACCESS EXCLUSIVE MODE`
      const response = await rpc(secret, "tools/call", { name: "queue", arguments: {} })
      expect(response.status).toBe(200)
      answered = await response.json()
    } finally {
      await holder`ROLLBACK`.catch(() => {})
      holder.release()
    }
    expect(answered.error).toEqual({
      code: -32603,
      message: `MCP error -32603: ${UNEXPECTED_ERROR_MESSAGE}`,
    })
    expect(JSON.stringify(answered)).not.toContain("statement timeout")

    const [{ statementTimeout }] = await sql<{ statementTimeout: string }[]>`
      SHOW statement_timeout`
    expect(statementTimeout).toBe("0")
    // A query slower than the 50ms MCP read timeout still completes on the same pool.
    await sql`SELECT pg_sleep(0.1)`
  })
})
