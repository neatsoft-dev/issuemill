import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type AnswerActor, undoAnswer } from "@server/engine-asks/+lib.ts"
import {
  answerMarker,
  fileNotes,
  ghCli,
  noteMarker,
  postAnswers,
  sqlCommentStore,
  sqlNoteStore,
  tick,
} from "@server/engine-queue/+lib.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Answers posted on GitHub (docs/queue-answers.md, "Answers posted on GitHub") on a real Postgres
 * with every migration applied: which answers the pass reads, from `asks` and the mirrored
 * `engine_asks`, which other asks keep `needs-decision`, the row lock against Undo, and Undo of a
 * posted answer; and the notes on asks with no issue filed as issues ("Notes filed as issues"). Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md);
 * it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-19T10:00:00.000Z`)
const EARLIER = new Date(`2026-11-19T09:00:00.000Z`)
const SHOP = `acme/shop`
const clean = () => Promise.resolve(true)

/** Runs `body` on a reset schema: `sql` as the tick connects, `app` as the API does (camel). */
const { withSchema } = migratedSchema({ max: 4, appMax: 4 })

/** A signed-in operator, as the audit rows name one. */
async function operator(sql: postgres.Sql): Promise<AnswerActor> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return { userId: id, requestId: null }
}

/** What {@link addAsk} writes; `table` is `asks` unless it says the mirror's. */
interface AskOver {
  table?: `asks` | `engine_asks`
  issue?: string | null
  kind?: string
  source?: string
  closedAt?: Date | null
}

let questionNumber = 0

/** Adds an ask on `acme/shop#7` unless `over` says otherwise; answers its id. */
async function addAsk(sql: postgres.Sql, over: AskOver = {}): Promise<string> {
  const id = uuidV7()
  const issue = over.issue === undefined ? `${SHOP}#7` : over.issue
  await sql`INSERT INTO ${sql(over.table ?? `asks`)}
      (id, project, issue, source, kind, question, created_at, closed_at)
    VALUES (${id}, 'shop', ${issue}, ${over.source ?? `run:${id}`}, ${over.kind ?? `decision`},
      ${`Ship v2? (${++questionNumber})`}, ${EARLIER}, ${over.closedAt ?? null})`
  return id
}

/** Adds a live answer `Ship` to ask `askId`, or Mark done of a blocked item; answers its id. */
async function addAnswer(
  sql: postgres.Sql,
  to: { askId: string } | { issue: string },
  over: { undoneAt?: Date; commentedAt?: Date; note?: string } = {},
): Promise<string> {
  const id = uuidV7()
  const ask = `askId` in to
  await sql`INSERT INTO ask_answers (id, ask_id, issue, blocked_since, kind, option_index,
      option_label, note, answered_by, answered_at, undone_at, commented_at)
    VALUES (${id}, ${ask ? to.askId : null}, ${ask ? null : to.issue}, ${ask ? null : EARLIER},
      ${ask ? `answer` : `done`}, ${ask ? 0 : null}, ${ask ? `Ship` : null},
      ${over.note ?? (ask ? null : `Done by hand.`)}, 1, ${EARLIER}, ${over.undoneAt ?? null},
      ${over.commentedAt ?? null})`
  return id
}

/** A fake `gh` that shows the owner's `acme/shop#n` with `labels`. */
function githubWith(refs: string[], labels = [`needs-decision`]) {
  const fake = fakeGh()
  for (const ref of refs) {
    fake.views.set(ref, fake.view(sampleIssue(Number(ref.split(`#`)[1]), labels), SHOP))
  }
  return fake
}

