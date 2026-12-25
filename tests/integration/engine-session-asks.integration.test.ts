import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { answerRow, askCli } from "@server/engine-asks/+lib.ts"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { closeSessionAsks, doneAnswer } from "@server/engine-queue/answered.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { tick } from "@server/engine-queue/tick.ts"
import { landsFirst, undo } from "./lands-first.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Answered session asks (docs/engine-queue.md, "Answered session asks") on a real Postgres with
 * every migration applied: which session asks, `engine:ask` asks and injection reports the tick
 * closes once the owner answered them, and which stay open on Now. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-19T10:00:00.000Z`)
const EARLIER = new Date(`2026-11-19T09:00:00.000Z`)
const SHOP = `acme/shop`
const ISSUE = `${SHOP}#7`
const clean = () => Promise.resolve(true)

const { withSchema } = migratedSchema({ max: 4, appMax: 4 })

/** What {@link addAsk} writes; an ask on {@link ISSUE} from `engine:ask` unless it says else. */
interface AskOver {
  issue?: string | null
  kind?: string
  source?: string
  closedAt?: Date | null
  /** The run the ask names, one of {@link addRun}'s. */
  runId?: string
}

/** A finished run for an ask to name; answers its id. */
async function addRun(sql: postgres.Sql): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/tmp', 600, 1000000, 10, ${EARLIER},
      ${EARLIER}, 2)`
  return id
}

let questionNumber = 0

/** Adds an ask; answers its id. */
async function addAsk(sql: postgres.Sql, over: AskOver = {}): Promise<string> {
  const id = uuidV7()
  const issue = over.issue === undefined ? ISSUE : over.issue
  const question = `Ship v2? (${++questionNumber})`
  await sql`INSERT INTO asks (id, project, issue, run_id, source, kind, question, options,
      created_at, closed_at)
    VALUES (${id}, 'shop', ${issue}, ${over.runId ?? null}, ${over.source ?? `ask:session`},
      ${over.kind ?? `decision`},
      ${question}, ${sql.json([{ label: `X`, detail: `` }])}, ${EARLIER}, ${over.closedAt ?? null})`
  return id
}

/** What {@link addAnswer} writes. */
interface AnswerOver {
  kind?: `answer` | `done`
  note?: string | null
  commented?: boolean
  undone?: boolean
}

/** Adds an answer to ask `askId`: the option `X` unless it is a Mark done; answers its id. */
async function addAnswer(sql: postgres.Sql, askId: string, over: AnswerOver = {}) {
  const id = uuidV7()
  const kind = over.kind ?? `answer`
  await sql`INSERT INTO ask_answers (id, ask_id, kind, option_index, option_label, note,
      answered_by, answered_at, undone_at, commented_at)
    VALUES (${id}, ${askId}, ${kind}, ${kind === `answer` ? 0 : null},
      ${kind === `answer` ? `X` : null}, ${over.note ?? null}, 1, ${EARLIER},
      ${over.undone ? EARLIER : null}, ${over.commented ? EARLIER : null})`
  return id
}

const close = (sql: postgres.Sql) => sql.begin((tx) => closeSessionAsks(tx, NOW))

const readAsk = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT answer, answered_at, closed_at FROM asks WHERE id = ${id}`)[0]

