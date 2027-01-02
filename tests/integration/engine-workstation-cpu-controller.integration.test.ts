import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { UserRole } from "@domain/identity"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import {
  readEngineOverview,
  readEngineProject,
  scopedOverview,
} from "@server/engine-overview/read-overview.ts"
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
import { accountInGroup, onAccount } from "./engine-groups.ts"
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
  observedGeneration: 1,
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
    expect(await read()).toEqual({
      settings: defaults,
      configured: false,
      generation: 0,
      status: null,
    })
    await setWorkstationCpu(sql, saved, defaults, { userId: 1, requestId: uuidV7() })
    await writeWorkstationCpuStatus(sql, status, at(0))
    const expected = {
      settings: saved,
      configured: true,
      generation: 1,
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

Deno.test(`older observedGeneration cannot overwrite newer status and same error on new generation announces`, async () => {
  await withSchema(async (sql, app, schema) => {
    const seen: string[] = []
    const marker = Promise.withResolvers<void>()
    await sql.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      if (payload === `end`) marker.resolve()
      else if (JSON.parse(payload).schema === schema) seen.push(payload)
    })

    const failedGen1: WorkstationCpuStatus = { ...status, error: `no bus`, observedGeneration: 1 }
    await writeWorkstationCpuStatus(sql, failedGen1, at(0))

    // Same error message with higher observedGeneration announces a live change.
    const failedGen2: WorkstationCpuStatus = { ...status, error: `no bus`, observedGeneration: 2 }
    await writeWorkstationCpuStatus(sql, failedGen2, at(1))
    expect(await readWorkstationCpuStatus(app)).toEqual({ ...failedGen2, checkedAt: at(1) })

    // Out-of-order older observedGeneration cannot overwrite status OR bump checked_at.
    const older: WorkstationCpuStatus = { ...status, error: null, observedGeneration: 1 }
    await writeWorkstationCpuStatus(sql, older, at(120))
    expect(await readWorkstationCpuStatus(app)).toEqual({ ...failedGen2, checkedAt: at(1) })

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

Deno.test(`two groups read identical workstationCpu and host-wide runningCount without leaking other runs`, async () => {
  await withSchema(async (sql, app) => {
    const groupA = uuidV7()
    const groupB = uuidV7()
    await sql`INSERT INTO groups (id, name, owner_user_id)
      VALUES (${groupA}, 'A', 1), (${groupB}, 'B', 1)`
    await accountInGroup(sql, `acct-a`, groupA)
    await accountInGroup(sql, `acct-b`, groupB)
    await sql`INSERT INTO projects_added (name, repo)
      VALUES ('proj-a', 'acme/proj-a'), ('proj-b', 'acme/proj-b')`
    await onAccount(sql, `proj-a`, `acct-a`)
    await onAccount(sql, `proj-b`, `acct-b`)
    const runA = uuidV7()
    const runB = uuidV7()
    await sql`INSERT INTO engine_runs
      (id, name, mode, model, effort, deadline_sec, budget_micros, max_turns, allow, issue, cwd,
        status, started_at) VALUES
      (${runA}, 'run a', 1, 'sonnet', 'medium', 600, 1000000, 10, '[]'::jsonb,
        'acme/proj-a#1', '/work/proj-a', 'running', ${at(0)}),
      (${runB}, 'secret-b', 1, 'sonnet', 'medium', 600, 1000000, 10, '[]'::jsonb,
        'acme/proj-b#2', '/work/proj-b', 'running', ${at(1)})`

    await setWorkstationCpu(sql, saved, defaults, { userId: 1, requestId: uuidV7() })
    await writeWorkstationCpuStatus(sql, status, at(0))
    const expectedCpu = {
      settings: saved,
      configured: true,
      generation: 1,
      status: { ...status, checkedAt: at(0).toISOString() },
    }
    const scopeA = { groups: new Set([groupA]), unassigned: false }
    const scopeB = { groups: new Set([groupB]), unassigned: false }
    const listA = await readProjectList(app, at(5), scopeA)
    const listB = await readProjectList(app, at(5), scopeB)
    expect(listA.workstationCpu).toEqual(expectedCpu)
    expect(listB.workstationCpu).toEqual(expectedCpu)
    expect(listA.runningCount).toBe(2)
    expect(listB.runningCount).toBe(2)
    expect(listA.projects.map((p) => p.name)).toEqual([`proj-a`])
    expect(listB.projects.map((p) => p.name)).toEqual([`proj-b`])

    const projectGroups = new Map([
      [`proj-a`, { account: `acct-a`, group: { id: groupA, name: `A` } }],
      [`proj-b`, { account: `acct-b`, group: { id: groupB, name: `B` } }],
    ])
    const raw = await readEngineOverview(app, at(5))
    const overviewA = scopedOverview(raw, scopeA, projectGroups)
    expect(overviewA.workstationCpu).toEqual(expectedCpu)
    expect(overviewA.banner?.runningCount).toBe(2)
    expect(overviewA.running.map((r) => r.id)).toEqual([runA])
    expect(JSON.stringify(overviewA)).not.toContain(`secret-b`)

    const pageA = await readEngineProject(app, at(5), `proj-a`, scopeA)
    expect(pageA?.workstationCpu).toBeUndefined()
  })
})
