import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  deletedGroupStop,
  GROUP_PAUSE_SET_EVENT,
  groupPauseStop,
  Provider,
  RunMode,
} from "@domain/engine"
import { UserRole } from "@domain/identity"
import { holdStore } from "@server/engine-queue/codex-hold-recheck.ts"
import { groupHeld, projectHold, projectStopped } from "@server/engine-queue/holds.ts"
import { readStartInputs } from "@server/engine-queue/own-settings.ts"
import { sqlStandstillStore } from "@server/engine-queue/standstill.ts"
import { insertRun, refusedAccountCall, type Run, RunStatus } from "@server/engine-runs/+lib.ts"
import { accountHost } from "@server/engine-runs/testing/account-host.ts"
import {
  type AccountPause,
  readAccountGroupHold,
  readAccountGroupPause,
  readAccountPauses,
  readGroupHolds,
  readGroupPauses,
  readHeldGroups,
  readProjectGroupHold,
  readProjectGroupPause,
  setAccountPause,
  setGroupPause,
} from "@server/engine-settings/+lib.ts"
import { readGroupLimits } from "@server/engine-settings/groups.ts"
import { hintsDuring } from "./engine-hints.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Pausing a group (docs/engine-pause.md, "Pause a group") on a real Postgres with every migration
 * applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; fails when missing rather than
 * skipping.
 */

const NOW = new Date(`2026-12-24T10:00:00.000Z`)
const HOUR = 3_600_000
const after = (ms: number) => new Date(NOW.getTime() + ms)
const REQUEST = uuidV7()

const { withSchema } = migratedSchema({ max: 4 })

async function owner(sql: postgres.Sql): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Owner', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return id
}

async function makeGroup(sql: postgres.Sql, name: string, userId: number): Promise<string> {
  const id = uuidV7()
  await sql`
    INSERT INTO groups (id, name, owner_user_id)
    VALUES (${id}, ${name}, ${userId})`
  return id
}

const seen = (reason: string, until: Date | null = null): AccountPause => ({ reason, until })

const audits = (sql: postgres.Sql) =>
  sql`
    SELECT actor_user_id, request_id, entity_type, details FROM audit_events
     WHERE event_kind = ${GROUP_PAUSE_SET_EVENT} ORDER BY id`

const sampleRun = (id: string, account: string): Run => ({
  id,
  name: `lead`,
  mode: RunMode.Lead,
  model: `claude-sonnet-4`,
  effort: `medium`,
  cwd: `/tmp/work`,
  deadlineSec: 600,
  budgetMicros: 1_000_000,
  maxTurns: 50,
  allow: [],
  issue: `acme/shop#1`,
  startedAt: NOW,
  endedAt: null,
  status: RunStatus.Running,
  activity: null,
  costMicros: null,
  turns: null,
  result: null,
  resumeId: null,
  cause: null,
  noTools: false,
  account,
  provider: Provider.Claude,
})

Deno.test(`a group pause is stored, logged, announced once, and resumes cleanly`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const userId = await owner(sql)
    const groupId = await makeGroup(sql, `Alpha`, userId)
    const actor = { userId, requestId: REQUEST }
    const until = after(HOUR)
    const change = { reason: `Evening break`, previous: null, until: until.toISOString() }

    const hints = await hintsDuring(sql, schema, async () => {
      expect(await setGroupPause(sql, groupId, `Evening break`, null, actor, until, NOW))
        .toEqual({ outcome: `set`, change })
      expect(
        await setGroupPause(
          sql,
          groupId,
          `Evening break`,
          seen(`Evening break`, until),
          actor,
          until,
          NOW,
        ),
      ).toEqual({
        outcome: `unchanged`,
        change: { ...change, previous: `Evening break` },
      })
    })

    expect(hints).toEqual([1])
    expect(await readGroupPauses(sql, NOW)).toEqual(
      new Map([[groupId, { reason: `Evening break`, until }]]),
    )
    expect(await audits(sql)).toEqual([{
      actor_user_id: userId,
      request_id: REQUEST,
      entity_type: `engine_group`,
      details: {
        group: groupId,
        old: null,
        new: `Evening break`,
        oldUntil: null,
        until: until.toISOString(),
      },
    }])

    expect(
      await setGroupPause(
        sql,
        groupId,
        null,
        seen(`Evening break`, until),
        actor,
        null,
        NOW,
      ),
    ).toEqual({
      outcome: `set`,
      change: { reason: null, previous: `Evening break`, until: null },
    })
    expect((await readGroupPauses(sql, NOW)).size).toBe(0)
    expect(await audits(sql)).toHaveLength(2)
  })
})

