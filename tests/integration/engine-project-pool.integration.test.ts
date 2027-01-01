import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { placeRun, Provider, RunMode } from "@domain/engine"
import { insertRun, QuotaSource } from "@server/engine-runs/+lib.ts"
import type { QuotaPromotion } from "@server/engine-runs/quota-promotions.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { readGroupPools } from "@server/engine-settings/+lib.ts"
import { accountInGroup, engineGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

const { withSchema } = migratedSchema({ max: 1 })
const now = RUN.startedAt
const later = new Date(now.getTime() + 1)

Deno.test(`a deleted group has no pool`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `main`)
    const group = await engineGroup(sql)
    await sql`INSERT INTO engine_accounts (account) VALUES ('main')`
    await sql`UPDATE groups SET deleted_at = ${now} WHERE id = ${group}`
    expect((await readGroupPools(sql, now)).get(group)).toBeUndefined()
  })
})

Deno.test(`a group whose every offered account is paused has an empty pool`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `main`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('main')`
    await sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
      VALUES ('main', 'rest', 1)`
    const group = await engineGroup(sql)
    const paused = `main is paused: rest; it waits until it is resumed`
    expect((await readGroupPools(sql, now)).get(group)).toEqual({
      group,
      members: new Map([[`main`, paused]]),
      available: [],
      reason: paused,
    })
  })
})

Deno.test(`every member shares its own group's weighted accounts, one without a sign-in included`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `missing`)
    const members = [
      { account: `alpha`, provider: Provider.Claude, weight: 0, starts: 0 },
      { account: `beta`, provider: Provider.Codex, weight: 3, starts: 0 },
      { account: `gamma`, provider: Provider.Antigravity, weight: 1, starts: 0 },
    ]
    for (const { account, provider, weight } of members) {
      await accountInGroup(sql, account)
      await sql`UPDATE account_groups SET weight = ${weight} WHERE account = ${account}`
      await sql`INSERT INTO engine_accounts (account, provider) VALUES (${account}, ${provider})`
    }
    await accountInGroup(sql, `outside`, await otherGroup(sql))
    await sql`INSERT INTO engine_accounts (account) VALUES ('outside')`
    const pools = await readGroupPools(sql, now)
    const pool = pools.get(await engineGroup(sql))
    expect(pool?.available).toEqual(members)
    expect(pool?.members.get(`missing`)).toBe(`No sign-in for account missing`)
    expect(pool?.reason).toBeNull()
    expect(pools.get(await otherGroup(sql))?.available.map((a) => a.account)).toEqual([`outside`])
  })
})