const commentedAt = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT commented_at FROM ask_answers WHERE id = ${id}`)[0].commented_at as Date | null

const comments = (fake: ReturnType<typeof fakeGh>) =>
  fake.calls.filter((call) => call[1] === `issue` && call[2] === `comment`)

const removals = (fake: ReturnType<typeof fakeGh>) =>
  fake.calls.filter((call) => call.includes(`--remove-label`))

const pass = (sql: postgres.Sql, fake: ReturnType<typeof fakeGh>) =>
  postAnswers(sqlCommentStore(sql), ghCli(fake.exec), clean)

const notes = (sql: postgres.Sql, fake: ReturnType<typeof fakeGh>) =>
  fileNotes(sqlNoteStore(sql), ghCli(fake.exec), clean)

const creates = (fake: ReturnType<typeof fakeGh>) =>
  fake.calls.filter((call) => call[1] === `issue` && call[2] === `create`)

Deno.test(`the migration adds ask_answers.commented_at, empty for every answer`, async () => {
  await withSchema(async (sql) => {
    const id = await addAnswer(sql, { askId: await addAsk(sql) })
    const [column] = await sql`SELECT data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'ask_answers'
        AND column_name = 'commented_at'`
    expect(column).toEqual({ data_type: `timestamp with time zone`, is_nullable: `YES` })
    expect(await commentedAt(sql, id)).toBeNull()
  })
})

Deno.test(`a tick posts an answer to the engine's own decision once and marks it`, async () => {
  await withSchema(async (sql) => {
    // Checks that just ran, so the pass does not repeat them on the fake `gh`.
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${SHOP}, ${NOW})`
    await sql`INSERT INTO projects_added (name, repo, added_at, position)
      VALUES ('shop', ${SHOP}, ${NOW}, 0)`
    const id = await addAnswer(sql, { askId: await addAsk(sql) })
    const fake = githubWith([`${SHOP}#7`])
    fake.issues.set(SHOP, [sampleIssue(7, [`needs-decision`])])
    for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
    const deps = { sql, now: () => NOW, signals: signals(), conditions: conditions(), scan: clean }
    await tick({ ...deps, github: ghCli(fake.exec) })
    await tick({ ...deps, github: ghCli(fake.exec) })
    expect(comments(fake)).toHaveLength(1)
    expect(comments(fake)[0].at(-1)).toContain(answerMarker(id))
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
    expect(removals(fake)).toHaveLength(1)
  })
})

Deno.test(`an answer to a mirrored engine_asks ask is posted on its issue`, async () => {
  await withSchema(async (sql) => {
    const askId = await addAsk(sql, { table: `engine_asks`, issue: `${SHOP}#8` })
    const id = await addAnswer(sql, { askId })
    const fake = githubWith([`${SHOP}#8`])
    expect(await pass(sql, fake)).toEqual([])
    expect(comments(fake).map((call) => call.slice(3, 6))).toEqual([[`8`, `--repo`, SHOP]])
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
  })
})

Deno.test(`a blocked item's Mark done is posted on the item's issue`, async () => {
  await withSchema(async (sql) => {
    const id = await addAnswer(sql, { issue: `${SHOP}#9` })
    const fake = githubWith([`${SHOP}#9`])
    expect(await pass(sql, fake)).toEqual([])
    expect(comments(fake)[0].at(-1)).toContain(`Note:\n\n> Done by hand.`)
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
  })
})

Deno.test(`an option without a note, on an ask with no issue, calls no gh and stays unmarked`, async () => {
  await withSchema(async (sql) => {
    const id = await addAnswer(sql, { askId: await addAsk(sql, { issue: null }) })
    const fake = githubWith([])
    expect(await pass(sql, fake)).toEqual([])
    expect(await notes(sql, fake)).toEqual([])
    expect(fake.calls).toEqual([])
    expect(await commentedAt(sql, id)).toBeNull()
  })
})

Deno.test(`a tick files a note on an ask with no issue once, and marks it`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${SHOP}, ${NOW})`
    await sql`INSERT INTO projects_added (name, repo, added_at, position)
      VALUES ('shop', ${SHOP}, ${NOW}, 0)`
    const id = await addAnswer(sql, { askId: await addAsk(sql, { issue: null }) }, {
      note: `Add X`,
    })
    const fake = githubWith([])
    fake.issues.set(SHOP, [])
    fake.stepHits.set(SHOP, [])
    for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
    const deps = { sql, now: () => NOW, signals: signals(), conditions: conditions(), scan: clean }
    const first = await tick({ ...deps, github: ghCli(fake.exec) })
    await tick({ ...deps, github: ghCli(fake.exec) })
    expect(creates(fake)).toHaveLength(1)
    expect(creates(fake)[0]).toContain(`p2-high`)
    expect(creates(fake)[0].join(`\n`)).toContain(noteMarker(id))
    expect(first?.lines).toContain(`filed the owner's note ${id} as ${SHOP}#1`)
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
  })
})

