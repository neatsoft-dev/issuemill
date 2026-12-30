import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider } from "@domain/engine"
import { holdRecheck, holdStore } from "@server/engine-queue/+lib.ts"
import type { RateLimitsRead } from "@server/engine-runs/+lib.ts"
import { QUOTA_POOL_ALL, QuotaSource, recordQuota } from "@server/engine-runs/quota-history.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The recheck of held Codex accounts (spy4x/ringmaster#2461) on a real Postgres with every
 * migration applied: which holds it reads, and which it may lift. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

const NOW = new Date(`2026-12-26T05:00:00.000Z`)
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000)
const UNTIL = minutes(4 * 24 * 60)
const NEW_RESET = minutes(6 * 24 * 60)
const CREATED = new Date(`2026-12-25T05:00:00.123Z`)
const RUN = uuidV7()

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

const refilled: RateLimitsRead = {
  success: true,
  output: {
    limits: {
      ordinaryUsageAllowed: true,
      main: {
        windows: [{ percent: 2, durationMins: 10080, resetsAt: NEW_RESET }],
        limitReached: false,
        spendControlReached: false,
      },
      others: [],
    },
    reading: { session: null, weekly: { percent: 2, resetsAt: NEW_RESET } },
  },
}

interface Hold {
  provider?: Provider
  until?: Date
  createdAt?: Date
  waitMs?: number
  signIn?: boolean
}

async function hold(sql: postgres.Sql, account: string, row: Hold = {}) {
  const { provider = Provider.Codex, until = UNTIL, createdAt = CREATED } = row
  await sql`INSERT INTO engine_accounts (account, provider) VALUES (${account}, ${provider})`
  await sql`
    INSERT INTO engine_account_holds
      (account, until, run_id, created_at, failures_wait_ms, sign_in)
    VALUES (${account}, ${until}, ${RUN}, ${createdAt}, ${row.waitMs ?? null},
      ${row.signIn ?? false})`
}

