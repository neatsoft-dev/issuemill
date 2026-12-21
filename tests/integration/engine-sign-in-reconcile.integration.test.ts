import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { LIMITED_REASON } from "@server/engine-queue/settle.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { reconcileSignInRefusals } from "@server/engine-queue/sign-in-reconcile.ts"
import { runFiles, RunStatus } from "@server/engine-runs/run.ts"
import { type FakeFiles, fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import {
  LIMIT_REFUSAL_EVENTS,
  SIGN_IN_REFUSAL_EVENTS,
} from "@server/engine-runs/testing/limit-refusal.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The reconcile of past sign-in refusals (docs/engine-runs.md) on a real Postgres with every
 * migration applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const RUNS_DIR = `/state/runs`
const NOW = new Date(`2026-12-21T10:00:00.000Z`)
const BEFORE = new Date(`2026-12-20T10:00:00.000Z`)
const ISSUE = `acme/seed#1`
const REFUSED = SIGN_IN_REFUSAL_EVENTS.join(`\n`)
const NORMAL =
  `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"on it"}]}}`

const { withSchema } = migratedSchema({ max: 4 })

/** Sets up an empty queue and a fake files port; `body` gets them. */
async function scenario(
  body: (sql: postgres.Sql, files: FakeFiles) => Promise<void>,
): Promise<void> {
  await withSchema(async (sql) => {
    await sql`DELETE FROM queue_items`
    await sql`DELETE FROM runs`
    await body(sql, fakeFiles())
  })
}

/** A failed Claude run on `issue` that ended at `endedAt`, with `events` as its events file. */
async function failedRun(
  sql: postgres.Sql,
  files: FakeFiles,
  over: {
    issue?: string | null
    events?: string | null
    status?: RunStatus
    provider?: number
    result?: Record<string, unknown> | null
    endedAt?: Date
  } = {},
): Promise<string> {
  const id = uuidV7()
  const events = over.events === undefined ? REFUSED : over.events
  if (events !== null) {
    files.files.set(runFiles(RUNS_DIR, id).events, new TextEncoder().encode(events))
  }
  const result = over.result === undefined ? { subtype: `success` } : over.result
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, issue, started_at, ended_at, status, provider, result)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/home/u/code', 600, 1000000, 10,
      ${over.issue === undefined ? ISSUE : over.issue}, ${BEFORE}, ${over.endedAt ?? BEFORE},
      ${over.status ?? RunStatus.Failed}, ${over.provider ?? 1},
      ${result === null ? null : sql.json(result as never)})`
  return id
}

/** A queue item on `issue`; `over` lays its state over a queued one with no attempts. */
async function item(
  sql: postgres.Sql,
  over: {
    issue?: string
    status?: QueueStatus
    attempts?: number
    reason?: string | null
    last?: number | null
  } = {},
) {
  const status = over.status ?? QueueStatus.Queued
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      attempts, last_run_status, planned_at, updated_at, run_id, lease_until)
    VALUES (${uuidV7()}, ${over.issue ?? ISSUE}, 'seed', 't', 'p1', 1, ${status},
      ${over.reason ?? null}, ${over.attempts ?? 0}, ${over.last ?? null}, ${BEFORE}, ${BEFORE},
      ${status === QueueStatus.Claimed ? uuidV7() : null},
      ${status === QueueStatus.Claimed ? NOW : null})`
}

const reconcile = (sql: postgres.Sql, files: FakeFiles, dryRun = false) =>
  reconcileSignInRefusals(sql, files, RUNS_DIR, NOW, dryRun)

const runStatus = async (sql: postgres.Sql, id: string) =>
  (await sql<{ status: number }[]>`SELECT status FROM runs WHERE id = ${id}`)[0].status

const row = async (sql: postgres.Sql, issue = ISSUE) =>
  (await sql<
    {
      status: number
      attempts: number
      reason: string | null
      last: number | null
      updatedAt: Date
    }[]
  >`SELECT status, attempts, reason, last_run_status AS last, updated_at AS "updatedAt"
    FROM queue_items WHERE issue = ${issue}`)[0]

const FAILED_NO_ANSWER = `failed: no answer`

