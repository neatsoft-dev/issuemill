import { expect } from "@std/expect"
import postgres from "postgres"
import { compareMigrationFiles } from "@spy4x/server/db"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  type GroupScope,
  Provider,
  QUOTA_GAP_MS,
  recoverLocalHourObservations,
} from "@domain/engine"
import { holdStore, usageRefresher, usageStore } from "@server/engine-queue/+lib.ts"
import { insertRun, saveIngest } from "@server/engine-runs/+lib.ts"
import { readAgyQuota } from "@server/engine-runs/agy-quota.ts"
import {
  purgeQuotaHistory,
  QUOTA_HISTORY_MS,
  QUOTA_POOL_ALL,
  QuotaSource,
  recordQuota,
} from "@server/engine-runs/quota-history.ts"
import { readQuotaPools } from "@server/engine-runs/quota-pools.ts"
import type { QuotaPromotion } from "@server/engine-runs/quota-promotions.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { saveUsage, type UsageReading } from "@server/engine-runs/usage.ts"
import { type HostAccount, saveOfferedAccounts } from "@server/engine-settings/account.ts"
import { cleanupSteps } from "@server/jobs/cleanup.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"
import { accountInGroup, engineGroup, onAccount, otherGroup } from "./engine-groups.ts"

/**
 * The weekly quota history (docs/queue-dispatch.md, "Quota history") on a real Postgres with every
 * migration applied: what a reading adds to a timeline, who reads it and how long it stays. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are
 * missing rather than skipping.
 */

const NOW = new Date(`2026-12-26T05:00:00.000Z`)
const MINUTE = 60_000
const minutes = (n: number) => new Date(NOW.getTime() + n * MINUTE)
const RESET = minutes(4 * 24 * 60)
const LATER = minutes(6 * 24 * 60)

const { withSchema, withFreshSchema } = migratedSchema({ max: 8 })

/** Offers `account` on the host; `primary` names the account whose quota it shares. */
const offer = (
  sql: postgres.Sql,
  account: string,
  primary: string | null = null,
  provider = Provider.Antigravity,
) =>
  sql`INSERT INTO engine_accounts (account, provider, quota_primary)
    VALUES (${account}, ${provider}, ${primary})
    ON CONFLICT (account) DO UPDATE
      SET provider = EXCLUDED.provider, quota_primary = EXCLUDED.quota_primary`

/** The pools with history that `scope` sees; by default, those of accounts of no group. */
const recorded = async (
  sql: postgres.Sql,
  now: Date,
  scope: GroupScope = { groups: new Set(), unassigned: true },
  promotions: QuotaPromotion[] = [],
) =>
  (await readQuotaPools(sql, scope, now, promotions)).pools
    .filter((pool) => pool.history.length > 0)

/** Three names of one Antigravity login. */
async function aliases(sql: postgres.Sql) {
  await offer(sql, `agy`)
  await offer(sql, `agy-one`, `agy`)
  await offer(sql, `agy-two`, `agy`)
}

/** A live project for each name, including aliases in distinct groups. */
async function live(sql: postgres.Sql, ...names: string[]) {
  for (const name of names) {
    await onAccount(sql, name, name)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${name}, FALSE, ${NOW})`
  }
}

/** A zero-turn command whose reply, completion time and account changes the test controls. */
function polling(sql: postgres.Sql) {
  const state = {
    now: NOW,
    pools: [`gemini`, `3p`],
    reset: null as string | null,
    success: true,
    calls: [] as string[],
    during: async () => {},
  }
  const refresh = usageRefresher({
    store: usageStore(sql),
    now: () => state.now,
    run: async ({ account }, argv) => {
      state.calls.push(account)
      expect(argv).toEqual([`agy`, `usage`, `--json`])
      await state.during()
      const buckets = state.pools.map((pool) => ({
        id: `${pool}-weekly`,
        window: `weekly`,
        reset_time: state.reset,
        remaining_fraction: pool === `gemini` ? 0.9568 : 1,
      }))
      const stdout = JSON.stringify({
        status: `SUCCESS`,
        num_turns: 0,
        command: { name: `usage`, data: { groups: [{ buckets }] } },
      })
      return { success: state.success, code: state.success ? 0 : 1, stdout, stderr: `` }
    },
  })
  return { state, refresh }
}

Deno.test(`Antigravity polls live aliases once per login and dates both pools at request start (#3199)`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    await offer(sql, `other`)
    await offer(sql, `codex`, null, Provider.Codex)
    const { state, refresh } = polling(sql)
    await refresh()
    expect(state.calls).toEqual([])
    const group = await otherGroup(sql)
    await accountInGroup(sql, `agy-two`, group)
    await live(sql, `agy`, `agy-one`, `agy-two`, `other`, `codex`)
    await sql`INSERT INTO engine_account_pauses (account, reason, updated_by) VALUES ('agy', 'wait', 1)`
    await sql`INSERT INTO engine_account_holds (account, until, run_id) VALUES ('agy-one', ${RESET}, ${uuidV7()})`
    state.during = async () => {
      await Promise.resolve()
      state.now = minutes(1)
    }
    await Promise.all([refresh(), refresh()])
    expect(state.calls.sort()).toEqual([`agy`, `other`])
    expect((await rows(sql)).map((r) => [r.subscription, r.pool, r.percent, r.lastAt, r.source]))
      .toEqual(
        [`agy`, `other`].flatMap(
          (name) => [[name, `3p`, 0, NOW, QuotaSource.PlanRead], [
            name,
            `gemini`,
            4.32,
            NOW,
            QuotaSource.PlanRead,
          ]],
        ),
      )
    expect(await sql`SELECT account FROM engine_usage`).toEqual([])
    expect(await sql`SELECT account FROM engine_account_pauses`).toEqual([{ account: `agy` }])
    expect(await sql`SELECT account FROM engine_account_holds`).toEqual([{ account: `agy-one` }])
    const visible = await recorded(sql, state.now, { groups: new Set([group]), unassigned: false })
    expect(visible.map((t) => [t.accounts, t.pool]))
      .toEqual([[[`agy-two`], `gemini`], [[`agy-two`], `3p`]])
    const restarted = polling(sql)
    restarted.state.now = minutes(5)
    await restarted.refresh()
    expect(restarted.state.calls).toEqual([])
    await sql`UPDATE engine_quota_history SET resets_at = ${
      minutes(5)
    } WHERE subscription='agy' AND pool='3p'`
    state.now = minutes(5)
    await refresh()
    expect(state.calls.length).toBe(3)
    restarted.state.now = minutes(6)
    await restarted.refresh()
    expect(restarted.state.calls).toEqual([`other`])
  }))

Deno.test(`Antigravity retries missing pools and failed or empty commands without filling unknowns`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    await live(sql, `agy-one`)
    const { state, refresh } = polling(sql)
    state.success = false
    await expect(refresh()).rejects.toThrow()
    await refresh()
    expect(state.calls.length).toBe(1)
    state.now = minutes(1)
    state.success = true
    state.pools = []
    await expect(refresh()).rejects.toThrow()
    expect(await rows(sql)).toEqual([])
    state.now = minutes(2)
    state.pools = [`3p`]
    await expect(refresh()).rejects.toThrow()
    expect((await rows(sql)).map((r) => r.pool)).toEqual([`3p`])
    state.now = minutes(3)
    state.pools.push(`gemini`)
    await refresh()
    expect(state.calls.length).toBe(4)
    expect((await rows(sql)).map((r) => r.lastAt)).toEqual([minutes(3), minutes(3)])
  }))

Deno.test(`Antigravity backs off after a rejected reading and keeps the accepted pool (#3199)`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    await live(sql, `agy-one`)
    const { state, refresh } = polling(sql)
    state.reset = `2099-01-01T00:00:00Z`
    await record(sql, { pool: `gemini`, percent: 5, resetsAt: new Date(state.reset) })
    state.now = minutes(6)
    await expect(refresh()).rejects.toThrow()
    expect((await rows(sql)).map((r) => [r.pool, r.lastAt])).toEqual([
      [`3p`, minutes(6)],
      [`gemini`, NOW],
    ])
    state.now = minutes(6.25)
    await refresh()
    expect(state.calls.length).toBe(1)
    state.now = minutes(7)
    await expect(refresh()).rejects.toThrow()
    expect(state.calls.length).toBe(2)
  }))

Deno.test(`Antigravity rolls back both pools when the second insert fails`, () =>
  withFreshSchema(async (sql) => {
    await aliases(sql)
    await live(sql, `agy-one`)
    await sql`ALTER TABLE engine_quota_history ADD CONSTRAINT reject CHECK (pool <> '3p')`
    await expect(polling(sql).refresh()).rejects.toThrow()
    expect(await rows(sql)).toEqual([])
  }))