for (const block of [`indefinite`, `pause`, `quota`, `failure`, `sign-in`]) {
  Deno.test(`a group's pool omits a member during its ${block} block`, async () => {
    await withSchema(async (sql) => {
      await onAccount(sql, `shop`, `main`)
      await accountInGroup(sql, `peer`)
      await sql`INSERT INTO engine_accounts (account) VALUES ('main'), ('peer')`
      if (block === `indefinite` || block === `pause`) {
        await sql`INSERT INTO engine_account_pauses (account, reason, updated_by, until)
          VALUES ('main', 'rest', 1, ${block === `pause` ? later : null})`
      } else {
        await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms, sign_in)
          VALUES ('main', ${later}, ${uuidV7()}, ${block === `failure` ? 1000 : null}, ${
          block === `sign-in`
        })`
      }
      const group = await engineGroup(sql)
      const active = (await readGroupPools(sql, now)).get(group)
      expect(active?.available.map((a) => a.account)).toEqual([`peer`])
      const expired = (await readGroupPools(sql, later)).get(group)
      expect(expired?.available.map((a) => a.account)).toEqual(
        block === `indefinite` ? [`peer`] : [`main`, `peer`],
      )
    })
  })
}

Deno.test(`a group's pool counts the recent new starts of its own projects only`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `main`)
    await onAccount(sql, `store`, `main`)
    await accountInGroup(sql, `peer`)
    await accountInGroup(sql, `outside`, await otherGroup(sql))
    await onAccount(sql, `external`, `outside`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('main'), ('peer')`
    const run = { ...RUN, account: `peer`, issue: `acme/shop#1` }
    const day = 86_400_000
    await insertRun(sql, run)
    for (
      const changes of [
        { issue: null, cwd: `/home/u/sync/code/store`, startedAt: new Date(now.getTime() - day) },
        { issue: `acme/external#1` },
        { resumeId: run.id },
        { startedAt: new Date(now.getTime() - day - 1) },
        { startedAt: later },
      ]
    ) await insertRun(sql, { ...run, id: uuidV7(), ...changes })
    const pool = (await readGroupPools(sql, now)).get(await engineGroup(sql))
    expect(pool?.available.map(({ account, starts }) => [account, starts])).toEqual([
      [`main`, 0],
      [`peer`, 2],
    ])
  })
})

const HOUR = 3600_000
const MIN = 60_000
const at = (ms: number) => new Date(now.getTime() + ms)

async function addQuota(
  sql: Parameters<Parameters<typeof withSchema>[0]>[0],
  provider: Provider,
  subscription: string,
  pool: string,
  firstAt: Date,
  lastAt: Date,
  percent: number,
  resetsAt: Date | null,
  refill = false,
) {
  await sql`
    INSERT INTO engine_quota_history
      (provider, subscription, pool, first_at, last_at, percent, resets_at, source, refill)
    VALUES (${provider}, ${subscription}, ${pool}, ${firstAt}, ${lastAt}, ${percent}, ${resetsAt},
      ${QuotaSource.Ping}, ${refill})`
}

Deno.test(`equal weights prefer unused quota closest to reset`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `slow`)
    await accountInGroup(sql, `urgent`)
    await accountInGroup(sql, `early`)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES
      ('slow', ${Provider.Claude}), ('urgent', ${Provider.Codex}), ('early', ${Provider.Antigravity})`
    // 98% left for 134h (2% used), 62% left for 6h (38% used), 30% left for 154h (70% used)
    await addQuota(sql, Provider.Claude, `slow`, `all`, at(-MIN), now, 2, at(134 * HOUR))
    await addQuota(sql, Provider.Codex, `urgent`, `all`, at(-MIN), now, 38, at(6 * HOUR))
    await addQuota(sql, Provider.Antigravity, `early`, `gemini`, at(-MIN), now, 70, at(154 * HOUR))
    const pool = (await readGroupPools(sql, now)).get(await engineGroup(sql))!
    expect(placeRun(RunMode.Write, `slow`, Provider.Claude, pool)?.account).toBe(`urgent`)
  })
})

Deno.test(`confirmed refill with unchanged or moved reset updates next choice`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `alpha`)
    await accountInGroup(sql, `beta`)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES
      ('alpha', ${Provider.Claude}), ('beta', ${Provider.Claude})`
    // Beta has a flat reading that would be ahead of pace over a full week (40% used at 40h left).
    await addQuota(sql, Provider.Claude, `alpha`, `all`, at(-MIN), now, 80, at(40 * HOUR))
    await addQuota(
      sql,
      Provider.Claude,
      `beta`,
      `all`,
      at(-60 * HOUR),
      at(-59 * HOUR),
      90,
      at(40 * HOUR),
    )
    // Confirmed refill 50h ago with unchanged reset: 90h window, 50h elapsed (55.6% expected), 40% used -> behind pace!
    await addQuota(
      sql,
      Provider.Claude,
      `beta`,
      `all`,
      at(-50 * HOUR),
      at(-49 * HOUR),
      0,
      at(40 * HOUR),
      true,
    )
    await addQuota(sql, Provider.Claude, `beta`, `all`, at(-MIN), now, 40, at(40 * HOUR))
    const sameReset = (await readGroupPools(sql, now)).get(await engineGroup(sql))!
    expect(placeRun(RunMode.Write, `alpha`, Provider.Claude, sameReset)?.account).toBe(`beta`)

    // Moved reset: refill 20h ago with reset in 10h (30h window, 66.7% expected), 40% used -> even more urgent.
    await addQuota(
      sql,
      Provider.Claude,
      `alpha`,
      `all`,
      at(-20 * HOUR),
      at(-19 * HOUR),
      0,
      at(10 * HOUR),
      true,
    )
    await addQuota(sql, Provider.Claude, `alpha`, `all`, at(-MIN / 2), now, 40, at(10 * HOUR))
    const movedReset = (await readGroupPools(sql, now)).get(await engineGroup(sql))!
    expect(placeRun(RunMode.Write, `alpha`, Provider.Claude, movedReset)?.account).toBe(`alpha`)
  })
})

