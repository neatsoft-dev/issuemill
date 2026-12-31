import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { limitHold, Provider, RunMode } from "@domain/engine"
import { holdStore } from "@server/engine-queue/+lib.ts"
import {
  type AccountFilesPort,
  type EngineDeps,
  githubText,
  insertRun,
  recordCodexRefusal,
  refusedAccountCall,
  rememberLeadRefusals,
  start,
  type StartInput,
} from "@server/engine-runs/+lib.ts"
import { accountHost } from "@server/engine-runs/testing/account-host.ts"
import { doneSession, refusedSession, rollout } from "@server/engine-runs/testing/codex-session.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { type FakeFiles, fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { accountInGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Remembering the usage limit a run's own `codex` call met (docs/engine-runs.md, "A refusal at the
 * usage limit") on a real Postgres with every migration applied, over fake session files. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are
 * missing rather than skipping.
 */

const HOME = `/home/owner`
const BARE = `${HOME}/.codex`
const own = (account: string) => `${HOME}/.config/codex-${account}`

const NOW = new Date(2026, 11, 26, 6, 0)
const MINUTE = 60_000
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE)
const RESET = new Date(2026, 11, 27, 4, 59)
const DATED = `at Dec 27th, 2026 4:59 AM.`

const RUN_ID = uuidV7()

const { withSchema, withFreshSchema } = migratedSchema({
  max: 2,
  seed: async (sql) => {
    await onAccount(sql, `seed`, `personal`)
  },
})

/** The session files of a Codex home `dir` whose newest turn `refused` at `when`. */
const refused = (dir: string, again = DATED, when = at(-10)) => ({
  [rollout(dir, `2026/12/26`, `05-50-00`)]: refusedSession(when, again),
})

/** Adds `account`, signed in to `provider`, to the engine's group, or to `group`. */
async function account(
  sql: postgres.Sql,
  name: string,
  provider = Provider.Codex,
  group?: string,
) {
  await sql`INSERT INTO engine_accounts (account, provider) VALUES (${name}, ${provider})`
  await accountInGroup(sql, name, group)
}

/** The running lead on `personal` whose calls the tests make. */
const lead = (sql: postgres.Sql) =>
  insertRun(sql, { ...RUN, id: RUN_ID, mode: RunMode.Lead, account: `personal` })

const holds = async (sql: postgres.Sql) => [
  ...await sql<{ account: string; until: Date; runId: string }[]>`
    SELECT account, until, run_id AS "runId" FROM engine_account_holds ORDER BY account`,
]

const record = (
  sql: postgres.Sql,
  files: Record<string, string>,
  now = NOW,
  host = accountHost(files),
) => recordCodexRefusal(sql, host.port, own(`one`), `one`, RUN_ID, now)

Deno.test(`a refused session holds its account until the reset it names`, async () => {
  await withSchema(async (sql) => {
    await record(sql, refused(own(`one`)))
    expect(await holds(sql)).toEqual([{ account: `one`, until: RESET, runId: RUN_ID }])
  })
})

const boundary = new Date(RESET.getTime() + 2 * MINUTE)
const laterReset = new Date(boundary.getTime() + 1)

for (const refill of [`weekly-only`, `both windows`]) {
  Deno.test(`a refused session cannot restore a hold lifted after an early refill (${refill})`, async () => {
    await withSchema(async (sql) => {
      const files = refused(own(`one`))
      await account(sql, `one`)
      await record(sql, files)
      const [{ createdAt }] = await sql<{ createdAt: Date }[]>`
        SELECT created_at AS "createdAt" FROM engine_account_holds WHERE account = 'one'`
      const hold = { account: `one`, subscription: `one`, until: RESET, runId: RUN_ID, createdAt }
      await sql`
        INSERT INTO engine_usage (account, session, weekly, session_resets_at, read_at)
        VALUES ('one', 100, 100, ${RESET}, ${at(-10)})`
      const reading = {
        session: refill === `weekly-only` ? null : { percent: 10, resetsAt: laterReset },
        weekly: { percent: 99, resetsAt: laterReset },
      }
      expect(await holdStore(sql).lift(hold, reading, at(-9))).toBe(true)
      await record(sql, files)
      expect(await holds(sql)).toEqual([])
    })
  })
}

