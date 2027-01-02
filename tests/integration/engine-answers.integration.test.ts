import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { ASK_ANSWERED_EVENT, ASK_DONE_EVENT, ASK_UNDONE_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { CryptoService } from "@spy4x/server/crypto"
import { createSlackInstalls } from "../../apps/api/services/slack.ts"
import { accountInGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { SAMPLE_ROWS } from "@server/engine-overview/testing/sample.ts"
import { answerRow } from "@server/engine-asks/+lib.ts"
import { readAnswers, readWaiting } from "@server/engine-overview/waiting.ts"
import { applyDone, QueueStatus } from "@server/engine-queue/+lib.ts"
import {
  crossSiteHeaders,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
} from "../../apps/api/_testing/mutation-requests.ts"
import { engineCalls } from "./engine-calls.ts"
import { seedEngine } from "./engine-sample.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Answers to "Needs you" (docs/engine-asks.md) through the operations on a real Postgres with every
 * migration applied, over the old engine's asks and queue items: what
 * an answer, a Mark done and an Undo store, what each refusal leaves untouched, two answers at
 * once, and that nothing changes the old engine's tables. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather
 * than skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)

const DECISION = `0190f5c2-0000-7000-8000-0000000000d1`
const ACTION = `0190f5c2-0000-7000-8000-0000000000d2`
const CLOSED = `0190f5c2-0000-7000-8000-0000000000d3`
const MOVED_ON = `0190f5c2-0000-7000-8000-0000000000d4`
const DECISION_RUN = `0190f5c2-0000-7000-8000-0000000000e1`
const BLOCKED_RUN = `0190f5c2-0000-7000-8000-0000000000e2`
const MOVED_RUN = `0190f5c2-0000-7000-8000-0000000000e3`
const BLOCKED_ISSUE = `acme/shop#7`
const BLOCKED_SINCE = `2026-11-12T09:00:00.000Z`

/** Runs `body` on a reset schema: `sql` as the mirror connects, `app` as the API does (camel). */
const { withSchema } = migratedSchema({ max: 4, appMax: 4 })

/** A signed-in account of `role`, as the users table holds it. */
async function account(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${role} FROM auth_user RETURNING id`
  return id
}

/** The engine operations on `app`, called as `who`, or signed out (`tests/integration/engine-calls.ts`). */
function api(app: postgres.Sql, who: { id: number; role: UserRole } | null) {
  const call = engineCalls(app, who?.id ?? null, () => NOW)
  return {
    answer: (body: unknown, headers: Readonly<Record<string, string>> = sameOriginHeaders) =>
      call(`engine.answer`, body, { headers }),
    undo: (id: string, headers: Readonly<Record<string, string>> = sameOriginHeaders) =>
      call(`engine.answer.undo`, { id }, { headers }),
  }
}

const ask = (over: Record<string, string | null>) => ({
  ...SAMPLE_ROWS.asks[0],
  issue: null,
  run_id: null,
  source: `ask:session`,
  options: `[]`,
  context: `Some context`,
  ...over,
})

const queued = (over: Record<string, string | number | null>) => ({
  ...SAMPLE_ROWS.queue[0],
  waits_on: null,
  reason: null,
  ...over,
})

/**
 * Stores what Now's "Needs you" lists: a run's decision whose
 * item is still blocked on it (which hides that item), an action, a blocked item of another run;
 * and what it does not list: a closed ask and a run's decision whose item moved on.
 */
async function seedAsks(sql: postgres.Sql): Promise<void> {
  await seedEngine(sql, {
    asks: [
      ask({
        id: DECISION,
        project: `seed`,
        issue: `spy4x/seed#1`,
        run_id: DECISION_RUN,
        source: DECISION_RUN,
        kind: `decision`,
        question: `Ship v2?`,
        options: `[{"label":"Ship today","detail":""},{"label":"Wait a week","detail":""}]`,
        context: ``,
        created_at: `2026-11-12T08:00:00.000Z`,
      }),
      ask({
        id: ACTION,
        kind: `action`,
        question: `Rotate the key`,
        created_at: `2026-11-12T08:30:00.000Z`,
      }),
      ask({
        id: CLOSED,
        kind: `action`,
        question: `Done long ago`,
        created_at: `2026-11-11T08:00:00.000Z`,
        closed_at: `2026-11-11T09:00:00.000Z`,
      }),
      ask({
        id: MOVED_ON,
        issue: `spy4x/seed#3`,
        run_id: MOVED_RUN,
        source: MOVED_RUN,
        kind: `decision`,
        question: `Which way?`,
        options: `[{"label":"Left","detail":""}]`,
        context: ``,
        created_at: `2026-11-12T07:00:00.000Z`,
      }),
    ],
    queue: [
      queued({ issue: `spy4x/seed#1`, status: `blocked`, run_id: DECISION_RUN }),
      queued({ issue: `spy4x/seed#3`, status: `queued`, run_id: MOVED_RUN }),
      queued({
        issue: BLOCKED_ISSUE,
        title: `Fix sync`,
        status: `blocked`,
        run_id: BLOCKED_RUN,
        updated_at: BLOCKED_SINCE,
      }),
    ],
  })
}

