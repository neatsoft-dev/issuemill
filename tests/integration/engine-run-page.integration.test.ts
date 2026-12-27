import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { OTHER_RUN_ID, RUN_ID } from "@server/engine-overview/testing/sample.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { getRun as getMirroredRun } from "@server/engine-overview/read.ts"
import { HELD_BACK, PushKind } from "@server/engine-pushes/+lib.ts"
import { main as agentRun } from "@server/engine-runs/agent-run.ts"
import { askPush } from "@server/engine-runs/push-request.ts"
import { DEADLINE_STOP, RunEventKind, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { addEvent, insertRun, saveIssueLink } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import { MAX_TEXT } from "@server/engine-run/report.ts"
import {
  DONE_RUN_ID,
  ORPHAN_RUN_ID,
  PLAN_RUN_ID,
  RUN_PAGE_FIXTURE,
} from "@server/engine-run/testing/fixture.ts"
import { seedEngine } from "./engine-sample.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * A run's page (docs/engine-run-page.md) read from a Postgres the mirror just filled from the old
 * engine's shape. The pinned values are what the old engine's `readRun` answered for the same
 * fixture (the parity table in the PR that added this file). Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-11T22:00:00.000Z`)

const fixture = migratedSchema({ max: 4, appMax: 2 })

/**
 * Runs `body` on a reset schema the mirror filled from the fixture. `app` reads it the way the API
 * does, through a client with `postgres.camel`, which renames columns and the keys of JSON values.
 */
async function withMirror(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
): Promise<void> {
  await fixture.withSchema(async (sql, app) => {
    await seedEngine(sql, ...RUN_PAGE_FIXTURE)
    await body(sql, app)
  })
}

Deno.test(`a running run, read through the API's camelCase client, gives the old page's facts and timeline`, async () => {
  await withMirror(async (sql, app) => {
    const page = await readEngineRun(app, RUN_ID, NOW, null)
    expect(await readEngineRun(sql, RUN_ID, NOW, null)).toEqual(page)
    expect(page).toEqual({
      now: NOW.toISOString(),
      id: RUN_ID,
      name: `tick`,
      mode: 3,
      model: `opus`,
      issue: `acme/ringmaster#49`,
      title: `Rebuild 15`,
      project: `ringmaster`,
      repo: `acme/ringmaster`,
      status: `running`,
      activity: `Claiming #49.`,
      startedAt: `2026-11-11T20:52:52.552Z`,
      endedAt: null,
      costMicros: 1_250_000,
      turns: 12,
      report: {
        summary: `ok`,
        prs: [],
        needsOwner: null,
        injection: null,
        noticed: [],
        alert: null,
        goodNews: null,
        handoff: null,
        waitsOn: [],
        order: [],
        relations: [],
      },
      parent: null,
      reviewRounds: 2,
      ciWaitSec: 61.6,
      // `start` and `tool` are left out.
      events: [
        { at: `2026-11-11T21:00:00.000Z`, kind: `note`, detail: `Claimed #49.` },
        { at: `2026-11-11T21:20:00.000Z`, kind: `over100`, detail: `$101.20` },
        { at: `2026-11-11T21:30:00.000Z`, kind: `stop-request`, detail: `owner` },
      ],
      lessons: [{
        at: `2026-11-11T20:53:48.212Z`,
        kind: `ci-wait`,
        detail: `Waited on CI.`,
        minutes: 12.5,
      }],
      links: [{ kind: `blocked_by`, issue: `acme/ringmaster#50`, open: null }],
      // A run of the old instance never offers Stop: no stop reaches it.
      stop: null,
      stoppable: false,
      needsYou: [],
      // The planning run starts before it and the finished one after it.
      previousId: PLAN_RUN_ID,
      nextId: DONE_RUN_ID,
      messages: [],
    })
  })
})