for (const change of [`removed`, `remapped`]) {
  Deno.test(`Antigravity discards an in-flight reading for a ${change} alias`, () =>
    withSchema(async (sql) => {
      await aliases(sql)
      await live(sql, `agy-one`)
      const { state, refresh } = polling(sql)
      state.during = async () => {
        if (change === `removed`) await sql`DELETE FROM engine_accounts WHERE account='agy-one'`
        else await offer(sql, `agy-one`, `other`)
      }
      await refresh()
      expect(state.calls).toEqual([`agy-one`])
      expect(await rows(sql)).toEqual([])
    }))
}

interface Sample {
  account?: string
  pool?: string
  percent?: number
  resetsAt?: Date | null
  at?: Date
  source?: QuotaSource
  refill?: boolean
}

const record = (sql: postgres.Sql, sample: Sample = {}) =>
  sql.begin((tx) =>
    recordQuota(tx, {
      account: `agy`,
      pool: QUOTA_POOL_ALL,
      percent: 40,
      resetsAt: RESET,
      at: NOW,
      source: QuotaSource.Ping,
      refill: false,
      ...sample,
    })
  )

const rows = async (sql: postgres.Sql) => [
  ...await sql`SELECT provider, subscription, pool, first_at AS "firstAt", last_at AS "lastAt",
      percent, resets_at AS "resetsAt", source, refill
    FROM engine_quota_history ORDER BY provider, subscription, pool, first_at, tie_order`,
]

const row = (
  firstAt: Date,
  lastAt = firstAt,
  percent = 40,
  resetsAt: Date | null = RESET,
  source = QuotaSource.Ping,
  refill = false,
) => ({
  provider: Provider.Antigravity,
  subscription: `agy`,
  pool: QUOTA_POOL_ALL,
  firstAt,
  lastAt,
  percent,
  resetsAt,
  source,
  refill,
})

const weekly = (percent: number, resetsAt: Date | null = RESET): UsageReading => ({
  session: null,
  weekly: { percent, resetsAt },
})

const ADMIN = async (sql: postgres.Sql): Promise<GroupScope> => ({
  groups: new Set([await engineGroup(sql), await otherGroup(sql)]),
  unassigned: true,
})

const DECISIONS: [string, Sample | null, Sample, ReturnType<typeof row>[]][] = [
  [`the first reading starts a timeline`, null, {}, [row(NOW)]],
  [
    `an equal ordinary reading within the gap extends the row and updates its source`,
    {},
    { at: new Date(NOW.getTime() + QUOTA_GAP_MS), source: QuotaSource.RunStream },
    [row(NOW, minutes(15), 40, RESET, QuotaSource.RunStream)],
  ],
  [
    `equal readings without a reset time are one stretch`,
    { resetsAt: null },
    { resetsAt: null, at: minutes(1) },
    [row(NOW, minutes(1), 40, null)],
  ],
  [
    `a late equal reading cannot change the source or mark a refill`,
    {},
    { at: minutes(-1), source: QuotaSource.HostFiles, refill: true },
    [row(NOW)],
  ],
  [
    `an equal reading after a gap starts a new row`,
    {},
    { at: new Date(NOW.getTime() + QUOTA_GAP_MS + 1) },
    [row(NOW), row(new Date(NOW.getTime() + QUOTA_GAP_MS + 1))],
  ],
  [
    `a late reading of an older window adds nothing`,
    { resetsAt: LATER },
    { percent: 90, at: minutes(1) },
    [row(NOW, NOW, 40, LATER)],
  ],
  [
    `a lower percent in the same window adds nothing`,
    {},
    { percent: 30, at: minutes(1) },
    [row(NOW)],
  ],
  [
    `a confirmed refill in the same window adds a marked row`,
    {},
    { percent: 2, at: minutes(1), refill: true },
    [row(NOW), row(minutes(1), minutes(1), 2, RESET, QuotaSource.Ping, true)],
  ],
  [
    `a later reset adds a row, also with a lower percent`,
    {},
    { percent: 1, resetsAt: LATER, at: minutes(1) },
    [row(NOW), row(minutes(1), minutes(1), 1, LATER)],
  ],
  [
    `a higher percent adds a row`,
    {},
    { percent: 41, at: minutes(1) },
    [row(NOW), row(minutes(1), minutes(1), 41)],
  ],
  [
    `a refill at the current observation time cannot lower the percent`,
    {},
    { percent: 0, refill: true },
    [row(NOW)],
  ],
  [
    `a verified refill ignores a higher reading at the same instant`,
    { percent: 0, refill: true },
    { percent: 31 },
    [row(NOW, NOW, 0, RESET, QuotaSource.Ping, true)],
  ],
  [
    `a verified refill ignores a duplicate confirmation from another source`,
    { percent: 0, refill: true },
    { percent: 0, refill: true, source: QuotaSource.HostFiles },
    [row(NOW, NOW, 0, RESET, QuotaSource.Ping, true)],
  ],
  [
    `a verified refill ignores a newer reading missing its reset`,
    { percent: 0, refill: true },
    { percent: 31, resetsAt: null, at: minutes(1) },
    [row(NOW, NOW, 0, RESET, QuotaSource.Ping, true)],
  ],
  [
    `a reading that loses the reset time adds a row`,
    {},
    { resetsAt: null, at: minutes(1) },
    [row(NOW), row(minutes(1), minutes(1), 40, null)],
  ],
  [
    `distinct readings in one millisecond keep their observation time`,
    {},
    { percent: 41 },
    [row(NOW), row(NOW, NOW, 41)],
  ],
]

for (const count of [2, 3]) {
  Deno.test(`a refill one millisecond after ${count} tied readings appears once`, () =>
    withSchema(async (sql) => {
      await offer(sql, `agy`)
      const values = [40, 41, 42].slice(0, count)
      for (const percent of values) await record(sql, { percent })
      expect(await record(sql, { percent: 41 })).toBe(count === 2)
      await record(sql, { percent: values.at(-1)!, source: QuotaSource.HostFiles })
      const at = new Date(NOW.getTime() + 1)
      const refill = { percent: 0, at, refill: true }
      expect(await record(sql, refill)).toBe(true)
      expect(await record(sql, refill)).toBe(false)
      expect(await rows(sql)).toEqual([
        ...values.map((percent, i) =>
          row(NOW, NOW, percent, RESET, i === count - 1 ? QuotaSource.HostFiles : QuotaSource.Ping)
        ),
        row(at, at, 0, RESET, QuotaSource.Ping, true),
      ])
      expect(await sql`SELECT tie_order FROM engine_quota_history ORDER BY first_at, tie_order`)
        .toEqual([...values.keys(), 0].map((tie_order) => ({ tie_order })))
      const [timeline] = await recorded(sql, at)
      expect(timeline.history.map((o) => o.percent)).toEqual([...values, 0])
    }))
}

for (const [name, first, next, expected] of DECISIONS) {
  Deno.test(name, () =>
    withSchema(async (sql) => {
      await offer(sql, `agy`)
      if (first) await record(sql, first)
      await record(sql, next)
      expect(await rows(sql)).toEqual(expected)
    }))
}

Deno.test(`an equal refill clips the promotion even after another equal reading`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await record(sql)
    await record(sql, { at: minutes(15), refill: true })
    await record(sql, { at: minutes(16), source: QuotaSource.RunStream })
    const [timeline] = await recorded(sql, minutes(16), undefined, [{
      provider: Provider.Antigravity,
      subscription: `agy`,
      pool: QUOTA_POOL_ALL,
      start: NOW,
      end: RESET,
      multiplier: 2,
      evidence: `provider`,
      providerAdjusted: false,
    }])
    expect(timeline.reading?.promotions?.map((promotion) => promotion.start))
      .toEqual([minutes(15).toISOString()])
    expect(await rows(sql)).toEqual([
      row(NOW),
      row(minutes(15), minutes(16), 40, RESET, QuotaSource.RunStream, true),
    ])
  }))

for (const [percent, resetsAt] of [[31, RESET], [79, LATER]] as const) {
  Deno.test(`a verified refill from ${percent}% to zero survives a late alias reading (#3120)`, () =>
    withSchema(async (sql) => {
      await aliases(sql)
      await record(sql, { percent })
      const refill = { percent: 0, resetsAt, at: minutes(2), refill: true }
      await record(sql, refill)
      await record(sql, { ...refill, account: `agy-one` })
      await record(sql, { account: `agy-two`, percent, resetsAt, at: minutes(1) })
      expect(await rows(sql)).toEqual([
        row(NOW, NOW, percent),
        row(minutes(2), minutes(2), 0, resetsAt, QuotaSource.Ping, true),
      ])
      await record(sql, { percent: 3, resetsAt, at: minutes(3) })
      expect((await rows(sql)).at(-1)).toEqual(row(minutes(3), minutes(3), 3, resetsAt))
    }))
}