/** Every row of every `engine_*` table of `schema`, each table's rows in one order. */
async function engineTables(sql: postgres.Sql, schema: string): Promise<Record<string, string[]>> {
  const tables = await sql<{ name: string }[]>`
    SELECT tablename AS name FROM pg_tables
    WHERE schemaname = ${schema} AND tablename LIKE 'engine\\_%' ORDER BY tablename`
  expect(tables.map(({ name }) => name)).toContain(`engine_asks`)
  const out: Record<string, string[]> = {}
  for (const { name } of tables) {
    const rows = await sql`SELECT to_jsonb(t)::text AS row FROM ${sql(name)} t`
    out[name] = rows.map(({ row }) => row as string).sort()
  }
  return out
}

/** Everything an answer or an Undo may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    answers: await sql`SELECT * FROM ask_answers ORDER BY id`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
  }
}

/** Now's rows as `[kind, title, answer kind or null]`. */
async function nowRows(app: postgres.Sql) {
  const { rows } = await readWaiting(app)
  return rows.map((row) => [row.kind, row.title, row.answer?.kind ?? null])
}

/**
 * Listens on the engine's change channel; `heard` waits up to 5 seconds for a notice of `schema`
 * that says one thing changed. Only this schema's: other test files announce on the same channel.
 */
async function listenToChanges(schema: string) {
  const listener = postgres({
    ...buildPostgresOptions(requireDbConnection()),
    database: schema,
    max: 1,
    onnotice: () => {},
  })
  const notices: string[] = []
  await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => void notices.push(payload))
  const heard = () =>
    notices.some((payload) => {
      const hint = JSON.parse(payload)
      return hint.schema === schema && hint.changed === 1
    })
  return {
    heard: async () => {
      const deadline = Date.now() + 5000
      while (!heard() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return heard()
    },
    /** Forgets what was heard so far, so the next `heard` waits for a new notice. */
    clear: () => void notices.splice(0),
    end: () => listener.end({ timeout: 5 }),
  }
}

/** One Slack installer and the decision shown to them, after installation. */
async function slackDecision(sql: postgres.Sql, app: postgres.Sql) {
  const admin = await account(sql, UserRole.ADMIN)
  await seedAsks(sql)
  const installs = createSlackInstalls({
    sql: app,
    cipher: CryptoService.fromHexKey(`ab`.repeat(32)),
  })
  const install = {
    userId: admin,
    teamId: `T1`,
    teamName: null,
    appId: `A1`,
    botUserId: `B1`,
    installerSlackId: `U1`,
    scopes: `chat:write`,
    token: `xoxb-example`,
  }
  await installs.save(install)
  const [{ id }] = await installs.list(admin)
  await installs.setChannel(admin, id, `C1`)
  const [{ ts }] = await sql`SELECT extract(epoch FROM now())::text AS ts`
  const input = { askId: DECISION, option: 1, optionLabel: `Wait a week` }
  const press = {
    teamId: `T1`,
    appId: `A1`,
    channelId: `C1`,
    userId: `U1`,
    messageTs: ts,
    requestId: null,
    input,
  }
  return { admin, installs, install, id, press }
}

Deno.test(`Slack answers require the current installation, channel, installer and offered option`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, installs, install, id, press } = await slackDecision(sql, app)
    for (
      const over of [
        { teamId: `T2` },
        { appId: `A2` },
        { channelId: `C2` },
        { userId: `U2` },
        { messageTs: `1700000000.000000` },
        { input: { ...press.input, askId: CLOSED } },
        { input: { ...press.input, option: 2 } },
        { input: { ...press.input, optionLabel: `Ship today` } },
      ]
    ) expect(await installs.answer({ ...press, ...over })).toBe(false)
    await installs.setChannel(admin, id, `C2`)
    expect(await installs.answer(press)).toBe(false)
    await installs.setChannel(admin, id, `C1`)
    await installs.save(install)
    expect(await installs.answer(press)).toBe(false)
    await sql`UPDATE slack_installs SET installer_slack_id = NULL, updated_at = created_at`
    expect(await installs.answer(press)).toBe(false)
    await installs.removeByTeam(install.teamId)
    expect(await installs.answer(press)).toBe(false)
    expect(await sql`SELECT id FROM ask_answers`).toHaveLength(0)
  })
})

Deno.test(`Slack answers recheck the administrator and project group on every press`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, installs, press } = await slackDecision(sql, app)
    await sql`UPDATE users SET role = ${UserRole.OPERATOR} WHERE id = ${admin}`
    expect(await installs.answer(press)).toBe(false)
    await sql`UPDATE users SET role = ${UserRole.ADMIN}, blocked_at = now() WHERE id = ${admin}`
    expect(await installs.answer(press)).toBe(false)
    await sql`UPDATE users SET blocked_at = NULL, deleted_at = now() WHERE id = ${admin}`
    expect(await installs.answer(press)).toBe(false)
    await sql`UPDATE users SET deleted_at = NULL WHERE id = ${admin}`
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `seed`, `client`)
    expect(await installs.answer(press)).toBe(false)
    expect(await sql`SELECT id FROM ask_answers`).toHaveLength(0)
  })
})