Deno.test(`a note filed before a crash, but not marked, is found and marked without a second issue`, async () => {
  await withSchema(async (sql) => {
    const id = await addAnswer(sql, { askId: await addAsk(sql, { issue: null }) }, {
      note: `Add X`,
    })
    const fake = githubWith([])
    fake.stepHits.set(SHOP, [{ number: 21, body: noteMarker(id), author: { login: `acme` } }])
    expect(await notes(sql, fake)).toEqual([`found the owner's note ${id} as ${SHOP}#21`])
    expect(creates(fake)).toEqual([])
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
  })
})

Deno.test(`an outside or injection ask, a blank note, an undone or posted answer and an ask with an issue file nothing`, async () => {
  await withSchema(async (sql) => {
    const note = { note: `Add X` }
    await addAnswer(sql, { askId: await addAsk(sql, { issue: null, kind: `outside` }) }, note)
    await addAnswer(sql, { askId: await addAsk(sql, { issue: null, kind: `injection` }) }, note)
    await addAnswer(sql, { askId: await addAsk(sql, { issue: null }) }, { note: ` \n\t ` })
    await addAnswer(sql, { askId: await addAsk(sql, { issue: null }) }, {
      ...note,
      undoneAt: EARLIER,
    })
    await addAnswer(sql, { askId: await addAsk(sql, { issue: null }) }, {
      ...note,
      commentedAt: EARLIER,
    })
    await addAnswer(sql, { askId: await addAsk(sql) }, note)
    const fake = githubWith([])
    fake.stepHits.set(SHOP, [])
    expect(await notes(sql, fake)).toEqual([])
    expect(fake.calls).toEqual([])
  })
})

Deno.test(`a note on a mirrored engine_asks ask with no issue is filed too`, async () => {
  await withSchema(async (sql) => {
    const askId = await addAsk(sql, { table: `engine_asks`, issue: null })
    const id = await addAnswer(sql, { askId }, { note: `Add X` })
    const fake = githubWith([])
    fake.stepHits.set(SHOP, [])
    expect(await notes(sql, fake)).toEqual([`filed the owner's note ${id} as ${SHOP}#1`])
    expect(creates(fake)[0]).toContain(SHOP)
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
  })
})

Deno.test(`an undone answer and one already commented are not read again`, async () => {
  await withSchema(async (sql) => {
    const undone = await addAnswer(sql, { askId: await addAsk(sql) }, { undoneAt: EARLIER })
    await addAnswer(sql, { askId: await addAsk(sql) }, { commentedAt: EARLIER })
    const fake = githubWith([`${SHOP}#7`])
    expect(await pass(sql, fake)).toEqual([])
    expect(fake.calls).toEqual([])
    expect(await commentedAt(sql, undone)).toBeNull()
    expect(await sqlCommentStore(sql).locked(undone, () => Promise.resolve(true))).toBe(false)
  })
})

Deno.test(`an answer to an outside ask is marked without a gh call`, async () => {
  await withSchema(async (sql) => {
    const id = await addAnswer(sql, { askId: await addAsk(sql, { kind: `outside` }) })
    const fake = githubWith([`${SHOP}#7`])
    expect(await pass(sql, fake)).toEqual([])
    expect(fake.calls).toEqual([])
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
  })
})

Deno.test(`Undo of a sibling after the decision lookup keeps needs-decision`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const first = await addAnswer(sql, { askId: await addAsk(sql) })
    const second = await addAnswer(sql, { askId: await addAsk(sql) })
    await sql`UPDATE ask_answers SET answered_at = ${NOW} WHERE id = ${second}`
    const fake = githubWith([`${SHOP}#7`])
    const store = sqlCommentStore(sql)
    const { cleanup } = store
    store.pending = async () => (await sqlCommentStore(sql).pending()).filter((a) => a.id === first)
    store.cleanup = (issue, remove) =>
      cleanup(issue, async (open) => {
        expect(await undoAnswer(app, second, actor, null)).toBe(`undone`)
        return await remove(open)
      })
    expect(await postAnswers(store, ghCli(fake.exec), clean)).toEqual([])
    expect(comments(fake)).toHaveLength(1)
    expect(await commentedAt(sql, first)).toBeInstanceOf(Date)
    expect(await commentedAt(sql, second)).toBeNull()
    expect(removals(fake)).toEqual([])
  })
})