for (
  const [percent, reset, source] of [
    [31, RESET, QuotaSource.RunStream],
    [79, LATER, QuotaSource.HostFiles],
  ] as const
) {
  Deno.test(`a delayed ${percent}% reading cannot undo a weekly refill (#3152)`, () =>
    withSchema(async (sql) => {
      await offer(sql, `agy`)
      await saveUsage(sql, `agy`, weekly(percent), NOW, source)
      const zero = weekly(0, reset)
      expect(await saveUsage(sql, `agy`, zero, minutes(2), QuotaSource.Ping, minutes(1))).toBe(true)
      const delayed = weekly(percent, reset)
      const saved = await saveUsage(sql, `agy`, delayed, minutes(1), source)
      expect(await sql`SELECT weekly, weekly_resets_at, weekly_read_at, read_at FROM engine_usage`)
        .toEqual([{
          weekly: 0,
          weekly_resets_at: reset,
          weekly_read_at: minutes(2),
          read_at: minutes(2),
        }])
      expect(saved).toBe(false)
      expect(await rows(sql)).toEqual([
        row(NOW, NOW, percent, RESET, source),
        row(minutes(2), minutes(2), 0, reset, QuotaSource.Ping, true),
      ])
    }))
}

for (
  const [percent, reset] of [[31, RESET], [79, LATER]] as const
) {
  for (const source of [QuotaSource.RunStream, QuotaSource.HostFiles] as const) {
    Deno.test(`delayed, undated, duplicate and partial ${percent}% ${source} samples cannot regress a refill (#3185)`, () =>
      withSchema(async (sql) => {
        await offer(sql, `agy`)
        await saveUsage(sql, `agy`, weekly(percent), NOW, source)
        expect(
          await saveUsage(sql, `agy`, weekly(0, reset), minutes(2), QuotaSource.Ping, minutes(1)),
        ).toBe(true)
        // Delayed dated, tied duplicate, undated, and partial samples right after the refill are rejected.
        expect(await saveUsage(sql, `agy`, weekly(percent, reset), minutes(1), source)).toBe(false)
        expect(await saveUsage(sql, `agy`, weekly(percent, reset), minutes(2), source)).toBe(false)
        expect(
          await saveUsage(
            sql,
            `agy`,
            weekly(percent, reset),
            minutes(3),
            source,
            undefined,
            undefined,
            false,
          ),
        ).toBe(false)
        expect(await saveUsage(sql, `agy`, weekly(percent, null), minutes(3), source)).toBe(false)
        expect(
          await saveUsage(
            sql,
            `agy`,
            { session: { percent: 90, resetsAt: reset }, weekly: null },
            minutes(1),
            source,
          ),
        ).toBe(false)
        expect(
          await saveUsage(
            sql,
            `agy`,
            { session: { percent: 90, resetsAt: reset }, weekly: null },
            minutes(3),
            source,
            undefined,
            undefined,
            false,
          ),
        ).toBe(false)
        // A newer complete sample advances both usage and history; missing session window stays unknown.
        expect(await saveUsage(sql, `agy`, weekly(5, reset), minutes(3), source)).toBe(true)
        // Duplicate at the same timestamp does not advance timestamps or regress.
        expect(await saveUsage(sql, `agy`, weekly(5, reset), minutes(3), source)).toBe(true)
        // Delayed dated session-only, undated weekly, undated session-only, and partial dated replays still cannot regress after latest.refill clears.
        expect(
          await saveUsage(
            sql,
            `agy`,
            { session: { percent: 90, resetsAt: reset }, weekly: null },
            minutes(2),
            source,
          ),
        ).toBe(false)
        expect(
          await saveUsage(
            sql,
            `agy`,
            weekly(percent, reset),
            minutes(4),
            source,
            undefined,
            undefined,
            false,
          ),
        ).toBe(false)
        expect(
          await saveUsage(
            sql,
            `agy`,
            { session: { percent: 90, resetsAt: reset }, weekly: null },
            minutes(4),
            source,
            undefined,
            undefined,
            false,
          ),
        ).toBe(false)
        expect(await saveUsage(sql, `agy`, weekly(percent, null), minutes(4), source)).toBe(false)
        expect(
          await sql`
            SELECT session, session_resets_at, weekly, weekly_resets_at, weekly_read_at, read_at
              FROM engine_usage`,
        ).toEqual([{
          session: 0,
          session_resets_at: null,
          weekly: 5,
          weekly_resets_at: reset,
          weekly_read_at: minutes(3),
          read_at: minutes(3),
        }])
        expect(await rows(sql)).toEqual([
          row(NOW, NOW, percent, RESET, source),
          row(minutes(2), minutes(2), 0, reset, QuotaSource.Ping, true),
          row(minutes(3), minutes(3), 5, reset, source, false),
        ])
      }))
  }
}

Deno.test(`an undated RunStream reading still saves when no refill covers the timeline (#3185)`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(18, RESET),
        NOW,
        QuotaSource.RunStream,
        undefined,
        undefined,
        false,
      ),
    ).toBe(true)
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(22, RESET),
        minutes(1),
        QuotaSource.RunStream,
        undefined,
        undefined,
        false,
      ),
    ).toBe(true)
    expect(await rows(sql)).toEqual([
      row(NOW, NOW, 18, RESET, QuotaSource.RunStream),
      row(minutes(1), minutes(1), 22, RESET, QuotaSource.RunStream),
    ])
  }))

for (
  const [name, reading, at] of [
    [`tied replay`, weekly(31, LATER), NOW],
    [`missing reset`, weekly(31, null), minutes(1)],
    [`earlier reset`, weekly(31), minutes(1)],
    [`unverified drop`, weekly(0, LATER), minutes(1)],
  ] as const
) {
  Deno.test(`a refill rejects an alias (${name}) and preserves the caller's transaction`, () =>
    withSchema(async (sql) => {
      await aliases(sql)
      await record(sql, { percent: 10, resetsAt: LATER, refill: true })
      await sql.begin(async (tx) => {
        expect(await saveUsage(tx, `agy-one`, reading, at, QuotaSource.RunStream)).toBe(false)
        expect(await tx`SELECT account FROM engine_usage`).toEqual([])
        expect(await saveUsage(tx, `agy`, weekly(12, LATER), minutes(2), QuotaSource.Ping)).toBe(
          true,
        )
      })
      expect(await sql`SELECT account, weekly FROM engine_usage`).toEqual([{
        account: `agy`,
        weekly: 12,
      }])
      expect(await rows(sql)).toEqual([
        row(NOW, NOW, 10, LATER, QuotaSource.Ping, true),
        row(minutes(2), minutes(2), 12, LATER),
      ])
    }))
}

Deno.test(`three aliases of one login read one timeline and keep their own usage rows`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    await saveUsage(sql, `agy`, weekly(10), NOW, QuotaSource.Ping)
    await saveUsage(sql, `agy-one`, weekly(20), minutes(1), QuotaSource.Ping)
    await saveUsage(sql, `agy-two`, weekly(30), minutes(2), QuotaSource.Ping)
    const read = await recorded(sql, minutes(3))
    expect(read.map((timeline) => [timeline.accounts, timeline.history.map((o) => o.percent)]))
      .toEqual([[[`agy`, `agy-one`, `agy-two`], [10, 20, 30]]])
    expect([
      ...await sql`SELECT account, weekly FROM engine_usage ORDER BY account`,
    ]).toEqual([
      { account: `agy`, weekly: 10 },
      { account: `agy-one`, weekly: 20 },
      { account: `agy-two`, weekly: 30 },
    ])
  }))

Deno.test(`independent accounts keep timelines of their own`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await offer(sql, `other`)
    await record(sql)
    await record(sql, { account: `other`, at: minutes(1) })
    expect((await rows(sql)).map((r) => r.subscription)).toEqual([`agy`, `other`])
  }))

