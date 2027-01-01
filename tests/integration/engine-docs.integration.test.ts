import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type postgres from "postgres"
import {
  DocsKind,
  docsProjects,
  type DocsRun,
  DocsState,
  docsStore,
  onePass,
} from "@server/engine-docs/store.ts"
import { readDocsTroubles } from "@server/engine-report/docs-troubles.ts"
import { RunStatus } from "@server/engine-runs/+lib.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The nightly docs job's record (docs/engine-docs.md) on a real Postgres with every migration
 * applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it
 * fails when they are missing rather than skipping.
 */

const { withSchema } = migratedSchema({ max: 4 })

/** 02:00 on 2026-12-27 in the installation's zone, UTC+7, and the midnight before it. */
const NIGHT = new Date(`2026-12-26T19:00:00.000Z`)
const MIDNIGHT = new Date(`2026-12-26T17:00:00.000Z`)
const HOUR = 3_600_000
const after = (hours: number) => new Date(NIGHT.getTime() + hours * HOUR)

const row = (changes: Partial<DocsRun> = {}): DocsRun => ({
  id: uuidV7(),
  project: `shop`,
  kind: DocsKind.Check,
  state: DocsState.Running,
  tree: `a1`,
  mergedUntil: MIDNIGHT,
  lineOffset: 0,
  rest: 0,
  pull: null,
  passed: null,
  detail: ``,
  createdAt: NIGHT,
  ...changes,
})

/** Registers `project` as live, or as a shadow one. */
async function register(sql: postgres.Sql, project: string, shadow = false) {
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES (${project}, ${shadow}, ${NIGHT})
    ON CONFLICT (project) DO UPDATE SET shadow = EXCLUDED.shadow`
}

/** The run behind the docs run `id`, with what it cost. */
async function engineRun(sql: postgres.Sql, id: string, status: RunStatus, cost: number | null) {
  const ended = status === RunStatus.Running ? null : after(1)
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, cost_micros)
    VALUES (${id}, 'nightly docs', 1, 'sonnet', 'medium', '/w', 60, 3000000, 1, ${NIGHT},
      ${ended}, ${status}, ${cost})`
}

Deno.test(`a finished check moves the covered moment, a failed or unfinished one does not`, async () => {
  await withSchema(async (sql) => {
    const store = docsStore(sql)
    expect(await store.coveredUntil(`shop`)).toBeNull()
    const [done, failed, review] = [
      row({ mergedUntil: after(-30) }),
      row({ mergedUntil: after(-6), createdAt: after(1) }),
      row({ kind: DocsKind.Review, mergedUntil: after(-5), createdAt: after(2) }),
    ]
    await store.add(done)
    expect(await store.coveredUntil(`shop`)).toBeNull()
    await store.end(done.id, { state: DocsState.Done, detail: `fine`, pull: 7 }, after(1))
    await store.add(failed)
    await store.end(failed.id, { state: DocsState.Failed, detail: `broke` }, after(2))
    await store.add(review)
    await store.end(review.id, { state: DocsState.Done, detail: ``, passed: true }, after(3))
    expect(await store.coveredUntil(`shop`)).toEqual({ mergedUntil: after(-30), lineOffset: 0 })
    expect(await store.coveredUntil(`seed`)).toBeNull()
    expect(await store.runsSince(`shop`, after(1))).toEqual([
      { ...failed, state: DocsState.Failed, detail: `broke` },
      { ...review, state: DocsState.Done, passed: true },
    ])
    const partial = { mergedUntil: after(-20), lineOffset: 1_800 }
    await store.add(row({ ...partial, state: DocsState.Done }))
    await store.add(row({ ...partial, lineOffset: 900, state: DocsState.Done }))
    await store.add(row({ kind: DocsKind.Fix, state: DocsState.Done }))
    const next = row({ ...partial, lineOffset: 3_600 })
    await store.add(next)
    expect(await docsStore(sql).coveredUntil(`shop`)).toEqual(partial)
    await store.end(next.id, { state: DocsState.Done, detail: `` }, after(4))
    expect(await docsStore(sql).coveredUntil(`shop`)).toEqual({ ...partial, lineOffset: 3_600 })
    await store.add(row({ state: DocsState.Done }))
    expect(await docsStore(sql).coveredUntil(`shop`)).toEqual({
      mergedUntil: MIDNIGHT,
      lineOffset: 0,
    })
  })
})

Deno.test(`one project never has two unfinished docs runs, and a run ends once`, async () => {
  await withSchema(async (sql) => {
    const store = docsStore(sql)
    const first = row()
    await store.add(first)
    await expect(store.add(row())).rejects.toThrow(`docs_runs_one_running`)
    await store.add(row({ project: `seed` }))
    expect((await store.running()).map(({ project }) => project)).toEqual([`shop`, `seed`])

    await store.end(first.id, { state: DocsState.Done, detail: `first` }, after(1))
    await store.end(first.id, { state: DocsState.Failed, detail: `second` }, after(2))
    expect((await store.runsSince(`shop`, NIGHT))[0]).toMatchObject({
      state: DocsState.Done,
      detail: `first`,
    })
    await store.forget(first.id)
    expect((await store.runsSince(`shop`, NIGHT)).length).toBe(1)
    await store.add(row())
  })
})

