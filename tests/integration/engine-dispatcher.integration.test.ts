import { withDeadline } from "@spy4x/server/healthcheck"
import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { limitHold, Provider, REPO, RunMode, RunPlace } from "@domain/engine"
import { UserRole } from "@domain/identity"
import {
  accountHeld,
  applyDone,
  claimItem,
  claimParked,
  claimPlan,
  DecisionKind,
  doneKey,
  expireClaims,
  ghCli,
  type GitHub,
  giveBackItem,
  hostMilestoneDeps,
  hostTickOutage,
  hostTroubleDeps,
  insertDecisions,
  launchClaims,
  LEAD_LEASE_MS,
  leadBriefText,
  LeadState,
  type LoadSignals,
  mainWatch,
  MERGE_PR_FIELDS,
  mergeStep,
  milestonePushes,
  NO_WHY,
  noLeadRoom,
  PLAN_MIN_GAP_MS,
  PLAN_RELATIONS_MAX,
  planBriefText,
  projectOf,
  type QueueItem,
  QueueStatus,
  readBriefItem,
  readDiagnoses,
  readItems,
  readParked,
  readRelations,
  readSignals,
  recover,
  RedAct,
  redHeads,
  rescueRun,
  runTick,
  saveDiagnoses,
  saveItem,
  saveUnlessChanged,
  type SettleDeps,
  type SettleEndedDeps,
  settleEndedRuns,
  settleRun,
  sqlMarks,
  sqlStandstillStore,
  startDecided,
  type StarterDeps,
  startingPass as passUntilStarts,
  startRoom,
  stuckKey,
  tick,
  tickCli,
  unrecordedRefusals,
  USAGE_READ_EVERY_MS,
  usageRefresher,
  usageStore,
  watchedRepos,
  withTickLock,
} from "@server/engine-queue/+lib.ts"
import { type CheckoutPorts, runningRuns } from "@server/engine-queue/close-out.ts"
import { afterChain, LAUNCH_DEADLINE_MS, mergePass } from "@server/engine-queue/dispatcher.ts"
import { NO_ROOM, NO_RULE } from "@server/engine-queue/merge-green.ts"
import { storePullSteps } from "@server/engine-queue/pull-steps.ts"
import { addLesson, BRIEF_LESSON_KINDS, lessonKinds } from "@server/engine-lessons/+lib.ts"
import { answerRow } from "@server/engine-asks/answers.ts"
import { askWaitingRow, readWaiting, triageRequest } from "@server/engine-overview/waiting.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import {
  addEvent,
  QuotaSource,
  readEvents,
  RunEventKind,
  RunStatus,
  saveUsage,
  start,
  type StartInput,
  STATUS_NAMES,
  STOP_TIMEOUT_SEC,
  type UsageReading,
  type UsageWindow,
} from "@server/engine-runs/+lib.ts"
import {
  rateLimitLine,
  SESSION_RESETS_AT,
  WEEKLY_RESETS_AT,
} from "@server/engine-runs/testing/sample.ts"
import { type Push, type Pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { type FakeGh, fakeGh, issueListRepo } from "@server/engine-queue/testing/fake-gh.ts"
import { fakeCi, pipelineOf, pipelineUrl } from "@server/engine-queue/testing/fake-ci.ts"
import { conditions, NO_FACTS, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { landsFirst } from "./lands-first.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"
import {
  accountInGroup,
  ENGINE_GROUP,
  engineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { readGroupHolds } from "@server/engine-settings/+lib.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"

/**
 * The dispatcher (docs/queue-dispatch.md, "When a pass runs") on a real Postgres with the mirror's
 * tables and the queue's, with a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

/** A pass, then its after part, as the dispatcher's merge chain runs it once the pass ends. */
async function startingPass(...args: Parameters<typeof passUntilStarts>): Promise<void> {
  const after = await passUntilStarts(...args)
  await after?.()
}

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const AFTER_LEASE = new Date(NOW.getTime() + LEAD_LEASE_MS)
const ISSUE = `acme/shop#1`

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

/** Registers `repo` on `personal`, with a lead limit row of `leads` unless it is `null`. */
async function project(sql: postgres.Sql, repo: string, leads: number | null) {
  const name = repo.split(`/`)[1]
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, 0)`
  await sql`INSERT INTO projects_added (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, 0)`
  await onAccount(sql, name, `personal`)
  if (leads !== null) {
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES (${name}, ${leads}, ${NOW})`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
      VALUES (${name}, ${leads}, ${NOW})`
  }
}

/** Records that the host has a token file for `personal`, as the dispatcher does. */
const signedIn = (sql: postgres.Sql) =>
  sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`

/**
 * A low usage reading of `personal` taken at `at`, with its sign-in, which a live project's pass
 * needs to start anything on that account.
 */
async function freshUsage(sql: postgres.Sql, at: Date) {
  await signedIn(sql)
  await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
    VALUES ('personal', 10, 10, ${at})
    ON CONFLICT (account) DO UPDATE
      SET session = excluded.session, weekly = excluded.weekly, read_at = excluded.read_at`
}

/** Adds a run of the old engine on shop. */
async function run(sql: postgres.Sql, id: string, mode: number, status = `running`) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, project)
    VALUES (${id}, 'lead', ${mode}, 'opus', 'medium', '/home/u/sync/code', 600, 1000000, 10,
      '[]', ${NOW}, ${status}, 'shop')`
}

Deno.test(`the signals count running lead and planning runs against the mirror's limits`, async () => {
  await withSchema(async (sql) => {
    expect(await readSignals(sql)).toEqual({ leads: [], settings: `[[],[],[],[]]`, free: false })
    // A registered project with no limit row has 0 leads, as the tick reads it.
    await project(sql, `acme/oko`, null)
    expect((await readSignals(sql)).free).toBe(false)
    await project(sql, `acme/shop`, 2)
    expect((await readSignals(sql)).free).toBe(true)
    const [lead, plan] = [uuidV7(), uuidV7()]
    await run(sql, lead, 3)
    await run(sql, uuidV7(), 1)
    await run(sql, uuidV7(), 3, `done`)
    expect(await readSignals(sql)).toMatchObject({ leads: [lead], free: true })
    await run(sql, plan, 4)
    expect(await readSignals(sql)).toMatchObject({ leads: [lead, plan], free: false })
    const before = (await readSignals(sql)).settings
    await sql`INSERT INTO engine_meta (key, value) VALUES ('usage_cache', '{}')`
    expect((await readSignals(sql)).settings).toBe(before)
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    expect((await readSignals(sql)).settings).not.toBe(before)
  })
})

Deno.test(`with a live project, the signals read the own pause and lead limits`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    expect((await readSignals(sql)).free).toBe(true)
    // The mirror's copy freezes when the old engine stops, so it must not slow the passes.
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'old engine stopped')`
    expect((await readSignals(sql)).free).toBe(true)
    await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
    expect((await readSignals(sql)).free).toBe(false)
    await sql`DELETE FROM engine_pause`
    await sql`UPDATE project_lead_limits SET max_leads = 0, updated_by = 1 WHERE project = 'shop'`
    expect((await readSignals(sql)).free).toBe(true)
    await sql`UPDATE project_lead_limits SET max_leads = 1 WHERE project = 'shop'`
    await run(sql, uuidV7(), RunMode.Lead)
    expect((await readSignals(sql)).free).toBe(false)
    // A project added here has a slot through the limit set here.
    await sql`INSERT INTO projects_added (name, repo) VALUES ('oko', 'acme/oko')`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('oko', 1, 1)`
    expect((await readSignals(sql)).free).toBe(true)
  })
})

Deno.test(`with a live project, the signals obey the own ceiling over the mirrored one, and its 0 is none`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 2)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await run(sql, uuidV7(), 3)
    await sql`INSERT INTO engine_meta (key, value) VALUES ('max_leads', '1')`
    expect((await readSignals(sql)).free).toBe(true)
    await sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (1, 1)`
    expect((await readSignals(sql)).free).toBe(false)
    await sql`UPDATE engine_ceiling SET max_leads = 2`
    expect((await readSignals(sql)).free).toBe(true)
    await sql`UPDATE engine_ceiling SET max_leads = 0`
    expect((await readSignals(sql)).free).toBe(true)
  })
})

Deno.test(`with no live project, the signals ignore the own pause and lead limits`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
    await sql`UPDATE project_lead_limits SET max_leads = 0, updated_by = 1 WHERE project = 'shop'`
    expect((await readSignals(sql)).free).toBe(true)
  })
})

Deno.test(`with a live project, a read without the own pause table throws`, async () => {
  await withFreshSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await sql`DROP TABLE engine_pause`
    await expect(readSignals(sql)).rejects.toThrow(`engine_pause`)
  })
})

Deno.test(`a read of a mirror without its tables throws`, async () => {
  await withFreshSchema(async (sql) => {
    await sql`DROP TABLE engine_project_limits CASCADE`
    await expect(readSignals(sql)).rejects.toThrow(`engine_project_limits`)
  })
})

/** A fake `gh` with one open p1 issue on shop. */
function shopGh() {
  const fake = fakeGh()
  fake.issues.set(`acme/shop`, [issue(1, [`p1-critical`])])
  for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
  fake.views.set(`acme/shop#1`, fake.view(issue(1, [`p1-critical`]), `acme/shop`))
  // A green main, so a live pass's red-main step (`live-red-main.ts`) logs nothing.
  fake.mainCommits.set(`acme/shop`, [{ oid: `c`.repeat(40), state: `SUCCESS`, contexts: [] }])
  return fake
}

/** A starter on `sql` whose old engine is stopped; `onStart` runs in place of the lifecycle. */
function starter(sql: postgres.Sql, onStart: (input: StartInput) => Promise<void>) {
  const calls = { state: 0 }
  const deps: StarterDeps = {
    oldEngineState: () => {
      calls.state++
      return Promise.resolve(`inactive\n`)
    },
    deployRefusal: () => Promise.resolve(null),
    leadBrief: () => Promise.resolve(`The brief.`),
    readItem: (ref) => readBriefItem(sql, ref),
    claim: (ref, runId, leaseUntil, now) => claimItem(sql, ref, runId, leaseUntil, now),
    giveBack: (runId) => giveBackItem(sql, runId, NOW),
    readParked: (id) => readParked(sql, id),
    claimParked: (parkedId, runId, now) => claimParked(sql, parkedId, runId, now),
    ...launchClaims(sql, sql, fakeRunner()),
    planBrief: () => Promise.resolve(`The plan brief.`),
    claimPlan: (repo, refs, now) => claimPlan(sql, repo, refs, now),
    readRelations: (refs) => readRelations(sql, refs),
    readThreads: () => Promise.resolve([]),
    closeDeadRuns: () => Promise.resolve(),
    signals: { pressure: () => Promise.resolve(null), ciPending: () => Promise.resolve(null) },
    openLessons: () => lessonKinds(sql, BRIEF_LESSON_KINDS),
    start: async (input) => {
      await onStart(input)
      return { code: 0, body: { success: true, output: { id: `run-1` } } }
    },
    now: () => NOW,
    home: `/home/me`,
    log: () => {},
  }
  return { deps, calls }
}

Deno.test(`a pass in shadow mode records would_start, runs only gh and starts nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    const fake = shopGh()
    const log: string[] = []
    const started: StartInput[] = []
    const { deps, calls } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(fake.exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    const rows = await sql<{ kind: number }[]>`SELECT kind FROM tick_decisions`
    expect(rows.some((row) => row.kind === DecisionKind.WouldStart)).toBe(true)
    expect(rows.some((row) => row.kind === DecisionKind.Start)).toBe(false)
    expect(started).toEqual([])
    expect(calls.state).toBe(0)
    expect(fake.calls.length).toBeGreaterThan(0)
    expect(fake.calls.filter((argv) => argv[0] !== `gh`)).toEqual([])
    expect(log.length).toBe(1)
    expect(log[0]).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
  })
})

Deno.test(`a merge step finishes before its blocked save reports a lock failure`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const events: string[] = []
    const failure = Promise.withResolvers<void>()
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE pull_steps`
      await mergeStep(`acme/shop`, {
        deps: { ...tickDeps(sql, NOW), github: ghCli(gatePassedGh().exec) },
        starter: starter(sql, () => Promise.resolve()).deps,
        log(line) {
          if (!line.includes(`pull steps not saved`)) return
          events.push(line)
          failure.resolve()
        },
        ci: fakeCi(),
        mergeMain: () => Promise.reject(new Error(`no merge of main`)),
        checkouts: null,
        signal: new AbortController().signal,
      })
      events.push(`finished`)
      await withDeadline(failure.promise, 10000, () => {})
      expect(events).toEqual([`finished`, `dispatcher: pull steps not saved: database error`])
    })
  })
})

Deno.test(`a live project's run starts only after the tick's transaction has committed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await freshUsage(sql, NOW)
    const seen: { kinds: number[]; brief: string }[] = []
    const { deps } = starter(sql, async (input) => {
      // Another connection of the pool sees only what the tick has committed.
      const rows = await sql<{ kind: number }[]>`
        SELECT kind FROM tick_decisions WHERE issue = 'acme/shop#1'`
      seen.push({ kinds: rows.map((row) => row.kind), brief: input.brief })
    })
    const log: string[] = []
    await startingPass(
      {
        sql,
        github: ghCli(shopGh().exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    expect(seen.length).toBe(1)
    expect(seen[0].kinds).toEqual([DecisionKind.Start])
    expect(seen[0].brief).toContain(`## Your issue\n\n- Issue: acme/shop#1\n- Title: `)
    expect(log.length).toBe(1)
    expect(log[0]).toMatch(/^dispatcher: tick [0-9a-f-]{36}: 1 start/)
  })
})

Deno.test(`a started lead run's brief says why now and carries the open lessons from Postgres`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await freshUsage(sql, NOW)
    await addLesson(sql, NOW, {
      kind: `slow-ci`,
      minutes: 13,
      tokens: null,
      detail: `CI took 13 minutes`,
      runId: null,
    })
    const briefs: string[] = []
    const { deps } = starter(sql, (input) => {
      briefs.push(input.brief)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(shopGh().exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      () => {},
    )
    expect(briefs.length).toBe(1)
    expect(briefs[0]).toMatch(/\n- Why now: next in the queue: [^\n]+\n/)
    expect(briefs[0].split(`\n\n## Open lessons\n\n`)[1]).toBe(
      `- slow-ci: 1 open, 13 min, newest ${
        NOW.toISOString().slice(0, 10)
      }. Newest: "CI took 13 minutes"`,
    )
  })
})

Deno.test(`a pass that starts a lead run reads each load signal once, for the tick and the brief`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await freshUsage(sql, NOW)
    const reads = { pressure: 0, ciPending: 0 }
    const counted: LoadSignals = {
      pressure: () => {
        reads.pressure++
        return Promise.resolve(5)
      },
      ciPending: () => {
        reads.ciPending++
        return Promise.resolve(2)
      },
    }
    const briefs: string[] = []
    const { deps } = starter(sql, (input) => Promise.resolve(void briefs.push(input.brief)))
    await startingPass(
      {
        sql,
        github: ghCli(shopGh().exec),
        now: () => NOW,
        signals: counted,
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      { ...deps, signals: counted },
      () => {},
    )
    expect(briefs.length).toBe(1)
    expect(reads).toEqual({ pressure: 1, ciPending: 1 })
  })
})

Deno.test(`a failed pass logs the tick's error, starts nothing and throws nothing`, async () => {
  await withFreshSchema(async (sql) => {
    await sql`DROP TABLE tick_decisions`
    const log: string[] = []
    const started: StartInput[] = []
    const { deps, calls } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(fakeGh().exec),
        now: () => NOW,
        signals: signals(null, null),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    expect(log.length).toBe(1)
    expect(log[0]).toBe(`dispatcher: tick failed: database error`)
    expect(started).toEqual([])
    expect(calls.state).toBe(0)
  })
})

/** Sets shop off shadow mode, with room for one lead. */
async function liveShop(sql: postgres.Sql) {
  await project(sql, `acme/shop`, 1)
  await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, updated_at)
    VALUES ('shop', FALSE, TRUE, ${NOW})`
}

for (
  const [count, fail, recheck] of [[3, false, true], [3, true, false], [2, false, false]] as const
) {
  Deno.test(`#3011 recheck after a capped launch (${count} candidates, failure ${fail})`, async () => {
    await withSchema(async (sql) => {
      await project(sql, `acme/shop`, 4)
      await sql`INSERT INTO queue_projects (project, shadow, updated_at)
        VALUES ('shop', FALSE, ${NOW})`
      await freshUsage(sql, NOW)
      const fake = shopGh()
      for (let n = 2; n <= count; n++) {
        const candidate = issue(n, [`p1-critical`])
        fake.issues.get(`acme/shop`)!.push(candidate)
        fake.views.set(`acme/shop#${n}`, fake.view(candidate, `acme/shop`))
      }
      let attempts = 0
      const { deps } = starter(sql, async (input) => {
        if (input.mode !== RunMode.Lead) return
        attempts++
        if (fail) throw new Error(`launch failed`)
      })
      const after = await passUntilStarts(
        { ...tickDeps(sql, NOW), github: ghCli(fake.exec) },
        deps,
        () => {},
      )
      expect(attempts).toBe(2)
      expect(after?.recheck).toBe(recheck)
    })
  })
}

Deno.test(`a pass whose every start fails sends the standstill notice`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const hours = new Date(NOW.getTime() - 4 * 60 * 60_000)
    await sqlStandstillStore(sql, () => NOW).start(await engineGroup(sql), hours, {
      key: `old`,
      text: `old`,
    })
    const { deps } = starter(sql, () => Promise.reject(new Error(`no unit for you`)))
    const pushes: Push[] = []
    await startingPass(tickDeps(sql, NOW), deps, () => {}, undefined, (push) => {
      pushes.push(push)
      return Promise.resolve({ sent: true, detail: `sent` })
    })
    const stretches = await sql`SELECT ended_at FROM engine_standstills`
    expect(stretches.map((row) => row.ended_at)).toEqual([null])
    expect(pushes.map((push) => push.body.includes(`: no unit for you`))).toEqual([true])
  })
})

/** A tick on `sql` at `at`, reading the one open issue of {@link shopGh}. */
const tickDeps = (sql: postgres.Sql, at: Date) => ({
  sql,
  github: ghCli(shopGh().exec),
  now: () => at,
  signals: signals(),
  conditions: conditions(),
  scan: () => Promise.resolve(true),
})

/** One pass at `at`, whose tick must succeed; answers the lines it logged. */
async function passAt(sql: postgres.Sql, at: Date, deps: StarterDeps): Promise<string[]> {
  const log: string[] = []
  await freshUsage(sql, at)
  await startingPass(tickDeps(sql, at), { ...deps, now: () => at }, (text) => log.push(text))
  // A paused pass logs why its release steps wait after the tick's line, and a pass may open,
  // change the cause of or end a group's standstill stretch. A `standstill: failed:` line stays.
  const rest = log.filter((line) =>
    !line.startsWith(`dispatcher: release steps wait: `) &&
    !/^standstill: [^:]+: (opened: |cause: |ended$)/.test(line)
  )
  expect(rest.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
  return log
}

/**
 * A refresher on `sql` at `now` whose ping prints a weekly-only `rate_limit_event` (the shape of
 * `WEEKLY_ONLY_LINE`): `weekly`% of the week, resetting at `resetsAt`.
 */
const refresherAt = (sql: postgres.Sql, weekly: number, now = NOW, resetsAt = WEEKLY_RESETS_AT) =>
  usageRefresher({
    run: () =>
      Promise.resolve({
        success: true,
        code: 0,
        stderr: ``,
        stdout: `${
          JSON.stringify({
            type: `rate_limit_event`,
            rate_limit_info: {
              unifiedWindows: {
                seven_day: { utilization: weekly / 100, resetsAt: resetsAt.getTime() / 1000 },
              },
            },
          })
        }\n`,
      }),
    store: usageStore(sql),
    now: () => now,
  })

/** Saves the usage a run of `account` reported in a real event line at `session` (a fraction). */
const runReported = (sql: postgres.Sql, account: string, session: number, at = NOW) =>
  saveUsage(sql, account, readEvents([rateLimitLine(session)]).limits!, at, QuotaSource.RunStream)

Deno.test(`a run's reading is stored, and a live tick starts at 99% of the session`, async () => {
  const start = [[DecisionKind.Start, `next in the queue: p1`]]
  const cases = [
    [`personal`, 0.2, start],
    [`personal`, 0.99, start],
    [`neatsoft`, 0.99, start],
  ] as const
  for (const [account, session, expected] of cases) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await sql`INSERT INTO engine_accounts (account) VALUES (${account})`
      if (account !== `personal`) {
        await onAccount(sql, `shop`, account)
      }
      await runReported(sql, account, session)
      // A reading younger than 6 minutes: the fallback makes no call and writes nothing.
      await refresherAt(sql, 80)()
      const { deps } = starter(sql, () => Promise.resolve())
      await startingPass(tickDeps(sql, NOW), { ...deps, now: () => NOW }, () => {})
      expect(
        await sql`SELECT account, session, weekly, session_resets_at, weekly_resets_at,
        read_at FROM engine_usage`,
      ).toEqual([{
        account,
        session: Math.round(session * 100),
        weekly: 27,
        session_resets_at: SESSION_RESETS_AT,
        weekly_resets_at: WEEKLY_RESETS_AT,
        read_at: NOW,
      }])
      const rows = await sql<{ kind: number; reason: string }[]>`
        SELECT kind, reason FROM tick_decisions ORDER BY kind`
      expect(rows.map((row) => [row.kind, row.reason])).toEqual(expected)
    })
  }
})

Deno.test(`the weekly fallback keeps a run's session until its window resets`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // Only an account signed in to Claude Code on the host is pinged.
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal')`
    await runReported(sql, `personal`, 0.92, new Date(NOW.getTime() - USAGE_READ_EVERY_MS))
    await refresherAt(sql, 40)()
    const usage = () =>
      sql`SELECT session, weekly, session_resets_at, weekly_resets_at, read_at FROM engine_usage`
    expect(await usage()).toEqual([{
      session: 92,
      weekly: 40,
      session_resets_at: SESSION_RESETS_AT,
      weekly_resets_at: WEEKLY_RESETS_AT,
      read_at: NOW,
    }])
    // After both windows reset, the weekly-only ping knows no session: it reads 0.
    const after = new Date(WEEKLY_RESETS_AT.getTime() + 1)
    const nextWeek = new Date(WEEKLY_RESETS_AT.getTime() + 7 * 24 * 3_600_000)
    await refresherAt(sql, 3, after, nextWeek)()
    expect(await usage()).toEqual([{
      session: 0,
      weekly: 3,
      session_resets_at: null,
      weekly_resets_at: nextWeek,
      read_at: after,
    }])
  })
})

Deno.test(`a later reading replaces the one row, also one dated in the future`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal')`
    await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
      VALUES ('personal', 1, 2, ${new Date(NOW.getTime() + 60_000)})`
    await refresherAt(sql, 30)()
    const later = new Date(NOW.getTime() + USAGE_READ_EVERY_MS)
    await refresherAt(sql, 40, later)()
    expect(await sql`SELECT account, session, weekly, read_at FROM engine_usage`).toEqual([
      { account: `personal`, session: 0, weekly: 40, read_at: later },
    ])
  })
})

Deno.test(`an older reading saved after a newer one leaves the newer one stored`, async () => {
  const R = WEEKLY_RESETS_AT
  const R2 = new Date(R.getTime() + 7 * 24 * 3_600_000)
  const S = SESSION_RESETS_AT
  const later = new Date(NOW.getTime() + 60_000)
  const w = (percent: number, resetsAt: Date | null) => ({ percent, resetsAt })
  const weeklyOnly = (window: UsageWindow) => ({ session: null, weekly: window })
  type Row = [number, number, Date | null, Date | null, Date]
  const cases: [string, UsageReading | null, UsageReading, Row][] = [
    [`lower percent, same window`, weeklyOnly(w(72, R)), weeklyOnly(w(50, R)), [
      0,
      72,
      null,
      R,
      NOW,
    ]],
    [`higher percent, same window`, weeklyOnly(w(50, R)), weeklyOnly(w(72, R)), [
      0,
      72,
      null,
      R,
      later,
    ]],
    [`equal reading`, weeklyOnly(w(72, R)), weeklyOnly(w(72, R)), [0, 72, null, R, later]],
    [`earlier window`, weeklyOnly(w(10, R2)), weeklyOnly(w(90, R)), [0, 10, null, R2, NOW]],
    [`later window`, weeklyOnly(w(72, R)), weeklyOnly(w(5, R2)), [0, 5, null, R2, later]],
    [
      `one older window`,
      { session: w(80, S), weekly: w(50, R) },
      { session: w(30, S), weekly: w(10, R2) },
      [80, 50, S, R, NOW],
    ],
    [`fallback, no reset time`, weeklyOnly(w(72, R)), weeklyOnly(w(80, null)), [
      0,
      80,
      null,
      R,
      later,
    ]],
    [`lower percent, no reset time`, weeklyOnly(w(72, R)), weeklyOnly(w(10, null)), [
      0,
      72,
      null,
      R,
      NOW,
    ]],
    [`no stored row`, null, weeklyOnly(w(10, R)), [0, 10, null, R, later]],
    [
      `left-out window`,
      weeklyOnly(w(72, R2)),
      { session: w(30, S), weekly: null },
      [30, 72, S, R2, later],
    ],
  ]
  await withSchema(async (sql) => {
    // One account per case, named after it, so every case is compared at once.
    for (const [name, stored, incoming] of cases) {
      if (stored) await saveUsage(sql, name, stored, NOW, QuotaSource.Ping)
      await saveUsage(sql, name, incoming, later, QuotaSource.Ping)
    }
    const rows = await sql<{ account: string }[]>`
      SELECT account, session, weekly, session_resets_at, weekly_resets_at, read_at
      FROM engine_usage`
    const stored = new Map(rows.map(({ account, ...row }) => [account, Object.values(row)]))
    expect(cases.map(([name]) => [name, stored.get(name)])).toEqual(
      cases.map(([name, , , expected]) => [name, expected]),
    )
  })
})

Deno.test(`with no live project the refresher writes no reading`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    await refresherAt(sql, 30)()
    expect(await sql`SELECT session FROM engine_usage`).toEqual([])
  })
})

/** The claim columns of `ref`'s queue row. */
async function claimOf(sql: postgres.Sql, ref = ISSUE) {
  const [row] = await sql<
    { status: number; reason: string | null; run_id: string | null; lease_until: Date | null }[]
  >`SELECT status, reason, run_id, lease_until FROM queue_items WHERE issue = ${ref}`
  return row
}

/** Adds a queue row for `ISSUE` in `status`, with a claim's columns when `runId` is given. */
async function queueRow(
  sql: postgres.Sql,
  status: QueueStatus,
  runId: string | null = null,
  leaseUntil: Date | null = null,
) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
      lease_until, planned_at, updated_at)
    VALUES (${uuidV7()}, ${ISSUE}, 'shop', 'Fix it', 'p1', 1, ${status}, ${runId}, ${leaseUntil},
      ${NOW}, ${NOW})`
}

/** Adds a row to the new engine's `runs` in `status`. */
async function runRow(sql: postgres.Sql, id: string, status: RunStatus, endedAt = NOW) {
  const ended = status === RunStatus.Running ? null : endedAt
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code', 600, 1000000, 10, ${NOW},
      ${ended}, ${status})`
}

/** The row the lifecycle records before a lead run on `issue` starts at `at`. */
async function startedRow(sql: postgres.Sql, issue: string | undefined, at: Date) {
  const id = uuidV7()
  await runRow(sql, id, RunStatus.Running)
  await sql`UPDATE runs SET issue = ${issue ?? null}, started_at = ${at} WHERE id = ${id}`
}

const expire = (sql: postgres.Sql, at = NOW) => sql.begin((tx) => expireClaims(tx, at))

const PAST = new Date(NOW.getTime() - 1)
/** The latest end a run may have for its claim to be settled or expired at {@link NOW}. */
const GRACE_END = new Date(NOW.getTime() - STOP_TIMEOUT_SEC * 1000)
const LONG_ENDED = new Date(GRACE_END.getTime() - 60_000)
const FUTURE = new Date(NOW.getTime() + 1)

/** Every column a run's end writes on `ISSUE`'s row. */
async function settledOf(sql: postgres.Sql) {
  const [row] = await sql`SELECT status, reason, handoff, attempts, rank, waits_on, merges,
      last_run_status, run_id, lease_until FROM queue_items WHERE issue = ${ISSUE}`
  return row
}

/** The working folder of every settled run. */
const CWD = `/w/fix/rescue`

/**
 * Settles a run with this id, status and answer; GitHub says the issue is `open`, `rescue`, when
 * given, stands in for the push of the run's unpushed work, `gh` answers the links and `viewIssue`
 * reads the issue for a start date.
 */
const settleOf = (
  sql: postgres.Sql,
  id: string,
  status: RunStatus,
  result: Record<string, unknown> | null,
  isOpen: () => Promise<boolean> = () => Promise.resolve(true),
  rescue?: SettleDeps[`rescue`],
  gh: FakeGh = fakeGh(),
  viewIssue: SettleDeps[`github`][`viewIssue`] = ghCli(gh.exec).viewIssue,
) =>
  settleRun({
    sql,
    github: { ...ghCli(gh.exec), isOpen, viewIssue },
    now: () => NOW,
    ...(rescue ? { rescue } : {}),
  }, {
    id,
    name: `lead`,
    mode: RunMode.Lead,
    status,
    result,
    cwd: CWD,
    startedAt: NOW,
    costMicros: null,
  })

/** Settles a waiting run that waits on `waitsOn`, with `gh` answering the links. */
const settleWaiting = (sql: postgres.Sql, id: string, waitsOn: string[], gh: FakeGh) =>
  settleOf(
    sql,
    id,
    RunStatus.Waiting,
    { summary: `W`, waits_on: waitsOn },
    undefined,
    undefined,
    gh,
  )

/** The `acme/seed#4` GitHub knows, which a waiting run on `ISSUE` may wait on. */
const SEED_4 = {
  id: 44,
  number: 4,
  state: `open`,
  repository_url: `https://api.github.com/repos/acme/seed`,
  title: `Seed it`,
}

/** The `gh` calls that link a blocker to `ISSUE`. */
const linkPosts = (gh: FakeGh) =>
  gh.calls.filter((call) => call.includes(`POST`) && call.join(` `).includes(`blocked_by`))

const issueLinks = (sql: postgres.Sql) =>
  sql`SELECT from_issue, to_issue, kind, open, title FROM issue_links ORDER BY to_issue`

/** The note details of run `id`, oldest first. */
const notesOf = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT detail FROM run_events WHERE run_id = ${id} AND kind = ${RunEventKind.Note}
    ORDER BY at, id`).map((row) => row.detail as string)

Deno.test(`a parked run's handoff reaches the next run's brief from the queue`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const handoff = `Next: open the PR.\n\n- then wait for CI`
    await settleOf(sql, id, RunStatus.Parked, { summary: `Parked`, handoff })
    const item = (await readBriefItem(sql, ISSUE))!
    expect(leadBriefText(`B`, item, NO_WHY, NO_FACTS)).toContain(
      `## The last run's handoff\n\n${handoff}`,
    )
  })
})

Deno.test(`a parked run's end is stored on its item, which keeps the run id for the lead's claim`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const merge = [{ pr: `acme/shop#9`, head: `a`.repeat(40), release: `patch` }]
    await settleOf(sql, id, RunStatus.Parked, {
      summary: `Parked`,
      handoff: `H`,
      waits_on: [`#2`],
      merge,
    })
    expect(await settledOf(sql)).toEqual({
      status: QueueStatus.Queued,
      reason: `Parked`,
      handoff: `H`,
      attempts: 0,
      rank: 0,
      waits_on: [`acme/shop#2`],
      merges: merge,
      last_run_status: RunStatus.Parked,
      run_id: id,
      lease_until: null,
    })
  })
})

Deno.test(`a done run whose issue is closed leaves its item done and clears the run id`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await settleOf(sql, id, RunStatus.Done, { summary: `Done` }, () => Promise.resolve(false))
    expect(await settledOf(sql)).toMatchObject({ status: QueueStatus.Done, run_id: null })
  })
})

Deno.test(`a parked run's watches on the engine's Woodpecker are stored with their clock`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const pipeline = `https://ci.example.com/repos/7/pipeline/41`
    await settleOf(sql, id, RunStatus.Parked, {
      summary: `Parked`,
      watch: [
        { pipeline, after: `deploy` },
        { pipeline: `https://evil.example/repos/7/pipeline/41`, after: `deploy` },
      ],
    })
    const [row] = await sql`SELECT watches FROM queue_items WHERE issue = ${ISSUE}`
    expect(row.watches).toEqual([{ pipeline, after: `deploy`, pendingSince: NOW.toISOString() }])
  })
})

Deno.test(`a waiting run's waits are stored and the item keeps the run`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await settleOf(sql, id, RunStatus.Waiting, { summary: `W`, waits_on: [`jsr:@spy4x/ui@1.2.3`] })
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`jsr:@spy4x/ui@1.2.3`],
      merges: null,
      run_id: id,
      lease_until: null,
    })
  })
})

Deno.test(`a waiting run links a blocker in the owner's repositories and records it`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    await settleWaiting(sql, id, [`acme/seed#4`], gh)
    expect(gh.blockedBy.get(ISSUE)).toEqual([SEED_4])
    expect(linkPosts(gh)).toHaveLength(1)
    expect(await issueLinks(sql)).toEqual([
      {
        from_issue: ISSUE,
        to_issue: `acme/seed#4`,
        kind: `blocked_by`,
        open: true,
        title: `Seed it`,
      },
    ])
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`acme/seed#4`],
      run_id: id,
    })
  })
})

Deno.test(`a waiting run links a bare #n as an issue of its own repository`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    const two = {
      ...SEED_4,
      id: 2,
      number: 2,
      repository_url: `https://api.github.com/repos/acme/shop`,
    }
    gh.restIssues.set(`acme/shop#2`, two)
    await settleWaiting(sql, id, [`#2`], gh)
    expect(gh.blockedBy.get(ISSUE)).toEqual([two])
    expect((await issueLinks(sql)).map((link) => link.to_issue)).toEqual([`acme/shop#2`])
  })
})

for (
  const [what, ref, stored] of [
    [`a JSR version`, `jsr:@spy4x/ui@1.2.3`, `jsr:@spy4x/ui@1.2.3`],
    [`another owner's issue`, `denoland/deno#1`, `denoland/deno#1`],
    [`its own issue as #1`, `#1`, ISSUE],
    [`its own issue in another letter case`, `acme/SHOP#1`, `acme/SHOP#1`],
  ]
) {
  Deno.test(`a waiting run stores ${what} but never links it`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await runRow(sql, id, RunStatus.Waiting)
      await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
      const gh = fakeGh()
      await settleWaiting(sql, id, [ref], gh)
      expect(gh.calls).toEqual([])
      expect(await issueLinks(sql)).toEqual([])
      expect(await notesOf(sql, id)).toEqual([])
      expect(await settledOf(sql)).toMatchObject({
        status: QueueStatus.Waiting,
        waits_on: [stored],
      })
    })
  })
}

Deno.test(`a waiting run posts no link GitHub already lists but still records it`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    gh.blockedBy.set(ISSUE, [SEED_4])
    await settleWaiting(sql, id, [`acme/seed#4`], gh)
    expect(linkPosts(gh)).toEqual([])
    expect((await issueLinks(sql)).map((link) => link.to_issue)).toEqual([`acme/seed#4`])
  })
})

Deno.test(`a failed link is a note on the run and the other blockers are still linked`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Waiting)
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    await settleWaiting(sql, id, [`acme/seed#9`, `acme/seed#4`], gh)
    const notes = await notesOf(sql, id)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatch(/^could not link acme\/seed#9 as blocking: .*404/)
    expect(gh.blockedBy.get(ISSUE)).toEqual([SEED_4])
    expect((await issueLinks(sql)).map((link) => link.to_issue)).toEqual([`acme/seed#4`])
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`acme/seed#9`, `acme/seed#4`],
    })
  })
})

Deno.test(`a parked run links nothing it waits on`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    const answer = { summary: `P`, waits_on: [`acme/seed#4`] }
    await settleOf(sql, id, RunStatus.Parked, answer, undefined, undefined, gh)
    expect(gh.calls).toEqual([])
    expect(await issueLinks(sql)).toEqual([])
  })
})

Deno.test(`a waiting run settled twice asks GitHub nothing the second time`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    await settleWaiting(sql, id, [`acme/seed#4`], gh)
    const calls = gh.calls.length
    await settleWaiting(sql, id, [`acme/seed#4`], gh)
    expect(gh.calls).toHaveLength(calls)
  })
})

Deno.test(`an exclusive blocked item keeps its run after a settle and holds its project`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await sql`UPDATE queue_items SET exclusive = TRUE`
    await settleOf(sql, id, RunStatus.Blocked, { summary: `Which one?` })
    expect(await settledOf(sql)).toMatchObject({ status: QueueStatus.Blocked, run_id: id })
    const items = await sql.begin((tx) => readItems(tx, NOW))
    const other = { project: `shop`, issue: `acme/shop#2`, exclusive: false, source: `p1` }
    const inputs = { ceiling: null, limits: new Map([[`shop`, 2]]), running: [] }
    expect(noLeadRoom(other, items, inputs, [])).toEqual({
      why: `shop runs alone: ${ISSUE}`,
      total: false,
    })
  })
})

Deno.test(`a run that holds no claimed item changes no row and asks GitHub nothing`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Claimed, uuidV7(), FUTURE)
    const before = await settledOf(sql)
    let asked = 0
    await settleOf(sql, uuidV7(), RunStatus.Done, { summary: `S` }, () => {
      asked++
      return Promise.resolve(false)
    })
    expect(await settledOf(sql)).toEqual(before)
    expect(asked).toBe(0)
  })
})

const RESCUED = [
  `## Unpushed work`,
  `- \`${CWD}\` on branch \`fix/rescue\`: 2 commits pushed to origin.`,
]

/** A rescue that pushed everything. */
const pushed = { lines: RESCUED, unpushed: [] as string[] }

/** A rescue whose push was refused. */
const refused = { lines: RESCUED, unpushed: [CWD] }

Deno.test(`a run with no answer extends its lease, is rescued and its brief names the branch`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET handoff = 'Older handoff',
      updated_at = ${new Date(NOW.getTime() - 60_000)}`
    const asked: unknown[] = []
    let lease: Date | null = null
    let version: Date | null = null
    await settleOf(sql, id, RunStatus.Failed, null, undefined, async (run, issue) => {
      asked.push(run.id, run.cwd, run.startedAt, issue)
      lease = (await claimOf(sql)).lease_until
      ;[{ version }] = await sql`SELECT updated_at AS version FROM queue_items`
      return pushed
    })
    expect(asked).toEqual([id, CWD, NOW, ISSUE])
    expect(lease).toEqual(new Date(NOW.getTime() + STOP_TIMEOUT_SEC * 1000))
    expect(version).toEqual(NOW)
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `failed: no answer`,
      handoff: `Older handoff\n\n${
        RESCUED.join(`\n`)
      }\nFailed run ${id} (failed). Inspect its events before retrying.`,
      attempts: 1,
      run_id: id,
      lease_until: null,
    })
    const brief = leadBriefText(`B`, (await readBriefItem(sql, ISSUE))!, NO_WHY, NO_FACTS)
    expect(brief).toContain(`## The last run's handoff`)
    expect(brief).toContain(`on branch \`fix/rescue\`: 2 commits pushed to origin.`)
  })
})