const earlierBoundary = new Date(RESET.getTime() - 2 * MINUTE)
const sessionResets = [
  [`matches`, RESET, true],
  [`is two minutes earlier`, earlierBoundary, true],
  [`is two minutes later`, boundary, true],
  [`is more than two minutes earlier`, new Date(earlierBoundary.getTime() - 1), false],
  [`is more than two minutes later`, laterReset, false],
  [`is absent`, null, false],
] as const

for (const [when, sessionReset, held] of sessionResets) {
  const action = held ? `holds` : `is ignored`
  Deno.test(`a refused session ${action} when the session reset ${when}`, async () => {
    await withSchema(async (sql) => {
      await sql`
        INSERT INTO engine_usage
          (account, session, weekly, session_resets_at, weekly_resets_at, read_at, weekly_read_at)
        VALUES ('one', 100, 40, ${sessionReset}, ${at(7 * 24 * 60)}, ${NOW}, ${NOW})`
      await record(sql, refused(own(`one`)))
      expect(await holds(sql)).toEqual(
        held ? [{ account: `one`, until: RESET, runId: RUN_ID }] : [],
      )
    })
  })
}

const readings = [
  [`another account refilled`, `two`, NOW, 99, laterReset],
  [`the reading predates the refusal`, `one`, at(-11), 99, laterReset],
  [`the reading coincides with the refusal`, `one`, at(-10), 99, laterReset],
  [`only the session is newer`, `one`, at(-11), 99, laterReset, NOW],
  [`the weekly reading time is unknown`, `one`, null, 99, laterReset, NOW],
  [`the week is full`, `one`, NOW, 100, laterReset],
  [`the weekly reset is unknown`, `one`, NOW, 99, null],
  [`the weekly reset is earlier`, `one`, NOW, 99, at(60)],
  [`the weekly reset matches`, `one`, NOW, 99, RESET],
  [`the weekly reset is two minutes later`, `one`, NOW, 99, boundary],
] as const

for (const [why, name, weeklyReadAt, weekly, reset, readAt = weeklyReadAt] of readings) {
  Deno.test(`a refused session still holds when ${why}`, async () => {
    await withSchema(async (sql) => {
      await sql`
        INSERT INTO engine_usage (account, session, weekly, weekly_resets_at, read_at, weekly_read_at)
        VALUES (${name}, 10, ${weekly}, ${reset}, ${readAt}, ${weeklyReadAt})`
      await record(sql, refused(own(`one`)))
      expect(await holds(sql)).toEqual([{ account: `one`, until: RESET, runId: RUN_ID }])
    })
  })
}

Deno.test(`a refused session holds until a reset later the same day`, async () => {
  await withSchema(async (sql) => {
    await record(sql, refused(own(`one`), `at 11:30 AM.`))
    expect((await holds(sql))[0].until).toEqual(new Date(2026, 11, 26, 11, 30))
  })
})

Deno.test(`a reset already past holds nothing`, async () => {
  await withSchema(async (sql) => {
    await record(sql, refused(own(`one`), `at 5:55 AM.`))
    expect(await holds(sql)).toEqual([])
  })
})

Deno.test(`a refusal naming no reset holds for an hour from the refusal, never renewing`, async () => {
  await withSchema(async (sql) => {
    // A reading's own resets, which another run may save at any time, change nothing.
    await sql`
      INSERT INTO engine_usage
        (account, session, weekly, session_resets_at, weekly_resets_at, read_at, weekly_read_at)
      VALUES ('one', 10, 10, ${at(300)}, ${laterReset}, ${NOW}, ${NOW})`
    const files = refused(own(`one`), `later.`)
    const end = { account: `one`, until: at(50), runId: RUN_ID }
    await record(sql, files)
    expect(await holds(sql)).toEqual([end])
    await record(sql, files, at(20))
    expect(await holds(sql)).toEqual([end])
    for (const later of [at(50), at(51), at(600)]) await record(sql, files, later)
    expect(await holds(sql)).toEqual([end])
  })
})

