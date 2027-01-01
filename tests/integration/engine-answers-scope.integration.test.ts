import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { type AnswerInput, ENGINE_ERROR_MESSAGES } from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { answerRow, undoAnswer } from "@server/engine-asks/+lib.ts"
import { readEngineOverview, viewerOverview } from "@server/engine-overview/read-overview.ts"
import { QueueStatus } from "@server/engine-queue/+lib.ts"
import { type EngineCallAnswer, engineCalls } from "./engine-calls.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Groups and "Needs you" (docs/engine-projects.md, "Groups"): an answer or an Undo of a row whose
 * project belongs to a group the writer is not in is refused as for a row or an answer that does
 * not exist, and writes nothing. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)
const SINCE = `2026-11-12T09:30:00.000Z`
const ISSUE = `acme/shop#8`
const NOT_WAITING = ENGINE_ERROR_MESSAGES.ASK_NOT_WAITING
const NO_ANSWER = ENGINE_ERROR_MESSAGES.ANSWER_NOT_FOUND
/** A scope of no group, that sees or does not see what belongs to no group. */
const SEES_UNASSIGNED = { groups: new Set<string>(), unassigned: true }
const BLIND = { groups: new Set<string>(), unassigned: false }

/** Runs `body` on a reset schema: `sql` as the mirror connects, `app` as the API does (camel). */
const { withSchema } = migratedSchema({ max: 4, appMax: 4 })

/** A signed-in administrator, in no group. */
async function administrator(sql: postgres.Sql): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return id
}

/** Puts project `shop` in the client's group, which no administrator here is in; answers its id. */
async function shopOfClient(sql: postgres.Sql): Promise<string> {
  const group = await otherGroup(sql)
  await accountInGroup(sql, `client`, group)
  await onAccount(sql, `shop`, `client`)
  return group
}

/** An open action of project `shop` from GitHub, which Now lists; answers its id. */
async function shopAsk(sql: postgres.Sql): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at)
    VALUES (${id}, 'shop', ${ISSUE}, ${`github:${ISSUE}`}, 'action', 'Rotate the key', ${SINCE})`
  return id
}

/** A blocked item of the live project `shop` in the new engine's queue: Now's blocked row. */
async function shopBlocked(sql: postgres.Sql): Promise<void> {
  await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', FALSE, ${NOW})`
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${ISSUE}, 'shop', 'Fix sync', 'p1', 1, ${QueueStatus.Blocked},
      'Needs a key', ${SINCE}, ${SINCE})`
}

/** Everything an answer or an Undo may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    answers: await sql`SELECT * FROM ask_answers ORDER BY id`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
  }
}

/** The engine operations on `app`, called as administrator `id`. */
function api(app: postgres.Sql, id: number) {
  const call = engineCalls(app, id, () => NOW)
  return {
    answer: (body: AnswerInput) => call(`engine.answer`, body),
    undo: (answer: string) => call(`engine.answer.undo`, { id: answer }),
  }
}

/** `response`'s status and error message. */
async function refusal(response: EngineCallAnswer) {
  return { status: response.status, message: (await response.json()).error?.message }
}

/** An answer stored by the host (no scope), which sees every group; answers its id. */
async function hostAnswer(app: postgres.Sql, input: AnswerInput, userId: number) {
  const result = await answerRow(app, input, { userId, requestId: null }, null)
  if (result.outcome !== `answered`) throw new Error(`not answered: ${result.outcome}`)
  return result.answer.id
}

const BLOCKED: AnswerInput = { issue: ISSUE, since: SINCE }

Deno.test(`an answer to an ask of another group's project is not waiting and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await shopOfClient(sql)
    const askId = await shopAsk(sql)
    const response = await api(app, admin).answer({ askId })
    expect(await refusal(response)).toEqual({ status: 409, message: NOT_WAITING })
    expect(await written(sql)).toEqual({ answers: [], audit: [] })
  })
})

Deno.test(`an answer to an answered ask of another group's project is not waiting, not answered already`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await shopOfClient(sql)
    const askId = await shopAsk(sql)
    await hostAnswer(app, { askId }, admin)
    const before = await written(sql)
    const response = await api(app, admin).answer({ askId })
    // As for a row that waits no more, so the writer learns nothing of whether it was answered.
    expect(await refusal(response)).toEqual({ status: 409, message: NOT_WAITING })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`Mark done of a blocked item of another group's project is not waiting and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await shopOfClient(sql)
    await shopBlocked(sql)
    const response = await api(app, admin).answer(BLOCKED)
    expect(await refusal(response)).toEqual({ status: 409, message: NOT_WAITING })
    expect(await written(sql)).toEqual({ answers: [], audit: [] })
  })
})

Deno.test(`an answer to an ask of a project of the writer's group is stored`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await joinEngineGroup(sql, admin, await shopOfClient(sql))
    const askId = await shopAsk(sql)
    const response = await api(app, admin).answer({ askId })
    expect(response.status).toBe(200)
    expect((await written(sql)).answers).toHaveLength(1)
  })
})

