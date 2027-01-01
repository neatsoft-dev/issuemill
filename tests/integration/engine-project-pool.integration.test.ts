import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider } from "@domain/engine"
import { insertRun } from "@server/engine-runs/+lib.ts"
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