Deno.test(`a refusal naming no reset, older than an hour, holds nothing`, async () => {
  await withSchema(async (sql) => {
    // With a weekly reset ahead, a hold written from an old refusal would last for days.
    await sql`
      INSERT INTO engine_usage (account, session, weekly, weekly_resets_at, read_at)
      VALUES ('one', 10, 100, ${at(5000)}, ${NOW})`
    await record(sql, refused(own(`one`), `later.`, at(-61)))
    expect(await holds(sql)).toEqual([])
  })
})

Deno.test(`while a limit holds the account no session file is read`, async () => {
  await withSchema(async (sql) => {
    await sql`
      INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('one', ${at(5)}, ${uuidV7()})`
    const before = await holds(sql)
    const host = accountHost(refused(own(`one`)))
    await record(sql, {}, NOW, host)
    expect(host.reads).toEqual([])
    expect(await holds(sql)).toEqual(before)
  })
})

Deno.test(`a hold for failed leads or for a sign-in does not stop the reading`, async () => {
  for (const [wait, signIn] of [[900_000, false], [null, true]] as const) {
    await withSchema(async (sql) => {
      await sql`
        INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms, sign_in)
        VALUES ('one', ${at(5)}, ${uuidV7()}, ${wait}, ${signIn})`
      await record(sql, refused(own(`one`)))
      expect(
        await sql`SELECT until, failures_wait_ms, sign_in FROM engine_account_holds`,
      ).toEqual([{ until: RESET, failures_wait_ms: null, sign_in: false }])
    })
  }
})

/** One `codex` call of the lead, with `codexHome` as its `CODEX_HOME`, over `files`. */
async function call(
  sql: postgres.Sql,
  files: Record<string, string>,
  codexHome?: string,
  command = `codex`,
  home: string | undefined = HOME,
) {
  const host = accountHost(files)
  const asked = { command, codexHome, home, runId: RUN_ID }
  return {
    reads: host.reads,
    refusal: await refusedAccountCall(sql, host.port, asked, NOW),
    holds: (await holds(sql)).map((hold) => hold.account),
  }
}

Deno.test(`the call after a refused one is refused with the hold's words`, async () => {
  for (const [dir, codexHome] of [[own(`one`), own(`one`)], [BARE, undefined], [BARE, ``]]) {
    await withSchema(async (sql) => {
      await account(sql, `one`)
      await lead(sql)
      const result = await call(sql, refused(dir!), codexHome)
      expect(result.refusal).toBe(`codex: ${limitHold(`one`, RESET.toISOString())}`)
      expect(await holds(sql)).toEqual([{ account: `one`, until: RESET, runId: RUN_ID }])
    })
  }
})

Deno.test(`a foreign Codex folder is refused before any session read or hold`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `abroad`, Provider.Codex, await otherGroup(sql))
    await lead(sql)
    const dir = own(`abroad`)
    const result = await call(sql, refused(dir), `${dir}/`)
    expect(result.reads).toEqual([])
    expect(result.holds).toEqual([])
    expect(result.refusal).toBe(
      `codex: abroad is outside this run's group. Allowed accounts: personal`,
    )
  })
})

Deno.test(`an unreadable group refuses a named call before reading sessions`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    await lead(sql)
    await sql`ALTER TABLE account_groups RENAME TO groups_aside`
    try {
      const dir = own(`one`)
      const result = await call(sql, refused(dir), dir)
      expect(result.reads).toEqual([])
      expect(result.refusal).toBe(`codex: cannot tell whether the account is paused`)
    } finally {
      await sql`ALTER TABLE groups_aside RENAME TO account_groups`
    }
  })
})