Deno.test(`a blocked item failed only by two refused runs is queued again with no attempts`, async () => {
  await scenario(async (sql, files) => {
    const first = await failedRun(sql, files, { endedAt: new Date(BEFORE.getTime() - 1000) })
    const second = await failedRun(sql, files)
    await item(sql, {
      status: QueueStatus.Blocked,
      attempts: 2,
      reason: FAILED_NO_ANSWER,
      last: RunStatus.Failed,
    })
    const report = await reconcile(sql, files)
    expect(await runStatus(sql, first)).toBe(RunStatus.Limited)
    expect(await runStatus(sql, second)).toBe(RunStatus.Limited)
    expect(await row(sql)).toEqual({
      status: QueueStatus.Queued,
      attempts: 0,
      reason: LIMITED_REASON,
      last: RunStatus.Limited,
      updatedAt: NOW,
    })
    expect(report.runs.toSorted()).toEqual([first, second].toSorted())
    expect(report.items).toEqual([{
      issue: ISSUE,
      before: { status: QueueStatus.Blocked, attempts: 2, lastRunStatus: RunStatus.Failed },
      after: { status: QueueStatus.Queued, attempts: 0, lastRunStatus: RunStatus.Limited },
    }])
  })
})

Deno.test(`a claimed item is left as it is and reported as skipped`, async () => {
  await scenario(async (sql, files) => {
    await failedRun(sql, files)
    await item(sql, { status: QueueStatus.Claimed, attempts: 1 })
    const report = await reconcile(sql, files)
    expect(await row(sql)).toMatchObject({ status: QueueStatus.Claimed, attempts: 1 })
    expect(report.items).toEqual([])
    expect(report.skipped.map((skipped) => skipped.issue)).toEqual([ISSUE])
  })
})

Deno.test(`an item with a genuine failed attempt besides the refusal is left entirely`, async () => {
  await scenario(async (sql, files) => {
    await failedRun(sql, files, { events: NORMAL, endedAt: new Date(BEFORE.getTime() - 1000) })
    await failedRun(sql, files)
    await item(sql, {
      status: QueueStatus.Blocked,
      attempts: 2,
      reason: FAILED_NO_ANSWER,
      last: RunStatus.Failed,
    })
    await reconcile(sql, files)
    expect(await row(sql)).toEqual({
      status: QueueStatus.Blocked,
      attempts: 2,
      reason: FAILED_NO_ANSWER,
      last: RunStatus.Failed,
      updatedAt: BEFORE,
    })
  })
})

Deno.test(`an item with no attempts is left entirely though its run is set limited`, async () => {
  await scenario(async (sql, files) => {
    const id = await failedRun(sql, files)
    await item(sql, { attempts: 0, last: RunStatus.Failed })
    await reconcile(sql, files)
    expect(await runStatus(sql, id)).toBe(RunStatus.Limited)
    expect(await row(sql)).toMatchObject({ attempts: 0, last: RunStatus.Failed, updatedAt: BEFORE })
  })
})

Deno.test(`a blocked item whose reason is not a failure is left entirely`, async () => {
  for (const reason of [`asked the owner`, `design not approved`, null]) {
    await scenario(async (sql, files) => {
      await failedRun(sql, files)
      await item(sql, { status: QueueStatus.Blocked, attempts: 1, reason, last: RunStatus.Failed })
      await reconcile(sql, files)
      expect(await row(sql)).toEqual({
        status: QueueStatus.Blocked,
        attempts: 1,
        reason,
        last: RunStatus.Failed,
        updatedAt: BEFORE,
      })
    })
  }
})

Deno.test(`a blocked failed item that a later run blocked is left entirely`, async () => {
  await scenario(async (sql, files) => {
    await failedRun(sql, files)
    await failedRun(sql, files, {
      events: NORMAL,
      status: RunStatus.Blocked,
      endedAt: new Date(BEFORE.getTime() + 1000),
    })
    await item(sql, {
      status: QueueStatus.Blocked,
      attempts: 1,
      reason: FAILED_NO_ANSWER,
      last: RunStatus.Blocked,
    })
    await reconcile(sql, files)
    expect(await row(sql)).toEqual({
      status: QueueStatus.Blocked,
      attempts: 1,
      reason: FAILED_NO_ANSWER,
      last: RunStatus.Blocked,
      updatedAt: BEFORE,
    })
  })
})

