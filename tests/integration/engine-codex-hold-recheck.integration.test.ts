import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider } from "@domain/engine"
import { holdRecheck, holdStore } from "@server/engine-queue/+lib.ts"
import type { RateLimitsRead } from "@server/engine-runs/+lib.ts"
import { QUOTA_POOL_ALL, QuotaSource, recordQuota } from "@server/engine-runs/quota-history.ts"
import { saveProviderUsage, saveUsage } from "@server/engine-runs/usage.ts"
import { readQuotaPools } from "@server/engine-runs/quota-pools.ts"
import { accountInGroup, onAccount, otherGroup } from "./engine-groups.ts"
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

async function live(sql: postgres.Sql, account: string) {
  await onAccount(sql, account, account)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES (${account}, FALSE, ${NOW})`
}

/** Count plan commands and control what changes while a reply is pending. */
function polling(sql: postgres.Sql) {
  const state = {
    now: NOW,
    calls: [] as string[],
    answer: structuredClone(refilled) as RateLimitsRead,
    during: async () => {},
  }
  const poll = holdRecheck({
    store: holdStore(sql),
    now: () => state.now,
    log: () => {},
    read: async (account) => {
      state.calls.push(account)
      await state.during()
      return state.answer
    },
  })
  return { state, poll }
}

Deno.test(`#3200 live Codex polls skip idle, paused and fresh accounts and date weekly data at start`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider)
      VALUES ('codex', ${Provider.Codex}), ('paused', ${Provider.Codex})`
    await live(sql, `paused`)
    await pause(sql, `paused`)
    // A group of its own, so only its shadow project can name it.
    await accountInGroup(sql, `codex`, await otherGroup(sql))
    await live(sql, `codex`)
    await sql`UPDATE queue_projects SET shadow = TRUE WHERE project = 'codex'`
    const { state, poll } = polling(sql)
    await poll()
    expect(state.calls).toEqual([])
    await sql`UPDATE queue_projects SET shadow = FALSE`
    await sql`INSERT INTO engine_usage (account, session, session_resets_at, weekly, read_at)
      VALUES ('codex', 33, ${UNTIL}, 0, ${minutes(-1)})`
    state.during = async () => {
      state.now = minutes(1)
    }
    await Promise.all([poll(), poll()])
    expect(state.calls).toEqual([`codex`])
    expect(await sql`SELECT session, weekly, weekly_read_at FROM engine_usage`).toEqual([
      { session: 33, weekly: 2, weekly_read_at: NOW },
    ])
    expect(await sql`SELECT source, last_at, refill FROM engine_quota_history`).toEqual([
      { source: QuotaSource.PlanRead, last_at: NOW, refill: false },
    ])
    state.during = async () => {}
    for (const [n, count] of [[5, 1], [6, 2], [-1, 3]]) {
      state.now = minutes(n)
      await poll()
      expect(state.calls).toHaveLength(count)
    }
  }))

Deno.test(`#3200 a hold and live alias share one refill without leaking account names`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary)
      VALUES ('alias', ${Provider.Codex}, 'codex')`
    await live(sql, `alias`)
    await accountInGroup(sql, `codex`, await otherGroup(sql))
    const { state, poll } = polling(sql)
    expect(await poll()).toBe(true)
    expect(state.calls).toEqual([`codex`])
    expect(await sql`SELECT account FROM engine_account_holds`).toEqual([])
    expect(await sql`SELECT refill FROM engine_quota_history`).toEqual([{ refill: true }])
    await poll()
    expect(state.calls).toHaveLength(1)
    const [group] = await sql`SELECT group_id FROM account_groups WHERE account = 'alias'`
    const scope = { groups: new Set<string>([group.group_id]), unassigned: false }
    expect((await readQuotaPools(sql, scope, NOW)).pools.map((pool) => pool.accounts))
      .toEqual([[`alias`]])
  }))

for (const change of [`hold`, `subscription`, `provider`, `account`]) {
  Deno.test(`#3200 a shared refill rejects a changed ${change}`, () =>
    withSchema(async (sql) => {
      await heldAtLimit(sql)
      await live(sql, `codex`)
      const { state, poll } = polling(sql)
      state.during = async () => {
        if (change === `hold`) await sql`UPDATE engine_account_holds SET run_id = ${uuidV7()}`
        if (change === `subscription`) await sql`UPDATE engine_accounts SET quota_primary = 'other'`
        if (change === `provider`) {
          await sql`UPDATE engine_accounts SET provider = ${Provider.Claude}`
        }
        if (change === `account`) await sql`DELETE FROM engine_accounts`
      }
      expect(await poll()).toBe(false)
      expect(state.calls).toEqual([`codex`])
      expect(await usage(sql)).toEqual([full])
      expect(await sql`SELECT account FROM engine_account_holds`).toHaveLength(1)
      expect(await sql`SELECT * FROM engine_quota_history`).toEqual([])
    }))
}