Deno.test(`stale expected/expectedUntil conflict, expired pause counts as none, and concurrent sets serialize`, async () => {
  await withSchema(async (sql) => {
    const userId = await owner(sql)
    const groupId = await makeGroup(sql, `Alpha`, userId)
    const actor = { userId, requestId: REQUEST }
    const until = after(HOUR)

    await setGroupPause(sql, groupId, `first`, null, actor, until, NOW)
    // Wrong reason
    expect(await setGroupPause(sql, groupId, `second`, seen(`wrong`, until), actor, null, NOW))
      .toEqual({ outcome: `changed`, current: `first` })
    // Right reason, missing expectedUntil
    expect(await setGroupPause(sql, groupId, `second`, seen(`first`, null), actor, null, NOW))
      .toEqual({ outcome: `changed`, current: `first` })

    // Expired at `until`: treated as not paused
    expect((await readGroupPauses(sql, until)).size).toBe(0)
    expect(await setGroupPause(sql, groupId, null, null, actor, null, until)).toEqual({
      outcome: `unchanged`,
      change: { reason: null, previous: null, until: null },
    })
    expect(await setGroupPause(sql, groupId, `again`, seen(`first`, until), actor, null, until))
      .toEqual({ outcome: `changed`, current: null })
    expect(await setGroupPause(sql, groupId, `again`, null, actor, null, until)).toMatchObject({
      outcome: `set`,
      change: { reason: `again`, previous: null, until: null },
    })

    // Two concurrent sets from the same expected state: exactly one wins.
    const [a, b] = await Promise.all([
      setGroupPause(sql, groupId, `one`, seen(`again`), actor, null, NOW),
      setGroupPause(sql, groupId, `two`, seen(`again`), actor, null, NOW),
    ])
    expect([a.outcome, b.outcome].sort()).toEqual([`changed`, `set`])
  })
})

Deno.test(`scope, soft-delete, and hard-delete cascade protect group pauses`, async () => {
  await withSchema(async (sql) => {
    const userId = await owner(sql)
    const groupA = await makeGroup(sql, `Alpha`, userId)
    const groupB = await makeGroup(sql, `Beta`, userId)
    const actor = { userId, requestId: REQUEST }
    const scopeA = { groups: new Set([groupA]), unassigned: false }

    expect(await setGroupPause(sql, groupB, `x`, null, actor, null, NOW, scopeA))
      .toEqual({ outcome: `not_found` })
    expect(await setGroupPause(sql, uuidV7(), `x`, null, actor, null, NOW, scopeA))
      .toEqual({ outcome: `not_found` })

    await setGroupPause(sql, groupA, `break`, null, actor, null, NOW, scopeA)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${groupA}`
    expect(await setGroupPause(sql, groupA, null, seen(`break`), actor, null, NOW, scopeA))
      .toEqual({ outcome: `not_found` })
    expect((await readGroupPauses(sql, NOW)).size).toBe(0)

    await sql`DELETE FROM groups WHERE id = ${groupA}`
    expect(await sql`SELECT group_id FROM engine_group_pauses WHERE group_id = ${groupA}`)
      .toEqual([])
  })
})

Deno.test(`group pause feeds holds, limits, and standstill, stays out of readHeldGroups, and survives overlapping account pause`, async () => {
  await withSchema(async (sql) => {
    const userId = await owner(sql)
    const groupId = await makeGroup(sql, `Alpha`, userId)
    const otherGroup = await makeGroup(sql, `Beta`, userId)
    const actor = { userId, requestId: REQUEST }

    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('acct-a', ${Provider.Claude}), ('acct-b', ${Provider.Claude})`
    await sql`INSERT INTO account_groups (account, group_id, updated_by) VALUES ('acct-a', ${groupId}, ${userId}), ('acct-b', ${otherGroup}, ${userId})`
    await sql`INSERT INTO project_accounts (project, account, group_id, updated_by) VALUES ('shop', 'acct-a', ${groupId}, ${userId}), ('other', 'acct-b', ${otherGroup}, ${userId})`
    await sql`INSERT INTO group_daily_limits (group_id, usd, updated_by) VALUES (${groupId}, 0, ${userId}), (${otherGroup}, 100, ${userId})`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', false, ${NOW}), ('other', false, ${NOW})`

    // Pause group Alpha and account acct-a independently.
    const until = after(HOUR)
    await setGroupPause(sql, groupId, `group break`, null, actor, until, NOW)
    await setAccountPause(sql, `acct-a`, `own pause`, null, actor, null, NOW)
    const expectedStop = groupPauseStop(`Alpha`, `group break`, until.toISOString())

    // readGroupHolds / readAccountGroupHold / readProjectGroupHold return pause over daily limit.
    expect((await readGroupHolds(sql, NOW)).get(`shop`)).toBe(expectedStop)
    expect((await readGroupHolds(sql, NOW)).has(`other`)).toBe(false)
    expect(await readAccountGroupHold(sql, `acct-a`, NOW)).toBe(expectedStop)
    expect(await readProjectGroupHold(sql, `shop`, NOW)).toBe(expectedStop)
    expect(await readAccountGroupPause(sql, `acct-a`, NOW)).toEqual({
      group: { id: groupId, name: `Alpha` },
      pause: { reason: `group break`, until },
    })
    expect(await readProjectGroupPause(sql, `shop`, NOW)).toEqual({
      group: { id: groupId, name: `Alpha` },
      pause: { reason: `group break`, until },
    })

    // readGroupLimits includes pause; readHeldGroups omits paused group ("Needs you" stays quiet).
    const limits = await readGroupLimits(sql, [{ id: groupId, name: `Alpha` }], NOW)
    expect(limits[0].pause).toEqual({ reason: `group break`, until: until.toISOString() })
    expect(await readHeldGroups(sql, NOW)).toEqual([])

    // readStartInputs + projectHold: stop > group pause > account hold > daily limit.
    const { inputs } = await readStartInputs(
      sql,
      NOW,
      [`shop`, `other`],
      new Set([`shop`, `other`]),
    )
    expect(projectHold(inputs, `shop`)).toBe(groupHeld(expectedStop))
    expect(projectHold(inputs, `other`)).toBe(null)
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'broken CI', ${userId})`
    const { inputs: stoppedInputs } = await readStartInputs(sql, NOW, [`shop`], new Set([`shop`]))
    expect(projectHold(stoppedInputs, `shop`)).toBe(projectStopped(`broken CI`))
    await sql`DELETE FROM project_stops WHERE project = 'shop'`

    // Standstill store reports paused group's project as held.
    expect((await sqlStandstillStore(sql, () => NOW).holds()).get(`shop`)).toBe(expectedStop)

    // Resuming the group leaves acct-a's individual pause active.
    await setGroupPause(sql, groupId, null, seen(`group break`, until), actor, null, NOW)
    expect((await readGroupPauses(sql, NOW)).size).toBe(0)
    expect((await readAccountPauses(sql, NOW)).get(`acct-a`)?.reason).toBe(`own pause`)

    // Soft-deleted group returns deletedGroupStop, beating any leftover pause row.
    await setGroupPause(sql, groupId, `group break`, null, actor, null, NOW)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${groupId}`
    expect((await readGroupHolds(sql, NOW)).get(`shop`)).toBe(deletedGroupStop(`Alpha`))
    expect(await readAccountGroupHold(sql, `acct-a`, NOW)).toBe(deletedGroupStop(`Alpha`))
    expect(await readProjectGroupHold(sql, `shop`, NOW)).toBe(deletedGroupStop(`Alpha`))
  })
})