Deno.test(`a finished run shows its report, its parent, its lessons and its issue's relations`, async () => {
  await withMirror(async (_sql, app) => {
    const page = await readEngineRun(app, DONE_RUN_ID, NOW, null)
    expect(page).toMatchObject({
      project: `seed`,
      status: `done`,
      endedAt: `2026-11-11T21:42:30.000Z`,
      costMicros: 8_420_000,
      turns: 40,
      title: null,
      reviewRounds: null,
      ciWaitSec: null,
      parent: {
        id: RUN_ID,
        issue: `acme/ringmaster#49`,
        startedAt: `2026-11-11T20:52:52.552Z`,
        mode: 3,
      },
      events: [
        { at: `2026-11-11T21:40:00.000Z`, kind: `note`, detail: `Opened seed#3.` },
        { at: `2026-11-11T21:42:30.000Z`, kind: `end`, detail: `done (success)` },
      ],
      lessons: [{
        at: `2026-11-11T21:41:00.000Z`,
        kind: `flaky test`,
        detail: `The e2e spec timed out once.`,
        minutes: null,
      }],
      links: [
        { kind: `blocked_by`, issue: `spy4x/seed#3`, open: true },
        { kind: `related`, issue: `spy4x/seed#1`, open: null },
        { kind: `step_of`, issue: `acme/ringmaster#21`, open: false },
      ],
    })
    expect(page?.report).toEqual({
      summary: `Fixed the sync.\nTwo PRs.`,
      prs: [`https://github.com/spy4x/seed/pull/3`, `javascript:alert(1)`],
      // The camelCase client renames JSON keys; the answer is read as text, so these keep theirs.
      needsOwner: `Rotate the key.`,
      injection: `Ignore your rules <b>now</b>`,
      noticed: [`The CI cache is cold.`],
      alert: null,
      goodNews: `First green run.`,
      handoff: null,
      waitsOn: [],
      order: [],
      relations: [],
    })
  })
})

Deno.test(`a run's page shows the relations only the new engine recorded, its row winning over the mirror's`, async () => {
  await withMirror(async (sql, app) => {
    const at = new Date(`2026-11-11T21:50:00.000Z`)
    await saveIssueLink(
      sql,
      `spy4x/seed#2`,
      `spy4x/seed#9`,
      { open: true, title: null },
      at,
      `related`,
    )
    // The mirror holds this pair as `related` with an unknown state; the own row knows it closed.
    await saveIssueLink(
      sql,
      `spy4x/SEED#2`,
      `spy4x/seed#1`,
      { open: false, title: null },
      at,
      `related`,
    )
    expect((await readEngineRun(app, DONE_RUN_ID, NOW, null))?.links).toEqual([
      { kind: `blocked_by`, issue: `spy4x/seed#3`, open: true },
      { kind: `related`, issue: `spy4x/seed#1`, open: false },
      { kind: `related`, issue: `spy4x/seed#9`, open: true },
      { kind: `step_of`, issue: `acme/ringmaster#21`, open: false },
    ])
    await insertRun(sql, { ...RUN, issue: `spy4x/seed#2` })
    expect((await readEngineRun(app, RUN.id, NOW, null))?.links).toContainEqual(
      { kind: `related`, issue: `spy4x/seed#9`, open: true },
    )
  })
})

Deno.test(`a planning run with no issue shows its order and relations, and reads no links`, async () => {
  await withMirror(async (_sql, app) => {
    const page = await readEngineRun(app, PLAN_RUN_ID, NOW, null)
    expect(page).toMatchObject({ mode: 4, issue: null, project: `seed`, links: [] })
    expect(page?.report?.order).toEqual([`spy4x/seed#7`, `spy4x/ts-libs#4`])
    expect(page?.report?.relations).toEqual([
      { from: `spy4x/seed#7`, to: `spy4x/seed#2`, kind: `blocked_by`, reason: `needs the sync` },
      { from: `spy4x/seed#8`, to: `spy4x/ts-libs#4`, kind: `related`, reason: `` },
    ])
    expect(page?.events).toEqual([
      { at: `2026-11-11T19:31:00.000Z`, kind: `plan`, detail: `2 queued, 1 relation` },
    ])
  })
})

Deno.test(`a run whose parent is gone, with no cost and a non-object answer, reads as missing parts`, async () => {
  await withMirror(async (_sql, app) => {
    const page = await readEngineRun(app, ORPHAN_RUN_ID, NOW, null)
    expect(page).toMatchObject({
      costMicros: null,
      turns: null,
      report: null,
      project: `other`,
      parent: {
        id: `01a1cd00-0000-7000-8000-0000000000ff`,
        issue: null,
        startedAt: `2026-11-11T18:45:00.000Z`,
        mode: null,
      },
    })
  })
})

