import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ACCOUNT_PAUSE_SET_EVENT, Provider, RunMode } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { refusedAccountCall } from "@server/engine-runs/account-call.ts"
import { holdOnTwoFailures } from "@server/engine-runs/failure-pause.ts"
import { holdAccount } from "@server/engine-runs/limit-refusal.ts"
import { type Run, RunStatus } from "@server/engine-runs/run.ts"
import { insertRun } from "@server/engine-runs/store.ts"
import { accountHost } from "@server/engine-runs/testing/account-host.ts"
import {
  type AccountPause,
  readAccountPauses,
  readGroupAccountPauses,
  setAccountPause,
} from "@server/engine-settings/account-pause.ts"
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

/** The pause a caller saw: `reason`, ending at `until`. */
const seen = (reason: string, until: Date | null = null) => ({ reason, until })

/** Sets the pause of `personal` at `at` as the person `userId`. */
const setter = (sql: postgres.Sql, userId: number) =>
(
  value: string | null,
  expected: AccountPause | null,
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
      expect(await set(`saving quota`, seen(`saving quota`, until), until)).toEqual({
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
    const first = seen(`saving quota`, after(HOUR))
    expect((await set(`saving quota`, first, after(2 * HOUR))).outcome).toBe(`set`)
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
      expect(await set(value, seen(`other`)))
        .toEqual({ outcome: `changed`, current: `saving quota` })
    }
    expect(await written(sql)).toEqual(before)
  })
})

// spy4x/issuemill#2222: the pause seen is its reason and its end.
const [END, OTHER] = [after(HOUR), after(2 * HOUR)]
for (
  const [name, stored, expected, current] of [
    [`none in force, a reason expected`, undefined, seen(`a`), null],
    [`no end in force, an end expected`, null, seen(`a`, END), `a`],
    [`an end in force, none expected`, END, seen(`a`), `a`],
    [`an end in force, no pause expected`, END, null, `a`],
    [`another end expected`, END, seen(`a`, OTHER), `a`],
    [`another reason expected`, END, seen(`b`, END), `a`],
    [`an ended pause expected`, after(-HOUR), seen(`a`, after(-HOUR)), null],
  ] as const
) {
  Deno.test(`${name}: a pause and a resume of an account are changed and write nothing`, async () => {
    await withSchema(async (sql) => {
      const set = setter(sql, await owner(sql))
      if (stored !== undefined) await set(`a`, null, stored, after(-2 * HOUR))
      const before = await written(sql)
      for (const value of [`c`, null]) {
        expect(await set(value, expected)).toEqual({ outcome: `changed`, current })
      }
      expect(await written(sql)).toEqual(before)
    })
  })
}

