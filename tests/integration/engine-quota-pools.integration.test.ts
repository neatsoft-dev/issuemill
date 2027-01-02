import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import {
  compareWeek,
  type GroupScope,
  Provider,
  type QuotaPools,
  type WeekReading,
  WeekState,
} from "@domain/engine"
import { UserRole } from "@domain/identity"
import {
  QUOTA_POOL_ALL,
  type QuotaReading,
  QuotaSource,
  recordQuota,
} from "@server/engine-runs/quota-history.ts"
import { readQuotaPools } from "@server/engine-runs/quota-pools.ts"
import type { QuotaPromotion } from "@server/engine-runs/quota-promotions.ts"
import { readGroupPools } from "@server/engine-settings/+lib.ts"
import { dashboardReads } from "../../apps/api/features/engine/dashboard.ts"
import { accountInGroup, engineGroup, joinEngineGroup, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The weekly allowances behind a viewer's accounts (docs/queue-dispatch.md, "Reading the history")
 * on a real Postgres: what each viewer sees, and that the comparison is the dispatcher's. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are
 * missing rather than skipping.
 */

const NOW = new Date(`2026-12-30T05:00:00.000Z`)
const hours = (n: number) => new Date(NOW.getTime() + n * 3600_000)
const iso = (n: number) => hours(n).toISOString()
const LOOSE: GroupScope = { groups: new Set(), unassigned: true }

const { withSchema } = migratedSchema({ max: 4 })

const offer = (
  sql: postgres.Sql,
  account: string,
  primary: string | null = null,
  provider = Provider.Antigravity,
) =>
  sql`INSERT INTO engine_accounts (account, provider, quota_primary)
    VALUES (${account}, ${provider}, ${primary})`

const record = (sql: postgres.Sql, reading: Partial<QuotaReading>) =>
  sql.begin((tx) =>
    recordQuota(tx, {
      account: `agy`,
      pool: `gemini`,
      percent: 40,
      resetsAt: hours(42),
      at: NOW,
      source: QuotaSource.Ping,
      refill: false,
      ...reading,
    })
  )

/** A person with `role` who is a member of `groups`. */
async function person(sql: postgres.Sql, ...groups: string[]): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id) SELECT id FROM auth_user RETURNING id`
  for (const group of groups) await joinEngineGroup(sql, id, group)
  return id
}

const names = (read: QuotaPools | null) =>
  read?.pools.map((pool) => [pool.accounts.join(`+`), pool.pool, pool.reading?.percent ?? null])

Deno.test(`each viewer sees one result per subscription and pool under their own account names, read without a write`, () =>
  withSchema(async (sql, _app, schema) => {
    const own = await engineGroup(sql)
    const theirs = await otherGroup(sql)
    // One login with its primary in one group and two aliases in the other.
    await offer(sql, `secret-primary`)
    await offer(sql, `team-one`, `secret-primary`)
    await offer(sql, `team-two`, `secret-primary`)
    await offer(sql, `secret-claude`, null, Provider.Claude)
    await offer(sql, `team-claude`, null, Provider.Claude)
    await offer(sql, `loose-codex`, null, Provider.Codex)
    for (const name of [`secret-primary`, `secret-claude`]) await accountInGroup(sql, name, own)
    for (const name of [`team-one`, `team-two`, `team-claude`]) {
      await accountInGroup(sql, name, theirs)
    }
    await record(sql, { account: `team-two`, percent: 12.34 })
    await record(sql, { account: `team-one`, pool: `3p`, percent: 5 })
    // Equal readings of unrelated subscriptions.
    await record(sql, { account: `secret-claude`, pool: QUOTA_POOL_ALL })
    await record(sql, { account: `team-claude`, pool: QUOTA_POOL_ALL })

    const first = await person(sql, own)
    const second = await person(sql, theirs)
    const admin = await person(sql, own, theirs)
    // Any write, such as a run or a pause, fails on this connection.
    const readOnly = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema} -c default_transaction_read_only=on` },
      max: 1,
      transform: postgres.camel,
    })
    const { quota } = dashboardReads(readOnly)
    const read = (id: number, role = UserRole.OPERATOR, group: string | null = null) =>
      quota(NOW, { id, role }, group)
    try {
      expect(names(await read(first))).toEqual([
        [`secret-claude`, `all`, 40],
        [`secret-primary`, `gemini`, 12.34],
        [`secret-primary`, `3p`, 5],
      ])
      const visible = await read(second)
      expect(names(visible)).toEqual([
        [`team-claude`, `all`, 40],
        [`team-one+team-two`, `gemini`, 12.34],
        [`team-one+team-two`, `3p`, 5],
      ])
      expect(JSON.stringify(visible)).not.toMatch(/secret|loose|subscription|primary/)
      expect(names(await read(admin, UserRole.ADMIN))).toEqual([
        [`loose-codex`, `all`, null],
        [`secret-claude`, `all`, 40],
        [`secret-primary+team-one+team-two`, `gemini`, 12.34],
        [`secret-primary+team-one+team-two`, `3p`, 5],
        [`team-claude`, `all`, 40],
      ])
      // A selected group narrows the names of a shared allowance too; another's is not there.
      expect(names(await read(admin, UserRole.OPERATOR, theirs))).toEqual(names(visible))
      expect(await read(second, UserRole.OPERATOR, own)).toBeNull()

      await sql`UPDATE groups SET deleted_at = now() WHERE id = ${theirs}`
      expect(names(await read(second))).toEqual([])
      expect(names(await read(second, UserRole.ADMIN))).toEqual([
        [`loose-codex`, `all`, null],
        [`team-claude`, `all`, 40],
        [`team-one+team-two`, `gemini`, 12.34],
        [`team-one+team-two`, `3p`, 5],
      ])
    } finally {
      await readOnly.end({ timeout: 5 })
    }
  }))