Deno.test(`Slack answers store the installer once even when two presses arrive together`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, installs, press } = await slackDecision(sql, app)
    const results = await Promise.all([installs.answer(press), installs.answer(press)])
    expect(results.sort()).toEqual([false, true])
    expect(await installs.answer(press)).toBe(false)
    expect(await sql`SELECT answered_by, option_label, note FROM ask_answers`).toEqual([
      { answered_by: admin, option_label: `Wait a week`, note: null },
    ])
    expect(await sql`SELECT id FROM audit_events WHERE event_kind = ${ASK_ANSWERED_EVENT}`)
      .toHaveLength(1)
  })
})

Deno.test(`Slack answers and dashboard answers racing for one decision have one winner`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, installs, press } = await slackDecision(sql, app)
    const [accepted, response] = await Promise.all([
      installs.answer(press),
      api(app, { id: admin, role: UserRole.ADMIN }).answer({ askId: DECISION, option: 0 }),
    ])
    expect(response.status).toBe(accepted ? 409 : 200)
    expect(await sql`SELECT option_label FROM ask_answers`).toEqual([
      { option_label: accepted ? `Wait a week` : `Ship today` },
    ])
  })
})

Deno.test(`an administrator answers a decision with an option and a note, stored with its audit row and a change notice`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const notices = await listenToChanges(schema)
    try {
      const client = api(app, { id: admin, role: UserRole.ADMIN })
      const response = await client.answer({ askId: DECISION, option: 1, note: ` Next week. ` })

      expect(response.status).toBe(200)
      const stored = await response.json()
      expect(stored).toMatchObject({ kind: `answer`, option: `Wait a week`, note: `Next week.` })
      const [row] = await sql`SELECT * FROM ask_answers`
      expect(row).toMatchObject({
        id: stored.id,
        ask_id: DECISION,
        issue: null,
        blocked_since: null,
        kind: `answer`,
        option_index: 1,
        option_label: `Wait a week`,
        note: `Next week.`,
        answered_by: admin,
        undone_at: null,
      })
      expect(stored.at).toBe(row.answered_at.toISOString())
      expect(
        await sql`
          SELECT event_kind, actor_user_id, request_id, entity_type, entity_id, details,
            created_at IS NOT NULL AS dated
          FROM audit_events`,
      ).toEqual([{
        event_kind: ASK_ANSWERED_EVENT,
        actor_user_id: admin,
        request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        entity_type: `ask_answer`,
        entity_id: stored.id,
        details: {
          askId: DECISION,
          issue: null,
          since: null,
          kind: `decision`,
          option: `Wait a week`,
          noteLength: 10,
        },
        dated: true,
      }])
      // The answered row stays in Now's data with its answer.
      const { rows } = await readWaiting(app)
      expect(rows.find((row) => row.askId === DECISION)?.answer).toEqual(stored)
      expect(await nowRows(app)).toEqual([
        [`decision`, `Ship v2?`, `answer`],
        [`action`, `Rotate the key`, null],
        [`blocked`, `Fix sync`, null],
      ])
      expect(await notices.heard()).toBe(true)
    } finally {
      await notices.end()
    }
  })
})

Deno.test(`Mark done of an action and of a blocked item, and Undo, which lets it wait again`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const client = api(app, { id: admin, role: UserRole.ADMIN })

    const action = await client.answer({ askId: ACTION })
    expect(action.status).toBe(200)
    expect(await action.json()).toMatchObject({ kind: `done`, option: null, note: null })
    const blocked = await client.answer({
      issue: BLOCKED_ISSUE,
      since: `2026-11-12T09:00:00Z`,
      note: `Fixed by hand`,
    })
    expect(blocked.status).toBe(200)
    const done = await blocked.json()
    expect(done).toMatchObject({ kind: `done`, option: null, note: `Fixed by hand` })
    expect(await nowRows(app)).toEqual([
      [`decision`, `Ship v2?`, null],
      [`action`, `Rotate the key`, `done`],
      [`blocked`, `Fix sync`, `done`],
    ])

    const undone = await client.undo(done.id)
    expect(undone.status).toBe(200)
    expect(await undone.json()).toEqual({ id: done.id })
    expect(await nowRows(app)).toEqual([
      [`decision`, `Ship v2?`, null],
      [`action`, `Rotate the key`, `done`],
      [`blocked`, `Fix sync`, null],
    ])
    const [row] = await sql`SELECT undone_at FROM ask_answers WHERE id = ${done.id}`
    expect(row.undone_at).toBeInstanceOf(Date)
    expect(
      await sql`SELECT event_kind, entity_id, details FROM audit_events ORDER BY id`,
    ).toEqual([
      expect.objectContaining({ event_kind: ASK_DONE_EVENT }),
      {
        event_kind: ASK_DONE_EVENT,
        entity_id: done.id,
        details: {
          askId: null,
          issue: BLOCKED_ISSUE,
          since: BLOCKED_SINCE,
          kind: `blocked`,
          option: null,
          noteLength: 13,
        },
      },
      {
        event_kind: ASK_UNDONE_EVENT,
        entity_id: done.id,
        details: { askId: null, issue: BLOCKED_ISSUE, since: BLOCKED_SINCE },
      },
    ])

    // Undone, the row takes a new answer; the undone one stays as it was.
    expect((await client.answer({ issue: BLOCKED_ISSUE, since: BLOCKED_SINCE })).status).toBe(200)
    expect(await sql`SELECT count(*)::int AS n FROM ask_answers WHERE issue IS NOT NULL`)
      .toEqual([{ n: 2 }])
  })
})

