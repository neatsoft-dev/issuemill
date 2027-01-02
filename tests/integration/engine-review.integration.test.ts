import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { DEFAULT_ACCOUNT, REPO, RunMode } from "@domain/engine"
import {
  DIRECTION_NAME,
  directionCli,
  directionReads,
  readProjectReview,
  readProjectReviews,
  REVIEW_BUDGET_MICROS,
  reviewAllow,
  reviewCli,
  reviewReads,
  SIGNALS_BRIEF,
} from "@server/engine-review/+lib.ts"
import { ghCli } from "@server/engine-queue/+lib.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { runFiles, RunStatus, start } from "@server/engine-runs/+lib.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { ENGINE_GROUP, onAccount } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The daily product review (docs/engine-review.md) on a real Postgres with every migration
 * applied: its setting's table, its reads of `runs` and its start through the real lifecycle over
 * a fake runner. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md);
 * it fails when they are missing rather than skipping.
 */

const T0 = new Date(`2026-12-02T00:00:00.000Z`)
const HOUR = 3_600_000
const HOME = `/home/u`
const SEED = `${TEST_INSTALL.codeRoot}/seed`
const RUNS_DIR = `/state/runs`
const BRIEF = `# Improve this product\n`

const { withSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
  },
})

/** The real lifecycle over a fake runner and fake files, at `now`. */
const engine = (sql: postgres.Sql, now: Date, files = fakeFiles()) =>
  fakeEngineDeps(sql, {
    files,
    now: () => now,
    env: { get: (name) => name === `SERVICE_RESULT` ? `success` : undefined },
    runsDir: RUNS_DIR,
  })

/**
 * Starts a run named `name` in `cwd` at `at`, by default as a review run starts (read mode, the
 * review's tools), then gives it `status` and `cost` when given.
 */
