import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { CEILING_SET_EVENT } from "@domain/engine"
import { main, NO_BUDGET, sqlSettingsStore } from "@server/engine-settings/+lib.ts"
import { checkRules, usageStore } from "@server/engine-queue/+lib.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * `deno task engine:settings` (docs/homelab-engine-jobs.md, "Read and change the settings") on a
 * real Postgres with every migration applied: the read runs every reader, a set acts as the oldest
 * live administrator and writes the audit row the Limits page writes, and a refused set writes
 * nothing. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it
 * fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-27T20:00:00.000Z`)

/** Runs `body` on a reset schema with every migration applied. */
const { withSchema } = migratedSchema({ max: 4 })

/** An account of `role`, as the users table holds it. */
async function account(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Owner', ${role} FROM auth_user RETURNING id`
  return Number(id)
}

/** GitHub knowing every repository by one id, as it does two names of a renamed one. */
const github = {
  repoIdentity: () => Promise.resolve({ id: 965065702, name: `acme/new-name` }),
}

const run = (sql: postgres.Sql, line: string) =>
  main(line ? line.split(` `) : [], { store: sqlSettingsStore(sql), github, now: () => NOW })

Deno.test(`engine:settings reads every setting and sets the ceiling as the oldest live administrator`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.OPERATOR)
    const blocked = await account(sql, UserRole.ADMIN)
    await sql`UPDATE users SET blocked_at = now() WHERE id = ${blocked}`
    const owner = await account(sql, UserRole.ADMIN)
    await account(sql, UserRole.ADMIN)

    const read = await run(sql, ``)
    expect(read.code).toBe(0)
    const output = (read.body as { output: { ceiling: number } }).output
    expect(read.body).toMatchObject({
      success: true,
      output: { pause: { reason: null, until: null }, usage: [], projects: [] },
    })

    const set = await run(sql, `set ceiling ${output.ceiling + 3}`)
    expect(set).toMatchObject({ code: 0, body: { success: true } })
    expect(
      await sql`
        SELECT event_kind, actor_user_id, request_id, entity_type, details FROM audit_events`,
    ).toEqual([{
      event_kind: CEILING_SET_EVENT,
      actor_user_id: owner,
      request_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/),
      entity_type: `engine`,
      details: { old: output.ceiling, new: output.ceiling + 3 },
    }])

    const bad = await run(sql, `set ceiling lots`)
    expect(bad).toMatchObject({ code: 1, body: { code: `CEILING_INVALID` } })
    const budget = await run(sql, `set budget 10`)
    expect(budget).toMatchObject({ code: 1, body: { success: false, error: NO_BUDGET } })
    expect((await sql`SELECT count(*)::int AS n FROM audit_events`)[0].n).toBe(1)
  })
})

Deno.test(`engine:settings sets nothing when no live administrator exists`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.OPERATOR)
    const outcome = await run(sql, `set ceiling 2`)
    expect(outcome.code).toBe(1)
    expect((await sql`SELECT count(*)::int AS n FROM audit_events`)[0].n).toBe(0)
  })
})

/** The output of a command that succeeded. */
const output = <T>(outcome: Awaited<ReturnType<typeof run>>): T => {
  expect(outcome).toMatchObject({ code: 0, body: { success: true } })
  return (outcome.body as { output: T }).output
}

const count = async (sql: postgres.Sql, kind: string) =>
  (await sql`SELECT count(*)::int AS n FROM audit_events WHERE event_kind = ${kind}`)[0].n

