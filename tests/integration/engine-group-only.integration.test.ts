import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  accountOutsideGroup,
  groupDeleted,
  groupLimitStop,
  limitHold,
  noAccount,
  noSignIn,
  pauseHold,
  Provider,
  RunMode,
} from "@domain/engine"
import { readEngineProject } from "@server/engine-overview/read-overview.ts"
import { holdStore, ownInputs, usageStore } from "@server/engine-queue/+lib.ts"
import { projectPlans } from "@server/engine-queue/plan.ts"
import { projectHold } from "@server/engine-queue/holds.ts"
import { readStartInputs } from "@server/engine-queue/own-settings.ts"
import { inputs } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { getRun, insertRun, runTarget, start, type StartInput } from "@server/engine-runs/+lib.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { setAccountPause } from "@server/engine-settings/account-pause.ts"
import { readProjectGroupHold } from "@server/engine-settings/groups.ts"
import { accountInGroup, engineGroup, inGroup, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * A project belongs to a group and may have no account of its own (docs/engine-providers.md,
 * "Group pools"): placing, holding, planning and reading usage go by the group alone.
 */

const { withSchema } = migratedSchema({ max: 4 })
const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const LATER = new Date(NOW.getTime() + 3_600_000)
const SHOP = new Set([`shop`])
const NAME = `Engine tests`

const INPUT: StartInput = {
  name: `sample`,
  mode: RunMode.Write,
  model: `haiku`,
  effort: `low`,
  cwd: `/home/u/sync/code/shop`,
  deadlineSec: 300,
  budgetMicros: 500_000,
  maxTurns: 3,
  allow: [],
  brief: `Reply with status done`,
  issue: `acme/shop#1`,
}

/** Offers `account` on the host, unless `signedIn` is false, and puts it in `group`. */
async function offer(
  sql: postgres.Sql,
  account: string,
  { provider = Provider.Claude, group, signedIn = true }: {
    provider?: Provider
    group?: string
    signedIn?: boolean
  } = {},
): Promise<void> {
  await accountInGroup(sql, account, group)
  if (signedIn) {
    await sql`INSERT INTO engine_accounts (account, provider) VALUES (${account}, ${provider})`
  }
}

const hold = (sql: postgres.Sql, account: string) =>
  sql`INSERT INTO engine_account_holds (account, until, run_id)
    VALUES (${account}, ${LATER}, ${uuidV7()})`

const pause = (sql: postgres.Sql, account: string) =>
  sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
    VALUES (${account}, 'rest', 1)`

/** Why nothing of `shop` starts now, as a pass and a dispatcher's room check read it. */
async function queueHold(sql: postgres.Sql): Promise<string | null> {
  const { inputs } = await readStartInputs(sql, NOW, [`shop`], SHOP)
  return projectHold(inputs, `shop`)
}

const place = (sql: postgres.Sql, over: Partial<StartInput> = {}) =>
  runTarget(sql, { ...INPUT, ...over }, NOW)

Deno.test(`a project of no group starts nothing and the queue says so`, () =>
  withSchema(async (sql) => {
    await offer(sql, `main`)
    expect(await place(sql)).toEqual({
      problem: noAccount(`shop`),
      unavailable: false,
      target: null,
    })
    expect(noAccount(`shop`)).toBe(`Project shop belongs to no group`)
    expect(await queueHold(sql)).toBe(`its project is stopped: ${noAccount(`shop`)}`)
  }))

Deno.test(`a project of a deleted group starts on none of its accounts`, () =>
  withSchema(async (sql) => {
    await offer(sql, `main`)
    await inGroup(sql, `shop`)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${await engineGroup(sql)}`
    expect(await place(sql)).toMatchObject({ problem: groupDeleted(NAME), unavailable: false })
    expect(await queueHold(sql)).toContain(NAME)
  }))

Deno.test(`a group with no account starts nothing and the queue says so`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    const reason = `Group ${NAME} has no account`
    expect(await place(sql)).toEqual({ problem: reason, unavailable: true, target: null })
    expect(await queueHold(sql)).toBe(`its account is held: ${reason}`)
  }))