Deno.test(`an account's pause is set over the end seen, over none and over an ended one`, async () => {
  await withSchema(async (sql) => {
    const set = setter(sql, await owner(sql))
    const offset = new Date(`2026-12-24T12:00:00.000+01:00`)
    expect((await set(`a`, null)).outcome).toBe(`set`)
    expect((await set(`a`, seen(`a`), END)).outcome).toBe(`set`)
    expect((await set(`a`, seen(`a`, offset), END)).outcome).toBe(`unchanged`)
    expect((await set(`b`, null, null, after(HOUR))).outcome).toBe(`set`)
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
    expect((await set(null, seen(`saving quota`))).outcome).toBe(`set`)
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
    const secret = seen(`secret reason`, after(HOUR))
    expect(await setAccountPause(sql, `acct-b`, `x`, secret, actor, null, NOW, scopeA))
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

/** The lead run whose calls are judged: it runs on `claude-a`, in group A. */
const RUN_ID = uuidV7()
const HOME = `/home/owner`

/**
 * Group A holds `claude-a`, `chatgpt-a`, `chatgpt-spare`, `agy-a` and `ghost` (no sign-in); group
 * B holds `chatgpt-b` and `agy-b`. Calls `body` with `pause`, which pauses an account until `until`,
 * and `hold`, which writes its hold row: a usage limit's unless `kind` says otherwise.
 */
async function withGroups(
  body: (
    sql: postgres.Sql,
    pause: (account: string, until?: Date | null) => Promise<unknown>,
    hold: (
      account: string,
      until?: Date,
      kind?: { failuresWaitMs?: number; signIn?: boolean },
    ) => Promise<unknown>,
  ) => Promise<void>,
) {
  await withSchema(async (sql) => {
    const userId = await owner(sql)
    const [a, b] = [uuidV7(), uuidV7()]
    await sql`INSERT INTO groups (id, name, owner_user_id)
      VALUES (${a}, 'A', ${userId}), (${b}, 'B', ${userId})`
    for (
      const [account, group, provider] of [
        [`claude-a`, a, Provider.Claude],
        [`chatgpt-a`, a, Provider.Codex],
        [`chatgpt-spare`, a, Provider.Codex],
        [`agy-a`, a, Provider.Antigravity],
        [`ghost`, a, null],
        [`chatgpt-b`, b, Provider.Codex],
        [`agy-b`, b, Provider.Antigravity],
      ] as const
    ) {
      await sql`INSERT INTO account_groups (account, group_id, updated_by)
        VALUES (${account}, ${group}, ${userId})`
      if (provider !== null) {
        await sql`INSERT INTO engine_accounts (account, provider) VALUES (${account}, ${provider})`
      }
    }
    await insertRun(sql, {
      id: RUN_ID,
      name: `lead`,
      mode: RunMode.Lead,
      model: `opus`,
      effort: `medium`,
      cwd: `/work`,
      deadlineSec: 60,
      budgetMicros: 1,
      maxTurns: 1,
      allow: [],
      issue: null,
      startedAt: NOW,
      endedAt: null,
      status: RunStatus.Running,
      activity: null,
      costMicros: null,
      turns: null,
      result: null,
      account: `claude-a`,
      resumeId: null,
    })
    await body(sql, (account, until = null) =>
      sql`
        INSERT INTO engine_account_pauses (account, reason, until, updated_by)
        VALUES (${account}, 'saving quota', ${until}, ${userId})`, (
      account,
      until = after(HOUR),
      { failuresWaitMs, signIn = false } = {},
    ) =>
      sql`
        INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms, sign_in)
        VALUES (${account}, ${until}, ${RUN_ID}, ${failuresWaitMs ?? null}, ${signIn})`)
  })
}

/** The refusal of `command` for `account`, held at its usage limit until `after(HOUR)`. */
const spent = (command: string, account: string) =>
  `${command}: A run of ${account} hit its usage limit; it waits until ${after(HOUR).toISOString()}`

/** `CODEX_HOME` of `account`. */
const folderOf = (account: string) => ({ codexHome: `${HOME}/.config/codex-${account}` })

Deno.test(`a usage-limit hold refuses a call that names its account or could use it, and no other`, async () => {
  await withGroups(async (sql, _pause, hold) => {
    await hold(`chatgpt-a`)
    expect(await answer(sql, `codex`, folderOf(`chatgpt-a`))).toBe(spent(`codex`, `chatgpt-a`))
    expect(await answer(sql, `claude-as`, { argument: `chatgpt-a` }))
      .toBe(spent(`claude-as`, `chatgpt-a`))
    expect(await answer(sql, `codex`)).toBe(spent(`codex`, `chatgpt-a`))
    expect(await answer(sql, `codex`, folderOf(`chatgpt-spare`))).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
  })
})

Deno.test(`a usage-limit hold of an Antigravity account refuses agy and leaves codex allowed`, async () => {
  await withGroups(async (sql, _pause, hold) => {
    await hold(`agy-a`)
    expect(await answer(sql, `agy`)).toBe(spent(`agy`, `agy-a`))
    expect(await answer(sql, `codex`)).toBeNull()
  })
})

Deno.test(`a usage-limit hold that ended, at the call or before it, refuses nothing`, async () => {
  await withGroups(async (sql, _pause, hold) => {
    await hold(`chatgpt-a`, NOW)
    await hold(`agy-a`, after(-HOUR))
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `codex`, folderOf(`chatgpt-a`))).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
    expect(await answer(sql, `claude-as`, { argument: `chatgpt-a` })).toBeNull()
  })
})

Deno.test(`another group's held account leaves a bare codex or agy allowed`, async () => {
  await withGroups(async (sql, _pause, hold) => {
    await hold(`chatgpt-b`)
    await hold(`agy-b`)
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
  })
})

Deno.test(`a held account with no sign-in row is refused when claude-as names it`, async () => {
  await withGroups(async (sql, _pause, hold) => {
    await hold(`ghost`)
    expect(await answer(sql, `claude-as`, { argument: `ghost` })).toBe(spent(`claude-as`, `ghost`))
  })
})

Deno.test(`an account both paused and held is refused with its pause`, async () => {
  await withGroups(async (sql, pause, hold) => {
    await hold(`chatgpt-a`)
    await pause(`chatgpt-a`)
    expect(await answer(sql, `codex`)).toBe(paused(`codex`, `chatgpt-a`))
    expect(await answer(sql, `claude-as`, { argument: `chatgpt-a` }))
      .toBe(paused(`claude-as`, `chatgpt-a`))
  })
})

Deno.test(`the run's own account is never refused for a hold, only for a pause`, async () => {
  await withGroups(async (sql, pause, hold) => {
    await sql`UPDATE runs SET account = 'chatgpt-a' WHERE id = ${RUN_ID}`
    await hold(`chatgpt-a`)
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `codex`, folderOf(`chatgpt-a`))).toBeNull()
    expect(await answer(sql, `claude-as`, { argument: `chatgpt-a` })).toBeNull()
    await hold(`chatgpt-spare`)
    expect(await answer(sql, `codex`)).toBe(spent(`codex`, `chatgpt-spare`))
    await pause(`chatgpt-a`)
    expect(await answer(sql, `codex`, folderOf(`chatgpt-a`))).toBe(paused(`codex`, `chatgpt-a`))
  })
})

