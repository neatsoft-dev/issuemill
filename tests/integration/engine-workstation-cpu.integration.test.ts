import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { UserRole } from "@domain/identity"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import {
  readWorkstationCpu,
  recordWorkstationCpu,
  retryWorkstationCpu,
  setWorkstationCpu,
} from "@server/engine-settings/workstation-cpu.ts"
import { engineCalls } from "./engine-calls.ts"
import { migratedSchema } from "./migrated-schema.ts"

const initial = { selection: `automatic`, focus: 100, normal: 100, away: 100 } as const
const manual = { selection: `focus`, focus: 12.25, normal: 52.5, away: 78.75 } as const
const actor = { userId: 1, requestId: uuidV7() }
const { withSchema } = migratedSchema({
  max: 3,
  appMax: 2,
  seed: async (sql) => {
    await sql`WITH u AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, role) SELECT id, ${UserRole.ADMIN} FROM u`
  },
})

Deno.test(`workstation CPU defaults to automatic full capacity without an applied budget`, async () => {
  await withSchema(async (sql) => {
    expect(await readWorkstationCpu(sql)).toEqual({
      settings: initial,
      lastPercent: null,
      configured: false,
      generation: 0,
    })
    expect(await sql`SELECT * FROM engine_workstation_cpu`).toHaveLength(0)
  })
})

for (const lastPercent of [null, 25.25]) {
  Deno.test(`workstation CPU first explicit defaults activate once with lastPercent ${lastPercent}`, async () => {
    await withSchema(async (sql) => {
      if (lastPercent !== null) await recordWorkstationCpu(sql, lastPercent)
      expect((await setWorkstationCpu(sql, initial, initial, actor)).outcome).toBe(`set`)
      expect(await readWorkstationCpu(sql)).toEqual({
        settings: initial,
        lastPercent,
        configured: true,
        generation: 1,
      })
      expect((await setWorkstationCpu(sql, initial, initial, actor)).outcome).toBe(`unchanged`)
      expect(await sql`SELECT details FROM audit_events`).toEqual([{
        details: { old: initial, new: initial },
      }])
    })
  })
}

Deno.test(`workstation CPU command audits the signed-in administrator and refuses stale edits`, async () => {
  await withSchema(async (sql, app) => {
    const call = engineCalls(app, 1, () => new Date())
    const name = `engine.workstation_cpu.set`
    const body = { value: manual, expected: initial }
    const saved = await call(name, body)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ previous: initial, settings: manual })
    const stale = await call(name, { ...body, value: initial })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({
      error: { reason: `WORKSTATION_CPU_CHANGED`, details: { current: manual } },
    })
    await sql`UPDATE users SET role = ${UserRole.OPERATOR} WHERE id = 1`
    expect((await call(name, {})).status).toBe(403)
    expect((await readWorkstationCpu(sql)).settings).toEqual(manual)
    const audit = await sql`SELECT actor_user_id, request_id FROM audit_events`
    expect(audit).toHaveLength(1)
    expect(audit[0].actor_user_id).toBe(1)
    expect(audit[0].request_id).toMatch(/^[0-9a-f-]{36}$/)
  })
})

