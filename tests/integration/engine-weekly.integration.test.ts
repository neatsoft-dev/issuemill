import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import {
  WEEKLY_PAGE_SIZE,
  type WeeklyCheckTimeProject,
  type WeeklyIdea,
  type WeeklyShippedProject,
} from "@domain/engine"
import { UserRole } from "@domain/identity"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { sqlWeeklyIdeaSyncStore } from "@server/engine-queue/+lib.ts"
import { type GroupScope, readGroupScope } from "@server/engine-settings/+lib.ts"
import {
  answerWeeklyIdea,
  readCheckTimeHistory,
  readWeeklyListFor,
  readWeeklyPageFor,
  storeWeeklyMessage,
  undoWeeklyIdea,
} from "@server/engine-weekly/+lib.ts"
import { engineGroup, joinEngineGroup, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The weekly messages' reads and the answers to their ideas (docs/weekly-message.md) against a real
 * Postgres: the list's pages, one week's page, who sees them, what Approve, Skip and Undo store
 * and owe GitHub, their audit rows and the change notice. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME`; it fails when they are missing rather than skipping.
 */

const { withSchema } = migratedSchema({ max: 4 })

const DAY = 24 * 60 * 60 * 1000
const AT = new Date(`2026-12-28T09:00:00.000Z`)
const day = (at: Date) => at.toISOString().slice(0, 10)

/** Stores the message of the week `back` weeks before 21 December 2026, with `ideas` ideas. */
async function store(
  sql: postgres.Sql,
  back = 0,
  ideas = 0,
  shipped: WeeklyShippedProject[] = [],
  checkTimes: WeeklyCheckTimeProject[] = [],
): Promise<string> {
  const since = new Date(Date.parse(`2026-12-21T00:00:00.000Z`) - back * 7 * DAY)
  const until = new Date(since.getTime() + 7 * DAY)
  const { id } = await storeWeeklyMessage(sql, {
    bounds: {
      weekStart: day(since),
      weekEnd: day(new Date(until.getTime() - DAY)),
      since,
      until,
    },
    shipped,
    checkTimes,
    ideas: Array.from({ length: ideas }, (_, position) => ({
      position,
      issue: `acme/shop#${position + 1}`,
      project: `shop`,
      title: `Idea ${position}`,
      excerpt: `Why ${position}`,
      url: `https://github.com/acme/shop/issues/${position + 1}`,
      priority: `p4-low` as const,
    })),
    now: until,
  })
  return id
}

/** A new person with `role`, a member of each of `groups`. */
async function person(sql: postgres.Sql, role: UserRole, ...groups: string[]) {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, role) SELECT id, ${role} FROM auth_user RETURNING id`
  for (const group of groups) await joinEngineGroup(sql, id, group)
  return { id, scope: await readGroupScope(sql, id, role) }
}

/** An administrator in every live group, and one message with two ideas. */
async function answering(sql: postgres.Sql) {
  const admin = await person(sql, UserRole.ADMIN, await engineGroup(sql))
  const message = await store(sql, 0, 2)
  const page = () => readWeeklyPageFor(sql, message, admin.scope)
  const [idea] = (await page())!.ideas
  const actor = { userId: admin.id, requestId: uuidV7() }
  return { admin, actor, scope: admin.scope, message, page, idea: idea.id }
}

/** Records what the dispatcher made of the label change idea `id` owes GitHub. */
async function synced(
  sql: postgres.Sql,
  id: string,
  error: string | null = null,
): Promise<void> {
  const github = sqlWeeklyIdeaSyncStore(sql, () => AT)
  const [owed] = (await github.pending()).filter((row) => row.id === id)
  await github.record({
    id,
    issue: owed.issue,
    action: owed.syncAction,
    decidedAt: owed.decidedAt,
    status: error === null ? `applied` : `failed`,
    error,
  })
}

/** What the store answered: its outcome, and the idea's answer and owed label change. */
const told = (answer: { outcome: string; idea?: WeeklyIdea }) => [
  answer.outcome,
  answer.idea?.decision,
  answer.idea?.syncStatus,
  answer.idea?.syncAction,
]

const audits = (sql: postgres.Sql) =>
  sql`SELECT event_kind, actor_user_id, entity_type, entity_id, details FROM audit_events
    WHERE entity_type = 'weekly_idea' ORDER BY id`

Deno.test(`the weekly list pages 31 weeks as the 30 newest, then the oldest`, async () => {
  await withSchema(async (sql) => {
    const { scope } = await person(sql, UserRole.ADMIN, await engineGroup(sql))
    expect(await readWeeklyListFor(sql, null, scope)).toEqual({ messages: [], next: null })
    const ids: string[] = []
    for (let back = 0; back <= WEEKLY_PAGE_SIZE; back++) ids.push(await store(sql, back))
    const first = await readWeeklyListFor(sql, null, scope)
    expect(first?.messages.map(({ id }) => id)).toEqual(ids.slice(0, WEEKLY_PAGE_SIZE))
    const second = await readWeeklyListFor(sql, first!.next, scope)
    expect([second?.messages.map(({ id }) => id), second?.next]).toEqual([[ids.at(-1)], null])
    expect(await readWeeklyListFor(sql, uuidV7(), scope)).toBeNull()
  })
})

Deno.test(`a week's page holds what shipped, its ideas in order, its counts and its neighbours`, async () => {
  await withSchema(async (sql) => {
    const { scope } = await person(sql, UserRole.ADMIN, await engineGroup(sql))
    const shipped = [{
      project: `shop`,
      features: [{
        issue: `acme/shop#9`,
        title: `Export`,
        url: `https://github.com/acme/shop/issues/9`,
      }],
      otherCount: 4,
    }]
    const older = await store(sql, 2)
    const id = await store(sql, 1, 3, shipped)
    const newer = await store(sql, 0)
    const page = await readWeeklyPageFor(sql, id, scope)
    expect(page).toMatchObject({
      id,
      weekStart: `2026-12-14`,
      weekEnd: `2026-12-20`,
      shippedCount: 5,
      ideaCount: 3,
      openCount: 3,
      shipped,
      previousId: older,
      previousWeekStart: `2026-12-07`,
      nextId: newer,
      nextWeekStart: `2026-12-21`,
    })
    expect(page?.ideas.map(({ position, title }) => [position, title])).toEqual([
      [0, `Idea 0`],
      [1, `Idea 1`],
      [2, `Idea 2`],
    ])
    expect(await readWeeklyPageFor(sql, uuidV7(), scope)).toBeNull()
  })
})