Deno.test(`a hold after failed leads or a refused sign-in refuses nothing`, async () => {
  await withGroups(async (sql, _pause, hold) => {
    await hold(`chatgpt-a`, after(HOUR), { failuresWaitMs: HOUR })
    await hold(`agy-a`, after(HOUR), { signIn: true })
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `codex`, folderOf(`chatgpt-a`))).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
    expect(await answer(sql, `claude-as`, { argument: `agy-a` })).toBeNull()
  })
})

Deno.test(`a call is refused when the holds cannot be read`, async () => {
  await withGroups(async (sql) => {
    // The schema is shared with the other tests, so the table is moved aside and put back.
    await sql`ALTER TABLE engine_account_holds RENAME TO holds_aside`
    try {
      expect(await answer(sql, `codex`)).toBe(`codex: cannot tell whether the account is paused`)
    } finally {
      await sql`ALTER TABLE holds_aside RENAME TO engine_account_holds`
    }
  })
})

/** What the call `command argument` of the lead run is answered. */
const answer = (
  sql: postgres.Sql,
  command: string,
  call: { argument?: string; codexHome?: string; runId?: string } = {},
) =>
  refusedAccountCall(
    sql,
    accountHost({}).port,
    { command, home: HOME, runId: RUN_ID, ...call },
    NOW,
  )

const paused = (command: string, account: string) =>
  `${command}: ${account} is paused: saving quota; it waits until it is resumed`

Deno.test(`a group's pauses are the ones in force of the accounts in the given account's group`, async () => {
  await withGroups(async (sql, pause) => {
    await pause(`chatgpt-a`, after(HOUR))
    await pause(`chatgpt-spare`, NOW)
    await pause(`ghost`)
    await pause(`chatgpt-b`)
    expect(await readGroupAccountPauses(sql, `claude-a`, NOW)).toEqual([
      {
        account: `chatgpt-a`,
        provider: Provider.Codex,
        reason: `saving quota`,
        until: after(HOUR),
      },
      { account: `ghost`, provider: null, reason: `saving quota`, until: null },
    ])
  })
})