Deno.test(`engine:settings group create makes a group the owner owns once, and the read lists it`, async () => {
  await withSchema(async (sql) => {
    const owner = await account(sql, UserRole.ADMIN)
    const made = output<{ outcome: string; group: { id: string } }>(
      await run(sql, `group create NeatSoft`),
    )
    expect(made.outcome).toBe(`created`)
    const again = output<{ outcome: string; group: { id: string } }>(
      await run(sql, `group create NeatSoft`),
    )
    expect(again).toEqual({ outcome: `exists`, group: { id: made.group.id, name: `NeatSoft` } })
    expect(await sql`SELECT id, owner_user_id FROM groups WHERE deleted_at IS NULL`).toEqual([
      { id: made.group.id, owner_user_id: owner },
    ])
    expect(await sql`SELECT user_id, role FROM group_members`).toEqual([{
      user_id: owner,
      role: 4,
    }])
    expect(await count(sql, `group.created`)).toBe(1)
    const read = output<{ groups: unknown[] }>(await run(sql, ``))
    expect(read.groups).toEqual([{
      id: made.group.id,
      name: `NeatSoft`,
      accounts: [],
      projects: [],
      limitUsd: 0,
      todayUsd: 0,
      pause: null,
    }])
  })
})

Deno.test(`engine:settings group move-account moves only the account and leaves projects in their own group`, async () => {
  await withSchema(async (sql) => {
    const owner = await account(sql, UserRole.ADMIN)
    const personal = output<{ group: { id: string } }>(await run(sql, `group create Personal`))
      .group.id
    const neatsoft = output<{ group: { id: string } }>(await run(sql, `group create NeatSoft`))
      .group.id
    await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft'), ('personal')`
    await sql`
      INSERT INTO account_groups (account, group_id, updated_by)
      VALUES ('neatsoft', ${personal}, ${owner}), ('personal', ${personal}, ${owner})`
    await sql`
      INSERT INTO project_accounts (project, account, group_id, updated_by) VALUES
        ('shop', 'neatsoft', ${personal}, ${owner}),
        ('ringmaster', 'neatsoft', ${personal}, ${owner}),
        ('seed', 'personal', ${personal}, ${owner})`
    await sql`
      INSERT INTO projects_added (name, repo) VALUES
        ('shop', 'acme/shop'), ('ringmaster', 'acme/ringmaster'), ('seed', 'acme/seed')`
    await sql`
      INSERT INTO queue_projects (project, shadow, updated_at) VALUES
        ('shop', false, now()), ('ringmaster', false, now()), ('seed', false, now())`

    const moved = output<{ outcome: string; change: unknown }>(
      await run(sql, `group move-account neatsoft NeatSoft`),
    )
    expect(moved).toEqual({
      outcome: `set`,
      change: {
        account: `neatsoft`,
        group: neatsoft,
        previous: personal,
      },
    })
    // Moving the account leaves its previously linked projects in their original group.
    expect(await sql`SELECT project, account, group_id FROM project_accounts ORDER BY project`)
      .toEqual([
        { project: `ringmaster`, account: `neatsoft`, group_id: personal },
        { project: `seed`, account: `personal`, group_id: personal },
        { project: `shop`, account: `neatsoft`, group_id: personal },
      ])
    expect([await count(sql, `account.group_set`), await count(sql, `project.group_set`)])
      .toEqual([1, 0])

    const again = output<{ outcome: string }>(
      await run(sql, `group move-account neatsoft NeatSoft`),
    )
    expect(again.outcome).toBe(`unchanged`)
    expect([await count(sql, `account.group_set`), await count(sql, `project.group_set`)])
      .toEqual([1, 0])

    const empty = output<{ group: { id: string } }>(await run(sql, `group create Sandbox`))
      .group.id
    // Move a project independently to an empty live group (no account required).
    const movedProject = output<{ outcome: string; change: unknown }>(
      await run(sql, `group move-project shop Sandbox`),
    )
    expect(movedProject).toEqual({
      outcome: `set`,
      change: { name: `shop`, group: empty, previous: personal },
    })
    expect([await count(sql, `account.group_set`), await count(sql, `project.group_set`)])
      .toEqual([1, 1])

    const read = output<{ groups: { name: string; accounts: string[]; projects: string[] }[] }>(
      await run(sql, ``),
    )
    expect(read.groups.map(({ name, accounts, projects }) => [name, accounts, projects])).toEqual([
      [`NeatSoft`, [`neatsoft`], []],
      [`Personal`, [`personal`], [`ringmaster`, `seed`]],
      [`Sandbox`, [], [`shop`]],
    ])

    const refused = await run(sql, `set account personal --project shop`)
    expect(refused.code).toBe(1)
    expect((refused.body as { error: string }).error).toContain(`unknown setting "account"`)

    const unknown = await run(sql, `group move-account nobody NeatSoft`)
    expect(unknown.code).toBe(1)
    expect(await count(sql, `account.group_set`)).toBe(1)
  })
})