Deno.test(`a queued item gets its attempt back and keeps its status, reason and last run`, async () => {
  await scenario(async (sql, files) => {
    await failedRun(sql, files)
    await item(sql, { attempts: 1, reason: `planned`, last: RunStatus.Parked })
    await reconcile(sql, files)
    expect(await row(sql)).toEqual({
      status: QueueStatus.Queued,
      attempts: 0,
      reason: `planned`,
      last: RunStatus.Parked,
      updatedAt: NOW,
    })
  })
})

Deno.test(`a dropped item whose last run was the refusal gets its attempt back and reads limited`, async () => {
  await scenario(async (sql, files) => {
    await failedRun(sql, files)
    await item(sql, { status: QueueStatus.Dropped, attempts: 1, last: RunStatus.Failed })
    await reconcile(sql, files)
    expect(await row(sql)).toMatchObject({
      status: QueueStatus.Dropped,
      attempts: 0,
      last: RunStatus.Limited,
    })
  })
})

Deno.test(`a done item whose last run was a later run keeps its last run status`, async () => {
  await scenario(async (sql, files) => {
    await failedRun(sql, files)
    await failedRun(sql, files, {
      events: NORMAL,
      status: RunStatus.Done,
      endedAt: new Date(BEFORE.getTime() + 1000),
    })
    await item(sql, { status: QueueStatus.Done, attempts: 1, last: RunStatus.Done })
    await reconcile(sql, files)
    expect(await row(sql)).toMatchObject({
      status: QueueStatus.Done,
      attempts: 0,
      last: RunStatus.Done,
    })
  })
})

Deno.test(`a refused planning run without an issue is set limited`, async () => {
  await scenario(async (sql, files) => {
    const id = await failedRun(sql, files, { issue: null })
    const report = await reconcile(sql, files)
    expect(await runStatus(sql, id)).toBe(RunStatus.Limited)
    expect(report.runs).toEqual([id])
  })
})

Deno.test(`runs that were not refused at the sign-in stay failed`, async () => {
  await scenario(async (sql, files) => {
    const stays = {
      followedByWork: await failedRun(sql, files, {
        events: [...SIGN_IN_REFUSAL_EVENTS.slice(0, 1), NORMAL].join(`\n`),
      }),
      usageLimit: await failedRun(sql, files, { events: LIMIT_REFUSAL_EVENTS.join(`\n`) }),
      otherProvider: await failedRun(sql, files, { provider: 2 }),
      mentionOnly: await failedRun(sql, files, {
        events:
          `{"type":"user","message":{"content":[{"type":"tool_result","content":"oauth_org_not_allowed"}]}}`,
      }),
      noEventsFile: await failedRun(sql, files, { events: null }),
      answered: await failedRun(sql, files, { result: { subtype: `success`, status: `failed` } }),
    }
    const report = await reconcile(sql, files)
    for (const id of Object.values(stays)) expect(await runStatus(sql, id)).toBe(RunStatus.Failed)
    expect(report.runs).toEqual([])
  })
})

Deno.test(`a dry run reports the change and writes nothing`, async () => {
  await scenario(async (sql, files) => {
    const id = await failedRun(sql, files)
    await item(sql, {
      status: QueueStatus.Blocked,
      attempts: 1,
      reason: FAILED_NO_ANSWER,
      last: RunStatus.Failed,
    })
    const report = await reconcile(sql, files, true)
    expect(report.runs).toEqual([id])
    expect(report.items.map((changed) => changed.issue)).toEqual([ISSUE])
    expect(await runStatus(sql, id)).toBe(RunStatus.Failed)
    expect(await row(sql)).toMatchObject({ status: QueueStatus.Blocked, attempts: 1 })
  })
})

Deno.test(`a second reconcile finds nothing and changes nothing`, async () => {
  await scenario(async (sql, files) => {
    await failedRun(sql, files)
    await item(sql, {
      status: QueueStatus.Blocked,
      attempts: 1,
      reason: FAILED_NO_ANSWER,
      last: RunStatus.Failed,
    })
    await reconcile(sql, files)
    const after = await row(sql)
    const again = await reconcile(sql, files)
    expect(again).toEqual({ dryRun: false, runs: [], items: [], skipped: [] })
    expect(await row(sql)).toEqual(after)
  })
})