for (
  const [status, heads] of [
    [RunStatus.Parked, [`a`.repeat(40), `b`.repeat(40)]],
    [RunStatus.Done, []],
    [RunStatus.Waiting, []],
    [RunStatus.Failed, []],
  ] as const
) {
  Deno.test(`a ${STATUS_NAMES[status]} run's rescue gets ${heads.length} handed-over heads`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
      const merge = [
        { pr: `acme/shop#2`, head: `a`.repeat(40) },
        { pr: `acme/shop#3`, head: `b`.repeat(40) },
      ]
      let passed: unknown
      await settleOf(sql, id, status, { merge }, undefined, (_run, _issue, mergeHeads) => {
        passed = mergeHeads
        return Promise.resolve(pushed)
      })
      expect(passed).toEqual(heads)
    })
  })
}

Deno.test(`the rescue never shortens a lease that already runs longer`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    const later = new Date(NOW.getTime() + 24 * 3600_000)
    await queueRow(sql, QueueStatus.Claimed, id, later)
    let lease: Date | null = null
    await settleOf(sql, id, RunStatus.Timeout, null, undefined, async () => {
      lease = (await claimOf(sql)).lease_until
      return { lines: [], unpushed: [] }
    })
    expect(lease).toEqual(later)
    expect((await settledOf(sql)).handoff).toContain(`Failed run ${id} (timeout)`)
  })
})

for (
  const [status, result] of [
    [RunStatus.Failed, { summary: `gave up` }],
    [RunStatus.Turns, { handoff: `Next: push fix/rescue` }],
    [RunStatus.Done, { summary: `S` }],
    [RunStatus.Parked, null],
    [RunStatus.Blocked, null],
    [RunStatus.Waiting, null],
    [RunStatus.Stopped, null],
  ] as const
) {
  Deno.test(`a ${STATUS_NAMES[status]} run answering ${JSON.stringify(result)} is rescued with no inspect line`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
      let called = 0
      await settleOf(sql, id, status, result, undefined, () => {
        called++
        return Promise.resolve(pushed)
      })
      expect(called).toBe(1)
      const { handoff } = await settledOf(sql)
      expect(handoff).toContain(`Unpushed work`)
      expect(handoff).not.toContain(`Inspect its events`)
    })
  })
}

Deno.test(`a done run on a closed issue is not rescued`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    let called = 0
    const closed = () => Promise.resolve(false)
    await settleOf(sql, id, RunStatus.Done, { summary: `S` }, closed, () => {
      called++
      return Promise.resolve(refused)
    })
    expect(called).toBe(0)
    expect((await settledOf(sql)).status).toBe(QueueStatus.Done)
  })
})

Deno.test(`a reported run with unpushed commits is queued with them and its brief names them`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    let lease: Date | null = null
    const answer = { summary: `S`, handoff: `H` }
    await settleOf(sql, id, RunStatus.Done, answer, undefined, async () => {
      lease = (await claimOf(sql)).lease_until
      return refused
    })
    expect(lease).toEqual(new Date(NOW.getTime() + STOP_TIMEOUT_SEC * 1000))
    const row = await settledOf(sql)
    expect(row).toMatchObject({
      status: QueueStatus.Queued,
      reason: `unpushed commits in ${CWD}: S`,
      handoff: `H\n\n${RESCUED.join(`\n`)}`,
      attempts: 0,
      lease_until: null,
    })
    const brief = leadBriefText(`B`, (await readBriefItem(sql, ISSUE))!, NO_WHY, NO_FACTS)
    expect(brief).toContain(`on branch \`fix/rescue\`: 2 commits pushed to origin.`)
    await settleOf(sql, id, RunStatus.Done, answer, undefined, () => Promise.resolve(refused))
    expect(await settledOf(sql)).toEqual(row)
  })
})

for (
  const [name, body, status, attempts] of [
    [`no start date`, `Do it.`, QueueStatus.Queued, 1],
    [`a future start date`, `Not before: 2999-01-01`, QueueStatus.Waiting, 0],
    [`no readable issue`, null, QueueStatus.Waiting, 0],
  ] as const
) {
  Deno.test(`a waiting run with unpushed commits and ${name} is settled as ${QueueStatus[status]}`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
      const viewIssue = () =>
        body === null
          ? Promise.reject(new Error(`gh is down`))
          : Promise.resolve({ body } as Awaited<ReturnType<SettleDeps[`github`][`viewIssue`]>>)
      const rescue = () => Promise.resolve(refused)
      await settleOf(
        sql,
        id,
        RunStatus.Waiting,
        { summary: `W` },
        undefined,
        rescue,
        fakeGh(),
        viewIssue,
      )
      const row = await settledOf(sql)
      expect(row).toMatchObject({ status, attempts })
      expect(row.handoff).toContain(`Unpushed work`)
    })
  })
}

Deno.test(`a rescue that throws still settles the item as a failed attempt`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await settleOf(sql, id, RunStatus.Budget, null, undefined, () => {
      throw new Error(`no git`)
    })
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `budget: no answer`,
      handoff: `Failed run ${id} (budget). Inspect its events before retrying.`,
      attempts: 1,
      run_id: id,
    })
  })
})

Deno.test(`three parks in a row with a refused push block the item at 2 attempts`, async () => {
  await withSchema(async (sql) => {
    const [first, second, third] = [uuidV7(), uuidV7(), uuidV7()]
    await queueRow(sql, QueueStatus.Claimed, first, FUTURE)
    const park = async (id: string) => {
      await settleOf(sql, id, RunStatus.Parked, { summary: `S` }, undefined, () => {
        return Promise.resolve(refused)
      })
      const { status, attempts, reason } = await settledOf(sql)
      return { status, attempts, reason }
    }
    const reason = `unpushed commits in ${CWD}: S`
    expect(await park(first)).toEqual({ status: QueueStatus.Queued, attempts: 0, reason })
    expect(await claimItem(sql, ISSUE, second, AFTER_LEASE, NOW)).toBe(true)
    expect(await park(second)).toEqual({ status: QueueStatus.Queued, attempts: 1, reason })
    expect(await claimItem(sql, ISSUE, third, AFTER_LEASE, NOW)).toBe(true)
    expect(await park(third)).toEqual({ status: QueueStatus.Blocked, attempts: 2, reason })
  })
})

for (const status of [RunStatus.Parked, RunStatus.Stopped]) {
  const ends = STATUS_NAMES[status]
  Deno.test(`three ${ends} runs block the item when only the first one committed`, async () => {
    await withSchema(async (sql) => {
      const porcelain = [`/w/main`, CWD].map((path, n) =>
        `worktree ${path}\nHEAD ${`0`.repeat(40)}\nbranch refs/heads/${n ? `fix/rescue` : `main`}\n`
      ).join(`\n`)
      let committed = `2000000000\n`
      const exec = (argv: string[]) => {
        const stdout = argv[0] === `gh`
          ? `[]`
          : argv.includes(`worktree`)
          ? porcelain
          : argv.includes(`rev-list`)
          ? `1\n`
          : argv.includes(`log`)
          ? committed
          : ``
        const success = !argv.includes(`push`)
        return Promise.resolve({ success, code: success ? 0 : 1, stdout, stderr: `` })
      }
      const ports = { sql, exec, home: `/h`, now: () => NOW, readEvents: () => Promise.resolve(``) }
      const ids = [uuidV7(), uuidV7(), uuidV7()]
      await queueRow(sql, QueueStatus.Claimed, ids[0], FUTURE)
      const seen = []
      for (const [n, id] of ids.entries()) {
        if (n > 0) expect(await claimItem(sql, ISSUE, id, AFTER_LEASE, NOW)).toBe(true)
        await settleOf(
          sql,
          id,
          status,
          { summary: `S` },
          undefined,
          (run, issue, mergeHeads, leftBefore) =>
            rescueRun(ports, run, issue, mergeHeads, leftBefore),
        )
        const row = await settledOf(sql)
        seen.push([row.status, row.attempts])
        // The later runs start after this commit.
        committed = `1\n`
      }
      expect(seen).toEqual([
        [QueueStatus.Queued, 0],
        [QueueStatus.Queued, 1],
        [QueueStatus.Blocked, 2],
      ])
    })
  })
}

/** Adds a queue row for `issue` in `status` that stores a merge of the commit `head`. */
async function mergingRow(sql: postgres.Sql, issue: string, status: QueueStatus, head: string) {
  const merges = sql.json([{ pr: `acme/shop#9`, head }])
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, merges,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, 'shop', 'Merge it', 'p1', 2, ${status}, ${merges}, ${NOW},
      ${NOW})`
}

for (const [status, own] of [[RunStatus.Failed, []], [RunStatus.Parked, [`f`]]] as const) {
  Deno.test(`a ${STATUS_NAMES[status]} run's rescue gets other items' pending heads`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      const head = (letter: string) => letter.repeat(40)
      await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
      // This row's earlier merge: the settle overwrites it.
      const old = sql.json([{ pr: `acme/shop#9`, head: head(`a`) }])
      await sql`UPDATE queue_items SET merges = ${old}`
      await mergingRow(sql, `acme/shop#2`, QueueStatus.Queued, head(`b`))
      await mergingRow(sql, `acme/shop#3`, QueueStatus.Blocked, head(`c`))
      await mergingRow(sql, `acme/shop#4`, QueueStatus.Done, head(`d`))
      await mergingRow(sql, `acme/shop#5`, QueueStatus.Dropped, head(`e`))
      await mergingRow(sql, `acme/shop#6`, QueueStatus.Waiting, head(`b`))
      const merge = own.map((letter) => ({ pr: `acme/shop#7`, head: head(letter) }))
      let passed: string[] = []
      await settleOf(sql, id, status, { merge }, undefined, (_run, _issue, mergeHeads) => {
        passed = mergeHeads
        return Promise.resolve(pushed)
      })
      expect(passed.toSorted()).toEqual([`b`, `c`, ...own].map(head))
    })
  })
}

Deno.test(`a failed read of the pending merges fails the settle and leaves the claim`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const broken = new Proxy(sql, {
      apply: (target, self, args) =>
        args[0][0].includes(`SELECT merges`)
          ? Promise.reject(new Error(`no database`))
          : Reflect.apply(target, self, args),
    })
    await expect(settleOf(broken, id, RunStatus.Failed, null, undefined, () => {
      return Promise.resolve(pushed)
    })).rejects.toThrow(`no database`)
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
  })
})

Deno.test(`a later run does not push a branch holding a commit another item handed over`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    const head = `b`.repeat(40)
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await mergingRow(sql, `acme/shop#2`, QueueStatus.Queued, head)
    const porcelain = [`/w/main`, CWD].map((path, n) =>
      `worktree ${path}\nHEAD ${`0`.repeat(40)}\nbranch refs/heads/${n ? `fix/rescue` : `main`}\n`
    ).join(`\n`)
    const pushes: string[][] = []
    const exec = (argv: string[]) => {
      if (argv.includes(`push`)) pushes.push(argv)
      const stdout = argv[0] === `gh`
        ? JSON.stringify([{ number: 2, headRefOid: head, state: `OPEN` }])
        : argv.includes(`worktree`)
        ? porcelain
        : argv.includes(`rev-list`)
        ? `1\n`
        : argv.includes(`log`)
        ? `2000000000\n`
        : ``
      return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
    }
    const ports = { sql, exec, home: `/h`, now: () => NOW, readEvents: () => Promise.resolve(``) }
    await settleOf(
      sql,
      id,
      RunStatus.Done,
      { summary: `S` },
      undefined,
      (run, issue, mergeHeads) => rescueRun(ports, run, issue, mergeHeads),
    )
    expect(pushes).toEqual([])
    const row = await settledOf(sql)
    expect(row.reason).toBe(`unpushed commits in ${CWD}: S`)
    expect(row.handoff).toContain(
      `not pushed, because commit ${head.slice(0, 7)} of it was handed over for merging`,
    )
  })
})

Deno.test(`a running Codex run's log is read by its stored provider`, async () => {
  await withSchema(async (sql) => {
    const [ended, running] = [uuidV7(), uuidV7()]
    await runRow(sql, running, RunStatus.Running)
    await sql`UPDATE runs SET provider = ${Provider.Codex} WHERE id = ${running}`
    const log = JSON.stringify({
      type: `item.started`,
      item: { type: `command_execution`, command: `git -C ${CWD} status` },
    })
    const readEvents = (id: string) => Promise.resolve(id === running ? log : ``)
    const porcelain = [`/w/main`, CWD].map((path, n) =>
      `worktree ${path}\nHEAD ${`0`.repeat(40)}\nbranch refs/heads/${n ? `fix/rescue` : `main`}\n`
    ).join(`\n`)
    const pushes: string[][] = []
    const exec = (argv: string[]) => {
      if (argv.includes(`push`)) pushes.push(argv)
      const stdout = argv[0] === `gh`
        ? `[]`
        : argv.includes(`worktree`)
        ? porcelain
        : argv.includes(`rev-list`)
        ? `1\n`
        : argv.includes(`log`)
        ? `2000000000\n`
        : ``
      return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
    }
    const ports = { sql, exec, home: `/h`, now: () => NOW, readEvents }
    await rescueRun(ports, { id: ended, cwd: CWD, startedAt: NOW }, ISSUE, [])
    expect(pushes).toEqual([])
    expect((await runningRuns(sql, readEvents)).map(({ toolInput }) => toolInput))
      .toEqual([`git -C ${CWD} status`])
  })
})

Deno.test(`a second settle of the same run changes nothing`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await settleOf(sql, id, RunStatus.Blocked, { summary: `First` })
    const before = await settledOf(sql)
    await settleOf(sql, id, RunStatus.Failed, { summary: `Second` })
    expect(await settledOf(sql)).toEqual(before)
  })
})

Deno.test(`a claim that ends while GitHub answers is not settled over`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET attempts = 1`
    await settleOf(sql, id, RunStatus.Done, { summary: `Late` }, async () => {
      // The lease ends here: at the limit the row is blocked and keeps its run id.
      await expire(sql)
      return true
    })
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Blocked,
      reason: `lease expired`,
      attempts: 2,
      last_run_status: null,
      run_id: id,
    })
  })
})

Deno.test(`an expired lease counts one failed attempt and keeps the handoff`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET handoff = 'H'`
    await expire(sql)
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `lease expired`,
      handoff: `H`,
      attempts: 1,
      run_id: id,
      lease_until: null,
    })
  })
})

Deno.test(`a second expired lease blocks the item and clears the lease`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET attempts = 1, handoff = 'H'`
    await expire(sql)
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Blocked,
      reason: `lease expired`,
      handoff: `H`,
      attempts: 2,
      run_id: id,
      lease_until: null,
    })
  })
})

for (const status of [QueueStatus.Queued, QueueStatus.Claimed]) {
  Deno.test(`saving a ${QueueStatus[status].toLowerCase()} item never writes what a run's end owns`, async () => {
    await withSchema(async (sql) => {
      const claim = status === QueueStatus.Claimed
      await queueRow(sql, status, claim ? uuidV7() : null, claim ? FUTURE : null)
      const merges = [{ pr: `acme/shop#9`, head: `a`.repeat(40) }]
      await sql`UPDATE queue_items SET handoff = 'H', attempts = 1, merges = ${sql.json(merges)},
        last_run_status = ${RunStatus.Parked}`
      const before = await settledOf(sql)
      await sql.begin(async (tx) => {
        const [item] = await readItems(tx, NOW)
        expect(item).toMatchObject({ handoff: `H`, attempts: 1, merges, runId: before.run_id })
        await saveItem(tx, { ...item, handoff: `x`, attempts: 9, merges: null, runId: null }, NOW)
      })
      expect(await settledOf(sql)).toEqual(before)
    })
  })
}

Deno.test(`a claim whose lease is in the future stays claimed`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Claimed, uuidV7(), FUTURE)
    expect(await expire(sql)).toEqual([])
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
  })
})

Deno.test(`a claim past its lease stays claimed while its run is running`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Running)
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    expect(await expire(sql)).toEqual([])
    expect(await claimOf(sql)).toMatchObject({ status: QueueStatus.Claimed, run_id: id })
  })
})

/** The claim of the run `runId` after its lease expired: queued, still naming that run. */
const expired = (runId: string) => ({
  status: QueueStatus.Queued,
  reason: `lease expired`,
  run_id: runId,
  lease_until: null,
})

Deno.test(`a claim past its lease whose run ended is queued again`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Failed, LONG_ENDED)
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    expect(await expire(sql)).toEqual([ISSUE])
    expect(await claimOf(sql)).toEqual(expired(id))
  })
})

Deno.test(`a claim past its lease with no run row is queued again`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    expect(await expire(sql)).toEqual([ISSUE])
    expect(await claimOf(sql)).toEqual(expired(id))
  })
})

Deno.test(`a claim whose lease ends exactly now is queued again`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, NOW)
    expect(await expire(sql)).toEqual([ISSUE])
    expect(await claimOf(sql)).toEqual(expired(id))
  })
})

for (const status of [QueueStatus.Queued, QueueStatus.Waiting, QueueStatus.Dropped]) {
  Deno.test(`expiry leaves a ${QueueStatus[status]} row untouched`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await queueRow(sql, status, id, PAST)
      expect(await expire(sql)).toEqual([])
      expect(await claimOf(sql)).toMatchObject({ status, reason: null, run_id: id })
    })
  })
}

Deno.test(`the database refuses a claimed row without its run or its lease`, async () => {
  await withSchema(async (sql) => {
    await expect(queueRow(sql, QueueStatus.Claimed, null, NOW)).rejects.toThrow(
      `queue_items_claim_check`,
    )
    await expect(queueRow(sql, QueueStatus.Claimed, uuidV7(), null)).rejects.toThrow(
      `queue_items_claim_check`,
    )
  })
})

Deno.test(`a hostile issue reference claims nothing and changes no row`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    for (const ref of [`x' OR '1'='1`, `'; DROP TABLE queue_items; --`, `x`.repeat(1_000_000)]) {
      expect(await claimItem(sql, ref, uuidV7(), AFTER_LEASE, NOW)).toBe(false)
    }
    expect(await claimOf(sql)).toMatchObject({ status: QueueStatus.Queued, run_id: null })
  })
})

Deno.test(`two passes in a row start a live project's item once`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, NOW, deps)
    await passAt(sql, NOW, deps)
    expect(started.length).toBe(1)
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Claimed,
      run_id: started[0].id,
      lease_until: AFTER_LEASE,
    })
    const starts = await sql`SELECT 1 FROM tick_decisions WHERE kind = ${DecisionKind.Start}`
    expect(starts.length).toBe(1)
  })
})

/** A pass at `at` on shop's open issues 1 and 2, two candidates for a planning run. */
async function planPass(sql: postgres.Sql, at: Date, deps: StarterDeps): Promise<void> {
  const fake = fakeGh()
  const issues = [issue(1, [`p1-critical`]), issue(2, [`p1-critical`])]
  fake.issues.set(`acme/shop`, issues)
  for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
  for (const each of issues) {
    fake.views.set(`acme/shop#${each.number}`, fake.view(each, `acme/shop`))
  }
  const log: string[] = []
  await freshUsage(sql, at)
  const tick = { ...tickDeps(sql, at), github: ghCli(fake.exec) }
  await startingPass(tick, { ...deps, now: () => at }, (text) => log.push(text))
  expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
}

const planRows = (sql: postgres.Sql) =>
  sql`SELECT project, issue, reason FROM tick_decisions WHERE kind = ${DecisionKind.Plan}`

Deno.test(`a live project with new candidates starts one planning run over two passes`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await planPass(sql, NOW, deps)
    // The fake start leaves no running row, so only the claimed input keeps the second pass from
    // planning again; its free slot starts a lead run.
    await planPass(sql, NOW, deps)
    const plans = started.filter((input) => input.mode === RunMode.Plan)
    expect(plans[0].hasRoom).toBeDefined()
    expect(plans.map(({ name, mode, cwd }) => ({ name, mode, cwd }))).toEqual([
      { name: `plan acme/shop`, mode: RunMode.Plan, cwd: `/home/u/sync/code/shop` },
    ])
    expect(plans[0].brief).toContain(
      `## Candidates, in the queue's order now\n\n- acme/shop#`,
    )
    expect(await planRows(sql)).toEqual([
      { project: `shop`, issue: null, reason: `plan acme/shop: 2 candidates` },
    ])
    expect(await sql`SELECT repo, refs, at FROM tick_plan_inputs`).toEqual([
      { repo: `acme/shop`, refs: [`acme/shop#1`, `acme/shop#2`], at: NOW },
    ])
  })
})

Deno.test(`a running planning run of a live project keeps a second one from starting`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, status)
      VALUES (${uuidV7()}, 'plan', ${RunMode.Plan}, 'opus', 'medium', '/home/u/sync/code/shop',
        1200, 5000000, 40, ${NOW}, ${RunStatus.Running})`
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await planPass(sql, NOW, deps)
    expect(started).toEqual([])
    expect(await planRows(sql)).toEqual([])
  })
})

Deno.test(`a planning start is claimed once per gap: a second claim fails until 12 hours pass`, async () => {
  await withSchema(async (sql) => {
    const refs = [`acme/shop#1`]
    const later = (ms: number) => new Date(NOW.getTime() + ms)
    expect(await claimPlan(sql, `acme/shop`, refs, NOW)).toBe(true)
    expect(await claimPlan(sql, `acme/shop`, refs, later(PLAN_MIN_GAP_MS - 1))).toBe(false)
    expect(await claimPlan(sql, `acme/seed`, refs, NOW)).toBe(true)
    expect(await claimPlan(sql, `acme/shop`, [], later(PLAN_MIN_GAP_MS))).toBe(true)
    expect(await sql`SELECT refs, at FROM tick_plan_inputs WHERE repo = 'acme/shop'`)
      .toEqual([{ refs: [], at: later(PLAN_MIN_GAP_MS) }])
  })
})

const SHOP_REFS = [1, 2, 3].map((n) => `acme/shop#${n}`)

/**
 * A planning run on shop whose input named issues 1 to 3, queued at ranks 1, 3 and 4 around a
 * seed item at rank 2, plus the `tooling` candidates queued from rank 5 on, settled with `status`
 * and `result`; GitHub answers the links. Answers its id.
 */
async function settlePlan(
  sql: postgres.Sql,
  result: Record<string, unknown> | null,
  status = RunStatus.Done,
  gh: FakeGh = fakeGh(),
  tooling: readonly string[] = [],
) {
  await claimPlan(sql, `acme/shop`, [...SHOP_REFS, ...tooling], NOW)
  const ranks = [1, 3, 4, 2, ...tooling.map((_, index) => 5 + index)]
  for (const [index, ref] of [...SHOP_REFS, `acme/seed#9`, ...tooling].entries()) {
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, ${ref}, ${ref.split(`/`)[1].split(`#`)[0]}, 't', 'backlog',
        ${ranks[index]}, ${QueueStatus.Queued}, ${NOW}, ${NOW})`
  }
  const id = uuidV7()
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${id}, 'plan acme/shop', ${RunMode.Plan}, 'opus', 'medium',
      '/home/u/sync/code/shop', 1200, 5000000, 40, ${NOW}, ${NOW}, ${status})`
  await settleRun({
    sql,
    github: { ...ghCli(gh.exec), isOpen: () => Promise.reject(new Error(`asked GitHub`)) },
    now: () => NOW,
  }, {
    id,
    name: `plan acme/shop`,
    mode: RunMode.Plan,
    status,
    result,
    cwd: `/home/u/sync/code/shop`,
    startedAt: NOW,
    costMicros: null,
  })
  return id
}

/** Every queue item by rank, and the order stored for shop's next plan. */
const planOutcome = async (sql: postgres.Sql) => ({
  ranks: (await sql`SELECT issue, rank FROM queue_items ORDER BY rank, issue`)
    .map((row) => `${row.issue}@${row.rank}`),
  order: (await sql`SELECT order_refs FROM tick_plan_inputs WHERE repo = 'acme/shop'`)[0]
    ?.order_refs,
})

const UNTOUCHED = {
  ranks: [`acme/shop#1@1`, `acme/seed#9@2`, `acme/shop#2@3`, `acme/shop#3@4`],
  order: null,
}

Deno.test(`a done planning run's order ranks its candidates now and is kept for the next plan`, async () => {
  await withSchema(async (sql) => {
    const order = [`acme/shop#3`, `acme/seed#9`, `acme/shop#1`, `acme/shop#3`, 42]
    const id = await settlePlan(sql, { status: `done`, order })
    expect(await planOutcome(sql)).toEqual({
      // The seed item keeps its place: only shop's own ranks are handed out again.
      ranks: [`acme/shop#3@1`, `acme/seed#9@2`, `acme/shop#1@3`, `acme/shop#2@4`],
      order: [`acme/shop#3`, `acme/shop#1`],
    })
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 2 applied to acme/shop, 3 entries left out; ` +
      `0 of 0 relations written, 0 left out`,
    ])
  })
})

Deno.test(`a planning run links only a candidate's blocked_by relation to the owner's issue`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    const relations = [
      { from: `acme/shop#1`, to: `acme/seed#4`, kind: `blocked_by`, reason: `r` },
      { from: `acme/seed#9`, to: `acme/seed#4`, kind: `blocked_by` },
      { from: `acme/shop#2`, to: `denoland/deno#1`, kind: `blocked_by` },
      { from: `acme/shop#2`, to: `acme/seed#4`, kind: `related` },
      { from: `acme/shop#2`, to: `acme/SHOP#2`, kind: `blocked_by` },
      { from: `acme/shop#2`, to: `acme/seed#4`, kind: `duplicate` },
      `acme/shop#3 blocked_by acme/seed#4`,
    ]
    const id = await settlePlan(sql, { order: [], relations }, RunStatus.Done, gh)
    expect(gh.blockedBy.get(`acme/shop#1`)).toEqual([SEED_4])
    expect(linkPosts(gh)).toHaveLength(1)
    expect((await issueLinks(sql)).map((link) => `${link.from_issue} ${link.to_issue}`))
      .toEqual([`acme/shop#1 acme/seed#4`])
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 0 applied to acme/shop, 0 entries left out; ` +
      `1 of 7 relations written, 6 left out`,
    ])
  })
})

/** A `gh` that knows each `owner/repo#n` of `refs` as an open issue a blocker link can name. */
function knowing(...refs: string[]): FakeGh {
  const gh = fakeGh()
  for (const [index, ref] of refs.entries()) {
    const [repo, number] = ref.split(`#`)
    gh.restIssues.set(ref, {
      ...SEED_4,
      id: 100 + index,
      number: Number(number),
      repository_url: `https://api.github.com/repos/${repo}`,
    })
  }
  return gh
}

/** Records the open link `from` blocked by `to`, or one of `kind` or closed. */
const recorded = (
  sql: postgres.Sql,
  from: string,
  to: string,
  kind = `blocked_by`,
  open = true,
) =>
  sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
    VALUES (${from}, ${to}, ${kind}, ${open}, ${NOW})`

/** Settles a plan proposing `pairs` as blocked_by relations; answers the refusal and count notes. */
async function propose(sql: postgres.Sql, gh: FakeGh, ...pairs: [string, string][]) {
  const relations = pairs.map(([from, to]) => ({ from, to, kind: `blocked_by` }))
  const id = await settlePlan(sql, { order: [], relations }, RunStatus.Done, gh)
  return await notesOf(sql, id)
}

/** The notes of an answer of `all` relations that wrote `written` and refused `cycles`. */
const linkNotes = (written: number, all: number, ...cycles: string[]) => [
  ...cycles.map((path) => {
    const [from, to] = path.split(` → `)
    return `plan: left out ${from} blocked by ${to}: it closes a wait cycle: ${path}`
  }),
  `plan: order of 0 applied to acme/shop, 0 entries left out; ` +
  `${written} of ${all} relations written, ${all - written} left out`,
]

Deno.test(`a planning run leaves out a link that closes a cycle through a recorded link`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/shop#2`)
    await recorded(sql, `acme/shop#2`, `acme/shop#1`)
    expect(await propose(sql, gh, [`acme/shop#1`, `acme/shop#2`])).toEqual(
      linkNotes(0, 1, `acme/shop#1 → acme/shop#2 → acme/shop#1`),
    )
    expect(linkPosts(gh)).toEqual([])
    expect(await issueLinks(sql)).toHaveLength(1)
  })
})

Deno.test(`a planning run leaves out a link that closes a longer chain into a cycle`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/shop#2`)
    await recorded(sql, `acme/shop#2`, `acme/seed#4`)
    await recorded(sql, `acme/seed#4`, `acme/shop#1`)
    expect(await propose(sql, gh, [`acme/shop#1`, `acme/shop#2`])).toEqual(
      linkNotes(0, 1, `acme/shop#1 → acme/shop#2 → acme/seed#4 → acme/shop#1`),
    )
    expect(linkPosts(gh)).toEqual([])
  })
})

Deno.test(`a planning run leaves out a link that closes a cycle through a waiting row`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/seed#4`)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
        planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/seed#4', 'seed', 't', 'backlog', 9, ${QueueStatus.Waiting},
        ${[`acme/shop#1`]}, ${NOW}, ${NOW})`
    expect(await propose(sql, gh, [`acme/shop#1`, `acme/seed#4`])).toEqual(
      linkNotes(0, 1, `acme/shop#1 → acme/seed#4 → acme/shop#1`),
    )
    expect(linkPosts(gh)).toEqual([])
  })
})

Deno.test(`of two relations pointing at each other in one answer the second is left out`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/shop#1`, `acme/shop#2`)
    const notes = await propose(
      sql,
      gh,
      [`acme/shop#1`, `acme/shop#2`],
      [`acme/shop#2`, `acme/shop#1`],
    )
    expect(notes).toEqual(linkNotes(1, 2, `acme/shop#2 → acme/shop#1 → acme/shop#2`))
    expect(linkPosts(gh)).toHaveLength(1)
  })
})

Deno.test(`a cycle is found whatever the letter case of the recorded link`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/shop#2`)
    await recorded(sql, `ACME/Shop#2`, `Acme/SHOP#1`)
    // The relation is named as proposed, the path's other member as the link recorded it.
    expect(await propose(sql, gh, [`acme/shop#1`, `acme/shop#2`])).toEqual([
      `plan: left out acme/shop#1 blocked by acme/shop#2: it closes a wait cycle: ` +
      `acme/shop#1 → ACME/Shop#2 → acme/shop#1`,
      ...linkNotes(0, 1),
    ])
    expect(linkPosts(gh)).toEqual([])
  })
})

Deno.test(`a closed link and a related link close no cycle`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/shop#2`, `acme/shop#3`)
    await recorded(sql, `acme/shop#2`, `acme/shop#1`, `blocked_by`, false)
    await recorded(sql, `acme/shop#3`, `acme/shop#1`, `related`)
    const notes = await propose(
      sql,
      gh,
      [`acme/shop#1`, `acme/shop#2`],
      [`acme/shop#1`, `acme/shop#3`],
    )
    expect(notes).toEqual(linkNotes(2, 2))
    expect(linkPosts(gh)).toHaveLength(2)
  })
})

Deno.test(`a link this answer wrote to a closed blocker closes no cycle`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/shop#1`, `acme/shop#2`)
    gh.restIssues.set(`acme/shop#2`, { ...gh.restIssues.get(`acme/shop#2`)!, state: `closed` })
    const notes = await propose(
      sql,
      gh,
      [`acme/shop#1`, `acme/shop#2`],
      [`acme/shop#2`, `acme/shop#1`],
    )
    expect(notes).toEqual(linkNotes(2, 2))
  })
})

Deno.test(`a planning run may propose a link that is already recorded`, async () => {
  await withSchema(async (sql) => {
    const gh = knowing(`acme/shop#2`)
    await recorded(sql, `acme/shop#1`, `acme/shop#2`)
    expect(await propose(sql, gh, [`acme/shop#1`, `acme/shop#2`])).toEqual(linkNotes(1, 1))
    expect(linkPosts(gh)).toHaveLength(1)
  })
})

Deno.test(`a planning run orders and links its tooling candidates as its own`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    const order = [`acme/dotfiles#7`, `acme/shop#2`]
    const relations = [{ from: `acme/dotfiles#7`, to: `acme/seed#4`, kind: `blocked_by` }]
    const id = await settlePlan(sql, { order, relations }, RunStatus.Done, gh, [`acme/dotfiles#7`])
    expect(await planOutcome(sql)).toEqual({
      ranks: [
        `acme/dotfiles#7@1`,
        `acme/seed#9@2`,
        `acme/shop#2@3`,
        `acme/shop#1@4`,
        `acme/shop#3@5`,
      ],
      order,
    })
    expect(gh.blockedBy.get(`acme/dotfiles#7`)).toEqual([SEED_4])
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 2 applied to acme/shop, 0 entries left out; ` +
      `1 of 1 relations written, 0 left out`,
    ])
  })
})

Deno.test(`a relation an earlier planning run recorded is listed in the next plan brief, its own row winning`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    gh.views.set(`acme/seed#5`, { ...gh.view(issue(5), `acme/seed`), state: `CLOSED` })
    const relations = [
      { from: `acme/shop#1`, to: `acme/seed#4`, kind: `blocked_by` },
      { from: `acme/shop#2`, to: `acme/seed#5`, kind: `related` },
      { from: `acme/shop#3`, to: `acme/seed#6`, kind: `related` },
    ]
    const id = await settlePlan(sql, { order: [], relations }, RunStatus.Done, gh)
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 0 applied to acme/shop, 0 entries left out; ` +
      `2 of 3 relations written, 1 left out`,
    ])
    // The mirror holds the same related pair in other letter case and state, and one of its own.
    for (
      const [from, to, kind, open] of [
        [`acme/SHOP#2`, `acme/seed#5`, `related`, true],
        [`acme/shop#3`, `acme/seed#7`, `blocked_by`, null],
      ] as const
    ) {
      await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
        VALUES (${from}, ${to}, ${kind}, ${open}, ${NOW})`
    }
    const plan = { repo: `acme/shop`, candidates: [] }
    const brief = planBriefText(`Plan.`, plan, await readRelations(sql, SHOP_REFS), [])
    expect(brief.slice(brief.indexOf(`## Relations already recorded`)).split(`\n`)).toEqual([
      `## Relations already recorded`,
      ``,
      `- acme/shop#1 blocked_by acme/seed#4 (open)`,
      `- acme/shop#2 related acme/seed#5 (closed)`,
      `- acme/shop#3 blocked_by acme/seed#7`,
    ])
  })
})

/** A `skipped` planning decision on live shop: a refusal unless `refusal` is undefined. */
const planningSkip = (reason: string) => ({
  kind: DecisionKind.Skipped,
  reason: `planning acme/shop: ${reason}`,
  project: `shop` as string | null,
  issue: null,
  rank: null,
  waitsOn: [],
  refusal: true as true | undefined,
})
const LIVE_SHOP = new Set([`shop`])

Deno.test(`a plan refused twice for the same reason writes one skipped row, a new reason one more`, async () => {
  await withSchema(async (sql) => {
    const room = { ...planningSkip(`no room`), refusal: undefined }
    for (const reason of [`its repository is odd`, `its repository is odd`, `a new reason`]) {
      await sql.begin(async (tx) => {
        const kept = await unrecordedRefusals(tx, [planningSkip(reason), room])
        await insertDecisions(tx, uuidV7(), kept, NOW, LIVE_SHOP)
      })
    }
    // The live project's other planning skip is no row.
    const rows = await sql`SELECT reason FROM tick_decisions ORDER BY id`
    expect(rows.map((row) => row.reason)).toEqual([
      `planning acme/shop: its repository is odd`,
      `planning acme/shop: a new reason`,
    ])
  })
})

Deno.test(`a skipped decision of no project is no row unless it is a refusal`, async () => {
  await withSchema(async (sql) => {
    const none = { ...planningSkip(`no room`), project: null, refusal: undefined }
    const refused = { ...planningSkip(`its repository is odd`), project: null }
    await sql.begin((tx) => insertDecisions(tx, uuidV7(), [none, refused], NOW, LIVE_SHOP))
    const rows = await sql`SELECT reason FROM tick_decisions ORDER BY id`
    expect(rows.map((row) => row.reason)).toEqual([`planning acme/shop: its repository is odd`])
  })
})

Deno.test(`every kind but skipped is a row of a live project, in order`, async () => {
  await withSchema(async (sql) => {
    const kinds = Object.values(DecisionKind).filter((kind) => typeof kind === `number`)
      .filter((kind) => kind !== DecisionKind.Skipped)
    const decisions = kinds.map((kind, rank) => ({
      kind,
      reason: `kind ${kind}`,
      project: `shop`,
      issue: `acme/shop#${kind}`,
      rank,
      waitsOn: [`acme/shop#99`],
    }))
    await sql.begin((tx) => insertDecisions(tx, uuidV7(), decisions, NOW, LIVE_SHOP))
    const rows = await sql`SELECT kind, reason, project, issue, rank, waits_on, at
      FROM tick_decisions ORDER BY id`
    expect(rows.map((row) => ({ ...row }))).toEqual(decisions.map((d) => ({
      kind: d.kind,
      reason: d.reason,
      project: d.project,
      issue: d.issue,
      rank: d.rank,
      waits_on: d.waitsOn,
      at: NOW,
    })))
  })
})

Deno.test(`a planning run's relations past the 50th are left out unread`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`acme/seed#4`, SEED_4)
    const related = { from: `acme/shop#1`, to: `acme/seed#4`, kind: `related` }
    const relations = [
      ...Array(PLAN_RELATIONS_MAX).fill(related),
      { ...related, kind: `blocked_by` },
    ]
    const id = await settlePlan(sql, { order: [], relations }, RunStatus.Done, gh)
    expect(linkPosts(gh)).toEqual([])
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 0 applied to acme/shop, 0 entries left out; ` +
      `0 of 51 relations written, 51 left out`,
    ])
  })
})

for (
  const [what, result, status, note] of [
    [`a failed planning run`, { order: [`acme/shop#3`] }, RunStatus.Failed, `ended failed`],
    [
      `an answer whose order is no list`,
      { order: `acme/shop#3` },
      RunStatus.Done,
      `the answer has no order`,
    ],
    [`a run with no answer`, null, RunStatus.Done, `the answer has no order`],
  ] as const
) {
  Deno.test(`${what} leaves the queue and the stored order as they are, and says why`, async () => {
    await withSchema(async (sql) => {
      const id = await settlePlan(sql, result, status)
      expect(await planOutcome(sql)).toEqual(UNTOUCHED)
      expect(await notesOf(sql, id)).toEqual([`plan: ${note}; the queue keeps its order`])
    })
  })
}