Deno.test(`engine:settings set group-limit sets a group's daily limit once and the read shows it`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    const id = output<{ group: { id: string } }>(await run(sql, `group create Client`)).group.id
    output(await run(sql, `set group-limit 200 --group Client`))
    output(await run(sql, `set group-limit 200 --group Client`))
    expect(await sql`SELECT group_id, usd FROM group_daily_limits`).toEqual([
      { group_id: id, usd: 200 },
    ])
    expect(await count(sql, `group.limit_set`)).toBe(1)
    const read = output<{ groups: { limitUsd: number }[] }>(await run(sql, ``))
    expect(read.groups.map((group) => group.limitUsd)).toEqual([200])
  })
})

Deno.test(`engine:settings set command stores an account's command once, the read and the usage read show it, and off clears it`, async () => {
  await withSchema(async (sql) => {
    const owner = await account(sql, UserRole.ADMIN)
    const id = output<{ group: { id: string } }>(await run(sql, `group create Personal`)).group.id
    await sql`
      INSERT INTO engine_accounts (account, provider) VALUES ('neatsoft', 1), ('personal', 1),
        ('codex', 2)`
    await sql`
      INSERT INTO account_groups (account, group_id, updated_by) VALUES
        ('neatsoft', ${id}, ${owner}), ('personal', ${id}, ${owner}), ('codex', ${id}, ${owner})`
    await sql`
      INSERT INTO project_accounts (project, account, group_id, updated_by) VALUES
        ('shop', 'neatsoft', ${id}, ${owner}), ('seed', 'personal', ${id}, ${owner}),
        ('site', 'codex', ${id}, ${owner}), ('idle', 'personal', ${id}, ${owner})`
    await sql`
      INSERT INTO queue_projects (project, shadow, updated_at) VALUES
        ('shop', false, now()), ('seed', false, now()), ('site', false, now()),
        ('idle', true, now())`

    output(await run(sql, `set command claude-as personal --account personal`))
    output(await run(sql, `set command claude-as personal --account personal`))
    expect(await count(sql, `account.command_set`)).toBe(1)
    const read = output<{ commands: unknown }>(await run(sql, ``))
    expect(read.commands).toEqual([{ account: `personal`, command: `claude-as personal` }])
    // Only the Claude accounts of live projects, each with its command split into words.
    expect(await usageStore(sql).accounts()).toEqual([
      { account: `neatsoft`, command: null },
      { account: `personal`, command: [`claude-as`, `personal`] },
    ])

    const refused = await run(sql, `set command claude-as codex --account codex`)
    expect(refused).toMatchObject({ code: 1, body: { success: false } })
    expect((refused.body as { error: string }).error).toContain(`only for Claude Code accounts`)
    expect(await sql`SELECT account FROM account_commands`).toEqual([
      { account: `personal` },
    ])

    output(await run(sql, `set command off --account personal`))
    expect(await sql`SELECT account FROM account_commands`).toEqual([])
    expect(await count(sql, `account.command_set`)).toBe(2)
  })
})