async function run(
  sql: postgres.Sql,
  { name = `review`, cwd = SEED, at = T0, status, cost, mode = RunMode.Read, allow }: {
    name?: string
    cwd?: string
    at?: Date
    status?: RunStatus
    cost?: number
    mode?: RunMode
    allow?: string[]
  } = {},
): Promise<string> {
  const outcome = await start(engine(sql, at), {
    name,
    mode,
    model: `haiku`,
    effort: `low`,
    cwd,
    deadlineSec: 60,
    budgetMicros: REVIEW_BUDGET_MICROS,
    maxTurns: 5,
    allow: allow ?? reviewAllow(`seed`),
    brief: `x`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const { id } = outcome.body.output as { id: string }
  if (status !== undefined) {
    await sql`UPDATE runs SET status = ${status}, ended_at = started_at,
      cost_micros = ${cost ?? 0} WHERE id = ${id}`
  }
  return id
}

/** The review command on `sql` at `now`, wired as `engine:review` wires it, the signals faked. */
function review(
  sql: postgres.Sql,
  now: Date,
  files = fakeFiles(),
  signals = () => Promise.resolve({ code: 0, text: `written` }),
) {
  return reviewCli([], {
    oldEngineState: () => Promise.resolve(`inactive\n`),
    deployRefusal: () => Promise.resolve(null),
    ...reviewReads(sql, () => now),
    reviews: () => readProjectReviews(sql),
    readText: (path) => Promise.resolve(path.endsWith(`/${SIGNALS_BRIEF}`) ? BRIEF : null),
    push: () => Promise.resolve({ sent: true, detail: `sent` }),
    siteHost: () => Promise.resolve(null),
    exists: () => Promise.resolve(true),
    signals,
    start: (input) => start(engine(sql, now, files), input),
    ask: () => Promise.reject(new Error(`the job asked claude`)),
    now: () => now,
    home: HOME,
  })
}

/** The direction command on `sql` at {@link T0}, over one fake direction file. */
function direction(sql: postgres.Sql, repo = `acme/seed`) {
  const git: Record<string, string> = {
    "ls-tree": `directions/seed.md\n`,
    show: `repos: ${repo}\n`,
  }
  const github = fakeGh()
  github.renames.set(`acme/old`, `acme/new`)
  return directionCli([], {
    oldEngineState: () => Promise.resolve(`inactive\n`),
    deployRefusal: () => Promise.resolve(null),
    ...directionReads(sql, () => T0, ghCli(github.exec)),
    git: ([, , verb]) => Promise.resolve({ code: 0, text: git[verb] ?? `` }),
    readText: () => Promise.resolve(BRIEF),
    push: () => Promise.resolve({ sent: true, detail: `sent` }),
    exists: () => Promise.resolve(true),
    start: (input) => start(engine(sql, T0), input),
    ask: () => Promise.reject(new Error(`the job asked claude`)),
    now: () => T0,
  })
}

// #2653: the account belongs to the registered project even after a repository rename.
for (
  const [repo, project, folder] of [
    [`acme/new`, `old`, `old`],
    [REPO, `ringmaster`, `issuemill`],
    [`acme/seed`, `seed`, `seed`],
  ]
) {
  Deno.test(`the weekly review of ${repo} starts on ${project}'s account`, async () => {
    await withSchema(async (sql) => {
      await sql`INSERT INTO queue_projects (project, updated_at) VALUES (${project}, ${T0})
        ON CONFLICT DO NOTHING`
      await onAccount(sql, project, DEFAULT_ACCOUNT)
      const result = await direction(sql, repo)
      expect(result.text).toContain(`(${project}): started`)
      expect(result.code).toBe(0)
      expect(await sql`SELECT cwd, account FROM runs`).toEqual([
        { cwd: `${TEST_INSTALL.codeRoot}/${folder}`, account: DEFAULT_ACCOUNT },
      ])
    })
  })
}

Deno.test(`the weekly review skips a different owner's repository with the same name`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, updated_at) VALUES ('seed', ${T0})`
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    const result = await direction(sql, `elsewhere/seed`)
    expect(result.code).toBe(0)
    expect(result.text).toContain(`skipped: no registered project`)
    expect(await sql`SELECT id FROM runs`).toHaveLength(0)
  })
})

/** What the review and the direction command answer at {@link T0}, and the names of all runs. */
async function bothJobs(sql: postgres.Sql) {
  const texts = [(await review(sql, T0)).text, (await direction(sql)).text]
  const runs = await sql<{ name: string }[]>`SELECT name FROM runs ORDER BY name`
  return { texts, runs: runs.map((run) => run.name) }
}

Deno.test(`the own pause stops the project review and the direction run, which start without it`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, updated_at) VALUES ('seed', ${T0})`
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`
    await sql`INSERT INTO engine_pause (reason) VALUES ('paused by hand')`
    expect(await bothJobs(sql)).toEqual({
      texts: [`review: paused: paused by hand`, `direction: paused: paused by hand`],
      runs: [],
    })
    await sql`DELETE FROM engine_pause`
    expect((await bothJobs(sql)).runs).toEqual([DIRECTION_NAME, `review`])
  })
})

Deno.test(`a group at its daily limit stops the project review and the direction run, which start below it`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, updated_at) VALUES ('seed', ${T0})`
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`
    await sql`UPDATE group_daily_limits SET usd = 5`
    await run(sql, { name: `sample`, status: RunStatus.Done, cost: 5_000_000 })
    const held = `group ${ENGINE_GROUP} spent $5.00 today, its $5 daily limit`
    expect(await bothJobs(sql)).toEqual({
      texts: [`review seed: ${held}`, `direction seed (seed): ${held}`],
      runs: [`sample`],
    })
    await sql`UPDATE group_daily_limits SET usd = 1000`
    expect((await bothJobs(sql)).runs).toEqual([DIRECTION_NAME, `review`, `sample`])
  })
})

Deno.test(`the review switch's table keeps one row per project whose review is on`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO project_reviews (project, updated_by)
      VALUES (${`seed`}, 1), (${`ledger`}, 1)`
    expect(await readProjectReviews(sql)).toEqual([`ledger`, `seed`])
    expect(await readProjectReview(sql, `seed`)).toBe(true)
    expect(await readProjectReview(sql, `ringmaster`)).toBe(false)
    await expect(
      sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`,
    ).rejects.toThrow(/duplicate/)
  })
})