Deno.test(`a call naming its account's folder records for that account among several`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    await account(sql, `two`)
    await lead(sql)
    const files = { ...refused(own(`one`)), ...refused(own(`two`)), ...refused(BARE) }
    expect((await call(sql, files, `${own(`two`)}/`)).holds).toEqual([`two`])
  })
})

Deno.test(`a bare call is recorded only for a group with exactly one Codex account`, async () => {
  for (const names of [[`one`, `two`], []]) {
    await withSchema(async (sql) => {
      await account(sql, `claude`, Provider.Claude)
      for (const name of names) await account(sql, name)
      await lead(sql)
      const result = await call(sql, refused(BARE))
      expect({ reads: result.reads, holds: result.holds }).toEqual({ reads: [], holds: [] })
    })
  }
  await withSchema(async (sql) => {
    await account(sql, `claude`, Provider.Claude)
    await account(sql, `one`)
    await account(sql, `abroad`, Provider.Codex, await otherGroup(sql))
    await lead(sql)
    expect((await call(sql, refused(BARE))).holds).toEqual([`one`])
  })
})

Deno.test(`a foreign CODEX_HOME, no HOME, agy and claude-as read nothing`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    await lead(sql)
    const files = { ...refused(BARE), ...refused(own(`one`)), ...refused(`/elsewhere`) }
    for (
      const result of [
        await call(sql, files, `/elsewhere`),
        await call(sql, files, `${HOME}/.config/codex-../x`),
        await call(sql, files, own(`one`), `codex`, ``),
        await call(sql, files, undefined, `agy`),
        await call(sql, files, undefined, `claude-as`),
      ]
    ) expect(result.reads).toEqual([])
    expect(await holds(sql)).toEqual([])
  })
})

/** A host whose session folders are denied. */
const denied: AccountFilesPort = {
  ...accountHost({}).port,
  list: (path) =>
    path.includes(`/sessions`) ? Promise.reject(new Error(`denied`)) : Promise.resolve([]),
}

Deno.test(`a call whose session folder cannot be read is allowed, with a warning`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    await lead(sql)
    const warnings: string[] = []
    const asked = { command: `codex`, codexHome: own(`one`), home: HOME, runId: RUN_ID }
    const refusal = await refusedAccountCall(
      sql,
      { ...denied, warn: (line) => warnings.push(line) },
      asked,
      NOW,
    )
    expect(warnings).toEqual([`codex: cannot remember a usage limit: denied`])
    expect(refusal).toBeNull()
  })
})

Deno.test(`a lead's start goes on past a folder it cannot read and records the others`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    await account(sql, `two`)
    const host = accountHost(refused(own(`two`)))
    const warnings: string[] = []
    const port: AccountFilesPort = {
      ...host.port,
      list: (path) => path.startsWith(`${own(`one`)}/`) ? denied.list(path) : host.port.list(path),
    }
    await rememberLeadRefusals(
      sql,
      port,
      { home: HOME, own: `personal`, runId: RUN_ID, now: NOW },
      (line) => warnings.push(line),
    )
    expect(warnings).toEqual([`codex: cannot remember a usage limit: denied`])
    expect((await holds(sql)).map((hold) => hold.account)).toEqual([`two`])
  })
})

const INPUT: StartInput = {
  name: `lead`,
  mode: RunMode.Lead,
  model: `opus`,
  effort: `medium`,
  cwd: `/home/u/sync/code/seed`,
  deadlineSec: 300,
  budgetMicros: 500_000,
  maxTurns: 3,
  allow: [],
  brief: `Do the work`,
}

/** Makes every write of a hold fail. */
async function refuseHolds(sql: postgres.Sql) {
  await sql`
    CREATE FUNCTION refuse_hold() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'no holds today'; END $$`
  await sql`
    CREATE TRIGGER refuse_hold BEFORE INSERT ON engine_account_holds
    FOR EACH ROW EXECUTE FUNCTION refuse_hold()`
}