Deno.test(`an applied sibling needs no comment to count as answered`, async () => {
  await withSchema(async (sql) => {
    const first = await addAnswer(sql, { askId: await addAsk(sql) })
    const second = await addAnswer(sql, { askId: await addAsk(sql) })
    await sql`UPDATE ask_answers SET applied_at = ${NOW} WHERE id = ${second}`
    const store = sqlCommentStore(sql)
    const fake = githubWith([`${SHOP}#7`])
    store.pending = async () => (await sqlCommentStore(sql).pending()).filter((a) => a.id === first)
    expect(await postAnswers(store, ghCli(fake.exec), clean)).toEqual([])
    expect(await commentedAt(sql, second)).toBeNull()
    expect(removals(fake)).toHaveLength(1)
  })
})

Deno.test(`two live answers in one pass post both comments and clear needs-decision once`, async () => {
  await withSchema(async (sql) => {
    const ref = `${SHOP}#7`
    const first = await addAnswer(sql, { askId: await addAsk(sql) })
    const second = await addAnswer(sql, {
      askId: await addAsk(sql, { table: `engine_asks`, kind: `question` }),
    })
    const fake = githubWith([ref])
    expect(await pass(sql, fake)).toEqual([])
    expect(comments(fake)).toHaveLength(2)
    expect(await commentedAt(sql, first)).toBeInstanceOf(Date)
    expect(await commentedAt(sql, second)).toBeInstanceOf(Date)
    expect(removals(fake)).toHaveLength(1)
    const secondPost = fake.calls.indexOf(comments(fake)[1])
    expect(fake.calls.indexOf(removals(fake)[0])).toBeGreaterThan(secondPost)
  })
})

Deno.test(`a decision whose answer was undone keeps needs-decision`, async () => {
  await withSchema(async (sql) => {
    await addAnswer(sql, { askId: await addAsk(sql) }, { undoneAt: NOW })
    await addAnswer(sql, { askId: await addAsk(sql) })
    const fake = githubWith([`${SHOP}#7`])
    expect(await pass(sql, fake)).toEqual([])
    expect(comments(fake)).toHaveLength(1)
    expect(removals(fake)).toEqual([])
  })
})

Deno.test(`another open decision on the issue, in asks or engine_asks, keeps needs-decision`, async () => {
  await withSchema(async (sql) => {
    for (const table of [`asks`, `engine_asks`] as const) {
      const ref = table === `asks` ? `${SHOP}#11` : `${SHOP}#12`
      await addAsk(sql, { table, issue: ref, kind: `question`, source: `old:${table}` })
      await addAnswer(sql, { askId: await addAsk(sql, { issue: ref }) })
      const fake = githubWith([ref])
      expect(await pass(sql, fake)).toEqual([])
      expect(comments(fake)).toHaveLength(1)
      expect(removals(fake)).toEqual([])
    }
  })
})

Deno.test(`a closed decision, an open action and a GitHub question's mirror do not keep needs-decision`, async () => {
  await withSchema(async (sql) => {
    const ref = `${SHOP}#13`
    await addAsk(sql, { issue: `${SHOP}#14` })
    await addAsk(sql, { issue: ref, closedAt: EARLIER })
    await addAsk(sql, { issue: ref, kind: `action` })
    await addAsk(sql, {
      table: `engine_asks`,
      issue: ref,
      kind: `question`,
      source: `github:question:https://github.com/acme/shop/issues/13`,
    })
    await addAnswer(sql, { askId: await addAsk(sql, { issue: ref }) })
    const fake = githubWith([ref])
    expect(await pass(sql, fake)).toEqual([])
    expect(removals(fake)).toHaveLength(1)
  })
})