Deno.test(`engine:settings set account-pause pauses one account, the read lists only pauses in force, and off resumes it`, async () => {
  await withSchema(async (sql) => {
    const owner = await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO engine_accounts (account) VALUES ('work'), ('personal')`
    await sql`
      INSERT INTO engine_account_pauses (account, reason, until, updated_by)
      VALUES ('personal', 'ended', ${NOW}, ${owner})`
    const line = `set account-pause saving quota --account work --until 2026-11-28T08:00:00Z`
    const change = output(await run(sql, line))
    output(await run(sql, line))
    const until = `2026-11-28T08:00:00.000Z`
    expect(change).toEqual({ reason: `saving quota`, previous: null, until })
    expect(await count(sql, `account.pause_set`)).toBe(1)
    const pauses = async () => output<{ accountPauses: unknown }>(await run(sql, ``)).accountPauses
    expect(await pauses()).toEqual([{ account: `work`, reason: `saving quota`, until }])

    output(await run(sql, `set account-pause off --account work`))
    expect(await pauses()).toEqual([])
    expect(await count(sql, `account.pause_set`)).toBe(2)
  })
})

Deno.test(`engine:settings set group-pause pauses one group, the read lists only pauses in force, and off resumes it`, async () => {
  await withSchema(async (sql) => {
    const owner = await account(sql, UserRole.ADMIN)
    const alpha = uuidV7()
    const beta = uuidV7()
    await sql`INSERT INTO groups (id, name, owner_user_id) VALUES (${alpha}, 'Alpha', ${owner}), (${beta}, 'Beta', ${owner})`
    await sql`
      INSERT INTO engine_group_pauses (group_id, reason, until, updated_by)
      VALUES (${beta}, 'ended', ${NOW}, ${owner})`
    const line = `set group-pause evening break --group Alpha --until 2026-11-28T08:00:00Z`
    const change = output(await run(sql, line))
    output(await run(sql, line))
    const until = `2026-11-28T08:00:00.000Z`
    expect(change).toEqual({ reason: `evening break`, previous: null, until })
    expect(await count(sql, `group.pause_set`)).toBe(1)
    const groups = async () =>
      output<{ groups: { id: string; pause: unknown }[] }>(await run(sql, ``)).groups
    expect((await groups()).find((g) => g.id === alpha)?.pause).toEqual({
      reason: `evening break`,
      until,
    })
    expect((await groups()).find((g) => g.id === beta)?.pause).toBe(null)

    output(await run(sql, `set group-pause off --group Alpha`))
    expect((await groups()).find((g) => g.id === alpha)?.pause).toBe(null)
    expect(await count(sql, `group.pause_set`)).toBe(2)
  })
})

Deno.test(`engine:settings set review writes one row and one audit row, the read shows it, and off deletes it`, async () => {
  await withSchema(async (sql) => {
    const owner = await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('seed', 'spy4x/seed')`
    const reviewed = async () =>
      output<{ projects: { name: string; review: boolean }[] }>(await run(sql, ``)).projects
        .map(({ name, review }) => ({ name, review }))

    output(await run(sql, `set review on --project seed`))
    output(await run(sql, `set review on --project seed`))
    expect(await sql`SELECT project, updated_by FROM project_reviews`).toEqual([
      { project: `seed`, updated_by: owner },
    ])
    expect(
      await sql`
        SELECT actor_user_id, details FROM audit_events WHERE event_kind = 'project.review_set'`,
    ).toEqual([{ actor_user_id: owner, details: { project: `seed`, old: false, new: true } }])
    expect(await reviewed()).toEqual([{ name: `seed`, review: true }])

    output(await run(sql, `set review off --project seed`))
    expect(await sql`SELECT project FROM project_reviews`).toEqual([])
    expect(await reviewed()).toEqual([{ name: `seed`, review: false }])
  })
})