Deno.test(`the last review counts only review runs in that checkout that did not fail or hit the limit`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await onAccount(sql, `ledger`, DEFAULT_ACCOUNT)
    const { lastReview } = reviewReads(sql, () => T0)
    expect(await lastReview(SEED)).toBeNull()
    await run(sql, { name: `retro`, at: new Date(T0.getTime() - HOUR) })
    await run(sql, { cwd: `${TEST_INSTALL.codeRoot}/ledger`, at: new Date(T0.getTime() - HOUR) })
    await run(sql, { at: new Date(T0.getTime() - 2 * HOUR), status: RunStatus.Failed })
    await run(sql, { at: new Date(T0.getTime() - 3 * HOUR), status: RunStatus.Limited })
    expect(await lastReview(SEED)).toBeNull()
    await run(sql, { at: new Date(T0.getTime() - 5 * HOUR), status: RunStatus.Done })
    expect(await lastReview(SEED)).toEqual(new Date(T0.getTime() - 5 * HOUR))
  })
})

Deno.test(`the day's review cost sums finished reviews' cost and running ones' budget, from the engine day's start`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    const { dayCost } = reviewReads(sql, () => T0)
    expect(await dayCost()).toBe(0)
    await run(sql, { at: new Date(T0.getTime() - HOUR), status: RunStatus.Done, cost: 700_000 })
    await run(sql, { at: new Date(T0.getTime() - 2 * HOUR) })
    // T0 is 07:00 in the installation's zone, so this one ran late yesterday evening.
    await run(sql, { at: new Date(T0.getTime() - 8 * HOUR), status: RunStatus.Done, cost: 9 })
    await run(sql, { name: `retro`, at: T0, status: RunStatus.Done, cost: 5_000_000 })
    expect(await dayCost()).toBe(700_000 + REVIEW_BUDGET_MICROS)
  })
})

Deno.test(`the last direction review counts only direction reviews in that checkout that did not fail or hit the limit`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await onAccount(sql, `ledger`, DEFAULT_ACCOUNT)
    const { lastDirectionReview } = directionReads(sql, () => T0, ghCli(fakeGh().exec))
    const name = DIRECTION_NAME
    await run(sql, { at: new Date(T0.getTime() - HOUR) })
    await run(sql, { name, cwd: `${TEST_INSTALL.codeRoot}/ledger`, at: T0 })
    await run(sql, { name, at: new Date(T0.getTime() - 24 * HOUR), status: RunStatus.Failed })
    await run(sql, { name, at: new Date(T0.getTime() - 25 * HOUR), status: RunStatus.Limited })
    expect(await lastDirectionReview(SEED)).toBeNull()
    await run(sql, { name, at: new Date(T0.getTime() - 120 * HOUR), status: RunStatus.Done })
    expect(await lastDirectionReview(SEED)).toEqual(new Date(T0.getTime() - 120 * HOUR))
  })
})

Deno.test(`the week's direction cost sums finished direction reviews' cost and running ones' budget, for 7 days`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    const { weekCost } = directionReads(sql, () => T0, ghCli(fakeGh().exec))
    const name = DIRECTION_NAME
    expect(await weekCost()).toBe(0)
    await run(sql, {
      name,
      at: new Date(T0.getTime() - 6 * 24 * HOUR),
      status: RunStatus.Done,
      cost: 3_100_000,
    })
    await run(sql, { name, at: new Date(T0.getTime() - HOUR) })
    await run(sql, {
      name,
      at: new Date(T0.getTime() - 8 * 24 * HOUR),
      status: RunStatus.Done,
      cost: 9,
    })
    await run(sql, { at: T0, status: RunStatus.Done, cost: 5_000_000 })
    expect(await weekCost()).toBe(3_100_000 + REVIEW_BUDGET_MICROS)
  })
})

