import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import {
  APPROVED_PRIORITY,
  ghCli,
  sqlWeeklyIdeaSyncStore,
  syncWeeklyIdeaLabels,
} from "@server/engine-queue/+lib.ts"
import { fakeGh, type View } from "@server/engine-queue/testing/fake-gh.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * `sqlWeeklyIdeaSyncStore` and `syncWeeklyIdeaLabels` (spy4x/issuemill#3461) on a real Postgres
 * with every migration applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails
 * when they are missing rather than skipping.
 */

const OWNER = `acme`
const DECIDED_AT = new Date(`2027-01-01T12:00:00.000Z`)
const LATER = new Date(`2027-01-01T12:05:00.000Z`)
const SYNCED_AT = new Date(`2027-01-01T12:10:00.000Z`)

const { withSchema } = migratedSchema({ max: 2, appMax: 1 })

async function insertOperator(sql: postgres.Sql): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return id
}

async function insertMessage(sql: postgres.Sql): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO weekly_messages (id, week_start, week_end, since, until, shipped)
    VALUES (${id}, '2026-12-28', '2027-01-03', '2026-12-28T00:00:00.000Z',
      '2027-01-04T00:00:00.000Z', '[]'::jsonb)`
  return id
}

interface IdeaOver {
  id?: string
  position: number
  issue: string
  priority?: `p4-low` | `p5-someday`
  decision?: `approve` | `skip` | null
  decidedAt?: Date | null
  decidedBy?: number | null
  syncStatus?: `pending` | `applied` | `failed` | null
  syncAction?: `approve` | `undo_approve` | null
  syncError?: string | null
}

async function insertIdea(sql: postgres.Sql, messageId: string, over: IdeaOver): Promise<string> {
  const id = over.id ?? uuidV7()
  await sql`
    INSERT INTO weekly_message_ideas (
      id, message_id, position, issue, project, title, excerpt, url, priority,
      decision, decided_at, decided_by, sync_status, sync_action, sync_error
    ) VALUES (
      ${id}, ${messageId}, ${over.position}, ${over.issue}, 'shop', 'Idea title',
      'Idea excerpt', ${`https://github.com/acme/shop/issues/${over.position + 1}`},
      ${over.priority ?? `p4-low`}, ${over.decision ?? null}, ${over.decidedAt ?? null},
      ${over.decidedBy ?? null}, ${over.syncStatus ?? null}, ${over.syncAction ?? null},
      ${over.syncError ?? null}
    )`
  return id
}

async function readIdea(sql: postgres.Sql, id: string) {
  const [row] = await sql`
    SELECT decision, decided_at, decided_by, sync_status, sync_action, sync_error, synced_at
    FROM weekly_message_ideas
    WHERE id = ${id}`
  return row
}

function issueView(number: number, labels: string[], author = OWNER): View {
  return {
    number,
    title: `Low priority idea`,
    author: { login: author },
    labels: labels.map((name) => ({ name })),
    milestone: null,
    createdAt: `2026-12-01T00:00:00.000Z`,
    updatedAt: `2026-12-01T00:00:00.000Z`,
    state: `OPEN`,
    body: `Idea details`,
    comments: [],
    url: `https://github.com/acme/shop/issues/${number}`,
  }
}

async function withListener(
  schema: string,
  body: (notices: string[]) => Promise<void>,
): Promise<void> {
  const notices: string[] = []
  const listener = postgres({
    ...buildPostgresOptions(requireDbConnection()),
    database: schema,
    max: 1,
  })
  try {
    await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => void notices.push(payload))
    await body(notices)
  } finally {
    await listener.end({ timeout: 5 })
  }
}

