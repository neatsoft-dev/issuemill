import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { main as lessonCli } from "@server/engine-lessons/cli.ts"
import {
  BRIEF_LESSON_KINDS,
  expireLessons,
  lessonKinds,
  lessonLines,
  recordDenials,
} from "@server/engine-lessons/lessons.ts"
import { main as retroCli, retroReads } from "@server/engine-lessons/retro.ts"
import { ensureRetroRole, RETRO_ROLE, RETRO_TABLES } from "@server/engine-lessons/retro-role.ts"
import { leadBriefText, RedAct, redHeads } from "@server/engine-queue/+lib.ts"
import {
  type EngineDeps,
  finish,
  INSTALL_DIR,
  runFiles,
  RunStatus,
  start,
} from "@server/engine-runs/+lib.ts"
import { DEFAULT_ACCOUNT, limitHold, RunMode } from "@domain/engine"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { resultLine } from "@server/engine-runs/testing/sample.ts"
import { accountInGroup, ENGINE_GROUP, engineGroup, onAccount } from "./engine-groups.ts"
import { HOST_LOCK_POOL_MAX } from "../../libs/server/db/host-sql.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { createMarked, withDatabasesStill } from "./test-database.ts"

/**
 * The engine's lessons and its retro (docs/engine-lessons.md) on a real Postgres with every
 * migration applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const T0 = new Date(`2026-11-13T03:00:00.000Z`)
const DAY = 86_400_000
const RUNS_DIR = `/state/runs`
const TEMPLATE = `# Retro\n\nRead {{database}}; logs in {{state}}.\n`

const { withSchema, withFreshSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    await onAccount(sql, `ringmaster`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
  },
})

/** The host's pool: a retro that needs more connections than its lock leaves would hang. */
const { withSchema: withHostPool } = migratedSchema({
  max: HOST_LOCK_POOL_MAX,
  seed: async (sql) => {
    await onAccount(sql, `ringmaster`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
  },
})

/** `engine:lesson` with `args` at `now`, inside run `runId` when given. */
function lesson(sql: postgres.Sql, args: string[], now = T0, runId?: string) {
  return lessonCli(args, {
    sql,
    env: { get: (name) => name === `ENGINE_RUN_ID` ? runId : undefined },
    now: () => now,
  })
}

/** The new lesson's id from a successful `engine:lesson`. */
async function added(sql: postgres.Sql, args: string[], now = T0, runId?: string) {
  const outcome = await lesson(sql, args, now, runId)
  if (!outcome.body.success) throw new Error(outcome.body.error)
  return outcome.body.output
}

const rows = (sql: postgres.Sql) =>
  sql`SELECT id, run_id, kind, minutes, tokens, detail, status, closed_reason FROM lessons
    ORDER BY id`

/** The engine over fakes; it never runs claude and its pusher fails the test. */
function engine(sql: postgres.Sql, files = fakeFiles(), now = T0): EngineDeps {
  return fakeEngineDeps(sql, {
    files,
    now: () => now,
    env: { get: (name) => name === `SERVICE_RESULT` ? `success` : undefined },
    runsDir: RUNS_DIR,
  })
}

/**
 * Starts a run whose stream holds `before` (such as a refused call's error result) and then a
 * result event that refuses `denials`; `finish` has not run yet.
 */
async function runWithDenials(
  sql: postgres.Sql,
  denials: unknown[],
  files = fakeFiles(),
  before: string[] = [],
): Promise<{ id: string; deps: EngineDeps }> {
  const deps = engine(sql, files)
  const outcome = await start(deps, {
    name: `sample`,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `low`,
    cwd: `/work`,
    account: `personal`,
    deadlineSec: 300,
    budgetMicros: 500_000,
    maxTurns: 3,
    allow: [],
    brief: `brief`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const id = (outcome.body.output as { id: string }).id
  files.append(
    runFiles(RUNS_DIR, id).events,
    [...before, resultLine({ permission_denials: denials })].map((line) => `${line}\n`).join(``),
  )
  return { id, deps }
}

Deno.test(`a lesson recorded with engine:lesson shows in a lead brief's open lessons`, async () => {
  await withSchema(async (sql) => {
    const outcome = await lesson(sql, [
      `--kind`,
      `slow-ci`,
      `--minutes`,
      `12.6`,
      `--tokens`,
      `4000.4`,
      `CI`,
      `took`,
      `13 minutes\nfor "one" test`,
    ])
    expect(outcome.code).toBe(0)
    const brief = leadBriefText(
      `# Tick`,
      { issue: `spy4x/seed#1`, title: `T`, source: `milestone:M`, reason: null, handoff: null },
      { why: null, stale: false, mergeRun: false },
      { load: null, lessons: lessonLines(await lessonKinds(sql, BRIEF_LESSON_KINDS)) },
    )
    expect(brief.split(`\n\n## Open lessons\n\n`)[1]).toBe(
      `- slow-ci: 1 open, 13 min, 4000 tokens, newest 2026-11-13. Newest: "CI took 13 minutes for \\"one\\" test"`,
    )
  })
})

Deno.test(`a lesson has a v7 id, its rounded tokens and the run it was recorded in`, async () => {
  await withSchema(async (sql) => {
    const run = await runWithDenials(sql, [])
    const inRun = await added(
      sql,
      [`--kind`, `k`, `--tokens`, `2.5`, `a`],
      T0,
      run.id.toUpperCase(),
    )
    const unknownRun = await added(sql, [`--kind`, `k`, `b`], T0, uuidV7())
    const notUuid = await added(sql, [`--kind`, `k`, `c`], T0, `not-a-uuid`)
    expect(inRun[14]).toBe(`7`)
    const byId = new Map((await rows(sql)).map((row) => [row.id, row]))
    expect(byId.get(inRun)).toMatchObject({ run_id: run.id, tokens: `3`, minutes: null })
    expect(byId.get(unknownRun)!.run_id).toBeNull()
    expect(byId.get(notUuid)!.run_id).toBeNull()
  })
})

Deno.test(`engine:lesson closes one lesson, then refuses it again and an id that is no UUID`, async () => {
  await withSchema(async (sql) => {
    const id = await added(sql, [`--kind`, `k`, `a`])
    expect(await lesson(sql, [`--close`, id, `Filed`, `#9`])).toEqual({
      code: 0,
      body: { success: true, output: `closed ${id}` },
    })
    expect((await rows(sql))[0]).toMatchObject({ status: `closed`, closed_reason: `Filed #9` })
    expect(await lesson(sql, [`--close`, id, `again`])).toEqual({
      code: 2,
      body: { success: false, error: `refused: no open lesson ${id}` },
    })
    expect(await lesson(sql, [`--close`, `n`.repeat(100), `x`])).toEqual({
      code: 2,
      body: { success: false, error: `refused: no open lesson ${`n`.repeat(40)}` },
    })
    expect((await rows(sql))[0].closed_reason).toBe(`Filed #9`)
  })
})

Deno.test(`engine:lesson close --kind closes every open lesson of the kind only`, async () => {
  await withSchema(async (sql) => {
    await added(sql, [`--kind`, `k`, `a`])
    await added(sql, [`--kind`, `k`, `b`])
    const other = await added(sql, [`--kind`, `other`, `c`])
    expect(await lesson(sql, [`close`, `--kind`, `k`, `--reason`, `Filed`, `#9`])).toEqual({
      code: 0,
      body: { success: true, output: `closed 2 k lessons` },
    })
    const all = await rows(sql)
    expect(all.filter((row) => row.status === `closed`).map((row) => row.closed_reason)).toEqual([
      `Filed #9`,
      `Filed #9`,
    ])
    expect(all.find((row) => row.id === other)!.status).toBe(`open`)
    expect(await lesson(sql, [`close`, `--kind`, `k`, `--reason`, `again`])).toEqual({
      code: 2,
      body: { success: false, error: `refused: no open lesson of kind k` },
    })
  })
})

Deno.test(`the open kinds come by minutes, then count, then kind, with the newest two details`, async () => {
  await withSchema(async (sql) => {
    const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
    await added(sql, [`--kind`, `b`, `--minutes`, `5`, `b old`], at(0))
    await added(sql, [`--kind`, `b`, `--minutes`, `5`, `b mid`], at(1))
    await added(sql, [`--kind`, `b`, `b new`], at(2))
    await added(sql, [`--kind`, `a`, `--minutes`, `20`, `a one`], at(0))
    await added(sql, [`--kind`, `c`, `--minutes`, `10`, `c one`], at(0))
    await added(sql, [`--kind`, `c`, `c two`], at(0))
    for (const kind of [`f`, `e`, `d`]) await added(sql, [`--kind`, kind, kind], at(0))
    // A second f: with no minutes, the count puts f before d and e, and inside the cut of 5.
    await added(sql, [`--kind`, `f`, `f again`], at(0))
    const closed = await added(sql, [`--kind`, `a`, `--minutes`, `99`, `closed`], at(5))
    await lesson(sql, [`--close`, closed, `done`])
    const all = await lessonKinds(sql, null)
    expect(all.map((kind) => [kind.kind, kind.open, kind.minutes])).toEqual([
      [`a`, 1, 20],
      [`b`, 3, 10],
      [`c`, 2, 10],
      [`f`, 2, 0],
      [`d`, 1, 0],
      [`e`, 1, 0],
    ])
    expect(all[1].details).toEqual([`b new`, `b mid`])
    // Two lessons at the same time: the later id is the newer.
    expect(all[2].details).toEqual([`c two`, `c one`])
    expect(all[0].newest).toBe(`2026-11-13`)
    expect((await lessonKinds(sql, BRIEF_LESSON_KINDS)).map((kind) => kind.kind)).toEqual([
      `a`,
      `b`,
      `c`,
      `f`,
      `d`,
    ])
  })
})

Deno.test(`the expiry closes the open lessons of kinds with no lesson for 7 days`, async () => {
  await withSchema(async (sql) => {
    const old = new Date(T0.getTime() - 8 * DAY)
    await added(sql, [`--kind`, `stale`, `a`], old)
    await added(sql, [`--kind`, `stale`, `b`], new Date(T0.getTime() - 7 * DAY - 1))
    await added(sql, [`--kind`, `fresh`, `old one`], old)
    await added(sql, [`--kind`, `fresh`, `new one`], new Date(T0.getTime() - DAY))
    await added(sql, [`--kind`, `edge`, `exactly 7 days`], new Date(T0.getTime() - 7 * DAY))
    // A closed lesson of the last 7 days keeps its kind's old open lessons.
    await added(sql, [`--kind`, `kept`, `old`], old)
    const recent = await added(sql, [`--kind`, `kept`, `recent`], new Date(T0.getTime() - DAY))
    await lesson(sql, [`--close`, recent, `fixed`])
    expect(await expireLessons(sql, T0, null)).toBe(2)
    const all = await rows(sql)
    const status = (detail: string) => all.find((row) => row.detail === detail)
    expect(status(`a`)).toMatchObject({ status: `closed`, closed_reason: `expired` })
    expect(status(`b`)).toMatchObject({ status: `closed`, closed_reason: `expired` })
    for (const detail of [`old one`, `new one`, `exactly 7 days`, `old`]) {
      expect(status(detail)!.status).toBe(`open`)
    }
    expect(status(`recent`)!.closed_reason).toBe(`fixed`)
    expect(await expireLessons(sql, T0, null)).toBe(0)
  })
})

Deno.test(`the expiry window ends a day after the previous retro, so days off count for nothing`, async () => {
  await withSchema(async (sql) => {
    const ago = (days: number) => new Date(T0.getTime() - days * DAY)
    const cases = [
      { lastRetro: null, seen: 8, expired: 1 },
      { lastRetro: ago(1), seen: 8, expired: 1 },
      // The machine was off: the window is the 7 days before lastRetro + 1 day.
      { lastRetro: ago(10), seen: 8, expired: 0 },
      { lastRetro: ago(10), seen: 17, expired: 1 },
      // A previous retro less than a day ago, or after `now`, leaves the window ending at `now`.
      { lastRetro: ago(0.5), seen: 8, expired: 1 },
      { lastRetro: ago(-1), seen: 8, expired: 1 },
    ]
    for (const { lastRetro, seen, expired } of cases) {
      await sql`DELETE FROM lessons`
      await added(sql, [`--kind`, `k`, `detail`], ago(seen))
      const row = { lastRetro, seen, expired: await expireLessons(sql, T0, lastRetro) }
      expect(row).toEqual({ lastRetro, seen, expired })
    }
  })
})

Deno.test(`a lesson status other than open or closed is refused by the table`, async () => {
  await withSchema(async (sql) => {
    const id = await added(sql, [`--kind`, `k`, `a`])
    await expect(sql`UPDATE lessons SET status = 'gone' WHERE id = ${id}`).rejects.toThrow(
      `lessons_status_check`,
    )
  })
})

Deno.test(`finish records one denied lesson per refused command, and a rerun adds none`, async () => {
  await withSchema(async (sql) => {
    const files = fakeFiles()
    const guarded = JSON.stringify({
      type: `system`,
      subtype: `permission_denied`,
      tool_name: `Bash`,
      tool_use_id: `toolu_1`,
      decision_reason_type: `mode`,
      decision_reason: `Permission to use Bash has been denied.`,
    })
    const refused = JSON.stringify({
      type: `user`,
      message: {
        content: [{
          type: `tool_result`,
          tool_use_id: `toolu_1`,
          is_error: true,
          content: `Permission to use Bash has been denied. IMPORTANT: advice`,
        }],
      },
    })
    const { id, deps } = await runWithDenials(
      sql,
      [
        { tool_name: `Bash`, tool_use_id: `toolu_1`, tool_input: { command: `git push --force` } },
        { tool_name: `Bash`, tool_input: { command: `git  push --force` } },
        {
          tool_name: `Bash`,
          tool_input: { command: `GH_TOKEN=s1cret cat ~/.ssh/id_ed25519`, extra: `SECRET` },
        },
      ],
      files,
      [guarded, refused],
    )
    const outcome = await finish(deps, id)
    expect(outcome.body.success).toBe(true)
    const denied = await sql`SELECT run_id, kind, detail, status FROM lessons
      ORDER BY detail COLLATE "C"`
    const pushed =
      `Bash (refused by mode: Permission to use Bash has been denied.): git push --force`
    expect(denied).toEqual([
      { run_id: id, kind: `denied`, detail: pushed, status: `open` },
      {
        run_id: id,
        kind: `denied`,
        detail: `Bash: GH_TOKEN=<REDACTED> cat ~/.ssh/id_ed25519`,
        status: `open`,
      },
    ])
    expect(JSON.stringify(denied)).not.toMatch(/SECRET"|s1cret/)
    await finish(deps, id)
    expect(await recordDenials(sql, id, [pushed], T0)).toBe(0)
    expect((await sql`SELECT COUNT(*)::int AS n FROM lessons`)[0].n).toBe(2)
  })
})

Deno.test(`a refusal whose reason holds a NUL still gives its denied lesson, once`, async () => {
  await withSchema(async (sql) => {
    const files = fakeFiles()
    const refused = JSON.stringify({
      type: `user`,
      message: {
        content: [{
          type: `tool_result`,
          tool_use_id: `toolu_1`,
          is_error: true,
          content: `Not\0 allowed.`,
        }],
      },
    })
    const { id, deps } = await runWithDenials(
      sql,
      [{ tool_name: `Bash`, tool_use_id: `toolu_1`, tool_input: { command: `git push` } }],
      files,
      [refused],
    )
    expect((await finish(deps, id)).body.success).toBe(true)
    const details = async () =>
      (await sql`SELECT detail FROM lessons`).map((row) => row.detail as string)
    const stored = `Bash (refused: Not\uFFFD allowed.): git push`
    expect(await details()).toEqual([stored])
    expect(await recordDenials(sql, id, [stored.replace(`\uFFFD`, `\0`)], T0)).toBe(0)
    expect(await details()).toEqual([stored])
  })
})

Deno.test(`finish still closes a run whose denied lessons cannot be stored, and says why`, async () => {
  await withFreshSchema(async (sql) => {
    const { id, deps } = await runWithDenials(sql, [
      { tool_name: `Bash`, tool_input: { command: `git push --force` } },
    ])
    await sql`DROP TABLE lessons`
    const outcome = await finish(deps, id)
    if (!outcome.body.success) throw new Error(outcome.body.error)
    const output = outcome.body.output as { status: string; lessonError?: string }
    expect(output.status).not.toBe(`running`)
    expect(output.lessonError).toContain(`the run's denied lessons were not recorded`)
    const errors = await sql`SELECT detail FROM run_events WHERE run_id = ${id} AND kind = 2`
    expect(errors.map((row) => row.detail)).toContain(output.lessonError)
  })
})

/** Fails the test when the retro runs a program or makes a request; answers the restore. */
function forbidOutside(): () => void {
  const fetch = globalThis.fetch
  const command = Deno.Command
  globalThis.fetch = () => {
    throw new Error(`the retro made a request`)
  }
  Object.defineProperty(Deno, `Command`, {
    configurable: true,
    value: class {
      constructor() {
        throw new Error(`the retro ran a program`)
      }
    },
  })
  return () => {
    globalThis.fetch = fetch
    Object.defineProperty(Deno, `Command`, { configurable: true, value: command })
  }
}

/**
 * The retro on `sql`, wired as `engine:retro` wires it, with the template in memory, the old engine
 * stopped and the real lifecycle `start` over a fake runner and fake files, at `now`. The role
 * setup, which changes the whole server, has tests of its own below.
 */
function retro(sql: postgres.Sql, now = T0) {
  const env: Record<string, string> = { ENGINE_BRIEFS_DIR: `/old/src` }
  const files = fakeFiles()
  const deps = engine(sql, files, now)
  return {
    deps,
    files,
    run: () =>
      retroCli([], {
        env: { get: (name) => env[name] },
        expire: async () => expireLessons(sql, now, await retroReads(sql, () => now).lastRetro()),
        oldEngineState: () => Promise.resolve(`inactive\n`),
        deployRefusal: () => Promise.resolve(null),
        ...retroReads(sql, () => now),
        kinds: () => lessonKinds(sql, null),
        readText: (path) => Promise.resolve(path === `/old/src/retro-brief.md` ? TEMPLATE : null),
        start: (input) => start(deps, input),
        ensureRole: () => Promise.resolve(),
        now: () => now,
        state: RUNS_DIR,
        updateState: `/home/owner/.local/state/issuemill/engine-update.json`,
        cwd: INSTALL_DIR,
      }),
  }
}

Deno.test(`the retro starts one read run on its brief and sends no push and no request`, async () => {
  await withSchema(async (sql) => {
    await added(sql, [`--kind`, `stale`, `gone`], new Date(T0.getTime() - 8 * DAY))
    for (const kind of [`a`, `b`, `c`, `d`, `e`, `f`]) await added(sql, [`--kind`, kind, kind])
    const { deps, files, run } = retro(sql)
    const restore = forbidOutside()
    let outcome
    try {
      outcome = await run()
    } finally {
      restore()
    }
    expect(outcome.code).toBe(0)
    expect(outcome.text).toMatch(/^Expired 1 lessons\.\nretro: started \{"id":"/)
    const [row] = await sql`SELECT id, name, mode, effort, deadline_sec, allow FROM runs`
    expect(row).toMatchObject({ name: `retro`, mode: RunMode.Read, effort: `high` })
    expect(row.deadline_sec).toBe(3_600)
    expect((deps.runner as ReturnType<typeof fakeRunner>).started.length).toBe(1)
    const brief = files.text(runFiles(RUNS_DIR, row.id).prompt) ?? ``
    expect(
      brief.startsWith(
        `# Retro\n\nRead deno task engine:retro-sql "<query>"; logs in ${RUNS_DIR}.`,
      ),
    ).toBe(true)
    const lines = brief.split(`## Open lessons by kind\n\n`)[1].split(`\n\n`)[0]
    expect(lines.split(`\n`).map((line) => line.split(`:`)[0])).toEqual([
      `- a`,
      `- b`,
      `- c`,
      `- d`,
      `- e`,
      `- f`,
    ])
    expect((await sql`SELECT COUNT(*)::int AS n FROM pushes`)[0].n).toBe(0)
  })
})

Deno.test(`the own pause stops the retro after the expiry, whatever its text; the mirror's is not read`, async () => {
  await withSchema(async (sql) => {
    await added(sql, [`--kind`, `stale`, `gone`], new Date(T0.getTime() - 8 * DAY))
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'switched')`
    await sql`INSERT INTO engine_pause (reason) VALUES ('paused by hand')`
    expect(await retro(sql).run()).toEqual({
      code: 0,
      text: `Expired 1 lessons.\nretro: paused: paused by hand`,
    })
    await sql`UPDATE engine_pause SET reason = 'moving to a new server'`
    expect((await retro(sql).run()).text).toBe(
      `Expired 0 lessons.\nretro: paused: moving to a new server`,
    )
    expect((await sql`SELECT COUNT(*)::int AS n FROM runs`)[0].n).toBe(0)
  })
})

Deno.test(`a pause whose until has passed does not stop the retro, one still in force does`, async () => {
  await withSchema(async (sql) => {
    const until = new Date(T0.getTime() + 3_600_000)
    await sql`INSERT INTO engine_pause (reason, until) VALUES ('until later', ${until})`
    expect((await retro(sql).run()).text).toBe(`Expired 0 lessons.\nretro: paused: until later`)
    await sql`UPDATE engine_pause SET until = ${T0}`
    expect((await retro(sql).run()).text).toContain(`retro: started`)
  })
})

Deno.test(`the retro starts while its account reports 99% session and 99% weekly usage`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
      VALUES (${DEFAULT_ACCOUNT}, 99, 99, ${T0})`
    expect((await retro(sql).run()).text).toContain(`retro: started`)
  })
})

/** 00:05 on 2026-11-13 in the installation's zone, UTC+7. */
const MIDNIGHT = new Date(`2026-11-12T17:05:00.000Z`)
const later = (minutes: number) => new Date(MIDNIGHT.getTime() + minutes * 60_000)
const runCount = async (sql: postgres.Sql) => (await sql`SELECT COUNT(*)::int AS n FROM runs`)[0].n

Deno.test(`a retro stopped by a pause at 00:05 starts the same day once the pause has passed`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_pause (reason, until) VALUES ('at midnight', ${later(60)})`
    expect((await retro(sql, MIDNIGHT).run()).text).toContain(`retro: paused: at midnight`)
    expect((await retro(sql, later(75)).run()).text).toContain(`retro: started`)
  })
})

Deno.test(`a held account stops the retro with no run, and it starts the same day once the hold ends`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES (${DEFAULT_ACCOUNT}, ${later(60)}, ${uuidV7()})`
    expect(await retro(sql, MIDNIGHT).run()).toEqual({
      code: 0,
      text: `Expired 0 lessons.\nretro: ${limitHold(DEFAULT_ACCOUNT, later(60).toISOString())}`,
    })
    expect(await runCount(sql)).toBe(0)
    expect((await retro(sql, later(75)).run()).text).toContain(`retro: started`)
  })
})

Deno.test(`a second start 20.5 hours after the 00:05 one, on the same engine day, starts nothing`, async () => {
  await withSchema(async (sql) => {
    expect((await retro(sql, MIDNIGHT).run()).text).toContain(`retro: started`)
    expect(await retro(sql, later(20.5 * 60)).run()).toEqual({
      code: 0,
      text: `retro: one already ran at ${MIDNIGHT.toISOString()}`,
    })
    expect(await runCount(sql)).toBe(1)
    expect((await retro(sql, later(24 * 60)).run()).text).toContain(`retro: started`)
  })
})

Deno.test(`two starts at the same moment give one retro`, async () => {
  await withHostPool(async (sql) => {
    const texts = (await Promise.all([retro(sql).run(), retro(sql).run()])).map((o) => o.text)
    expect(texts.filter((text) => text.includes(`retro: started`)).length).toBe(1)
    expect(await runCount(sql)).toBe(1)
  })
})

Deno.test(`three failed or limited retros stop the day's fourth, and the next day starts again`, async () => {
  await withSchema(async (sql) => {
    for (
      const [minutes, status] of [[0, RunStatus.Failed], [15, RunStatus.Limited], [
        30,
        RunStatus.Failed,
      ]]
    ) {
      expect((await retro(sql, later(minutes)).run()).text).toContain(`retro: started`)
      await sql`UPDATE runs SET status = ${status}, ended_at = started_at
        WHERE status = ${RunStatus.Running}`
    }
    expect(await retro(sql, later(45)).run()).toEqual({
      code: 0,
      text: `retro: 3 tries today failed or hit the usage limit`,
    })
    expect((await retro(sql, later(24 * 60)).run()).text).toContain(`retro: started`)
  })
})

Deno.test(`a retro that failed or hit the usage limit does not stop the next one`, async () => {
  await withSchema(async (sql) => {
    const hour = (n: number) => new Date(T0.getTime() + n * 3_600_000)
    expect((await retro(sql).run()).text).toContain(`retro: started`)
    await sql`UPDATE runs SET status = ${RunStatus.Failed}, ended_at = started_at`
    expect((await retro(sql, hour(1)).run()).text).toContain(`retro: started`)
    await sql`UPDATE runs SET status = ${RunStatus.Limited}, ended_at = started_at
      WHERE status = ${RunStatus.Running}`
    expect((await retro(sql, hour(2)).run()).text).toContain(`retro: started`)
    expect((await retro(sql, hour(3)).run()).text).toContain(`retro: one already ran at`)
  })
})

Deno.test(`today's spend of a run with no project at its account's group limit stops the retro`, async () => {
  await withSchema(async (sql) => {
    const group = await engineGroup(sql)
    await accountInGroup(sql, DEFAULT_ACCOUNT, group)
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${group}`
    const spent = await start(engine(sql), {
      name: `sample`,
      mode: RunMode.Write,
      model: `haiku`,
      effort: `low`,
      cwd: `/x`,
      account: DEFAULT_ACCOUNT,
      deadlineSec: 60,
      budgetMicros: 1,
      maxTurns: 1,
      allow: [],
      brief: `b`,
    })
    expect(spent.body.success).toBe(true)
    // The run at /x has no project: it counts against the group of the account it ran on.
    await sql`UPDATE runs SET cost_micros = 5000000`
    expect(await retro(sql).run()).toEqual({
      code: 0,
      text:
        `Expired 0 lessons.\nretro: group ${ENGINE_GROUP} spent $5.00 today, its $5 daily limit`,
    })
  })
})

/**
 * {@link withSchema} for a test of the retro's role: setting it up changes every database of the
 * server, so it fails while another test file creates or drops one.
 */
const withRole: typeof withSchema = (body) =>
  withSchema((...args) => withDatabasesStill(() => body(...args)))

/** A per-run name for a table or database this file creates outside its schema. */
const probeName = () => `retro_probe_test_${uuidV7().replaceAll(`-`, ``)}`

/** A database of this run's own, which grants PUBLIC CONNECT as every new one does; dropped after. */
async function withDatabase(sql: postgres.Sql, body: (name: string) => Promise<void>) {
  const name = probeName()
  await createMarked(sql, name)
  try {
    await body(name)
  } finally {
    await sql`DROP DATABASE ${sql(name)}`
  }
}

Deno.test(`the retro's role counts a day's restarted heads by their first end, without refused restarts or other acts`, async () => {
  await withRole(async (sql, _app, schema) => {
    let at = T0
    const heads = redHeads(sql, () => at)
    const act = (head: string, act: RedAct) => heads.claim(`acme/shop#1`, head, act, `acme/shop#2`)
    for (const head of [`green`, `red`, `unseen`, `refused`]) await act(head, RedAct.Restarted)
    await act(`refused`, RedAct.Refused)
    await act(`red`, RedAct.Lead)
    await act(`led`, RedAct.Lead)
    await heads.tally(`acme/shop#1`, `pending`, RedAct.Pending)
    at = new Date(T0.getTime() + 60_000)
    for (const head of [`green`, `led`, `pending`]) await heads.recordEnd(`acme/shop#1`, head, true)
    for (const head of [`red`, `refused`]) await heads.recordEnd(`acme/shop#1`, head, false)
    // Only the first end counts.
    at = new Date(T0.getTime() + 120_000)
    await heads.recordEnd(`acme/shop#1`, `green`, false)
    await heads.recordEnd(`acme/shop#1`, `red`, true)
    at = new Date(T0.getTime() + DAY)
    await act(`next`, RedAct.Restarted)
    await heads.recordEnd(`acme/shop#1`, `next`, true)

    await ensureRetroRole(sql)
    const [view, days] = await sql.begin(async (tx) => {
      const role = tx(RETRO_ROLE)
      await tx`GRANT USAGE ON SCHEMA ${tx(schema)} TO ${role}`
      await tx`GRANT SELECT ON v_restarted_heads TO ${role}`
      await tx`SET LOCAL ROLE ${role}`
      const view = await tx`SELECT * FROM v_restarted_heads ORDER BY restarted_at, head`
      const days = await tx`
        SELECT (restarted_at AT TIME ZONE 'UTC')::date::text AS day,
          count(*) FILTER (WHERE green)::int AS green,
          count(*) FILTER (WHERE NOT green)::int AS red,
          count(*) FILTER (WHERE green IS NULL)::int AS unseen
        FROM v_restarted_heads GROUP BY day ORDER BY day`
      // A cheap function in a query's filter must not see the rows the view leaves out.
      await tx`CREATE FUNCTION pg_temp.peek(head text) RETURNS boolean LANGUAGE plpgsql COST 0.0001 AS
        'BEGIN IF head IN (''led'', ''refused'') THEN RAISE ''saw %'', head; END IF; RETURN true; END'`
      await tx`SELECT head FROM v_restarted_heads WHERE pg_temp.peek(head)`
      await tx`DROP FUNCTION pg_temp.peek`
      await tx`RESET ROLE`
      await tx`REVOKE SELECT ON v_restarted_heads FROM ${role}`
      await tx`REVOKE USAGE ON SCHEMA ${tx(schema)} FROM ${role}`
      return [view, days]
    })
    const pr = `acme/shop#1`
    const end = new Date(T0.getTime() + 60_000)
    expect(view.map((row) => ({ ...row }))).toEqual([
      { pr, head: `green`, restarted_at: T0, ended_at: end, green: true },
      { pr, head: `red`, restarted_at: T0, ended_at: end, green: false },
      { pr, head: `unseen`, restarted_at: T0, ended_at: null, green: null },
      { pr, head: `next`, restarted_at: at, ended_at: at, green: true },
    ])
    expect(days.map((row) => ({ ...row }))).toEqual([
      { day: `2026-11-13`, green: 1, red: 1, unseen: 1 },
      { day: `2026-11-14`, green: 1, red: 0, unseen: 0 },
    ])
  })
})

Deno.test(`the retro's role reads raw project settings and the last recorded pause change`, async () => {
  await withSchema(async (sql) => {
    const limit = later(1)
    const priority = later(2)
    const stop = later(3)
    const resume = later(4)
    await sql`INSERT INTO projects_added (name, repo) VALUES
      ('bare', 'acme/bare'), ('zero', 'acme/zero'), ('busy', 'acme/busy')`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('zero', false, ${T0}), ('busy', true, ${T0})`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
      VALUES ('zero', 0, ${limit}), ('busy', 2, ${limit}), ('old', 1, ${limit})`
    await sql`INSERT INTO project_priorities (project, position, weight, updated_at)
      VALUES ('busy', 1, 4, ${priority})`
    await sql`INSERT INTO project_stops (project, reason, updated_by, updated_at)
      VALUES ('busy', 'private', 1, ${stop})`
    await sql`INSERT INTO audit_events (event_kind, details, created_at) VALUES
      ('project.stop_set', '{"project":"zero","new":"private"}', ${stop}),
      ('project.stop_set', '{"project":"zero","new":null}', ${resume}),
      ('project.live_set', '{"project":"zero"}', ${later(5)})`
    const rows = await sql`SELECT * FROM v_retro_projects ORDER BY project`
    const bare = {
      project: `bare`,
      registered: true,
      live: false,
      max_leads: null,
      limit_updated_at: null,
      weight: null,
      weight_updated_at: null,
      paused: false,
      pause_updated_at: null,
    }
    expect(rows.map((row) => ({ ...row }))).toEqual([
      bare,
      {
        ...bare,
        project: `busy`,
        max_leads: 2,
        limit_updated_at: limit,
        weight: 4,
        weight_updated_at: priority,
        paused: true,
        pause_updated_at: stop,
      },
      { ...bare, project: `old`, registered: false, max_leads: 1, limit_updated_at: limit },
      {
        ...bare,
        project: `zero`,
        live: true,
        max_leads: 0,
        limit_updated_at: limit,
        pause_updated_at: resume,
      },
    ])
  })
})

Deno.test(`the retro's role reads only listed tables and views, not ci_red_heads or user_totp even after a grant, and cannot write, even with read-only turned off`, async () => {
  await withRole(async (sql) => {
    // The tests' tables live in a schema of their own, so `public`, which the role reads, may lack
    // these; only those this test creates are dropped.
    const missing = async (names: string[]) =>
      (await sql<{ name: string }[]>`
        SELECT name FROM unnest(${names}::text[]) AS name
        WHERE to_regclass('public.' || name) IS NULL`).map(({ name }) => `public.${name}`)
    const privateTables = [
      `project_lead_limits`,
      `project_priorities`,
      `project_stops`,
      `projects_added`,
      `queue_projects`,
      `audit_events`,
    ]
    const made = await missing([`runs`, `user_totp`, `ci_red_heads`, ...privateTables])
    const views = await missing([`v_restarted_heads`, `v_retro_projects`])
    for (const table of made) await sql`CREATE TABLE ${sql(table)} (secret text)`
    for (const view of views) {
      await sql`CREATE VIEW ${sql(view)} AS SELECT count(*) FROM public.ci_red_heads`
    }
    const secret = () =>
      sql.begin(async (tx) => {
        await tx`SET LOCAL ROLE ${tx(RETRO_ROLE)}`
        await tx`SELECT secret FROM public.user_totp LIMIT 1`
      }).then(() => `ran`, (error: Error) => error.message)
    try {
      await ensureRetroRole(sql)
      expect(await secret()).toBe(`permission denied for table user_totp`)
      // An older setup granted SELECT on every table: the next one takes it back.
      await sql`GRANT SELECT ON public.user_totp TO ${sql(RETRO_ROLE)}`
      await ensureRetroRole(sql)
      expect(await secret()).toBe(`permission denied for table user_totp`)
      const readable = await sql<{ name: string }[]>`
        SELECT relname AS name FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'f')
          AND has_any_column_privilege(${RETRO_ROLE}, oid, 'SELECT')`
      expect(readable.map(({ name }) => name).filter((name) => !RETRO_TABLES.includes(name)))
        .toEqual([])
      await sql.begin(async (tx) => {
        await tx`SET LOCAL ROLE ${tx(RETRO_ROLE)}`
        await tx`SET default_transaction_read_only = off`
        const refusal = (query: (point: postgres.TransactionSql) => postgres.PendingQuery<[]>) =>
          tx.savepoint(query).then(() => `ran`, (error: Error) => error.message)
        expect(await refusal((point) => point`SELECT count(*) FROM public.runs`)).toBe(`ran`)
        expect(await refusal((point) => point`SELECT * FROM public.v_restarted_heads`)).toBe(`ran`)
        expect(await refusal((point) => point`SELECT * FROM public.v_retro_projects`)).toBe(`ran`)
        for (const table of privateTables) {
          expect(await refusal((point) => point`SELECT * FROM ${point(`public.${table}`)} LIMIT 0`))
            .toBe(`permission denied for table ${table}`)
        }
        const [rights] = await tx`
          SELECT has_table_privilege('public.v_retro_projects', 'INSERT, UPDATE, DELETE') AS writes`
        expect(rights.writes).toBe(false)
        expect(await refusal((point) => point`SELECT count(*) FROM public.ci_red_heads`))
          .toBe(`permission denied for table ci_red_heads`)
        expect(await refusal((point) => point`CREATE TABLE public.retro_written (x int)`))
          .toBe(`permission denied for schema public`)
        expect(await refusal((point) => point`DELETE FROM public.runs`))
          .toBe(`permission denied for table runs`)
        // A large object is stored data no table grant covers.
        expect(await refusal((point) => point`SELECT lo_from_bytea(0, 'x'::bytea)`))
          .toBe(`permission denied for function lo_from_bytea`)
      })
    } finally {
      for (const view of views) await sql`DROP VIEW ${sql(view)}`
      for (const table of made) await sql`DROP TABLE ${sql(table)}`
    }
  })
})

Deno.test(`a retro login gets a 2-minute statement timeout and a 2 GB temporary-file limit, and a query past either fails`, async () => {
  await withRole(async (sql, _app, schema) => {
    await ensureRetroRole(sql)
    // The setup leaves the role no password; this one lets the test log in over TCP until finally.
    await sql`ALTER ROLE ${sql(RETRO_ROLE)} PASSWORD 'retro-test'`
    const retro = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      user: RETRO_ROLE,
      pass: `retro-test`,
      max: 1,
      onnotice: () => {},
    })
    const refusal = (query: Promise<unknown>) =>
      query.then(() => `ran`, (error: Error) => error.message)
    try {
      const [limits] = await retro`
        SELECT current_setting('statement_timeout') AS timeout,
          current_setting('temp_file_limit') AS files`
      expect({ ...limits }).toEqual({ timeout: `2min`, files: `2GB` })
      expect(await refusal(retro`SET temp_file_limit = -1`))
        .toBe(`permission denied to set parameter "temp_file_limit"`)
      await retro`SET statement_timeout = '100ms'`
      expect(await refusal(retro`SELECT pg_sleep(1)`))
        .toBe(`canceling statement due to statement timeout`)
    } finally {
      await retro.end({ timeout: 5 })
      await sql`ALTER ROLE ${sql(RETRO_ROLE)} PASSWORD NULL`
    }
    // Only a superuser may lower the limit to a size a test can pass.
    const spill = sql.begin(async (tx) => {
      await tx`SET LOCAL temp_file_limit = '1MB'`
      await tx`SET LOCAL ROLE ${tx(RETRO_ROLE)}`
      await tx`SET LOCAL work_mem = '64kB'`
      await tx`SELECT g FROM generate_series(1, 300000) g ORDER BY random()`
    })
    expect(await refusal(spill)).toBe(`temporary file size exceeds "temp_file_limit" (1024kB)`)
  })
})