Deno.test(`moves follow the group pause, account-call refuses with group pause, and codex-hold-recheck skips paused groups`, async () => {
  await withSchema(async (sql) => {
    const userId = await owner(sql)
    const pausedGroup = await makeGroup(sql, `Paused`, userId)
    const freeGroup = await makeGroup(sql, `Free`, userId)
    const actor = { userId, requestId: REQUEST }
    await setGroupPause(sql, pausedGroup, `evening`, null, actor, null, NOW)
    const expectedStop = groupPauseStop(`Paused`, `evening`, null)

    await sql`
      INSERT INTO engine_accounts (account, provider)
      VALUES ('cx-a', ${Provider.Codex}), ('cx-b', ${Provider.Codex})`
    await sql`INSERT INTO account_groups (account, group_id, updated_by) VALUES ('cx-a', ${pausedGroup}, ${userId}), ('cx-b', ${freeGroup}, ${userId})`
    await sql`INSERT INTO project_accounts (project, account, group_id, updated_by) VALUES ('shop', 'cx-a', ${pausedGroup}, ${userId}), ('other', 'cx-b', ${freeGroup}, ${userId})`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', false, ${NOW}), ('other', false, ${NOW})`
    await sql`
      INSERT INTO engine_account_holds (account, until, run_id, created_at)
      VALUES ('cx-a', ${after(4 * HOUR)}, ${uuidV7()}, ${NOW}),
             ('cx-b', ${after(4 * HOUR)}, ${uuidV7()}, ${NOW})`

    // Codex hold recheck skips cx-a in both `due` and `candidates`.
    const store = holdStore(sql)
    expect((await store.due(NOW)).map((row) => row.account)).toEqual([`cx-b`])
    expect((await store.candidates(NOW)).map((row) => row.account)).toEqual([`cx-b`])

    // Account call inside a run of the paused group refuses naming the group pause.
    const runId = uuidV7()
    await insertRun(sql, sampleRun(runId, `cx-a`))
    const files = accountHost({}).port
    expect(await refusedAccountCall(sql, files, { command: `codex`, runId }, NOW))
      .toBe(`codex: ${expectedStop}`)
    expect(await refusedAccountCall(sql, files, { command: `agy`, runId }, NOW))
      .toBe(`agy: ${expectedStop}`)
    expect(
      await refusedAccountCall(sql, files, { command: `claude-as`, argument: `cx-a`, runId }, NOW),
    ).toBe(`claude-as: ${expectedStop}`)

    // Moving cx-b into Paused pauses it; moving cx-a into Free unpauses it.
    expect(await readAccountGroupHold(sql, `cx-b`, NOW)).not.toBe(expectedStop)
    await sql`DELETE FROM project_accounts`
    await sql`UPDATE account_groups SET group_id = ${pausedGroup} WHERE account = 'cx-b'`
    await sql`UPDATE account_groups SET group_id = ${freeGroup} WHERE account = 'cx-a'`
    expect(await readAccountGroupHold(sql, `cx-b`, NOW)).toBe(expectedStop)
    expect(await readAccountGroupHold(sql, `cx-a`, NOW)).not.toBe(expectedStop)
  })
})