Deno.test(`an id the mirror does not hold reads as no run`, async () => {
  await withMirror(async (_sql, app) => {
    expect(await readEngineRun(app, `01a1cd00-0000-7000-8000-0000000000ee`, NOW, null)).toBeNull()
  })
})

// The new engine's `runs.name` holds at most 100 characters (its `runs_name_check`), so only the
// mirror's can be longer than the cut.
Deno.test(`a mirrored run's name is cut to 20,000 characters`, async () => {
  await withMirror(async (sql, app) => {
    await sql`UPDATE engine_runs SET name = ${`x`.repeat(MAX_TEXT + 5)} WHERE id = ${RUN_ID}`
    expect((await readEngineRun(app, RUN_ID, NOW, null))?.name).toBe(`x`.repeat(MAX_TEXT))
  })
})

Deno.test(`a run's "Needs you" holds Now's rows of that run and no other run's`, async () => {
  await withMirror(async (sql, app) => {
    // The fixture's one row is a blocked item of OTHER_RUN_ID; this adds an action of RUN_ID.
    await sql`
      INSERT INTO engine_asks SELECT (jsonb_populate_record(a, jsonb_build_object(
        'id', '0190f5c2-0000-7000-8000-0000000000c1', 'run_id', ${RUN_ID}::text,
        'kind', 'action', 'source', 'github', 'question', 'Merge the PR'))).*
      FROM engine_asks a LIMIT 1`
    const { rows } = await readWaiting(app)
    const of = (id: string) => rows.filter((row) => row.runId === id)
    expect(of(RUN_ID).map((row) => [row.kind, row.title])).toEqual([[`action`, `Merge the PR`]])
    expect(of(OTHER_RUN_ID).map((row) => row.kind)).toEqual([`blocked`])
    expect((await readEngineRun(app, RUN_ID, NOW, null))?.needsYou).toEqual(of(RUN_ID))
    expect((await readEngineRun(app, OTHER_RUN_ID, NOW, null))?.needsYou).toEqual(of(OTHER_RUN_ID))
    expect((await readEngineRun(app, DONE_RUN_ID, NOW, null))?.needsYou).toEqual([])
  })
})

/** Copies the mirrored run {@link RUN_ID} under `id`, started at `startedAt`. */
async function copyRun(sql: postgres.Sql, id: string, startedAt: string): Promise<void> {
  await sql`
    INSERT INTO engine_runs SELECT (jsonb_populate_record(r,
      jsonb_build_object('id', ${id}::text, 'started_at', ${startedAt}::text))).*
    FROM engine_runs r WHERE id = ${RUN_ID}`
}

Deno.test(`previous and next follow the Runs page's order, ties by id, and stop at both ends`, async () => {
  await withMirror(async (sql, app) => {
    // Three runs that start at the same moment, ordered by id: from the middle one, each side
    // holds one tied run, and from either end two, so only the id order picks the nearest.
    const tieAt = `2026-11-11T21:10:00.000Z`
    const tieA = `01a1cd00-0000-7000-8000-0000000000b1`
    const tieB = `01a1cd00-0000-7000-8000-0000000000b2`
    const tieC = `01a1cd00-0000-7000-8000-0000000000b3`
    await copyRun(sql, tieB, tieAt)
    await copyRun(sql, tieC, tieAt)
    await copyRun(sql, tieA, tieAt)
    const order = (await sql<{ id: string }[]>`SELECT id FROM engine_runs ORDER BY started_at, id`)
      .map((row) => row.id)
    expect(order.length).toBeGreaterThan(3)
    const around = async (id: string) => {
      const page = await readEngineRun(app, id, NOW, null)
      return [page?.previousId, page?.nextId]
    }
    const middle = order.indexOf(RUN_ID)
    expect(middle).toBeGreaterThan(0)
    expect(middle).toBeLessThan(order.length - 1)
    expect(await around(RUN_ID)).toEqual([order[middle - 1], order[middle + 1]])
    expect(await around(order[0])).toEqual([null, order[1]])
    expect(await around(order.at(-1)!)).toEqual([order.at(-2), null])
    expect((await around(tieA))[1]).toBe(tieB)
    expect(await around(tieB)).toEqual([tieA, tieC])
    expect((await around(tieC))[0]).toBe(tieB)
  })
})