Deno.test(`workstation CPU survives a group switch on a new connection and announces one audited edit`, async () => {
  await withSchema(async (sql, app, schema) => {
    const first = uuidV7()
    const next = uuidV7()
    await sql`INSERT INTO groups (id, name, owner_user_id) VALUES (${first}, 'A', 1), (${next}, 'B', 1)`
    await sql`INSERT INTO user_settings (user_id, selected_group_id) VALUES (1, ${first})`
    const seen: string[] = []
    const marker = Promise.withResolvers<void>()
    await sql.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      if (payload === `end`) marker.resolve()
      else seen.push(payload)
    })
    expect(await setWorkstationCpu(sql, manual, initial, actor)).toEqual({
      outcome: `set`,
      change: { previous: initial, settings: manual },
    })
    await sql`UPDATE user_settings SET selected_group_id = ${next} WHERE user_id = 1`
    expect(await readWorkstationCpu(app)).toEqual({
      settings: manual,
      lastPercent: null,
      configured: true,
      generation: 1,
    })
    expect(
      await sql`SELECT event_kind, entity_type, actor_user_id, request_id, details FROM audit_events`,
    ).toEqual([{
      event_kind: `engine.workstation_cpu_set`,
      entity_type: `engine`,
      actor_user_id: 1,
      request_id: actor.requestId,
      details: { old: initial, new: manual },
    }])
    await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, 'end')`
    const timer = setTimeout(() => marker.reject(new Error(`missing marker`)), 5000)
    try {
      await marker.promise
      expect(seen.map((payload) => JSON.parse(payload))).toEqual([{ changed: 1, schema }])
    } finally {
      clearTimeout(timer)
    }
  })
})

for (
  const [name, value, outcome] of [
    [`retry`, manual, `unchanged`],
    [`stale edit`, { ...manual, normal: 80 }, `changed`],
  ] as const
) {
  Deno.test(`workstation CPU ${name} leaves the stored row and audit untouched`, async () => {
    await withSchema(async (sql) => {
      await setWorkstationCpu(sql, manual, initial, actor)
      const before = await sql`SELECT xmin, * FROM engine_workstation_cpu`
      expect((await setWorkstationCpu(sql, value, initial, actor)).outcome).toBe(outcome)
      expect(await sql`SELECT xmin, * FROM engine_workstation_cpu`).toEqual(before)
      expect(await sql`SELECT id FROM audit_events`).toHaveLength(1)
    })
  })
}

Deno.test(`workstation CPU rejects invalid edits and expectations even on retries`, async () => {
  await withSchema(async (sql) => {
    for (const bad of [{ ...initial, extra: true }, { ...initial, away: 0 }]) {
      await expect(setWorkstationCpu(sql, bad, initial, actor)).rejects.toThrow()
      await expect(setWorkstationCpu(sql, initial, bad, actor)).rejects.toThrow()
    }
    expect(await sql`SELECT * FROM engine_workstation_cpu`).toHaveLength(0)
    expect(await sql`SELECT * FROM audit_events`).toHaveLength(0)
  })
})

Deno.test(`workstation CPU concurrent first edits have one winner and retain the applied budget`, async () => {
  await withSchema(async (sql, app) => {
    const other = { ...manual, selection: `away` } as const
    let settled: Promise<unknown> | undefined
    const { writes } = await app.begin(async (tx) => {
      // Allow both edits to read the empty table, but hold back every insert.
      await tx`LOCK TABLE engine_workstation_cpu IN SHARE MODE`
      const writes = [
        setWorkstationCpu(sql, manual, initial, actor),
        setWorkstationCpu(sql, other, initial, actor),
        recordWorkstationCpu(sql, 36.5),
      ] as const
      settled = Promise.allSettled(writes)
      const deadline = Date.now() + 15000
      while (Date.now() < deadline) {
        const waiting = await app`SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`
        if (waiting.length === writes.length) return { writes }
        await tx`SELECT pg_sleep(0.05)`
      }
      throw new Error(`The CPU edits and budget write did not all reach a lock`)
    }).finally(async () => await settled)
    const [a, b] = await Promise.all(writes)
    const winner = a.outcome === `set` ? manual : other
    expect([a.outcome, b.outcome].sort()).toEqual([`changed`, `set`])
    expect(a.outcome === `set` ? b : a).toEqual({ outcome: `changed`, current: winner })
    expect(await readWorkstationCpu(sql)).toEqual({
      settings: winner,
      lastPercent: 36.5,
      configured: true,
      generation: 1,
    })
    expect(await sql`SELECT id FROM audit_events`).toHaveLength(1)
  })
})

Deno.test(`workstation CPU rolls back a preference change if its audit fails`, async () => {
  await withSchema(async (sql) => {
    await expect(setWorkstationCpu(sql, manual, initial, { ...actor, userId: -1 })).rejects.toThrow(
      `foreign key`,
    )
    expect(await sql`SELECT * FROM engine_workstation_cpu`).toHaveLength(0)
  })
})

Deno.test(`workstation CPU remembers applied budgets independently of edits, pause and pressure`, async () => {
  await withSchema(async (sql, app) => {
    await sql`INSERT INTO engine_pause (reason) VALUES ('break')`
    await sql`INSERT INTO engine_load_limits (pressure) VALUES (40)`
    await recordWorkstationCpu(sql, 25.25)
    expect(await readWorkstationCpu(app)).toEqual({
      settings: initial,
      lastPercent: 25.25,
      configured: false,
      generation: 0,
    })
    await setWorkstationCpu(app, manual, initial, actor)
    expect(await readWorkstationCpu(sql)).toEqual({
      settings: manual,
      lastPercent: 25.25,
      configured: true,
      generation: 1,
    })
    await recordWorkstationCpu(app, 100)
    expect(await readWorkstationCpu(sql)).toEqual({
      settings: manual,
      lastPercent: 100,
      configured: true,
      generation: 1,
    })
    expect(await sql`SELECT reason FROM engine_pause`).toEqual([{ reason: `break` }])
    expect(await sql`SELECT pressure FROM engine_load_limits`).toEqual([{ pressure: 40 }])
    expect(await sql`SELECT id FROM audit_events`).toHaveLength(1)
  })
})

Deno.test(`workstation CPU rejects invalid applied percentages without replacing the last budget`, async () => {
  await withSchema(async (sql) => {
    await recordWorkstationCpu(sql, 22)
    for (const bad of [NaN, Infinity, -1, 0, 101]) {
      await expect(recordWorkstationCpu(sql, bad)).rejects.toThrow(RangeError)
    }
    expect((await readWorkstationCpu(sql)).lastPercent).toBe(22)
  })
})

Deno.test(`workstation CPU retry bumps generation, audits, announces and leaves policy unchanged`, async () => {
  await withSchema(async (sql, app, schema) => {
    const seen: string[] = []
    const marker = Promise.withResolvers<void>()
    await sql.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      if (payload === `end`) marker.resolve()
      else if (JSON.parse(payload).schema === schema) seen.push(payload)
    })

    // Unconfigured retry keeps configured: false and default policy.
    expect(await retryWorkstationCpu(sql, initial, actor)).toEqual({
      outcome: `retried`,
      result: { settings: initial, generation: 1 },
    })
    expect(await readWorkstationCpu(app)).toEqual({
      settings: initial,
      lastPercent: null,
      configured: false,
      generation: 1,
    })

    await setWorkstationCpu(sql, manual, initial, actor)
    await recordWorkstationCpu(sql, 40)
    const [before] = await sql`
      SELECT selection, focus, normal, away, last_percent, updated_by, updated_at, generation
      FROM engine_workstation_cpu`

    const call = engineCalls(app, 1, () => new Date())
    const key = uuidV7()
    const first = await call(`engine.workstation_cpu.retry`, { expected: manual }, { key })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ settings: manual, generation: 3 })

    // Duplicate idempotencyKey returns cached result without double-bumping or double-auditing.
    const dup = await call(`engine.workstation_cpu.retry`, { expected: manual }, { key })
    expect(dup.status).toBe(200)
    expect(await dup.json()).toEqual({ settings: manual, generation: 3 })

    const [after] = await sql`
      SELECT selection, focus, normal, away, last_percent, updated_by, updated_at, generation
      FROM engine_workstation_cpu`
    expect({ ...after, generation: Number(after.generation) }).toEqual({
      ...before,
      generation: 3,
    })

    const retries = await sql`
      SELECT event_kind, actor_user_id, details FROM audit_events
      WHERE event_kind = 'engine.workstation_cpu_retry' ORDER BY id`
    expect(retries).toEqual([
      {
        event_kind: `engine.workstation_cpu_retry`,
        actor_user_id: 1,
        details: { settings: initial, generation: 1 },
      },
      {
        event_kind: `engine.workstation_cpu_retry`,
        actor_user_id: 1,
        details: { settings: manual, generation: 3 },
      },
    ])

    // Stale retry is refused without writing, auditing or announcing.
    const stale = await call(`engine.workstation_cpu.retry`, { expected: initial })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({
      error: { reason: `WORKSTATION_CPU_CHANGED`, details: { current: manual } },
    })

    // Invalid payload (extra key) is refused 400.
    const bad = await call(`engine.workstation_cpu.retry`, { expected: manual, command: `reboot` })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({ error: { reason: `WORKSTATION_CPU_INVALID` } })

    // Non-admin refused 403; unauthenticated refused 401.
    await sql`UPDATE users SET role = ${UserRole.OPERATOR} WHERE id = 1`
    expect((await call(`engine.workstation_cpu.retry`, { expected: manual })).status).toBe(403)
    const anon = engineCalls(app, null, () => new Date())
    expect((await anon(`engine.workstation_cpu.retry`, { expected: manual })).status).toBe(401)

    expect((await readWorkstationCpu(sql)).generation).toBe(3)
    expect(
      await sql`SELECT id FROM audit_events WHERE event_kind = 'engine.workstation_cpu_retry'`,
    ).toHaveLength(2)

    await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, 'end')`
    const timer = setTimeout(() => marker.reject(new Error(`missing marker`)), 5000)
    try {
      await marker.promise
      // 1st retry + save + 2nd retry = 3 notices (refused calls announce nothing).
      expect(seen).toHaveLength(3)
    } finally {
      clearTimeout(timer)
    }
  })
})
