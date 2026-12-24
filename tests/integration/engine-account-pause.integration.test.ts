import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ACCOUNT_PAUSE_SET_EVENT, RunMode } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { holdOnTwoFailures } from "@server/engine-runs/failure-pause.ts"
import { holdAccount } from "@server/engine-runs/limit-refusal.ts"
import { type Run, RunStatus } from "@server/engine-runs/run.ts"
import { readAccountPauses, setAccountPause } from "@server/engine-settings/account-pause.ts"
import { readAccountUsage } from "@server/engine-overview/accounts.ts"
import { inScope } from "@domain/engine"
import { hintsDuring } from "./engine-hints.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Pausing one account (docs/engine-pause.md, "Pause one account") on a real Postgres with every
 * migration applied: what each set writes, what a refused one leaves, and that the engine's
 * automatic holds never touch a pause. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe
 * in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-12-24T10:00:00.000Z`)
const HOUR = 3_600_000
const after = (ms: number) => new Date(NOW.getTime() + ms)
const REQUEST = uuidV7()

const { withSchema } = migratedSchema({ max: 4 })

/** A person of the users table, whom the audit rows name. */
async function owner(sql: postgres.Sql): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Owner', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return id
}

/** Sets the pause of `personal` at `at` as the person `userId`. */
const setter = (sql: postgres.Sql, userId: number) =>
(
  value: string | null,
  expected: string | null,
  until: Date | null = null,
  at = NOW,
) => setAccountPause(sql, `personal`, value, expected, { userId, requestId: REQUEST }, until, at)

const audits = (sql: postgres.Sql) =>
  sql`
    SELECT actor_user_id, request_id, entity_type, details FROM audit_events
    WHERE event_kind = ${ACCOUNT_PAUSE_SET_EVENT} ORDER BY id`

/** Everything a set may write. */
const written = async (sql: postgres.Sql) => ({
  pauses: await sql`SELECT * FROM engine_account_pauses ORDER BY account`,
  audits: await audits(sql),
})

Deno.test(`a pause of one account is stored for that account, logged and announced once`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const userId = await owner(sql)
    const set = setter(sql, userId)
    const until = after(HOUR)
    const change = { reason: `saving quota`, previous: null, until: until.toISOString() }

    const hints = await hintsDuring(sql, schema, async () => {
      expect(await set(`saving quota`, null, until)).toEqual({ outcome: `set`, change })
      // The same again changes nothing and logs nothing.
      expect(await set(`saving quota`, `saving quota`, until)).toEqual({
        outcome: `unchanged`,
        change: { ...change, previous: `saving quota` },
      })
    })

    expect(hints).toEqual([1])
    expect(await readAccountPauses(sql, NOW)).toEqual(
      new Map([[`personal`, { reason: `saving quota`, until }]]),
    )
    expect(await audits(sql)).toEqual([{
      actor_user_id: userId,
      request_id: REQUEST,
      entity_type: `claude_account`,
      details: {
        account: `personal`,
        old: null,
        new: `saving quota`,
        oldUntil: null,
        until: until.toISOString(),
      },
    }])
  })
})

Deno.test(`a new end alone changes an account's pause`, async () => {
  await withSchema(async (sql) => {
    const set = setter(sql, await owner(sql))
    await set(`saving quota`, null, after(HOUR))
    expect((await set(`saving quota`, `saving quota`, after(2 * HOUR))).outcome).toBe(`set`)
    expect((await readAccountPauses(sql, NOW)).get(`personal`)?.until).toEqual(after(2 * HOUR))
    expect((await audits(sql)).at(-1)?.details).toEqual({
      account: `personal`,
      old: `saving quota`,
      new: `saving quota`,
      oldUntil: after(HOUR).toISOString(),
      until: after(2 * HOUR).toISOString(),
    })
  })
})