// https://github.com/spy4x/issuemill/issues/2289
Deno.test(`a foreign or unknown name reveals only the run group's accounts`, async () => {
  await withGroups(async (sql, pause, hold) => {
    const allowed = `Allowed accounts: agy-a, chatgpt-a, chatgpt-spare, claude-a, ghost`
    await pause(`chatgpt-b`)
    await hold(`agy-b`)
    for (const argument of [`unknown`, `chatgpt-b`, `agy-b`]) {
      expect(await answer(sql, `claude-as`, { argument }))
        .toBe(`claude-as: ${argument} is outside this run's group. ${allowed}`)
      for (const slash of [``, `/`]) {
        expect(await answer(sql, `codex`, folderOf(argument + slash)))
          .toBe(`codex: ${argument} is outside this run's group. ${allowed}`)
      }
    }
  })
})

Deno.test(`codex with CODEX_HOME in a group account's folder is judged by that account alone`, async () => {
  await withGroups(async (sql, pause) => {
    await pause(`chatgpt-a`)
    const folder = `${HOME}/.config/codex-`
    for (const slash of [``, `/`]) {
      expect(await answer(sql, `codex`, { codexHome: `${folder}chatgpt-spare${slash}` })).toBeNull()
      expect(await answer(sql, `codex`, { codexHome: `${folder}chatgpt-a${slash}` }))
        .toBe(paused(`codex`, `chatgpt-a`))
    }
  })
})

Deno.test(`codex with no account's folder is refused while any Codex account of the run's group is paused`, async () => {
  await withGroups(async (sql, pause) => {
    await pause(`chatgpt-spare`)
    const others = [undefined, ``, `${HOME}/.codex`, `${HOME}/.config/codex-Bad_Name`, `/tmp/x`]
    for (const codexHome of others) {
      expect(await answer(sql, `codex`, { codexHome })).toBe(paused(`codex`, `chatgpt-spare`))
    }
  })
})

Deno.test(`agy is refused while any Antigravity account of the run's group is paused`, async () => {
  await withGroups(async (sql, pause) => {
    await pause(`agy-a`)
    expect(await answer(sql, `agy`)).toBe(paused(`agy`, `agy-a`))
    expect(await answer(sql, `codex`)).toBeNull()
  })
})

Deno.test(`claude-as is judged by the account it names, and passes a missing or invalid name on`, async () => {
  await withGroups(async (sql, pause) => {
    await pause(`ghost`)
    expect(await answer(sql, `claude-as`, { argument: `ghost` }))
      .toBe(paused(`claude-as`, `ghost`))
    expect(await answer(sql, `claude-as`, { argument: `claude-a` })).toBeNull()
    for (const argument of [undefined, ``, `--help`, `A`]) {
      expect(await answer(sql, `claude-as`, { argument, runId: `not-a-run` })).toBeNull()
    }
  })
})

Deno.test(`a group with no account of the provider, or none paused, is allowed`, async () => {
  await withGroups(async (sql, pause) => {
    expect(await answer(sql, `codex`)).toBeNull()
    await pause(`claude-a`)
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
    await sql`DELETE FROM account_groups WHERE account NOT IN ('claude-a', 'agy-b')`
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
  })
})

Deno.test(`an ended pause allows the call again`, async () => {
  await withGroups(async (sql, pause) => {
    await pause(`chatgpt-a`, NOW)
    await pause(`agy-a`, after(-HOUR))
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `codex`, { codexHome: `${HOME}/.config/codex-chatgpt-a` })).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
    expect(await answer(sql, `claude-as`, { argument: `chatgpt-a` })).toBeNull()
  })
})

Deno.test(`another group's paused account leaves a bare codex or agy allowed`, async () => {
  await withGroups(async (sql, pause) => {
    await pause(`chatgpt-b`)
    await pause(`agy-b`)
    expect(await answer(sql, `codex`)).toBeNull()
    expect(await answer(sql, `agy`)).toBeNull()
  })
})

Deno.test(`a call is refused when the pause cannot be checked: no such run, or no database`, async () => {
  await withGroups(async (sql) => {
    const cannot = `codex: cannot tell whether the account is paused`
    for (const runId of [`not-a-uuid`, uuidV7()]) {
      expect(await answer(sql, `codex`, { runId })).toBe(cannot)
    }
    const dead = postgres({ max: 1 })
    await dead.end()
    expect(await answer(dead, `codex`)).toBe(cannot)
  })
})
