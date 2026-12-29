import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider, RunMode } from "@domain/engine"
import { insertRun } from "@server/engine-runs/+lib.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { readProjectPool } from "@server/engine-settings/+lib.ts"
import { accountInGroup, engineGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

const { withSchema } = migratedSchema({ max: 1 })
const now = RUN.startedAt
const later = new Date(now.getTime() + 1)

for (const state of [`missing`, `deleted`, `no profiles`, `all paused`, `no compatible provider`]) {
  Deno.test(`project pool explains no candidates: ${state}`, async () => {
    await withSchema(async (sql) => {
      if (state !== `missing`) await onAccount(sql, `shop`, `main`)
      if (state !== `no profiles`) {
        const provider = state === `no compatible provider` ? Provider.Codex : Provider.Claude
        await sql`INSERT INTO engine_accounts (account, provider) VALUES ('main', ${provider})`
      }
      if (state === `deleted`) {
        await sql`UPDATE groups SET deleted_at = ${now} WHERE id = ${await engineGroup(sql)}`
      }
      if (state === `all paused`) {
        await sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
          VALUES ('main', 'rest', 1)`
      }
      const pool = await readProjectPool(sql, `shop`, RunMode.Read, now)
      expect(pool.available).toEqual([])
      expect(pool.reason).toBeTruthy()
    })
  })
}

const claude = { account: `alpha`, provider: Provider.Claude, weight: 0, starts: 0 }
const codex = { account: `beta`, provider: Provider.Codex, weight: 3, starts: 0 }
const ag = { account: `gamma`, provider: Provider.Antigravity, weight: 1, starts: 0 }
for (const mode of [RunMode.Read, RunMode.Plan, RunMode.Write, RunMode.Lead]) {
  Deno.test(`project pool keeps compatible weighted peers without the primary profile: ${RunMode[mode]}`, async () => {
    await withSchema(async (sql) => {
      await onAccount(sql, `shop`, `missing`)
      for (const { account, provider, weight } of [claude, codex, ag]) {
        await accountInGroup(sql, account)
        await sql`UPDATE account_groups SET weight = ${weight} WHERE account = ${account}`
        await sql`INSERT INTO engine_accounts (account, provider) VALUES (${account}, ${provider})`
      }
      await accountInGroup(sql, `outside`, await otherGroup(sql))
      await sql`INSERT INTO engine_accounts (account) VALUES ('outside')`
      const pool = await readProjectPool(sql, `shop`, mode, now)
      expect(pool.reason).toBeNull()
      expect(pool.available).toEqual(
        mode === RunMode.Write || mode === RunMode.Lead ? [claude, codex, ag] : [claude],
      )
    })
  })
}

for (const block of [`indefinite`, `pause`, `quota`, `failure`, `sign-in`]) {
  Deno.test(`project pool omits a member during its ${block} block`, async () => {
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
      const active = await readProjectPool(sql, `shop`, RunMode.Write, now)
      expect(active.available.map((a) => a.account)).toEqual([`peer`])
      const expired = await readProjectPool(sql, `shop`, RunMode.Write, later)
      expect(expired.available.map((a) => a.account)).toEqual(
        block === `indefinite` ? [`peer`] : [`main`, `peer`],
      )
    })
  })
}

Deno.test(`project pool counts recent new starts across its projects and live reservations once`, async () => {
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
    const pending = { id: uuidV7(), project: `store`, account: `main` }
    const pool = await readProjectPool(sql, `shop`, RunMode.Write, now, [
      pending,
      pending,
      { ...pending, id: run.id },
      { ...pending, id: uuidV7(), project: `external` },
    ])
    expect(pool.available.map(({ account, starts }) => [account, starts])).toEqual([
      [`main`, 1],
      [`peer`, 2],
    ])
  })
})