Deno.test(`settling a planning run twice leaves the same queue`, async () => {
  await withSchema(async (sql) => {
    const result = { order: [`acme/shop#2`] }
    await settlePlan(sql, result)
    const once = await planOutcome(sql)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Done)
    await settleRun({ sql, github: ghCli(fakeGh().exec), now: () => NOW }, {
      id,
      name: `plan acme/shop`,
      mode: RunMode.Plan,
      status: RunStatus.Done,
      result,
      cwd: `/w`,
      startedAt: NOW,
      costMicros: null,
    })
    expect(await planOutcome(sql)).toEqual(once)
    expect(once.ranks[0]).toBe(`acme/shop#2@1`)
  })
})

Deno.test(`of two starters racing for one decision, exactly one claims and starts`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const decision = {
      kind: DecisionKind.Start,
      reason: `next`,
      project: `shop`,
      issue: ISSUE,
      rank: 1,
      waitsOn: [],
    }
    await Promise.all([startDecided([decision], deps), startDecided([decision], deps)])
    expect(started.length).toBe(1)
    expect((await claimOf(sql)).run_id).toBe(started[0].id)
  })
})

Deno.test(`a dispatcher killed before the unit holds the item until the lease passes, then it starts once`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const killed = starter(sql, () => Promise.reject(new Error(`killed`)))
    await passAt(sql, NOW, killed.deps)
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
    expect(await sql`SELECT 1 FROM runs`).toEqual([])

    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, new Date(AFTER_LEASE.getTime() - 1), deps)
    expect(started).toEqual([])

    const log = await passAt(sql, AFTER_LEASE, deps)
    await passAt(sql, AFTER_LEASE, deps)
    expect(started.length).toBe(1)
    expect(log.join(`\n`)).toContain(`lease expired: ${ISSUE}`)
    expect((await claimOf(sql)).run_id).toBe(started[0].id)
  })
})

Deno.test(`a run still running past the lease keeps its item claimed and nothing starts`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const killed = starter(sql, async (input) => {
      await runRow(sql, input.id!, RunStatus.Running)
      throw new Error(`killed`)
    })
    await passAt(sql, NOW, killed.deps)
    const held = await claimOf(sql)

    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, AFTER_LEASE, deps)
    expect(started).toEqual([])
    expect(await claimOf(sql)).toEqual(held)
  })
})

Deno.test(`a failed start gives the item back and the next pass starts it again`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const { deps } = starter(sql, () => Promise.resolve())
    const failing: StarterDeps = {
      ...deps,
      start: () => Promise.resolve({ code: 1, body: { success: false, error: `no unit` } }),
    }
    await passAt(sql, NOW, failing)
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      run_id: expect.any(String),
      lease_until: null,
    })

    const started: StartInput[] = []
    const again = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, NOW, again.deps)
    expect(started.length).toBe(1)
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
  })
})

Deno.test(`a tick that read a row before it was claimed cannot overwrite the claim`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const runId = uuidV7()
    const write = sql.begin(`ISOLATION LEVEL REPEATABLE READ`, async (tx) => {
      const [item] = await readItems(tx, NOW) as QueueItem[]
      expect(await claimItem(sql, ISSUE, runId, AFTER_LEASE, NOW)).toBe(true)
      await saveItem(tx, { ...item, title: `Stale` }, NOW)
    })
    await expect(write).rejects.toThrow(`could not serialize access`)
    expect(await claimOf(sql)).toMatchObject({ status: QueueStatus.Claimed, run_id: runId })
  })
})

/**
 * `sql` whose next tick sees `write` committed by another process after the pass read its rows, as
 * when a lead run ends or a planning run re-ranks the queue during a pass.
 */
function writtenDuringPass(
  sql: postgres.Sql,
  write: (other: postgres.Sql) => Promise<unknown>,
): postgres.Sql {
  let written = false
  // deno-lint-ignore no-explicit-any
  const begin = async (...args: any[]) => {
    // deno-lint-ignore no-explicit-any
    const outcome = await (sql.begin as any)(...args)
    if (!written && typeof args[0] === `string` && args[0].includes(`REPEATABLE READ`)) {
      written = true
      await write(sql)
    }
    return outcome
  }
  return new Proxy(sql, {
    get: (target, key) => key === `begin` ? begin : Reflect.get(target, key),
  })
}

/** When another process writes a row during the pass at {@link NOW}. */
const DURING = new Date(NOW.getTime() + 1000)

/** Settles `ISSUE`'s row as its run does when it ends asking the owner. */
const settleIssue = (other: postgres.Sql | postgres.TransactionSql) =>
  other`UPDATE queue_items SET status = ${QueueStatus.Waiting}, reason = 'asked the owner',
    lease_until = NULL, updated_at = ${DURING} WHERE issue = ${ISSUE}`

/** Re-ranks `ISSUE`'s row as a planning run that ends does (`rerank` in `apply-plan.ts`). */
const rerankIssue = (other: postgres.Sql) =>
  other`UPDATE queue_items SET rank = 7, reason = 'planned again', updated_at = ${DURING}
    WHERE issue = ${ISSUE}`

/**
 * One pass at {@link NOW} whose tick runs on `tickSql` and reads `github`; answers the lines it
 * logged that hold the tick's result, so the last one is that result.
 */
async function passWith(
  sql: postgres.Sql,
  tickSql: postgres.Sql,
  github = tickDeps(sql, NOW).github,
): Promise<string[]> {
  const log: string[] = []
  const { deps } = starter(sql, () => Promise.resolve())
  await freshUsage(sql, NOW)
  await startingPass(
    { ...tickDeps(sql, NOW), sql: tickSql, github },
    { ...deps, now: () => NOW },
    (text) => log.push(text),
  )
  return log.filter((text) => text.startsWith(`dispatcher: tick `))
}

Deno.test(`a pass keeps its work when a run settles its item during the pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const { deps } = starter(sql, () => Promise.resolve())
    await passAt(sql, NOW, deps)
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
    // Gives the next pass a write for the claimed row: a new plan sets the title GitHub has.
    await sql`UPDATE queue_items SET title = 'Old title' WHERE issue = ${ISSUE}`
    await sql`DELETE FROM queue_plan`
    const log = await passWith(sql, writtenDuringPass(sql, settleIssue))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).toContain(`kept ${ISSUE} as it changed during the pass`)
    const [row] = await sql`SELECT status, reason, title FROM queue_items WHERE issue = ${ISSUE}`
    expect({ ...row }).toEqual({
      status: QueueStatus.Waiting,
      reason: `asked the owner`,
      title: `Old title`,
    })
  })
})

Deno.test(`a pass whose save waits for the run settling its item keeps the run's row and its own work`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // `Fix it` is not the title GitHub has, so the pass saves the row.
    await queueRow(sql, QueueStatus.Queued)
    const log = await landsFirst(sql, settleIssue, () => passWith(sql, sql))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).toContain(`kept ${ISSUE} as it changed during the pass`)
    const [row] = await sql`SELECT status, reason, title FROM queue_items WHERE issue = ${ISSUE}`
    expect({ ...row }).toEqual({
      status: QueueStatus.Waiting,
      reason: `asked the owner`,
      title: `Fix it`,
    })
    expect([...await sql`SELECT 1 FROM tick_passes`]).toHaveLength(1)
  })
})

Deno.test(`a pass fails when a save fails with an error other than a changed row`, async () => {
  await withFreshSchema(async (sql) => {
    await liveShop(sql)
    await sql.unsafe(`
      CREATE FUNCTION refuse_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'private-value-1801' USING ERRCODE = 'check_violation'; END $$;
      CREATE TRIGGER refuse BEFORE INSERT OR UPDATE ON queue_items
        FOR EACH ROW EXECUTE FUNCTION refuse_write();`)
    const log = await passWith(sql, sql)
    expect(log.at(-1)).toBe(`dispatcher: tick failed: database error`)
  })
})

Deno.test(`reopening an aged-out issue keeps a concurrent writer's change`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Done)
    await sql`UPDATE queue_items SET updated_at = updated_at - interval '31 days'`
    const log = await passWith(sql, writtenDuringPass(sql, settleIssue))
    expect(log.at(-1)).toContain(`kept ${ISSUE} as it changed during the pass`)
    const [row] = await sql`SELECT status, reason FROM queue_items WHERE issue = ${ISSUE}`
    expect({ ...row }).toEqual({ status: QueueStatus.Waiting, reason: `asked the owner` })
  })
})

Deno.test(`a pass keeps a planning run's new rank and still records the item's start`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // `Fix it` is not the title GitHub has, so the pass saves the row.
    await queueRow(sql, QueueStatus.Queued)
    const log = await passWith(sql, writtenDuringPass(sql, rerankIssue))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).toContain(`kept ${ISSUE} as it changed during the pass`)
    const [row] = await sql`SELECT rank, reason, title FROM queue_items WHERE issue = ${ISSUE}`
    expect({ ...row }).toEqual({ rank: 7, reason: `planned again`, title: `Fix it` })
    const kinds = await sql`SELECT kind FROM tick_decisions WHERE issue = ${ISSUE}`
    expect(kinds.map((decision) => decision.kind)).toEqual([DecisionKind.Start])
  })
})

Deno.test(`a pass records no drop of an item a planning run re-ranks during the pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Queued)
    const gh = shopGh()
    gh.views.set(ISSUE, { ...gh.view(issue(1, [`p1-critical`]), `acme/shop`), state: `CLOSED` })
    const log = await passWith(sql, writtenDuringPass(sql, rerankIssue), ghCli(gh.exec))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).toContain(`kept ${ISSUE} as it changed during the pass`)
    const [row] = await sql`SELECT status, rank FROM queue_items WHERE issue = ${ISSUE}`
    expect({ ...row }).toEqual({ status: QueueStatus.Queued, rank: 7 })
    expect([...await sql`SELECT kind FROM tick_decisions WHERE issue = ${ISSUE}`]).toEqual([])
  })
})

Deno.test(`a row re-ranked during the pass keeps its skip reason, and every other row gets its new one`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Queued)
    await sql`UPDATE queue_items SET skip_reason = 'held: load' WHERE issue = ${ISSUE}`
    // The pass saves no row of this done one, but would clear its reason, and it changes under it.
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status,
        skip_reason, planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/shop#9', 'shop', 'Old', 'p1', 2, ${QueueStatus.Done},
        'stale', ${NOW}, ${NOW})`
    const log = await passWith(
      sql,
      writtenDuringPass(
        sql,
        (other) =>
          other`UPDATE queue_items SET rank = 7, updated_at = ${DURING}
            WHERE issue = 'acme/shop#9'`,
      ),
    )
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect([...await sql`SELECT 1 FROM tick_passes`].length).toBe(1)
    const rows = await sql`SELECT issue, skip_reason FROM queue_items ORDER BY issue`
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { issue: ISSUE, skip_reason: null },
      { issue: `acme/shop#9`, skip_reason: `stale` },
    ])
  })
})

Deno.test(`a pass records the skip reasons of other rows beside a kept row's last reason`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Queued)
    await sql`UPDATE queue_items SET skip_reason = 'held: load' WHERE issue = ${ISSUE}`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status,
        skip_reason, planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/shop#9', 'shop', 'Old', 'p1', 2, ${QueueStatus.Done},
        'stale', ${NOW}, ${NOW})`
    const gh = shopGh()
    gh.views.set(ISSUE, { ...gh.view(issue(1, [`p1-critical`]), `acme/shop`), state: `CLOSED` })
    await passWith(sql, writtenDuringPass(sql, rerankIssue), ghCli(gh.exec))
    const rows = await sql`SELECT issue, skip_reason FROM queue_items ORDER BY issue`
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { issue: ISSUE, skip_reason: `held: load` },
      { issue: `acme/shop#9`, skip_reason: null },
    ])
  })
})

const RELEASE_ENTRY = { pr: `acme/libs#7`, head: `a`.repeat(40), release: `minor` }

Deno.test(`a pass leaves a merged item for the next pass when a planning run re-ranks it`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Queued)
    await sql`UPDATE queue_items SET merges = ${sql.json([RELEASE_ENTRY])} WHERE issue = ${ISSUE}`
    const gh = shopGh()
    gh.prStates.set(RELEASE_ENTRY.pr, { state: `MERGED` })
    gh.mainFiles.set(
      `acme/libs:.ringmaster/release.json`,
      JSON.stringify({
        bump: [`deno`, `task`, `bump`, `{version}`],
        checks: [[`deno`, `task`, `check`]],
        tag: `v{version}`,
        jsr: [`@acme/libs`],
      }),
    )
    const log = await passWith(sql, writtenDuringPass(sql, rerankIssue), ghCli(gh.exec))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).toContain(`kept ${ISSUE} as it changed during the pass`)
    const [row] = await sql`SELECT rank, reason, merges FROM queue_items WHERE issue = ${ISSUE}`
    expect({ ...row }).toEqual({ rank: 7, reason: `planned again`, merges: [RELEASE_ENTRY] })
    expect([...await sql`SELECT 1 FROM queue_releases`]).toEqual([])
  })
})

Deno.test(`a pass keeps the blocker links a run writes during the pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Waiting)
    await sql`UPDATE queue_items SET waits_on = ${[`acme/shop#2`, `acme/shop#3`]}::text[]
      WHERE issue = ${ISSUE}`
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
      VALUES (${ISSUE}, 'acme/shop#2', 'blocked_by', false, 'Two', ${NOW})`
    const gh = shopGh()
    for (const n of [2, 3]) gh.views.set(`acme/shop#${n}`, gh.view(issue(n), `acme/shop`))
    // The run that ends waiting links both blockers (`saveIssueLink` in `engine-runs/store.ts`).
    const linked = async (other: postgres.Sql) => {
      await other`UPDATE issue_links SET title = 'Two, from the run', at = ${DURING}`
      await other`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
        VALUES (${ISSUE}, 'acme/shop#3', 'blocked_by', true, 'Three, from the run', ${DURING})`
    }
    const log = await passWith(sql, writtenDuringPass(sql, linked), ghCli(gh.exec))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).toContain(`kept the links to acme/shop#2 as one changed during the pass`)
    expect(log.at(-1)).toContain(
      `kept the link ${ISSUE} → acme/shop#3 as it changed during the pass`,
    )
    expect((await issueLinks(sql)).map((link) => link.title)).toEqual([
      `Two, from the run`,
      `Three, from the run`,
    ])
  })
})

Deno.test(`a claim its run settles while a pass expires it stays as the run settled it`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Claimed, uuidV7(), PAST)
    // The question the run asked holds the row it settles.
    await sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at)
      VALUES (${uuidV7()}, 'shop', ${ISSUE}, 'run', 'decision', 'A or B?', ${PAST})`
    const log = await landsFirst(sql, settleIssue, () => passWith(sql, sql))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).not.toContain(`lease expired`)
    const [row] = await sql`SELECT status, reason, attempts FROM queue_items WHERE issue = ${ISSUE}`
    expect({ ...row }).toEqual({
      status: QueueStatus.Waiting,
      reason: `asked the owner`,
      attempts: 0,
    })
  })
})

Deno.test(`a pass leaves a row deleted when another process deletes it during the pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // `Fix it` is not the title GitHub has, so the pass saves the row.
    await queueRow(sql, QueueStatus.Queued)
    const deleted = (other: postgres.Sql) => other`DELETE FROM queue_items WHERE issue = ${ISSUE}`
    const log = await passWith(sql, writtenDuringPass(sql, deleted))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(log.at(-1)).toContain(`kept ${ISSUE} as it changed during the pass`)
    expect([...await sql`SELECT issue FROM queue_items WHERE issue = ${ISSUE}`]).toEqual([])
  })
})

/** A time after {@link NOW}: the start of a later pass, or another writer's write. */
const later = (ms: number) => new Date(NOW.getTime() + ms)

/** `ISSUE`'s row as the next pass reads it, in a transaction of its own. */
const readIssue = (sql: postgres.Sql) =>
  sql.begin(async (tx) => (await readItems(tx, NOW))[0]) as Promise<QueueItem>

/** Saves `item` at `now` in a READ COMMITTED transaction; answers whether it was saved. */
const saveAt = (sql: postgres.Sql, item: QueueItem, now: Date) =>
  sql.begin((tx) => saveUnlessChanged(tx, item, now)) as Promise<boolean>

/** `ISSUE`'s row's title and version. */
async function titleOf(sql: postgres.Sql) {
  const [row] = await sql`SELECT title, updated_at FROM queue_items WHERE issue = ${ISSUE}`
  return { ...row }
}

Deno.test(`saving a row unchanged since the pass read it writes it at the pass's time`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const item = await readIssue(sql)
    expect(await saveAt(sql, { ...item, title: `Ours` }, later(2000))).toBe(true)
    expect(await titleOf(sql)).toEqual({ title: `Ours`, updated_at: later(2000) })
  })
})

Deno.test(`saving a row the pass itself wrote earlier in the pass writes it`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const item = await readIssue(sql)
    await sql.begin(async (tx) => {
      // An earlier write of the same pass, as carry-over or a landed merge makes, stamps its time.
      await tx`UPDATE queue_items SET rank = 2, updated_at = ${later(2000)} WHERE issue = ${ISSUE}`
      expect(await saveUnlessChanged(tx, { ...item, title: `Ours` }, later(2000))).toBe(true)
    })
    expect(await titleOf(sql)).toEqual({ title: `Ours`, updated_at: later(2000) })
  })
})

Deno.test(`a save outside repeatable read keeps the values of a writer that changed the row after the read`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const item = await readIssue(sql)
    await sql`UPDATE queue_items SET title = 'Theirs', updated_at = ${later(1000)}
      WHERE issue = ${ISSUE}`
    expect(await saveAt(sql, { ...item, title: `Ours` }, later(2000))).toBe(false)
    expect(await titleOf(sql)).toEqual({ title: `Theirs`, updated_at: later(1000) })
  })
})

Deno.test(`a save outside repeatable read never inserts again a row another writer deleted after the read`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const item = await readIssue(sql)
    await sql`DELETE FROM queue_items WHERE issue = ${ISSUE}`
    expect(await saveAt(sql, { ...item, title: `Ours` }, later(2000))).toBe(false)
    expect([...await sql`SELECT issue FROM queue_items`]).toEqual([])
  })
})

Deno.test(`saving an item new to the pass inserts its row when the issue has none`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const item = await readIssue(sql)
    await sql`DELETE FROM queue_items`
    const fresh = { ...item, id: uuidV7(), title: `Ours`, updatedAt: null }
    expect(await saveAt(sql, fresh, later(2000))).toBe(true)
    expect(await titleOf(sql)).toEqual({ title: `Ours`, updated_at: later(2000) })
  })
})

Deno.test(`saving an item new to the pass keeps the row another writer made for that issue`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const item = await readIssue(sql)
    const fresh = { ...item, id: uuidV7(), title: `Ours`, updatedAt: null }
    expect(await saveAt(sql, fresh, later(2000))).toBe(false)
    expect(await titleOf(sql)).toEqual({ title: `Fix it`, updated_at: NOW })
  })
})

Deno.test(`saving a claimed row keeps its claim and writes its other fields`, async () => {
  await withSchema(async (sql) => {
    const runId = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, runId, AFTER_LEASE)
    const item = await readIssue(sql)
    expect(await saveAt(sql, { ...item, title: `New title` }, NOW)).toBe(true)
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Claimed,
      run_id: runId,
      lease_until: AFTER_LEASE,
    })
    const [{ title }] = await sql`SELECT title FROM queue_items WHERE issue = ${ISSUE}`
    expect(title).toBe(`New title`)
  })
})

Deno.test(`a shadow-mode pass claims nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    const { deps } = starter(sql, () => Promise.resolve())
    await passAt(sql, NOW, deps)
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      run_id: null,
      lease_until: null,
    })
  })
})

Deno.test(`a paused pass still expires a claim`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    const { deps } = starter(sql, () => Promise.resolve())
    const log = await passAt(sql, NOW, deps)
    expect(await claimOf(sql)).toEqual(expired(id))
    expect(log.join(`\n`)).toContain(`lease expired: ${ISSUE}`)
  })
})

Deno.test(`a pass closes dead runs before its tick, so their claims expire in that pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Running)
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    const { deps } = starter(sql, () => Promise.resolve())
    const closing: StarterDeps = {
      ...deps,
      closeDeadRuns: async () => {
        await sql`UPDATE runs SET status = ${RunStatus.Failed}, ended_at = ${LONG_ENDED}
          WHERE id = ${id}`
      },
    }
    const log = await passAt(sql, NOW, closing)
    expect(log.join(`\n`)).toContain(`lease expired: ${ISSUE}`)
  })
})

const GATE_PR = `acme/shop#9`
const GATE_HEAD = `a`.repeat(40)

/** A fake `gh` on which {@link GATE_PR} passed its gate, its checks and main green. */
function gatePassedGh() {
  const fake = shopGh()
  const comments = [{
    author: { login: `acme` },
    body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${GATE_HEAD} -->`,
    createdAt: `2026-12-01T00:00:00Z`,
  }]
  const pull = {
    title: `feat: thing`,
    author: { login: `acme` },
    headRefOid: GATE_HEAD,
    comments,
    labels: [],
  }
  fake.search = [{ number: 9, repository: { nameWithOwner: `acme/shop` }, url: `x` }]
  fake.gateViews.set(GATE_PR, { ...pull, url: `x`, closingIssuesReferences: [] })
  fake.mergeViews.set(GATE_PR, {
    ...pull,
    state: `OPEN`,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    baseRefName: `main`,
    headRefName: `feat/thing`,
    isCrossRepository: false,
    closingIssuesReferences: [],
    statusCheckRollup: [{ context: `ci/woodpecker/pr/ci`, state: `SUCCESS` }],
  })
  fake.mainCommits.set(`acme/shop`, [{ oid: `c`.repeat(40), state: `SUCCESS`, contexts: [] }])
  return fake
}

const isMerge = (argv: string[]) => argv[1] === `pr` && argv[2] === `merge`

Deno.test(`a deploy-refused merge sweep retries on the next pass after the tick committed`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const { deps } = starter(sql, () => Promise.resolve())
    const github = ghCli(fake.exec)
    const log: string[] = []
    const after = await passUntilStarts({ ...tickDeps(sql, NOW), github }, deps, (l) => log.push(l))
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
    deps.deployRefusal = () => Promise.resolve(`deploying`)
    await after!()
    expect(log).toContain(`merge-green: refused 1 PR(s): deploying`)
    expect(fake.calls.filter(isMerge)).toHaveLength(0)
    deps.deployRefusal = () => Promise.resolve(null)
    const later = new Date(NOW.getTime() + 60_000)
    await startingPass({ ...tickDeps(sql, later), github }, deps, () => {})
    expect(fake.calls.filter(isMerge)).toHaveLength(1)
    // Only the owed repository was searched, so the last full search keeps its time.
    expect(await sql`SELECT swept_at, owed FROM gate_sweep`).toEqual([{ swept_at: NOW, owed: [] }])
  })
})

/**
 * A busy merge chain on which the after part of a pass at {@link NOW}, which searched, is replaced
 * by that of a pass `minutes` later. Answers once the chain is idle again.
 */
async function replacedPass(sql: postgres.Sql, fake: FakeGh, deps: StarterDeps, minutes: number) {
  const chain = afterChain(() => {}, new AbortController().signal, () => 0)
  const github = ghCli(fake.exec)
  const busy = Promise.withResolvers<void>()
  chain.due(() => busy.promise)
  for (const at of [NOW, new Date(NOW.getTime() + minutes * 60_000)]) {
    chain.due((await passUntilStarts({ ...tickDeps(sql, at), github }, deps, () => {}))!)
  }
  busy.resolve()
  await chain.settled()
}

Deno.test(`merges whose after part a pass with no search replaced are found by the next pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await seedReleaseRow(sql, SHOP_REPO, `acme/shop#99`)
    const fake = gatePassedGh()
    const { deps } = starter(sql, () => Promise.resolve())
    await replacedPass(sql, fake, deps, 1)
    expect(fake.calls.filter(isMerge)).toHaveLength(0)
    const next = new Date(NOW.getTime() + 2 * 60_000)
    await startingPass({ ...tickDeps(sql, next), github: ghCli(fake.exec) }, deps, () => {})
    expect(fake.calls.filter(isMerge)).toHaveLength(1)
    // Only the owed repository was searched, so the last full search keeps its time.
    expect(await sql`SELECT swept_at, owed FROM gate_sweep`).toEqual([{ swept_at: NOW, owed: [] }])
  })
})

Deno.test(`a replaced after part leaves the newer pass's sweep time alone`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const { deps } = starter(sql, () => Promise.resolve())
    await replacedPass(sql, fake, deps, 10)
    const newer = new Date(NOW.getTime() + 10 * 60_000)
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: newer }])
  })
})

for (const reason of [`a newer sweep`, `an active old engine`, `a marker read failure`]) {
  Deno.test(`a refused merge sweep preserves the cooldown with ${reason}`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      const fake = gatePassedGh()
      const { deps } = starter(sql, () => Promise.resolve())
      const pass = { ...tickDeps(sql, NOW), github: ghCli(fake.exec) }
      const after = await passUntilStarts(pass, deps, () => {})
      let reserved = NOW
      if (reason === `a newer sweep`) {
        reserved = new Date(NOW.getTime() + 10 * 60_000)
        await sql`UPDATE gate_sweep SET swept_at = ${reserved}`
        deps.deployRefusal = () => Promise.resolve(`deploying`)
      } else if (reason === `an active old engine`) {
        deps.oldEngineState = () => Promise.resolve(`active`)
      } else deps.deployRefusal = () => Promise.reject(new Error(`unreadable`))
      await after!()
      expect(fake.calls.filter(isMerge)).toHaveLength(0)
      expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: reserved }])
    })
  })
}

Deno.test(`a gate-passed PR of a live project merges after the tick commits, with no lead run`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const seen: number[] = []
    const exec: typeof fake.exec = async (argv, options) => {
      if (isMerge(argv)) {
        // Another connection of the pool sees only what the tick has committed.
        const rows = await sql`SELECT 1 FROM tick_decisions WHERE issue = ${GATE_PR}`
        seen.push(rows.length)
      }
      return await fake.exec(argv, options)
    }
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const log: string[] = []
    await startingPass(
      {
        sql,
        github: ghCli(exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    expect(fake.calls.filter(isMerge).map((argv) => argv.slice(3))).toEqual([
      [
        `9`,
        `--repo`,
        `acme/shop`,
        `--squash`,
        `--delete-branch`,
        `--match-head-commit`,
        GATE_HEAD,
      ],
    ])
    expect(seen).toEqual([1])
    expect(started.some((input) => input.issue === GATE_PR)).toBe(false)
    expect(log.at(-1)).toBe(`merge-green: ${GATE_PR} merged at aaaaaaa`)
  })
})

Deno.test(`a pass logs a refused pipeline cancellation and waits for WIP`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    fake.mergeViews.set(GATE_PR, {
      ...fake.mergeViews.get(GATE_PR) as object,
      statusCheckRollup: [
        { context: `ci/woodpecker/pr/wip`, state: `PENDING`, targetUrl: pipelineUrl(41) },
        { context: `ci/woodpecker/pr/ci`, state: `SUCCESS`, targetUrl: pipelineUrl(42) },
      ],
    })
    const cancellations: [string, number, string][] = []
    const ci = {
      ...fakeCi(),
      cancelRedundantPipelines(repo: string, pr: number, head: string) {
        cancellations.push([repo, pr, head])
        return Promise.resolve([41])
      },
    }
    const log: string[] = []
    await startingPass(
      { ...tickDeps(sql, NOW), github: ghCli(fake.exec) },
      starter(sql, () => Promise.resolve()).deps,
      (text) => log.push(text),
      ci,
    )
    expect(cancellations).toEqual([[`acme/shop`, 9, GATE_HEAD]])
    expect(log).toContain(`merge-green: ${GATE_PR} could not cancel redundant pipeline 41`)
    expect(fake.calls.filter(isMerge)).toHaveLength(0)
    expect(log).toContain(`merge-green: ${GATE_PR} held: 1 check(s) are not green`)
  })
})

Deno.test(`a pass starts the lead run its tick decided before it merges a gate-passed PR`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const fake = gatePassedGh()
    const order: string[] = []
    const exec: typeof fake.exec = (argv, options) => {
      if (isMerge(argv)) order.push(`merge`)
      return fake.exec(argv, options)
    }
    const { deps } = starter(sql, (input) => {
      order.push(`start:${input.issue}`)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      () => {},
    )
    expect(order).toEqual([`start:acme/shop#1`, `merge`])
  })
})

Deno.test(`a pass closes the narrowed issue whose queue item stored the merged PR`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const narrowed = `acme/shop#5`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, merges,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${narrowed}, 'shop', 'Narrowed', 'p1', 1, ${QueueStatus.Queued},
        ${sql.json([{ pr: GATE_PR, head: GATE_HEAD }])}, ${NOW}, ${NOW})`
    const fake = gatePassedGh()
    fake.views.set(narrowed, fake.view(issue(5), `acme/shop`))
    const repository_url = `https://api.github.com/repos/acme/shop`
    fake.restIssues.set(narrowed, { number: 5, state: `open`, repository_url })
    fake.stepHits.set(`acme/shop`, [{ number: 6, body: `Step of #5`, author: { login: `acme` } }])
    fake.closingPulls.set(`acme/shop`, [])
    const view = fake.mergeViews.get(GATE_PR)!
    fake.mergeViews.set(GATE_PR, { ...view, body: `Narrows #5 to its first step.` })
    const { deps } = starter(sql, () => Promise.resolve())
    const log: string[] = []
    const github = ghCli(fake.exec)
    const pass = { sql, github, now: () => NOW, signals: signals(), conditions: conditions() }
    await startingPass({ ...pass, scan: () => Promise.resolve(true) }, deps, (t) => log.push(t))
    expect(log).toContain(`merge-green: closed ${narrowed}: ${GATE_PR} finished its narrowed scope`)
    const closed = fake.calls.filter((argv) => argv[1] === `issue` && argv[2] === `close`)
    expect(closed.map((argv) => argv[3])).toEqual([`5`])
  })
})

Deno.test(`a gate-passed PR outside the active projects gets no merge review`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    // Merging on green is on, so only shadow mode holds the merge.
    await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, updated_at)
      VALUES ('shop', TRUE, TRUE, ${NOW})`
    const fake = gatePassedGh()
    const { deps, calls } = starter(sql, () => Promise.resolve())
    await startingPass(
      {
        sql,
        github: ghCli(fake.exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      () => {},
    )
    expect(fake.calls.filter((argv) => argv.includes(MERGE_PR_FIELDS))).toEqual([])
    expect(fake.calls.filter(isMerge)).toEqual([])
    expect(calls.state).toBe(0)
  })
})

Deno.test(`a red gate-passed PR of a live project gets one lead run per head, when a start may go`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
    fake.mergeViews.set(GATE_PR, {
      ...fake.mergeViews.get(GATE_PR) as object,
      statusCheckRollup: [red],
    })
    const started: StartInput[] = []
    let at = NOW
    const { deps } = starter(sql, async (input) => {
      started.push(input)
      if (input.issue === GATE_PR) await startedRow(sql, GATE_PR, at)
    })
    const log: string[] = []
    await signedIn(sql)
    // The first pass finds personal held after a refusal at its limit, so nothing may start, and the
    // second starts shop's queued issue, which takes its one lead slot: neither records the head.
    // The third starts the lead run, and the fourth passes over the PR while that run works on it.
    const refusedUntil = new Date(NOW.getTime() + 5 * 60_000)
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('personal', ${refusedUntil}, ${uuidV7()})`
    for (const minutes of [0, 11, 22, 33]) {
      at = after(minutes)
      await freshUsage(sql, at)
      const tick = {
        sql,
        github: ghCli(fake.exec),
        now: () => at,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      }
      await startingPass(tick, { ...deps, now: () => at }, (text) => log.push(text))
    }
    expect(started.filter((input) => input.issue === GATE_PR).length).toBe(1)
    expect(started.find((input) => input.issue === GATE_PR)?.brief).toContain(
      `- Where an earlier run left it: ${GATE_PR} is red: a red check runs on a CI the engine cannot restart`,
    )
    expect(log.filter((line) => line.startsWith(`merge-green:`))).toEqual([
      `merge-green: ${GATE_PR} held: no room for a lead run: ${
        accountHeld(limitHold(`personal`, refusedUntil.toISOString()))
      }`,
      `merge-green: ${GATE_PR} held: no room for a lead run: shop has 1 of 1 lead runs`,
      `merge-green: ${GATE_PR} started a lead run: {"id":"run-1"}`,
    ])
    expect(await sql`SELECT pr, head, act FROM ci_red_heads`).toEqual([
      { pr: GATE_PR, head: GATE_HEAD, act: 2 },
    ])
    expect(fake.calls.filter(isMerge)).toEqual([])
  })
})

/**
 * {@link gatePassedGh} red on one Woodpecker pipeline whose only failed step is a Deno test in
 * `tests/b.test.ts`, while the PR changes only `src/a.ts`.
 */
function redInUntouchedFile() {
  const fake = gatePassedGh()
  const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: pipelineUrl(41) }
  fake.mergeViews.set(GATE_PR, {
    ...fake.mergeViews.get(GATE_PR) as object,
    statusCheckRollup: [red],
  })
  fake.pullFiles.set(GATE_PR, { files: [{ path: `src/a.ts` }] })
  const ci = fakeCi()
  ci.pipelines.set(`3/41`, pipelineOf([[`test`, `failure`, 7]]))
  ci.logs.set(`3/41/7`, [
    ` ERRORS `,
    ``,
    `sums => ./tests/b.test.ts:4:6`,
    `error: AssertionError: Values are not equal.`,
    ``,
    ` FAILURES `,
    ``,
    `sums => ./tests/b.test.ts:4:6`,
    ``,
    `FAILED | 3 passed | 1 failed (2s)`,
    ``,
    `error: Test failed`,
  ])
  return { fake, ci }
}

/** Passes at `minutes` after {@link NOW} on {@link redInUntouchedFile}: its merge-green lines. */
async function untouchedPasses(sql: postgres.Sql, minutes: number[]) {
  await liveShop(sql)
  const { fake, ci } = redInUntouchedFile()
  const started: StartInput[] = []
  let at = NOW
  const { deps } = starter(sql, async (input) => {
    started.push(input)
    if (input.issue === GATE_PR) await startedRow(sql, GATE_PR, at)
  })
  const log: string[] = []
  for (const minute of minutes) {
    at = after(minute)
    await freshUsage(sql, at)
    const tick = {
      sql,
      github: ghCli(fake.exec),
      now: () => at,
      signals: signals(),
      conditions: conditions(),
      scan: () => Promise.resolve(true),
    }
    await startingPass(tick, { ...deps, now: () => at }, (text) => log.push(text), ci)
  }
  const lines = log.filter((line) => line.startsWith(`merge-green: ${GATE_PR}`))
  return { lines, ci, lead: started.filter((input) => input.issue === GATE_PR) }
}

Deno.test(`a pass held by the CPU starts a red PR's lead run and no queued issue`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
    fake.mergeViews.set(GATE_PR, {
      ...fake.mergeViews.get(GATE_PR) as object,
      statusCheckRollup: [red],
    })
    const started: string[] = []
    const { deps } = starter(sql, (input) => {
      expect(input.hasRoom).toBeDefined()
      started.push(input.issue as string)
      return Promise.resolve()
    })
    const log: string[] = []
    await signedIn(sql)
    await freshUsage(sql, NOW)
    const tick = { ...tickDeps(sql, NOW), github: ghCli(fake.exec), signals: signals(85, 0) }
    await startingPass(tick, deps, (text) => log.push(text))
    expect(started).toEqual([GATE_PR])
    expect(log.filter((line) => line.startsWith(`merge-green:`))).toEqual([
      `merge-green: ${GATE_PR} started a lead run: {"id":"run-1"}`,
    ])
    const [{ stop }] = await sql`SELECT stop FROM tick_passes`
    expect(stop).toBe(`host CPU pressure 85% over 40%`)
  })
})

Deno.test(`a pass that starts nothing under the CPU limit names the limit as its cause`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql)
    await freshUsage(sql, NOW)
    const { deps } = starter(sql, () => Promise.reject(new Error(`nothing may start`)))
    const log: string[] = []
    await startingPass(
      { ...tickDeps(sql, NOW), signals: signals(85, 0) },
      deps,
      (text) => log.push(text),
    )
    expect(log.filter((line) => /^standstill: [^:]+: opened: /.test(line))).toEqual([
      expect.stringContaining(`held: host CPU pressure 85% over 40%`),
    ])
  })
})

Deno.test(`a gate-passed PR red only in a test file it does not change is restarted in one pass`, async () => {
  await withSchema(async (sql) => {
    const { lines, ci, lead } = await untouchedPasses(sql, [0])
    expect(ci.restarts).toEqual([`3/41`])
    expect(lines).toEqual([
      `merge-green: ${GATE_PR} restarted 1 pipeline(s) on untouched at aaaaaaa; ` +
      `merging main stopped: this host merges no main in code`,
    ])
    expect(lead).toEqual([])
    expect(await sql`SELECT pr, head, act FROM ci_red_heads`).toEqual([
      { pr: GATE_PR, head: GATE_HEAD, act: RedAct.Restarted },
    ])
  })
})

Deno.test(`a second red in a test file the PR does not change starts a lead run`, async () => {
  await withSchema(async (sql) => {
    const { lines, ci, lead } = await untouchedPasses(sql, [0, 11, 22])
    expect(ci.restarts).toEqual([`3/41`])
    expect(lines.filter((line) => line.includes(`started a lead run`))).toHaveLength(1)
    expect(lead).toHaveLength(1)
    expect(lead[0].brief).toContain(
      `${GATE_PR} is red: it failed again after one restart at aaaaaaa`,
    )
  })
})

Deno.test(`a red gate-passed PR of a stopped project is held unread and starts no lead run`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // What `engine.project.stop` writes.
    await sql`INSERT INTO project_stops (project, reason, updated_by)
      VALUES ('shop', 'broken CI', 1)`
    const fake = gatePassedGh()
    const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
    fake.mergeViews.set(GATE_PR, {
      ...fake.mergeViews.get(GATE_PR) as object,
      statusCheckRollup: [red],
    })
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const log: string[] = []
    await freshUsage(sql, NOW)
    const tick = {
      sql,
      github: ghCli(fake.exec),
      now: () => NOW,
      signals: signals(),
      conditions: conditions(),
      scan: () => Promise.resolve(true),
    }
    await startingPass(tick, deps, (text) => log.push(text))
    expect(started).toEqual([])
    expect(log.filter((line) => line.startsWith(`merge-green:`))).toEqual([
      `merge-green: held 1 PR(s) of shop: its project is stopped: broken CI`,
    ])
    expect(fake.calls.filter((argv) => argv.includes(MERGE_PR_FIELDS))).toEqual([])
    expect(await sql`SELECT pr FROM ci_red_heads`).toEqual([])
  })
})

Deno.test(`#2482 red after green starts a lead without sending the closed retry`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    await heads.claim(GATE_PR, GATE_HEAD, RedAct.Restarted, GATE_PR, { "3/41": `pending` })
    await heads.recordEnd(GATE_PR, GATE_HEAD, true)
    expect(await heads.advance(GATE_PR, GATE_HEAD, `3/41`, `sending`)).toBe(false)
    const { ci, lead } = await untouchedPasses(sql, [11, 22])
    expect(ci.restarts).toEqual([])
    expect(lead).toHaveLength(1)
  })
})

