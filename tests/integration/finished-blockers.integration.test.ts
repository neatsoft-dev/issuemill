/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { sqlNewestPrs } from "@server/engine-queue/finished-blockers.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { withSchema } from "./group-team.ts"

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)

/** Adds a run of this instance's engine on `issue`, ended unless `status` is running. */
async function ownRun(
  sql: postgres.Sql,
  issue: string,
  at: Date,
  result: unknown,
  status = RunStatus.Done,
) {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result, issue)
    VALUES (${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code', 10800, 100000000,
      99999, ${at}, ${status === RunStatus.Running ? null : at}, ${status},
      ${sql.json(result as never)}, ${issue})`
}

/** Adds a run of the old engine on `issue`. */
async function oldRun(
  sql: postgres.Sql,
  issue: string,
  at: Date,
  result: unknown,
  status = `done`,
) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, result)
    VALUES (${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code', ${issue}, 7200,
      20000000, 300, '[]', ${at}, ${status}, ${sql.json(result as never)})`
}

Deno.test(`each blocker's newest ended run that named a PR is read across both engines`, async () => {
  await withSchema(async (sql) => {
    await oldRun(sql, `acme/oko#8`, ago(120), { prs: [`old`] })
    await ownRun(sql, `acme/oko#8`, ago(60), { prs: [`newest with prs`] })
    await oldRun(sql, `acme/oko#8`, ago(30), { prs: [] })
    await oldRun(sql, `acme/oko#8`, ago(20), { prs: `not a list` })
    await ownRun(sql, `acme/oko#8`, ago(10), { summary: `no prs` })
    await ownRun(sql, `acme/oko#8`, ago(1), { prs: [`running`] }, RunStatus.Running)
    await oldRun(sql, `Acme/Oko#9`, ago(60), { prs: [`newest, named in another case`] })
    await ownRun(sql, `acme/oko#9`, ago(90), { prs: [`older`] })
    await oldRun(sql, `acme/oko#9`, ago(1), { prs: [`running`] }, `running`)
    await oldRun(sql, `acme/oko#10`, ago(60), { prs: [`not asked`] })
    const read = await sql.begin((tx) => sqlNewestPrs(tx)([`acme/oko#8`, `acme/oko#9`]))
    expect(read).toEqual(
      new Map([[`acme/oko#8`, [`newest with prs`]], [`acme/oko#9`, [
        `newest, named in another case`,
      ]]]),
    )
  })
})

Deno.test(`a failed read of the runs leaves the tick's transaction usable`, async () => {
  await withSchema(async (sql) => {
    const after = await sql.begin(async (tx) => {
      await tx`ALTER TABLE engine_runs RENAME TO engine_runs_gone`
      await expect(sqlNewestPrs(tx)([`acme/oko#8`])).rejects.toThrow(`engine_runs`)
      const [{ one }] = await tx<{ one: number }[]>`SELECT 1 AS one`
      return one
    })
    expect(after).toBe(1)
  })
})