Deno.test(`the verdict of a commit is its last finished review's`, async () => {
  await withSchema(async (sql) => {
    const store = docsStore(sql)
    const review = async (tree: string, passed: boolean, hours: number) => {
      const run = row({ kind: DocsKind.Review, tree, createdAt: after(hours) })
      await store.add(run)
      await store.end(run.id, { state: DocsState.Done, detail: ``, passed }, after(hours))
    }
    await review(`a1`, true, 0)
    await review(`a1`, false, 1)
    await review(`b2`, true, 2)
    expect(await store.verdict(`shop`, `a1`)).toBe(false)
    expect(await store.verdict(`shop`, `b2`)).toBe(true)
    expect(await store.verdict(`shop`, `c3`)).toBeNull()
  })
})

Deno.test(`the night's cost counts a running docs run at its budget and no other run`, async () => {
  await withSchema(async (sql) => {
    const store = docsStore(sql)
    const [ended, running, before, other] = [uuidV7(), uuidV7(), uuidV7(), uuidV7()]
    await store.add(row({ id: ended }))
    await engineRun(sql, ended, RunStatus.Done, 400_000)
    await store.add(row({ id: running, project: `seed` }))
    await engineRun(sql, running, RunStatus.Running, null)
    await store.add(row({ id: before, project: `oko`, createdAt: after(-3) }))
    await engineRun(sql, before, RunStatus.Done, 900_000)
    await engineRun(sql, other, RunStatus.Done, 800_000)
    expect(await store.costSince(MIDNIGHT)).toBe(3_400_000)
    const [{ cwd }] = await sql<{ cwd: string }[]>`SELECT cwd FROM runs WHERE id = ${ended}`
    expect(await store.engineRun(ended)).toMatchObject({ status: RunStatus.Done, cwd })
    expect((await store.engineRun(running))?.status).toBe(RunStatus.Running)
    expect(await store.engineRun(uuidV7())).toBeUndefined()
  })
})

Deno.test(`a second pass does nothing while the first one works`, async () => {
  await withSchema(async (sql) => {
    const inside = await onePass(sql, () => onePass(sql, () => Promise.resolve(`second`)))
    expect(inside).toBeNull()
    expect(await onePass(sql, () => Promise.resolve(`next`))).toBe(`next`)
  })
})

Deno.test(`only live projects that are not stopped are checked`, async () => {
  await withSchema(async (sql) => {
    const before = await docsProjects(sql)
    await register(sql, `shop`)
    await register(sql, `quiet`, true)
    await register(sql, `halted`)
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('halted', 'rest', 1)`
    expect((await docsProjects(sql)).filter((name) => !before.includes(name))).toEqual([`shop`])
  })
})

Deno.test(`the digest hears of a failed docs run and of a project left behind`, async () => {
  await withSchema(async (sql) => {
    const store = docsStore(sql)
    const names = [`fails`, `behind`, `fine`, `off`, `never`]
    for (const project of names) await register(sql, project)
    await register(sql, `halted`)
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('halted', 'rest', 1)`
    const add = async (project: string, mergedUntil: Date, detail?: string, at = NIGHT) => {
      const run = row({ project, mergedUntil, createdAt: at })
      await store.add(run)
      const state = detail === undefined ? DocsState.Done : DocsState.Failed
      await store.end(run.id, { state, detail: detail ?? `` }, at)
    }
    await add(`fails`, MIDNIGHT)
    await add(`fails`, MIDNIGHT, `an older night`, after(-30))
    await add(`fails`, MIDNIGHT, `first`, after(1))
    await add(`fails`, MIDNIGHT, `last`, after(2))
    await add(`behind`, after(-26))
    await add(`halted`, after(-26))
    await add(`fine`, MIDNIGHT)
    await add(`off`, after(-24 * 9))

    // 10:00, after the night's last pass.
    const mine = (rows: { repo: string }[]) =>
      rows.filter(({ repo }) => [...names, `halted`].some((name) => repo.endsWith(`/${name}`)))
    expect(mine(await readDocsTroubles(sql, after(-16), after(8)))).toEqual([
      { repo: `acme/behind`, failed: 0, detail: ``, behindSince: after(-26) },
      { repo: `acme/fails`, failed: 2, detail: `last`, behindSince: null },
    ])
    // 05:00, while the night still runs: nothing merged on its day is due yet.
    expect(mine(await readDocsTroubles(sql, after(2.5), after(3)))).toEqual([])
  })
})