Deno.test(`Undo sends a change notice, so open dashboards read the row again`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const notices = await listenToChanges(schema)
    try {
      const client = api(app, { id: admin, role: UserRole.ADMIN })
      const { id } = await (await client.answer({ askId: ACTION })).json()
      // The answer's own notice arrives first; Undo must send one of its own.
      expect(await notices.heard()).toBe(true)
      notices.clear()

      expect((await client.undo(id)).status).toBe(200)
      expect(await notices.heard()).toBe(true)
    } finally {
      await notices.end()
    }
  })
})

Deno.test(`readAnswers of Now's rows reads only their live answers, never one of a closed ask or an earlier block`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const stored = async (
      row: { askId: string } | { issue: string; since: string },
      undone = false,
    ) => {
      const id = uuidV7()
      const [askId, issue, since] = `askId` in row
        ? [row.askId, null, null]
        : [null, row.issue, row.since]
      await sql`INSERT INTO ask_answers (id, ask_id, issue, blocked_since, kind, answered_by,
          undone_at)
        VALUES (${id}, ${askId}, ${issue}, ${since}, 'done', ${admin},
          ${undone ? NOW : null})`
      return id
    }
    const action = await stored({ askId: ACTION })
    await stored({ askId: ACTION }, true)
    const blocked = await stored({ issue: BLOCKED_ISSUE, since: BLOCKED_SINCE })
    await stored({ askId: CLOSED })
    await stored({ askId: MOVED_ON })
    await stored({ issue: BLOCKED_ISSUE, since: `2026-11-01T00:00:00.000Z` })
    await stored({ issue: `acme/shop#8`, since: BLOCKED_SINCE })

    const listed = await readWaiting(app)
    const asks = listed.rows.flatMap((row) => row.askId ? [{ id: row.askId }] : [])
    const items = listed.rows.flatMap((row) =>
      row.askId === null && row.issue
        ? [{ issue: row.issue, blockedAt: new Date(row.since), reason: null }]
        : []
    )
    const read = await readAnswers(app, asks, items)
    expect(read.map((answer) => answer.id).sort()).toEqual([action, blocked].sort())
    expect(await nowRows(app)).toEqual([
      [`decision`, `Ship v2?`, null],
      [`action`, `Rotate the key`, `done`],
      [`blocked`, `Fix sync`, `done`],
    ])
  })
})

Deno.test(`a second Undo answers 409 and an unknown answer 404, each writing nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    const { id } = await (await client.answer({ askId: ACTION })).json()
    expect((await client.undo(id)).status).toBe(200)
    const before = await written(sql)

    const again = await client.undo(id)
    expect(again.status).toBe(409)
    expect((await again.json()).error.reason).toBe(`ANSWER_UNDONE`)
    const unknown = await client.undo(uuidV7())
    expect(unknown.status).toBe(404)
    expect((await unknown.json()).error.reason).toBe(`ANSWER_NOT_FOUND`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a row that does not wait now, or has an answer, answers 409; a bad choice 400; each writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await client.answer({ askId: DECISION, option: 0 })).status).toBe(200)
    const before = await written(sql)

    const refusals: [unknown, number, string][] = [
      [{ askId: CLOSED }, 409, `ASK_NOT_WAITING`],
      [{ askId: MOVED_ON, option: 0 }, 409, `ASK_NOT_WAITING`],
      [{ askId: uuidV7() }, 409, `ASK_NOT_WAITING`],
      // The blocked item of a run that asked a decision is hidden behind that decision.
      [{ issue: `spy4x/seed#1`, since: `2026-11-11T20:53:48.459Z` }, 409, `ASK_NOT_WAITING`],
      // The right item at another moment: a block it is no longer in.
      [{ issue: BLOCKED_ISSUE, since: `2026-11-12T09:00:00.001Z` }, 409, `ASK_NOT_WAITING`],
      [{ issue: `spy4x/seed#3`, since: `2026-11-11T20:53:48.459Z` }, 409, `ASK_NOT_WAITING`],
      [{ askId: DECISION, option: 1 }, 409, `ASK_ANSWERED`],
      // Answered already comes first, before the option is checked.
      [{ askId: DECISION, option: 5 }, 409, `ASK_ANSWERED`],
      [{ askId: ACTION, option: 0 }, 400, `ANSWER_OPTION_INVALID`],
      [{ askId: ACTION, note: `x`.repeat(2001) }, 400, `ANSWER_INVALID`],
      [{ issue: BLOCKED_ISSUE, since: BLOCKED_SINCE, option: 0 }, 400, `ANSWER_INVALID`],
    ]
    for (const [body, status, reason] of refusals) {
      const response = await client.answer(body)
      expect(response.status, JSON.stringify(body).slice(0, 60)).toBe(status)
      expect((await response.json()).error.reason, JSON.stringify(body).slice(0, 60)).toBe(reason)
    }
    expect(await written(sql)).toEqual(before)

    // An unanswered decision refuses an option past its two, and an answer with neither.
    expect((await client.undo(before.answers[0].id)).status).toBe(200)
    const undone = await written(sql)
    for (
      const [body, reason] of [
        [{ askId: DECISION, option: 2 }, `ANSWER_OPTION_INVALID`],
        [{ askId: DECISION }, `ANSWER_EMPTY`],
        [{ askId: DECISION, note: ` \n ` }, `ANSWER_EMPTY`],
      ] as const
    ) {
      const response = await client.answer(body)
      expect(response.status).toBe(400)
      expect((await response.json()).error.reason).toBe(reason)
    }
    expect(await written(sql)).toEqual(undone)
  })
})