Deno.test(`a name offered under another provider does not continue its old timeline`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`, null, Provider.Claude)
    await record(sql)
    await offer(sql, `agy`, null, Provider.Codex)
    await record(sql, { at: minutes(1) })
    expect((await rows(sql)).map((r) => r.provider)).toEqual([Provider.Claude, Provider.Codex])
    const [timeline] = await recorded(sql, minutes(2))
    expect([timeline.provider, timeline.history.length]).toEqual([Provider.Codex, 1])
  }))

Deno.test(`fractional quota migration keeps whole readings and rejects nonfinite values`, async () => {
  const migration = `t_2026_12_30_064500_fractional_quota.sql`
  await withFreshSchema(async (sql, before) => {
    await offer(sql, `agy`)
    await before`INSERT INTO engine_quota_history
      (provider, subscription, pool, first_at, last_at, percent, resets_at, source)
      VALUES (${Provider.Antigravity}, 'agy', 'all', ${NOW}, ${NOW}, 40, ${RESET}, ${QuotaSource.Ping})`
    await applyMigrations(sql, [
      migration,
      `t_2026_12_30_081938_quota_ties.sql`,
      `2027_01_02_115000_quota_history_quarter_ends.sql`,
    ])
    await record(sql, { percent: 40.01, at: minutes(1) })
    expect(await rows(sql)).toEqual([row(NOW), row(minutes(1), minutes(1), 40.01)])
    for (const percent of [NaN, Infinity, -Infinity, -0.01]) {
      await expect(sql`UPDATE engine_quota_history SET percent = ${percent}`).rejects.toThrow(
        `engine_quota_history_percent_check`,
      )
    }
  }, migrationNames().filter((name) => compareMigrationFiles(name, migration) < 0))
})

Deno.test(`fractional weekly changes and the first deadline survive per pool (#3198)`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const reset = new Date(`2099-01-01T00:00:00Z`)
    for (
      const [minute, gemini, third] of [[0, 0.9568, 1], [1, 0.9537, 0.9989], [2, 0.9537, 0.9989]]
    ) {
      const weekly = { window: `weekly`, reset_time: `2099-01-01T00:00:00Z` }
      const buckets = [
        { ...weekly, id: `gemini-weekly`, remaining_fraction: gemini },
        {
          ...weekly,
          id: `3p-weekly`,
          remaining_fraction: third,
          reset_time: minute ? weekly.reset_time : null,
        },
      ]
      const output = JSON.stringify({
        status: `SUCCESS`,
        num_turns: 0,
        command: { name: `usage`, data: { groups: [{ buckets }] } },
      })
      const reading = await readAgyQuota(() =>
        Promise.resolve({ success: true, code: 0, stdout: output })
      )
      for (const pool of [`gemini`, `3p`] as const) {
        const window = reading.success ? reading.output[pool] : null
        if (!window) throw new Error(`Missing ${pool} reading`)
        await record(sql, { pool, ...window, at: minutes(minute) })
      }
    }
    const read = await recorded(sql, minutes(2))
    const [first, last, deadline] = [NOW, minutes(2), reset].map((at) => at.toISOString())
    expect(read.map(({ pool, history }) => [
      pool,
      history.map(({ percent, resetsAt, lastAt }) => [percent, resetsAt, lastAt]),
    ])).toEqual([
      [`gemini`, [[4.32, deadline, first], [4.63, deadline, last]]],
      [`3p`, [[0, null, first], [0.11, deadline, last]]],
    ])
  }))

Deno.test(`two model pools of one subscription stay separate`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await record(sql)
    await record(sql, { pool: `opus`, at: minutes(1) })
    const read = await recorded(sql, minutes(2))
    expect(read.map((timeline) => [timeline.pool, timeline.history.length]))
      .toEqual([[QUOTA_POOL_ALL, 1], [`opus`, 1]])
  }))

Deno.test(`an account that is not offered saves usage without history`, () =>
  withSchema(async (sql) => {
    expect(await saveUsage(sql, `unknown`, weekly(10), NOW, QuotaSource.Ping)).toBe(true)
    expect(await sql`SELECT weekly FROM engine_usage`).toEqual([{ weekly: 10 }])
    expect(await rows(sql)).toEqual([])
  }))

Deno.test(`a session-only and a rejected reading write no history`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const session = { session: { percent: 5, resetsAt: RESET }, weekly: null }
    expect(await saveUsage(sql, `agy`, session, NOW, QuotaSource.Ping)).toBe(true)
    expect(await rows(sql)).toEqual([])
    await saveUsage(sql, `agy`, weekly(50), minutes(1), QuotaSource.Ping)
    // An older session window rejects the whole reading, whose week alone would be news.
    const older = { ...weekly(60), session: { percent: 5, resetsAt: minutes(60) } }
    expect(await saveUsage(sql, `agy`, older, minutes(2), QuotaSource.Ping)).toBe(false)
    expect(await rows(sql)).toEqual([row(minutes(1), minutes(1), 50)])
  }))

Deno.test(`a group reads a shared timeline without another group's names or work`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    const own = await engineGroup(sql)
    const theirs = await otherGroup(sql)
    await sql`UPDATE groups SET name = 'Secret group' WHERE id = ${own}`
    await onAccount(sql, `secret-project`, `agy-one`)
    await accountInGroup(sql, `agy`, own)
    await accountInGroup(sql, `agy-two`, theirs)
    await saveUsage(sql, `agy-one`, weekly(10), NOW, QuotaSource.RunStream)
    const scope: GroupScope = { groups: new Set([theirs]), unassigned: false }
    const hidden = [`agy-one`, `"agy"`, `Secret group`, `secret-project`]
    const read = async () => {
      const timelines = await recorded(sql, minutes(1), scope, [{
        provider: Provider.Antigravity,
        subscription: `agy`,
        pool: QUOTA_POOL_ALL,
        start: NOW,
        end: minutes(2),
        multiplier: 2,
        evidence: `explicit`,
        providerAdjusted: false,
      }])
      const text = JSON.stringify(timelines)
      for (const name of hidden) expect(text).not.toContain(name)
      return timelines.map((t) => [
        t.accounts,
        t.history.map((o) => o.percent),
        t.reading?.promotions,
      ])
    }
    expect(await read()).toEqual([[[`agy-two`], [10], [{
      start: NOW.toISOString(),
      end: minutes(2).toISOString(),
      multiplier: 2,
    }]]])

    // Remapped to its own identity: it reads its own at once, never the old one's.
    await offer(sql, `agy-two`)
    expect(await read()).toEqual([])
    await record(sql, { account: `agy-two`, percent: 77, at: minutes(1) })
    expect(await read()).toEqual([[[`agy-two`], [77], []]])

    await offer(sql, `agy-two`, `agy`)
    await sql`DELETE FROM engine_accounts WHERE account = 'agy-two'`
    expect(await read()).toEqual([])
    // The old timeline stays under its own identity. The renamed group and the one made since.
    const rest: GroupScope = { groups: new Set([own, await engineGroup(sql)]), unassigned: false }
    expect((await recorded(sql, minutes(1), rest)).map((t) => t.accounts))
      .toEqual([[`agy`, `agy-one`]])
  }))

Deno.test(`a deleted group counts as none, and only a scope with unassigned sees it`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await offer(sql, `loose`)
    const group = await otherGroup(sql)
    await accountInGroup(sql, `agy`, group)
    await record(sql)
    await record(sql, { account: `loose` })
    const accounts = async (scope: GroupScope) =>
      (await recorded(sql, NOW, scope)).flatMap((timeline) => timeline.accounts)
    const member: GroupScope = { groups: new Set([group]), unassigned: false }
    expect(await accounts(member)).toEqual([`agy`])
    expect(await accounts({ groups: new Set(), unassigned: false })).toEqual([])
    expect(await accounts(await ADMIN(sql))).toEqual([`agy`, `loose`])
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${group}`
    expect(await accounts(member)).toEqual([])
    expect(await accounts({ groups: new Set(), unassigned: true })).toEqual([`agy`, `loose`])
  }))

Deno.test(`seven days with a gap and an intraday refill survive a restart`, () =>
  withSchema(async (sql, _app, schema) => {
    await offer(sql, `agy`)
    const start = minutes(-7 * 24 * 60)
    await record(sql, { at: start, percent: 80 })
    await record(sql, { at: minutes(-120), percent: 90 })
    await record(sql, { at: minutes(-114), percent: 3, refill: true })
    await record(sql, { at: minutes(-6), percent: 3 })
    const restarted = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema}` },
      max: 1,
      transform: postgres.camel,
    })
    try {
      const [timeline] = await recorded(restarted, NOW)
      expect(timeline.history.map((o) => [new Date(o.firstAt), o.percent, o.refill])).toEqual([
        [start, 80, false],
        [minutes(-120), 90, false],
        [minutes(-114), 3, true],
        [minutes(-6), 3, false],
      ])
      expect(timeline.history[0]).toEqual({
        firstAt: start.toISOString(),
        lastAt: start.toISOString(),
        percent: 80,
        resetsAt: RESET.toISOString(),
        refill: false,
      })
    } finally {
      await restarted.end({ timeout: 5 })
    }
  }))

Deno.test(`a sample expires right after seven days, in the read and in the nightly purge`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await offer(sql, `gone`)
    const edge = new Date(NOW.getTime() - QUOTA_HISTORY_MS)
    await record(sql, { at: new Date(edge.getTime() - 1), pool: `opus` })
    await record(sql, { at: edge })
    await record(sql, { account: `gone`, at: new Date(edge.getTime() - 1) })
    await sql`DELETE FROM engine_accounts WHERE account = 'gone'`
    const read = await recorded(sql, NOW)
    expect(read.map((timeline) => timeline.pool)).toEqual([QUOTA_POOL_ALL])
    expect(await purgeQuotaHistory(sql, NOW)).toBe(2)
    expect((await rows(sql)).map((r) => [r.pool, r.lastAt])).toEqual([[QUOTA_POOL_ALL, edge]])
  }))

