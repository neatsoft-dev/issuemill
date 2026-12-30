import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { UserRole } from "@domain/identity"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { sqlSettingsStore } from "@server/engine-settings/+lib.ts"
import { workstationCpuDeps } from "@server/engine-settings/workstation-cpu-controller.ts"
import {
  readWorkstationCpu,
  readWorkstationCpuStatus,
  recordWorkstationCpu,
  setWorkstationCpu,
  type WorkstationCpuStatus,
  writeWorkstationCpuStatus,
} from "@server/engine-settings/workstation-cpu.ts"
import { migratedSchema } from "./migrated-schema.ts"

const defaults = { selection: `automatic`, focus: 100, normal: 100, away: 100 } as const
const saved = { selection: `automatic`, focus: 12.5, normal: 50, away: 100 } as const
const status: WorkstationCpuStatus = {
  mode: `normal`,
  reason: `unlocked`,
  onlineCpus: 16,
  targetPercent: 62.55,
  actualCpus: 10.008,
  error: null,
}
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds))
const { withSchema } = migratedSchema({
  max: 3,
  appMax: 2,
  seed: async (sql) => {
    await sql`WITH u AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, role) SELECT id, ${UserRole.ADMIN} FROM u`
  },
})

Deno.test(`a budget the engine alone recorded is unconfigured until someone saves`, async () => {
  await withSchema(async (sql) => {
    await recordWorkstationCpu(sql, 50)
    expect((await readWorkstationCpu(sql)).configured).toBe(false)
    await setWorkstationCpu(sql, saved, defaults, { userId: 1, requestId: uuidV7() })
    expect((await readWorkstationCpu(sql)).configured).toBe(true)
  })
})

Deno.test(`a repeated status is written once, announced once and dated once a minute`, async () => {
  await withSchema(async (sql, app, schema) => {
    const seen: string[] = []
    const marker = Promise.withResolvers<void>()
    await sql.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      if (payload === `end`) marker.resolve()
      else if (JSON.parse(payload).schema === schema) seen.push(payload)
    })
    expect(await readWorkstationCpuStatus(sql)).toBeNull()
    const checkedAt = async () => (await readWorkstationCpuStatus(app))?.checkedAt
    await writeWorkstationCpuStatus(sql, status, at(0))
    const row = () => sql`SELECT xmin FROM engine_workstation_cpu_status`
    const first = await row()
    await writeWorkstationCpuStatus(sql, status, at(59))
    expect([await row(), await checkedAt()]).toEqual([first, at(0)])
    await writeWorkstationCpuStatus(sql, status, at(60))
    expect(await checkedAt()).toEqual(at(60))
    const failed = {
      ...status,
      mode: null,
      reason: `paused`,
      actualCpus: null,
      error: `no`,
    } as const
    await writeWorkstationCpuStatus(sql, failed, at(61))
    expect(await readWorkstationCpuStatus(app)).toEqual({ ...failed, checkedAt: at(61) })
    await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, 'end')`
    const timer = setTimeout(() => marker.reject(new Error(`missing marker`)), 5000)
    try {
      await marker.promise
      expect(seen).toHaveLength(2)
    } finally {
      clearTimeout(timer)
    }
  })
})

Deno.test(`engine:settings reads the policy and the stored check, the same whatever the group`, async () => {
  await withSchema(async (sql, app) => {
    const read = async () => (await sqlSettingsStore(app).read(new Date())).workstationCpu
    expect(await read()).toEqual({ settings: defaults, configured: false, status: null })
    await setWorkstationCpu(sql, saved, defaults, { userId: 1, requestId: uuidV7() })
    await writeWorkstationCpuStatus(sql, status, at(0))
    const expected = {
      settings: saved,
      configured: true,
      status: { ...status, checkedAt: at(0).toISOString() },
    }
    for (const name of [`A`, `B`]) {
      const [group] = await sql`INSERT INTO groups (id, name, owner_user_id)
        VALUES (${uuidV7()}, ${name}, 1) RETURNING id`
      await sql`INSERT INTO user_settings (user_id, selected_group_id) VALUES (1, ${group.id})
        ON CONFLICT (user_id) DO UPDATE SET selected_group_id = EXCLUDED.selected_group_id`
      expect(await read()).toEqual(expected)
    }
  })
})

Deno.test(`the controller's policy read is paused while a pause holds, not once it has ended`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('seed', FALSE, now())`
    const stop = new AbortController()
    const { store } = workstationCpuDeps(sql, stop.signal, () => {})
    expect((await store.read()).paused).toBe(false)
    await sql`INSERT INTO engine_pause (reason, until) VALUES ('break', now() + interval '1 hour')`
    expect((await store.read()).paused).toBe(true)
    await sql`UPDATE engine_pause SET until = now() - interval '1 second'`
    expect((await store.read()).paused).toBe(false)
    expect(await sql`SELECT reason FROM engine_pause`).toEqual([{ reason: `break` }])
    await store.record(25)
    await store.report(status, at(0))
    expect((await store.read()).lastPercent).toBe(25)
    expect((await readWorkstationCpuStatus(sql))?.targetPercent).toBe(62.55)
  })
})