Deno.test(`a run named review that is not a review run (write mode, or no review push) counts neither as the last review nor toward the cap`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    const { lastReview, dayCost } = reviewReads(sql, () => T0)
    const unmarked = [
      { mode: RunMode.Write },
      { allow: reviewAllow(`seed`).filter((rule) => !rule.includes(`agent-run push`)) },
    ]
    const at = new Date(T0.getTime() - HOUR)
    for (const shape of unmarked) {
      await run(sql, { ...shape, at })
      await run(sql, { ...shape, at, status: RunStatus.Done, cost: 9 })
    }
    expect(await lastReview(SEED)).toBeNull()
    expect(await dayCost()).toBe(0)
  })
})

/**
 * Waits until `check` holds while `first` runs. Throws the error of `first`, or `never` when it
 * ends or 30 s pass without `check` holding.
 */
async function whileRunning(
  first: Promise<unknown>,
  check: () => boolean | Promise<boolean>,
  never: string,
) {
  const deadline = Date.now() + 30_000
  while (!await check()) {
    const ended = await Promise.race([
      first.then(() => true),
      new Promise<boolean>((ok) => setTimeout(() => ok(false), 10)),
    ])
    if (!await check() && (ended || Date.now() > deadline)) throw new Error(never)
  }
}

Deno.test(`two reviews of one project run one after the other inside the lock`, async () => {
  await withSchema(async (sql) => {
    const { exclusive } = reviewReads(sql, () => T0)
    const order: string[] = []
    let release = () => {}
    const held = new Promise<void>((resolve) => release = resolve)
    const first = exclusive(`seed`, async () => {
      order.push(`first in`)
      await held
      order.push(`first out`)
    })
    await whileRunning(first, () => order.length > 0, `the first review never entered the lock`)
      .catch((error) => {
        release()
        throw error
      })
    const second = exclusive(`seed`, () => Promise.resolve(order.push(`second in`)))
    const blocked = async () =>
      (await sql`SELECT 1 FROM pg_locks JOIN pg_stat_activity USING (pid)
        WHERE locktype = 'advisory' AND NOT granted
          AND application_name = current_setting('application_name')`).length > 0
    await whileRunning(second, blocked, `the second review never waited for the lock`)
      .catch((error) => {
        release()
        throw error
      })
    expect(order).toEqual([`first in`])
    release()
    await Promise.all([first, second])
    expect(order).toEqual([`first in`, `first out`, `second in`])
  })
})

Deno.test(`reviews of different projects do not wait on each other`, async () => {
  await withSchema(async (sql) => {
    const { exclusive } = reviewReads(sql, () => T0)
    let release = () => {}
    const held = new Promise<void>((resolve) => release = resolve)
    let entered = false
    const first = exclusive(`seed`, async () => {
      entered = true
      await held
    })
    await whileRunning(first, () => entered, `the held review never entered the lock`)
      .catch((error) => {
        release()
        throw error
      })
    expect(await exclusive(`ledger`, () => Promise.resolve(`ran`))).toBe(`ran`)
    release()
    await first
  })
})

Deno.test(`two jobs started at the same moment start one review`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`
    // Each job's signals task waits until both jobs passed their stop check, or one second: without
    // the lock both pass it before either starts, with it the second waits for the first's start.
    let arrived = 0
    const both = async () => {
      arrived++
      const until = Date.now() + 1_000
      while (arrived < 2 && Date.now() < until) await new Promise((ok) => setTimeout(ok, 10))
      return { code: 0, text: `written` }
    }
    const outcomes = await Promise.all([
      review(sql, T0, fakeFiles(), both),
      review(sql, T0, fakeFiles(), both),
    ])
    expect(outcomes.map((outcome) => outcome.code)).toEqual([0, 0])
    expect(outcomes.filter((outcome) => outcome.text.includes(`started`)).length).toBe(1)
    expect(outcomes.filter((outcome) => outcome.text.includes(`one already ran`)).length).toBe(1)
    const [{ count }] = await sql`SELECT count(*)::int AS count FROM runs`
    expect(count).toBe(1)
  })
})

Deno.test(`the job starts one review run in the project's checkout, then holds it for 20 hours`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`
    const files = fakeFiles()
    const outcome = await review(sql, T0, files)
    expect(outcome.code).toBe(0)
    expect(outcome.text).toMatch(/^review seed: started \{"id":"/)
    const [row] = await sql`SELECT id, name, mode, cwd, budget_micros FROM runs`
    expect(row).toMatchObject({ name: `review`, mode: RunMode.Read, cwd: SEED })
    expect(Number(row.budget_micros)).toBe(REVIEW_BUDGET_MICROS)
    const brief = files.text(runFiles(RUNS_DIR, row.id).prompt) ?? ``
    expect(brief.startsWith(BRIEF)).toBe(true)
    expect(brief).toContain(`Project \`seed\``)
    const later = new Date(T0.getTime() + 19 * HOUR)
    expect(await review(sql, later)).toEqual({
      code: 0,
      text: `review seed: one already ran at ${T0.toISOString()}`,
    })
  })
})

