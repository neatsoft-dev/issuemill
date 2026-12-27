import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider } from "@domain/engine"
import { holdRecheck, holdStore } from "@server/engine-queue/+lib.ts"
import type { RateLimitsRead } from "@server/engine-runs/codex-rate-limits.ts"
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
async function recheck(sql: postgres.Sql, during: () => Promise<unknown> = async () => {}) {
  const logged: string[] = []
  await holdRecheck({
    read: async () => {
      await during()
      return refilled
    },
    store: holdStore(sql),
    now: () => NOW,
    log: (line) => logged.push(line),
  })()
  const holds = await sql`SELECT account FROM engine_account_holds WHERE account = 'codex'`
  return { logged, held: holds.length === 1, usage: (await usage(sql))[0] }
}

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
      expect(after).toEqual({ logged: [], held: true, usage: full })
    }))
}

Deno.test(`a pause made during the read survives the lift`, () =>
  withSchema(async (sql) => {
    await hold(sql, `codex`)
    expect((await recheck(sql, () => pause(sql, `codex`))).held).toBe(false)
    expect(await sql`SELECT account FROM engine_account_pauses`).toHaveLength(1)
  }))