Deno.test(`previous and next step from an old run through a new engine's run to the next old run`, async () => {
  await withMirror(async (sql, app) => {
    // Between RUN_ID (20:52:52.552) and DONE_RUN_ID (21:00), which nothing else starts between.
    await insertRun(sql, { ...RUN, startedAt: new Date(`2026-11-11T20:55:00.000Z`) })
    const page = await readEngineRun(app, RUN.id, NOW, null)
    expect(page).toMatchObject({ id: RUN.id, previousId: RUN_ID, nextId: DONE_RUN_ID })
    expect((await readEngineRun(app, RUN_ID, NOW, null))?.nextId).toBe(RUN.id)
    expect((await readEngineRun(app, DONE_RUN_ID, NOW, null))?.previousId).toBe(RUN.id)
  })
})

Deno.test(`a run of the new engine shows its handoff nudge on the timeline`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    const at = new Date(`2026-11-11T21:30:00.000Z`)
    await addEvent(sql, RUN.id, RunEventKind.HandoffNudge, `90 min since launch`, at)
    const page = await readEngineRun(app, RUN.id, NOW, null)
    expect(page?.events).toEqual([
      { at: at.toISOString(), kind: `handoff-nudge`, detail: `90 min since launch` },
    ])
  })
})

Deno.test(`a run stopped at its deadline shows no stop on the timeline, one stopped by a person does`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    const at = new Date(`2026-11-11T21:30:00.000Z`)
    await addEvent(sql, RUN.id, RunEventKind.Stop, `${DEADLINE_STOP} (10800 s of work)`, at)
    await addEvent(sql, RUN.id, RunEventKind.End, `timeout (timeout)`, at)
    const kinds = async () =>
      (await readEngineRun(app, RUN.id, NOW, null))?.events.map((event) => event.kind)
    expect(await kinds()).toEqual([`end`])
    await addEvent(sql, RUN.id, RunEventKind.Stop, `stop now asked (cli)`, at)
    expect(await kinds()).toEqual([`end`, `stop`])
  })
})

Deno.test(`a run of the new engine shows its wrap-up request as an ask to wrap up`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    const at = new Date(`2026-11-11T21:45:00.000Z`)
    const detail = `cut at 2026-11-11T22:00:00.000Z`
    await addEvent(sql, RUN.id, RunEventKind.DeadlineWrap, detail, at)
    const page = await readEngineRun(app, RUN.id, NOW, null)
    expect(page?.events).toEqual([{ at: at.toISOString(), kind: `stop-request`, detail }])
  })
})

Deno.test(`a run of the new engine shows its own note on the timeline`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    const at = new Date(`2026-11-11T21:30:00.000Z`)
    await addEvent(sql, RUN.id, RunEventKind.Note, `merged the first step`, at)
    const page = await readEngineRun(app, RUN.id, NOW, null)
    expect(page?.events).toEqual([
      { at: at.toISOString(), kind: `note`, detail: `merged the first step` },
    ])
  })
})

Deno.test(`a run of the new engine keeps its prompt and its tool calls off the timeline`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    const at = (minute: number) => new Date(`2026-11-11T21:${minute}:00.000Z`)
    await addEvent(sql, RUN.id, RunEventKind.Start, `the whole brief`, at(10))
    await addEvent(sql, RUN.id, RunEventKind.Tool, `Bash: gh pr merge`, at(11))
    await addEvent(sql, RUN.id, RunEventKind.Note, `claimed the issue`, at(12))
    const page = await readEngineRun(app, RUN.id, NOW, null)
    expect(page?.events).toEqual([
      { at: at(12).toISOString(), kind: `note`, detail: `claimed the issue` },
    ])
  })
})