Deno.test(`#2472 only one dispatcher can send a reserved pipeline and a refusal survives`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const key = `3/41`
    await heads.claim(GATE_PR, GATE_HEAD, RedAct.Restarted, GATE_PR, { [key]: `pending` })
    const send = () => heads.advance(GATE_PR, GATE_HEAD, key, `sending`)
    expect((await Promise.all([send(), send()])).sort()).toEqual([false, true])
    expect(await heads.advance(GATE_PR, GATE_HEAD, key, `refused`)).toBe(true)
    const next = redHeads(sql, () => NOW)
    expect(await next.restarts(GATE_PR, GATE_HEAD)).toEqual({ [key]: `refused` })
    expect(await next.has(GATE_PR, GATE_HEAD, RedAct.Refused)).toBe(true)
    expect(await send()).toBe(false)
  })
})

/**
 * shop on an account of the {@link engineGroup} with the green reviewed PR of {@link gatePassedGh}.
 * `pass` runs one pass `minutes` after NOW; `merges` counts the merge calls of all passes.
 */
async function greenShop(sql: postgres.Sql) {
  await liveShop(sql)
  await onAccount(sql, `shop`, `personal`)
  const fake = gatePassedGh()
  const { deps } = starter(sql, () => Promise.resolve())
  const github = ghCli(fake.exec)
  return {
    merges: () => fake.calls.filter(isMerge).length,
    pass: async (minutes: number) => {
      const at = new Date(NOW.getTime() + minutes * 60_000)
      const log: string[] = []
      await freshUsage(sql, at)
      await startingPass(
        { ...tickDeps(sql, at), github },
        { ...deps, now: () => at },
        (line) => log.push(line),
      )
      return log.filter((line) => line.startsWith(`merge-green:`))
    },
  }
}

const deletedHeld = `merge-green: held 1 PR(s) of shop: its project is stopped: ` +
  `group ${ENGINE_GROUP} was deleted`

Deno.test(`a green PR of a project whose group is deleted is held until the group is restored`, async () => {
  await withSchema(async (sql) => {
    const shop = await greenShop(sql)
    const group = await engineGroup(sql)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${group}`
    expect(await shop.pass(0)).toEqual([deletedHeld])
    expect(shop.merges()).toBe(0)
    await sql`UPDATE groups SET deleted_at = NULL WHERE id = ${group}`
    await shop.pass(60)
    expect(shop.merges()).toBe(1)
  })
})

Deno.test(`a green PR held for a deleted group merges once its project moves to a live one`, async () => {
  await withSchema(async (sql) => {
    const shop = await greenShop(sql)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${await engineGroup(sql)}`
    expect(await shop.pass(0)).toEqual([deletedHeld])
    expect(shop.merges()).toBe(0)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `shop`, `client`)
    await shop.pass(60)
    expect(shop.merges()).toBe(1)
  })
})

Deno.test(`a green PR of a group that reached its daily limit still merges`, async () => {
  await withSchema(async (sql) => {
    const shop = await greenShop(sql)
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${await engineGroup(sql)}`
    // A run of shop that ended today at its $5 estimate fills the limit.
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status, issue, estimate_micros)
      VALUES (${uuidV7()}, 'lead acme/shop#9', 3, 'opus', 'medium', '/home/u/sync/code', 10800,
        100000000, 99999, ${NOW}, ${NOW}, ${RunStatus.Done}, 'acme/shop#9', 5000000)`
    expect([...(await readGroupHolds(sql, NOW)).keys()]).toEqual([`shop`])
    await shop.pass(0)
    expect(shop.merges()).toBe(1)
  })
})

Deno.test(`a red head's act is claimed once and can be released`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const claim = (act: RedAct) => heads.claim(GATE_PR, GATE_HEAD, act, GATE_PR)
    expect(await claim(RedAct.Restarted)).toBe(true)
    expect(await claim(RedAct.Restarted)).toBe(false)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Refused)).toBe(false)
    expect(await claim(RedAct.Lead)).toBe(true)
    await heads.release(GATE_PR, GATE_HEAD, RedAct.Lead)
    expect(await claim(RedAct.Lead)).toBe(true)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Lead)).toBe(true)
    // spy4x/issuemill#1498: the row remembers the item it was claimed for.
    expect(await sql`SELECT act, item FROM ci_red_heads WHERE act = ${RedAct.Lead}`).toEqual([
      { act: RedAct.Lead, item: GATE_PR },
    ])
  })
})

Deno.test(`a conflicting head's lead run is claimed once and can be released`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const claim = () => heads.claim(GATE_PR, GATE_HEAD, RedAct.Conflict, GATE_PR)
    expect(await claim()).toBe(true)
    expect(await claim()).toBe(false)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Conflict)).toBe(true)
    await heads.release(GATE_PR, GATE_HEAD, RedAct.Conflict)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Conflict)).toBe(false)
  })
})

Deno.test(`a head's pipeline trigger is claimed once and can be released`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const claim = () => heads.claim(GATE_PR, GATE_HEAD, RedAct.Triggered, GATE_PR)
    expect(await claim()).toBe(true)
    expect(await claim()).toBe(false)
    await heads.release(GATE_PR, GATE_HEAD, RedAct.Triggered)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Triggered)).toBe(false)
    expect(await claim()).toBe(true)
  })
})

Deno.test(`a tallied act counts each record and keeps the time of the first`, async () => {
  await withSchema(async (sql) => {
    let at = NOW
    const heads = redHeads(sql, () => at)
    const tally = () => heads.tally(GATE_PR, GATE_HEAD, RedAct.MergeFailed)
    expect(await tally()).toEqual({ count: 1, since: NOW })
    at = new Date(NOW.getTime() + 60_000)
    expect(await tally()).toEqual({ count: 2, since: NOW })
    await heads.release(GATE_PR, GATE_HEAD, RedAct.MergeFailed)
    expect(await tally()).toEqual({ count: 1, since: at })
  })
})

Deno.test(`RedAct.PipelineUnread is accepted by ci_red_heads_act_check`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    expect(await heads.tally(GATE_PR, GATE_HEAD, RedAct.PipelineUnread)).toEqual({
      count: 1,
      since: NOW,
    })
  })
})

Deno.test(`a red head's lead run that ended with any status gives the head back once`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const claim = () => heads.claim(GATE_PR, GATE_HEAD, RedAct.Lead, GATE_PR)
    expect(await claim()).toBe(true)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Running)
    await sql`UPDATE runs SET issue = ${GATE_PR} WHERE id = ${id}`
    expect(await claim()).toBe(false)
    // A run that parked ended without a push: the head is given back.
    await sql`UPDATE runs SET status = ${RunStatus.Parked}, ended_at = ${NOW} WHERE id = ${id}`
    expect(await claim()).toBe(true)
    expect(await sql`SELECT act FROM ci_red_heads ORDER BY act`).toEqual([
      { act: RedAct.Lead },
      { act: RedAct.Retaken },
    ])
    // Once only: the second run ended too, and the head stays taken.
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = ${NOW}`
    expect(await claim()).toBe(false)
  })
})

/** A lead record of {@link GATE_PR} written at {@link NOW}, read `minutes` later. */
async function leadNote(sql: postgres.Sql, minutes: number, ...more: RedAct[]) {
  let at = NOW
  const heads = redHeads(sql, () => at)
  for (const act of [RedAct.Lead, ...more]) {
    await heads.claim(GATE_PR, GATE_HEAD, act, GATE_PR)
  }
  at = after(minutes)
  return {
    state: () => heads.lead(GATE_PR, GATE_HEAD, GATE_PR),
    claim: () => heads.claim(GATE_PR, GATE_HEAD, RedAct.Lead, GATE_PR),
  }
}

Deno.test(`a lead record with no run row holds its head while young`, async () => {
  await withSchema(async (sql) => {
    const note = await leadNote(sql, 4)
    expect(await note.state()).toBe(LeadState.Live)
    expect(await note.claim()).toBe(false)
  })
})

Deno.test(`a lead record with no run row for 5 minutes is taken again with no retake`, async () => {
  await withSchema(async (sql) => {
    const note = await leadNote(sql, 6)
    expect(await note.state()).toBe(LeadState.None)
    expect(await note.claim()).toBe(true)
    expect(await headActs(sql)).toEqual([RedAct.Lead])
  })
})

Deno.test(`a retaken head's lead record with no run row for 5 minutes is taken again`, async () => {
  await withSchema(async (sql) => {
    const note = await leadNote(sql, 6, RedAct.Retaken)
    expect(await note.state()).toBe(LeadState.None)
    expect(await note.claim()).toBe(true)
    expect(await headActs(sql)).toEqual([RedAct.Lead, RedAct.Retaken])
  })
})

Deno.test(`a running lead run holds its head past 5 minutes`, async () => {
  await withSchema(async (sql) => {
    const note = await leadNote(sql, 6)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Running)
    await sql`UPDATE runs SET issue = ${GATE_PR} WHERE id = ${id}`
    expect(await note.state()).toBe(LeadState.Live)
    expect(await note.claim()).toBe(false)
  })
})

Deno.test(`a red head's lead state is none, live or ended`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const state = () => heads.lead(GATE_PR, GATE_HEAD, GATE_PR)
    expect(await state()).toBe(LeadState.None)
    await heads.claim(GATE_PR, GATE_HEAD, RedAct.Lead, GATE_PR)
    // A taken head with no run row yet is live, as the hold of a claim is.
    expect(await state()).toBe(LeadState.Live)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Running)
    await sql`UPDATE runs SET issue = ${GATE_PR} WHERE id = ${id}`
    expect(await state()).toBe(LeadState.Live)
    // A run of another item or an older run does not count.
    await sql`UPDATE runs SET issue = 'acme/other#1', status = ${RunStatus.Done}, ended_at = ${NOW}`
    expect(await state()).toBe(LeadState.Live)
    await sql`UPDATE runs SET issue = ${GATE_PR}, started_at = ${new Date(NOW.getTime() - 1)}`
    expect(await state()).toBe(LeadState.Live)
    await sql`UPDATE runs SET started_at = ${NOW}`
    expect(await state()).toBe(LeadState.Ended)
    expect(await heads.lead(GATE_PR, `f`.repeat(40), GATE_PR)).toBe(LeadState.None)
  })
})

Deno.test(`a red head gets one diagnosis with both outcomes after two failed repairs`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    fake.issues.set(`acme/shop`, [])
    const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
    fake.mergeViews.set(GATE_PR, {
      ...fake.mergeViews.get(GATE_PR) as object,
      statusCheckRollup: [red],
    })
    for (const act of [RedAct.Lead, RedAct.Retaken]) {
      await sql`INSERT INTO ci_red_heads (pr, head, act, at, item) VALUES (${GATE_PR}, ${GATE_HEAD}, ${act}, ${NOW}, ${GATE_PR})`
    }
    for (const status of [RunStatus.Timeout, RunStatus.Failed]) {
      const id = uuidV7()
      await runRow(sql, id, status)
      await sql`UPDATE runs SET issue = ${GATE_PR}, cause = 'red-ci' WHERE id = ${id}`
    }
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const log: string[] = []
    for (const at of [0, 11].map((m) => new Date(NOW.getTime() + m * 60_000))) {
      await freshUsage(sql, at)
      const tick = {
        sql,
        github: ghCli(fake.exec),
        now: () => at,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      }
      await startingPass(tick, { ...deps, now: () => at }, (text) => log.push(text))
    }
    expect(started.map((input) => input.issue)).toEqual([GATE_PR])
    expect(started[0].brief).toContain(`timeout`)
    expect(started[0].brief).toContain(`failed`)
    expect(started[0].brief).toContain(GATE_HEAD)
    expect(await sql`SELECT id FROM asks`).toEqual([])
  })
})

/** The red {@link GATE_PR} after two lead runs, held for diagnosis. */
async function redAfterTwoLeads(sql: postgres.Sql) {
  await liveShop(sql)
  for (const act of [RedAct.Lead, RedAct.Retaken]) {
    await sql`INSERT INTO ci_red_heads (pr, head, act, at, item)
      VALUES (${GATE_PR}, ${GATE_HEAD}, ${act}, ${NOW}, ${GATE_PR})`
  }
  for (const status of [RunStatus.Timeout, RunStatus.Failed]) {
    const id = uuidV7()
    await runRow(sql, id, status)
    await sql`UPDATE runs SET issue = ${GATE_PR}, cause = 'red-ci' WHERE id = ${id}`
  }
  const fake = gatePassedGh()
  fake.issues.set(`acme/shop`, [])
  const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: pipelineUrl(41) }
  const view = { ...fake.mergeViews.get(GATE_PR) as object, statusCheckRollup: [red] }
  fake.mergeViews.set(GATE_PR, view)
  const { comments } = view as { comments?: object[] }
  const pageInfo = { hasNextPage: false, endCursor: null }
  const node = {
    ...view,
    number: 9,
    comments: { nodes: comments, pageInfo },
    closingIssuesReferences: { nodes: [] },
    labels: { nodes: [] },
    commits: {
      nodes: [{
        commit: {
          oid: GATE_HEAD,
          statusCheckRollup: { state: `FAILURE`, contexts: { nodes: [red], pageInfo } },
        },
      }],
    },
  }
  const exec = fake.exec
  fake.exec = (args, opts) => {
    const alias = args[4]?.includes(`mergeStateStatus`) && /(r\d+): repository/.exec(args[4])?.[1]
    if (!alias) return exec(args, opts)
    const stdout = JSON.stringify({ data: { [alias]: { pullRequest: node } } })
    return Promise.resolve({ success: true, stdout, stderr: ``, code: 0 })
  }
  return fake
}

/** One pass at `at` that shares nothing in memory with another, as after a restart. */
async function passAlone(
  sql: postgres.Sql,
  fake: FakeGh,
  at: Date,
  ci = fakeCi(),
  bumps?: Parameters<typeof passUntilStarts>[7],
) {
  await freshUsage(sql, at)
  const log: string[] = []
  const { deps } = starter(sql, () => Promise.resolve())
  await startingPass(
    { ...tickDeps(sql, at), github: ghCli(fake.exec) },
    { ...deps, now: () => at },
    (text) => log.push(text),
    ci,
    undefined,
    undefined,
    undefined,
    bumps,
  )
  return log
}

const savedDiagnoses = (sql: postgres.Sql) =>
  sql<{ pr: string; at: Date }[]>`SELECT pr, at FROM red_diagnoses ORDER BY pr`

const AWAITS = `merge-green: ${GATE_PR} held: red head aaaaaaa awaits diagnosis`

Deno.test(`#1806 a restarted dispatcher holds a diagnosed head for an hour with no read`, async () => {
  await withSchema(async (sql) => {
    const fake = await redAfterTwoLeads(sql)
    await sql`INSERT INTO red_diagnoses (pr, key, at) VALUES ('acme/shop#99', 'gone', ${NOW})`
    const ci = fakeCi()
    ci.pipelines.set(`3/41`, pipelineOf([[`lint`, `failure`, 7]]))
    const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
    // The merge's own PR reads: the tick's gate check reads other fields.
    const reads = () => [
      fake.calls.filter((argv) => argv.includes(MERGE_PR_FIELDS)).length,
      ci.reads.length,
    ]

    expect(await passAlone(sql, fake, NOW, ci)).toContain(AWAITS)
    expect(await savedDiagnoses(sql)).toEqual([{ pr: GATE_PR, at: NOW }])
    const first = reads()

    expect(await passAlone(sql, fake, later(10), ci)).toContain(AWAITS)
    expect(reads()).toEqual(first)
    expect(await savedDiagnoses(sql)).toEqual([{ pr: GATE_PR, at: NOW }])

    expect(await passAlone(sql, fake, later(61), ci)).toContain(AWAITS)
    expect(reads()[1]).toBeGreaterThan(first[1])
    expect(await savedDiagnoses(sql)).toEqual([{ pr: GATE_PR, at: later(61) }])
  })
})

Deno.test(`#1806 a pass with no PR to merge keeps the saved diagnoses`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sql`INSERT INTO red_diagnoses (pr, key, at) VALUES (${GATE_PR}, 'key', ${NOW})`
    await passAlone(sql, shopGh(), NOW)
    expect(await savedDiagnoses(sql)).toEqual([{ pr: GATE_PR, at: NOW }])
  })
})

Deno.test(`#1806 unreadable diagnoses still merge a green PR and are not overwritten`, async () => {
  await withFreshSchema(async (sql) => {
    await liveShop(sql)
    await sql`INSERT INTO red_diagnoses (pr, key, at) VALUES ('acme/shop#99', 'gone', ${NOW})`
    await sql`ALTER TABLE red_diagnoses RENAME COLUMN at TO stored_at`
    const fake = gatePassedGh()
    const log = await passAlone(sql, fake, NOW)
    expect(fake.calls.filter((argv) => argv[2] === `merge`)).toHaveLength(1)
    expect(log.filter((line) => line.startsWith(`dispatcher: diagnoses`))).toEqual([
      `dispatcher: diagnoses not read: column "at" does not exist`,
    ])
    expect(await sql`SELECT pr FROM red_diagnoses`).toEqual([{ pr: `acme/shop#99` }])
  })
})

Deno.test(`#1806 a failed save of the diagnoses still runs the release steps`, async () => {
  await withFreshSchema(async (sql) => {
    await liveShop(sql)
    // A row the pass removes, so that its save has a DELETE to refuse.
    await sql`INSERT INTO red_diagnoses (pr, key, at) VALUES (${GATE_PR}, 'gone', ${NOW})`
    await sql`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`
    await sql`CREATE TRIGGER refuse BEFORE DELETE ON red_diagnoses
      FOR EACH STATEMENT EXECUTE FUNCTION refuse()`
    const log = await passAlone(sql, gatePassedGh(), NOW, fakeCi(), () => {
      return Promise.resolve([`bumped`])
    })
    expect(log).toContain(`dispatcher: diagnoses not saved: refused`)
    expect(log).toContain(`dispatcher: bumped`)
  })
})

Deno.test(`#1806 a save of the diagnoses that fails half-way keeps the old ones`, async () => {
  await withSchema(async (sql) => {
    await saveDiagnoses(sql, new Map(), new Map([[GATE_PR, { key: `old`, at: NOW.getTime() }]]))
    const refused = new Map([[ISSUE, { key: `a\u0000b`, at: NOW.getTime() }]])
    // The old row's DELETE runs first, then the refused INSERT rolls it back.
    await expect(saveDiagnoses(sql, await readDiagnoses(sql), refused)).rejects.toThrow()
    expect(await readDiagnoses(sql)).toEqual(
      new Map([[GATE_PR, { key: `old`, at: NOW.getTime() }]]),
    )
    await saveDiagnoses(sql, await readDiagnoses(sql), new Map())
    expect(await readDiagnoses(sql)).toEqual(new Map())
  })
})

Deno.test(`recovery respects live owner holds, pending checks and both PR and issue labels`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql)
    const fake = gatePassedGh()
    const failed = {
      author: { login: `acme` },
      createdAt: NOW.toISOString(),
      body: `<!-- agent -->\nReviewer gate failed: Lost edits`,
    }
    const candidates = [
      { statusCheckRollup: [{ conclusion: `ACTION_REQUIRED` }] },
      { comments: [failed, { ...failed, createdAt: FUTURE.toISOString() }] },
      { statusCheckRollup: [{ state: `PENDING` }] },
      { statusCheckRollup: [{ status: `IN_PROGRESS`, conclusion: `FAILURE` }] },
      { labels: [{ name: `manual` }] },
      { labels: [{ name: `needs-decision` }] },
      ...[1, 2, 3].map((number) => ({
        closingIssuesReferences: [{
          number,
          repository: { name: `shop`, owner: { login: `acme` } },
        }],
      })),
      {},
    ]
    for (const [index, changes] of candidates.entries()) {
      const n = index + 10
      fake.mergeViews.set(`acme/shop#${n}`, {
        ...fake.mergeViews.get(GATE_PR) as object,
        comments: [failed],
        statusCheckRollup: [],
        labels: [],
        ...changes,
      })
      await sql`INSERT INTO waiting (project, kind, title, url, reason, author, since)
        VALUES ('shop', 'gate-failed', 'PR', ${`https://github.com/acme/shop/pull/${n}`},
          'Review failed', 'acme', ${NOW})`
    }
    fake.views.set(`acme/shop#2`, fake.view(issue(2, [`manual`]), `acme/shop`))
    fake.views.set(`acme/shop#3`, fake.view(issue(3, [`needs-decision`]), `acme/shop`))
    await sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at)
      VALUES (${uuidV7()}, 'shop', ${ISSUE}, 'ask:session', 'decision', 'Which option?', ${NOW})`
    const starts: string[] = []
    const { deps } = starter(sql, (input) => {
      starts.push(input.issue!)
      return Promise.resolve()
    })
    await recover(
      { ...tickDeps(sql, NOW), github: ghCli(fake.exec) },
      deps,
      {
        why: () => Promise.resolve(null),
        take: () => {},
      },
      startRoom(sql, deps),
      new AbortController().signal,
    )
    expect(starts).toEqual([`acme/shop#19`])
    expect(await sql`SELECT pr FROM ci_red_heads`).toEqual([{ pr: `acme/shop#19` }])
    expect(await sql`SELECT id FROM ask_answers`).toEqual([])
  })
})

Deno.test(`recovery rechecks owner requests, and repairs still run when that throws`, async () => {
  await withFreshSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql)
    const ask = uuidV7()
    await sql`INSERT INTO asks (id, project, source, kind, question, created_at)
      VALUES (${ask}, 'shop', 'ask:session', 'action', 'Send PR #44 to Sam.', ${NOW})`
    const fake = shopGh()
    fake.prStates.set(`acme/shop#44`, { state: `MERGED` })
    const lines: string[] = []
    const { deps } = starter(sql, () => Promise.resolve())
    deps.log = (line) => lines.push(line)
    const sweep = (at: Date) =>
      recover(
        { ...tickDeps(sql, at), github: ghCli(fake.exec) },
        deps,
        { why: () => Promise.resolve(null), take: () => {} },
        startRoom(sql, deps),
        new AbortController().signal,
      )
    await sweep(NOW)
    expect(await sql`SELECT disposition FROM waiting_triage`).toEqual([{
      disposition: `completed`,
    }])

    const run = uuidV7()
    await runRow(sql, run, RunStatus.Failed)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop'`
    await sql`DROP TABLE waiting_triage`
    const starts: string[] = []
    deps.start = starter(sql, (input) => {
      starts.push(input.name)
      return Promise.resolve()
    }).deps.start
    await sweep(new Date(NOW.getTime() + 4 * 60 * 60_000))
    expect(lines).toContain(`recovery: could not recheck owner requests`)
    expect(starts).toEqual([`diagnose ${run}`])
  })
})

Deno.test(`recovery leaves a failed nightly docs run to its own job`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql)
    const [docs, other] = [uuidV7(), uuidV7()]
    await runRow(sql, docs, RunStatus.Failed)
    await runRow(sql, other, RunStatus.Failed)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop'`
    await sql`INSERT INTO docs_runs (id, project, kind, state, merged_until, created_at, ended_at)
      VALUES (${docs}, 'shop', 1, 3, ${NOW}, ${NOW}, ${NOW})`
    const starts: string[] = []
    const { deps } = starter(sql, (input) => {
      starts.push(input.name)
      return Promise.resolve()
    })
    await recover(
      { ...tickDeps(sql, NOW), github: ghCli(shopGh().exec) },
      deps,
      { why: () => Promise.resolve(null), take: () => {} },
      startRoom(sql, deps),
      new AbortController().signal,
    )
    expect(starts).toEqual([`diagnose ${other}`])
  })
})

Deno.test(`recovery holds a PR for every issue it closes or was built for`, async () => {
  const closes = (...refs: [string, number][]) => ({
    closingIssuesReferences: refs.map(([name, number]) => ({
      number,
      repository: { name, owner: { login: `acme` } },
    })),
  })
  /** An issue `ref` as `gh` answers it: `#2` is `acme/shop#2`, open and the owner's by default. */
  const views = (
    fake: ReturnType<typeof gatePassedGh>,
    ref: string,
    { labels = [] as string[], state = `OPEN`, author = `acme` } = {},
  ) => {
    const [repo, number] = ref.split(`#`)
    fake.views.set(ref, {
      ...fake.view(issue(Number(number), labels), repo),
      state,
      author: { login: author },
    })
  }
  const manual = { labels: [`manual`] }
  const url = (repo: string) => `https://github.com/${repo}/pull/9`
  const queued = (sql: postgres.Sql, ref: string) =>
    sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, merges,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${ref}, 'shop', 'Fix it', 'p1', 1, ${QueueStatus.Done},
        ${sql.json([{ pr: GATE_PR }])}, ${NOW}, ${NOW})`
  const ran = async (sql: postgres.Sql, ref: string | null, pr: string) => {
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Done)
    await sql`UPDATE runs SET issue = ${ref}, result = ${sql.json({ prs: [pr] })} WHERE id = ${id}`
  }
  interface Row {
    name: string
    starts: boolean
    changes?: object
    issues?: Record<string, Parameters<typeof views>[2]>
    rows?: (sql: postgres.Sql) => Promise<unknown>
    renamed?: string
    /** What the run is on; the PR by default. */
    item?: string
  }
  const two = closes([`shop`, 2], [`shop`, 3])
  const rows: Row[] = [
    {
      name: `closes two, one manual`,
      starts: false,
      changes: two,
      issues: { "acme/shop#2": {}, "acme/shop#3": manual },
    },
    {
      name: `closes two, one needs-decision`,
      starts: false,
      changes: two,
      issues: { "acme/shop#2": {}, "acme/shop#3": { labels: [`needs-decision`] } },
    },
    {
      name: `closes two, the manual one closed`,
      starts: true,
      changes: two,
      issues: { "acme/shop#2": {}, "acme/shop#3": { ...manual, state: `CLOSED` } },
    },
    {
      name: `closes two, one unreadable`,
      starts: false,
      changes: two,
      issues: { "acme/shop#2": {} },
    },
    {
      name: `closes two free issues`,
      starts: true,
      changes: two,
      issues: { "acme/shop#2": {}, "acme/shop#3": {} },
    },
    {
      name: `closes none, a queue merge of a manual issue names it`,
      starts: false,
      issues: { "acme/shop#2": manual },
      rows: (sql) => queued(sql, `acme/shop#2`),
    },
    {
      name: `closes none, a run's PR list of a manual issue names it`,
      starts: false,
      issues: { "acme/shop#2": manual },
      rows: (sql) => ran(sql, `acme/shop#2`, url(`acme/shop`)),
    },
    {
      name: `closes none, built for a manual issue under the repository's new name`,
      starts: false,
      renamed: `acme/store`,
      issues: { "acme/shop#2": manual },
      rows: (sql) => ran(sql, `acme/shop#2`, url(`acme/store`)),
    },
    {
      name: `two live projects share the repository id of a PR built for a manual issue`,
      starts: false,
      issues: { "acme/market#2": manual },
      rows: async (sql) => {
        await sql`UPDATE queue_projects SET repo_id = 123 WHERE project = 'shop'`
        await sql`INSERT INTO queue_projects (project, shadow, repo_id, updated_at)
          VALUES ('market', FALSE, 123, ${NOW})`
        await ran(sql, `acme/shop#2`, url(`acme/shop`))
      },
    },
    {
      name: `closes none, built for a closed manual issue`,
      starts: true,
      issues: { "acme/shop#2": { ...manual, state: `CLOSED` } },
      rows: (sql) => queued(sql, `acme/shop#2`),
    },
    {
      name: `closes two, one manual in another repository`,
      starts: false,
      changes: closes([`shop`, 2], [`dotfiles`, 5]),
      issues: { "acme/shop#2": {}, "acme/dotfiles#5": manual },
    },
    {
      name: `closes one free issue, built for a manual one`,
      starts: false,
      changes: closes([`shop`, 2]),
      issues: { "acme/shop#2": {}, "acme/shop#3": manual },
      rows: (sql) => queued(sql, `acme/shop#3`),
    },
    {
      name: `the same PR number in another repository, built for a manual issue`,
      starts: true,
      issues: { "acme/shop#2": manual },
      rows: (sql) => ran(sql, `acme/shop#2`, url(`acme/other`)),
    },
    {
      name: `closes two, one by another author`,
      starts: false,
      changes: two,
      issues: { "acme/shop#2": {}, "acme/shop#3": { author: `mallory` } },
    },
    {
      name: `closes none, a run without an issue names it`,
      starts: true,
      rows: (sql) => ran(sql, null, url(`acme/shop`)),
    },
    {
      name: `closes one free issue, built for the PR itself`,
      starts: true,
      item: `acme/shop#2`,
      changes: closes([`shop`, 2]),
      issues: { "acme/shop#2": {} },
      rows: (sql) => queued(sql, GATE_PR),
    },
  ]
  for (const row of rows) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await waitingClaimPr(sql)
      await row.rows?.(sql)
      const lines: string[] = []
      const started = await sweepClaimPr(sql, NOW, row.changes ?? {}, undefined, {
        log: (line) => lines.push(line),
      }, {
        setup: (fake) => {
          if (row.renamed) fake.renames.set(`acme/shop`, row.renamed)
          for (const [ref, view] of Object.entries(row.issues ?? {})) views(fake, ref, view)
        },
      })
      const got = {
        name: row.name,
        starts: started.map((input) => input.issue),
        acts: await headActs(sql),
        claims: await repairClaims(sql),
      }
      expect(got).toEqual({
        name: row.name,
        starts: row.starts ? [row.item ?? GATE_PR] : [],
        acts: row.starts ? expect.anything() : [],
        claims: row.starts ? expect.anything() : [],
      })
      if (row.name === `closes two, one unreadable`) {
        expect(lines).toContain(`recovery: could not check or start ${GATE_PR}`)
      }
    })
  }
})

/** One sweep at `at` over {@link GATE_PR} with `changes`. Without `files`, reading them fails. */
async function sweepClaimPr(
  sql: postgres.Sql,
  at: Date,
  changes: object,
  files?: string[],
  override: Partial<StarterDeps> = {},
  {
    signal = new AbortController().signal,
    why = (_pr: string): Promise<string | null> => Promise.resolve(null),
    setup = (_fake: ReturnType<typeof gatePassedGh>): void => {},
    checkouts = null as CheckoutPorts | null,
  } = {},
) {
  await signedIn(sql)
  const fake = gatePassedGh()
  fake.mergeViews.set(GATE_PR, {
    ...fake.mergeViews.get(GATE_PR) as object,
    comments: [],
    statusCheckRollup: [],
    ...changes,
  })
  if (files) fake.pullFiles.set(GATE_PR, { files: files.map((path) => ({ path })) })
  setup(fake)
  const started: StartInput[] = []
  const { deps } = starter(sql, (input) => {
    started.push(input)
    return Promise.resolve()
  })
  await recover(
    { ...tickDeps(sql, at), github: ghCli(fake.exec) },
    { ...deps, ...override },
    { why, take: () => {} },
    startRoom(sql, { ...deps, ...override }),
    signal,
    checkouts,
  )
  return started
}

const waitingClaimPr = (sql: postgres.Sql) =>
  sql`INSERT INTO waiting (project, kind, title, url, reason, author, since)
    VALUES ('shop', 'no-green-check', 'PR', 'https://github.com/acme/shop/pull/9',
      'No green check', 'acme', ${NOW})`

const after = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)

Deno.test(`recovery retries an aborted sweep after 15 minutes`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await waitingClaimPr(sql)
    const stop = new AbortController()
    // The dispatcher stops while the sweep is on its last PR.
    const why = () => {
      stop.abort()
      return Promise.resolve(null)
    }
    expect(await sweepClaimPr(sql, NOW, {}, undefined, {}, { signal: stop.signal, why })).toEqual(
      [],
    )
    expect(await sweepClaimPr(sql, after(1), {})).toEqual([])
    expect((await sweepClaimPr(sql, after(15), {})).length).toBe(1)
  })
})

Deno.test(`recovery stops at a deploy refusal and retries after 15 minutes`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await waitingClaimPr(sql)
    await sql`INSERT INTO waiting (project, kind, title, url, reason, author, since)
      VALUES ('shop', 'no-green-check', 'PR', 'https://github.com/acme/shop/pull/99',
        'No green check', 'acme', ${NOW})`
    const read: string[] = []
    const why = (pr: string) => {
      read.push(pr)
      return Promise.resolve(null)
    }
    const deploying = { deployRefusal: () => Promise.resolve(`deploying`) }
    expect(await sweepClaimPr(sql, NOW, {}, undefined, deploying, { why })).toEqual([])
    expect(read).toEqual([GATE_PR])
    expect(await sweepClaimPr(sql, after(1), {})).toEqual([])
    expect((await sweepClaimPr(sql, after(15), {})).length).toBe(1)
  })
})

Deno.test(`recovery runs a finished sweep again only three hours after its start`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await waitingClaimPr(sql)
    let reads = 0
    // No room for the PR: a skipped PR still leaves the sweep finished.
    const why = () => {
      reads++
      return Promise.resolve(`no room`)
    }
    for (const [minutes, total] of [[0, 1], [15, 1], [179, 1], [180, 2]]) {
      await sweepClaimPr(sql, after(minutes), {}, undefined, {}, { why })
      expect({ minutes, reads }).toEqual({ minutes, reads: total })
    }
  })
})

Deno.test(`recovery skips a PR only with no files, no checks and no failed review`, async () => {
  const review = { author: { login: `acme` }, createdAt: NOW.toISOString() }
  const failed = { ...review, body: `<!-- agent -->\nReviewer gate failed: Lost edits` }
  const note = {
    ...review,
    createdAt: FUTURE.toISOString(),
    body: `<!-- agent -->\nProgress: the fix is half done.`,
  }
  const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
  const rows = [
    { name: `empty`, files: [], starts: 0 },
    { name: `empty, due a diagnosis`, files: [], repaired: true, starts: 0 },
    { name: `one file`, files: [`a.ts`], starts: 1 },
    { name: `unread files`, starts: 1 },
    { name: `failed review`, files: [], changes: { comments: [failed] }, starts: 1 },
    {
      name: `failed review, then a progress note`,
      files: [],
      changes: { comments: [failed, note] },
      starts: 1,
    },
    { name: `red check`, files: [], changes: { statusCheckRollup: [red] }, starts: 1 },
  ]
  for (const { name, files, changes, repaired, starts } of rows) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await waitingClaimPr(sql)
      const seeded = repaired ? [RedAct.Lead, RedAct.Retaken] : []
      for (const act of seeded) {
        await sql`INSERT INTO ci_red_heads (pr, head, act, at, item) VALUES (${GATE_PR}, ${GATE_HEAD}, ${act}, ${NOW}, ${GATE_PR})`
        const id = uuidV7()
        await runRow(sql, id, RunStatus.Failed)
        await sql`UPDATE runs SET issue = ${GATE_PR}, cause = 'red-ci' WHERE id = ${id}`
      }
      const started = await sweepClaimPr(sql, NOW, changes ?? {}, files)
      const acts = await sql`SELECT act FROM ci_red_heads ORDER BY act`
      const claims = await sql`SELECT key FROM recovery_claims WHERE key <> 'sweep'`
      expect({ name, starts: started.length, acts: acts.map((r) => r.act), claims: [...claims] })
        .toEqual({ name, starts, acts: starts ? [RedAct.Lead] : seeded, claims: [] })
      if (name.startsWith(`failed review`)) {
        expect(started[0].brief).toContain(`Repair the failed review`)
      }
    })
  }
})

Deno.test(`recovery starts only on the owner's open PR whose labels it can read`, async () => {
  const rows = [
    { name: `the owner's open PR`, changes: {}, starts: 1 },
    { name: `another author`, changes: { author: { login: `mallory` } }, starts: 0 },
    { name: `no author`, changes: { author: null }, starts: 0 },
    { name: `closed`, changes: { state: `CLOSED` }, starts: 0 },
    { name: `no labels read`, changes: { labels: undefined }, starts: 0 },
  ]
  for (const { name, changes, starts } of rows) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await waitingClaimPr(sql)
      const started = await sweepClaimPr(sql, NOW, changes, [`a.ts`])
      expect({ name, starts: started.length }).toEqual({ name, starts })
    })
  }
})

Deno.test(`recovery gives a repair claim back when its run did not start`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await waitingClaimPr(sql)
    const broken = { leadBrief: () => Promise.resolve(``) }
    expect(await sweepClaimPr(sql, NOW, {}, [`a.ts`], broken)).toEqual([])
    expect(await sql`SELECT act FROM ci_red_heads`).toEqual([])
  })
})

Deno.test(`recovery repairs a skipped empty PR once a new head changes a file`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await waitingClaimPr(sql)
    expect(await sweepClaimPr(sql, NOW, {}, [])).toEqual([])
    const head = `d`.repeat(40)
    const later = new Date(NOW.getTime() + 3 * 60 * 60_000 + 60_000)
    const started = await sweepClaimPr(sql, later, { headRefOid: head }, [`a.ts`])
    expect(started.map((input) => input.issue)).toEqual([GATE_PR])
    expect(await sql`SELECT head, act FROM ci_red_heads`).toEqual([{ head, act: RedAct.Lead }])
  })
})

const LATER_SWEEP = new Date(NOW.getTime() + 3 * 60 * 60_000 + 60_000)