Deno.test(`who misses a live group reads no message and can answer no idea`, async () => {
  await withSchema(async (sql) => {
    const engine = await engineGroup(sql)
    const { message, idea } = await answering(sql)
    await otherGroup(sql)
    const outsider = await person(sql, UserRole.ADMIN, engine)
    const scope: GroupScope = outsider.scope
    const actor = { userId: outsider.id, requestId: null }
    expect(await readWeeklyListFor(sql, null, scope)).toEqual({ messages: [], next: null })
    expect(await readWeeklyListFor(sql, message, scope)).toBeNull()
    expect(await readWeeklyPageFor(sql, message, scope)).toBeNull()
    expect(await answerWeeklyIdea(sql, idea, `approve`, actor, scope, AT))
      .toEqual({ outcome: `not_found` })
    expect(await undoWeeklyIdea(sql, idea, actor, scope)).toEqual({ outcome: `not_found` })
    expect(await audits(sql)).toHaveLength(0)
  })
})

Deno.test(`Approve stores who and when, owes GitHub the label, audits it once and refreshes open pages`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const { admin, actor, scope, idea, page } = await answering(sql)
    const notices: string[] = []
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      max: 1,
    })
    try {
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => void notices.push(payload))
      const saved = await answerWeeklyIdea(sql, idea, `approve`, actor, scope, AT)
      expect(told(saved)).toEqual([`saved`, `approve`, `pending`, `approve`])
      const again = await answerWeeklyIdea(sql, idea, `approve`, actor, scope, new Date())
      expect(told(again)).toEqual([`unchanged`, `approve`, `pending`, `approve`])
      const deadline = Date.now() + 2000
      while (notices.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(notices).toHaveLength(1)
    } finally {
      await listener.end({ timeout: 5 })
    }
    expect((await page())?.openCount).toBe(1)
    const [stored] = await sql`
      SELECT decided_by, decided_at FROM weekly_message_ideas WHERE id = ${idea}`
    expect([stored.decided_by, stored.decided_at]).toEqual([admin.id, AT])
    expect([...await audits(sql)]).toEqual([{
      event_kind: `engine.weekly_idea_answered`,
      actor_user_id: admin.id,
      entity_type: `weekly_idea`,
      entity_id: idea,
      details: { issue: `acme/shop#1`, decision: `approve` },
    }])
  })
})