Deno.test(`a click on an option whose label changed since the page loaded is refused and stores nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    const before = await written(sql)

    // The page showed "Ship today" second; a re-read put it first, so index 1 is now another.
    const moved = await client.answer({ askId: DECISION, option: 1, optionLabel: `Ship today` })
    expect(moved.status).toBe(400)
    expect((await moved.json()).error.reason).toBe(`ANSWER_OPTION_INVALID`)
    expect(await written(sql)).toEqual(before)

    const kept = await client.answer({ askId: DECISION, option: 1, optionLabel: `Wait a week` })
    expect(kept.status).toBe(200)
    const [row] = await sql`SELECT option_index, option_label FROM ask_answers`
    expect(row).toEqual({ option_index: 1, option_label: `Wait a week` })
  })
})

Deno.test(`two answers to one row at once store one; the others answer answered_already`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const actor = { userId: admin, requestId: null }

    const outcomes = await Promise.all([
      answerRow(app, { askId: DECISION, option: 0 }, actor, null),
      answerRow(app, { askId: DECISION, option: 1 }, actor, null),
      answerRow(app, { askId: DECISION, note: `Neither` }, actor, null),
    ])
    expect(outcomes.map(({ outcome }) => outcome).toSorted()).toEqual([
      `answered`,
      `answered_already`,
      `answered_already`,
    ])
    const after = await written(sql)
    expect([after.answers.length, after.audit.length]).toEqual([1, 1])
  })
})

Deno.test(`a retried answer or Undo with the same key acts once and replays its first result`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const call = engineCalls(app, admin, () => NOW)
    const body = { askId: DECISION, option: 0 }

    const first = await (await call(`engine.answer`, body, { key: `answer-1` })).json()
    const again = await call(`engine.answer`, body, { key: `answer-1` })
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual(first)
    const answered = await written(sql)
    expect([answered.answers.length, answered.audit.length]).toEqual([1, 1])

    const { id } = first as { id: string }
    const undone = await (await call(`engine.answer.undo`, { id }, { key: `undo-1` })).json()
    const undoneAgain = await call(`engine.answer.undo`, { id }, { key: `undo-1` })
    expect(undoneAgain.status).toBe(200)
    expect(await undoneAgain.json()).toEqual(undone)
    expect((await written(sql)).audit.length).toBe(2)
  })
})

Deno.test(`a person blocked since signing in is refused at once, as below administrator`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    await sql`UPDATE users SET blocked_at = NOW() WHERE id = ${admin}`
    const before = await written(sql)

    const refused = await api(app, { id: admin, role: UserRole.ADMIN }).answer({ askId: ACTION })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: { reason: `ENGINE_ADMIN_ONLY` } })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`below administrator, cross-site or signed out, an answer or Undo is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const viewer = await account(sql, UserRole.VIEWER)
    const operator = await account(sql, UserRole.OPERATOR)
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const { id } = await (await api(app, { id: admin, role: UserRole.ADMIN })
      .answer({ askId: ACTION })).json()
    const before = await written(sql)

    const asViewer = api(app, { id: viewer, role: UserRole.VIEWER })
    expect((await asViewer.answer({ askId: DECISION, option: 0 })).status).toBe(403)
    expect((await asViewer.undo(id)).status).toBe(403)
    const asOperator = api(app, { id: operator, role: UserRole.OPERATOR })
    expect((await asOperator.answer({ askId: DECISION, option: 0 })).status).toBe(403)
    expect((await asOperator.undo(id)).status).toBe(403)
    const asAdmin = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await asAdmin.answer({ askId: DECISION, option: 0 }, crossSiteHeaders)).status)
      .toBe(403)
    expect((await asAdmin.undo(id, crossSiteHeaders)).status).toBe(403)
    const signedOut = api(app, null)
    expect(
      (await signedOut.answer({ askId: DECISION, option: 0 }, sameOriginWithoutCookieHeaders))
        .status,
    ).toBe(401)
    expect((await signedOut.undo(id, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`an answer, a Mark done and an Undo leave every engine_ table as it was`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const tables = await engineTables(sql, schema)
    const client = api(app, { id: admin, role: UserRole.ADMIN })

    expect((await client.answer({ askId: DECISION, option: 0, note: `Go` })).status).toBe(200)
    expect(await engineTables(sql, schema)).toEqual(tables)
    const done = await (await client.answer({ askId: ACTION })).json()
    expect(await engineTables(sql, schema)).toEqual(tables)
    expect((await client.answer({ issue: BLOCKED_ISSUE, since: BLOCKED_SINCE })).status).toBe(200)
    expect(await engineTables(sql, schema)).toEqual(tables)
    expect((await client.undo(done.id)).status).toBe(200)
    expect(await engineTables(sql, schema)).toEqual(tables)

    expect(await nowRows(app)).toEqual([
      [`decision`, `Ship v2?`, `answer`],
      [`action`, `Rotate the key`, null],
      [`blocked`, `Fix sync`, `done`],
    ])
  })
})