Deno.test(`the nightly cleanup removes expired quota samples`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await record(sql, { at: new Date(Date.now() - QUOTA_HISTORY_MS - MINUTE) })
    const log: string[] = []
    const step = cleanupSteps(sql, null, (line) => log.push(line))
      .find(([name]) => name === `purge old quota history`)!
    await step[1]()
    expect(await rows(sql)).toEqual([])
    expect(log).toEqual([`Removed 1 quota history row(s) past their retention`])
  }))

Deno.test(`a thousand equal readings a minute apart stay one row`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await sql.begin(async (tx) => {
      for (let n = 0; n < 1000; n++) {
        await recordQuota(tx, {
          account: `agy`,
          pool: QUOTA_POOL_ALL,
          percent: 40,
          resetsAt: RESET,
          at: minutes(n),
          source: QuotaSource.Ping,
          refill: false,
        })
      }
    })
    expect(await rows(sql)).toEqual([row(NOW, minutes(999))])
  }))

Deno.test(`a failing history insert leaves the usage row unchanged`, () =>
  withFreshSchema(async (sql) => {
    await offer(sql, `agy`)
    await saveUsage(sql, `agy`, weekly(10), NOW, QuotaSource.Ping)
    await sql`ALTER TABLE engine_quota_history ADD CONSTRAINT reject CHECK (percent <> 42)`
    await expect(saveUsage(sql, `agy`, weekly(42), minutes(1), QuotaSource.Ping)).rejects.toThrow(
      `reject`,
    )
    expect([...await sql`SELECT weekly, read_at AS "readAt" FROM engine_usage`])
      .toEqual([{ weekly: 10, readAt: NOW }])
  }))

Deno.test(`a run read that fails after its usage keeps neither the usage nor the history`, () =>
  withFreshSchema(async (sql) => {
    await offer(sql, `agy`)
    const id = uuidV7()
    await insertRun(sql, { ...RUN, id, account: `agy` })
    await sql`ALTER TABLE run_events ADD CONSTRAINT reject CHECK (detail <> 'boom')`
    const step = {
      from: 0,
      to: 1,
      estimate: { micros: 0, recent: [] },
      activity: null,
      outcome: null,
      limits: weekly(10),
      stream: null,
      at: NOW,
    }
    await expect(saveIngest(sql, id, { ...step, tools: [`boom`] })).rejects.toThrow(`reject`)
    expect([...await sql`SELECT account FROM engine_usage`]).toEqual([])
    expect(await rows(sql)).toEqual([])
    await saveIngest(sql, id, { ...step, tools: [] })
    expect(await rows(sql)).toEqual([row(NOW, NOW, 10, RESET, QuotaSource.RunStream)])
  }))

/** Resolves once a session of this database waits for an advisory lock. */
async function lockWaiter(sql: postgres.Sql, stop: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!stop() && Date.now() < deadline) {
    const [waiting] = await sql`
      SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
    if (waiting) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

Deno.test(`an alias writing while another is uncommitted waits and extends its row`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    const release = Promise.withResolvers<void>()
    const written = Promise.withResolvers<void>()
    const first = sql.begin(async (tx) => {
      await saveUsage(tx, `agy-one`, weekly(40), NOW, QuotaSource.Ping)
      written.resolve()
      await release.promise
    })
    await written.promise
    let done = false
    const second = saveUsage(sql, `agy-two`, weekly(40), minutes(1), QuotaSource.Ping)
      .finally(() => done = true)
    await lockWaiter(sql, () => done)
    release.resolve()
    await first
    expect(await second).toBe(true)
    expect(await sql`SELECT weekly FROM engine_usage WHERE account = 'agy-two'`).toEqual([{
      weekly: 40,
    }])
    expect(await rows(sql)).toEqual([row(NOW, minutes(1))])
  }))

Deno.test(`a concurrent stale alias waits for the refill before checking freshness`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    await record(sql, { percent: 31 })
    let stale!: Promise<boolean>
    await sql.begin(async (tx) => {
      await saveUsage(tx, `agy-one`, weekly(0), minutes(2), QuotaSource.Ping, minutes(1))
      let done = false
      stale = saveUsage(sql, `agy-two`, weekly(31), minutes(1), QuotaSource.RunStream)
        .finally(() => done = true)
      await lockWaiter(sql, () => done)
    })
    expect(await stale).toBe(false)
    expect(await sql`SELECT account FROM engine_usage`).toEqual([{ account: `agy-one` }])
    expect(await rows(sql)).toEqual([
      row(NOW, NOW, 31),
      row(minutes(2), minutes(2), 0, RESET, QuotaSource.Ping, true),
    ])
  }))

Deno.test(`concurrent writes from several aliases neither deadlock nor lose or double a row`, () =>
  withSchema(async (sql) => {
    await aliases(sql)
    const names = [`agy`, `agy-one`, `agy-two`]
    for (let round = 0; round < 10; round++) {
      await Promise.all(
        names.map((name) => saveUsage(sql, name, weekly(round), minutes(round), QuotaSource.Ping)),
      )
    }
    expect((await rows(sql)).map((r) => [r.percent, r.firstAt]))
      .toEqual(Array.from({ length: 10 }, (_, round) => [round, minutes(round)]))
  }))

Deno.test(`the offered accounts store, change and clear the quota mapping`, () =>
  withSchema(async (sql) => {
    const agy: HostAccount = { account: `agy`, provider: Provider.Antigravity }
    const alias: HostAccount = { account: `agy-one`, provider: Provider.Antigravity }
    const mapping = async () =>
      (await sql`SELECT quota_primary AS primary FROM engine_accounts WHERE account = 'agy-one'`)[0]
        .primary
    const save = (primary?: string) =>
      saveOfferedAccounts(sql, [agy, { ...alias, quotaPrimary: primary }], NOW)
    expect(await save(`agy`)).toBe(true)
    expect(await mapping()).toBe(`agy`)
    expect(await save(`agy`)).toBe(false)
    expect(await save(`other`)).toBe(true)
    expect(await mapping()).toBe(`other`)
    expect(await save()).toBe(true)
    expect(await mapping()).toBe(null)
    expect(await save()).toBe(false)
  }))

Deno.test(`the usage ping cannot rewind an account without quota history (#3164)`, () =>
  withSchema(async (sql) => {
    const store = usageStore(sql)
    await store.save(`gone`, weekly(10), minutes(1))
    await store.save(`gone`, weekly(90), NOW)
    expect(await sql`SELECT weekly, read_at, weekly_read_at FROM engine_usage`).toEqual([
      { weekly: 10, read_at: minutes(1), weekly_read_at: minutes(1) },
    ])
    // A date already in the future before the request is clock skew, not a concurrent write.
    await store.save(`gone`, weekly(20), NOW, minutes(1))
    expect(await sql`SELECT weekly, read_at FROM engine_usage`).toEqual([
      { weekly: 20, read_at: NOW },
    ])
  }))

Deno.test(`the usage ping and the Codex plan read record their own source`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude`, null, Provider.Claude)
    await offer(sql, `codex`, null, Provider.Codex)
    await usageStore(sql).save(`claude`, weekly(10), NOW)
    await sql`INSERT INTO engine_account_holds (account, until, run_id, created_at)
      VALUES ('codex', ${RESET}, ${uuidV7()}, ${minutes(-60)})`
    const holds = holdStore(sql)
    const [held] = await holds.candidates(minutes(1))
    expect(await holds.lift(held, weekly(2, LATER), NOW)).toBe(true)
    expect((await rows(sql)).map((r) => [r.subscription, r.source, r.refill])).toEqual([
      [`claude`, QuotaSource.Ping, false],
      [`codex`, QuotaSource.PlanRead, true],
    ])
  }))

Deno.test(`#36 an unverified RunStream drop at the same reset leaves usage and history intact`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude`, null, Provider.Claude)
    expect(await saveUsage(sql, `claude`, weekly(50, RESET), NOW, QuotaSource.Ping)).toBe(true)
    expect(
      await saveUsage(sql, `claude`, weekly(10, RESET), minutes(1), QuotaSource.RunStream),
    ).toBe(false)
    expect(await sql`SELECT weekly, weekly_resets_at, read_at FROM engine_usage`).toEqual([
      { weekly: 50, weekly_resets_at: RESET, read_at: NOW },
    ])
    expect((await rows(sql)).map((r) => [r.percent, r.source, r.refill])).toEqual([
      [50, QuotaSource.Ping, false],
    ])
  }))