Deno.test(`Skip hides the idea for 90 days and owes GitHub nothing; the other answer needs an Undo first`, async () => {
  await withSchema(async (sql) => {
    const { actor, scope, idea } = await answering(sql)
    const skipped = await answerWeeklyIdea(sql, idea, `skip`, actor, scope, AT)
    expect(told(skipped)).toEqual([`saved`, `skip`, null, null])
    expect(`idea` in skipped && skipped.idea.skipUntil).toBe(`2027-03-28T09:00:00.000Z`)
    expect(await answerWeeklyIdea(sql, idea, `approve`, actor, scope, AT))
      .toEqual({ outcome: `answered` })

    const undone = await undoWeeklyIdea(sql, idea, actor, scope)
    expect(told(undone)).toEqual([`saved`, null, null, null])
    expect(`idea` in undone && [undone.idea.skipUntil, undone.idea.decidedAt]).toEqual([null, null])
    expect(told(await undoWeeklyIdea(sql, idea, actor, scope))[0]).toBe(`unchanged`)
    expect((await audits(sql)).map(({ event_kind, details }) => [event_kind, details.decision]))
      .toEqual([[`engine.weekly_idea_answered`, `skip`], [`engine.weekly_idea_undone`, `skip`]])
  })
})

Deno.test(`Undo of an Approve owes GitHub the old label back, and can be asked again once that failed`, async () => {
  await withSchema(async (sql) => {
    const { actor, scope, idea } = await answering(sql)
    await answerWeeklyIdea(sql, idea, `approve`, actor, scope, AT)
    await synced(sql, idea)
    const undone = await undoWeeklyIdea(sql, idea, actor, scope)
    expect(told(undone)).toEqual([`saved`, null, `pending`, `undo_approve`])
    expect(told(await undoWeeklyIdea(sql, idea, actor, scope))[0]).toBe(`unchanged`)
    await synced(sql, idea, `HTTP 403`)
    expect(told(await undoWeeklyIdea(sql, idea, actor, scope)))
      .toEqual([`saved`, null, `pending`, `undo_approve`])
  })
})

Deno.test(`an Approve GitHub refused leaves the idea open with the reason; Skip then takes back a label it may have left`, async () => {
  await withSchema(async (sql) => {
    const { actor, scope, idea, page } = await answering(sql)
    await answerWeeklyIdea(sql, idea, `approve`, actor, scope, AT)
    await synced(sql, idea, `HTTP 403`)
    expect((await page())?.ideas[0]).toMatchObject({
      decision: null,
      syncStatus: `failed`,
      syncAction: `approve`,
      syncError: `HTTP 403`,
    })
    expect(told(await answerWeeklyIdea(sql, idea, `skip`, actor, scope, AT)))
      .toEqual([`saved`, `skip`, `pending`, `undo_approve`])
  })
})

Deno.test(`an idea that does not exist is not_found`, async () => {
  await withSchema(async (sql) => {
    const { actor, scope } = await answering(sql)
    expect(await answerWeeklyIdea(sql, uuidV7(), `skip`, actor, scope, AT))
      .toEqual({ outcome: `not_found` })
  })
})

Deno.test(`check times persist on weekly_messages, return on conflict, and read back 4 weeks of history`, async () => {
  await withSchema(async (sql) => {
    const { scope } = await person(sql, UserRole.ADMIN, await engineGroup(sql))
    const sample = (project: string, medianMs: number): WeeklyCheckTimeProject => ({
      project,
      status: `ok`,
      runCount: 4,
      medianMs,
      p90Ms: medianMs + 60_000,
      waitMs: 12_000,
      baselineMedianMs: null,
      deltaMs: null,
      deltaPct: null,
      slower: false,
      grewMost: null,
      jobMedians: { test: medianMs },
    })
    // 5 weeks ago should fall outside the 28-day window; 4..1 weeks ago are inside.
    await store(sql, 5, 0, [], [sample(`alpha`, 100_000)])
    await store(sql, 4, 0, [], [sample(`alpha`, 240_000)])
    const week1 = await store(sql, 1, 0, [], [sample(`alpha`, 300_000)])

    const history = await readCheckTimeHistory(sql, `2026-12-21`)
    expect(history.map((week) => week.map((entry) => entry.medianMs))).toEqual([
      [300_000],
      [240_000],
    ])

    const page = await readWeeklyPageFor(sql, week1, scope)
    expect(page?.checkTimes).toEqual([sample(`alpha`, 300_000)])

    // Duplicate store for the same week returns the existing checkTimes unchanged.
    const dup = await storeWeeklyMessage(sql, {
      bounds: {
        weekStart: `2026-12-14`,
        weekEnd: `2026-12-20`,
        since: new Date(`2026-12-14T00:00:00.000Z`),
        until: new Date(`2026-12-21T00:00:00.000Z`),
      },
      shipped: [],
      checkTimes: [sample(`alpha`, 999_999)],
      ideas: [],
      now: AT,
    })
    expect(dup.created).toBe(false)
    expect(dup.checkTimes).toEqual([sample(`alpha`, 300_000)])
  })
})