Deno.test(`a blocked item the old engine blocks again later waits unanswered, its old Mark done kept`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await client.answer({ issue: BLOCKED_ISSUE, since: BLOCKED_SINCE })).status).toBe(200)

    const later = `2026-11-13T08:00:00.000Z`
    await sql`UPDATE engine_queue SET updated_at = ${later} WHERE issue = ${BLOCKED_ISSUE}`
    const { rows } = await readWaiting(app)
    expect(rows.find((row) => row.issue === BLOCKED_ISSUE)).toMatchObject({
      since: later,
      answer: null,
    })
    expect(await sql`SELECT count(*)::int AS n FROM ask_answers WHERE undone_at IS NULL`)
      .toEqual([{ n: 1 }])
    expect((await client.answer({ issue: BLOCKED_ISSUE, since: BLOCKED_SINCE })).status).toBe(409)
    expect((await client.answer({ issue: BLOCKED_ISSUE, since: later })).status).toBe(200)
  })
})

const LIVE_ISSUE = `acme/shop#8`
const LIVE_SINCE = `2026-11-12T09:30:00.000Z`

/** Stores `project` as the new engine's switch does: live when `shadow` is false. */
const switchProject = (sql: postgres.Sql, project: string, shadow: boolean) =>
  sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${project}, ${shadow}, ${NOW})`

/** A new engine's `queue_items` row of `issue` in `status`, last changed at `LIVE_SINCE`. */
async function queueItem(
  sql: postgres.Sql,
  issue: string,
  status = QueueStatus.Blocked,
  runId: string | null = null,
) {
  const project = issue.split(`/`)[1].split(`#`)[0]
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      run_id, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, ${project}, ${`New ${issue}`}, 'p1', 1, ${status},
      'Needs a key', ${runId}, ${LIVE_SINCE}, ${LIVE_SINCE})`
}

/** Now's blocked rows of `project` (every project when null) as `[issue, since]`. */
async function blockedRows(app: postgres.Sql, project: string | null = null) {
  const { rows } = await readWaiting(app, project)
  return rows.filter((row) => row.kind === `blocked`).map((row) => [row.issue, row.since])
}

const SOURCE_ROWS: [string, boolean | null, string[][]][] = [
  [`no queue_projects row`, null, [[BLOCKED_ISSUE, BLOCKED_SINCE]]],
  [`a project in shadow mode`, true, [[BLOCKED_ISSUE, BLOCKED_SINCE]]],
  [`a live project`, false, [[LIVE_ISSUE, LIVE_SINCE]]],
]

for (const [label, shadow, expected] of SOURCE_ROWS) {
  Deno.test(`for ${label}, Now lists the blocked items of ${shadow === false ? `queue_items only` : `engine_queue only`}`, async () => {
    await withSchema(async (sql, app) => {
      await seedAsks(sql)
      if (shadow !== null) await switchProject(sql, `shop`, shadow)
      await queueItem(sql, LIVE_ISSUE)
      expect(await blockedRows(app)).toEqual(expected)
    })
  })
}

Deno.test(`a live project's queue item that is not blocked is not listed`, async () => {
  await withSchema(async (sql, app) => {
    await switchProject(sql, `shop`, false)
    for (
      const status of [
        QueueStatus.Queued,
        QueueStatus.Waiting,
        QueueStatus.Dropped,
        QueueStatus.Done,
      ]
    ) {
      await queueItem(sql, `acme/shop#${10 + status}`, status)
    }
    expect(await blockedRows(app)).toEqual([])
  })
})