Deno.test(`the last start of each checkout's review counts a newer failed or limited run, and no other run`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await onAccount(sql, `ledger`, DEFAULT_ACCOUNT)
    const { lastStarts } = reviewReads(sql, () => T0)
    const ledger = `${TEST_INSTALL.codeRoot}/ledger`
    const ago = (hours: number) => new Date(T0.getTime() - hours * HOUR)
    expect(await lastStarts()).toEqual(new Map())
    await run(sql, { at: ago(50), status: RunStatus.Done })
    await run(sql, { at: ago(30), status: RunStatus.Failed })
    await run(sql, { cwd: ledger, at: ago(40), status: RunStatus.Limited })
    await run(sql, { name: `retro`, at: ago(1) })
    await run(sql, { cwd: ledger, at: ago(1), mode: RunMode.Write })
    expect(await lastStarts()).toEqual(new Map([[SEED, ago(30)], [ledger, ago(40)]]))
  })
})

/** Four projects with their review on, and one daily job at a time over them. */
async function withFourProjects(
  check: (day: (at: Date) => Promise<string[]>) => Promise<void>,
): Promise<void> {
  await withSchema(async (sql) => {
    const projects = [`apex`, `ledger`, `mill`, `seed`]
    for (const project of projects) {
      await onAccount(sql, project, DEFAULT_ACCOUNT)
      await sql`INSERT INTO project_reviews (project, updated_by) VALUES (${project}, 1)`
    }
    /** One daily job at `at`: each line's project and whether it started, then its runs finish. */
    await check(async (at) => {
      const { text } = await review(sql, at)
      await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = started_at,
        cost_micros = ${REVIEW_BUDGET_MICROS} WHERE status = ${RunStatus.Running}`
      return text.replace(/started \{.*\}/g, `started`)
        .replace(/one already ran at .*/g, `already ran`)
        .replace(/today's reviews cost .*/g, `no money left`).split(`\n`)
    })
  })
}

Deno.test(`with the day's money for three of four projects, the next day starts with the one skipped`, async () => {
  await withFourProjects(async (day) => {
    // The timer fires at 07:00 (T0) and the runs start seconds later.
    expect(await day(new Date(T0.getTime() + 5_000))).toEqual([
      `review apex: started`,
      `review ledger: started`,
      `review mill: started`,
      `review seed: no money left`,
    ])
    expect(await day(new Date(T0.getTime() + 24 * HOUR))).toEqual([
      `review seed: started`,
      `review apex: started`,
      `review ledger: started`,
      `review mill: no money left`,
    ])
  })
})

Deno.test(`after a job caught up at noon, the next morning still reviews the project it skipped`, async () => {
  await withFourProjects(async (day) => {
    expect((await day(new Date(T0.getTime() + 5 * HOUR))).at(-1)).toBe(`review seed: no money left`)
    expect(await day(new Date(T0.getTime() + 24 * HOUR))).toEqual([
      `review seed: started`,
      `review apex: already ran`,
      `review ledger: already ran`,
      `review mill: already ran`,
    ])
  })
})