Deno.test(`an answer to an ask of a project of no group is stored for a scope that sees what has no group, and not waiting for one that does not`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    const askId = await shopAsk(sql)
    const actor = { userId: admin, requestId: null }
    expect(await answerRow(app, { askId }, actor, BLIND)).toEqual({ outcome: `not_waiting` })
    expect(await written(sql)).toEqual({ answers: [], audit: [] })
    expect((await answerRow(app, { askId }, actor, SEES_UNASSIGNED)).outcome).toBe(`answered`)
  })
})

Deno.test(`an answer with no scope, the host's, is stored for a project of any group`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await shopOfClient(sql)
    const askId = await shopAsk(sql)
    const actor = { userId: admin, requestId: null }
    expect((await answerRow(app, { askId }, actor, null)).outcome).toBe(`answered`)
  })
})

/** A decision of project `shop` on its blocked item, its options `labels`; answers its id. */
async function shopDecision(sql: postgres.Sql, ...labels: string[]): Promise<string> {
  const id = uuidV7()
  const options = labels.map((label) => ({ label, detail: `` }))
  await sql`INSERT INTO asks (id, project, issue, source, kind, question, options, created_at)
    VALUES (${id}, 'shop', ${ISSUE}, 'ask:session', 'decision', 'Which first?', ${
    sql.json(options)
  }, ${SINCE})`
  return id
}

/** An administrator of the engine's group, which has `shop`; `site` is the client's. */
async function shopAdministrator(sql: postgres.Sql): Promise<number> {
  const admin = await administrator(sql)
  await onAccount(sql, `shop`, `own`)
  await joinEngineGroup(sql, admin)
  await accountInGroup(sql, `client`, await otherGroup(sql))
  await onAccount(sql, `site`, `client`)
  return admin
}

Deno.test(`an option whose label the run's page shortened is answered by that label, and stored in full (#2045)`, async () => {
  const label = `Wait for acme/site#6`
  const cut = `Wait for another group's issue`
  for (const optionLabel of [cut, undefined]) {
    await withSchema(async (sql, app) => {
      const admin = await shopAdministrator(sql)
      const askId = await shopDecision(sql, label)
      const response = await api(app, admin).answer({
        askId,
        option: 0,
        ...(optionLabel === undefined ? {} : { optionLabel }),
      })
      expect(response.status).toBe(200)
      // A page that sent no label is not told the full one.
      expect((await response.json()).option).toBe(cut)
      const { answers, audit } = await written(sql)
      expect(answers[0].option_label).toBe(label)
      expect(audit[0].details.option).toBe(label)
    })
  }
})

Deno.test(`an option whose label Now shortened is answered by that label, and stored in full (#2093)`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await shopAdministrator(sql)
    const label = `Wait for acme/site#6`
    const askId = await shopDecision(sql, label)
    const now = await viewerOverview(
      app,
      (scope, groups) => readEngineOverview(app, NOW, scope, groups),
      { id: admin, role: UserRole.ADMIN },
      NOW,
    )
    const optionLabel = now!.waiting.rows[0].options[0].label
    expect(optionLabel).toBe(`Wait for another group's issue`)
    const response = await api(app, admin).answer({ askId, option: 0, optionLabel })
    expect(response.status).toBe(200)
    expect((await written(sql)).answers[0].option_label).toBe(label)
  })
})

Deno.test(`with one group selected, Now names in a decision the issues of the reader's other groups, and its label is accepted (#2093)`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await shopAdministrator(sql)
    const group = await engineGroup(sql)
    const label = `Wait for acme/site#6`
    const askId = await shopDecision(sql, label)
    const shown = async () =>
      (await viewerOverview(
        app,
        (scope, groups) => readEngineOverview(app, NOW, scope, groups),
        { id: admin, role: UserRole.ADMIN },
        NOW,
        group,
      ))!.waiting.rows[0].options[0].label
    expect(await shown()).toBe(`Wait for another group's issue`)
    await joinEngineGroup(sql, admin, await otherGroup(sql))
    expect(await shown()).toBe(label)
    const response = await api(app, admin).answer({ askId, option: 0, optionLabel: await shown() })
    expect(response.status).toBe(200)
    expect((await written(sql)).answers[0].option_label).toBe(label)
  })
})