Deno.test(`a group with no signed-in account names each missing sign-in`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `beta`, { signedIn: false })
    await offer(sql, `alpha`, { signedIn: false })
    const reason = `${noSignIn(`alpha`)}; ${noSignIn(`beta`)}`
    expect(await place(sql)).toMatchObject({
      problem: reason,
      unavailable: true,
      target: { account: `alpha` },
    })
    expect(await queueHold(sql)).toBe(`its account is held: ${reason}`)
  }))

Deno.test(`a group whose every account is held or paused names each hold and pause`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `alpha`)
    await offer(sql, `beta`)
    await hold(sql, `alpha`)
    await pause(sql, `beta`)
    const reason = `${limitHold(`alpha`, LATER.toISOString())}; ${pauseHold(`beta`, `rest`, null)}`
    expect(await place(sql)).toMatchObject({ problem: reason, unavailable: true })
    expect(await queueHold(sql)).toBe(`its account is held: ${reason}`)
  }))

for (const stored of [`held`, `paused`, `unsigned`, `none`] as const) {
  Deno.test(`write and lead runs take the free account when the stored one is ${stored}`, () =>
    withSchema(async (sql) => {
      await inGroup(sql, `shop`)
      await offer(sql, `alpha`, { signedIn: stored !== `unsigned` })
      await offer(sql, `beta`)
      if (stored === `held`) await hold(sql, `alpha`)
      if (stored === `paused`) await pause(sql, `alpha`)
      if (stored === `none`) await pause(sql, `alpha`)
      else await sql`UPDATE project_accounts SET account = 'alpha'`
      for (const mode of [RunMode.Write, RunMode.Lead]) {
        expect(await place(sql, { mode })).toMatchObject({
          problem: null,
          target: { account: `beta` },
        })
      }
      expect(await queueHold(sql)).toBeNull()
    }))
}

Deno.test(`reads need Claude while planning takes Antigravity and refuses Codex-only pools`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `codex`, { provider: Provider.Codex })
    await offer(sql, `agy`, { provider: Provider.Antigravity })
    const read = await place(sql, { mode: RunMode.Read })
    expect(read.problem).toMatch(/^no eligible account in the group pool for /)
    expect(read).toMatchObject({ unavailable: true, target: { account: `agy` } })
    expect(await place(sql, { mode: RunMode.Plan })).toMatchObject({
      problem: null,
      target: { account: `agy`, provider: Provider.Antigravity },
    })
    await hold(sql, `agy`)
    const plan = await place(sql, { mode: RunMode.Plan })
    expect(plan.problem).toMatch(/^no eligible account in the group pool for /)
    expect(plan).toMatchObject({ unavailable: true, target: { account: `agy` } })
  }))

Deno.test(`--account starts on a free member and is refused with a held or paused one's reason`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `alpha`)
    await offer(sql, `beta`)
    expect(await place(sql, { account: `beta` })).toMatchObject({
      problem: null,
      target: { account: `beta` },
    })
    await hold(sql, `beta`)
    expect(await place(sql, { account: `beta` })).toMatchObject({
      problem: limitHold(`beta`, LATER.toISOString()),
      unavailable: true,
      target: { account: `beta` },
    })
    await pause(sql, `beta`)
    expect(await place(sql, { account: `beta` })).toMatchObject({
      problem: pauseHold(`beta`, `rest`, null),
      unavailable: true,
    })
  }))

Deno.test(`--account of another group is refused`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `alpha`)
    await offer(sql, `outside`, { group: await otherGroup(sql) })
    expect(await place(sql, { account: `outside` })).toMatchObject({
      problem: accountOutsideGroup(`outside`),
      unavailable: false,
      target: { account: `outside` },
    })
  }))

Deno.test(`a resume is refused once its account is in another group`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `alpha`)
    await offer(sql, `beta`)
    const id = uuidV7()
    await insertRun(sql, { ...RUN, id, account: `beta` })
    expect(await place(sql, { resume: id })).toMatchObject({
      problem: null,
      target: { account: `beta` },
    })
    const other = await otherGroup(sql)
    await sql`UPDATE account_groups SET group_id = ${other} WHERE account = 'beta'`
    expect(await place(sql, { resume: id })).toMatchObject({
      problem: accountOutsideGroup(`beta`),
      unavailable: false,
    })
  }))