Deno.test(`a renamed project refuses a stale CLI write even without a live twin online`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('old', 'acme/old'), ('new', 'acme/new')`
    await sql`INSERT INTO queue_projects (project, shadow, repo_id, updated_at)
      VALUES ('new', false, 11, now()), ('old', true, 11, now())`
    expect((await run(sql, `set live on --project old`)).code).toBe(1)
    expect(await sql`SELECT project FROM queue_projects WHERE NOT shadow`).toEqual([{
      project: `new`,
    }])
    expect(await sql`SELECT event_kind FROM audit_events`).toEqual([])
  })
})

Deno.test(`engine:settings refuses a setting on another name of a live project until that project is shadow`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    await sql`
      INSERT INTO projects_added (name, repo)
      VALUES ('old-name', 'acme/old-name'), ('new-name', 'acme/new-name'), ('third', 'acme/third')`
    await sql`
      INSERT INTO queue_projects (project, shadow, repo_id, updated_at)
      VALUES ('old-name', false, 965065702, now()), ('third', false, 1, now())`
    const rows = () => sql`SELECT project FROM queue_projects ORDER BY project`

    expect(await run(sql, `set checks test --project new-name`)).toEqual({
      code: 1,
      body: {
        success: false,
        error: `acme/new-name runs as "old-name"; use --project old-name; nothing was saved`,
      },
    })
    expect(await rows()).toEqual([{ project: `old-name` }, { project: `third` }])
    expect(await sql`SELECT event_kind FROM audit_events`).toEqual([])

    output(await run(sql, `set checks test --project old-name`))
    output(await run(sql, `set live off --project old-name`))
    output(await run(sql, `set checks test --project new-name`))
    expect(await rows()).toEqual(
      [{ project: `new-name` }, { project: `old-name` }, { project: `third` }],
    )
  })
})

Deno.test(`manual-only survives edits and leaves other projects and merge settings alone`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('one', 'acme/one'), ('two', 'acme/two')`
    output(await run(sql, `set merge-on-green on --project two`))
    output(await run(sql, `set manual-only on --project one`))
    output(await run(sql, `set merge-all on --project one`))
    output(await run(sql, `set merge-on-green on --project one`))
    const rules = await checkRules(sql)
    expect(rules.get(`one`)).toMatchObject({ manualOnly: true, merging: true, mergeAll: true })
    expect(rules.get(`two`)?.manualOnly).toBeUndefined()
    const read = output<{ projects: { name: string; checks: unknown }[] }>(await run(sql, ``))
    expect(read.projects.find((p) => p.name === `one`)?.checks).toMatchObject({ manualOnly: true })
    output(await run(sql, `set manual-only off --project one`))
    expect((await checkRules(sql)).get(`one`)).toEqual({
      required: [],
      withoutCi: false,
      merging: true,
      mergeAll: true,
    })
  })
})

Deno.test(`reserve-files is off by default and survives other edits until switched off`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('one', 'acme/one'), ('two', 'acme/two')`
    output(await run(sql, `set merge-on-green on --project two`))
    expect((await checkRules(sql)).get(`two`)?.reserveFiles).toBeUndefined()
    output(await run(sql, `set reserve-files on --project one`))
    output(await run(sql, `set merge-on-green on --project one`))
    expect((await checkRules(sql)).get(`one`)).toMatchObject({ reserveFiles: true, merging: true })
    expect((await checkRules(sql)).get(`two`)?.reserveFiles).toBeUndefined()
    const read = output<{ projects: { name: string; checks: unknown }[] }>(await run(sql, ``))
    expect(read.projects.find((p) => p.name === `one`)?.checks).toMatchObject({
      reserveFiles: true,
    })
    output(await run(sql, `set reserve-files off --project one`))
    expect((await checkRules(sql)).get(`one`)).toEqual({
      required: [],
      withoutCi: false,
      merging: true,
    })
  })
})

Deno.test(`#2571 merge-all is off by default and survives other settings until switched off`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('one', 'acme/one'), ('two', 'acme/two')`
    output(await run(sql, `set merge-on-green on --project one`))
    output(await run(sql, `set merge-on-green on --project two`))
    const enabled = async (project: string) =>
      (await checkRules(sql)).get(project)?.mergeAll ?? false
    expect(await enabled(`one`)).toBe(false)
    output(await run(sql, `set merge-all on --project one`))
    output(await run(sql, `set checks test --project one`))
    expect(await enabled(`one`)).toBe(true)
    expect(await enabled(`two`)).toBe(false)
    output(await run(sql, `set merge-all off --project one`))
    expect(await enabled(`one`)).toBe(false)
    expect((await checkRules(sql)).get(`one`)).toMatchObject({ required: [`test`], merging: true })
  })
})