Deno.test(`a set that expected another reason writes nothing and names the reason in force`, async () => {
  await withSchema(async (sql) => {
    const set = setter(sql, await owner(sql))
    await set(`saving quota`, null)
    const before = await written(sql)
    for (const value of [`other`, null]) {
      expect(await set(value, null)).toEqual({ outcome: `changed`, current: `saving quota` })
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`two sets at once: one wins, the other learns the winner's reason`, async () => {
  await withSchema(async (sql) => {
    const set = setter(sql, await owner(sql))
    // Writes wait until both sets have started, so without the setter's lock both would read none.
    const { promise: started, resolve: release } = Promise.withResolvers<void>()
    const { promise: locked, resolve: ready } = Promise.withResolvers<void>()
    const blocker = sql.begin(async (tx) => {
      await tx`LOCK TABLE engine_account_pauses IN SHARE ROW EXCLUSIVE MODE`
      ready()
      await started
    })
    await locked
    const sets = Promise.all([set(`first`, null), set(`second`, null)])
    try {
      let waiting = 0
      for (let tries = 0; waiting < 2 && tries < 200; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        const [row] = await sql<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_locks JOIN pg_stat_activity USING (pid)
           WHERE application_name = current_setting('application_name') AND NOT granted
             AND (relation = 'engine_account_pauses'::regclass
             OR (locktype = 'advisory' AND objid = 4902125))`
        waiting = row.waiting
      }
      expect(waiting).toBe(2)
    } finally {
      release()
      await blocker
    }
    const [a, b] = await sets
    expect([a.outcome, b.outcome].sort()).toEqual([`changed`, `set`])
    const reason = (await readAccountPauses(sql, NOW)).get(`personal`)?.reason
    expect([a, b].find((each) => each.outcome === `changed`)).toEqual({
      outcome: `changed`,
      current: reason,
    })
    expect(await audits(sql)).toHaveLength(1)
  })
})

Deno.test(`a resume clears that account's pause alone, and resuming none changes nothing`, async () => {
  await withSchema(async (sql) => {
    const userId = await owner(sql)
    const set = setter(sql, userId)
    await setAccountPause(sql, `work`, `kept`, null, { userId, requestId: null }, null, NOW)
    await set(`saving quota`, null)
    expect((await set(null, `saving quota`)).outcome).toBe(`set`)
    expect([...(await readAccountPauses(sql, NOW)).keys()]).toEqual([`work`])
    const before = await written(sql)
    expect((await set(null, null)).outcome).toBe(`unchanged`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a pause whose end came reads as none, and a new pause replaces it`, async () => {
  await withSchema(async (sql) => {
    const set = setter(sql, await owner(sql))
    await set(`saving quota`, null, after(HOUR))
    expect((await readAccountPauses(sql, after(HOUR - 1))).size).toBe(1)
    expect((await readAccountPauses(sql, after(HOUR))).size).toBe(0)
    expect(await set(`again`, null, null, after(HOUR))).toEqual({
      outcome: `set`,
      change: { reason: `again`, previous: null, until: null },
    })
  })
})

Deno.test(`automatic holds written and deleted on a paused account leave its pause`, async () => {
  await withSchema(async (sql) => {
    await setter(sql, await owner(sql))(`saving quota`, null)
    const before = await written(sql)
    const refusal = { resetsAt: after(HOUR), weeklyReset: null, signIn: false }
    await holdAccount(sql, `personal`, refusal, uuidV7(), NOW)
    await sql`UPDATE engine_account_holds SET failures_wait_ms = 1000, until = ${NOW}`
    const lead = { mode: RunMode.Lead, status: RunStatus.Done, account: `personal` } as Run
    await holdOnTwoFailures(sql, () => Promise.reject(new Error(`no push`)), lead, NOW)
    expect(await sql`SELECT account FROM engine_account_holds`).toEqual([])
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a scoped pause hides out-of-scope and unknown accounts and never leaks their pause`, async () => {
  await withSchema(async (sql) => {
    const userId = await owner(sql)
    const groupA = uuidV7()
    const groupB = uuidV7()
    await sql`INSERT INTO groups (id, name, owner_user_id) VALUES (${groupA}, 'A', ${userId}), (${groupB}, 'B', ${userId})`
    await sql`INSERT INTO account_groups (account, group_id, updated_by) VALUES ('acct-a', ${groupA}, ${userId}), ('acct-b', ${groupB}, ${userId})`
    const actor = { userId, requestId: REQUEST }
    // Pause acct-b as the host (scope null).
    await setAccountPause(sql, `acct-b`, `secret reason`, null, actor, after(HOUR), NOW)
    const scopeA = { groups: new Set([groupA]), unassigned: false }

    // Member of A can pause acct-a.
    expect(await setAccountPause(sql, `acct-a`, `mine`, null, actor, null, NOW, scopeA))
      .toEqual({ outcome: `set`, change: { reason: `mine`, previous: null, until: null } })

    // Member of A gets not_found for acct-b even with matching or wrong expected.
    expect(await setAccountPause(sql, `acct-b`, `x`, `secret reason`, actor, null, NOW, scopeA))
      .toEqual({ outcome: `not_found` })
    expect(await setAccountPause(sql, `acct-b`, null, null, actor, null, NOW, scopeA))
      .toEqual({ outcome: `not_found` })

    // Unassigned account (personal): refused without unassigned scope, allowed with it.
    expect(await setAccountPause(sql, `personal`, `x`, null, actor, null, NOW, scopeA))
      .toEqual({ outcome: `not_found` })
    expect(
      await setAccountPause(
        sql,
        `personal`,
        `x`,
        null,
        actor,
        null,
        NOW,
        { groups: new Set([groupA]), unassigned: true },
      ),
    ).toEqual({ outcome: `set`, change: { reason: `x`, previous: null, until: null } })

    // Unknown account is not_found even with unassigned scope.
    expect(
      await setAccountPause(
        sql,
        `unknown-acct`,
        `x`,
        null,
        actor,
        null,
        NOW,
        { groups: new Set([groupA]), unassigned: true },
      ),
    ).toEqual({ outcome: `not_found` })

    // readAccountUsage returns pause for in-scope accounts, hides acct-b from scopeA,
    // and includes a paused account that lost its sign-in.
    const rowsA = await readAccountUsage(sql, [], NOW, scopeA)
    expect(rowsA.map((r) => r.name)).toEqual([`acct-a`])
    expect(rowsA[0].signedIn).toBe(false)
    expect(rowsA[0].pause).toEqual({ reason: `mine`, until: null })

    const allRows = await readAccountUsage(sql, [], NOW, null)
    expect(allRows.find((r) => r.name === `acct-b`)?.pause).toEqual({
      reason: `secret reason`,
      until: after(HOUR).toISOString(),
    })
    expect(allRows.find((r) => r.name === `personal`)?.pause).toEqual({
      reason: `x`,
      until: null,
    })
    expect(inScope(scopeA, groupB)).toBe(false)
  })
})