Deno.test(`an account that leaves the group before the run is recorded gets no run`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `alpha`)
    await offer(sql, `beta`)
    const other = await otherGroup(sql)
    const chosen: string[] = []
    const deps = fakeEngineDeps(sql, {
      async signIn(_provider, account) {
        chosen.push(account)
        if (chosen.length === 1) {
          await sql`UPDATE account_groups SET group_id = ${other} WHERE account = ${account}`
        }
        return { signIn: `fake-token` }
      },
    })
    const outcome = await start(deps, INPUT)
    if (!outcome.body.success) throw new Error(outcome.body.error)
    expect(chosen).toEqual([`alpha`, `beta`])
    const runs = await sql<{ id: string }[]>`SELECT id FROM runs`
    expect((await Promise.all(runs.map((run) => getRun(sql, run.id)))).map((run) => run!.account))
      .toEqual([`beta`])
  }))

Deno.test(`a project with no account is held at its group's daily limit, and its page says why`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', 'acme/shop')`
    const page = async () => (await readEngineProject(sql, NOW, `shop`))!.account
    expect(await page()).toMatchObject({
      name: null,
      signedIn: false,
      problem: `Group ${NAME} has no account`,
    })
    await offer(sql, `alpha`)
    expect((await page())!.problem).toBeNull()
    expect(await readProjectGroupHold(sql, `shop`, NOW)).toBeNull()
    await sql`UPDATE group_daily_limits SET usd = 0`
    expect(await readProjectGroupHold(sql, `shop`, NOW)).toBe(groupLimitStop(NAME, 0, 0))
    expect(await readProjectGroupHold(sql, `workspace`, NOW)).toBeNull()
  }))

Deno.test(`usage and Codex limits are read for every account of a group with a live project`, () =>
  withSchema(async (sql) => {
    await inGroup(sql, `shop`)
    await offer(sql, `claude`)
    await offer(sql, `codex`, { provider: Provider.Codex })
    await sql`UPDATE account_groups SET weight = 0`
    await offer(sql, `outside`, { group: await otherGroup(sql) })
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    const read = async () => ({
      claude: (await usageStore(sql).accounts()).map((row) => row.account),
      codex: (await holdStore(sql).due(NOW)).map((row) => row.account),
    })
    expect(await read()).toEqual({ claude: [`claude`], codex: [`codex`] })
    await sql`UPDATE queue_projects SET shadow = TRUE`
    expect(await read()).toEqual({ claude: [], codex: [] })
    await sql`UPDATE queue_projects SET shadow = FALSE`
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${await engineGroup(sql)}`
    expect(await read()).toEqual({ claude: [], codex: [] })
  }))

for (const groups of [1, 2]) {
  Deno.test(`a plan carries tooling issues of its own group only: ${groups} group(s)`, () =>
    withSchema(async (sql) => {
      await offer(sql, `alpha`)
      await offer(sql, `beta`, { group: groups === 1 ? undefined : await otherGroup(sql) })
      await sql`INSERT INTO projects_added (name, repo)
        VALUES ('shop', 'acme/shop'), ('dotfiles', 'acme/dotfiles')`
      await sql`INSERT INTO project_accounts (project, account, group_id, updated_by)
        SELECT CASE account WHEN 'alpha' THEN 'shop' ELSE 'dotfiles' END, account, group_id, 1
          FROM account_groups`
      const { repoGroups } = await ownInputs(sql, inputs({}), NOW, SHOP)
      const plans = projectPlans(
        [{ repo: `acme/shop`, issues: [], milestones: [] }],
        [{ repo: `acme/dotfiles`, issues: [issue(7, [`p1-critical`])] }],
        new Set(),
        new Map(),
        new Set(),
        repoGroups,
      )
      expect(plans[0].plan.map((c) => c.issue))
        .toEqual(groups === 1 ? [`acme/dotfiles#7`] : [])
    }))
}

Deno.test(`an account of a deleted group with no sign-in may still be paused`, () =>
  withSchema(async (sql) => {
    await offer(sql, `gone`, { signedIn: false })
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${await engineGroup(sql)}`
    const scope = { groups: new Set<string>(), unassigned: true }
    const actor = { userId: 1, requestId: uuidV7() }
    const set = await setAccountPause(sql, `gone`, `rest`, null, actor, null, NOW, scope)
    expect(set.outcome).toBe(`set`)
  }))