Deno.test(`#3271 approval-checks survives other edits until it is cleared`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('one', 'acme/one')`
    const stored = async () => (await checkRules(sql)).get(`one`)
    output(await run(sql, `set approval-checks change-approval,change-approval --project one`))
    expect(await stored()).toMatchObject({ approvals: [`change-approval`] })
    output(await run(sql, `set approval-checks legal --project one`))
    output(await run(sql, `set merge-on-green on --project one`))
    const rule = { required: [], withoutCi: false, merging: true }
    expect(await stored()).toEqual({ ...rule, approvals: [`legal`] })
    output(await run(sql, `set approval-checks off --project one`))
    expect(await stored()).toEqual(rule)
  })
})

Deno.test(`trunk-check defaults unset, survives other edits, deduplicates audit rows, and clears on off`, async () => {
  await withSchema(async (sql) => {
    await account(sql, UserRole.ADMIN)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('one', 'acme/one')`
    const stored = async () => (await checkRules(sql)).get(`one`)
    const audits = async () => {
      const [row] = await sql<{ count: string }[]>`
        SELECT count(*)::text AS count FROM audit_events WHERE event_kind = 'project.checks_set'`
      return Number(row.count)
    }
    const readChecks = async () => {
      const read = output<{ projects: { name: string; checks: Record<string, unknown> }[] }>(
        await run(sql, ``),
      )
      return read.projects.find((p) => p.name === `one`)?.checks
    }

    // Off by default; setting off while unset writes no audit row.
    expect(await readChecks()).toEqual({ required: [], withoutCi: false, merging: false })
    output(await run(sql, `set trunk-check off --project one`))
    expect(await audits()).toBe(0)

    output(await run(sql, `set trunk-check trunk:check --project one`))
    expect(await stored()).toMatchObject({ trunkCheck: `trunk:check` })
    expect(await readChecks()).toMatchObject({ trunkCheck: `trunk:check` })
    expect(await audits()).toBe(1)

    // Repeat same value writes no extra audit row.
    output(await run(sql, `set trunk-check trunk:check --project one`))
    expect(await audits()).toBe(1)

    // Other edits preserve trunk_check.
    output(await run(sql, `set merge-on-green on --project one`))
    output(await run(sql, `set checks ci --project one`))
    expect(await stored()).toEqual({
      required: [`ci`],
      withoutCi: false,
      merging: true,
      trunkCheck: `trunk:check`,
    })
    expect(await readChecks()).toEqual({
      required: [`ci`],
      withoutCi: false,
      merging: true,
      trunkCheck: `trunk:check`,
    })

    // Clearing with OFF omits trunkCheck from both readers; repeating off writes no extra audit row.
    const beforeClear = await audits()
    output(await run(sql, `set trunk-check OFF --project one`))
    expect(await audits()).toBe(beforeClear + 1)
    expect(await stored()).toEqual({ required: [`ci`], withoutCi: false, merging: true })
    expect(await readChecks()).toEqual({ required: [`ci`], withoutCi: false, merging: true })
    output(await run(sql, `set trunk-check off --project one`))
    expect(await audits()).toBe(beforeClear + 1)
  })
})