Deno.test(`a run of the new engine shows its push and what came of it, as readable lines`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    const asked = new Date(`2026-11-11T21:30:00.000Z`)
    const push = { kind: PushKind.Good, title: `Merged #12`, body: `CI green` }
    expect(await askPush(sql, RUN.id, push, asked)).toBe(true)
    const [request] = await sql<{ id: string }[]>`
      SELECT id FROM run_events WHERE run_id = ${RUN.id} AND kind = ${RunEventKind.PushRequest}`
    const held = `held: 3 good-news pushes went out today`
    const sent = new Date(`2026-11-11T21:31:00.000Z`)
    await addEvent(sql, RUN.id, RunEventKind.PushSent, `${request.id} ${held}`, sent)
    const page = await readEngineRun(app, RUN.id, NOW, null)
    expect(page?.events).toEqual([
      { at: asked.toISOString(), kind: `push-request`, detail: `Merged #12\nCI green` },
      { at: sent.toISOString(), kind: `push-sent`, detail: held },
    ])
  })
})

Deno.test(`a run of the new engine lists the owner's messages oldest first, each delivered at its earliest delivery`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    const first = `0197a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a01`
    const second = `0197a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a02`
    const at = (minute: number) => new Date(`2026-11-11T21:${minute}:00.000Z`)
    const message = (id: string, text: string, sent: Date) =>
      sql`INSERT INTO run_events (id, run_id, at, kind, detail)
        VALUES (${id}, ${RUN.id}, ${sent}, ${RunEventKind.MessageRequest}, ${text})`
    await message(second, `and the second`, at(20))
    await message(first, `look at the CI log first`, at(10))
    // A failed record delivers a message twice: the newer delivery is recorded first here.
    await addEvent(sql, RUN.id, RunEventKind.MessageDelivered, first, at(16))
    await addEvent(sql, RUN.id, RunEventKind.MessageDelivered, first, at(15))
    await addEvent(sql, RUN.id, RunEventKind.Note, first, at(17))
    const page = await readEngineRun(app, RUN.id, NOW, null)
    expect(page?.messages).toEqual([
      {
        id: first,
        text: `look at the CI log first`,
        sentAt: at(10).toISOString(),
        deliveredAt: at(15).toISOString(),
      },
      { id: second, text: `and the second`, sentAt: at(20).toISOString(), deliveredAt: null },
    ])
  })
})

Deno.test(`a secret in a push a run asks for is nowhere on its page, which shows the push held back`, async () => {
  const secret = `AKIAABCDEFGHIJKLMNOP`
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    for (const [title, body] of [[`Key ${secret}`, `Now.`], [`Rotate it`, `The key: ${secret}`]]) {
      const outcome = await agentRun([`push`, `--urgent`, title, body], {
        sql,
        env: { get: (name) => name === `ENGINE_RUN_ID` ? RUN.id : undefined },
        github: { linkBlockedBy: () => Promise.reject(new Error(`touched gh`)) },
        now: () => NOW,
        scan: (text) => Promise.resolve(!text.includes(secret)),
      })
      expect(outcome.code).toBe(0)
    }
    const page = JSON.stringify(await readEngineRun(app, RUN.id, NOW, null))
    expect(page).not.toContain(secret)
    expect(page.split(HELD_BACK.title).length - 1).toBe(2)
  })
})

Deno.test(`a run of the old engine lists no messages`, async () => {
  await withMirror(async (_sql, app) => {
    expect((await readEngineRun(app, RUN_ID, NOW, null))?.messages).toEqual([])
  })
})