Deno.test(`stale, future, missing, passed, or implausible readings create no urgency`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `stale`)
    await accountInGroup(sql, `future`)
    await accountInGroup(sql, `missing`)
    await accountInGroup(sql, `passed`)
    await accountInGroup(sql, `far`)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES
      ('stale', ${Provider.Claude}), ('future', ${Provider.Claude}), ('missing', ${Provider.Claude}),
      ('passed', ${Provider.Claude}), ('far', ${Provider.Claude})`
    await addQuota(
      sql,
      Provider.Claude,
      `stale`,
      `all`,
      at(-20 * MIN),
      at(-16 * MIN),
      10,
      at(6 * HOUR),
    )
    await addQuota(sql, Provider.Claude, `future`, `all`, at(-MIN), at(MIN), 10, at(6 * HOUR))
    await addQuota(sql, Provider.Claude, `missing`, `all`, at(-MIN), now, 10, null)
    await addQuota(sql, Provider.Claude, `passed`, `all`, at(-MIN), now, 10, at(-MIN))
    await addQuota(sql, Provider.Claude, `far`, `all`, at(-MIN), now, 10, at(169 * HOUR))
    const pool = (await readGroupPools(sql, now)).get(await engineGroup(sql))!
    for (const entry of pool.available) {
      expect(entry.pace).toBeUndefined()
    }
  })
})

Deno.test(`promotions adjust pace without double counting provider-adjusted or conflicting offers`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `alpha`)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('alpha', ${Provider.Codex})`
    await addQuota(
      sql,
      Provider.Codex,
      `alpha`,
      `all`,
      at(-50 * HOUR),
      at(-49 * HOUR),
      0,
      at(50 * HOUR),
      true,
    )
    await addQuota(sql, Provider.Codex, `alpha`, `all`, at(-MIN), now, 40, at(50 * HOUR))
    const base = {
      provider: Provider.Codex,
      subscription: `alpha`,
      pool: `all`,
      evidence: `provider` as const,
      providerAdjusted: false,
    }
    const expired: QuotaPromotion = { ...base, start: at(-50 * HOUR), end: now, multiplier: 2 }
    const active: QuotaPromotion = { ...base, start: now, end: at(50 * HOUR), multiplier: 2 }
    const future: QuotaPromotion = {
      ...base,
      start: at(10 * HOUR),
      end: at(20 * HOUR),
      multiplier: 3,
    }
    const adjusted: QuotaPromotion = { ...active, providerAdjusted: true }
    const conflict: QuotaPromotion = { ...active, multiplier: 3 }
    const group = await engineGroup(sql)

    const flat = (await readGroupPools(sql, now)).get(group)!.available[0].pace ?? 0
    expect(flat).toBeGreaterThan(0)
    // Expired 2x promo makes 40% used ahead of pace -> 0.
    expect((await readGroupPools(sql, now, [expired])).get(group)!.available[0].pace)
      .toBeUndefined()
    // Active 2x promo doubles urgency; future unstarted promo is ignored.
    expect((await readGroupPools(sql, now, [active, future])).get(group)!.available[0].pace)
      .toBeCloseTo(flat * 2)
    // Provider-adjusted promo is not double-counted.
    expect((await readGroupPools(sql, now, [adjusted])).get(group)!.available[0].pace)
      .toBeCloseTo(flat)
    // Conflicting promos cancel urgency.
    expect((await readGroupPools(sql, now, [active, conflict])).get(group)!.available[0].pace)
      .toBeUndefined()
    expect((await readGroupPools(sql, now, [active, adjusted])).get(group)!.available[0].pace)
      .toBeUndefined()
  })
})

Deno.test(`session limits suppress urgency until reset while keeping all accounts eligible`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `limited`)
    await accountInGroup(sql, `open`)
    await sql`INSERT INTO engine_accounts (account, provider) VALUES
      ('limited', ${Provider.Claude}), ('open', ${Provider.Claude})`
    await addQuota(sql, Provider.Claude, `limited`, `all`, at(-MIN), now, 10, at(6 * HOUR))
    await sql`
      INSERT INTO engine_usage (account, session, weekly, read_at, session_resets_at)
      VALUES ('limited', 100, 100, ${now}, ${at(HOUR)}), ('open', 100, 100, ${now}, ${at(HOUR)})`
    const group = await engineGroup(sql)
    const poolNow = (await readGroupPools(sql, now)).get(group)!
    expect(poolNow.available.map((a) => a.account)).toEqual([`limited`, `open`])
    expect(poolNow.available[0].sessionLimited).toBe(true)
    const poolAfter = (await readGroupPools(sql, at(HOUR))).get(group)!
    expect(poolAfter.available[0].sessionLimited).toBeUndefined()
  })
})

Deno.test(`subscription aliases share one quota timeline and count assigned runs together`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `primary`)
    await accountInGroup(sql, `alias`)
    await sql`INSERT INTO engine_accounts (account, provider, quota_primary) VALUES
      ('primary', ${Provider.Antigravity}, NULL),
      ('alias', ${Provider.Antigravity}, 'primary')`
    await addQuota(sql, Provider.Antigravity, `primary`, `gemini`, at(-MIN), now, 20, at(6 * HOUR))
    await insertRun(sql, {
      ...RUN,
      id: uuidV7(),
      account: `alias`,
      provider: Provider.Antigravity,
      startedAt: now,
    })
    const pool = (await readGroupPools(sql, now)).get(await engineGroup(sql))!
    const primary = pool.available.find((a) => a.account === `primary`)!
    const alias = pool.available.find((a) => a.account === `alias`)!
    expect(primary.pace).toBeGreaterThan(0)
    expect(alias.pace).toBeCloseTo(primary.pace!)
    expect(primary.assigned).toBe(1)
    expect(alias.assigned).toBe(1)
  })
})