const appliedAt = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT applied_at FROM ask_answers WHERE id = ${id}`)[0].applied_at as Date | null

const onNow = async (sql: postgres.Sql, id: string) =>
  (await readWaiting(sql)).rows.some((row) => row.askId === id)

Deno.test(`a session decision answered with an option and posted is closed with that answer`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql)
    await addAnswer(sql, id, { commented: true })
    expect(await onNow(sql, id)).toBe(true)
    expect(await close(sql)).toEqual([`session ask closed: ${ISSUE}`])
    const ask = await readAsk(sql, id)
    expect(ask.answer).toBe(`Picked "X".`)
    expect(ask.closed_at).toEqual(NOW)
    expect(await onNow(sql, id)).toBe(false)
  })
})

Deno.test(`a session action marked done with a note and posted is closed and its answer applied`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql, { kind: `action` })
    const answerId = await addAnswer(sql, id, { kind: `done`, note: `Did it`, commented: true })
    expect(await close(sql)).toEqual([`session ask closed: ${ISSUE}`])
    expect((await readAsk(sql, id)).answer).toBe(doneAnswer(`Did it`))
    expect(await appliedAt(sql, answerId)).toEqual(NOW)
  })
})

Deno.test(`a session ask with an issue stays open until its answer is posted`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql)
    await addAnswer(sql, id)
    expect(await close(sql)).toEqual([])
    expect((await readAsk(sql, id)).closed_at).toBeNull()
    expect(await onNow(sql, id)).toBe(true)
  })
})

Deno.test(`a session ask with no issue marked done without a note is closed unposted`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql, { issue: null, kind: `action` })
    await addAnswer(sql, id, { kind: `done`, note: ` \t\n` })
    expect(await close(sql)).toEqual([`session ask closed: ask ${id}`])
    expect((await readAsk(sql, id)).answer).toBe(`Marked done.`)
  })
})

Deno.test(`an outside session ask with no issue is closed unposted, note or not`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql, { issue: null, kind: `outside` })
    await addAnswer(sql, id, { kind: `done`, note: `Paid` })
    expect(await close(sql)).toEqual([`session ask closed: ask ${id}`])
    expect((await readAsk(sql, id)).answer).toBe(doneAnswer(`Paid`))
  })
})

Deno.test(`a session ask with no issue and a note stays open until the note is filed, then closes`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql, { issue: null, kind: `action` })
    const answerId = await addAnswer(sql, id, { kind: `done`, note: `Add X` })
    expect(await close(sql)).toEqual([])
    expect((await readAsk(sql, id)).closed_at).toBeNull()
    await sql`UPDATE ask_answers SET commented_at = ${EARLIER} WHERE id = ${answerId}`
    expect(await close(sql)).toEqual([`session ask closed: ask ${id}`])
    expect((await readAsk(sql, id)).closed_at).toEqual(NOW)
  })
})

Deno.test(`a session answer undone while a pass closes its ask leaves the ask open`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql, { issue: null })
    const answerId = await addAnswer(sql, id)
    const other = await addAsk(sql, { issue: null })
    await addAnswer(sql, other)
    expect(await landsFirst(sql, (tx) => undo(tx, answerId), () => close(sql))).toHaveLength(1)
    expect((await readAsk(sql, id)).closed_at).toBeNull()
    expect((await readAsk(sql, other)).closed_at).toEqual(NOW)
  })
})

Deno.test(`a session ask whose answer was undone stays open`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql)
    await addAnswer(sql, id, { commented: true, undone: true })
    expect(await close(sql)).toEqual([])
    expect((await readAsk(sql, id)).closed_at).toBeNull()
  })
})

Deno.test(`a session ask closed already is left as it was`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql, { closedAt: EARLIER })
    await addAnswer(sql, id, { commented: true })
    expect(await close(sql)).toEqual([])
    const ask = await readAsk(sql, id)
    expect(ask.answer).toBeNull()
    expect(ask.closed_at).toEqual(EARLIER)
  })
})

Deno.test(`a run's own decision or action with a posted live answer is not closed by this pass`, async () => {
  await withSchema(async (sql) => {
    const runId = await addRun(sql)
    const source = `run:${runId}`
    const decision = await addAsk(sql, { runId, source })
    const action = await addAsk(sql, { kind: `action`, runId, source })
    await addAnswer(sql, decision, { commented: true })
    await addAnswer(sql, action, { kind: `done`, commented: true })
    expect(await close(sql)).toEqual([])
    expect((await readAsk(sql, decision)).closed_at).toBeNull()
    expect((await readAsk(sql, action)).closed_at).toBeNull()
  })
})

Deno.test(`a run's injection report is on Now until its Mark done is settled, then closes`, async () => {
  await withSchema(async (sql) => {
    const runId = await addRun(sql)
    const id = await addAsk(sql, { kind: `injection`, runId, source: `run:${runId}` })
    expect(await onNow(sql, id)).toBe(true)
    await addAnswer(sql, id, { kind: `done`, commented: true, undone: true })
    expect(await close(sql)).toEqual([])
    await addAnswer(sql, id, { kind: `done`, commented: true })
    expect(await close(sql)).toEqual([`session ask closed: ${ISSUE}`])
    expect(await onNow(sql, id)).toBe(false)
    expect(await close(sql)).toEqual([])
  })
})

Deno.test(`a run's injection report with no issue, done with a note, closes though nothing is posted`, async () => {
  await withSchema(async (sql) => {
    const runId = await addRun(sql)
    const id = await addAsk(sql, {
      issue: null,
      kind: `injection`,
      runId,
      source: `run:${runId}`,
    })
    await addAnswer(sql, id, { kind: `done`, note: `Seen` })
    expect(await close(sql)).toEqual([`session ask closed: ask ${id}`])
    expect((await readAsk(sql, id)).answer).toBe(doneAnswer(`Seen`))
  })
})