const pause = (sql: postgres.Sql, account: string) =>
  sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
    VALUES (${account}, 'owner', 1)`

const full = { session: 100, session_resets_at: minutes(90), weekly: 100, weekly_resets_at: UNTIL }

async function heldAtLimit(sql: postgres.Sql) {
  await hold(sql, `codex`)
  await sql`INSERT INTO engine_usage ${sql({ account: `codex`, ...full, read_at: CREATED })}`
}

const usage = (sql: postgres.Sql) =>
  sql`SELECT session, session_resets_at, weekly, weekly_resets_at
    FROM engine_usage WHERE account = 'codex'`

/** One recheck of `sql` whose read runs `during` before it answers a refill. */
async function recheck(
  sql: postgres.Sql,
  during: () => Promise<unknown> = async () => {},
  answer = refilled,
) {
  const logged: string[] = []
  let now = NOW
  const lifted = await holdRecheck({
    read: async () => {
      await during()
      now = minutes(1)
      return answer
    },
    store: holdStore(sql),
    now: () => now,
    log: (line) => logged.push(line),
  })()
  const holds = await sql`SELECT account FROM engine_account_holds WHERE account = 'codex'`
  return { lifted, logged, held: holds.length === 1, usage: (await usage(sql))[0] }
}

// https://github.com/spy4x/issuemill/issues/2719
Deno.test(`a weekly-only refill lowers usage at the same reset and clears the held session`, () =>
  withSchema(async (sql) => {
    const until = minutes(180)
    const resetsAt = minutes(5 * 24 * 60)
    await hold(sql, `codex`, { until })
    await sql`INSERT INTO engine_usage
      (account, session, session_resets_at, weekly, weekly_resets_at, read_at, weekly_read_at)
      VALUES ('codex', 100, ${until}, 72, ${resetsAt}, ${CREATED}, ${CREATED})`
    const answer = structuredClone(refilled)
    const weekly = { percent: 50, resetsAt }
    answer.output.limits.main.windows = [{ ...weekly, durationMins: 10080 }]
    answer.output.reading.weekly = weekly
    const after = await recheck(sql, undefined, answer)
    expect(after.usage).toEqual({
      session: 0,
      session_resets_at: null,
      weekly: 50,
      weekly_resets_at: resetsAt,
    })
    expect(await sql`SELECT read_at, weekly_read_at FROM engine_usage`).toEqual([
      { read_at: NOW, weekly_read_at: NOW },
    ])
    expect(await sql`SELECT first_at, last_at, percent FROM engine_quota_history`).toEqual([
      { first_at: NOW, last_at: NOW, percent: 50 },
    ])
    expect(after.lifted).toBe(true)
    expect(after.held).toBe(false)
    expect(after.logged).toHaveLength(1)
  }))

for (
  const [name, update] of [
    [`an earlier weekly reset`, { weekly_resets_at: minutes(7 * 24 * 60) }],
    [`usage saved during the read`, { read_at: new Date(NOW.getTime() + 1000) }],
  ] as const
) {
  Deno.test(`a refill leaves the hold and usage intact with ${name}`, () =>
    withSchema(async (sql) => {
      await heldAtLimit(sql)
      const after = await recheck(sql, () => sql`UPDATE engine_usage SET ${sql(update)}`)
      expect(after.lifted).toBe(false)
      expect(after.held).toBe(true)
      expect(after.logged).toEqual([])
      expect(
        await sql`SELECT session, session_resets_at, weekly, weekly_resets_at, read_at
        FROM engine_usage`,
      ).toEqual([{ ...full, read_at: CREATED, ...update }])
    }))
}

Deno.test(`a slow plan read preserves a newer alias observation and the hold (#3164)`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary)
      VALUES ('alias', ${Provider.Codex}, 'codex')`
    const at = new Date(NOW.getTime() + 1000)
    const after = await recheck(sql, () =>
      sql.begin((tx) =>
        recordQuota(tx, {
          account: `alias`,
          pool: QUOTA_POOL_ALL,
          percent: 100,
          resetsAt: UNTIL,
          at,
          source: QuotaSource.RunStream,
          refill: false,
        })
      ))
    expect(after).toEqual({ lifted: false, logged: [], held: true, usage: full })
    expect(await sql`SELECT percent, last_at FROM engine_quota_history`).toEqual([
      { percent: 100, last_at: at },
    ])
  }))

Deno.test(`a refill tied with a newer quota observation leaves the hold and usage intact`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    const after = await recheck(sql, () =>
      sql.begin((tx) =>
        recordQuota(tx, {
          account: `codex`,
          pool: QUOTA_POOL_ALL,
          percent: 100,
          resetsAt: UNTIL,
          at: NOW,
          source: QuotaSource.RunStream,
          refill: false,
        })
      ))
    expect(after).toEqual({ lifted: false, logged: [], held: true, usage: full })
    expect(await sql`SELECT percent FROM engine_quota_history`).toEqual([{ percent: 100 }])
  }))

Deno.test(`a weekly-only refill lifts the Codex hold and clears the full session`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    const after = await recheck(sql)
    expect(after.held).toBe(false)
    expect(after.usage).toEqual({
      session: 0,
      session_resets_at: null,
      weekly: 2,
      weekly_resets_at: NEW_RESET,
    })
    expect(after.logged).toEqual([
      `dispatcher: codex: Codex refilled its allowance; its hold until ${UNTIL.toISOString()} ` +
      `is lifted`,
    ])
  }))

Deno.test(`a refill with both windows stores both new limits`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    const store = holdStore(sql)
    const [candidate] = await store.candidates(NOW)
    const reading = {
      session: { percent: 7, resetsAt: minutes(200) },
      weekly: { percent: 2, resetsAt: NEW_RESET },
    }
    expect(await store.lift(candidate, reading, NOW)).toBe(true)
    expect(await usage(sql)).toEqual([{
      session: 7,
      session_resets_at: minutes(200),
      weekly: 2,
      weekly_resets_at: NEW_RESET,
    }])
  }))

Deno.test(`a failed refill write leaves the hold and usage intact`, () =>
  withFreshSchema(async (sql) => {
    await heldAtLimit(sql)
    await sql`ALTER TABLE engine_usage ADD CONSTRAINT reject_refill CHECK (weekly <> 2)`
    await expect(recheck(sql)).rejects.toThrow(`codex: database error`)
    expect(await sql`SELECT account FROM engine_account_holds`).toHaveLength(1)
    expect(await usage(sql)).toEqual([full])
  }))

Deno.test(`only an unpaused Codex limit hold of over an hour is read again`, () =>
  withSchema(async (sql) => {
    await hold(sql, `codex`)
    await hold(sql, `failures`, { waitMs: 60_000 })
    await hold(sql, `sign-in`, { signIn: true })
    await hold(sql, `ended`, { until: NOW })
    await hold(sql, `an-hour`, { createdAt: minutes(-30), until: minutes(30) })
    await hold(sql, `paused`)
    await pause(sql, `paused`)
    await hold(sql, `claude`, { provider: Provider.Claude })
    const found = await holdStore(sql).candidates(NOW)
    expect(found).toEqual([{ account: `codex`, until: UNTIL, runId: RUN, createdAt: CREATED }])
  }))

const REPLACED: [string, (sql: postgres.Sql) => Promise<unknown>][] = [
  [`got a later end`, (sql) => sql`UPDATE engine_account_holds SET until = ${minutes(9000)}`],
  [`got another run`, (sql) => sql`UPDATE engine_account_holds SET run_id = ${uuidV7()}`],
  [`was set again`, (sql) => sql`UPDATE engine_account_holds SET created_at = ${NOW}`],
  [`became a failure hold`, (sql) => sql`UPDATE engine_account_holds SET failures_wait_ms = 60000`],
  [`became a sign-in hold`, (sql) => sql`UPDATE engine_account_holds SET sign_in = TRUE`],
]

for (const [name, change] of REPLACED) {
  Deno.test(`a hold that ${name} during the read stays, and no reading is stored`, () =>
    withSchema(async (sql) => {
      await heldAtLimit(sql)
      const after = await recheck(sql, () => change(sql))
      expect(after).toEqual({ lifted: false, logged: [], held: true, usage: full })
    }))
}

Deno.test(`a hold removed during the read stays gone and no reading is stored`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    const after = await recheck(sql, () => sql`DELETE FROM engine_account_holds`)
    expect(after).toEqual({ lifted: false, logged: [], held: false, usage: full })
  }))

Deno.test(`a pause made during the read survives the lift`, () =>
  withSchema(async (sql) => {
    await hold(sql, `codex`)
    const after = await recheck(sql, () => pause(sql, `codex`))
    expect(after.held).toBe(false)
    expect(after.usage.weekly).toBe(2)
    expect(await sql`SELECT account FROM engine_account_pauses`).toHaveLength(1)
  }))