/** {@link GATE_PR} as GitHub shows a conflicting hand-off: gate passed, green, closing `ISSUE`. */
const CONFLICTING = {
  comments: [{
    author: { login: `acme` },
    body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${GATE_HEAD} -->`,
  }],
  statusCheckRollup: [{ context: `ci/woodpecker/pr/ci`, state: `SUCCESS` }],
  mergeable: `CONFLICTING`,
  closingIssuesReferences: [{ number: 1, repository: { name: `shop`, owner: { login: `acme` } } }],
}

/** A hand-off of {@link GATE_PR} whose conflict lead run stands at `run`; answers the run's id. */
async function conflictedHandoff(
  sql: postgres.Sql,
  {
    run = RunStatus.Done,
    head = GATE_HEAD,
    handoff = QueueStatus.Waiting,
    merges = GATE_PR,
    startedAt = NOW,
    act = RedAct.Conflict,
  }: {
    run?: RunStatus | null
    head?: string
    handoff?: QueueStatus | null
    merges?: string
    startedAt?: Date
    act?: RedAct
  } = {},
) {
  await liveShop(sql)
  // Room for a second lead, so the launch's own room check hides no skip.
  await sql`UPDATE project_lead_limits SET max_leads = 5, updated_by = 1`
  await sql`INSERT INTO ci_red_heads (pr, head, act, at, item)
    VALUES (${GATE_PR}, ${head}, ${act}, ${NOW}, ${ISSUE})`
  if (handoff !== null) {
    await queueRow(sql, handoff)
    await sql`UPDATE queue_items SET exclusive = FALSE, merges = ${sql.json([{ pr: merges }])}`
  }
  const id = uuidV7()
  if (run !== null) {
    await runRow(sql, id, run)
    const cause = act === RedAct.Stuck ? `merge-stopped` : `conflict`
    await sql`UPDATE runs SET issue = ${ISSUE}, cause = ${cause}, started_at = ${startedAt}
      WHERE id = ${id}`
  }
  return id
}

for (const family of [`parked`, `one-time`]) {
  Deno.test(`#2648 retry a registered ${family} launch once and fence its delayed start`, async () => {
    await withSchema(async (sql, other) => {
      await liveShop(sql)
      await signedIn(sql)
      const runner = fakeRunner()
      const engine = fakeEngineDeps(sql, { runner })
      const session = await other.reserve()
      const original = launchClaims(sql, { reserve: () => Promise.resolve(session) }, runner)
      const recovery = launchClaims(sql, sql, runner)
      const target = family === `parked` ? { parked: uuidV7() } : { key: uuidV7() }
      const attempt = (claims: typeof original, id: string) =>
        claims.launchClaim(target, id, NOW, async () =>
          (await start(engine, {
            id,
            issue: ISSUE,
            name: `lead`,
            mode: RunMode.Lead,
            model: `opus`,
            effort: `medium`,
            cwd: `/home/u/sync/code/shop`,
            deadlineSec: 600,
            budgetMicros: 1000000,
            maxTurns: 10,
            allow: [],
            brief: `continue`,
          })).body.success)
      const first = uuidV7()
      const retry = uuidV7()
      const write = engine.files.writePrivate
      engine.files.writePrivate = async () => {
        engine.files.writePrivate = write
        await session`SELECT pg_advisory_unlock_all()`
        await recovery.reconcileLaunches()
        await attempt(recovery, retry)
        await recovery.reconcileLaunches()
        await attempt(recovery, uuidV7())
      }
      await attempt(original, first)
      expect(runner.started.map((unit) => unit.id)).toEqual([retry])
    })
  })

  for (const state of [`unknown`, `alive`, `failed`, `stopped`, `dispatched`, `result`, `output`]) {
    Deno.test(`#2648 reconcile ${family} registration with ${state} unit`, async () => {
      await withSchema(async (sql) => {
        const runner = fakeRunner()
        const claims = launchClaims(sql, sql, runner)
        const target = family === `parked` ? { parked: uuidV7() } : { key: uuidV7() }
        const id = uuidV7()
        await claims.launchClaim(target, id, NOW, async () => {
          await runRow(
            sql,
            id,
            state === `failed`
              ? RunStatus.Failed
              : state === `stopped`
              ? RunStatus.Stopped
              : RunStatus.Running,
          )
          if (state === `dispatched`) await addEvent(sql, id, RunEventKind.Start, `lead`, NOW)
          if (state === `result`) {
            await sql`UPDATE runs SET result = '{"summary":"done"}' WHERE id = ${id}`
          }
          if (state === `output`) await sql`UPDATE runs SET events_offset = 1 WHERE id = ${id}`
          if (state === `unknown`) runner.states.set(id, null)
          if (state === `alive`) runner.states.set(id, { alive: true, result: `success` })
          return undefined
        })
        const retry = () => claims.launchClaim(target, uuidV7(), NOW, () => Promise.resolve(true))
        await claims.reconcileLaunches()
        if (state === `unknown` || state === `alive`) {
          expect(await retry()).toBe(null)
          runner.states.delete(id)
          await claims.reconcileLaunches()
        }
        expect(await retry()).toBe(
          [`alive`, `dispatched`, `result`, `output`].includes(state) ? null : true,
        )
        await claims.reconcileLaunches()
        expect(await retry()).toBe(null)
      })
    })
  }

  for (const status of [null, RunStatus.Running, RunStatus.Done]) {
    const state = status === null ? `absent` : STATUS_NAMES[status]
    Deno.test(`#2470 recovery of ${family} with exact run ${state}`, async () => {
      await withSchema(async (sql, other) => {
        const { launchClaim: launch, reconcileLaunches } = launchClaims(sql, sql, fakeRunner())
        const key = uuidV7()
        const claim = family === `parked` ? { parked: key } : { key }
        const id = uuidV7()
        const retry = () => launch(claim, uuidV7(), NOW, () => Promise.resolve(true))
        await runRow(sql, uuidV7(), RunStatus.Done)
        await expect(launch(claim, id, PAST, async () => {
          await launchClaims(other, other, fakeRunner()).reconcileLaunches()
          expect(await retry()).toBe(null)
          if (status !== null) await runRow(sql, id, status)
          if (status === RunStatus.Running) await addEvent(sql, id, RunEventKind.Start, `lead`, NOW)
          throw new Error(`interrupted`)
        })).rejects.toThrow(`interrupted`)
        expect(await retry()).toBe(null)
        await Promise.all([
          launchClaims(other, other, fakeRunner()).reconcileLaunches(),
          reconcileLaunches(),
        ])
        expect(await retry()).toBe(status === null ? true : null)
        await reconcileLaunches()
        expect(await retry()).toBe(null)
      })
    })
  }

  for (const dispatched of [false, true]) {
    const name = dispatched
      ? `settles another machine's ${family} launch that has a start event`
      : `leaves another machine's ${family} launch pending with no start event`
    Deno.test(`reconcile ${name}`, async () => {
      await withSchema(async (sql) => {
        const { launchClaim, reconcileLaunches } = launchClaims(sql, sql, fakeRunner())
        const target = family === `parked` ? { parked: uuidV7() } : { key: uuidV7() }
        const id = uuidV7()
        await launchClaim(target, id, NOW, async () => {
          await runRow(sql, id, RunStatus.Running)
          await sql`UPDATE runs SET worker_node = ${uuidV7()} WHERE id = ${id}`
          if (dispatched) await addEvent(sql, id, RunEventKind.Start, `lead`, NOW)
          return undefined
        })
        await reconcileLaunches()
        const [run] = await sql`SELECT status FROM runs WHERE id = ${id}`
        expect(run.status).toBe(RunStatus.Running)
        const pending = await sql`
          SELECT pending_run_id FROM tick_parked_events WHERE pending_run_id IS NOT NULL
          UNION ALL SELECT pending_run_id FROM recovery_claims WHERE pending_run_id IS NOT NULL`
        expect(pending).toEqual(dispatched ? [] : [{ pending_run_id: id }])
      })
    })
  }

  for (const dispatched of [false, true]) {
    const name = dispatched
      ? `settles a cloud ${family} launch that has a start event`
      : `leaves a cloud ${family} launch pending with no start event`
    Deno.test(`reconcile ${name}`, async () => {
      await withSchema(async (sql) => {
        const runner = fakeRunner()
        const asked: string[] = []
        const origStatus = runner.status
        runner.status = (id) => {
          asked.push(id)
          return origStatus(id)
        }
        const { launchClaim, reconcileLaunches } = launchClaims(sql, sql, runner)
        const target = family === `parked` ? { parked: uuidV7() } : { key: uuidV7() }
        const id = uuidV7()
        await launchClaim(target, id, NOW, async () => {
          await runRow(sql, id, RunStatus.Running)
          await sql`UPDATE runs SET place = ${RunPlace.Cloud} WHERE id = ${id}`
          if (dispatched) await addEvent(sql, id, RunEventKind.Start, `lead`, NOW)
          return undefined
        })
        await reconcileLaunches()
        const [run] = await sql`SELECT status FROM runs WHERE id = ${id}`
        expect(run.status).toBe(RunStatus.Running)
        expect(asked).toEqual([])
        const pending = await sql`
          SELECT pending_run_id FROM tick_parked_events WHERE pending_run_id IS NOT NULL
          UNION ALL SELECT pending_run_id FROM recovery_claims WHERE pending_run_id IS NOT NULL`
        expect(pending).toEqual(dispatched ? [] : [{ pending_run_id: id }])
      })
    })
  }

  Deno.test(`#2470 recovery leaves a replacement ${family} claim on explicit failure`, async () => {
    await withSchema(async (sql) => {
      const key = uuidV7()
      const claim = family === `parked` ? { parked: key } : { key }
      const { launchClaim: launch } = launchClaims(sql, sql, fakeRunner())
      const id = uuidV7()
      const retry = () => launch(claim, uuidV7(), NOW, () => Promise.resolve(true))
      expect(
        await launch(claim, id, NOW, async () => {
          if (family === `parked`) {
            await sql`DELETE FROM tick_parked_events WHERE parked_id = ${key}`
          } else await sql`DELETE FROM recovery_claims WHERE key = ${key}`
          expect(await retry()).toBe(true)
          return false
        }),
      ).toBe(false)
      expect(await retry()).toBe(null)
    })
  })
}

Deno.test(`#2470 recovery skips a local launch after its session loses the lock`, async () => {
  await withSchema(async (sql, other) => {
    const session = await other.reserve()
    const claims = launchClaims(sql, { reserve: () => Promise.resolve(session) }, fakeRunner())
    const target = { key: uuidV7() }
    await claims.launchClaim(target, uuidV7(), NOW, async () => {
      await session`SELECT pg_advisory_unlock_all()`
      await claims.reconcileLaunches()
      expect(await sql`SELECT key FROM recovery_claims`).toEqual([target])
      return true
    })
  })
})

Deno.test(`#2470 recovery retries an interrupted continuation only once`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql)
    const parked = uuidV7()
    const starts: string[] = []
    const { deps } = starter(sql, async (input) => {
      expect(input.hasRoom).toBeDefined()
      starts.push(input.id!)
      const [claim] =
        await sql`SELECT pending_run_id FROM tick_parked_events WHERE parked_id = ${parked}`
      if (claim.pending_run_id !== input.id) throw new Error(`wrong id`)
      if (starts.length === 1) throw new Error(`interrupted`)
    })
    deps.readParked = () =>
      Promise.resolve({
        id: parked,
        issue: ISSUE,
        cwd: `/home/u/sync/code/shop`,
        model: `opus`,
        handoff: `next`,
      })
    const attempt = () =>
      startDecided(
        [{
          kind: DecisionKind.Continue,
          reason: `continue`,
          project: `shop`,
          issue: ISSUE,
          rank: null,
          waitsOn: [],
          parked,
        }],
        deps,
        startRoom(sql, deps),
      )
    expect([...(await attempt()).values()]).toEqual([`interrupted`])
    await deps.reconcileLaunches()
    expect((await attempt()).size).toBe(0)
    await deps.reconcileLaunches()
    expect([...(await attempt()).values()]).toEqual([`another run continued or ended it`])
    expect(new Set(starts).size).toBe(2)
  })
})

Deno.test(`#2470 recovery preserves permanent refusals, legacy claims and sweep keys`, async () => {
  await withSchema(async (sql) => {
    const parked = uuidV7()
    const { deps } = starter(sql, () => Promise.reject(new Error(`unexpected launch`)))
    deps.readParked = () =>
      Promise.resolve({
        id: parked,
        issue: ISSUE,
        cwd: `/tmp`,
        model: `opus`,
        handoff: `next`,
      })
    const failed = await startDecided([{
      kind: DecisionKind.Continue,
      reason: `continue`,
      project: `shop`,
      issue: ISSUE,
      rank: null,
      waitsOn: [],
      parked,
    }], deps)
    expect([...failed.values()][0]).toContain(`its folder`)
    await sql`INSERT INTO recovery_claims (key, at) VALUES ('sweep', ${PAST}), ('legacy', ${PAST})`
    await deps.reconcileLaunches()
    expect(await claimParked(sql, parked, uuidV7(), NOW)).toBe(false)
    expect(await sql`SELECT key FROM recovery_claims ORDER BY key`).toEqual([{ key: `legacy` }, {
      key: `sweep`,
    }])
  })
})

Deno.test(`#2470 recovery retries a PR after interruption before its run exists`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql)
    await sweepClaimPr(sql, NOW, CONFLICTING, undefined, {
      start: () => Promise.reject(new Error(`interrupted`)),
    })
    expect(await sweepClaimPr(sql, LATER_SWEEP, CONFLICTING)).toHaveLength(1)
    expect(await sweepClaimPr(sql, after(400), CONFLICTING)).toHaveLength(0)
  })
})

Deno.test(`#2470 recovery retries a job after interruption before its run exists`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Timeout)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop'`
    await sweepClaimPr(sql, NOW, {}, undefined, {
      start: () => Promise.reject(new Error(`interrupted`)),
    })
    const retry = await sweepClaimPr(sql, LATER_SWEEP, {})
    expect(retry.map((input) => input.name)).toEqual([`diagnose ${id}`])
    expect(await sweepClaimPr(sql, after(400), {})).toHaveLength(0)
  })
})

for (const laterWork of [false, true]) {
  Deno.test(`#2648 retry an unused issue diagnosis only without later work (later work: ${laterWork})`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      const id = uuidV7()
      await runRow(sql, id, RunStatus.Timeout)
      await sql`UPDATE runs SET issue = ${ISSUE}, started_at = ${PAST}, cwd = '/home/u/sync/code/shop'`
      await sweepClaimPr(sql, NOW, {}, undefined, {
        start: async (input) => {
          await runRow(sql, input.id!, RunStatus.Running)
          await sql`UPDATE runs SET name = ${input.name}, issue = ${input.issue!},
            cwd = ${input.cwd} WHERE id = ${input.id!}`
          throw new Error(`interrupted after registration`)
        },
      })
      expect(await repairClaims(sql)).toEqual([`run:${id}`])
      if (laterWork) {
        const later = uuidV7()
        await runRow(sql, later, RunStatus.Done, after(1))
        await sql`UPDATE runs SET issue = ${ISSUE} WHERE id = ${later}`
      }
      const retry = await sweepClaimPr(sql, LATER_SWEEP, {})
      expect(await sql`SELECT status FROM runs WHERE name = ${`diagnose ${id}`}`).toEqual([
        { status: RunStatus.Stopped },
      ])
      expect(retry.map((input) => input.name)).toEqual(laterWork ? [] : [`diagnose ${id}`])
      expect(await sweepClaimPr(sql, after(400), {})).toEqual([])
    })
  })
}

Deno.test(`recovery starts one more run for a conflict its lead run left in place`, async () => {
  await withSchema(async (sql) => {
    const earlier = await conflictedHandoff(sql)
    const started = await sweepClaimPr(sql, NOW, CONFLICTING)
    expect(started.map((input) => [input.issue, input.cause])).toEqual([[ISSUE, `conflict`]])
    expect(started[0].brief).toContain(`merge origin/main into it`)
    expect(started[0].hasRoom).toBeDefined()
    expect(started[0].brief).toContain(earlier)
    expect(await sweepClaimPr(sql, LATER_SWEEP, CONFLICTING)).toEqual([])
  })
})

const RENAMED_CLOSING = [{
  number: 1,
  repository: { name: `store`, owner: { login: `acme` } },
}]
const renameShop = (fake: ReturnType<typeof gatePassedGh>) => {
  fake.renames.set(`acme/shop`, `acme/store`)
}

/** Inserts an open ask and optionally a `waiting_triage` row with its real `triageRequest`. */
async function insertTriagedAsk(
  sql: postgres.Sql,
  {
    issue = ISSUE,
    kind = `decision`,
    question = `Superseded?`,
    options = [{ label: `Keep`, detail: `` }],
    context = ``,
    disposition,
    prerequisite = null,
    requestOverride,
  }: {
    issue?: string
    kind?: string
    question?: string
    options?: { label: string; detail: string }[]
    context?: string
    disposition?: `repeated` | `completed` | `deferred` | `agent`
    prerequisite?: string | null
    requestOverride?: unknown
  },
): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO asks (id, project, issue, source, kind, question, options, context, created_at)
    VALUES (${id}, 'shop', ${issue}, 'ask:session', ${kind}, ${question},
      ${sql.json(options)}, ${context}, ${NOW})`
  if (disposition) {
    const waitingRow = askWaitingRow({
      id,
      project: `shop`,
      issue,
      runId: null,
      kind,
      question,
      options,
      context,
      url: null,
      source: `ask:session`,
      createdAt: NOW,
    })
    if (!waitingRow) throw new Error(`test ask did not produce a waiting row`)
    const { key, request } = triageRequest(waitingRow)
    await sql`INSERT INTO waiting_triage (project, row_key, request, disposition, prerequisite)
      VALUES ('shop', ${key}, ${sql.json((requestOverride ?? request) as never)},
        ${disposition}, ${prerequisite})`
  }
  return id
}

Deno.test(`#3491 recovery retries conflicting PR of renamed repo once on closing issue`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { merges: `acme/store#9` })
    const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
    const started = await sweepClaimPr(sql, NOW, changes, undefined, {}, { setup: renameShop })
    expect(started.map((input) => [input.issue, input.cause])).toEqual([[ISSUE, `conflict`]])
    expect(
      await sweepClaimPr(sql, LATER_SWEEP, changes, undefined, {}, { setup: renameShop }),
    ).toEqual([])
  })
})

Deno.test(`#3491 recovery retries conflicting PR of renamed repo when queue item is Queued`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { handoff: QueueStatus.Queued, merges: `acme/store#9` })
    const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
    const started = await sweepClaimPr(sql, NOW, changes, undefined, {}, { setup: renameShop })
    expect(started.map((input) => [input.issue, input.cause])).toEqual([[ISSUE, `conflict`]])
  })
})

Deno.test(`#3491 recovery retries BEHIND PR of renamed repo once on closing issue`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { ...STUCK, merges: `acme/store#9` })
    const changes = { ...BEHIND, closingIssuesReferences: RENAMED_CLOSING }
    const started = await sweepClaimPr(sql, NOW, changes, undefined, {}, { setup: renameShop })
    expect(started.map((input) => [input.issue, input.cause])).toEqual([[ISSUE, `merge-stopped`]])
    expect(
      await sweepClaimPr(sql, LATER_SWEEP, changes, undefined, {}, { setup: renameShop }),
    ).toEqual([])
  })
})

Deno.test(`#3491 recovery skips renamed conflict PR when queue item is not Queued or Waiting`, async () => {
  for (
    const handoff of [QueueStatus.Done, QueueStatus.Blocked, QueueStatus.Dropped]
  ) {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql, { handoff, merges: `acme/store#9` })
      const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
      const started = await sweepClaimPr(sql, NOW, changes, undefined, {}, { setup: renameShop })
      expect({ handoff, starts: started.length }).toEqual({ handoff, starts: 0 })
    })
  }
})

Deno.test(`#3491 recovery holds PR with open ask under registered or current name and logs question`, async () => {
  for (const askIssue of [ISSUE, `acme/store#1`, GATE_PR, `acme/store#9`]) {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql, { merges: `acme/store#9` })
      const askId = await insertTriagedAsk(sql, { issue: askIssue, question: `Keep old API?` })
      const lines: string[] = []
      const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
      const started = await sweepClaimPr(
        sql,
        NOW,
        changes,
        undefined,
        { log: (line) => lines.push(line) },
        { setup: renameShop },
      )
      expect({ askIssue, starts: started.length }).toEqual({ askIssue, starts: 0 })
      expect(lines.some((line) => line.includes(`Keep old API?`) && line.includes(askId)))
        .toBe(true)
    })
  }
})

for (const disposition of [`repeated`, `completed`] as const) {
  Deno.test(`#3491 recovery starts run when open ask is triaged as ${disposition}`, async () => {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql, { merges: `acme/store#9` })
      await insertTriagedAsk(sql, { disposition })
      const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
      const started = await sweepClaimPr(sql, NOW, changes, undefined, {}, { setup: renameShop })
      expect(started.map((input) => [input.issue, input.cause])).toEqual([[ISSUE, `conflict`]])
    })
  })
}

for (const disposition of [`deferred`, `agent`] as const) {
  Deno.test(`#3491 recovery holds PR when open ask is triaged as ${disposition} and logs question`, async () => {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql, { merges: `acme/store#9` })
      const askId = await insertTriagedAsk(sql, { question: `Still open?`, disposition })
      const lines: string[] = []
      const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
      const started = await sweepClaimPr(
        sql,
        NOW,
        changes,
        undefined,
        { log: (line) => lines.push(line) },
        { setup: renameShop },
      )
      expect(started).toEqual([])
      expect(lines.some((line) => line.includes(`Still open?`) && line.includes(askId)))
        .toBe(true)
    })
  })
}

Deno.test(`#3491 recovery holds PR when repeated ask prerequisite manual URL is unlisted`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { merges: `acme/store#9` })
    const askId = await insertTriagedAsk(sql, {
      question: `Blocked by missing manual?`,
      disposition: `repeated`,
      prerequisite: `https://github.com/acme/store/issues/77`,
    })
    const lines: string[] = []
    const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
    const started = await sweepClaimPr(
      sql,
      NOW,
      changes,
      undefined,
      { log: (line) => lines.push(line) },
      { setup: renameShop },
    )
    expect(started).toEqual([])
    expect(
      lines.some((line) => line.includes(`Blocked by missing manual?`) && line.includes(askId)),
    ).toBe(true)
  })
})

Deno.test(`#3491 recovery starts run when repeated ask prerequisite manual URL is live`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { merges: `acme/store#9` })
    const prerequisite = `https://github.com/acme/store/issues/77`
    await sql`INSERT INTO asks (id, project, issue, source, kind, question, url, created_at)
      VALUES (${uuidV7()}, 'shop', 'acme/store#77', 'github:issue', 'manual', 'Owner step',
        ${prerequisite}, ${NOW})`
    await insertTriagedAsk(sql, {
      question: `Behind live manual?`,
      disposition: `repeated`,
      prerequisite,
    })
    const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
    const started = await sweepClaimPr(sql, NOW, changes, undefined, {}, { setup: renameShop })
    expect(started.map((input) => [input.issue, input.cause])).toEqual([[ISSUE, `conflict`]])
  })
})

for (const disposition of [`repeated`, `completed`] as const) {
  Deno.test(`#3491 recovery holds PR when Approve decision is triaged as ${disposition}`, async () => {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql, { merges: `acme/store#9` })
      const askId = await insertTriagedAsk(sql, {
        question: `Ship this design?`,
        options: [{ label: `Approve`, detail: `` }],
        disposition,
      })
      const lines: string[] = []
      const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
      const started = await sweepClaimPr(
        sql,
        NOW,
        changes,
        undefined,
        { log: (line) => lines.push(line) },
        { setup: renameShop },
      )
      expect(started).toEqual([])
      expect(lines.some((line) => line.includes(`Ship this design?`) && line.includes(askId)))
        .toBe(true)
    })
  })
}

Deno.test(`#3491 recovery holds PR when waiting_triage request is stale`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { merges: `acme/store#9` })
    const askId = await insertTriagedAsk(sql, {
      question: `Changed question?`,
      disposition: `repeated`,
      requestOverride: [`decision`, ISSUE, null, `Old question?`, ``, ``, [[`Keep`, ``]]],
    })
    const lines: string[] = []
    const changes = { ...CONFLICTING, closingIssuesReferences: RENAMED_CLOSING }
    const started = await sweepClaimPr(
      sql,
      NOW,
      changes,
      undefined,
      { log: (line) => lines.push(line) },
      { setup: renameShop },
    )
    expect(started).toEqual([])
    expect(lines.some((line) => line.includes(`Changed question?`) && line.includes(askId)))
      .toBe(true)
  })
})

/** {@link CONFLICTING} as GitHub shows it behind its base instead. */
const BEHIND = { ...CONFLICTING, mergeable: `MERGEABLE`, mergeStateStatus: `BEHIND` }
const STUCK = { act: RedAct.Stuck }

Deno.test(`recovery starts one run for a BEHIND head whose stuck lead run ended`, async () => {
  await withSchema(async (sql) => {
    const earlier = await conflictedHandoff(sql, STUCK)
    const started = await sweepClaimPr(sql, NOW, BEHIND)
    expect(started.map((input) => [input.issue, input.cause])).toEqual([[ISSUE, `merge-stopped`]])
    expect(started[0].brief).toContain(`still behind its base branch main`)
    expect(started[0].brief).toContain(earlier)
    expect(await sweepClaimPr(sql, LATER_SWEEP, BEHIND)).toEqual([])
  })
})

Deno.test(`recovery starts one run for a BEHIND head whose stuck lead run never began`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { ...STUCK, run: null })
    const started = await sweepClaimPr(sql, after(6), BEHIND)
    expect(started.map((input) => input.cause)).toEqual([`merge-stopped`])
  })
})

Deno.test(`recovery starts a BEHIND repair on an issue with an open blocker`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, STUCK)
    const started = await sweepClaimPr(sql, NOW, BEHIND, undefined, {}, BLOCKED)
    expect(started.map((input) => input.cause)).toEqual([`merge-stopped`])
  })
})

Deno.test(`recovery leaves a stuck head alone while its run may be live or it is not BEHIND`, async () => {
  const rows = [
    { name: `run still running`, setup: { ...STUCK, run: RunStatus.Running }, changes: BEHIND },
    { name: `no run row yet`, setup: { ...STUCK, run: null }, changes: BEHIND },
    { name: `not behind`, setup: STUCK, changes: { ...BEHIND, mergeStateStatus: `CLEAN` } },
  ]
  for (const { name, setup, changes } of rows) {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql, setup)
      const started = await sweepClaimPr(sql, NOW, changes)
      expect({ name, starts: started.length }).toEqual({ name, starts: 0 })
    })
  }
})

Deno.test(`recovery starts one run for a conflict whose lead run never began`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql, { run: null })
    const started = await sweepClaimPr(sql, after(6), CONFLICTING)
    expect(started.map((input) => input.cause)).toEqual([`conflict`])
  })
})

Deno.test(`recovery takes the conflict path for a conflicting head that is red or empty`, async () => {
  const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
  for (const statusCheckRollup of [[red], []]) {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql)
      const started = await sweepClaimPr(sql, NOW, { ...CONFLICTING, statusCheckRollup }, [])
      expect(started.map((input) => input.cause)).toEqual([`conflict`])
      expect(await sql`SELECT act FROM ci_red_heads`).toEqual([{ act: RedAct.Conflict }])
    })
  }
})

Deno.test(`recovery reads the conflict run on the claimed item of a PR naming no issue`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql)
    const changes = { ...CONFLICTING, closingIssuesReferences: [] }
    const started = await sweepClaimPr(sql, NOW, changes)
    expect(started.map((input) => input.issue)).toEqual([GATE_PR])
  })
})

Deno.test(`recovery gives a conflict claim back when its run did not start`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql)
    const broken = { leadBrief: () => Promise.resolve(``) }
    expect(await sweepClaimPr(sql, NOW, CONFLICTING, undefined, broken)).toEqual([])
    expect((await sweepClaimPr(sql, LATER_SWEEP, CONFLICTING)).length).toBe(1)
  })
})

Deno.test(`recovery leaves a conflicting PR alone without an ended run on a live hand-off`, async () => {
  const rows: {
    name: string
    setup?: Parameters<typeof conflictedHandoff>[1]
    changes?: object
    ask?: boolean
  }[] = [
    { name: `run still running`, setup: { run: RunStatus.Running } },
    // The launch refuses a live run of the item it starts, so here the PR names no issue.
    {
      name: `run still running on the claimed item`,
      setup: { run: RunStatus.Running },
      changes: { closingIssuesReferences: [] },
    },
    { name: `no run row yet`, setup: { run: null } },
    { name: `only a run older than the claim`, setup: { startedAt: PAST } },
    { name: `mergeable`, changes: { mergeable: `MERGEABLE` } },
    { name: `mergeability unknown`, changes: { mergeable: `UNKNOWN` } },
    { name: `conflict claimed for an older head`, setup: { head: `d`.repeat(40) } },
    { name: `no queue item hands it off`, setup: { handoff: null } },
    { name: `queue item hands off another PR`, setup: { merges: `acme/shop#8` } },
    { name: `item done`, setup: { handoff: QueueStatus.Done } },
    { name: `open owner ask`, ask: true },
    { name: `owner label`, changes: { labels: [{ name: `manual` }] } },
  ]
  for (const { name, setup, changes, ask } of rows) {
    await withSchema(async (sql) => {
      await conflictedHandoff(sql, setup)
      if (ask) {
        await sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at)
          VALUES (${uuidV7()}, 'shop', ${ISSUE}, 'ask:session', 'decision', 'Which?', ${NOW})`
      }
      const started = await sweepClaimPr(sql, NOW, { ...CONFLICTING, ...changes })
      expect({ name, starts: started.length }).toEqual({ name, starts: 0 })
    })
  }
})

/** A {@link sweepClaimPr} option: `acme/shop#4` on the blocked-by list of {@link ISSUE}. */
const BLOCKED = {
  setup: (fake: ReturnType<typeof gatePassedGh>) =>
    void fake.blockedBy.set(ISSUE, [{
      number: 4,
      state: `open`,
      repository_url: `https://api.github.com/repos/acme/shop`,
    }]),
}

/** The claims a sweep holds, apart from its own turn. */
const repairClaims = async (sql: postgres.Sql) =>
  (await sql<{ key: string }[]>`SELECT key FROM recovery_claims WHERE key <> 'sweep'`)
    .map(({ key }) => key)

const headActs = async (sql: postgres.Sql) =>
  (await sql<{ act: RedAct }[]>`SELECT act FROM ci_red_heads ORDER BY act`).map(({ act }) => act)

/** The PR branch has a working process until the test marks it idle. */
function recoveryCheckout() {
  const checkout = {
    home: `/home/u`,
    busy: true,
    reads: 0,
    exec([cmd]: string[]) {
      checkout.reads++
      const stdout = cmd === `git` ? `worktree /tree\nbranch refs/heads/feat/thing\n` : ``
      const success = cmd === `git` || checkout.busy
      return Promise.resolve({ success, stdout, stderr: ``, code: success ? 0 : 1 })
    },
  }
  return checkout
}

for (const cause of [`red-ci`, `conflict`]) {
  Deno.test(`#2839 recovery leaves ${cause} unclaimed until the worktree process exits`, async () => {
    await withSchema(async (sql) => {
      const red = cause === `red-ci`
      if (red) {
        await liveShop(sql)
        await waitingClaimPr(sql)
      } else await conflictedHandoff(sql)
      const changes = red
        ? { statusCheckRollup: [{ state: `FAILURE`, context: `ci` }] }
        : CONFLICTING
      const checkouts = recoveryCheckout()
      const sweep = (at: Date) => sweepClaimPr(sql, at, changes, undefined, {}, { checkouts })
      expect(await sweep(NOW)).toEqual([])
      expect(await headActs(sql)).toEqual(red ? [] : [RedAct.Conflict])
      expect(await repairClaims(sql)).toEqual([])
      checkouts.busy = false
      expect((await sweep(LATER_SWEEP)).map((input) => input.cause)).toEqual([cause])
    })
  })
}

for (
  const [name, changes, options] of [
    [`owner hold`, { ...CONFLICTING, labels: [{ name: `manual` }] }, {}],
    [`blocker hold`, CONFLICTING, BLOCKED],
    [`stuck merge`, BEHIND, {}],
  ] as const
) {
  Deno.test(`#2839 recovery skips the worktree read for the ${name}`, async () => {
    await withSchema(async (sql) => {
      const behind = changes === BEHIND
      await conflictedHandoff(sql, behind ? STUCK : {})
      const checkouts = recoveryCheckout()
      const started = await sweepClaimPr(sql, NOW, changes, undefined, {}, {
        ...options,
        checkouts,
      })
      expect(started.map((input) => input.cause)).toEqual(behind ? [`merge-stopped`] : [])
      expect(checkouts.reads).toBe(0)
    })
  })
}

Deno.test(`recovery holds a blocked PR's repair unclaimed, repairs the next, and returns to it`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sql`UPDATE project_lead_limits SET max_leads = 5, updated_by = 1`
    await waitingClaimPr(sql)
    await sql`INSERT INTO waiting (project, kind, title, url, reason, author, since)
      VALUES ('shop', 'no-green-check', 'PR', 'https://github.com/acme/shop/pull/90',
        'No green check', 'acme', ${NOW})`
    const setup = (fake: ReturnType<typeof gatePassedGh>) => {
      BLOCKED.setup(fake)
      fake.mergeViews.set(`acme/shop#90`, {
        ...fake.mergeViews.get(GATE_PR) as object,
        closingIssuesReferences: [],
      })
    }
    const closes = { closingIssuesReferences: CONFLICTING.closingIssuesReferences }
    const first = await sweepClaimPr(sql, NOW, closes, [`a.ts`], {}, { setup })
    expect(first.map(({ issue }) => issue)).toEqual([`acme/shop#90`])
    expect((await sql`SELECT pr FROM ci_red_heads`).map(({ pr }) => pr)).toEqual([`acme/shop#90`])
    expect(await repairClaims(sql)).toEqual([])
    expect(await sql`SELECT at FROM recovery_claims WHERE key = 'sweep'`).toEqual([{ at: NOW }])
    await sql`DELETE FROM waiting WHERE url LIKE '%/90'`
    const later = await sweepClaimPr(sql, LATER_SWEEP, closes, [`a.ts`])
    expect(later.map(({ issue }) => issue)).toEqual([ISSUE])
  })
})

Deno.test(`recovery diagnoses a blocked head with no checks only after its blocker closes`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    for (const act of [RedAct.Lead, RedAct.Retaken]) {
      await sql`INSERT INTO ci_red_heads (pr, head, act, at, item)
        VALUES (${GATE_PR}, ${GATE_HEAD}, ${act}, ${NOW}, ${ISSUE})`
      const id = uuidV7()
      await runRow(sql, id, RunStatus.Waiting)
      await sql`UPDATE runs SET issue = ${ISSUE}, cause = 'red-ci' WHERE id = ${id}`
    }
    const closes = { closingIssuesReferences: CONFLICTING.closingIssuesReferences }
    expect(await sweepClaimPr(sql, NOW, closes, [`a.ts`], {}, BLOCKED)).toEqual([])
    expect(await repairClaims(sql)).toEqual([])
    const started = await sweepClaimPr(sql, LATER_SWEEP, closes, [`a.ts`])
    expect(started.map(({ issue }) => issue)).toEqual([ISSUE])
    expect(started[0].brief).toContain(`Diagnose the root cause`)
  })
})

Deno.test(`recovery holds a stuck conflict while its item has an open blocker`, async () => {
  await withSchema(async (sql) => {
    await conflictedHandoff(sql)
    expect(await sweepClaimPr(sql, NOW, CONFLICTING, undefined, {}, BLOCKED)).toEqual([])
    expect(await repairClaims(sql)).toEqual([])
    expect(await headActs(sql)).toEqual([RedAct.Conflict])
  })
})

for (const claimed of [false, true]) {
  for (
    const [name, holds] of [
      [`manual`, true],
      [`needs-decision`, true],
      [`another author`, true],
      [`unreadable`, true],
      [`closed`, false],
      [`free`, false],
      [`issue in a repository renamed to pull`, false],
    ] as const
  ) {
    Deno.test(`#2448 recovery of a failed ${claimed ? `claimed` : `unclaimed`} job with ${name}`, async () => {
      await withSchema(async (sql) => {
        await liveShop(sql)
        const id = uuidV7()
        await runRow(sql, id, RunStatus.Failed)
        await sql`UPDATE runs SET issue = ${GATE_PR} WHERE id = ${id}`
        if (claimed) {
          await queueRow(sql, QueueStatus.Blocked, id)
          await sql`UPDATE queue_items SET issue = ${GATE_PR}, attempts = 2, reason = 'failed: no answer'`
        }
        const closingIssuesReferences = [2, 3].map((number) => ({
          number,
          repository: { name: `shop`, owner: { login: `acme` } },
        }))
        const setup = (fake: ReturnType<typeof gatePassedGh>) => {
          if (name === `issue in a repository renamed to pull`) {
            fake.views.set(GATE_PR, fake.view(issue(9), `acme/pull`))
            fake.mergeViews.delete(GATE_PR)
            return
          }
          fake.views.set(GATE_PR, {
            ...fake.view(issue(9), `acme/shop`),
            url: `https://github.com/acme/shop/pull/9`,
          })
          fake.views.set(`acme/shop#2`, fake.view(issue(2), `acme/shop`))
          fake.views.set(`acme/shop#3`, {
            ...fake.view(issue(3, [name === `closed` ? `manual` : name]), `acme/shop`),
            author: { login: name === `another author` ? `someone` : `acme` },
            state: name === `closed` ? `CLOSED` : `OPEN`,
          })
          if (name === `unreadable`) fake.failing.add(`acme/shop#3`)
        }
        const starts = await sweepClaimPr(sql, NOW, { closingIssuesReferences }, undefined, {}, {
          setup,
        })
        expect(starts.map((run) => run.name)).toEqual(claimed || holds ? [] : [`diagnose ${id}`])
        expect(await repairClaims(sql)).toEqual(claimed || holds ? [] : [`run:${id}`])
        if (claimed) {
          const [row] = await sql`SELECT status, attempts FROM queue_items WHERE issue = ${GATE_PR}`
          expect(row).toEqual({
            status: holds ? QueueStatus.Blocked : QueueStatus.Queued,
            attempts: 2,
          })
        }
      })
    })
  }
}

Deno.test(`recovery holds a blocked issue's failed job and still diagnoses a job with no issue`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const blocked = uuidV7()
    const free = uuidV7()
    await runRow(sql, blocked, RunStatus.Failed)
    await runRow(sql, free, RunStatus.Failed)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop', name = id::text`
    await sql`UPDATE runs SET issue = ${ISSUE} WHERE id = ${blocked}`
    await sql`UPDATE runs SET started_at = ${PAST}, ended_at = ${PAST} WHERE id = ${free}`
    const lines: string[] = []
    const log = (line: string) => void lines.push(line)
    const started = await sweepClaimPr(sql, NOW, {}, undefined, { log }, BLOCKED)
    expect(started.map(({ name }) => name)).toEqual([`diagnose ${free}`])
    expect(started[0].hasRoom).toBeDefined()
    expect(await repairClaims(sql)).toEqual([`run:${free}`])
    expect(lines).toContain(`recovery: job ${blocked} held: ${ISSUE} waits on acme/shop#4`)
  })
})

Deno.test(`recovery holds a repair when the item's blockers cannot be read`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await waitingClaimPr(sql)
    const closes = { closingIssuesReferences: CONFLICTING.closingIssuesReferences }
    const lines: string[] = []
    const log = (line: string) => void lines.push(line)
    const setup = (fake: ReturnType<typeof gatePassedGh>) =>
      void fake.failing.add(`blocked_by ${ISSUE}`)
    expect(await sweepClaimPr(sql, NOW, closes, [`a.ts`], { log }, { setup })).toEqual([])
    expect(lines).toContain(`recovery: ${GATE_PR} held: gh could not read what blocks ${ISSUE}`)
    expect([await headActs(sql), await repairClaims(sql)]).toEqual([[], []])
  })
})

Deno.test(`recovery continues to an older job when the first launch throws`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql)
    const first = uuidV7()
    const next = uuidV7()
    await runRow(sql, first, RunStatus.Timeout)
    await runRow(sql, next, RunStatus.Failed)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop', name = id::text`
    await sql`UPDATE runs SET started_at = ${PAST}, ended_at = ${PAST} WHERE id = ${next}`
    const starts: string[] = []
    const { deps } = starter(sql, (input) => {
      starts.push(input.name)
      if (starts.length === 1) throw new Error(`launch failed`)
      return Promise.resolve()
    })
    await recover(
      tickDeps(sql, NOW),
      deps,
      {
        why: () => Promise.resolve(null),
        take: () => {},
      },
      startRoom(sql, deps),
      new AbortController().signal,
    )
    expect(starts).toEqual([`diagnose ${first}`, `diagnose ${next}`])
  })
})