Deno.test(`a shortened label longer than a label may be is answered as the page cut it (#2045)`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await shopAdministrator(sql)
    const label = `a/site#1 `.repeat(22) + `!!`
    const askId = await shopDecision(sql, label)
    const optionLabel = `another group's issue `.repeat(22).slice(0, 200)
    const response = await api(app, admin).answer({ askId, option: 0, optionLabel })
    expect(response.status).toBe(200)
    expect((await written(sql)).answers[0].option_label).toBe(label)
  })
})

Deno.test(`a label that is neither the option's nor its shortened form is refused and writes nothing (#2045)`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await shopAdministrator(sql)
    const askId = await shopDecision(sql, `Wait for acme/site#6`)
    const answer = (optionLabel: string) =>
      api(app, admin).answer({ askId, option: 0, optionLabel })
    expect((await answer(`Skip another group's issue`)).status).toBe(400)
    const host = { userId: admin, requestId: null }
    // The host reads every label in full, so a shortened one is not what it was shown.
    const input = { askId, option: 0, optionLabel: `Wait for another group's issue` }
    expect(await answerRow(app, input, host, null)).toEqual({ outcome: `option_invalid` })
    expect(await written(sql)).toEqual({ answers: [], audit: [] })
  })
})

Deno.test(`a right guess of a hidden label gets the same reply as a wrong one and writes nothing (#2095)`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await shopAdministrator(sql)
    const askId = await shopDecision(sql, `Wait for acme/site#6`)
    const reply = async (optionLabel: string) => {
      const response = await api(app, admin).answer({ askId, option: 0, optionLabel })
      return { status: response.status, body: await response.json() }
    }
    const right = await reply(`Wait for acme/site#6`)
    expect(right.status).toBe(400)
    expect(right).toEqual(await reply(`Wait for acme/site#7`))
    expect(await written(sql)).toEqual({ answers: [], audit: [] })
  })
})

Deno.test(`an option is answered by its numbered label when another's is cut to the same text (#2095)`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await shopAdministrator(sql)
    const askId = await shopDecision(sql, `Wait for acme/site#7`, `Wait for acme/site#6`)
    const answer = (optionLabel: string) =>
      api(app, admin).answer({ askId, option: 0, optionLabel })
    expect((await answer(`Wait for another group's issue (1)`)).status).toBe(400)
    const response = await answer(`Wait for another group's issue (2)`)
    expect((await response.json()).option).toBe(`Wait for another group's issue (2)`)
    expect((await written(sql)).answers[0].option_label).toBe(`Wait for acme/site#7`)
  })
})

Deno.test(`an Undo of a live answer on another group's project is not found and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await shopOfClient(sql)
    const id = await hostAnswer(app, { askId: await shopAsk(sql) }, admin)
    const before = await written(sql)
    expect(await refusal(await api(app, admin).undo(id))).toEqual({
      status: 404,
      message: NO_ANSWER,
    })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`an Undo of an undone answer on another group's project is not found, not undone already`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await shopOfClient(sql)
    const id = await hostAnswer(app, { askId: await shopAsk(sql) }, admin)
    expect(await undoAnswer(app, id, { userId: admin, requestId: null }, null)).toBe(`undone`)
    const before = await written(sql)
    expect(await refusal(await api(app, admin).undo(id))).toEqual({
      status: 404,
      message: NO_ANSWER,
    })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`an Undo of Mark done of a blocked item of another group's project is not found and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await shopOfClient(sql)
    await shopBlocked(sql)
    const id = await hostAnswer(app, BLOCKED, admin)
    const before = await written(sql)
    expect(await refusal(await api(app, admin).undo(id))).toEqual({
      status: 404,
      message: NO_ANSWER,
    })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`an Undo of an answer on a project of the writer's group is undone`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await administrator(sql)
    await joinEngineGroup(sql, admin, await shopOfClient(sql))
    const id = await hostAnswer(app, { askId: await shopAsk(sql) }, admin)
    expect((await api(app, admin).undo(id)).status).toBe(200)
    const [answer] = await sql`SELECT undone_at FROM ask_answers WHERE id = ${id}`
    expect(answer.undone_at).not.toBeNull()
  })
})