Deno.test(`an ask raised by engine:ask inside a run is on Now and closes once its answer is posted`, async () => {
  await withSchema(async (sql) => {
    const runId = await addRun(sql)
    const id = await addAsk(sql, { runId, source: `ask:${runId}` })
    expect(await onNow(sql, id)).toBe(true)
    const answerId = await addAnswer(sql, id)
    expect(await close(sql)).toEqual([])
    await sql`UPDATE ask_answers SET commented_at = ${EARLIER} WHERE id = ${answerId}`
    expect(await close(sql)).toEqual([`session ask closed: ${ISSUE}`])
    expect(await onNow(sql, id)).toBe(false)
  })
})

Deno.test(`engine:ask's same question about two issues is on Now twice, and one closes`, async () => {
  await withSchema(async (sql) => {
    const deps = {
      sql,
      push: () => Promise.reject(new Error(`an action sends no push`)),
      env: { get: () => undefined },
      now: () => EARLIER,
      cwd: `/srv/code/shop`,
    }
    const ids: string[] = []
    for (const issue of [ISSUE, `${SHOP}#8`]) {
      const outcome = await askCli([`--kind`, `action`, `--issue`, issue, `Merge`, `it`], deps)
      ids.push((outcome.body as { output: { id: string } }).output.id)
    }
    const onNow = (await readWaiting(sql)).rows
    expect(onNow).toHaveLength(2)
    expect(onNow.map((row) => row.askId)).toEqual(ids)
    await addAnswer(sql, ids[0], { kind: `done`, commented: true })
    expect(await close(sql)).toEqual([`session ask closed: ${ISSUE}`])
    expect((await readWaiting(sql)).rows.map((row) => row.askId)).toEqual([ids[1]])
  })
})

Deno.test(`a second pass closes nothing more`, async () => {
  await withSchema(async (sql) => {
    const id = await addAsk(sql)
    await addAnswer(sql, id, { commented: true })
    expect(await close(sql)).toHaveLength(1)
    expect(await sql.begin((tx) => closeSessionAsks(tx, new Date(NOW.getTime() + 1000)))).toEqual(
      [],
    )
    expect((await readAsk(sql, id)).closed_at).toEqual(NOW)
  })
})

Deno.test(`a tick posts the answer to a session ask and closes the ask, which leaves Now`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${SHOP}, ${NOW})`
    await sql`INSERT INTO engine_projects (name, repo, added_at, position)
      VALUES ('shop', ${SHOP}, ${NOW}, 0)`
    const id = await addAsk(sql)
    const [{ id: userId }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
    const stored = await answerRow(sql, { askId: id, option: 0 }, { userId, requestId: null }, null)
    expect(stored.outcome).toBe(`answered`)
    const fake = fakeGh()
    fake.views.set(ISSUE, fake.view(sampleIssue(7, [`needs-decision`]), SHOP))
    fake.issues.set(SHOP, [sampleIssue(7, [`needs-decision`])])
    for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
    const deps = { sql, now: () => NOW, signals: signals(), conditions: conditions(), scan: clean }
    const result = await tick({ ...deps, github: ghCli(fake.exec) })
    expect(fake.calls.filter((call) => call[1] === `issue` && call[2] === `comment`)).toHaveLength(
      1,
    )
    expect(result?.lines).toContain(`session ask closed: ${ISSUE}`)
    expect((await readAsk(sql, id)).answer).toBe(`Picked "X".`)
    expect(await onNow(sql, id)).toBe(false)
  })
})

Deno.test(`a tick closes a run's injection report marked done and posts nothing on its issue`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${SHOP}, ${NOW})`
    await sql`INSERT INTO engine_projects (name, repo, added_at, position)
      VALUES ('shop', ${SHOP}, ${NOW}, 0)`
    const runId = await addRun(sql)
    const id = await addAsk(sql, { kind: `injection`, runId, source: `run:${runId}` })
    const [{ id: userId }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
    const stored = await answerRow(sql, { askId: id }, { userId, requestId: null }, null)
    expect(stored.outcome).toBe(`answered`)
    const fake = fakeGh()
    fake.views.set(ISSUE, fake.view(sampleIssue(7, []), SHOP))
    fake.issues.set(SHOP, [sampleIssue(7, [])])
    for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
    const deps = { sql, now: () => NOW, signals: signals(), conditions: conditions(), scan: clean }
    const result = await tick({ ...deps, github: ghCli(fake.exec) })
    expect(fake.calls.filter((call) => call[1] === `issue` && call[2] === `comment`)).toEqual([])
    expect(result?.lines).toContain(`session ask closed: ${ISSUE}`)
    expect((await readAsk(sql, id)).closed_at).toEqual(NOW)
    expect(await onNow(sql, id)).toBe(false)
  })
})