Deno.test(`recovery keeps a job's claim when its start throws, and releases it on a failure`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql)
    const threw = uuidV7()
    const failed = uuidV7()
    await runRow(sql, threw, RunStatus.Timeout)
    await runRow(sql, failed, RunStatus.Failed)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop', name = id::text`
    await sql`UPDATE runs SET started_at = ${PAST}, ended_at = ${PAST} WHERE id = ${failed}`
    const starts: string[] = []
    const { deps } = starter(sql, () => Promise.resolve())
    deps.start = (input) => {
      starts.push(input.name)
      if (input.name === `diagnose ${threw}`) throw new Error(`launch failed`)
      return Promise.resolve({ code: 1, body: { success: false, error: `no slot` } })
    }
    await recover(
      tickDeps(sql, NOW),
      deps,
      { why: () => Promise.resolve(null), take: () => {} },
      startRoom(sql, deps),
      new AbortController().signal,
    )
    expect(starts).toEqual([`diagnose ${threw}`, `diagnose ${failed}`])
    const claims = await sql`SELECT key FROM recovery_claims WHERE key LIKE 'run:%'`
    expect(claims.map(({ key }) => key)).toEqual([`run:${threw}`])
  })
})

/** An open `[WIP]` {@link GATE_PR} that closes `ISSUE`, whose newest commit is 24 hours old. */
const UNFINISHED_PULL = {
  title: `[WIP] fix: a\nthing`,
  author: { login: `acme` },
  state: `OPEN`,
  headRefOid: GATE_HEAD,
  headRefName: `fix/thing`,
  isCrossRepository: false,
  labels: [] as { name: string }[] | undefined,
  closes: [1],
  committedDate: `2026-11-11T05:00:00Z` as string | undefined,
  mergeable: `MERGEABLE`,
  /** What the snapshot says when it differs from the view's `mergeable`. */
  snapshotMergeable: undefined as string | undefined,
  comments: [] as { author: { login: string }; body: string; createdAt?: string }[] | null,
  statusCheckRollup: [] as { name: string; status: string; conclusion: string }[],
}

/** Lists `ref` on `fake` as an open pull request like {@link UNFINISHED_PULL}, with `changes`. */
function unfinishedPull(
  fake: FakeGh,
  changes: Partial<typeof UNFINISHED_PULL> = {},
  ref = GATE_PR,
) {
  const { closes, committedDate, snapshotMergeable, comments, statusCheckRollup, ...pull } = {
    ...UNFINISHED_PULL,
    ...changes,
  }
  const [repo, number] = ref.split(`#`)
  const hit = { number: Number(number), repository: { nameWithOwner: repo }, url: `x` }
  fake.search = [...fake.search!, hit]
  const merge = { isDraft: true, mergeStateStatus: `CLEAN` }
  fake.snapshots.set(ref, {
    ...pull,
    ...merge,
    mergeable: snapshotMergeable ?? pull.mergeable,
    number: hit.number,
    labels: { nodes: pull.labels ?? [] },
    comments: { nodes: [], pageInfo: { hasNextPage: false } },
    commits: {
      nodes: [{ commit: { oid: pull.headRefOid, committedDate, statusCheckRollup: null } }],
    },
  })
  const [owner, name] = repo.split(`/`)
  fake.mergeViews.set(ref, {
    ...pull,
    ...merge,
    baseRefName: `main`,
    comments,
    statusCheckRollup,
    closingIssuesReferences: closes.map((n) => ({
      number: n,
      repository: { name, owner: { login: owner } },
    })),
  })
}

/** A fake `gh` with one {@link unfinishedPull}. */
function unfinishedGh(changes?: Partial<typeof UNFINISHED_PULL>) {
  const fake = shopGh()
  unfinishedPull(fake, changes)
  return fake
}

/** One recovery sweep at `at` with no room for any run; answers the lines it logged. */
async function sweepUnfinished(
  sql: postgres.Sql,
  fake: Pick<FakeGh, `exec`>,
  at = NOW,
  signal = new AbortController().signal,
) {
  const lines: string[] = []
  const { deps } = starter(sql, () => Promise.resolve())
  await recover(
    { ...tickDeps(sql, at), github: ghCli(fake.exec) },
    { ...deps, log: (line) => lines.push(line) },
    { why: () => Promise.resolve(`no room`), take: () => {} },
    startRoom(sql, deps),
    signal,
  )
  return lines
}

const queueRows = (sql: postgres.Sql) =>
  sql`SELECT issue, source, rank, status, reason, waits_on, handoff, run_id, lease_until, attempts
    FROM queue_items ORDER BY issue`
const unfinishedClaims = async (sql: postgres.Sql) =>
  (await sql`SELECT key FROM recovery_claims WHERE key LIKE 'wip:%' ORDER BY key`)
    .map(({ key }) => key)

const QUEUED_UNFINISHED = {
  issue: ISSUE,
  source: `unfinished`,
  rank: 0,
  status: QueueStatus.Queued,
  reason: `its pull request ${GATE_PR} has had no commit since 2026-11-11T05:00:00Z`,
  waits_on: [],
  handoff: expect.any(String),
  run_id: null,
  lease_until: null,
  attempts: 0,
}
const QUEUED_LINE = `recovery: queued ${ISSUE} to continue ${GATE_PR}, ` +
  `idle since 2026-11-11T05:00:00Z`

for (
  const [name, prepare, kept] of [
    [`has no queue row`, () => Promise.resolve()],
    [
      `was dropped`,
      async (sql) => {
        await queueRow(sql, QueueStatus.Dropped, uuidV7(), PAST)
        await sql`UPDATE queue_items SET handoff = 'old news', attempts = 1`
      },
    ],
    [
      `is queued behind others`,
      async (sql) => {
        await queueRow(sql, QueueStatus.Queued)
        await sql`UPDATE queue_items SET handoff = 'Mind the lock.'`
      },
      `Mind the lock.`,
    ],
    [
      `waits only on this very pull request`,
      async (sql) => {
        await queueRow(sql, QueueStatus.Waiting)
        await sql`UPDATE queue_items SET waits_on = ${[GATE_PR]}`
      },
    ],
    [
      `waits only on this very pull request, written in another case`,
      (sql) => waitingOn(sql, [`acme/SHOP#9`]),
    ],
    [
      `is queued first without a handoff`,
      async (sql) => {
        await queueRow(sql, QueueStatus.Queued)
        await sql`UPDATE queue_items SET rank = 0`
      },
    ],
  ] as [string, (sql: postgres.Sql) => Promise<void>, string?][]
) {
  Deno.test(`#1907 an unfinished pull request idle for 24 hours queues its issue first when it ${name}`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await prepare(sql)
      expect(await sweepUnfinished(sql, unfinishedGh())).toContain(QUEUED_LINE)
      const rows = await queueRows(sql)
      expect(rows).toEqual([QUEUED_UNFINISHED])
      const { handoff } = rows[0]
      // The title has a line break on GitHub.
      for (const part of [GATE_PR, `fix/thing`, GATE_HEAD, `[WIP] fix: a thing`, kept ?? ``]) {
        expect(handoff).toContain(part)
      }
      expect(handoff).not.toContain(`old news`)
      expect(await unfinishedClaims(sql)).toEqual([`wip:${GATE_PR}@${GATE_HEAD}`])
    })
  })
}

Deno.test(`#1907 a head queues its issue once, and a new head that goes idle queues it again`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sweepUnfinished(sql, unfinishedGh())
    await sql`UPDATE queue_items SET status = ${QueueStatus.Dropped}, handoff = NULL`
    const dropped = await queueRows(sql)
    await sweepUnfinished(sql, unfinishedGh(), LATER_SWEEP)
    expect(await queueRows(sql)).toEqual(dropped)

    const pushed = unfinishedGh({
      headRefOid: `b`.repeat(40),
      committedDate: LATER_SWEEP.toISOString(),
    })
    const day = (hours: number) => new Date(LATER_SWEEP.getTime() + hours * 60 * 60_000)
    await sweepUnfinished(sql, pushed, day(23))
    expect(await queueRows(sql)).toEqual(dropped)
    await sweepUnfinished(sql, pushed, day(27))
    expect(await queueRows(sql)).toMatchObject([{ status: QueueStatus.Queued, rank: 0 }])
    expect(await unfinishedClaims(sql)).toEqual([
      `wip:${GATE_PR}@${GATE_HEAD}`,
      `wip:${GATE_PR}@${`b`.repeat(40)}`,
    ])
  })
})

/** Puts a view of `ISSUE` with `labels` and `changes` on `fake`. */
const issueShows = (fake: FakeGh, labels: string[], changes: object = {}) =>
  void fake.views.set(ISSUE, { ...fake.view(issue(1, labels), `acme/shop`), ...changes })
const waitingOn = async (sql: postgres.Sql, refs: string[]) => {
  await queueRow(sql, QueueStatus.Waiting)
  await sql`UPDATE queue_items SET waits_on = ${refs}`
}
const askOn = (sql: postgres.Sql, ref: string) =>
  sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at)
    VALUES (${uuidV7()}, 'shop', ${ref}, 'ask:session', 'decision', 'Which?', ${NOW})`
const runningOn = async (sql: postgres.Sql, ref: string) => {
  await runRow(sql, uuidV7(), RunStatus.Running)
  await sql`UPDATE runs SET issue = ${ref}`
}

for (
  const [name, changes, arrange] of [
    [`has a commit under 24 hours old`, { committedDate: `2026-11-11T05:00:00.001Z` }],
    [`has a commit dated in the future`, { committedDate: `2026-11-12T05:00:01Z` }],
    [`has a newest commit without a date`, { committedDate: undefined }],
    [`is another author's`, { author: { login: `stranger` } }],
    [`comes from a fork`, { isCrossRepository: true }],
    [`is a batch`, { headRefName: `batch/7` }],
    [`has the label manual`, { labels: [{ name: `manual` }] }],
    [`has unreadable labels`, { labels: undefined }],
    [`closes no issue`, { closes: [] }],
    [`closes two issues`, { closes: [1, 2] }],
    [
      `closes its issue and one in another repository`,
      {},
      (_, fake) => {
        const view = fake.mergeViews.get(GATE_PR) as { closingIssuesReferences: object[] }
        view.closingIssuesReferences.push({
          number: 3,
          repository: { name: `oko`, owner: { login: `acme` } },
        })
      },
    ],
    [`is in a shadow project`, {}, (sql) => sql`UPDATE queue_projects SET shadow = TRUE`],
    [`has a running run on its issue`, {}, (sql) => runningOn(sql, ISSUE)],
    [`has a running run on itself`, {}, (sql) => runningOn(sql, GATE_PR)],
    [
      `has a running run on its issue in another case`,
      {},
      (sql) => runningOn(sql, `acme/SHOP#1`),
    ],
    [
      `has an open ask on its issue`,
      {},
      (sql) => askOn(sql, ISSUE),
    ],
    [`has a claimed issue`, {}, (sql) => queueRow(sql, QueueStatus.Claimed, uuidV7(), FUTURE)],
    [`has a blocked issue`, {}, (sql) => queueRow(sql, QueueStatus.Blocked)],
    [`has a done issue`, {}, (sql) => queueRow(sql, QueueStatus.Done)],
    [
      `has an issue that already goes first`,
      {},
      async (sql) => {
        await queueRow(sql, QueueStatus.Queued)
        await sql`UPDATE queue_items SET rank = 0, handoff = 'Mind the lock.'`
      },
    ],
    [`has an issue that waits on another`, {}, (sql) => waitingOn(sql, [GATE_PR, `acme/shop#5`])],
    [`has an issue that waits on nothing named`, {}, (sql) => waitingOn(sql, [])],
    [
      `has an issue with merges to finish`,
      {},
      async (sql) => {
        await waitingOn(sql, [GATE_PR])
        await sql`UPDATE queue_items SET merges = ${sql.json([{ pr: GATE_PR }])}`
      },
    ],
    [
      `has an issue with a pipeline to watch`,
      {},
      async (sql) => {
        await waitingOn(sql, [GATE_PR])
        await sql`UPDATE queue_items SET watches = ${sql.json([{ url: `https://ci.example/1` }])}`
      },
    ],
    [
      `has an issue with a later start date`,
      {},
      (_, fake) => issueShows(fake, [], { body: `Not before: 2026-11-13` }),
    ],
    [
      `has an issue with an open blocker`,
      {},
      (_, fake) =>
        void fake.blockedBy.set(ISSUE, [
          { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/shop` },
        ]),
    ],
    [`has a closed issue`, {}, (_, fake) => issueShows(fake, [], { state: `CLOSED` })],
    [`has an issue labelled manual`, {}, (_, fake) => issueShows(fake, [`manual`])],
    [`has an issue labelled needs-decision`, {}, (_, fake) => issueShows(fake, [`needs-decision`])],
    [`has an issue labelled needs-consumer`, {}, (_, fake) => issueShows(fake, [`needs-consumer`])],
    [
      `has an issue with a live claim`,
      {},
      (_, fake) => {
        issueShows(fake, [`in-progress`], { updatedAt: `2026-11-12T04:00:00Z` })
        fake.labeled.set(ISSUE, [[`2026-11-12T04:00:00Z`]])
      },
    ],
    [
      `has an issue an agent took the label manual off`,
      {},
      (_, fake) =>
        void fake.history.set(ISSUE, [
          {
            __typename: `UnlabeledEvent`,
            createdAt: `2026-11-10T00:00:00Z`,
            label: { name: `manual` },
          },
          {
            __typename: `IssueComment`,
            createdAt: `2026-11-10T00:00:00Z`,
            author: { login: `acme` },
            body: `<!-- agent -->\nRelabelled.`,
          },
        ]),
    ],
    [`has an unreadable issue`, {}, (_, fake) => void fake.failing.add(ISSUE)],
  ] as [
    string,
    Partial<typeof UNFINISHED_PULL>,
    ((sql: postgres.Sql, fake: FakeGh) => unknown)?,
  ][]
) {
  Deno.test(`#1907 an unfinished pull request is left alone when it ${name}`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      const fake = unfinishedGh(changes)
      await arrange?.(sql, fake)
      const before = await queueRows(sql)
      await sweepUnfinished(sql, fake)
      expect(await queueRows(sql)).toEqual(before)
      expect(await unfinishedClaims(sql)).toEqual([])
    })
  })
}

Deno.test(`#1907 an unfinished pull request of a renamed repository queues the issue under its registered name`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = shopGh()
    fake.renames.set(`acme/shop`, `acme/store`)
    unfinishedPull(fake, {}, `acme/store#9`)
    await sweepUnfinished(sql, fake)
    expect(await queueRows(sql)).toEqual([QUEUED_UNFINISHED])
    expect(await unfinishedClaims(sql)).toEqual([`wip:${GATE_PR}@${GATE_HEAD}`])
  })
})

for (
  const [name, arrange] of [
    [`an open ask on its issue`, (sql) => askOn(sql, `acme/store#1`)],
    [`an open ask on itself`, (sql) => askOn(sql, `acme/store#9`)],
    [`a waiting row of its issue`, async (sql) => {
      await waitingOn(sql, [`acme/shop#5`])
      await sql`UPDATE queue_items SET issue = 'acme/store#1', handoff = 'Mind the lock.'`
    }],
    [`an open ask on its issue, in another case,`, (sql) => askOn(sql, `acme/STORE#1`)],
    [`a waiting row of its issue, in another case,`, async (sql) => {
      await waitingOn(sql, [`acme/shop#5`])
      await sql`UPDATE queue_items SET issue = 'acme/STORE#1', handoff = 'Mind the lock.'`
    }],
  ] as [string, (sql: postgres.Sql) => Promise<unknown>][]
) {
  Deno.test(`#1907 an unfinished pull request of a renamed repository is left alone for ${name} under the GitHub name`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await arrange(sql)
      const before = await queueRows(sql)
      const fake = shopGh()
      fake.renames.set(`acme/shop`, `acme/store`)
      unfinishedPull(fake, {}, `acme/store#9`)
      await sweepUnfinished(sql, fake)
      expect(await queueRows(sql)).toEqual(before)
      expect(await unfinishedClaims(sql)).toEqual([])
    })
  })
}

for (
  const [name, arrange] of [
    [`an open ask on its issue`, (sql) => askOn(sql, `acme/market#1`)],
    [`an open ask on itself, in another case,`, (sql) => askOn(sql, `acme/MARKET#9`)],
    [`a running run on its issue`, (sql) => runningOn(sql, `acme/market#1`)],
    [`a waiting row of its issue`, async (sql) => {
      await waitingOn(sql, [`acme/shop#5`])
      await sql`UPDATE queue_items SET issue = 'acme/market#1', handoff = 'Mind the lock.'`
    }],
  ] as [string, (sql: postgres.Sql) => Promise<unknown>][]
) {
  Deno.test(`#1907 an unfinished pull request is left alone for ${name} under another project of the same repository`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await project(sql, `acme/market`, 1)
      await arrange(sql)
      const before = await queueRows(sql)
      const fake = unfinishedGh()
      fake.renames.set(`acme/market`, `acme/shop`)
      await sweepUnfinished(sql, fake)
      expect(await queueRows(sql)).toEqual(before)
      expect(await unfinishedClaims(sql)).toEqual([])
    })
  })
}

Deno.test(`#1907 an unreadable pull request is a line, and two that close one issue queue it once`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = shopGh()
    unfinishedPull(fake, {}, `acme/shop#7`)
    unfinishedPull(fake, {}, `acme/shop#8`)
    unfinishedPull(fake)
    unfinishedPull(fake, {}, `acme/shop#10`)
    fake.snapshots.delete(`acme/shop#7`)
    fake.mergeViews.delete(`acme/shop#8`)
    const lines = await sweepUnfinished(sql, fake)
    expect(lines).toEqual([
      `recovery: could not read acme/shop#7: GitHub answered no pull request`,
      expect.stringContaining(`recovery: could not read acme/shop#8: `),
      QUEUED_LINE,
    ])
    expect(await queueRows(sql)).toEqual([QUEUED_UNFINISHED])
    expect(await unfinishedClaims(sql)).toEqual([`wip:${GATE_PR}@${GATE_HEAD}`])
  })
})

Deno.test(`#1907 a failed search of the unfinished pull requests still repairs a failed review`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sql`INSERT INTO waiting (project, kind, title, url, reason, author, since)
      VALUES ('shop', 'gate-failed', 'PR', 'https://github.com/acme/shop/pull/9',
        'Review failed', 'acme', ${NOW})`
    const lines: string[] = []
    const comments = [{
      author: { login: `acme` },
      body: `<!-- agent -->\nReviewer gate failed: Lost edits`,
      createdAt: NOW.toISOString(),
    }]
    const started = await sweepClaimPr(sql, NOW, { comments }, undefined, {
      log: (line) => lines.push(line),
    }, { setup: (fake) => void (fake.search = null) })
    expect(lines).toContain(`recovery: could not queue unfinished pull requests`)
    expect(started.map((input) => input.issue)).toEqual([GATE_PR])
  })
})

Deno.test(`#1907 an issue whose row changes during the sweep keeps it, and the next sweep queues it`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await queueRow(sql, QueueStatus.Queued)
    const fake = unfinishedGh()
    let changed = false
    const exec: FakeGh[`exec`] = async (argv, options) => {
      if (!changed && argv.some((arg) => arg.includes(`UNLABELED_EVENT`))) {
        changed = true
        await sql`UPDATE queue_items SET reason = 'theirs', updated_at = now()`
      }
      return await fake.exec(argv, options)
    }
    await sweepUnfinished(sql, { exec })
    expect(changed).toBe(true)
    expect(await queueRows(sql)).toMatchObject([{ source: `p1`, rank: 1, reason: `theirs` }])
    expect(await unfinishedClaims(sql)).toEqual([])
    await sweepUnfinished(sql, fake, LATER_SWEEP)
    expect(await queueRows(sql)).toEqual([QUEUED_UNFINISHED])
  })
})

Deno.test(`#1907 a stopped sweep queues no unfinished pull request`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sweepUnfinished(sql, unfinishedGh(), NOW, AbortSignal.abort())
    expect(await queueRows(sql)).toEqual([])
  })
})

Deno.test(`#1907 the pass after the sweep continues the pull request, stale in-progress label and all`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = unfinishedGh()
    issueShows(fake, [`in-progress`])
    fake.labeled.set(ISSUE, [[`2026-11-10T00:00:00Z`]])
    // The plan does not list the issue, so only its source keeps it.
    fake.issues.set(`acme/shop`, [])
    await sweepUnfinished(sql, fake)
    expect(await queueRows(sql)).toEqual([QUEUED_UNFINISHED])
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => Promise.resolve(void started.push(input)))
    const at = new Date(NOW.getTime() + 60_000)
    await freshUsage(sql, at)
    await startingPass({ ...tickDeps(sql, at), github: ghCli(fake.exec) }, {
      ...deps,
      now: () => at,
    }, () => {})
    expect(started.map((input) => input.issue)).toEqual([ISSUE])
    expect(started[0].brief).toContain(`fix/thing`)
  })
})

/** A check of the head with `conclusion`, or one still running when it is empty. */
const check = (conclusion: string) => ({
  name: conclusion || `running`,
  status: conclusion ? `COMPLETED` : `IN_PROGRESS`,
  conclusion,
})
const ownerComment = (text: string) => ({
  author: { login: `acme` },
  body: `<!-- agent -->\n${text}`,
  createdAt: `2026-11-11T06:00:00Z`,
})
const passedAt = (head: string) => ownerComment(`<!-- gate-passed ${head} -->`)

/** A pull request without `[WIP]` that conflicts with its base and passed no gate. */
const STALLED = {
  title: `fix: a thing`,
  mergeable: `CONFLICTING`,
  statusCheckRollup: [check(`SUCCESS`)],
}
/** What the handoff says of a head that no passed gate names. */
const UNGATED = [`no passed reviewer gate names its head`, `is not a gate`]
const CONFLICT_STEPS = [
  ...UNGATED,
  `conflicts with \`main\``,
  `Merge origin/main into the branch`,
  `run the reviewer gate again on the new head before any merge`,
]
const REVIEW_STEPS = [
  ...UNGATED,
  `Finish what the issue still needs`,
  `run the reviewer gate on the head before any merge`,
]

/** Checks which gate steps `handoff` holds; `null` means unreadable comments, so neither set. */
function expectSteps(handoff: string, mergeable: string | null) {
  const says = mergeable === null ? [] : mergeable === `CONFLICTING` ? CONFLICT_STEPS : REVIEW_STEPS
  for (const part of new Set([...CONFLICT_STEPS, ...REVIEW_STEPS])) {
    expect([part, handoff.includes(part)]).toEqual([part, says.includes(part)])
  }
  expect(/conflict/i.test(handoff)).toBe(mergeable === `CONFLICTING`)
}

for (const mergeable of [`CONFLICTING`, `MERGEABLE`, `UNKNOWN`]) {
  for (
    const [name, changes, prepare] of [
      [`has no queue row`, {}],
      [`has an issue queued behind others`, {}, (sql) => queueRow(sql, QueueStatus.Queued)],
      [`has an issue queued first without a handoff`, {}, async (sql) => {
        await queueRow(sql, QueueStatus.Queued)
        await sql`UPDATE queue_items SET rank = 0`
      }],
      [`has an issue that waits only on it`, {}, (sql) => waitingOn(sql, [GATE_PR])],
      [`has only a prose comment that says the gate passed`, {
        comments: [ownerComment(`Reviewed: all good, the gate passed.`)],
      }],
      [`has a gate marker for an older head`, { comments: [passedAt(`b`.repeat(40))] }],
      [`is UNKNOWN in the snapshot`, { snapshotMergeable: `UNKNOWN` }],
      [`has a [WIP] inside its title`, { title: `fix: a [WIP] thing` }],
      [`has a failed check beside a green one`, {
        statusCheckRollup: [check(`SUCCESS`), check(`FAILURE`)],
      }],
    ] as [string, Partial<typeof UNFINISHED_PULL>, ((sql: postgres.Sql) => Promise<unknown>)?][]
  ) {
    Deno.test(`#3365 an ungated ${mergeable} pull request is queued when it ${name}`, async () => {
      await withSchema(async (sql) => {
        await liveShop(sql)
        await prepare?.(sql)
        const fake = unfinishedGh({ ...STALLED, mergeable, ...changes })
        expect(await sweepUnfinished(sql, fake)).toContain(QUEUED_LINE)
        const rows = await queueRows(sql)
        expect(rows).toEqual([QUEUED_UNFINISHED])
        for (const part of [GATE_PR, `fix/thing`, GATE_HEAD]) {
          expect(rows[0].handoff).toContain(part)
        }
        expectSteps(rows[0].handoff, mergeable)
        expect(await unfinishedClaims(sql)).toEqual([`wip:${GATE_PR}@${GATE_HEAD}`])
      })
    })
  }
}

for (const mergeable of [`CONFLICTING`, `MERGEABLE`]) {
  for (
    const [name, changes, arrange] of [
      [`has a gate marker on its head`, { comments: [passedAt(GATE_HEAD)] }],
      [`has unreadable comments`, { comments: null }],
      [`has a failed review as its newest comment`, {
        comments: [ownerComment(`Reviewer gate failed: Lost edits`)],
      }],
      [`has a failed review with a later progress note`, {
        comments: [
          ownerComment(`Reviewer gate failed: Lost edits`),
          ownerComment(`Progress: the fix is half done.`),
        ],
      }],
      [`has no checks`, { statusCheckRollup: [] }],
      [`has only a failed check`, { statusCheckRollup: [check(`FAILURE`)] }],
      [`has a check that asks for an action`, {
        statusCheckRollup: [check(`SUCCESS`), check(`ACTION_REQUIRED`)],
      }],
      [`has a check still running`, { statusCheckRollup: [check(`SUCCESS`), check(``)] }],
      [`has a commit under 24 hours old`, { committedDate: `2026-11-11T05:01:00Z` }],
      [`has an issue with merges to finish`, {}, async (sql) => {
        await waitingOn(sql, [GATE_PR])
        await sql`UPDATE queue_items SET merges = ${sql.json([{ pr: GATE_PR }])}`
      }],
      [`has an issue queued first with a handoff`, {}, async (sql) => {
        await queueRow(sql, QueueStatus.Queued)
        await sql`UPDATE queue_items SET rank = 0, handoff = 'Mind the lock.'`
      }],
      [`has a running run on its issue`, {}, (sql) => runningOn(sql, ISSUE)],
    ] as [string, Partial<typeof UNFINISHED_PULL>, ((sql: postgres.Sql) => Promise<unknown>)?][]
  ) {
    Deno.test(`#3365 an ungated ${mergeable} pull request is left alone when it ${name}`, async () => {
      await withSchema(async (sql) => {
        await liveShop(sql)
        await arrange?.(sql)
        const before = await queueRows(sql)
        await sweepUnfinished(sql, unfinishedGh({ ...STALLED, mergeable, ...changes }))
        expect(await queueRows(sql)).toEqual(before)
        expect(await unfinishedClaims(sql)).toEqual([])
      })
    })
  }
}

for (
  const [name, mergeable, comments] of [
    [`a conflicting one is told to resolve the conflict`, `CONFLICTING`, []],
    [`a mergeable one is told to finish the review`, `MERGEABLE`, []],
    [`one with unreadable comments is told neither`, `MERGEABLE`, null],
  ] as const
) {
  Deno.test(`#3365 the handoff of a [WIP] pull request: ${name}`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await sweepUnfinished(sql, unfinishedGh({ mergeable, comments: comments && [...comments] }))
      const [{ handoff }] = await queueRows(sql)
      expectSteps(handoff, comments && mergeable)
    })
  })
}

Deno.test(`#2175 an ungated conflicting head queues its issue once, and a new idle head again`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await sweepUnfinished(sql, unfinishedGh(STALLED))
    await sql`UPDATE queue_items SET status = ${QueueStatus.Dropped}, handoff = NULL`
    const dropped = await queueRows(sql)
    await sweepUnfinished(sql, unfinishedGh(STALLED), LATER_SWEEP)
    expect(await queueRows(sql)).toEqual(dropped)
    const pushed = unfinishedGh({ ...STALLED, headRefOid: `b`.repeat(40) })
    await sweepUnfinished(sql, pushed, new Date(LATER_SWEEP.getTime() + 3 * 60 * 60_000 + 60_000))
    expect(await queueRows(sql)).toMatchObject([{ status: QueueStatus.Queued, rank: 0 }])
    expect(await unfinishedClaims(sql)).toEqual([
      `wip:${GATE_PR}@${GATE_HEAD}`,
      `wip:${GATE_PR}@${`b`.repeat(40)}`,
    ])
  })
})

for (const mergeable of [`CONFLICTING`, `MERGEABLE`]) {
  Deno.test(`#3365 an issue stalled behind an ungated ${mergeable} pull request starts one run on it`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      const fake = unfinishedGh({ ...STALLED, mergeable })
      fake.closedBy.set(ISSUE, [{
        number: 9,
        state: `OPEN`,
        createdAt: `2026-11-10T00:00:00Z`,
        updatedAt: `2026-11-11T05:00:00Z`,
        author: { login: `acme` },
        repository: { nameWithOwner: `acme/shop` },
      }])
      const calls: string[][] = []
      const github = ghCli((argv, options) => {
        calls.push(argv)
        return fake.exec(argv, options)
      })
      const started: StartInput[] = []
      const { deps } = starter(sql, (input) => Promise.resolve(void started.push(input)))
      const pass = async (hours: number) => {
        const at = new Date(NOW.getTime() + hours * 60 * 60_000)
        await freshUsage(sql, at)
        const lines: string[] = []
        await startingPass(
          { ...tickDeps(sql, at), github },
          { ...deps, now: () => at },
          (line) => lines.push(line),
        )
        return lines
      }
      // The first pass skips the covered issue, and its own sweep then queues it.
      const first = (await pass(0)).join(`\n`)
      expect(started).toEqual([])
      expect(first).toContain(`an open PR closes it: ${GATE_PR}`)
      await pass(0.1)
      expect(started.map((input) => input.issue)).toEqual([ISSUE])
      expect(started[0].brief).toContain(`fix/thing`)
      expect(started[0].brief).toContain(`run the reviewer gate`)
      await pass(3.1)
      expect(started.length).toBe(1)
      expect(calls.filter((argv) => argv.includes(`merge`) && argv[1] === `pr`)).toEqual([])
      expect(calls.filter((argv) => argv.some((arg) => /pulls\/\d+\/merge$/.test(arg)))).toEqual([])
    })
  })
}

Deno.test(`one failed review starts one repair after a project hold lifts on the three-hour sweep`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    fake.issues.set(`acme/shop`, [])
    fake.search = []
    fake.waitingIssues.set(`acme/shop`, [])
    const comments = [{
      author: { login: `acme` },
      body: `<!-- agent -->\nReviewer gate failed: Lost edits`,
      createdAt: NOW.toISOString(),
    }]
    const pull = {
      ...fake.mergeViews.get(GATE_PR) as object,
      comments,
      number: 9,
      url: `https://github.com/acme/shop/pull/9`,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    }
    fake.waitingPulls.set(`acme/shop`, [pull])
    fake.mergeViews.set(GATE_PR, pull)
    const started: StartInput[] = []
    let at = NOW
    const { deps } = starter(sql, async (input) => {
      started.push(input)
      await startedRow(sql, input.issue, at)
    })
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'paused', 1)`
    for (const hours of [0, 1, 3, 6]) {
      at = after(hours * 60)
      if (hours === 1) await sql`DELETE FROM project_stops WHERE project = 'shop'`
      await freshUsage(sql, at)
      await startingPass({ ...tickDeps(sql, at), github: ghCli(fake.exec) }, {
        ...deps,
        now: () => at,
      }, () => {})
      expect(started.length).toBe(hours < 3 ? 0 : 1)
    }
    expect(started[0].brief).toContain(`Repair the failed review`)
    expect(await sql`SELECT id FROM asks`).toEqual([])
  })
})

Deno.test(`a blocked second failure returns to the queue once with evidence and no owner answer`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Timeout)
    await sql`UPDATE runs SET issue = ${ISSUE}`
    await queueRow(sql, QueueStatus.Blocked, id)
    await sql`UPDATE queue_items SET attempts = 2, reason = 'timeout: no answer'`
    const { deps } = starter(sql, () => Promise.reject(new Error(`unexpected launch`)))
    await startingPass(tickDeps(sql, NOW), deps, () => {})
    const row = await settledOf(sql)
    expect(row.status).toBe(QueueStatus.Queued)
    expect(row.attempts).toBe(2)
    expect(row.handoff).toContain(id)
    expect(await sql`SELECT id FROM ask_answers`).toEqual([])
  })
})

Deno.test(`an unanswered issue needs the owner only once its recovery run failed too`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const [second, third] = [uuidV7(), uuidV7()]
    await runRow(sql, second, RunStatus.Timeout)
    await sql`UPDATE runs SET issue = ${ISSUE}`
    await queueRow(sql, QueueStatus.Claimed, second, FUTURE)
    await sql`UPDATE queue_items SET attempts = 1`
    await settleOf(sql, second, RunStatus.Timeout, null)
    expect(await settledOf(sql)).toMatchObject({ status: QueueStatus.Blocked, attempts: 2 })
    expect((await readWaiting(sql)).rows).toEqual([])

    const { deps } = starter(sql, () => Promise.reject(new Error(`unexpected launch`)))
    await startingPass(tickDeps(sql, NOW), deps, () => {})
    expect((await settledOf(sql)).status).toBe(QueueStatus.Queued)

    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${third},
      lease_until = ${FUTURE}`
    await settleOf(sql, third, RunStatus.Failed, null)
    const { rows } = await readWaiting(sql)
    expect(rows).toMatchObject([{
      kind: `blocked`,
      issue: ISSUE,
      runId: third,
      reason: `failed: 3 runs failed, the last with no answer`,
      answer: null,
    }])

    const [{ id }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
    const { since } = rows[0]
    const done = await answerRow(
      sql,
      { issue: ISSUE, since },
      { userId: id, requestId: null },
      null,
    )
    expect(done.outcome).toBe(`answered`)
    await sql.begin((tx) => applyDone(tx, NOW, new Set([ISSUE])))
    expect((await settledOf(sql)).status).toBe(QueueStatus.Queued)
    expect((await readWaiting(sql)).rows).toEqual([])
  })
})

Deno.test(`#1891 recovery ignores historical combined readers and diagnoses other jobs once`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Budget)
    await runRow(sql, uuidV7(), RunStatus.Failed)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop' WHERE id = ${id}`
    for (const [role, round] of [[`code`, ``], [`design`, ``], [`code`, ` files`]]) {
      const reader = uuidV7()
      await runRow(sql, reader, RunStatus.Timeout)
      const name = `batch ${role} ${BATCH_BASE} ${BATCH_HEAD}${round}`
      await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop', mode = ${RunMode.Read},
        name = ${name} WHERE id = ${reader}`
    }
    const obsolete = uuidV7()
    await runRow(sql, obsolete, RunStatus.Failed)
    await runRow(sql, uuidV7(), RunStatus.Done)
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop', name = 'weekly'
      WHERE id = ${obsolete} OR status = ${RunStatus.Done}`
    await sql`UPDATE runs SET started_at = ${PAST} WHERE id = ${obsolete}`
    const started: StartInput[] = []
    const { deps } = starter(sql, async (input) => {
      started.push(input)
      await runRow(sql, input.id!, RunStatus.Failed)
      await sql`UPDATE runs SET name = ${input.name}, cwd = ${input.cwd} WHERE id = ${input.id!}`
    })
    for (const hours of [0, 1, 3]) {
      const at = new Date(NOW.getTime() + hours * 3_600_000)
      await freshUsage(sql, at)
      const fake = shopGh()
      fake.issues.set(`acme/shop`, [])
      await startingPass({ ...tickDeps(sql, at), github: ghCli(fake.exec) }, {
        ...deps,
        now: () => at,
      }, () => {})
    }
    expect(started.map((input) => input.cwd)).toEqual([`/home/u/sync/code/shop`])
    expect(started[0].brief).toContain(id)
    expect(started[0].brief).toContain(`budget`)
  })
})

Deno.test(`a red head whose lead runs all fail gets two lead runs, never more`, async () => {
  await withSchema(async (sql) => {
    let at = NOW
    const heads = redHeads(sql, () => at)
    const won: boolean[] = []
    // Five rounds: each claims the head, then the lead run it would start ends failed.
    for (let round = 0; round < 5; round++) {
      won.push(await heads.claim(GATE_PR, GATE_HEAD, RedAct.Lead, GATE_PR))
      at = new Date(at.getTime() + 60_000)
      const id = uuidV7()
      await runRow(sql, id, RunStatus.Failed)
      await sql`UPDATE runs SET issue = ${GATE_PR}, started_at = ${at} WHERE id = ${id}`
    }
    expect(won).toEqual([true, true, false, false, false])
  })
})

Deno.test(`a gate-passed PR whose item a running run holds does not merge`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await run(sql, uuidV7(), 3)
    await sql`UPDATE engine_runs SET issue = ${GATE_PR}`
    const fake = gatePassedGh()
    const { deps } = starter(sql, () => Promise.resolve())
    await startingPass(
      {
        sql,
        github: ghCli(fake.exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      () => {},
    )
    expect(fake.calls.filter(isMerge)).toEqual([])
  })
})

Deno.test(`engine:tick merges nothing, even for a live project`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const { code } = await tickCli([], {
      sql,
      github: ghCli(fake.exec),
      now: () => NOW,
      signals: signals(),
      conditions: conditions(),
      scan: () => Promise.resolve(true),
    })
    expect(code).toBe(0)
    expect(fake.calls.some((argv) => argv[3] === `9` && argv[2] === `view`)).toBe(true)
    expect(fake.calls.filter((argv) => [`merge`, `edit`].includes(argv[2]))).toEqual([])
  })
})

Deno.test(`a failure to close dead runs is logged and the pass goes on`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const failing: StarterDeps = {
      ...deps,
      closeDeadRuns: () => Promise.reject(new Error(`private-value-1801`)),
    }
    const log = await passAt(sql, NOW, failing)
    expect(log[0]).toBe(`dispatcher: dead runs not closed: unexpected error`)
    expect(log.join(`\n`)).not.toContain(`private-value-1801`)
    expect(started.length).toBe(1)
  })
})

/**
 * `sql`, on which every query holding `fragment` rejects with a private value once `armed` answers
 * true. Transactions run on `sql` itself, so the tick's own are never refused.
 */
function refusing(sql: postgres.Sql, fragment: string, armed: () => boolean): postgres.Sql {
  return new Proxy(sql, {
    apply: (target, self, args) =>
      armed() && args[0].raw && args[0].join(``).includes(fragment)
        ? Promise.reject(new Error(`private-value-1801`))
        : Reflect.apply(target, self, args),
  })
}