Deno.test(`#3200 a failed shared command backs off and retries separate logins serially`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    await live(sql, `codex`)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('other', ${Provider.Codex})`
    await live(sql, `other`)
    const { state, poll } = polling(sql)
    let busy = false
    let raced = false
    state.during = async () => {
      if (busy) raced = true
      busy = true
      await Promise.resolve()
      busy = false
    }
    state.answer = { success: false, error: `deadline` }
    await Promise.allSettled([poll(), poll()])
    expect(state.calls).toEqual([`codex`, `other`])
    await poll()
    expect(state.calls).toHaveLength(2)
    expect(await sql`SELECT * FROM engine_quota_history`).toEqual([])
    for (const n of [1, 2, 3, 8, 9]) {
      state.now = minutes(n)
      if (n === 9) state.answer = refilled
      await poll()
    }
    expect(state.calls).toHaveLength(10)
    expect(raced).toBe(false)
    expect(await sql`SELECT account FROM engine_account_holds`).toHaveLength(1)
    expect(await sql`SELECT subscription FROM engine_quota_history`).toHaveLength(2)
  }))

for (const scenario of [`removed`, `reassigned`, `newer session`, `expired`, `missing`]) {
  Deno.test(`#3200 no weekly save after ${scenario}`, () =>
    withSchema(async (sql) => {
      await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
      await live(sql, `codex`)
      const { state, poll } = polling(sql)
      state.during = async () => {
        if (scenario === `removed`) await sql`DELETE FROM engine_accounts`
        if (scenario === `reassigned`) await sql`UPDATE engine_accounts SET quota_primary = 'other'`
        if (scenario === `newer session`) {
          await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
            VALUES ('codex', 90, 0, ${minutes(1)})`
        }
        if (scenario === `expired`) state.now = NEW_RESET
        if (scenario === `missing` && state.answer.success) {
          state.answer.output.reading.weekly = null
        }
      }
      await poll()
      expect(state.calls).toEqual([`codex`])
      expect(await sql`SELECT * FROM engine_quota_history`).toEqual([])
      expect(await sql`SELECT session FROM engine_usage`).toEqual(
        scenario === `newer session` ? [{ session: 90 }] : [],
      )
    }))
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
    expect(found).toEqual([{
      account: `codex`,
      subscription: `codex`,
      until: UNTIL,
      runId: RUN,
      createdAt: CREATED,
    }])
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

const sameResetAllowed = (percent: number): Extract<RateLimitsRead, { success: true }> => ({
  success: true,
  output: {
    limits: {
      ordinaryUsageAllowed: true,
      main: {
        windows: [{ percent, durationMins: 10080, resetsAt: UNTIL }],
        limitReached: false,
        spendControlReached: false,
      },
      others: [],
    },
    reading: { session: null, weekly: { percent, resetsAt: UNTIL } },
  },
})

Deno.test(`#36 an unverified HostFiles drop at the same reset leaves usage and history intact`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
    await saveUsage(
      sql,
      `codex`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      NOW,
      QuotaSource.PlanRead,
    )
    expect(
      await saveUsage(
        sql,
        `codex`,
        { session: null, weekly: { percent: 10, resetsAt: UNTIL } },
        minutes(1),
        QuotaSource.HostFiles,
      ),
    ).toBe(false)
    expect(await sql`SELECT weekly, weekly_resets_at, read_at FROM engine_usage`).toEqual([
      { weekly: 80, weekly_resets_at: UNTIL, read_at: NOW },
    ])
    expect(await sql`SELECT percent, source, refill FROM engine_quota_history`).toEqual([
      { percent: 80, source: QuotaSource.PlanRead, refill: false },
    ])
  }))

Deno.test(`#36 unheld Codex poll confirms a lower weekly reading at the same reset and keeps session`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
    await live(sql, `codex`)
    await saveUsage(
      sql,
      `codex`,
      {
        session: { percent: 45, resetsAt: minutes(120) },
        weekly: { percent: 80, resetsAt: UNTIL },
      },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    const { state, poll } = polling(sql)
    state.answer = sameResetAllowed(15)
    await poll()
    expect(
      await sql`SELECT session, session_resets_at, weekly, weekly_resets_at, read_at
        FROM engine_usage WHERE account = 'codex'`,
    ).toEqual([{
      session: 45,
      session_resets_at: minutes(120),
      weekly: 15,
      weekly_resets_at: UNTIL,
      read_at: NOW,
    }])
    expect(
      await sql`SELECT percent, first_at, source, refill FROM engine_quota_history ORDER BY first_at`,
    ).toEqual([
      { percent: 80, first_at: minutes(-10), source: QuotaSource.PlanRead, refill: false },
      { percent: 15, first_at: NOW, source: QuotaSource.PlanRead, refill: true },
    ])
  }))

Deno.test(`#36 failed Codex confirmation leaves usage and history intact and retries`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
    await live(sql, `codex`)
    await saveUsage(
      sql,
      `codex`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    const { state, poll } = polling(sql)
    state.answer = { success: false, error: `timeout` }
    await poll()
    expect(await sql`SELECT weekly, read_at FROM engine_usage`).toEqual([
      { weekly: 80, read_at: minutes(-10) },
    ])
    expect(await sql`SELECT percent, refill FROM engine_quota_history`).toEqual([
      { percent: 80, refill: false },
    ])
    state.now = minutes(1)
    state.answer = sameResetAllowed(15)
    await poll()
    expect(state.calls).toHaveLength(2)
    expect(await sql`SELECT weekly FROM engine_usage`).toEqual([{ weekly: 15 }])
  }))