Deno.test(`Now of one project lists that project's blocked items from either queue`, async () => {
  await withSchema(async (sql, app) => {
    await seedAsks(sql)
    await switchProject(sql, `seed`, false)
    await queueItem(sql, `spy4x/seed#5`)
    await queueItem(sql, LIVE_ISSUE)
    expect(await blockedRows(app, `seed`)).toEqual([[`spy4x/seed#5`, LIVE_SINCE]])
    expect(await blockedRows(app, `shop`)).toEqual([[BLOCKED_ISSUE, BLOCKED_SINCE]])
  })
})

Deno.test(`a live blocked item whose run has an open decision is listed as that decision only`, async () => {
  await withSchema(async (sql, app) => {
    const runId = uuidV7()
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status)
      VALUES (${runId}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code/shop', 600, 1000000, 10,
        ${LIVE_SINCE}, ${LIVE_SINCE}, 4)`
    await switchProject(sql, `shop`, false)
    await queueItem(sql, LIVE_ISSUE, QueueStatus.Blocked, runId)
    await sql`INSERT INTO asks (id, project, issue, run_id, source, kind, question, options,
        created_at)
      VALUES (${uuidV7()}, 'shop', ${LIVE_ISSUE}, ${runId}, ${`run:${runId}`}, 'decision',
        'Which way?', ${sql.json([{ label: `Left`, detail: `` }, { label: `Right`, detail: `` }])},
        ${LIVE_SINCE})`
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => [row.kind, row.issue])).toEqual([[`decision`, LIVE_ISSUE]])
  })
})

Deno.test(`Mark done of a live project's blocked item, and Undo, which lets it wait again`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await switchProject(sql, `shop`, false)
    await queueItem(sql, LIVE_ISSUE)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    const title = `New ${LIVE_ISSUE}`
    expect(await nowRows(app)).toEqual([[`blocked`, title, null]])

    const blocked = await client.answer({ issue: LIVE_ISSUE, since: LIVE_SINCE })
    expect(blocked.status).toBe(200)
    const done = await blocked.json()
    expect(done).toMatchObject({ kind: `done` })
    expect(await nowRows(app)).toEqual([[`blocked`, title, `done`]])

    expect((await client.undo(done.id)).status).toBe(200)
    expect(await nowRows(app)).toEqual([[`blocked`, title, null]])
  })
})

Deno.test(`Mark done stores the item's own reason, and none for an item without one`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await switchProject(sql, `shop`, false)
    await queueItem(sql, LIVE_ISSUE)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await client.answer({ issue: LIVE_ISSUE, since: LIVE_SINCE })).status).toBe(200)
    await switchProject(sql, `plain`, false)
    await queueItem(sql, `acme/plain#1`)
    await sql`UPDATE queue_items SET reason = NULL WHERE issue = 'acme/plain#1'`
    expect((await client.answer({ issue: `acme/plain#1`, since: LIVE_SINCE })).status).toBe(200)
    expect(await sql`SELECT issue, blocked_reason FROM ask_answers ORDER BY issue`).toEqual([
      { issue: `acme/plain#1`, blocked_reason: null },
      { issue: LIVE_ISSUE, blocked_reason: `Needs a key` },
    ])
  })
})

Deno.test(`an applied Mark done leaves a later block with the same reason unanswered`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await switchProject(sql, `shop`, false)
    await queueItem(sql, LIVE_ISSUE)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await client.answer({ issue: LIVE_ISSUE, since: LIVE_SINCE })).status).toBe(200)
    await sql`UPDATE ask_answers SET applied_at = ${NOW}`
    const later = `2026-11-13T09:30:00.000Z`
    await blockAgain(sql, LIVE_ISSUE, `Needs a key`, later)
    expect(await nowRows(app)).toEqual([[`blocked`, `New ${LIVE_ISSUE}`, null]])
    expect((await client.answer({ issue: LIVE_ISSUE, since: later })).status).toBe(200)
  })
})

/** Queues `issue`'s item again and then blocks it for `reason`, both at `at`. */
async function blockAgain(sql: postgres.Sql, issue: string, reason: string, at: string) {
  await sql`UPDATE queue_items SET status = ${QueueStatus.Queued}, reason = NULL,
    updated_at = ${at} WHERE issue = ${issue}`
  await sql`UPDATE queue_items SET status = ${QueueStatus.Blocked}, reason = ${reason},
    updated_at = ${at} WHERE issue = ${issue}`
}