async function waitForNotice(notices: string[], schema: string): Promise<boolean> {
  const heard = () => notices.some((payload) => JSON.parse(payload).schema === schema)
  const deadline = Date.now() + 2000
  while (!heard() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return heard()
}

Deno.test(`pending() returns only pending rows with a non-null sync_action ordered by id`, async () => {
  await withSchema(async (sql) => {
    const messageId = await insertMessage(sql)
    const idFirst = `01940000-0000-7000-8000-000000000001`
    const idSecond = `01940000-0000-7000-8000-000000000002`

    // Insert second before first to confirm ORDER BY id rather than insertion order.
    await insertIdea(sql, messageId, {
      id: idSecond,
      position: 0,
      issue: `acme/shop#2`,
      priority: `p5-someday`,
      decidedAt: null,
      syncStatus: `pending`,
      syncAction: `undo_approve`,
    })
    await insertIdea(sql, messageId, {
      id: idFirst,
      position: 1,
      issue: `acme/shop#1`,
      priority: `p4-low`,
      decision: `approve`,
      decidedAt: DECIDED_AT,
      syncStatus: `pending`,
      syncAction: `approve`,
    })
    await insertIdea(sql, messageId, {
      position: 2,
      issue: `acme/shop#3`,
      syncStatus: `applied`,
      syncAction: `approve`,
    })
    await insertIdea(sql, messageId, {
      position: 3,
      issue: `acme/shop#4`,
      syncStatus: `failed`,
      syncAction: `approve`,
    })
    await insertIdea(sql, messageId, {
      position: 4,
      issue: `acme/shop#5`,
      syncStatus: null,
      syncAction: `approve`,
    })
    await insertIdea(sql, messageId, {
      position: 5,
      issue: `acme/shop#6`,
      syncStatus: `pending`,
      syncAction: null,
    })

    const store = sqlWeeklyIdeaSyncStore(sql, () => SYNCED_AT)
    expect(await store.pending()).toEqual([
      {
        id: idFirst,
        issue: `acme/shop#1`,
        priority: `p4-low`,
        decidedAt: DECIDED_AT,
        syncAction: `approve`,
      },
      {
        id: idSecond,
        issue: `acme/shop#2`,
        priority: `p5-someday`,
        decidedAt: null,
        syncAction: `undo_approve`,
      },
    ])
  })
})

Deno.test(`record() with applied sets sync_status, clears prior sync_error, sets synced_at and notifies`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const userId = await insertOperator(sql)
    const messageId = await insertMessage(sql)
    const id = await insertIdea(sql, messageId, {
      position: 0,
      issue: `acme/shop#10`,
      decision: `approve`,
      decidedAt: DECIDED_AT,
      decidedBy: userId,
      syncStatus: `pending`,
      syncAction: `approve`,
      syncError: `previous transient error`,
    })

    await withListener(schema, async (notices) => {
      const store = sqlWeeklyIdeaSyncStore(sql, () => SYNCED_AT)
      const updated = await store.record({
        id,
        issue: `acme/shop#10`,
        action: `approve`,
        decidedAt: DECIDED_AT,
        status: `applied`,
        error: null,
      })

      expect(updated).toBe(true)
      expect(await readIdea(sql, id)).toEqual({
        decision: `approve`,
        decided_at: DECIDED_AT,
        decided_by: userId,
        sync_status: `applied`,
        sync_action: `approve`,
        sync_error: null,
        synced_at: SYNCED_AT,
      })
      expect(await waitForNotice(notices, schema)).toBe(true)
    })
  })
})

Deno.test(`record() with failed approve stores sync_error, clears decision fields and notifies`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const userId = await insertOperator(sql)
    const messageId = await insertMessage(sql)
    const id = await insertIdea(sql, messageId, {
      position: 0,
      issue: `acme/shop#11`,
      decision: `approve`,
      decidedAt: DECIDED_AT,
      decidedBy: userId,
      syncStatus: `pending`,
      syncAction: `approve`,
    })

    await withListener(schema, async (notices) => {
      const store = sqlWeeklyIdeaSyncStore(sql, () => SYNCED_AT)
      const updated = await store.record({
        id,
        issue: `acme/shop#11`,
        action: `approve`,
        decidedAt: DECIDED_AT,
        status: `failed`,
        error: `GitHub refused`,
      })

      expect(updated).toBe(true)
      expect(await readIdea(sql, id)).toEqual({
        decision: null,
        decided_at: null,
        decided_by: null,
        sync_status: `failed`,
        sync_action: `approve`,
        sync_error: `GitHub refused`,
        synced_at: SYNCED_AT,
      })
      expect(await waitForNotice(notices, schema)).toBe(true)
    })
  })
})

Deno.test(`record() with failed undo_approve stores sync_error, preserves decision fields and notifies`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const userId = await insertOperator(sql)
    const messageId = await insertMessage(sql)
    const id = await insertIdea(sql, messageId, {
      position: 0,
      issue: `acme/shop#12`,
      decision: `approve`,
      decidedAt: DECIDED_AT,
      decidedBy: userId,
      syncStatus: `pending`,
      syncAction: `undo_approve`,
    })

    await withListener(schema, async (notices) => {
      const store = sqlWeeklyIdeaSyncStore(sql, () => SYNCED_AT)
      const updated = await store.record({
        id,
        issue: `acme/shop#12`,
        action: `undo_approve`,
        decidedAt: DECIDED_AT,
        status: `failed`,
        error: `GitHub refused`,
      })

      expect(updated).toBe(true)
      expect(await readIdea(sql, id)).toEqual({
        decision: `approve`,
        decided_at: DECIDED_AT,
        decided_by: userId,
        sync_status: `failed`,
        sync_action: `undo_approve`,
        sync_error: `GitHub refused`,
        synced_at: SYNCED_AT,
      })
      expect(await waitForNotice(notices, schema)).toBe(true)
    })
  })
})