for (
  const [label, modify] of [
    [`ordinaryUsageAllowed null`, (a: Extract<RateLimitsRead, { success: true }>) => {
      a.output.limits.ordinaryUsageAllowed = null
    }],
    [`ordinaryUsageAllowed false`, (a: Extract<RateLimitsRead, { success: true }>) => {
      a.output.limits.ordinaryUsageAllowed = false
    }],
    [`limitReached true`, (a: Extract<RateLimitsRead, { success: true }>) => {
      a.output.limits.main.limitReached = true
    }],
    [`spendControlReached true`, (a: Extract<RateLimitsRead, { success: true }>) => {
      a.output.limits.main.spendControlReached = true
    }],
    [`weekly missing`, (a: Extract<RateLimitsRead, { success: true }>) => {
      a.output.reading.weekly = null
    }],
    [`weekly reset null`, (a: Extract<RateLimitsRead, { success: true }>) => {
      a.output.reading.weekly!.resetsAt = null
    }],
    [`weekly reset expired`, (a: Extract<RateLimitsRead, { success: true }>) => {
      a.output.reading.weekly!.resetsAt = NOW
    }],
  ] as const
) {
  Deno.test(`#36 Codex confirmation rejects partial or disallowed reading: ${label}`, () =>
    withSchema(async (sql) => {
      await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
      await live(sql, `codex`)
      await saveUsage(
        sql,
        `codex`,
        { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
        minutes(-10),
        QuotaSource.PlanRead,
      )
      const { state, poll } = polling(sql)
      const answer = structuredClone(sameResetAllowed(15)) as Extract<
        RateLimitsRead,
        { success: true }
      >
      modify(answer)
      state.answer = answer
      await poll()
      expect(await sql`SELECT weekly, weekly_resets_at, read_at FROM engine_usage`).toEqual([
        { weekly: 80, weekly_resets_at: UNTIL, read_at: minutes(-10) },
      ])
      expect(await sql`SELECT percent, refill FROM engine_quota_history`).toEqual([
        { percent: 80, refill: false },
      ])
    }))
}

Deno.test(`#36 stale Codex confirmation is rejected when a newer account or alias reading arrived`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary)
      VALUES ('codex', ${Provider.Codex}, NULL), ('alias', ${Provider.Codex}, 'codex')`
    await live(sql, `codex`)
    await saveUsage(
      sql,
      `codex`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    const { state, poll } = polling(sql)
    state.answer = sameResetAllowed(15)
    state.during = async () => {
      await saveUsage(
        sql,
        `alias`,
        { session: null, weekly: { percent: 85, resetsAt: UNTIL } },
        NOW,
        QuotaSource.HostFiles,
      )
    }
    await poll()
    expect(await sql`SELECT weekly, read_at FROM engine_usage WHERE account = 'codex'`).toEqual([
      { weekly: 80, read_at: minutes(-10) },
    ])
    expect(
      await sql`SELECT percent, last_at, refill FROM engine_quota_history ORDER BY first_at`,
    ).toEqual([
      { percent: 80, last_at: minutes(-10), refill: false },
      { percent: 85, last_at: NOW, refill: false },
    ])
  }))

Deno.test(`#36 duplicate Codex confirmations record exactly one refill row`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
    await live(sql, `codex`)
    await saveUsage(
      sql,
      `codex`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    const store = holdStore(sql)
    const [target] = await store.due(NOW)
    const { limits, reading } = sameResetAllowed(15).output
    await Promise.all([
      store.save(target, `codex`, reading, NOW, limits),
      store.save(target, `codex`, reading, NOW, limits),
    ])
    await store.save(target, `codex`, reading, minutes(1), limits)
    expect(await sql`SELECT weekly, read_at FROM engine_usage`).toEqual([
      { weekly: 15, read_at: minutes(1) },
    ])
    expect(
      await sql`SELECT percent, first_at, last_at, refill FROM engine_quota_history ORDER BY first_at`,
    ).toEqual([
      { percent: 80, first_at: minutes(-10), last_at: minutes(-10), refill: false },
      { percent: 15, first_at: NOW, last_at: minutes(1), refill: true },
    ])
  }))