Deno.test(`#36 Claude ping confirms a lower weekly reading at the same reset and keeps session state`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude`, null, Provider.Claude)
    await offer(sql, `claude-no-session`, null, Provider.Claude)
    const store = usageStore(sql)
    const sessionReset = minutes(120)
    await saveUsage(
      sql,
      `claude`,
      {
        session: { percent: 40, resetsAt: sessionReset },
        weekly: { percent: 80, resetsAt: RESET },
      },
      NOW,
      QuotaSource.Ping,
    )
    await store.save(
      `claude`,
      { session: null, weekly: { percent: 20, resetsAt: RESET } },
      minutes(1),
    )
    expect(
      await sql`SELECT session, session_resets_at, weekly, weekly_resets_at, read_at
        FROM engine_usage WHERE account = 'claude'`,
    ).toEqual([{
      session: 40,
      session_resets_at: sessionReset,
      weekly: 20,
      weekly_resets_at: RESET,
      read_at: minutes(1),
    }])
    expect(
      (await rows(sql)).map((r) => [r.subscription, r.percent, r.firstAt, r.source, r.refill]),
    ).toEqual([
      [`claude`, 80, NOW, QuotaSource.Ping, false],
      [`claude`, 20, minutes(1), QuotaSource.Ping, true],
    ])
    // Missing session on a confirmed refill stays unknown (0 / null).
    await saveUsage(sql, `claude-no-session`, weekly(80, RESET), NOW, QuotaSource.Ping)
    await store.save(
      `claude-no-session`,
      { session: null, weekly: { percent: 15, resetsAt: RESET } },
      minutes(1),
    )
    expect(
      await sql`SELECT session, session_resets_at, weekly FROM engine_usage
        WHERE account = 'claude-no-session'`,
    ).toEqual([{ session: 0, session_resets_at: null, weekly: 15 }])
  }))

Deno.test(`#36 failed Claude confirmation keeps reliable values and retries on schedule`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude`, null, Provider.Claude)
    await live(sql, `claude`)
    await saveUsage(sql, `claude`, weekly(70, RESET), minutes(-10), QuotaSource.Ping)
    let now = NOW
    const calls: string[] = []
    const refresh = usageRefresher({
      store: usageStore(sql),
      now: () => now,
      run: async ({ account }) => {
        calls.push(account)
        return { success: false, code: 1, stdout: ``, stderr: `boom` }
      },
    })
    await expect(refresh()).rejects.toThrow(`claude`)
    expect(await sql`SELECT weekly, read_at FROM engine_usage WHERE account = 'claude'`).toEqual([
      { weekly: 70, read_at: minutes(-10) },
    ])
    expect((await rows(sql)).map((r) => [r.percent, r.refill])).toEqual([[70, false]])
    now = minutes(0.5)
    await refresh()
    expect(calls).toHaveLength(1)
    now = minutes(1)
    await expect(refresh()).rejects.toThrow(`claude`)
    expect(calls).toHaveLength(2)
  }))

Deno.test(`#36 partial Claude confirmation leaves last reliable weekly values intact`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude`, null, Provider.Claude)
    const store = usageStore(sql)
    await saveUsage(sql, `claude`, weekly(70, RESET), NOW, QuotaSource.Ping)
    // Null reset.
    await store.save(`claude`, weekly(10, null), minutes(1))
    // Expired reset.
    await store.save(`claude`, weekly(10, minutes(1)), minutes(1))
    expect(await sql`SELECT weekly, weekly_resets_at, read_at FROM engine_usage`).toEqual([
      { weekly: 70, weekly_resets_at: RESET, read_at: NOW },
    ])
    expect((await rows(sql)).map((r) => [r.percent, r.refill])).toEqual([[70, false]])
    // Missing weekly keeps the stored weekly window intact and unknown session stays null.
    await store.save(
      `claude`,
      { session: { percent: 25, resetsAt: minutes(120) }, weekly: null },
      minutes(2),
    )
    expect(await sql`SELECT session, weekly, weekly_resets_at, read_at FROM engine_usage`).toEqual([
      { session: 25, weekly: 70, weekly_resets_at: RESET, read_at: minutes(2) },
    ])
    expect((await rows(sql)).map((r) => [r.percent, r.refill])).toEqual([[70, false]])
  }))

Deno.test(`#36 stale Claude confirmation is rejected when a newer account or alias reading landed`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude`, null, Provider.Claude)
    await offer(sql, `claude-alias`, `claude`, Provider.Claude)
    const store = usageStore(sql)
    await saveUsage(sql, `claude`, weekly(80, RESET), NOW, QuotaSource.Ping)
    // Newer reading on the same account.
    await saveUsage(sql, `claude`, weekly(85, RESET), minutes(2), QuotaSource.RunStream)
    await store.save(`claude`, weekly(10, RESET), minutes(1))
    expect(await sql`SELECT weekly, read_at FROM engine_usage WHERE account = 'claude'`).toEqual([
      { weekly: 85, read_at: minutes(2) },
    ])
    // Newer reading on an alias at >= confirmation start time.
    await saveUsage(sql, `claude-alias`, weekly(90, RESET), minutes(4), QuotaSource.RunStream)
    await store.save(`claude`, weekly(10, RESET), minutes(3))
    expect(await sql`SELECT weekly, read_at FROM engine_usage WHERE account = 'claude'`).toEqual([
      { weekly: 85, read_at: minutes(2) },
    ])
    expect((await rows(sql)).map((r) => [r.percent, r.lastAt, r.refill])).toEqual([
      [80, NOW, false],
      [85, minutes(2), false],
      [90, minutes(4), false],
    ])
  }))

Deno.test(`#36 duplicate Claude confirmations record exactly one refill row`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude`, null, Provider.Claude)
    const store = usageStore(sql)
    await saveUsage(sql, `claude`, weekly(80, RESET), NOW, QuotaSource.Ping)
    await Promise.all([
      store.save(`claude`, weekly(20, RESET), minutes(1)),
      store.save(`claude`, weekly(20, RESET), minutes(1)),
    ])
    await store.save(`claude`, weekly(20, RESET), minutes(2))
    expect(await sql`SELECT weekly, read_at FROM engine_usage WHERE account = 'claude'`).toEqual([
      { weekly: 20, read_at: minutes(2) },
    ])
    expect(
      (await rows(sql)).map((r) => [r.percent, r.firstAt, r.lastAt, r.refill]),
    ).toEqual([
      [80, NOW, NOW, false],
      [20, minutes(1), minutes(2), true],
    ])
  }))

for (
  const [label, holdSql] of [
    [
      `limit`,
      (sql: postgres.Sql) =>
        sql`INSERT INTO engine_account_holds (account, until, run_id, created_at)
          VALUES ('claude', ${RESET}, ${uuidV7()}, ${NOW})`,
    ],
    [
      `sign-in`,
      (sql: postgres.Sql) =>
        sql`INSERT INTO engine_account_holds (account, until, run_id, created_at, sign_in)
          VALUES ('claude', ${RESET}, ${uuidV7()}, ${NOW}, TRUE)`,
    ],
    [
      `failure`,
      (sql: postgres.Sql) =>
        sql`INSERT INTO engine_account_holds (account, until, run_id, created_at, failures_wait_ms)
          VALUES ('claude', ${RESET}, ${uuidV7()}, ${NOW}, 60000)`,
    ],
  ] as const
) {
  Deno.test(`#36 Claude confirmation is blocked by an active ${label} hold`, () =>
    withSchema(async (sql) => {
      await offer(sql, `claude`, null, Provider.Claude)
      await saveUsage(sql, `claude`, weekly(80, RESET), NOW, QuotaSource.Ping)
      await holdSql(sql)
      await usageStore(sql).save(`claude`, weekly(15, RESET), minutes(1))
      expect(await sql`SELECT weekly, read_at FROM engine_usage WHERE account = 'claude'`).toEqual([
        { weekly: 80, read_at: NOW },
      ])
      expect((await rows(sql)).map((r) => [r.percent, r.refill])).toEqual([[80, false]])
      expect(await sql`SELECT account FROM engine_account_holds`).toEqual([{ account: `claude` }])
    }))
}