Deno.test(`Mark done still reaches a block whose row another write moved, with a reason or none`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await switchProject(sql, `shop`, false)
    const bare = `acme/shop#9`
    await queueItem(sql, LIVE_ISSUE)
    await queueItem(sql, bare)
    await sql`UPDATE queue_items SET reason = NULL WHERE issue = ${bare}`
    await sql`UPDATE queue_items SET updated_at = ${NOW}`
    const client = api(app, { id: admin, role: UserRole.ADMIN })

    for (const issue of [LIVE_ISSUE, bare]) {
      expect((await client.answer({ issue, since: LIVE_SINCE })).status).toBe(200)
      expect((await client.answer({ issue, since: LIVE_SINCE })).status).toBe(409)
    }
    expect(await nowRows(app)).toEqual([
      [`blocked`, `New ${LIVE_ISSUE}`, `done`],
      [`blocked`, `New ${bare}`, `done`],
    ])
    const lines = await sql.begin((tx) => applyDone(tx, NOW, new Set([LIVE_ISSUE, bare])))
    expect([...lines].sort()).toEqual([`done applied: ${LIVE_ISSUE}`, `done applied: ${bare}`])
    expect(await sql`SELECT status FROM queue_items`).toEqual([
      { status: QueueStatus.Queued },
      { status: QueueStatus.Queued },
    ])
  })
})

Deno.test(`an item unblocked and blocked again refuses the old answer, whatever the reason`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await switchProject(sql, `shop`, false)
    const other = `acme/shop#9`
    await queueItem(sql, LIVE_ISSUE)
    await queueItem(sql, other)
    const later = `2026-11-13T09:30:00.000Z`
    await blockAgain(sql, LIVE_ISSUE, `Needs a key`, later)
    await blockAgain(sql, other, `Needs a review`, later)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    const before = await written(sql)

    for (const issue of [LIVE_ISSUE, other]) {
      expect((await client.answer({ issue, since: LIVE_SINCE })).status).toBe(409)
    }
    expect(await written(sql)).toEqual(before)
    expect(await blockedRows(app)).toEqual([[LIVE_ISSUE, later], [other, later]])
  })
})

/** Inserts one ask of `shop` into `table`, with the id and the source the caller names. */
async function insertAsk(
  sql: postgres.Sql,
  table: `asks` | `engine_asks`,
  id: string,
  source: string,
  closedAt: string | null = null,
) {
  await sql`INSERT INTO ${sql(table)} (id, project, issue, run_id, source, kind, question,
      options, context, created_at, closed_at)
    VALUES (${id}, 'shop', NULL, NULL, ${source}, 'action', ${`Question ${id}`}, '[]'::jsonb, '',
      ${LIVE_SINCE}, ${closedAt})`
}

Deno.test(`Now lists an open ask:session ask of the asks table, and not a closed one`, async () => {
  await withSchema(async (sql, app) => {
    const open = uuidV7()
    await insertAsk(sql, `asks`, open, `ask:session`)
    await insertAsk(sql, `asks`, uuidV7(), `ask:session`, LIVE_SINCE)
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => row.askId)).toEqual([open])
  })
})

Deno.test(`Now lists an ask once when engine_asks and asks both hold its id`, async () => {
  await withSchema(async (sql, app) => {
    const id = uuidV7()
    await insertAsk(sql, `engine_asks`, id, `ask:session`)
    await insertAsk(sql, `asks`, id, `ask:session`)
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => row.askId)).toEqual([id])
  })
})

Deno.test(`Now hides a mirrored ask whose asks row of the same id is closed`, async () => {
  await withSchema(async (sql, app) => {
    const id = uuidV7()
    await insertAsk(sql, `engine_asks`, id, `ask:session`)
    await insertAsk(sql, `asks`, id, `ask:session`, LIVE_SINCE)
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => row.askId)).toEqual([])
  })
})

Deno.test(`readAnswers selects commentedAt and appliedAt, and readWaiting drops settled answered rows`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await seedAsks(sql)
    const commentedId = uuidV7()
    const appliedId = uuidV7()
    await sql`INSERT INTO ask_answers (id, ask_id, issue, blocked_since, kind, answered_by,
        commented_at)
      VALUES (${commentedId}, ${ACTION}, NULL, NULL, 'done', ${admin}, ${NOW})`
    await sql`INSERT INTO ask_answers (id, ask_id, issue, blocked_since, kind, answered_by,
        applied_at)
      VALUES (${appliedId}, NULL, ${BLOCKED_ISSUE}, ${BLOCKED_SINCE}, 'done', ${admin}, ${NOW})`

    const read = await readAnswers(
      app,
      [{ id: ACTION }],
      [{ issue: BLOCKED_ISSUE, blockedAt: new Date(BLOCKED_SINCE), reason: null }],
    )
    const byId = new Map(read.map((row) => [row.id, row]))
    expect(byId.get(commentedId)?.commentedAt?.toISOString()).toBe(NOW.toISOString())
    expect(byId.get(commentedId)?.appliedAt).toBeNull()
    expect(byId.get(appliedId)?.commentedAt).toBeNull()
    expect(byId.get(appliedId)?.appliedAt?.toISOString()).toBe(NOW.toISOString())

    expect(await nowRows(app)).toEqual([
      [`decision`, `Ship v2?`, null],
    ])
  })
})
