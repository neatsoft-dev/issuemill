import { expect } from "@std/expect"
import type postgres from "postgres"
import {
  Base,
  Checks,
  Main,
  Mergeable,
  type PullFacts,
  Push,
  Read,
  Step,
  WaitFor,
} from "@server/engine-queue/next-step.ts"
import { PULL_STEPS_KEEP_MS, type PullRow, savePullSteps } from "@server/engine-queue/pull-steps.ts"
import { NOW, SHOP, withSchema } from "./engine-queue-fixture.ts"

/** The recorded steps in Postgres (docs/engine-queue.md, "One decision per pull request"). */

const FACTS: PullFacts = {
  read: Read.Fresh,
  failedRead: false,
  staleTip: false,
  open: true,
  gated: true,
  draft: false,
  wip: false,
  byHand: false,
  base: Base.Main,
  issues: null,
  mergeable: Mergeable.Yes,
  behind: false,
  updating: false,
  ciFull: false,
  needsBase: false,
  redBase: null,
  mergeAll: false,
  lastPushGreen: null,
  checks: Checks.Pending,
  red: null,
  overdue: false,
  main: Main.Green,
  push: Push.None,
  fixesRedMain: false,
  stopped: false,
  merging: true,
  lead: null,
  acts: [],
  refused: null,
  unread: null,
  room: null,
}

const row = (over: Partial<PullRow> = {}): PullRow => ({
  pr: `${SHOP}#5`,
  head: `a`.repeat(40),
  facts: FACTS,
  next: { step: Step.Wait, waitFor: WaitFor.Checks },
  did: { step: Step.Wait, waitFor: WaitFor.Checks },
  ...over,
})
const after = (ms: number) => new Date(NOW.getTime() + ms)
const stored = (sql: postgres.Sql) =>
  sql`SELECT pr, passes, at, last_at FROM pull_steps ORDER BY at, pr`.then((rows) => [
    ...rows,
  ])

Deno.test(`equal passes in a row are one row, and a changed fact starts the next`, async () => {
  await withSchema(async (sql) => {
    const other = row({ pr: `${SHOP}#6`, did: null })
    await savePullSteps(sql, [row(), other], NOW)
    await savePullSteps(sql, [row(), other], after(1))
    const green = row({
      facts: { ...FACTS, checks: Checks.Green },
      next: { step: Step.Merge, waitFor: null },
      did: { step: Step.Merge, waitFor: null },
    })
    await savePullSteps(sql, [green], after(2))
    await savePullSteps(sql, [row()], after(3))
    expect(await stored(sql)).toEqual([
      { pr: `${SHOP}#5`, passes: 2, at: NOW, last_at: after(1) },
      { pr: `${SHOP}#6`, passes: 2, at: NOW, last_at: after(1) },
      { pr: `${SHOP}#5`, passes: 1, at: after(2), last_at: after(2) },
      { pr: `${SHOP}#5`, passes: 1, at: after(3), last_at: after(3) },
    ])
    const [facts] = await sql`SELECT facts, next_step, next_wait, did_step, did_wait
      FROM pull_steps WHERE pr = ${`${SHOP}#6`}`
    expect(facts).toEqual({
      facts: FACTS,
      next_step: Step.Wait,
      next_wait: WaitFor.Checks,
      did_step: null,
      did_wait: null,
    })
  })
})

Deno.test(`a step no pass repeated for three weeks is deleted, an equal one starts again`, async () => {
  await withSchema(async (sql) => {
    await savePullSteps(sql, [row(), row({ pr: `${SHOP}#6` })], NOW)
    const later = after(PULL_STEPS_KEEP_MS + 1)
    await savePullSteps(sql, [row()], later)
    expect(await stored(sql)).toEqual([
      { pr: `${SHOP}#5`, passes: 1, at: later, last_at: later },
    ])
  })
})

Deno.test(`a pass with nothing to store still deletes the old steps`, async () => {
  await withSchema(async (sql) => {
    await savePullSteps(sql, [row()], NOW)
    await savePullSteps(sql, [], after(PULL_STEPS_KEEP_MS + 1))
    expect(await stored(sql)).toEqual([])
  })
})

Deno.test(`a save behind a locked table gives up at the lock instead of holding a pool slot`, async () => {
  await withSchema(async (sql) => {
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE pull_steps`
      await expect(savePullSteps(sql, [row()], NOW)).rejects.toMatchObject({ code: `55P03` })
    })
    expect(await stored(sql)).toEqual([])
  })
})
