import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DecisionKind, QueueStatus } from "@server/engine-queue/queue.ts"
import { dryTick, tick, type TickDeps } from "@server/engine-queue/tick.ts"
import type { FakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { signals } from "@server/engine-queue/testing/inputs.ts"
import { hintsDuring } from "./engine-hints.ts"
import {
  deps,
  github,
  held,
  liveShop,
  meta,
  NOW,
  ownCeiling,
  ownUsage,
  P1,
  published,
  ready,
  release,
  settledRow,
  SHOP,
  withFreshSchema,
  withSchema,
} from "./engine-queue-fixture.ts"

/**
 * How one tick holds its lock and its transactions (docs/engine-queue.md, "One pass"): what a
 * second tick, a failed save and a stop leave. Needs the same database as the fixture's tests.
 */

const minutesLater = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
const REFUSED = `design not approved: the decision has no answer`

/** Shop live with a queued item, and one whose closed design issue the tick must reopen. */
async function refusedDesign(sql: postgres.Sql): Promise<FakeGh> {
  await liveShop(sql, 5)
  await ownUsage(sql)
  await settledRow(sql, `${SHOP}#1`, {})
  await settledRow(sql, `${SHOP}#2`, {})
  await sql`UPDATE queue_items SET reason = ${REFUSED} WHERE issue = ${`${SHOP}#2`}`
  const fake = github(P1(1), P1(2))
  closeDesign(fake)
  return fake
}

const closeDesign = (fake: FakeGh) =>
  fake.restIssues.set(`${SHOP}#2`, {
    number: 2,
    state: `closed`,
    repository_url: `https://api.github.com/repos/${SHOP}`,
  })

/** The sessions that hold the tick's lock. Another `tick` proves less: its session may hold it. */
const lockHolders = (sql: postgres.Sql) =>
  sql`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted
    AND objid::int8 = hashtext('engine-queue-tick:' || current_schema())::int8 & 4294967295`

const reopens = (fake: FakeGh) => fake.calls.filter((call) => call.includes(`reopen`)).length

/** Each way a pass goes: its name, what sets it up and what runs it. */
const PASSES: [string, (sql: postgres.Sql) => Promise<unknown>, typeof tick][] = [
  [`full`, () => Promise.resolve(), tick],
  [`paused`, (sql) => meta(sql, `paused`, `owner away`), tick],
  [`ceiling-stopped`, (sql) => ownCeiling(sql, 0), tick],
  [`dry`, () => Promise.resolve(), dryTick],
]

for (const [name, setUp, run] of PASSES) {
  // The fixture fails a test that read GitHub, CI or the load inside a transaction.
  Deno.test(`a ${name} pass reads GitHub outside every transaction`, async () => {
    await withSchema(async (sql) => {
      const fake = await refusedDesign(sql)
      await setUp(sql)
      expect(await run(deps(sql, fake, signals(), published))).not.toBeNull()
      expect(fake.calls.length).toBeGreaterThan(0)
    })
  })
}

Deno.test(`a tick started while a pass reads GitHub answers null and reopens nothing`, async () => {
  await withSchema(async (sql) => {
    const fake = await refusedDesign(sql)
    const pass = deps(sql, fake)
    const listIssues = pass.github.listIssues
    let during: unknown = `not run`
    pass.github.listIssues = async (repo) => {
      if (during === `not run`) {
        during = null
        // Refused and closed again, so a second tick that got this far would reopen it.
        closeDesign(fake)
        await sql`UPDATE queue_items SET reason = ${REFUSED} WHERE issue = ${`${SHOP}#2`}`
        const before = reopens(fake)
        const holders = await lockHolders(sql)
        during = [await tick(deps(sql, fake)), reopens(fake) - before, holders.length]
      }
      return await listIssues(repo)
    }
    expect(await tick(pass)).not.toBeNull()
    expect(during).toEqual([null, 0, 1])
    expect(await tick(deps(sql, fake))).not.toBeNull()
  })
})

/** Makes every save step fail at its last write, the pass's summary row. */
const breakSave = (sql: postgres.Sql) =>
  sql.unsafe(`
    CREATE FUNCTION refuse_pass() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'the save failed'; END $$;
    CREATE TRIGGER refuse BEFORE INSERT ON tick_passes
      FOR EACH ROW EXECUTE FUNCTION refuse_pass();`)

/** What ends a pass early: how it is set up, the deps it changes, its error and how it is undone. */
const ENDS: [
  string,
  (sql: postgres.Sql, pass: TickDeps) => Promise<TickDeps>,
  string,
  (sql: postgres.Sql) => Promise<unknown>,
][] = [
  [
    `whose save fails`,
    async (sql, pass) => {
      await breakSave(sql)
      return pass
    },
    `the save failed`,
    (sql) => sql`DROP TRIGGER refuse ON tick_passes`,
  ],
  [
    `that is stopped`,
    (_sql, pass) => {
      const stop = new AbortController()
      const listIssues = pass.github.listIssues
      pass.github.listIssues = (repo) => {
        stop.abort()
        return listIssues(repo)
      }
      return Promise.resolve({ ...pass, signal: stop.signal })
    },
    `dispatcher is stopping`,
    () => Promise.resolve(),
  ],
]

for (const [name, end, error, undo] of ENDS) {
  Deno.test(`a pass ${name} frees the lock and leaves its red-main, release and gate decisions to the next`, async () => {
    await withFreshSchema(async (sql) => {
      await ready(sql)
      await sql`INSERT INTO engine_red_mains (repo, pipeline) VALUES (${SHOP}, 7)`
      await release(sql, { stage: `queued`, version: null })
      await sql`DELETE FROM gate_sweep`
      const fake = github(P1(1))
      const head = `c`.repeat(40)
      fake.search = [{ number: 5, repository: { nameWithOwner: `acme/rostok` }, url: `x` }]
      fake.gateViews.set(`acme/rostok#5`, {
        title: `feat: thing`,
        url: `https://github.com/acme/rostok/pull/5`,
        author: { login: `acme` },
        headRefOid: head,
        comments: [{
          author: { login: `acme` },
          body: `<!-- agent -->\n<!-- gate-passed ${head} -->`,
          createdAt: `2026-12-01T00:00:00Z`,
        }],
        closingIssuesReferences: [],
      })
      await expect(tick(await end(sql, deps(sql, fake)))).rejects.toThrow(error)
      expect([...await lockHolders(sql)]).toEqual([])
      expect(await held(sql)).toEqual([])
      expect([...await sql`SELECT 1 FROM tick_red_mains`]).toEqual([])
      expect([...await sql`SELECT 1 FROM gate_adoptions`]).toEqual([])
      await undo(sql)
      // The gate sweep reads GitHub again 10 minutes after one whose pass failed.
      const next = await tick({ ...deps(sql, fake), now: () => minutesLater(11) })
      const kinds = next?.decisions.map((decision) => decision.kind)
      for (
        const kind of [
          DecisionKind.WouldFileFix,
          DecisionKind.WouldAlert,
          DecisionKind.WouldReleaseStep,
        ]
      ) expect(kinds).toContain(kind)
      expect(next?.decisions.filter(({ reason }) => reason.startsWith(`gate-sweep: `)))
        .toHaveLength(1)
    })
  })
}

Deno.test(`a claim that expired is queued again by a pass that then fails, and only once`, async () => {
  await withFreshSchema(async (sql, _app, schema) => {
    await liveShop(sql)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, attempts = 0,
      run_id = ${uuidV7()}, lease_until = ${minutesLater(-1)}`
    await breakSave(sql)
    const run = () => tick(deps(sql, github(P1(1))))
    const failed = () => expect(run()).rejects.toThrow(`the save failed`)
    expect(await hintsDuring(sql, schema, failed)).toEqual([1])
    const row = async () => (await sql`SELECT status, attempts FROM queue_items`)[0]
    expect(await row()).toEqual({ status: QueueStatus.Queued, attempts: 1 })
    await sql`DROP TRIGGER refuse ON tick_passes`
    expect((await run())?.lines).not.toContain(`lease expired: ${SHOP}#1`)
    expect((await row()).attempts).toBe(1)
  })
})