for (
  const { fails, fragment, line } of [
    {
      fails: `the live projects`,
      fragment: `queue_projects WHERE NOT shadow`,
      line: `release steps wait: the live projects could not be read: unexpected error`,
    },
    {
      fails: `the pause`,
      fragment: `FROM engine_pause`,
      line: `release steps wait: the pause could not be read: unexpected error`,
    },
    {
      fails: `recovery`,
      fragment: `INSERT INTO recovery_claims`,
      line: `recovery failed: unexpected error`,
    },
  ]
) {
  Deno.test(`a pass logs a failure to read or run ${fails} by category after the tick`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await freshUsage(sql, NOW)
      const { deps } = starter(sql, () => Promise.resolve())
      const log: string[] = []
      let ticked = false
      await startingPass(
        { ...tickDeps(sql, NOW), sql: refusing(sql, fragment, () => ticked) },
        { ...deps, now: () => NOW },
        (text) => {
          log.push(text)
          ticked ||= text.startsWith(`dispatcher: tick `)
        },
      )
      expect(log).toContain(`dispatcher: ${line}`)
      // Only the dispatcher's own lines: other steps log their own failed reads.
      const own = log.filter((text) => text.startsWith(`dispatcher: `))
      expect(own.join(`\n`)).not.toContain(`private-value-1801`)
    })
  })
}

Deno.test(`release bumps that throw are logged by category`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    await seedReleaseRow(sql, SHOP_REPO, ISSUE)
    const { deps } = starter(sql, () => Promise.resolve())
    const log: string[] = []
    await startingPass(
      tickDeps(sql, NOW),
      { ...deps, now: () => NOW },
      (text) => log.push(text),
      undefined,
      undefined,
      undefined,
      null,
      () => Promise.reject(new Error(`private-value-1801`)),
    )
    expect(log).toContain(`dispatcher: release bumps not run: unexpected error`)
    expect(log.join(`\n`)).not.toContain(`private-value-1801`)
  })
})

Deno.test(`an unreadable live repository sends one trouble push per day, a shadow one sends none`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, `acme/seed`, 1)
    await project(sql, `acme/dotfiles`, 0)
    const { deps } = starter(sql, () => Promise.resolve())
    const pushes: string[] = []
    for (const [index, day] of [0, 0, 1].entries()) {
      const pass = tickDeps(sql, new Date(NOW.getTime() + day * 86_400_000))
      const error = index === 0
        ? new Error(`unavailable`)
        : new DOMException(`slow`, `TimeoutError`)
      pass.github.listIssues = (repo) =>
        repo === `acme/shop` || repo === `acme/dotfiles`
          ? Promise.reject(error)
          : Promise.resolve([])
      await startingPass(pass, deps, () => {}, undefined, (push) => {
        if (push.title.includes(`gh could not read`)) pushes.push(push.title)
        return Promise.resolve({ sent: true, detail: `sent` })
      })
      expect(pushes).toEqual(Array(day + 1).fill(`Engine: gh could not read acme/shop`))
    }
  })
})

Deno.test(`the trouble pushes keep their marks in tick_push_marks`, async () => {
  await withSchema(async (sql) => {
    const marks = sqlMarks(sql)
    expect(await marks.get(`dry_pushed`)).toBe(null)
    await marks.set(`dry_pushed`, `a`)
    await marks.set(`dry_pushed`, `b`)
    expect(await marks.get(`dry_pushed`)).toBe(`b`)
    await marks.clear(`dry_pushed`)
    expect(await marks.get(`dry_pushed`)).toBe(null)
  })
})

Deno.test(`the trouble pushes read stale merge hand-offs of live projects only`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const before = new Date(NOW.getTime() - 2 * 86_400_000)
    const older = new Date(before.getTime() - 3_600_000)
    const newer = new Date(before.getTime() + 1_000)
    const merges = (pr: string) => [{ pr, head: `abc123` }]
    const addRow = async (
      issue: string,
      project: string,
      status: QueueStatus,
      rowMerges: unknown,
      updatedAt: Date,
    ) => {
      const claim = status === QueueStatus.Claimed
      await sql`INSERT INTO queue_items
          (id, issue, project, title, source, rank, status, planned_at, updated_at, merges,
            run_id, lease_until)
        VALUES (${uuidV7()}, ${issue}, ${project}, ${issue}, 'p1', 1, ${status}, ${updatedAt},
          ${updatedAt}, ${rowMerges === null ? null : sql.json(rowMerges as never)},
          ${claim ? uuidV7() : null}, ${claim ? new Date(NOW.getTime() + 3_600_000) : null})`
    }
    await addRow(`acme/shop#1`, `shop`, QueueStatus.Queued, merges(`acme/shop#11`), older)
    await addRow(`acme/shop#2`, `shop`, QueueStatus.Waiting, merges(`acme/shop#22`), before)
    await addRow(`acme/shop#3`, `shop`, QueueStatus.Done, merges(`acme/shop#33`), older)
    await addRow(`acme/shop#4`, `shop`, QueueStatus.Blocked, merges(`acme/shop#44`), older)
    await addRow(`acme/shop#5`, `shop`, QueueStatus.Dropped, merges(`acme/shop#55`), older)
    await addRow(`acme/shop#6`, `shop`, QueueStatus.Claimed, merges(`acme/shop#66`), older)
    await addRow(`acme/shop#7`, `shop`, QueueStatus.Queued, [], older)
    await addRow(`acme/shop#8`, `shop`, QueueStatus.Queued, null, older)
    await addRow(`acme/oko#9`, `oko`, QueueStatus.Queued, merges(`acme/oko#99`), older)
    await addRow(`acme/shop#10`, `shop`, QueueStatus.Queued, merges(`acme/shop#100`), newer)
    await addRow(`acme/shop#11`, `shop`, QueueStatus.Queued, `not-an-array`, older)
    await addRow(`acme/shop#12`, `shop`, QueueStatus.Queued, { pr: `acme/shop#88` }, older)
    await addRow(
      `acme/shop#13`,
      `shop`,
      QueueStatus.Queued,
      [{ head: `abc` }, { pr: `` }, { pr: 123 }],
      older,
    )
    await addRow(`acme/shop#14`, `shop`, QueueStatus.Queued, `null`, older)
    await sql`UPDATE queue_items SET merges = 'null'::jsonb WHERE issue = 'acme/shop#14'`

    const deps = hostTroubleDeps(sql, () => Promise.reject(), () => NOW, () => {})
    const live = await deps.live()
    expect(await deps.activeHandoffs(new Set())).toEqual([])
    expect(await deps.activeHandoffs(live)).toEqual([
      {
        issue: `acme/shop#1`,
        project: `shop`,
        merges: [{ pr: `acme/shop#11`, head: `abc123` }],
        updatedAt: older,
      },
      {
        issue: `acme/shop#2`,
        project: `shop`,
        merges: [{ pr: `acme/shop#22`, head: `abc123` }],
        updatedAt: before,
      },
      {
        issue: `acme/shop#10`,
        project: `shop`,
        merges: [{ pr: `acme/shop#100`, head: `abc123` }],
        updatedAt: newer,
      },
    ])
  })
})

Deno.test(`the milestone pushes keep their marks in tick_push_marks`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const pushes: Push[] = []
    const push: Pusher = (sent) => {
      pushes.push(sent)
      return Promise.resolve({ sent: true, detail: `sent` })
    }
    const deps = hostMilestoneDeps(sql, push, () => NOW, () => {})
    const blocker = `acme/seed#9`
    const waits = { status: QueueStatus.Waiting, waitsOn: [blocker] }
    const items = [{ issue: `acme/shop#1`, ...waits }] as QueueItem[]
    const milestone = (open: number) => ({
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: open,
      closed_issues: 2,
    })
    const focus = (open: number) => [{
      repo: `acme/shop`,
      issues: open > 0 ? [issue(1, [], `Now`)] : [],
      milestones: [milestone(open)],
    }]
    await milestonePushes(focus(1), items, deps)
    await milestonePushes(focus(1), items, deps)
    const stuck = stuckKey(`acme/shop`, `Now`, blocker)
    expect(await sqlMarks(sql).get(stuck)).toBe(NOW.toISOString())
    await milestonePushes(focus(0), [], deps)
    await milestonePushes(focus(0), [], deps)
    expect(await sqlMarks(sql).get(doneKey(`acme/shop`, `Now`))).toBe(NOW.toISOString())
    expect(pushes.map((sent) => sent.kind)).toEqual([PushKind.Urgent, PushKind.Good])
    await milestonePushes(focus(1), [], deps)
    expect(await sqlMarks(sql).get(doneKey(`acme/shop`, `Now`))).toBe(null)
  })
})

Deno.test(`the trouble pushes see a lead run of a live project only`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const deps = hostTroubleDeps(sql, () => Promise.reject(), () => NOW, () => {})
    const live = await deps.live()
    expect([...live]).toEqual([`shop`])
    await run(sql, uuidV7(), 1)
    expect(await deps.leadActive(live)).toBe(false)
    expect(await deps.leadActive(new Set([`oko`]))).toBe(false)
    await run(sql, uuidV7(), 3)
    expect(await deps.leadActive(live)).toBe(true)
    expect(await deps.leadActive(new Set([`oko`]))).toBe(false)
  })
})

Deno.test(`a pass opens the release bumps after the tick commits and logs their lines`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await seedReleaseRow(sql, SHOP_REPO, `acme/shop#99`)
    await freshUsage(sql, NOW)
    const { deps } = starter(sql, () => Promise.resolve())
    const log: string[] = []
    const bumps = async () => {
      // The tick's transaction is over: its decisions are visible outside it.
      const rows = await sql`SELECT count(*)::int AS n FROM tick_decisions`
      return [`release of acme/ts-libs 1.0.1: opened acme/ts-libs#5 after ${rows[0].n} rows`]
    }
    await startingPass(
      tickDeps(sql, NOW),
      { ...deps, now: () => NOW },
      (text) => log.push(text),
      undefined,
      undefined,
      undefined,
      null,
      bumps,
    )
    const tick = log.findIndex((line) => line.startsWith(`dispatcher: tick `))
    const bumped = log.findIndex((line) => line.includes(`release of acme/ts-libs`))
    expect(tick).toBeGreaterThanOrEqual(0)
    expect(bumped).toBeGreaterThan(tick)
    expect(log[bumped]).toMatch(
      /^dispatcher: release of acme\/ts-libs 1\.0\.1: opened .* [1-9]\d* rows$/,
    )
    expect(log.some((line) => line.includes(`release steps wait`))).toBe(false)
  })
})

Deno.test(`a pass runs no release step while a deploy runs and logs why`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const { deps } = starter(sql, () => Promise.resolve())
    const log: string[] = []
    let calls = 0
    const bumps = () => {
      calls++
      return Promise.resolve([])
    }
    await startingPass(
      tickDeps(sql, NOW),
      { ...deps, deployRefusal: () => Promise.resolve(`a deploy is running`), now: () => NOW },
      (text) => log.push(text),
      undefined,
      undefined,
      undefined,
      null,
      bumps,
    )
    expect(calls).toBe(0)
    expect(log).toContain(`dispatcher: release steps wait: a deploy is running`)
  })
})

/** Runs one pass with a live project and the given pause row; returns the bump calls and log. */
async function passWithPause(
  sql: postgres.Sql,
  reason: string,
  until: Date | null,
): Promise<{ calls: number; log: string[] }> {
  await liveShop(sql)
  await seedReleaseRow(sql, SHOP_REPO, `acme/shop#99`)
  await freshUsage(sql, NOW)
  await sql`INSERT INTO engine_pause (reason, until) VALUES (${reason}, ${until})`
  const { deps } = starter(sql, () => Promise.resolve())
  const log: string[] = []
  let calls = 0
  const bumps = () => {
    calls++
    return Promise.resolve([])
  }
  await startingPass(
    tickDeps(sql, NOW),
    { ...deps, now: () => NOW },
    (text) => log.push(text),
    undefined,
    undefined,
    undefined,
    null,
    bumps,
  )
  return { calls, log }
}

Deno.test(`a pass runs no release step while the owner's pause holds and logs why`, async () => {
  await withSchema(async (sql) => {
    const { calls, log } = await passWithPause(sql, `owner away`, null)
    expect(calls).toBe(0)
    expect(log).toContain(`dispatcher: release steps wait: the engine is paused: owner away`)
  })
})

Deno.test(`a pass runs the release steps once a pause's end has passed`, async () => {
  await withSchema(async (sql) => {
    const { calls, log } = await passWithPause(
      sql,
      `owner away`,
      new Date(NOW.getTime() - 60_000),
    )
    expect(calls).toBe(1)
    expect(log.some((line) => line.includes(`release steps wait`))).toBe(false)
  })
})

// The dispatcher's stop (docs/queue-dispatch.md, "When a pass runs"): a pass ends before its next
// phase once its signal aborts.

/**
 * One pass of a live shop with room for its p1 issue, on `github`, stopped by `signal`; `onStart`
 * runs in place of the lifecycle. Answers its log, what it started, whether its release steps ran
 * and how many decision rows it kept.
 */
async function stoppedPass(
  sql: postgres.Sql,
  signal: AbortSignal,
  github: FakeGh[`exec`] = shopGh().exec,
  onStart: (input: StartInput) => void = () => {},
) {
  const started: StartInput[] = []
  const closed: number[] = []
  const { deps } = starter(sql, (input) => {
    started.push(input)
    onStart(input)
    return Promise.resolve()
  })
  let bumped = false
  const log: string[] = []
  const after = await passUntilStarts(
    { ...tickDeps(sql, NOW), github: ghCli(github) },
    {
      ...deps,
      closeDeadRuns: () => {
        closed.push(1)
        return Promise.resolve()
      },
    },
    (text) => log.push(text),
    undefined,
    undefined,
    undefined,
    null,
    () => {
      bumped = true
      return Promise.resolve([])
    },
    signal,
  )
  const bumpedInPass: boolean = bumped
  await after?.()
  const [{ rows }] = await sql<{ rows: number }[]>`SELECT count(*)::int AS rows FROM tick_decisions`
  return { log, started, bumped, bumpedInPass, rows, closed: closed.length }
}

Deno.test(`a pass whose signal never aborts runs every phase, from the dead runs to the release steps`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await seedReleaseRow(sql, SHOP_REPO, `acme/shop#99`)
    await freshUsage(sql, NOW)
    const pass = await stoppedPass(sql, new AbortController().signal)
    expect(pass.log.filter((line) => line.includes(`stopping`))).toEqual([])
    expect(pass.closed).toBe(1)
    expect(pass.started.map((input) => input.issue)).toEqual([ISSUE])
    // The pass ends after its starts; its after part runs the release steps.
    expect(pass.bumpedInPass).toBe(false)
    expect(pass.bumped).toBe(true)
    expect(pass.rows).toBeGreaterThan(0)
  })
})

Deno.test(`a pass whose signal aborted before it starts runs no phase and logs one line`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const fake = shopGh()
    const pass = await stoppedPass(sql, AbortSignal.abort(), fake.exec)
    expect(pass.log).toEqual([`dispatcher: stopping, pass ends before the dead runs`])
    expect(fake.calls).toEqual([])
    expect(pass).toMatchObject({ closed: 0, started: [], bumped: false, rows: 0 })
  })
})

Deno.test(`a pass stopped while it reads the red mains runs no tick`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const fake = shopGh()
    const stop = new AbortController()
    const exec: FakeGh[`exec`] = (argv, options) => {
      // The pass's first `gh` call is the red-main read of the live shop.
      stop.abort()
      return fake.exec(argv, options)
    }
    const pass = await stoppedPass(sql, stop.signal, exec)
    expect(pass.log).toEqual([`dispatcher: stopping, pass ends before the tick`])
    expect(fake.calls.length).toBe(1)
    expect(pass).toMatchObject({ closed: 1, started: [], bumped: false, rows: 0 })
  })
})

Deno.test(`a pass stopped during its tick reads no more, keeps no decision and starts nothing`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const fake = shopGh()
    const stop = new AbortController()
    const lists: string[][] = []
    const exec: FakeGh[`exec`] = (argv, options) => {
      // The tick's first issue list: the stop comes while the tick runs.
      if (issueListRepo(argv) !== undefined) {
        lists.push(argv)
        stop.abort()
      }
      return fake.exec(argv, options)
    }
    const pass = await stoppedPass(sql, stop.signal, exec)
    expect(lists.length).toBe(1)
    expect(pass.log.at(-2)).toMatch(/^dispatcher: tick failed: .*stopping/)
    expect(pass.log.at(-1)).toBe(`dispatcher: stopping, pass ends before the starts`)
    expect(pass).toMatchObject({ started: [], bumped: false, rows: 0 })
  })
})

Deno.test(`a tick whose signal aborted keeps nothing it decided and ends failed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    // The GitHub port reads on: only the tick's own check before it saves rolls the pass back.
    const { outcome } = await runTick({ ...tickDeps(sql, NOW), signal: AbortSignal.abort() })
    expect(outcome.body).toEqual({
      success: false,
      error: `the dispatcher is stopping: the tick keeps no decision`,
    })
    const [{ rows }] = await sql<{ rows: number }[]>`
      SELECT count(*)::int AS rows FROM tick_decisions`
    expect(rows).toBe(0)
  })
})

Deno.test(`a pass stopped while it starts a run finishes the starts and runs no merge or release step`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const stop = new AbortController()
    const fake = gatePassedGh()
    const pass = await stoppedPass(sql, stop.signal, fake.exec, () => stop.abort())
    expect(pass.started.map((input) => input.issue)).toEqual([ISSUE])
    expect(pass.log.at(-1)).toBe(`dispatcher: stopping, pass ends before the merges`)
    expect(fake.calls.filter(isMerge).length).toBe(0)
    expect(pass.bumped).toBe(false)
  })
})

Deno.test(`a pass stopped during a merge, after its starts, finishes it and runs no release step or push`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const stop = new AbortController()
    const fake = gatePassedGh()
    const exec: FakeGh[`exec`] = async (argv, options) => {
      const out = await fake.exec(argv, options)
      if (isMerge(argv)) stop.abort()
      return out
    }
    const pass = await stoppedPass(sql, stop.signal, exec)
    expect(fake.calls.filter(isMerge).length).toBe(1)
    expect(pass.log.slice(-2)).toEqual([
      `merge-green: ${GATE_PR} merged at aaaaaaa`,
      `dispatcher: stopping, pass ends before the release steps`,
    ])
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
    expect(pass.started.map((input) => input.issue)).toEqual([ISSUE])
    expect(pass.bumped).toBe(false)
  })
})

// The outage push (docs/queue-pushes.md, "Trouble pushes"): what each pass tells of its tick.

/** An outage that notes what it is told, in order. */
function outageLog() {
  const told: string[] = []
  return {
    told,
    outage: {
      good: () => void told.push(`good`),
      failed: (cause: string) => {
        told.push(cause)
        return Promise.resolve()
      },
    },
  }
}

Deno.test(`a pass whose tick commits reports a good tick`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    const { told, outage } = outageLog()
    const { deps } = starter(sql, () => Promise.resolve())
    await passUntilStarts({ ...tickDeps(sql, NOW), outage }, deps, () => {})
    expect(told).toEqual([`good`])
  })
})

Deno.test(`a pass GitHub refuses the focus read of reports a failed tick with GitHub's cause`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    const fake = shopGh()
    const github = ghCli((argv, options) =>
      issueListRepo(argv) !== undefined
        ? Promise.resolve({
          success: false,
          code: 1,
          stdout: ``,
          stderr: `HTTP 401: Bad credentials (https://api.github.com/graphql)`,
        })
        : fake.exec(argv, options)
    )
    const { told, outage } = outageLog()
    const log: string[] = []
    const { deps } = starter(sql, () => Promise.resolve())
    await passUntilStarts({ ...tickDeps(sql, NOW), github, outage }, deps, (text) => log.push(text))
    expect(log).toEqual([`dispatcher: tick failed: GitHub: not signed in`])
    expect(told).toEqual([`GitHub: not signed in`])
  })
})

Deno.test(`a pass whose tick another tick holds back reports neither a good nor a failed one`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    const { told, outage } = outageLog()
    const log: string[] = []
    const { deps } = starter(sql, () => Promise.resolve())
    await withTickLock(sql, async () => {
      await passUntilStarts({ ...tickDeps(sql, NOW), outage }, deps, (text) => log.push(text))
    }, () => {})
    expect(log).toEqual([`dispatcher: tick skipped: another tick runs`])
    expect(told).toEqual([])
  })
})

Deno.test(`a pass stopped during its tick reports neither a good nor a failed one`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/shop`, 1)
    const fake = shopGh()
    const stop = new AbortController()
    const github = ghCli((argv, options) => {
      if (issueListRepo(argv) !== undefined) stop.abort()
      return fake.exec(argv, options)
    })
    const { told, outage } = outageLog()
    const log: string[] = []
    const { deps } = starter(sql, () => Promise.resolve())
    await passUntilStarts(
      { ...tickDeps(sql, NOW), github, outage },
      deps,
      (text) => log.push(text),
      undefined,
      undefined,
      undefined,
      null,
      undefined,
      stop.signal,
    )
    expect(log[0]).toMatch(/^dispatcher: tick failed: .*stopping/)
    expect(told).toEqual([])
  })
})

Deno.test(`the outage push counts from the newest tick in tick_passes, and a restart sends no second one`, async () => {
  await withSchema(async (sql) => {
    const ago = (min: number) => new Date(NOW.getTime() - min * 60_000)
    for (const at of [ago(300), ago(50), ago(200)]) {
      await sql`INSERT INTO tick_passes (tick_id, started_at, duration_ms, counts)
        VALUES (${uuidV7()}, ${at}, 1, '{}')`
    }
    const pushes: Push[] = []
    const push: Pusher = (sent) => {
      pushes.push(sent)
      return Promise.resolve({ sent: true, detail: `sent` })
    }
    const log: string[] = []
    /** A dispatcher that starts at `from` and fails every minute until `to`, minutes after NOW. */
    const failing = async (from: number, to: number) => {
      let now = ago(-from)
      const outage = hostTickOutage(sql, push, () => now, (text) => log.push(text))
      for (let min = from; min <= to; min++) {
        now = ago(-min)
        await outage.failed(`GitHub: not signed in`)
      }
    }
    // The newest tick is 50 minutes old, so its hour is over at minute 10, the streak's too.
    await failing(0, 9)
    expect(pushes).toEqual([])
    await failing(0, 10)
    expect(pushes.length).toBe(1)
    expect(await sqlMarks(sql).get(`no_tick`)).toBe(ago(-10).toISOString())
    await failing(11, 60)
    expect(pushes.length).toBe(1)
    expect(log).toEqual([`tick-outage: push: sent`])
  })
})

/**
 * The after part of a live pass that could not read what blocks its one queued issue, so it owes a
 * trouble push and its group stands still; `broken` changes what the after part finds.
 */
async function troubledAfterPass(
  sql: postgres.Sql,
  extra: Pick<Parameters<typeof passUntilStarts>[0], `mergeLocks`>,
  broken: (deps: StarterDeps) => void = () => {},
) {
  await liveShop(sql)
  await freshUsage(sql, NOW)
  await seedReleaseRow(sql, SHOP_REPO, `acme/shop#99`)
  await sql`INSERT INTO gate_sweep (swept_at, owed)
    VALUES (${new Date(NOW.getTime() - 60_000)}, ${[SHOP_REPO]}::text[])`
  const fake = shopGh()
  fake.failing.add(`blocked_by ${ISSUE}`)
  const log: string[] = []
  const pushes: string[] = []
  let bumped = false
  const { deps } = starter(sql, () => Promise.resolve())
  const after = await passUntilStarts(
    { ...tickDeps(sql, NOW), github: ghCli(fake.exec), ...extra },
    deps,
    (text) => log.push(text),
    undefined,
    (push) => {
      pushes.push(push.title)
      return Promise.resolve({ sent: true, detail: `sent` })
    },
    undefined,
    { exec: fake.exec, home: `/home/me` },
    () => {
      bumped = true
      return Promise.resolve([])
    },
  )
  broken(deps)
  await after!()
  return { log, pushes, bumped }
}

Deno.test(`a merge step that throws is logged, and the release steps, trouble and standstill pushes still run`, async () => {
  await withSchema(async (sql) => {
    const { log, pushes, bumped } = await troubledAfterPass(sql, {
      mergeLocks: {
        reserve: () => {
          throw new Error(`private-value-2279`)
        },
      },
    })
    expect(log).toContain(`dispatcher: merge step failed: unexpected error`)
    expect(log.join(`\n`)).not.toContain(`private-value-2279`)
    expect(bumped).toBe(true)
    expect(pushes.length).toBeGreaterThan(0)
    expect(log.some((line) => line.startsWith(`standstill: `) && line.includes(`opened: `)))
      .toBe(true)
  })
})

Deno.test(`a release step check that throws runs no release step, and the pushes still run`, async () => {
  await withSchema(async (sql) => {
    const { log, pushes, bumped } = await troubledAfterPass(sql, {}, (deps) => {
      // An error with no text at all, so the guard's own catch throws while it words its answer.
      deps.deployRefusal = () => Promise.reject(Object.create(null))
    })
    expect(log).toContain(
      `dispatcher: release steps wait: they could not be checked: code or data fault`,
    )
    expect(bumped).toBe(false)
    expect(pushes.length).toBeGreaterThan(0)
    expect(log.some((line) => line.startsWith(`standstill: `) && line.includes(`opened: `)))
      .toBe(true)
  })
})

/** Whether a start of {@link ISSUE} through a pass's room went on. */
async function launched(
  sql: postgres.Sql,
  kind: DecisionKind.Start | DecisionKind.Continue,
) {
  const { deps } = starter(sql, () => Promise.resolve())
  let started = 0
  const candidate = { kind, issue: ISSUE, project: `shop`, mergeRun: false }
  await startRoom(sql, deps)(candidate, () => Promise.resolve(void started++))
  return started === 1
}

async function queuedShop(sql: postgres.Sql) {
  await liveShop(sql)
  await signedIn(sql)
  await queueRow(sql, QueueStatus.Queued)
}

// https://github.com/spy4x/issuemill/issues/2476
for (
  const [limit, other, allowed] of [
    [`global`, `acme/seed#2`, false],
    [`project`, `acme/shop#2`, false],
    [`another project`, `acme/seed#2`, true],
    [`merge`, `acme/shop#2`, true],
    [`unblock`, `acme/shop#2`, true],
  ] as const
) {
  Deno.test(`a delayed dispatcher start rechecks room after the deadline: ${limit}`, async () => {
    await withSchema(async (sql) => {
      await queuedShop(sql)
      await project(sql, `acme/seed`, 1)
      await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('seed', FALSE, ${NOW})`
      if (limit === `global`) {
        await sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (1, 1)`
      }
      if (limit === `unblock`) await sql`UPDATE queue_items SET source = 'unblock:dependency'`
      const { deps } = starter(sql, () => Promise.resolve())
      const room = startRoom(sql, deps)
      using time = new FakeTime()
      deps.start = async (input) => {
        const second = room(
          { issue: other, project: projectOf(other) },
          () => startedRow(sql, other, NOW),
        )
        await time.tickAsync(LAUNCH_DEADLINE_MS)
        await second
        return await start(fakeEngineDeps(sql), input)
      }
      const failed = await startDecided(
        [{
          kind: DecisionKind.Start,
          reason: `next`,
          project: `shop`,
          issue: ISSUE,
          rank: 1,
          waitsOn: [],
          mergeRun: limit === `merge`,
        }],
        deps,
        room,
      )
      const rows = await sql`SELECT issue FROM runs ORDER BY issue`
      expect(rows.map((row) => row.issue)).toEqual(allowed ? [ISSUE, other].sort() : [other])
      expect(failed.size).toBe(allowed ? 0 : 1)
      expect((await claimOf(sql)).status).toBe(allowed ? QueueStatus.Claimed : QueueStatus.Queued)
    })
  })
}

Deno.test(`zero lets another lead launch while Live, stops, a positive cap and the ceiling still gate it`, async () => {
  await withSchema(async (sql) => {
    await queuedShop(sql)
    await run(sql, uuidV7(), RunMode.Lead)
    await run(sql, uuidV7(), RunMode.Lead)
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
    await sql`UPDATE project_lead_limits SET max_leads = 0`
    expect((await readSignals(sql)).free).toBe(true)
    expect(await launched(sql, DecisionKind.Start)).toBe(true)
    await sql`DELETE FROM project_lead_limits`
    expect(await launched(sql, DecisionKind.Start)).toBe(true)
    await sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (2, 1)`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
    await sql`DELETE FROM engine_ceiling`
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'wait', 1)`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
    await sql`DELETE FROM project_stops`
    await sql`UPDATE queue_projects SET shadow = TRUE`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
  })
})

Deno.test(`live tooling without a registry entry needs an explicit limit, including zero`, async () => {
  await withSchema(async (sql) => {
    await queuedShop(sql)
    await sql`DELETE FROM projects_added WHERE name = 'shop'`
    expect(await launched(sql, DecisionKind.Start)).toBe(true)
    await sql`UPDATE project_lead_limits SET max_leads = 0`
    expect(await launched(sql, DecisionKind.Start)).toBe(true)
    await sql`DELETE FROM project_lead_limits`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
  })
})

Deno.test(`a continuation of an exclusive item runs beside another run of its project`, async () => {
  await withSchema(async (sql) => {
    await queuedShop(sql)
    await sql`UPDATE queue_items SET exclusive = TRUE`
    await sql`UPDATE project_lead_limits SET max_leads = 2`
    await run(sql, uuidV7(), RunMode.Lead)
    expect(await launched(sql, DecisionKind.Continue)).toBe(true)
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
  })
})

Deno.test(`a continuation launches past a queued exclusive item of its project, not past a claimed one`, async () => {
  await withSchema(async (sql) => {
    await queuedShop(sql)
    await sql`UPDATE queue_items SET exclusive = TRUE, issue = 'acme/shop#99'`
    expect(await launched(sql, DecisionKind.Continue)).toBe(true)
    await sql`UPDATE queue_items
      SET status = ${QueueStatus.Claimed}, run_id = ${uuidV7()}, lease_until = ${FUTURE}`
    expect(await launched(sql, DecisionKind.Continue)).toBe(false)
  })
})

Deno.test(`a stored merge alone does not prevent launch`, async () => {
  await withSchema(async (sql) => {
    await queuedShop(sql)
    await sql`UPDATE queue_items SET merges = ${sql.json([RELEASE_ENTRY])}`
    expect(await launched(sql, DecisionKind.Start)).toBe(true)
  })
})

Deno.test(`#1951 launch requires an active group and an assigned account even after planning`, async () => {
  await withSchema(async (sql) => {
    await queuedShop(sql)
    const group = await engineGroup(sql)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${group}`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
    await sql`UPDATE groups SET deleted_at = NULL WHERE id = ${group}`
    expect(await launched(sql, DecisionKind.Start)).toBe(true)
    await sql`DELETE FROM project_accounts WHERE project = 'shop'`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
  })
})

Deno.test(`#1951 launch checks the pause, queue status and duplicate issue before claiming`, async () => {
  await withSchema(async (sql) => {
    await queuedShop(sql)
    await sql`INSERT INTO engine_pause (reason) VALUES ('wait')`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
    await sql`DELETE FROM engine_pause`
    await sql`UPDATE queue_items SET status = ${QueueStatus.Waiting}`
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
    expect(await launched(sql, DecisionKind.Continue)).toBe(true)
    await sql`UPDATE queue_items SET status = ${QueueStatus.Queued}`
    await sql`UPDATE project_lead_limits SET max_leads = 2`
    await startedRow(sql, ISSUE, NOW)
    expect(await launched(sql, DecisionKind.Start)).toBe(false)
  })
})

for (const stage of [`after planning`, `after claim`]) {
  for (const hold of [`account`, `group`, `unreadable`]) {
    Deno.test(`#1951 ${hold} guard ${stage} refuses one launch without spending an attempt`, async () => {
      await withFreshSchema(async (sql) => {
        await liveShop(sql)
        await freshUsage(sql, NOW)
        const { deps } = starter(sql, () => Promise.resolve())
        const runner = fakeRunner()
        const engine = fakeEngineDeps(sql, { runner, now: () => NOW })
        let changed = false
        const change = async () => {
          if (changed) return
          changed = true
          if (hold === `account`) {
            await sql`INSERT INTO engine_account_holds (account, until, run_id)
              VALUES ('personal', ${FUTURE}, ${uuidV7()})`
          } else if (hold === `group`) await sql`UPDATE group_daily_limits SET usd = 0`
          else await sql`ALTER TABLE group_daily_limits RENAME TO unavailable_limits`
        }
        deps.leadBrief = async () => {
          if (stage === `after planning`) await change()
          return `The brief.`
        }
        deps.start = async (input) => {
          if (stage === `after claim`) await change()
          return await start(engine, input)
        }
        await startingPass(tickDeps(sql, NOW), deps, () => {})
        expect(changed).toBe(true)
        expect((await claimOf(sql)).run_id !== null).toBe(stage === `after claim`)
        expect(runner.started).toHaveLength(0)
        expect(await sql`SELECT issue FROM runs`).toEqual([])
        expect(await settledOf(sql)).toMatchObject({
          status: QueueStatus.Queued,
          attempts: 0,
          lease_until: null,
        })
        if (hold === `unreadable`) {
          await sql`ALTER TABLE unavailable_limits RENAME TO group_daily_limits`
        }
        await sql`DELETE FROM engine_account_holds`
        await sql`UPDATE group_daily_limits SET usd = 1000`
        await passAt(sql, NOW, deps)
        await passAt(sql, NOW, deps)
        expect(runner.started).toHaveLength(1)
      })
    })
  }
}

Deno.test(`#1951 a newly held primary still starts on its eligible reserve`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await accountInGroup(sql, `reserve`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('reserve')`
    const { deps } = starter(sql, () => Promise.resolve())
    deps.leadBrief = async () => {
      await sql`INSERT INTO engine_account_holds (account, until, run_id)
        VALUES ('personal', ${FUTURE}, ${uuidV7()})`
      return `The brief.`
    }
    deps.start = (input) => start(fakeEngineDeps(sql, { now: () => NOW }), input)
    await passAt(sql, NOW, deps)
    expect(await sql`SELECT account FROM runs`).toEqual([{ account: `reserve` }])
  })
})

Deno.test(`#1951 a primary held after placement waits for a retry on the reserve`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await accountInGroup(sql, `reserve`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('reserve')`
    const { deps } = starter(sql, () => Promise.resolve())
    const runner = fakeRunner()
    const selected: string[] = []
    const engine = fakeEngineDeps(sql, {
      runner,
      now: () => NOW,
      async signIn(_provider, account) {
        selected.push(account)
        if (account === `personal`) {
          await sql`INSERT INTO engine_account_holds (account, until, run_id)
            VALUES ('personal', ${FUTURE}, ${uuidV7()})`
        }
        return { signIn: `fake-token` }
      },
    })
    deps.start = (input) => start(engine, input)
    await passAt(sql, NOW, deps)
    expect(selected).toEqual([`personal`])
    expect(runner.started).toHaveLength(0)
    expect(await sql`SELECT account FROM runs`).toEqual([])
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      attempts: 0,
      lease_until: null,
    })
    await passAt(sql, NOW, deps)
    await passAt(sql, NOW, deps)
    expect(runner.started).toHaveLength(1)
    expect(await sql`SELECT account FROM runs`).toEqual([{ account: `reserve` }])
  })
})

const BATCH_BASE = `b`.repeat(40)
const BATCH_HEAD = `d`.repeat(40)

Deno.test(`#2583 #2772 an upgraded source merges on its checks only after the last hold clears`, async () => {
  const drop = `t_2026_12_28_004621_drop_queue_batches.sql`
  const names = migrationNames()
  const index = names.indexOf(drop)
  expect(index).toBeGreaterThan(0)
  await withFreshSchema(async (sql) => {
    await liveShop(sql)
    await mergingRow(sql, ISSUE, QueueStatus.Waiting, GATE_HEAD)
    const state = {
      plan: {
        repo: `acme/shop`,
        base: BATCH_BASE,
        head: BATCH_HEAD,
        branch: `batch/${BATCH_HEAD}`,
        included: [{ pr: 9, head: GATE_HEAD }, { pr: 10, head: `c`.repeat(40) }],
      },
      retryAt: 0,
      rejected: [{ pr: GATE_PR, head: GATE_HEAD, repairable: false }],
    }
    await sql`INSERT INTO queue_batches (repo, state) VALUES ('acme/shop', ${sql.json(state)})`
    await applyMigrations(sql, [drop, ...names.slice(index)])
    expect((await sql`SELECT to_regclass('queue_batches') AS name`)[0].name).toBeNull()
    expect(await sql`SELECT status, merges FROM queue_items`).toEqual([{
      status: QueueStatus.Waiting,
      merges: [{ pr: GATE_PR, head: GATE_HEAD }],
    }])
    const fake = gatePassedGh()
    fake.closingPulls.set(`acme/shop`, [])
    fake.restIssues.set(ISSUE, {
      number: 1,
      state: `open`,
      repository_url: `https://api.github.com/repos/acme/shop`,
    })
    const combined = `acme/shop#11`
    const title = `[Batch] Merge reviewed pull requests`
    fake.search!.push({ number: 11, repository: { nameWithOwner: `acme/shop` }, url: `x` })
    fake.gateViews.set(combined, { ...fake.gateViews.get(GATE_PR) as object, title })
    const { deps } = starter(sql, () => Promise.resolve())
    const holds = [[`manual`, `needs-decision`], [`needs-decision`], [`manual`], []]
    for (const [index, labels] of holds.entries()) {
      fake.mergeViews.set(combined, {
        ...fake.mergeViews.get(GATE_PR) as object,
        title,
        headRefName: state.plan.branch,
        headRefOid: BATCH_HEAD,
        body: `<!-- agent -->\nIndependent review passed on ${BATCH_BASE}..${BATCH_HEAD}.\n\n` +
          state.plan.included.map(({ pr, head }) => `- #${pr} at ${head}`).join(`\n`),
        labels: labels.map((name) => ({ name })),
      })
      const now = new Date(NOW.getTime() + index * 600_000)
      await startingPass(
        { ...tickDeps(sql, now), github: ghCli(fake.exec), mergeLocks: sql },
        deps,
        () => {},
      )
      expect(fake.calls.filter(isMerge).map((argv) => argv[3])).toEqual(labels.length ? [] : [`9`])
    }
  }, names.slice(0, index))
})

Deno.test(`#2583 a second dispatcher cannot merge while the first has the repository lock`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const { deps } = starter(sql, () => Promise.resolve())
    const lock = await sql.reserve()
    try {
      await lock`SELECT pg_advisory_lock(hashtextextended('queue-batch:acme/shop', 0))`
      await startingPass(
        { ...tickDeps(sql, NOW), github: ghCli(fake.exec), mergeLocks: sql },
        deps,
        () => {},
      )
      expect(fake.calls.filter(isMerge)).toEqual([])
    } finally {
      await lock`SELECT pg_advisory_unlock(hashtextextended('queue-batch:acme/shop', 0))`
      lock.release()
    }
  })
})

const OTHER_PR = `acme/ringmaster#4`