Deno.test(`record() leaves row untouched and emits no notification on concurrent state change`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const userId = await insertOperator(sql)
    const messageId = await insertMessage(sql)
    const decidedChangedId = await insertIdea(sql, messageId, {
      position: 0,
      issue: `acme/shop#20`,
      decision: `approve`,
      decidedAt: LATER,
      decidedBy: userId,
      syncStatus: `pending`,
      syncAction: `approve`,
    })
    const actionChangedId = await insertIdea(sql, messageId, {
      position: 1,
      issue: `acme/shop#21`,
      decision: `approve`,
      decidedAt: DECIDED_AT,
      decidedBy: userId,
      syncStatus: `pending`,
      syncAction: `undo_approve`,
    })
    const statusChangedId = await insertIdea(sql, messageId, {
      position: 2,
      issue: `acme/shop#22`,
      decision: `approve`,
      decidedAt: DECIDED_AT,
      decidedBy: userId,
      syncStatus: `applied`,
      syncAction: `approve`,
    })

    await withListener(schema, async (notices) => {
      const store = sqlWeeklyIdeaSyncStore(sql, () => SYNCED_AT)
      const before = [
        await readIdea(sql, decidedChangedId),
        await readIdea(sql, actionChangedId),
        await readIdea(sql, statusChangedId),
      ]

      expect(
        await store.record({
          id: decidedChangedId,
          issue: `acme/shop#20`,
          action: `approve`,
          decidedAt: DECIDED_AT,
          status: `applied`,
          error: null,
        }),
      ).toBe(false)
      expect(
        await store.record({
          id: actionChangedId,
          issue: `acme/shop#21`,
          action: `approve`,
          decidedAt: DECIDED_AT,
          status: `applied`,
          error: null,
        }),
      ).toBe(false)
      expect(
        await store.record({
          id: statusChangedId,
          issue: `acme/shop#22`,
          action: `approve`,
          decidedAt: DECIDED_AT,
          status: `failed`,
          error: `late failure`,
        }),
      ).toBe(false)

      const after = [
        await readIdea(sql, decidedChangedId),
        await readIdea(sql, actionChangedId),
        await readIdea(sql, statusChangedId),
      ]
      expect(after).toEqual(before)
      // Notices arrive in commit order, so one from record() would be here before this one.
      const end = JSON.stringify({ schema, end: true })
      await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, ${end})`
      expect(await waitForNotice(notices, schema)).toBe(true)
      expect(notices.filter((payload) => JSON.parse(payload).schema === schema)).toEqual([end])
    })
  })
})

Deno.test(`syncWeeklyIdeaLabels runs approve and undo_approve end-to-end against Postgres and fakeGh`, async () => {
  await withSchema(async (sql) => {
    const userId = await insertOperator(sql)
    const messageId = await insertMessage(sql)
    const approveId = await insertIdea(sql, messageId, {
      position: 0,
      issue: `acme/shop#30`,
      priority: `p4-low`,
      decision: `approve`,
      decidedAt: DECIDED_AT,
      decidedBy: userId,
      syncStatus: `pending`,
      syncAction: `approve`,
    })
    const undoId = await insertIdea(sql, messageId, {
      position: 1,
      issue: `acme/shop#31`,
      priority: `p5-someday`,
      decision: null,
      decidedAt: null,
      decidedBy: null,
      syncStatus: `pending`,
      syncAction: `undo_approve`,
    })

    const fake = fakeGh()
    fake.views.set(`acme/shop#30`, issueView(30, [`p4-low`]))
    fake.views.set(`acme/shop#31`, issueView(31, [APPROVED_PRIORITY]))

    const store = sqlWeeklyIdeaSyncStore(sql, () => SYNCED_AT)
    const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

    expect(results.map((r) => [r.issue, r.action, r.status])).toEqual([
      [`acme/shop#30`, `approve`, `applied`],
      [`acme/shop#31`, `undo_approve`, `applied`],
    ])
    expect(fake.views.get(`acme/shop#30`)?.labels.map(({ name }) => name)).toEqual([
      APPROVED_PRIORITY,
    ])
    expect(fake.views.get(`acme/shop#31`)?.labels.map(({ name }) => name)).toEqual([`p5-someday`])
    expect(await readIdea(sql, approveId)).toMatchObject({
      sync_status: `applied`,
      sync_error: null,
      synced_at: SYNCED_AT,
    })
    expect(await readIdea(sql, undoId)).toMatchObject({
      sync_status: `applied`,
      sync_error: null,
      synced_at: SYNCED_AT,
    })
  })
})