Deno.test(`#36 Claude confirmation isolates groups and shared aliases`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude-a`, null, Provider.Claude)
    await offer(sql, `claude-a-alias`, `claude-a`, Provider.Claude)
    await offer(sql, `claude-b`, null, Provider.Claude)
    const groupA = await engineGroup(sql)
    const groupB = await otherGroup(sql)
    await accountInGroup(sql, `claude-a`, groupA)
    await accountInGroup(sql, `claude-a-alias`, groupB)
    await accountInGroup(sql, `claude-b`, groupB)
    await saveUsage(sql, `claude-a`, weekly(80, RESET), NOW, QuotaSource.Ping)
    await saveUsage(sql, `claude-a-alias`, weekly(80, RESET), NOW, QuotaSource.Ping)
    await saveUsage(sql, `claude-b`, weekly(75, RESET), NOW, QuotaSource.Ping)

    await usageStore(sql).save(`claude-a`, weekly(20, RESET), minutes(1))

    expect(
      await sql`SELECT account, weekly FROM engine_usage ORDER BY account`,
    ).toEqual([
      { account: `claude-a`, weekly: 20 },
      { account: `claude-a-alias`, weekly: 80 },
      { account: `claude-b`, weekly: 75 },
    ])
    const poolsB =
      (await readQuotaPools(sql, { groups: new Set([groupB]), unassigned: false }, minutes(1)))
        .pools
    expect(poolsB.map((p) => [p.accounts, p.history.map((h) => [h.percent, h.refill])])).toEqual([
      [[`claude-a-alias`], [[80, false], [20, true]]],
      [[`claude-b`], [[75, false]]],
    ])
  }))

Deno.test(`#36 shared Claude alias duplicate confirmation updates usage and keeps one refill row`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude-a`, null, Provider.Claude)
    await offer(sql, `claude-b`, `claude-a`, Provider.Claude)
    const store = usageStore(sql)
    await saveUsage(sql, `claude-a`, weekly(80, RESET), NOW, QuotaSource.Ping)
    await saveUsage(sql, `claude-b`, weekly(80, RESET), NOW, QuotaSource.Ping)

    await store.save(`claude-a`, weekly(20, RESET), minutes(1))
    await store.save(`claude-b`, weekly(20, RESET), minutes(2))

    expect(await sql`SELECT account, weekly, read_at FROM engine_usage ORDER BY account`).toEqual([
      { account: `claude-a`, weekly: 20, read_at: minutes(1) },
      { account: `claude-b`, weekly: 20, read_at: minutes(2) },
    ])
    expect(
      (await rows(sql)).map((r) => [r.percent, r.firstAt, r.lastAt, r.refill]),
    ).toEqual([
      [80, NOW, NOW, false],
      [20, minutes(1), minutes(2), true],
    ])
  }))

Deno.test(`#36 shared Claude alias higher reading after refill updates usage with an ordinary row`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude-a`, null, Provider.Claude)
    await offer(sql, `claude-b`, `claude-a`, Provider.Claude)
    const store = usageStore(sql)
    await saveUsage(sql, `claude-a`, weekly(80, RESET), NOW, QuotaSource.Ping)
    await saveUsage(sql, `claude-b`, weekly(80, RESET), NOW, QuotaSource.Ping)

    await store.save(`claude-a`, weekly(20, RESET), minutes(1))
    await store.save(`claude-b`, weekly(25, RESET), minutes(2))

    expect(await sql`SELECT account, weekly, read_at FROM engine_usage ORDER BY account`).toEqual([
      { account: `claude-a`, weekly: 20, read_at: minutes(1) },
      { account: `claude-b`, weekly: 25, read_at: minutes(2) },
    ])
    expect(
      (await rows(sql)).map((r) => [r.percent, r.firstAt, r.lastAt, r.refill]),
    ).toEqual([
      [80, NOW, NOW, false],
      [20, minutes(1), minutes(1), true],
      [25, minutes(2), minutes(2), false],
    ])
  }))

Deno.test(`#36 concurrent shared Claude alias confirmations write only one refill row`, () =>
  withSchema(async (sql) => {
    await offer(sql, `claude-a`, null, Provider.Claude)
    await offer(sql, `claude-b`, `claude-a`, Provider.Claude)
    const store = usageStore(sql)
    await saveUsage(sql, `claude-a`, weekly(80, RESET), NOW, QuotaSource.Ping)
    await saveUsage(sql, `claude-b`, weekly(80, RESET), NOW, QuotaSource.Ping)

    await Promise.all([
      store.save(`claude-a`, weekly(20, RESET), minutes(1)),
      store.save(`claude-b`, weekly(20, RESET), minutes(1)),
    ])

    const refillRows = (await rows(sql)).filter((r) => r.refill)
    expect(refillRows.map((r) => [r.percent, r.firstAt, r.lastAt, r.refill])).toEqual([
      [20, minutes(1), minutes(1), true],
    ])
  }))

Deno.test(`#35 equal readings across local hour and day boundaries stay one row with exact quarter ends`, () =>
  withSchema(async (sql, _app, schema) => {
    await offer(sql, `agy`)
    const start = new Date(`2026-12-26T22:50:00.000Z`)
    const reset = new Date(`2027-01-01T00:00:00.000Z`)
    const offsets = [0, 5, 10, 16, 25, 31, 46, 61, 70, 76, 85, 91]
    for (const offset of offsets) {
      const at = new Date(start.getTime() + offset * MINUTE)
      await record(sql, { at, percent: 40, resetsAt: reset })
    }
    const stored = await sql<{
      firstAt: Date
      lastAt: Date
      quarterEnds: Date[] | null
    }[]>`
      SELECT first_at AS "firstAt", last_at AS "lastAt", quarter_ends AS "quarterEnds"
        FROM engine_quota_history`
    expect(stored.length).toBe(1)
    expect(stored[0].firstAt).toEqual(start)
    expect(stored[0].lastAt).toEqual(new Date(start.getTime() + 91 * MINUTE))
    expect(stored[0].quarterEnds).toEqual([
      new Date(`2026-12-26T22:55:00.000Z`),
      new Date(`2026-12-26T23:06:00.000Z`),
      new Date(`2026-12-26T23:21:00.000Z`),
      new Date(`2026-12-26T23:36:00.000Z`),
      new Date(`2026-12-26T23:51:00.000Z`),
      new Date(`2026-12-27T00:06:00.000Z`),
    ])
    const restarted = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema}` },
      max: 1,
      transform: postgres.camel,
    })
    try {
      const [pool] = await recorded(restarted, new Date(`2026-12-27T00:25:00.000Z`))
      expect(pool.history).toEqual([{
        firstAt: start.toISOString(),
        lastAt: new Date(start.getTime() + 91 * MINUTE).toISOString(),
        percent: 40,
        resetsAt: reset.toISOString(),
        refill: false,
        quarterEnds: stored[0].quarterEnds!.map((t) => t.toISOString()),
      }])
      expect(
        recoverLocalHourObservations(pool.history, `UTC`)
          .map((h) => [h.localDate, h.localHour, h.lastObservedAt]),
      ).toEqual([
        [`2026-12-26`, 22, `2026-12-26T22:55:00.000Z`],
        [`2026-12-26`, 23, `2026-12-26T23:51:00.000Z`],
        [`2026-12-27`, 0, `2026-12-27T00:21:00.000Z`],
      ])
      expect(
        recoverLocalHourObservations(pool.history, `Asia/Kathmandu`)
          .map((h) => [h.localDate, h.localHour, h.offset, h.lastObservedAt]),
      ).toEqual([
        [`2026-12-27`, 4, `GMT+5:45`, `2026-12-26T23:06:00.000Z`],
        [`2026-12-27`, 5, `GMT+5:45`, `2026-12-27T00:06:00.000Z`],
        [`2026-12-27`, 6, `GMT+5:45`, `2026-12-27T00:21:00.000Z`],
      ])
    } finally {
      await restarted.end({ timeout: 5 })
    }
  }))

Deno.test(`#35 repeated DST hour survives restart as one row with distinct offsets`, () =>
  withSchema(async (sql, _app, schema) => {
    await offer(sql, `agy`)
    const reset = new Date(`2026-11-08T00:00:00.000Z`)
    const times = [
      `2026-11-01T05:10:00.000Z`,
      `2026-11-01T05:25:00.000Z`,
      `2026-11-01T05:40:00.000Z`,
      `2026-11-01T05:53:00.000Z`,
      `2026-11-01T06:07:00.000Z`,
      `2026-11-01T06:22:00.000Z`,
      `2026-11-01T06:37:00.000Z`,
      `2026-11-01T06:48:00.000Z`,
    ]
    for (const iso of times) {
      await record(sql, { at: new Date(iso), percent: 50, resetsAt: reset })
    }
    const restarted = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema}` },
      max: 1,
      transform: postgres.camel,
    })
    try {
      const [pool] = await recorded(restarted, new Date(`2026-11-01T07:00:00.000Z`))
      expect(pool.history.length).toBe(1)
      expect(
        recoverLocalHourObservations(pool.history, `America/New_York`)
          .map((h) => [h.localDate, h.localHour, h.offset, h.lastObservedAt]),
      ).toEqual([
        [`2026-11-01`, 1, `GMT-4`, `2026-11-01T05:53:00.000Z`],
        [`2026-11-01`, 1, `GMT-5`, `2026-11-01T06:48:00.000Z`],
      ])
    } finally {
      await restarted.end({ timeout: 5 })
    }
  }))

Deno.test(`#35 exact 15-minute gap coalesces with previous bucket end; gap plus 1ms starts a new row`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const t0 = new Date(`2026-12-26T10:00:00.000Z`)
    const t1 = new Date(t0.getTime() + QUOTA_GAP_MS)
    const t2 = new Date(t1.getTime() + QUOTA_GAP_MS + 1)
    await record(sql, { at: t0 })
    await record(sql, { at: t1 })
    await record(sql, { at: t2 })
    const stored = await sql<{
      firstAt: Date
      lastAt: Date
      quarterEnds: Date[] | null
    }[]>`
      SELECT first_at AS "firstAt", last_at AS "lastAt", quarter_ends AS "quarterEnds"
        FROM engine_quota_history
       ORDER BY first_at, tie_order`
    expect(stored).toEqual([
      { firstAt: t0, lastAt: t1, quarterEnds: [t0] },
      { firstAt: t2, lastAt: t2, quarterEnds: [] },
    ])
  }))

