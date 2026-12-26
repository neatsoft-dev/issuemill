/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { listenForEngineChanges } from "@server/engine-mirror/change-notify.ts"
import { causeKey, sqlStandstillStore } from "@server/engine-queue/+lib.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { addEvent } from "@server/engine-runs/store.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { engineGroup, onAccount } from "./engine-groups.ts"

/**
 * The standstill step's store (docs/engine-queue.md, "Standstill pushes") on a real Postgres:
 * stretches and their causes, the one open stretch per group, and the lead runs of both run tables.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are missing rather than
 * skipping.
 */

const NOW = new Date(`2026-11-20T05:00:00.000Z`)
const HOUR = 3600_000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const X = { key: causeKey(`3 of 3 lead runs`), text: `3 of 3 lead runs` }
const Y = { key: causeKey(`held: CPU`), text: `held: CPU` }

const { withSchema } = migratedSchema({ max: 2 })

Deno.test(`a stretch opens with its cause, appends a cause, records its push and ends`, async () => {
  await withSchema(async (sql) => {
    const store = sqlStandstillStore(sql, () => NOW)
    const group = await engineGroup(sql)
    await store.start(group, ago(4 * HOUR), X)
    const [opened] = await store.open()
    expect(opened).toMatchObject({ groupId: group, startedAt: ago(4 * HOUR) })
    expect(opened.causes.map((c) => c.text)).toEqual([X.text])
    const id = await store.addCause(opened.id, Y, ago(HOUR))
    await store.markPushed(id, NOW)
    const [again] = await store.open()
    expect(again.causes.map((c) => [c.key, c.pushedAt])).toEqual([[X.key, null], [Y.key, NOW]])
    await store.end(opened.id, NOW)
    expect(await store.open()).toEqual([])
    const [row] = await sql`SELECT ended_at FROM engine_standstills WHERE id = ${opened.id}`
    expect(row.ended_at).toEqual(NOW)
  })
})

Deno.test(`a new cause, a push and an end each send one hint, and a write that changes nothing none`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const store = sqlStandstillStore(sql, () => NOW)
    const changes: number[] = []
    const stopListening = await listenForEngineChanges(sql, {
      onChange: (change) => {
        if (change.schema === schema) changes.push(change.changed)
      },
    })
    /** What the hints before a marker of our own say; hints arrive in the order of their commits. */
    const hints = async (): Promise<number[]> => {
      await sql`SELECT pg_notify('engine_change',
        json_build_object('changed', 99, 'schema', current_schema())::text)`
      for (let n = 0; !changes.includes(99) && n < 500; n++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(changes.pop()).toBe(99)
      return changes.splice(0)
    }
    try {
      await store.start(await engineGroup(sql), ago(4 * HOUR), X)
      expect(await hints()).toEqual([])
      const [{ id }] = await store.open()
      const cause = await store.addCause(id, Y, ago(HOUR))
      expect(await hints()).toEqual([1])
      await store.markPushed(cause, NOW)
      expect(await hints()).toEqual([1])
      await store.end(id, NOW)
      expect(await hints()).toEqual([1])
      await store.end(id, NOW)
      expect(await hints()).toEqual([])
    } finally {
      await stopListening()
    }
  })
})

Deno.test(`a group holds one open stretch at most, and a second start adds nothing`, async () => {
  await withSchema(async (sql) => {
    const store = sqlStandstillStore(sql, () => NOW)
    const group = await engineGroup(sql)
    await store.start(group, ago(HOUR), X)
    await store.start(group, NOW, Y)
    const open = await store.open()
    expect(open).toHaveLength(1)
    expect(open[0].causes.map((c) => c.text)).toEqual([X.text])
    await expect(
      sql`INSERT INTO engine_standstills (id, group_id, started_at)
        VALUES (${uuidV7()}, ${group}, ${NOW})`,
    ).rejects.toThrow(`engine_standstills_one_open`)
    await store.end(open[0].id, NOW)
    await store.start(group, NOW, Y)
    expect((await store.open())[0].causes.map((c) => c.text)).toEqual([Y.text])
  })
})

Deno.test(`the slot runs read lead runs of both run tables, running or started since`, async () => {
  await withSchema(async (sql) => {
    const store = sqlStandstillStore(sql, () => NOW)
    await onAccount(sql, `shop`, `personal`)
    const ownRun = (issue: string, mode: number, status: number, started: Date) =>
      sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
          max_turns, started_at, ended_at, status, issue, estimate_micros)
        VALUES (${uuidV7()}, 'lead', ${mode}, 'opus', 'medium', '/home/u/sync/code', 600, 1000000,
          10, ${started}, ${status === 1 ? null : started}, ${status}, ${issue}, 0)`
    const oldRun = (project: string, mode: number, status: string, started: Date) =>
      sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
          budget_micros, max_turns, allow, started_at, status, project)
        VALUES (${uuidV7()}, 'lead', ${mode}, 'opus', 'medium', '/home/u/sync/code', 600, 1000000,
          10, '[]', ${started}, ${status}, ${project})`
    // The new engine's: one finished since, one running from long ago, one too old, one a read run.
    await ownRun(`acme/shop#1`, 3, 2, ago(HOUR))
    await ownRun(`acme/shop#2`, 4, 1, ago(10 * HOUR))
    await ownRun(`acme/shop#3`, 3, 2, ago(10 * HOUR))
    await ownRun(`acme/shop#4`, 1, 2, ago(HOUR))
    // The old engine's: one running, one finished too long ago.
    await oldRun(`blog`, 3, `running`, ago(10 * HOUR))
    await oldRun(`blog`, 3, `done`, ago(10 * HOUR))
    // A start that failed leaves a failed row with no End event: no run. One that ran and then
    // failed has its End event.
    await ownRun(`acme/shop#5`, 3, RunStatus.Failed, ago(HOUR))
    await ownRun(`acme/shop#6`, 3, RunStatus.Failed, ago(HOUR))
    const [ran] = await sql<{ id: string }[]>`SELECT id FROM runs WHERE issue = 'acme/shop#6'`
    await addEvent(sql, ran.id, RunEventKind.End, `failed`, ago(HOUR))
    const runs = await store.slotRuns(ago(2 * HOUR))
    const seen = runs.map((r) => [r.project, r.issue, r.running]).sort((a, b) =>
      String(a[1]).localeCompare(String(b[1]))
    )
    expect(seen).toEqual([
      [`shop`, `acme/shop#1`, false],
      [`shop`, `acme/shop#2`, true],
      [`shop`, `acme/shop#6`, false],
      [`blog`, null, true],
    ])
  })
})

Deno.test(`the store reads live projects, their groups and red mains`, async () => {
  await withSchema(async (sql) => {
    const store = sqlStandstillStore(sql, () => NOW)
    await onAccount(sql, `shop`, `personal`)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', false, ${NOW})`
    await sql`INSERT INTO tick_red_mains (repo, pipeline, issue) VALUES ('acme/shop', 7, NULL)`
    expect([...await store.live()]).toEqual([`shop`])
    expect((await store.groups()).get(`shop`)?.group.id).toBe(await engineGroup(sql))
    expect(await store.redMains()).toEqual([{ repo: `acme/shop`, issue: null }])
    expect((await store.holds()).has(`shop`)).toBe(false)
  })
})