Deno.test(`the history keeps fractions, gaps and both sides of a refill, and a deadline alone is no refill`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    const passed = hours(-2)
    await record(sql, { at: hours(-5), percent: 97.5, resetsAt: passed })
    // The next window, seen after the deadline: a reset, not a confirmed refill.
    await record(sql, { at: hours(-1.5), percent: 0.25 })
    await record(sql, { at: hours(-1.4), percent: 0.25 })
    await record(sql, { at: hours(-1.3), percent: 60.01 })
    await record(sql, { at: hours(-1.2), percent: 0, refill: true })
    const [gemini, third] = (await readQuotaPools(sql, LOOSE, NOW)).pools
    const stretch = (
      from: number,
      to: number,
      percent: number,
      reset = iso(42),
      refill = false,
    ) => ({
      firstAt: iso(from),
      lastAt: iso(to),
      percent,
      resetsAt: reset,
      refill,
    })
    expect(gemini.history).toEqual([
      stretch(-5, -5, 97.5, passed.toISOString()),
      stretch(-1.5, -1.4, 0.25),
      stretch(-1.3, -1.3, 60.01),
      stretch(-1.2, -1.2, 0, iso(42), true),
    ])
    expect(gemini.reading).toEqual({
      at: iso(-1.2),
      percent: 0,
      resetsAt: iso(42),
      refillAt: iso(-1.2),
      promotions: [],
    })
    expect(gemini.state).toBe(WeekState.Stale)
    expect(third).toEqual({
      accounts: [`agy`],
      provider: Provider.Antigravity,
      pool: `3p`,
      state: WeekState.Missing,
      elapsed: null,
      expected: null,
      pace: null,
      reading: null,
      history: [],
    })
    const before = (await readQuotaPools(sql, LOOSE, hours(-1.25))).pools[0]
    expect(before.reading?.refillAt).toBeNull()
    // A later deadline starts another week, which the refill above is no part of.
    await record(sql, { percent: 3, resetsAt: hours(100) })
    const [next] = (await readQuotaPools(sql, LOOSE, NOW)).pools
    expect([next.state, next.reading?.refillAt]).toEqual([WeekState.Current, null])
    expect(next.history.at(-2)?.refill).toBe(true)
  }))

Deno.test(`the comparison is the dispatcher's around a refill, a promotion's end and the reset`, () =>
  withSchema(async (sql) => {
    await offer(sql, `agy`)
    await accountInGroup(sql, `agy`)
    const group = await engineGroup(sql)
    const scope: GroupScope = { groups: new Set([group]), unassigned: false }
    const promotion: QuotaPromotion = {
      provider: Provider.Antigravity,
      subscription: `agy`,
      pool: `gemini`,
      start: hours(1),
      end: hours(20),
      multiplier: 2,
      evidence: `provider`,
      providerAdjusted: false,
    }
    const both = async (now: Date, promotions = [promotion]) => {
      const [read] = (await readQuotaPools(sql, scope, now, promotions)).pools
      const [entry] = (await readGroupPools(sql, now, promotions)).get(group)!.available
      return { read, dispatch: entry.pace ?? 0 }
    }
    let inputs: WeekReading | null = null
    const paces: [number, WeekState, number][] = []
    for (
      const [hour, percent, refill] of [
        [0, 40, false],
        [2, 0, true],
        [19.99, 1, false],
        [20, 1, false],
        [41.99, 30, false],
      ] as const
    ) {
      await record(sql, { at: hours(hour), percent, refill })
      const { read, dispatch } = await both(hours(hour))
      expect(read.pace).toBe(dispatch)
      // A page that holds the inputs gets the dispatcher's pace later too, without a new read.
      const later = hours(hour + 0.2)
      const { state, elapsed, expected, pace } = (await both(later)).read
      expect(compareWeek(read.reading, later)).toEqual({ state, elapsed, expected, pace })
      expect(pace ?? 0).toBe((await both(later)).dispatch)
      paces.push([hour, read.state, Math.round(dispatch * 100) / 100])
      inputs = read.reading
    }
    expect(inputs?.refillAt).toBe(iso(2))
    // After the refill at hour 2 the 40-hour window has 18 promoted hours, 31 charge-hours in all.
    expect(paces).toEqual([
      [0, WeekState.Current, 1.43],
      [2, WeekState.Current, 0],
      [19.99, WeekState.Current, 4.5],
      [20, WeekState.Current, 4.5],
      [41.99, WeekState.Current, 7000],
    ])
    const reset = await both(hours(42))
    expect([reset.read.state, reset.read.pace, reset.dispatch]).toEqual([WeekState.Stale, null, 0])
    const conflict = await both(hours(41.99), [promotion, { ...promotion, multiplier: 3 }])
    expect([conflict.read.pace, conflict.dispatch]).toEqual([null, 0])
  }))