Deno.test(`publication survives failed removal and concurrent retries clear once without reposting`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const id = await addAnswer(sql, { askId: await addAsk(sql) })
    const ref = `${SHOP}#7`
    const fake = githubWith([ref])
    fake.refused.add(`label ${ref}`)
    expect(await pass(sql, fake)).toHaveLength(1)
    expect(await undoAnswer(app, id, actor, null)).toBe(`undone_already`)
    expect(await commentedAt(sql, id)).toBeInstanceOf(Date)
    fake.refused.clear()
    fake.calls.length = 0
    fake.views.get(ref)!.comments = []
    const source = `github:question:https://github.com/${SHOP}/issues/7`
    const mirror = { kind: `question`, source: `${source}@${NOW.toISOString()}` }
    await addAsk(sql, { ...mirror, closedAt: NOW })
    await addAsk(sql, { ...mirror, issue: `${SHOP}#8` })
    await addAsk(sql, { kind: `question`, source: `${source}@${EARLIER.toISOString()}` })
    const store = sqlCommentStore(sql)
    const pending = await store.pendingLabels()
    store.pendingLabels = () => Promise.resolve(pending)
    const retry = () => postAnswers(store, ghCli(fake.exec), clean)
    expect(await Promise.all([retry(), retry()])).toEqual([[], []])
    expect(fake.calls.filter((call) => call[2] === `view`)).toHaveLength(1)
    expect(comments(fake)).toEqual([])
    expect(removals(fake)).toHaveLength(1)
    const calls = fake.calls.length
    expect(await pass(sql, fake)).toEqual([])
    expect(fake.calls).toHaveLength(calls)
  })
})

Deno.test(`publication of Mark done last on a mirrored question releases a deferred decision`, async () => {
  await withSchema(async (sql) => {
    await addAnswer(sql, { askId: await addAsk(sql) })
    const askId = await addAsk(sql, { table: `engine_asks`, kind: `question` })
    const fake = githubWith([`${SHOP}#7`])
    expect(await pass(sql, fake)).toEqual([])
    expect(removals(fake)).toEqual([])
    const done = await addAnswer(sql, { askId })
    await sql`UPDATE ask_answers SET kind = 'done', option_index = NULL, option_label = NULL
      WHERE id = ${done}`
    expect(await pass(sql, fake)).toEqual([])
    expect(await pass(sql, fake)).toEqual([])
    expect(comments(fake)).toHaveLength(2)
    expect(removals(fake)).toHaveLength(1)
  })
})

Deno.test(`Undo of a posted answer answers undone already and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const id = await addAnswer(sql, { askId: await addAsk(sql) })
    await pass(sql, githubWith([`${SHOP}#7`]))
    expect(await undoAnswer(app, id, actor, null)).toBe(`undone_already`)
    const [answer] = await sql`SELECT undone_at FROM ask_answers WHERE id = ${id}`
    expect(answer.undone_at).toBeNull()
    expect(await sql`SELECT 1 FROM audit_events WHERE entity_id = ${id}`).toHaveLength(0)
  })
})

Deno.test(`Undo while a pass holds the answer's row lock waits, then answers undone already`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const id = await addAnswer(sql, { askId: await addAsk(sql) })
    let undo: Promise<unknown> = Promise.resolve()
    const marked = await sqlCommentStore(sql).locked(id, async () => {
      undo = undoAnswer(app, id, actor, null)
      const deadline = Date.now() + 5000
      while (true) {
        const waiting = await sql`SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND application_name = current_setting('application_name')
            AND query LIKE '%ask_answers%'`
        if (waiting.length > 0) break
        if (Date.now() > deadline) throw new Error(`Undo never waited for the pass`)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return true
    })
    expect(marked).toBe(true)
    expect(await undo).toBe(`undone_already`)
    const [answer] = await sql`SELECT undone_at, commented_at FROM ask_answers WHERE id = ${id}`
    expect(answer.undone_at).toBeNull()
    expect(answer.commented_at).toBeInstanceOf(Date)
  })
})

Deno.test(`Undo before the pass takes the answer back, so nothing is posted`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const id = await addAnswer(sql, { askId: await addAsk(sql) })
    expect(await undoAnswer(app, id, actor, null)).toBe(`undone`)
    const fake = githubWith([`${SHOP}#7`])
    expect(await pass(sql, fake)).toEqual([])
    expect(fake.calls).toEqual([])
  })
})