Deno.test(`main passing merges its own repository's PR before the next sweep, and no other's`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, `acme/ringmaster`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, updated_at)
      VALUES ('ringmaster', FALSE, TRUE, ${NOW})`
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    const fake = gatePassedGh()
    fake.search!.push({ number: 4, repository: { nameWithOwner: `acme/ringmaster` }, url: `x` })
    fake.gateViews.set(OTHER_PR, fake.gateViews.get(GATE_PR)!)
    fake.mergeViews.set(OTHER_PR, fake.mergeViews.get(GATE_PR)!)
    fake.mainCommits.set(`acme/ringmaster`, fake.mainCommits.get(`acme/shop`)!)
    const { deps } = starter(sql, () => Promise.resolve())
    const log: string[] = []
    const stepped: Promise<unknown>[] = []
    const watch = mainWatch({
      repos: () => watchedRepos(sql, `acme`, NOW),
      read: (repo) =>
        Promise.resolve({ number: 3, status: repo === `acme/shop` ? `success` : `running` }),
      step: (repo) =>
        void stepped.push(mergeStep(repo, {
          deps: { ...tickDeps(sql, NOW), github: ghCli(fake.exec) },
          starter: deps,
          log: (line) => log.push(line),
          ci: fakeCi(),
          mergeMain: () => Promise.reject(new Error(`no merge of main`)),
          checkouts: null,
          signal: new AbortController().signal,
        })),
      log: (line) => log.push(line),
    })
    for (let poll = 0; poll < 3; poll++) {
      watch.poll()
      await watch.settled()
    }
    await Promise.all(stepped)
    expect(log).toContain(`dispatcher: main's check passed in acme/shop, merge step for it`)
    expect(fake.calls.filter(isMerge).map((argv) => argv[3])).toEqual([`9`])
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
  })
})

Deno.test(`only an active project that merges on green is watched, and a pause or stop merges nothing`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const fake = gatePassedGh()
    const { deps } = starter(sql, () => Promise.resolve())
    const step = () =>
      mergeStep(`acme/shop`, {
        deps: { ...tickDeps(sql, NOW), github: ghCli(fake.exec) },
        starter: deps,
        log: () => {},
        ci: fakeCi(),
        mergeMain: () => Promise.reject(new Error(`no merge of main`)),
        checkouts: null,
        signal: new AbortController().signal,
      })
    expect(await watchedRepos(sql, `acme`, NOW)).toEqual([`acme/shop`])

    await sql`UPDATE queue_projects SET manual_only = TRUE`
    expect(await watchedRepos(sql, `acme`, NOW)).toEqual([])
    await step()
    expect(fake.calls.filter(isMerge)).toEqual([])
    await sql`UPDATE queue_projects SET manual_only = FALSE`

    await sql`UPDATE queue_projects SET merge_on_green = FALSE`
    expect(await watchedRepos(sql, `acme`, NOW)).toEqual([])
    await sql`UPDATE queue_projects SET merge_on_green = TRUE, shadow = TRUE`
    expect(await watchedRepos(sql, `acme`, NOW)).toEqual([])
    await sql`UPDATE queue_projects SET shadow = FALSE`

    await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
    expect(await watchedRepos(sql, `acme`, NOW)).toEqual([])
    await step()
    await sql`DELETE FROM engine_pause`

    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'held', 1)`
    expect(await watchedRepos(sql, `acme`, NOW)).toEqual([])
    await step()
    expect(fake.calls.filter(isMerge)).toEqual([])
  })
})

/** The watch over a green main of acme/shop, its step run and its failure noted as \`dispatch\` does. */
async function watchedShop(sql: postgres.Sql, github: GitHub, signal: AbortSignal) {
  await liveShop(sql)
  await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
  const { deps } = starter(sql, () => Promise.resolve())
  const step = () =>
    mergeStep(`acme/shop`, {
      deps: { ...tickDeps(sql, NOW), github },
      starter: deps,
      log: () => {},
      ci: fakeCi(),
      mergeMain: () => Promise.reject(new Error(`no merge of main`)),
      checkouts: null,
      signal,
    })
  const stepped: Promise<unknown>[] = []
  const watch = mainWatch({
    repos: () => watchedRepos(sql, `acme`, NOW),
    read: () => Promise.resolve({ number: 3, status: `success` }),
    step: (_, failed) => void stepped.push(step().catch(failed)),
    log: () => {},
  })
  const polls = async (count: number) => {
    for (let poll = 0; poll < count; poll++) {
      watch.poll()
      await watch.settled()
      await Promise.all(stepped)
    }
  }
  return { step, polls }
}

Deno.test(`a step whose PR search failed is tried again and merges before the next sweep`, async () => {
  await withSchema(async (sql) => {
    const fake = gatePassedGh()
    const found = fake.search
    fake.search = null
    const { polls } = await watchedShop(sql, ghCli(fake.exec), new AbortController().signal)
    await polls(2)
    expect(fake.calls.filter(isMerge)).toEqual([])
    fake.search = found
    await polls(1)
    expect(fake.calls.filter(isMerge).map((argv) => argv[3])).toEqual([`9`])
  })
})

Deno.test(`a step whose read of main's commits failed is tried again and merges`, async () => {
  await withSchema(async (sql) => {
    const fake = gatePassedGh()
    const inner = ghCli(fake.exec)
    let failures = 1
    const github: GitHub = {
      ...inner,
      mainCommits: (...args) =>
        failures-- > 0 ? Promise.reject(new Error(`HTTP 502`)) : inner.mainCommits(...args),
    }
    const { polls } = await watchedShop(sql, github, new AbortController().signal)
    await polls(2)
    expect(fake.calls.filter(isMerge)).toEqual([])
    await polls(1)
    expect(fake.calls.filter(isMerge).map((argv) => argv[3])).toEqual([`9`])
  })
})

Deno.test(`a step in which GitHub refused a merge is not tried again, though a read failed too`, async () => {
  await withSchema(async (sql) => {
    const fake = gatePassedGh()
    fake.mergeErrors.set(GATE_PR, `Pull request #9 is not mergeable`)
    const github: GitHub = {
      ...ghCli(fake.exec),
      mergeSnapshots: () => Promise.reject(new Error(`HTTP 502`)),
    }
    const { polls } = await watchedShop(sql, github, new AbortController().signal)
    await polls(4)
    expect(fake.calls.filter(isMerge)).toHaveLength(1)
  })
})

Deno.test(`a step stopped by the dispatcher's signal does not throw`, async () => {
  await withSchema(async (sql) => {
    const stop = new AbortController()
    stop.abort()
    const { step } = await watchedShop(sql, ghCli(gatePassedGh().exec), stop.signal)
    await step()
  })
})

/** An answer that parks a run with a handoff and one merge. */
const PARKED = {
  subtype: `success`,
  status: `parked`,
  summary: `S`,
  handoff: `H`,
  merge: [{ pr: GATE_PR, head: GATE_HEAD }],
}

/** Settle ended runs through the real `settleRun` and record each run id. */
function endedDeps(sql: postgres.Sql, over: Partial<SettleEndedDeps> = {}) {
  const calls: string[] = []
  const logged: string[] = []
  const settle: SettleEndedDeps[`settle`] = (run) =>
    settleRun(
      {
        sql,
        github: { ...ghCli(fakeGh().exec), isOpen: () => Promise.resolve(true) },
        now: () => NOW,
      },
      run,
    )
  const deps: SettleEndedDeps = {
    sql,
    now: () => NOW,
    log: (line) => logged.push(line),
    ...over,
    settle: (run) => {
      calls.push(run.id)
      return (over.settle ?? settle)(run)
    },
  }
  return { deps, calls, logged, settle }
}

/** Adds a run that ended `status` with `result` at `endedAt`. */
async function endedRun(
  sql: postgres.Sql,
  status: RunStatus,
  result: Record<string, unknown> | null = PARKED,
  endedAt = LONG_ENDED,
) {
  const id = uuidV7()
  await runRow(sql, id, status, endedAt)
  await sql`UPDATE runs SET result = ${result === null ? null : sql.json(result as never)}
    WHERE id = ${id}`
  return id
}

/** The Error events of run `id`, as their details. */
const errorsOf = async (sql: postgres.Sql, id: string) =>
  (await sql<{ detail: string }[]>`SELECT detail FROM run_events
    WHERE run_id = ${id} AND kind = ${RunEventKind.Error} ORDER BY id`).map((row) => row.detail)

/** `ISSUE`'s row, claimed by run `id` with a lease until `leaseUntil`. */
const claimedBy = (sql: postgres.Sql, id: string, leaseUntil = FUTURE) =>
  queueRow(sql, QueueStatus.Claimed, id, leaseUntil)

Deno.test(`an ended run's claimed item takes the run's own answer`, async () => {
  await withSchema(async (sql) => {
    const id = await endedRun(sql, RunStatus.Parked)
    await claimedBy(sql, id)
    await settleEndedRuns(endedDeps(sql).deps)
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      handoff: `H`,
      attempts: 0,
      rank: 0,
      merges: [{ pr: GATE_PR, head: GATE_HEAD }],
      last_run_status: RunStatus.Parked,
      lease_until: null,
    })
  })
})

Deno.test(`a pass settles an ended run before its passed lease can expire it`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // No merge, so the tick starts the settled item again and ends the pass with its own line.
    const id = await endedRun(sql, RunStatus.Parked, { ...PARKED, merge: [] })
    await claimedBy(sql, id, PAST)
    const { deps } = starter(sql, () => Promise.resolve())
    const settling = endedDeps(sql)
    const log = await passAt(sql, NOW, {
      ...deps,
      closeDeadRuns: () => settleEndedRuns(settling.deps),
    })
    expect(log.join(`\\n`)).not.toContain(`lease expired`)
    expect(await settledOf(sql)).toMatchObject({
      attempts: 0,
      handoff: `H`,
      last_run_status: RunStatus.Parked,
    })
  })
})

Deno.test(`a parked result crossing the stop timeout during dispatch settles on the next pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await freshUsage(sql, NOW)
    const endedAt = new Date(GRACE_END.getTime() + 1)
    const id = await endedRun(sql, RunStatus.Parked, { ...PARKED, merge: [] }, endedAt)
    await claimedBy(sql, id, PAST)
    let at = NOW
    const now = () => at
    const settling = endedDeps(sql, { now })
    const { deps } = starter(sql, () => Promise.resolve())
    const closing = {
      ...deps,
      now,
      closeDeadRuns: async () => {
        await settleEndedRuns(settling.deps)
        at = FUTURE
      },
    }
    const tick = { ...tickDeps(sql, NOW), now }
    const log: string[] = []
    await startingPass(tick, closing, (line) => log.push(line))
    expect(log.at(-1)).toMatch(/^dispatcher: tick [0-9a-f-]{36}: /)
    expect(settling.calls).toEqual([])
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Claimed,
      run_id: id,
      attempts: 0,
    })
    await passAt(sql, FUTURE, closing)
    expect(settling.calls).toEqual([id])
    expect(await settledOf(sql)).toMatchObject({
      handoff: `H`,
      attempts: 0,
      last_run_status: RunStatus.Parked,
    })
  })
})

Deno.test(`a run that ended within the stop timeout is left to its finish, lease passed or not`, async () => {
  await withSchema(async (sql) => {
    const id = await endedRun(sql, RunStatus.Parked, PARKED, new Date(GRACE_END.getTime() + 1))
    await claimedBy(sql, id, PAST)
    const { deps, calls } = endedDeps(sql)
    await settleEndedRuns(deps)
    expect(calls).toEqual([])
    expect(await expire(sql)).toEqual([])
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
  })
})

Deno.test(`a run that ended exactly the stop timeout ago is settled`, async () => {
  await withSchema(async (sql) => {
    const id = await endedRun(sql, RunStatus.Parked, PARKED, GRACE_END)
    await claimedBy(sql, id)
    const { deps, calls } = endedDeps(sql)
    await settleEndedRuns(deps)
    expect(calls).toEqual([id])
  })
})

Deno.test(`a claim whose run ended exactly the stop timeout ago can expire`, async () => {
  await withSchema(async (sql) => {
    const id = await endedRun(sql, RunStatus.Parked, PARKED, GRACE_END)
    await claimedBy(sql, id, PAST)
    expect(await expire(sql)).toEqual([ISSUE])
  })
})

Deno.test(`settling ended runs leaves a running run and a claim with no run row`, async () => {
  await withSchema(async (sql) => {
    const running = uuidV7()
    await runRow(sql, running, RunStatus.Running)
    await claimedBy(sql, running)
    const { deps, calls } = endedDeps(sql)
    await settleEndedRuns(deps)
    await sql`UPDATE queue_items SET run_id = ${uuidV7()}`
    await settleEndedRuns(deps)
    expect(calls).toEqual([])
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
  })
})

Deno.test(`settling ended runs leaves a settled item and one another run claims`, async () => {
  await withSchema(async (sql) => {
    const id = await endedRun(sql, RunStatus.Parked)
    await queueRow(sql, QueueStatus.Queued, id)
    const { deps, calls } = endedDeps(sql)
    await settleEndedRuns(deps)
    const other = uuidV7()
    await runRow(sql, other, RunStatus.Running)
    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${other},
      lease_until = ${FUTURE}`
    await settleEndedRuns(deps)
    expect(calls).toEqual([])
  })
})

/** Two ended runs, each claiming an item; `older` ended first. */
async function twoEnded(sql: postgres.Sql) {
  const newer = await endedRun(sql, RunStatus.Parked)
  const older = await endedRun(
    sql,
    RunStatus.Parked,
    PARKED,
    new Date(LONG_ENDED.getTime() - 1000),
  )
  await claimedBy(sql, older)
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
      lease_until, planned_at, updated_at)
    VALUES (${uuidV7()}, 'acme/shop#2', 'shop', 'Fix it', 'p1', 2, ${QueueStatus.Claimed},
      ${newer}, ${FUTURE}, ${NOW}, ${NOW})`
  return { older, newer }
}

Deno.test(`a settle that throws is recorded, the next run is settled, and a later pass retries it`, async () => {
  await withSchema(async (sql) => {
    const { older, newer } = await twoEnded(sql)
    const real = endedDeps(sql).settle
    const failing = endedDeps(sql, {
      settle: (run) => run.id === older ? Promise.reject(new Error(`x`.repeat(400))) : real(run),
    })
    await settleEndedRuns(failing.deps)
    expect(failing.calls).toEqual([older, newer])
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
    expect((await claimOf(sql, `acme/shop#2`)).status).toBe(QueueStatus.Queued)
    const recorded = `the ended run's item was not settled: ${`x`.repeat(400)}`.slice(0, 300)
    expect(await errorsOf(sql, older)).toEqual([recorded])
    expect(failing.logged).toEqual([`settle: run ${older}: ${recorded}`])
    await settleEndedRuns(endedDeps(sql).deps)
    expect(await settledOf(sql)).toMatchObject({ status: QueueStatus.Queued, handoff: `H` })
  })
})

Deno.test(`a failure that cannot be recorded is logged and the next run is still settled`, async () => {
  await withSchema(async (sql) => {
    const { older, newer } = await twoEnded(sql)
    const { deps, calls, logged } = endedDeps(sql, {
      settle: async (run) => {
        if (run.id !== older) return
        await sql`ALTER TABLE run_events RENAME TO run_events_gone`
        throw new Error(`database down`)
      },
    })
    try {
      await settleEndedRuns(deps)
    } finally {
      await sql`ALTER TABLE IF EXISTS run_events_gone RENAME TO run_events`
    }
    expect(calls).toEqual([older, newer])
    expect(logged.join(`\\n`)).toContain(`settle: run ${older}: its failure was not recorded: `)
  })
})

Deno.test(`a settled run that cannot be announced is only logged`, async () => {
  await withSchema(async (sql) => {
    const id = await endedRun(sql, RunStatus.Parked)
    await claimedBy(sql, id)
    const silent = new Proxy(sql, {
      apply: (target, self, args) =>
        String(args[0]).includes(`pg_notify`)
          ? Promise.reject(new Error(`no notify`))
          : Reflect.apply(target, self, args),
    })
    const { deps, logged } = endedDeps(sql, { sql: silent })
    await settleEndedRuns(deps)
    expect(logged).toEqual([`settle: run ${id}: not announced: no notify`])
    expect(await errorsOf(sql, id)).toEqual([])
  })
})

for (const [failures, tried] of [[19, true], [20, false]] as const) {
  Deno.test(`a run with ${failures} failed settles is ${tried ? `` : `not `}tried again`, async () => {
    await withSchema(async (sql) => {
      const id = await endedRun(sql, RunStatus.Parked)
      await claimedBy(sql, id, PAST)
      for (let n = 0; n < failures; n++) {
        await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
          VALUES (${uuidV7()}, ${id}, ${NOW}, ${RunEventKind.Error},
            ${`the ended run's item was not settled: down`})`
      }
      // Another step's error never counts against the retries.
      await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
        VALUES (${uuidV7()}, ${id}, ${NOW}, ${RunEventKind.Error},
          ${`the run's queue item was not settled: down`})`
      const { deps, calls } = endedDeps(sql)
      await settleEndedRuns(deps)
      expect(calls).toEqual(tried ? [id] : [])
      if (!tried) expect(await expire(sql)).toEqual([ISSUE])
    })
  })
}

Deno.test(`a failed run with no answer takes its attempt`, async () => {
  await withSchema(async (sql) => {
    const id = await endedRun(sql, RunStatus.Failed, null)
    await claimedBy(sql, id)
    const { deps, calls } = endedDeps(sql)
    await settleEndedRuns(deps)
    expect(calls).toEqual([id])
    expect(await settledOf(sql)).toMatchObject({ reason: `failed: no answer`, attempts: 1 })
  })
})

Deno.test(`#2580 recovery repairs only the active check on existing Issuemill heads`, async () => {
  const [owner, name] = REPO.split(`/`)
  setInstall({ ...TEST_INSTALL, owner })
  try {
    await withSchema(async (sql) => {
      await project(sql, REPO, 1)
      const ci = `ci/woodpecker/pr/ci`
      await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, required_checks, updated_at)
        VALUES (${name}, FALSE, TRUE, ARRAY[${ci}]::text[], ${NOW})`
      for (const n of [8, 9]) {
        await sql`INSERT INTO waiting (project, kind, title, url, reason, author, since)
          VALUES (${name}, 'no-green-check', 'PR', ${`https://github.com/${REPO}/pull/${n}`},
            'No green check', ${owner}, ${NOW})`
      }
      const starts = await sweepClaimPr(sql, NOW, {}, undefined, {}, {
        setup(fake) {
          for (const n of [8, 9]) {
            fake.mergeViews.set(`${REPO}#${n}`, {
              ...fake.mergeViews.get(GATE_PR) as object,
              author: { login: owner },
              statusCheckRollup: [
                { context: ci, state: n === 8 ? `SUCCESS` : `FAILURE` },
                { context: `${ci}-browser`, state: n === 8 ? `FAILURE` : `PENDING` },
              ],
            })
          }
        },
      })
      expect(starts.map((input) => input.issue)).toEqual([`${REPO}#9`])
    })
  } finally {
    setInstall(TEST_INSTALL)
  }
})

const SHOP_REPO = `acme/shop`
const MASTER_REPO = `acme/ringmaster`

/** Two live projects, each with a gate-passed PR, both green. */
async function twoRepos(sql: postgres.Sql) {
  await liveShop(sql)
  await project(sql, MASTER_REPO, 1)
  await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, updated_at)
    VALUES ('ringmaster', FALSE, TRUE, ${NOW})`
  const fake = gatePassedGh()
  fake.search!.push({ number: 4, repository: { nameWithOwner: MASTER_REPO }, url: `x` })
  fake.gateViews.set(OTHER_PR, fake.gateViews.get(GATE_PR)!)
  fake.mergeViews.set(OTHER_PR, fake.mergeViews.get(GATE_PR)!)
  fake.mainCommits.set(MASTER_REPO, fake.mainCommits.get(SHOP_REPO)!)
  return fake
}

const stepOf = (sql: postgres.Sql, fake: FakeGh, signal = new AbortController().signal) => ({
  deps: { ...tickDeps(sql, NOW), github: ghCli(fake.exec), mergeLocks: sql },
  starter: starter(sql, () => Promise.resolve()).deps,
  log: () => {},
  ci: fakeCi(),
  mergeMain: () => Promise.reject(new Error(`no merge of main`)),
  checkouts: null,
  signal,
})

const seedDiagnoses = (sql: postgres.Sql, ...prs: string[]) =>
  saveDiagnoses(
    sql,
    new Map(),
    new Map(prs.map((pr) => [pr, { key: `gone`, at: NOW.getTime() }])),
  )

const diagnosedPrs = async (sql: postgres.Sql) => (await savedDiagnoses(sql)).map(({ pr }) => pr)

Deno.test(`two passes of one tick for different repositories both keep their state`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    for (const pr of [GATE_PR, OTHER_PR]) {
      fake.mergeViews.set(pr, { ...fake.mergeViews.get(pr) as object, isDraft: true })
    }
    await seedDiagnoses(sql, GATE_PR, OTHER_PR, `acme/third#1`)
    const tickId = uuidV7()
    await sql`INSERT INTO tick_passes (tick_id, started_at, duration_ms, counts)
      VALUES (${tickId}, ${NOW}, 0, '{}')`
    const step = stepOf(sql, fake)
    const pass = (pr: string, repo: string) =>
      mergePass(
        [{
          pr,
          head: GATE_HEAD,
          item: pr,
          title: `feat: thing`,
          passedAt: `2026-12-01T00:00:00Z`,
          fixesRedMain: false,
          redFix: null,
          builtFor: null,
          checks: NO_RULE,
          stopped: null,
        }],
        { ...step, starts: step.starter },
        {
          room: NO_ROOM,
          swept: true,
          only: [repo],
          tickId,
        },
      )
    await Promise.all([pass(GATE_PR, SHOP_REPO), pass(OTHER_PR, MASTER_REPO)])
    // Queues behind the saves the passes did not wait for.
    await storePullSteps(sql, [], () => NOW, () => {})
    expect(await diagnosedPrs(sql)).toEqual([`acme/third#1`])
    const [{ merge_waits }] = await sql`SELECT merge_waits FROM tick_passes`
    expect(Object.keys(merge_waits).length).toBe(2)
    const steps = await sql`SELECT pr FROM pull_steps ORDER BY pr`
    expect(steps.map((row) => row.pr)).toEqual([OTHER_PR, GATE_PR])
  })
})

Deno.test(`a saved diagnosis is written only when the pass changed it`, async () => {
  await withSchema(async (sql) => {
    await seedDiagnoses(sql, `acme/a#1`, `acme/b#1`, `acme/c#1`)
    const read = await readDiagnoses(sql)
    const after = new Map(read)
    after.delete(`acme/a#1`)
    after.set(`acme/b#1`, { key: `new`, at: NOW.getTime() })
    after.set(`acme/d#1`, { key: `added`, at: NOW.getTime() })
    // Another pass writes while this one runs.
    await sql`UPDATE red_diagnoses SET key = 'theirs' WHERE pr = 'acme/c#1'`
    await sql`INSERT INTO red_diagnoses (pr, key, at) VALUES ('acme/e#1', 'theirs', ${NOW})`
    await saveDiagnoses(sql, read, after)
    expect([...(await readDiagnoses(sql))].map(([pr, { key }]) => [pr, key]).sort()).toEqual([
      [`acme/b#1`, `new`],
      [`acme/c#1`, `theirs`],
      [`acme/d#1`, `added`],
      [`acme/e#1`, `theirs`],
    ])
  })
})

for (
  const [when, left] of [
    [`a clean search`, [OTHER_PR]],
    [`a search with a failure line`, [OTHER_PR, GATE_PR]],
    [`a stopping dispatcher`, [OTHER_PR, GATE_PR]],
    [`a pause`, [OTHER_PR, GATE_PR]],
  ] as const
) {
  Deno.test(`a merge step with no candidate after ${when} keeps ${left.length}`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await seedDiagnoses(sql, GATE_PR, OTHER_PR)
      if (when === `a pause`) await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
      const fake = gatePassedGh()
      fake.search = when === `a search with a failure line` ? null : []
      const stop = new AbortController()
      if (when === `a stopping dispatcher`) stop.abort()
      await mergeStep(SHOP_REPO, stepOf(sql, fake, stop.signal)).catch(() => {})
      expect(await diagnosedPrs(sql)).toEqual([...left])
    })
  })
}

/**
 * One pass over `count` ready PRs of acme/shop on a chain, to the end of every job it queued. Each
 * read of a PR takes `readMs`; `lockMs` is how long the repository lock takes from the second job.
 */
async function chainedJobs(
  sql: postgres.Sql,
  { count, readMs, lockMs = 0, refuse = false }: {
    count: number
    readMs: number
    lockMs?: number
    refuse?: boolean
  },
) {
  await liveShop(sql)
  const fake = gatePassedGh()
  const numbers = Array.from({ length: count }, (_, i) => 9 + i)
  fake.search = numbers.map((number) => ({
    number,
    repository: { nameWithOwner: SHOP_REPO },
    url: `x`,
  }))
  for (const n of numbers) {
    fake.gateViews.set(`${SHOP_REPO}#${n}`, fake.gateViews.get(GATE_PR)!)
    fake.mergeViews.set(`${SHOP_REPO}#${n}`, fake.mergeViews.get(GATE_PR)!)
  }
  let now = NOW.getTime()
  const inner = ghCli(fake.exec)
  const viewed = new Set<string>()
  const github: GitHub = {
    ...inner,
    mergeView(ref) {
      now += readMs
      viewed.add(ref)
      return inner.mergeView(ref)
    },
    mergePull: (...args) =>
      refuse
        ? Promise.reject(new Error(`GraphQL: Pull Request is not mergeable (mergePullRequest)`))
        : inner.mergePull(...args),
  }
  const stop = new AbortController()
  const log: string[] = []
  let jobs = 0
  const mergeLocks = {
    reserve: async () => {
      // A chain that never ends would hang the test.
      if (++jobs > 20) stop.abort()
      const reserved = await sql.reserve()
      return new Proxy(reserved, {
        apply(target, self, args) {
          if (jobs > 1) now += lockMs
          return Reflect.apply(target, self, args)
        },
      })
    },
  } as Pick<postgres.Sql, `reserve`>
  const { deps } = starter(sql, () => Promise.resolve())
  const after = await passUntilStarts(
    {
      ...tickDeps(sql, NOW),
      now: () => new Date(now),
      github,
      mergeLocks,
      deferred: new Map<string, string>(),
    },
    deps,
    (line) => log.push(line),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    stop.signal,
  )
  const chain = afterChain((line) => log.push(line), stop.signal, () => now)
  chain.due(after!)
  await chain.settled()
  const continued = log.filter((line) => line.includes(`still to inspect`))
  return { jobs, viewed: [...viewed], continued, log }
}

Deno.test(`#3355 more ready PRs than one job can read are all inspected after one tick`, async () => {
  await withSchema(async (sql) => {
    const { jobs, viewed, continued } = await chainedJobs(sql, { count: 9, readMs: 11_000 })
    expect(viewed).toHaveLength(9)
    // One job inspects one PR here, so a chain that forgets what it inspected runs more of them.
    expect(jobs).toBe(9)
    expect(continued).toEqual(
      [8, 7, 6, 5, 4, 3, 2, 1].map((left) =>
        `dispatcher: merge chain acme/shop continues, ${left} PR(s) still to inspect`
      ),
    )
  })
})

Deno.test(`#3355 a job whose leftovers were all inspected queues nothing`, async () => {
  await withSchema(async (sql) => {
    const { jobs, log } = await chainedJobs(sql, { count: 1, readMs: 41_000 })
    expect(log.join(`\n`)).toContain(`0 not inspected, 1 inspected and waiting for a turn`)
    expect(jobs).toBe(1)
  })
})

Deno.test(`#3355 a job that inspects nothing new does not queue itself again`, async () => {
  await withSchema(async (sql) => {
    const { jobs, continued } = await chainedJobs(sql, {
      count: 9,
      readMs: 11_000,
      lockMs: 41_000,
    })
    expect(continued).toHaveLength(1)
    expect(jobs).toBe(2)
  })
})

Deno.test(`#3355 a job in which GitHub refused a merge leaves the next try to the next pass`, async () => {
  await withSchema(async (sql) => {
    const { jobs, log } = await chainedJobs(sql, { count: 9, readMs: 11_000, refuse: true })
    expect(log.join(`\n`)).toContain(`(1 of 12 tries at`)
    expect(jobs).toBe(1)
  })
})

const sweepRow = (sql: postgres.Sql) => sql`SELECT swept_at, owed FROM gate_sweep`

Deno.test(`a dropped after part owes its repositories a search and keeps the sweep time`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    const { deps } = starter(sql, () => Promise.resolve())
    const github = ghCli(fake.exec)
    const after = await passUntilStarts({ ...tickDeps(sql, NOW), github }, deps, () => {})
    await after!.dropped!()
    const [row] = await sweepRow(sql)
    expect(row.swept_at).toEqual(NOW)
    expect([...row.owed].sort()).toEqual([MASTER_REPO, SHOP_REPO])
  })
})

Deno.test(`a partial pass merges only in its repositories, and a dropped one owes them again`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    await sql`INSERT INTO gate_sweep (swept_at, owed) VALUES (${NOW}, ${[SHOP_REPO]}::text[])`
    await seedDiagnoses(sql, `acme/shop#1`, `acme/ringmaster#1`)
    const { deps } = starter(sql, () => Promise.resolve())
    const github = ghCli(fake.exec)
    const at = new Date(NOW.getTime() + 60_000)
    const after = await passUntilStarts({ ...tickDeps(sql, at), github }, deps, () => {})
    await after!.dropped!()
    expect(await sweepRow(sql)).toEqual([{ swept_at: NOW, owed: [SHOP_REPO] }])
    await startingPass({ ...tickDeps(sql, at), github }, deps, () => {})
    expect(fake.calls.filter(isMerge).map((argv) => argv[3])).toEqual([`9`])
    expect(await diagnosedPrs(sql)).toEqual([`acme/ringmaster#1`])
    expect(await sweepRow(sql)).toEqual([{ swept_at: NOW, owed: [] }])
  })
})

Deno.test(`a deploy refusal of a partial pass owes its repositories again`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    await sql`INSERT INTO gate_sweep (swept_at, owed) VALUES (${NOW}, ${[SHOP_REPO]}::text[])`
    const { deps } = starter(sql, () => Promise.resolve())
    const at = new Date(NOW.getTime() + 60_000)
    const after = await passUntilStarts(
      { ...tickDeps(sql, at), github: ghCli(fake.exec) },
      deps,
      () => {},
    )
    deps.deployRefusal = () => Promise.resolve(`deploying`)
    await after!()
    expect(await sweepRow(sql)).toEqual([{ swept_at: NOW, owed: [SHOP_REPO] }])
  })
})

for (const how of [`is stopped`, `is stopped and cannot search`] as const) {
  Deno.test(`a partial pass that ${how} ${how === `is stopped` ? `owes` : `drops`} its repositories`, async () => {
    await withSchema(async (sql) => {
      const fake = await twoRepos(sql)
      await sql`INSERT INTO gate_sweep (swept_at, owed) VALUES (${NOW}, ${[SHOP_REPO]}::text[])`
      const stop = new AbortController()
      const exec = ghCli(fake.exec)
      if (how !== `is stopped`) fake.search = null
      const github = {
        ...exec,
        ownOpenPulls: (owner: string) => {
          stop.abort()
          return exec.ownOpenPulls(owner)
        },
      }
      const at = new Date(NOW.getTime() + 60_000)
      const { deps } = starter(sql, () => Promise.resolve())
      await passUntilStarts(
        { ...tickDeps(sql, at), github, signal: stop.signal },
        deps,
        () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        stop.signal,
      )
      expect(await sweepRow(sql)).toEqual([
        { swept_at: NOW, owed: how === `is stopped` ? [SHOP_REPO] : [] },
      ])
    })
  })
}

Deno.test(`a dropped after part after a full search with no candidate writes nothing`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    fake.search = []
    const { deps } = starter(sql, () => Promise.resolve())
    const github = ghCli(fake.exec)
    const after = await passUntilStarts({ ...tickDeps(sql, NOW), github }, deps, () => {})
    await after!.dropped!()
    expect(await sweepRow(sql)).toEqual([{ swept_at: NOW, owed: [] }])
  })
})

for (const how of [`is locked out`, `throws`, `finds merges paused`] as const) {
  Deno.test(`a partial pass that ${how} owes its repositories again`, async () => {
    await withSchema(async (sql) => {
      const fake = await twoRepos(sql)
      await sql`INSERT INTO gate_sweep (swept_at, owed) VALUES (${NOW}, ${[SHOP_REPO]}::text[])`
      const exec = ghCli(fake.exec)
      const github = {
        ...exec,
        ownOpenPulls: async (owner: string) => {
          if (how === `finds merges paused`) {
            await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
          }
          return await exec.ownOpenPulls(owner)
        },
        listIssues: (repo: string) =>
          how === `throws` ? Promise.reject(new Error(`issues down`)) : exec.listIssues(repo),
      }
      const at = new Date(NOW.getTime() + 60_000)
      const deps = { ...tickDeps(sql, at), github }
      if (how === `is locked out`) {
        let result: Awaited<ReturnType<typeof tick>> | undefined
        await withTickLock(sql, async () => {
          result = await tick(deps)
        }, () => {})
        expect(result).toBeNull()
      } else if (how === `throws`) {
        await expect(tick(deps)).rejects.toThrow(`issues down`)
      } else {
        const result = await tick(deps)
        expect(result).not.toBeNull()
        expect(result!.sweptAt).toBeNull()
      }
      expect(await sweepRow(sql)).toEqual([{ swept_at: NOW, owed: [SHOP_REPO] }])
    })
  })
}

async function seedReleaseRow(sql: postgres.Sql, repo: string, issue: string): Promise<void> {
  const id = uuidV7()
  await sql`INSERT INTO queue_releases
      (id, source, repo, issue, level, recipe, stage, created_at, updated_at)
    VALUES (${id}, ${`${repo}#${id}`}, ${repo}, ${issue}, 'patch', '{}'::jsonb, 'queued', ${NOW}, ${NOW})`
}

Deno.test(`a repository job forwards its repository to all five release operations and leaves another untouched`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    await seedReleaseRow(sql, SHOP_REPO, `acme/shop#1`)
    const { deps } = starter(sql, () => Promise.resolve())
    const seen: Record<string, (string | undefined)[]> = {
      alerter: [],
      resolver: [],
      tagger: [],
      publisher: [],
      bumper: [],
    }
    const bumps = async (target?: string) => {
      for (const name of [`alerter`, `resolver`, `tagger`, `publisher`, `bumper`]) {
        seen[name].push(target)
      }
      return []
    }
    const after = await passUntilStarts(
      { ...tickDeps(sql, NOW), github: ghCli(fake.exec) },
      deps,
      () => {},
      undefined,
      undefined,
      undefined,
      null,
      bumps,
    )
    const shopJob = after!.repos!.find((job) => job.repo === SHOP_REPO)
    expect(shopJob).toBeDefined()
    await shopJob!.run()
    for (const name of [`alerter`, `resolver`, `tagger`, `publisher`, `bumper`]) {
      expect(seen[name]).toEqual([SHOP_REPO])
    }
  })
})

Deno.test(`a repository with a pending release and no ready PR runs releases without clearing remembered PRs`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    fake.search = []
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await seedReleaseRow(sql, SHOP_REPO, `acme/shop#1`)
    await seedDiagnoses(sql, `acme/shop#77`)
    const deferred = new Map([[`acme/shop#77`, `deadbeef`]])
    const { deps } = starter(sql, () => Promise.resolve())
    const bumpedRepos: (string | undefined)[] = []
    const after = await passUntilStarts(
      {
        ...tickDeps(sql, new Date(NOW.getTime() + 60_000)),
        github: ghCli(fake.exec),
        mergeLocks: sql,
        deferred,
      },
      deps,
      () => {},
      undefined,
      undefined,
      undefined,
      null,
      (target) => {
        bumpedRepos.push(target)
        return Promise.resolve([])
      },
    )
    const shopJob = after!.repos!.find((job) => job.repo === SHOP_REPO)
    expect(shopJob).toBeDefined()
    await shopJob!.run()
    expect(bumpedRepos).toEqual([SHOP_REPO])
    expect(deferred.has(`acme/shop#77`)).toBe(true)
    expect(await diagnosedPrs(sql)).toEqual([`acme/shop#77`])
  })
})

Deno.test(`a repository with a remembered PR on a clean sweep gets a job with only its repo and clears it`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    fake.search = [{ number: 4, repository: { nameWithOwner: MASTER_REPO }, url: `x` }]
    await seedDiagnoses(sql, `acme/shop#88`)
    const deferred = new Map([[`acme/shop#88`, `deadbeef`]])
    const { deps } = starter(sql, () => Promise.resolve())
    const after = await passUntilStarts(
      { ...tickDeps(sql, NOW), github: ghCli(fake.exec), mergeLocks: sql, deferred },
      deps,
      () => {},
    )
    const shopJob = after!.repos!.find((job) => job.repo === SHOP_REPO)
    expect(shopJob).toBeDefined()
    await shopJob!.run()
    expect(deferred.has(`acme/shop#88`)).toBe(false)
    expect(await diagnosedPrs(sql)).toEqual([])
  })
})

Deno.test(`a partial unclean search with no candidates clears no remembered PRs`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    await sql`INSERT INTO gate_sweep (swept_at, owed) VALUES (${NOW}, ${[SHOP_REPO]}::text[])`
    fake.search = null
    await seedDiagnoses(sql, `acme/shop#99`, `acme/ringmaster#99`)
    const deferred = new Map([[`acme/shop#99`, `deadbeef`]])
    const { deps } = starter(sql, () => Promise.resolve())
    const after = await passUntilStarts(
      {
        ...tickDeps(sql, new Date(NOW.getTime() + 60_000)),
        github: ghCli(fake.exec),
        mergeLocks: sql,
        deferred,
      },
      deps,
      () => {},
    )
    await after!()
    expect(deferred.has(`acme/shop#99`)).toBe(true)
    expect(await diagnosedPrs(sql)).toEqual([`acme/ringmaster#99`, `acme/shop#99`])
  })
})

Deno.test(`a dropped waiting repo job calls oweSweeps for that repository only`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoRepos(sql)
    const { deps } = starter(sql, () => Promise.resolve())
    const after = await passUntilStarts(
      { ...tickDeps(sql, NOW), github: ghCli(fake.exec) },
      deps,
      () => {},
    )
    const shopJob = after!.repos!.find((job) => job.repo === SHOP_REPO)
    expect(shopJob).toBeDefined()
    await shopJob!.dropped!()
    const [row] = await sweepRow(sql)
    expect(row.swept_at).toEqual(NOW)
    expect(row.owed).toEqual([SHOP_REPO])
  })
})

Deno.test(`#3271 recovery starts nothing on a PR that only waits for its approval check`, async () => {
  const checks = (...red: string[]) => ({
    statusCheckRollup: [
      { name: `ci`, conclusion: `SUCCESS` },
      ...red.map((name) => ({ name, conclusion: `FAILURE` })),
    ],
  })
  for (
    const [red, runs] of [[[`change-approval`], 0], [[`change-approval`, `lint`], 1]] as const
  ) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await sql`UPDATE queue_projects SET approval_checks = ARRAY['change-approval']
        WHERE project = 'shop'`
      await waitingClaimPr(sql)
      expect((await sweepClaimPr(sql, NOW, checks(...red))).length).toBe(runs)
    })
  }
})