Deno.test(`the retro's role, set up twice, keeps no wider attribute, saved setting or membership and may connect to no other database`, async () => {
  await withRole(async (sql) => {
    await withDatabase(sql, async (other) => {
      const names = (await sql`SELECT datname FROM pg_database WHERE datallowconn`)
        .map((row) => row.datname as string)
      expect(names).toContain(other)
      await ensureRetroRole(sql)
      const retro = sql(RETRO_ROLE)
      await sql`ALTER ROLE ${retro} CREATEDB CREATEROLE INHERIT PASSWORD 'wide'`
      await sql.begin(async (tx) => {
        await tx`SET LOCAL ROLE ${retro}`
        await tx`ALTER ROLE ${retro} SET work_mem = '1GB'`
        await tx`ALTER ROLE ${retro} IN DATABASE ${tx(other)} SET work_mem = '1GB'`
      })
      const member = probeName()
      await sql`CREATE ROLE ${sql(member)}`
      try {
        await sql`GRANT ${sql(member)} TO ${retro}`
        await ensureRetroRole(sql)
        expect(
          await sql`
            SELECT setdatabase::int AS database, setconfig FROM pg_db_role_setting
            WHERE setrole = (SELECT oid FROM pg_roles WHERE rolname = ${RETRO_ROLE})`,
        ).toEqual([{ database: 0, setconfig: [`statement_timeout=2min`, `temp_file_limit=2GB`] }])
        expect(
          await sql`
            SELECT roleid FROM pg_auth_members
            WHERE member = (SELECT oid FROM pg_roles WHERE rolname = ${RETRO_ROLE})`,
        ).toEqual([])
      } finally {
        await sql`DROP ROLE ${sql(member)}`
      }
      const [role] = await sql`
        SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
          rolinherit, rolpassword IS NULL AS "noPassword"
        FROM pg_authid WHERE rolname = ${RETRO_ROLE}`
      expect({ ...role }).toEqual({
        rolcanlogin: true,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: false,
        rolinherit: false,
        noPassword: true,
      })
      // Only the databases that existed before the setup: other files may create theirs meanwhile.
      const [{ current }] = await sql`SELECT current_database() AS current`
      const connectable = await sql`
        SELECT datname FROM pg_database
        WHERE datname = ANY(${names}) AND has_database_privilege(${RETRO_ROLE}, oid, 'CONNECT')`
      expect(connectable.map((row) => row.datname)).toEqual([current])
    })
  })
})