Deno.test(`#36 active hold appearing during Codex confirmation blocks the refill`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
    await live(sql, `codex`)
    await saveUsage(
      sql,
      `codex`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    const { state, poll } = polling(sql)
    state.answer = sameResetAllowed(15)
    state.during = async () => {
      await sql`INSERT INTO engine_account_holds (account, until, run_id, created_at)
        VALUES ('codex', ${UNTIL}, ${RUN}, ${NOW})`
    }
    await poll()
    expect(await sql`SELECT weekly, read_at FROM engine_usage`).toEqual([
      { weekly: 80, read_at: minutes(-10) },
    ])
    expect(await sql`SELECT percent, refill FROM engine_quota_history`).toEqual([
      { percent: 80, refill: false },
    ])
    expect(await sql`SELECT account FROM engine_account_holds`).toEqual([{ account: `codex` }])
  }))

Deno.test(`#36 held Codex where holdRefilled is false cannot confirm a refill via save`, () =>
  withSchema(async (sql) => {
    await heldAtLimit(sql)
    await live(sql, `codex`)
    const { state, poll } = polling(sql)
    state.answer = sameResetAllowed(15)
    expect(await poll()).toBe(false)
    expect(await usage(sql)).toEqual([full])
    expect(await sql`SELECT account FROM engine_account_holds`).toHaveLength(1)
    expect(await sql`SELECT * FROM engine_quota_history`).toEqual([])
  }))