Deno.test(`a hold the database refuses to write refuses no call and stops no lead`, async () => {
  // A schema of its own: the trigger would outlive the reset between cases of the shared one.
  await withFreshSchema(async (sql) => {
    await account(sql, `one`)
    await lead(sql)
    await refuseHolds(sql)
    const warnings: string[] = []
    const asked = { command: `codex`, codexHome: own(`one`), home: HOME, runId: RUN_ID }
    const host = accountHost(refused(own(`one`)))
    const refusal = await refusedAccountCall(
      sql,
      { ...host.port, warn: (line) => warnings.push(line) },
      asked,
      NOW,
    )
    expect(refusal).toBeNull()
    const { brief } = await started(sql, refused(own(`one`)), {}, {
      log: (line) => warnings.push(line),
    })
    expect(brief).toBe(INPUT.brief + githubText())
    expect(warnings).toContain(`codex: cannot remember a usage limit: no holds today`)
    expect(warnings.filter((line) => line.includes(`no holds today`)).length).toBe(2)
  })
})

/** Starts a run on `personal`, the first by weight, over the session `files`; answers its brief. */
async function started(
  sql: postgres.Sql,
  files: Record<string, string>,
  input: Partial<StartInput> = {},
  over: Partial<EngineDeps> = {},
) {
  await account(sql, `personal`, Provider.Claude)
  await sql`UPDATE account_groups SET weight = 10 WHERE account = 'personal'`
  const host = accountHost(files)
  const runFiles: FakeFiles = fakeFiles()
  const deps = fakeEngineDeps(sql, {
    accountFiles: host.port,
    files: runFiles,
    env: { get: (name) => name === `HOME` ? HOME : undefined },
    now: () => NOW,
    ...over,
  })
  const outcome = await start(deps, { ...INPUT, ...input })
  expect(outcome.body).toMatchObject({ success: true })
  const prompt = [...runFiles.files.keys()].find((path) => path.endsWith(`prompt.md`))!
  return { brief: runFiles.text(prompt)!, reads: host.reads }
}

const spentLine = (name: string) => `- codex: ${limitHold(name, RESET.toISOString())}`

Deno.test(`a lead's start remembers a refusal and its brief names the account`, async () => {
  for (const dir of [own(`one`), BARE]) {
    await withSchema(async (sql) => {
      await account(sql, `one`)
      const { brief } = await started(sql, refused(dir))
      expect(brief).toContain(`## Paused or spent accounts`)
      expect(brief.split(`\n`)).toContain(spentLine(`one`))
    })
  }
})

Deno.test(`a lead's start reads each Codex account's folder of its group, and not the bare one among several`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    await account(sql, `two`)
    await account(sql, `abroad`, Provider.Codex, await otherGroup(sql))
    const { reads } = await started(sql, {
      ...refused(own(`one`)),
      ...refused(own(`two`)),
      ...refused(own(`abroad`)),
      ...refused(BARE),
    })
    expect(reads.map((path) => path.split(`/sessions/`)[0])).toEqual([own(`one`), own(`two`)])
    expect((await holds(sql)).map((hold) => hold.account)).toEqual([`one`, `two`])
  })
})

Deno.test(`a run that is no lead reads no session at its start`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    const { reads } = await started(sql, refused(own(`one`)), { mode: RunMode.Write })
    expect(reads).toEqual([])
    expect(await holds(sql)).toEqual([])
  })
})

Deno.test(`a lead starts although its session folders cannot be read`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    const logged: string[] = []
    const { brief } = await started(sql, {}, {}, {
      accountFiles: denied,
      log: (line) => logged.push(line),
    })
    expect(brief).toBe(INPUT.brief + githubText())
    expect(logged).toContain(`codex: cannot remember a usage limit: denied`)
  })
})

Deno.test(`a session whose newest turn succeeded leaves no hold at a lead's start`, async () => {
  await withSchema(async (sql) => {
    await account(sql, `one`)
    await started(sql, {
      ...refused(BARE),
      [rollout(BARE, `2026/12/26`, `05-55-00`)]: doneSession(at(-5)),
    })
    expect(await holds(sql)).toEqual([])
  })
})