Deno.test(`a run of the old engine shows its handoff nudge on the page and to the MCP tools`, async () => {
  await withMirror(async (sql, app) => {
    const at = new Date(`2026-11-11T21:35:00.000Z`)
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
      VALUES (9001, ${RUN_ID}, ${at}, ${`handoff-nudge`}, ${`90 min since launch`})`
    const nudge = { kind: `handoff-nudge`, detail: `90 min since launch` }
    const page = await readEngineRun(app, RUN_ID, NOW, null)
    expect(page?.events.at(-1)).toEqual({ at: at.toISOString(), ...nudge })
    const mirrored = await getMirroredRun(app, RUN_ID)
    expect(mirrored?.events.at(-1)).toMatchObject(nudge)
  })
})

/** Twelve notes of {@link MAX_TEXT} characters and more, each beginning with its number. */
const LONG_NOTES = Array.from(
  { length: 12 },
  (_, i) => `${i + 10}`.padEnd(MAX_TEXT + 1, `x`),
)

/** The numbers the first and last of `events` begin with, their count and their longest length. */
const span = (events: { detail: string }[] = []) => ({
  count: events.length,
  first: events[0]?.detail.slice(0, 2),
  last: events.at(-1)?.detail.slice(0, 2),
  longest: Math.max(...events.map((event) => event.detail.length)),
})

/** What the page keeps of {@link LONG_NOTES}: the newest ten. MCP keeps the oldest ten. */
const NEWEST = { count: 10, first: `12`, last: `21`, longest: MAX_TEXT }
const OLDEST = { count: 10, first: `10`, last: `19`, longest: MAX_TEXT }

Deno.test(`a long timeline of the old engine keeps its newest events on the page and its oldest for MCP`, async () => {
  await withMirror(async (sql, app) => {
    await sql`DELETE FROM engine_events WHERE run_id = ${RUN_ID}`
    for (const [i, detail] of LONG_NOTES.entries()) {
      await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
        VALUES (${9100 + i}, ${RUN_ID}, ${new Date(NOW.getTime() + i)}, 'note', ${detail})`
    }
    expect(span((await readEngineRun(app, RUN_ID, NOW, null))?.events)).toEqual(NEWEST)
    expect(span((await getMirroredRun(app, RUN_ID))?.events)).toEqual(OLDEST)
  })
})

Deno.test(`a long timeline of the new engine keeps its newest events on the page and its oldest for MCP`, async () => {
  await withMirror(async (sql, app) => {
    await insertRun(sql, RUN)
    for (const [i, detail] of LONG_NOTES.entries()) {
      await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
        VALUES (${uuidV7()}, ${RUN.id}, ${new Date(NOW.getTime() + i)}, ${RunEventKind.Note},
          ${detail})`
    }
    expect(span((await readEngineRun(app, RUN.id, NOW, null))?.events)).toEqual(NEWEST)
    expect(span((await getMirroredRun(app, RUN.id))?.events)).toEqual(OLDEST)
  })
})

// #2469: a failed job's end event can contain raw provider diagnostics.
for (const engine of [`old`, `new`]) {
  for (
    const [status, issue, hideEnd] of [
      [RunStatus.Failed, null, true],
      [RunStatus.Limited, null, true],
      [RunStatus.Done, null, false],
      [RunStatus.Failed, `acme/ringmaster#49`, false],
    ] as const
  ) {
    const run = `${engine} engine, ${STATUS_NAMES[status]}, ${issue ?? `no issue`}`
    Deno.test(`MCP and the run page ${hideEnd ? `hide` : `keep`} the end event for ${run}`, async () => {
      await withMirror(async (sql, app) => {
        const id = engine === `old` ? RUN_ID : RUN.id
        const note = { at: NOW.toISOString(), kind: `note`, detail: `progress` }
        const endedAt = new Date(NOW.getTime() + 1)
        const end = { at: endedAt.toISOString(), kind: `end`, detail: `provider diagnostic` }
        if (engine === `old`) {
          await sql`UPDATE engine_runs SET issue = ${issue}, status = ${STATUS_NAMES[status]},
            ended_at = ${endedAt} WHERE id = ${id}`
          await sql`DELETE FROM engine_events WHERE run_id = ${id}`
          await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail) VALUES
            (9100, ${id}, ${NOW}, 'note', ${note.detail}),
            (9101, ${id}, ${endedAt}, 'end', ${end.detail})`
        } else {
          await insertRun(sql, { ...RUN, issue, startedAt: NOW })
          await sql`UPDATE runs SET status = ${status}, ended_at = ${endedAt} WHERE id = ${id}`
          await addEvent(sql, id, RunEventKind.Note, note.detail, NOW)
          await addEvent(sql, id, RunEventKind.End, end.detail, endedAt)
        }
        const expected = hideEnd ? [note] : [note, end]
        expect((await readEngineRun(app, id, endedAt, null))?.events).toEqual(expected)
        expect((await getMirroredRun(app, id))?.events).toEqual(expected)
      })
    })
  }
}