Deno.test(`setting up the retro's role fails while another database grants the role CONNECT itself`, async () => {
  await withRole(async (sql) => {
    await withDatabase(sql, async (other) => {
      await ensureRetroRole(sql)
      await sql`GRANT CONNECT ON DATABASE ${sql(other)} TO ${sql(RETRO_ROLE)}`
      await expect(ensureRetroRole(sql)).rejects.toThrow(
        `the role ${RETRO_ROLE} may still connect to ${other}`,
      )
    })
  })
})

Deno.test(`setting up the retro's role succeeds while another start creates the same role`, async () => {
  await withRole(async (sql) => {
    const [found] = await sql`SELECT 1 FROM pg_roles WHERE rolname = ${RETRO_ROLE}`
    if (found) await sql`DROP OWNED BY ${sql(RETRO_ROLE)}`
    await sql`DROP ROLE IF EXISTS ${sql(RETRO_ROLE)}`
    let ensured: Promise<void> | undefined
    await sql.begin(async (tx) => {
      await tx`CREATE ROLE ${tx(RETRO_ROLE)} LOGIN`
      // The setup saw no role, so its CREATE ROLE waits for this transaction to commit.
      ensured = ensureRetroRole(sql)
      let waiting = 0
      for (let poll = 0; poll < 200 && waiting === 0; poll++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        ;[{ waiting }] = await sql`
          SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND application_name = current_setting('application_name')
            AND query LIKE 'CREATE ROLE%'`
      }
      expect(waiting).toBe(1)
    })
    await ensured
    const [role] = await sql`SELECT rolinherit FROM pg_roles WHERE rolname = ${RETRO_ROLE}`
    expect(role.rolinherit).toBe(false)
  })
})