Deno.test(`#36 Codex confirmation isolates groups and shared aliases`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary)
      VALUES ('codex-a', ${Provider.Codex}, NULL),
             ('codex-a-alias', ${Provider.Codex}, 'codex-a'),
             ('codex-b', ${Provider.Codex}, NULL)`
    await live(sql, `codex-a`)
    const groupB = await otherGroup(sql)
    await accountInGroup(sql, `codex-a-alias`, groupB)
    await accountInGroup(sql, `codex-b`, groupB)
    await saveUsage(
      sql,
      `codex-a`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    await saveUsage(
      sql,
      `codex-a-alias`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    await saveUsage(
      sql,
      `codex-b`,
      { session: null, weekly: { percent: 70, resetsAt: UNTIL } },
      minutes(-10),
      QuotaSource.PlanRead,
    )
    const { state, poll } = polling(sql)
    state.answer = sameResetAllowed(15)
    await poll()
    expect(
      await sql`SELECT account, weekly FROM engine_usage ORDER BY account`,
    ).toEqual([
      { account: `codex-a`, weekly: 15 },
      { account: `codex-a-alias`, weekly: 80 },
      { account: `codex-b`, weekly: 70 },
    ])
    const [aliasGroup] =
      await sql`SELECT group_id FROM account_groups WHERE account = 'codex-a-alias'`
    const scope = { groups: new Set<string>([aliasGroup.group_id]), unassigned: false }
    expect(
      (await readQuotaPools(sql, scope, NOW)).pools.map((p) => [
        p.accounts,
        p.history.map((h) => [h.percent, h.refill]),
      ]),
    ).toEqual([
      [[`codex-a-alias`], [[80, false], [15, true]]],
      [[`codex-b`], [[70, false]]],
    ])
  }))

Deno.test(`#36 shared Codex alias duplicate confirmation updates usage and keeps one refill row`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary)
      VALUES ('codex-a', ${Provider.Codex}, NULL),
             ('codex-b', ${Provider.Codex}, 'codex-a')`
    await saveUsage(
      sql,
      `codex-a`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      NOW,
      QuotaSource.PlanRead,
    )
    await saveUsage(
      sql,
      `codex-b`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      NOW,
      QuotaSource.PlanRead,
    )

    expect(
      await saveProviderUsage(
        sql,
        `codex-a`,
        { session: null, weekly: { percent: 15, resetsAt: UNTIL } },
        minutes(1),
        QuotaSource.PlanRead,
        { provider: Provider.Codex, subscription: `codex-a` },
      ),
    ).toBe(true)
    expect(
      await saveProviderUsage(
        sql,
        `codex-b`,
        { session: null, weekly: { percent: 15, resetsAt: UNTIL } },
        minutes(2),
        QuotaSource.PlanRead,
        { provider: Provider.Codex, subscription: `codex-a` },
      ),
    ).toBe(true)

    expect(await sql`SELECT account, weekly, read_at FROM engine_usage ORDER BY account`).toEqual([
      { account: `codex-a`, weekly: 15, read_at: minutes(1) },
      { account: `codex-b`, weekly: 15, read_at: minutes(2) },
    ])
    expect(
      await sql`SELECT percent, first_at, last_at, refill FROM engine_quota_history
        ORDER BY first_at, tie_order`,
    ).toEqual([
      { percent: 80, first_at: NOW, last_at: NOW, refill: false },
      { percent: 15, first_at: minutes(1), last_at: minutes(2), refill: true },
    ])
  }))

Deno.test(`#36 shared Codex alias higher reading after refill updates usage with an ordinary row`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary)
      VALUES ('codex-a', ${Provider.Codex}, NULL),
             ('codex-b', ${Provider.Codex}, 'codex-a')`
    await saveUsage(
      sql,
      `codex-a`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      NOW,
      QuotaSource.PlanRead,
    )
    await saveUsage(
      sql,
      `codex-b`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      NOW,
      QuotaSource.PlanRead,
    )

    expect(
      await saveProviderUsage(
        sql,
        `codex-a`,
        { session: null, weekly: { percent: 15, resetsAt: UNTIL } },
        minutes(1),
        QuotaSource.PlanRead,
        { provider: Provider.Codex, subscription: `codex-a` },
      ),
    ).toBe(true)
    expect(
      await saveProviderUsage(
        sql,
        `codex-b`,
        { session: null, weekly: { percent: 25, resetsAt: UNTIL } },
        minutes(2),
        QuotaSource.PlanRead,
        { provider: Provider.Codex, subscription: `codex-a` },
      ),
    ).toBe(true)

    expect(await sql`SELECT account, weekly, read_at FROM engine_usage ORDER BY account`).toEqual([
      { account: `codex-a`, weekly: 15, read_at: minutes(1) },
      { account: `codex-b`, weekly: 25, read_at: minutes(2) },
    ])
    expect(
      await sql`SELECT percent, first_at, last_at, refill FROM engine_quota_history
        ORDER BY first_at, tie_order`,
    ).toEqual([
      { percent: 80, first_at: NOW, last_at: NOW, refill: false },
      { percent: 15, first_at: minutes(1), last_at: minutes(1), refill: true },
      { percent: 25, first_at: minutes(2), last_at: minutes(2), refill: false },
    ])
  }))

Deno.test(`#36 concurrent shared Codex alias confirmations write only one refill row`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary)
      VALUES ('codex-a', ${Provider.Codex}, NULL),
             ('codex-b', ${Provider.Codex}, 'codex-a')`
    await saveUsage(
      sql,
      `codex-a`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      NOW,
      QuotaSource.PlanRead,
    )
    await saveUsage(
      sql,
      `codex-b`,
      { session: null, weekly: { percent: 80, resetsAt: UNTIL } },
      NOW,
      QuotaSource.PlanRead,
    )

    await Promise.all([
      saveProviderUsage(
        sql,
        `codex-a`,
        { session: null, weekly: { percent: 15, resetsAt: UNTIL } },
        minutes(1),
        QuotaSource.PlanRead,
        { provider: Provider.Codex, subscription: `codex-a` },
      ),
      saveProviderUsage(
        sql,
        `codex-b`,
        { session: null, weekly: { percent: 15, resetsAt: UNTIL } },
        minutes(1),
        QuotaSource.PlanRead,
        { provider: Provider.Codex, subscription: `codex-a` },
      ),
    ])

    expect(
      await sql`SELECT percent, first_at, last_at, refill FROM engine_quota_history
        WHERE refill ORDER BY first_at, tie_order`,
    ).toEqual([
      { percent: 15, first_at: minutes(1), last_at: minutes(1), refill: true },
    ])
  }))

Deno.test(`#36 concurrent saveProviderUsage and holdStore.lift never deadlock`, () =>
  withSchema(async (sql) => {
    const store = holdStore(sql)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
    for (let i = 0; i < 20; i++) {
      const at = minutes(i + 1)
      const created = minutes(i)
      await sql`DELETE FROM engine_account_holds WHERE account = 'codex'`
      await sql`INSERT INTO engine_account_holds (account, until, run_id, created_at)
        VALUES ('codex', ${UNTIL}, ${RUN}, ${created})`
      await sql`INSERT INTO engine_usage
        (account, session, session_resets_at, weekly, weekly_resets_at, read_at, weekly_read_at)
        VALUES ('codex', 100, ${minutes(90)}, 80, ${UNTIL}, ${created}, ${created})
        ON CONFLICT (account) DO UPDATE SET
          session = 100, session_resets_at = ${minutes(90)},
          weekly = 80, weekly_resets_at = ${UNTIL}, read_at = ${created}, weekly_read_at = ${created}`
      const [candidate] = await store.candidates(at)
      const reading = { session: null, weekly: { percent: 15, resetsAt: UNTIL } }
      await Promise.all([
        saveProviderUsage(sql, `codex`, reading, at, QuotaSource.PlanRead, {
          provider: Provider.Codex,
          subscription: `codex`,
        }),
        store.lift(candidate, reading, at),
      ])
    }
  }))