Deno.test(`#35 undated replay of the latest reading never extends last_at or adds a row`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const t0 = new Date(`2026-12-26T10:05:00.000Z`)
    const t1 = new Date(`2026-12-26T10:25:00.000Z`)
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(40, RESET),
        t0,
        QuotaSource.RunStream,
        undefined,
        null,
        true,
      ),
    )
      .toBe(true)
    // Same percent and reset, undated replay.
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(40, RESET),
        t1,
        QuotaSource.RunStream,
        undefined,
        null,
        false,
      ),
    )
      .toBe(false)
    // Same percent and missing reset, undated replay.
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(40, null),
        t1,
        QuotaSource.RunStream,
        undefined,
        null,
        false,
      ),
    )
      .toBe(false)
    // Strictly higher percent undated reading is still accepted.
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(45, RESET),
        t1,
        QuotaSource.RunStream,
        undefined,
        null,
        false,
      ),
    )
      .toBe(true)
    const stored = await sql<{
      firstAt: Date
      lastAt: Date
      percent: number
      quarterEnds: Date[] | null
    }[]>`
      SELECT first_at AS "firstAt", last_at AS "lastAt", percent, quarter_ends AS "quarterEnds"
        FROM engine_quota_history
       ORDER BY first_at, tie_order`
    expect(stored).toEqual([
      { firstAt: t0, lastAt: t0, percent: 40, quarterEnds: [] },
      { firstAt: t1, lastAt: t1, percent: 45, quarterEnds: [] },
    ])
  }))

Deno.test(`#35 legacy null quarter_ends row stays untouched when an equal reading crosses a 15-minute bucket`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const t0 = new Date(`2026-12-26T10:02:00.000Z`)
    const t1 = new Date(`2026-12-26T12:10:00.000Z`)
    const tSame = new Date(`2026-12-26T12:14:00.000Z`)
    const tCross = new Date(`2026-12-26T12:16:00.000Z`)
    await sql`
      INSERT INTO engine_quota_history
        (provider, subscription, pool, first_at, tie_order, last_at, percent, resets_at, source, refill, quarter_ends)
      VALUES (${Provider.Antigravity}, 'agy', ${QUOTA_POOL_ALL}, ${t0}, 0, ${t1}, 40, ${RESET},
        ${QuotaSource.Ping}, FALSE, NULL)`
    // Same 15-minute bucket updates last_at in place without inventing quarter_ends.
    expect(await record(sql, { at: tSame })).toBe(true)
    // Crossing a 15-minute bucket starts a new row and preserves the legacy row.
    expect(await record(sql, { at: tCross })).toBe(true)
    const stored = await sql<{
      firstAt: Date
      lastAt: Date
      quarterEnds: Date[] | null
    }[]>`
      SELECT first_at AS "firstAt", last_at AS "lastAt", quarter_ends AS "quarterEnds"
        FROM engine_quota_history
       ORDER BY first_at, tie_order`
    expect(stored).toEqual([
      { firstAt: t0, lastAt: tSame, quarterEnds: null },
      { firstAt: tCross, lastAt: tCross, quarterEnds: [] },
    ])
    const [pool] = await recorded(sql, tCross)
    expect(pool.history[0].quarterEnds).toBeUndefined()
    expect(pool.history[1].quarterEnds).toBeUndefined()
  }))

Deno.test(`#35 a thousand equal readings a minute apart store 66 quarter ends and measure size and read cost`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await sql.begin(async (tx) => {
      for (let n = 0; n < 1000; n++) {
        await recordQuota(tx, {
          account: `agy`,
          pool: QUOTA_POOL_ALL,
          percent: 40,
          resetsAt: RESET,
          at: minutes(n),
          source: QuotaSource.Ping,
          refill: false,
        })
      }
    })
    const [rowInfo] = await sql<{
      count: number
      rowBytes: number
      quarterCount: number
    }[]>`
      SELECT
        count(*)::int AS count,
        sum(pg_column_size(engine_quota_history))::int AS "rowBytes",
        max(cardinality(quarter_ends))::int AS "quarterCount"
      FROM engine_quota_history`
    expect(rowInfo.count).toBe(1)
    expect(rowInfo.quarterCount).toBe(66)
    const startRead = performance.now()
    const [pool] = await recorded(sql, minutes(1000))
    const readMs = performance.now() - startRead
    expect(pool.history.length).toBe(1)
    expect(pool.history[0].quarterEnds?.length).toBe(66)
    console.log(
      `#35 1000-reading cost: rows=${rowInfo.count} quarterEnds=${rowInfo.quarterCount} rowBytes=${rowInfo.rowBytes} readMs=${
        readMs.toFixed(2)
      }`,
    )
  }))

Deno.test(`#35 same-millisecond ties keep empty quarter_ends arrays and preserve order`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const t0 = new Date(`2026-12-26T10:05:00.000Z`)
    expect(await record(sql, { at: t0, percent: 4.32, resetsAt: null })).toBe(true)
    expect(await record(sql, { at: t0, percent: 5.67, resetsAt: null })).toBe(true)
    const stored = await sql<{
      percent: number
      resetsAt: Date | null
      quarterEnds: Date[] | null
    }[]>`
      SELECT percent, resets_at AS "resetsAt", quarter_ends AS "quarterEnds"
        FROM engine_quota_history
       ORDER BY first_at, tie_order`
    expect(stored).toEqual([
      { percent: 4.32, resetsAt: null, quarterEnds: [] },
      { percent: 5.67, resetsAt: null, quarterEnds: [] },
    ])
  }))

Deno.test(`#35 rollover, confirmed refill, delayed reading and 7-day purge preserve invariants`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const t0 = new Date(`2026-12-26T10:05:00.000Z`)
    const t1 = new Date(`2026-12-26T10:20:00.000Z`)
    const t2 = new Date(`2026-12-26T10:25:00.000Z`)
    const tRoll = new Date(`2026-12-26T10:40:00.000Z`)
    const tGap = new Date(`2026-12-26T14:40:00.000Z`)
    // Initial reading, then delayed older reading rejected.
    expect(await saveUsage(sql, `agy`, weekly(72, RESET), t0, QuotaSource.Ping)).toBe(true)
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(80, RESET),
        new Date(t0.getTime() - MINUTE),
        QuotaSource.RunStream,
      ),
    ).toBe(false)
    // Confirmed refill at same deadline, then later equal reading.
    expect(await saveUsage(sql, `agy`, weekly(8, RESET), t1, QuotaSource.Ping, t1)).toBe(true)
    expect(await saveUsage(sql, `agy`, weekly(8, RESET), t2, QuotaSource.Ping)).toBe(true)
    // Unconfirmed drop rejected.
    expect(
      await saveUsage(
        sql,
        `agy`,
        weekly(2, RESET),
        new Date(t2.getTime() + MINUTE),
        QuotaSource.RunStream,
      ),
    )
      .toBe(false)
    // Rollover (new later resetsAt) within the same hour, then a 3-hour gap (hours 11, 12, 13 missing).
    expect(await saveUsage(sql, `agy`, weekly(1, LATER), tRoll, QuotaSource.Ping)).toBe(true)
    expect(await saveUsage(sql, `agy`, weekly(3, LATER), tGap, QuotaSource.Ping)).toBe(true)
    const [pool] = await recorded(sql, tGap)
    expect(pool.history.map((s) => [s.percent, s.refill, s.firstAt, s.lastAt])).toEqual([
      [72, false, t0.toISOString(), t0.toISOString()],
      [8, true, t1.toISOString(), t2.toISOString()],
      [1, false, tRoll.toISOString(), tRoll.toISOString()],
      [3, false, tGap.toISOString(), tGap.toISOString()],
    ])
    const hours = recoverLocalHourObservations(pool.history, `UTC`)
    expect(hours.map((h) => [h.localHour, h.lastObservedAt, h.percent, h.resetsAt])).toEqual([
      [10, tRoll.toISOString(), 1, LATER.toISOString()],
      [14, tGap.toISOString(), 3, LATER.toISOString()],
    ])
    expect(hours[0].events.map((e) => [e.at, e.percent, e.refill, e.resetsAt])).toEqual([
      [t0.toISOString(), 72, false, RESET.toISOString()],
      [t1.toISOString(), 8, true, RESET.toISOString()],
      [t2.toISOString(), 8, false, RESET.toISOString()],
      [tRoll.toISOString(), 1, false, LATER.toISOString()],
    ])
    // 7-day purge removes all rows with quarter_ends atomically.
    const purged = await purgeQuotaHistory(
      sql,
      new Date(tGap.getTime() + QUOTA_HISTORY_MS + MINUTE),
    )
    expect(purged).toBe(4)
  }))
